import { Module, forwardRef } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { ChannelAnalyticsController } from './channel-analytics.controller';
import { ChannelAnalyticsService } from './channel-analytics.service';
import { YouTubeApiService } from './youtube-api.service';
import { ApifyService } from '../viral-content/apify.service';
import {
  ChannelAnalysis,
  ChannelAnalysisSchema,
} from './channel-analysis.schema';
import {
  CompetitorCache,
  CompetitorCacheSchema,
} from './schemas/competitor-cache.schema';
import { User, UserSchema } from '../user/user.schema';
import { SubscriptionModule } from '../stripe/subscription/subscription.module';
import { BackgroundJobsModule } from '../background-jobs/background-jobs.module';
import { AIModule } from '../ai/ai.module';

@Module({
  imports: [
    MongooseModule.forFeature([
      { name: ChannelAnalysis.name, schema: ChannelAnalysisSchema },
      { name: CompetitorCache.name, schema: CompetitorCacheSchema },
      { name: User.name, schema: UserSchema },
    ]),
    SubscriptionModule,
    forwardRef(() => BackgroundJobsModule),
    AIModule,
  ],
  controllers: [ChannelAnalyticsController],
  providers: [ChannelAnalyticsService, YouTubeApiService, ApifyService],
  exports: [ChannelAnalyticsService, YouTubeApiService],
})
export class ChannelAnalyticsModule {}
