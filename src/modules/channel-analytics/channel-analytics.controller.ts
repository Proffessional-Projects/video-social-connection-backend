import { Controller, Post, Body, UseGuards, HttpException, HttpStatus } from '@nestjs/common';
import { ApiTags, ApiOperation, ApiBearerAuth, ApiBody, ApiResponse } from '@nestjs/swagger';
import { ChannelAnalyticsService } from './channel-analytics.service';
import { AnalyzeChannelDto } from './dto/analyze-channel.dto';
import { FindCompetitorsDto } from './dto/find-competitors.dto';
import { JwtAuthGuard } from 'src/guards/jwt-auth.guard';
import { GetUser } from 'src/decorator/user.decorator';
import { SerializeHttpError, SerializeHttpResponse } from 'src/utils/serializer';
import { FeatureLimitsService } from '../stripe/subscription/services/feature-limits.service';
import { BackgroundJobsService } from '../background-jobs/background-jobs.service';

@Controller('channel-analytics')
@ApiTags('Channel Analytics')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
export class ChannelAnalyticsController {
  constructor(
    private readonly channelAnalyticsService: ChannelAnalyticsService,
    private readonly featureLimitsService: FeatureLimitsService,
    private readonly backgroundJobsService: BackgroundJobsService,
  ) { }

  @Post('analyze')
  @ApiOperation({ summary: 'Analyze a YouTube channel (blocked for all plans)' })
  async analyzeChannel(
    @GetUser('id') userId: string,
    @Body() analyzeChannelDto: AnalyzeChannelDto,
  ) {
    const check = await this.featureLimitsService.canUseChannelAnalytics();
    return SerializeHttpError(
      { feature: 'channelAnalytics' },
      HttpStatus.FORBIDDEN,
      check.reason || 'Channel Analytics /analyze is not available on any plan',
    );
  }

  @Post('analyze/async')
  @ApiOperation({
    summary: 'Analyze a YouTube channel (async/background)',
    description: `
## Overview
Async version of channel analytics that returns immediately with a job ID.
The actual analysis is processed in the background, and results are delivered via WebSocket.

## How It Works
1. Request creates a background job and returns immediately with a job ID
2. Connect to WebSocket namespace \`/jobs?userId=xxx\` for real-time updates
3. Listen for \`job:update\`, \`job:complete\`, and \`job:failed\` events
4. Alternatively, poll \`GET /jobs/:jobId\` for status

## WebSocket Events
- \`job:update\` - Progress updates: \`{ jobId, status, progress, message }\`
- \`job:complete\` - Final results: \`{ jobId, type, result }\`
- \`job:failed\` - Error info: \`{ jobId, type, error }\`

## Progress Milestones
- 10%: Extracting channel information
- 25%: Fetching channel details
- 40%: Retrieving channel shorts
- 55%: Filtering videos by date range
- 70%: Calculating performance metrics
- 85%: Identifying outlier videos
- 95%: Saving analysis results
- 100%: Complete

## Response
Returns 202 Accepted with job info:
\`\`\`json
{
  "data": {
    "jobId": "507f1f77bcf86cd799439011",
    "status": "pending",
    "type": "channel_analyzer",
    "message": "Job created successfully",
    "wsNamespace": "/jobs"
  },
  "status": 202,
  "message": "Channel analyzer job created"
}
\`\`\`
    `,
  })
  @ApiBody({
    type: AnalyzeChannelDto,
    examples: {
      basic: {
        summary: 'Start channel analysis',
        description: 'Analyze a YouTube channel with optional date range',
        value: {
          channelUrl: 'https://www.youtube.com/@MrBeast',
          from: '2025-01-01',
          to: '2026-01-01',
        },
      },
      noDateRange: {
        summary: 'Analyze without date range',
        description: 'Analyze all available shorts from a channel',
        value: {
          channelUrl: 'https://www.youtube.com/@MrBeast',
        },
      },
    },
  })
  @ApiResponse({
    status: 202,
    description: 'Job created successfully',
    schema: {
      example: {
        data: {
          jobId: '507f1f77bcf86cd799439011',
          status: 'pending',
          type: 'channel_analyzer',
          message: 'Job created successfully. Connect to WebSocket for real-time updates.',
          wsNamespace: '/jobs',
        },
        status: 202,
        message: 'Channel analyzer job created',
      },
    },
  })
  @ApiResponse({
    status: 403,
    description: 'Monthly analytics limit reached',
  })
  async analyzeChannelAsync(
    @GetUser('id') userId: string,
    @Body() analyzeChannelDto: AnalyzeChannelDto,
  ) {
    const check = await this.featureLimitsService.canUseChannelAnalytics();
    return SerializeHttpError(
      { feature: 'channelAnalytics' },
      HttpStatus.FORBIDDEN,
      check.reason || 'Channel Analytics /analyze is not available on any plan',
    );
  }

  // ─────────────────────────────────────────────────────────────
  //  Active endpoint: Claude Haiku + web search + YouTube Data API pre-fetch (v4)
  //  YouTube API: ~310 quota units/call. Anthropic API: ~$0.04/call.
  // ─────────────────────────────────────────────────────────────

  @Post('competitors')
  @ApiOperation({
    summary: 'Find competitors using Claude AI with web search (v4)',
    description: `
## Approach
Uses **Claude Haiku + Anthropic web search**, augmented with **pre-fetched YouTube Data API** results.
Before calling Claude, the system fetches the target channel's details (name, subscribers, description, recent video titles) and searches YouTube for candidate competitor channels by niche keywords derived from the target's content.
This pre-fetched data is injected into Claude's prompt so it has concrete channel/video data even when web search returns limited results (e.g. smaller creators).

## Cost
- **YouTube Data API**: ~310 quota units per call (free tier supports ~32 calls/day)
- **Anthropic API**: ~$0.04 per call (Claude Haiku)

## Response
Returns top 5 competitors with channel details, similarity scores, shared topics, and competitive landscape insights. Results are cached for 7 days.
    `,
  })
  async findCompetitors(
    @GetUser('id') userId: string,
    @Body() findCompetitorsDto: FindCompetitorsDto,
  ) {
    try {
      const usageResult = await this.featureLimitsService.trackCompetitorFinderUsage(userId);
      if (!usageResult.success) {
        const isFreeUser = usageResult.limit === 0;
        return SerializeHttpError(
          isFreeUser ? { feature: 'competitorFinderPerMonth' } : {
            feature: 'competitorFinderPerMonth',
            currentUsage: usageResult.newUsage,
            limit: usageResult.limit,
            remaining: usageResult.remaining,
            dailyUsage: usageResult.dailyUsage,
            dailyLimit: usageResult.dailyLimit,
          },
          HttpStatus.FORBIDDEN,
          isFreeUser
            ? 'Competitor Finder is not available for free users. Upgrade to Basic to unlock this feature.'
            : `Competitor finder limit reached (${usageResult.newUsage}/${usageResult.limit}). ${usageResult.dailyLimit && (usageResult.dailyUsage ?? 0) >= usageResult.dailyLimit ? 'Daily limit reached, try again tomorrow.' : 'Try again next month.'}`,
        );
      }

      return await this.channelAnalyticsService.findCompetitorsV4(
        userId,
        findCompetitorsDto.channelUrl,
      );
    } catch (error) {
      if (error instanceof HttpException) {
        throw error;
      }
      return SerializeHttpError(
        null,
        HttpStatus.INTERNAL_SERVER_ERROR,
        error.message,
      );
    }
  }

  // ─────────────────────────────────────────────────────────────
  //  Deprecated v1-v3 endpoints (kept for reference)
  //
  //  v1: Apify scrape + YouTube API + Claude Haiku  → POST /competitors      (findCompetitorsWithApify)
  //  v2: Pure YouTube Data API + deterministic scoring → POST /competitorsv2  (findCompetitorsV2)
  //  v3: yt-dlp + HTML scraping + OpenAI embeddings   → POST /competitorsv3  (findCompetitorsV3)
  //
  //  Service methods still exist if you need to re-enable them.
  // ─────────────────────────────────────────────────────────────

  @Post('competitors/async')
  @ApiOperation({
    summary: 'Find competitor channels (async/background, v4)',
    description: `
## Approach
Uses the same **Claude Haiku + web search + YouTube Data API pre-fetch** pipeline as \`POST /competitors\`, but runs it as a background job. Returns immediately with a job ID; results are delivered via WebSocket.

## Overview
Async version of competitor finder that returns immediately with a job ID.
The actual analysis is processed in the background, and results are delivered via WebSocket.

## How It Works
1. Request creates a background job and returns immediately with a job ID
2. Connect to WebSocket namespace \`/jobs?userId=xxx\` for real-time updates
3. Listen for \`job:update\`, \`job:complete\`, and \`job:failed\` events
4. Alternatively, poll \`GET /jobs/:jobId\` for status

## WebSocket Events
- \`job:update\` - Progress updates: \`{ jobId, status, progress, message }\`
- \`job:complete\` - Final results: \`{ jobId, type, result }\`
- \`job:failed\` - Error info: \`{ jobId, type, error }\`

## Progress Milestones
- 30%: Analyzing target channel
- 40%: Extracting niches & keywords
- 80%: Searching for similar channels
- 90%: Ranking competitors
- 100%: Complete

## Response
Returns 202 Accepted with job info:
\`\`\`json
{
  "data": {
    "jobId": "507f1f77bcf86cd799439011",
    "status": "pending",
    "type": "competitor_finder",
    "message": "Job created successfully",
    "wsNamespace": "/jobs"
  },
  "status": 202,
  "message": "Competitor finder job created"
}
\`\`\`
    `,
  })
  @ApiBody({
    type: FindCompetitorsDto,
    examples: {
      basic: {
        summary: 'Start competitor analysis',
        description: 'Analyze a YouTube channel and find competitors',
        value: {
          channelUrl: 'https://www.youtube.com/@MrBeast',
        },
      },
    },
  })
  @ApiResponse({
    status: 202,
    description: 'Job created successfully',
    schema: {
      example: {
        data: {
          jobId: '507f1f77bcf86cd799439011',
          status: 'pending',
          type: 'competitor_finder',
          message: 'Job created successfully. Connect to WebSocket for real-time updates.',
          wsNamespace: '/jobs',
        },
        status: 202,
        message: 'Competitor finder job created',
      },
    },
  })
  @ApiResponse({
    status: 403,
    description: 'Feature not available on current plan',
  })
  async findCompetitorsAsync(
    @GetUser('id') userId: string,
    @Body() findCompetitorsDto: FindCompetitorsDto,
  ) {
    try {
      const usageResult = await this.featureLimitsService.trackCompetitorFinderUsage(userId);
      if (!usageResult.success) {
        const isFreeUser = usageResult.limit === 0;
        return SerializeHttpError(
          isFreeUser ? { feature: 'competitorFinderPerMonth' } : {
            feature: 'competitorFinderPerMonth',
            currentUsage: usageResult.newUsage,
            limit: usageResult.limit,
            remaining: usageResult.remaining,
            dailyUsage: usageResult.dailyUsage,
            dailyLimit: usageResult.dailyLimit,
          },
          HttpStatus.FORBIDDEN,
          isFreeUser
            ? 'Competitor Finder is not available for free users. Upgrade to Basic to unlock this feature.'
            : `Competitor finder limit reached (${usageResult.newUsage}/${usageResult.limit}). ${usageResult.dailyLimit && (usageResult.dailyUsage ?? 0) >= usageResult.dailyLimit ? 'Daily limit reached, try again tomorrow.' : 'Try again next month.'}`,
        );
      }

      const job = await this.backgroundJobsService.createCompetitorFinderJob(userId, {
        channelUrl: findCompetitorsDto.channelUrl,
      });

      return SerializeHttpResponse(
        {
          jobId: job._id.toString(),
          status: job.status,
          type: job.type,
          message: 'Job created successfully. Connect to WebSocket for real-time updates.',
          wsNamespace: '/jobs',
        },
        HttpStatus.ACCEPTED,
        'Competitor finder job created',
      );
    } catch (error) {
      return SerializeHttpError(
        null,
        HttpStatus.INTERNAL_SERVER_ERROR,
        error.message,
      );
    }
  }
}
