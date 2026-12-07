/* eslint-disable prettier/prettier */
import { Injectable, HttpStatus, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { CONFIG } from 'src/constants/config.constant';
import axios from 'axios';
import * as fs from 'fs';
import { SerializeHttpError } from 'src/utils/serializer';
import { CHANNEL_ANALYTICS_ERRORS } from 'src/constants/api-response/channel-analytics.response';

@Injectable()
export class YouTubeApiService {
  private readonly apiKey: string;
  private readonly baseUrl = 'https://www.googleapis.com/youtube/v3';
  private readonly logger = new Logger(YouTubeApiService.name, { timestamp: true });

  constructor(private readonly configService: ConfigService) {
    this.apiKey = this.configService.get<string>(CONFIG.YOUTUBE_API_KEY) || ''; // Using client ID as API key
  }

  /**
   * Sanitize a YouTube channel URL into a canonical form.
   * Handles: query params (?si=, ?feature=), fragments (#), mobile URLs (m.youtube.com),
   * missing protocol, trailing slashes, and mixed case.
   * Returns the cleaned URL, or the original string if it doesn't look like a YouTube URL.
   */
  sanitizeChannelUrl(url: string): string {
    let cleaned = url.trim();

    // Add protocol if missing
    if (/^(www\.|m\.)?youtube\.com/i.test(cleaned)) {
      cleaned = 'https://' + cleaned;
    }

    // Normalize mobile URLs: m.youtube.com → www.youtube.com
    cleaned = cleaned.replace(/^(https?:\/\/)m\.youtube\.com/i, '$1www.youtube.com');

    // Ensure www. prefix
    cleaned = cleaned.replace(/^(https?:\/\/)youtube\.com/i, '$1www.youtube.com');

    // Strip fragment (#...)
    cleaned = cleaned.replace(/#.*$/, '');

    // Strip query params (?si=..., ?feature=..., etc.)
    cleaned = cleaned.replace(/\?.*$/, '');

    // Strip trailing slashes
    cleaned = cleaned.replace(/\/+$/, '');

    return cleaned;
  }

  extractChannelId(url: string): string {
    // Sanitize first to handle query params, fragments, mobile URLs, etc.
    const cleaned = this.sanitizeChannelUrl(url);

    // Extract channel ID from various YouTube URL formats
    const patterns = [
      /youtube\.com\/channel\/([^/?#]+)/i,
      /youtube\.com\/@([^/?#]+)/i,
      /youtube\.com\/c\/([^/?#]+)/i,
      /youtube\.com\/user\/([^/?#]+)/i,
    ];

    for (const pattern of patterns) {
      const match = cleaned.match(pattern);
      if (match) {
        return match[1];
      }
    }

    return url.trim(); // Assume it's already a channel ID
  }

  async getChannelInfo(channelId: string) {
    this.logger.log('channelId', channelId, 'youtube api channel id');
    try {
      const params: any = {
        part: 'snippet,statistics,contentDetails,brandingSettings,topicDetails',
        key: this.apiKey,
      };

      if (channelId.startsWith('UC')) {
        params.id = channelId;
      } else {
        params.forHandle = channelId.startsWith('@') ? channelId.substring(1) : channelId;
      }

      const response = await axios.get(`${this.baseUrl}/channels`, { params });

      if (!response.data.items || response.data.items.length === 0) {
        if (channelId.startsWith('UC')) {
          return SerializeHttpError(null, HttpStatus.NOT_FOUND, CHANNEL_ANALYTICS_ERRORS.CHANNEL_NOT_FOUND);
        }
        // Try searching by username if it was a handle search
        return await this.searchChannelByUsername(channelId);
      }

      const channel = response.data.items[0];
      return {
        channelId: channel.id,
        channelName: channel.snippet.title,
        subscribers: parseInt(channel.statistics.subscriberCount) || 0,
        totalViews: parseInt(channel.statistics.viewCount) || 0,
        totalVideos: parseInt(channel.statistics.videoCount) || 0,
        uploadsPlaylistId: channel.contentDetails.relatedPlaylists.uploads,
        thumbnail: channel.snippet.thumbnails.high.url,
      };
    } catch (error) {
      this.logger.error('error', error.response?.data || error, 'youtube api error');
      return SerializeHttpError(
        { error: error.message },
        HttpStatus.BAD_REQUEST,
        error.message as string,
      );
    }
  }

  async getChannelDetails(channelId: string) {
    this.logger.log('channelId', channelId, 'Fetching channel details including description');
    try {
      // Try by ID first if it looks like an ID (starts with UC)
      let response;
      if (channelId.startsWith('UC')) {
        response = await axios.get(`${this.baseUrl}/channels`, {
          params: {
            part: 'snippet,statistics,contentDetails,brandingSettings,topicDetails',
            id: channelId,
            key: this.apiKey,
          },
        });
      }

      // If no response yet or empty items, try forHandle
      if (!response || !response.data.items || response.data.items.length === 0) {
        response = await axios.get(`${this.baseUrl}/channels`, {
          params: {
            part: 'snippet,statistics,contentDetails,brandingSettings,topicDetails',
            forHandle: channelId,
            key: this.apiKey,
          },
        });
      }

      if (!response.data.items || response.data.items.length === 0) {
        // Fallback to search (using existing logic pattern but ensuring we get the description)
        // searchChannelByUsername returns a formatted object, so we might need to modify it or call getChannelDetails recursively with the ID found?
        // Let's look at searchChannelByUsername. It calls getChannelInfo.
        // We should probably just do the search manually here or create a tailored helper, but to keep it simple and robust:

        // Let's try the search endpoint directly to get the ID, then call self with ID.
        const searchResponse = await axios.get(`${this.baseUrl}/search`, {
          params: {
            part: 'snippet',
            q: channelId,
            type: 'channel',
            maxResults: 1,
            key: this.apiKey,
          },
        });

        if (!searchResponse.data.items || searchResponse.data.items.length === 0) {
          return SerializeHttpError(null, HttpStatus.NOT_FOUND, CHANNEL_ANALYTICS_ERRORS.CHANNEL_NOT_FOUND);
        }
        const foundId = searchResponse.data.items[0].snippet.channelId;
        return this.getChannelDetails(foundId);
      }

      const channel = response.data.items[0];
      return {
        channelId: channel.id,
        channelName: channel.snippet.title,
        description: channel.snippet.description,
        subscribers: parseInt(channel.statistics.subscriberCount) || 0,
        totalViews: parseInt(channel.statistics.viewCount) || 0,
        totalVideos: parseInt(channel.statistics.videoCount) || 0,
        uploadsPlaylistId: channel.contentDetails.relatedPlaylists.uploads,
      };
    } catch (error) {
      this.logger.error('error', error.response, 'getChannelDetails error');
      return SerializeHttpError(
        { error: error.message },
        HttpStatus.BAD_REQUEST,
        error.message as string,
      );
    }
  }

  private async searchChannelByUsername(username: string) {
    try {
      this.logger.log('username', username, 'youtube api username search');
      const response = await axios.get(`${this.baseUrl}/search`, {
        params: {
          part: 'snippet',
          q: username,
          type: 'channel',
          maxResults: 1,
          key: this.apiKey,
        },
      });

      if (!response.data.items || response.data.items.length === 0) {
        return SerializeHttpError(
          null,
          HttpStatus.NOT_FOUND,
          CHANNEL_ANALYTICS_ERRORS.CHANNEL_NOT_FOUND,
        );
      }

      const channelId = response.data.items[0].snippet.channelId;
      return await this.getChannelInfo(channelId);
    } catch (error) {
      this.logger.error('error', error, 'youtube api error search');
      return SerializeHttpError(
        { error: error.message },
        HttpStatus.BAD_REQUEST,
        CHANNEL_ANALYTICS_ERRORS.API_ERROR,
      );
    }
  }

  async getChannelShorts(uploadsPlaylistId: string, maxResults = 50) {
    try {
      const videos = await this.getPlaylistVideos(
        uploadsPlaylistId,
        maxResults,
      );

      if (videos.length === 0) return [];

      const videoIds = videos.map(v => v.videoId);
      const videoDetails = await this.getVideosDetailsBatch(videoIds);

      return videoDetails.filter((video) => {
        if (!video) return false;
        return video.duration < 60;
      });
    } catch (error) {
      return SerializeHttpError(
        { error: error.message },
        HttpStatus.INTERNAL_SERVER_ERROR,
        CHANNEL_ANALYTICS_ERRORS.API_ERROR,
      );
    }
  }

  async getRecentVideos(uploadsPlaylistId: string, maxResults = 10) {
    try {
      const videos = await this.getPlaylistVideos(
        uploadsPlaylistId,
        maxResults,
      );

      if (videos.length === 0) return [];

      const videoIds = videos.map(v => v.videoId);
      const videoDetails = await this.getVideosDetailsBatch(videoIds);

      return videoDetails.filter((v) => v !== null);
    } catch (error) {
      return SerializeHttpError(
        { error: error.message },
        HttpStatus.INTERNAL_SERVER_ERROR,
        CHANNEL_ANALYTICS_ERRORS.API_ERROR,
      );
    }
  }

  async getVideosDetailsBatch(videoIds: string[]): Promise<any[]> {
    try {
      if (videoIds.length === 0) return [];

      const results: any[] = [];
      // YouTube API allows max 50 IDs per request
      for (let i = 0; i < videoIds.length; i += 50) {
        const batch = videoIds.slice(i, i + 50);
        const response = await axios.get(`${this.baseUrl}/videos`, {
          params: {
            part: 'snippet,statistics,contentDetails',
            id: batch.join(','),
            key: this.apiKey,
          },
        });

        if (response.data.items) {
          const batchedDetails = response.data.items.map((video: any) => {
            const duration = this.parseDuration(video.contentDetails.duration);
            return {
              videoId: video.id,
              channelId: video.snippet.channelId,
              title: video.snippet.title,
              thumbnail: video.snippet.thumbnails.high?.url || video.snippet.thumbnails.default?.url,
              publishedAt: new Date(video.snippet.publishedAt),
              views: parseInt(video.statistics.viewCount) || 0,
              likes: parseInt(video.statistics.likeCount) || 0,
              comments: parseInt(video.statistics.commentCount) || 0,
              duration, // in seconds
              description: video.snippet.description,
              language: video.snippet.defaultLanguage || video.snippet.defaultAudioLanguage || '',
              videoUrl: `https://www.youtube.com/watch?v=${video.id}`,
              tags: video.snippet.tags,
            };
          });
          results.push(...batchedDetails);
        }
      }

      return results;
    } catch (error) {
      this.logger.error('Error fetching video details batch:', error);
      return [];
    }
  }

  private async getPlaylistVideos(playlistId: string, maxResults = 50) {
    try {
      const targetCount = Math.max(1, Math.floor(maxResults));
      const videos: Array<{ videoId: string }> = [];
      let pageToken: string | undefined;

      while (videos.length < targetCount) {
        const pageSize = Math.min(50, targetCount - videos.length);

        const response = await axios.get(`${this.baseUrl}/playlistItems`, {
          params: {
            part: 'contentDetails,snippet',
            playlistId,
            maxResults: pageSize,
            pageToken,
            key: this.apiKey,
          },
        });
        // fs.writeFileSync('response_playlist_videos.json', JSON.stringify(response.data, null, 2));

        const items = Array.isArray(response.data?.items) ? response.data.items : [];
        videos.push(
          ...items.map((item: any) => ({
            videoId: item.contentDetails.videoId,
          })),
        );

        pageToken = response.data?.nextPageToken;
        if (!pageToken || items.length === 0) {
          break;
        }
      }

      return videos;
    } catch (error) {
      return [];
    }
  }

  async getVideoDetails(videoId: string) {
    try {
      const response = await axios.get(`${this.baseUrl}/videos`, {
        params: {
          part: 'snippet,statistics,contentDetails',
          id: videoId,
          key: this.apiKey,
        },
      });

      if (!response.data.items || response.data.items.length === 0) {
        return null;
      }

      const video = response.data.items[0];
      const duration = this.parseDuration(video.contentDetails.duration);

      return {
        videoId: video.id,
        title: video.snippet.title,
        thumbnail: video.snippet.thumbnails.high.url,
        publishedAt: new Date(video.snippet.publishedAt),
        views: parseInt(video.statistics.viewCount) || 0,
        likes: parseInt(video.statistics.likeCount) || 0,
        comments: parseInt(video.statistics.commentCount) || 0,
        duration, // in seconds
        description: video.snippet.description,
        videoUrl: `https://www.youtube.com/watch?v=${video.id}`,
        tags: video.snippet.tags,
      };
    } catch (error) {
      return null;
    }
  }

  private parseDuration(duration: string): number {
    // Parse ISO 8601 duration format (PT1M30S = 90 seconds)
    const match = duration.match(/PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?/);
    if (!match) return 0;

    const hours = parseInt(match[1]) || 0;
    const minutes = parseInt(match[2]) || 0;
    const seconds = parseInt(match[3]) || 0;

    return hours * 3600 + minutes * 60 + seconds;
  }

  async searchChannels(query: string, maxResults = 10) {
    try {
      this.logger.log(`Searching for channels with query: ${query}`);
      const response = await axios.get(`${this.baseUrl}/search`, {
        params: {
          part: 'snippet',
          q: query,
          type: 'channel',
          maxResults,
          key: this.apiKey,
        },
      });

      if (!response.data.items || response.data.items.length === 0) {
        return [];
      }

      const channelIds = response.data.items.map((item: any) => item.snippet.channelId).join(',');

      // Batch fetch channel details to save quota and improve speed
      const channelsDetailsResponse = await axios.get(`${this.baseUrl}/channels`, {
        params: {
          part: 'snippet,statistics,contentDetails',
          id: channelIds,
          key: this.apiKey,
        },
      });

      const channelsDetails = channelsDetailsResponse.data.items || [];
      const channelsMap = new Map<string, any>(channelsDetails.map((c: any) => [c.id, c]));

      return response.data.items.map((item: any) => {
        const channelId = item.snippet.channelId;
        const detail = channelsMap.get(channelId);

        if (!detail) return null;

        return {
          channelId,
          channelName: detail.snippet.title,
          channelUrl: `https://www.youtube.com/channel/${channelId}`,
          thumbnail: detail.snippet.thumbnails.high.url,
          subscribers: parseInt(detail.statistics.subscriberCount) || 0,
          description: detail.snippet.description,
          uploadsPlaylistId: detail.contentDetails.relatedPlaylists.uploads,
        };
      }).filter((c: any) => c !== null);
    } catch (error) {
      this.logger.error('Error searching channels:', error);
      return [];
    }
  }

  async getChannelsByIds(channelIds: string[]): Promise<any[]> {
    try {
      if (!Array.isArray(channelIds) || channelIds.length === 0) return [];

      const uniqueIds = [...new Set(channelIds.filter(Boolean))];
      const channels: any[] = [];

      for (let i = 0; i < uniqueIds.length; i += 50) {
        const batch = uniqueIds.slice(i, i + 50);
        const response = await axios.get(`${this.baseUrl}/channels`, {
          params: {
            part: 'snippet,statistics,contentDetails',
            id: batch.join(','),
            key: this.apiKey,
          },
        });

        const items = response.data.items || [];
        channels.push(
          ...items.map((detail: any) => ({
            channelId: detail.id,
            channelName: detail.snippet.title,
            channelUrl: `https://www.youtube.com/channel/${detail.id}`,
            thumbnail:
              detail.snippet.thumbnails.high?.url ||
              detail.snippet.thumbnails.default?.url,
            subscribers: parseInt(detail.statistics.subscriberCount) || 0,
            description: detail.snippet.description || '',
            uploadsPlaylistId:
              detail.contentDetails?.relatedPlaylists?.uploads || '',
          })),
        );
      }

      return channels;
    } catch (error) {
      this.logger.error('Error fetching channels by ids:', error);
      return [];
    }
  }

  async searchRelatedVideoChannels(videoId: string, maxResults = 10): Promise<any[]> {
    try {
      if (!videoId) return [];

      const response = await axios.get(`${this.baseUrl}/search`, {
        params: {
          part: 'snippet',
          relatedToVideoId: videoId,
          type: 'video',
          maxResults,
          key: this.apiKey,
        },
      });

      const items = response.data.items || [];
      const seenChannelIds = new Set<string>();

      return items
        .map((item: any) => {
          const channelId = item?.snippet?.channelId;
          if (!channelId || seenChannelIds.has(channelId)) return null;
          seenChannelIds.add(channelId);

          const relatedVideoId = item?.id?.videoId;

          return {
            channelId,
            channelName: item?.snippet?.channelTitle || '',
            relatedVideoId,
            relatedVideoTitle: item?.snippet?.title || '',
            relatedVideoUrl: relatedVideoId
              ? `https://www.youtube.com/watch?v=${relatedVideoId}`
              : '',
            publishedAt: item?.snippet?.publishedAt
              ? new Date(item.snippet.publishedAt)
              : null,
          };
        })
        .filter((entry: any) => entry !== null);
    } catch (error) {
      this.logger.error(`Error searching related videos for ${videoId}:`, error);
      return [];
    }
  }

  async searchVideoChannels(
    query: string,
    maxResults = 15,
    shortOnly = false,
    order: 'relevance' | 'date' | 'viewCount' = 'relevance',
  ): Promise<any[]> {
    try {
      if (!query?.trim()) return [];

      const params: any = {
        part: 'snippet',
        q: query.trim(),
        type: 'video',
        maxResults,
        order,
        key: this.apiKey,
      };

      if (shortOnly) {
        // Not Shorts-only, but limits to shorter videos and improves topical precision.
        params.videoDuration = 'short';
      }

      const response = await axios.get(`${this.baseUrl}/search`, { params });
      const items = response.data.items || [];

      const channelMap = new Map<string, any>();

      items.forEach((item: any) => {
        const channelId = item?.snippet?.channelId;
        const videoId = item?.id?.videoId;
        if (!channelId) return;

        const existing = channelMap.get(channelId);
        if (existing) {
          existing.queryHits += 1;
          if (videoId) existing.videoIds.add(videoId);
          if (item?.snippet?.title) existing.videoTitles.add(item.snippet.title);
          return;
        }

        channelMap.set(channelId, {
          channelId,
          channelName: item?.snippet?.channelTitle || '',
          queryHits: 1,
          videoIds: new Set<string>(videoId ? [videoId] : []),
          videoTitles: new Set<string>(
            item?.snippet?.title ? [item.snippet.title] : [],
          ),
          sampleVideo: {
            videoId: videoId || '',
            title: item?.snippet?.title || '',
            videoUrl: videoId
              ? `https://www.youtube.com/watch?v=${videoId}`
              : '',
          },
        });
      });

      return Array.from(channelMap.values()).map((entry) => ({
        channelId: entry.channelId,
        channelName: entry.channelName,
        queryHits: entry.queryHits,
        videoIds: Array.from(entry.videoIds),
        videoTitles: Array.from(entry.videoTitles),
        sampleVideo: entry.sampleVideo,
      }));
    } catch (error) {
      this.logger.error(`Error searching video channels with query "${query}":`, error);
      return [];
    }
  }

  async searchSimilarChannels(
    channelName: string,
    channelId: string,
    maxResults = 10,
  ) {
    try {
      this.logger.log(
        'channelName',
        channelName,
        '-',
        channelId,
        'youtube api channel name search',
      );
      const params: any = {
        part: 'snippet',
        type: 'channel',
        maxResults,
        key: this.apiKey,
      };

      if (channelId) {
        params.relatedToVideoId = channelId; // Use relatedToVideoId for similarity if possible, though search similar channels isn't a direct API feature for channels
      } else {
        params.q = channelName;
      }

      const response = await axios.get(`${this.baseUrl}/search`, { params });

      const channels = await Promise.all(
        response.data.items.map(async (item: any) => {
          const channelInfo = await this.getChannelInfo(item.snippet.channelId);
          if (channelInfo.status) return null;

          return {
            channelId: item.snippet.channelId,
            channelName: item.snippet.title,
            channelUrl: `https://www.youtube.com/channel/${item.snippet.channelId}`,
            thumbnail: item.snippet.thumbnails.high.url,
            subscribers: channelInfo.subscribers,
            description: item.snippet.description,
          };
        }),
      );

      return channels.filter((c) => c !== null);
    } catch (error) {
      return SerializeHttpError(
        { error: error.message },
        HttpStatus.INTERNAL_SERVER_ERROR,
        CHANNEL_ANALYTICS_ERRORS.COMPETITOR_SEARCH_FAILED,
      );
    }
  }
}
