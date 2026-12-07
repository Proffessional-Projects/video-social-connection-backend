/* eslint-disable prettier/prettier */
import { Injectable, HttpStatus } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { User } from '../user/user.schema';
import {
  SocialConnection,
  SocialConnectionDocument,
  SocialPlatform,
} from 'src/modules/social-oauth/social-connection.schema';
import {
  SerializeHttpResponse,
  SerializeHttpError,
  HttpResponse,
} from 'src/utils/serializer';
import {
  ONBOARDING_SUCCESS,
  ONBOARDING_ERRORS,
} from 'src/constants/api-response/onboarding.response';
import { COMMON_ERRORS } from 'src/constants/api-response/common.response';

@Injectable()
export class OnboardingService {
  private readonly availableNiches = [
    'Commentary',
    'Ranking',
    'Gaming',
    'Animation',
  ];

  constructor(
    @InjectModel(User.name) private readonly userModel: Model<User>,
    @InjectModel(SocialConnection.name)
    private readonly socialConnectionModel: Model<SocialConnection>,
  ) { }

  getAvailableNiches(): HttpResponse<string[]> {
    try {
      return SerializeHttpResponse(
        this.availableNiches,
        HttpStatus.OK,
        ONBOARDING_SUCCESS.NICHES_FETCHED,
      );
    } catch (error) {
      return SerializeHttpError(
        null,
        error?.status || HttpStatus.INTERNAL_SERVER_ERROR,
        (error?.message as string) || ONBOARDING_ERRORS.FETCH_FAILED,
      );
    }
  }

  async saveNiches(
    userId: string,
    niches: string[],
  ): Promise<HttpResponse<{ contentNiches: string[] }>> {
    try {
      // Default to empty array if niches is undefined or null
      const selectedNiches = niches || [];

      // Validate that all niches are valid (only if niches are provided)
      if (selectedNiches.length > 0) {
        const invalidNiches = selectedNiches.filter(
          (niche) => !this.availableNiches.includes(niche),
        );

        if (invalidNiches.length > 0) {
          return SerializeHttpError(
            { invalidNiches },
            HttpStatus.BAD_REQUEST,
            ONBOARDING_ERRORS.INVALID_NICHE,
          );
        }
      }

      const user = await this.userModel.findById(userId).exec();

      if (!user) {
        return SerializeHttpError(
          null,
          HttpStatus.NOT_FOUND,
          COMMON_ERRORS.USER_NOT_FOUND,
        );
      }

      user.contentNiches = selectedNiches;
      user.isOnboarded = true;
      await user.save();

      return SerializeHttpResponse(
        { contentNiches: selectedNiches },
        HttpStatus.OK,
        ONBOARDING_SUCCESS.NICHES_SAVED,
      );
    } catch (error) {
      return SerializeHttpError(
        null,
        error?.status || HttpStatus.INTERNAL_SERVER_ERROR,
        (error?.message as string) || ONBOARDING_ERRORS.SAVE_FAILED,
      );
    }
  }

  async getSocialConnectionStatus(userId: string): Promise<
    HttpResponse<{
      isYoutubeConnected: boolean;
      isInstagramConnected: boolean;
      isTiktokConnected: boolean;
    }>
  > {
    try {
      const user = await this.userModel.findById(userId);

      if (!user) {
        return SerializeHttpError(
          null,
          HttpStatus.NOT_FOUND,
          COMMON_ERRORS.USER_NOT_FOUND,
        );
      }

      // Check which platforms are connected
      const connections = await this.socialConnectionModel.find({
        userId,
        isActive: true,
      });

      const isYoutubeConnected = connections.some(
        (conn) => conn.platform === SocialPlatform.YOUTUBE,
      );
      const isInstagramConnected = connections.some(
        (conn) => conn.platform === SocialPlatform.INSTAGRAM,
      );
      const isTiktokConnected = connections.some(
        (conn) => conn.platform === SocialPlatform.TIKTOK,
      );

      return SerializeHttpResponse(
        {
          isYoutubeConnected,
          isInstagramConnected,
          isTiktokConnected,
        },
        HttpStatus.OK,
        ONBOARDING_SUCCESS.CONNECTIONS_FETCHED,
      );
    } catch (error) {
      return SerializeHttpError(
        null,
        error?.status || HttpStatus.INTERNAL_SERVER_ERROR,
        (error?.message as string) || ONBOARDING_ERRORS.STATUS_FETCH_FAILED,
      );
    }
  }
}
