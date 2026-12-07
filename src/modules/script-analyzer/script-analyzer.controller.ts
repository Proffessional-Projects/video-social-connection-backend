import {
  Controller,
  Get,
  Post,
  Body,
  Query,
  UseGuards,
  HttpStatus,
} from '@nestjs/common';
import { ApiTags, ApiOperation, ApiBearerAuth, ApiQuery } from '@nestjs/swagger';
import { ScriptAnalyzerService } from './script-analyzer.service';
import { AnalyzeScriptDto, SaveScriptDto } from './dto/analyze-script.dto';
import { JwtAuthGuard } from 'src/guards/jwt-auth.guard';
import { GetUser } from 'src/decorator/user.decorator';
import { SerializeHttpError } from 'src/utils/serializer';
import { FeatureLimitsService } from '../stripe/subscription/services/feature-limits.service';

@Controller('script-analyzer')
@ApiTags('Script Analyzer')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
export class ScriptAnalyzerController {
  constructor(
    private readonly scriptAnalyzerService: ScriptAnalyzerService,
    private readonly featureLimitsService: FeatureLimitsService,
  ) { }

  @Post('analyze')
  @ApiOperation({ summary: 'Analyze a video script' })
  async analyzeScript(
    @GetUser('id') userId: string,
    @Body() analyzeScriptDto: AnalyzeScriptDto,
  ) {
    try {
      // Track script analyzer usage and check if user has remaining quota
      const usageResult = await this.featureLimitsService.trackScriptAnalyzerUsage(userId);
      if (!usageResult.success) {
        const isFreeUser = usageResult.limit === 0;
        return SerializeHttpError(
          isFreeUser ? { feature: 'scriptAnalyzerPerMonth' } : {
            feature: 'scriptAnalyzerPerMonth',
            currentUsage: usageResult.newUsage,
            limit: usageResult.limit,
            remaining: usageResult.remaining,
          },
          HttpStatus.FORBIDDEN,
          isFreeUser
            ? 'Script Analyzer is not available for free users. Upgrade to Basic to unlock this feature.'
            : `Monthly script analyzer limit reached (${usageResult.newUsage}/${usageResult.limit}). ${usageResult.dailyLimit && (usageResult.dailyUsage ?? 0) >= usageResult.dailyLimit ? 'Daily limit reached, try again tomorrow.' : 'Try again next month.'}`,
        );
      }

      return await this.scriptAnalyzerService.analyzeScript(
        analyzeScriptDto.script,
        userId,
        analyzeScriptDto.saveToLibrary,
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
  @ApiOperation({ summary: 'Save an analyzed script' })
  async saveScript(
    @GetUser('id') userId: string,
    @Body() saveScriptDto: SaveScriptDto,
  ) {
    try {
      return await this.scriptAnalyzerService.saveScript(userId, saveScriptDto);
    } catch (error) {
      return SerializeHttpError(
        null,
        HttpStatus.INTERNAL_SERVER_ERROR,
        error.message,
      );
    }
  }

  @Get('saved')
  @ApiOperation({ summary: 'Get user saved scripts' })
  @ApiQuery({ name: 'page', required: false, type: Number, description: 'Page number (default: 1)' })
  @ApiQuery({ name: 'limit', required: false, type: Number, description: 'Items per page (default: 10)' })
  async getSavedScripts(
    @GetUser('id') userId: string,
    @Query('page') page?: string,
    @Query('limit') limit?: string,
  ) {
    try {
      const pageNum = page ? parseInt(page, 10) : 1;
      const limitNum = limit ? parseInt(limit, 10) : 10;
      return await this.scriptAnalyzerService.getSavedScripts(userId, pageNum, limitNum);
    } catch (error) {
      return SerializeHttpError(
        null,
        HttpStatus.INTERNAL_SERVER_ERROR,
        error.message,
      );
    }
  }
}

