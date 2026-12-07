import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { SocialOAuthController } from './social-oauth.controller';
import { SocialOAuthService } from './social-oauth.service';
import {
  SocialConnection,
  SocialConnectionSchema,
} from './social-connection.schema';
import { PkceStore, PkceStoreSchema } from './pkce-store.schema';
import { TikTokOAuthService } from './platforms/tiktok-oauth.service';
import { InstagramOAuthService } from './platforms/instagram-oauth.service';
import { YouTubeOAuthService } from './platforms/youtube-oauth.service';
import { User, UserSchema } from '../user/user.schema';

@Module({
  imports: [
    MongooseModule.forFeature([
      { name: SocialConnection.name, schema: SocialConnectionSchema },
      { name: PkceStore.name, schema: PkceStoreSchema },
      { name: User.name, schema: UserSchema },
    ]),
  ],
  controllers: [SocialOAuthController],
  providers: [
    SocialOAuthService,
    TikTokOAuthService,
    InstagramOAuthService,
    YouTubeOAuthService,
  ],
  exports: [SocialOAuthService],
})
export class SocialOAuthModule {}
