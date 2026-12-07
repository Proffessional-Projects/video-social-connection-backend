/* eslint-disable prettier/prettier */
import {
  Controller,
  Get,
  Post,
  Delete,
  Param,
  Query,
  UseGuards,
  HttpStatus,
  Patch,
  Body,
  Res,
  StreamableFile,
  Header,
} from '@nestjs/common';
import {
  ApiTags,
  ApiOperation,
  ApiBearerAuth,
  ApiQuery,
  ApiBody,
  ApiResponse,
} from '@nestjs/swagger';
import { Response } from 'express';
import { ViralContentService } from './viral-content.service';
import { ContentFiltersDto } from './dto/content-filters.dto';
import { ToggleSaveVideoDto } from './dto/toggle-save-video.dto';
import { CustomViralSearchDto } from './dto/custom-viral-search.dto';
import { SemanticSearchDto } from './dto/semantic-search.dto';
import { JwtAuthGuard } from 'src/guards/jwt-auth.guard';
import { GetUser } from 'src/decorator/user.decorator';
import { SerializeHttpError, SerializeHttpResponse } from 'src/utils/serializer';
import { BackgroundJobsService } from '../background-jobs/background-jobs.service';
import axios from 'axios';
@Controller('viral-content')
@ApiTags('Viral Content')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
export class ViralContentController {
  constructor(
    private readonly viralContentService: ViralContentService,
    private readonly backgroundJobsService: BackgroundJobsService,
  ) {}

  @Patch('save/:videoId')
  @ApiOperation({ summary: 'Toggle save status of a video' })
  async toggleSaveVideo(
    @GetUser('id') userId: string,
    @Param('videoId') videoId: string,
    @Body() body: ToggleSaveVideoDto,
  ) {
    try {
      return await this.viralContentService.toggleSaveVideo(
        userId,
        videoId,
        body.isSaved,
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
  @ApiOperation({ summary: 'Get recent saved videos' })
  @ApiQuery({ name: 'page', required: false, type: Number })
  @ApiQuery({ name: 'limit', required: false, type: Number })
  async getSavedVideos(
    @GetUser('id') userId: string,
    @Query('page') page?: string,
    @Query('limit') limit?: string,
  ) {
    try {
      return await this.viralContentService.getSavedVideos(
        userId,
        page ? parseInt(page, 10) : 1,
        limit ? parseInt(limit, 10) : 20,
      );
    } catch (error) {
      return SerializeHttpError(
        null,
        HttpStatus.INTERNAL_SERVER_ERROR,
        error.message,
      );
    }
  }

  @Delete('saved/:videoId')
  @ApiOperation({ summary: 'Remove a saved video' })
  async removeSavedVideo(
    @GetUser('id') userId: string,
    @Param('videoId') videoId: string,
  ) {
    try {
      return await this.viralContentService.removeSavedVideo(userId, videoId);
    } catch (error) {
      return SerializeHttpError(
        null,
        HttpStatus.INTERNAL_SERVER_ERROR,
        error.message,
      );
    }
  }

  @Post('fetch-youtube')
  @ApiOperation({
    summary: 'Fetch YouTube trending shorts and save to V4',
    description: 'Fetches globally trending YouTube Shorts and stores them in V4 with all niches attached.',
  })
  async fetchAndSaveYouTubeContent() {
    try {
      return await this.viralContentService.fetchAndSaveYouTubeContent();
    } catch (error) {
      return SerializeHttpError(null, HttpStatus.INTERNAL_SERVER_ERROR, error.message);
    }
  }

  @Post('fetch-and-save')
  @ApiOperation({
    summary: 'Fetch viral content from actors and save to database',
    description:
      'Fetches viral content from Instagram and YouTube. If no niches provided, automatically fetches for ALL niches in the system (from all users). Saves to database globally (shared for all users).',
  })
  async fetchAndSaveViralContent() {
    try {

      // eslint-disable-next-line prettier/prettier, @typescript-eslint/no-unsafe-argument
      return await this.viralContentService.fetchAndSaveViralContent();
    } catch (error) {
      return SerializeHttpError(
        null,
        HttpStatus.INTERNAL_SERVER_ERROR,
        error.message,
      );
    }
  }

  @Get('by-niches')
  @ApiOperation({
    summary: 'Get viral content from database by user niches',
    description:
      'Retrieves saved viral content filtered by niches. Uses user profile niches if not provided.',
  })
  @ApiQuery({
    name: 'platform',
    required: false,
    enum: ['all', 'tiktok', 'instagram', 'youtube'],
  })
  @ApiQuery({ name: 'search', required: false })
  @ApiQuery({ name: 'duration', required: false })
  @ApiQuery({ name: 'minViews', required: false, description: 'Minimum views (e.g. 100K, 1M)' })
  @ApiQuery({ name: 'maxViews', required: false, description: 'Maximum views (e.g. 5M, 10M)' })
  @ApiQuery({
    name: 'niches',
    required: false,
    type: [String],
    description:
      'Comma-separated list of niches (optional, uses user profile niches if not provided)',
  })
  @ApiQuery({
    name: 'page',
    required: false,
    type: Number,
    description: 'Page number for pagination (starts from 1)',
    example: 1,
  })
  @ApiQuery({
    name: 'limit',
    required: false,
    type: Number,
    description: 'Number of items per page (default 10, max 100)',
    example: 10,
  })
  async getViralContentByNiches(
    @GetUser('id') userId: string,
    @Query() filters: ContentFiltersDto,
  ) {
    try {
      return await this.viralContentService.getViralContentByNiches(
        userId,
        filters,
      );
    } catch (error) {
      return SerializeHttpError(
        null,
        HttpStatus.INTERNAL_SERVER_ERROR,
        error.message,
      );
    }
  }

  @Post('search')
  @ApiOperation({
    summary: 'Search viral content by custom keyword (on-demand)',
    description:
      'Search for viral content using any keyword/topic (e.g., "Family Guy", "Taylor Swift"). ' +
      'Results are cached for faster subsequent searches. Rate limited based on subscription tier.',
  })
  async searchCustomViralContent(
    @GetUser('id') userId: string,
    @Body() searchDto: CustomViralSearchDto,
  ) {
    try {
      return await this.viralContentService.searchCustomViralContent(
        userId,
        searchDto,
      );
    } catch (error) {
      return SerializeHttpError(
        null,
        HttpStatus.INTERNAL_SERVER_ERROR,
        error.message,
      );
    }
  }

  @Get('search/rate-limit')
  @ApiOperation({
    summary: 'Get custom search rate limit status',
    description:
      'Returns the current rate limit status for custom viral content searches.',
  })
  async getCustomSearchRateLimit(@GetUser('id') userId: string) {
    try {
      return await this.viralContentService.getCustomSearchLimitStatus(userId);
    } catch (error) {
      return SerializeHttpError(
        null,
        HttpStatus.INTERNAL_SERVER_ERROR,
        error.message,
      );
    }
  }

  @Post('import-social-content')
  @ApiOperation({
    summary: 'Import social content data from JSON files',
    description:
      'Imports data from youtube-scraper.json, instagram-scraper.json, and tiktok-scraper.json files into the viral content storage.',
  })
  async importSocialContentData() {
    try {
      return await this.viralContentService.importAllSocialContentData();
    } catch (error) {
      return SerializeHttpError(
        null,
        HttpStatus.INTERNAL_SERVER_ERROR,
        error.message,
      );
    }
  }
  @Get('download-video')
  @ApiOperation({
    summary: 'Download video from YouTube, Instagram, or TikTok',
    description: 'Streams the video file to the client for download. Supports YouTube Shorts, Instagram Reels, and TikTok videos. Also supports direct CDN URLs.',
  })
  @ApiQuery({ name: 'url', required: true, description: 'The URL of the video to download' })
  @ApiQuery({ name: 'direct', required: false, description: 'Use direct streaming (bypasses URL extraction, slower but more reliable for TikTok)', type: Boolean })
  async downloadVideo(
    @Query('url') url: string,
    @Query('direct') directStream: string,
    @Res({ passthrough: false }) res: Response,
  ) {
    const useDirectStream = directStream === 'true';

    try {
      // Check if this is already a direct CDN video URL (not a post URL)
      // These URLs don't need yt-dlp - we can just proxy them directly
      const isDirectCdnUrl =
        url.includes('cdninstagram.com') ||
        url.includes('fbcdn.net') ||
        url.includes('akamaized.net') ||
        url.includes('tiktokcdn.com') ||
        url.includes('tiktokcdn-us.com') ||
        url.includes('musical.ly') ||
        url.includes('googlevideo.com') ||
        url.includes('ytimg.com') ||
        (url.includes('.mp4') && !url.includes('instagram.com/reel') && !url.includes('instagram.com/p/'));

      if (isDirectCdnUrl) {
        console.log('Detected direct CDN URL, proxying directly...');
        return await this.proxyDirectVideoUrl(url, res);
      }

      // Normalize URL for better yt-dlp compatibility
      let normalizedUrl = url;

      // YouTube Shorts: Convert shorts URL to regular watch URL for better yt-dlp compatibility
      // Some yt-dlp versions handle /watch?v= better than /shorts/
      if (url.includes('youtube.com/shorts/')) {
        const videoId = url.split('youtube.com/shorts/')[1]?.split('?')[0]?.split('/')[0];
        if (videoId) {
          normalizedUrl = `https://www.youtube.com/watch?v=${videoId}`;
          console.log(`Normalized YouTube Shorts URL: ${url} -> ${normalizedUrl}`);
        }
      }

      // Determine platform from post URL
      let platform = '';
      if (url.includes('youtube.com') || url.includes('youtu.be')) {
        platform = 'youtube';
      } else if (url.includes('instagram.com')) {
        platform = 'instagram';
      } else if (url.includes('tiktok.com')) {
        platform = 'tiktok';
      } else {
        throw new Error('Unsupported platform or invalid URL');
      }

      // Generate filename
      const timestamp = Date.now();
      const filename = `${platform}_video_${timestamp}.mp4`;

      // Use direct streaming for all platforms - URL extraction method has issues with
      // expired/authenticated URLs from YouTube and Instagram CDNs
      if (useDirectStream || platform === 'tiktok' || platform === 'youtube' || platform === 'instagram') {
        console.log(`Using direct streaming for ${platform} video: ${normalizedUrl}`);

        let videoStream;
        try {
          videoStream = await this.viralContentService.streamVideoDirectly(normalizedUrl, platform);
        } catch (streamCreateError) {
          // Return detailed error if stream creation fails
          return res.status(500).json({
            status: 500,
            data: null,
            message: `Failed to create video stream: ${streamCreateError.message}`,
            debug: {
              platform,
              originalUrl: url.substring(0, 100),
              normalizedUrl: normalizedUrl.substring(0, 100),
              error: streamCreateError.message,
              stack: streamCreateError.stack?.split('\n').slice(0, 5),
            },
          });
        }

        // Flag to track if we've validated and started sending
        let headersSent = false;
        let firstChunkReceived = false;

        // Handle stream errors BEFORE any data is sent
        videoStream.on('error', (error) => {
          console.error('Stream error:', error);
          if (!res.headersSent) {
            // Get captured stderr from the stream
            const stderr = (videoStream as any).ytdlpStderr || '';
            const exitCode = (videoStream as any).ytdlpExitCode;

            res.status(500).json({
              status: 500,
              data: null,
              message: `Stream error: ${error.message}`,
              debug: {
                platform,
                normalizedUrl: normalizedUrl.substring(0, 100),
                errorType: 'stream_error',
                errorMessage: error.message,
                ytdlpExitCode: exitCode,
                ytdlpStderr: stderr.substring(0, 1000),
              },
            });
          }
        });

        // Validate first chunk before sending headers
        // This prevents sending non-video data (like error text or URLs) with video content-type
        videoStream.once('data', (firstChunk: Buffer) => {
          firstChunkReceived = true;

          // Debug info about the first chunk
          const chunkInfo = {
            length: firstChunk.length,
            firstBytes: firstChunk.slice(0, 16).toString('hex'),
            isBuffer: Buffer.isBuffer(firstChunk),
          };
          console.log('First chunk info:', chunkInfo);

          // Check if this looks like video data
          // MP4 files typically start with ftyp box or have certain signatures
          const byte4to7 = firstChunk.length > 7 ? firstChunk.slice(4, 8).toString('ascii') : '';
          const isMP4 = ['ftyp', 'free', 'mdat', 'moov', 'wide', 'skip', 'pnot'].includes(byte4to7);
          const isWebM = firstChunk.length > 3 && firstChunk[0] === 0x1A && firstChunk[1] === 0x45 && firstChunk[2] === 0xDF && firstChunk[3] === 0xA3;

          // Check if it looks like text (error message or URL)
          const firstChunkText = firstChunk.slice(0, 100).toString('utf8');
          const looksLikeText = firstChunkText.startsWith('http') ||
                               firstChunkText.startsWith('ERROR') ||
                               firstChunkText.startsWith('{') ||
                               firstChunkText.includes('unavailable');

          const isLikelyVideo = (isMP4 || isWebM || !looksLikeText) && firstChunk.length > 8;

          console.log('Video detection:', { byte4to7, isMP4, isWebM, looksLikeText, isLikelyVideo });

          if (!isLikelyVideo || looksLikeText) {
            // Return detailed debug info
            videoStream.destroy();
            if (!res.headersSent) {
              return res.status(500).json({
                status: 500,
                data: null,
                message: 'Received non-video data from yt-dlp',
                debug: {
                  platform,
                  chunkLength: firstChunk.length,
                  firstBytesHex: firstChunk.slice(0, 20).toString('hex'),
                  byte4to7,
                  firstChunkText: firstChunkText.substring(0, 200),
                  isMP4,
                  isWebM,
                  looksLikeText,
                },
              });
            }
            return;
          }

          // Valid video data - set headers and send first chunk
          console.log('Valid video data detected, starting download...');
          headersSent = true;
          res.setHeader('Content-Type', 'video/mp4');
          res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
          res.setHeader('Cache-Control', 'no-cache');
          res.setHeader('Transfer-Encoding', 'chunked');

          // Write the first chunk we already received
          res.write(firstChunk);

          // Now pipe the rest of the stream
          videoStream.pipe(res, { end: true });
        });

        // Handle case where stream ends without any data
        // Wait a bit for error events to fire before responding
        videoStream.on('end', async () => {
          if (!firstChunkReceived && !res.headersSent) {
            // Delay slightly to allow exit event to fire and capture stderr
            await new Promise(resolve => setTimeout(resolve, 500));

            if (res.headersSent) return;

            // Get captured stderr from the stream
            const stderr = (videoStream as any).ytdlpStderr || '';
            const exitCode = (videoStream as any).ytdlpExitCode;

            // If YouTube failed with bot detection, try cobalt.tools as fallback
            if (platform === 'youtube' && stderr.includes('Sign in to confirm')) {
              console.log('YouTube bot detection triggered, trying cobalt.tools fallback...');
              try {
                const cobaltResult = await this.viralContentService.getVideoUrlViaCobalt(normalizedUrl);
                console.log('Cobalt returned URL, streaming...');

                const cobaltStream = await this.viralContentService.streamFromUrl(cobaltResult.url, platform);

                res.setHeader('Content-Type', 'video/mp4');
                res.setHeader('Content-Disposition', `attachment; filename="${cobaltResult.filename}"`);
                res.setHeader('Cache-Control', 'no-cache');

                cobaltStream.pipe(res);

                cobaltStream.on('error', (err) => {
                  console.error('Cobalt stream error:', err);
                  if (!res.headersSent) {
                    res.status(500).json({
                      status: 500,
                      data: null,
                      message: `Cobalt stream error: ${err.message}`,
                    });
                  }
                });

                return;
              } catch (cobaltError) {
                console.error('Cobalt fallback failed:', cobaltError.message);
                res.status(500).json({
                  status: 500,
                  data: null,
                  message: 'Download failed: Both yt-dlp and cobalt.tools failed',
                  debug: {
                    platform,
                    normalizedUrl: normalizedUrl.substring(0, 100),
                    ytdlpError: 'Bot detection - Sign in required',
                    ytdlpStderr: stderr.substring(0, 500),
                    cobaltError: cobaltError.message,
                    triedCobaltInstances: ['cobalt-api.meowing.de', 'cobalt-backend.canine.tools', 'capi.3kh0.net'],
                    hint: 'YouTube requires authentication. Options: 1) Create cookies.txt file in project root, 2) Set YTDLP_COOKIES_PATH env var, 3) Try a different video URL',
                  },
                });
                return;
              }
            }

            // For non-YouTube or non-bot-detection errors
            // Build platform-specific hint
            let hint = 'yt-dlp produced no output. Common causes: 1) ffmpeg not installed (required for YouTube), 2) yt-dlp needs update, 3) video unavailable';
            if (platform === 'instagram' && (stderr.includes('login required') || stderr.includes('rate-limit'))) {
              hint = 'Instagram requires authentication. To fix: 1) Create cookies.txt file with Instagram session cookies in project root, 2) Or set YTDLP_COOKIES_PATH env var pointing to cookies file. See: https://github.com/yt-dlp/yt-dlp/wiki/FAQ#how-do-i-pass-cookies-to-yt-dlp';
            }

            res.status(500).json({
              status: 500,
              data: null,
              message: 'Download failed: No video data received from yt-dlp',
              debug: {
                platform,
                normalizedUrl: normalizedUrl.substring(0, 100),
                errorType: 'no_data',
                ytdlpExitCode: exitCode,
                ytdlpStderr: stderr.substring(0, 1000),
                hint,
              },
            });
          }
        });

        return;
      }

      // Get the download URL from the service (for YouTube/Instagram or when direct=false)
      // All platforms (YouTube, Instagram, TikTok) use yt-dlp
      const { downloadUrl, platform: detectedPlatform, filename: generatedFilename } = await this.viralContentService.getVideoDownloadLink(normalizedUrl);

      console.log(`Fetching video from: ${downloadUrl.substring(0, 100)}...`);

      // Build platform-specific headers for CDN access
      const headers: any = {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
        'Accept': '*/*',
        'Accept-Encoding': 'identity;q=1, *;q=0',
        'Accept-Language': 'en-US,en;q=0.9',
        'Connection': 'keep-alive',
      };

      // Add platform-specific headers
      if (detectedPlatform === 'tiktok') {
        // TikTok CDN requires referer header
        headers['Referer'] = 'https://www.tiktok.com/';
        headers['Origin'] = 'https://www.tiktok.com';
        headers['Sec-Fetch-Dest'] = 'video';
        headers['Sec-Fetch-Mode'] = 'cors';
        headers['Sec-Fetch-Site'] = 'same-site';
        // Range header for partial content support
        headers['Range'] = 'bytes=0-';
      } else if (detectedPlatform === 'instagram') {
        headers['Referer'] = 'https://www.instagram.com/';
        headers['Origin'] = 'https://www.instagram.com';
      } else if (detectedPlatform === 'youtube') {
        headers['Referer'] = 'https://www.youtube.com/';
        headers['Origin'] = 'https://www.youtube.com';
      }

      // Fetch the video from the download URL and stream to client
      let response;
      try {
        response = await axios.get(downloadUrl, {
          responseType: 'stream',
          timeout: 120000, // 2 minute timeout for larger videos
          maxRedirects: 5,
          headers,
          validateStatus: (status) => status < 400, // Accept redirects
        });
      } catch (fetchError) {
        // If URL-based download fails with 403 (common for TikTok), fallback to direct streaming
        if (fetchError.response?.status === 403 && detectedPlatform === 'tiktok') {
          console.log('URL access forbidden, falling back to direct streaming...');

          const videoStream = await this.viralContentService.streamVideoDirectly(normalizedUrl, detectedPlatform);

          // Set response headers
          res.setHeader('Content-Type', 'video/mp4');
          res.setHeader('Content-Disposition', `attachment; filename="${generatedFilename}"`);
          res.setHeader('Cache-Control', 'no-cache');
          res.setHeader('Transfer-Encoding', 'chunked');

          // Pipe the stream to response
          videoStream.pipe(res);

          videoStream.on('error', (streamError) => {
            console.error('Stream error:', streamError);
            if (!res.headersSent) {
              res.status(500).json({
                status: 500,
                data: null,
                message: `Stream error: ${streamError.message}`,
              });
            }
          });

          return;
        }

        // Re-throw if not a 403 or not TikTok
        throw fetchError;
      }

      console.log('Response status:', response.status);
      console.log('Content-Type:', response.headers['content-type']);
      console.log('Content-Length:', response.headers['content-length']);

      // Set proper headers for file download
      res.setHeader('Content-Type', response.headers['content-type'] || 'video/mp4');
      res.setHeader('Content-Disposition', `attachment; filename="${generatedFilename}"`);
      res.setHeader('Cache-Control', 'no-cache');

      if (response.headers['content-length']) {
        res.setHeader('Content-Length', response.headers['content-length']);
      }

      // Track streaming progress
      let bytesReceived = 0;
      response.data.on('data', (chunk: Buffer) => {
        bytesReceived += chunk.length;
      });

      response.data.on('end', () => {
        console.log(`Stream completed. Total bytes: ${bytesReceived}`);
      });

      response.data.on('error', (error: Error) => {
        console.error('Stream error:', error);
      });

      // Stream the video to the client
      response.data.pipe(res);

    } catch (error) {
      console.error('Download error:', error.message);
      if (error.response) {
        console.error('Error response status:', error.response.status);
        console.error('Error response headers:', error.response.headers);
      }

      if (!res.headersSent) {
        let errorMessage = error.message || 'Failed to download video';

        // Provide helpful error messages based on status code
        if (error.response?.status === 403) {
          errorMessage = `Access forbidden: The video URL has expired or requires additional authentication. TikTok video URLs are time-limited and expire quickly. Try adding ?direct=true to use direct streaming instead.`;
        } else if (error.response?.status === 404) {
          errorMessage = `Video not found: The video may have been deleted or the URL has expired.`;
        } else if (error.response?.status === 429) {
          errorMessage = `Rate limited: Too many requests. Please try again later.`;
        }

        res.status(error.response?.status || 500).json({
          status: error.response?.status || 500,
          data: null,
          message: errorMessage,
        });
      }
    }
  }

  /**
   * Proxy a direct CDN video URL to the client
   * This handles URLs that are already direct video links (not post URLs)
   */
  private async proxyDirectVideoUrl(videoUrl: string, res: Response) {
    try {
      console.log('Proxying direct video URL:', videoUrl.substring(0, 100) + '...');

      // Determine the source platform from the CDN URL
      let referer = '';
      let origin = '';
      if (videoUrl.includes('cdninstagram.com') || videoUrl.includes('fbcdn.net')) {
        referer = 'https://www.instagram.com/';
        origin = 'https://www.instagram.com';
      } else if (videoUrl.includes('tiktokcdn') || videoUrl.includes('musical.ly')) {
        referer = 'https://www.tiktok.com/';
        origin = 'https://www.tiktok.com';
      } else if (videoUrl.includes('googlevideo.com') || videoUrl.includes('ytimg.com')) {
        referer = 'https://www.youtube.com/';
        origin = 'https://www.youtube.com';
      }

      // Generate filename
      const timestamp = Date.now();
      const filename = `video_${timestamp}.mp4`;

      // Build headers for the CDN request
      const headers: any = {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
        'Accept': '*/*',
        'Accept-Language': 'en-US,en;q=0.9',
        'Connection': 'keep-alive',
      };

      if (referer) {
        headers['Referer'] = referer;
        headers['Origin'] = origin;
      }

      // Fetch the video from the CDN
      const response = await axios.get(videoUrl, {
        responseType: 'stream',
        timeout: 120000, // 2 minute timeout
        maxRedirects: 5,
        headers,
        validateStatus: (status) => status < 400,
      });

      console.log('CDN Response status:', response.status);
      console.log('CDN Content-Type:', response.headers['content-type']);
      console.log('CDN Content-Length:', response.headers['content-length']);

      // Set response headers for download
      res.setHeader('Content-Type', response.headers['content-type'] || 'video/mp4');
      res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
      res.setHeader('Cache-Control', 'no-cache');

      if (response.headers['content-length']) {
        res.setHeader('Content-Length', response.headers['content-length']);
      }

      // Track progress
      let bytesReceived = 0;
      response.data.on('data', (chunk: Buffer) => {
        bytesReceived += chunk.length;
      });

      response.data.on('end', () => {
        console.log(`Direct proxy completed. Total bytes: ${bytesReceived}`);
      });

      response.data.on('error', (error: Error) => {
        console.error('Direct proxy stream error:', error);
      });

      // Pipe to response
      response.data.pipe(res);

    } catch (error) {
      console.error('Direct proxy error:', error.message);

      if (!res.headersSent) {
        let errorMessage = error.message || 'Failed to download video';
        let statusCode = error.response?.status || 500;

        if (error.response?.status === 403) {
          errorMessage = 'CDN URL expired (403 Forbidden). Instagram/TikTok CDN URLs expire within minutes. Please refresh the page to get a new URL and try again.';
        } else if (error.response?.status === 404) {
          errorMessage = 'Video not found (404). The CDN link has expired or the video was deleted.';
        } else if (error.response?.status === 410) {
          errorMessage = 'Video gone (410). The CDN link has permanently expired.';
        }

        res.status(statusCode).json({
          status: statusCode,
          data: null,
          message: errorMessage,
          debug: {
            type: 'direct_cdn_proxy_error',
            urlPreview: videoUrl.substring(0, 150),
            httpStatus: error.response?.status,
            httpStatusText: error.response?.statusText,
            errorMessage: error.message,
            hint: 'CDN URLs expire quickly. The frontend should pass the original post URL (e.g., instagram.com/reel/xxx) instead of CDN URLs for reliable downloads.',
          },
        });
      }
    }
  }

  @Post('semantic-search')
  @ApiOperation({
    summary: 'AI-powered semantic search for viral content',
    description: `
## Overview
Search for viral content using natural language queries. AI expands your query with related terms and synonyms for better results.

## How It Works
1. Your search query is enhanced by AI with related terms/synonyms
2. The system searches across TikTok, Instagram, and YouTube using Apify
3. Results are deduplicated and ranked by virality score
4. Results are cached for faster subsequent searches

## Query Formats

### Basic Search (Minimal)
\`\`\`json
{
  "query": "fitness motivation"
}
\`\`\`

### Full Search (All Options)
\`\`\`json
{
  "query": "motivational fitness transformation",
  "platforms": ["youtube", "tiktok", "instagram"],
  "niches": ["Fitness & Health"],
  "limit": 20,
  "page": 1,
  "excludeSpam": true
}
\`\`\`

### Platform-Specific Search
\`\`\`json
{
  "query": "dance trends viral",
  "platforms": ["tiktok"],
  "limit": 10
}
\`\`\`

## Response Format
\`\`\`json
{
  "data": {
    "query": "your search query",
    "enhancedQuery": "your query, related term 1, related term 2",
    "count": 10,
    "results": [...],
    "fromCache": false,
    "pagination": {...},
    "rateLimit": {...}
  },
  "status": 200,
  "message": "Semantic search completed"
}
\`\`\`
    `,
  })
  @ApiBody({
    type: SemanticSearchDto,
    examples: {
      basic: {
        summary: 'Basic Search',
        description: 'Simple search with just a query',
        value: {
          query: 'fitness motivation workout',
        },
      },
      withFilters: {
        summary: 'Search with Filters',
        description: 'Search with platform and niche filters',
        value: {
          query: 'cooking healthy recipes',
          platforms: ['youtube', 'instagram'],
          niches: ['Lifestyle'],
          limit: 15,
        },
      },
      tiktokOnly: {
        summary: 'TikTok Only Search',
        description: 'Search only TikTok content',
        value: {
          query: 'viral dance trend',
          platforms: ['tiktok'],
          limit: 20,
        },
      },
      paginated: {
        summary: 'Paginated Search',
        description: 'Search with pagination',
        value: {
          query: 'business tips',
          limit: 10,
          page: 2,
          excludeSpam: true,
        },
      },
    },
  })
  @ApiResponse({
    status: 200,
    description: 'Semantic search completed successfully',
    schema: {
      example: {
        data: {
          query: 'fitness motivation',
          enhancedQuery: 'fitness motivation, workout inspiration, gym motivation, exercise drive',
          count: 5,
          results: [
            {
              videoId: '7594599255839477006',
              platform: 'tiktok',
              niches: ['Fitness & Health'],
              title: 'Is fitness and health your top priority in 2026?',
              views: 150000,
              likes: 12000,
              viralityScore: 0.85,
              isSaved: false,
            },
          ],
          fromCache: false,
          pagination: {
            currentPage: 1,
            totalPages: 3,
            totalItems: 25,
            itemsPerPage: 10,
            hasNextPage: true,
            hasPrevPage: false,
          },
          rateLimit: {
            dailyLimit: 25,
            used: 1,
            remaining: 24,
          },
        },
        status: 200,
        message: 'Semantic search completed',
      },
    },
  })
  @ApiResponse({
    status: 429,
    description: 'Rate limit exceeded',
    schema: {
      example: {
        data: {
          retryAfter: '2026-01-29T00:00:00.000Z',
          dailyLimit: 3,
          used: 3,
          remaining: 0,
        },
        status: 429,
        message: 'Daily search limit (3) reached. Resets at midnight UTC.',
      },
    },
  })
  @ApiResponse({
    status: 400,
    description: 'Validation error - invalid input',
    schema: {
      example: {
        statusCode: 400,
        message: ['query must be longer than or equal to 2 characters'],
        error: 'Bad Request',
      },
    },
  })
  async semanticSearch(
    @GetUser('id') userId: string,
    @Body() searchDto: SemanticSearchDto,
  ) {
    try {
      return await this.viralContentService.semanticSearch(userId, searchDto);
    } catch (error) {
      return SerializeHttpError(
        null,
        HttpStatus.INTERNAL_SERVER_ERROR,
        error.message,
      );
    }
  }

  @Post('semantic-search/async')
  @ApiOperation({
    summary: 'AI-powered semantic search (async/background)',
    description: `
## Overview
Async version of semantic search that returns immediately with a job ID.
The actual search is processed in the background, and results are delivered via WebSocket.

## How It Works
1. Request creates a background job and returns immediately with a job ID
2. Connect to WebSocket namespace \`/jobs?userId=xxx\` for real-time updates
3. Listen for \`job:update\`, \`job:complete\`, and \`job:failed\` events
4. Alternatively, poll \`GET /jobs/:jobId\` for status

## WebSocket Events
- \`job:update\` - Progress updates: \`{ jobId, status, progress, message }\`
- \`job:complete\` - Final results: \`{ jobId, type, result }\`
- \`job:failed\` - Error info: \`{ jobId, type, error }\`

## Response
Returns 202 Accepted with job info:
\`\`\`json
{
  "data": {
    "jobId": "507f1f77bcf86cd799439011",
    "status": "pending",
    "type": "semantic_search",
    "message": "Job created successfully",
    "wsNamespace": "/jobs"
  },
  "status": 202,
  "message": "Search job created"
}
\`\`\`
    `,
  })
  @ApiBody({
    type: SemanticSearchDto,
    examples: {
      basic: {
        summary: 'Basic Async Search',
        description: 'Start an async search job',
        value: {
          query: 'fitness motivation workout',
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
          type: 'semantic_search',
          message: 'Job created successfully. Connect to WebSocket for real-time updates.',
          wsNamespace: '/jobs',
        },
        status: 202,
        message: 'Search job created',
      },
    },
  })
  async semanticSearchAsync(
    @GetUser('id') userId: string,
    @Body() searchDto: SemanticSearchDto,
  ) {
    try {
      const job = await this.backgroundJobsService.createSemanticSearchJob(userId, {
        query: searchDto.query,
        platforms: searchDto.platforms,
        niches: searchDto.niches,
        limit: searchDto.limit,
        page: searchDto.page,
        excludeSpam: searchDto.excludeSpam,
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
        'Search job created',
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
