import { Injectable, Logger } from '@nestjs/common';
import { Readable } from 'stream';
import { spawn } from 'child_process';
import axios from 'axios';
import * as fs from 'fs';
import * as path from 'path';

// Import youtube-dl-exec using require for CommonJS compatibility
const youtubeDlExec = require('youtube-dl-exec');

@Injectable()
export class YtdlService {
  private readonly logger = new Logger(YtdlService.name, { timestamp: true });
  private readonly youtubedl: any;
  private readonly cookiesPath: string | null;

  constructor() {
    // Initialize youtube-dl-exec
    this.youtubedl = youtubeDlExec;

    // Check for cookies - supports YouTube and Instagram authentication
    // Priority: 1) YTDLP_COOKIES_BASE64 (env var with base64 content)
    //           2) YTDLP_COOKIES_PATH (path to cookies file)
    //           3) cookies.txt in project root
    this.cookiesPath = this.initializeCookies();
  }

  /**
   * Initialize cookies file from environment or filesystem
   * Returns path to cookies file or null if not available
   */
  private initializeCookies(): string | null {
    // Option 1: Base64-encoded cookies in environment variable (best for production)
    const cookiesBase64 = process.env.YTDLP_COOKIES_BASE64;
    if (cookiesBase64) {
      try {
        const cookiesContent = Buffer.from(cookiesBase64, 'base64').toString('utf-8');
        // Write to temp file that persists for the lifetime of the process
        const tempCookiesPath = path.join(process.cwd(), '.cookies-temp.txt');
        fs.writeFileSync(tempCookiesPath, cookiesContent, { mode: 0o600 }); // Secure permissions
        this.logger.log('Using cookies from YTDLP_COOKIES_BASE64 environment variable');
        return tempCookiesPath;
      } catch (err) {
        this.logger.error('Failed to decode YTDLP_COOKIES_BASE64:', err.message);
      }
    }

    // Option 2: Direct path to cookies file
    const cookiesEnv = process.env.YTDLP_COOKIES_PATH;
    if (cookiesEnv && fs.existsSync(cookiesEnv)) {
      this.logger.log(`Using cookies file: ${cookiesEnv}`);
      return cookiesEnv;
    }

    // Option 3: Default location in project root
    const defaultCookiesPath = path.join(process.cwd(), 'cookies.txt');
    if (fs.existsSync(defaultCookiesPath)) {
      this.logger.log(`Using default cookies file: ${defaultCookiesPath}`);
      return defaultCookiesPath;
    }

    // No cookies found
    this.logger.warn('No cookies file found. YouTube and Instagram may require authentication.');
    this.logger.warn('To enable: set YTDLP_COOKIES_BASE64 or YTDLP_COOKIES_PATH env var, or place cookies.txt in project root');
    return null;
  }

  /**
   * Get the direct download URL for a video from YouTube, Instagram, or TikTok
   * Uses yt-dlp (youtube-dl-exec) for ALL platforms - 100% FREE!
   */
  async getVideoDownloadUrl(
    videoUrl: string,
    platform: string,
  ): Promise<string | null> {
    try {
      this.logger.log(`Getting download URL for ${platform} video: ${videoUrl}`);

      if (platform === 'youtube') {
        return await this.getYouTubeDownloadUrl(videoUrl);
      } else if (platform === 'instagram') {
        return await this.getInstagramDownloadUrl(videoUrl);
      } else if (platform === 'tiktok') {
        return await this.getTikTokDownloadUrl(videoUrl);
      } else {
        throw new Error(`Unsupported platform: ${platform}`);
      }
    } catch (error) {
      this.logger.error(
        `Error getting video download URL for ${platform}:`,
        error.message,
      );

      // Log additional error details for debugging
      if (error.stderr) {
        this.logger.error('yt-dlp stderr:', error.stderr);
      }
      if (error.stdout) {
        this.logger.debug('yt-dlp stdout:', error.stdout);
      }

      // Don't return null, re-throw with better error message
      throw new Error(
        `Failed to extract ${platform} video: ${error.message}. The video might be private, region-locked, or the platform may have updated their API.`,
      );
    }
  }

  /**
   * Get YouTube video download URL using yt-dlp (via youtube-dl-exec)
   * This is more reliable than ytdl-core as yt-dlp is actively maintained
   */
  private async getYouTubeDownloadUrl(videoUrl: string): Promise<string | null> {
    try {
      this.logger.log(`Getting YouTube video info using yt-dlp: ${videoUrl}`);

      // Build options for yt-dlp
      const options: any = {
        dumpSingleJson: true,
        noCheckCertificates: true,
        noWarnings: true,
        // Select best mp4 format with video+audio, avoiding HLS/m3u8
        format: 'bv*[ext=mp4]+ba[ext=m4a]/b[ext=mp4] / bv*+ba/b',
        addHeader: ['referer:youtube.com', 'user-agent:googlebot'],
        // Use multiple player clients for best compatibility
        // web_creator and tv clients work for most videos without bot detection
        extractorArgs: 'youtube:player_client=web_creator,tv,android_vr,mweb',
      };

      // Add cookies if available - helps avoid bot detection
      if (this.cookiesPath) {
        options.cookies = this.cookiesPath;
        this.logger.log('Using cookies for YouTube authentication');
      }

      const output = await this.youtubedl(videoUrl, options);

      this.logger.log(`Video title: ${output.title}`);

      // Get the best format with video+audio and filter out m3u8/HLS streams
      let bestFormat: any = null;

      // Try to find format with both video and audio, excluding HLS
      if (output.formats && Array.isArray(output.formats)) {
        // Find formats that have both video and audio, are mp4, and NOT m3u8
        const videoAudioFormats = output.formats.filter(
          (f: any) =>
            f.vcodec !== 'none' &&
            f.acodec !== 'none' &&
            f.ext === 'mp4' &&
            f.protocol !== 'm3u8' &&
            f.protocol !== 'm3u8_native' &&
            !f.url?.includes('.m3u8')
        );

        if (videoAudioFormats.length > 0) {
          // Sort by quality (height) and get the best one
          bestFormat = videoAudioFormats.sort((a: any, b: any) => {
            const heightA = a.height || 0;
            const heightB = b.height || 0;
            return heightB - heightA;
          })[0];

          if (bestFormat) {
            this.logger.log(
              `Selected format: ${bestFormat.format_id} (${bestFormat.height}p, ${bestFormat.ext}, protocol: ${bestFormat.protocol})`,
            );
            this.logger.log(`URL preview: ${bestFormat.url?.substring(0, 100)}...`);
          }
        }

        // If no combined mp4 found, try any format with video+audio excluding m3u8
        if (!bestFormat) {
          this.logger.warn('No combined mp4 format found, trying any format with video+audio...');
          const anyVideoAudioFormats = output.formats.filter(
            (f: any) =>
              f.vcodec !== 'none' &&
              f.acodec !== 'none' &&
              f.protocol !== 'm3u8' &&
              f.protocol !== 'm3u8_native' &&
              !f.url?.includes('.m3u8')
          );

          if (anyVideoAudioFormats.length > 0) {
            bestFormat = anyVideoAudioFormats.sort((a: any, b: any) => {
              const heightA = a.height || 0;
              const heightB = b.height || 0;
              return heightB - heightA;
            })[0];
          }
        }
      }

      // If no combined format found, use the url field if it's not m3u8
      if (!bestFormat) {
        if (output.url && !output.url.includes('.m3u8')) {
          this.logger.log('Using default URL from yt-dlp');
          return output.url;
        }
        this.logger.error('No suitable format found (all formats are m3u8/HLS)');
        return null;
      }

      // Validate the URL is not m3u8
      if (bestFormat.url && bestFormat.url.includes('.m3u8')) {
        this.logger.error('Selected format is m3u8 stream, cannot use for direct download');
        return null;
      }

      // Return the direct URL for the best format
      return bestFormat?.url || null;
    } catch (error) {
      this.logger.error('Error with yt-dlp:', error.message);
      throw error;
    }
  }

  /**
   * Get Instagram video download URL using yt-dlp (FREE)
   */
  private async getInstagramDownloadUrl(videoUrl: string): Promise<string | null> {
    try {
      this.logger.log(`Getting Instagram video info using yt-dlp: ${videoUrl}`);

      // Build options - Instagram requires cookies for most content now
      const options: any = {
        dumpSingleJson: true,
        noCheckCertificates: true,
        noWarnings: true,
        format: 'best',
        addHeader: [
          'referer:https://www.instagram.com/',
          'user-agent:Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
        ],
      };

      // Add cookies if available - required for most Instagram content
      if (this.cookiesPath) {
        options.cookies = this.cookiesPath;
        this.logger.log('Using cookies for Instagram authentication');
      }

      const output = await this.youtubedl(videoUrl, options);

      this.logger.log(`Instagram video title: ${output.title || 'N/A'}`);

      // Get the best format
      let downloadUrl: string | null = null;

      if (output.url) {
        downloadUrl = output.url;
        this.logger.log(`Found Instagram video URL: ${downloadUrl?.substring(0, 100)}...`);
      } else if (output.formats && Array.isArray(output.formats) && output.formats.length > 0) {
        // Get the best quality format
        const bestFormat = output.formats.sort((a: any, b: any) => {
          const heightA = a.height || 0;
          const heightB = b.height || 0;
          return heightB - heightA;
        })[0];

        downloadUrl = bestFormat.url;
        this.logger.log(`Selected Instagram format: ${bestFormat.format_id} (${bestFormat.height}p)`);
      }

      return downloadUrl || null;
    } catch (error) {
      this.logger.error('Error with Instagram yt-dlp:', error.message);
      throw error;
    }
  }

  /**
   * Get TikTok video download URL using yt-dlp (FREE)
   */
  private async getTikTokDownloadUrl(videoUrl: string): Promise<string | null> {
    try {
      this.logger.log(`Getting TikTok video info using yt-dlp: ${videoUrl}`);

      // Expand shortened TikTok URLs (vm.tiktok.com, vt.tiktok.com)
      let expandedUrl = videoUrl;
      if (videoUrl.includes('vm.tiktok.com') || videoUrl.includes('vt.tiktok.com')) {
        this.logger.log('Detected shortened TikTok URL, expanding...');
        try {
          const axios = require('axios');
          const response = await axios.get(videoUrl, {
            maxRedirects: 5,
            validateStatus: () => true,
            headers: {
              'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
            },
          });
          if (response.request?.res?.responseUrl) {
            expandedUrl = response.request.res.responseUrl;
            this.logger.log(`Expanded URL: ${expandedUrl}`);
          }
        } catch (expandError) {
          this.logger.warn('Failed to expand URL, using original:', expandError.message);
        }
      }

      // Try multiple configurations for better success rate
      const configs = [
        {
          name: 'Standard config',
          options: {
            dumpSingleJson: true,
            noCheckCertificates: true,
            noWarnings: true,
            format: 'best',
            addHeader: [
              'referer:https://www.tiktok.com/',
              'user-agent:Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
            ],
            skipUnavailableFragments: true,
            retries: 3,
          },
        },
        {
          name: 'Alternative API config',
          options: {
            dumpSingleJson: true,
            noCheckCertificates: true,
            noWarnings: true,
            format: 'best',
            addHeader: [
              'referer:https://www.tiktok.com/',
              'user-agent:TikTok 26.2.0 rv:262018 (iPhone; iOS 14.4.2; en_US) Cronet',
            ],
            extractorArgs: 'tiktok:api_hostname=api16-normal-c-useast1a.tiktokv.com',
            retries: 2,
          },
        },
      ];

      let lastError: any = null;

      // Try each configuration
      for (const config of configs) {
        try {
          this.logger.log(`Trying TikTok download with: ${config.name}`);

          const output = await this.youtubedl(expandedUrl, config.options);

          this.logger.log(`TikTok video title: ${output.title || 'N/A'}`);
          this.logger.log(`TikTok video ID: ${output.id || 'N/A'}`);

          // Get the best format
          let downloadUrl: string | null = null;

          if (output.url) {
            downloadUrl = output.url;
            this.logger.log(`Found TikTok video URL: ${downloadUrl?.substring(0, 100)}...`);
          } else if (output.formats && Array.isArray(output.formats) && output.formats.length > 0) {
            this.logger.log(`Found ${output.formats.length} TikTok formats`);

            // Filter out audio-only formats and sort by quality
            const videoFormats = output.formats.filter(
              (f: any) => f.vcodec !== 'none' && f.height
            );

            if (videoFormats.length > 0) {
              // Get the best quality format
              const bestFormat = videoFormats.sort((a: any, b: any) => {
                const heightA = a.height || 0;
                const heightB = b.height || 0;
                return heightB - heightA;
              })[0];

              downloadUrl = bestFormat.url;
              this.logger.log(
                `Selected TikTok format: ${bestFormat.format_id} (${bestFormat.height}p, ${bestFormat.ext})`,
              );
            } else {
              // Fallback to any format
              const fallbackFormat = output.formats[0];
              downloadUrl = fallbackFormat.url;
              this.logger.log(`Using fallback format: ${fallbackFormat.format_id}`);
            }
          }

          if (downloadUrl) {
            this.logger.log(`Successfully extracted TikTok video URL with ${config.name}`);
            return downloadUrl;
          }

          this.logger.warn(`${config.name} did not return a download URL`);
        } catch (configError) {
          this.logger.warn(`${config.name} failed:`, configError.message);
          lastError = configError;
          continue; // Try next config
        }
      }

      // All configurations failed
      throw lastError || new Error('All TikTok extraction methods failed');
    } catch (error) {
      this.logger.error('Error with TikTok yt-dlp:', error.message);

      // Check if it's a known TikTok issue
      if (error.message?.includes('Unable to extract webpage video data')) {
        throw new Error(
          'TikTok video extraction failed. This video may be:\n' +
          '1. Private or deleted\n' +
          '2. Region-locked (not available in your location)\n' +
          '3. Age-restricted\n' +
          '4. Requires login to view\n' +
          'Please try a different public TikTok video or update yt-dlp: node scripts/update-ytdlp.js'
        );
      }

      throw error;
    }
  }

  /**
   * Stream video directly through yt-dlp without extracting URL first
   * This bypasses URL expiration issues, especially for TikTok
   */
  async streamVideoDirectly(videoUrl: string, platform: string): Promise<Readable> {
    try {
      this.logger.log(`Starting direct stream for ${platform} video: ${videoUrl}`);

      // Get the yt-dlp binary path from youtube-dl-exec
      const path = require('path');
      const fs = require('fs');

      // Locate the yt-dlp binary
      let ytdlpPath: string | null = null;

      try {
        // Find youtube-dl-exec module directory
        const youtubeDlExecPath = require.resolve('youtube-dl-exec');
        const youtubeDlExecModuleDir = path.dirname(path.dirname(youtubeDlExecPath));

        // Binary is in node_modules/youtube-dl-exec/bin/
        const binaryDir = path.join(youtubeDlExecModuleDir, 'bin');

        // Check for platform-specific binary
        const binaryName = process.platform === 'win32' ? 'yt-dlp.exe' : 'yt-dlp';
        const binaryPath = path.join(binaryDir, binaryName);

        if (fs.existsSync(binaryPath)) {
          ytdlpPath = binaryPath;
          this.logger.log(`Found yt-dlp binary at: ${ytdlpPath}`);
        } else {
          this.logger.warn(`Binary not found at expected location: ${binaryPath}`);

          // Fallback: try other common names
          const fallbackNames = ['yt-dlp.exe', 'yt-dlp', 'youtube-dl.exe', 'youtube-dl'];
          for (const name of fallbackNames) {
            const fallbackPath = path.join(binaryDir, name);
            if (fs.existsSync(fallbackPath)) {
              ytdlpPath = fallbackPath;
              this.logger.log(`Found yt-dlp using fallback: ${ytdlpPath}`);
              break;
            }
          }
        }
      } catch (err) {
        this.logger.error('Failed to locate yt-dlp binary:', err.message);
      }

      if (!ytdlpPath) {
        // Try to find it in PATH as fallback
        const { execSync } = require('child_process');
        try {
          const whichResult = execSync('which yt-dlp || where yt-dlp', { encoding: 'utf8' }).trim();
          if (whichResult) {
            ytdlpPath = whichResult.split('\n')[0];
            this.logger.log(`Found yt-dlp in PATH: ${ytdlpPath}`);
          }
        } catch (e) {
          // which/where failed, binary not in PATH
        }
      }

      if (!ytdlpPath) {
        throw new Error(
          `yt-dlp binary not found. Checked: node_modules/youtube-dl-exec/bin/ and PATH. ` +
          `Platform: ${process.platform}. ` +
          `Please ensure youtube-dl-exec is installed: npm install youtube-dl-exec`
        );
      }

      // Platform-specific format selectors
      // Use simpler format selectors that are more likely to work
      let formatSelector: string;
      if (platform === 'youtube') {
        // For YouTube with iOS client: prefer formats that don't require merging
        // 18 = 360p mp4 with audio (single file, no merge needed)
        // 22 = 720p mp4 with audio (single file, no merge needed)
        // best = fallback to best available
        formatSelector = '22/18/best[ext=mp4]/best';
      } else if (platform === 'instagram') {
        // Instagram usually has direct MP4 URLs
        formatSelector = 'best';
      } else {
        // TikTok - direct MP4s
        formatSelector = 'best';
      }

      // Build arguments based on platform
      const args = [
        videoUrl,
        '-f', formatSelector,
        '-o', '-', // Output to stdout
        '--no-warnings',
        '--no-check-certificates',
        '--no-progress',
        '--no-playlist', // Don't download playlists
        '--retries', '3',
      ];

      // Add platform-specific headers and options
      // IMPORTANT: All platforms need both referer AND user-agent headers to avoid being blocked
      const userAgent = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

      // Add cookies if available
      if (this.cookiesPath) {
        args.push('--cookies', this.cookiesPath);
        this.logger.log('Using cookies file for authentication');
      }

      if (platform === 'tiktok') {
        args.push('--add-header', `Referer: https://www.tiktok.com/`);
        args.push('--add-header', `User-Agent: ${userAgent}`);
      } else if (platform === 'instagram') {
        args.push('--add-header', `Referer: https://www.instagram.com/`);
        args.push('--add-header', `User-Agent: ${userAgent}`);
      } else if (platform === 'youtube') {
        args.push('--add-header', `Referer: https://www.youtube.com/`);
        args.push('--add-header', `User-Agent: ${userAgent}`);
        // Force output to MP4 format
        args.push('--merge-output-format', 'mp4');
        // Use multiple player clients for best compatibility
        // web_creator and tv clients work for most videos without bot detection
        args.push('--extractor-args', 'youtube:player_client=web_creator,tv,android_vr,mweb');
      }

      this.logger.log(`Spawning yt-dlp process with format: ${formatSelector}`);
      this.logger.log(`yt-dlp binary: ${ytdlpPath}`);
      this.logger.log(`yt-dlp args: ${args.join(' ')}`);

      // Spawn yt-dlp process
      const ytdlpProcess = spawn(ytdlpPath, args, {
        stdio: ['ignore', 'pipe', 'pipe'],
      });

      let errorOutput = '';
      let stdoutData = false;
      const stdout = ytdlpProcess.stdout as Readable;

      // Attach error output to stream for debugging
      (stdout as any).ytdlpStderr = '';
      (stdout as any).ytdlpExitCode = null;

      // Track if we received any data
      stdout.on('data', () => {
        stdoutData = true;
      });

      // Capture errors from stderr
      ytdlpProcess.stderr.on('data', (data) => {
        const message = data.toString();
        errorOutput += message;
        (stdout as any).ytdlpStderr += message;
        this.logger.error(`yt-dlp stderr: ${message}`);
      });

      // Handle spawn errors by propagating to the stream
      ytdlpProcess.on('error', (error) => {
        this.logger.error(`yt-dlp process spawn error: ${error.message}`);
        const streamError = new Error(
          `Failed to spawn yt-dlp: ${error.message}. ` +
          `Binary path: ${ytdlpPath}. ` +
          `Platform: ${platform}. ` +
          `Make sure yt-dlp is installed and executable.`
        );
        stdout.destroy(streamError);
      });

      // Handle process exit - propagate errors to the stream
      ytdlpProcess.on('exit', (code, signal) => {
        (stdout as any).ytdlpExitCode = code;
        (stdout as any).ytdlpSignal = signal;
        this.logger.log(`yt-dlp process exited with code: ${code}, signal: ${signal}, stdoutData: ${stdoutData}`);

        if (code !== 0 && code !== null) {
          this.logger.error(`yt-dlp process exited with code ${code}`);
          this.logger.error(`stderr output: ${errorOutput}`);

          // Build detailed error message
          let errorMessage = `yt-dlp exit code ${code}`;
          let errorDetail = errorOutput.trim();

          if (errorOutput) {
            // Extract the most relevant error message
            if (errorOutput.includes('Video unavailable')) {
              errorMessage = 'Video is unavailable or private';
            } else if (errorOutput.includes('Unable to extract')) {
              errorMessage = 'Failed to extract video - may be private, deleted, or region-locked';
            } else if (errorOutput.includes('HTTP Error 403')) {
              errorMessage = 'Access forbidden (403) - platform blocking request';
            } else if (errorOutput.includes('HTTP Error 404')) {
              errorMessage = 'Video not found (404)';
            } else if (errorOutput.includes('Sign in') || errorOutput.includes('age-restricted')) {
              errorMessage = 'Video requires login or is age-restricted';
            } else if (errorOutput.includes('Private video')) {
              errorMessage = 'This video is private';
            } else if (errorOutput.includes('URL signature')) {
              errorMessage = 'URL signature expired';
            } else if (errorOutput.includes('Unsupported URL')) {
              errorMessage = 'Unsupported URL format';
            } else {
              // Use last line of stderr as error message
              const lastLine = errorOutput.trim().split('\n').pop() || '';
              errorMessage = lastLine.substring(0, 200) || `yt-dlp failed (code ${code})`;
            }
          }

          // Include debug info in error
          const fullError = new Error(
            `${errorMessage} | Debug: platform=${platform}, exitCode=${code}, stderr=${errorDetail.substring(0, 300)}`
          );

          // Only destroy if the stream hasn't already ended
          if (!stdout.destroyed) {
            stdout.destroy(fullError);
          }
        } else if (signal) {
          this.logger.error(`yt-dlp process killed with signal ${signal}`);
          if (!stdout.destroyed) {
            stdout.destroy(new Error(`Process killed: ${signal}`));
          }
        } else {
          this.logger.log('yt-dlp streaming completed successfully');
        }
      });

      // Return the stdout stream
      return stdout;
    } catch (error) {
      this.logger.error('Error streaming video directly:', error.message);
      // Re-throw with more context
      const enhancedError = new Error(
        `streamVideoDirectly failed: ${error.message} | platform=${platform} | url=${videoUrl.substring(0, 80)}`
      );
      enhancedError.stack = error.stack;
      throw enhancedError;
    }
  }

  /**
   * Get video download URL using cobalt.tools API
   * This is a fallback for when yt-dlp fails due to bot detection
   * Supports YouTube, Instagram, TikTok, Twitter, and more
   *
   * Note: Official cobalt instances now require authentication (turnstile/API keys)
   * We use community instances that may not have these restrictions
   */
  async getVideoUrlViaCobalt(videoUrl: string): Promise<{ url: string; filename: string }> {
    // Community cobalt instances - these are more likely to work without authentication
    // Updated 2025 - official instances now require turnstile
    // Source: https://instances.cobalt.best/
    const cobaltInstances = [
      { url: 'https://cobalt-api.meowing.de', version: 'v10' },    // Score 96
      { url: 'https://cobalt-backend.canine.tools', version: 'v10' }, // Score 88
      { url: 'https://capi.3kh0.net', version: 'v10' },            // Score 72
      { url: 'https://downloadapi.stuff.solutions', version: 'v10' }, // Score 44
    ];

    let lastError: Error | null = null;
    const triedInstances: string[] = [];

    for (const instance of cobaltInstances) {
      try {
        this.logger.log(`Trying cobalt instance: ${instance.url}`);
        triedInstances.push(instance.url);

        // v10 API format (current cobalt version)
        const response = await axios.post(
          instance.url,
          {
            url: videoUrl,
            downloadMode: 'auto',       // auto, audio, mute
            videoQuality: '720',        // 144 to 4320 or 'max'
            youtubeVideoCodec: 'h264',  // h264, av1, vp9
            audioFormat: 'mp3',         // best, mp3, ogg, wav, opus
            tiktokFullAudio: true,
            tiktokH265: false,
            disableMetadata: false,
          },
          {
            headers: {
              'Accept': 'application/json',
              'Content-Type': 'application/json',
              // Custom user-agent to avoid default user-agent blocks
              'User-Agent': 'vids.so-backend/1.0 (video download service)',
            },
            timeout: 30000,
          }
        );

        this.logger.log(`Cobalt response from ${instance.url}: ${JSON.stringify(response.data)}`);

        // v10 response format
        if (response.data?.status === 'error') {
          const errorText = response.data?.error?.code || response.data?.text || 'Cobalt API error';
          throw new Error(errorText);
        }

        // v10: status can be 'tunnel', 'redirect', 'local-processing', 'picker'
        if (response.data?.status === 'tunnel' || response.data?.status === 'redirect') {
          const downloadUrl = response.data?.url;
          if (downloadUrl) {
            return {
              url: downloadUrl,
              filename: response.data?.filename || `video_${Date.now()}.mp4`
            };
          }
        }

        // Handle picker (multiple options) - common for YouTube with video+audio
        if (response.data?.status === 'picker' && response.data?.picker?.length > 0) {
          // Find video option (prefer video over audio)
          const videoOption = response.data.picker.find((p: any) =>
            p.type === 'video' || !p.type
          ) || response.data.picker[0];
          if (videoOption?.url) {
            return {
              url: videoOption.url,
              filename: videoOption.filename || `video_${Date.now()}.mp4`
            };
          }
        }

        // Legacy format fallback
        if (response.data?.status === 'stream') {
          const downloadUrl = response.data?.url;
          if (downloadUrl) {
            return {
              url: downloadUrl,
              filename: response.data?.filename || `video_${Date.now()}.mp4`
            };
          }
        }

        // Direct URL fallback
        if (response.data?.url) {
          return {
            url: response.data.url,
            filename: response.data?.filename || `video_${Date.now()}.mp4`
          };
        }

        throw new Error(`Unexpected response status: ${response.data?.status}`);
      } catch (error) {
        this.logger.error(`Cobalt instance ${instance.url} failed:`, error.message);
        if (error.response?.data) {
          this.logger.error('Error details:', JSON.stringify(error.response.data));
        }
        lastError = error;
        // Continue to next instance
      }
    }

    // All instances failed
    const errorMessage = `All cobalt instances failed. Tried: ${triedInstances.join(', ')}. Last error: ${lastError?.message}`;
    throw new Error(errorMessage);
  }

  /**
   * Stream video from a direct URL
   */
  async streamFromUrl(downloadUrl: string, platform: string): Promise<Readable> {
    this.logger.log(`Streaming from URL: ${downloadUrl.substring(0, 100)}...`);

    // Set up headers based on platform
    const headers: Record<string, string> = {
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
      'Accept': '*/*',
    };

    if (platform === 'youtube') {
      headers['Referer'] = 'https://www.youtube.com/';
    } else if (platform === 'instagram') {
      headers['Referer'] = 'https://www.instagram.com/';
    } else if (platform === 'tiktok') {
      headers['Referer'] = 'https://www.tiktok.com/';
    }

    const response = await axios.get(downloadUrl, {
      responseType: 'stream',
      timeout: 120000,
      headers,
      maxRedirects: 5,
    });

    return response.data;
  }
}
