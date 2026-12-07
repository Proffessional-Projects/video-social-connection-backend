import { Injectable, Logger, Inject, forwardRef } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import {
  BackgroundJob,
  BackgroundJobDocument,
  BackgroundJobStatus,
} from '../schemas/background-job.schema';
import { BackgroundJobsGateway } from '../background-jobs.gateway';
import { COMPETITOR_FINDER_PROGRESS } from '../constants/events';
import { ChannelAnalyticsService } from '../../channel-analytics/channel-analytics.service';

export interface CompetitorFinderPayload {
  channelUrl: string;
}

@Injectable()
export class CompetitorFinderProcessor {
  private readonly logger = new Logger(CompetitorFinderProcessor.name);

  constructor(
    @InjectModel(BackgroundJob.name)
    private readonly jobModel: Model<BackgroundJobDocument>,
    private readonly gateway: BackgroundJobsGateway,
    @Inject(forwardRef(() => ChannelAnalyticsService))
    private readonly channelAnalyticsService: ChannelAnalyticsService,
  ) { }

  /**
   * Process a competitor finder job by delegating to ChannelAnalyticsService.
   * All logic (caching, scraping, keyword extraction, ranking) lives in the service.
   */
  async process(job: BackgroundJobDocument): Promise<void> {
    const userId = job.userId.toString();
    const jobId = job._id.toString();
    const payload = job.payload as CompetitorFinderPayload;

    try {
      this.logger.log(`Processing competitor finder job ${jobId} for user ${userId}`);

      const { channelUrl } = payload;

      await this.updateProgress(job, COMPETITOR_FINDER_PROGRESS.SCRAPING_CHANNEL);

      // Delegate entirely to the service — single source of truth for all competitor logic
      const response = await this.channelAnalyticsService.findCompetitorsV4(
        userId,
        channelUrl,
      );

      // response is a Serialized<T> object: { data, status, message, success }
      const result = response.data;

      await this.completeJob(job, result);
    } catch (error) {
      this.logger.error(`Competitor finder job ${jobId} failed: ${error.message}`);
      await this.failJob(job, error.message);
    }
  }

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

  private async completeJob(job: BackgroundJobDocument, result: any) {
    const expiresAt = new Date();
    expiresAt.setHours(expiresAt.getHours() + 24);

    await this.jobModel.updateOne(
      { _id: job._id },
      {
        $set: {
          status: BackgroundJobStatus.COMPLETED,
          progress: 100,
          progressMessage: COMPETITOR_FINDER_PROGRESS.COMPLETE.message,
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
}
