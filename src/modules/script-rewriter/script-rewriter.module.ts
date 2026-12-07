import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { ScriptRewriterController } from './script-rewriter.controller';
import { ScriptRewriterService } from './script-rewriter.service';
import {
  SavedScript,
  SavedScriptSchema,
} from '../dashboard/saved-script.schema';
import {
  RewriteSession,
  RewriteSessionSchema,
} from './schemas/rewrite-session.schema';
import { AIModule } from '../ai/ai.module';
import { ChannelAnalyticsModule } from '../channel-analytics/channel-analytics.module';
import { User, UserSchema } from '../user/user.schema';
import { SubscriptionModule } from '../stripe/subscription/subscription.module';

@Module({
  imports: [
    MongooseModule.forFeature([
      { name: SavedScript.name, schema: SavedScriptSchema },
      { name: RewriteSession.name, schema: RewriteSessionSchema },
      { name: User.name, schema: UserSchema },
    ]),
    AIModule,
    ChannelAnalyticsModule,
    SubscriptionModule,
  ],
  controllers: [ScriptRewriterController],
  providers: [ScriptRewriterService],
  exports: [ScriptRewriterService],
})
export class ScriptRewriterModule {}
