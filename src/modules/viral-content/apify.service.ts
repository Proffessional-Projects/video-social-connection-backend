import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { CONFIG } from 'src/constants/config.constant';
import { ApifyClient } from 'apify-client';

@Injectable()
export class ApifyService {
  private readonly client: ApifyClient;
  private readonly logger = new Logger(ApifyService.name, { timestamp: true });

  constructor(private readonly configService: ConfigService) {
    const token = this.configService.get<string>(CONFIG.APIFY_API_TOKEN);
    this.client = new ApifyClient({ token });
  }

  async getInstagramHashtagStats(niches: string[]) {
    try {
      const input = {
        urls_keywords: niches,
        sort_order: 'top',
        resultsLimit: 20,
        proxy_configuration: {
          useApifyProxy: true,
          apifyProxyGroups: ['RESIDENTIAL'],
          apifyProxyCountry: 'US',
        },
      };

      this.logger.log(
        `Fetching Instagram hashtag stats for niches: ${niches.join(', ')}`,
      );

      const run = await this.client
        .actor('scraper-engine/instagram-related-hashtag-stats-scraper')
        .call(input);

      const { items } = await this.client
        .dataset(run.defaultDatasetId)
        .listItems();

      this.logger.log('Hashtag stats items:', items.length);
      const hashtag_tag: string[] = [];
      // Extract hashtags from the results and map them to their source niches
      const hashtagsByNiche: Record<string, string[]> = {};

      items.forEach((item: any) => {
        hashtag_tag.push(item.url as unknown as string);
        const sourceHashtag = item.hashtag || item.name;
        const relatedHashtags = (item.relatedHashtags || [])
          .map((tag: any) => (typeof tag === 'string' ? tag : tag.name))
          .filter((tag: string) => tag && tag.length > 0);

        // Find which niche this hashtag belongs to
        const matchedNiche = niches.find(
          (niche) =>
            sourceHashtag?.toLowerCase().includes(niche.toLowerCase()) ||
            niche.toLowerCase().includes(sourceHashtag?.toLowerCase()),
        );

        if (matchedNiche) {
          if (!hashtagsByNiche[matchedNiche]) {
            hashtagsByNiche[matchedNiche] = [];
          }
          hashtagsByNiche[matchedNiche].push(...relatedHashtags);
        }
      });

      // Remove duplicates per niche
      Object.keys(hashtagsByNiche).forEach((niche) => {
        hashtagsByNiche[niche] = [...new Set(hashtagsByNiche[niche])];
      });

      this.logger.log(
        'Hashtags by niche:',
        Object.keys(hashtagsByNiche).map(
          (niche) => `${niche}: ${hashtagsByNiche[niche].length}`,
        ),
      );

      return { hashtagsByNiche, hashtag_tag };
    } catch (error) {
      this.logger.error('Error getting Instagram hashtag stats', error);
      return { hashtag_tag: [], hashtagsByNiche: {} };
    }
  }

  async getInstagramVideosByHashtagsMap(
    hashtag_tag: string[],
    niches: string[],
  ) {
    try {
      // Use the URLs directly
      const directUrls = hashtag_tag; // Limit total URLs

      if (directUrls.length === 0) {
        this.logger.log('No hashtags provided for Instagram scraping');
        return [];
      }

      this.logger.log('directUrls', directUrls.length, 'total URLs');

      const input = {
        directUrls,
        resultsLimit: 30,
        resultsType: 'reels',
        addParentData: false,
        scrapeReels: true,
        scrapePosts: true,
        onlyPostsWithVideo: true,
        proxy: {
          useApifyProxy: true,
          apifyProxyGroups: ['RESIDENTIAL'],
          apifyProxyCountry: 'US',
        },
      };

      this.logger.log(
        `Fetching Instagram videos for all hashtags (${directUrls.length} total)`,
      );

      const run = await this.client
        .actor('apify/instagram-scraper')
        .call(input);

      const { items } = await this.client
        .dataset(run.defaultDatasetId)
        .listItems();

      this.logger.log('Instagram videos fetched:', items.length);

      return items
        .filter((item: any) => item.type === 'Video')
        .map((item: any) => {
          // Extract the search hashtag from inputUrl (e.g., /explore/tags/education -> education)
          // This is the source of truth - the hashtag we searched for
          const inputHashtag = this.extractHashtagFromInstagramUrl(item.inputUrl);

          // Find which niche this hashtag maps to
          const matchedNiche = inputHashtag
            ? niches.find(
                (niche) =>
                  niche.toLowerCase() === inputHashtag.toLowerCase() ||
                  inputHashtag.toLowerCase().includes(niche.toLowerCase()) ||
                  niche.toLowerCase().includes(inputHashtag.toLowerCase()),
              )
            : null;

          const hashtags = item.hashtags || [];
          const searchText = [item.caption, ...hashtags]
            .join(' ')
            .toLowerCase();

          // Use the matched niche or the input hashtag - NEVER fall back to all niches
          const videoNiche = matchedNiche || inputHashtag || 'Unknown';
          const category = videoNiche;

          return {
            videoId: item.id,
            platform: 'instagram',
            niches: [videoNiche],
            title: item.caption?.substring(0, 100) || '',
            description: item.caption,
            thumbnail: item.displayUrl,
            videoUrl: item.videoUrl,
            url: item.url,
            contentType: 'video', // Instagram scraper returns videos
            width: item.dimensionsWidth,
            height: item.dimensionsHeight,
            duration: item.videoDuration || 0,
            views: item.videoPlayCount || item.videoViewCount || 0,
            likes: item.likesCount > 0 ? item.likesCount : 0,
            shares: 0,
            comments: item.commentsCount || 0,
            publishedAt: new Date(item.timestamp),
            category: category,
            location: item.locationName || null,
            region: null, // Would need additional logic to extract region
            authorName: item.ownerUsername || item.ownerFullName || '',
            authorUsername: item.ownerUsername,
            authorUrl: `https://www.instagram.com/${item.ownerUsername}`,
            authorAvatar: item.ownerAvatarUrl,
            authorId: item.ownerId,
            authorVerified: item.verified || false,
            authorFollowersCount: item.followersCount,
            hashtags: hashtags,
            mentions: item.mentions || [],
            musicArtist: item.musicInfo?.artist_name,
            musicTitle: item.musicInfo?.song_name,
            musicId: item.musicInfo?.audio_id,
            searchText: searchText,
            isSponsored: item.isSponsored || false,
            isAd: item.isAd || false,
            platformSpecificData: {
              shortCode: item.shortCode,
              locationId: item.locationId,
              reshareCount: item.reshareCount,
              inputHashtag: inputHashtag, // Store for debugging
            },
          };
        });
    } catch (error) {
      this.logger.error('Error getting Instagram videos:', error);
      return [];
    }
  }

  /**
   * Extract hashtag from Instagram explore URL
   * e.g., "https://www.instagram.com/explore/tags/education" -> "education"
   */
  private extractHashtagFromInstagramUrl(url: string): string | null {
    if (!url) return null;
    const match = url.match(/\/tags\/([^/?]+)/);
    return match ? match[1].toLowerCase() : null;
  }

  async getTikTokVideosByNiches(niches: string[]) {
    try {
      const input = {
        hashtags: niches,
        excludePinnedPosts: false,
        shouldDownloadAvatars: false,
        resultsPerPage: 30,
        maxProfilesPerQuery: 20,
        shouldDownloadVideos: false,
        shouldDownloadSubtitles: false,
        shouldDownloadCovers: false,
        searchType: 'top', // Fetch top/popular content instead of recent
        proxy: {
          useApifyProxy: true,
          apifyProxyGroups: ['RESIDENTIAL'],
          apifyProxyCountry: 'US',
        },
      };

      this.logger.log(
        `Fetching TikTok videos for niches: ${niches.join(', ')}`,
      );

      const run = await this.client
        .actor('clockworks/tiktok-scraper')
        .call(input);

      const { items } = await this.client
        .dataset(run.defaultDatasetId)
        .listItems();

      this.logger.log('TikTok videos fetched:', items.length);

      return items.map((item: any) => {
        // The 'input' or 'searchHashtag' field contains the search query (niche) that returned this video
        // This is the source of truth - use it instead of falling back to all niches
        const searchInputNiche = item.input || item.searchHashtag;

        const videoHashtags = item.hashtags?.map((h: any) => h.name) || [];
        const searchText = [item.text, ...videoHashtags]
          .join(' ')
          .toLowerCase();

        // Use the search input niche - NEVER fall back to all niches
        const videoNiche = searchInputNiche || 'Unknown';
        const category = videoNiche;
        const contentType = item.imagePost ? 'slideshow' : 'video';

        // Build viral content object, conditionally adding language field
        const viralContent: any = {
          videoId: item.id,
          platform: 'tiktok',
          niches: [videoNiche],
          title: item.text || '',
          description: item.text,
          thumbnail: item.videoMeta?.coverUrl,
          videoUrl: item.webVideoUrl,
          url: item.webVideoUrl,
          contentType: contentType,
          width: item.videoMeta?.width,
          height: item.videoMeta?.height,
          duration: item.videoMeta?.duration || 0,
          views: item.playCount || 0,
          likes: item.diggCount || 0,
          shares: item.shareCount || 0,
          comments: item.commentCount || 0,
          publishedAt: new Date(item.createTime * 1000),
          category: category,
          authorName: item.authorMeta?.nickName || item.authorMeta?.name || '',
          authorUsername: item.authorMeta?.name,
          authorUrl: item.authorMeta?.profileUrl,
          authorAvatar: item.authorMeta?.avatar,
          authorId: item.authorMeta?.id,
          authorVerified: item.authorMeta?.verified || false,
          authorFollowersCount: item.authorMeta?.fans,
          hashtags: videoHashtags,
          mentions: item.mentions || [],
          musicArtist: item.musicMeta?.musicAuthor,
          musicTitle: item.musicMeta?.musicName,
          musicId: item.musicMeta?.musicId,
          searchText: searchText,
          isAd: item.isAd || false,
          isSponsored: item.isSponsored || false,
          platformSpecificData: {
            collectCount: item.collectCount,
            repostCount: item.repostCount,
            searchHashtag: item.searchHashtag,
          },
        };

        // Only add language field if it's valid
        if (
          item.textLanguage &&
          ['en', 'es', 'fr', 'de', 'it', 'pt', 'ru', 'ja', 'ko', 'zh'].includes(
            item.textLanguage,
          )
        ) {
          viralContent.language = item.textLanguage;
        }

        return viralContent;
      });
    } catch (error) {
      this.logger.error('Error getting TikTok videos for niches:', error);
      return [];
    }
  }

  async getYouTubeVideosByNiches(niches: string[]) {
    try {
      // Hashtag-based search — this is how actual YouTube Shorts creators tag content.
      // More precise than generic keyword search which returns unrelated long-form videos.
      const NICHE_HASHTAGS: Record<string, string> = {
        Commentary: 'reactionvideo',
        Ranking: 'top10',
        Gaming: 'gamingshorts',
        Animation: 'animationmeme',
      };

      // Use YouTube hashtag explore pages — these surface trending Shorts using that hashtag
      const urlToNiche: Record<string, string> = {};
      const startUrls = niches.map((niche) => {
        const hashtag = NICHE_HASHTAGS[niche] ?? `${niche.toLowerCase()}shorts`;
        const url = `https://www.youtube.com/hashtag/${hashtag}`;
        urlToNiche[url] = niche;
        return { url };
      });

      const input = {
        maxResults: 30,
        startUrls,
        searchQueries: [],
        maxTotalChargeUsd: 3,
        proxy: {
          useApifyProxy: true,
          apifyProxyGroups: ['RESIDENTIAL'],
          apifyProxyCountry: 'US',
        },
      };

      this.logger.log(
        `Fetching YouTube Shorts for niches: ${niches.join(', ')} (${startUrls.length} URLs)`,
      );

      const run = await this.client
        .actor('streamers/youtube-scraper')
        .call(input, {
          maxTotalChargeUsd: 3,
        });

      const { items } = await this.client
        .dataset(run.defaultDatasetId)
        .listItems();

      this.logger.log('YouTube items fetched:', items.length);

      // Filter out ghost/status entries (no id, or url is a /results page)
      const validItems = items.filter(
        (item: any) => item.id && item.url && !item.url.includes('/results'),
      );
      this.logger.log(`Valid YouTube Shorts items: ${validItems.length}`);

      return validItems.map((item: any) => {
        // item.input contains the source URL the scraper used.
        // Match it back to a niche by finding which hashtag URL it came from.
        const searchInputNiche =
          Object.entries(urlToNiche).find(([url]) =>
            item.input?.includes(url),
          )?.[1] ??
          Object.entries(NICHE_HASHTAGS).find(([, hashtag]) =>
            item.input?.toLowerCase().includes(hashtag.toLowerCase()),
          )?.[0] ?? 'Unknown';

        // Parse duration — scraper may return a number (seconds) or "MM:SS"/"HH:MM:SS" string
        const durationSeconds = item.duration
          ? typeof item.duration === 'number'
            ? item.duration
            : String(item.duration)
                .split(':')
                .reverse()
                .reduce(
                  (acc: number, val: string, idx: number) =>
                    acc + parseInt(val || '0') * Math.pow(60, idx),
                  0,
                )
          : 0;

        const hashtags =
          item.descriptionLinks?.map((l: any) => l.text?.replace('#', '')) ||
          [];
        const searchText = [item.title, item.text, ...hashtags]
          .join(' ')
          .toLowerCase();

        // Use the search input niche - NEVER fall back to all niches
        const videoNiche = searchInputNiche || 'Unknown';
        const category = videoNiche;

        // Resolve videoId: prefer item.id, fall back to extracting from URL
        const ytUrl = item.url || '';
        const ytIdFromUrl =
          ytUrl.match(/[?&]v=([^&]+)/)?.[1] ||
          ytUrl.match(/\/shorts\/([^/?]+)/)?.[1] ||
          ytUrl.match(/youtu\.be\/([^/?]+)/)?.[1];
        const resolvedVideoId = item.id || ytIdFromUrl;
        const resolvedVideoUrl =
          item.url ||
          (resolvedVideoId
            ? `https://www.youtube.com/watch?v=${resolvedVideoId}`
            : undefined);

        return {
          videoId: resolvedVideoId,
          platform: 'youtube',
          niches: [videoNiche],
          title: item.title || item.text?.substring(0, 100),
          description: item.text || '',
          thumbnail: item.thumbnailUrl || item.thumbnail,
          videoUrl: resolvedVideoUrl,
          url: resolvedVideoUrl,
          contentType: 'video',
          width: null, // YouTube API doesn't provide dimensions
          height: null,
          duration: durationSeconds,
          views: item.viewCount || 0,
          likes: item.likes || 0,
          shares: 0,
          comments: item.commentsCount || 0,
          publishedAt: item.date ? new Date(item.date) : new Date(),
          category: category,
          location: null,
          region: null, // Would need additional logic to extract region
          authorName: item.channelName || item.channelTitle,
          authorUsername: item.channelUsername,
          authorUrl:
            item.channelUrl ||
            `https://www.youtube.com/channel/${item.channelId}`,
          authorAvatar: item.channelThumbnail,
          authorId: item.channelId,
          authorVerified: item.verified || false,
          authorFollowersCount: item.numberOfSubscribers,
          hashtags: hashtags,
          mentions: [], // YouTube API doesn't provide mentions
          musicArtist: null, // YouTube API doesn't provide music info
          musicTitle: null,
          musicId: null,
          searchText: searchText,
          isSponsored: item.isPaidContent || false,
          isAd: false,
          platformSpecificData: {
            isMonetized: item.isMonetized,
            isMembersOnly: item.isMembersOnly,
            commentsTurnedOff: item.commentsTurnedOff,
            translatedTitle: item.translatedTitle,
            translatedText: item.translatedText,
          },
        };
      });
    } catch (error) {
      this.logger.error('Error getting YouTube videos for niches:', error);
      return [];
    }
  }

  /**
   * Scrape a YouTube channel to get video data, metrics and keywords
   * Used for competitor finder feature
   */
  async scrapeYouTubeChannel(channelUrl: string): Promise<{
    channelData: any;
    videos: any[];
  } | null> {
    try {
      this.logger.log(`Scraping YouTube channel: ${channelUrl}`);

      const input = {
        startUrls: [{ url: channelUrl }],
        maxResults: 30,
        maxResultsShorts: 20,
        maxTotalChargeUsd: 1,
        proxy: {
          useApifyProxy: true,
          apifyProxyGroups: ['RESIDENTIAL'],
          apifyProxyCountry: 'US',
        },
      };

      const run = await this.client
        .actor('streamers/youtube-scraper')
        .call(input, {
          maxTotalChargeUsd: 1,
        });

      const { items } = await this.client
        .dataset(run.defaultDatasetId)
        .listItems();

      this.logger.log(`Scraped ${items.length} items from channel`);

      if (items.length === 0) {
        return null;
      }

      // Log the first item to debug what fields are available
      const firstVideo = items[0] as any;
      this.logger.log(`First video fields: ${Object.keys(firstVideo).join(', ')}`);
      this.logger.log(`Channel data in first video: channelId=${firstVideo.channelId}, channelName=${firstVideo.channelName}, subscribers=${firstVideo.numberOfSubscribers}`);

      // Try to find subscriber count from any video that has it
      let subscribers = 0;
      let channelId = '';
      let channelName = '';
      let channelThumbnail = '';

      for (const item of items as any[]) {
        // Try various field names the scraper might use
        if (!channelId && item.channelId) channelId = item.channelId;
        if (!channelName && (item.channelName || item.channelTitle)) {
          channelName = item.channelName || item.channelTitle;
        }
        if (!channelThumbnail && item.channelThumbnail) channelThumbnail = item.channelThumbnail;

        // Try to get subscriber count from various possible fields
        const subCount = item.numberOfSubscribers ||
                        item.subscriberCount ||
                        item.channelSubscribers ||
                        this.parseSubscriberText(item.subscriberCountText);
        if (subCount && subCount > subscribers) {
          subscribers = subCount;
        }
      }

      // Derive channel URL - prefer the original input URL if it's a proper channel URL
      let derivedChannelUrl = channelUrl;
      if (channelId && !channelUrl.includes(channelId)) {
        // If we have a handle URL like /@PursuitofWonder, keep it
        // Otherwise construct from channelId
        if (!channelUrl.includes('/@')) {
          derivedChannelUrl = `https://www.youtube.com/channel/${channelId}`;
        }
      }

      const channelData = {
        channelId: channelId || this.extractChannelIdFromUrl(channelUrl),
        channelName: channelName || this.extractChannelNameFromUrl(channelUrl),
        channelUrl: derivedChannelUrl,
        subscribers,
        channelThumbnail,
      };

      this.logger.log(`Extracted channel data: ${JSON.stringify(channelData)}`);

      // Map videos with relevant data
      const videos = items.map((item: any) => ({
        videoId: item.id,
        title: item.title || '',
        description: item.text || '',
        views: item.viewCount || 0,
        likes: item.likes || 0,
        comments: item.commentsCount || 0,
        publishedAt: item.date ? new Date(item.date) : new Date(),
        tags: item.tags || [],
        thumbnail: item.thumbnailUrl || item.thumbnail,
        duration: item.duration,
      }));

      return { channelData, videos };
    } catch (error) {
      this.logger.error('Error scraping YouTube channel:', error);
      return null;
    }
  }

  /**
   * Parse subscriber count from text like "3.38M subscribers"
   */
  private parseSubscriberText(text: string | undefined): number {
    if (!text) return 0;
    const match = text.match(/^([\d.]+)([KMB])?/i);
    if (!match) return 0;

    let num = parseFloat(match[1]);
    const suffix = match[2]?.toUpperCase();

    if (suffix === 'K') num *= 1000;
    else if (suffix === 'M') num *= 1000000;
    else if (suffix === 'B') num *= 1000000000;

    return Math.round(num);
  }

  /**
   * Extract channel ID from URL
   */
  private extractChannelIdFromUrl(url: string): string {
    // Match /channel/UC... pattern
    const channelMatch = url.match(/\/channel\/(UC[a-zA-Z0-9_-]+)/);
    if (channelMatch) return channelMatch[1];

    // For handle URLs, we can't get the ID directly
    return '';
  }

  /**
   * Extract channel name from URL (from handle)
   */
  private extractChannelNameFromUrl(url: string): string {
    // Match /@handle pattern
    const handleMatch = url.match(/\/@([a-zA-Z0-9_-]+)/);
    if (handleMatch) return handleMatch[1];
    return 'Unknown Channel';
  }

  /**
   * Search for YouTube channels by keywords
   * Used for competitor finder feature
   */
  async searchYouTubeChannelsByKeywords(
    keywords: string[],
    maxResults = 20,
    channelName?: string,
    niches?: string[],
    nicheSearchTerms?: string[],
  ): Promise<any[]> {
    try {
      this.logger.log(`Searching YouTube channels with keywords: ${keywords.join(', ')}, niches: ${niches?.join(', ')}`);

      const searchQueries: string[] = [];
      const topKeywords = keywords.slice(0, 6);

      // 1. Curated niche search terms (highest priority — clean, pre-built queries per niche)
      // These bypass noisy extracted keywords for clickbait-title channels.
      if (nicheSearchTerms?.length) {
        searchQueries.push(...nicheSearchTerms.slice(0, 6));
      } else if (niches?.length) {
        // Fallback: build from niche names if no curated terms provided
        niches.slice(0, 2).forEach(niche => {
          searchQueries.push(`${niche} shorts`);
          if (topKeywords[0]) searchQueries.push(`${niche} ${topKeywords[0]} shorts`);
        });
      }

      // 2. Supplementary keyword queries — only top 2 keywords to limit noise
      if (topKeywords.length >= 2) {
        const q = `${topKeywords[0]} ${topKeywords[1]} shorts`;
        if (!searchQueries.includes(q)) searchQueries.push(q);
      }

      this.logger.log(`Generated search queries: ${searchQueries.join(' | ')}`);

      const numQueries = Math.min(searchQueries.length, 8);
      const input = {
        searchQueries: searchQueries.slice(0, 8), // Limit to 8 queries
        maxResults: Math.ceil(maxResults / numQueries),
        maxResultsShorts: Math.ceil(maxResults / numQueries), // Include shorts results
        sortBy: 'relevance',
        maxTotalChargeUsd: 1,
        proxy: {
          useApifyProxy: true,
          apifyProxyGroups: ['RESIDENTIAL'],
          apifyProxyCountry: 'US',
        },
      };

      const run = await this.client
        .actor('streamers/youtube-scraper')
        .call(input, {
          maxTotalChargeUsd: 1,
        });

      const { items } = await this.client
        .dataset(run.defaultDatasetId)
        .listItems();

      this.logger.log(`Found ${items.length} videos from keyword search`);

      // Extract unique channels from the videos with better data extraction
      const channelMap = new Map<string, any>();

      items.forEach((item: any) => {
        const channelId = item.channelId;
        if (channelId && !channelMap.has(channelId)) {
          // Try to get subscriber count from various fields
          const subscribers = item.numberOfSubscribers ||
                             item.subscriberCount ||
                             item.channelSubscribers ||
                             this.parseSubscriberText(item.subscriberCountText) ||
                             0;

          channelMap.set(channelId, {
            channelId,
            channelName: item.channelName || item.channelTitle,
            channelUrl: item.channelUrl || `https://www.youtube.com/channel/${channelId}`,
            subscribers,
            channelThumbnail: item.channelThumbnail,
            sampleVideo: {
              title: item.title,
              views: item.viewCount || 0,
              likes: item.likes || 0,
              duration: item.duration, // used for content-type (shorts vs long-form) detection
            },
          });
        } else if (channelId) {
          // Update with better subscriber data if we found one with more info
          const existing = channelMap.get(channelId);
          const newSubs = item.numberOfSubscribers ||
                         item.subscriberCount ||
                         this.parseSubscriberText(item.subscriberCountText) ||
                         0;
          if (newSubs > (existing.subscribers || 0)) {
            existing.subscribers = newSubs;
          }
        }
      });

      return Array.from(channelMap.values());
    } catch (error) {
      this.logger.error('Error searching YouTube channels:', error);
      return [];
    }
  }

  /**
   * Search TikTok videos by custom keyword (for on-demand custom search)
   * Uses search queries instead of predefined hashtags
   */
  async getTikTokVideosByKeyword(keyword: string): Promise<any[]> {
    try {
      const input = {
        searchQueries: [keyword],
        excludePinnedPosts: false,
        shouldDownloadAvatars: false,
        resultsPerPage: 10,
        maxProfilesPerQuery: 10,
        shouldDownloadVideos: false,
        shouldDownloadSubtitles: false,
        shouldDownloadCovers: false,
        searchType: 'top', // Fetch top/popular content instead of recent
        proxy: {
          useApifyProxy: true,
          apifyProxyGroups: ['RESIDENTIAL'],
          apifyProxyCountry: 'US',
        },
      };

      this.logger.log(`Fetching TikTok videos for keyword: ${keyword}`);

      const run = await this.client
        .actor('clockworks/tiktok-scraper')
        .call(input);

      const { items } = await this.client
        .dataset(run.defaultDatasetId)
        .listItems();

      this.logger.log(`TikTok keyword search fetched: ${items.length} videos`);

      return items.map((item: any) => {
        const videoHashtags = item.hashtags?.map((h: any) => h.name) || [];
        const searchText = [item.text, ...videoHashtags]
          .join(' ')
          .toLowerCase();

        const contentType = item.imagePost ? 'slideshow' : 'video';

        return {
          videoId: item.id,
          platform: 'tiktok',
          niches: [keyword], // Use the search keyword as the niche
          title: item.text || '',
          description: item.text,
          thumbnail: item.videoMeta?.coverUrl,
          videoUrl: item.webVideoUrl,
          url: item.webVideoUrl,
          contentType: contentType,
          width: item.videoMeta?.width,
          height: item.videoMeta?.height,
          duration: item.videoMeta?.duration || 0,
          views: item.playCount || 0,
          likes: item.diggCount || 0,
          shares: item.shareCount || 0,
          comments: item.commentCount || 0,
          publishedAt: new Date(item.createTime * 1000),
          category: keyword,
          authorName: item.authorMeta?.nickName || item.authorMeta?.name || '',
          authorUsername: item.authorMeta?.name,
          authorUrl: item.authorMeta?.profileUrl,
          authorAvatar: item.authorMeta?.avatar,
          authorId: item.authorMeta?.id,
          authorVerified: item.authorMeta?.verified || false,
          authorFollowersCount: item.authorMeta?.fans,
          hashtags: videoHashtags,
          mentions: item.mentions || [],
          musicArtist: item.musicMeta?.musicAuthor,
          musicTitle: item.musicMeta?.musicName,
          musicId: item.musicMeta?.musicId,
          searchText: searchText,
          isAd: item.isAd || false,
          isSponsored: item.isSponsored || false,
        };
      });
    } catch (error) {
      this.logger.error(`Error getting TikTok videos for keyword "${keyword}":`, error);
      return [];
    }
  }

  /**
   * Search Instagram videos by custom hashtag (for on-demand custom search)
   * Converts keyword to hashtag format
   */
  async getInstagramVideosByHashtag(keyword: string): Promise<any[]> {
    try {
      // Convert keyword to hashtag format (remove spaces, lowercase)
      const normalizedHashtag = keyword.replace(/\s+/g, '').toLowerCase();
      const hashtagUrl = `https://www.instagram.com/explore/tags/${normalizedHashtag}/`;

      const input = {
        directUrls: [hashtagUrl],
        resultsLimit: 10,
        resultsType: 'reels',
        addParentData: false,
        scrapeReels: true,
        scrapePosts: true,
        onlyPostsWithVideo: true,
        proxy: {
          useApifyProxy: true,
          apifyProxyGroups: ['RESIDENTIAL'],
          apifyProxyCountry: 'US',
        },
      };

      this.logger.log(`Fetching Instagram videos for hashtag: ${normalizedHashtag}`);

      const run = await this.client
        .actor('apify/instagram-scraper')
        .call(input);

      const { items } = await this.client
        .dataset(run.defaultDatasetId)
        .listItems();

      this.logger.log(`Instagram hashtag search fetched: ${items.length} videos`);

      return items
        .filter((item: any) => item.type === 'Video')
        .map((item: any) => {
          const hashtags = item.hashtags || [];
          const searchText = [item.caption, ...hashtags]
            .join(' ')
            .toLowerCase();

          return {
            videoId: item.id,
            platform: 'instagram',
            niches: [keyword], // Use the original keyword as the niche
            title: item.caption?.substring(0, 100) || '',
            description: item.caption,
            thumbnail: item.displayUrl,
            videoUrl: item.videoUrl,
            url: item.url,
            contentType: 'video',
            width: item.dimensionsWidth,
            height: item.dimensionsHeight,
            duration: item.videoDuration || 0,
            views: item.videoPlayCount || item.videoViewCount || 0,
            likes: item.likesCount > 0 ? item.likesCount : 0,
            shares: 0,
            comments: item.commentsCount || 0,
            publishedAt: new Date(item.timestamp),
            category: keyword,
            location: item.locationName || null,
            region: null,
            authorName: item.ownerUsername || item.ownerFullName || '',
            authorUsername: item.ownerUsername,
            authorUrl: `https://www.instagram.com/${item.ownerUsername}`,
            authorAvatar: item.ownerAvatarUrl,
            authorId: item.ownerId,
            authorVerified: item.verified || false,
            authorFollowersCount: item.followersCount,
            hashtags: hashtags,
            mentions: item.mentions || [],
            musicArtist: item.musicInfo?.artist_name,
            musicTitle: item.musicInfo?.song_name,
            musicId: item.musicInfo?.audio_id,
            searchText: searchText,
            isSponsored: item.isSponsored || false,
            isAd: item.isAd || false,
          };
        });
    } catch (error) {
      this.logger.error(`Error getting Instagram videos for hashtag "${keyword}":`, error);
      return [];
    }
  }

  /**
   * Search YouTube videos by custom keyword (for on-demand custom search)
   */
  async getYouTubeVideosByKeyword(keyword: string): Promise<any[]> {
    try {
      const input = {
        maxResults: 0,
        maxResultsShorts: 10,
        sortBy: 'relevance',
        dateFilter: 'month', // Last month for more recent content
        searchQueries: [keyword],
        sortingOrder: 'views',
        startUrls: [],
        maxTotalChargeUsd: 1,
        proxy: {
          useApifyProxy: true,
          apifyProxyGroups: ['RESIDENTIAL'],
          apifyProxyCountry: 'US',
        },
      };

      this.logger.log(`Fetching YouTube videos for keyword: ${keyword}`);

      const run = await this.client
        .actor('streamers/youtube-scraper')
        .call(input, {
          maxTotalChargeUsd: 1,
        });

      const { items } = await this.client
        .dataset(run.defaultDatasetId)
        .listItems();

      this.logger.log(`YouTube keyword search fetched: ${items.length} videos`);

      return items.map((item: any) => {
        // Parse duration — scraper may return a number (seconds) or "MM:SS"/"HH:MM:SS" string
        const durationSeconds = item.duration
          ? typeof item.duration === 'number'
            ? item.duration
            : String(item.duration)
                .split(':')
                .reverse()
                .reduce(
                  (acc: number, val: string, idx: number) =>
                    acc + parseInt(val || '0') * Math.pow(60, idx),
                  0,
                )
          : 0;

        const hashtags =
          item.descriptionLinks?.map((l: any) => l.text?.replace('#', '')) || [];
        const searchText = [item.title, item.text, ...hashtags]
          .join(' ')
          .toLowerCase();

        return {
          videoId: item.id,
          platform: 'youtube',
          niches: [keyword], // Use the search keyword as the niche
          title: item.title || '',
          description: item.text || '',
          thumbnail: item.thumbnailUrl || item.thumbnail,
          videoUrl: item.url || `https://www.youtube.com/watch?v=${item.id}`,
          url: item.url || `https://www.youtube.com/watch?v=${item.id}`,
          contentType: 'video',
          width: null,
          height: null,
          duration: durationSeconds,
          views: item.viewCount || 0,
          likes: item.likes || 0,
          shares: 0,
          comments: item.commentsCount || 0,
          publishedAt: item.date ? new Date(item.date) : new Date(),
          category: keyword,
          location: null,
          region: null,
          authorName: item.channelName || item.channelTitle,
          authorUsername: item.channelUsername,
          authorUrl:
            item.channelUrl ||
            `https://www.youtube.com/channel/${item.channelId}`,
          authorAvatar: item.channelThumbnail,
          authorId: item.channelId,
          authorVerified: item.verified || false,
          authorFollowersCount: item.numberOfSubscribers,
          hashtags: hashtags,
          mentions: [],
          musicArtist: null,
          musicTitle: null,
          musicId: null,
          searchText: searchText,
          isSponsored: item.isPaidContent || false,
          isAd: false,
        };
      });
    } catch (error) {
      this.logger.error(`Error getting YouTube videos for keyword "${keyword}":`, error);
      return [];
    }
  }

  /**
   * Fetch YouTube Shorts using niche-specific search queries.
   * startUrls with trending/explore pages are not supported by streamers/youtube-scraper.
   * Delegates to getYouTubeVideosByNiches which has proper query expansion + niche mapping.
   */
  async getYouTubeTrendingShorts(niches: string[]): Promise<any[]> {
    return this.getYouTubeVideosByNiches(niches);
  }

}



