import { Injectable, Logger, OnModuleInit, OnModuleDestroy } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import {
  BackgroundJob,
  BackgroundJobDocument,
  BackgroundJobStatus,
  BackgroundJobType,
} from './schemas/background-job.schema';
import { Types } from 'mongoose';
import { BackgroundJobsGateway } from './background-jobs.gateway';
import { SemanticSearchProcessor, SemanticSearchPayload } from './processors/semantic-search.processor';
import { CompetitorFinderProcessor, CompetitorFinderPayload } from './processors/competitor-finder.processor';
import { ChannelAnalyzerProcessor, ChannelAnalyzerPayload } from './processors/channel-analyzer.processor';

@Injectable()
export class BackgroundJobsService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(BackgroundJobsService.name);
  private processorInterval: NodeJS.Timeout | null = null;
  private isProcessing = false;
  private readonly POLL_INTERVAL_MS = 2000; // Poll every 2 seconds

  constructor(
    @InjectModel(BackgroundJob.name)
    private readonly jobModel: Model<BackgroundJobDocument>,
    private readonly gateway: BackgroundJobsGateway,
    private readonly semanticSearchProcessor: SemanticSearchProcessor,
    private readonly competitorFinderProcessor: CompetitorFinderProcessor,
    private readonly channelAnalyzerProcessor: ChannelAnalyzerProcessor,
  ) { }

  /**
   * On module init - start the job processor and recover stale jobs
   */
  async onModuleInit() {
    this.logger.log('Background jobs service initializing...');

    // Recover stale processing jobs on startup
    await this.recoverStaleJobs();

    // Start the processor loop
    this.startProcessorLoop();

    this.logger.log('Background jobs service initialized');
  }

  /**
   * On module destroy - stop the processor loop
   */
  onModuleDestroy() {
    this.stopProcessorLoop();
    this.logger.log('Background jobs service destroyed');
  }

  /**
   * Create a new background job
   */
  async createJob(
    type: BackgroundJobType,
    userId: string,
    payload: SemanticSearchPayload | CompetitorFinderPayload,
  ): Promise<BackgroundJobDocument> {
    // Set initial expiry (will be updated on completion)
    const expiresAt = new Date();
    expiresAt.setHours(expiresAt.getHours() + 48); // 48h if job never completes

    const job = await this.jobModel.create({
      type,
      status: BackgroundJobStatus.PENDING,
      userId: new Types.ObjectId(userId),
      payload,
      result: null,
      error: null,
      attempts: 0,
      maxAttempts: 3,
      progress: 0,
      progressMessage: null,
      startedAt: null,
      completedAt: null,
      expiresAt,
    });

    this.logger.log(`Created job ${job._id} of type ${type} for user ${userId}`);

    return job;
  }

  /**
   * Get a job by ID
   */
  async getJob(jobId: string, userId?: string): Promise<BackgroundJobDocument | null> {
    const query: any = { _id: new Types.ObjectId(jobId) };

    // If userId provided, ensure the job belongs to the user
    if (userId) {
      query.userId = new Types.ObjectId(userId);
    }

    return this.jobModel.findOne(query);
  }

  /**
   * Get recent jobs for a user
   */
  async getUserJobs(
    userId: string,
    limit = 20,
    offset = 0,
  ): Promise<{ jobs: BackgroundJob[]; total: number }> {
    const query = { userId: new Types.ObjectId(userId) };

    const [jobs, total] = await Promise.all([
      this.jobModel
        .find(query)
        .sort({ createdAt: -1 })
        .skip(offset)
        .limit(limit)
        .lean(),
      this.jobModel.countDocuments(query),
    ]);

    return { jobs: jobs as BackgroundJob[], total };
  }

  /**
   * Start the processor loop
   */
  private startProcessorLoop() {
    if (this.processorInterval) {
      return;
    }

    this.processorInterval = setInterval(async () => {
      await this.processNextJob();
    }, this.POLL_INTERVAL_MS);

    this.logger.log(`Job processor loop started (polling every ${this.POLL_INTERVAL_MS}ms)`);
  }

  /**
   * Stop the processor loop
   */
  private stopProcessorLoop() {
    if (this.processorInterval) {
      clearInterval(this.processorInterval);
      this.processorInterval = null;
      this.logger.log('Job processor loop stopped');
    }
  }

  /**
   * Process the next pending job
   */
  private async processNextJob() {
    // Skip if already processing
    if (this.isProcessing) {
      return;
    }

    try {
      this.isProcessing = true;

      // Find and claim the next pending job atomically
      const job = await this.jobModel.findOneAndUpdate(
        {
          status: BackgroundJobStatus.PENDING,
          attempts: { $lt: 3 }, // Max 3 attempts
        },
        {
          $set: {
            status: BackgroundJobStatus.PROCESSING,
            startedAt: new Date(),
          },
          $inc: { attempts: 1 },
        },
        {
          sort: { createdAt: 1 }, // FIFO order
          new: true,
        },
      );

      if (!job) {
        return; // No jobs to process
      }

      this.logger.log(`Processing job ${job._id} (type: ${job.type}, attempt: ${job.attempts})`);

      // Check if user is connected to WebSocket
      const userId = job.userId.toString();
      const isConnected = this.gateway.isUserConnected(userId);

      if (!isConnected) {
        this.logger.warn(`User ${userId} not connected to WebSocket, waiting 2s for connection...`);
        // Wait for user to connect (max 2 seconds)
        await new Promise(resolve => setTimeout(resolve, 2000));
      } else {
        // Small delay to ensure connection is fully established
        await new Promise(resolve => setTimeout(resolve, 500));
      }

      // Emit initial progress update
      this.gateway.emitJobUpdate(userId, {
        jobId: job._id.toString(),
        status: BackgroundJobStatus.PROCESSING,
        progress: 0,
        message: 'Starting...',
      });

      // Process based on job type
      try {
        switch (job.type) {
          case BackgroundJobType.SEMANTIC_SEARCH:
            await this.semanticSearchProcessor.process(job);
            break;
          case BackgroundJobType.COMPETITOR_FINDER:
            await this.competitorFinderProcessor.process(job);
            break;
          case BackgroundJobType.CHANNEL_ANALYZER:
            await this.channelAnalyzerProcessor.process(job);
            break;
          default:
            throw new Error(`Unknown job type: ${job.type}`);
        }
      } catch (error) {
        this.logger.error(`Job ${job._id} failed: ${error.message}`);

        // Check if we should retry
        if (job.attempts < job.maxAttempts && this.isRetryableError(error)) {
          // Reset to pending for retry
          await this.jobModel.updateOne(
            { _id: job._id },
            {
              $set: {
                status: BackgroundJobStatus.PENDING,
                progressMessage: `Retry ${job.attempts}/${job.maxAttempts}: ${error.message}`,
              },
            },
          );
          this.logger.log(`Job ${job._id} queued for retry (attempt ${job.attempts}/${job.maxAttempts})`);
        } else {
          // Mark as failed
          const expiresAt = new Date();
          expiresAt.setHours(expiresAt.getHours() + 24);

          await this.jobModel.updateOne(
            { _id: job._id },
            {
              $set: {
                status: BackgroundJobStatus.FAILED,
                error: error.message,
                completedAt: new Date(),
                expiresAt,
              },
            },
          );

          this.gateway.emitJobFailed(job.userId.toString(), {
            jobId: job._id.toString(),
            type: job.type,
            error: error.message,
          });
        }
      }
    } catch (error) {
      this.logger.error(`Error in job processor: ${error.message}`);
    } finally {
      this.isProcessing = false;
    }
  }

  /**
   * Check if an error is retryable
   */
  private isRetryableError(error: Error): boolean {
    const retryablePatterns = [
      'ETIMEDOUT',
      'ECONNRESET',
      'ECONNREFUSED',
      'timeout',
      'rate limit',
      'too many requests',
      '429',
      '503',
      '502',
      'temporarily unavailable',
    ];

    const errorMessage = error.message.toLowerCase();
    return retryablePatterns.some((pattern) => errorMessage.includes(pattern.toLowerCase()));
  }

  /**
   * Recover stale processing jobs on startup
   * Jobs stuck in 'processing' state for more than 5 minutes are reset to 'pending'
   */
  private async recoverStaleJobs() {
    const staleThreshold = new Date();
    staleThreshold.setMinutes(staleThreshold.getMinutes() - 5);

    const result = await this.jobModel.updateMany(
      {
        status: BackgroundJobStatus.PROCESSING,
        startedAt: { $lt: staleThreshold },
      },
      {
        $set: {
          status: BackgroundJobStatus.PENDING,
          progressMessage: 'Recovered from stale state',
        },
      },
    );

    if (result.modifiedCount > 0) {
      this.logger.log(`Recovered ${result.modifiedCount} stale job(s)`);
    }
  }

  /**
   * Create a semantic search job
   */
  async createSemanticSearchJob(
    userId: string,
    payload: SemanticSearchPayload,
  ): Promise<BackgroundJobDocument> {
    return this.createJob(BackgroundJobType.SEMANTIC_SEARCH, userId, payload);
  }

  /**
   * Create a competitor finder job
   */
  async createCompetitorFinderJob(
    userId: string,
    payload: CompetitorFinderPayload,
  ): Promise<BackgroundJobDocument> {
    return this.createJob(BackgroundJobType.COMPETITOR_FINDER, userId, payload);
  }

  /**
   * Create a channel analyzer job
   */
  async createChannelAnalyzerJob(
    userId: string,
    payload: ChannelAnalyzerPayload,
  ): Promise<BackgroundJobDocument> {
    return this.createJob(BackgroundJobType.CHANNEL_ANALYZER, userId, payload);
  }
}
