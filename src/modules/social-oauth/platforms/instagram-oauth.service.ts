/* eslint-disable quotes */
/* eslint-disable prettier/prettier */
import { Injectable, HttpStatus, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { CONFIG } from 'src/constants/config.constant';
import axios from 'axios';
import { SerializeHttpError } from 'src/utils/serializer';
import { OAUTH_ERRORS } from 'src/constants/api-response/social-oauth.response';

/**
 * Instagram OAuth Service
 * Note: Instagram's OAuth API does not support PKCE (Proof Key for Code Exchange).
 * The state parameter is used for CSRF protection instead.
 * Security is maintained through:
 * - Cryptographically secure state parameter (validated in social-oauth.service)
 * - Server-side token exchange with client_secret
 * - Short-lived tokens exchanged for long-lived tokens
 */
@Injectable()
export class InstagramOAuthService {
  private readonly clientId: string;
  private readonly clientSecret: string;
  private readonly redirectUri: string;
  private readonly logger = new Logger(InstagramOAuthService.name, { timestamp: true });

  constructor(private readonly configService: ConfigService) {
    this.clientId =
      this.configService.get<string>(CONFIG.INSTAGRAM_CLIENT_ID) || '';
    this.clientSecret =
      this.configService.get<string>(CONFIG.INSTAGRAM_CLIENT_SECRET) || '';

    // Construct redirect URI from base URL
    const baseUrl = this.configService.get<string>(CONFIG.OAUTH_BASE_URL) || '';
    this.redirectUri = `${baseUrl}/oauth/instagram/callback`;
  }

  generateAuthUrl(state: string): string {
    const scopes = [
      'instagram_business_basic',
      'instagram_business_manage_messages',
      'instagram_business_manage_comments',
      'instagram_business_content_publish',
      'instagram_business_manage_insights',
    ];
    const params = new URLSearchParams({
      client_id: this.clientId,
      redirect_uri: this.redirectUri,
      scope: scopes.join(','),
      response_type: 'code',
      state,
    });

    return `https://api.instagram.com/oauth/authorize?${params.toString()}`;
  }

  async exchangeCodeForToken(code: string) {
    try {
      const response = await axios.post(
        'https://api.instagram.com/oauth/access_token',
        {
          client_id: this.clientId,
          client_secret: this.clientSecret,
          grant_type: 'authorization_code',
          redirect_uri: this.redirectUri,
          code,
        },
        {
          headers: {
            'Content-Type': 'application/x-www-form-urlencoded',
          },
        },
      );

      // Exchange short-lived token for long-lived token
      const longLivedToken = await this.getLongLivedToken(
        response.data.access_token,
      );

      return {
        accessToken: longLivedToken.access_token,
        refreshToken: null, // Instagram uses long-lived tokens
        expiresIn: longLivedToken.expires_in,
        scopes: ['user_profile', 'user_media', 'instagram_content_publish'],
      };
    } catch (error) {
      return SerializeHttpError(
        { error: error.response?.data },
        HttpStatus.BAD_REQUEST,
        OAUTH_ERRORS.OAUTH_FAILED,
      );
    }
  }

  private async getLongLivedToken(shortLivedToken: string) {
    const response = await axios.get(
      'https://graph.instagram.com/access_token',
      {
        params: {
          grant_type: 'ig_exchange_token',
          client_secret: this.clientSecret,
          access_token: shortLivedToken,
        },
      },
    );

    return response.data;
  }

  async getUserInfo(accessToken: string) {
    try {
      const response = await axios.get('https://graph.instagram.com/me', {
        params: {
          fields: 'id,username,account_type',
          access_token: accessToken,
        },
      });

      return {
        platformUserId: response.data.id,
        platformUsername: response.data.username,
        profileUrl: `https://www.instagram.com/${response.data.username}`,
      };
    } catch (error) {
      return SerializeHttpError(
        { error: error.response?.data },
        HttpStatus.BAD_REQUEST,
        OAUTH_ERRORS.OAUTH_FAILED,
      );
    }
  }

  async refreshAccessToken(accessToken: string) {
    try {
      this.logger.log('🔄 Attempting to refresh Instagram long-lived token...');
      this.logger.log(
        `🔄 Access token (first 20 chars): ${accessToken.substring(0, 20)}...`,
      );

      const response = await axios.get(
        'https://graph.instagram.com/refresh_access_token',
        {
          params: {
            grant_type: 'ig_refresh_token',
            access_token: accessToken,
          },
        },
      );

      this.logger.log(
        `✅ Instagram token refreshed successfully! New expiry: ${response.data.expires_in} seconds`,
      );

      return {
        accessToken: response.data.access_token,
        refreshToken: null,
        expiresIn: response.data.expires_in,
      };
    } catch (error) {
      this.logger.error('❌ Instagram token refresh failed:');
      this.logger.error(error.response?.data || error.message);

      if (error.response?.data?.error) {
        const errorData = error.response.data.error;
        this.logger.error(`
╔════════════════════════════════════════════════════════════════════╗
║ Instagram Token Refresh Failed                                    ║
╠════════════════════════════════════════════════════════════════════╣
║ Error Code: ${errorData.code || 'N/A'}                                                  ║
║ Error Type: ${errorData.type || 'N/A'}                                  ║
║ Message: ${errorData.message?.substring(0, 60) || 'N/A'}                           ║
║                                                                    ║
║ Common causes:                                                     ║
║ 1. User logged out of Instagram or Facebook                      ║
║ 2. User changed password                                         ║
║ 3. User revoked app permissions                                  ║
║ 4. Account converted from Business to Personal                   ║
║ 5. Facebook Page was disconnected                                ║
║                                                                    ║
║ Solution: User needs to reconnect Instagram                       ║
╚════════════════════════════════════════════════════════════════════╝
        `);
      }

      return SerializeHttpError(
        { error: error.response?.data },
        HttpStatus.BAD_REQUEST,
        OAUTH_ERRORS.REFRESH_FAILED,
      );
    }
  }
}
