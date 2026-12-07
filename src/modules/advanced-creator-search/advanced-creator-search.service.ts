import { Injectable, HttpStatus, Logger } from '@nestjs/common';
import { YouTubeApiService } from '../channel-analytics/youtube-api.service';
import {
    SerializeHttpResponse,
    SerializeHttpError,
} from 'src/utils/serializer';
import {
    AdvancedCreatorSearchFiltersDto,
    CreatorSortBy,
} from './dto/advanced-creator-search-filters.dto';

@Injectable()
export class AdvancedCreatorSearchService {
    private readonly logger = new Logger(AdvancedCreatorSearchService.name, {
        timestamp: true,
    });

    constructor(private readonly youtubeApiService: YouTubeApiService) { }

    async searchCreators(filters: AdvancedCreatorSearchFiltersDto) {
        try {
            this.logger.log('Searching for creators with filters:', filters);

            const {
                niche,
                minSubscribers,
                maxSubscribers,
                minAvgViews,
                minUploadFrequency,
                maxUploadFrequency,
                sortBy,
                maxResults,
            } = filters;

            // 1. Discovery: Faceless-specific multi-query strategy for broader channel pool
            const queries = this.buildSearchQueries(niche || 'YouTube Shorts');

            // Build search calls: 1 channel search + 1 video search per query, capped at MAX_SEARCH_CALLS
            const MAX_SEARCH_CALLS = 10;
            const searchCalls: Array<Promise<any[]>> = [];
            for (const q of queries) {
                if (searchCalls.length >= MAX_SEARCH_CALLS) break;
                searchCalls.push(
                    this.youtubeApiService.searchChannels(q, 50).catch(() => []),
                );
                if (searchCalls.length >= MAX_SEARCH_CALLS) break;
                searchCalls.push(
                    this.youtubeApiService.searchVideoChannels(q, 50, true).catch(() => []),
                );
            }

            const allResults = await Promise.all(searchCalls);

            // Separate channel-search results (even indices) from video-search results (odd indices)
            const channelResults: any[] = [];
            const videoResults: any[] = [];
            for (let idx = 0; idx < allResults.length; idx++) {
                const arr = Array.isArray(allResults[idx]) ? allResults[idx] : [];
                if (idx % 2 === 0) channelResults.push(...arr);
                else videoResults.push(...arr);
            }
            const recentResults: any[] = [];

            // Use channel search as primary; fall back gracefully if any fails
            const primaryResults = Array.isArray(channelResults) ? channelResults : [];
            const videoChannels = Array.isArray(videoResults) ? videoResults : [];
            const recentChannels = Array.isArray(recentResults) ? recentResults : [];

            if (primaryResults.length === 0 && videoChannels.length === 0 && recentChannels.length === 0) {
                return SerializeHttpResponse(
                    { creators: [], totalFound: 0, totalProcessed: 0 },
                    HttpStatus.OK,
                    'No channels found for the given niche',
                );
            }

            // Deduplicate by channelId — channel search results already have full details
            const channelMap = new Map<string, any>();
            for (const ch of primaryResults) {
                channelMap.set(ch.channelId, ch);
            }

            // Collect net-new channel IDs from video + recent searches that need hydration
            const newChannelIds = [...videoChannels, ...recentChannels]
                .map((vc) => vc.channelId)
                .filter((id) => id && !channelMap.has(id))
                .filter((id, i, arr) => arr.indexOf(id) === i);

            // Hydrate net-new channels via getChannelsByIds (1 quota unit per 50)
            if (newChannelIds.length > 0) {
                const hydrated = await this.youtubeApiService.getChannelsByIds(newChannelIds);
                if (Array.isArray(hydrated)) {
                    for (const ch of hydrated) {
                        channelMap.set(ch.channelId, ch);
                    }
                }
            }

            const searchResults = Array.from(channelMap.values());

            // 2. Early subscriber filtering — skip channels outside range before expensive API calls
            const eligibleChannels = searchResults.filter((ch) => {
                if (minSubscribers !== undefined && ch.subscribers < minSubscribers) return false;
                if (maxSubscribers !== undefined && ch.subscribers > maxSubscribers) return false;
                return true;
            });

            this.logger.log(
                `Discovery: ${searchResults.length} channels found, ${eligibleChannels.length} within subscriber range`,
            );

            // 3. Metric Collection & Deep Analysis
            // Process channels in parallel batches for speed, with delays between batches for rate limiting
            const BATCH_SIZE = 5;
            const creators: any[] = [];
            const errors: Array<{ channelId: string; channelName: string; error: string }> = [];

            for (let i = 0; i < eligibleChannels.length; i += BATCH_SIZE) {
                const batch = eligibleChannels.slice(i, i + BATCH_SIZE);

                const batchResults = await Promise.all(
                    batch.map(async (channel) => {
                        try {
                            const { channelId, channelName, subscribers, uploadsPlaylistId } = channel;

                            const SAMPLE_SIZE = 30;
                            const recentVideos: any[] = await this.youtubeApiService.getRecentVideos(
                                uploadsPlaylistId,
                                SAMPLE_SIZE,
                            );

                            if (!Array.isArray(recentVideos) || recentVideos.length === 0) {
                                return { error: { channelId, channelName, error: 'No videos found' } };
                            }

                            const shorts = recentVideos.filter((v) => v.duration < 60);

                            const avgViews =
                                shorts.length > 0
                                    ? Math.round(
                                        shorts.reduce((sum, s) => sum + s.views, 0) / shorts.length,
                                    )
                                    : 0;

                            const lastUpload = recentVideos[0]?.publishedAt;
                            const uploadFreq = this.calculateUploadFrequency(recentVideos);

                            return {
                                creator: {
                                    channelId: channel.channelId,
                                    channelName: channel.channelName,
                                    niche: niche || 'General',
                                    avgViews,
                                    subscribers,
                                    growth: null,
                                    lastUpload: this.formatLastUpload(lastUpload),
                                    channelUrl: channel.channelUrl,
                                    thumbnail: channel.thumbnail,
                                    uploadFrequency: uploadFreq,
                                    publishedAtDate: lastUpload,
                                },
                            };
                        } catch (error) {
                            this.logger.error(
                                `Error processing channel ${channel.channelId}:`,
                                error,
                            );
                            return {
                                error: {
                                    channelId: channel.channelId,
                                    channelName: channel.channelName,
                                    error: error.message || 'Unknown error',
                                },
                            };
                        }
                    }),
                );

                for (const result of batchResults) {
                    if (result.creator) creators.push(result.creator);
                    if (result.error) errors.push(result.error);
                }

                // Rate limiting: 200ms delay between batches to avoid quota exhaustion
                if (i + BATCH_SIZE < eligibleChannels.length) {
                    await this.delay(200);
                }
            }

            // 4. Filtering (subscriber filters already applied early; kept here for remaining filters)
            let filteredCreators = creators.filter((c) => {
                if (!c) return false;

                if (minSubscribers !== undefined && c.subscribers < minSubscribers)
                    return false;
                if (maxSubscribers !== undefined && c.subscribers > maxSubscribers)
                    return false;
                if (minAvgViews !== undefined && c.avgViews < minAvgViews) return false;
                if (minUploadFrequency !== undefined && c.uploadFrequency < minUploadFrequency)
                    return false;
                if (maxUploadFrequency !== undefined && c.uploadFrequency > maxUploadFrequency)
                    return false;

                return true;
            });

            // 5. Sorting
            filteredCreators = this.sortCreators(filteredCreators, sortBy || CreatorSortBy.AVERAGE_VIEWS);

            // 6. Limit results to maxResults
            const limitedCreators = filteredCreators.slice(0, maxResults || 10);

            return SerializeHttpResponse(
                {
                    creators: limitedCreators,
                    totalFound: limitedCreators.length,
                    totalProcessed: creators.length,
                    errors: errors.length > 0 ? errors : undefined,
                },
                HttpStatus.OK,
                'Creators found successfully',
            );
        } catch (error) {
            this.logger.error('Error in searchCreators:', error);
            return SerializeHttpError(
                null,
                HttpStatus.INTERNAL_SERVER_ERROR,
                error.message,
            );
        }
    }

    /**
     * Build faceless-specific search queries for a given niche.
     * Returns 4-6 queries optimized for finding faceless shorts creators.
     */
    private buildSearchQueries(niche: string): string[] {
        const queries = [
            `${niche} faceless shorts`,
            `${niche} shorts no face`,
            `${niche} text to speech shorts`,
            `${niche} AI voiceover shorts`,
        ];

        // Niches where compilations / tips queries add value (less face-heavy)
        const compilationNiches = [
            'gaming', 'tech', 'gadgets', 'education', 'music',
            'business', 'art', 'design',
        ];
        const lower = niche.toLowerCase();
        if (compilationNiches.some((n) => lower.includes(n))) {
            queries.push(`${niche} shorts compilation`);
            queries.push(`${niche} shorts tips`);
        }

        return queries;
    }

    /**
     * Calculate upload frequency as uploads per day
     * @returns number of uploads per day (rounded to 2 decimal places)
     */
    private calculateUploadFrequency(videos: any[]): number {
        if (videos.length < 2) return 0;

        const last = new Date(videos[0].publishedAt).getTime();
        const first = new Date(videos[videos.length - 1].publishedAt).getTime();
        const diffDays = (last - first) / (1000 * 60 * 60 * 24);

        // Handle edge case where all videos are on the same day
        if (diffDays === 0) return videos.length;

        const uploadsPerDay = (videos.length - 1) / diffDays;
        return Math.round(uploadsPerDay * 100) / 100; // Round to 2 decimal places
    }

    private formatLastUpload(date: Date): string {
        if (!date) return 'Unknown';
        const now = new Date().getTime();
        const diff = now - new Date(date).getTime();
        const hours = Math.floor(diff / (1000 * 60 * 60));

        if (hours < 24) return `${hours} hours ago`;
        const days = Math.floor(hours / 24);
        return `${days} days ago`;
    }

    private sortCreators(creators: any[], sortBy: CreatorSortBy): any[] {
        const sorted = [...creators];
        switch (sortBy) {
            case CreatorSortBy.AVERAGE_VIEWS:
                return sorted.sort((a, b) => b.avgViews - a.avgViews);
            case CreatorSortBy.SUBSCRIBERS:
                return sorted.sort((a, b) => b.subscribers - a.subscribers);
            case CreatorSortBy.LAST_UPLOAD:
                return sorted.sort(
                    (a, b) =>
                        new Date(b.publishedAtDate).getTime() -
                        new Date(a.publishedAtDate).getTime(),
                );
            default:
                return sorted;
        }
    }

    /**
     * Helper method to introduce delay for rate limiting
     */
    private delay(ms: number): Promise<void> {
        return new Promise((resolve) => setTimeout(resolve, ms));
    }
}
