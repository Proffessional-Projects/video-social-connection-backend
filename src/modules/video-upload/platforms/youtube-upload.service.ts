import { Injectable, HttpStatus, Logger } from '@nestjs/common';
import axios from 'axios';
import { SerializeHttpError } from 'src/utils/serializer';
import { VIDEO_UPLOAD_ERRORS } from 'src/constants/api-response/video-upload.response';
import { MediaService } from '../../media/media.service';

@Injectable()
export class YouTubeUploadService {
  private readonly logger = new Logger(YouTubeUploadService.name);

  constructor(private readonly mediaService: MediaService) { }

  async uploadVideo(
    videoUrl: string,
    title: string,
    description: string,
    accessToken: string,
    videoKey?: string,
  ) {
    try {
      this.logger.log(`Starting YouTube upload for video: ${title}`);
      this.logger.debug(`Video URL: ${videoUrl}, Video Key: ${videoKey || 'none'}`);

      // Download video from S3
      let videoBuffer: Buffer;
      if (videoKey) {
        this.logger.log(`Fetching video from S3 with key: ${videoKey}`);
        videoBuffer = await this.mediaService.getFileBuffer(videoKey);
      } else {
        this.logger.log(`Downloading video from URL: ${videoUrl}`);
        const videoResponse = await axios.get(videoUrl, {
          responseType: 'arraybuffer',
          timeout: 60000, // 60 second timeout
        });
        videoBuffer = videoResponse.data;
      }

      this.logger.log(`Video buffer loaded, size: ${videoBuffer.length} bytes`);

      // Step 1: Initialize upload
      this.logger.log('Step 1: Initializing YouTube upload session');
      const initResponse = await axios.post(
        'https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status',
        {
          snippet: {
            title,
            description,
            tags: description.match(/#\w+/g) || [],
            categoryId: '22', // People & Blogs
          },
          status: {
            privacyStatus: 'public',
            madeForKids: false,
            selfDeclaredMadeForKids: false,
          },
        },
        {
          headers: {
            Authorization: `Bearer ${accessToken}`,
            'Content-Type': 'application/json',
            'X-Upload-Content-Type': 'video/*',
            'X-Upload-Content-Length': videoBuffer.length,
          },
          timeout: 30000, // 30 second timeout
        },
      );

      const uploadUrl = initResponse.headers['location'];
      this.logger.log(`Upload session initialized, resumable URL obtained`);

      // Step 2: Upload video
      this.logger.log('Step 2: Uploading video to YouTube');
      const uploadResponse = await axios.put(uploadUrl, videoBuffer, {
        headers: {
          'Content-Type': 'video/mp4',
        },
        timeout: 300000, // 5 minute timeout for large videos
        maxBodyLength: Infinity,
        maxContentLength: Infinity,
      });

      const videoId = uploadResponse.data.id;
      this.logger.log(`YouTube upload successful! Video ID: ${videoId}`);

      return {
        postId: videoId,
        url: `https://www.youtube.com/watch?v=${videoId}`,
        status: 'success',
      };
    } catch (error) {
      // Log detailed error information
      this.logger.error('YouTube upload failed:', error.message);

      if (error.response) {
        // The request was made and the server responded with a status code
        // that falls out of the range of 2xx
        this.logger.error('Error response status:', error.response.status);
        this.logger.error('Error response data:', JSON.stringify(error.response.data));
        this.logger.error('Error response headers:', JSON.stringify(error.response.headers));
      } else if (error.request) {
        // The request was made but no response was received
        this.logger.error('No response received from YouTube API');
        this.logger.error('Request details:', error.request);
      } else {
        // Something happened in setting up the request that triggered an Error
        this.logger.error('Error setting up request:', error.message);
      }

      // Return detailed error information
      const errorDetails = error.response?.data || {
        message: error.message,
        code: error.code,
      };

      // Check for specific YouTube errors
      let userFriendlyMessage: string = VIDEO_UPLOAD_ERRORS.PLATFORM_UPLOAD_FAILED;
      const errorReason = error.response?.data?.error?.errors?.[0]?.reason;

      if (errorReason === 'youtubeSignupRequired') {
        userFriendlyMessage = 'YouTube channel required. Please create a YouTube channel at youtube.com before uploading videos.';
      } else if (error.response?.status === 401) {
        userFriendlyMessage = 'YouTube authentication expired. Please reconnect your YouTube account.';
      } else if (error.response?.status === 403) {
        userFriendlyMessage = 'Insufficient YouTube permissions. Please grant upload permissions when reconnecting.';
      } else if (error.response?.status === 400) {
        userFriendlyMessage = 'Invalid video format or metadata. Please check your video file.';
      }

      return SerializeHttpError(
        {
          error: errorDetails,
          message: userFriendlyMessage,
          hint: 'Check server logs for detailed error information',
        },
        HttpStatus.BAD_REQUEST,
        userFriendlyMessage,
      );
    }
  }
}

