/* eslint-disable prettier/prettier */
import {
  Controller,
  Get,
  Delete,
  Post,
  Param,
  Query,
  UseGuards,
  Res,
  HttpStatus,
  Body,
} from '@nestjs/common';
import {
  ApiTags,
  ApiOperation,
  ApiBearerAuth,
  ApiParam,
} from '@nestjs/swagger';
import { Response } from 'express';
import { SocialOAuthService } from './social-oauth.service';
import { SocialPlatform } from './social-connection.schema';
import { JwtAuthGuard } from 'src/guards/jwt-auth.guard';
import { GetUser } from 'src/decorator/user.decorator';
import { OAuthCallbackDto } from './dto/oauth-callback.dto';
import { SerializeHttpError } from 'src/utils/serializer';
import { OAUTH_ERRORS } from 'src/constants/api-response/social-oauth.response';

@Controller('oauth')
@ApiTags('Social OAuth')
export class SocialOAuthController {
  constructor(private readonly socialOAuthService: SocialOAuthService) { }

  @Get(':platform/authorize')
  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard)
  @ApiOperation({ summary: 'Initiate OAuth flow for a platform' })
  @ApiParam({ name: 'platform', enum: ['tiktok', 'instagram', 'youtube'] })
  async authorize(
    @GetUser('id') userId: string,
    @Param('platform') platform: string,
    @Query('redirectPath') redirectPath: string,
    @Res() res: Response,
  ) {
    try {
      const platformEnum = platform as SocialPlatform;

      if (!Object.values(SocialPlatform).includes(platformEnum)) {
        return res.status(HttpStatus.BAD_REQUEST).json({
          data: null,
          status: HttpStatus.BAD_REQUEST,
          message: OAUTH_ERRORS.INVALID_PLATFORM,
        });
      }

      const result = await this.socialOAuthService.generateAuthorizationUrl(
        userId,
        platformEnum,
        redirectPath,
      );

      // if (result.status === HttpStatus.OK) {
      //   // Redirect to OAuth provider
      //   return res.redirect(result.data.authUrl);
      // }

      return res.status(result.status).json(result);
    } catch (error: any) {
      return res.status(HttpStatus.INTERNAL_SERVER_ERROR).json({
        data: null,
        status: HttpStatus.INTERNAL_SERVER_ERROR,
        message: error.message,
      });
    }
  }

  @Get(':platform/callback')
  @ApiOperation({ summary: 'Handle OAuth callback from platform' })
  @ApiParam({ name: 'platform', enum: ['tiktok', 'instagram', 'youtube'] })
  async callback(
    @Param('platform') platform: string,
    @Query() query: OAuthCallbackDto,
    @Res() res: Response,
  ) {
    // Default redirect path if not specified
    const defaultRedirectPath = '/onboarding/platforms';

    try {
      if (query.error) {
        // Sanitize error parameter to prevent open redirect
        const sanitizedError = encodeURIComponent(query.error.substring(0, 100));
        return res.redirect(
          `${process.env.FRONTEND_URL}${defaultRedirectPath}?error=${sanitizedError}`,
        );
      }

      // Validate state parameter is present
      if (!query.state) {
        return res.redirect(
          `${process.env.FRONTEND_URL}${defaultRedirectPath}?error=invalid_state`,
        );
      }

      const result = await this.socialOAuthService.handleCallback(
        query.code,
        query.state,
      );

      if (result.status === HttpStatus.OK) {
        // Use dynamic redirect path from the OAuth initiation, fallback to default
        const redirectPath = result.data?.redirectPath || defaultRedirectPath;
        const profileUrl = result.data?.profileUrl ? encodeURIComponent(result.data.profileUrl) : '';
        const username = result.data?.username ? encodeURIComponent(result.data.username) : '';

        // Redirect to frontend success page with connected account info
        return res.redirect(
          `${process.env.FRONTEND_URL}${redirectPath}?platform=${platform}&success=true&profileUrl=${profileUrl}&username=${username}`,
        );
      }

      // Use redirectPath from result if available (for error cases where we still have it)
      const errorRedirectPath = result.data?.redirectPath || defaultRedirectPath;
      return res.redirect(
        `${process.env.FRONTEND_URL}${errorRedirectPath}?error=connection_failed`,
      );
    } catch (error) {
      return res.redirect(
        `${process.env.FRONTEND_URL}${defaultRedirectPath}?error=server_error`,
      );
    }
  }

  @Get('connections')
  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard)
  @ApiOperation({ summary: 'Get user connected platforms' })
  async getConnections(@GetUser('id') userId: string) {
    try {
      return await this.socialOAuthService.getUserConnections(userId);
    } catch (error) {
      return SerializeHttpError(
        null,
        HttpStatus.INTERNAL_SERVER_ERROR,
        error.message,
      );
    }
  }

  @Delete('connections/:connectionId')
  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard)
  @ApiOperation({ summary: 'Disconnect a platform' })
  async disconnectPlatform(
    @GetUser('id') userId: string,
    @Param('connectionId') connectionId: string,
  ) {
    try {
      return await this.socialOAuthService.disconnectPlatform(
        userId,
        connectionId,
      );
    } catch (error) {
      return SerializeHttpError(
        null,
        HttpStatus.INTERNAL_SERVER_ERROR,
        error.message,
      );
    }
  }

  @Post('connections/:connectionId/refresh')
  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard)
  @ApiOperation({ summary: 'Manually refresh OAuth token' })
  async refreshToken(
    @GetUser('id') userId: string,
    @Param('connectionId') connectionId: string,
  ) {
    try {
      return await this.socialOAuthService.refreshToken(connectionId, userId);
    } catch (error) {
      return SerializeHttpError(
        null,
        HttpStatus.INTERNAL_SERVER_ERROR,
        error.message,
      );
    }
  }
}
