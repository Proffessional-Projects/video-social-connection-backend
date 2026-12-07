import { Injectable, HttpStatus, Logger } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { UploadedPost } from './uploaded-post.schema';
import { SocialOAuthService } from '../social-oauth/social-oauth.service';
import { MediaService } from '../media/media.service';
import { TikTokUploadService } from './platforms/tiktok-upload.service';
import { InstagramUploadService } from './platforms/instagram-upload.service';
import { YouTubeUploadService } from './platforms/youtube-upload.service';
import {
  SerializeHttpResponse,
  SerializeHttpError,
} from 'src/utils/serializer';
import {
  VIDEO_UPLOAD_SUCCESS,
  VIDEO_UPLOAD_ERRORS,
} from 'src/constants/api-response/video-upload.response';

@Injectable()
export class VideoUploadService {
  private readonly logger = new Logger(VideoUploadService.name, {
    timestamp: true,
  });

  constructor(
    @InjectModel(UploadedPost.name)
    private readonly uploadedPostModel: Model<UploadedPost>,
    private readonly socialOAuthService: SocialOAuthService,
    private readonly mediaService: MediaService,
    private readonly tiktokUploadService: TikTokUploadService,
    private readonly instagramUploadService: InstagramUploadService,
    private readonly youtubeUploadService: YouTubeUploadService,
  ) { }

  async getConnectedPlatforms(userId: string) {
    try {
      const connections =
        await this.socialOAuthService.getUserConnections(userId);

      if (connections.status !== HttpStatus.OK) {
        return connections;
      }

      const platforms = ['tiktok', 'instagram', 'youtube'].map((platform) => {
        const connection = connections.data.find(
          (c) => c.platform === platform,
        );
        return {
          platform,
          connected: !!connection,
          username: connection?.platformUsername || null,
        };
      });

      return SerializeHttpResponse(
        platforms,
        HttpStatus.OK,
        VIDEO_UPLOAD_SUCCESS.PLATFORMS_FETCHED,
      );
    } catch (error) {
      return SerializeHttpError(
        null,
        HttpStatus.INTERNAL_SERVER_ERROR,
        error.message,
      );
    }
  }

  async uploadVideo(
    userId: string,
    file: Express.Multer.File,
    caption: string,
    hashtags: string,
    platforms: string[],
  ) {
    try {
      if (platforms.length === 0) {
        return SerializeHttpError(
          null,
          HttpStatus.BAD_REQUEST,
          VIDEO_UPLOAD_ERRORS.NO_PLATFORMS_SELECTED,
        );
      }

      // Upload to S3
      const s3Upload = await this.mediaService.uploadFile(
        `videos/${Date.now()}_${file.originalname}`,
        file,
      );
      if (!s3Upload || !s3Upload.url) {
        return SerializeHttpError(
          null,
          HttpStatus.BAD_REQUEST,
          VIDEO_UPLOAD_ERRORS.UPLOAD_FAILED,
        );
      }

      const videoUrl = s3Upload.url;
      const videoKey = s3Upload.name;

      // Upload to each selected platform
      const platformResults: any = {};

      for (const platform of platforms) {
        try {
          const result = await this.uploadToPlatform(
            userId,
            platform,
            videoUrl,
            videoKey,
            caption,
            hashtags,
          );

          platformResults[platform] = result;
        } catch (error) {
          platformResults[platform] = {
            status: 'failed',
            error: error.message,
          };
        }
      }

      // Save post record
      const post = await this.uploadedPostModel.create({
        userId,
        videoS3Url: videoUrl,
        videoS3Key: videoKey,
        caption,
        hashtags,
        platforms: platformResults,
      });

      return SerializeHttpResponse(
        {
          postId: post._id,
          videoUrl,
          platforms: platformResults,
        },
        HttpStatus.CREATED,
        VIDEO_UPLOAD_SUCCESS.VIDEO_UPLOADED,
      );
    } catch (error) {
      return SerializeHttpError(
        null,
        HttpStatus.INTERNAL_SERVER_ERROR,
        error.message,
      );
    }
  }

  private async uploadToPlatform(
    userId: string,
    platform: string,
    videoUrl: string,
    videoKey: string,
    caption: string,
    hashtags: string,
  ) {
    this.logger.log(`🚀 Starting upload to ${platform} for user ${userId}`);

    // Get connection for platform
    const connections =
      await this.socialOAuthService.getUserConnections(userId);

    if (connections.status !== HttpStatus.OK) {
      this.logger.error(`❌ Failed to get ${platform} connection`);
      return {
        status: 'failed',
        error: 'Failed to get platform connection',
      };
    }

    const connection = connections.data.find((c) => c.platform === platform);

    if (!connection) {
      this.logger.error(`❌ ${platform} not connected for user ${userId}`);
      return {
        status: 'failed',
        error: 'Platform not connected',
      };
    }

    this.logger.log(`✅ Found ${platform} connection: ${connection._id}`);

    // Get decrypted tokens
    const decryptedConnection =
      await this.socialOAuthService.getDecryptedConnection(
        connection._id.toString(),
        userId,
      );

    if (!decryptedConnection) {
      this.logger.error(
        `❌ Failed to decrypt ${platform} connection (token may be expired)`,
      );
      return {
        status: 'failed',
        error: 'Failed to decrypt connection (token may be expired)',
      };
    }

    this.logger.log(`✅ Decrypted ${platform} connection, proceeding with upload...`);

    // Upload based on platform
    switch (platform) {
      case 'tiktok': {
        const result = await this.tiktokUploadService.uploadVideo(
          videoUrl,
          caption,
          hashtags,
          decryptedConnection.accessToken,
          videoKey,
        );
        this.logger.log(`TikTok upload result: ${JSON.stringify(result)}`);
        return result;
      }

      case 'instagram': {
        // Generate a presigned URL for Instagram as it needs public access to fetch the video
        this.logger.log(
          `📋 Generating presigned URL for Instagram (videoKey: ${videoKey})`,
        );
        const presigned =
          await this.mediaService.generateGetPresignedUrl(videoKey);
        this.logger.log(`✅ Presigned URL generated: ${presigned.url.substring(0, 80)}...`);

        const result: any = await this.instagramUploadService.uploadVideo(
          presigned.url,
          caption,
          hashtags,
          decryptedConnection.accessToken,
          decryptedConnection.platformUserId,
        );

        // Check if result is an error response from SerializeHttpError
        // SerializeHttpError returns an object with 'status' (HTTP status code number)
        if (typeof result.status === 'number' && result.status !== HttpStatus.OK) {
          this.logger.error(
            `❌ Instagram upload failed: ${result.message || 'Unknown error'}`,
          );
          return {
            status: 'failed',
            error: result.message || 'Failed to upload video to Instagram',
            details: result.data || null,
          };
        }

        this.logger.log(`✅ Instagram upload successful: ${JSON.stringify(result)}`);
        return result;
      }

      case 'youtube': {
        const result = await this.youtubeUploadService.uploadVideo(
          videoUrl,
          caption,
          `${caption} ${hashtags}`,
          decryptedConnection.accessToken,
          videoKey,
        );
        this.logger.log(`YouTube upload result: ${JSON.stringify(result)}`);
        return result;
      }

      default:
        this.logger.error(`❌ Invalid platform: ${platform}`);
        return {
          status: 'failed',
          error: 'Invalid platform',
        };
    }
  }

  async getRecentPosts(userId: string, page: number = 1, limit: number = 10) {
    try {
      const skip = (page - 1) * limit;

      const [posts, totalItems] = await Promise.all([
        this.uploadedPostModel
          .find({ userId })
          .sort({ createdAt: -1 })
          .skip(skip)
          .limit(limit)
          .lean(),
        this.uploadedPostModel.countDocuments({ userId }),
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
        { data: posts, pagination },
        HttpStatus.OK,
        VIDEO_UPLOAD_SUCCESS.RECENT_POSTS_FETCHED,
      );
    } catch (error) {
      return SerializeHttpError(
        null,
        HttpStatus.INTERNAL_SERVER_ERROR,
        error.message,
      );
    }
  }

  async deletePost(userId: string, postId: string) {
    try {
      const result = await this.uploadedPostModel.deleteOne({
        _id: postId,
        userId,
      });

      if (result.deletedCount === 0) {
        return SerializeHttpError(
          null,
          HttpStatus.NOT_FOUND,
          VIDEO_UPLOAD_ERRORS.POST_NOT_FOUND,
        );
      }

      return SerializeHttpResponse(
        null,
        HttpStatus.OK,
        VIDEO_UPLOAD_SUCCESS.POST_DELETED,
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
