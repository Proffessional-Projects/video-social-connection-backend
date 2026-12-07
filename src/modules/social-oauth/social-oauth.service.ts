/* eslint-disable prettier/prettier */
import { Injectable, HttpStatus, Logger } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { ConfigService } from '@nestjs/config';
import * as crypto from 'crypto';
import { SocialConnection, SocialPlatform } from './social-connection.schema';
import { PkceStore } from './pkce-store.schema';
import { User } from '../user/user.schema';
import { TikTokOAuthService } from './platforms/tiktok-oauth.service';
import { InstagramOAuthService } from './platforms/instagram-oauth.service';
import { YouTubeOAuthService } from './platforms/youtube-oauth.service';
import { encryptToken, decryptToken } from 'src/utils/encryption.util';
import { CONFIG } from 'src/constants/config.constant';
import {
  SerializeHttpResponse,
  SerializeHttpError,
} from 'src/utils/serializer';
import {
  OAUTH_SUCCESS,
  OAUTH_ERRORS,
} from 'src/constants/api-response/social-oauth.response';

@Injectable()
export class SocialOAuthService {
  private readonly encryptionKey: string;
  private readonly logger = new Logger(SocialOAuthService.name);

  constructor(
    @InjectModel(SocialConnection.name)
    private readonly socialConnectionModel: Model<SocialConnection>,
    @InjectModel(PkceStore.name)
    private readonly pkceStoreModel: Model<PkceStore>,
    @InjectModel(User.name)
    private readonly userModel: Model<User>,
    private readonly tiktokOAuthService: TikTokOAuthService,
    private readonly instagramOAuthService: InstagramOAuthService,
    private readonly youtubeOAuthService: YouTubeOAuthService,
    private readonly configService: ConfigService,
  ) {
    this.encryptionKey =
      this.configService.get<string>(CONFIG.OAUTH_ENCRYPTION_KEY) || '';

    // Validate encryption key is configured
    if (!this.encryptionKey) {
      this.logger.error(
        '❌ OAUTH_ENCRYPTION_KEY is not configured. OAuth tokens will not be secure.',
      );
    }
  }

  /**
   * Generate a cryptographically secure random state value
   */
  private generateSecureState(): string {
    return crypto.randomBytes(32).toString('hex');
  }

  async generateAuthorizationUrl(userId: string, platform: SocialPlatform, redirectPath?: string) {
    try {
      // Generate cryptographically secure random state
      const state = this.generateSecureState();

      // Store state in database with 10-minute expiry
      const expiresAt = new Date(Date.now() + 10 * 60 * 1000);
      await this.pkceStoreModel.create({
        state,
        userId,
        platform,
        expiresAt,
        redirectPath,
      });

      let authUrl: string;

      switch (platform) {
        case SocialPlatform.TIKTOK:
          authUrl = await this.tiktokOAuthService.generateAuthUrl(state);
          break;
        case SocialPlatform.INSTAGRAM:
          authUrl = this.instagramOAuthService.generateAuthUrl(state);
          break;
        case SocialPlatform.YOUTUBE:
          authUrl = await this.youtubeOAuthService.generateAuthUrl(state);
          break;
        default:
          return SerializeHttpError(
            null,
            HttpStatus.BAD_REQUEST,
            OAUTH_ERRORS.INVALID_PLATFORM,
          );
      }

      return SerializeHttpResponse(
        { authUrl, state },
        HttpStatus.OK,
        OAUTH_SUCCESS.AUTHORIZATION_URL_GENERATED,
      );
    } catch (error) {
      return SerializeHttpError(
        null,
        HttpStatus.INTERNAL_SERVER_ERROR,
        error.message,
      );
    }
  }

  async handleCallback(code: string, state: string) {
    try {
      // Validate state is not empty
      if (!state) {
        return SerializeHttpError(
          null,
          HttpStatus.BAD_REQUEST,
          'State parameter is required',
        );
      }

      // Look up state in database
      const stateRecord = await this.pkceStoreModel.findOne({ state });

      if (!stateRecord) {
        return SerializeHttpError(
          null,
          HttpStatus.BAD_REQUEST,
          'Invalid or expired state parameter',
        );
      }

      // Check if state has expired
      if (new Date() > stateRecord.expiresAt) {
        await this.pkceStoreModel.deleteOne({ state });
        return SerializeHttpError(
          null,
          HttpStatus.BAD_REQUEST,
          'State parameter has expired',
        );
      }

      const { userId, platform, redirectPath } = stateRecord;

      let tokenData: any;
      let userInfo: any;

      // Exchange code for tokens based on platform
      switch (platform) {
        case SocialPlatform.TIKTOK:
          // PKCE: Pass state to retrieve code_verifier from database
          tokenData = await this.tiktokOAuthService.exchangeCodeForToken(
            code,
            state,
          );
          if (tokenData.status) return tokenData; // Error response
          userInfo = await this.tiktokOAuthService.getUserInfo(
            tokenData.accessToken,
          );
          break;
        case SocialPlatform.INSTAGRAM:
          tokenData =
            await this.instagramOAuthService.exchangeCodeForToken(code);
          if (tokenData.status) return tokenData;
          userInfo = await this.instagramOAuthService.getUserInfo(
            tokenData.accessToken,
          );
          break;
        case SocialPlatform.YOUTUBE:
          tokenData = await this.youtubeOAuthService.exchangeCodeForToken(code, state);
          if (tokenData.status) return tokenData;
          userInfo = await this.youtubeOAuthService.getUserInfo(
            tokenData.accessToken,
          );
          break;
        default:
          return SerializeHttpError(
            null,
            HttpStatus.BAD_REQUEST,
            OAUTH_ERRORS.INVALID_PLATFORM,
          );
      }

      if (userInfo.status) return userInfo; // Error response

      // Encrypt tokens
      const encryptedAccessToken = encryptToken(
        tokenData.accessToken,
        this.encryptionKey,
      );
      const encryptedRefreshToken = tokenData.refreshToken
        ? encryptToken(tokenData.refreshToken, this.encryptionKey)
        : null;

      // Calculate token expiry
      const tokenExpiry = new Date(Date.now() + tokenData.expiresIn * 1000);

      // Save or update connection
      const connection = await this.socialConnectionModel.findOneAndUpdate(
        { userId, platform },
        {
          userId,
          platform,
          platformUserId: userInfo.platformUserId,
          platformUsername: userInfo.platformUsername,
          profileUrl: userInfo.profileUrl,
          accessToken: encryptedAccessToken,
          refreshToken: encryptedRefreshToken,
          tokenExpiry,
          scopes: tokenData.scopes,
          isActive: true,
          lastRefreshed: new Date(),
        },
        { upsert: true, new: true, runValidators: true },
      );

      // Add platform to user's connectedPlatforms array
      await this.userModel.findByIdAndUpdate(userId, {
        $addToSet: { connectedPlatforms: platform },
      });

      // Delete the state record to prevent replay attacks
      await this.pkceStoreModel.deleteOne({ state });

      return SerializeHttpResponse(
        {
          platform,
          username: userInfo.platformUsername,
          profileUrl: userInfo.profileUrl,
          redirectPath,
        },
        HttpStatus.OK,
        OAUTH_SUCCESS.PLATFORM_CONNECTED,
      );
    } catch (error) {
      this.logger.error('OAuth callback error:', error);
      return SerializeHttpError(
        null,
        HttpStatus.INTERNAL_SERVER_ERROR,
        error.message,
      );
    }
  }

  async getUserConnections(userId: string) {
    try {
      const connections = await this.socialConnectionModel
        .find({ userId, isActive: true })
        .select('-accessToken -refreshToken')
        .lean();

      return SerializeHttpResponse(
        connections,
        HttpStatus.OK,
        OAUTH_SUCCESS.CONNECTIONS_FETCHED,
      );
    } catch (error) {
      return SerializeHttpError(
        null,
        HttpStatus.INTERNAL_SERVER_ERROR,
        error.message,
      );
    }
  }

  async disconnectPlatform(userId: string, connectionId: string) {
    try {
      const connection = await this.socialConnectionModel.findOne({
        _id: connectionId,
        userId,
      });

      if (!connection) {
        return SerializeHttpError(
          null,
          HttpStatus.NOT_FOUND,
          OAUTH_ERRORS.CONNECTION_NOT_FOUND,
        );
      }

      connection.isActive = false;
      await connection.save();

      // Remove platform from user's connectedPlatforms array
      await this.userModel.findByIdAndUpdate(userId, {
        $pull: { connectedPlatforms: connection.platform },
      });

      return SerializeHttpResponse(
        null,
        HttpStatus.OK,
        OAUTH_SUCCESS.PLATFORM_DISCONNECTED,
      );
    } catch (error) {
      return SerializeHttpError(
        null,
        HttpStatus.INTERNAL_SERVER_ERROR,
        error.message,
      );
    }
  }

  async refreshToken(connectionId: string, userId: string) {
    try {
      const connection = await this.socialConnectionModel.findOne({
        _id: connectionId,
        userId,
        isActive: true,
      });

      if (!connection) {
        this.logger.error(
          `Connection not found - connectionId: ${connectionId}, userId: ${userId}`,
        );
        return SerializeHttpError(
          null,
          HttpStatus.NOT_FOUND,
          OAUTH_ERRORS.CONNECTION_NOT_FOUND,
        );
      }

      const decryptedRefreshToken = connection.refreshToken
        ? decryptToken(connection.refreshToken, this.encryptionKey)
        : null;

      if (!decryptedRefreshToken) {
        this.logger.error(
          `No refresh token available for platform: ${connection.platform}, connectionId: ${connectionId}`,
        );
        return SerializeHttpError(
          null,
          HttpStatus.BAD_REQUEST,
          OAUTH_ERRORS.REFRESH_FAILED,
        );
      }

      this.logger.log(
        `Attempting to refresh token for platform: ${connection.platform}`,
      );

      let tokenData: any;

      switch (connection.platform) {
        case SocialPlatform.TIKTOK:
          tokenData = await this.tiktokOAuthService.refreshAccessToken(
            decryptedRefreshToken,
          );
          break;
        case SocialPlatform.INSTAGRAM:
          // Instagram uses access token for refresh
          const decryptedAccessToken = decryptToken(
            connection.accessToken,
            this.encryptionKey,
          );
          tokenData =
            await this.instagramOAuthService.refreshAccessToken(
              decryptedAccessToken,
            );
          break;
        case SocialPlatform.YOUTUBE:
          tokenData = await this.youtubeOAuthService.refreshAccessToken(
            decryptedRefreshToken,
          );
          break;
        default:
          return SerializeHttpError(
            null,
            HttpStatus.BAD_REQUEST,
            OAUTH_ERRORS.INVALID_PLATFORM,
          );
      }

      if (tokenData.status) {
        this.logger.error(
          `Token refresh failed for ${connection.platform}:`,
          tokenData.message,
        );
        return tokenData; // Error response
      }

      // Encrypt new tokens
      connection.accessToken = encryptToken(
        tokenData.accessToken,
        this.encryptionKey,
      );
      if (tokenData.refreshToken) {
        connection.refreshToken = encryptToken(
          tokenData.refreshToken,
          this.encryptionKey,
        );
      }
      connection.tokenExpiry = new Date(
        Date.now() + tokenData.expiresIn * 1000,
      );
      connection.lastRefreshed = new Date();
      await connection.save();

      this.logger.log(
        `Token refreshed successfully for ${connection.platform}, new expiry: ${connection.tokenExpiry}`,
      );

      return SerializeHttpResponse(
        { refreshed: true },
        HttpStatus.OK,
        OAUTH_SUCCESS.TOKEN_REFRESHED,
      );
    } catch (error) {
      this.logger.error('Token refresh error:', error.message);
      return SerializeHttpError(
        null,
        HttpStatus.INTERNAL_SERVER_ERROR,
        error.message,
      );
    }
  }

  async getDecryptedConnection(
    connectionId: string,
    userId: string,
    refreshAttempted = false,
  ) {
    const connection = await this.socialConnectionModel.findOne({
      _id: connectionId,
      userId,
      isActive: true,
    });

    if (!connection) {
      this.logger.warn(
        `getDecryptedConnection: Connection not found - connectionId: ${connectionId}`,
      );
      return null;
    }

    // Log token status
    this.logger.log(`
📊 Token Status for ${connection.platform}:
  - Token Expiry: ${connection.tokenExpiry}
  - Current Time: ${new Date()}
  - Is Expired: ${connection.tokenExpiry && new Date() > connection.tokenExpiry}
  - Last Refreshed: ${connection.lastRefreshed}
  - Has Refresh Token: ${!!connection.refreshToken}
    `);

    // Check if token is expired
    if (connection.tokenExpiry && new Date() > connection.tokenExpiry) {
      this.logger.log(
        `Token expired for ${connection.platform}, attempting refresh...`,
      );

      // Prevent infinite recursion - only attempt refresh once
      if (refreshAttempted) {
        this.logger.error(
          `Token refresh already attempted for ${connection.platform}, returning null`,
        );
        return null; // Token refresh failed, return null
      }

      // Auto-refresh token
      const refreshResult = await this.refreshToken(connectionId, userId);

      // Check if refresh was successful
      if (refreshResult.status !== HttpStatus.OK) {
        this.logger.error(
          `Token refresh failed for ${connection.platform}: ${refreshResult.message}`,
        );
        return null; // Refresh failed
      }

      // Fetch the updated connection (non-recursive, just re-fetch)
      return this.getDecryptedConnection(connectionId, userId, true);
    }

    return {
      ...connection.toObject(),
      accessToken: decryptToken(connection.accessToken, this.encryptionKey),
      refreshToken: connection.refreshToken
        ? decryptToken(connection.refreshToken, this.encryptionKey)
        : null,
    };
  }
}
