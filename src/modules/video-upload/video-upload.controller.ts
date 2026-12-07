import {
  Controller,
  Get,
  Post,
  Delete,
  Param,
  Body,
  Query,
  UseGuards,
  UseInterceptors,
  UploadedFile,
  HttpStatus,
} from '@nestjs/common';
import {
  ApiTags,
  ApiOperation,
  ApiBearerAuth,
  ApiConsumes,
  ApiBody,
  ApiQuery,
} from '@nestjs/swagger';
import { FileInterceptor } from '@nestjs/platform-express';
import { VideoUploadService } from './video-upload.service';
import { UploadVideoDto } from './dto/upload-video.dto';
import { JwtAuthGuard } from 'src/guards/jwt-auth.guard';
import { GetUser } from 'src/decorator/user.decorator';
import { SerializeHttpError } from 'src/utils/serializer';
import { FeatureLimitsService } from '../stripe/subscription/services/feature-limits.service';

@Controller('video-upload')
@ApiTags('Video Upload')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
export class VideoUploadController {
  constructor(
    private readonly videoUploadService: VideoUploadService,
    private readonly featureLimitsService: FeatureLimitsService,
  ) {}

  @Get('platforms')
  @ApiOperation({ summary: 'Get connected/disconnected platforms' })
  async getConnectedPlatforms(@GetUser('id') userId: string) {
    try {
      return await this.videoUploadService.getConnectedPlatforms(userId);
    } catch (error) {
      return SerializeHttpError(
        null,
        HttpStatus.INTERNAL_SERVER_ERROR,
        error.message,
      );
    }
  }

  @Post('upload')
  @ApiOperation({ summary: 'Upload video to selected platforms' })
  @ApiConsumes('multipart/form-data')
  @ApiBody({
    schema: {
      type: 'object',
      properties: {
        video: {
          type: 'string',
          format: 'binary',
        },
        caption: {
          type: 'string',
        },
        hashtags: {
          type: 'string',
        },
        platforms: {
          type: 'array',
          items: {
            type: 'string',
          },
        },
      },
    },
  })
  @UseInterceptors(FileInterceptor('video'))
  async uploadVideo(
    @GetUser('id') userId: string,
    @UploadedFile() file: Express.Multer.File,
    @Body() uploadVideoDto: UploadVideoDto,
  ) {
    try {
      // Check if user can use manual posting
      const featureCheck = await this.featureLimitsService.canUseManualPosting(userId);
      if (!featureCheck.allowed) {
        return SerializeHttpError(
          {
            feature: 'manualPosting',
            upgradeRequired: featureCheck.upgradeRequired,
          },
          HttpStatus.FORBIDDEN,
          'Manual Posting is not available for free users. Upgrade to Basic to unlock this feature.',
        );
      }

      return await this.videoUploadService.uploadVideo(
        userId,
        file,
        uploadVideoDto.caption,
        uploadVideoDto.hashtags,
        uploadVideoDto.platforms,
      );
    } catch (error) {
      return SerializeHttpError(
        null,
        HttpStatus.INTERNAL_SERVER_ERROR,
        error.message,
      );
    }
  }

  @Get('recent-posts')
  @ApiOperation({ summary: 'Get user uploaded posts' })
  @ApiQuery({ name: 'page', required: false, type: Number, description: 'Page number (default: 1)' })
  @ApiQuery({ name: 'limit', required: false, type: Number, description: 'Items per page (default: 10)' })
  async getRecentPosts(
    @GetUser('id') userId: string,
    @Query('page') page?: string,
    @Query('limit') limit?: string,
  ) {
    try {
      const pageNum = page ? parseInt(page, 10) : 1;
      const limitNum = limit ? parseInt(limit, 10) : 10;
      return await this.videoUploadService.getRecentPosts(userId, pageNum, limitNum);
    } catch (error) {
      return SerializeHttpError(
        null,
        HttpStatus.INTERNAL_SERVER_ERROR,
        error.message,
      );
    }
  }

  @Delete('posts/:postId')
  @ApiOperation({ summary: 'Delete post reference' })
  async deletePost(
    @GetUser('id') userId: string,
    @Param('postId') postId: string,
  ) {
    try {
      return await this.videoUploadService.deletePost(userId, postId);
    } catch (error) {
      return SerializeHttpError(
        null,
        HttpStatus.INTERNAL_SERVER_ERROR,
        error.message,
      );
    }
  }
}

