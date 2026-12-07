import { Injectable, HttpStatus, Logger } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { SavedScript } from '../dashboard/saved-script.schema';
import {
  RewriteSession,
  RewriteSessionDocument,
  RewriteSessionStatus,
} from './schemas/rewrite-session.schema';
import { OpenAIService } from '../ai/openai.service';
import { YouTubeApiService } from '../channel-analytics/youtube-api.service';
import axios from 'axios';
import * as fs from 'fs';
import * as path from 'path';
import { HttpsProxyAgent } from 'https-proxy-agent';
// Import youtube-dl-exec using require for CommonJS compatibility
const youtubeDlExec = require('youtube-dl-exec');

// YouTube Innertube API configuration for transcript fetching
const INNERTUBE_API_KEY = 'AIzaSyAO_FJ2SlqU8Q4STEHLGCilw_Y9_11qcW8';

// Multiple client contexts to try (some videos only work with specific clients)
// Ordered by reliability: ANDROID > IOS > WEB
// WEB requires poToken/visitorData since 2024 and consistently returns UNPLAYABLE without it
const INNERTUBE_CLIENTS = [
  {
    name: 'ANDROID',
    userAgent: 'com.google.android.youtube/20.10.41 (Linux; U; Android 14; en_US)',
    context: {
      client: {
        hl: 'en',
        gl: 'US',
        clientName: 'ANDROID',
        clientVersion: '20.10.41',
        androidSdkVersion: 34,
      },
    },
  },
  {
    name: 'IOS',
    userAgent: 'com.google.ios.youtube/20.10.4 (iPhone16,2; U; CPU iOS 18_3 like Mac OS X)',
    context: {
      client: {
        hl: 'en',
        gl: 'US',
        clientName: 'IOS',
        clientVersion: '20.10.4',
        deviceModel: 'iPhone16,2',
      },
    },
  },
  {
    name: 'WEB',
    userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
    context: {
      client: {
        hl: 'en',
        gl: 'US',
        clientName: 'WEB',
        clientVersion: '2.20250101.00.00',
      },
    },
  },
];

const DEFAULT_TRANSCRIPT_VIDEO_COUNT = 20;
const MAX_TRANSCRIPT_VIDEO_COUNT = 50;
const MAX_CHANNEL_TRANSCRIPT_VIDEO_COUNT = 100;
const DEFAULT_HITL_VIDEO_COUNT = 10;
const MAX_HITL_VIDEO_COUNT = 20;
const MAX_STYLE_REVISIONS = 3;
const MAX_REWRITE_REVISIONS = 3;
import {
  SerializeHttpResponse,
  SerializeHttpError,
} from 'src/utils/serializer';
import {
  SCRIPT_REWRITER_SUCCESS,
  SCRIPT_REWRITER_ERRORS,
} from 'src/constants/api-response/script-rewriter.response';
import { validateScriptHeuristics } from 'src/utils/script-validator.util';

@Injectable()
export class ScriptRewriterService {
  private readonly logger = new Logger(ScriptRewriterService.name);
  private ytdlpFallbackDisabled = false;
  private youtubeProxyAgent: HttpsProxyAgent<string> | undefined;

  private getYouTubeProxyAgent(): HttpsProxyAgent<string> | undefined {
    if (this.youtubeProxyAgent) return this.youtubeProxyAgent;
    const proxyUrl = process.env.YOUTUBE_PROXY;
    if (proxyUrl) {
      this.youtubeProxyAgent = new HttpsProxyAgent(proxyUrl);
      this.logger.log('YouTube proxy configured');
    }
    return this.youtubeProxyAgent;
  }

  constructor(
    @InjectModel(SavedScript.name)
    private readonly savedScriptModel: Model<SavedScript>,
    @InjectModel(RewriteSession.name)
    private readonly rewriteSessionModel: Model<RewriteSessionDocument>,
    private readonly openAIService: OpenAIService,
    private readonly youtubeApiService: YouTubeApiService,
  ) { }

  async rewriteScript(script: string, referenceChannelUrl: string, n?: number) {
    const sessionId = `rewrite-${Date.now()}`;
    this.logger.debug(`[${sessionId}] Starting rewrite session for channel: ${referenceChannelUrl}`);
    const videosToUse = this.normalizeVideoCount(n);

    try {
      // Validate script with heuristics (repetition, structure)
      const heuristicValidation = validateScriptHeuristics(script);
      if (!heuristicValidation.isValid) {
        this.logger.warn(`[${sessionId}] Script failed heuristic validation: ${heuristicValidation.error}`);
        return SerializeHttpError(
          null,
          HttpStatus.BAD_REQUEST,
          heuristicValidation.error || 'Invalid script input',
        );
      }

      // Extract channel ID
      const channelId =
        this.youtubeApiService.extractChannelId(referenceChannelUrl);
      this.logger.debug(`[${sessionId}] Extracted channel ID: ${channelId}`);

      // Get channel info (including description)
      const channelInfo =
        await this.youtubeApiService.getChannelDetails(channelId); // Updated to use getChannelDetails
      if (channelInfo.status) {
        this.logger.warn(`[${sessionId}] Failed to get channel info: ${JSON.stringify(channelInfo)}`);
        return channelInfo; // Handle error response
      }
      this.logger.debug(`[${sessionId}] Channel: ${channelInfo.channelName}`);

      // Get shorts and recent videos to ensure we have enough content
      const videosNeeded = videosToUse;

      let shorts = await this.youtubeApiService.getChannelShorts(
        channelInfo.uploadsPlaylistId,
        videosNeeded,
      );
      shorts = Array.isArray(shorts) ? shorts : [];
      this.logger.debug(`[${sessionId}] Shorts found: ${shorts.length}`);

      // Always fetch recent videos to supplement shorts
      let recentVideos = await this.youtubeApiService.getRecentVideos(
        channelInfo.uploadsPlaylistId,
        videosNeeded,
      );
      recentVideos = Array.isArray(recentVideos) ? recentVideos : [];
      this.logger.debug(`[${sessionId}] Recent videos found: ${recentVideos.length}`);

      // Combine shorts + recent videos, prioritizing shorts but avoiding duplicates
      const seenIds = new Set<string>();
      const videos: any[] = [];

      // Add shorts first (prioritized)
      for (const video of shorts) {
        if (!seenIds.has(video.videoId)) {
          seenIds.add(video.videoId);
          videos.push(video);
        }
      }

      // Add recent videos to fill up to requested analysis count
      for (const video of recentVideos) {
        if (!seenIds.has(video.videoId) && videos.length < videosNeeded) {
          seenIds.add(video.videoId);
          videos.push(video);
        }
      }

      this.logger.debug(`[${sessionId}] Combined videos for analysis: ${videos.length}`);

      if (videos.length === 0) {
        this.logger.warn(`[${sessionId}] No videos found for channel`);
        return SerializeHttpError(
          null,
          HttpStatus.BAD_REQUEST,
          SCRIPT_REWRITER_ERRORS.NO_VIDEOS_FOUND,
        );
      }

      // Collect content samples (Titles + Descriptions + Transcripts if available)
      const contentSamples: string[] = [];

      const videosToAnalyze = videos.slice(0, videosToUse);
      this.logger.debug(`[${sessionId}] Analyzing ${videosToAnalyze.length} videos for transcripts`);

      let transcriptsFetched = 0;
      let transcriptsFailed = 0;

      for (const video of videosToAnalyze) {
        let sample = `Title: ${video.title}\nDescription: ${video.description}`;

        // Attempt to get transcript (Hybrid approach)
        try {
          const transcript = await this.fetchTranscript(video.videoId);
          if (transcript) {
            transcriptsFetched++;
            // Log first 50 characters of transcript
            const previewText = transcript.substring(0, 50).replace(/\n/g, ' ');
            this.logger.debug(`[${sessionId}] Video ${video.videoId}: Transcript fetched - "${previewText}..."`);
            // Truncate transcript to avoid token limits if too long
            sample += `\nTranscript: ${transcript.substring(0, 2500)}...`;
          } else {
            transcriptsFailed++;
            this.logger.debug(`[${sessionId}] Video ${video.videoId}: No transcript available, using metadata only`);
          }
        } catch (e) {
          transcriptsFailed++;
          this.logger.debug(`[${sessionId}] Video ${video.videoId}: Transcript fetch error: ${e.message}`);
          // Ignore transcript error and proceed with metadata only
        }

        contentSamples.push(sample);
      }

      // Log transcript summary
      this.logger.log(`[${sessionId}] Transcript summary: ${transcriptsFetched} fetched, ${transcriptsFailed} failed/unavailable out of ${videosToAnalyze.length} videos`);
      if (transcriptsFetched === 0) {
        this.logger.warn(`[${sessionId}] No transcripts fetched - proceeding with metadata only (titles + descriptions)`);
      }

      if (contentSamples.length === 0) {
        this.logger.error(`[${sessionId}] No content samples collected - cannot proceed`);
        return SerializeHttpError(
          null,
          HttpStatus.BAD_REQUEST,
          SCRIPT_REWRITER_ERRORS.TRANSCRIPT_UNAVAILABLE,
        );
      }

      // Extract channel style using OpenAI
      // Pass the channel description (with fallback if undefined)
      this.logger.debug(`[${sessionId}] Extracting channel style from ${contentSamples.length} content samples`);
      const styleProfile =
        await this.openAIService.extractChannelStyle(
          contentSamples,
          channelInfo.description || '',
        );

      if (styleProfile.status) {
        this.logger.warn(`[${sessionId}] Style extraction failed: ${JSON.stringify(styleProfile)}`);
        return styleProfile;
      }
      this.logger.debug(`[${sessionId}] Style profile extracted successfully`);

      // Rewrite the script using the style profile
      this.logger.debug(`[${sessionId}] Rewriting script (input length: ${script.length} chars)`);
      const result = await this.openAIService.rewriteScript(
        script,
        styleProfile,
        undefined,
        channelInfo.channelName,
      );

      if (result.status) {
        this.logger.warn(`[${sessionId}] Script rewrite failed: ${JSON.stringify(result)}`);
        return result;
      }

      this.logger.log(`[${sessionId}] Rewrite session completed successfully - output length: ${result.rewrittenScript?.length || 0} chars`);
      return SerializeHttpResponse(
        {
          rewrittenScript: result.rewrittenScript,
          styleChanges: result.styleChanges,
          referenceChannel: channelInfo.channelName,
          referenceChannelUrl: referenceChannelUrl,
          reference: {
            channel: {
              name: channelInfo.channelName,
              description: channelInfo.description || null,
              subscriberCount: channelInfo.subscriberCount || null,
              videoCount: channelInfo.videoCount || null,
            },
            samplesAnalyzed: {
              totalVideosFound: videos.length,
              videosUsedForStyle: videosToAnalyze.length,
              transcriptsFetched: transcriptsFetched,
              transcriptsFailed: transcriptsFailed,
            },
          },
        },
        HttpStatus.OK,
        SCRIPT_REWRITER_SUCCESS.SCRIPT_REWRITTEN,
      );
    } catch (error) {
      this.logger.error(`[${sessionId}] Rewrite session failed with error: ${error.message}`, error.stack);
      return SerializeHttpError(
        null,
        HttpStatus.INTERNAL_SERVER_ERROR,
        error.message,
      );
    }
  }

  async startRewriteSession(
    userId: string,
    script: string,
    referenceChannelUrl: string,
    n?: number,
    customInstructions?: string,
  ) {
    const sessionId = `rewrite-hitl-${Date.now()}`;
    const videosToUse = this.normalizeHitlVideoCount(n);

    try {
      const prepared = await this.prepareRewriteArtifacts(
        script,
        referenceChannelUrl,
        videosToUse,
        sessionId,
        1500,
      );

      if ((prepared as any).status) {
        return prepared;
      }

      const tokenUsage = {
        estimatedInputTokens:
          this.estimateTokens(script.substring(0, 2000)) +
          this.estimateTokens(prepared.contentSamples.join('\n\n')) +
          this.estimateTokens(prepared.channelInfo.description || ''),
        estimatedOutputTokens:
          this.estimateTokens(JSON.stringify(prepared.styleProfile)),
        totalAiCalls: 2, // validation + style extraction
      };

      const created = await this.rewriteSessionModel.create({
        userId: new Types.ObjectId(userId),
        script,
        referenceChannelUrl,
        n: videosToUse,
        customInstructions: customInstructions || null,
        status: RewriteSessionStatus.AWAITING_STYLE_APPROVAL,
        referenceChannel: {
          channelName: prepared.channelInfo.channelName || null,
          channelDescription: prepared.channelInfo.description || null,
          subscriberCount: prepared.channelInfo.subscriberCount || null,
          videoCount: prepared.channelInfo.videoCount || null,
        },
        contentSamples: prepared.contentSamples,
        styleProfile: prepared.styleProfile,
        rewrittenScript: null,
        styleChanges: null,
        samplesAnalyzed: {
          totalVideosFound: prepared.videos.length,
          videosUsedForStyle: prepared.videosToAnalyze.length,
          transcriptsFetched: prepared.transcriptsFetched,
          transcriptsFailed: prepared.transcriptsFailed,
        },
        styleRevisionCount: 0,
        rewriteRevisionCount: 0,
        maxStyleRevisions: MAX_STYLE_REVISIONS,
        maxRewriteRevisions: MAX_REWRITE_REVISIONS,
        styleFeedbackHistory: [],
        rewriteFeedbackHistory: [],
        tokenUsage,
      });

      return SerializeHttpResponse(
        this.formatSessionResponse(created, 'approve_style_or_revise_style'),
        HttpStatus.CREATED,
        'Rewrite session initialized. Awaiting style approval.',
      );
    } catch (error) {
      return SerializeHttpError(
        null,
        HttpStatus.INTERNAL_SERVER_ERROR,
        error.message,
      );
    }
  }

  async getRewriteSession(userId: string, rewriteSessionId: string) {
    try {
      const session = await this.findOwnedSession(userId, rewriteSessionId);
      return SerializeHttpResponse(
        this.formatSessionResponse(session),
        HttpStatus.OK,
        'Rewrite session retrieved successfully.',
      );
    } catch (error) {
      return SerializeHttpError(
        null,
        HttpStatus.INTERNAL_SERVER_ERROR,
        error.message,
      );
    }
  }

  async approveStyle(userId: string, rewriteSessionId: string) {
    try {
      const session = await this.findOwnedSession(userId, rewriteSessionId);
      if (session.status !== RewriteSessionStatus.AWAITING_STYLE_APPROVAL) {
        return SerializeHttpError(
          null,
          HttpStatus.BAD_REQUEST,
          'Style can only be approved when session is awaiting style approval.',
        );
      }

      const result = await this.openAIService.rewriteScript(
        session.script,
        session.styleProfile,
        session.customInstructions || undefined,
        session.referenceChannel?.channelName || undefined,
      );

      if ((result as any).status) {
        return result;
      }

      const updated = await this.rewriteSessionModel.findByIdAndUpdate(
        session._id,
        {
          $set: {
            status: RewriteSessionStatus.AWAITING_FINAL_APPROVAL,
            rewrittenScript: result.rewrittenScript,
            styleChanges: result.styleChanges,
          },
          $inc: {
            'tokenUsage.totalAiCalls': 1,
            'tokenUsage.estimatedInputTokens':
              this.estimateTokens(session.script) +
              this.estimateTokens(JSON.stringify(session.styleProfile)),
            'tokenUsage.estimatedOutputTokens':
              this.estimateTokens(JSON.stringify(result)),
          },
        },
        { new: true },
      );
      if (!updated) {
        return SerializeHttpError(
          null,
          HttpStatus.NOT_FOUND,
          'Rewrite session not found.',
        );
      }

      return SerializeHttpResponse(
        this.formatSessionResponse(updated, 'approve_final_or_revise_final'),
        HttpStatus.OK,
        'Style approved. Rewrite generated and awaiting final approval.',
      );
    } catch (error) {
      return SerializeHttpError(
        null,
        HttpStatus.INTERNAL_SERVER_ERROR,
        error.message,
      );
    }
  }

  async reviseStyle(userId: string, rewriteSessionId: string, feedback: string) {
    try {
      const session = await this.findOwnedSession(userId, rewriteSessionId);
      if (session.status !== RewriteSessionStatus.AWAITING_STYLE_APPROVAL) {
        return SerializeHttpError(
          null,
          HttpStatus.BAD_REQUEST,
          'Style can only be revised when session is awaiting style approval.',
        );
      }

      if (session.styleRevisionCount >= session.maxStyleRevisions) {
        return SerializeHttpError(
          null,
          HttpStatus.BAD_REQUEST,
          `Style revision limit reached (${session.maxStyleRevisions}).`,
        );
      }

      const revisedStyle = await this.openAIService.reviseChannelStyle(
        session.styleProfile,
        feedback,
      );

      if ((revisedStyle as any).status) {
        return revisedStyle;
      }

      const updated = await this.rewriteSessionModel.findByIdAndUpdate(
        session._id,
        {
          $set: {
            styleProfile: revisedStyle,
          },
          $inc: {
            styleRevisionCount: 1,
            'tokenUsage.totalAiCalls': 1,
            'tokenUsage.estimatedInputTokens':
              this.estimateTokens(JSON.stringify(session.styleProfile)) +
              this.estimateTokens(feedback),
            'tokenUsage.estimatedOutputTokens':
              this.estimateTokens(JSON.stringify(revisedStyle)),
          },
          $push: {
            styleFeedbackHistory: feedback,
          },
        },
        { new: true },
      );
      if (!updated) {
        return SerializeHttpError(
          null,
          HttpStatus.NOT_FOUND,
          'Rewrite session not found.',
        );
      }

      return SerializeHttpResponse(
        this.formatSessionResponse(updated, 'approve_style_or_revise_style'),
        HttpStatus.OK,
        'Style revised successfully. Awaiting style approval.',
      );
    } catch (error) {
      return SerializeHttpError(
        null,
        HttpStatus.INTERNAL_SERVER_ERROR,
        error.message,
      );
    }
  }

  async reviseRewrite(userId: string, rewriteSessionId: string, feedback: string) {
    try {
      const session = await this.findOwnedSession(userId, rewriteSessionId);
      if (session.status !== RewriteSessionStatus.AWAITING_FINAL_APPROVAL) {
        return SerializeHttpError(
          null,
          HttpStatus.BAD_REQUEST,
          'Rewrite can only be revised when session is awaiting final approval.',
        );
      }

      if (session.rewriteRevisionCount >= session.maxRewriteRevisions) {
        return SerializeHttpError(
          null,
          HttpStatus.BAD_REQUEST,
          `Rewrite revision limit reached (${session.maxRewriteRevisions}).`,
        );
      }

      const revised = await this.openAIService.reviseRewrittenScript(
        session.script,
        session.rewrittenScript || '',
        session.styleProfile,
        feedback,
        session.customInstructions || undefined,
        session.referenceChannel?.channelName || undefined,
      );

      if ((revised as any).status) {
        return revised;
      }

      const updated = await this.rewriteSessionModel.findByIdAndUpdate(
        session._id,
        {
          $set: {
            rewrittenScript: revised.rewrittenScript,
            styleChanges: revised.styleChanges,
          },
          $inc: {
            rewriteRevisionCount: 1,
            'tokenUsage.totalAiCalls': 1,
            'tokenUsage.estimatedInputTokens':
              this.estimateTokens(session.script) +
              this.estimateTokens(session.rewrittenScript || '') +
              this.estimateTokens(JSON.stringify(session.styleProfile)) +
              this.estimateTokens(feedback),
            'tokenUsage.estimatedOutputTokens':
              this.estimateTokens(JSON.stringify(revised)),
          },
          $push: {
            rewriteFeedbackHistory: feedback,
          },
        },
        { new: true },
      );
      if (!updated) {
        return SerializeHttpError(
          null,
          HttpStatus.NOT_FOUND,
          'Rewrite session not found.',
        );
      }

      return SerializeHttpResponse(
        this.formatSessionResponse(updated, 'approve_final_or_revise_final'),
        HttpStatus.OK,
        'Rewrite revised successfully. Awaiting final approval.',
      );
    } catch (error) {
      return SerializeHttpError(
        null,
        HttpStatus.INTERNAL_SERVER_ERROR,
        error.message,
      );
    }
  }

  async approveFinalRewrite(
    userId: string,
    rewriteSessionId: string,
    options?: { saveToLibrary?: boolean; title?: string },
  ) {
    try {
      const session = await this.findOwnedSession(userId, rewriteSessionId);
      if (session.status !== RewriteSessionStatus.AWAITING_FINAL_APPROVAL) {
        return SerializeHttpError(
          null,
          HttpStatus.BAD_REQUEST,
          'Final approval is only available after a rewrite is generated.',
        );
      }

      const updated = await this.rewriteSessionModel.findByIdAndUpdate(
        session._id,
        {
          $set: {
            status: RewriteSessionStatus.COMPLETED,
            completedAt: new Date(),
          },
        },
        { new: true },
      );
      if (!updated) {
        return SerializeHttpError(
          null,
          HttpStatus.NOT_FOUND,
          'Rewrite session not found.',
        );
      }

      let savedScriptId: string | null = null;
      if (options?.saveToLibrary) {
        const saved = await this.savedScriptModel.create({
          userId,
          title: options.title || this.buildDefaultTitle(updated.script),
          content: updated.rewrittenScript,
          type: 'rewritten',
          originalScript: updated.script,
          referenceChannel: updated.referenceChannel?.channelName,
          referenceChannelUrl: updated.referenceChannelUrl,
          styleChanges: updated.styleChanges,
        });
        savedScriptId = saved._id.toString();
      }

      return SerializeHttpResponse(
        {
          ...this.formatSessionResponse(updated, 'completed'),
          savedScriptId,
        },
        HttpStatus.OK,
        'Rewrite approved and session completed.',
      );
    } catch (error) {
      return SerializeHttpError(
        null,
        HttpStatus.INTERNAL_SERVER_ERROR,
        error.message,
      );
    }
  }

  async getVideoTranscript(videoUrl: string) {
    const videoId = this.extractVideoId(videoUrl);
    if (!videoId) {
      return SerializeHttpError(
        null,
        HttpStatus.BAD_REQUEST,
        'Invalid YouTube video URL.',
      );
    }

    const transcript = await this.fetchTranscript(videoId);
    if (!transcript) {
      return SerializeHttpError(
        null,
        HttpStatus.NOT_FOUND,
        SCRIPT_REWRITER_ERRORS.TRANSCRIPT_UNAVAILABLE,
      );
    }

    return SerializeHttpResponse(
      {
        videoId,
        videoUrl,
        transcript,
      },
      HttpStatus.OK,
      'Video transcript fetched successfully.',
    );
  }

  async getChannelTranscripts(channelUrl: string, n?: number) {
    const videosToUse = this.normalizeChannelTranscriptVideoCount(n);
    const sessionId = `channel-transcript-${Date.now()}`;
    this.logger.debug(`[${sessionId}] Fetching top ${videosToUse} transcripts for channel: ${channelUrl}`);

    const channelId = this.youtubeApiService.extractChannelId(channelUrl);
    const channelInfo = await this.youtubeApiService.getChannelDetails(channelId);

    if (channelInfo.status) {
      return channelInfo;
    }

    let videos = await this.youtubeApiService.getRecentVideos(
      channelInfo.uploadsPlaylistId,
      MAX_CHANNEL_TRANSCRIPT_VIDEO_COUNT,
    );
    videos = Array.isArray(videos) ? videos : [];

    if (videos.length === 0) {
      return SerializeHttpError(
        null,
        HttpStatus.BAD_REQUEST,
        SCRIPT_REWRITER_ERRORS.NO_VIDEOS_FOUND,
      );
    }

    const sortedVideos = videos
      .sort((a, b) => (b?.views || 0) - (a?.views || 0));

    const transcripts: Array<{
      videoId: string;
      videoUrl: string;
      title: string;
      transcript: string;
    }> = [];
    const unavailable: Array<{ videoId: string; videoUrl: string; title: string }> = [];

    let videosScanned = 0;
    for (const video of sortedVideos) {
      if (transcripts.length >= videosToUse) {
        break;
      }

      videosScanned++;
      const transcript = await this.fetchTranscript(video.videoId);
      if (transcript) {
        transcripts.push({
          videoId: video.videoId,
          videoUrl: video.videoUrl,
          title: video.title,
          transcript,
        });
      } else {
        unavailable.push({
          videoId: video.videoId,
          videoUrl: video.videoUrl,
          title: video.title,
        });
      }
    }

    return SerializeHttpResponse(
      {
        channel: {
          channelId: channelInfo.channelId,
          channelName: channelInfo.channelName,
          channelUrl,
        },
        requestedVideos: videosToUse,
        videosScanned,
        transcriptsFound: transcripts.length,
        transcriptsUnavailable: unavailable.length,
        transcripts,
        unavailableVideos: unavailable,
      },
      HttpStatus.OK,
      'Channel transcripts fetched successfully.',
    );
  }

  async saveRewrittenScript(
    userId: string,
    scriptData: {
      title: string;
      originalScript: string;
      rewrittenScript: string;
      referenceChannel: string;
      referenceChannelUrl: string;
      styleChanges: any;
    },
  ) {
    try {
      const savedScript = await this.savedScriptModel.create({
        userId,
        title: scriptData.title,
        content: scriptData.rewrittenScript,
        type: 'rewritten',
        originalScript: scriptData.originalScript,
        referenceChannel: scriptData.referenceChannel,
        referenceChannelUrl: scriptData.referenceChannelUrl,
        styleChanges: scriptData.styleChanges,
      });

      return SerializeHttpResponse(
        { id: savedScript._id },
        HttpStatus.CREATED,
        SCRIPT_REWRITER_SUCCESS.SCRIPT_REWRITTEN,
      );
    } catch (error) {
      return SerializeHttpError(
        null,
        HttpStatus.INTERNAL_SERVER_ERROR,
        error.message,
      );
    }
  }

  async getSavedScripts(userId: string, page: number = 1, limit: number = 10, type?: string) {
    try {
      const skip = (page - 1) * limit;
      const query: any = { userId };
      if (type) {
        query.type = type;
      }

      const [scripts, totalItems] = await Promise.all([
        this.savedScriptModel
          .find(query)
          .sort({ createdAt: -1 })
          .skip(skip)
          .limit(limit)
          .lean(),
        this.savedScriptModel.countDocuments(query),
      ]);

      const totalPages = Math.ceil(totalItems / limit);
      const hasNextPage = page < totalPages;
      const hasPrevPage = page > 1;

      const pagination = {
        currentPage: page,
        totalPages,
        totalItems,
        itemsPerPage: limit,
        hasNextPage,
        hasPrevPage,
        nextPage: hasNextPage ? page + 1 : null,
        prevPage: hasPrevPage ? page - 1 : null,
      };

      return SerializeHttpResponse(
        { data: scripts, pagination },
        HttpStatus.OK,
        SCRIPT_REWRITER_SUCCESS.SCRIPT_REWRITTEN,
      );
    } catch (error) {
      return SerializeHttpError(
        null,
        HttpStatus.INTERNAL_SERVER_ERROR,
        error.message,
      );
    }
  }

  private async findOwnedSession(userId: string, rewriteSessionId: string): Promise<RewriteSessionDocument> {
    if (!Types.ObjectId.isValid(rewriteSessionId)) {
      return SerializeHttpError(
        null,
        HttpStatus.BAD_REQUEST,
        'Invalid rewrite session id.',
      );
    }

    const session = await this.rewriteSessionModel.findOne({
      _id: new Types.ObjectId(rewriteSessionId),
      userId: new Types.ObjectId(userId),
    });

    if (!session) {
      return SerializeHttpError(
        null,
        HttpStatus.NOT_FOUND,
        'Rewrite session not found.',
      );
    }

    return session;
  }

  private formatSessionResponse(session: RewriteSessionDocument | any, nextAction?: string) {
    return {
      sessionId: session._id.toString(),
      status: session.status,
      nextAction: nextAction || null,
      limits: {
        maxStyleRevisions: session.maxStyleRevisions,
        maxRewriteRevisions: session.maxRewriteRevisions,
        styleRevisionsUsed: session.styleRevisionCount,
        rewriteRevisionsUsed: session.rewriteRevisionCount,
        videosUsedForStyle: session.n,
      },
      customInstructions: session.customInstructions || null,
      referenceChannel: {
        name: session.referenceChannel?.channelName || null,
        description: session.referenceChannel?.channelDescription || null,
        subscriberCount: session.referenceChannel?.subscriberCount || null,
        videoCount: session.referenceChannel?.videoCount || null,
        channelUrl: session.referenceChannelUrl,
      },
      samplesAnalyzed: session.samplesAnalyzed,
      artifacts: {
        styleProfile: session.styleProfile,
        rewrittenScript: session.rewrittenScript,
        styleChanges: session.styleChanges,
      },
      tokenUsage: {
        ...session.tokenUsage,
        estimateMethod: 'Approximation based on text length (chars/4).',
      },
      updatedAt: session.updatedAt,
      completedAt: session.completedAt || null,
    };
  }

  private estimateTokens(value: string): number {
    if (!value) return 0;
    return Math.ceil(value.length / 4);
  }

  private buildDefaultTitle(script: string): string {
    const normalized = script.replace(/\s+/g, ' ').trim();
    if (!normalized) return `Rewritten Script ${new Date().toISOString()}`;
    return normalized.length > 60
      ? `${normalized.substring(0, 60)}...`
      : normalized;
  }

  private normalizeHitlVideoCount(n?: number): number {
    if (!n || Number.isNaN(n)) {
      return DEFAULT_HITL_VIDEO_COUNT;
    }

    const parsed = Math.floor(n);
    if (parsed < 1) return 1;
    if (parsed > MAX_HITL_VIDEO_COUNT) return MAX_HITL_VIDEO_COUNT;

    return parsed;
  }

  private async prepareRewriteArtifacts(
    script: string,
    referenceChannelUrl: string,
    videosToUse: number,
    sessionId: string,
    transcriptCharLimit: number,
  ) {
    // Validate script with heuristics (repetition, structure)
    const heuristicValidation = validateScriptHeuristics(script);
    if (!heuristicValidation.isValid) {
      this.logger.warn(`[${sessionId}] Script failed heuristic validation: ${heuristicValidation.error}`);
      return SerializeHttpError(
        null,
        HttpStatus.BAD_REQUEST,
        heuristicValidation.error || 'Invalid script input',
      );
    }

    // Extract channel ID
    const channelId =
      this.youtubeApiService.extractChannelId(referenceChannelUrl);
    this.logger.debug(`[${sessionId}] Extracted channel ID: ${channelId}`);

    if (!channelId) {
      return SerializeHttpError(
        null,
        HttpStatus.BAD_REQUEST,
        'Invalid YouTube channel URL.',
      );
    }

    // Get channel info (including description)
    const channelInfo =
      await this.youtubeApiService.getChannelDetails(channelId);
    if (channelInfo.status) {
      this.logger.warn(`[${sessionId}] Failed to get channel info: ${JSON.stringify(channelInfo)}`);
      return channelInfo;
    }
    this.logger.debug(`[${sessionId}] Channel: ${channelInfo.channelName}`);

    let shorts = await this.youtubeApiService.getChannelShorts(
      channelInfo.uploadsPlaylistId,
      videosToUse,
    );
    shorts = Array.isArray(shorts) ? shorts : [];
    this.logger.debug(`[${sessionId}] Shorts found: ${shorts.length}`);

    let recentVideos = await this.youtubeApiService.getRecentVideos(
      channelInfo.uploadsPlaylistId,
      videosToUse,
    );
    recentVideos = Array.isArray(recentVideos) ? recentVideos : [];
    this.logger.debug(`[${sessionId}] Recent videos found: ${recentVideos.length}`);

    const seenIds = new Set<string>();
    const videos: any[] = [];

    for (const video of shorts) {
      if (!seenIds.has(video.videoId)) {
        seenIds.add(video.videoId);
        videos.push(video);
      }
    }

    for (const video of recentVideos) {
      if (!seenIds.has(video.videoId) && videos.length < videosToUse) {
        seenIds.add(video.videoId);
        videos.push(video);
      }
    }

    this.logger.debug(`[${sessionId}] Combined videos for analysis: ${videos.length}`);

    if (videos.length === 0) {
      this.logger.warn(`[${sessionId}] No videos found for channel`);
      return SerializeHttpError(
        null,
        HttpStatus.BAD_REQUEST,
        SCRIPT_REWRITER_ERRORS.NO_VIDEOS_FOUND,
      );
    }

    const contentSamples: string[] = [];

    const videosToAnalyze = videos.slice(0, videosToUse);
    this.logger.debug(`[${sessionId}] Analyzing ${videosToAnalyze.length} videos for transcripts`);

    let transcriptsFetched = 0;
    let transcriptsFailed = 0;

    for (const video of videosToAnalyze) {
      let sample = `Title: ${video.title}\nDescription: ${video.description}`;

      try {
        const transcript = await this.fetchTranscript(video.videoId);
        if (transcript) {
          transcriptsFetched++;
          const previewText = transcript.substring(0, 50).replace(/\n/g, ' ');
          this.logger.debug(`[${sessionId}] Video ${video.videoId}: Transcript fetched - "${previewText}..."`);
          sample += `\nTranscript: ${transcript.substring(0, transcriptCharLimit)}...`;
        } else {
          transcriptsFailed++;
          this.logger.debug(`[${sessionId}] Video ${video.videoId}: No transcript available, using metadata only`);
        }
      } catch (e) {
        transcriptsFailed++;
        this.logger.debug(`[${sessionId}] Video ${video.videoId}: Transcript fetch error: ${e.message}`);
      }

      contentSamples.push(sample);
    }

    this.logger.log(`[${sessionId}] Transcript summary: ${transcriptsFetched} fetched, ${transcriptsFailed} failed/unavailable out of ${videosToAnalyze.length} videos`);
    if (transcriptsFetched === 0) {
      this.logger.warn(`[${sessionId}] No transcripts fetched - proceeding with metadata only (titles + descriptions)`);
    }

    if (contentSamples.length === 0) {
      this.logger.error(`[${sessionId}] No content samples collected - cannot proceed`);
      return SerializeHttpError(
        null,
        HttpStatus.BAD_REQUEST,
        SCRIPT_REWRITER_ERRORS.TRANSCRIPT_UNAVAILABLE,
      );
    }

    this.logger.debug(`[${sessionId}] Extracting channel style from ${contentSamples.length} content samples`);
    const styleProfile =
      await this.openAIService.extractChannelStyle(
        contentSamples,
        channelInfo.description || '',
      );

    if (styleProfile.status) {
      this.logger.warn(`[${sessionId}] Style extraction failed: ${JSON.stringify(styleProfile)}`);
      return styleProfile;
    }

    return {
      channelInfo,
      videos,
      videosToAnalyze,
      contentSamples,
      transcriptsFetched,
      transcriptsFailed,
      styleProfile,
    };
  }

  private async fetchTranscript(videoId: string): Promise<string | null> {
    this.logger.debug(`fetchTranscript: Video ${videoId} - fetching via Innertube API...`);

    // Try each client until one works
    for (const client of INNERTUBE_CLIENTS) {
      try {
        const proxyAgent = this.getYouTubeProxyAgent();
        const playerResponse = await axios.post(
          `https://www.youtube.com/youtubei/v1/player?key=${INNERTUBE_API_KEY}`,
          {
            videoId: videoId,
            context: client.context,
          },
          {
            headers: {
              'Content-Type': 'application/json',
              'User-Agent': client.userAgent,
            },
            ...(proxyAgent && { httpsAgent: proxyAgent, httpAgent: proxyAgent }),
          },
        );

        const status = playerResponse.data?.playabilityStatus?.status;
        if (status !== 'OK') {
          this.logger.debug(`fetchTranscript: Video ${videoId} - ${client.name} client: ${status}`);
          continue; // Try next client
        }

        const captions =
          playerResponse.data?.captions?.playerCaptionsTracklistRenderer?.captionTracks;

        if (!captions || captions.length === 0) {
          this.logger.debug(`fetchTranscript: Video ${videoId} - ${client.name} client: no captions`);
          continue; // Try next client
        }

        const uniqueTracks = this.deduplicateCaptionTracks(captions);
        const candidates: Array<{
          transcript: string;
          languageCode: string;
          kind?: string;
        }> = [];

        for (const track of uniqueTracks) {
          const languageCode = String(track?.languageCode || '');
          try {
            const transcript = await this.fetchTrackTranscript(track.baseUrl);
            if (!transcript) {
              this.logger.debug(
                `fetchTranscript: Video ${videoId} - ${client.name} track ${languageCode || 'unknown'}: no text`,
              );
              continue;
            }

            candidates.push({
              transcript,
              languageCode,
              kind: track?.kind,
            });
          } catch (trackError) {
            this.logger.debug(
              `fetchTranscript: Video ${videoId} - ${client.name} track ${languageCode || 'unknown'} error: ${trackError.message}`,
            );
          }
        }

        if (candidates.length === 0) {
          this.logger.debug(
            `fetchTranscript: Video ${videoId} - ${client.name} client: no usable caption tracks`,
          );
          continue; // Try next client
        }

        const selected = this.selectBestTranscriptCandidate(candidates);
        this.logger.debug(
          `fetchTranscript: Video ${videoId} - SUCCESS via ${client.name}: selected ${selected.languageCode || 'unknown'}${selected.kind ? ` (${selected.kind})` : ''}, ${selected.transcript.length} chars`,
        );
        return selected.transcript;
      } catch (error) {
        this.logger.debug(`fetchTranscript: Video ${videoId} - ${client.name} client error: ${error.message}`);
        continue; // Try next client
      }
    }

    const fallbackTranscript = await this.fetchTranscriptViaYtdlp(videoId);
    if (fallbackTranscript) {
      this.logger.debug(
        `fetchTranscript: Video ${videoId} - SUCCESS via yt-dlp fallback: ${fallbackTranscript.length} chars`,
      );
      return fallbackTranscript;
    }

    this.logger.debug(`fetchTranscript: Video ${videoId} - all clients failed`);
    return null;
  }

  private extractTranscriptTexts(xml: string): string[] {
    // Newer format: <p> blocks (sometimes with <s>, sometimes with direct text)
    const paragraphMatches = [...xml.matchAll(/<p[^>]*>([\s\S]*?)<\/p>/g)];
    if (paragraphMatches.length > 0) {
      const texts = paragraphMatches
        .map((match: RegExpMatchArray) =>
          this.parseParagraphText(match[1]),
        )
        .filter((text: string) => text.length > 0);

      if (texts.length > 0) {
        return texts;
      }
    }

    // Legacy format: <text> blocks
    const textMatches = [...xml.matchAll(/<text[^>]*>([\s\S]*?)<\/text>/g)];
    return textMatches
      .map((match: RegExpMatchArray) =>
        this.normalizeTranscriptText(match[1]),
      )
      .filter((text: string) => text.length > 0);
  }

  private parseParagraphText(paragraphXml: string): string {
    // Handle both <p><s>...</s></p> and direct text inside <p>.
    return this.normalizeTranscriptText(paragraphXml);
  }

  private deduplicateCaptionTracks(captions: any[]): any[] {
    const seen = new Set<string>();
    const tracks: any[] = [];

    for (const caption of captions) {
      if (!caption?.baseUrl) continue;
      const key = String(caption.baseUrl);
      if (seen.has(key)) continue;
      seen.add(key);
      tracks.push(caption);
    }

    return tracks;
  }

  private async fetchTrackTranscript(baseUrl: string): Promise<string | null> {
    const proxyAgent = this.getYouTubeProxyAgent();
    const transcriptResponse = await axios.get(baseUrl, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
        'Referer': 'https://www.youtube.com/',
      },
      responseType: 'text',
      transformResponse: [(data) => data],
      ...(proxyAgent && { httpsAgent: proxyAgent, httpAgent: proxyAgent }),
    });

    if (!transcriptResponse.data || String(transcriptResponse.data).length === 0) {
      return null;
    }

    const xml = String(transcriptResponse.data);
    const texts = this.extractTranscriptTexts(xml);
    if (texts.length === 0) {
      return null;
    }

    return texts.join(' ');
  }

  private async fetchTranscriptViaYtdlp(videoId: string): Promise<string | null> {
    if (this.ytdlpFallbackDisabled) {
      return null;
    }

    const videoUrl = `https://www.youtube.com/watch?v=${videoId}`;

    try {
      const options: Record<string, any> = {
        dumpSingleJson: true,
        skipDownload: true,
        noWarnings: true,
        noCallHome: true,
        quiet: true,
      };

      const cookiesPath = this.resolveYtdlpCookiesPath();
      if (cookiesPath) {
        options.cookies = cookiesPath;
      }

      const proxyUrl = process.env.YOUTUBE_PROXY;
      if (proxyUrl) {
        options.proxy = proxyUrl;
      }

      const info = await youtubeDlExec(videoUrl, options);
      const trackUrls = this.extractSubtitleUrlsFromYtdlpInfo(info);
      if (trackUrls.length === 0) {
        return null;
      }

      const ytdlpProxyAgent = this.getYouTubeProxyAgent();
      for (const trackUrl of trackUrls) {
        try {
          const response = await axios.get(trackUrl, {
            headers: {
              'User-Agent':
                'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
              Referer: 'https://www.youtube.com/',
            },
            responseType: 'text',
            transformResponse: [(data) => data],
            timeout: 15000,
            ...(ytdlpProxyAgent && { httpsAgent: ytdlpProxyAgent, httpAgent: ytdlpProxyAgent }),
          });

          const parsed = this.parseSubtitlePayload(String(response.data || ''));
          if (parsed) {
            return parsed;
          }
        } catch (trackError) {
          this.logger.debug(
            `fetchTranscript: Video ${videoId} - yt-dlp track fetch error: ${trackError.message}`,
          );
        }
      }

      return null;
    } catch (error) {
      const message = String(error?.message || error || '');
      this.logger.debug(
        `fetchTranscript: Video ${videoId} - yt-dlp fallback error: ${message}`,
      );

      // If yt-dlp is unavailable in this runtime, avoid retrying for every video.
      if (
        /not found|enoent|spawn|binary|youtube-dl-exec/i.test(message)
      ) {
        this.ytdlpFallbackDisabled = true;
        this.logger.warn('yt-dlp transcript fallback disabled: binary unavailable in runtime');
      }

      return null;
    }
  }

  private resolveYtdlpCookiesPath(): string | null {
    const cookiesEnvPath = process.env.YTDLP_COOKIES_PATH;
    if (cookiesEnvPath && fs.existsSync(cookiesEnvPath)) {
      return cookiesEnvPath;
    }

    const cookiesBase64 = process.env.YTDLP_COOKIES_BASE64;
    if (cookiesBase64) {
      try {
        const decoded = Buffer.from(cookiesBase64, 'base64').toString('utf-8');
        const tempPath = path.join(process.cwd(), '.cookies-temp.txt');
        fs.writeFileSync(tempPath, decoded, { mode: 0o600 });
        return tempPath;
      } catch (error) {
        this.logger.debug(
          `fetchTranscript: failed to decode YTDLP_COOKIES_BASE64: ${error.message}`,
        );
      }
    }

    const defaultPath = path.join(process.cwd(), 'cookies.txt');
    if (fs.existsSync(defaultPath)) {
      return defaultPath;
    }

    return null;
  }

  private extractSubtitleUrlsFromYtdlpInfo(info: any): string[] {
    const seen = new Set<string>();
    const urls: string[] = [];
    const extPriority = ['json3', 'srv3', 'vtt', 'ttml'];

    const collectFromContainer = (
      container: Record<string, any> | undefined,
      preferEnglish: boolean,
    ) => {
      if (!container || typeof container !== 'object') return;

      const entries = Object.entries(container) as Array<[string, any[]]>;
      const sortedLanguages = entries
        .sort((a, b) => {
          const aScore = this.languageScoreForSubtitle(a[0], preferEnglish);
          const bScore = this.languageScoreForSubtitle(b[0], preferEnglish);
          return aScore - bScore;
        });

      for (const [, formats] of sortedLanguages) {
        if (!Array.isArray(formats)) continue;

        const sortedFormats = [...formats].sort((a: any, b: any) => {
          const aIdx = extPriority.indexOf(String(a?.ext || '').toLowerCase());
          const bIdx = extPriority.indexOf(String(b?.ext || '').toLowerCase());
          const aRank = aIdx === -1 ? Number.MAX_SAFE_INTEGER : aIdx;
          const bRank = bIdx === -1 ? Number.MAX_SAFE_INTEGER : bIdx;
          return aRank - bRank;
        });

        for (const format of sortedFormats) {
          const url = String(format?.url || '');
          if (!url || seen.has(url)) continue;
          seen.add(url);
          urls.push(url);
        }
      }
    };

    // Prefer manual subtitles first, then automatic captions.
    collectFromContainer(info?.subtitles, true);
    collectFromContainer(info?.automatic_captions, true);
    collectFromContainer(info?.subtitles, false);
    collectFromContainer(info?.automatic_captions, false);

    return urls;
  }

  private languageScoreForSubtitle(languageKey: string, preferEnglish: boolean): number {
    const normalized = String(languageKey || '').toLowerCase();
    const isEnglish = normalized === 'en' || normalized.startsWith('en-');
    if (preferEnglish && isEnglish) return 0;
    if (preferEnglish && !isEnglish) return 1;
    return 0;
  }

  private parseSubtitlePayload(payload: string): string | null {
    const trimmed = payload.trim();
    if (!trimmed) return null;

    if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
      const parsedJson3 = this.parseJson3Transcript(trimmed);
      if (parsedJson3) return parsedJson3;
    }

    if (trimmed.includes('<transcript') || trimmed.includes('<text') || trimmed.includes('<p')) {
      const texts = this.extractTranscriptTexts(trimmed);
      if (texts.length > 0) {
        return texts.join(' ');
      }
    }

    if (trimmed.includes('WEBVTT')) {
      const vtt = this.parseVttTranscript(trimmed);
      if (vtt) return vtt;
    }

    return null;
  }

  private parseJson3Transcript(jsonText: string): string | null {
    try {
      const payload = JSON.parse(jsonText);
      const events = Array.isArray(payload?.events) ? payload.events : [];
      const chunks: string[] = [];

      for (const event of events) {
        const segments = Array.isArray(event?.segs) ? event.segs : [];
        const text = segments
          .map((segment: any) => String(segment?.utf8 || ''))
          .join('')
          .replace(/\n/g, ' ')
          .trim();
        if (text) chunks.push(text);
      }

      if (chunks.length === 0) return null;
      return chunks.join(' ').replace(/\s+/g, ' ').trim();
    } catch {
      return null;
    }
  }

  private parseVttTranscript(vtt: string): string | null {
    const lines = vtt.split(/\r?\n/);
    const chunks: string[] = [];
    const timestampPattern =
      /^\d{2}:\d{2}:\d{2}\.\d{3}\s+-->\s+\d{2}:\d{2}:\d{2}\.\d{3}/;

    for (const rawLine of lines) {
      const line = rawLine.trim();
      if (!line) continue;
      if (line === 'WEBVTT') continue;
      if (line.startsWith('Kind:')) continue;
      if (line.startsWith('Language:')) continue;
      if (timestampPattern.test(line)) continue;
      if (/^\d+$/.test(line)) continue;

      const cleaned = this.normalizeTranscriptText(line);
      if (cleaned) {
        chunks.push(cleaned);
      }
    }

    if (chunks.length === 0) return null;
    return chunks.join(' ').replace(/\s+/g, ' ').trim();
  }

  private selectBestTranscriptCandidate(
    candidates: Array<{ transcript: string; languageCode: string; kind?: string }>,
  ): { transcript: string; languageCode: string; kind?: string } {
    const englishCandidates = candidates.filter((candidate) =>
      this.isEnglishLanguage(candidate.languageCode),
    );
    const pool = englishCandidates.length > 0 ? englishCandidates : candidates;

    return pool.reduce((best, current) =>
      current.transcript.length > best.transcript.length ? current : best,
    );
  }

  private isEnglishLanguage(languageCode: string): boolean {
    const normalized = String(languageCode || '').toLowerCase();
    return normalized === 'en' || normalized.startsWith('en-');
  }

  private normalizeTranscriptText(rawText: string): string {
    const withoutTags = rawText
      .replace(/<br\s*\/?>/gi, ' ')
      .replace(/<[^>]*>/g, ' ');

    const namedDecoded = withoutTags
      .replace(/&amp;/g, '&')
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&#39;/g, "'")
      .replace(/&apos;/g, "'")
      .replace(/&quot;/g, '"')
      .replace(/&nbsp;/g, ' ')
      .replace(/&#10;/g, ' ')
      .replace(/&#13;/g, ' ');

    const numericDecoded = namedDecoded
      .replace(/&#(\d+);/g, (_, dec: string) =>
        String.fromCodePoint(Number.parseInt(dec, 10)),
      )
      .replace(/&#x([0-9a-fA-F]+);/g, (_, hex: string) =>
        String.fromCodePoint(Number.parseInt(hex, 16)),
      );

    return numericDecoded.replace(/\s+/g, ' ').trim();
  }

  private normalizeVideoCount(n?: number): number {
    if (!n || Number.isNaN(n)) {
      return DEFAULT_TRANSCRIPT_VIDEO_COUNT;
    }

    const parsed = Math.floor(n);
    if (parsed < 1) return 1;
    if (parsed > MAX_TRANSCRIPT_VIDEO_COUNT) return MAX_TRANSCRIPT_VIDEO_COUNT;

    return parsed;
  }

  private normalizeChannelTranscriptVideoCount(n?: number): number {
    if (!n || Number.isNaN(n)) {
      return DEFAULT_TRANSCRIPT_VIDEO_COUNT;
    }

    const parsed = Math.floor(n);
    if (parsed < 1) return 1;
    if (parsed > MAX_CHANNEL_TRANSCRIPT_VIDEO_COUNT) {
      return MAX_CHANNEL_TRANSCRIPT_VIDEO_COUNT;
    }

    return parsed;
  }

  private extractVideoId(videoUrl: string): string | null {
    try {
      const url = new URL(videoUrl);
      const hostname = url.hostname.replace(/^www\./, '');

      if (hostname === 'youtu.be') {
        return url.pathname.split('/').filter(Boolean)[0] || null;
      }

      if (hostname === 'youtube.com' || hostname === 'm.youtube.com') {
        if (url.pathname === '/watch') {
          return url.searchParams.get('v');
        }

        if (url.pathname.startsWith('/shorts/')) {
          return url.pathname.split('/')[2] || null;
        }

        if (url.pathname.startsWith('/embed/')) {
          return url.pathname.split('/')[2] || null;
        }
      }

      return null;
    } catch {
      return null;
    }
  }
}
