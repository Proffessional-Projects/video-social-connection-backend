import { Injectable } from '@nestjs/common';
import axios from 'axios';
import { VIDEO_UPLOAD_ERRORS } from 'src/constants/api-response/video-upload.response';
import { MediaService } from '../../media/media.service';

@Injectable()
export class TikTokUploadService {
  constructor(private readonly mediaService: MediaService) {}

  async uploadVideo(
    videoUrl: string,
    caption: string,
    hashtags: string,
    accessToken: string,
    videoKey?: string,
  ) {
    try {
      if (!videoKey) {
        return {
          status: 'failed',
          error: 'Video key is required for TikTok upload',
        };
      }

      // Step 1: Get video buffer from S3
      const videoBuffer = await this.mediaService.getFileBuffer(videoKey);
      const videoSize = videoBuffer.length;

      // Step 2: Initialize draft video upload using FILE_UPLOAD
      // Uses inbox/video/init for sandbox mode (video.upload scope)
      const initResponse = await axios.post(
        'https://open.tiktokapis.com/v2/post/publish/inbox/video/init/',
        {
          source_info: {
            source: 'FILE_UPLOAD',
            video_size: videoSize,
            chunk_size: videoSize, // Single chunk upload
            total_chunk_count: 1,
          },
        },
        {
          headers: {
            Authorization: `Bearer ${accessToken}`,
            'Content-Type': 'application/json',
          },
        },
      );

      const { publish_id, upload_url } = initResponse.data.data;

      if (!upload_url) {
        return {
          status: 'failed',
          error: 'TikTok did not return an upload URL',
          errorDetails: initResponse.data,
        };
      }

      // Step 3: Upload video bytes directly to TikTok's upload URL
      await axios.put(
        upload_url,
        videoBuffer,
        {
          headers: {
            'Content-Type': 'video/mp4',
            'Content-Length': videoSize.toString(),
            'Content-Range': `bytes 0-${videoSize - 1}/${videoSize}`,
          },
          maxBodyLength: Infinity,
          maxContentLength: Infinity,
        },
      );

      // Step 4: Check publish status
      const publishResponse = await axios.post(
        'https://open.tiktokapis.com/v2/post/publish/status/fetch/',
        {
          publish_id,
        },
        {
          headers: {
            Authorization: `Bearer ${accessToken}`,
            'Content-Type': 'application/json',
          },
        },
      );

      const status = publishResponse.data.data?.status;

      return {
        postId: publish_id,
        url: publishResponse.data.data?.share_url || '',
        status: 'success',
        publishStatus: status, // PROCESSING_UPLOAD, PUBLISH_COMPLETE, or FAILED
        note: 'Video sent to TikTok drafts/inbox. User can review and publish from the TikTok app.',
      };
    } catch (error) {
      const errorData = error.response?.data;

      return {
        status: 'failed',
        error: errorData?.error?.message || error.message || VIDEO_UPLOAD_ERRORS.PLATFORM_UPLOAD_FAILED,
        errorDetails: errorData,
      };
    }
  }
}
