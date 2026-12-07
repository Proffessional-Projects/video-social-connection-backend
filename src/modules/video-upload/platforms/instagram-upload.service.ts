import { Injectable, HttpStatus, Logger } from '@nestjs/common';
import axios from 'axios';
import { SerializeHttpError } from 'src/utils/serializer';
import { VIDEO_UPLOAD_ERRORS } from 'src/constants/api-response/video-upload.response';

@Injectable()
export class InstagramUploadService {
  private readonly logger = new Logger(InstagramUploadService.name, {
    timestamp: true,
  });

  async uploadVideo(
    videoUrl: string,
    caption: string,
    hashtags: string,
    accessToken: string,
    userId: string,
  ) {
    try {
      this.logger.log(`📸 Starting Instagram upload for user: ${userId}`);
      this.logger.log(`📹 Video URL: ${videoUrl}`);
      this.logger.log(`📝 Caption: ${caption} ${hashtags}`);

      // Step 1: Create container
      this.logger.log('Step 1: Creating media container...');
      const containerResponse = await axios.post(
        `https://graph.instagram.com/v18.0/${userId}/media`,
        {
          video_url: videoUrl,
          caption: `${caption} ${hashtags}`,
          media_type: 'REELS',
        },
        {
          params: {
            access_token: accessToken,
          },
        },
      );

      const containerId = containerResponse.data.id;
      this.logger.log(`✅ Container created: ${containerId}`);

      // Step 2: Wait for processing (poll status)
      this.logger.log('Step 2: Waiting for video processing...');
      let status = 'IN_PROGRESS';
      let attempts = 0;
      const maxAttempts = 30;

      while (status === 'IN_PROGRESS' && attempts < maxAttempts) {
        await this.delay(2000); // Wait 2 seconds

        const statusResponse = await axios.get(
          `https://graph.instagram.com/v18.0/${containerId}`,
          {
            params: {
              fields: 'status_code',
              access_token: accessToken,
            },
          },
        );

        status = statusResponse.data.status_code;
        attempts++;
        this.logger.log(
          `  Polling attempt ${attempts}/${maxAttempts}: status = ${status}`,
        );
      }

      if (status !== 'FINISHED') {
        this.logger.error(
          `❌ Video processing failed with status: ${status} after ${attempts} attempts`,
        );
        return SerializeHttpError(
          { error: `Video processing failed with status: ${status}` },
          HttpStatus.BAD_REQUEST,
          VIDEO_UPLOAD_ERRORS.PLATFORM_UPLOAD_FAILED,
        );
      }

      // Step 3: Publish the container
      this.logger.log('Step 3: Publishing media...');
      const publishResponse = await axios.post(
        `https://graph.instagram.com/v18.0/${userId}/media_publish`,
        {
          creation_id: containerId,
        },
        {
          params: {
            access_token: accessToken,
          },
        },
      );

      const mediaId = publishResponse.data.id;
      this.logger.log(`✅ Instagram upload successful! Media ID: ${mediaId}`);

      return {
        postId: mediaId,
        url: `https://www.instagram.com/p/${mediaId}/`,
        status: 'success',
      };
    } catch (error) {
      this.logger.error('❌ Instagram upload error:');
      this.logger.error(error.response?.data || error.message);

      // Provide detailed error information
      const errorData = error.response?.data;
      if (errorData?.error) {
        this.logger.error('Error details:', JSON.stringify(errorData, null, 2));

        // Check for common Instagram API errors
        if (errorData.error.code === 190) {
          this.logger.error(`
╔════════════════════════════════════════════════════════════════════╗
║ Instagram API Error: Invalid Access Token (Code 190)              ║
╠════════════════════════════════════════════════════════════════════╣
║ The access token is expired or invalid.                           ║
║                                                                    ║
║ Solution:                                                          ║
║ 1. Disconnect and reconnect Instagram                            ║
║ 2. Ensure you have the required permissions/scopes               ║
╚════════════════════════════════════════════════════════════════════╝
          `);
        } else if (errorData.error.code === 100) {
          this.logger.error(`
╔════════════════════════════════════════════════════════════════════╗
║ Instagram API Error: Invalid Parameter (Code 100)                 ║
╠════════════════════════════════════════════════════════════════════╣
║ One of the parameters is invalid.                                 ║
║ Common issues:                                                     ║
║ - Video URL is not publicly accessible                           ║
║ - Video format/duration not supported (must be <60s for Reels)   ║
║ - Wrong user ID                                                   ║
╚════════════════════════════════════════════════════════════════════╝
          `);
        } else if (errorData.error.code === 10) {
          this.logger.error(`
╔════════════════════════════════════════════════════════════════════╗
║ Instagram API Error: Permission Denied (Code 10)                  ║
╠════════════════════════════════════════════════════════════════════╣
║ Missing required permissions.                                      ║
║                                                                    ║
║ Required scopes:                                                   ║
║ - instagram_business_basic                                        ║
║ - instagram_business_content_publish                             ║
║ - instagram_business_manage_messages                             ║
╚════════════════════════════════════════════════════════════════════╝
          `);
        }
      }

      return SerializeHttpError(
        { error: errorData || error.message },
        HttpStatus.BAD_REQUEST,
        VIDEO_UPLOAD_ERRORS.PLATFORM_UPLOAD_FAILED,
      );
    }
  }

  private delay(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }
}

