import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { VideoUploadController } from './video-upload.controller';
import { VideoUploadService } from './video-upload.service';
import { UploadedPost, UploadedPostSchema } from './uploaded-post.schema';
import { TikTokUploadService } from './platforms/tiktok-upload.service';
import { InstagramUploadService } from './platforms/instagram-upload.service';
import { YouTubeUploadService } from './platforms/youtube-upload.service';
import { SocialOAuthModule } from '../social-oauth/social-oauth.module';
import { MediaModule } from '../media/media.module';
import { User, UserSchema } from '../user/user.schema';
import { SubscriptionModule } from '../stripe/subscription/subscription.module';

@Module({
  imports: [
    MongooseModule.forFeature([
      { name: UploadedPost.name, schema: UploadedPostSchema },
      { name: User.name, schema: UserSchema },
    ]),
    SocialOAuthModule,
    MediaModule,
    SubscriptionModule,
  ],
  controllers: [VideoUploadController],
  providers: [
    VideoUploadService,
    TikTokUploadService,
    InstagramUploadService,
    YouTubeUploadService,
  ],
  exports: [VideoUploadService],
})
export class VideoUploadModule {}
