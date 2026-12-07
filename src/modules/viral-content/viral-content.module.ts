import { Module, forwardRef } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { ScheduleModule } from '@nestjs/schedule';
import { ViralContentController } from './viral-content.controller';
import { ViralContentService } from './viral-content.service';
import { ApifyService } from './apify.service';
import { YtdlService } from './ytdl.service';
import { ViralityCalculatorService } from './virality-calculator.service';
import { RelevanceAnalyzerService } from './relevance-analyzer.service';
import {
  ViralContentStorageV2,
  ViralContentStorageV2Schema,
} from './viral-content-storage-v2.schema';
import {
  ViralContentStorageV4,
  ViralContentStorageV4Schema,
} from './viral-content-storage-v4.schema';
import { SavedVideo, SavedVideoSchema } from '../dashboard/saved-video.schema';
import { User, UserSchema } from '../user/user.schema';
import { PaginationModule } from '../pagination/pagination.module';
import { AIModule } from '../ai/ai.module';
import {
  CustomViralSearchCache,
  CustomViralSearchCacheSchema,
} from './schemas/custom-viral-search-cache.schema';
import {
  CustomSearchRateLimit,
  CustomSearchRateLimitSchema,
} from './schemas/custom-search-rate-limit.schema';
import {
  UserSubscription,
  UserSubscriptionSchema,
} from '../stripe/subscription/schemas/user-subscription.schema';
import { BackgroundJobsModule } from '../background-jobs/background-jobs.module';

@Module({
  imports: [
    ScheduleModule.forRoot(),
    MongooseModule.forFeature([
      { name: ViralContentStorageV2.name, schema: ViralContentStorageV2Schema },
      { name: ViralContentStorageV4.name, schema: ViralContentStorageV4Schema },
      { name: SavedVideo.name, schema: SavedVideoSchema },
      { name: User.name, schema: UserSchema },
      { name: CustomViralSearchCache.name, schema: CustomViralSearchCacheSchema },
      { name: CustomSearchRateLimit.name, schema: CustomSearchRateLimitSchema },
      { name: UserSubscription.name, schema: UserSubscriptionSchema },
    ]),
    PaginationModule,
    AIModule,
    forwardRef(() => BackgroundJobsModule),
  ],
  controllers: [ViralContentController],
  providers: [
    ViralContentService,
    ApifyService,
    YtdlService,
    ViralityCalculatorService,
    RelevanceAnalyzerService,
  ],
  exports: [
    ViralContentService,
    ApifyService,
    ViralityCalculatorService,
    RelevanceAnalyzerService,
  ],
})
export class ViralContentModule { }
