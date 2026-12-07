import { Injectable, Logger } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import {
    BackgroundJob,
    BackgroundJobDocument,
    BackgroundJobStatus,
} from '../schemas/background-job.schema';
import { BackgroundJobsGateway } from '../background-jobs.gateway';
import { CHANNEL_ANALYZER_PROGRESS } from '../constants/events';
import { ChannelAnalysis } from '../../channel-analytics/channel-analysis.schema';
import { YouTubeApiService } from '../../channel-analytics/youtube-api.service';

export interface ChannelAnalyzerPayload {
    channelUrl: string;
    from?: string;
    to?: string;
}

@Injectable()
export class ChannelAnalyzerProcessor {
    private readonly logger = new Logger(ChannelAnalyzerProcessor.name);

    constructor(
        @InjectModel(BackgroundJob.name)
        private readonly jobModel: Model<BackgroundJobDocument>,
        @InjectModel(ChannelAnalysis.name)
        private readonly channelAnalysisModel: Model<ChannelAnalysis>,
        private readonly gateway: BackgroundJobsGateway,
        private readonly youtubeApiService: YouTubeApiService,
    ) { }

    /**
     * Process a channel analyzer job
     */
    async process(job: BackgroundJobDocument): Promise<void> {
        const userId = job.userId.toString();
        const jobId = job._id.toString();
        const payload = job.payload as ChannelAnalyzerPayload;

        try {
            this.logger.log(`Processing channel analyzer job ${jobId} for user ${userId}`);

            const { channelUrl, from, to } = payload;

            // Step 1: Extract channel ID (10%)
            await this.updateProgress(job, CHANNEL_ANALYZER_PROGRESS.EXTRACTING_CHANNEL_ID);

            const channelId = this.youtubeApiService.extractChannelId(channelUrl);
            this.logger.log(`Extracted channel ID: ${channelId}`);

            // Step 2: Fetch channel info (25%)
            await this.updateProgress(job, CHANNEL_ANALYZER_PROGRESS.FETCHING_CHANNEL_INFO);

            const channelInfo = await this.youtubeApiService.getChannelInfo(channelId);

            // Check if channelInfo is an error response
            if (channelInfo.status) {
                throw new Error(channelInfo.message || 'Failed to fetch channel information');
            }

            this.logger.log(`Channel info fetched: ${channelInfo.channelName}`);

            // Step 3: Fetch shorts videos (40%)
            await this.updateProgress(job, CHANNEL_ANALYZER_PROGRESS.FETCHING_SHORTS);

            const shorts = await this.youtubeApiService.getChannelShorts(
                channelInfo.uploadsPlaylistId,
                100,
            );

            if (!Array.isArray(shorts)) {
                throw new Error('Failed to fetch channel shorts');
            }

            if (shorts.length === 0) {
                throw new Error('No shorts found for this channel');
            }

            this.logger.log(`Fetched ${shorts.length} shorts`);

            // Step 4: Filter shorts by date range (55%)
            await this.updateProgress(job, CHANNEL_ANALYZER_PROGRESS.FILTERING_BY_DATE);

            const fromDate = from ? new Date(from) : null;
            const toDate = to ? new Date(to) : null;

            const filteredShorts = shorts.filter((video) => {
                const publishedAt = new Date(video.publishedAt);
                if (fromDate && publishedAt < fromDate) return false;
                if (toDate && publishedAt > toDate) return false;
                return true;
            });

            this.logger.log(`Total shorts: ${shorts.length}, After date filter: ${filteredShorts.length}`);

            if (filteredShorts.length === 0) {
                throw new Error('No shorts found in the specified date range');
            }

            // Step 5: Calculate metrics (70%)
            await this.updateProgress(job, CHANNEL_ANALYZER_PROGRESS.CALCULATING_METRICS);

            const uploadFrequency = this.calculateUploadFrequency(filteredShorts);
            const isGrowing = this.determineGrowth(filteredShorts);
            const performanceTrend = this.calculatePerformanceTrend(filteredShorts, fromDate, toDate);

            // Step 6: Find outliers (85%)
            await this.updateProgress(job, CHANNEL_ANALYZER_PROGRESS.FINDING_OUTLIERS);

            const outlierVideos = this.findOutliers(filteredShorts);

            // Step 7: Save analysis (95%)
            await this.updateProgress(job, CHANNEL_ANALYZER_PROGRESS.SAVING_ANALYSIS);

            const analysis = await this.channelAnalysisModel.findOneAndUpdate(
                { userId, channelId },
                {
                    userId,
                    searchUrl: channelUrl,
                    channelId: channelInfo.channelId,
                    channelName: channelInfo.channelName,
                    channelUrl,
                    subscribers: channelInfo.subscribers,
                    totalRecentShorts: shorts.length,
                    avgViews: Math.round(channelInfo.totalViews / channelInfo.totalVideos),
                    uploadFrequency,
                    totalViews: channelInfo.totalViews,
                    totalVideos: channelInfo.totalVideos,
                    isGrowing,
                    performanceTrend,
                    outlierVideos,
                    recentShorts: filteredShorts,
                },
                { upsert: true, new: true },
            );

            const result = {
                channelName: analysis.channelName,
                subscribers: analysis.subscribers,
                totalRecentShorts: analysis.totalRecentShorts,
                totalVideos: channelInfo.totalVideos,
                avgViews: analysis.avgViews,
                uploadFrequency: analysis.uploadFrequency,
                totalViews: analysis.totalViews,
                isGrowing: analysis.isGrowing,
                performanceTrend: analysis.performanceTrend,
                outlierVideos: analysis.outlierVideos,
                recentShorts: analysis.recentShorts,
            };

            await this.completeJob(job, result);
        } catch (error) {
            this.logger.error(`Channel analyzer job ${jobId} failed: ${error.message}`);
            await this.failJob(job, error.message);
        }
    }

    /**
     * Update job progress and emit WebSocket event
     */
    private async updateProgress(
        job: BackgroundJobDocument,
        milestone: { progress: number; message: string },
    ) {
        await this.jobModel.updateOne(
            { _id: job._id },
            {
                $set: {
                    progress: milestone.progress,
                    progressMessage: milestone.message,
                },
            },
        );

        this.gateway.emitJobUpdate(job.userId.toString(), {
            jobId: job._id.toString(),
            status: BackgroundJobStatus.PROCESSING,
            progress: milestone.progress,
            message: milestone.message,
        });
    }

    /**
     * Complete the job successfully
     */
    private async completeJob(job: BackgroundJobDocument, result: any) {
        const expiresAt = new Date();
        expiresAt.setHours(expiresAt.getHours() + 24);

        await this.jobModel.updateOne(
            { _id: job._id },
            {
                $set: {
                    status: BackgroundJobStatus.COMPLETED,
                    progress: 100,
                    progressMessage: CHANNEL_ANALYZER_PROGRESS.COMPLETE.message,
                    result,
                    completedAt: new Date(),
                    expiresAt,
                },
            },
        );

        this.gateway.emitJobComplete(job.userId.toString(), {
            jobId: job._id.toString(),
            type: job.type,
            result,
        });
    }

    /**
     * Fail the job
     */
    private async failJob(job: BackgroundJobDocument, errorMessage: string) {
        const expiresAt = new Date();
        expiresAt.setHours(expiresAt.getHours() + 24);

        await this.jobModel.updateOne(
            { _id: job._id },
            {
                $set: {
                    status: BackgroundJobStatus.FAILED,
                    error: errorMessage,
                    completedAt: new Date(),
                    expiresAt,
                },
            },
        );

        this.gateway.emitJobFailed(job.userId.toString(), {
            jobId: job._id.toString(),
            type: job.type,
            error: errorMessage,
        });
    }

    // =====================
    // ANALYTICS CALCULATIONS
    // =====================

    private calculateUploadFrequency(videos: any[]): string {
        if (videos.length < 2) return 'Not enough data';

        const sorted = [...videos].sort(
            (a, b) => a.publishedAt.getTime() - b.publishedAt.getTime(),
        );

        const intervals: number[] = [];
        for (let i = 1; i < sorted.length; i++) {
            const days =
                (sorted[i].publishedAt.getTime() - sorted[i - 1].publishedAt.getTime()) /
                (1000 * 60 * 60 * 24);
            intervals.push(days);
        }

        const avgInterval = intervals.reduce((sum, i) => sum + i, 0) / intervals.length;

        if (avgInterval < 2) return 'Daily';
        if (avgInterval < 4) return '3-4 per week';
        if (avgInterval < 7) return '2-3 per week';
        if (avgInterval < 14) return 'Weekly';
        if (avgInterval < 30) return 'Bi-weekly';
        return 'Monthly';
    }

    private determineGrowth(videos: any[]): boolean {
        if (videos.length < 10) return false;

        const sorted = [...videos].sort(
            (a, b) => a.publishedAt.getTime() - b.publishedAt.getTime(),
        );

        const recent = sorted.slice(-10);
        const older = sorted.slice(0, 10);

        const recentAvg = recent.reduce((sum, v) => sum + v.views, 0) / recent.length;
        const olderAvg = older.reduce((sum, v) => sum + v.views, 0) / older.length;

        return recentAvg > olderAvg * 1.2;
    }

    private calculatePerformanceTrend(videos: any[], fromDate?: Date | null, toDate?: Date | null): any[] {
        const sorted = [...videos].sort(
            (a, b) => a.publishedAt.getTime() - b.publishedAt.getTime(),
        );

        const getWeekStart = (date: Date): Date => {
            const d = new Date(date);
            d.setUTCDate(d.getUTCDate() - d.getUTCDay());
            d.setUTCHours(0, 0, 0, 0);
            return d;
        };

        const getWeekKey = (date: Date): string => {
            return getWeekStart(date).toISOString().split('T')[0];
        };

        const weeks: { [key: string]: number[] } = {};
        sorted.forEach((video) => {
            const weekKey = getWeekKey(video.publishedAt);
            if (!weeks[weekKey]) {
                weeks[weekKey] = [];
            }
            weeks[weekKey].push(video.views);
        });

        if (fromDate && toDate) {
            const allWeeks: string[] = [];
            const startWeek = getWeekStart(fromDate);
            const endWeek = getWeekStart(toDate);

            const currentWeek = new Date(startWeek);
            while (currentWeek <= endWeek) {
                allWeeks.push(currentWeek.toISOString().split('T')[0]);
                currentWeek.setUTCDate(currentWeek.getUTCDate() + 7);
            }

            return allWeeks.map((weekKey) => {
                const views = weeks[weekKey];
                if (views && views.length > 0) {
                    const avgViews = Math.round(views.reduce((sum, v) => sum + v, 0) / views.length);
                    return {
                        week: weekKey,
                        avgViews,
                        videoCount: views.length,
                        hasData: true,
                    };
                }
                return {
                    week: weekKey,
                    avgViews: 0,
                    videoCount: 0,
                    hasData: false,
                };
            });
        }

        // Fallback: No date range - use actual data range from fetched videos
        if (sorted.length === 0) {
            return [];
        }

        // Get the actual date range from the fetched videos
        const oldestVideo = sorted[0];
        const newestVideo = sorted[sorted.length - 1];
        const startWeek = getWeekStart(oldestVideo.publishedAt);
        const endWeek = getWeekStart(newestVideo.publishedAt);

        const allWeeks: string[] = [];
        const currentWeek = new Date(startWeek);
        while (currentWeek <= endWeek) {
            allWeeks.push(currentWeek.toISOString().split('T')[0]);
            currentWeek.setUTCDate(currentWeek.getUTCDate() + 7);
        }

        return allWeeks.map((weekKey) => {
            const views = weeks[weekKey];
            if (views && views.length > 0) {
                const avgViews = Math.round(views.reduce((sum, v) => sum + v, 0) / views.length);
                return {
                    week: weekKey,
                    avgViews,
                    videoCount: views.length,
                    hasData: true,
                };
            }
            return {
                week: weekKey,
                avgViews: 0,
                videoCount: 0,
                hasData: false,
            };
        });
    }

    private findOutliers(videos: any[]): any[] {
        const views = videos.map((v) => v.views);
        const avgViews = views.reduce((sum, v) => sum + v, 0) / views.length;
        const stdDev = Math.sqrt(
            views.reduce((sum, v) => sum + Math.pow(v - avgViews, 2), 0) / views.length,
        );

        const outliers = videos
            .filter((v) => {
                const zScore = Math.abs((v.views - avgViews) / stdDev);
                return zScore > 2;
            })
            .map((v) => ({
                ...v,
                isOutlier: v.views > avgViews,
                videoId: v.videoId,
            }))
            .sort((a, b) => b.views - a.views)
            .slice(0, 5);

        return outliers;
    }
}
