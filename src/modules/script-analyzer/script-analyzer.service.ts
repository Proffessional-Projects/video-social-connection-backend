import { Injectable, HttpStatus } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { SavedScript } from '../dashboard/saved-script.schema';
import { OpenAIService } from '../ai/openai.service';
import {
  SerializeHttpResponse,
  SerializeHttpError,
} from 'src/utils/serializer';
import {
  SCRIPT_ANALYZER_SUCCESS,
  SCRIPT_ANALYZER_ERRORS,
} from 'src/constants/api-response/script-analyzer.response';
import { validateScriptHeuristics } from 'src/utils/script-validator.util';

@Injectable()
export class ScriptAnalyzerService {
  constructor(
    @InjectModel(SavedScript.name)
    private readonly savedScriptModel: Model<SavedScript>,
    private readonly openAIService: OpenAIService,
  ) { }

  async analyzeScript(script: string, userId: string, saveToLibrary: boolean = false) {
    try {
      // Validate script length
      if (script.length < 50) {
        return SerializeHttpError(
          null,
          HttpStatus.BAD_REQUEST,
          SCRIPT_ANALYZER_ERRORS.SCRIPT_TOO_SHORT,
        );
      }

      if (script.length > 5000) {
        return SerializeHttpError(
          null,
          HttpStatus.BAD_REQUEST,
          SCRIPT_ANALYZER_ERRORS.SCRIPT_TOO_LONG,
        );
      }

      // Validate script with heuristics (repetition, structure)
      const heuristicValidation = validateScriptHeuristics(script);
      if (!heuristicValidation.isValid) {
        return SerializeHttpError(
          null,
          HttpStatus.BAD_REQUEST,
          heuristicValidation.error || 'Invalid script input',
        );
      }

      // Validate script with AI (jailbreak/prompt injection detection)
      const aiValidation = await this.openAIService.validateScriptInput(script);
      if (!aiValidation.isValid) {
        return SerializeHttpError(
          null,
          HttpStatus.BAD_REQUEST,
          aiValidation.reason || 'Invalid script: input does not appear to be a legitimate video script',
        );
      }

      // Use OpenAI to analyze the script
      const analysis = await this.openAIService.analyzeYouTubeScript(script);

      // Return AI error immediately before attempting any save
      if (analysis.status) {
        return analysis;
      }

      let savedScriptData: any = null;
      if (saveToLibrary && userId) {
        // Create title from summary or first few words
        const title = analysis.summary
          ? analysis.summary.substring(0, 50) + '...'
          : 'Script Analysis ' + new Date().toISOString();

        // Explicitly map analysis fields to schema fields
        const saved = await this.savedScriptModel.create({
          userId,
          title,
          content: script,
          type: 'analyzed',
          hookQuality: analysis.hook_analysis?.score || 0,
          pacing: 0,
          tone: analysis.tone,
          callToAction: 'N/A',
          strengths: analysis.strengths || [],
          retentionIssues: analysis.retention_issues || [],
          improvementSuggestions: analysis.improvement_suggestions || [],

          // New fields
          summary: analysis.summary,
          engagementScore: analysis.engagement_score,
          audienceTargeting: analysis.audience_targeting,
          hookAnalysis: analysis.hook_analysis,
          structureBreakdown: analysis.structure_breakdown,
          ctaAnalysis: analysis.cta_analysis,
          toneAnalysis: analysis.tone
        });
        savedScriptData = saved;
      }

      return SerializeHttpResponse(
        {
          ...analysis,
          savedScriptId: savedScriptData ? savedScriptData._id : undefined
        },
        HttpStatus.OK,
        SCRIPT_ANALYZER_SUCCESS.SCRIPT_ANALYZED,
      );
    } catch (error) {
      return SerializeHttpError(
        null,
        HttpStatus.INTERNAL_SERVER_ERROR,
        error.message,
      );
    }
  }

  async saveScript(userId: string, scriptData: any) {
    try {
      const savedScript = await this.savedScriptModel.create({
        userId,
        title: scriptData.title,
        content: scriptData.content,
        type: 'analyzed',
        // Legacy fields mapping
        hookQuality: scriptData.hookQuality,
        pacing: scriptData.pacing,
        tone: scriptData.tone,
        callToAction: scriptData.callToAction,
        strengths: scriptData.strengths,
        retentionIssues: scriptData.retentionIssues,
        improvementSuggestions: scriptData.improvementSuggestions,

        // New fields mapping
        summary: scriptData.summary,
        engagementScore: scriptData.engagementScore,
        audienceTargeting: scriptData.audienceTargeting,
        hookAnalysis: scriptData.hookAnalysis,
        structureBreakdown: scriptData.structureBreakdown,
        ctaAnalysis: scriptData.ctaAnalysis,
        toneAnalysis: scriptData.toneAnalysis,
      });

      return SerializeHttpResponse(
        { id: savedScript._id },
        HttpStatus.CREATED,
        SCRIPT_ANALYZER_SUCCESS.SCRIPT_SAVED,
      );
    } catch (error) {
      return SerializeHttpError(
        null,
        HttpStatus.INTERNAL_SERVER_ERROR,
        error.message,
      );
    }
  }

  async getSavedScripts(userId: string, page: number = 1, limit: number = 10) {
    try {
      const skip = (page - 1) * limit;

      const [scripts, totalItems] = await Promise.all([
        this.savedScriptModel
          .find({ userId, type: 'analyzed' })
          .sort({ createdAt: -1 })
          .skip(skip)
          .limit(limit)
          .lean(),
        this.savedScriptModel.countDocuments({ userId, type: 'analyzed' }),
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
        SCRIPT_ANALYZER_SUCCESS.SAVED_SCRIPTS_FETCHED,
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

