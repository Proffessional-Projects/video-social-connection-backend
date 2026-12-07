import { Controller, Post, Get, Body, Query, UseGuards, HttpStatus, Param } from '@nestjs/common';
import {
  ApiTags,
  ApiOperation,
  ApiBearerAuth,
  ApiQuery,
  ApiOkResponse,
  ApiCreatedResponse,
  ApiBadRequestResponse,
  ApiForbiddenResponse,
  ApiNotFoundResponse,
  ApiInternalServerErrorResponse,
} from '@nestjs/swagger';
import { ScriptRewriterService } from './script-rewriter.service';
import { RewriteScriptDto } from './dto/rewrite-script.dto';
import { ChannelTranscriptsDto, VideoTranscriptDto } from './dto/transcript.dto';
import { StartRewriteSessionDto } from './dto/start-rewrite-session.dto';
import { RewriteFeedbackDto } from './dto/rewrite-feedback.dto';
import { ApproveFinalRewriteDto } from './dto/approve-final.dto';
import { JwtAuthGuard } from 'src/guards/jwt-auth.guard';
import { GetUser } from 'src/decorator/user.decorator';
import { SerializeHttpError } from 'src/utils/serializer';
import { FeatureLimitsService } from '../stripe/subscription/services/feature-limits.service';

const HITL_BASE_SUCCESS_EXAMPLE = {
  sessionId: '67b1e2f617fd8c2b5f1849aa',
  status: 'awaiting_style_approval',
  nextAction: 'approve_style_or_revise_style',
  limits: {
    maxStyleRevisions: 3,
    maxRewriteRevisions: 3,
    styleRevisionsUsed: 0,
    rewriteRevisionsUsed: 0,
    videosUsedForStyle: 10,
  },
  referenceChannel: {
    name: 'Example Channel',
    description: 'Sample channel description',
    subscriberCount: 1280000,
    videoCount: 456,
    channelUrl: 'https://www.youtube.com/@example',
  },
  samplesAnalyzed: {
    totalVideosFound: 18,
    videosUsedForStyle: 10,
    transcriptsFetched: 7,
    transcriptsFailed: 3,
  },
  artifacts: {
    styleProfile: {
      tone: ['energetic', 'conversational'],
      commonPhrases: ['here is the thing'],
      structure: 'hook -> build-up -> payoff',
      pacing: 'fast',
      hooks: ['bold claim'],
      hookType: 'statement',
      transitions: ['but here is where it changes'],
      closings: ['quick recap + CTA'],
      energyLevel: 'high',
      sentenceStyle: 'short and punchy',
      readingLevel: 'simple',
      avoidPatterns: ['long intros'],
    },
    rewrittenScript: null,
    styleChanges: null,
  },
  tokenUsage: {
    estimatedInputTokens: 1420,
    estimatedOutputTokens: 320,
    totalAiCalls: 2,
    estimateMethod: 'Approximation based on text length (chars/4).',
  },
  updatedAt: '2026-02-16T10:20:13.224Z',
  completedAt: null,
};

const HITL_ERROR_BAD_REQUEST_EXAMPLE = {
  message: 'Style can only be approved when session is awaiting style approval.',
  status: 400,
  success: false,
  data: null,
};

const HITL_ERROR_FORBIDDEN_EXAMPLE = {
  message: 'Script Rewriter is not available on your current plan',
  status: 403,
  success: false,
  data: {
    feature: 'scriptRewriter',
    upgradeRequired: true,
  },
};

const HITL_ERROR_NOT_FOUND_EXAMPLE = {
  message: 'Rewrite session not found.',
  status: 404,
  success: false,
  data: null,
};

const HITL_ERROR_INTERNAL_EXAMPLE = {
  message: 'AI service error occurred.',
  status: 500,
  success: false,
  data: null,
};

@Controller('script-rewriter')
@ApiTags('Script Rewriter')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
export class ScriptRewriterController {
  constructor(
    private readonly scriptRewriterService: ScriptRewriterService,
    private readonly featureLimitsService: FeatureLimitsService,
  ) {}

  @Post('rewrite')
  @ApiOperation({ summary: 'Rewrite script in style of reference channel' })
  async rewriteScript(
    @GetUser('id') userId: string,
    @Body() rewriteScriptDto: RewriteScriptDto,
  ) {
    try {
      const usageResult = await this.featureLimitsService.trackRewriterUsage(userId);
      if (!usageResult.success) {
        const isFreeUser = usageResult.limit === 0;
        return SerializeHttpError(
          isFreeUser ? { feature: 'scriptRewriterPerMonth' } : {
            feature: 'scriptRewriterPerMonth',
            currentUsage: usageResult.newUsage,
            limit: usageResult.limit,
            remaining: usageResult.remaining,
            dailyUsage: usageResult.dailyUsage,
            dailyLimit: usageResult.dailyLimit,
          },
          HttpStatus.FORBIDDEN,
          isFreeUser
            ? 'Script Rewriter is not available for free users. Upgrade to Basic to unlock this feature.'
            : `Script rewriter limit reached (${usageResult.newUsage}/${usageResult.limit}). ${usageResult.dailyLimit && (usageResult.dailyUsage ?? 0) >= usageResult.dailyLimit ? 'Daily limit reached, try again tomorrow.' : 'Try again next month.'}`,
        );
      }

      return await this.scriptRewriterService.rewriteScript(
        rewriteScriptDto.script,
        rewriteScriptDto.referenceChannelUrl,
        rewriteScriptDto.n,
      );
    } catch (error) {
      return SerializeHttpError(
        null,
        HttpStatus.INTERNAL_SERVER_ERROR,
        error.message,
      );
    }
  }

  @Post('rewrite/start')
  @ApiOperation({ summary: 'Start HITL rewrite session (staged)' })
  @ApiCreatedResponse({
    description: 'Rewrite session initialized and awaiting style approval.',
    schema: {
      example: {
        message: 'Rewrite session initialized. Awaiting style approval.',
        status: 201,
        success: true,
        data: HITL_BASE_SUCCESS_EXAMPLE,
      },
    },
  })
  @ApiForbiddenResponse({
    description: 'Feature is not available for the current subscription plan.',
    schema: { example: HITL_ERROR_FORBIDDEN_EXAMPLE },
  })
  @ApiBadRequestResponse({
    description: 'Invalid script/channel input.',
    schema: {
      example: {
        message: 'Invalid script input',
        status: 400,
        success: false,
        data: null,
      },
    },
  })
  @ApiInternalServerErrorResponse({
    description: 'Unexpected server or AI provider error.',
    schema: { example: HITL_ERROR_INTERNAL_EXAMPLE },
  })
  async startRewriteSession(
    @GetUser('id') userId: string,
    @Body() dto: StartRewriteSessionDto,
  ) {
    try {
      const usageResult = await this.featureLimitsService.trackRewriterUsage(userId);
      if (!usageResult.success) {
        const isFreeUser = usageResult.limit === 0;
        return SerializeHttpError(
          isFreeUser ? { feature: 'scriptRewriterPerMonth' } : {
            feature: 'scriptRewriterPerMonth',
            currentUsage: usageResult.newUsage,
            limit: usageResult.limit,
            remaining: usageResult.remaining,
            dailyUsage: usageResult.dailyUsage,
            dailyLimit: usageResult.dailyLimit,
          },
          HttpStatus.FORBIDDEN,
          isFreeUser
            ? 'Script Rewriter is not available for free users. Upgrade to Basic to unlock this feature.'
            : `Script rewriter limit reached (${usageResult.newUsage}/${usageResult.limit}). ${usageResult.dailyLimit && (usageResult.dailyUsage ?? 0) >= usageResult.dailyLimit ? 'Daily limit reached, try again tomorrow.' : 'Try again next month.'}`,
        );
      }

      return await this.scriptRewriterService.startRewriteSession(
        userId,
        dto.script,
        dto.referenceChannelUrl,
        dto.n,
        dto.custom_instructions,
      );
    } catch (error) {
      return SerializeHttpError(
        null,
        HttpStatus.INTERNAL_SERVER_ERROR,
        error.message,
      );
    }
  }

  @Get('rewrite/:sessionId')
  @ApiOperation({ summary: 'Get HITL rewrite session state' })
  @ApiOkResponse({
    description: 'Current HITL rewrite session state.',
    schema: {
      example: {
        message: 'Rewrite session retrieved successfully.',
        status: 200,
        success: true,
        data: HITL_BASE_SUCCESS_EXAMPLE,
      },
    },
  })
  @ApiNotFoundResponse({
    description: 'Rewrite session does not exist or is not owned by the current user.',
    schema: { example: HITL_ERROR_NOT_FOUND_EXAMPLE },
  })
  @ApiInternalServerErrorResponse({
    description: 'Unexpected server error.',
    schema: { example: HITL_ERROR_INTERNAL_EXAMPLE },
  })
  async getRewriteSession(
    @GetUser('id') userId: string,
    @Param('sessionId') sessionId: string,
  ) {
    try {
      return await this.scriptRewriterService.getRewriteSession(userId, sessionId);
    } catch (error) {
      return SerializeHttpError(
        null,
        HttpStatus.INTERNAL_SERVER_ERROR,
        error.message,
      );
    }
  }

  @Post('rewrite/:sessionId/approve-style')
  @ApiOperation({ summary: 'Approve extracted style and generate first rewrite' })
  @ApiOkResponse({
    description: 'Style approved and first rewrite generated.',
    schema: {
      example: {
        message: 'Style approved. Rewrite generated and awaiting final approval.',
        status: 200,
        success: true,
        data: {
          ...HITL_BASE_SUCCESS_EXAMPLE,
          status: 'awaiting_final_approval',
          nextAction: 'approve_final_or_revise_final',
          artifacts: {
            ...HITL_BASE_SUCCESS_EXAMPLE.artifacts,
            rewrittenScript: 'This story starts with a simple mistake...',
            styleChanges: {
              tone: ['Adjusted to match energetic conversational tone'],
              structure: ['Applied hook -> build-up -> payoff'],
              pacing: ['Shortened sentence length for faster delivery'],
            },
          },
          tokenUsage: {
            ...HITL_BASE_SUCCESS_EXAMPLE.tokenUsage,
            totalAiCalls: 3,
          },
        },
      },
    },
  })
  @ApiBadRequestResponse({
    description: 'Session is in invalid state for style approval.',
    schema: { example: HITL_ERROR_BAD_REQUEST_EXAMPLE },
  })
  @ApiNotFoundResponse({
    description: 'Rewrite session not found.',
    schema: { example: HITL_ERROR_NOT_FOUND_EXAMPLE },
  })
  @ApiInternalServerErrorResponse({
    description: 'Unexpected server or AI provider error.',
    schema: { example: HITL_ERROR_INTERNAL_EXAMPLE },
  })
  async approveStyle(
    @GetUser('id') userId: string,
    @Param('sessionId') sessionId: string,
  ) {
    try {
      return await this.scriptRewriterService.approveStyle(userId, sessionId);
    } catch (error) {
      return SerializeHttpError(
        null,
        HttpStatus.INTERNAL_SERVER_ERROR,
        error.message,
      );
    }
  }

  @Post('rewrite/:sessionId/revise-style')
  @ApiOperation({ summary: 'Revise extracted style with human feedback' })
  @ApiOkResponse({
    description: 'Style profile revised and session stays in style approval stage.',
    schema: {
      example: {
        message: 'Style revised successfully. Awaiting style approval.',
        status: 200,
        success: true,
        data: {
          ...HITL_BASE_SUCCESS_EXAMPLE,
          nextAction: 'approve_style_or_revise_style',
          limits: {
            ...HITL_BASE_SUCCESS_EXAMPLE.limits,
            styleRevisionsUsed: 1,
          },
        },
      },
    },
  })
  @ApiBadRequestResponse({
    description: 'Invalid state or style revision limit reached.',
    schema: {
      example: {
        message: 'Style revision limit reached (3).',
        status: 400,
        success: false,
        data: null,
      },
    },
  })
  @ApiNotFoundResponse({
    description: 'Rewrite session not found.',
    schema: { example: HITL_ERROR_NOT_FOUND_EXAMPLE },
  })
  @ApiInternalServerErrorResponse({
    description: 'Unexpected server or AI provider error.',
    schema: { example: HITL_ERROR_INTERNAL_EXAMPLE },
  })
  async reviseStyle(
    @GetUser('id') userId: string,
    @Param('sessionId') sessionId: string,
    @Body() dto: RewriteFeedbackDto,
  ) {
    try {
      return await this.scriptRewriterService.reviseStyle(
        userId,
        sessionId,
        dto.feedback,
      );
    } catch (error) {
      return SerializeHttpError(
        null,
        HttpStatus.INTERNAL_SERVER_ERROR,
        error.message,
      );
    }
  }

  @Post('rewrite/:sessionId/revise-final')
  @ApiOperation({ summary: 'Revise rewrite with human feedback' })
  @ApiOkResponse({
    description: 'Rewritten script revised and kept in final approval stage.',
    schema: {
      example: {
        message: 'Rewrite revised successfully. Awaiting final approval.',
        status: 200,
        success: true,
        data: {
          ...HITL_BASE_SUCCESS_EXAMPLE,
          status: 'awaiting_final_approval',
          nextAction: 'approve_final_or_revise_final',
          limits: {
            ...HITL_BASE_SUCCESS_EXAMPLE.limits,
            rewriteRevisionsUsed: 1,
          },
          artifacts: {
            ...HITL_BASE_SUCCESS_EXAMPLE.artifacts,
            rewrittenScript: 'This is the revised final script body.',
            styleChanges: {
              tone: ['Made tone more direct'],
              structure: ['Tightened middle section'],
              pacing: ['Reduced long sentences'],
            },
          },
        },
      },
    },
  })
  @ApiBadRequestResponse({
    description: 'Invalid state or rewrite revision limit reached.',
    schema: {
      example: {
        message: 'Rewrite revision limit reached (3).',
        status: 400,
        success: false,
        data: null,
      },
    },
  })
  @ApiNotFoundResponse({
    description: 'Rewrite session not found.',
    schema: { example: HITL_ERROR_NOT_FOUND_EXAMPLE },
  })
  @ApiInternalServerErrorResponse({
    description: 'Unexpected server or AI provider error.',
    schema: { example: HITL_ERROR_INTERNAL_EXAMPLE },
  })
  async reviseFinal(
    @GetUser('id') userId: string,
    @Param('sessionId') sessionId: string,
    @Body() dto: RewriteFeedbackDto,
  ) {
    try {
      return await this.scriptRewriterService.reviseRewrite(
        userId,
        sessionId,
        dto.feedback,
      );
    } catch (error) {
      return SerializeHttpError(
        null,
        HttpStatus.INTERNAL_SERVER_ERROR,
        error.message,
      );
    }
  }

  @Post('rewrite/:sessionId/approve-final')
  @ApiOperation({ summary: 'Approve final rewrite and complete session' })
  @ApiOkResponse({
    description: 'Final rewrite approved and session completed.',
    schema: {
      example: {
        message: 'Rewrite approved and session completed.',
        status: 200,
        success: true,
        data: {
          ...HITL_BASE_SUCCESS_EXAMPLE,
          status: 'completed',
          nextAction: 'completed',
          completedAt: '2026-02-16T10:30:55.102Z',
          savedScriptId: '67b1e3b417fd8c2b5f1849ac',
        },
      },
    },
  })
  @ApiBadRequestResponse({
    description: 'Session is not ready for final approval.',
    schema: {
      example: {
        message: 'Final approval is only available after a rewrite is generated.',
        status: 400,
        success: false,
        data: null,
      },
    },
  })
  @ApiNotFoundResponse({
    description: 'Rewrite session not found.',
    schema: { example: HITL_ERROR_NOT_FOUND_EXAMPLE },
  })
  @ApiInternalServerErrorResponse({
    description: 'Unexpected server error.',
    schema: { example: HITL_ERROR_INTERNAL_EXAMPLE },
  })
  async approveFinal(
    @GetUser('id') userId: string,
    @Param('sessionId') sessionId: string,
    @Body() dto: ApproveFinalRewriteDto,
  ) {
    try {
      return await this.scriptRewriterService.approveFinalRewrite(
        userId,
        sessionId,
        dto || {},
      );
    } catch (error) {
      return SerializeHttpError(
        null,
        HttpStatus.INTERNAL_SERVER_ERROR,
        error.message,
      );
    }
  }

  @Post('video-transcript')
  @ApiOperation({ summary: 'Get transcript for a YouTube video URL' })
  async getVideoTranscript(
    @GetUser('id') userId: string,
    @Body() dto: VideoTranscriptDto,
  ) {
    try {
      const usageResult = await this.featureLimitsService.trackVideoTranscriptUsage(userId);
      if (!usageResult.success) {
        const isFreeUser = usageResult.limit === 0;
        return SerializeHttpError(
          isFreeUser ? { feature: 'videoTranscriptsPerMonth' } : {
            feature: 'videoTranscriptsPerMonth',
            currentUsage: usageResult.newUsage,
            limit: usageResult.limit,
            remaining: usageResult.remaining,
          },
          HttpStatus.FORBIDDEN,
          isFreeUser
            ? 'Video Transcripts are not available for free users. Upgrade to Basic to unlock this feature.'
            : `Monthly video transcript limit reached (${usageResult.newUsage}/${usageResult.limit}). Try again next month.`,
        );
      }

      return await this.scriptRewriterService.getVideoTranscript(dto.videoUrl);
    } catch (error) {
      return SerializeHttpError(
        null,
        HttpStatus.INTERNAL_SERVER_ERROR,
        error.message,
      );
    }
  }

  @Post('channel-transcripts')
  @ApiOperation({ summary: 'Get top N channel video transcripts from a YouTube channel URL' })
  async getChannelTranscripts(
    @GetUser('id') userId: string,
    @Body() dto: ChannelTranscriptsDto,
  ) {
    try {
      const usageResult = await this.featureLimitsService.trackChannelTranscriptsUsage(userId);
      if (!usageResult.success) {
        const isFreeUser = usageResult.limit === 0;
        return SerializeHttpError(
          isFreeUser ? { feature: 'channelTranscriptsPerMonth' } : {
            feature: 'channelTranscriptsPerMonth',
            currentUsage: usageResult.newUsage,
            limit: usageResult.limit,
            remaining: usageResult.remaining,
          },
          HttpStatus.FORBIDDEN,
          isFreeUser
            ? 'Channel Transcripts are not available for free users. Upgrade to Basic to unlock this feature.'
            : `Monthly channel transcript limit reached (${usageResult.newUsage}/${usageResult.limit}). Try again next month.`,
        );
      }

      return await this.scriptRewriterService.getChannelTranscripts(
        dto.channelUrl,
        dto.n,
      );
    } catch (error) {
      return SerializeHttpError(
        null,
        HttpStatus.INTERNAL_SERVER_ERROR,
        error.message,
      );
    }
  }

  @Post('save')
  @ApiOperation({ summary: 'Save a rewritten script' })
  async saveScript(@GetUser('id') userId: string, @Body() scriptData: any) {
    try {
      return await this.scriptRewriterService.saveRewrittenScript(
        userId,
        scriptData,
      );
    } catch (error) {
      return SerializeHttpError(
        null,
        HttpStatus.INTERNAL_SERVER_ERROR,
        error.message,
      );
    }
  }

  @Get('saved')
  @ApiOperation({ summary: 'Get user saved scripts (analyzed or rewritten)' })
  @ApiQuery({ name: 'page', required: false, type: Number, description: 'Page number (default: 1)' })
  @ApiQuery({ name: 'limit', required: false, type: Number, description: 'Items per page (default: 10)' })
  @ApiQuery({ name: 'type', required: false, enum: ['analyzed', 'rewritten'], description: 'Filter by script type' })
  async getSavedScripts(
    @GetUser('id') userId: string,
    @Query('page') page?: string,
    @Query('limit') limit?: string,
    @Query('type') type?: string,
  ) {
    try {
      const pageNum = page ? parseInt(page, 10) : 1;
      const limitNum = limit ? parseInt(limit, 10) : 10;
      return await this.scriptRewriterService.getSavedScripts(userId, pageNum, limitNum, type);
    } catch (error) {
      return SerializeHttpError(
        null,
        HttpStatus.INTERNAL_SERVER_ERROR,
        error.message,
      );
    }
  }
}
