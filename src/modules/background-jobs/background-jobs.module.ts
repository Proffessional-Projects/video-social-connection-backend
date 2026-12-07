import { Module, forwardRef } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { BackgroundJobsController } from './background-jobs.controller';
import { BackgroundJobsService } from './background-jobs.service';
import { BackgroundJobsGateway } from './background-jobs.gateway';
import { SemanticSearchProcessor } from './processors/semantic-search.processor';
import { CompetitorFinderProcessor } from './processors/competitor-finder.processor';
import { ChannelAnalyzerProcessor } from './processors/channel-analyzer.processor';
import { BackgroundJob, BackgroundJobSchema } from './schemas/background-job.schema';
import {
  CustomViralSearchCache,
  CustomViralSearchCacheSchema,
} from '../viral-content/schemas/custom-viral-search-cache.schema';
import {
  CustomSearchRateLimit,
  CustomSearchRateLimitSchema,
} from '../viral-content/schemas/custom-search-rate-limit.schema';
import {
  UserSubscription,
  UserSubscriptionSchema,
} from '../stripe/subscription/schemas/user-subscription.schema';
import { SavedVideo, SavedVideoSchema } from '../dashboard/saved-video.schema';
import {
  CompetitorCache,
  CompetitorCacheSchema,
} from '../channel-analytics/schemas/competitor-cache.schema';
import {
  ChannelAnalysis,
  ChannelAnalysisSchema,
} from '../channel-analytics/channel-analysis.schema';
import { User, UserSchema } from '../user/user.schema';
import { ViralContentModule } from '../viral-content/viral-content.module';
import { AIModule } from '../ai/ai.module';
import { ChannelAnalyticsModule } from '../channel-analytics/channel-analytics.module';

@Module({
  imports: [
    MongooseModule.forFeature([
      { name: BackgroundJob.name, schema: BackgroundJobSchema },
      { name: CustomViralSearchCache.name, schema: CustomViralSearchCacheSchema },
      { name: CustomSearchRateLimit.name, schema: CustomSearchRateLimitSchema },
      { name: UserSubscription.name, schema: UserSubscriptionSchema },
      { name: SavedVideo.name, schema: SavedVideoSchema },
      { name: CompetitorCache.name, schema: CompetitorCacheSchema },
      { name: ChannelAnalysis.name, schema: ChannelAnalysisSchema },
      { name: User.name, schema: UserSchema },
    ]),
    forwardRef(() => ViralContentModule),
    forwardRef(() => ChannelAnalyticsModule),
    AIModule,
  ],
  controllers: [BackgroundJobsController],
  providers: [
    BackgroundJobsService,
    BackgroundJobsGateway,
    SemanticSearchProcessor,
    CompetitorFinderProcessor,
    ChannelAnalyzerProcessor,
  ],
  exports: [BackgroundJobsService, BackgroundJobsGateway],
})
export class BackgroundJobsModule { }
