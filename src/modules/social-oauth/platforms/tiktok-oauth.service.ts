/* eslint-disable prettier/prettier */
import { Injectable, HttpStatus, Logger } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { ConfigService } from '@nestjs/config';
import { CONFIG } from 'src/constants/config.constant';
import axios from 'axios';
import { SerializeHttpError } from 'src/utils/serializer';
import { OAUTH_ERRORS } from 'src/constants/api-response/social-oauth.response';
import { PkceStore } from '../pkce-store.schema';
import * as crypto from 'crypto';

@Injectable()
export class TikTokOAuthService {
  private readonly clientId: string;
  private readonly clientSecret: string;
  private readonly redirectUri: string;
  private readonly logger = new Logger(TikTokOAuthService.name, { timestamp: true });

  constructor(
    @InjectModel(PkceStore.name)
    private readonly pkceStoreModel: Model<PkceStore>,
    private readonly configService: ConfigService,
  ) {
    this.clientId =
      this.configService.get<string>(CONFIG.TIKTOK_CLIENT_ID) || '';
    this.clientSecret =
      this.configService.get<string>(CONFIG.TIKTOK_CLIENT_SECRET) || '';

    // Construct redirect URI from base URL
    const baseUrl = this.configService.get<string>(CONFIG.OAUTH_BASE_URL) || '';
    this.redirectUri = `${baseUrl}/oauth/tiktok/callback`;

    // Validate required configuration
    if (!this.clientId) {
      this.logger.error(
        '❌ TIKTOK_CLIENT_ID is not configured in environment variables',
      );
    }
    if (!this.clientSecret) {
      this.logger.error(
        '❌ TIKTOK_CLIENT_SECRET is not configured in environment variables',
      );
    }
    if (!baseUrl) {
      this.logger.error(
        '❌ OAUTH_BASE_URL is not configured in environment variables',
      );
    }
  }

  private generateCodeVerifier(): string {
    // Generate a random 43-128 character string
    return crypto.randomBytes(32).toString('base64url');
  }

  private generateCodeChallenge(verifier: string): string {
    // SHA256 hash of the verifier, base64url encoded
    return crypto.createHash('sha256').update(verifier).digest('base64url');
  }

  async generateAuthUrl(state: string): Promise<string> {
    // Validate configuration before proceeding
    if (!this.clientId || !this.clientSecret || !this.redirectUri) {
      throw new Error(
        'TikTok OAuth is not properly configured. Please check TIKTOK_CLIENT_ID, TIKTOK_CLIENT_SECRET, and TIKTOK_REDIRECT_URI in your .env file',
      );
    }

    // Generate PKCE parameters
    const codeVerifier = this.generateCodeVerifier();
    const codeChallenge = this.generateCodeChallenge(codeVerifier);

    // Update existing state record with code_verifier (record created by social-oauth.service)
    await this.pkceStoreModel.findOneAndUpdate(
      { state },
      { codeVerifier },
      { upsert: false },
    );

    // Request scopes - ensure these are approved in TikTok Developer Portal
    // video.publish is required for the Content Posting API (/v2/post/publish/video/init/)
    const scopes = ['user.info.profile', 'video.list', 'video.upload', 'video.publish'];

    const params = new URLSearchParams({
      client_key: this.clientId,
      scope: scopes.join(','),
      response_type: 'code',
      redirect_uri: this.redirectUri,
      state,
      code_challenge: codeChallenge,
      code_challenge_method: 'S256',
      prompt: 'consent',
      consent: 'true',
    });

    const authUrl = `https://www.tiktok.com/v2/auth/authorize/?${params.toString()}`;

    this.logger.log('TikTok OAuth URL generated with scopes:', scopes.join(', '));
    this.logger.log('TikTok Redirect URI configured:', this.redirectUri);
    this.logger.log(
      '⚠️  Ensure this URL is added in TikTok Developer Portal → Login Kit → Redirect URIs',
    );

    return authUrl;
  }

  async exchangeCodeForToken(code: string, state?: string) {
    try {
      if (!state) {
        return SerializeHttpError(
          { error: 'State parameter is required for PKCE verification' },
          HttpStatus.BAD_REQUEST,
          OAUTH_ERRORS.OAUTH_FAILED,
        );
      }

      // Retrieve code_verifier from database
      const pkceRecord = await this.pkceStoreModel.findOne({ state }).exec();

      if (!pkceRecord) {
        return SerializeHttpError(
          {
            error:
              'PKCE verification failed: code_verifier not found or expired',
          },
          HttpStatus.BAD_REQUEST,
          OAUTH_ERRORS.OAUTH_FAILED,
        );
      }

      const params = new URLSearchParams({
        client_key: this.clientId,
        client_secret: this.clientSecret,
        code,
        grant_type: 'authorization_code',
        redirect_uri: this.redirectUri,
        code_verifier: pkceRecord.codeVerifier,
      });

      const response = await axios.post(
        'https://open.tiktokapis.com/v2/oauth/token/',
        params.toString(),
        {
          headers: {
            'Content-Type': 'application/x-www-form-urlencoded',
          },
        },
      );

      // Note: State cleanup is handled by social-oauth.service after successful callback

      return {
        accessToken: response.data.access_token,
        refreshToken: response.data.refresh_token,
        expiresIn: response.data.expires_in,
        scopes: response.data.scope ? response.data.scope.split(',') : [],
      };
    } catch (error) {
      this.logger.error(
        'TikTok token exchange error:',
        error.response?.data || error.message,
      );
      return SerializeHttpError(
        { error: error.response?.data || error.message },
        HttpStatus.BAD_REQUEST,
        OAUTH_ERRORS.OAUTH_FAILED,
      );
    }
  }

  async getUserInfo(accessToken: string) {
    try {
      // TikTok v2 API requires fields parameter
      const fields = ['open_id', 'display_name', 'username', 'avatar_url'];

      const response = await axios.get(
        'https://open.tiktokapis.com/v2/user/info/',
        {
          headers: {
            Authorization: `Bearer ${accessToken}`,
            'Content-Type': 'application/json',
          },
          params: {
            fields: fields.join(','),
          },
        },
      );

      const userData = response.data.data.user;

      return {
        platformUserId: userData.open_id,
        platformUsername: userData.display_name || userData.username,
        profileUrl: userData.username
          ? `https://www.tiktok.com/@${userData.username}`
          : `https://www.tiktok.com/user/${userData.open_id}`,
      };
    } catch (error) {
      const errorData = error.response?.data;
      this.logger.error('TikTok getUserInfo error:', errorData || error.message);

      // Provide helpful error message for scope issues
      if (errorData?.error?.code === 'scope_not_authorized') {
        this.logger.error(`
╔════════════════════════════════════════════════════════════════════╗
║ TikTok OAuth Error: Scope Not Authorized                          ║
╠════════════════════════════════════════════════════════════════════╣
║ The 'user.info.basic' scope is required but not authorized.       ║
║                                                                    ║
║ Solution:                                                          ║
║ 1. Go to https://developers.tiktok.com/                           ║
║ 2. Navigate to your app → Products → Login Kit                    ║
║ 3. Ensure 'user.info.basic' scope is approved                     ║
║ 4. If not approved, request it and wait for TikTok's approval     ║
║                                                                    ║
║ Note: TikTok app review can take 1-2 weeks                        ║
╚════════════════════════════════════════════════════════════════════╝
        `);
      }

      return SerializeHttpError(
        {
          error: errorData || error.message,
          hint:
            errorData?.error?.code === 'scope_not_authorized'
              ? 'Please ensure user.info.basic scope is approved in TikTok Developer Portal'
              : undefined,
        },
        HttpStatus.BAD_REQUEST,
        OAUTH_ERRORS.OAUTH_FAILED,
      );
    }
  }

  async refreshAccessToken(refreshToken: string) {
    try {
      const params = new URLSearchParams({
        client_key: this.clientId,
        client_secret: this.clientSecret,
        refresh_token: refreshToken,
        grant_type: 'refresh_token',
      });

      const response = await axios.post(
        'https://open.tiktokapis.com/v2/oauth/token/',
        params.toString(),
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
      };
    } catch (error) {
      return SerializeHttpError(
        { error: error.response?.data },
        HttpStatus.BAD_REQUEST,
        OAUTH_ERRORS.REFRESH_FAILED,
      );
    }
  }
}
