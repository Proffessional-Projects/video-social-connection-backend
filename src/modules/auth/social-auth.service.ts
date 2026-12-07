/* eslint-disable prettier/prettier */
import * as jwt from 'jsonwebtoken';
import * as jwksClient from 'jwks-rsa';
import { Model } from 'mongoose';
import { Injectable, HttpStatus } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { User } from '../user/user.schema';
import { SerializeHttpResponse } from 'src/utils/serializer';
import {
  AUTH_ERRORS,
  AUTH_SUCCESS,
} from 'src/constants/api-response/auth.response';
import { AUTH_PROVIDER, TOKEN_TYPES } from 'src/constants/auth.constant';
import { USER_ROLES, USER_STATUS } from 'src/constants/user.constant';
import { createHashPassword } from 'src/utils/auth.util';
import { RefreshTokenService } from './refresh-token.service';
import {
  USE_REFRESH_TOKEN,
  DEFAULT_TOKEN_VALIDITY,
  CONFIG,
} from 'src/constants/config.constant';
import { JwtService } from '@nestjs/jwt';
import { ConfigService } from '@nestjs/config';
import axios from 'axios';

interface CreateUserData {
  email: string;
  name: string;
  provider: AUTH_PROVIDER;
}

@Injectable()
export class SocialAuthService {
  constructor(
    @InjectModel(User.name) private readonly userModel: Model<User>,
    private readonly refreshTokenService: RefreshTokenService,
    private readonly jwtService: JwtService,
    private readonly configService: ConfigService,
  ) {}

  async verifyAppleToken(idToken: string) {
    try {
      console.log('Apple Auth: Starting verification');

      const decodedHeader = jwt.decode(idToken, { complete: true });
      if (!decodedHeader || typeof decodedHeader === 'string') {
        return SerializeHttpResponse(
          null,
          HttpStatus.BAD_REQUEST,
          AUTH_ERRORS.INVALID_APPLE_TOKEN,
        );
      }
      const kid = decodedHeader.header.kid;
      const alg = decodedHeader.header.alg;

      const client = jwksClient({
        jwksUri: 'https://appleid.apple.com/auth/keys',
        cache: true,
        cacheMaxEntries: 5,
        cacheMaxAge: 600000, // 10 min
      });

      const key = await client.getSigningKey(kid);
      const publicKey = key.getPublicKey();

      let payload: any;
      try {
        payload = jwt.verify(idToken, publicKey, { algorithms: ['RS256'] });
      } catch (error) {
        console.error('Apple Auth: JWT verification failed', error);
        return SerializeHttpResponse(
          null,
          HttpStatus.BAD_REQUEST,
          AUTH_ERRORS.INVALID_APPLE_TOKEN,
        );
      }

      // Claims validation
      const appleBundleId = this.configService.get<string>('APPLE_BUNDLE_ID');
      if (
        payload.iss !== 'https://appleid.apple.com' ||
        payload.aud !== appleBundleId
      ) {
        console.error('Apple Auth: Invalid issuer or audience', payload);
        return SerializeHttpResponse(
          null,
          HttpStatus.BAD_REQUEST,
          AUTH_ERRORS.INVALID_APPLE_TOKEN,
        );
      }

      if (!payload.email || !payload.email_verified) {
        console.error('Apple Auth: Missing or unverified email', payload);
        return SerializeHttpResponse(
          null,
          HttpStatus.BAD_REQUEST,
          AUTH_ERRORS.INVALID_APPLE_TOKEN,
        );
      }

      const user = await this.userModel.findOne({ email: payload.email });
      if (user) {
        const loggedData = await this.loginUser(user);
        return SerializeHttpResponse(
          loggedData,
          HttpStatus.OK,
          AUTH_SUCCESS.ACCOUNT_LOGIN,
        );
      }

      const name = payload.name || payload.email.split('@')[0];

      // TODO: Create new user according to your requirements
      const newUser = await this.userModel.create({
        email: payload.email,
        name,
        provider: AUTH_PROVIDER.APPLE,
        status: USER_STATUS.ACTIVE,
        emailVerified: true,
      });

      const loggedData = await this.loginUser(newUser);

      return SerializeHttpResponse(
        loggedData,
        HttpStatus.CREATED,
        AUTH_SUCCESS.APPLE_ACCOUNT_CREATION,
      );
    } catch (error) {
      console.error('Apple Auth Error:', error);
      return SerializeHttpResponse(
        null,
        HttpStatus.INTERNAL_SERVER_ERROR,
        AUTH_ERRORS.ACCOUNT_LOGIN,
      );
    }
  }

  async verifyGoogleToken(accessToken: string) {
    try {
      console.log('Google Auth: Starting verification');

      let userInfo: any;
      try {
        const response = await axios.get(
          'https://www.googleapis.com/oauth2/v3/userinfo',
          {
            headers: {
              Authorization: `Bearer ${accessToken}`,
            },
          },
        );
        userInfo = response.data;
      } catch (error) {
        return SerializeHttpResponse(
          null,
          HttpStatus.BAD_REQUEST,
          AUTH_ERRORS.INVALID_GOOGLE_TOKEN,
        );
      }

      if (!userInfo?.email) {
        return SerializeHttpResponse(
          null,
          HttpStatus.NOT_FOUND,
          AUTH_ERRORS.USER_NOT_FOUND,
        );
      }

      if (!userInfo?.email || !userInfo?.email_verified) {
        console.error('Google Auth: Missing or unverified email', userInfo);
        return SerializeHttpResponse(
          null,
          HttpStatus.BAD_REQUEST,
          AUTH_ERRORS.INVALID_GOOGLE_TOKEN,
        );
      }

      const user = await this.userModel.findOne({ email: userInfo.email });
      if (user) {
        const loggedData = await this.loginUser(user);
        return SerializeHttpResponse(
          loggedData,
          HttpStatus.OK,
          AUTH_SUCCESS.ACCOUNT_LOGIN,
        );
      }

      const name = userInfo.name || userInfo.email.split('@')[0];

      // Generate a unique user_name from the email prefix
      const baseUserName = userInfo.email.split('@')[0].toLowerCase().replace(/[^a-z0-9_]/g, '_');
      const existingWithName = await this.userModel.findOne({ user_name: baseUserName });
      const user_name = existingWithName
        ? `${baseUserName}_${Date.now()}`
        : baseUserName;

      // Google users don't have a password; use a random hashed value they can't log in with
      const randomPassword = await createHashPassword(Math.random().toString(36) + Date.now().toString(36));

      const newUser = await this.userModel.create({
        email: userInfo.email,
        name,
        user_name,
        password: randomPassword,
        provider: AUTH_PROVIDER.GOOGLE,
        status: USER_STATUS.ACTIVE,
        emailVerified: true,
        role: USER_ROLES.OWNER,
      });

      const loggedData = await this.loginUser(newUser);

      return SerializeHttpResponse(
        loggedData,
        HttpStatus.CREATED,
        AUTH_SUCCESS.GOOGLE_ACCOUNT_CREATION,
      );
    } catch (error) {
      console.error('Google Auth Error:', error);
      return SerializeHttpResponse(
        null,
        HttpStatus.INTERNAL_SERVER_ERROR,
        AUTH_ERRORS.ACCOUNT_LOGIN,
      );
    }
  }

  private async loginUser(user: any) {
    // Use refresh token feature if enabled, otherwise use old token flow
    if (USE_REFRESH_TOKEN) {
      const tokens = await this.refreshTokenService.generateTokens(
        user._id.toString(),
        user.email,
      );

      return {
        accessToken: tokens.accessToken,
        refreshToken: tokens.refreshToken,
        expiresIn: tokens.expiresIn,
        refreshExpiresIn: tokens.refreshExpiresIn,
        user: user.toJSON(),
      };
    } else {
      // Old token flow (backward compatible)
      const token = this.jwtService.sign(
        {
          sub: user._id.toString(),
          email: user.email,
          type: TOKEN_TYPES.SIGNIN_TOKEN,
        },
        {
          secret: this.configService.get<string>(CONFIG.JWT_SECRET),
          expiresIn: DEFAULT_TOKEN_VALIDITY,
        },
      );

      return {
        token,
        user: user.toJSON(),
      };
    }
  }
}
