import { Injectable, Logger } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { createHash } from 'crypto';
import {
  BackgroundJob,
  BackgroundJobDocument,
  BackgroundJobStatus,
} from '../schemas/background-job.schema';
import { BackgroundJobsGateway } from '../background-jobs.gateway';
import { SEMANTIC_SEARCH_PROGRESS } from '../constants/events';
import { ViralContentService } from '../../viral-content/viral-content.service';
import { ApifyService } from '../../viral-content/apify.service';
import { ViralityCalculatorService } from '../../viral-content/virality-calculator.service';
import { OpenAIService } from '../../ai/openai.service';
import {
  CustomViralSearchCache,
  CustomViralSearchCacheDocument,
  CachedVideoItem,
} from '../../viral-content/schemas/custom-viral-search-cache.schema';
import {
  CustomSearchRateLimit,
  CustomSearchRateLimitDocument,
} from '../../viral-content/schemas/custom-search-rate-limit.schema';
import {
  UserSubscription,
  UserSubscriptionDocument,
} from '../../stripe/subscription/schemas/user-subscription.schema';
import { PlanTier } from '../../stripe/subscription/schemas/subscription.schema';
import { SavedVideo } from '../../dashboard/saved-video.schema';
import { SocialPlatform } from '../../viral-content/viral-content-storage-v2.schema';

// Rate limits by subscription tier (searches per day)
const CUSTOM_SEARCH_LIMITS: Record<string, number> = {
  [PlanTier.FREE]: 3,
  [PlanTier.BASIC]: 25,
  default: 3,
};

// Flat cache TTL for all semantic searches (in hours)
const SEMANTIC_SEARCH_CACHE_TTL_HOURS = 24;

// Query enhancement in-memory cache TTL (24 hours)
const QUERY_ENHANCEMENT_TTL_MS = 24 * 60 * 60 * 1000;

export interface SemanticSearchPayload {
  query: string;
  platforms?: SocialPlatform[];
  niches?: string[];
  limit?: number;
  page?: number;
  excludeSpam?: boolean;
}

@Injectable()
export class SemanticSearchProcessor {
  private readonly logger = new Logger(SemanticSearchProcessor.name);
  private queryEnhancementCache = new Map<string, { cacheKey: string; searchTerms: string[]; cachedAt: number }>();

  constructor(
    @InjectModel(BackgroundJob.name)
    private readonly jobModel: Model<BackgroundJobDocument>,
    @InjectModel(CustomViralSearchCache.name)
    private readonly customSearchCacheModel: Model<CustomViralSearchCacheDocument>,
    @InjectModel(CustomSearchRateLimit.name)
    private readonly customSearchRateLimitModel: Model<CustomSearchRateLimitDocument>,
    @InjectModel(UserSubscription.name)
    private readonly userSubscriptionModel: Model<UserSubscriptionDocument>,
    @InjectModel(SavedVideo.name)
    private readonly savedVideoModel: Model<SavedVideo>,
    private readonly gateway: BackgroundJobsGateway,
    private readonly apifyService: ApifyService,
    private readonly viralityCalculatorService: ViralityCalculatorService,
    private readonly openAIService: OpenAIService,
  ) { }

  /**
   * Process a semantic search job
   */
  async process(job: BackgroundJobDocument): Promise<void> {
    const userId = job.userId.toString();
    const jobId = job._id.toString();
    const payload = job.payload as SemanticSearchPayload;

    try {
      this.logger.log(`Processing semantic search job ${jobId} for user ${userId}`);

      const {
        query,
        platforms = [SocialPlatform.TIKTOK, SocialPlatform.INSTAGRAM, SocialPlatform.YOUTUBE],
        niches,
        limit = 20,
        page = 1,
        excludeSpam = true,
      } = payload;

      const sortedPlatforms = [...platforms].sort();

      // Step 1: AI Query Enhancement (10%)
      await this.updateProgress(job, SEMANTIC_SEARCH_PROGRESS.AI_ENHANCEMENT);

      const rawHash = createHash('md5')
        .update(query.toLowerCase().trim() + ':' + sortedPlatforms.join(','))
        .digest('hex');

      let enhanced: { cacheKey: string; searchTerms: string[]; originalQuery: string };
      const cachedEnhancement = this.queryEnhancementCache.get(rawHash);

      if (cachedEnhancement && (Date.now() - cachedEnhancement.cachedAt) < QUERY_ENHANCEMENT_TTL_MS) {
        this.logger.log(`[CACHE] Query enhancement cache hit for "${query}"`);
        enhanced = { cacheKey: cachedEnhancement.cacheKey, searchTerms: cachedEnhancement.searchTerms, originalQuery: query };
      } else {
        this.logger.log(`[CACHE] Query enhancement cache miss for "${query}"`);
        enhanced = await this.enhanceSearchQuery(query);
        this.queryEnhancementCache.set(rawHash, {
          cacheKey: enhanced.cacheKey,
          searchTerms: enhanced.searchTerms,
          cachedAt: Date.now(),
        });
      }

      this.logger.log(
        `AI extracted - cacheKey: "${enhanced.cacheKey}", searchTerms: [${enhanced.searchTerms.join(', ')}]`,
      );

      // Create cache hash from AI-normalized cache key
      const searchHash = createHash('md5')
        .update(`semantic:${enhanced.cacheKey}:${sortedPlatforms.join(',')}`)
        .digest('hex');

      // Check cache first
      const cached = await this.customSearchCacheModel.findOne({
        searchHash,
        expiresAt: { $gt: new Date() },
      });

      if (cached) {
        this.logger.log(`[CACHE HIT] Semantic search job ${jobId} (cacheKey: "${enhanced.cacheKey}")`);
        await this.customSearchCacheModel.updateOne(
          { _id: cached._id },
          { $inc: { hitCount: 1 } },
        );

        const result = await this.formatCachedResults(
          cached,
          userId,
          enhanced,
          niches,
          excludeSpam,
          limit,
          page,
        );

        await this.completeJob(job, result);
        return;
      }

      this.logger.log(`[CACHE MISS] Semantic search job ${jobId} (cacheKey: "${enhanced.cacheKey}")`);

      // Check rate limit
      const rateLimitCheck = await this.checkRateLimit(userId);
      if (!rateLimitCheck.allowed) {
        throw new Error(
          `Daily search limit (${rateLimitCheck.dailyLimit}) reached. Resets at midnight UTC.`,
        );
      }

      // Step 2-4: Fetch from platforms
      const startTime = Date.now();
      const allVideos: CachedVideoItem[] = [];
      const seenVideoIds = new Set<string>();

      // Fetch from each term (limit to 1 term to control API usage - saves ~66% Apify cost)
      for (let i = 0; i < Math.min(enhanced.searchTerms.length, 1); i++) {
        const term = enhanced.searchTerms[i];
        this.logger.log(`Searching for term: "${term}"`);

        // Fetch TikTok
        if (sortedPlatforms.includes(SocialPlatform.TIKTOK)) {
          await this.updateProgress(job, SEMANTIC_SEARCH_PROGRESS.FETCHING_TIKTOK);
          try {
            const tiktokResults = await this.apifyService.getTikTokVideosByKeyword(term);
            for (const video of tiktokResults) {
              if (!seenVideoIds.has(video.videoId)) {
                seenVideoIds.add(video.videoId);
                allVideos.push(video);
              }
            }
          } catch (error) {
            this.logger.error(`TikTok fetch failed: ${error.message}`);
          }
        }

        // Fetch Instagram
        if (sortedPlatforms.includes(SocialPlatform.INSTAGRAM)) {
          await this.updateProgress(job, SEMANTIC_SEARCH_PROGRESS.FETCHING_INSTAGRAM);
          try {
            const instagramResults = await this.apifyService.getInstagramVideosByHashtag(term);
            for (const video of instagramResults) {
              if (!seenVideoIds.has(video.videoId)) {
                seenVideoIds.add(video.videoId);
                allVideos.push(video);
              }
            }
          } catch (error) {
            this.logger.error(`Instagram fetch failed: ${error.message}`);
          }
        }

        // Fetch YouTube
        if (sortedPlatforms.includes(SocialPlatform.YOUTUBE)) {
          await this.updateProgress(job, SEMANTIC_SEARCH_PROGRESS.FETCHING_YOUTUBE);
          try {
            const youtubeResults = await this.apifyService.getYouTubeVideosByKeyword(term);
            for (const video of youtubeResults) {
              if (!seenVideoIds.has(video.videoId)) {
                seenVideoIds.add(video.videoId);
                allVideos.push(video);
              }
            }
          } catch (error) {
            this.logger.error(`YouTube fetch failed: ${error.message}`);
          }
        }
      }

      const fetchDuration = Date.now() - startTime;
      this.logger.log(
        `Fetched ${allVideos.length} unique videos for semantic search in ${fetchDuration}ms`,
      );

      // Step 5: Calculate virality scores (90%)
      await this.updateProgress(job, SEMANTIC_SEARCH_PROGRESS.CALCULATING_SCORES);

      const videosWithScores = allVideos.map((video) => {
        const viralityMetrics = this.viralityCalculatorService.calculateViralityScore({
          views: video.views || 0,
          likes: video.likes || 0,
          comments: video.comments || 0,
          shares: video.shares || 0,
          publishedAt: video.publishedAt || new Date(),
          authorFollowerCount: video.authorFollowersCount,
          platform: video.platform,
          contentType: video.contentType || 'video',
        });

        return {
          ...video,
          viralityScore: viralityMetrics.viralityScore,
          engagementRate: viralityMetrics.engagementRate,
          viralityTier: viralityMetrics.viralityTier,
        };
      });

      // Sort by virality score
      videosWithScores.sort((a, b) => (b.viralityScore || 0) - (a.viralityScore || 0));

      // Store in cache
      const expiresAt = new Date();
      expiresAt.setHours(expiresAt.getHours() + SEMANTIC_SEARCH_CACHE_TTL_HOURS);

      await this.customSearchCacheModel.findOneAndUpdate(
        { searchHash },
        {
          searchQuery: enhanced.cacheKey,
          searchHash,
          platforms: sortedPlatforms,
          results: videosWithScores,
          fetchedAt: new Date(),
          expiresAt,
          hitCount: 0,
          metadata: {
            totalResults: videosWithScores.length,
            tiktokCount: videosWithScores.filter((v) => v.platform === 'tiktok').length,
            instagramCount: videosWithScores.filter((v) => v.platform === 'instagram').length,
            youtubeCount: videosWithScores.filter((v) => v.platform === 'youtube').length,
            fetchDurationMs: fetchDuration,
            enhancedTerms: enhanced.searchTerms,
          },
        },
        { upsert: true, new: true },
      );

      // Record rate limit usage
      await this.recordSearchUsage(userId, enhanced.cacheKey, sortedPlatforms, allVideos.length);

      // Format results
      const result = await this.formatResults(
        videosWithScores,
        userId,
        enhanced,
        niches,
        excludeSpam,
        limit,
        page,
        sortedPlatforms,
      );

      // Complete the job
      await this.completeJob(job, result);
    } catch (error) {
      this.logger.error(`Semantic search job ${jobId} failed: ${error.message}`);
      await this.failJob(job, error.message);
    }
  }

  /**
   * Enhance search query using AI
   */
  private async enhanceSearchQuery(query: string): Promise<{
    cacheKey: string;
    searchTerms: string[];
    originalQuery: string;
  }> {
    try {
      const prompt = `Analyze this search query and extract the core intent for finding viral social media content.

Query: "${query}"

Return a JSON object with:
1. "cacheKey": A short, normalized key (2-4 words, lowercase, alphabetically sorted) that captures the core topic.
2. "searchTerms": Array of 3-5 short, effective search keywords (1-3 words each) for TikTok/Instagram/YouTube.

Return ONLY valid JSON, no markdown.`;

      const response = await this.openAIService.chat([{ role: 'user', content: prompt }]);
      const parsed = JSON.parse(response);

      if (!parsed.cacheKey || !Array.isArray(parsed.searchTerms)) {
        throw new Error('Invalid AI response structure');
      }

      return {
        cacheKey: parsed.cacheKey.toLowerCase().trim(),
        searchTerms: parsed.searchTerms.filter((t: string) => t && t.length > 0),
        originalQuery: query,
      };
    } catch (error) {
      this.logger.warn(`AI query enhancement failed: ${error.message}, using fallback`);
      const words = query
        .toLowerCase()
        .split(/\s+/)
        .filter((w) => w.length > 3);
      const fallbackKey = words.slice(0, 4).sort().join(' ');
      return {
        cacheKey: fallbackKey || query.toLowerCase().slice(0, 50),
        searchTerms: [query.slice(0, 100)],
        originalQuery: query,
      };
    }
  }

  /**
   * Update job progress and emit WebSocket event
   */
  private async updateProgress(
    job: BackgroundJobDocument,
    milestone: { progress: number; message: string },
  ) {
    await this.jobModel.updateOne(
      { _id: job._id },
      {
        $set: {
          progress: milestone.progress,
          progressMessage: milestone.message,
        },
      },
    );

    this.gateway.emitJobUpdate(job.userId.toString(), {
      jobId: job._id.toString(),
      status: BackgroundJobStatus.PROCESSING,
      progress: milestone.progress,
      message: milestone.message,
    });
  }

  /**
   * Complete the job successfully
   */
  private async completeJob(job: BackgroundJobDocument, result: any) {
    const expiresAt = new Date();
    expiresAt.setHours(expiresAt.getHours() + 24);

    await this.jobModel.updateOne(
      { _id: job._id },
      {
        $set: {
          status: BackgroundJobStatus.COMPLETED,
          progress: 100,
          progressMessage: SEMANTIC_SEARCH_PROGRESS.COMPLETE.message,
          result,
          completedAt: new Date(),
          expiresAt,
        },
      },
    );

    this.gateway.emitJobComplete(job.userId.toString(), {
      jobId: job._id.toString(),
      type: job.type,
      result,
    });
  }

  /**
   * Fail the job
   */
  private async failJob(job: BackgroundJobDocument, errorMessage: string) {
    const expiresAt = new Date();
    expiresAt.setHours(expiresAt.getHours() + 24);

    await this.jobModel.updateOne(
      { _id: job._id },
      {
        $set: {
          status: BackgroundJobStatus.FAILED,
          error: errorMessage,
          completedAt: new Date(),
          expiresAt,
        },
      },
    );

    this.gateway.emitJobFailed(job.userId.toString(), {
      jobId: job._id.toString(),
      type: job.type,
      error: errorMessage,
    });
  }

  /**
   * Get user's subscription tier
   */
  private async getUserSubscriptionTier(userId: string): Promise<string> {
    try {
      const subscription = await this.userSubscriptionModel.findOne({
        userId: new Types.ObjectId(userId),
        isCurrent: true,
      });
      return subscription?.currentTier || PlanTier.FREE;
    } catch (error) {
      return PlanTier.FREE;
    }
  }

  /**
   * Check rate limit
   */
  private async checkRateLimit(userId: string): Promise<{
    allowed: boolean;
    dailyLimit: number;
    used: number;
    retryAfter?: Date;
  }> {
    const today = new Date().toISOString().split('T')[0];
    const userTier = await this.getUserSubscriptionTier(userId);
    const dailyLimit = CUSTOM_SEARCH_LIMITS[userTier] || CUSTOM_SEARCH_LIMITS.default;

    const rateLimit = await this.customSearchRateLimitModel.findOne({
      userId: new Types.ObjectId(userId),
      date: today,
    });

    if (!rateLimit) {
      return { allowed: true, dailyLimit, used: 0 };
    }

    if (rateLimit.searchCount >= dailyLimit) {
      const tomorrow = new Date();
      tomorrow.setUTCHours(24, 0, 0, 0);
      return {
        allowed: false,
        retryAfter: tomorrow,
        dailyLimit,
        used: rateLimit.searchCount,
      };
    }

    return { allowed: true, dailyLimit, used: rateLimit.searchCount };
  }

  /**
   * Record search usage
   */
  private async recordSearchUsage(
    userId: string,
    query: string,
    platforms: string[],
    resultCount: number,
  ): Promise<void> {
    const today = new Date().toISOString().split('T')[0];

    await this.customSearchRateLimitModel.findOneAndUpdate(
      {
        userId: new Types.ObjectId(userId),
        date: today,
      },
      {
        $inc: { searchCount: 1 },
        $push: {
          searches: {
            query,
            timestamp: new Date(),
            platforms,
            resultCount,
          },
        },
      },
      { upsert: true, new: true },
    );
  }

  /**
   * Format cached results
   */
  private async formatCachedResults(
    cached: CustomViralSearchCacheDocument,
    userId: string,
    enhanced: { cacheKey: string; searchTerms: string[]; originalQuery: string },
    niches: string[] | undefined,
    excludeSpam: boolean,
    limit: number,
    page: number,
  ): Promise<any> {
    const userTier = await this.getUserSubscriptionTier(userId);
    const dailyLimit = CUSTOM_SEARCH_LIMITS[userTier] || CUSTOM_SEARCH_LIMITS.default;

    let filteredResults = cached.results;

    if (niches && niches.length > 0) {
      filteredResults = filteredResults.filter((v) =>
        v.niches?.some((n) => niches.includes(n)),
      );
    }

    if (excludeSpam) {
      filteredResults = filteredResults.filter((v) => !v.isLikelySpam);
    }

    const startIndex = (page - 1) * limit;
    const paginatedVideos = filteredResults.slice(startIndex, startIndex + limit);
    const totalItems = filteredResults.length;
    const totalPages = Math.ceil(totalItems / limit);

    const savedVideos = await this.savedVideoModel
      .find({ userId })
      .select('videoId')
      .lean();
    const savedVideoIds = new Set(savedVideos.map((v) => v.videoId));

    const resultsWithSavedFlag = paginatedVideos.map((video) => ({
      ...video,
      isSaved: savedVideoIds.has(video.videoId),
    }));

    const rateLimitStatus = await this.getRateLimitStatus(userId);

    return {
      query: enhanced.originalQuery,
      cacheKey: enhanced.cacheKey,
      searchTerms: cached.metadata?.enhancedTerms || enhanced.searchTerms,
      count: resultsWithSavedFlag.length,
      results: resultsWithSavedFlag,
      fromCache: true,
      pagination: {
        currentPage: page,
        totalPages,
        totalItems,
        itemsPerPage: limit,
        hasNextPage: page < totalPages,
        hasPrevPage: page > 1,
      },
      rateLimit: {
        dailyLimit,
        used: rateLimitStatus.used,
        remaining: rateLimitStatus.remaining,
      },
    };
  }

  /**
   * Format fresh results
   */
  private async formatResults(
    videosWithScores: CachedVideoItem[],
    userId: string,
    enhanced: { cacheKey: string; searchTerms: string[]; originalQuery: string },
    niches: string[] | undefined,
    excludeSpam: boolean,
    limit: number,
    page: number,
    platforms: SocialPlatform[],
  ): Promise<any> {
    const userTier = await this.getUserSubscriptionTier(userId);
    const dailyLimit = CUSTOM_SEARCH_LIMITS[userTier] || CUSTOM_SEARCH_LIMITS.default;

    let filteredResults = videosWithScores;

    if (niches && niches.length > 0) {
      filteredResults = filteredResults.filter((v) =>
        v.niches?.some((n) => niches.includes(n)),
      );
    }

    if (excludeSpam) {
      filteredResults = filteredResults.filter((v) => !v.isLikelySpam);
    }

    const startIndex = (page - 1) * limit;
    const paginatedVideos = filteredResults.slice(startIndex, startIndex + limit);
    const totalItems = filteredResults.length;
    const totalPages = Math.ceil(totalItems / limit);

    const savedVideos = await this.savedVideoModel
      .find({ userId })
      .select('videoId')
      .lean();
    const savedVideoIds = new Set(savedVideos.map((v) => v.videoId));

    const resultsWithSavedFlag = paginatedVideos.map((video) => ({
      ...video,
      isSaved: savedVideoIds.has(video.videoId),
    }));

    const rateLimitStatus = await this.getRateLimitStatus(userId);

    return {
      query: enhanced.originalQuery,
      cacheKey: enhanced.cacheKey,
      searchTerms: enhanced.searchTerms,
      count: resultsWithSavedFlag.length,
      results: resultsWithSavedFlag,
      fromCache: false,
      pagination: {
        currentPage: page,
        totalPages,
        totalItems,
        itemsPerPage: limit,
        hasNextPage: page < totalPages,
        hasPrevPage: page > 1,
      },
      rateLimit: {
        dailyLimit,
        used: rateLimitStatus.used,
        remaining: rateLimitStatus.remaining,
      },
    };
  }

  /**
   * Get rate limit status
   */
  private async getRateLimitStatus(userId: string): Promise<{ used: number; remaining: number }> {
    const today = new Date().toISOString().split('T')[0];
    const userTier = await this.getUserSubscriptionTier(userId);
    const dailyLimit = CUSTOM_SEARCH_LIMITS[userTier] || CUSTOM_SEARCH_LIMITS.default;

    const rateLimit = await this.customSearchRateLimitModel.findOne({
      userId: new Types.ObjectId(userId),
      date: today,
    });

    const used = rateLimit?.searchCount || 0;

    return {
      used,
      remaining: Math.max(0, dailyLimit - used),
    };
  }
}
