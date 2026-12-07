import { Injectable, HttpException, HttpStatus, Logger } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { createHash } from 'crypto';
import { spawn } from 'child_process';
import axios from 'axios';
import { ChannelAnalysis } from './channel-analysis.schema';
import {
  CompetitorCache,
  CompetitorCacheDocument,
} from './schemas/competitor-cache.schema';
import { YouTubeApiService } from './youtube-api.service';
import { ApifyService } from '../viral-content/apify.service';
import {
  SerializeHttpResponse,
  SerializeHttpError,
} from 'src/utils/serializer';
import {
  CHANNEL_ANALYTICS_SUCCESS,
  CHANNEL_ANALYTICS_ERRORS,
} from 'src/constants/api-response/channel-analytics.response';
import { OpenAIService } from '../ai/openai.service';
const youtubeDlExec = require('youtube-dl-exec');

// Flat cache TTL for competitor finder results (7 days)
const COMPETITOR_CACHE_TTL_HOURS = 168;

@Injectable()
export class ChannelAnalyticsService {
  private readonly logger = new Logger(ChannelAnalyticsService.name, {
    timestamp: true,
  });
  private disableYtdlpV3 = false;
  private readonly enableOpenAiEmbeddingsV3 =
    String(process.env.COMPETITORS_V3_USE_OPENAI_EMBEDDINGS || '').toLowerCase() ===
    'true';
  private disableEmbeddingsV3 = !this.enableOpenAiEmbeddingsV3;
  private readonly ytdlpTimeoutMsV3 = 12000;
  private readonly ytdlpSearchTimeoutMsV3 = 9000;
  constructor(
    @InjectModel(ChannelAnalysis.name)
    private readonly channelAnalysisModel: Model<ChannelAnalysis>,
    @InjectModel(CompetitorCache.name)
    private readonly competitorCacheModel: Model<CompetitorCacheDocument>,
    private readonly youtubeApiService: YouTubeApiService,
    private readonly apifyService: ApifyService,
    private readonly openAIService: OpenAIService,
  ) { }

  async analyzeChannel(userId: string, channelUrl: string, from?: string, to?: string) {
    try {
      // Extract channel ID
      const channelId = this.youtubeApiService.extractChannelId(channelUrl);
      console.log('channelId', channelId, 'youtube api channel id');

      // Get channel info
      const channelInfo =
        await this.youtubeApiService.getChannelInfo(channelId);
      if (channelInfo.status) return channelInfo;

      this.logger.log('channelInfo', channelInfo, 'youtube api channel info');
      // // Get shorts videos
      const shorts = await this.youtubeApiService.getChannelShorts(
        channelInfo.uploadsPlaylistId,
        100,
      );

      if (!Array.isArray(shorts)) {
        return shorts; // Return error response
      }

      if (shorts.length === 0) {
        return SerializeHttpError(
          null,
          HttpStatus.BAD_REQUEST,
          CHANNEL_ANALYTICS_ERRORS.NO_SHORTS_FOUND,
        );
      }

      // Filter shorts by date range if provided
      const fromDate = from ? new Date(from) : null;
      const toDate = to ? new Date(to) : null;

      const filteredShorts = shorts.filter((video) => {
        const publishedAt = new Date(video.publishedAt);
        if (fromDate && publishedAt < fromDate) return false;
        if (toDate && publishedAt > toDate) return false;
        return true;
      });

      this.logger.log(`Total shorts: ${shorts.length}, After date filter: ${filteredShorts.length}`);

      if (filteredShorts.length === 0) {
        return SerializeHttpError(
          null,
          HttpStatus.BAD_REQUEST,
          CHANNEL_ANALYTICS_ERRORS.NO_SHORTS_FOUND + ' in the specified date range',
        );
      }

      const uploadFrequency = this.calculateUploadFrequency(filteredShorts);
      const isGrowing = this.determineGrowth(filteredShorts);
      const performanceTrend = this.calculatePerformanceTrend(filteredShorts, fromDate, toDate);
      const outlierVideos = this.findOutliers(filteredShorts);
      const recentShorts = filteredShorts;

      // Save analysis
      const analysis = await this.channelAnalysisModel.findOneAndUpdate(
        { userId, channelId },
        {
          userId,
          searchUrl: channelUrl,
          channelId: channelInfo.channelId,
          channelName: channelInfo.channelName,
          channelUrl,
          subscribers: channelInfo.subscribers,
          totalRecentShorts: shorts.length,
          avgViews: Math.round(
            channelInfo.totalViews / channelInfo.totalVideos,
          ),
          uploadFrequency,
          totalViews: channelInfo.totalViews,
          totalVideos: channelInfo.totalVideos,
          isGrowing,
          performanceTrend,
          outlierVideos,
          recentShorts,
        },
        { upsert: true, new: true },
      );

      return SerializeHttpResponse(
        {
          channelName: analysis.channelName,
          subscribers: analysis.subscribers,
          totalRecentShorts: analysis.totalRecentShorts,
          totalVideos: channelInfo.totalVideos,
          avgViews: analysis.avgViews,
          uploadFrequency: analysis.uploadFrequency,
          totalViews: analysis.totalViews,
          isGrowing: analysis.isGrowing,
          performanceTrend: analysis.performanceTrend,
          outlierVideos: analysis.outlierVideos,
          recentShorts: analysis.recentShorts,
        },
        HttpStatus.OK,
        CHANNEL_ANALYTICS_SUCCESS.CHANNEL_ANALYZED,
      );
    } catch (error) {
      return SerializeHttpError(
        null,
        HttpStatus.INTERNAL_SERVER_ERROR,
        error.message,
      );
    }
  }

  private calculateUploadFrequency(videos: any[]): string {
    if (videos.length < 2) return 'Not enough data';

    // Sort by date
    const sorted = [...videos].sort(
      (a, b) => a.publishedAt.getTime() - b.publishedAt.getTime(),
    );

    // Calculate days between uploads
    const intervals: number[] = [];
    for (let i = 1; i < sorted.length; i++) {
      const days =
        (sorted[i].publishedAt.getTime() -
          sorted[i - 1].publishedAt.getTime()) /
        (1000 * 60 * 60 * 24);
      intervals.push(days);
    }

    const avgInterval =
      intervals.reduce((sum, i) => sum + i, 0) / intervals.length;

    // Determine frequency
    if (avgInterval < 2) return 'Daily';
    if (avgInterval < 4) return '3-4 per week';
    if (avgInterval < 7) return '2-3 per week';
    if (avgInterval < 14) return 'Weekly';
    if (avgInterval < 30) return 'Bi-weekly';
    return 'Monthly';
  }

  private determineGrowth(videos: any[]): boolean {
    if (videos.length < 10) return false;

    // Sort by date
    const sorted = [...videos].sort(
      (a, b) => a.publishedAt.getTime() - b.publishedAt.getTime(),
    );

    // Compare recent vs older videos
    const recent = sorted.slice(-10);
    const older = sorted.slice(0, 10);

    const recentAvg =
      recent.reduce((sum, v) => sum + v.views, 0) / recent.length;
    const olderAvg = older.reduce((sum, v) => sum + v.views, 0) / older.length;

    return recentAvg > olderAvg * 1.2; // 20% growth threshold
  }

  private calculatePerformanceTrend(videos: any[], fromDate?: Date | null, toDate?: Date | null): any[] {
    const sorted = [...videos].sort(
      (a, b) => a.publishedAt.getTime() - b.publishedAt.getTime(),
    );

    this.logger.log(`Total videos for trend: ${sorted.length}`);
    if (sorted.length > 0) {
      this.logger.log(`First video: ${sorted[0].title}, views: ${sorted[0].views}, date: ${sorted[0].publishedAt}`);
    }

    // Helper function to get week start (Sunday)
    const getWeekStart = (date: Date): Date => {
      const d = new Date(date);
      d.setUTCDate(d.getUTCDate() - d.getUTCDay());
      d.setUTCHours(0, 0, 0, 0);
      return d;
    };

    const getWeekKey = (date: Date): string => {
      return getWeekStart(date).toISOString().split('T')[0];
    };

    // Group videos by week
    const weeks: { [key: string]: number[] } = {};
    sorted.forEach((video) => {
      const weekKey = getWeekKey(video.publishedAt);
      if (!weeks[weekKey]) {
        weeks[weekKey] = [];
      }
      weeks[weekKey].push(video.views);
    });

    // If date range is provided, generate all weeks in range
    if (fromDate && toDate) {
      const allWeeks: string[] = [];
      const startWeek = getWeekStart(fromDate);
      const endWeek = getWeekStart(toDate);

      // Generate all week keys from start to end
      const currentWeek = new Date(startWeek);
      while (currentWeek <= endWeek) {
        allWeeks.push(currentWeek.toISOString().split('T')[0]);
        currentWeek.setUTCDate(currentWeek.getUTCDate() + 7);
      }

      this.logger.log(`Date range: ${fromDate.toISOString()} to ${toDate.toISOString()}, Total weeks: ${allWeeks.length}`);

      // Build result for all weeks in range
      const result = allWeeks.map(weekKey => {
        const views = weeks[weekKey];
        if (views && views.length > 0) {
          const avgViews = Math.round(
            views.reduce((sum, v) => sum + v, 0) / views.length,
          );
          return {
            week: weekKey,
            avgViews,
            videoCount: views.length,
            hasData: true,
          };
        }
        return {
          week: weekKey,
          avgViews: 0,
          videoCount: 0,
          hasData: false,
        };
      });

      return result;
    }

    // Fallback: No date range - use actual data range from fetched videos
    if (sorted.length === 0) {
      return [];
    }

    // Get the actual date range from the fetched videos
    const oldestVideo = sorted[0];
    const newestVideo = sorted[sorted.length - 1];
    const startWeek = getWeekStart(oldestVideo.publishedAt);
    const endWeek = getWeekStart(newestVideo.publishedAt);

    const allWeeks: string[] = [];
    const currentWeek = new Date(startWeek);
    while (currentWeek <= endWeek) {
      allWeeks.push(currentWeek.toISOString().split('T')[0]);
      currentWeek.setUTCDate(currentWeek.getUTCDate() + 7);
    }

    const result = allWeeks.map(weekKey => {
      const views = weeks[weekKey];
      if (views && views.length > 0) {
        const avgViews = Math.round(
          views.reduce((sum, v) => sum + v, 0) / views.length,
        );
        return {
          week: weekKey,
          avgViews,
          videoCount: views.length,
          hasData: true,
        };
      }
      return {
        week: weekKey,
        avgViews: 0,
        videoCount: 0,
        hasData: false,
      };
    });

    return result;
  }

  private findOutliers(videos: any[]): any[] {
    const views = videos.map((v) => v.views);
    const avgViews = views.reduce((sum, v) => sum + v, 0) / views.length;
    const stdDev = Math.sqrt(
      views.reduce((sum, v) => sum + Math.pow(v - avgViews, 2), 0) /
      views.length,
    );

    const outliers = videos
      .filter((v) => {
        const zScore = Math.abs((v.views - avgViews) / stdDev);
        return zScore > 2; // 2 standard deviations
      })
      .map((v) => ({
        ...v,
        isOutlier: v.views > avgViews,
        videoId: v.videoId,
      }))
      .sort((a, b) => b.views - a.views)
      .slice(0, 5);

    return outliers;
  }

  async findCompetitors(userId: string, channelUrl: string) {
    try {
      // Get channel analysis first
      const channelId = this.youtubeApiService.extractChannelId(channelUrl);
      this.logger.log('channelId', channelId, 'youtube api channel id11');
      const channelInfo =
        await this.youtubeApiService.getChannelInfo(channelId);
      this.logger.log('channelInfo', channelInfo, 'youtube api channel info');
      if (channelInfo.status) return channelInfo;

      // Search for similar channels
      const similarChannels =
        await this.youtubeApiService.searchSimilarChannels(
          channelInfo.channelName,
          channelInfo.channelId,
          10,
        );

      if (!Array.isArray(similarChannels)) return similarChannels;

      // Filter out the original channel
      const competitors = similarChannels.filter(
        (c) => c.channelId !== channelId,
      );

      // Get shorts for each competitor (sample)
      const competitorsWithAnalysis = await Promise.all(
        competitors.slice(0, 5).map(async (competitor) => {
          const competitorInfo = await this.youtubeApiService.getChannelInfo(
            competitor.channelId,
          );

          if (competitorInfo.status) return null;

          const shorts = await this.youtubeApiService.getChannelShorts(
            competitorInfo.uploadsPlaylistId,
            20,
          );

          if (!Array.isArray(shorts) || shorts.length === 0) return null;

          const avgViews =
            shorts.reduce((sum, s) => sum + s.views, 0) / shorts.length;

          // Calculate similarity (simple algorithm based on subscribers)
          const similarity = this.calculateSimilarity(
            channelInfo.subscribers,
            competitor.subscribers,
          );

          // Extract common topics from video titles
          const topics = this.extractCommonTopics(shorts);

          return {
            ...competitor,
            avgViews: Math.round(avgViews),
            similarity,
            commonTopics: topics,
          };
        }),
      );

      const validCompetitors = competitorsWithAnalysis.filter(
        (c) => c !== null,
      );

      // Calculate key insights
      const topCompetitor = validCompetitors[0];
      const commonTags = this.extractCommonTags(validCompetitors);

      const insights = [
        `Your top competitor (${topCompetitor?.similarity}% similarity) has ${topCompetitor?.subscribers.toLocaleString()} subscribers with ${topCompetitor?.avgViews.toLocaleString()} average views`,
        'Common successful patterns: Strong hooks, problem-solution framework, clear CTAs',
        `Most used tags: ${commonTags.slice(0, 5).join(', ')}`,
        'Consider analyzing these competitors` top-performing videos for content ideas',
      ];

      return SerializeHttpResponse(
        {
          channelAnalysis: {
            channelName: channelInfo.channelName,
            subscribers: channelInfo.subscribers,
          },
          competitors: validCompetitors,
          insights,
        },
        HttpStatus.OK,
        CHANNEL_ANALYTICS_SUCCESS.COMPETITORS_FOUND,
      );
    } catch (error) {
      return SerializeHttpError(
        null,
        HttpStatus.INTERNAL_SERVER_ERROR,
        error.message,
      );
    }
  }

  async findCompetitorsV2(userId: string, channelUrl: string) {
    const startedAt = Date.now();
    try {
      const normalizedUrl = channelUrl.toLowerCase().trim();
      const cacheKey = createHash('md5')
        .update(`competitors-v2.3:${normalizedUrl}`)
        .digest('hex');

      const cached = await this.competitorCacheModel.findOne({
        cacheKey,
        expiresAt: { $gt: new Date() },
      });

      if (
        cached &&
        Array.isArray(cached.competitors) &&
        cached.competitors.length > 0
      ) {
        await this.competitorCacheModel.updateOne(
          { _id: cached._id },
          { $inc: { hitCount: 1 } },
        );

        return SerializeHttpResponse(
          {
            targetChannel: cached.targetChannel,
            extractedKeywords: cached.extractedKeywords,
            competitors: cached.competitors,
            insights: cached.insights,
            fromCache: true,
            algorithmVersion: 'v2',
          },
          HttpStatus.OK,
          CHANNEL_ANALYTICS_SUCCESS.COMPETITORS_FOUND,
        );
      }

      if (cached && (!Array.isArray(cached.competitors) || cached.competitors.length === 0)) {
        await this.competitorCacheModel.deleteOne({ _id: cached._id });
      }

      const extractedId = this.youtubeApiService.extractChannelId(channelUrl);
      const targetChannelInfo = await this.youtubeApiService.getChannelDetails(
        extractedId,
      );
      if ((targetChannelInfo as any)?.status) return targetChannelInfo;

      if (!targetChannelInfo?.uploadsPlaylistId) {
        return SerializeHttpError(
          null,
          HttpStatus.BAD_REQUEST,
          CHANNEL_ANALYTICS_ERRORS.CHANNEL_NOT_FOUND,
        );
      }

      const targetVideos = await this.youtubeApiService.getRecentVideos(
        targetChannelInfo.uploadsPlaylistId,
        50,
      );

      if (!Array.isArray(targetVideos) || targetVideos.length < 8) {
        return SerializeHttpError(
          null,
          HttpStatus.BAD_REQUEST,
          'Not enough videos found to compute accurate competitors.',
        );
      }

      const targetTopicProfile = this.buildTopicFingerprintV2(targetVideos);
      const targetKeywords = targetTopicProfile.keywords.slice(0, 25);
      const targetAnchorKeywords = this.buildAnchorKeywordsV2(targetKeywords);
      const targetShortsRatio = this.calculateShortsRatioV2(targetVideos);
      const targetMedianDuration = this.calculateMedianV2(
        targetVideos
          .map((video) => this.parseDurationToSeconds(video.duration))
          .filter((duration) => Number.isFinite(duration) && duration > 0),
      );
      const targetCadenceDays = this.calculateUploadCadenceDaysV2(targetVideos);

      const seedVideos = this.selectSeedVideosForRelatedSearchV2(
        targetVideos,
        4,
      );
      const relatedEvidence = await this.collectRelatedChannelEvidenceV2(
        seedVideos,
        targetChannelInfo.channelId,
      );

      const isTargetShortsFocused = targetShortsRatio >= 0.5;
      const searchQueries = this.buildCompetitorSearchQueriesV2(
        targetChannelInfo.channelName,
        targetKeywords,
        isTargetShortsFocused,
      ).slice(0, 3);

      const videoSearchResults = await Promise.all(
        searchQueries.map((query) =>
          this.youtubeApiService.searchVideoChannels(
            query,
            14,
            isTargetShortsFocused,
          ),
        ),
      );
      const videoSearchCandidates = videoSearchResults.flat();

      const keywordSearchResults = await Promise.all(
        searchQueries.map((query) =>
          this.youtubeApiService.searchChannels(query, 10),
        ),
      );
      const keywordCandidates = keywordSearchResults.flat();

      const candidateMap = new Map<string, any>();

      relatedEvidence.forEach((evidence, channelId) => {
        candidateMap.set(channelId, {
          channelId,
          channelName: '',
          channelUrl: `https://www.youtube.com/channel/${channelId}`,
          channelThumbnail: '',
          subscribers: 0,
          uploadsPlaylistId: '',
          sources: new Set<string>(['related']),
          relatedHits: evidence.hits,
          relatedVideoIds: new Set<string>(evidence.videoIds),
          relatedTitles: new Set<string>(evidence.titles),
          queryHits: 0,
          queryVideoIds: new Set<string>(),
          queryTitles: new Set<string>(),
          sampleVideo: null,
        });
      });

      videoSearchCandidates.forEach((candidate) => {
        if (!candidate?.channelId) return;

        const existing = candidateMap.get(candidate.channelId);
        if (existing) {
          existing.sources.add('video-search');
          existing.channelName = existing.channelName || candidate.channelName;
          existing.queryHits =
            (existing.queryHits || 0) + (candidate.queryHits || 0);
          (candidate.videoIds || []).forEach((videoId: string) =>
            existing.queryVideoIds.add(videoId),
          );
          (candidate.videoTitles || []).forEach((title: string) =>
            existing.queryTitles.add(title),
          );
          if (!existing.sampleVideo && candidate.sampleVideo) {
            existing.sampleVideo = candidate.sampleVideo;
          }
          return;
        }

        candidateMap.set(candidate.channelId, {
          channelId: candidate.channelId,
          channelName: candidate.channelName || '',
          channelUrl: `https://www.youtube.com/channel/${candidate.channelId}`,
          channelThumbnail: '',
          subscribers: 0,
          uploadsPlaylistId: '',
          sources: new Set<string>(['video-search']),
          relatedHits: 0,
          relatedVideoIds: new Set<string>(),
          relatedTitles: new Set<string>(),
          queryHits: candidate.queryHits || 0,
          queryVideoIds: new Set<string>(candidate.videoIds || []),
          queryTitles: new Set<string>(candidate.videoTitles || []),
          sampleVideo: candidate.sampleVideo || null,
        });
      });

      keywordCandidates.forEach((candidate) => {
        if (!candidate?.channelId) return;

        const existing = candidateMap.get(candidate.channelId);
        if (existing) {
          existing.sources.add('keyword');
          existing.channelName = existing.channelName || candidate.channelName;
          existing.channelUrl = existing.channelUrl || candidate.channelUrl;
          existing.channelThumbnail =
            existing.channelThumbnail || candidate.thumbnail;
          existing.subscribers = Math.max(
            existing.subscribers || 0,
            candidate.subscribers || 0,
          );
          existing.uploadsPlaylistId =
            existing.uploadsPlaylistId || candidate.uploadsPlaylistId;
          existing.sampleVideo = existing.sampleVideo || null;
          return;
        }

        candidateMap.set(candidate.channelId, {
          channelId: candidate.channelId,
          channelName: candidate.channelName || '',
          channelUrl:
            candidate.channelUrl ||
            `https://www.youtube.com/channel/${candidate.channelId}`,
          channelThumbnail: candidate.thumbnail || '',
          subscribers: candidate.subscribers || 0,
          uploadsPlaylistId: candidate.uploadsPlaylistId || '',
          sources: new Set<string>(['keyword']),
          relatedHits: 0,
          relatedVideoIds: new Set<string>(),
          relatedTitles: new Set<string>(),
          queryHits: 0,
          queryVideoIds: new Set<string>(),
          queryTitles: new Set<string>(),
          sampleVideo: null,
        });
      });

      const missingDetailsIds = Array.from(candidateMap.values())
        .filter((candidate) => !candidate.uploadsPlaylistId)
        .map((candidate) => candidate.channelId);

      const detailedCandidates =
        await this.youtubeApiService.getChannelsByIds(missingDetailsIds);

      detailedCandidates.forEach((detail) => {
        const candidate = candidateMap.get(detail.channelId);
        if (!candidate) return;

        candidate.channelName = candidate.channelName || detail.channelName;
        candidate.channelUrl = candidate.channelUrl || detail.channelUrl;
        candidate.channelThumbnail =
          candidate.channelThumbnail || detail.thumbnail;
        candidate.subscribers = Math.max(
          candidate.subscribers || 0,
          detail.subscribers || 0,
        );
        candidate.uploadsPlaylistId =
          candidate.uploadsPlaylistId || detail.uploadsPlaylistId;
      });

      const candidates = Array.from(candidateMap.values()).filter((candidate) => {
        if (!candidate.channelId) return false;
        if (candidate.channelId === targetChannelInfo.channelId) return false;
        if (!candidate.uploadsPlaylistId) return false;
        if (!candidate.channelName) return false;
        if ((candidate.subscribers || 0) <= 0) return false;

        const sources: Set<string> = candidate.sources || new Set<string>();
        const hasStrongSource =
          sources.has('related') || sources.has('video-search');
        if (!hasStrongSource) return false;

        const queryTitleAnchorScore = this.calculateAnchorOverlapScoreV2(
          targetAnchorKeywords,
          Array.from(candidate.queryTitles || []),
        );
        if (
          !sources.has('related') &&
          (candidate.queryHits || 0) < 1 &&
          queryTitleAnchorScore < 10
        ) {
          return false;
        }

        if ((targetChannelInfo.subscribers || 0) > 0) {
          const ratio = candidate.subscribers / targetChannelInfo.subscribers;
          if (ratio < 0.03 || ratio > 30) return false;
        }

        return true;
      });

      const prioritizedCandidates = candidates
        .map((candidate) => {
          const sizeSimilarity = this.calculateSizeSimilarityScoreV2(
            targetChannelInfo.subscribers,
            candidate.subscribers,
          );
          const sourceBonus =
            candidate.sources.size > 1 ? 15 : candidate.sources.has('related') ? 10 : 5;
          const priority =
            candidate.relatedHits * 20 +
            (candidate.queryHits || 0) * 12 +
            sourceBonus +
            sizeSimilarity * 0.4;
          return { ...candidate, priority };
        })
        .sort((a, b) => b.priority - a.priority)
        .slice(0, 20);

      const maxRelatedHits = prioritizedCandidates.reduce(
        (maxHits, candidate) => Math.max(maxHits, candidate.relatedHits || 0),
        0,
      );

      const profiledCompetitors = await Promise.all(
        prioritizedCandidates.map((candidate) =>
          this.profileCompetitorCandidateV2(
            candidate,
            {
              channelId: targetChannelInfo.channelId,
              subscribers: targetChannelInfo.subscribers || 0,
              keywords: targetKeywords,
              keywordWeights: targetTopicProfile.keywordWeights,
              anchorKeywords: targetAnchorKeywords,
              shortsRatio: targetShortsRatio,
              medianDuration: targetMedianDuration,
              cadenceDays: targetCadenceDays,
            },
            maxRelatedHits,
            false,
          ),
        ),
      );

      let rankedCompetitors = profiledCompetitors
        .filter((competitor) => competitor !== null)
        .sort((a, b) => (b?.totalScore || 0) - (a?.totalScore || 0))
        .slice(0, 5);

      if (rankedCompetitors.length === 0) {
        const relaxedProfiledCompetitors = await Promise.all(
          prioritizedCandidates.slice(0, 15).map((candidate) =>
            this.profileCompetitorCandidateV2(
              candidate,
              {
                channelId: targetChannelInfo.channelId,
                subscribers: targetChannelInfo.subscribers || 0,
                keywords: targetKeywords,
                keywordWeights: targetTopicProfile.keywordWeights,
                anchorKeywords: targetAnchorKeywords,
                shortsRatio: targetShortsRatio,
                medianDuration: targetMedianDuration,
                cadenceDays: targetCadenceDays,
              },
              maxRelatedHits,
              true,
            ),
          ),
        );

        rankedCompetitors = relaxedProfiledCompetitors
          .filter((competitor) => competitor !== null)
          .sort((a, b) => (b?.totalScore || 0) - (a?.totalScore || 0))
          .slice(0, 5);
      }

      const insights = this.generateCompetitorInsightsV2(
        targetChannelInfo,
        rankedCompetitors,
        targetKeywords,
      );

      const targetChannel = {
        channelId: targetChannelInfo.channelId,
        channelName: targetChannelInfo.channelName,
        channelUrl: channelUrl,
        subscribers: targetChannelInfo.subscribers || 0,
        channelThumbnail: '',
        videoCount: targetVideos.length,
        detectedNiches: targetKeywords.slice(0, 3),
      };

      const expiresAt = new Date();
      expiresAt.setHours(expiresAt.getHours() + COMPETITOR_CACHE_TTL_HOURS);

      await this.competitorCacheModel.findOneAndUpdate(
        { cacheKey },
        {
          channelId: targetChannelInfo.channelId,
          channelUrl,
          cacheKey,
          targetChannel,
          extractedKeywords: targetKeywords.slice(0, 20),
          competitors: rankedCompetitors,
          insights,
          fetchedAt: new Date(),
          expiresAt,
          hitCount: 0,
          metadata: {
            competitorCount: rankedCompetitors.length,
            fetchDurationMs: Date.now() - startedAt,
          },
        },
        { upsert: true, new: true },
      );

      return SerializeHttpResponse(
        {
          targetChannel,
          extractedKeywords: targetKeywords.slice(0, 20),
          competitors: rankedCompetitors,
          insights,
          algorithmVersion: 'v2',
        },
        HttpStatus.OK,
        CHANNEL_ANALYTICS_SUCCESS.COMPETITORS_FOUND,
      );
    } catch (error) {
      this.logger.error('Error finding competitors v2:', error);
      return SerializeHttpError(
        null,
        HttpStatus.INTERNAL_SERVER_ERROR,
        error.message,
      );
    }
  }

  async findCompetitorsV3(userId: string, channelUrl: string) {
    const startedAt = Date.now();
    try {
      const normalizedUrl = channelUrl.toLowerCase().trim();
      const cacheKey = createHash('md5')
        .update(`competitors-v3.9:${normalizedUrl}`)
        .digest('hex');

      const cached = await this.competitorCacheModel.findOne({
        cacheKey,
        expiresAt: { $gt: new Date() },
      });

      if (
        cached &&
        Array.isArray(cached.competitors) &&
        cached.competitors.length > 0
      ) {
        await this.competitorCacheModel.updateOne(
          { _id: cached._id },
          { $inc: { hitCount: 1 } },
        );

        return SerializeHttpResponse(
          {
            targetChannel: cached.targetChannel,
            extractedKeywords: cached.extractedKeywords,
            competitors: cached.competitors,
            insights: cached.insights,
            fromCache: true,
            algorithmVersion: 'v3.9',
          },
          HttpStatus.OK,
          CHANNEL_ANALYTICS_SUCCESS.COMPETITORS_FOUND,
        );
      }

      if (cached && (!Array.isArray(cached.competitors) || cached.competitors.length === 0)) {
        await this.competitorCacheModel.deleteOne({ _id: cached._id });
      }

      const targetProfile = await this.fetchChannelProfileWithYtDlpV3(
        channelUrl,
        35,
        undefined,
        undefined,
        { skipYtDlp: false },
      );

      if (!targetProfile || !Array.isArray(targetProfile.videos)) {
        return SerializeHttpError(
          null,
          HttpStatus.BAD_REQUEST,
          CHANNEL_ANALYTICS_ERRORS.CHANNEL_NOT_FOUND,
        );
      }

      if (targetProfile.videos.length < 8) {
        return SerializeHttpError(
          null,
          HttpStatus.BAD_REQUEST,
          'Not enough public videos found to identify competitors confidently.',
        );
      }

      const targetTopicProfile = this.buildTopicFingerprintV2(targetProfile.videos);
      const heuristicKeywords = this.sanitizeFingerprintKeywordsV3(
        targetTopicProfile.keywords,
        targetProfile.channelName,
        targetProfile.videos,
      ).slice(0, 20);
      const llmSearchPlan = await this.generateSearchPlanWithLLMV3(
        targetProfile.channelName,
        targetProfile.videos,
        heuristicKeywords,
      );
      const targetKeywords = this.mergeTargetKeywordsV3(
        heuristicKeywords,
        llmSearchPlan.themes,
      ).slice(0, 20);
      const targetAnchorKeywords = this.buildAnchorKeywordsV2(targetKeywords);
      const targetKeywordWeights = this.buildKeywordWeightMapV3(
        targetKeywords,
        targetTopicProfile.keywordWeights,
      );
      const llmSearchQueries = llmSearchPlan.queries;

      const fallbackQueries = this.buildCompetitorSearchQueriesV2(
        targetProfile.channelName,
        targetKeywords,
        this.calculateShortsRatioV2(targetProfile.videos) >= 0.5,
      );

      const searchQueries = [...new Set([...llmSearchQueries, ...fallbackQueries])]
        .filter(Boolean)
        .slice(0, 5);

      const queryResults = await Promise.all(
        searchQueries.map((query) => this.searchVideosByQueryWithYtDlpV3(query, 24)),
      );
      const searchVideos = queryResults.flat();

      const targetNameNormalized = this.normalizeChannelNameV3(
        targetProfile.channelName,
      );
      const targetId = targetProfile.channelId;

      const candidateMap = new Map<string, any>();

      searchVideos.forEach((video) => {
        const candidateChannelId =
          video.channelId ||
          video.uploaderId ||
          this.normalizeChannelNameV3(video.channelName || '');
        if (!candidateChannelId) return;

        const candidateChannelName = video.channelName || '';
        if (
          targetId &&
          video.channelId &&
          video.channelId === targetId
        ) {
          return;
        }
        if (
          candidateChannelName &&
          this.normalizeChannelNameV3(candidateChannelName) ===
          targetNameNormalized
        ) {
          return;
        }

        const existing = candidateMap.get(candidateChannelId);
        if (existing) {
          existing.queryHits += 1;
          if (video.query) existing.queries.add(video.query);
          if (video.title) existing.matchedTitles.add(video.title);
          if (!existing.sampleVideo && video.videoId) {
            existing.sampleVideo = {
              title: video.title || '',
              views: video.views || 0,
              likes: video.likes || 0,
              videoUrl: `https://www.youtube.com/watch?v=${video.videoId}`,
            };
          }
          return;
        }

        candidateMap.set(candidateChannelId, {
          channelId: video.channelId || '',
          channelName: candidateChannelName,
          channelUrl:
            video.channelUrl ||
            (video.channelId
              ? `https://www.youtube.com/channel/${video.channelId}`
              : ''),
          channelThumbnail: video.channelThumbnail || '',
          subscribers: 0,
          queryHits: 1,
          queries: new Set<string>(video.query ? [video.query] : []),
          matchedTitles: new Set<string>(video.title ? [video.title] : []),
          sampleVideo: video.videoId
            ? {
              title: video.title || '',
              views: video.views || 0,
              likes: video.likes || 0,
              videoUrl: `https://www.youtube.com/watch?v=${video.videoId}`,
            }
            : null,
        });
      });

      const seedCandidates = Array.from(candidateMap.values())
        .sort((a, b) => b.queryHits - a.queryHits)
        .slice(0, 18);

      if (seedCandidates.length === 0) {
        return SerializeHttpResponse(
          {
            targetChannel: {
              channelId: targetProfile.channelId,
              channelName: targetProfile.channelName,
              channelUrl: targetProfile.channelUrl || channelUrl,
              subscribers: targetProfile.subscribers || 0,
              channelThumbnail: targetProfile.channelThumbnail || '',
              videoCount: targetProfile.videos.length,
              detectedNiches: targetKeywords.slice(0, 3),
            },
            extractedKeywords: targetKeywords,
            competitors: [],
            insights: ['No candidate channels found from the generated search intents.'],
            algorithmVersion: 'v3.9',
          },
          HttpStatus.OK,
          CHANNEL_ANALYTICS_SUCCESS.COMPETITORS_FOUND,
        );
      }

      const candidateProfiles = await Promise.all(
        seedCandidates.map((candidate) =>
          this.fetchChannelProfileWithYtDlpV3(
            candidate.channelUrl ||
            (candidate.channelId
              ? `https://www.youtube.com/channel/${candidate.channelId}`
              : `https://www.youtube.com/@${candidate.channelName.replace(/\s+/g, '')}`),
            14,
            candidate.channelId || undefined,
            candidate.channelName || undefined,
            { skipYtDlp: targetProfile.fetchSource !== 'ytdlp' },
          ),
        ),
      );

      const candidateBundles = seedCandidates
        .map((candidate, index) => ({
          seed: candidate,
          profile: candidateProfiles[index],
        }))
        .filter((bundle) => {
          if (!bundle.profile) return false;
          if (!Array.isArray(bundle.profile.videos)) return false;
          const minCandidateVideos = this.disableEmbeddingsV3 ? 4 : 6;
          if (bundle.profile.videos.length < minCandidateVideos) return false;

          const candidateName = this.normalizeChannelNameV3(
            bundle.profile.channelName || bundle.seed.channelName,
          );
          if (candidateName && candidateName === targetNameNormalized) return false;
          if (
            targetId &&
            bundle.profile.channelId &&
            bundle.profile.channelId === targetId
          ) {
            return false;
          }
          return true;
        });

      if (candidateBundles.length === 0) {
        return SerializeHttpResponse(
          {
            targetChannel: {
              channelId: targetProfile.channelId,
              channelName: targetProfile.channelName,
              channelUrl: targetProfile.channelUrl || channelUrl,
              subscribers: targetProfile.subscribers || 0,
              channelThumbnail: targetProfile.channelThumbnail || '',
              videoCount: targetProfile.videos.length,
              detectedNiches: targetKeywords.slice(0, 3),
            },
            extractedKeywords: targetKeywords,
            competitors: [],
            insights: ['No candidate channels had enough recent public videos for AI comparison.'],
            algorithmVersion: 'v3.9',
          },
          HttpStatus.OK,
          CHANNEL_ANALYTICS_SUCCESS.COMPETITORS_FOUND,
        );
      }

      const targetSummary = this.buildChannelSummaryTextV3(
        targetProfile,
        targetKeywords,
      );
      const targetArchetype = this.inferChannelArchetypeV3(
        targetProfile.channelName,
        targetProfile.videos,
      );
      const candidateSummaries = candidateBundles.map((bundle) =>
        this.buildChannelSummaryTextV3(
          bundle.profile,
          this.sanitizeFingerprintKeywordsV3(
            this.buildTopicFingerprintV2(bundle.profile.videos).keywords,
            bundle.profile.channelName,
            bundle.profile.videos,
          ).slice(0, 20),
        ),
      );

      let embeddings: number[][] = [];
      if (!this.disableEmbeddingsV3) {
        try {
          embeddings = await this.openAIService.generateEmbeddingsBatch([
            targetSummary,
            ...candidateSummaries,
          ]);
        } catch (embeddingError) {
          const message = String(embeddingError?.message || '');
          if (message.includes('429') || message.toLowerCase().includes('quota')) {
            this.disableEmbeddingsV3 = true;
          }
          this.logger.warn(
            `Embedding generation failed in competitors v3: ${message}`,
          );
        }
      }

      const targetEmbedding = embeddings[0] || [];
      const embeddingsAvailable = targetEmbedding.length > 0;
      const totalSearchQueries = Math.max(1, searchQueries.length);
      const targetTitleTokens = this.buildTitleTokenSetV3(targetProfile.videos);
      const maxQueryHits = Math.max(
        1,
        ...candidateBundles.map((bundle) => bundle.seed.queryHits || 0),
      );

      const prelimCandidates = candidateBundles
        .map((bundle, index) => {
          const candidateEmbedding = embeddings[index + 1] || [];
          const candidateTopicProfile = this.buildTopicFingerprintV2(
            bundle.profile.videos,
          );
          const candidateArchetype = this.inferChannelArchetypeV3(
            bundle.profile.channelName,
            bundle.profile.videos,
          );
          const candidateKeywords = this.sanitizeFingerprintKeywordsV3(
            candidateTopicProfile.keywords,
            bundle.profile.channelName,
            bundle.profile.videos,
          ).slice(0, 25);
          const candidateKeywordWeights = this.buildKeywordWeightMapV3(
            candidateKeywords,
            candidateTopicProfile.keywordWeights,
          );
          const topicSimilarityScore = this.calculateKeywordSimilarityScoreV2(
            targetKeywordWeights,
            candidateKeywordWeights,
          );
          const titleAnchorScore = this.calculateAnchorOverlapScoreV2(
            targetAnchorKeywords,
            Array.from(bundle.seed.matchedTitles || []),
          );
          const titleCorpusOverlapScore = this.calculateTokenSetOverlapScoreV3(
            targetTitleTokens,
            this.buildTitleTokenSetV3(bundle.profile.videos),
          );
          const lexicalSimilarityScore =
            topicSimilarityScore * 0.55 +
            titleAnchorScore * 0.2 +
            titleCorpusOverlapScore * 0.25;

          const embeddingSimilarity =
            targetEmbedding.length > 0 && candidateEmbedding.length > 0
              ? this.cosineSimilarityV3(targetEmbedding, candidateEmbedding)
              : 0;

          const queryHits = bundle.seed.queryHits || 0;
          const queryEvidenceScore = Math.min(
            100,
            (queryHits / maxQueryHits) * 100,
          );
          const queryDiversityScore = Math.min(
            100,
            ((bundle.seed.queries?.size || 0) / totalSearchQueries) * 100,
          );
          const targetSubs = targetProfile.subscribers || 0;
          const candidateSubs = bundle.profile.subscribers || 0;
          const sizeSimilarityScore =
            targetSubs > 0 && candidateSubs > 0
              ? this.calculateSizeSimilarityScoreV2(targetSubs, candidateSubs)
              : 50;

          const preScore = embeddingsAvailable
            ? embeddingSimilarity * 100 * 0.45 +
            lexicalSimilarityScore * 0.3 +
            queryEvidenceScore * 0.15 +
            queryDiversityScore * 0.05 +
            sizeSimilarityScore * 0.05
            : lexicalSimilarityScore * 0.45 +
            queryEvidenceScore * 0.3 +
            queryDiversityScore * 0.15 +
            sizeSimilarityScore * 0.1;

          return {
            ...bundle,
            embeddingSimilarity,
            topicSimilarityScore,
            titleAnchorScore,
            titleCorpusOverlapScore,
            lexicalSimilarityScore,
            candidateKeywords,
            queryEvidenceScore,
            queryDiversityScore,
            sizeSimilarityScore,
            candidateArchetype,
            preScore,
          };
        })
        .sort((a, b) => b.preScore - a.preScore)
        .slice(0, 10);

      const shouldRunLlmVerification = prelimCandidates.length > 0;
      const llmCheckLimit = embeddingsAvailable ? 8 : 4;
      const llmChecks = shouldRunLlmVerification
        ? await Promise.all(
          prelimCandidates.map((candidate, index) => {
            if (index >= llmCheckLimit) return Promise.resolve(null);
            return this.verifyCompetitorWithLLMV3(
              targetProfile,
              candidate.profile,
              targetKeywords,
              candidate.embeddingSimilarity,
              candidate.seed.queryHits || 0,
              candidate.lexicalSimilarityScore,
            );
          }),
        )
        : prelimCandidates.map(() => null);

      let finalCompetitors = prelimCandidates
        .map((candidate, index) => {
          const llmCheck = llmChecks[index];
          const llmConfidence = llmCheck?.confidence ?? 0;

          if (
            !targetArchetype.isMainstreamMedia &&
            candidate.candidateArchetype?.isMainstreamMedia &&
            candidate.topicSimilarityScore < 20
          ) {
            return null;
          }

          const deterministicSignal =
            candidate.lexicalSimilarityScore * 0.5 +
            candidate.queryEvidenceScore * 0.25 +
            candidate.queryDiversityScore * 0.15 +
            candidate.sizeSimilarityScore * 0.1;

          if (!embeddingsAvailable && candidate.topicSimilarityScore < 5) {
            return null;
          }

          const llmAllows =
            llmCheck !== null
              ? llmCheck.isCompetitor ||
              (llmConfidence >= 45 && deterministicSignal >= 48)
              : embeddingsAvailable
                ? candidate.embeddingSimilarity >= 0.5 ||
                deterministicSignal >= 55
                : deterministicSignal >= 34;

          if (!llmAllows) return null;

          const totalScore = embeddingsAvailable
            ? candidate.embeddingSimilarity * 100 * 0.45 +
            candidate.lexicalSimilarityScore * 0.25 +
            candidate.queryEvidenceScore * 0.15 +
            candidate.sizeSimilarityScore * 0.05 +
            llmConfidence * 0.1
            : candidate.lexicalSimilarityScore * 0.45 +
            candidate.queryEvidenceScore * 0.25 +
            candidate.queryDiversityScore * 0.2 +
            candidate.sizeSimilarityScore * 0.1 +
            llmConfidence * 0.05;

          if (totalScore < (embeddingsAvailable ? 42 : 30)) return null;

          const commonTopics = this.getCommonKeywordsV2(
            targetKeywords,
            candidate.candidateKeywords || [],
            8,
          );

          return {
            channelId:
              candidate.profile.channelId || candidate.seed.channelId || '',
            channelName:
              candidate.profile.channelName || candidate.seed.channelName || '',
            channelUrl:
              candidate.profile.channelUrl ||
              candidate.seed.channelUrl ||
              (candidate.profile.channelId
                ? `https://www.youtube.com/channel/${candidate.profile.channelId}`
                : ''),
            channelThumbnail:
              candidate.profile.channelThumbnail ||
              candidate.seed.channelThumbnail ||
              '',
            subscribers: candidate.profile.subscribers || 0,
            similarityPercentage: embeddingsAvailable
              ? Math.round(
                candidate.embeddingSimilarity * 100 * 0.5 +
                candidate.lexicalSimilarityScore * 0.35 +
                candidate.sizeSimilarityScore * 0.15,
              )
              : Math.round(
                candidate.lexicalSimilarityScore * 0.6 +
                candidate.queryDiversityScore * 0.2 +
                candidate.sizeSimilarityScore * 0.2,
              ),
            totalScore: Math.round(totalScore),
            embeddingSimilarityScore: Math.round(
              candidate.embeddingSimilarity * 100,
            ),
            topicSimilarityScore: Math.round(candidate.topicSimilarityScore),
            lexicalSimilarityScore: Math.round(candidate.lexicalSimilarityScore),
            queryEvidenceScore: Math.round(candidate.queryEvidenceScore),
            queryDiversityScore: Math.round(candidate.queryDiversityScore),
            titleCorpusOverlapScore: Math.round(candidate.titleCorpusOverlapScore),
            sizeSimilarityScore: Math.round(candidate.sizeSimilarityScore),
            llmConfidence,
            commonTopics,
            verificationReason:
              llmCheck?.reason ||
              (embeddingsAvailable
                ? 'Matched on search evidence, topic overlap, and semantic similarity.'
                : 'Matched on query evidence and strong topical overlap (AI quota fallback mode).'),
            sourceEvidence: {
              queries: Array.from(candidate.seed.queries || []),
              queryHits: candidate.seed.queryHits || 0,
              matchedTitles: Array.from(candidate.seed.matchedTitles || []).slice(
                0,
                5,
              ),
            },
            sampleVideo: candidate.seed.sampleVideo || null,
          };
        })
        .filter((candidate) => candidate !== null)
        .sort((a, b) => (b?.totalScore || 0) - (a?.totalScore || 0))
        .slice(0, 5);

      let usedRelaxedFallback = false;
      if (finalCompetitors.length === 0 && prelimCandidates.length > 0) {
        usedRelaxedFallback = true;
        finalCompetitors = prelimCandidates
          .map((candidate) => {
            const commonTopics = this.getCommonKeywordsV2(
              targetKeywords,
              candidate.candidateKeywords || [],
              8,
            );
            const deterministicSignal =
              candidate.lexicalSimilarityScore * 0.5 +
              candidate.queryEvidenceScore * 0.25 +
              candidate.queryDiversityScore * 0.15 +
              candidate.sizeSimilarityScore * 0.1;

            if (candidate.topicSimilarityScore < 4) return null;
            if (candidate.lexicalSimilarityScore < 12) return null;
            if (
              !targetArchetype.isMainstreamMedia &&
              candidate.candidateArchetype?.isMainstreamMedia &&
              candidate.topicSimilarityScore < 24
            ) {
              return null;
            }

            if (
              commonTopics.length === 0 &&
              candidate.titleCorpusOverlapScore < 8 &&
              candidate.queryEvidenceScore < 32
            ) {
              return null;
            }
            if (deterministicSignal < 30) return null;

            return {
              channelId:
                candidate.profile.channelId || candidate.seed.channelId || '',
              channelName:
                candidate.profile.channelName || candidate.seed.channelName || '',
              channelUrl:
                candidate.profile.channelUrl ||
                candidate.seed.channelUrl ||
                (candidate.profile.channelId
                  ? `https://www.youtube.com/channel/${candidate.profile.channelId}`
                  : ''),
              channelThumbnail:
                candidate.profile.channelThumbnail ||
                candidate.seed.channelThumbnail ||
                '',
              subscribers: candidate.profile.subscribers || 0,
              similarityPercentage: Math.round(
                candidate.lexicalSimilarityScore * 0.6 +
                candidate.queryDiversityScore * 0.2 +
                candidate.sizeSimilarityScore * 0.2,
              ),
              totalScore: Math.round(deterministicSignal),
              embeddingSimilarityScore: Math.round(
                candidate.embeddingSimilarity * 100,
              ),
              topicSimilarityScore: Math.round(candidate.topicSimilarityScore),
              lexicalSimilarityScore: Math.round(candidate.lexicalSimilarityScore),
              queryEvidenceScore: Math.round(candidate.queryEvidenceScore),
              queryDiversityScore: Math.round(candidate.queryDiversityScore),
              titleCorpusOverlapScore: Math.round(
                candidate.titleCorpusOverlapScore,
              ),
              sizeSimilarityScore: Math.round(candidate.sizeSimilarityScore),
              llmConfidence: 0,
              commonTopics,
              verificationReason:
                'Best-effort deterministic match from topic overlap and search evidence.',
              sourceEvidence: {
                queries: Array.from(candidate.seed.queries || []),
                queryHits: candidate.seed.queryHits || 0,
                matchedTitles: Array.from(candidate.seed.matchedTitles || []).slice(
                  0,
                  5,
                ),
              },
              sampleVideo: candidate.seed.sampleVideo || null,
            };
          })
          .filter((candidate) => candidate !== null)
          .sort((a, b) => (b?.totalScore || 0) - (a?.totalScore || 0))
          .slice(0, 3);
      }

      if (finalCompetitors.length === 0 && prelimCandidates.length > 0) {
        finalCompetitors = prelimCandidates
          .filter(
            (candidate) =>
              !(
                !targetArchetype.isMainstreamMedia &&
                candidate.candidateArchetype?.isMainstreamMedia
              ) &&
              candidate.queryEvidenceScore >= 45 &&
              candidate.lexicalSimilarityScore >= 16 &&
              candidate.topicSimilarityScore >= 8 &&
              candidate.titleCorpusOverlapScore >= 8,
          )
          .sort((a, b) => b.preScore - a.preScore)
          .slice(0, 2)
          .map((candidate) => ({
            channelId:
              candidate.profile.channelId || candidate.seed.channelId || '',
            channelName:
              candidate.profile.channelName || candidate.seed.channelName || '',
            channelUrl:
              candidate.profile.channelUrl ||
              candidate.seed.channelUrl ||
              (candidate.profile.channelId
                ? `https://www.youtube.com/channel/${candidate.profile.channelId}`
                : ''),
            channelThumbnail:
              candidate.profile.channelThumbnail ||
              candidate.seed.channelThumbnail ||
              '',
            subscribers: candidate.profile.subscribers || 0,
            similarityPercentage: Math.round(
              candidate.lexicalSimilarityScore * 0.6 +
              candidate.queryDiversityScore * 0.2 +
              candidate.sizeSimilarityScore * 0.2,
            ),
            totalScore: Math.round(candidate.preScore),
            embeddingSimilarityScore: Math.round(
              candidate.embeddingSimilarity * 100,
            ),
            topicSimilarityScore: Math.round(candidate.topicSimilarityScore),
            lexicalSimilarityScore: Math.round(candidate.lexicalSimilarityScore),
            queryEvidenceScore: Math.round(candidate.queryEvidenceScore),
            queryDiversityScore: Math.round(candidate.queryDiversityScore),
            titleCorpusOverlapScore: Math.round(candidate.titleCorpusOverlapScore),
            sizeSimilarityScore: Math.round(candidate.sizeSimilarityScore),
            llmConfidence: 0,
            commonTopics: this.getCommonKeywordsV2(
              targetKeywords,
              candidate.candidateKeywords || [],
              8,
            ),
            verificationReason:
              'Low-confidence fallback based on strong query evidence and partial topic overlap.',
            sourceEvidence: {
              queries: Array.from(candidate.seed.queries || []),
              queryHits: candidate.seed.queryHits || 0,
              matchedTitles: Array.from(candidate.seed.matchedTitles || []).slice(
                0,
                5,
              ),
            },
            sampleVideo: candidate.seed.sampleVideo || null,
          }));
      }

      const insights = this.generateCompetitorInsightsV3(
        targetProfile,
        finalCompetitors,
        targetKeywords,
      );
      if (usedRelaxedFallback && finalCompetitors.length > 0) {
        insights.push(
          'Returned best-effort competitors using deterministic topic/query scoring due strict-confidence filters.',
        );
      }
      if (finalCompetitors.length === 0) {
        insights.push(
          `Processed ${searchVideos.length} videos from ${searchQueries.length} search intents and evaluated ${candidateBundles.length} candidate channels.`,
        );
      }

      const targetChannel = {
        channelId: targetProfile.channelId,
        channelName: targetProfile.channelName,
        channelUrl: targetProfile.channelUrl || channelUrl,
        subscribers: targetProfile.subscribers || 0,
        channelThumbnail: targetProfile.channelThumbnail || '',
        videoCount: targetProfile.videos.length,
        detectedNiches: targetKeywords.slice(0, 3),
      };

      const expiresAt = new Date();
      expiresAt.setHours(expiresAt.getHours() + COMPETITOR_CACHE_TTL_HOURS);

      if (finalCompetitors.length > 0) {
        await this.competitorCacheModel.findOneAndUpdate(
          { cacheKey },
          {
            channelId: targetProfile.channelId,
            channelUrl,
            cacheKey,
            targetChannel,
            extractedKeywords: targetKeywords,
            competitors: finalCompetitors,
            insights,
            fetchedAt: new Date(),
            expiresAt,
            hitCount: 0,
            metadata: {
              competitorCount: finalCompetitors.length,
              fetchDurationMs: Date.now() - startedAt,
            },
          },
          { upsert: true, new: true },
        );
      }

      return SerializeHttpResponse(
        {
          targetChannel,
          extractedKeywords: targetKeywords,
          competitors: finalCompetitors,
          insights,
          algorithmVersion: 'v3.9',
        },
        HttpStatus.OK,
        CHANNEL_ANALYTICS_SUCCESS.COMPETITORS_FOUND,
      );
    } catch (error) {
      if (error instanceof HttpException) {
        throw error;
      }
      this.logger.error('Error finding competitors v3:', error);
      return SerializeHttpError(
        null,
        HttpStatus.INTERNAL_SERVER_ERROR,
        error.message,
      );
    }
  }

  private selectSeedVideosForRelatedSearchV2(videos: any[], maxSeeds = 4): any[] {
    if (!Array.isArray(videos) || videos.length === 0) return [];

    const sortedByViews = [...videos]
      .filter((video) => !!video?.videoId)
      .sort((a, b) => (b.views || 0) - (a.views || 0))
      .slice(0, 2);

    const sortedByRecency = [...videos]
      .filter((video) => !!video?.videoId)
      .sort(
        (a, b) =>
          new Date(b.publishedAt || 0).getTime() -
          new Date(a.publishedAt || 0).getTime(),
      )
      .slice(0, 3);

    const seen = new Set<string>();
    const seeds: any[] = [];

    [...sortedByViews, ...sortedByRecency].forEach((video) => {
      if (!video?.videoId || seen.has(video.videoId)) return;
      seen.add(video.videoId);
      seeds.push(video);
    });

    return seeds.slice(0, maxSeeds);
  }

  private async collectRelatedChannelEvidenceV2(
    seedVideos: any[],
    targetChannelId: string,
  ): Promise<Map<string, { hits: number; videoIds: string[]; titles: string[] }>> {
    const evidence = new Map<
      string,
      { hits: number; videoIds: Set<string>; titles: Set<string> }
    >();

    if (!seedVideos.length) return new Map();

    const relatedResults = await Promise.all(
      seedVideos.map((video) =>
        this.youtubeApiService.searchRelatedVideoChannels(video.videoId, 10),
      ),
    );

    relatedResults.flat().forEach((result) => {
      if (!result?.channelId) return;
      if (result.channelId === targetChannelId) return;

      const current = evidence.get(result.channelId) || {
        hits: 0,
        videoIds: new Set<string>(),
        titles: new Set<string>(),
      };

      current.hits += 1;
      if (result.relatedVideoId) current.videoIds.add(result.relatedVideoId);
      if (result.relatedVideoTitle) current.titles.add(result.relatedVideoTitle);
      evidence.set(result.channelId, current);
    });

    const finalEvidence = new Map<
      string,
      { hits: number; videoIds: string[]; titles: string[] }
    >();
    evidence.forEach((value, channelId) => {
      finalEvidence.set(channelId, {
        hits: value.hits,
        videoIds: Array.from(value.videoIds),
        titles: Array.from(value.titles),
      });
    });

    return finalEvidence;
  }

  private buildCompetitorSearchQueriesV2(
    channelName: string,
    targetKeywords: string[],
    isShortsFocused: boolean,
  ): string[] {
    const suffix = isShortsFocused ? 'shorts' : '';
    const queries: string[] = [];
    const sanitizedKeywords = targetKeywords
      .map((keyword) => this.normalizeTopicTokenV2(keyword))
      .filter((keyword) => keyword.length >= 3 && !this.isLowSignalTopicTokenV2(keyword))
      .slice(0, 10);

    if (sanitizedKeywords.length >= 2) {
      queries.push(
        [sanitizedKeywords[0], sanitizedKeywords[1], suffix]
          .filter(Boolean)
          .join(' '),
      );
    }

    if (sanitizedKeywords.length >= 4) {
      queries.push(
        [sanitizedKeywords[2], sanitizedKeywords[3], suffix]
          .filter(Boolean)
          .join(' '),
      );
    }

    if (sanitizedKeywords.length >= 3) {
      queries.push(
        [sanitizedKeywords[0], sanitizedKeywords[2], suffix]
          .filter(Boolean)
          .join(' '),
      );
    }

    const channelTokens = (channelName || '')
      .toLowerCase()
      .replace(/[^\w\s]/g, ' ')
      .split(/\s+/)
      .map((token) => this.normalizeTopicTokenV2(token))
      .filter(
        (token) => token.length >= 4 && !this.isLowSignalTopicTokenV2(token),
      )
      .slice(0, 2);
    if (channelTokens.length > 0) {
      queries.push([...channelTokens, suffix].filter(Boolean).join(' '));
    }

    return [...new Set(queries)].filter(Boolean);
  }

  private async profileCompetitorCandidateV2(
    candidate: any,
    targetProfile: {
      channelId: string;
      subscribers: number;
      keywords: string[];
      keywordWeights: Map<string, number>;
      anchorKeywords: string[];
      shortsRatio: number;
      medianDuration: number;
      cadenceDays: number;
    },
    maxRelatedHits: number,
    relaxed = false,
  ): Promise<any | null> {
    const candidateVideos = await this.youtubeApiService.getRecentVideos(
      candidate.uploadsPlaylistId,
      25,
    );
    if (!Array.isArray(candidateVideos) || candidateVideos.length < 8) {
      return null;
    }

    const latestPublishDate = this.getLatestPublishDateV2(candidateVideos);
    const daysSinceLatest = latestPublishDate
      ? Math.floor((Date.now() - latestPublishDate.getTime()) / (1000 * 60 * 60 * 24))
      : Number.POSITIVE_INFINITY;
    if (daysSinceLatest > (relaxed ? 300 : 180)) return null;

    const candidateTopicProfile = this.buildTopicFingerprintV2(candidateVideos);
    const candidateKeywords = candidateTopicProfile.keywords.slice(0, 25);
    const topicSimilarityScore = this.calculateKeywordSimilarityScoreV2(
      targetProfile.keywordWeights,
      candidateTopicProfile.keywordWeights,
    );

    const candidateShortsRatio = this.calculateShortsRatioV2(candidateVideos);
    if (
      targetProfile.shortsRatio >= (relaxed ? 0.75 : 0.6) &&
      candidateShortsRatio < (relaxed ? 0.15 : 0.25)
    ) {
      return null;
    }

    const candidateMedianDuration = this.calculateMedianV2(
      candidateVideos
        .map((video) => this.parseDurationToSeconds(video.duration))
        .filter((duration) => Number.isFinite(duration) && duration > 0),
    );
    const formatSimilarityScore = this.calculateFormatSimilarityScoreV2(
      targetProfile.shortsRatio,
      candidateShortsRatio,
      targetProfile.medianDuration,
      candidateMedianDuration,
    );

    const candidateCadenceDays = this.calculateUploadCadenceDaysV2(candidateVideos);
    const cadenceSimilarityScore = this.calculateCadenceSimilarityScoreV2(
      targetProfile.cadenceDays,
      candidateCadenceDays,
    );

    const sizeSimilarityScore = this.calculateSizeSimilarityScoreV2(
      targetProfile.subscribers,
      candidate.subscribers || 0,
    );

    const audienceOverlapScore = this.calculateAudienceOverlapScoreV2(
      candidate.relatedHits || 0,
      maxRelatedHits,
      candidate.sources?.size || 1,
    );
    const queryEvidenceScore = this.calculateQueryEvidenceScoreV2(
      candidate.queryHits || 0,
      candidate.sources?.size || 1,
    );
    const anchorOverlapScore = this.calculateAnchorOverlapScoreV2(
      targetProfile.anchorKeywords,
      candidateKeywords,
    );
    const queryTitleAnchorScore = this.calculateAnchorOverlapScoreV2(
      targetProfile.anchorKeywords,
      Array.from(candidate.queryTitles || []),
    );
    const effectiveAnchorScore = Math.max(
      anchorOverlapScore,
      queryTitleAnchorScore * 0.9,
    );

    const minTopicScore = relaxed
      ? 10
      : candidate.relatedHits >= 2
        ? 10
        : (candidate.queryHits || 0) >= 2
          ? 16
          : 22;
    if (topicSimilarityScore < minTopicScore) return null;

    const minAnchorScore = relaxed
      ? (candidate.relatedHits || 0) > 0
        ? 10
        : (candidate.queryHits || 0) >= 2
          ? 14
          : 18
      : candidate.relatedHits >= 2
        ? 12
        : (candidate.queryHits || 0) >= 2
          ? 22
          : 35;
    if (effectiveAnchorScore < minAnchorScore) return null;

    if (
      (candidate.relatedHits || 0) === 0 &&
      (candidate.queryHits || 0) <= 0 &&
      queryTitleAnchorScore < 20
    ) {
      return null;
    }

    if (
      relaxed &&
      (candidate.relatedHits || 0) === 0 &&
      (candidate.queryHits || 0) === 0 &&
      queryTitleAnchorScore < 18
    ) {
      return null;
    }

    const minSizeScore = relaxed
      ? 5
      : candidate.relatedHits >= 2 || (candidate.queryHits || 0) >= 2
        ? 4
        : 10;
    if (sizeSimilarityScore < minSizeScore) return null;

    const totalScore =
      topicSimilarityScore * 0.38 +
      audienceOverlapScore * 0.22 +
      queryEvidenceScore * 0.15 +
      formatSimilarityScore * 0.13 +
      sizeSimilarityScore * 0.08 +
      cadenceSimilarityScore * 0.04;

    const minTotalScore = relaxed
      ? 30
      : candidate.relatedHits >= 2 || (candidate.queryHits || 0) >= 2
        ? 36
        : 45;
    if (totalScore < minTotalScore) return null;

    const commonTopics = this.getCommonKeywordsV2(
      targetProfile.keywords,
      candidateKeywords,
      8,
    );
    const sampleVideo = this.pickSampleVideoV2(candidateVideos);

    const similarityPercentage = Math.round(
      topicSimilarityScore * 0.45 +
      anchorOverlapScore * 0.25 +
      formatSimilarityScore * 0.15 +
      sizeSimilarityScore * 0.15,
    );

    return {
      channelId: candidate.channelId,
      channelName: candidate.channelName,
      channelUrl: candidate.channelUrl,
      channelThumbnail: candidate.channelThumbnail,
      subscribers: candidate.subscribers || 0,
      similarityPercentage,
      totalScore: Math.round(totalScore),
      topicSimilarityScore: Math.round(topicSimilarityScore),
      audienceOverlapScore: Math.round(audienceOverlapScore),
      queryEvidenceScore: Math.round(queryEvidenceScore),
      anchorOverlapScore: Math.round(anchorOverlapScore),
      queryTitleAnchorScore: Math.round(queryTitleAnchorScore),
      effectiveAnchorScore: Math.round(effectiveAnchorScore),
      formatSimilarityScore: Math.round(formatSimilarityScore),
      sizeSimilarityScore: Math.round(sizeSimilarityScore),
      cadenceSimilarityScore: Math.round(cadenceSimilarityScore),
      shortsRatio: Math.round(candidateShortsRatio * 100),
      commonTopics,
      sourceEvidence: {
        sources: Array.from(candidate.sources || []),
        relatedHits: candidate.relatedHits || 0,
        relatedVideoIds: Array.from(candidate.relatedVideoIds || []),
        relatedTitles: Array.from(candidate.relatedTitles || []).slice(0, 5),
        queryHits: candidate.queryHits || 0,
        queryVideoIds: Array.from(candidate.queryVideoIds || []),
        queryTitles: Array.from(candidate.queryTitles || []).slice(0, 5),
      },
      sampleVideo: sampleVideo
        ? {
          title: sampleVideo.title,
          views: sampleVideo.views || 0,
          likes: sampleVideo.likes || 0,
          videoUrl: sampleVideo.videoUrl,
        }
        : null,
    };
  }

  private calculateShortsRatioV2(videos: any[]): number {
    if (!Array.isArray(videos) || videos.length === 0) return 0;
    const shortsCount = videos.filter(
      (video) => this.parseDurationToSeconds(video.duration) <= 60,
    ).length;
    return shortsCount / videos.length;
  }

  private calculateMedianV2(values: number[]): number {
    if (!Array.isArray(values) || values.length === 0) return 0;
    const sorted = [...values].sort((a, b) => a - b);
    const middle = Math.floor(sorted.length / 2);
    if (sorted.length % 2 === 0) {
      return (sorted[middle - 1] + sorted[middle]) / 2;
    }
    return sorted[middle];
  }

  private calculateUploadCadenceDaysV2(videos: any[]): number {
    if (!Array.isArray(videos) || videos.length < 2) return 0;

    const sorted = [...videos]
      .map((video) => new Date(video.publishedAt))
      .filter((date) => !Number.isNaN(date.getTime()))
      .sort((a, b) => a.getTime() - b.getTime());

    if (sorted.length < 2) return 0;

    const intervals: number[] = [];
    for (let index = 1; index < sorted.length; index += 1) {
      const diffDays =
        (sorted[index].getTime() - sorted[index - 1].getTime()) /
        (1000 * 60 * 60 * 24);
      if (diffDays > 0) intervals.push(diffDays);
    }

    if (intervals.length === 0) return 0;
    return intervals.reduce((sum, interval) => sum + interval, 0) / intervals.length;
  }

  private buildTopicFingerprintV2(videos: any[]): {
    keywords: string[];
    keywordWeights: Map<string, number>;
  } {
    const tokenWeights = new Map<string, number>();
    const stopWords = this.getExtendedStopWords();

    videos.forEach((video) => {
      const titleTokens = this.tokenizeText(video.title || '')
        .map((token) => this.normalizeTopicTokenV2(token))
        .filter((token) => this.isValidTopicTokenV2(token, stopWords));

      titleTokens.forEach((token) => {
        tokenWeights.set(token, (tokenWeights.get(token) || 0) + 5);
      });

      for (let i = 0; i < titleTokens.length - 1; i += 1) {
        const first = titleTokens[i];
        const second = titleTokens[i + 1];
        if (!first || !second) continue;
        if (this.isLowSignalTopicTokenV2(first) || this.isLowSignalTopicTokenV2(second)) {
          continue;
        }

        const bigram = `${first} ${second}`;
        tokenWeights.set(bigram, (tokenWeights.get(bigram) || 0) + 3);
      }

      if (Array.isArray(video.tags)) {
        video.tags.forEach((tag: string) => {
          const tagTokens = this.tokenizeText(tag || '')
            .map((token) => this.normalizeTopicTokenV2(token))
            .filter((token) => this.isValidTopicTokenV2(token, stopWords));

          tagTokens.forEach((token) => {
            tokenWeights.set(token, (tokenWeights.get(token) || 0) + 3);
          });

          if (tagTokens.length >= 2) {
            const twoWordTag = `${tagTokens[0]} ${tagTokens[1]}`;
            tokenWeights.set(twoWordTag, (tokenWeights.get(twoWordTag) || 0) + 2);
          }
        });
      }
    });

    const sorted = Array.from(tokenWeights.entries())
      .sort((a, b) => b[1] - a[1])
      .slice(0, 40);

    return {
      keywords: sorted.map(([token]) => token),
      keywordWeights: new Map(sorted),
    };
  }

  private buildAnchorKeywordsV2(keywords: string[]): string[] {
    return keywords
      .map((keyword) => this.normalizeTopicTokenV2(keyword))
      .filter(
        (keyword) =>
          keyword.length >= 4 && !this.isLowSignalTopicTokenV2(keyword),
      )
      .slice(0, 8);
  }

  private normalizeTopicTokenV2(token: string): string {
    let normalized = (token || '')
      .toLowerCase()
      .replace(/[^a-z0-9]/g, '')
      .trim();

    if (normalized.length <= 2) return normalized;

    if (normalized.endsWith('ies') && normalized.length > 5) {
      normalized = `${normalized.slice(0, -3)}y`;
    } else if (normalized.endsWith('ing') && normalized.length > 6) {
      normalized = normalized.slice(0, -3);
    } else if (normalized.endsWith('ed') && normalized.length > 5) {
      normalized = normalized.slice(0, -2);
    } else if (
      normalized.endsWith('s') &&
      normalized.length > 4 &&
      !normalized.endsWith('ss')
    ) {
      normalized = normalized.slice(0, -1);
    }

    return normalized;
  }

  private isLowSignalTopicTokenV2(token: string): boolean {
    const lowSignalTokens = new Set([
      'crazy',
      'insane',
      'unbelievable',
      'mindblowing',
      'ever',
      'she',
      'he',
      'they',
      'them',
      'guy',
      'girl',
      'man',
      'woman',
      'bro',
      'broo',
      '1000iq',
      'iq',
      'lol',
      'lmao',
      'omg',
      'wtf',
      'vs',
      'react',
      'reaction',
      'moment',
      'moments',
      'clip',
      'clips',
      'short',
      'shorts',
      'real',
      'proof',
      'put',
      'didn',
      'hour',
      'read',
      'title',
      'now',
      'eye',
      'eyes',
      'milk',
    ]);
    return lowSignalTokens.has(token);
  }

  private isValidTopicTokenV2(token: string, stopWords: Set<string>): boolean {
    if (!token) return false;
    if (token.length < 3) return false;
    if (stopWords.has(token)) return false;
    if (this.isLowSignalTopicTokenV2(token)) return false;
    if (/^\d+$/.test(token)) return false;
    if (/^[a-z]*\d+[a-z\d]*$/.test(token) && token.length >= 6) return false;
    return true;
  }

  private hasFuzzyTokenMatchV2(tokenA: string, tokenB: string): boolean {
    if (tokenA === tokenB) return true;
    if (tokenA.length < 5 || tokenB.length < 5) return false;
    return tokenA.startsWith(tokenB) || tokenB.startsWith(tokenA);
  }

  private calculateAnchorOverlapScoreV2(
    targetAnchors: string[],
    candidateKeywords: string[],
  ): number {
    if (!Array.isArray(targetAnchors) || targetAnchors.length === 0) return 0;
    if (!Array.isArray(candidateKeywords) || candidateKeywords.length === 0) return 0;

    const candidateTokens = candidateKeywords
      .flatMap((keyword) =>
        this.tokenizeText(keyword || '').map((token) =>
          this.normalizeTopicTokenV2(token),
        ),
      )
      .filter(Boolean);

    let matched = 0;
    targetAnchors.forEach((anchor) => {
      const hasMatch = candidateTokens.some((candidateToken) =>
        this.hasFuzzyTokenMatchV2(anchor, candidateToken),
      );
      if (hasMatch) matched += 1;
    });

    return (matched / targetAnchors.length) * 100;
  }

  private calculateKeywordSimilarityScoreV2(
    targetKeywordWeights: Map<string, number>,
    candidateKeywordWeights: Map<string, number>,
  ): number {
    if (!targetKeywordWeights.size || !candidateKeywordWeights.size) return 0;

    const candidateEntries = Array.from(candidateKeywordWeights.entries()).slice(0, 40);

    let overlapWeight = 0;
    let totalTargetWeight = 0;
    let matchedTokenCount = 0;

    Array.from(targetKeywordWeights.entries())
      .slice(0, 40)
      .forEach(([targetToken, targetWeight]) => {
        totalTargetWeight += targetWeight;

        const exactWeight = candidateKeywordWeights.get(targetToken);
        if (exactWeight) {
          overlapWeight += Math.min(targetWeight, exactWeight);
          matchedTokenCount += 1;
          return;
        }

        const fuzzyMatch = candidateEntries.find(([candidateToken]) =>
          this.hasFuzzyTokenMatchV2(targetToken, candidateToken),
        );
        if (fuzzyMatch) {
          overlapWeight += Math.min(targetWeight, fuzzyMatch[1]) * 0.6;
          matchedTokenCount += 1;
        }
      });

    if (totalTargetWeight === 0) return 0;

    const recall = (overlapWeight / totalTargetWeight) * 100;
    const precision =
      (matchedTokenCount / Math.max(1, Math.min(20, candidateKeywordWeights.size))) *
      100;

    return Math.min(100, recall * 0.75 + precision * 0.25);
  }

  private getCommonKeywordsV2(
    targetKeywords: string[],
    candidateKeywords: string[],
    maxItems = 8,
  ): string[] {
    const normalizedCandidate = candidateKeywords
      .map((keyword) => this.normalizeTopicTokenV2(keyword))
      .filter(Boolean);

    const result: string[] = [];
    targetKeywords.forEach((keyword) => {
      const normalized = this.normalizeTopicTokenV2(keyword);
      if (!normalized || result.length >= maxItems) return;
      const hasMatch = normalizedCandidate.some((candidateToken) =>
        this.hasFuzzyTokenMatchV2(normalized, candidateToken),
      );
      if (hasMatch && !result.includes(normalized)) {
        result.push(normalized);
      }
    });

    return result;
  }

  private calculateFormatSimilarityScoreV2(
    targetShortsRatio: number,
    candidateShortsRatio: number,
    targetMedianDuration: number,
    candidateMedianDuration: number,
  ): number {
    const shortsDistance = Math.abs(targetShortsRatio - candidateShortsRatio);
    const shortsSimilarity = Math.max(0, 100 - shortsDistance * 100);

    if (targetMedianDuration <= 0 || candidateMedianDuration <= 0) {
      return Math.round(shortsSimilarity);
    }

    const durationDistance = Math.abs(
      Math.log1p(targetMedianDuration) - Math.log1p(candidateMedianDuration),
    );
    const durationSimilarity = Math.max(
      0,
      100 - (durationDistance / Math.log1p(3600)) * 100,
    );

    return Math.round(shortsSimilarity * 0.7 + durationSimilarity * 0.3);
  }

  private calculateCadenceSimilarityScoreV2(
    targetCadenceDays: number,
    candidateCadenceDays: number,
  ): number {
    if (targetCadenceDays <= 0 || candidateCadenceDays <= 0) return 50;
    const ratio =
      Math.min(targetCadenceDays, candidateCadenceDays) /
      Math.max(targetCadenceDays, candidateCadenceDays);
    return Math.round(ratio * 100);
  }

  private calculateSizeSimilarityScoreV2(
    targetSubscribers: number,
    candidateSubscribers: number,
  ): number {
    if (targetSubscribers <= 0 || candidateSubscribers <= 0) return 0;
    const ratio =
      Math.min(targetSubscribers, candidateSubscribers) /
      Math.max(targetSubscribers, candidateSubscribers);
    return Math.round(ratio * 100);
  }

  private calculateAudienceOverlapScoreV2(
    relatedHits: number,
    maxRelatedHits: number,
    sourceCount: number,
  ): number {
    if (relatedHits <= 0) {
      return sourceCount > 1 ? 15 : 5;
    }

    if (maxRelatedHits <= 0) {
      return sourceCount > 1 ? 50 : 35;
    }

    const normalizedHits = Math.min(100, (relatedHits / maxRelatedHits) * 100);
    const sourceBonus = sourceCount > 1 ? 12 : 0;
    return Math.min(100, normalizedHits * 0.88 + sourceBonus);
  }

  private calculateQueryEvidenceScoreV2(
    queryHits: number,
    sourceCount: number,
  ): number {
    if (queryHits <= 0) return sourceCount > 1 ? 15 : 5;

    const hitScore = Math.min(100, queryHits * 30);
    const sourceBonus = sourceCount > 1 ? 10 : 0;
    return Math.min(100, hitScore + sourceBonus);
  }

  private getLatestPublishDateV2(videos: any[]): Date | null {
    if (!Array.isArray(videos) || videos.length === 0) return null;

    const latestDate = videos
      .map((video) => new Date(video.publishedAt))
      .filter((date) => !Number.isNaN(date.getTime()))
      .sort((a, b) => b.getTime() - a.getTime())[0];

    return latestDate || null;
  }

  private pickSampleVideoV2(videos: any[]): any | null {
    if (!Array.isArray(videos) || videos.length === 0) return null;

    return [...videos].sort((a, b) => (b.views || 0) - (a.views || 0))[0] || null;
  }

  private generateCompetitorInsightsV2(
    targetChannel: any,
    competitors: any[],
    keywords: string[],
  ): string[] {
    if (!Array.isArray(competitors) || competitors.length === 0) {
      return [
        'No high-confidence competitors found. This result applies strict topic and format matching to avoid false positives.',
      ];
    }

    const insights: string[] = [];
    const topCompetitor = competitors[0];

    insights.push(
      `Top match: "${topCompetitor.channelName}" with ${topCompetitor.topicSimilarityScore}% topic similarity and ${topCompetitor.audienceOverlapScore}% audience overlap.`,
    );

    if (Array.isArray(topCompetitor.commonTopics) && topCompetitor.commonTopics.length > 0) {
      insights.push(
        `Strongest shared topics: ${topCompetitor.commonTopics.slice(0, 5).join(', ')}.`,
      );
    }

    const avgCompetitorSubscribers =
      competitors
        .map((competitor) => competitor.subscribers || 0)
        .reduce((sum, value) => sum + value, 0) / competitors.length;

    if (avgCompetitorSubscribers > 0 && (targetChannel.subscribers || 0) > 0) {
      const ratio = targetChannel.subscribers / avgCompetitorSubscribers;
      if (ratio > 1.3) {
        insights.push('Your channel is larger than most matched competitors.');
      } else if (ratio < 0.7) {
        insights.push('Most matched competitors are larger; benchmark their publishing cadence and topic focus.');
      } else {
        insights.push('Your channel size is close to the matched competitor set.');
      }
    }

    if (keywords.length > 0) {
      insights.push(
        `Target fingerprint keywords: ${keywords.slice(0, 5).join(', ')}.`,
      );
    }

    return insights;
  }

  private async fetchChannelProfileWithYtDlpV3(
    channelUrl: string,
    maxVideos = 30,
    expectedChannelId?: string,
    expectedChannelName?: string,
    options?: {
      skipYtDlp?: boolean;
    },
  ): Promise<any | null> {
    const candidateUrls = this.buildChannelCandidateUrlsV3(channelUrl);
    const skipYtDlp =
      options?.skipYtDlp === true || this.disableYtdlpV3 === true;

    if (!skipYtDlp) {
      for (const candidateUrl of candidateUrls) {
        try {
          const payload = await this.runYtDlpJsonV3(
            candidateUrl,
            {
              dumpSingleJson: true,
              skipDownload: true,
              noWarnings: true,
              noCheckCertificates: true,
              playlistEnd: maxVideos,
              extractFlat: true,
              socketTimeout: 12,
              retries: 0,
              quiet: true,
            },
            this.ytdlpTimeoutMsV3,
          );
          if (!payload) continue;

          const rawEntries = Array.isArray(payload.entries) ? payload.entries : [];
          const mappedVideos = rawEntries
            .map((entry: any) => this.mapYtDlpVideoV3(entry))
            .filter((video: any) => !!video && !!video.title);

          let filteredVideos = mappedVideos;
          if (expectedChannelId) {
            const exactIdMatches = mappedVideos.filter(
              (video: any) => video.channelId === expectedChannelId,
            );
            if (exactIdMatches.length >= 4) {
              filteredVideos = exactIdMatches;
            }
          }

          if (expectedChannelName) {
            const expectedName = this.normalizeChannelNameV3(expectedChannelName);
            const nameMatches = filteredVideos.filter(
              (video: any) =>
                this.normalizeChannelNameV3(video.channelName || '') === expectedName,
            );
            if (nameMatches.length >= 4) {
              filteredVideos = nameMatches;
            }
          }

          const channelId =
            payload.channel_id ||
            payload.uploader_id ||
            expectedChannelId ||
            filteredVideos[0]?.channelId ||
            '';
          const channelName =
            payload.channel ||
            payload.uploader ||
            expectedChannelName ||
            filteredVideos[0]?.channelName ||
            '';
          const channelProfile = {
            channelId,
            channelName,
            channelUrl:
              payload.channel_url ||
              payload.uploader_url ||
              (channelId ? `https://www.youtube.com/channel/${channelId}` : candidateUrl),
            channelThumbnail:
              payload.thumbnail ||
              (Array.isArray(payload.thumbnails) ? payload.thumbnails[0]?.url : '') ||
              '',
            subscribers: this.toNumberV3(
              payload.channel_follower_count || payload.uploader_count || 0,
            ),
            videos: filteredVideos.slice(0, maxVideos),
            fetchSource: 'ytdlp',
          };

          if (channelProfile.channelName && channelProfile.videos.length > 0) {
            return channelProfile;
          }
        } catch (error) {
          const message = this.extractErrorMessageV3(
            error,
            'Unknown yt-dlp error',
          );
          if (this.shouldDisableYtDlpV3(message)) {
            this.disableYtdlpV3 = true;
            break;
          }
          this.logger.warn(
            `yt-dlp channel fetch failed (${candidateUrl}): ${message}`,
          );
        }
      }
    }

    const fallbackQuery =
      expectedChannelName ||
      this.extractHandleFromYouTubeUrlV3(channelUrl) ||
      '';
    if (fallbackQuery && !skipYtDlp && !this.disableYtdlpV3) {
      const fallbackProfile = await this.resolveChannelProfileFromSearchV3(
        fallbackQuery,
        maxVideos,
        expectedChannelId,
        expectedChannelName,
      );
      if (fallbackProfile) return fallbackProfile;
    }

    return this.fetchChannelProfileFromWebV3(
      channelUrl,
      maxVideos,
      expectedChannelId,
      expectedChannelName || fallbackQuery,
    );
  }

  private async searchVideosByQueryWithYtDlpV3(
    query: string,
    maxResults = 20,
  ): Promise<any[]> {
    if (this.disableYtdlpV3) {
      return this.searchVideosByQueryFromWebV3(query, maxResults);
    }

    try {
      const payload = await this.runYtDlpJsonV3(
        `ytsearch${maxResults}:${query}`,
        {
          dumpSingleJson: true,
          skipDownload: true,
          noWarnings: true,
          noCheckCertificates: true,
          extractFlat: true,
          socketTimeout: 8,
          retries: 0,
          quiet: true,
        },
        this.ytdlpSearchTimeoutMsV3,
      );
      if (!payload) {
        return this.searchVideosByQueryFromWebV3(query, maxResults);
      }

      const entries = Array.isArray(payload.entries) ? payload.entries : [payload];
      const results = entries
        .map((entry: any) => this.mapYtDlpVideoV3(entry, query))
        .filter((video: any) => !!video && !!video.title && !!video.channelName);
      if (results.length > 0) return results;

      return this.searchVideosByQueryFromWebV3(query, maxResults);
    } catch (error) {
      const message = this.extractErrorMessageV3(
        error,
        'Unknown yt-dlp query error',
      );
      if (this.shouldDisableYtDlpV3(message)) {
        this.disableYtdlpV3 = true;
      }
      this.logger.warn(`yt-dlp query search failed (${query}): ${message}`);
      return this.searchVideosByQueryFromWebV3(query, maxResults);
    }
  }

  private buildChannelCandidateUrlsV3(channelUrl: string): string[] {
    const normalized = (channelUrl || '').trim();
    if (!normalized) return [];

    const candidates = new Set<string>();
    candidates.add(normalized);

    if (!/\/videos\/?$/.test(normalized) && !/\/featured\/?$/.test(normalized)) {
      candidates.add(`${normalized.replace(/\/$/, '')}/videos`);
    }

    const handleMatch = normalized.match(/youtube\.com\/@([^/?]+)/i);
    if (handleMatch?.[1]) {
      candidates.add(`https://www.youtube.com/@${handleMatch[1]}`);
      candidates.add(`https://www.youtube.com/@${handleMatch[1]}/videos`);
    }

    const channelIdMatch = normalized.match(/youtube\.com\/channel\/(UC[\w-]+)/i);
    if (channelIdMatch?.[1]) {
      candidates.add(`https://www.youtube.com/channel/${channelIdMatch[1]}`);
      candidates.add(`https://www.youtube.com/channel/${channelIdMatch[1]}/videos`);
    }

    return Array.from(candidates);
  }

  private parseYtDlpPayloadV3(raw: any): any | null {
    if (!raw) return null;
    if (typeof raw === 'string') {
      try {
        return JSON.parse(raw);
      } catch {
        return null;
      }
    }
    return raw;
  }

  private async runYtDlpJsonV3(
    input: string,
    flags: Record<string, any>,
    timeoutMs: number,
  ): Promise<any | null> {
    const argBuilder =
      typeof youtubeDlExec?.args === 'function' ? youtubeDlExec.args : null;
    const cliArgs = argBuilder
      ? [input, ...argBuilder(flags)]
      : [input];

    const packageBinary = String(
      youtubeDlExec?.constants?.YOUTUBE_DL_PATH || '',
    ).trim();
    const binaryCandidates = [
      packageBinary,
      'yt-dlp',
      'youtube-dl',
    ].filter(Boolean);

    let lastError: Error | null = null;

    for (const binary of binaryCandidates) {
      try {
        const stdout = await this.executeCommandWithTimeoutV3(
          binary,
          cliArgs,
          timeoutMs,
        );
        return this.parseYtDlpPayloadV3(stdout);
      } catch (error: any) {
        const message = this.extractErrorMessageV3(error, 'yt-dlp failed');
        lastError = new Error(message);
        if (!message.toLowerCase().includes('enoent')) {
          throw lastError;
        }
      }
    }

    throw lastError || new Error('yt-dlp failed: no executable available');
  }

  private executeCommandWithTimeoutV3(
    command: string,
    args: string[],
    timeoutMs: number,
  ): Promise<string> {
    return new Promise((resolve, reject) => {
      const child = spawn(command, args, {
        stdio: ['ignore', 'pipe', 'pipe'],
      });

      let stdout = '';
      let stderr = '';
      let settled = false;

      const finish = (handler: () => void) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        handler();
      };

      const timer = setTimeout(() => {
        try {
          child.kill('SIGKILL');
        } catch {
          // no-op
        }
        finish(() => reject(new Error(`yt-dlp timed out after ${timeoutMs}ms`)));
      }, timeoutMs);

      child.stdout?.on('data', (chunk) => {
        stdout += chunk?.toString?.() || '';
      });

      child.stderr?.on('data', (chunk) => {
        stderr += chunk?.toString?.() || '';
      });

      child.on('error', (error: any) => {
        const message = error?.message || String(error || 'unknown error');
        finish(() => reject(new Error(message)));
      });

      child.on('close', (code, signal) => {
        if (code === 0) {
          finish(() => resolve(stdout));
          return;
        }

        const detail = String(stderr || signal || code || 'unknown error').trim();
        finish(() => reject(new Error(`yt-dlp failed: ${detail}`)));
      });
    });
  }

  private mapYtDlpVideoV3(entry: any, query = ''): any | null {
    if (!entry) return null;

    const videoId = entry.id || '';
    const title = entry.title || '';
    const channelId = entry.channel_id || entry.uploader_id || '';
    const channelName = entry.channel || entry.uploader || '';
    const channelUrl =
      entry.channel_url ||
      entry.uploader_url ||
      (channelId ? `https://www.youtube.com/channel/${channelId}` : '');

    if (!title || !channelName) return null;

    return {
      videoId,
      title,
      channelId,
      channelName,
      channelUrl,
      channelThumbnail: entry.channel_thumbnail || '',
      views: this.toNumberV3(entry.view_count || 0),
      likes: this.toNumberV3(entry.like_count || 0),
      duration: this.toNumberV3(entry.duration || 0),
      publishedAt: this.parseUploadDateV3(entry.upload_date),
      query,
      tags: Array.isArray(entry.tags) ? entry.tags : [],
    };
  }

  private toNumberV3(value: any): number {
    if (typeof value === 'number') return Number.isFinite(value) ? value : 0;
    if (typeof value === 'string') {
      const parsed = Number(value.replace(/[^\d.-]/g, ''));
      return Number.isFinite(parsed) ? parsed : 0;
    }
    return 0;
  }

  private parseUploadDateV3(uploadDate: string): Date | null {
    if (!uploadDate || !/^\d{8}$/.test(uploadDate)) return null;

    const year = parseInt(uploadDate.slice(0, 4), 10);
    const month = parseInt(uploadDate.slice(4, 6), 10) - 1;
    const day = parseInt(uploadDate.slice(6, 8), 10);
    const parsed = new Date(Date.UTC(year, month, day));
    if (Number.isNaN(parsed.getTime())) return null;
    return parsed;
  }

  private extractErrorMessageV3(error: any, fallback: string): string {
    const rawCandidates = [
      error?.message,
      typeof error?.stderr === 'string' ? error.stderr : '',
      typeof error?.stdout === 'string' ? error.stdout : '',
      typeof error?.toString === 'function' ? error.toString() : '',
    ];

    const messageCandidates = rawCandidates
      .map((value) => (typeof value === 'string' ? value.trim() : ''))
      .filter((value) => value.length > 0)
      .map((value) => {
        const firstLine = value.split('\n').find((line) => line.trim());
        return (firstLine || value).trim();
      })
      .filter((value) => {
        const normalized = value.toLowerCase();
        if (normalized === 'error') return false;
        if (normalized === 'error: error') return false;
        if (normalized === '[object object]') return false;
        return true;
      });

    if (messageCandidates.length === 0) return fallback;
    return messageCandidates[0];
  }

  private shouldDisableYtDlpV3(message: string): boolean {
    if (!message) return false;
    const normalized = message.toLowerCase().trim();
    if (normalized === 'error') return true;
    if (normalized.includes('ffmpeg is not installed')) return true;
    if (normalized.includes('unable to extract')) return true;
    if (normalized.includes('unsupported url')) return true;
    if (normalized.includes('command failed')) return true;
    if (normalized.includes('executable file not found')) return true;
    if (normalized.includes('enoent')) return true;
    if (normalized.includes('yt-dlp timed out')) return true;
    if (normalized.includes('yt-dlp failed')) return true;
    return false;
  }

  private async fetchChannelProfileFromWebV3(
    channelUrl: string,
    maxVideos = 30,
    expectedChannelId?: string,
    expectedChannelName?: string,
  ): Promise<any | null> {
    const candidateUrls = this.buildChannelCandidateUrlsV3(channelUrl);
    const expectedNameNorm = this.normalizeChannelNameV3(expectedChannelName || '');
    const requestedHandle = this.extractHandleFromYouTubeUrlV3(channelUrl)
      .toLowerCase()
      .trim();

    for (const candidateUrl of candidateUrls) {
      try {
        const html = await this.fetchHtmlV3(candidateUrl);
        if (!html || this.isYouTubeNotFoundPageV3(html)) continue;

        const canonicalChannelUrl = this.extractCanonicalChannelUrlFromHtmlV3(html);
        if (requestedHandle && canonicalChannelUrl) {
          const canonicalHandle = this.extractHandleFromYouTubeUrlV3(
            canonicalChannelUrl,
          )
            .toLowerCase()
            .trim();
          if (canonicalHandle && canonicalHandle !== requestedHandle) {
            continue;
          }
        }

        const discoveredChannelId =
          expectedChannelId || this.extractChannelIdFromHtmlV3(html);
        const discoveredChannelName =
          this.extractChannelNameFromHtmlV3(html) ||
          expectedChannelName ||
          this.extractHandleFromYouTubeUrlV3(candidateUrl);
        const subscribers = this.extractSubscriberCountFromHtmlV3(html);

        const videosUrl = candidateUrl.includes('/videos')
          ? candidateUrl
          : discoveredChannelId
            ? `https://www.youtube.com/channel/${discoveredChannelId}/videos`
            : `${candidateUrl.replace(/\/$/, '')}/videos`;
        const videosHtml = await this.fetchHtmlV3(videosUrl);

        const pageVideos = this.extractVideosFromYouTubeHtmlV3(
          html,
          maxVideos,
          discoveredChannelName,
          discoveredChannelId,
        );
        const videosPageVideos = this.extractVideosFromYouTubeHtmlV3(
          videosHtml,
          maxVideos,
          discoveredChannelName,
          discoveredChannelId,
        );

        let mergedVideos = this.mergeUniqueVideosV3(
          videosPageVideos,
          pageVideos,
          maxVideos,
        );

        if (mergedVideos.length < 4 && discoveredChannelId) {
          const rssVideos = await this.fetchVideosFromRssV3(
            discoveredChannelId,
            maxVideos,
            discoveredChannelName,
          );
          mergedVideos = this.mergeUniqueVideosV3(
            mergedVideos,
            rssVideos,
            maxVideos,
          );
        }

        mergedVideos = this.filterVideosByDominantChannelV3(
          mergedVideos,
          maxVideos,
          expectedChannelId || discoveredChannelId,
          expectedNameNorm ||
          this.normalizeChannelNameV3(discoveredChannelName || ''),
        );

        if (expectedChannelId) {
          const idMatches = mergedVideos.filter(
            (video: any) => video.channelId === expectedChannelId,
          );
          if (idMatches.length >= 4) {
            mergedVideos = idMatches;
          }
        }

        if (expectedNameNorm) {
          const nameMatches = mergedVideos.filter((video: any) => {
            const channelNameNorm = this.normalizeChannelNameV3(
              video.channelName || '',
            );
            return (
              channelNameNorm === expectedNameNorm ||
              channelNameNorm.includes(expectedNameNorm) ||
              expectedNameNorm.includes(channelNameNorm)
            );
          });
          if (nameMatches.length >= 4) {
            mergedVideos = nameMatches;
          }
        }

        if (mergedVideos.length < 4) continue;

        const resolvedChannelId =
          discoveredChannelId || mergedVideos[0]?.channelId || '';
        const resolvedChannelName =
          mergedVideos[0]?.channelName || discoveredChannelName || '';
        const resolvedChannelUrl = resolvedChannelId
          ? `https://www.youtube.com/channel/${resolvedChannelId}`
          : candidateUrl;

        if (!resolvedChannelName || /^youtube$/i.test(resolvedChannelName)) continue;

        return {
          channelId: resolvedChannelId,
          channelName: resolvedChannelName,
          channelUrl: resolvedChannelUrl,
          channelThumbnail: '',
          subscribers,
          videos: mergedVideos.slice(0, maxVideos),
          fetchSource: 'web',
        };
      } catch (error) {
        this.logger.warn(
          `web channel fallback failed (${candidateUrl}): ${this.extractErrorMessageV3(
            error,
            'Unknown web fallback error',
          )}`,
        );
      }
    }

    return null;
  }

  private isYouTubeNotFoundPageV3(html: string): boolean {
    if (!html) return true;
    const normalized = html.toLowerCase();
    if (normalized.includes('this page isn')) {
      if (normalized.includes('available')) return true;
    }
    if (normalized.includes('the channel does not exist')) return true;
    if (normalized.includes('channel not available')) return true;
    return false;
  }

  private extractCanonicalChannelUrlFromHtmlV3(html: string): string {
    if (!html) return '';

    const canonicalMatchA = html.match(
      /<link[^>]+rel="canonical"[^>]+href="([^"]+)"/i,
    );
    if (canonicalMatchA?.[1]) return canonicalMatchA[1].trim();

    const canonicalMatchB = html.match(
      /<link[^>]+href="([^"]+)"[^>]+rel="canonical"/i,
    );
    if (canonicalMatchB?.[1]) return canonicalMatchB[1].trim();

    const ogUrlMatch = html.match(/property="og:url"\s+content="([^"]+)"/i);
    if (ogUrlMatch?.[1]) return ogUrlMatch[1].trim();

    return '';
  }

  private filterVideosByDominantChannelV3(
    videos: any[],
    maxVideos: number,
    preferredChannelId?: string,
    preferredNameNorm?: string,
  ): any[] {
    if (!Array.isArray(videos) || videos.length === 0) return [];

    const groups = new Map<
      string,
      { channelId: string; channelName: string; videos: any[]; score: number }
    >();

    videos.forEach((video) => {
      const channelId = String(video?.channelId || '').trim();
      const channelName = String(video?.channelName || '').trim();
      const channelNameNorm = this.normalizeChannelNameV3(channelName);
      const key = channelId || channelNameNorm;
      if (!key) return;

      const existing = groups.get(key);
      if (existing) {
        existing.videos.push(video);
        existing.score += 1;
        return;
      }

      groups.set(key, {
        channelId,
        channelName,
        videos: [video],
        score: 1,
      });
    });

    if (groups.size === 0) return [];

    const preferredName = (preferredNameNorm || '').trim();
    const preferredId = (preferredChannelId || '').trim();

    const rankedGroups = Array.from(groups.values())
      .map((group) => {
        let bonus = 0;
        const groupNameNorm = this.normalizeChannelNameV3(group.channelName || '');
        if (preferredId && group.channelId === preferredId) {
          bonus += 100;
        }
        if (
          preferredName &&
          groupNameNorm &&
          (groupNameNorm === preferredName ||
            groupNameNorm.includes(preferredName) ||
            preferredName.includes(groupNameNorm))
        ) {
          bonus += 30;
        }
        return {
          ...group,
          score: group.score + bonus,
        };
      })
      .sort((a, b) => b.score - a.score);

    const dominant = rankedGroups[0];
    if (!dominant) return [];
    if (dominant.videos.length < 4) return [];

    return dominant.videos.slice(0, maxVideos);
  }

  private async searchVideosByQueryFromWebV3(
    query: string,
    maxResults = 20,
  ): Promise<any[]> {
    if (!query?.trim()) return [];

    const searchUrls = [
      `https://www.youtube.com/results?search_query=${encodeURIComponent(query)}&sp=EgIQAQ%253D%253D`,
      `https://www.youtube.com/results?search_query=${encodeURIComponent(query)}`,
    ];

    for (const searchUrl of searchUrls) {
      try {
        const html = await this.fetchHtmlV3(searchUrl);
        const videos = this.extractVideosFromYouTubeHtmlV3(
          html,
          maxResults,
        ).map((video: any) => ({ ...video, query }));

        if (videos.length > 0) {
          return videos.slice(0, maxResults);
        }
      } catch (error) {
        this.logger.warn(
          `web query search failed (${query}): ${this.extractErrorMessageV3(
            error,
            'Unknown web query search error',
          )}`,
        );
      }
    }

    return [];
  }

  private async fetchHtmlV3(url: string): Promise<string> {
    const response = await axios.get(url, {
      headers: {
        'user-agent':
          'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/132.0.0.0 Safari/537.36',
        accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        'accept-language': 'en-US,en;q=0.9',
        cookie: 'CONSENT=YES+cb.20210328-17-p0.en+FX+667; SOCS=CAI',
      },
      timeout: 20000,
    });
    return typeof response.data === 'string' ? response.data : '';
  }

  private extractChannelIdFromHtmlV3(html: string): string {
    if (!html) return '';
    const directMatch = html.match(/"channelId":"(UC[\w-]+)"/);
    if (directMatch?.[1]) return directMatch[1];

    const canonicalMatch = html.match(/youtube\.com\/channel\/(UC[\w-]+)/i);
    if (canonicalMatch?.[1]) return canonicalMatch[1];

    return '';
  }

  private extractChannelNameFromHtmlV3(html: string): string {
    if (!html) return '';
    const ogMatch = html.match(/property="og:title"\s+content="([^"]+)"/i);
    if (ogMatch?.[1]) return ogMatch[1].trim();

    const titleMatch = html.match(/<title>([^<]+)<\/title>/i);
    if (titleMatch?.[1]) {
      return titleMatch[1].replace(/\s*-\s*YouTube\s*$/i, '').trim();
    }

    return '';
  }

  private extractSubscriberCountFromHtmlV3(html: string): number {
    if (!html) return 0;
    const simpleTextMatch = html.match(
      /"subscriberCountText":\{"simpleText":"([^"]+)"/i,
    );
    if (simpleTextMatch?.[1]) {
      return this.parseHumanCountV3(simpleTextMatch[1]);
    }

    const accessibilityMatch = html.match(
      /"subscriberCountText":\{"accessibility":\{"accessibilityData":\{"label":"([^"]+)"/i,
    );
    if (accessibilityMatch?.[1]) {
      return this.parseHumanCountV3(accessibilityMatch[1]);
    }

    const genericLabelMatch = html.match(/"label":"([^"]*subscribers[^"]*)"/i);
    if (genericLabelMatch?.[1]) {
      return this.parseHumanCountV3(genericLabelMatch[1]);
    }

    return 0;
  }

  private extractVideosFromYouTubeHtmlV3(
    html: string,
    maxVideos: number,
    defaultChannelName = '',
    defaultChannelId = '',
  ): any[] {
    const initialData = this.extractYtInitialDataV3(html);
    if (!initialData) return [];
    return this.extractVideosFromYtInitialDataV3(
      initialData,
      maxVideos,
      defaultChannelName,
      defaultChannelId,
    );
  }

  private extractYtInitialDataV3(html: string): any | null {
    if (!html) return null;
    const markers = [
      'var ytInitialData = ',
      'window["ytInitialData"] = ',
      'ytInitialData = ',
    ];

    for (const marker of markers) {
      const markerIndex = html.indexOf(marker);
      if (markerIndex < 0) continue;

      const json = this.extractJsonObjectFromIndexV3(
        html,
        markerIndex + marker.length,
      );
      if (!json) continue;

      try {
        return JSON.parse(json);
      } catch {
        continue;
      }
    }

    return null;
  }

  private extractJsonObjectFromIndexV3(
    source: string,
    startIndex: number,
  ): string | null {
    let jsonStart = -1;
    let depth = 0;
    let inString = false;
    let escaped = false;

    for (let i = startIndex; i < source.length; i += 1) {
      const char = source[i];

      if (jsonStart < 0) {
        if (char === '{') {
          jsonStart = i;
          depth = 1;
        }
        continue;
      }

      if (inString) {
        if (escaped) {
          escaped = false;
          continue;
        }

        if (char === '\\') {
          escaped = true;
          continue;
        }

        if (char === '"') {
          inString = false;
        }
        continue;
      }

      if (char === '"') {
        inString = true;
        continue;
      }

      if (char === '{') depth += 1;
      if (char === '}') {
        depth -= 1;
        if (depth === 0) {
          return source.slice(jsonStart, i + 1);
        }
      }
    }

    return null;
  }

  private collectObjectsByKeyV3(node: any, key: string, collector: any[]): void {
    if (!node || collector.length > 5000) return;

    if (Array.isArray(node)) {
      node.forEach((item) => this.collectObjectsByKeyV3(item, key, collector));
      return;
    }

    if (typeof node !== 'object') return;

    if (node[key]) {
      collector.push(node[key]);
    }

    Object.values(node).forEach((value) =>
      this.collectObjectsByKeyV3(value, key, collector),
    );
  }

  private readTextFromRendererNodeV3(node: any): string {
    if (!node) return '';
    if (typeof node.simpleText === 'string') return node.simpleText.trim();
    if (Array.isArray(node.runs)) {
      return node.runs
        .map((run: any) => (typeof run?.text === 'string' ? run.text : ''))
        .join('')
        .trim();
    }
    return '';
  }

  private parseHumanCountV3(text: string): number {
    if (!text) return 0;
    const normalized = text
      .toLowerCase()
      .replace(/,/g, '')
      .replace(/(\d)\s+(?=\d)/g, '$1')
      .trim();
    const match = normalized.match(
      /([\d.]+)\s*(k|m|b|thousand|million|billion)?/,
    );
    if (!match?.[1]) return 0;

    let value = parseFloat(match[1]);
    if (!Number.isFinite(value)) return 0;

    const suffix = match[2] || '';
    if (suffix === 'k' || suffix === 'thousand') value *= 1_000;
    if (suffix === 'm' || suffix === 'million') value *= 1_000_000;
    if (suffix === 'b' || suffix === 'billion') value *= 1_000_000_000;

    return Math.round(value);
  }

  private extractVideosFromYtInitialDataV3(
    initialData: any,
    maxVideos: number,
    defaultChannelName = '',
    defaultChannelId = '',
  ): any[] {
    const renderers: any[] = [];
    this.collectObjectsByKeyV3(initialData, 'videoRenderer', renderers);

    const videoMap = new Map<string, any>();

    renderers.forEach((renderer: any) => {
      const videoId = renderer?.videoId || '';
      if (!videoId || videoMap.has(videoId)) return;

      const title = this.readTextFromRendererNodeV3(renderer?.title);
      const channelNode =
        renderer?.ownerText ||
        renderer?.longBylineText ||
        renderer?.shortBylineText;
      const channelName =
        this.readTextFromRendererNodeV3(channelNode) || defaultChannelName || '';
      const channelId =
        channelNode?.runs?.[0]?.navigationEndpoint?.browseEndpoint?.browseId ||
        defaultChannelId ||
        '';
      const canonicalBase =
        channelNode?.runs?.[0]?.navigationEndpoint?.browseEndpoint
          ?.canonicalBaseUrl || '';
      const channelUrl = canonicalBase
        ? `https://www.youtube.com${canonicalBase}`
        : channelId
          ? `https://www.youtube.com/channel/${channelId}`
          : '';

      if (!title || !channelName) return;

      const viewText = this.readTextFromRendererNodeV3(renderer?.viewCountText);
      const durationText = this.readTextFromRendererNodeV3(renderer?.lengthText);
      const publishedText = this.readTextFromRendererNodeV3(
        renderer?.publishedTimeText,
      );

      videoMap.set(videoId, {
        videoId,
        title,
        channelId,
        channelName,
        channelUrl,
        channelThumbnail: '',
        views: this.parseHumanCountV3(viewText),
        likes: 0,
        duration: durationText
          ? this.parseDurationToSeconds(durationText)
          : 0,
        publishedAt: null,
        publishedText,
        query: '',
        tags: [],
      });
    });

    return Array.from(videoMap.values()).slice(0, maxVideos);
  }

  private mergeUniqueVideosV3(
    primaryVideos: any[],
    secondaryVideos: any[],
    maxVideos: number,
  ): any[] {
    const merged = new Map<string, any>();
    [...primaryVideos, ...secondaryVideos].forEach((video) => {
      if (!video) return;
      const key =
        video.videoId ||
        `${this.normalizeChannelNameV3(video.channelName || '')}:${video.title || ''}`;
      if (!key || merged.has(key)) return;
      merged.set(key, video);
    });
    return Array.from(merged.values()).slice(0, maxVideos);
  }

  private async fetchVideosFromRssV3(
    channelId: string,
    maxVideos: number,
    defaultChannelName = '',
  ): Promise<any[]> {
    try {
      if (!channelId) return [];

      const rssUrl = `https://www.youtube.com/feeds/videos.xml?channel_id=${channelId}`;
      const response = await axios.get(rssUrl, { timeout: 15000 });
      const xml = typeof response.data === 'string' ? response.data : '';
      if (!xml) return [];

      const channelNameMatch = xml.match(/<name>([^<]+)<\/name>/i);
      const channelName = channelNameMatch?.[1] || defaultChannelName || '';
      const entries = xml.match(/<entry>[\s\S]*?<\/entry>/g) || [];

      const videos: any[] = [];
      for (const entry of entries) {
        const videoIdMatch = entry.match(/<yt:videoId>([^<]+)<\/yt:videoId>/i);
        const titleMatch = entry.match(/<title>([\s\S]*?)<\/title>/i);
        const publishedMatch = entry.match(/<published>([^<]+)<\/published>/i);
        if (!videoIdMatch?.[1] || !titleMatch?.[1]) continue;

        const publishedAt = publishedMatch?.[1]
          ? new Date(publishedMatch[1])
          : null;

        videos.push({
          videoId: videoIdMatch[1],
          title: this.decodeXmlEntitiesV3(titleMatch[1].trim()),
          channelId,
          channelName,
          channelUrl: `https://www.youtube.com/channel/${channelId}`,
          channelThumbnail: '',
          views: 0,
          likes: 0,
          duration: 0,
          publishedAt:
            publishedAt && !Number.isNaN(publishedAt.getTime())
              ? publishedAt
              : null,
          query: '',
          tags: [],
        });
      }

      return videos.slice(0, maxVideos);
    } catch (error) {
      this.logger.warn(
        `RSS fallback failed for ${channelId}: ${this.extractErrorMessageV3(
          error,
          'Unknown RSS fallback error',
        )}`,
      );
      return [];
    }
  }

  private decodeXmlEntitiesV3(value: string): string {
    if (!value) return '';
    return value
      .replace(/&amp;/g, '&')
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&quot;/g, '"')
      .replace(/&#39;/g, "'");
  }

  private extractHandleFromYouTubeUrlV3(channelUrl: string): string {
    if (!channelUrl) return '';
    const handleMatch = channelUrl.match(/youtube\.com\/@([^/?]+)/i);
    if (!handleMatch?.[1]) return '';
    return handleMatch[1].trim();
  }

  private async resolveChannelProfileFromSearchV3(
    query: string,
    maxVideos: number,
    expectedChannelId?: string,
    expectedChannelName?: string,
  ): Promise<any | null> {
    if (this.disableYtdlpV3) return null;
    try {
      const searchSize = Math.max(25, maxVideos * 2);
      const payload = await this.runYtDlpJsonV3(
        `ytsearch${searchSize}:${query}`,
        {
          dumpSingleJson: true,
          skipDownload: true,
          noWarnings: true,
          noCheckCertificates: true,
          extractFlat: true,
          socketTimeout: 8,
          retries: 0,
          quiet: true,
        },
        this.ytdlpSearchTimeoutMsV3,
      );
      if (!payload) return null;

      const entries = Array.isArray(payload.entries) ? payload.entries : [];
      const videos = entries
        .map((entry: any) => this.mapYtDlpVideoV3(entry))
        .filter((video: any) => !!video && !!video.channelName);

      if (videos.length === 0) return null;

      const grouped = new Map<
        string,
        {
          channelId: string;
          channelName: string;
          channelUrl: string;
          videos: any[];
        }
      >();

      videos.forEach((video: any) => {
        const key =
          video.channelId || this.normalizeChannelNameV3(video.channelName || '');
        if (!key) return;

        const group = grouped.get(key);
        if (group) {
          group.videos.push(video);
          return;
        }

        grouped.set(key, {
          channelId: video.channelId || '',
          channelName: video.channelName || '',
          channelUrl:
            video.channelUrl ||
            (video.channelId
              ? `https://www.youtube.com/channel/${video.channelId}`
              : ''),
          videos: [video],
        });
      });

      const expectedNameNorm = this.normalizeChannelNameV3(
        expectedChannelName || query,
      );

      const rankedGroups = Array.from(grouped.values())
        .map((group) => {
          const groupNameNorm = this.normalizeChannelNameV3(group.channelName);
          let score = group.videos.length * 10;

          if (expectedChannelId && group.channelId === expectedChannelId) {
            score += 120;
          }

          if (expectedNameNorm && groupNameNorm === expectedNameNorm) {
            score += 80;
          } else if (
            expectedNameNorm &&
            (groupNameNorm.includes(expectedNameNorm) ||
              expectedNameNorm.includes(groupNameNorm))
          ) {
            score += 35;
          }

          return { ...group, score };
        })
        .sort((a, b) => b.score - a.score);

      const bestGroup = rankedGroups[0];
      if (!bestGroup || bestGroup.videos.length < 4) return null;

      return {
        channelId: bestGroup.channelId || expectedChannelId || '',
        channelName: bestGroup.channelName || expectedChannelName || query,
        channelUrl:
          bestGroup.channelUrl ||
          (bestGroup.channelId
            ? `https://www.youtube.com/channel/${bestGroup.channelId}`
            : ''),
        channelThumbnail: '',
        subscribers: 0,
        videos: bestGroup.videos.slice(0, maxVideos),
        fetchSource: 'ytdlp-search',
      };
    } catch (error) {
      const message = this.extractErrorMessageV3(
        error,
        'Unknown yt-dlp search fallback error',
      );
      if (this.shouldDisableYtDlpV3(message)) {
        this.disableYtdlpV3 = true;
      }
      this.logger.warn(
        `yt-dlp channel fallback search failed (${query}): ${message}`,
      );
      return null;
    }
  }

  private normalizeChannelNameV3(channelName: string): string {
    return (channelName || '')
      .toLowerCase()
      .replace(/[^\w\s]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }

  private async generateSearchPlanWithLLMV3(
    channelName: string,
    videos: any[],
    targetKeywords: string[],
  ): Promise<{ queries: string[]; themes: string[] }> {
    const fallbackQueries = this.buildCompetitorSearchQueriesV2(
      channelName,
      targetKeywords,
      this.calculateShortsRatioV2(videos) >= 0.5,
    ).slice(0, 4);

    try {
      const topTitles = videos
        .slice(0, 20)
        .map((video: any, index: number) => `${index + 1}. ${video.title}`)
        .join('\n');

      const prompt = `Target channel: ${channelName}
Top keywords: ${targetKeywords.slice(0, 10).join(', ')}
Recent videos:
${topTitles}

Return JSON only:
{"queries":["4 to 6 precise YouTube search queries to find direct competing channels in same niche"],"themes":["up to 5 niche themes"]}`;

      const raw = await this.openAIService.cheapJsonExtract(
        'You generate high-precision YouTube competitor discovery queries. Prefer specific topical phrases. Avoid generic words like "viral", "funny", "best". Return valid JSON only.',
        prompt,
      );

      const cleaned = raw.trim().replace(/```json\s*|```/g, '');
      const parsed = JSON.parse(cleaned);
      const queries = Array.isArray(parsed?.queries)
        ? parsed.queries
          .map((query: any) => String(query || '').trim())
          .filter((query: string) => query.length > 0)
          .slice(0, 6)
        : [];
      const themes = Array.isArray(parsed?.themes)
        ? parsed.themes
          .map((theme: any) =>
            this.normalizeKeywordPhraseV3(String(theme || '').trim()),
          )
          .filter(
            (theme: string) =>
              theme.length >= 3 && !this.isLowSignalTopicTokenV2(theme),
          )
          .slice(0, 8)
        : [];

      return {
        queries:
          queries.length === 0
            ? fallbackQueries
            : [...new Set([...queries, ...fallbackQueries])].slice(0, 6),
        themes,
      };
    } catch (error) {
      this.logger.warn(`LLM search query generation failed in v3: ${error.message}`);
      return {
        queries: fallbackQueries,
        themes: [],
      };
    }
  }

  private normalizeKeywordPhraseV3(value: string): string {
    return String(value || '')
      .toLowerCase()
      .replace(/[^a-z0-9\s]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }

  private mergeTargetKeywordsV3(
    baseKeywords: string[],
    semanticThemes: string[],
  ): string[] {
    const stopWords = this.getExtendedStopWords();
    const normalize = (value: string) => this.normalizeKeywordPhraseV3(value);
    const isValidPhrase = (value: string): boolean => {
      if (!value) return false;
      if (value.length < 3 || value.length > 36) return false;

      const parts = value
        .split(' ')
        .map((part) => this.normalizeTopicTokenV2(part))
        .filter(Boolean);
      if (parts.length === 0 || parts.length > 4) return false;

      const validParts = parts.filter(
        (part) =>
          part.length >= 3 &&
          !stopWords.has(part) &&
          !this.isLowSignalTopicTokenV2(part),
      );
      return validParts.length >= Math.ceil(parts.length / 2);
    };

    const cleanedBase = (baseKeywords || [])
      .map((keyword) => normalize(keyword))
      .filter((keyword) => isValidPhrase(keyword));

    const cleanedThemes = (semanticThemes || [])
      .map((theme) => normalize(theme))
      .filter((theme) => isValidPhrase(theme));

    return [...new Set([...cleanedThemes, ...cleanedBase])].slice(0, 30);
  }

  private buildKeywordWeightMapV3(
    keywords: string[],
    originalWeights: Map<string, number>,
  ): Map<string, number> {
    const weighted = new Map<string, number>();
    const stopWords = this.getExtendedStopWords();
    (keywords || []).forEach((keyword, index) => {
      const phrase = this.normalizeKeywordPhraseV3(keyword);
      if (!phrase) return;
      const positionWeight = Math.max(1, 30 - index);
      const fromOriginal = originalWeights.get(phrase);
      const baseWeight = fromOriginal || positionWeight;

      this.incrementWeightInMapV3(weighted, phrase, baseWeight * 0.8);

      const tokens = phrase
        .split(' ')
        .map((token) => this.normalizeTopicTokenV2(token))
        .filter(
          (token) =>
            token.length >= 3 &&
            !stopWords.has(token) &&
            !this.isLowSignalTopicTokenV2(token),
        );

      tokens.forEach((token) =>
        this.incrementWeightInMapV3(weighted, token, baseWeight),
      );

      for (let i = 0; i < tokens.length - 1; i += 1) {
        const bigram = `${tokens[i]} ${tokens[i + 1]}`;
        this.incrementWeightInMapV3(weighted, bigram, baseWeight * 0.7);
      }
    });
    return weighted;
  }

  private incrementWeightInMapV3(
    map: Map<string, number>,
    key: string,
    increment: number,
  ): void {
    if (!key) return;
    if (!Number.isFinite(increment) || increment <= 0) return;
    map.set(key, (map.get(key) || 0) + increment);
  }

  private sanitizeFingerprintKeywordsV3(
    rawKeywords: string[],
    channelName: string,
    videos: any[],
  ): string[] {
    const titleTokenFrequency = new Map<string, number>();
    const stopWords = this.getExtendedStopWords();
    const channelTokens = this.tokenizeText(channelName || '')
      .map((token) => this.normalizeTopicTokenV2(token))
      .filter(
        (token) =>
          token.length >= 3 &&
          !this.isLowSignalTopicTokenV2(token) &&
          !stopWords.has(token),
      );
    const channelTokenSet = new Set(channelTokens);

    (videos || []).forEach((video) => {
      const tokens = this.tokenizeText(video?.title || '')
        .map((token) => this.normalizeTopicTokenV2(token))
        .filter(
          (token) =>
            token.length >= 3 &&
            !this.isLowSignalTopicTokenV2(token) &&
            !stopWords.has(token) &&
            !/^[a-z]*\d+[a-z\d]*$/.test(token),
        );
      const uniqueTokens = new Set(tokens);
      uniqueTokens.forEach((token) => {
        titleTokenFrequency.set(token, (titleTokenFrequency.get(token) || 0) + 1);
      });
    });

    const cleaned = (rawKeywords || [])
      .map((keyword) =>
        String(keyword || '')
          .toLowerCase()
          .replace(/[^a-z0-9\s]/g, ' ')
          .replace(/\s+/g, ' ')
          .trim(),
      )
      .filter((keyword) => keyword.length >= 3 && keyword.length <= 32)
      .filter((keyword) => !this.isLowSignalTopicTokenV2(keyword))
      .filter((keyword) => {
        const parts = keyword
          .split(' ')
          .map((token) => this.normalizeTopicTokenV2(token))
          .filter(
            (token) =>
              token.length >= 3 &&
              !stopWords.has(token) &&
              !this.isLowSignalTopicTokenV2(token),
          );
        if (parts.length === 0) return false;
        const maxFrequency = Math.max(
          ...parts.map((part) => titleTokenFrequency.get(part) || 0),
        );
        if (maxFrequency >= 2) return true;
        return parts.some((part) => channelTokenSet.has(part));
      });

    const deduped = [...new Set(cleaned)];
    if (deduped.length >= 8) {
      return deduped;
    }

    const frequencyBackfill = Array.from(titleTokenFrequency.entries())
      .filter(([token, frequency]) => {
        if (token.length < 3) return false;
        if (stopWords.has(token)) return false;
        if (this.isLowSignalTopicTokenV2(token)) return false;
        if (frequency >= 2) return true;
        return channelTokenSet.has(token);
      })
      .sort((a, b) => b[1] - a[1])
      .map(([token]) => token);

    const rawBackfill = (rawKeywords || [])
      .flatMap((keyword) =>
        this.normalizeKeywordPhraseV3(String(keyword || ''))
          .split(' ')
          .map((token) => this.normalizeTopicTokenV2(token))
          .filter(Boolean),
      )
      .filter((token) => {
        const tokenFrequency = titleTokenFrequency.get(token) || 0;
        if (token.length < 3 || token.length > 14) return false;
        if (stopWords.has(token)) return false;
        if (this.isLowSignalTopicTokenV2(token)) return false;
        if (/^[a-z]*\d+[a-z\d]*$/.test(token)) return false;
        if (tokenFrequency < 2 && !channelTokenSet.has(token)) return false;
        return true;
      })
      .sort(
        (a, b) =>
          (titleTokenFrequency.get(b) || 0) - (titleTokenFrequency.get(a) || 0),
      );

    return [
      ...new Set([
        ...deduped,
        ...frequencyBackfill,
        ...rawBackfill,
        ...channelTokens,
      ]),
    ].slice(0, 30);
  }

  private buildTitleTokenSetV3(videos: any[]): Set<string> {
    const stopWords = this.getExtendedStopWords();
    const tokens = new Set<string>();

    (videos || []).forEach((video) => {
      this.tokenizeText(video?.title || '')
        .map((token) => this.normalizeTopicTokenV2(token))
        .forEach((token) => {
          if (token.length < 3) return;
          if (stopWords.has(token)) return;
          if (this.isLowSignalTopicTokenV2(token)) return;
          if (/^[a-z]*\d+[a-z\d]*$/.test(token)) return;
          tokens.add(token);
        });
    });

    return tokens;
  }

  private calculateTokenSetOverlapScoreV3(
    first: Set<string>,
    second: Set<string>,
  ): number {
    if (!first?.size || !second?.size) return 0;

    let intersection = 0;
    first.forEach((token) => {
      if (second.has(token)) intersection += 1;
    });

    const union = new Set<string>([...first, ...second]).size;
    if (union <= 0) return 0;

    return (intersection / union) * 100;
  }

  private inferChannelArchetypeV3(
    channelName: string,
    videos: any[],
  ): {
    isMainstreamMedia: boolean;
    isIndependentCommentary: boolean;
  } {
    const nameNorm = this.normalizeChannelNameV3(channelName || '');
    const titleCorpus = (videos || [])
      .slice(0, 16)
      .map((video: any) => String(video?.title || '').toLowerCase())
      .join(' || ');

    const mediaBrandTokens = [
      'espn',
      'nbc',
      'cbs',
      'fox',
      'sky sports',
      'sportscaster',
      'sportscenter',
      'nfl network',
      'official',
    ];
    const broadcastTokens = [
      'highlights',
      'press conference',
      'postgame',
      'pregame',
      'full game',
      'live stream',
      'game recap',
      'clip',
      'interview',
      '|',
    ];
    const commentaryTokens = [
      'conspiracy',
      'debunk',
      'analysis',
      'breakdown',
      'explained',
      'reaction',
      'critique',
      'why',
      'myth',
      'truth',
    ];

    const nameLooksMedia = mediaBrandTokens.some((token) =>
      nameNorm.includes(token),
    );
    const broadcastHits = broadcastTokens.reduce(
      (count, token) => (titleCorpus.includes(token) ? count + 1 : count),
      0,
    );
    const commentaryHits = commentaryTokens.reduce(
      (count, token) => (titleCorpus.includes(token) ? count + 1 : count),
      0,
    );

    const isMainstreamMedia = nameLooksMedia && broadcastHits >= 2;
    const isIndependentCommentary =
      !isMainstreamMedia && (commentaryHits >= 2 || !nameLooksMedia);

    return {
      isMainstreamMedia,
      isIndependentCommentary,
    };
  }

  private buildChannelSummaryTextV3(
    profile: any,
    keywords: string[],
  ): string {
    const titles = (profile?.videos || [])
      .slice(0, 12)
      .map((video: any) => video.title)
      .filter(Boolean)
      .join(' | ');

    const shortsRatio = Math.round(
      this.calculateShortsRatioV2(profile?.videos || []) * 100,
    );

    return [
      `Channel: ${profile?.channelName || 'Unknown'}`,
      `Subscribers: ${profile?.subscribers || 0}`,
      `Shorts Ratio: ${shortsRatio}%`,
      `Keywords: ${keywords.slice(0, 12).join(', ')}`,
      `Recent Titles: ${titles}`,
    ].join('\n');
  }

  private cosineSimilarityV3(vectorA: number[], vectorB: number[]): number {
    if (!vectorA.length || !vectorB.length || vectorA.length !== vectorB.length) {
      return 0;
    }

    let dot = 0;
    let normA = 0;
    let normB = 0;

    for (let i = 0; i < vectorA.length; i += 1) {
      dot += vectorA[i] * vectorB[i];
      normA += vectorA[i] * vectorA[i];
      normB += vectorB[i] * vectorB[i];
    }

    if (normA === 0 || normB === 0) return 0;
    return dot / (Math.sqrt(normA) * Math.sqrt(normB));
  }

  private async verifyCompetitorWithLLMV3(
    targetProfile: any,
    candidateProfile: any,
    targetKeywords: string[],
    embeddingSimilarity: number,
    queryHits: number,
    lexicalSimilarity = 0,
  ): Promise<{
    isCompetitor: boolean;
    confidence: number;
    reason: string;
    sharedTopics: string[];
  } | null> {
    try {
      const targetTitles = (targetProfile?.videos || [])
        .slice(0, 8)
        .map((video: any) => video.title)
        .filter(Boolean)
        .join(' | ');
      const candidateTitles = (candidateProfile?.videos || [])
        .slice(0, 8)
        .map((video: any) => video.title)
        .filter(Boolean)
        .join(' | ');

      const prompt = `Target channel: ${targetProfile?.channelName}
Target topics: ${targetKeywords.slice(0, 10).join(', ')}
Target recent titles: ${targetTitles}

Candidate channel: ${candidateProfile?.channelName}
Candidate recent titles: ${candidateTitles}

Signals:
- embeddingSimilarity: ${(embeddingSimilarity * 100).toFixed(1)}
- queryHits: ${queryHits}
- lexicalSimilarity: ${lexicalSimilarity.toFixed(1)}

Return JSON only:
{"isCompetitor":true/false,"confidence":0-100,"reason":"short reason","sharedTopics":["up to 5 topics"]}`;

      const raw = await this.openAIService.cheapJsonExtract(
        'You are strict at identifying direct YouTube competitors. Competitors should target similar audience and content intent, not just generic entertainment overlap. Return valid JSON only.',
        prompt,
      );
      const cleaned = raw.trim().replace(/```json\s*|```/g, '');
      const parsed = JSON.parse(cleaned);

      return {
        isCompetitor: Boolean(parsed?.isCompetitor),
        confidence: Math.max(
          0,
          Math.min(100, this.toNumberV3(parsed?.confidence || 0)),
        ),
        reason: String(parsed?.reason || 'No reason provided'),
        sharedTopics: Array.isArray(parsed?.sharedTopics)
          ? parsed.sharedTopics
            .map((topic: any) => String(topic || '').trim())
            .filter((topic: string) => topic.length > 0)
            .slice(0, 5)
          : [],
      };
    } catch (error) {
      this.logger.warn(`LLM competitor verification failed in v3: ${error.message}`);
      return null;
    }
  }

  private generateCompetitorInsightsV3(
    targetProfile: any,
    competitors: any[],
    keywords: string[],
  ): string[] {
    if (!Array.isArray(competitors) || competitors.length === 0) {
      return [
        'No high-confidence competitors found from on-demand AI matching.',
      ];
    }

    const insights: string[] = [];
    const topCompetitor = competitors[0];

    if ((topCompetitor.embeddingSimilarityScore || 0) > 0) {
      insights.push(
        `Top match: "${topCompetitor.channelName}" with ${topCompetitor.embeddingSimilarityScore}% semantic similarity and ${topCompetitor.queryEvidenceScore}% query evidence.`,
      );
    } else {
      insights.push(
        `Top match: "${topCompetitor.channelName}" with ${topCompetitor.lexicalSimilarityScore}% lexical similarity and ${topCompetitor.queryEvidenceScore}% query evidence.`,
      );
    }

    if (Array.isArray(topCompetitor.commonTopics) && topCompetitor.commonTopics.length > 0) {
      insights.push(
        `Shared topics: ${topCompetitor.commonTopics.slice(0, 5).join(', ')}.`,
      );
    }

    if (keywords.length > 0) {
      insights.push(
        `Target content fingerprint: ${keywords.slice(0, 5).join(', ')}.`,
      );
    }

    const avgSubs =
      competitors.reduce(
        (sum, competitor) => sum + (competitor.subscribers || 0),
        0,
      ) / competitors.length;
    if (avgSubs > 0 && (targetProfile?.subscribers || 0) > 0) {
      const ratio = targetProfile.subscribers / avgSubs;
      if (ratio > 1.4) {
        insights.push('Your channel is larger than most AI-matched competitors.');
      } else if (ratio < 0.7) {
        insights.push('Most AI-matched competitors are larger; study their topic packaging and frequency.');
      } else {
        insights.push('Your channel size is close to the AI-matched competitor set.');
      }
    }

    return insights;
  }

  private calculateSimilarity(subs1: number, subs2: number): number {
    const ratio = Math.min(subs1, subs2) / Math.max(subs1, subs2);
    return Math.round(ratio * 100);
  }

  private extractCommonTopics(videos: any[]): string[] {
    // Extract keywords from titles
    const words: { [key: string]: number } = {};

    videos.forEach((video) => {
      const title = video.title.toLowerCase();
      const titleWords = title
        .split(/\s+/)
        .filter((w) => w.length > 3 && !this.isStopWord(w));

      titleWords.forEach((word) => {
        words[word] = (words[word] || 0) + 1;
      });
    });

    // Return top 5 topics
    return Object.entries(words)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 5)
      .map(([word]) => word);
  }

  private extractCommonTags(competitors: any[]): string[] {
    const allTopics = competitors.flatMap((c) => c.commonTopics || []);
    return [...new Set(allTopics)];
  }

  private isStopWord(word: string): boolean {
    const stopWords = ['the', 'and', 'for', 'with', 'this', 'that', 'from'];
    return stopWords.includes(word);
  }

  /**
   * Find competitors using APIFY scraping
   * Key Features:
   * 1. Scrapes target channel - Gets video data, keywords, and channel metrics
   * 2. Extracts keywords - Analyzes video titles, descriptions, and tags
   * 3. Searches for similar channels - Uses extracted keywords to find related channels
   * 4. Ranks competitors - Scores channels based on subscriber count similarity and relevance
   * 5. Returns top 5 - Outputs the most relevant competitor channels
   */
  async findCompetitorsWithApify(userId: string, channelUrl: string) {
    try {
      this.logger.log(`Finding competitors for channel: ${channelUrl}`);

      // Check cache first
      const cacheKey = createHash('md5').update(channelUrl.toLowerCase().trim()).digest('hex');
      const cached = await this.competitorCacheModel.findOne({
        cacheKey,
        expiresAt: { $gt: new Date() },
      });

      if (cached) {
        this.logger.log(`[CACHE HIT] Competitor finder for ${channelUrl}`);
        await this.competitorCacheModel.updateOne(
          { _id: cached._id },
          { $inc: { hitCount: 1 } },
        );

        return SerializeHttpResponse(
          {
            targetChannel: cached.targetChannel,
            extractedKeywords: cached.extractedKeywords,
            competitors: cached.competitors,
            insights: cached.insights,
            fromCache: true,
          },
          HttpStatus.OK,
          CHANNEL_ANALYTICS_SUCCESS.COMPETITORS_FOUND,
        );
      }

      this.logger.log(`[CACHE MISS] Competitor finder for ${channelUrl}`);

      // Step 1: Scrape target channel to get video data and metrics
      const targetChannelData = await this.apifyService.scrapeYouTubeChannel(channelUrl);

      if (!targetChannelData) {
        return SerializeHttpError(
          null,
          HttpStatus.BAD_REQUEST,
          CHANNEL_ANALYTICS_ERRORS.CHANNEL_NOT_FOUND,
        );
      }

      this.logger.log(`Target channel scraped: ${targetChannelData.channelData.channelName}`);

      // Step 2: Use LLM to detect niches + generate search queries in one cheap call.
      // This replaces brittle keyword heuristics that fail on clickbait titles.
      const isTargetShortsFocused = this.detectShortsFocused(targetChannelData.videos);
      this.logger.log(`Target channel is shorts-focused: ${isTargetShortsFocused}`);

      const channelName = targetChannelData.channelData.channelName;
      const videoTitles = targetChannelData.videos.slice(0, 20).map((v: any) => v.title).filter(Boolean);
      const { niches: detectedNiches, searchQueries: llmSearchQueries, keywords } =
        await this.detectNicheWithLLM(channelName, videoTitles);
      this.logger.log(`LLM niches: ${detectedNiches.join(', ')}`);
      this.logger.log(`LLM search queries: ${llmSearchQueries.join(', ')}`);
      this.logger.log(`LLM keywords: ${keywords.join(', ')}`);

      // Step 3: Search via Apify using LLM-generated search queries
      const apifyCompetitors = await this.apifyService.searchYouTubeChannelsByKeywords(
        keywords,
        30,
        channelName,
        detectedNiches,
        llmSearchQueries,
      );
      this.logger.log(`Apify found ${apifyCompetitors.length} potential competitors`);

      // Step 4: Search via YouTube Data API with LLM queries
      const ytSearchQueries = llmSearchQueries.slice(0, 3);

      const ytApiResults = await Promise.all(
        ytSearchQueries.map(q => this.youtubeApiService.searchChannels(q, 12)),
      );
      const ytApiChannels = ytApiResults.flat().map(c => ({
        channelId: c.channelId,
        channelName: c.channelName,
        channelUrl: c.channelUrl,
        subscribers: c.subscribers,
        channelThumbnail: c.thumbnail,
        sampleVideo: null,
      }));
      this.logger.log(`YouTube API found ${ytApiChannels.length} potential competitors`);

      // Merge both sources, deduplicate by channelId, filter out the target channel
      const targetId = targetChannelData.channelData.channelId;
      const targetName = targetChannelData.channelData.channelName?.toLowerCase();
      const seenIds = new Set<string>();
      const allCandidates = [...apifyCompetitors, ...ytApiChannels].filter(c => {
        if (!c.channelId) return false;
        if (c.channelId === targetId) return false;
        if (c.channelName?.toLowerCase() === targetName) return false;
        if (seenIds.has(c.channelId)) return false;
        seenIds.add(c.channelId);
        return true;
      });
      this.logger.log(`Merged pool: ${allCandidates.length} unique candidates`);

      // Step 5: Rank competitors based on subscriber similarity, keyword relevance, and content type
      const rankedCompetitors = this.rankCompetitors(
        allCandidates,
        targetChannelData.channelData.subscribers,
        keywords,
        isTargetShortsFocused,
      );

      // Step 6: Return top 5 competitors
      const topCompetitors = rankedCompetitors.slice(0, 5);

      // Generate insights
      const insights = this.generateCompetitorInsights(
        targetChannelData.channelData,
        topCompetitors,
        keywords,
      );

      // Build result objects
      const targetChannel = {
        channelId: targetChannelData.channelData.channelId,
        channelName: targetChannelData.channelData.channelName,
        channelUrl: targetChannelData.channelData.channelUrl,
        subscribers: targetChannelData.channelData.subscribers,
        channelThumbnail: targetChannelData.channelData.channelThumbnail,
        videoCount: targetChannelData.videos.length,
        detectedNiches,
      };
      const extractedKeywords = keywords.slice(0, 15);

      // Store in cache
      const expiresAt = new Date();
      expiresAt.setHours(expiresAt.getHours() + COMPETITOR_CACHE_TTL_HOURS);

      await this.competitorCacheModel.findOneAndUpdate(
        { cacheKey },
        {
          channelId: targetChannelData.channelData.channelId,
          channelUrl,
          cacheKey,
          targetChannel,
          extractedKeywords,
          competitors: topCompetitors,
          insights,
          fetchedAt: new Date(),
          expiresAt,
          hitCount: 0,
          metadata: {
            competitorCount: topCompetitors.length,
            fetchDurationMs: 0,
          },
        },
        { upsert: true, new: true },
      );

      return SerializeHttpResponse(
        {
          targetChannel,
          extractedKeywords,
          competitors: topCompetitors,
          insights,
        },
        HttpStatus.OK,
        CHANNEL_ANALYTICS_SUCCESS.COMPETITORS_FOUND,
      );
    } catch (error) {
      this.logger.error('Error finding competitors with APIFY:', error);
      return SerializeHttpError(
        null,
        HttpStatus.INTERNAL_SERVER_ERROR,
        error.message,
      );
    }
  }

  /**
   * Extract keywords from video titles, descriptions, and tags
   */
  private extractKeywordsFromVideos(videos: any[]): string[] {
    const keywordFrequency: Map<string, number> = new Map();
    const stopWords = this.getExtendedStopWords();

    const isNoiseWord = (word: string): boolean => {
      if (stopWords.has(word)) return true;
      if (word.length < 3) return true;
      // URLs/handles
      if (word.includes('@') || word.includes('/') || word.includes('.')) return true;
      // Pure numbers
      if (/^\d+$/.test(word)) return true;
      // Alphanumeric IDs (e.g. "abc12345")
      if (/^[a-z0-9]{8,}$/.test(word) && /\d/.test(word)) return true;
      // Instagram/social handle pattern: long lowercase word with underscores (e.g. "rolling_withtheclosseys")
      if (word.includes('_')) return true;
      // Very long single lowercase words without spaces are likely concatenated handles (e.g. "masterameriken")
      if (word.length > 12 && /^[a-z]+$/.test(word)) return true;
      return false;
    };

    videos.forEach((video) => {
      // Titles: highest priority — directly represent the content topic
      const titleWords = this.tokenizeText(video.title);
      titleWords.forEach((word) => {
        if (!isNoiseWord(word)) {
          keywordFrequency.set(word, (keywordFrequency.get(word) || 0) + 5);
        }
      });

      // Tags: curated by the creator, high signal
      if (video.tags && Array.isArray(video.tags)) {
        video.tags.forEach((tag: string) => {
          const normalizedTag = tag.toLowerCase().trim();
          if (!isNoiseWord(normalizedTag)) {
            keywordFrequency.set(normalizedTag, (keywordFrequency.get(normalizedTag) || 0) + 4);
          }
        });
      }

      // Descriptions are intentionally excluded — they contain @mentions, sponsor links,
      // promo text, and social handles that produce highly noisy keywords.
    });

    const sortedKeywords = Array.from(keywordFrequency.entries())
      .sort((a, b) => b[1] - a[1])
      .map(([keyword]) => keyword);

    return sortedKeywords.slice(0, 20);
  }

  /**
   * Tokenize text into words
   */
  private tokenizeText(text: string): string[] {
    if (!text) return [];
    return text
      .toLowerCase()
      .replace(/[^\w\s]/g, ' ')
      .split(/\s+/)
      .filter((word) => word.length > 0);
  }

  /**
   * Get extended stop words list
   */
  private getExtendedStopWords(): Set<string> {
    return new Set([
      // Common English stop words
      'the', 'and', 'for', 'with', 'this', 'that', 'from', 'are', 'was', 'were',
      'been', 'being', 'have', 'has', 'had', 'having', 'does', 'did', 'doing',
      'will', 'would', 'could', 'should', 'may', 'might', 'must', 'can', 'shall',
      'not', 'but', 'what', 'which', 'who', 'whom', 'these', 'those', 'then',
      'than', 'too', 'very', 'just', 'only', 'own', 'same', 'other', 'such',
      'into', 'over', 'after', 'before', 'between', 'under', 'again', 'further',
      'once', 'here', 'there', 'when', 'where', 'why', 'how', 'all', 'each',
      'few', 'more', 'most', 'some', 'any', 'both', 'about', 'above', 'below',
      'you', 'your', 'yours', 'yourself', 'yourselves', 'him', 'his', 'her',
      'hers', 'its', 'they', 'them', 'their', 'theirs', 'our', 'ours', 'out',
      'also', 'make', 'made', 'like', 'get', 'got', 'take', 'give', 'know',
      'think', 'want', 'see', 'look', 'find', 'come', 'way', 'use', 'used',
      'really', 'actually', 'every', 'even', 'still', 'well', 'much', 'many',
      // YouTube/Video specific
      'video', 'videos', 'channel', 'subscribe', 'subscribed', 'subscribing',
      'like', 'liked', 'share', 'shared', 'comment', 'comments', 'watch',
      'watching', 'new', 'best', 'top', 'official', 'full', 'part', 'episode',
      'link', 'links', 'click', 'check', 'below', 'description', 'down',
      'shorts', 'short', 'reels', 'reel', 'viral', 'trending', 'fyp',
      // URL fragments - must filter these out
      'https', 'http', 'www', 'com', 'org', 'net', 'co', 'io', 'ly', 'bit',
      'youtu', 'youtube', 'yt', 'utm', 'source', 'medium', 'campaign',
      // Social media platforms - not content keywords
      'patreon', 'instagram', 'twitter', 'facebook', 'tiktok', 'discord',
      'twitch', 'spotify', 'linkedin', 'snapchat', 'reddit', 'pinterest',
      'tumblr', 'threads', 'telegram', 'whatsapp', 'clubhouse',
      // Promotional terms
      'merch', 'merchandise', 'store', 'shop', 'buy', 'purchase', 'order',
      'free', 'giveaway', 'sponsor', 'sponsored', 'sponsorship', 'affiliate',
      'amazon', 'amzn', 'affiliate', 'discount', 'code', 'promo', 'coupon',
      'newsletter', 'email', 'signup', 'sign', 'join', 'follow', 'following',
      // Generic filler
      'thank', 'thanks', 'please', 'hope', 'enjoy', 'love', 'support',
      'page', 'website', 'site', 'blog', 'post', 'article', 'content',
      'creator', 'creators', 'create', 'created', 'creating',
      'music', 'song', 'audio', 'sound', 'track', // unless it's a music channel
      'credit', 'credits', 'copyright', 'rights', 'reserved', 'licensed',
    ]);
  }

  /**
   * Rank competitors based on subscriber similarity, keyword relevance, and content type match.
   * Weights: 30% subscriber similarity, 50% keyword relevance, 20% content-type bonus (shorts match).
   */
  private rankCompetitors(
    competitors: any[],
    targetSubscribers: number,
    keywords: string[],
    isTargetShortsFocused = false,
  ): any[] {
    const scoredCompetitors = competitors.map((competitor) => {
      // Subscriber similarity: 0-50 internally, then weighted down to 30% of total
      const subscriberScore = this.calculateSubscriberSimilarityScore(
        targetSubscribers,
        competitor.subscribers,
      );

      // Keyword relevance: 0-50, full weight (50% of total)
      const { relevanceScore, commonTopics } = this.calculateKeywordRelevanceWithTopics(
        competitor,
        keywords,
      );

      // Content-type bonus: 20 points if both target and competitor are shorts-focused
      const isCompetitorShorts = this.isCompetitorShortsFocused(competitor);
      const contentTypeBonus = isTargetShortsFocused && isCompetitorShorts ? 20 : 0;

      // Weighted total: subscriber at 60% of its raw value (max 30), relevance at full (max 50), bonus max 20
      const totalScore = (subscriberScore * 0.6) + relevanceScore + contentTypeBonus;

      // Calculate similarity percentage for display
      const similarityPercentage = targetSubscribers > 0 && competitor.subscribers > 0
        ? Math.round(
          (Math.min(targetSubscribers, competitor.subscribers) /
            Math.max(targetSubscribers, competitor.subscribers)) *
          100,
        )
        : 0;

      return {
        ...competitor,
        subscriberScore: Math.round(subscriberScore),
        relevanceScore: Math.round(relevanceScore),
        contentTypeBonus,
        isShortsFocused: isCompetitorShorts,
        totalScore: Math.round(totalScore),
        similarityPercentage,
        commonTopics,
      };
    });

    // Sort by total score descending
    return scoredCompetitors.sort((a, b) => b.totalScore - a.totalScore);
  }

  /**
   * Detect if a channel is primarily shorts-focused based on video durations.
   * Returns true if ≥50% of scraped videos are ≤60 seconds.
   */
  private detectShortsFocused(videos: any[]): boolean {
    if (!videos || videos.length === 0) return false;
    const shortCount = videos.filter(v => this.parseDurationToSeconds(v.duration) <= 60).length;
    return shortCount / videos.length >= 0.5;
  }

  /**
   * Estimate whether a competitor channel is shorts-focused from its sample video duration.
   */
  private isCompetitorShortsFocused(competitor: any): boolean {
    const duration = competitor.sampleVideo?.duration;
    if (!duration) return false;
    return this.parseDurationToSeconds(duration) <= 60;
  }

  /**
   * Parse a duration value (number in seconds, or "MM:SS" / "H:MM:SS" string) to seconds.
   */
  private parseDurationToSeconds(duration: any): number {
    if (!duration) return Infinity;
    if (typeof duration === 'number') return duration;
    if (typeof duration === 'string') {
      const parts = duration.split(':').map(Number);
      if (parts.length === 2) return parts[0] * 60 + parts[1];
      if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
    }
    return Infinity;
  }

  /**
   * Calculate keyword relevance score and return matching topics
   */
  private calculateKeywordRelevanceWithTopics(
    competitor: any,
    keywords: string[],
  ): { relevanceScore: number; commonTopics: string[] } {
    const competitorText = [
      competitor.channelName || '',
      competitor.sampleVideo?.title || '',
    ]
      .join(' ')
      .toLowerCase();

    const commonTopics: string[] = [];
    let weightedScore = 0;

    // Check each keyword for matches
    keywords.forEach((keyword, index) => {
      if (competitorText.includes(keyword.toLowerCase())) {
        commonTopics.push(keyword);
        // First keywords are more important (they have higher frequency in source)
        const weight = Math.max(1, 5 - index * 0.3);
        weightedScore += weight;
      }
    });

    // Max score of 50 based on weighted matches
    const maxPossibleWeight = keywords.slice(0, 10).reduce((sum, _, i) => sum + Math.max(1, 5 - i * 0.3), 0);
    const relevanceScore = Math.min(50, (weightedScore / maxPossibleWeight) * 50);

    return { relevanceScore, commonTopics };
  }

  /**
   * Calculate subscriber similarity score (0-50 points)
   * Channels with similar subscriber counts get higher scores
   */
  private calculateSubscriberSimilarityScore(
    targetSubs: number,
    competitorSubs: number,
  ): number {
    if (targetSubs === 0 || competitorSubs === 0) return 0;

    const ratio = Math.min(targetSubs, competitorSubs) / Math.max(targetSubs, competitorSubs);

    // Give higher scores to channels within similar range
    // Exact match = 50, half size = 25, etc.
    return ratio * 50;
  }

  /**
   * Detect the niche/category of a channel based on video titles and tags.
   * Use LLM to detect channel niche and generate YouTube search queries.
   * Single cheap Haiku call (~$0.0002) replaces all keyword heuristics.
   * Returns niches, search queries for finding competitors, and content keywords.
   */
  private async detectNicheWithLLM(
    channelName: string,
    videoTitles: string[],
  ): Promise<{ niches: string[]; searchQueries: string[]; keywords: string[] }> {
    const fallback = {
      niches: ['entertainment'],
      searchQueries: [`${channelName} shorts`],
      keywords: [channelName.toLowerCase()],
    };

    try {
      const titlesStr = videoTitles.slice(0, 20).map((t, i) => `${i + 1}. ${t}`).join('\n');
      const prompt = `Channel: "${channelName}"
Recent videos:
${titlesStr}

What is this channel's niche? Return JSON only:
{"niches":["primary_niche","secondary_niche"],"searchQueries":["5 YouTube search queries to find similar shorts channels"],"keywords":["5 content topic keywords"]}`;

      const response = await this.openAIService.cheapJsonExtract(
        'You identify YouTube channel niches. Return ONLY valid JSON. Niches should be specific (e.g. "fitness" not "lifestyle"). Search queries should find competitor shorts channels (include "shorts" in queries). Keywords should be actual content topics, not clickbait words like "ever" or "crazy".',
        prompt,
      );

      const parsed = JSON.parse(response.trim().replace(/```json\s*|```/g, ''));
      return {
        niches: Array.isArray(parsed.niches) ? parsed.niches.slice(0, 3) : fallback.niches,
        searchQueries: Array.isArray(parsed.searchQueries) ? parsed.searchQueries.slice(0, 6) : fallback.searchQueries,
        keywords: Array.isArray(parsed.keywords) ? parsed.keywords.slice(0, 10) : fallback.keywords,
      };
    } catch (error) {
      this.logger.warn(`LLM niche detection failed, using fallback: ${error.message}`);
      return fallback;
    }
  }

  /**
   * Legacy keyword-based niche detection (kept as fallback).
   *
   * Specificity tiers ensure highly specific niches (fitness, gaming, cooking)
   * outrank generic ones (education, entertainment) even if the channel uses
   * clickbait titles where generic words ("how", "why") appear more frequently.
   */
  private detectChannelNiche(videos: any[]): string[] {
    const nicheKeywords: Map<string, string[]> = new Map([
      ['fitness', ['fitness', 'workout', 'exercise', 'gym', 'health', 'weight', 'training', 'muscle',
        'body', 'abs', 'cardio', 'diet', 'nutrition', 'strength', 'squat', 'push', 'reps',
        'sets', 'calories', 'protein', 'shred', 'bulk', 'deadlift', 'bench', 'curl',
        'yoga', 'pilates', 'hiit', 'crossfit', 'gains', 'lifting', 'weights', 'fat', 'physique']],
      ['gaming', ['game', 'gaming', 'gameplay', 'playthrough', 'walkthrough', 'stream', 'esports',
        'gamer', 'minecraft', 'fortnite', 'roblox', 'valorant', 'fps', 'rpg', 'console', 'pc']],
      ['cooking', ['cooking', 'recipe', 'food', 'chef', 'kitchen', 'meal', 'dish', 'ingredient',
        'baking', 'cuisine', 'restaurant', 'taste', 'flavor', 'cook', 'eating', 'delicious']],
      ['beauty', ['beauty', 'makeup', 'skincare', 'skin', 'hair', 'nail', 'cosmetic', 'foundation',
        'lipstick', 'mascara', 'eyeshadow', 'moisturizer', 'serum', 'glow', 'routine']],
      ['finance', ['finance', 'money', 'investing', 'investment', 'stock', 'crypto', 'budget',
        'wealth', 'financial', 'income', 'savings', 'debt', 'bank', 'loan', 'trading']],
      ['psychology', ['psychology', 'psychological', 'mental', 'mind', 'behavior', 'cognitive',
        'therapy', 'anxiety', 'depression', 'personality', 'emotional', 'trauma', 'narcissist']],
      ['science', ['science', 'scientific', 'physics', 'biology', 'chemistry', 'space', 'universe',
        'quantum', 'evolution', 'research', 'experiment', 'molecule', 'atom', 'nasa', 'planet']],
      ['philosophy', ['philosophy', 'philosophical', 'existential', 'meaning', 'consciousness', 'reality',
        'existence', 'metaphysics', 'ethics', 'wisdom', 'stoic', 'aristotle', 'plato']],
      ['sports', ['sport', 'sports', 'football', 'basketball', 'soccer', 'baseball', 'tennis',
        'golf', 'swimming', 'marathon', 'athlete', 'championship', 'league', 'nba', 'nfl', 'mlb']],
      ['travel', ['travel', 'trip', 'vacation', 'explore', 'adventure', 'country', 'city', 'destination',
        'tourist', 'backpack', 'abroad', 'visiting', 'journey', 'flight', 'hotel']],
      ['technology', ['tech', 'technology', 'programming', 'coding', 'software', 'hardware', 'computer',
        'digital', 'artificial', 'robot', 'gadget', 'device', 'startup', 'silicon', 'neural']],
      ['self-improvement', ['motivation', 'success', 'habits', 'productivity', 'goals', 'mindset', 'growth', 'discipline', 'focus']],
      ['entertainment', ['funny', 'comedy', 'humor', 'reaction', 'challenge', 'prank', 'meme', 'viral', 'skit']],
      ['lifestyle', ['vlog', 'routine', 'living', 'home', 'family', 'morning', 'night', 'apartment']],
      ['documentary', ['documentary', 'investigation', 'history', 'historical', 'event', 'crime', 'mystery', 'expose']],
      ['education', ['education', 'educational', 'lesson', 'study', 'learn', 'tutorial', 'explained', 'knowledge', 'course']],
      ['storytelling', ['story', 'stories', 'narrative', 'tale', 'fiction', 'author', 'book']],
    ]);

    // Specific niches get a score multiplier so they outrank generic ones
    // (education, entertainment) even with fewer raw keyword hits.
    const specificityMultiplier: Record<string, number> = {
      'fitness': 3.0, 'gaming': 3.0, 'cooking': 3.0, 'beauty': 3.0, 'finance': 3.0,
      'psychology': 3.0, 'science': 2.5, 'philosophy': 2.5, 'sports': 2.5, 'travel': 2.5,
      'technology': 2.0, 'self-improvement': 1.5, 'documentary': 1.5, 'storytelling': 1.5,
      'entertainment': 1.0, 'lifestyle': 1.0, 'education': 1.0,
    };

    const nicheScores: Map<string, number> = new Map();

    videos.forEach((video) => {
      const titleLower = (video.title || '').toLowerCase();
      // Tags are creator-curated and are the most reliable niche signal
      const tagText = Array.isArray(video.tags) ? video.tags.join(' ').toLowerCase() : '';
      // Tokenize into words to avoid substring false positives
      // e.g. 'ai' matching inside 'training', 'app' inside 'happy'
      const words = new Set(`${titleLower} ${tagText}`.replace(/[^\w\s]/g, ' ').split(/\s+/).filter(w => w.length > 0));

      nicheKeywords.forEach((keywords, niche) => {
        const multiplier = specificityMultiplier[niche] ?? 1.0;
        keywords.forEach((keyword) => {
          if (words.has(keyword)) {
            nicheScores.set(niche, (nicheScores.get(niche) || 0) + multiplier);
          }
        });
      });
    });

    return Array.from(nicheScores.entries())
      .sort((a, b) => b[1] - a[1])
      .slice(0, 3)
      .filter(([_, score]) => score >= 2)
      .map(([niche]) => niche);
  }

  /**
   * Get curated YouTube search queries for a given niche.
   * Used instead of noisy extracted keywords so that clickbait-title channels
   * (e.g. "The weirdest guy ever") still produce accurate competitor searches.
   */
  private getNicheSearchTerms(niche: string): string[] {
    const nicheTerms: Record<string, string[]> = {
      'fitness': ['fitness shorts', 'workout shorts', 'gym shorts', 'exercise shorts', 'bodybuilding shorts'],
      'gaming': ['gaming shorts', 'game clips shorts', 'gaming highlights shorts', 'gamer shorts'],
      'cooking': ['cooking shorts', 'recipe shorts', 'food shorts', 'chef shorts'],
      'beauty': ['beauty shorts', 'makeup shorts', 'skincare shorts', 'hair shorts'],
      'finance': ['finance shorts', 'money shorts', 'investing shorts', 'crypto shorts'],
      'psychology': ['psychology shorts', 'mental health shorts', 'mind shorts'],
      'science': ['science shorts', 'science facts shorts', 'science explained shorts'],
      'philosophy': ['philosophy shorts', 'stoicism shorts', 'philosophical shorts'],
      'sports': ['sports shorts', 'sports highlights shorts', 'athlete shorts'],
      'travel': ['travel shorts', 'travel vlog shorts', 'adventure shorts'],
      'technology': ['tech shorts', 'technology shorts', 'coding shorts', 'gadget shorts'],
      'entertainment': ['entertainment shorts', 'funny shorts', 'comedy shorts', 'viral shorts'],
      'lifestyle': ['lifestyle shorts', 'vlog shorts', 'daily routine shorts'],
      'self-improvement': ['self improvement shorts', 'motivation shorts', 'mindset shorts', 'productivity shorts'],
      'education': ['educational shorts', 'facts shorts', 'learn shorts', 'explained shorts'],
      'documentary': ['documentary shorts', 'history shorts', 'true crime shorts'],
      'storytelling': ['storytelling shorts', 'story shorts'],
    };
    return nicheTerms[niche] ?? [`${niche} shorts`];
  }

  /**
   * Generate insights about the competitors
   */
  private generateCompetitorInsights(
    targetChannel: any,
    competitors: any[],
    keywords: string[],
  ): string[] {
    const insights: string[] = [];

    if (competitors.length === 0) {
      insights.push('No similar competitors found based on your channel content.');
      return insights;
    }

    // Top competitor insight with relevance score
    const topCompetitor = competitors[0];
    if (topCompetitor) {
      const relevanceInfo = topCompetitor.relevanceScore > 30 ? 'high' :
        topCompetitor.relevanceScore > 15 ? 'moderate' : 'low';
      insights.push(
        `Top match: "${topCompetitor.channelName}" (${topCompetitor.subscribers?.toLocaleString() || 'N/A'} subscribers) with ${relevanceInfo} content relevance.`,
      );
    }

    // Subscriber comparison insight
    const subscriberCounts = competitors.map((c) => c.subscribers).filter((s) => s > 0);
    if (subscriberCounts.length > 0 && targetChannel.subscribers > 0) {
      const avgSubs = Math.round(subscriberCounts.reduce((a, b) => a + b, 0) / subscriberCounts.length);
      const ratio = targetChannel.subscribers / avgSubs;
      let comparison = '';
      if (ratio > 1.5) {
        comparison = 'Your channel is larger than most competitors.';
      } else if (ratio > 0.7) {
        comparison = 'Your channel is similarly sized to competitors.';
      } else {
        comparison = 'Competitors average more subscribers - analyze their growth strategies.';
      }
      insights.push(
        `Average competitor: ${avgSubs.toLocaleString()} subscribers. Your channel: ${targetChannel.subscribers?.toLocaleString()}. ${comparison}`,
      );
    }

    // Keyword/topic insights
    if (keywords.length > 0) {
      insights.push(
        `Key content themes: ${keywords.slice(0, 5).join(', ')}. Focus on these topics for better discoverability.`,
      );
    }

    // Content strategy insight based on top competitor
    if (topCompetitor?.sampleVideo) {
      const engagementRate = topCompetitor.sampleVideo.views > 0
        ? ((topCompetitor.sampleVideo.likes / topCompetitor.sampleVideo.views) * 100).toFixed(1)
        : 0;
      if (parseFloat(engagementRate.toString()) > 3) {
        insights.push(
          `Top competitor's content shows ${engagementRate}% like-to-view ratio. Study their video titles and thumbnails.`,
        );
      }
    }

    return insights;
  }

  // ─────────────────────────────────────────────────────────────
  //  V4: Agentic competitor finder — Claude Sonnet + web search
  //  Zero Apify / YouTube API cost. Only Anthropic API key.
  // ─────────────────────────────────────────────────────────────

  async findCompetitorsV4(userId: string, channelUrl: string) {
    const startMs = Date.now();
    try {
      // Sanitize URL: strip ?si=, #fragments, mobile URLs, missing protocol, trailing slashes
      channelUrl = this.youtubeApiService.sanitizeChannelUrl(channelUrl);
      const normalizedUrl = channelUrl.toLowerCase();

      this.logger.log(`[V4] Finding competitors for channel: ${channelUrl} (normalized: ${normalizedUrl})`);

      // ── Cache check ──
      const cacheKey = `competitors-v4:${createHash('md5').update(normalizedUrl).digest('hex')}`;
      const cached = await this.competitorCacheModel.findOne({
        cacheKey,
        expiresAt: { $gt: new Date() },
      });

      if (cached) {
        this.logger.log(`[V4][CACHE HIT] ${channelUrl}`);
        await this.competitorCacheModel.updateOne(
          { _id: cached._id },
          { $inc: { hitCount: 1 } },
        );
        return SerializeHttpResponse(
          {
            targetChannel: cached.targetChannel,
            extractedKeywords: cached.extractedKeywords,
            competitors: cached.competitors,
            insights: cached.insights,
            fromCache: true,
          },
          HttpStatus.OK,
          CHANNEL_ANALYTICS_SUCCESS.COMPETITORS_FOUND,
        );
      }

      this.logger.log(`[V4][CACHE MISS] ${channelUrl}`);

      // ── Pre-fetch YouTube data via API ──
      const extractedHandle = this.youtubeApiService.extractChannelId(channelUrl);
      let channelDetails: any = null;
      let recentVideos: any[] = [];
      let candidateChannels: any[] = [];

      try {
        channelDetails = await this.youtubeApiService.getChannelDetails(extractedHandle);
        // getChannelDetails returns a serialized error object on failure
        if (channelDetails?.status) {
          this.logger.warn(`[V4] Could not fetch channel details for ${extractedHandle}, proceeding without pre-fetched data`);
          channelDetails = null;
        }
      } catch (err) {
        this.logger.warn(`[V4] Error fetching channel details: ${err.message}`);
      }

      if (channelDetails?.uploadsPlaylistId) {
        try {
          const videos = await this.youtubeApiService.getRecentVideos(channelDetails.uploadsPlaylistId, 10);
          if (Array.isArray(videos)) {
            recentVideos = videos;
          }
        } catch (err) {
          this.logger.warn(`[V4] Error fetching recent videos: ${err.message}`);
        }
      }

      // Search YouTube for candidate competitors by niche keywords
      if (channelDetails || recentVideos.length > 0) {
        const nicheQueries = this.deriveNicheQueries(channelDetails, recentVideos);
        this.logger.log(`[V4] Derived niche queries: ${JSON.stringify(nicheQueries)}`);

        for (const query of nicheQueries.slice(0, 3)) {
          try {
            const results = await this.youtubeApiService.searchVideoChannels(query, 10, true);
            if (Array.isArray(results)) {
              candidateChannels.push(...results);
            }
          } catch (err) {
            this.logger.warn(`[V4] Error searching for "${query}": ${err.message}`);
          }
        }

        // Deduplicate by channelId, exclude target channel
        const seenIds = new Set<string>();
        candidateChannels = candidateChannels.filter((c) => {
          if (!c?.channelId || seenIds.has(c.channelId)) return false;
          if (c.channelId === channelDetails?.channelId) return false;
          seenIds.add(c.channelId);
          return true;
        });

        // Fetch full details for unique candidate channels
        if (candidateChannels.length > 0) {
          const uniqueIds = candidateChannels.map((c) => c.channelId).slice(0, 20);
          try {
            const details = await this.youtubeApiService.getChannelsByIds(uniqueIds);
            if (Array.isArray(details) && details.length > 0) {
              // Merge subscriber info into candidates
              const detailMap = new Map(details.map((d) => [d.channelId, d]));
              candidateChannels = candidateChannels
                .map((c) => ({ ...c, ...(detailMap.get(c.channelId) || {}) }))
                .filter((c) => c.subscribers >= 10000); // Only keep channels with 10K+ subs
            }
          } catch (err) {
            this.logger.warn(`[V4] Error fetching candidate channel details: ${err.message}`);
          }
        }

        this.logger.log(`[V4] Pre-fetched ${candidateChannels.length} candidate channels`);
      }

      // ── Build pre-fetched data context block ──
      let preFetchedContext = '';
      if (channelDetails) {
        const recentTitles = recentVideos
          .slice(0, 10)
          .map((v) => v?.title)
          .filter(Boolean);

        preFetchedContext += `\n\n--- YOUTUBE DATA (from YouTube Data API — this is verified, real data) ---\n\nTARGET CHANNEL:\nName: ${channelDetails.channelName}\nSubscribers: ${channelDetails.subscribers?.toLocaleString()}\nTotal Videos: ${channelDetails.totalVideos || 'N/A'}\nDescription: ${channelDetails.description || 'N/A'}`;

        if (recentTitles.length > 0) {
          preFetchedContext += `\nRecent video titles: ${recentTitles.map((t) => `"${t}"`).join(', ')}`;
        }

        if (candidateChannels.length > 0) {
          preFetchedContext += `\n\nCANDIDATE SIMILAR CHANNELS (from YouTube search — verify and rank these):`;
          candidateChannels.slice(0, 15).forEach((c, i) => {
            preFetchedContext += `\n${i + 1}. ${c.channelName} (${c.subscribers?.toLocaleString()} subs, ID: ${c.channelId})`;
            if (c.description) {
              preFetchedContext += ` — ${c.description.substring(0, 100)}`;
            }
          });
        }

        preFetchedContext += '\n\n--- END YOUTUBE DATA ---';
      }

      // ── Build the agentic prompt ──
      const hasPreFetchedData = !!channelDetails;
      const systemPrompt = `You are a YouTube competitor analysis expert specializing in faceless YouTube Shorts creators. Your job is to find competitor channels for a given YouTube channel.

CONTEXT: The target channel is most likely a faceless YouTube Shorts creator — they make short-form vertical content (under 60 seconds) typically using stock footage, screen recordings, AI-generated visuals, or simple animations with voiceover/text overlay. Many are commentary channels that discuss people, events, or trends without ever showing the creator's face. First determine the target channel's actual format (faceless commentary, faceless compilation, face-to-camera, etc.) and then find competitors that match both the topic AND the format. If the channel isn't faceless, still find competitors in whatever format the channel actually uses.
${hasPreFetchedData ? `
You have been provided with real YouTube Data API results below. Use this as your primary source of truth for the target channel's details and as a starting pool of competitor candidates. Use web search to verify these candidates and find additional competitors NOT in the pre-fetched list. If web search returns limited results, rely more heavily on the YouTube API candidates.
` : ''}
You have access to web search. Use it strategically:
${hasPreFetchedData ? `
STEP 1: You already have the target channel's details from the YouTube API data below. Use web search to find additional context about their niche if needed.
` : `
STEP 1: Search for the target channel to understand its niche, content type, subscriber count, and recent video topics. Note that the URL handle is not always the same as the channel's display name — if your first search returns nothing useful, try splitting the handle into natural words and searching that variation too.
`}
STEP 2: Search for competitors using multiple angles. Tailor queries to the target's format:
   - If faceless: "[niche] faceless YouTube Shorts channels", "faceless [topic] commentary shorts", "faceless YouTube Shorts creators [topic]"
   - If face-to-camera: "best [niche] YouTube Shorts creators", "[topic] shorts YouTubers"
   - General: "channels similar to [channel name]", "[specific topic] shorts creators"
   - Look at listicles: "best [niche] faceless YouTube channels" or "[niche] shorts channels to watch"
   - For commentary channels: search "[niche] commentary shorts" or "[niche] compilation shorts" to find channels with matching format, not just matching topic

STEP 3 — CRITICAL VERIFICATION: For EVERY competitor you want to include, search for their exact channel name + "YouTube" to confirm:
   - The channel is ACTIVE (has uploaded content recently, not a dead/abandoned channel)
   - The channel has a meaningful subscriber count (at least 10,000+ subscribers)
   - The subscriber count and channel description match what you expect
   - The channel handle/URL is correct — do NOT guess handles, only use ones you found in search results
   If a channel appears to be empty, inactive, has very few subscribers, or you cannot confirm its details, DO NOT include it. Return fewer than 5 if needed — accuracy matters more than quantity.
${hasPreFetchedData ? `
NOTE: For candidates from the YouTube API data, you already have verified subscriber counts and channel IDs. You can use the channel ID to construct the URL as https://www.youtube.com/channel/{channelId}. Still verify they are active and in the same niche via web search when possible.
` : ''}
IMPORTANT RULES:
- Find up to 5 competitor channels. Return fewer if you cannot verify all 5 are real, active channels.
- Match the target channel's content FORMAT, not just topic. If the target is faceless, find faceless competitors. If the target is face-to-camera, find face-to-camera competitors. Do NOT return:
  - Brands, companies, or corporate media accounts (e.g. ESPN, NBC, official brand channels)
  - Long-form content creators who don't focus on Shorts
- When the target is a faceless/semi-faceless channel, strongly prefer other faceless creators. Avoid returning personal brand channels (known personalities who are the face of their channel) unless no faceless alternatives exist in that niche. The subjects or people DISCUSSED in a faceless channel's videos are not competitors — look for channels that make similar-style content about those subjects.
- Competitors should match BOTH the niche/topic AND the production style (e.g. faceless voiceover/text overlay commentary, compilation, reaction — whatever the target channel does).
- Prefer channels of similar size (subscriber count within 0.1x to 10x of target).
- Do NOT include the target channel itself.
- CHANNEL URLs: This is the #1 source of errors. NEVER construct or guess a YouTube URL. Do NOT turn a channel name like "Golden Hoops" into "/@GoldenHoops" — that is almost always wrong. You MUST copy the exact URL from a web search result (e.g. from a youtube.com link in the search results). If you cannot find the actual URL for a channel, do NOT include that channel.${hasPreFetchedData ? ' Exception: for channels from the YouTube API data, you may use https://www.youtube.com/channel/{channelId} format since the ID is verified.' : ''}

Return your response as a JSON object with this exact structure (no markdown fences, just raw JSON):
{
  "targetChannel": {
    "channelName": "string",
    "channelUrl": "string (full YouTube URL)",
    "subscribers": number,
    "niche": "string (primary niche/category)",
    "detectedNiches": ["string array of niches/topics"],
    "contentType": "shorts | longform | mixed"
  },
  "competitors": [
    {
      "channelName": "string",
      "channelUrl": "string (full YouTube URL, use /@handle format)",
      "subscribers": number,
      "similarityPercentage": number (0-100, how similar their content is),
      "commonTopics": ["string array of shared topics"],
      "reason": "string (1-2 sentence explanation of why this is a competitor)"
    }
  ],
  "insights": [
    "string (actionable insight about the competitive landscape, 3-5 insights)"
  ],
  "extractedKeywords": ["string (top 10-15 niche keywords)"]
}

CRITICAL: Your final response MUST be ONLY a valid JSON object matching the schema above. No text before or after. No explanations. No apologies. No markdown fences. If the channel is not a faceless shorts creator, find competitors in whatever niche/format the channel actually operates in. You must ALWAYS return the JSON with competitors — never refuse or explain why you can't.`;

      // Extract handle from URL to help Claude search more effectively
      const handleMatch = channelUrl.match(/\/@([^/?]+)/);
      const rawHandle = handleMatch ? handleMatch[1] : '';

      const userPrompt = `Find the top 5 competitor YouTube channels for: ${channelUrl}${rawHandle ? `\n\nChannel handle: ${rawHandle}\nSearch tip: start by searching for "${rawHandle} YouTube channel" and also try "${rawHandle}" directly on YouTube to find the channel's actual display name and content.` : ''}${preFetchedContext}

After searching, respond with ONLY the raw JSON object. Your entire response must start with { and end with }. Do not write anything else.`;

      // ── Call Claude Haiku with web search ──
      this.logger.log(`[V4] Calling Claude Haiku with web search agent...`);

      const rawResponse = await this.openAIService.claudeWebSearchCompletion(
        'claude-haiku-4-5',
        systemPrompt,
        userPrompt,
        { temperature: 0, maxTokens: 4096, maxSearches: 3 },
      );

      this.logger.log(`[V4] Got response from Claude (${rawResponse.length} chars), parsing...`);
      this.logger.debug(`[V4] Raw response preview: ${rawResponse.substring(0, 500)}`);

      // ── Parse the JSON response ──
      // JSON correction is now handled inside claudeWebSearchCompletion
      const parsed = this.parseAgentJsonResponse(rawResponse);

      if (!parsed || !parsed.competitors || !Array.isArray(parsed.competitors)) {
        this.logger.error(`[V4] Failed to parse valid competitor data. Raw (first 1000 chars): ${rawResponse.substring(0, 1000)}`);
        return SerializeHttpError(
          null,
          HttpStatus.INTERNAL_SERVER_ERROR,
          'Failed to extract competitor data from AI response',
        );
      }

      if (parsed.competitors.length === 0) {
        this.logger.warn(`[V4] Claude returned 0 competitors for ${channelUrl}`);
        return SerializeHttpError(
          null,
          HttpStatus.NOT_FOUND,
          'Could not find competitors for this channel. The channel may be too new, too small, or not publicly indexed enough for our search to analyze it.',
        );
      }

      // ── Normalize the response ──
      const targetChannel = {
        channelId: '',
        channelName: parsed.targetChannel?.channelName || '',
        channelUrl: parsed.targetChannel?.channelUrl || channelUrl,
        subscribers: parsed.targetChannel?.subscribers || 0,
        channelThumbnail: '',
        videoCount: 0,
        detectedNiches: parsed.targetChannel?.detectedNiches || [],
      };

      const targetSubs = targetChannel.subscribers;
      const competitors = parsed.competitors.slice(0, 5).map((c: any, i: number) => {
        const compSubs = c.subscribers || 0;
        const subscriberScore = targetSubs > 0 && compSubs > 0
          ? Math.round((Math.min(targetSubs, compSubs) / Math.max(targetSubs, compSubs)) * 50)
          : 0;
        return {
          channelId: '',
          channelName: c.channelName || `Competitor ${i + 1}`,
          channelUrl: c.channelUrl || '',
          channelThumbnail: '',
          subscribers: compSubs,
          subscriberScore,
          relevanceScore: c.similarityPercentage || 0,
          totalScore: c.similarityPercentage || 0,
          similarityPercentage: c.similarityPercentage || 0,
          commonTopics: c.commonTopics || [],
          reason: c.reason || '',
        };
      });

      const extractedKeywords = parsed.extractedKeywords || [];
      const insights = parsed.insights || [];

      const durationMs = Date.now() - startMs;
      this.logger.log(`[V4] Found ${competitors.length} competitors in ${durationMs}ms`);

      // ── Store in cache (only if we found actual competitors) ──
      if (competitors.length === 0) {
        this.logger.warn(`[V4] Skipping cache — no competitors found for ${channelUrl}`);
        return SerializeHttpError(
          null,
          HttpStatus.NOT_FOUND,
          'Could not find competitors for this channel. The channel may be too new, too small, or not publicly indexed enough for our search to analyze it.',
        );
      }

      const expiresAt = new Date();
      expiresAt.setHours(expiresAt.getHours() + COMPETITOR_CACHE_TTL_HOURS);

      await this.competitorCacheModel.findOneAndUpdate(
        { cacheKey },
        {
          channelId: targetChannel.channelId,
          channelUrl,
          cacheKey,
          targetChannel,
          extractedKeywords,
          competitors,
          insights,
          fetchedAt: new Date(),
          expiresAt,
          hitCount: 0,
          metadata: {
            competitorCount: competitors.length,
            fetchDurationMs: durationMs,
          },
        },
        { upsert: true, new: true },
      );

      return SerializeHttpResponse(
        {
          targetChannel,
          extractedKeywords,
          competitors,
          insights,
        },
        HttpStatus.OK,
        CHANNEL_ANALYTICS_SUCCESS.COMPETITORS_FOUND,
      );
    } catch (error) {
      if (error instanceof HttpException) throw error;
      this.logger.error('[V4] Error finding competitors:', error);
      return SerializeHttpError(
        null,
        HttpStatus.INTERNAL_SERVER_ERROR,
        error.message,
      );
    }
  }

  private parseAgentJsonResponse(raw: string): any {
    const trimmed = raw.trim();
    if (!trimmed) return null;

    // Try direct JSON parse
    try {
      return JSON.parse(trimmed);
    } catch { }

    // Try extracting from markdown code fence
    const fencedMatch = trimmed.match(/```(?:json)?\s*([\s\S]*?)\s*```/i);
    if (fencedMatch?.[1]) {
      try {
        return JSON.parse(fencedMatch[1].trim());
      } catch { }
    }

    // Try extracting the first JSON object
    const objectStart = trimmed.indexOf('{');
    const objectEnd = trimmed.lastIndexOf('}');
    if (objectStart >= 0 && objectEnd > objectStart) {
      try {
        return JSON.parse(trimmed.slice(objectStart, objectEnd + 1));
      } catch { }
    }

    return null;
  }

  /**
   * Derive 2-3 niche search queries from the channel's description and recent video titles.
   * Used to find candidate competitor channels via YouTube search.
   */
  private deriveNicheQueries(
    channelDetails: any,
    recentVideos: any[],
  ): string[] {
    const stopWords = new Set([
      'the', 'a', 'an', 'and', 'or', 'but', 'in', 'on', 'at', 'to', 'for',
      'of', 'with', 'by', 'from', 'is', 'it', 'this', 'that', 'are', 'was',
      'be', 'have', 'has', 'had', 'do', 'does', 'did', 'will', 'would',
      'could', 'should', 'may', 'might', 'i', 'you', 'he', 'she', 'we',
      'they', 'my', 'your', 'his', 'her', 'our', 'their', 'me', 'him', 'us',
      'them', 'what', 'which', 'who', 'when', 'where', 'how', 'not', 'no',
      'so', 'if', 'just', 'about', 'up', 'out', 'all', 'can', 'get', 'got',
      'like', 'make', 'go', 'know', 'new', 'one', 'more', 'most', 'very',
      'than', 'then', 'also', 'into', 'only', 'over', 'such', 'its',
      'video', 'videos', 'shorts', 'short', 'youtube', 'subscribe', 'channel',
    ]);

    // Collect words from video titles
    const wordFreq = new Map<string, number>();
    const titles = recentVideos
      .map((v) => v?.title || '')
      .filter((t) => t.length > 0);

    for (const title of titles) {
      const words = title
        .toLowerCase()
        .replace(/[^a-z0-9\s]/g, '')
        .split(/\s+/)
        .filter((w) => w.length > 2 && !stopWords.has(w));

      for (const word of words) {
        wordFreq.set(word, (wordFreq.get(word) || 0) + 1);
      }
    }

    // Sort by frequency, take top keywords
    const topWords = [...wordFreq.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 10)
      .map(([word]) => word);

    if (topWords.length === 0 && channelDetails?.description) {
      // Fallback: extract from channel description
      const descWords = channelDetails.description
        .toLowerCase()
        .replace(/[^a-z0-9\s]/g, '')
        .split(/\s+/)
        .filter((w: string) => w.length > 2 && !stopWords.has(w));
      for (const w of descWords.slice(0, 5)) {
        topWords.push(w);
      }
    }

    if (topWords.length === 0) return [];

    const queries: string[] = [];

    // Query 1: top 2 keywords + "shorts"
    if (topWords.length >= 2) {
      queries.push(`${topWords[0]} ${topWords[1]} shorts`);
    } else {
      queries.push(`${topWords[0]} shorts`);
    }

    // Query 2: different keyword combo
    if (topWords.length >= 4) {
      queries.push(`${topWords[2]} ${topWords[3]} shorts`);
    } else if (topWords.length >= 3) {
      queries.push(`${topWords[0]} ${topWords[2]} shorts`);
    }

    // Query 3: broader niche query
    if (topWords.length >= 2) {
      queries.push(`${topWords[0]} ${topWords[1]} youtube channel`);
    }

    return queries.slice(0, 3);
  }
}
