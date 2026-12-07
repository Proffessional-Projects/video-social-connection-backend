/* eslint-disable prettier/prettier */
import { Injectable, HttpStatus, Logger } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { ConfigService } from '@nestjs/config';
import { CONFIG } from 'src/constants/config.constant';
import axios from 'axios';
import * as crypto from 'crypto';
import { SerializeHttpError } from 'src/utils/serializer';
import { OAUTH_ERRORS } from 'src/constants/api-response/social-oauth.response';
import { PkceStore } from '../pkce-store.schema';

@Injectable()
export class YouTubeOAuthService {
  private readonly clientId: string;
  private readonly clientSecret: string;
  private readonly redirectUri: string;
  private readonly logger = new Logger(YouTubeOAuthService.name, { timestamp: true });

  constructor(
    @InjectModel(PkceStore.name)
    private readonly pkceStoreModel: Model<PkceStore>,
    private readonly configService: ConfigService,
  ) {
    this.clientId =
      this.configService.get<string>(CONFIG.YOUTUBE_CLIENT_ID) || '';
    this.clientSecret =
      this.configService.get<string>(CONFIG.YOUTUBE_CLIENT_SECRET) || '';

    // Construct redirect URI from base URL
    const baseUrl = this.configService.get<string>(CONFIG.OAUTH_BASE_URL) || '';
    this.redirectUri = `${baseUrl}/oauth/youtube/callback`;

    this.logger.log(`YouTube OAuth configured:`);
    this.logger.log(`  Client ID: ${this.clientId.substring(0, 20)}...`);
    this.logger.log(`  Redirect URI: ${this.redirectUri}`);
  }

  private generateCodeVerifier(): string {
    return crypto.randomBytes(32).toString('base64url');
  }

  private generateCodeChallenge(verifier: string): string {
    return crypto.createHash('sha256').update(verifier).digest('base64url');
  }

  async generateAuthUrl(state: string): Promise<string> {
    const scopes = [
      'https://www.googleapis.com/auth/youtube.upload',
      'https://www.googleapis.com/auth/youtube.readonly',
      'https://www.googleapis.com/auth/userinfo.profile',
      'https://www.googleapis.com/auth/userinfo.email',
    ];

    // Build parameters object
    const paramsObj: Record<string, string> = {
      client_id: this.clientId,
      redirect_uri: this.redirectUri,
      response_type: 'code',
      scope: scopes.join(' '),
      access_type: 'offline',
      state,
      include_granted_scopes: 'true',
    };

    // Add prompt parameter separately to avoid encoding issues
    paramsObj.prompt = 'consent';

    // PKCE is optional for Google OAuth - only use if app supports it
    // Comment out PKCE for now to test if that's causing the issue
    /*
    const codeVerifier = this.generateCodeVerifier();
    const codeChallenge = this.generateCodeChallenge(codeVerifier);

    await this.pkceStoreModel.findOneAndUpdate(
      { state },
      { codeVerifier },
      { upsert: false },
    );

    paramsObj.code_challenge = codeChallenge;
    paramsObj.code_challenge_method = 'S256';
    */

    const params = new URLSearchParams(paramsObj);
    const authUrl = `https://accounts.google.com/o/oauth2/v2/auth?${params.toString()}`;

    this.logger.log(`Generated YouTube OAuth URL: ${authUrl.substring(0, 100)}...`);

    return authUrl;
  }

  async exchangeCodeForToken(code: string, state?: string) {
    try {
      // PKCE is disabled for YouTube OAuth (see generateAuthUrl)
      // Retrieve code_verifier from database if state is provided and PKCE is enabled
      /*
      let codeVerifier: string | undefined;
      if (state) {
        const pkceRecord = await this.pkceStoreModel.findOne({ state }).exec();
        codeVerifier = pkceRecord?.codeVerifier;
      }
      */

      const tokenParams: Record<string, string> = {
        client_id: this.clientId,
        client_secret: this.clientSecret,
        code,
        grant_type: 'authorization_code',
        redirect_uri: this.redirectUri,
      };

      // Add code_verifier if PKCE was used (currently disabled)
      /*
      if (codeVerifier) {
        tokenParams.code_verifier = codeVerifier;
      }
      */

      const response = await axios.post(
        'https://oauth2.googleapis.com/token',
        new URLSearchParams(tokenParams).toString(),
        {
          headers: {
            'Content-Type': 'application/x-www-form-urlencoded',
          },
        },
      );

      return {
        accessToken: response.data.access_token,
        refreshToken: response.data.refresh_token,
        expiresIn: response.data.expires_in,
        scopes: response.data.scope ? response.data.scope.split(' ') : [],
      };
    } catch (error) {
      return SerializeHttpError(
        { error: error.response?.data },
        HttpStatus.BAD_REQUEST,
        OAUTH_ERRORS.OAUTH_FAILED,
      );
    }
  }

  async getUserInfo(accessToken: string) {
    try {
      // Get user profile
      const profileResponse = await axios.get(
        'https://www.googleapis.com/oauth2/v2/userinfo',
        {
          headers: {
            Authorization: `Bearer ${accessToken}`,
          },
        },
      );

      // Get YouTube channel info
      const channelResponse = await axios.get(
        'https://www.googleapis.com/youtube/v3/channels',
        {
          params: {
            part: 'snippet,contentDetails',
            mine: true,
          },
          headers: {
            Authorization: `Bearer ${accessToken}`,
          },
        },
      );

      const channel = channelResponse.data.items?.[0];

      return {
        platformUserId: profileResponse.data.id,
        platformUsername: channel?.snippet?.title || profileResponse.data.name,
        profileUrl: channel
          ? `https://www.youtube.com/channel/${channel.id}`
          : '',
      };
    } catch (error) {
      this.logger.log('error', error.message, 'youtube oauth error');
      return SerializeHttpError(
        { error: error.response?.data },
        HttpStatus.BAD_REQUEST,
        OAUTH_ERRORS.OAUTH_FAILED,
      );
    }
  }

  async refreshAccessToken(refreshToken: string) {
    try {
      this.logger.log(
        `🔄 Attempting token refresh with client_id: ${this.clientId.substring(0, 15)}...`,
      );
      this.logger.log(
        `🔄 Refresh token (first 20 chars): ${refreshToken.substring(0, 20)}...`,
      );

      const tokenParams = new URLSearchParams({
        client_id: this.clientId,
        client_secret: this.clientSecret,
        refresh_token: refreshToken,
        grant_type: 'refresh_token',
      });

      this.logger.log('🔄 Sending refresh request to Google...');

      const response = await axios.post(
        'https://oauth2.googleapis.com/token',
        tokenParams.toString(),
        {
          headers: {
            'Content-Type': 'application/x-www-form-urlencoded',
          },
        },
      );

      this.logger.log('✅ Token refresh successful!');

      return {
        accessToken: response.data.access_token,
        refreshToken: refreshToken, // Keep the same refresh token
        expiresIn: response.data.expires_in,
      };
    } catch (error) {
      this.logger.error('❌ YouTube token refresh error:');
      this.logger.error(error.response?.data || error.message);

      // Provide detailed error information
      if (error.response?.data?.error === 'unauthorized_client') {
        this.logger.error(`
╔════════════════════════════════════════════════════════════════════╗
║ YouTube OAuth Error: Unauthorized Client                          ║
╠════════════════════════════════════════════════════════════════════╣
║ This error typically means:                                        ║
║ 1. The client_id/client_secret don't match the refresh token      ║
║ 2. The refresh token was generated with different OAuth app       ║
║ 3. The OAuth app credentials have changed                         ║
║                                                                    ║
║ Solution:                                                          ║
║ 1. Verify YOUTUBE_CLIENT_ID and YOUTUBE_CLIENT_SECRET in .env    ║
║ 2. Re-authenticate (disconnect and reconnect YouTube)            ║
║ 3. Ensure you're using the same OAuth app credentials            ║
╚════════════════════════════════════════════════════════════════════╝
        `);
      }

      return SerializeHttpError(
        { error: error.response?.data || error.message },
        HttpStatus.BAD_REQUEST,
        OAUTH_ERRORS.REFRESH_FAILED,
      );
    }
  }
}
