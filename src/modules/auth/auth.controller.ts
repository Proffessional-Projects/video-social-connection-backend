import {
  UserEmailDto,
  VerifyResetPasswordDto,
} from './dto/forgot-password.dto';
import { OtpDto } from './dto/otp.dto';
import { OtpService } from './otp.service';
import { SignupDto } from './dto/signup.dto';
import { SignInDto } from './dto/signin.dto';
import { AppleDto } from './dto/apple.dto';
import { RefreshTokenDto } from './dto/refresh-token.dto';
import { AuthService } from './auth.service';
import { RefreshTokenService } from './refresh-token.service';
import { OTP_TYPE } from 'src/types/otp.type';
import { UserService } from '../user/user.service';
import { GetUser } from 'src/decorator/user.decorator';
import { EMAIL_SUBJECT } from '../../types/email.type';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { JwtAuthGuard } from 'src/guards/jwt-auth.guard';
import { ChangePasswordDto } from './dto/change-password.dto';
import { Body, Controller, Get, Post, Res, UseGuards } from '@nestjs/common';
import { Response } from 'express';
import { GoogleDto } from './dto/google.dto';
import { Throttle } from '@nestjs/throttler';

@Controller('auth')
@ApiTags('Auth')
export class AuthController {
  constructor(
    private authService: AuthService,
    private readonly otpService: OtpService,
    private readonly userService: UserService,
    private readonly refreshTokenService: RefreshTokenService,
  ) {}

  @ApiBearerAuth()
  @Get('get-authenticated-user')
  @UseGuards(JwtAuthGuard)
  getAuthenticatedUser(@GetUser('id') userId: string) {
    return this.userService.findOne(userId);
  }

  @Post('signup')
  @Throttle({ short: { limit: 5, ttl: 60000 } }) // 5 signups per minute per IP
  signup(@Body() signUpDto: SignupDto) {
    return this.authService.signup(signUpDto);
  }

  @Post('login')
  @Throttle({ short: { limit: 5, ttl: 60000 }, medium: { limit: 10, ttl: 300000 } }) // 5 attempts per minute, 10 per 5 minutes
  async login(@Body() signInDto: SignInDto) {
    return this.authService.signIn(signInDto);
  }

  @Post('forgot-password')
  @Throttle({ short: { limit: 3, ttl: 60000 } }) // 3 requests per minute
  async forgotPassword(@Body() data: UserEmailDto) {
    return this.otpService.generateOTP(
      data,
      OTP_TYPE.FORGOT_PASSWORD,
      EMAIL_SUBJECT.FORGOT_PASSWORD_OTP,
    );
  }

  @Post('verify-forgot-password-otp')
  @Throttle({ short: { limit: 5, ttl: 60000 }, medium: { limit: 10, ttl: 300000 } }) // 5 per minute, 10 per 5 minutes
  async verifyForgotPasswordOtp(@Body() userInput: OtpDto) {
    return this.otpService.validateOTP(userInput, OTP_TYPE.FORGOT_PASSWORD);
  }

  @Post('verify-reset-password')
  @Throttle({ short: { limit: 5, ttl: 60000 } }) // 5 per minute
  async verifyResetPassword(@Body() data: VerifyResetPasswordDto) {
    return this.authService.verifyResetPassword(data);
  }

  @Post('verify-signup-otp')
  @Throttle({ short: { limit: 5, ttl: 60000 }, medium: { limit: 10, ttl: 300000 } }) // 5 per minute, 10 per 5 minutes
  async verifySignupOtp(@Body() userInput: OtpDto) {
    return this.otpService.verifySignupOtp(userInput);
  }

  @Post('resend-signup-otp')
  @Throttle({ short: { limit: 3, ttl: 60000 } }) // 3 requests per minute
  async resendSignupOtp(@Body() data: UserEmailDto) {
    return this.otpService.resendSignupOTP(data);
  }

  @Post('resend-forgot-password-otp')
  @Throttle({ short: { limit: 3, ttl: 60000 } }) // 3 requests per minute
  async resendForgotPasswordOtp(@Body() data: UserEmailDto) {
    return this.otpService.generateOTP(
      data,
      OTP_TYPE.FORGOT_PASSWORD,
      EMAIL_SUBJECT.FORGOT_PASSWORD_OTP,
    );
  }

  @ApiBearerAuth()
  @Post('change-password')
  @UseGuards(JwtAuthGuard)
  async changePassword(
    @GetUser('id') userId: string,
    @Body() data: ChangePasswordDto,
  ) {
    return this.authService.changePassword(userId, data);
  }

  @Post('apple/callback')
  async handleAppleAuth(@Body() appleDto: AppleDto, @Res() res: Response) {
    const response = await this.authService.handleAppleAuth(appleDto);
    return res.status(response.status).json(response);
  }

  @Post('google/callback')
  async handleGoogleAuth(@Body() googleDto: GoogleDto, @Res() res: Response) {
    const response = await this.authService.handleGoogleAuth(googleDto);
    return res.status(response.status).json(response);
  }

  @Post('refresh-token')
  async refreshToken(@Body() refreshTokenDto: RefreshTokenDto) {
    return this.refreshTokenService.refreshAccessToken(
      refreshTokenDto.refreshToken,
    );
  }

  @ApiBearerAuth()
  @Post('logout')
  @UseGuards(JwtAuthGuard)
  async logout(@Body() refreshTokenDto: RefreshTokenDto) {
    return this.refreshTokenService.revokeRefreshToken(
      refreshTokenDto.refreshToken,
    );
  }

  @ApiBearerAuth()
  @Post('logout-all-devices')
  @UseGuards(JwtAuthGuard)
  async logoutAllDevices(@GetUser('id') userId: string) {
    return this.refreshTokenService.revokeAllUserTokens(userId);
  }

  @ApiBearerAuth()
  @Get('active-sessions')
  @UseGuards(JwtAuthGuard)
  async getActiveSessions(@GetUser('id') userId: string) {
    return this.refreshTokenService.getUserActiveTokens(userId);
  }
}
