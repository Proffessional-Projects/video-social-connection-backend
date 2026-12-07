import { Injectable, HttpStatus, Logger, OnModuleInit } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { InjectModel } from '@nestjs/mongoose';
import { Model, PipelineStage, Types } from 'mongoose';
import { createHash } from 'crypto';
import { SavedVideo } from '../dashboard/saved-video.schema';
import {
  ViralContentStorageV2,
  SocialPlatform,
  ContentType,
} from './viral-content-storage-v2.schema';
import { ViralContentStorageV4 } from './viral-content-storage-v4.schema';
import { User } from '../user/user.schema';
import { ApifyService } from './apify.service';
import { YtdlService } from './ytdl.service';
import { ViralityCalculatorService } from './virality-calculator.service';
import { RelevanceAnalyzerService } from './relevance-analyzer.service';
import { OpenAIService } from '../ai/openai.service';
import { ContentFiltersDto, Platform } from './dto/content-filters.dto';
import { CustomViralSearchDto } from './dto/custom-viral-search.dto';
import { SemanticSearchDto } from './dto/semantic-search.dto';
import {
  CustomViralSearchCache,
  CustomViralSearchCacheDocument,
  CachedVideoItem,
} from './schemas/custom-viral-search-cache.schema';
import {
  CustomSearchRateLimit,
  CustomSearchRateLimitDocument,
} from './schemas/custom-search-rate-limit.schema';
import {
  UserSubscription,
  UserSubscriptionDocument,
} from '../stripe/subscription/schemas/user-subscription.schema';
import { PlanTier } from '../stripe/subscription/schemas/subscription.schema';
import {
  SerializeHttpResponse,
  SerializeHttpError,
} from 'src/utils/serializer';
import {
  VIRAL_CONTENT_SUCCESS,
  VIRAL_CONTENT_ERRORS,
} from 'src/constants/api-response/viral-content.response';
import { PaginationProvider } from '../pagination/provider/pagination.service';
import * as fs from 'fs';
import * as path from 'path';
import {
  hashtag_tags_array,
  Scrap_categories,
} from 'src/constants/scrap.constant';
import { MINIMUM_STORAGE_THRESHOLDS } from 'src/config/virality.config';

// Custom search rate limits by subscription tier (searches per day)
const CUSTOM_SEARCH_LIMITS: Record<string, number> = {
  [PlanTier.FREE]: 3,
  [PlanTier.BASIC]: 25,
  default: 3,
};

// Flat cache TTL for all semantic/custom searches (in hours)
const SEMANTIC_SEARCH_CACHE_TTL_HOURS = 24;

// Query enhancement in-memory cache TTL (24 hours)
const QUERY_ENHANCEMENT_TTL_MS = 24 * 60 * 60 * 1000;

@Injectable()
export class ViralContentService implements OnModuleInit {
  private readonly logger = new Logger(ViralContentService.name, {
    timestamp: true,
  });
  private queryEnhancementCache = new Map<string, { cacheKey: string; searchTerms: string[]; cachedAt: number }>();

  constructor(
    @InjectModel(SavedVideo.name)
    private readonly savedVideoModel: Model<SavedVideo>,
    @InjectModel(ViralContentStorageV2.name)
    private readonly viralContentStorageModel: Model<ViralContentStorageV2>,
    @InjectModel(ViralContentStorageV4.name)
    private readonly viralContentStorageV4Model: Model<ViralContentStorageV4>,
    @InjectModel(User.name)
    private readonly userModel: Model<User>,
    @InjectModel(CustomViralSearchCache.name)
    private readonly customSearchCacheModel: Model<CustomViralSearchCacheDocument>,
    @InjectModel(CustomSearchRateLimit.name)
    private readonly customSearchRateLimitModel: Model<CustomSearchRateLimitDocument>,
    @InjectModel(UserSubscription.name)
    private readonly userSubscriptionModel: Model<UserSubscriptionDocument>,
    private readonly apifyService: ApifyService,
    private readonly ytdlService: YtdlService,
    private readonly viralityCalculatorService: ViralityCalculatorService,
    private readonly relevanceAnalyzerService: RelevanceAnalyzerService,
    private readonly paginationProvider: PaginationProvider,
    private readonly openAIService: OpenAIService,
  ) {}

  /**
   * Lifecycle hook - triggers on application startup (production only)
   * Skipped in development to avoid exhausting API credits
   */
  async onModuleInit() {
    const nodeEnv = process.env.NODE_ENV;

    if (nodeEnv === 'production') {
      this.logger.log(
        '🚀 ViralContentService initialized - triggering initial content fetch (production)',
      );
      // Trigger first fetch immediately on startup (non-blocking)
      this.scheduledViralContentFetch().catch((error) => {
        this.logger.error('Initial viral content fetch failed:', error);
      });
    } else {
      this.logger.log(
        '🚀 ViralContentService initialized - skipping initial fetch (development mode)',
      );
    }
  }

  /**
   * Scheduled task - runs once per week (production only)
   * Cron expression runs every Sunday at midnight UTC
   * In development, cron jobs may still run but we skip the fetch
   */
  @Cron('0 0 * * 0', {
    name: 'viral-content-fetch',
    timeZone: 'UTC',
  })
  async scheduledViralContentFetch() {
    // Only run in production to avoid exhausting API credits during development
    if (process.env.NODE_ENV !== 'production') {
      this.logger.log(
        '⏰ Skipping scheduled viral content fetch (not in production)',
      );
      return;
    }

    this.logger.log('⏰ Scheduled viral content fetch started');
    const startTime = Date.now();

    try {
      const result = await this.fetchAndSaveViralContent();
      const duration = ((Date.now() - startTime) / 1000).toFixed(2);

      this.logger.log(
        `✅ Scheduled viral content fetch completed in ${duration}s - Saved: ${result.data?.saved || 0}, Updated: ${result.data?.updated || 0}`,
      );
    } catch (error) {
      const duration = ((Date.now() - startTime) / 1000).toFixed(2);
      this.logger.error(
        `❌ Scheduled viral content fetch failed after ${duration}s:`,
        error.message,
      );
      throw error;
    }
  }

  private parseViewCount(minViews: string): number {
    const match = minViews.match(/(\d+)([MKmk]?)/);
    if (!match) return 0;

    const num = parseInt(match[1]);
    const suffix = match[2]?.toUpperCase();

    if (suffix === 'M') return num * 1000000;
    if (suffix === 'K') return num * 1000;
    return num;
  }

  /**
   * Maps ISO language codes to MongoDB-supported text search languages.
   * MongoDB supports: da, nl, en, fi, fr, de, hu, it, nb, pt, ro, ru, es, sv, tr
   * Unsupported languages fall back to 'none' (no stemming, but still indexed)
   */
  private getTextSearchLanguage(isoLanguage: string | undefined): string {
    if (!isoLanguage) return 'none';

    const mongoDbLanguageMap: Record<string, string> = {
      da: 'danish',
      nl: 'dutch',
      en: 'english',
      fi: 'finnish',
      fr: 'french',
      de: 'german',
      hu: 'hungarian',
      it: 'italian',
      nb: 'norwegian',
      no: 'norwegian',
      pt: 'portuguese',
      ro: 'romanian',
      ru: 'russian',
      es: 'spanish',
      sv: 'swedish',
      tr: 'turkish',
    };

    const normalized = isoLanguage.toLowerCase().slice(0, 2);
    return mongoDbLanguageMap[normalized] || 'none';
  }

  async toggleSaveVideo(userId: string, videoId: string, isSaved: boolean) {
    try {
      if (!isSaved) {
        return this.removeSavedVideo(userId, videoId);
      }

      // Check if already saved
      const existing = await this.savedVideoModel.findOne({ userId, videoId });
      if (existing) {
        return SerializeHttpError(
          null,
          HttpStatus.BAD_REQUEST,
          VIRAL_CONTENT_ERRORS.ALREADY_SAVED,
        );
      }

      // Get video from viral content storage
      const video = await this.viralContentStorageV4Model.findOne({ videoId });

      if (!video) {
        return SerializeHttpError(
          null,
          HttpStatus.NOT_FOUND,
          VIRAL_CONTENT_ERRORS.VIDEO_NOT_FOUND,
        );
      }

      // Save video — store the complete V4 object
      await this.savedVideoModel.create({
        userId,
        videoId: video.videoId,
        platform: video.platform,
        niches: video.niches,
        title: video.title,
        description: video.description,
        thumbnail: video.thumbnail,
        videoUrl: video.videoUrl,
        url: video.url,
        contentType: video.contentType,
        width: video.width,
        height: video.height,
        views: video.views,
        likes: video.likes,
        shares: video.shares,
        comments: video.comments,
        hashtags: video.hashtags,
        mentions: video.mentions,
        authorName: video.authorName,
        authorUsername: video.authorUsername,
        authorUrl: video.authorUrl,
        authorAvatar: video.authorAvatar,
        authorId: video.authorId,
        authorVerified: video.authorVerified,
        authorFollowersCount: video.authorFollowersCount,
        duration: video.duration,
        publishedAt: video.publishedAt,
        location: video.location,
        category: video.category,
        region: video.region,
        language: video.language,
        musicArtist: video.musicArtist,
        musicTitle: video.musicTitle,
        musicId: video.musicId,
        isSponsored: video.isSponsored,
        isAd: video.isAd,
        searchText: video.searchText,
        platformSpecificData: video.platformSpecificData,
        engagementRate: video.engagementRate,
        viewVelocity: video.viewVelocity,
        viralityMultiplier: video.viralityMultiplier,
        viralityScore: video.viralityScore,
        viralityTier: video.viralityTier,
        metricsCalculatedAt: video.metricsCalculatedAt,
        relevanceScore: video.relevanceScore,
        combinedScore: video.combinedScore,
        isViral: video.isViral,
        isLikelySpam: video.isLikelySpam,
        spamIndicators: video.spamIndicators,
        hashtagCount: video.hashtagCount,
        nicheMatchRatio: video.nicheMatchRatio,
        hashtagDiversityScore: video.hashtagDiversityScore,
        fetchedAt: video.fetchedAt,
      });

      return SerializeHttpResponse(
        null,
        HttpStatus.CREATED,
        VIRAL_CONTENT_SUCCESS.VIDEO_SAVED,
      );
    } catch (error) {
      return SerializeHttpError(
        null,
        HttpStatus.INTERNAL_SERVER_ERROR,
        error.message,
      );
    }
  }

  async removeSavedVideo(userId: string, videoId: string) {
    try {
      const result = await this.savedVideoModel.deleteOne({ userId, videoId });

      if (result.deletedCount === 0) {
        return SerializeHttpError(
          null,
          HttpStatus.NOT_FOUND,
          VIRAL_CONTENT_ERRORS.VIDEO_NOT_FOUND,
        );
      }

      return SerializeHttpResponse(
        null,
        HttpStatus.OK,
        VIRAL_CONTENT_SUCCESS.VIDEO_REMOVED,
      );
    } catch (error) {
      return SerializeHttpError(
        null,
        HttpStatus.INTERNAL_SERVER_ERROR,
        error.message,
      );
    }
  }

  async getSavedVideos(userId: string, page = 1, limit = 20) {
    try {
      const skip = (page - 1) * limit;

      const [savedVideos, totalItems] = await Promise.all([
        this.savedVideoModel
          .find({ userId })
          .sort({ createdAt: -1 })
          .skip(skip)
          .limit(limit)
          .lean(),
        this.savedVideoModel.countDocuments({ userId }),
      ]);

      const videos = savedVideos.map((v) => ({
        ...v,
        isSaved: true,
      }));

      const totalPages = Math.ceil(totalItems / limit);

      return SerializeHttpResponse(
        {
          videos,
          pagination: {
            currentPage: page,
            totalPages,
            totalItems,
            itemsPerPage: limit,
            hasNextPage: page < totalPages,
            hasPrevPage: page > 1,
            nextPage: page < totalPages ? page + 1 : null,
            prevPage: page > 1 ? page - 1 : null,
          },
        },
        HttpStatus.OK,
        VIRAL_CONTENT_SUCCESS.CONTENT_FETCHED,
      );
    } catch (error) {
      return SerializeHttpError(
        null,
        HttpStatus.INTERNAL_SERVER_ERROR,
        error.message,
      );
    }
  }

  async fetchAndSaveViralContent() {
    try {
      this.logger.log(
        `Fetching viral content for niches: ${Scrap_categories.join(', ')}`,
      );

      const allVideos: any[] = [];

      // Step 1: Fetch TikTok videos for ALL niches in ONE call
      this.logger.log('Step 1: Fetching TikTok videos for all niches...');
      const tiktokVideos =
        await this.apifyService.getTikTokVideosByNiches(Scrap_categories);
      this.logger.log(`Fetched ${tiktokVideos.length} TikTok videos total`);
      allVideos.push(...tiktokVideos);

      // Step 2: Fetch Instagram videos for ALL hashtags in ONE call
      this.logger.log('Step 2: Fetching Instagram videos for all hashtags...');
      const instagramVideos =
        await this.apifyService.getInstagramVideosByHashtagsMap(
          hashtag_tags_array,
          Scrap_categories,
        );
      this.logger.log(
        `Fetched ${instagramVideos.length} Instagram videos total`,
      );
      allVideos.push(...instagramVideos);

      // Step 3: Fetch YouTube trending shorts
      this.logger.log('Step 3: Fetching YouTube trending shorts...');
      const youtubeVideos =
        await this.apifyService.getYouTubeTrendingShorts(Scrap_categories);
      this.logger.log(`Fetched ${youtubeVideos.length} YouTube videos total`);
      allVideos.push(...youtubeVideos);

      this.logger.log(`Total videos fetched: ${allVideos.length}`);

      // Save all videos to database (globally, not per user)
      let savedCount = 0;
      let updatedCount = 0;
      let skippedCount = 0;

      for (const video of allVideos) {
        try {
          // Skip only if both videoId and videoUrl are missing (truly unresolvable)
          if (!video.videoId && !video.videoUrl) {
            this.logger.warn(
              `Scraper returned incomplete data — skipping [platform=${video.platform}] videoId=${video.videoId} videoUrl=${video.videoUrl}`,
            );
            skippedCount++;
            continue;
          }
          if (!video.videoId || !video.videoUrl) {
            this.logger.warn(
              `Partial data for [platform=${video.platform}] videoId=${video.videoId} videoUrl=${video.videoUrl} — indexing with available fields`,
            );
          }

          // Log scraper issue but still index — title falls back to description excerpt
          if (!video.title) {
            this.logger.warn(
              `Scraper returned no title for [platform=${video.platform}] videoId=${video.videoId} — indexing with description fallback`,
            );
          }

          // Calculate virality metrics
          const viralityMetrics =
            this.viralityCalculatorService.calculateViralityScore({
              views: video.views || 0,
              likes: video.likes || 0,
              comments: video.comments || 0,
              shares: video.shares || 0,
              publishedAt: video.publishedAt,
              authorFollowerCount: video.authorFollowersCount,
              platform: video.platform,
              contentType: video.contentType,
            });

          // Calculate relevance metrics (for the primary niche if multiple)
          const primaryNiche = Array.isArray(video.niches)
            ? video.niches[0]
            : video.niches;
          const relevanceMetrics =
            this.relevanceAnalyzerService.analyzeContentRelevance(
              {
                title: video.title,
                description: video.description,
                hashtags: video.hashtags,
                views: video.views,
                likes: video.likes,
                comments: video.comments,
              },
              primaryNiche,
            );

          // Calculate hashtag analysis
          const hashtagAnalysis = this.relevanceAnalyzerService.analyzeHashtags(
            video.hashtags || [],
            primaryNiche,
          );

          // Calculate combined score
          const finalScore = this.relevanceAnalyzerService.calculateFinalScore(
            viralityMetrics.viralityScore,
            {
              title: video.title,
              description: video.description,
              hashtags: video.hashtags,
              views: video.views,
              likes: video.likes,
              comments: video.comments,
            },
            primaryNiche,
          );

          // CONTENT-BASED NICHE VALIDATION
          // Detect hashtag exploitation: content claims a niche via hashtag but actual content doesn't match
          // This is critical for Instagram where #education might be used on irrelevant content
          let isNicheMismatch = false;
          const spamIndicators = [...relevanceMetrics.spamIndicators];

          // If title has NO relevance to niche AND description has very low relevance
          // This means the content doesn't actually match the claimed niche
          if (
            relevanceMetrics.titleRelevance === 0 &&
            relevanceMetrics.descriptionRelevance < 0.15
          ) {
            isNicheMismatch = true;
            if (!spamIndicators.includes('niche_content_mismatch')) {
              spamIndicators.push('niche_content_mismatch');
            }
          }

          // Additional check: if hashtag relevance is high but content relevance is very low
          // This indicates hashtag stuffing/exploitation
          if (
            relevanceMetrics.hashtagRelevance > 0.2 &&
            relevanceMetrics.titleRelevance === 0 &&
            relevanceMetrics.descriptionRelevance < 0.1
          ) {
            isNicheMismatch = true;
            if (!spamIndicators.includes('hashtag_exploitation')) {
              spamIndicators.push('hashtag_exploitation');
            }
          }

          // Mark as spam if niche mismatch detected or already flagged by relevance analyzer
          const isLikelySpam = relevanceMetrics.isLikelySpam || isNicheMismatch;

          // Get platform-specific minimum thresholds
          const platformThresholds =
            MINIMUM_STORAGE_THRESHOLDS[video.platform] ||
            MINIMUM_STORAGE_THRESHOLDS.default;

          // Filter out low-engagement content before storage
          // For platforms where views are unreliable (e.g., Instagram), use likes as primary metric
          const meetsViewsThreshold = platformThresholds.requireViews
            ? (video.views || 0) >= platformThresholds.minViews
            : (video.views || 0) >= platformThresholds.minViews ||
              (video.likes || 0) >= platformThresholds.minLikes;

          const meetsMinimumThreshold =
            meetsViewsThreshold &&
            (video.likes || 0) >= platformThresholds.minLikes;

          if (!meetsMinimumThreshold) {
            this.logger.debug(
              `Skipping low-engagement video ${video.videoId}: views=${video.views}, likes=${video.likes}`,
            );
            skippedCount++;
            continue;
          }

          // Filter YouTube videos by duration (shorts only - max 180 seconds)
          // YouTube extended Shorts to 3 minutes in 2024
          // TikTok and Instagram are inherently short-form, so no duration filter needed
          if (video.platform === 'youtube' && (video.duration || 0) > 180) {
            this.logger.debug(
              `Skipping long YouTube video ${video.videoId}: duration=${video.duration}s (max 180s for shorts)`,
            );
            skippedCount++;
            continue;
          }

          // Videos already have niches array from the actors
          const existingVideo = await this.viralContentStorageV4Model.findOne({
            videoId: video.videoId,
          });

          if (existingVideo) {
            // Update existing video and merge niches
            await this.viralContentStorageV4Model.updateOne(
              { videoId: video.videoId },
              {
                $set: {
                  views: video.views,
                  likes: video.likes,
                  shares: video.shares,
                  comments: video.comments,
                  fetchedAt: new Date(),
                  // Virality metrics
                  engagementRate: viralityMetrics.engagementRate,
                  viewVelocity: viralityMetrics.viewVelocity,
                  viralityMultiplier: viralityMetrics.viralityMultiplier,
                  viralityScore: viralityMetrics.viralityScore,
                  isViral: viralityMetrics.isViral,
                  viralityTier: viralityMetrics.viralityTier,
                  metricsCalculatedAt: new Date(),
                  // Relevance metrics (using enhanced validation)
                  relevanceScore: relevanceMetrics.overallRelevance,
                  combinedScore: isLikelySpam ? 0 : finalScore.combinedScore, // Zero score if spam
                  isLikelySpam: isLikelySpam,
                  spamIndicators: spamIndicators,
                  // Hashtag analysis
                  hashtagCount: hashtagAnalysis.totalHashtags,
                  nicheMatchRatio: hashtagAnalysis.nicheMatchRatio,
                  hashtagDiversityScore: hashtagAnalysis.hashtagDiversityScore,
                },
                $addToSet: {
                  niches: {
                    $each: Array.isArray(video.niches)
                      ? video.niches
                      : [video.niches],
                  },
                },
              },
            );
            updatedCount++;
          } else {
            // Insert new video
            await this.viralContentStorageV4Model.create({
              ...video,
              fetchedAt: new Date(),
              // Map language to MongoDB-supported text search language
              textSearchLanguage: this.getTextSearchLanguage(video.language),
              // Virality metrics
              engagementRate: viralityMetrics.engagementRate,
              viewVelocity: viralityMetrics.viewVelocity,
              viralityMultiplier: viralityMetrics.viralityMultiplier,
              viralityScore: viralityMetrics.viralityScore,
              isViral: viralityMetrics.isViral,
              viralityTier: viralityMetrics.viralityTier,
              metricsCalculatedAt: new Date(),
              // Relevance metrics (using enhanced validation)
              relevanceScore: relevanceMetrics.overallRelevance,
              combinedScore: isLikelySpam ? 0 : finalScore.combinedScore, // Zero score if spam
              isLikelySpam: isLikelySpam,
              spamIndicators: spamIndicators,
              // Hashtag analysis
              hashtagCount: hashtagAnalysis.totalHashtags,
              nicheMatchRatio: hashtagAnalysis.nicheMatchRatio,
              hashtagDiversityScore: hashtagAnalysis.hashtagDiversityScore,
            });
            savedCount++;
          }
        } catch (error) {
          this.logger.error(`Error saving video ${video.videoId}:`, error);
          skippedCount++;
        }
      }

      this.logger.log(
        `Saved ${savedCount} new videos, updated ${updatedCount}, skipped ${skippedCount}`,
      );

      return SerializeHttpResponse(
        {
          totalFetched: allVideos.length,
          saved: savedCount,
          updated: updatedCount,
          skipped: skippedCount,
          niches: Scrap_categories,
          nichesCount: Scrap_categories.length,
        },
        HttpStatus.OK,
        VIRAL_CONTENT_SUCCESS.CONTENT_FETCHED_AND_SAVED,
      );
    } catch (error) {
      this.logger.error('Error fetching and saving viral content:', error);
      return SerializeHttpError(
        null,
        HttpStatus.INTERNAL_SERVER_ERROR,
        error.message as string,
      );
    }
  }

  async fetchAndSaveYouTubeContent() {
    try {
      this.logger.log('Fetching YouTube trending shorts...');
      const startTime = Date.now();

      const videos = await this.apifyService.getYouTubeTrendingShorts(Scrap_categories);
      this.logger.log(`Fetched ${videos.length} YouTube trending shorts`);

      let savedCount = 0;
      let updatedCount = 0;
      let skippedCount = 0;

      for (const video of videos) {
        try {
          if (!video.videoId && !video.videoUrl) {
            this.logger.warn(
              `Scraper returned incomplete YouTube data — skipping videoId=${video.videoId}`,
            );
            skippedCount++;
            continue;
          }
          if (!video.videoId || !video.videoUrl) {
            this.logger.warn(
              `Partial YouTube data videoId=${video.videoId} videoUrl=${video.videoUrl} — indexing with available fields`,
            );
          }

          if (!video.title) {
            this.logger.warn(
              `No title for YouTube video ${video.videoId} — indexing with description fallback`,
            );
          }

          if (video.platform === 'youtube' && (video.duration || 0) > 180) {
            skippedCount++;
            continue;
          }

          const platformThresholds = MINIMUM_STORAGE_THRESHOLDS['youtube'];
          const meetsThreshold =
            (video.views || 0) >= platformThresholds.minViews &&
            (video.likes || 0) >= platformThresholds.minLikes;

          if (!meetsThreshold) {
            this.logger.debug(
              `Skipping low-engagement YouTube video ${video.videoId}: views=${video.views}, likes=${video.likes}`,
            );
            skippedCount++;
            continue;
          }

          const viralityMetrics = this.viralityCalculatorService.calculateViralityScore({
            views: video.views || 0,
            likes: video.likes || 0,
            comments: video.comments || 0,
            shares: video.shares || 0,
            publishedAt: video.publishedAt,
            authorFollowerCount: video.authorFollowersCount,
            platform: video.platform,
            contentType: video.contentType,
          });

          const relevanceMetrics = this.relevanceAnalyzerService.analyzeContentRelevance(
            { title: video.title, description: video.description, hashtags: video.hashtags, views: video.views, likes: video.likes, comments: video.comments },
            video.niches[0],
          );

          const hashtagAnalysis = this.relevanceAnalyzerService.analyzeHashtags(video.hashtags || [], video.niches[0]);
          const finalScore = this.relevanceAnalyzerService.calculateFinalScore(
            viralityMetrics.viralityScore,
            { title: video.title, description: video.description, hashtags: video.hashtags, views: video.views, likes: video.likes, comments: video.comments },
            video.niches[0],
          );

          const existing = await this.viralContentStorageV4Model.findOne({ videoId: video.videoId });

          if (existing) {
            await this.viralContentStorageV4Model.updateOne(
              { videoId: video.videoId },
              {
                $set: {
                  views: video.views, likes: video.likes, shares: video.shares, comments: video.comments,
                  fetchedAt: new Date(),
                  engagementRate: viralityMetrics.engagementRate,
                  viewVelocity: viralityMetrics.viewVelocity,
                  viralityMultiplier: viralityMetrics.viralityMultiplier,
                  viralityScore: viralityMetrics.viralityScore,
                  isViral: viralityMetrics.isViral,
                  viralityTier: viralityMetrics.viralityTier,
                  metricsCalculatedAt: new Date(),
                  relevanceScore: relevanceMetrics.overallRelevance,
                  combinedScore: finalScore.combinedScore,
                  isLikelySpam: relevanceMetrics.isLikelySpam,
                  spamIndicators: relevanceMetrics.spamIndicators,
                  hashtagCount: hashtagAnalysis.totalHashtags,
                  nicheMatchRatio: hashtagAnalysis.nicheMatchRatio,
                  hashtagDiversityScore: hashtagAnalysis.hashtagDiversityScore,
                },
              },
            );
            updatedCount++;
          } else {
            await this.viralContentStorageV4Model.create({
              ...video,
              fetchedAt: new Date(),
              textSearchLanguage: this.getTextSearchLanguage(video.language),
              engagementRate: viralityMetrics.engagementRate,
              viewVelocity: viralityMetrics.viewVelocity,
              viralityMultiplier: viralityMetrics.viralityMultiplier,
              viralityScore: viralityMetrics.viralityScore,
              isViral: viralityMetrics.isViral,
              viralityTier: viralityMetrics.viralityTier,
              metricsCalculatedAt: new Date(),
              relevanceScore: relevanceMetrics.overallRelevance,
              combinedScore: finalScore.combinedScore,
              isLikelySpam: relevanceMetrics.isLikelySpam,
              spamIndicators: relevanceMetrics.spamIndicators,
              hashtagCount: hashtagAnalysis.totalHashtags,
              nicheMatchRatio: hashtagAnalysis.nicheMatchRatio,
              hashtagDiversityScore: hashtagAnalysis.hashtagDiversityScore,
            });
            savedCount++;
          }
        } catch (error) {
          this.logger.error(`Error saving YouTube video ${video.videoId}:`, error);
          skippedCount++;
        }
      }

      const duration = ((Date.now() - startTime) / 1000).toFixed(2);
      this.logger.log(`YouTube fetch done in ${duration}s — saved: ${savedCount}, updated: ${updatedCount}, skipped: ${skippedCount}`);

      return SerializeHttpResponse(
        { totalFetched: videos.length, saved: savedCount, updated: updatedCount, skipped: skippedCount },
        HttpStatus.OK,
        VIRAL_CONTENT_SUCCESS.CONTENT_FETCHED_AND_SAVED,
      );
    } catch (error) {
      this.logger.error('Error fetching YouTube content:', error);
      return SerializeHttpError(null, HttpStatus.INTERNAL_SERVER_ERROR, error.message as string);
    }
  }

  async getViralContentByNiches(userId: string, filters: ContentFiltersDto) {
    try {
      const {
        platform,
        search,
        duration,
        minViews,
        maxViews,
        niches,
        minViralityScore,
        viralityTier,
        minEngagementRate,
        maxAgeHours,
        excludeSpam,
      } = filters;

      // Pagination params with defaults
      const page = filters.page ?? 1;
      const limit = filters.limit ?? 10;
      const skip = (page - 1) * limit;

      this.logger.log(
        `Getting viral content for user ${userId} with filters:`,
        filters,
      );

      // Start fetching user niches and saved videos in parallel
      const userNichesPromise =
        niches && niches.length > 0
          ? Promise.resolve(niches)
          : this.userModel
              .findById(userId)
              .select('contentNiches')
              .lean()
              .then((user) => {
                if (
                  user &&
                  user.contentNiches &&
                  user.contentNiches.length > 0
                ) {
                  return user.contentNiches as string[];
                }
                return null;
              });

      const savedVideosPromise = this.savedVideoModel
        .find({ userId })
        .select('videoId')
        .lean();

      // Wait for user niches first (needed for main query)
      const userNiches = await userNichesPromise;
      if (!userNiches) {
        return SerializeHttpError(
          null,
          HttpStatus.BAD_REQUEST,
          'No niches found. Please provide niches or save them in your profile.',
        );
      }

      // Build single combined match stage for better index usage
      const matchConditions: any = {
        niches: { $in: userNiches },
        // Exclude long YouTube videos (>180s) — YouTube extended Shorts to 3 minutes in 2024
        $nor: [{ platform: 'youtube', duration: { $gt: 180 } }],
      };

      // Platform filter
      if (platform && platform !== Platform.ALL) {
        matchConditions.platform = platform;
      }

      // Spam filter (default: exclude spam)
      if (excludeSpam !== false) {
        matchConditions.isLikelySpam = { $ne: true };
      }

      // Duration filter
      if (duration) {
        if (duration === '1-10') {
          matchConditions.duration = { $gte: 1, $lte: 10 };
        } else if (duration === '10-20') {
          matchConditions.duration = { $gt: 10, $lte: 20 };
        } else if (duration === '20-30') {
          matchConditions.duration = { $gt: 20, $lte: 30 };
        } else if (duration === '30+') {
          matchConditions.duration = { $gt: 30 };
        }
      }

      // Views range filter
      if (minViews || maxViews) {
        const viewsCondition: any = {};
        if (minViews) {
          const minViewsNum = this.parseViewCount(minViews);
          if (minViewsNum > 0) viewsCondition.$gte = minViewsNum;
        }
        if (maxViews) {
          const maxViewsNum = this.parseViewCount(maxViews);
          if (maxViewsNum > 0) viewsCondition.$lte = maxViewsNum;
        }
        if (Object.keys(viewsCondition).length > 0) {
          matchConditions.views = viewsCondition;
        }
      }

      // Virality filters
      if (minViralityScore !== undefined && minViralityScore !== null) {
        matchConditions.viralityScore = { $gte: minViralityScore };
      }

      if (viralityTier) {
        matchConditions.viralityTier = viralityTier;
      }

      if (minEngagementRate !== undefined && minEngagementRate !== null) {
        matchConditions.engagementRate = { $gte: minEngagementRate };
      }

      // Max age filter
      if (maxAgeHours) {
        const cutoffDate = new Date();
        cutoffDate.setHours(cutoffDate.getHours() - maxAgeHours);
        matchConditions.publishedAt = { $gte: cutoffDate };
      }

      // Build aggregation pipeline
      const pipeline: PipelineStage[] = [];

      // Use text search if search term provided (uses text index)
      if (search) {
        pipeline.push({
          $match: {
            $text: { $search: search },
            ...matchConditions,
          },
        });
      } else {
        pipeline.push({ $match: matchConditions });
      }

      // Always sort by views for /by-niches endpoint.
      const sortStage: Record<string, 1 | -1> = {
        views: -1,
        publishedAt: -1,
        combinedScore: -1,
      };

      // Project only needed fields to reduce data transfer
      const projectStage = {
        $project: {
          videoId: 1,
          platform: 1,
          niches: 1,
          title: 1,
          description: 1,
          thumbnail: 1,
          videoUrl: 1,
          url: 1,
          contentType: 1,
          duration: 1,
          views: 1,
          likes: 1,
          shares: 1,
          comments: 1,
          hashtags: 1,
          authorName: 1,
          authorUsername: 1,
          authorUrl: 1,
          authorVerified: 1,
          authorFollowersCount: 1,
          publishedAt: 1,
          category: 1,
          region: 1,
          musicArtist: 1,
          musicTitle: 1,
          engagementRate: 1,
          viralityScore: 1,
          viralityTier: 1,
          combinedScore: 1,
          isViral: 1,
          fetchedAt: 1,
        },
      };

      // Use $facet to get count and data in single query
      pipeline.push({
        $facet: {
          metadata: [{ $count: 'totalItems' }],
          data: [
            { $sort: sortStage },
            { $skip: skip },
            { $limit: limit },
            projectStage,
          ],
        },
      });

      // Execute aggregation
      const [result] = await this.viralContentStorageV4Model.aggregate(pipeline);

      const totalItems = result.metadata[0]?.totalItems || 0;
      const videos = result.data || [];

      this.logger.log(
        `Found ${totalItems} total videos, returning page ${page} with ${videos.length} videos`,
      );

      // Wait for saved videos query (started earlier in parallel)
      const savedVideos = await savedVideosPromise;
      const savedVideoIds = new Set(savedVideos.map((v) => v.videoId));

      // Add isSaved flag to each video
      const videosWithSavedFlag = videos.map((video: any) => ({
        ...video,
        isSaved: savedVideoIds.has(video.videoId),
      }));

      // Calculate pagination metadata
      const totalPages = Math.ceil(totalItems / limit);
      const hasNextPage = page < totalPages;
      const hasPrevPage = page > 1;

      return SerializeHttpResponse(
        {
          videos: videosWithSavedFlag,
          pagination: {
            currentPage: page,
            totalPages,
            totalItems,
            itemsPerPage: limit,
            hasNextPage,
            hasPrevPage,
            nextPage: hasNextPage ? page + 1 : null,
            prevPage: hasPrevPage ? page - 1 : null,
          },
          niches: userNiches,
        },
        HttpStatus.OK,
        VIRAL_CONTENT_SUCCESS.CONTENT_FETCHED,
      );
    } catch (error) {
      this.logger.error('Error getting viral content by niches:', error);
      return SerializeHttpError(
        null,
        HttpStatus.INTERNAL_SERVER_ERROR,
        error.message,
      );
    }
  }

  /**
   * Convert YouTube duration format (HH:MM:SS) to seconds
   */
  private parseDuration(duration: string): number {
    if (!duration) return 0;
    const parts = duration.split(':').map(Number);
    if (parts.length === 3) {
      return parts[0] * 3600 + parts[1] * 60 + parts[2];
    } else if (parts.length === 2) {
      return parts[0] * 60 + parts[1];
    }
    return parts[0] || 0;
  }

  /**
   * Extract region from location string
   */
  private extractRegion(location: string): string | null {
    if (!location) return null;
    const locationUpper = location.toUpperCase();

    // Common region patterns
    const regionMap: Record<string, string> = {
      UK: 'UK',
      'UNITED KINGDOM': 'UK',
      US: 'US',
      USA: 'US',
      'UNITED STATES': 'US',
      RSA: 'RSA',
      'SOUTH AFRICA': 'RSA',
      CA: 'CA',
      CANADA: 'CA',
      AU: 'AU',
      AUSTRALIA: 'AU',
      IN: 'IN',
      INDIA: 'IN',
    };

    for (const [key, value] of Object.entries(regionMap)) {
      if (locationUpper.includes(key)) {
        return value;
      }
    }

    return null;
  }

  /**
   * Normalize hashtags
   */
  private normalizeHashtags(hashtags: any[]): string[] {
    if (!Array.isArray(hashtags)) return [];
    return hashtags
      .map((tag) => {
        if (typeof tag === 'string') {
          return tag.replace('#', '').toLowerCase().trim();
        }
        if (tag && typeof tag === 'object' && tag.name) {
          return tag.name.replace('#', '').toLowerCase().trim();
        }
        return null;
      })
      .filter((tag) => tag && tag.length > 0);
  }

  /**
   * Extract category from Instagram inputUrl
   */
  private extractCategoryFromUrl(inputUrl: string): string {
    if (!inputUrl) return 'Unknown';
    const match = inputUrl.match(/\/tags\/([^/]+)/);
    return match ? match[1] : 'Unknown';
  }

  /**
   * Import YouTube data
   */
  async importYouTubeData(
    filePath: string,
  ): Promise<{ imported: number; errors: number; errorDetails: any[] }> {
    const fileContent = fs.readFileSync(filePath, 'utf-8');
    const data = JSON.parse(fileContent);

    let imported = 0;
    let errors = 0;
    const errorDetails: any[] = [];

    for (const item of data) {
      try {
        // Skip items without valid IDs
        if (!item.id) {
          errors++;
          errorDetails.push({
            id: 'unknown',
            platform: 'youtube',
            error: 'Missing video ID',
            item: item,
          });
          continue;
        }

        const hashtags = this.normalizeHashtags(
          item.hashtags ||
            item.descriptionLinks?.map((link: any) => link.text) ||
            [],
        );

        const searchText = [item.title, ...hashtags]
          .filter(Boolean)
          .join(' ')
          .toLowerCase();

        const region = this.extractRegion(item.location);

        // Parse date safely
        let publishedAt: Date | null = null;
        if (item.date) {
          const parsedDate = new Date(item.date);
          if (!isNaN(parsedDate.getTime())) {
            publishedAt = parsedDate;
          }
        }

        // Skip items without valid dates
        if (!publishedAt) {
          this.logger.error(`Skipping YouTube item ${item.id}: Invalid date`);
          errors++;
          errorDetails.push({
            id: item.id,
            platform: 'youtube',
            error: `Invalid date: ${item.date}`,
            item: item,
          });
          continue;
        }

        const contentType =
          item.type === 'shorts' ? ContentType.SHORT : ContentType.VIDEO;

        const viralContent = {
          videoId: item.id,
          platform: SocialPlatform.YOUTUBE,
          niches: [item.input || 'Unknown'],
          title: item.title || '',
          description: item.text || null,
          thumbnail: item.thumbnailUrl,
          videoUrl: item.url,
          url: item.url,
          contentType: contentType,
          duration: this.parseDuration(item.duration),
          views: item.viewCount || 0,
          likes: item.likes || 0,
          comments: item.commentsCount || 0,
          publishedAt: publishedAt,
          category: item.input || 'Unknown',
          language: item.language || null,
          textSearchLanguage: this.getTextSearchLanguage(item.language),
          location: item.location || null,
          region: region,
          authorName: item.channelName || '',
          authorUsername: item.channelUsername,
          authorUrl: item.channelUrl,
          authorId: item.channelId,
          authorFollowersCount: item.numberOfSubscribers,
          hashtags: hashtags,
          searchText: searchText,
          isSponsored: item.isPaidContent || false,
          platformSpecificData: {
            isMonetized: item.isMonetized,
            isMembersOnly: item.isMembersOnly,
            commentsTurnedOff: item.commentsTurnedOff,
            translatedTitle: item.translatedTitle,
            translatedText: item.translatedText,
          },
        };

        await this.viralContentStorageV4Model.findOneAndUpdate(
          { videoId: item.id },
          viralContent,
          { upsert: true, new: true },
        );

        imported++;
      } catch (error) {
        this.logger.error(
          `Error importing YouTube item ${item?.id || 'unknown'}:`,
          error.message,
        );
        errors++;
        errorDetails.push({
          id: item?.id || 'unknown',
          platform: 'youtube',
          error: error.message,
        });
      }
    }

    return { imported, errors, errorDetails };
  }

  /**
   * Import Instagram data
   */
  async importInstagramData(
    filePath: string,
  ): Promise<{ imported: number; errors: number; errorDetails: any[] }> {
    const fileContent = fs.readFileSync(filePath, 'utf-8');
    const data = JSON.parse(fileContent);

    let imported = 0;
    let errors = 0;
    const errorDetails: any[] = [];

    for (const item of data) {
      try {
        // Skip items without valid IDs
        if (!item.id) {
          errors++;
          errorDetails.push({
            id: 'unknown',
            platform: 'instagram',
            error: 'Missing video ID',
            item: item,
          });
          continue;
        }

        const hashtags = this.normalizeHashtags(item.hashtags || []);
        const category = this.extractCategoryFromUrl(item.inputUrl);

        const searchText = [item.caption, ...hashtags]
          .filter(Boolean)
          .join(' ')
          .toLowerCase();

        const region = this.extractRegion(item.locationName);

        // Parse date safely
        let publishedAt: Date | null = null;
        if (item.timestamp) {
          const parsedDate = new Date(item.timestamp);
          if (!isNaN(parsedDate.getTime())) {
            publishedAt = parsedDate;
          }
        }

        // Skip items without valid dates
        if (!publishedAt) {
          this.logger.error(`Skipping Instagram item ${item.id}: Invalid date`);
          errors++;
          errorDetails.push({
            id: item.id,
            platform: 'instagram',
            error: `Invalid date: ${item.timestamp}`,
          });
          continue;
        }

        const contentType =
          item.productType === 'clips'
            ? ContentType.REEL
            : item.type === 'Video'
              ? ContentType.VIDEO
              : item.type === 'Photo'
                ? ContentType.PHOTO
                : ContentType.VIDEO;

        const viralContent = {
          videoId: item.id,
          platform: SocialPlatform.INSTAGRAM,
          niches: [category],
          title: item.caption || '',
          thumbnail: item.displayUrl,
          videoUrl: item.videoUrl || item.displayUrl,
          url: item.url,
          contentType: contentType,
          width: item.dimensionsWidth,
          height: item.dimensionsHeight,
          duration: item.videoDuration || 0,
          views: item.videoPlayCount || item.igPlayCount || 0,
          likes: item.likesCount > 0 ? item.likesCount : 0,
          comments: item.commentsCount || 0,
          publishedAt: publishedAt,
          category: category,
          language: item.language || null,
          textSearchLanguage: this.getTextSearchLanguage(item.language),
          location: item.locationName || null,
          region: region,
          authorName: item.ownerUsername || item.ownerFullName || '',
          authorUsername: item.ownerUsername,
          authorId: item.ownerId,
          hashtags: hashtags,
          mentions: item.mentions || [],
          musicArtist: item.musicInfo?.artist_name,
          musicTitle: item.musicInfo?.song_name,
          musicId: item.musicInfo?.audio_id,
          searchText: searchText,
          platformSpecificData: {
            shortCode: item.shortCode,
            locationId: item.locationId,
            reshareCount: item.reshareCount,
          },
        };

        await this.viralContentStorageV4Model.findOneAndUpdate(
          { videoId: item.id },
          viralContent,
          { upsert: true, new: true },
        );

        imported++;
      } catch (error) {
        this.logger.error(
          `Error importing Instagram item ${item?.id || 'unknown'}:`,
          error.message,
        );
        errors++;
        errorDetails.push({
          id: item?.id || 'unknown',
          platform: 'instagram',
          error: error.message,
        });
      }
    }

    return { imported, errors, errorDetails };
  }

  /**
   * Import TikTok data
   */
  async importTikTokData(
    filePath: string,
  ): Promise<{ imported: number; errors: number; errorDetails: any[] }> {
    const fileContent = fs.readFileSync(filePath, 'utf-8');
    const data = JSON.parse(fileContent);

    let imported = 0;
    let errors = 0;
    const errorDetails: any[] = [];

    // Valid language codes for MongoDB text index
    const validLanguages = [
      'da',
      'nl',
      'en',
      'fi',
      'fr',
      'de',
      'hu',
      'it',
      'nb',
      'pt',
      'ro',
      'ru',
      'es',
      'sv',
      'tr',
    ];

    for (const item of data) {
      try {
        // Skip items without valid IDs
        if (!item.id) {
          errors++;
          errorDetails.push({
            id: 'unknown',
            platform: 'tiktok',
            error: 'Missing video ID',
            item: item,
          });
          continue;
        }

        const hashtags = this.normalizeHashtags(item.hashtags || []);

        const searchText = [item.text, ...hashtags]
          .filter(Boolean)
          .join(' ')
          .toLowerCase();

        // Parse date safely
        let publishedAt: Date | null = null;
        if (item.createTimeISO) {
          const parsedDate = new Date(item.createTimeISO);
          if (!isNaN(parsedDate.getTime())) {
            publishedAt = parsedDate;
          }
        }

        // Skip items without valid dates
        if (!publishedAt) {
          this.logger.error(`Skipping TikTok item ${item.id}: Invalid date`);
          errors++;
          errorDetails.push({
            id: item.id,
            platform: 'tiktok',
            error: `Invalid date: ${item.createTimeISO}`,
          });
          continue;
        }

        const contentType = item.isSlideshow
          ? ContentType.SLIDESHOW
          : ContentType.VIDEO;

        // Build viral content object, conditionally adding language field
        const viralContent: any = {
          videoId: item.id,
          platform: SocialPlatform.TIKTOK,
          niches: [item.input || 'Unknown'],
          title: item.text || '',
          thumbnail: item.videoMeta?.coverUrl,
          videoUrl: item.webVideoUrl,
          url: item.webVideoUrl,
          contentType: contentType,
          width: item.videoMeta?.width,
          height: item.videoMeta?.height,
          duration: item.videoMeta?.duration || 0,
          views: item.playCount || 0,
          likes: item.diggCount || 0,
          shares: item.shareCount || 0,
          comments: item.commentCount || 0,
          publishedAt: publishedAt,
          category: item.input || 'Unknown',
          authorName: item.authorMeta?.nickName || item.authorMeta?.name || '',
          authorUsername: item.authorMeta?.name,
          authorUrl: item.authorMeta?.profileUrl,
          authorId: item.authorMeta?.id,
          authorVerified: item.authorMeta?.verified || false,
          authorFollowersCount: item.authorMeta?.fans,
          hashtags: hashtags,
          mentions: item.mentions || [],
          musicArtist: item.musicMeta?.musicAuthor,
          musicTitle: item.musicMeta?.musicName,
          musicId: item.musicMeta?.musicId,
          searchText: searchText,
          isAd: item.isAd || false,
          isSponsored: item.isSponsored || false,
          platformSpecificData: {
            collectCount: item.collectCount,
            repostCount: item.repostCount,
            searchHashtag: item.searchHashtag,
          },
        };

        // Only add language field if it's valid
        if (item.textLanguage && validLanguages.includes(item.textLanguage)) {
          viralContent.language = item.textLanguage;
        }
        // Always set textSearchLanguage for MongoDB text index compatibility
        viralContent.textSearchLanguage = this.getTextSearchLanguage(
          item.textLanguage,
        );

        await this.viralContentStorageV4Model.findOneAndUpdate(
          { videoId: item.id },
          viralContent,
          { upsert: true, new: true },
        );

        imported++;
      } catch (error) {
        this.logger.error(
          `Error importing TikTok item ${item?.id || 'unknown'}:`,
          error.message,
        );
        errors++;
        errorDetails.push({
          id: item?.id || 'unknown',
          platform: 'tiktok',
          error: error.message,
        });
      }
    }

    return { imported, errors, errorDetails };
  }

  /**
   * Import all data from JSON files
   */
  async importAllSocialContentData(): Promise<any> {
    const basePath = process.cwd();

    this.logger.log('Starting social content import...');

    const results: {
      youtube: { imported: number; errors: number; errorDetails: any[] };
      instagram: { imported: number; errors: number; errorDetails: any[] };
      tiktok: { imported: number; errors: number; errorDetails: any[] };
    } = {
      youtube: { imported: 0, errors: 0, errorDetails: [] },
      instagram: { imported: 0, errors: 0, errorDetails: [] },
      tiktok: { imported: 0, errors: 0, errorDetails: [] },
    };

    try {
      // Import YouTube
      this.logger.log('Importing YouTube data...');
      const youtubePath = path.join(basePath, 'youtube-scraper.json');
      if (fs.existsSync(youtubePath)) {
        const youtubeResult = await this.importYouTubeData(youtubePath);
        results.youtube = youtubeResult;
        this.logger.log(
          `YouTube: ${results.youtube.imported} imported, ${results.youtube.errors} errors`,
        );
        if (results.youtube.errors > 0) {
          this.logger.log('YouTube errors:', results.youtube.errorDetails);
        }
      } else {
        this.logger.log('YouTube file not found');
      }

      // Import Instagram
      this.logger.log('Importing Instagram data...');
      const instagramPath = path.join(basePath, 'instagram-scraper.json');
      if (fs.existsSync(instagramPath)) {
        const instagramResult = await this.importInstagramData(instagramPath);
        results.instagram = instagramResult;
        this.logger.log(
          `Instagram: ${results.instagram.imported} imported, ${results.instagram.errors} errors`,
        );
        if (results.instagram.errors > 0) {
          this.logger.log('Instagram errors:', results.instagram.errorDetails);
        }
      } else {
        this.logger.log('Instagram file not found');
      }

      // Import TikTok
      this.logger.log('Importing TikTok data...');
      const tiktokPath = path.join(basePath, 'tiktok-scraper.json');
      if (fs.existsSync(tiktokPath)) {
        const tiktokResult = await this.importTikTokData(tiktokPath);
        results.tiktok = tiktokResult;
        this.logger.log(
          `TikTok: ${results.tiktok.imported} imported, ${results.tiktok.errors} errors`,
        );
        if (results.tiktok.errors > 0) {
          this.logger.log('TikTok errors:', results.tiktok.errorDetails);
        }
      } else {
        this.logger.log('TikTok file not found');
      }

      const totalImported =
        results.youtube.imported +
        results.instagram.imported +
        results.tiktok.imported;
      const totalErrors =
        results.youtube.errors +
        results.instagram.errors +
        results.tiktok.errors;

      this.logger.log('Import completed!');
      this.logger.log(`Total imported: ${totalImported}`);
      this.logger.log(`Total errors: ${totalErrors}`);

      return SerializeHttpResponse(
        {
          success: true,
          results,
          totalImported,
          totalErrors,
        },
        HttpStatus.OK,
        VIRAL_CONTENT_SUCCESS.CONTENT_FETCHED_AND_SAVED,
      );
    } catch (error) {
      this.logger.error('Error during import:', error);
      return SerializeHttpError(
        null,
        HttpStatus.INTERNAL_SERVER_ERROR,
        error.message,
      );
    }
  }

  /**
   * Get a direct download link for a video URL
   * Returns the download URL and platform information
   * Uses yt-dlp for ALL platforms (YouTube, Instagram, TikTok) - 100% FREE!
   */
  async getVideoDownloadLink(url: string): Promise<{
    downloadUrl: string;
    platform: string;
    filename: string;
  }> {
    try {
      this.logger.log(`Processing download link for URL: ${url}`);

      let platform = '';
      if (url.includes('youtube.com') || url.includes('youtu.be')) {
        platform = 'youtube';
      } else if (url.includes('instagram.com')) {
        platform = 'instagram';
      } else if (url.includes('tiktok.com')) {
        platform = 'tiktok';
      } else {
        throw new Error('Unsupported platform or invalid URL');
      }

      // Generate a filename based on platform and timestamp
      const timestamp = Date.now();
      const filename = `${platform}_video_${timestamp}.mp4`;

      // Get the download URL using yt-dlp for all platforms
      // YouTube, Instagram, and TikTok all use yt-dlp - completely free!
      this.logger.log(
        `Requesting download URL from ytdl service for ${platform}...`,
      );

      const downloadUrl = await this.ytdlService.getVideoDownloadUrl(
        url,
        platform,
      );

      if (!downloadUrl) {
        throw new Error(
          `Could not extract download URL for this ${platform} video. ` +
            `This might be due to: video being private, region-locked, age-restricted, ` +
            `or ${platform} updating their API. Try updating yt-dlp: npm update youtube-dl-exec`,
        );
      }

      this.logger.log(`Successfully got download URL for ${platform} video`);
      this.logger.log(`Download URL length: ${downloadUrl.length} characters`);

      return { downloadUrl, platform, filename };
    } catch (error) {
      this.logger.error(`Error in getVideoDownloadLink: ${error.message}`);
      throw error;
    }
  }

  /**
   * Stream video directly through yt-dlp without URL extraction
   * This method bypasses URL expiration issues by streaming directly from yt-dlp
   */
  async streamVideoDirectly(url: string, platform: string) {
    try {
      this.logger.log(`Starting direct video stream for ${platform}: ${url}`);
      return await this.ytdlService.streamVideoDirectly(url, platform);
    } catch (error) {
      this.logger.error(`Error in streamVideoDirectly: ${error.message}`);
      throw error;
    }
  }

  /**
   * Get video URL using cobalt.tools API (fallback when yt-dlp fails)
   */
  async getVideoUrlViaCobalt(url: string) {
    try {
      this.logger.log(`Using cobalt.tools for: ${url}`);
      return await this.ytdlService.getVideoUrlViaCobalt(url);
    } catch (error) {
      this.logger.error(`Error in getVideoUrlViaCobalt: ${error.message}`);
      throw error;
    }
  }

  /**
   * Stream video from a direct URL
   */
  async streamFromUrl(downloadUrl: string, platform: string) {
    try {
      return await this.ytdlService.streamFromUrl(downloadUrl, platform);
    } catch (error) {
      this.logger.error(`Error in streamFromUrl: ${error.message}`);
      throw error;
    }
  }

  /**
   * Search viral content by custom keyword (on-demand search)
   * Implements caching and rate limiting based on subscription tier
   */
  async searchCustomViralContent(
    userId: string,
    searchDto: CustomViralSearchDto,
  ) {
    try {
      const {
        query,
        platforms = [
          SocialPlatform.TIKTOK,
          SocialPlatform.INSTAGRAM,
          SocialPlatform.YOUTUBE,
        ],
        forceRefresh = false,
        page = 1,
        limit = 20,
      } = searchDto;

      // 1. Normalize query and create cache key
      const normalizedQuery = query.toLowerCase().trim();
      const sortedPlatforms = [...platforms].sort();
      const searchHash = createHash('md5')
        .update(`${normalizedQuery}:${sortedPlatforms.join(',')}`)
        .digest('hex');

      this.logger.log(
        `Custom search for "${normalizedQuery}" on platforms: ${sortedPlatforms.join(', ')}`,
      );

      // 2. Get user's subscription tier for rate limits
      const userTier = await this.getUserSubscriptionTier(userId);
      const dailyLimit =
        CUSTOM_SEARCH_LIMITS[userTier] || CUSTOM_SEARCH_LIMITS.default;

      // 3. Check cache first (unless forceRefresh)
      if (!forceRefresh) {
        const cached = await this.customSearchCacheModel.findOne({
          searchHash,
          expiresAt: { $gt: new Date() },
        });

        if (cached) {
          this.logger.log(`[CACHE HIT] Custom search for "${normalizedQuery}"`);

          // Increment hit count
          await this.customSearchCacheModel.updateOne(
            { _id: cached._id },
            { $inc: { hitCount: 1 } },
          );

          // Apply pagination to cached results
          const startIndex = (page - 1) * limit;
          const paginatedVideos = cached.results.slice(
            startIndex,
            startIndex + limit,
          );
          const totalItems = cached.results.length;
          const totalPages = Math.ceil(totalItems / limit);

          // Get all saved video IDs for this user
          const savedVideos = await this.savedVideoModel
            .find({ userId })
            .select('videoId')
            .lean();
          const savedVideoIds = new Set(savedVideos.map((v) => v.videoId));

          // Add isSaved flag to each video
          const videosWithSavedFlag = paginatedVideos.map((video) => ({
            ...video,
            isSaved: savedVideoIds.has(video.videoId),
          }));

          // Get current rate limit status
          const rateLimitStatus =
            await this.getCustomSearchRateLimitStatus(userId);

          return SerializeHttpResponse(
            {
              videos: videosWithSavedFlag,
              fromCache: true,
              fetchedAt: cached.fetchedAt,
              query: normalizedQuery,
              platforms: cached.platforms,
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
            },
            HttpStatus.OK,
            VIRAL_CONTENT_SUCCESS.CONTENT_FETCHED,
          );
        }

        this.logger.log(`[CACHE MISS] Custom search for "${normalizedQuery}"`);
      }

      // 4. Check rate limit before making API calls
      const rateLimitCheck = await this.checkCustomSearchRateLimit(userId);
      if (!rateLimitCheck.allowed) {
        return SerializeHttpError(
          {
            retryAfter: rateLimitCheck.retryAfter,
            dailyLimit: rateLimitCheck.dailyLimit,
            used: rateLimitCheck.used,
            remaining: 0,
          },
          HttpStatus.TOO_MANY_REQUESTS,
          `Daily custom search limit (${rateLimitCheck.dailyLimit}) reached. Resets at midnight UTC.`,
        );
      }

      // 5. Fetch from Apify (live search)
      const startTime = Date.now();
      const results = await this.fetchCustomNicheContent(
        normalizedQuery,
        sortedPlatforms,
      );
      const fetchDuration = Date.now() - startTime;

      this.logger.log(
        `Fetched ${results.length} videos for "${normalizedQuery}" in ${fetchDuration}ms`,
      );

      // 6. Calculate virality scores for all results
      const videosWithScores = results.map((video) => {
        const viralityMetrics =
          this.viralityCalculatorService.calculateViralityScore({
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
      videosWithScores.sort(
        (a, b) => (b.viralityScore || 0) - (a.viralityScore || 0),
      );

      // 7. Store in cache
      const expiresAt = new Date();
      expiresAt.setHours(expiresAt.getHours() + SEMANTIC_SEARCH_CACHE_TTL_HOURS);

      await this.customSearchCacheModel.findOneAndUpdate(
        { searchHash },
        {
          searchQuery: normalizedQuery,
          searchHash,
          platforms: sortedPlatforms,
          results: videosWithScores,
          fetchedAt: new Date(),
          expiresAt,
          hitCount: 0,
          metadata: {
            totalResults: videosWithScores.length,
            tiktokCount: videosWithScores.filter((v) => v.platform === 'tiktok')
              .length,
            instagramCount: videosWithScores.filter(
              (v) => v.platform === 'instagram',
            ).length,
            youtubeCount: videosWithScores.filter(
              (v) => v.platform === 'youtube',
            ).length,
            fetchDurationMs: fetchDuration,
          },
        },
        { upsert: true, new: true },
      );

      // 8. Record rate limit usage
      await this.recordCustomSearchUsage(
        userId,
        normalizedQuery,
        sortedPlatforms,
        results.length,
      );

      // 9. Apply pagination
      const startIndex = (page - 1) * limit;
      const paginatedVideos = videosWithScores.slice(
        startIndex,
        startIndex + limit,
      );
      const totalItems = videosWithScores.length;
      const totalPages = Math.ceil(totalItems / limit);

      // Get all saved video IDs for this user
      const savedVideos = await this.savedVideoModel
        .find({ userId })
        .select('videoId')
        .lean();
      const savedVideoIds = new Set(savedVideos.map((v) => v.videoId));

      // Add isSaved flag to each video
      const videosWithSavedFlag = paginatedVideos.map((video) => ({
        ...video,
        isSaved: savedVideoIds.has(video.videoId),
      }));

      // Get updated rate limit status
      const updatedRateLimitStatus =
        await this.getCustomSearchRateLimitStatus(userId);

      return SerializeHttpResponse(
        {
          videos: videosWithSavedFlag,
          fromCache: false,
          fetchedAt: new Date(),
          query: normalizedQuery,
          platforms: sortedPlatforms,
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
            used: updatedRateLimitStatus.used,
            remaining: updatedRateLimitStatus.remaining,
          },
        },
        HttpStatus.OK,
        VIRAL_CONTENT_SUCCESS.CONTENT_FETCHED,
      );
    } catch (error) {
      this.logger.error(`Error in searchCustomViralContent: ${error.message}`);
      return SerializeHttpError(
        null,
        HttpStatus.INTERNAL_SERVER_ERROR,
        error.message,
      );
    }
  }

  /**
   * Fetch custom niche content from all requested platforms
   */
  private async fetchCustomNicheContent(
    query: string,
    platforms: SocialPlatform[],
  ): Promise<CachedVideoItem[]> {
    const allVideos: CachedVideoItem[] = [];
    const fetchPromises: Promise<any[]>[] = [];

    if (platforms.includes(SocialPlatform.TIKTOK)) {
      fetchPromises.push(
        this.apifyService.getTikTokVideosByKeyword(query).catch((error) => {
          this.logger.error(`TikTok fetch failed: ${error.message}`);
          return [];
        }),
      );
    }

    if (platforms.includes(SocialPlatform.INSTAGRAM)) {
      fetchPromises.push(
        this.apifyService.getInstagramVideosByHashtag(query).catch((error) => {
          this.logger.error(`Instagram fetch failed: ${error.message}`);
          return [];
        }),
      );
    }

    if (platforms.includes(SocialPlatform.YOUTUBE)) {
      fetchPromises.push(
        this.apifyService.getYouTubeVideosByKeyword(query).catch((error) => {
          this.logger.error(`YouTube fetch failed: ${error.message}`);
          return [];
        }),
      );
    }

    const results = await Promise.all(fetchPromises);

    for (const platformResults of results) {
      if (Array.isArray(platformResults)) {
        allVideos.push(...platformResults);
      }
    }

    return allVideos;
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
      this.logger.error(
        `Error getting user subscription tier: ${error.message}`,
      );
      return PlanTier.FREE;
    }
  }

  /**
   * Check if user can make a custom search (rate limit check)
   */
  private async checkCustomSearchRateLimit(userId: string): Promise<{
    allowed: boolean;
    retryAfter?: Date;
    dailyLimit: number;
    used: number;
  }> {
    const today = new Date().toISOString().split('T')[0]; // YYYY-MM-DD
    const userTier = await this.getUserSubscriptionTier(userId);
    const dailyLimit =
      CUSTOM_SEARCH_LIMITS[userTier] || CUSTOM_SEARCH_LIMITS.default;

    // Get or create today's rate limit record
    let rateLimit = await this.customSearchRateLimitModel.findOne({
      userId: new Types.ObjectId(userId),
      date: today,
    });

    if (!rateLimit) {
      return {
        allowed: true,
        dailyLimit,
        used: 0,
      };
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

    return {
      allowed: true,
      dailyLimit,
      used: rateLimit.searchCount,
    };
  }

  /**
   * Get current rate limit status
   */
  private async getCustomSearchRateLimitStatus(userId: string): Promise<{
    used: number;
    remaining: number;
  }> {
    const today = new Date().toISOString().split('T')[0];
    const userTier = await this.getUserSubscriptionTier(userId);
    const dailyLimit =
      CUSTOM_SEARCH_LIMITS[userTier] || CUSTOM_SEARCH_LIMITS.default;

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

  /**
   * Record a custom search in rate limit tracking
   */
  private async recordCustomSearchUsage(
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
   * Get user's custom search rate limit status (public method for controller)
   */
  async getCustomSearchLimitStatus(userId: string) {
    const userTier = await this.getUserSubscriptionTier(userId);
    const dailyLimit =
      CUSTOM_SEARCH_LIMITS[userTier] || CUSTOM_SEARCH_LIMITS.default;
    const status = await this.getCustomSearchRateLimitStatus(userId);

    return SerializeHttpResponse(
      {
        tier: userTier,
        dailyLimit,
        used: status.used,
        remaining: status.remaining,
        resetsAt: this.getMidnightUTC(),
      },
      HttpStatus.OK,
      'Rate limit status retrieved',
    );
  }

  /**
   * Get midnight UTC for rate limit reset time
   */
  private getMidnightUTC(): Date {
    const tomorrow = new Date();
    tomorrow.setUTCHours(24, 0, 0, 0);
    return tomorrow;
  }

  /**
   * Enhance search query using AI to extract keywords and generate search terms
   * Returns: { cacheKey: normalized key for caching, searchTerms: terms for API calls }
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
1. "cacheKey": A short, normalized key (2-4 words, lowercase, alphabetically sorted) that captures the core topic. This should be the same for semantically similar queries. Example: "aew wwe wrestling" for any WWE vs AEW related query.
2. "searchTerms": Array of 3-5 short, effective search keywords (1-3 words each) that would work well on TikTok/Instagram/YouTube. No full sentences.

Example for "lets find what's going on in the wrestling scene, particularly wwe vs aew":
{
  "cacheKey": "aew wwe wrestling",
  "searchTerms": ["WWE vs AEW", "wrestling news", "AEW highlights", "WWE drama", "pro wrestling"]
}

Return ONLY valid JSON, no markdown.`;

      const response = await this.openAIService.chat([
        { role: 'user', content: prompt },
      ]);

      // Parse JSON response
      const parsed = JSON.parse(response);

      if (!parsed.cacheKey || !Array.isArray(parsed.searchTerms)) {
        throw new Error('Invalid AI response structure');
      }

      return {
        cacheKey: parsed.cacheKey.toLowerCase().trim(),
        searchTerms: parsed.searchTerms.filter(
          (t: string) => t && t.length > 0,
        ),
        originalQuery: query,
      };
    } catch (error) {
      this.logger.warn(
        `AI query enhancement failed: ${error.message}, using fallback`,
      );
      // Fallback: extract simple keywords from query
      const words = query
        .toLowerCase()
        .split(/\s+/)
        .filter((w) => w.length > 3);
      const fallbackKey = words.slice(0, 4).sort().join(' ');
      return {
        cacheKey: fallbackKey || query.toLowerCase().slice(0, 50),
        searchTerms: [query.slice(0, 100)], // Truncate long queries
        originalQuery: query,
      };
    }
  }

  /**
   * Semantic search for viral content using AI query expansion
   * Uses live Apify API calls with AI-enhanced search terms
   * Implements caching and rate limiting (same as searchCustomViralContent)
   */
  async semanticSearch(userId: string, searchDto: SemanticSearchDto) {
    try {
      const {
        query,
        platforms = [
          SocialPlatform.TIKTOK,
          SocialPlatform.INSTAGRAM,
          SocialPlatform.YOUTUBE,
        ],
        niches,
        limit = 20,
        page = 1,
        excludeSpam = true,
      } = searchDto;

      const sortedPlatforms = [...platforms].sort();

      this.logger.log(
        `Semantic search for: "${query}" on platforms: ${sortedPlatforms.join(', ')}`,
      );

      // 1. Get user's subscription tier for rate limits
      const userTier = await this.getUserSubscriptionTier(userId);
      const dailyLimit =
        CUSTOM_SEARCH_LIMITS[userTier] || CUSTOM_SEARCH_LIMITS.default;

      // 2. Use AI to extract keywords and generate normalized cache key
      // This ensures similar queries (e.g., "WWE vs AEW news" and "AEW WWE updates") hit the same cache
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

      // 3. Create cache hash from AI-normalized cache key (not raw query)
      const searchHash = createHash('md5')
        .update(`semantic:${enhanced.cacheKey}:${sortedPlatforms.join(',')}`)
        .digest('hex');

      // 4. Check cache first
      const cached = await this.customSearchCacheModel.findOne({
        searchHash,
        expiresAt: { $gt: new Date() },
      });

      if (cached) {
        this.logger.log(
          `Cache hit for semantic search (cacheKey: "${enhanced.cacheKey}")`,
        );

        // Increment hit count
        await this.customSearchCacheModel.updateOne(
          { _id: cached._id },
          { $inc: { hitCount: 1 } },
        );

        // Filter by niches if provided
        let filteredResults = cached.results;
        if (niches && niches.length > 0) {
          filteredResults = filteredResults.filter((v) =>
            v.niches?.some((n) => niches.includes(n)),
          );
        }

        // Filter spam if requested
        if (excludeSpam) {
          filteredResults = filteredResults.filter((v) => !v.isLikelySpam);
        }

        // Apply pagination
        const startIndex = (page - 1) * limit;
        const paginatedVideos = filteredResults.slice(
          startIndex,
          startIndex + limit,
        );
        const totalItems = filteredResults.length;
        const totalPages = Math.ceil(totalItems / limit);

        // Get all saved video IDs for this user
        const savedVideos = await this.savedVideoModel
          .find({ userId })
          .select('videoId')
          .lean();
        const savedVideoIds = new Set(savedVideos.map((v) => v.videoId));

        // Add isSaved flag to each video
        const resultsWithSavedFlag = paginatedVideos.map((video) => ({
          ...video,
          isSaved: savedVideoIds.has(video.videoId),
        }));

        // Get current rate limit status
        const rateLimitStatus =
          await this.getCustomSearchRateLimitStatus(userId);

        return SerializeHttpResponse(
          {
            query: query,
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
          },
          HttpStatus.OK,
          'Semantic search completed',
        );
      }

      this.logger.log(`[CACHE MISS] Semantic search (cacheKey: "${enhanced.cacheKey}")`);

      // 5. Check rate limit before making API calls
      const rateLimitCheck = await this.checkCustomSearchRateLimit(userId);
      if (!rateLimitCheck.allowed) {
        return SerializeHttpError(
          {
            retryAfter: rateLimitCheck.retryAfter,
            dailyLimit: rateLimitCheck.dailyLimit,
            used: rateLimitCheck.used,
            remaining: 0,
          },
          HttpStatus.TOO_MANY_REQUESTS,
          `Daily search limit (${rateLimitCheck.dailyLimit}) reached. Resets at midnight UTC.`,
        );
      }

      // 6. Fetch from Apify using AI-extracted search terms (not the raw query)
      const startTime = Date.now();
      const allVideos: CachedVideoItem[] = [];
      const seenVideoIds = new Set<string>();

      for (const term of enhanced.searchTerms.slice(0, 3)) {
        // Limit to 3 terms to control API usage
        this.logger.log(`Searching for term: "${term}"`);
        const results = await this.fetchCustomNicheContent(
          term,
          sortedPlatforms as SocialPlatform[],
        );
        for (const video of results) {
          if (!seenVideoIds.has(video.videoId)) {
            seenVideoIds.add(video.videoId);
            allVideos.push(video);
          }
        }
      }

      const fetchDuration = Date.now() - startTime;
      this.logger.log(
        `Fetched ${allVideos.length} unique videos for semantic search in ${fetchDuration}ms`,
      );

      // 7. Calculate virality scores for all results
      const videosWithScores = allVideos.map((video) => {
        const viralityMetrics =
          this.viralityCalculatorService.calculateViralityScore({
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
      videosWithScores.sort(
        (a, b) => (b.viralityScore || 0) - (a.viralityScore || 0),
      );

      // 8. Store in cache (using AI-normalized cacheKey so similar queries hit same cache)
      const expiresAt = new Date();
      expiresAt.setHours(expiresAt.getHours() + SEMANTIC_SEARCH_CACHE_TTL_HOURS);

      await this.customSearchCacheModel.findOneAndUpdate(
        { searchHash },
        {
          searchQuery: enhanced.cacheKey, // Store the normalized cacheKey
          searchHash,
          platforms: sortedPlatforms,
          results: videosWithScores,
          fetchedAt: new Date(),
          expiresAt,
          hitCount: 0,
          metadata: {
            totalResults: videosWithScores.length,
            tiktokCount: videosWithScores.filter((v) => v.platform === 'tiktok')
              .length,
            instagramCount: videosWithScores.filter(
              (v) => v.platform === 'instagram',
            ).length,
            youtubeCount: videosWithScores.filter(
              (v) => v.platform === 'youtube',
            ).length,
            fetchDurationMs: fetchDuration,
            enhancedTerms: enhanced.searchTerms,
          },
        },
        { upsert: true, new: true },
      );

      // 9. Record rate limit usage
      await this.recordCustomSearchUsage(
        userId,
        enhanced.cacheKey,
        sortedPlatforms,
        allVideos.length,
      );

      // 10. Filter by niches if provided
      let filteredResults = videosWithScores;
      if (niches && niches.length > 0) {
        filteredResults = filteredResults.filter((v) =>
          v.niches?.some((n) => niches.includes(n)),
        );
      }

      // Filter spam if requested
      if (excludeSpam) {
        filteredResults = filteredResults.filter((v) => !v.isLikelySpam);
      }

      // 11. Apply pagination
      const startIndex = (page - 1) * limit;
      const paginatedVideos = filteredResults.slice(
        startIndex,
        startIndex + limit,
      );
      const totalItems = filteredResults.length;
      const totalPages = Math.ceil(totalItems / limit);

      // Get all saved video IDs for this user
      const savedVideos = await this.savedVideoModel
        .find({ userId })
        .select('videoId')
        .lean();
      const savedVideoIds = new Set(savedVideos.map((v) => v.videoId));

      // Add isSaved flag to each video
      const resultsWithSavedFlag = paginatedVideos.map((video) => ({
        ...video,
        isSaved: savedVideoIds.has(video.videoId),
      }));

      // Get updated rate limit status
      const updatedRateLimitStatus =
        await this.getCustomSearchRateLimitStatus(userId);

      return SerializeHttpResponse(
        {
          query: query,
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
            used: updatedRateLimitStatus.used,
            remaining: updatedRateLimitStatus.remaining,
          },
        },
        HttpStatus.OK,
        'Semantic search completed',
      );
    } catch (error) {
      this.logger.error(`Error in semantic search: ${error.message}`);

      return SerializeHttpError(
        null,
        HttpStatus.INTERNAL_SERVER_ERROR,
        error.message,
      );
    }
  }
}
