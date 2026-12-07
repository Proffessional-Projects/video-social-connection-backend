import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { ScriptAnalyzerController } from './script-analyzer.controller';
import { ScriptAnalyzerService } from './script-analyzer.service';
import {
  SavedScript,
  SavedScriptSchema,
} from '../dashboard/saved-script.schema';
import { AIModule } from '../ai/ai.module';
import { User, UserSchema } from '../user/user.schema';
import { SubscriptionModule } from '../stripe/subscription/subscription.module';

@Module({
  imports: [
    MongooseModule.forFeature([
      { name: SavedScript.name, schema: SavedScriptSchema },
      { name: User.name, schema: UserSchema },
    ]),
    AIModule,
    SubscriptionModule,
  ],
  controllers: [ScriptAnalyzerController],
  providers: [ScriptAnalyzerService],
  exports: [ScriptAnalyzerService],
})
export class ScriptAnalyzerModule {}
