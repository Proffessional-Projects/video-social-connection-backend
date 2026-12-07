import { Module } from '@nestjs/common';
import { AdvancedCreatorSearchController } from './advanced-creator-search.controller';
import { AdvancedCreatorSearchService } from './advanced-creator-search.service';
import { ChannelAnalyticsModule } from '../channel-analytics/channel-analytics.module';
import { MongooseModule } from '@nestjs/mongoose';
import { User, UserSchema } from '../user/user.schema';
import { SubscriptionModule } from '../stripe/subscription/subscription.module';

@Module({
    imports: [
        ChannelAnalyticsModule,
        MongooseModule.forFeature([{ name: User.name, schema: UserSchema }]),
        SubscriptionModule,
    ],
    controllers: [AdvancedCreatorSearchController],
    providers: [AdvancedCreatorSearchService],
    exports: [AdvancedCreatorSearchService],
})
export class AdvancedCreatorSearchModule { }
