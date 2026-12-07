import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { DashboardController } from './dashboard.controller';
import { DashboardService } from './dashboard.service';
import { SavedVideo, SavedVideoSchema } from './saved-video.schema';
import { SavedScript, SavedScriptSchema } from './saved-script.schema';
import {
  ChannelAnalysis,
  ChannelAnalysisSchema,
} from '../channel-analytics/channel-analysis.schema';
import {
  UploadedPost,
  UploadedPostSchema,
} from '../video-upload/uploaded-post.schema';
import { User, UserSchema } from '../user/user.schema';

@Module({
  imports: [
    MongooseModule.forFeature([
      { name: SavedVideo.name, schema: SavedVideoSchema },
      { name: SavedScript.name, schema: SavedScriptSchema },
      { name: ChannelAnalysis.name, schema: ChannelAnalysisSchema },
      { name: UploadedPost.name, schema: UploadedPostSchema },
      { name: User.name, schema: UserSchema },
    ]),
  ],
  controllers: [DashboardController],
  providers: [DashboardService],
  exports: [DashboardService],
})
export class DashboardModule {}
