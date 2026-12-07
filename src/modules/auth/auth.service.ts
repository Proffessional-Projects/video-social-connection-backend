import * as bcrypt from 'bcrypt';
import { Model, Types } from 'mongoose';
import { JwtService } from '@nestjs/jwt';
import { OtpService } from './otp.service';
import { SignupDto } from './dto/signup.dto';
import { AppleDto } from './dto/apple.dto';
import { ConfigService } from '@nestjs/config';
import { InjectModel } from '@nestjs/mongoose';
import {
  UserEmailDto,
  VerifyResetPasswordDto,
} from './dto/forgot-password.dto';
import {
  CONFIG,
  DEFAULT_TOKEN_VALIDITY,
  EMAIL_TOKEN_VALIDITY,
  USE_REFRESH_TOKEN,
} from 'src/constants/config.constant';

import { SignInDto } from './dto/signin.dto';
import {
  AUTH_ERRORS,
  AUTH_SUCCESS,
} from 'src/constants/api-response/auth.response';

import { createHashPassword } from 'src/utils/auth.util';
import { SerializeHttpError, SerializeHttpResponse } from 'src/utils/serializer';
import { HttpStatus, Injectable, UnauthorizedException } from '@nestjs/common';

import { ITemplates } from 'src/types/templates.type';
import { TOKEN_TYPES } from 'src/constants/auth.constant';
import { User } from '../user/user.schema';
import { USER_ROLES, USER_STATUS } from 'src/constants/user.constant';
import { ChangePasswordDto } from './dto/change-password.dto';
import { BrevoMailService } from '../email/brevo-email.service';
import { SocialAuthService } from './social-auth.service';
import { RefreshTokenService } from './refresh-token.service';
import { OTP_TYPE } from 'src/types/otp.type';
import { EMAIL_SUBJECT } from 'src/types/email.type';
import { GoogleDto } from './dto/google.dto';

@Injectable()
export class AuthService {
  constructor(
    @InjectModel(User.name) private readonly userModel: Model<User>,
    private readonly jwtService: JwtService,
    private readonly otpService: OtpService,
    private readonly brevoMailService: BrevoMailService,
    private readonly configService: ConfigService,
    private readonly socialAuthService: SocialAuthService,
    private readonly refreshTokenService: RefreshTokenService,
  ) { }

  async verifyPassword(plainTextPassword: string, hashedPassword: string) {
    return bcrypt.compare(plainTextPassword, hashedPassword);
  }

  async validateUser(email: string, password: string): Promise<any> {
    const user = await this.userModel.findOne({ email });
    if (user && (await bcrypt.compare(password, user.password))) {
      if (!user.emailVerified) {
        throw new UnauthorizedException(AUTH_ERRORS.EMAIL_NOT_VERIFIED);
      }

      const { password, ...result } = user.toObject();
      return result;
    }
    return null;
  }

  async verifyToken(token: string, type: TOKEN_TYPES) {
    try {
      const secret = this.configService.get<string>(CONFIG.JWT_SECRET);
      const response = await this.jwtService.verify(token, { secret });
      if (response.type !== type) {
        return { success: false, message: AUTH_ERRORS.INVALID_TOKEN, payload: null };
      }
      return { success: true, message: AUTH_SUCCESS.VALID_TOKEN, payload: response };
    } catch {
      return { success: false, message: AUTH_ERRORS.INVALID_TOKEN, payload: null };
    }
  }

  generateToken(
    userId: string,
    email: string,
    expiresIn: number,
    type: TOKEN_TYPES,
  ) {
    const payload = { sub: userId, email, type };
    const secret = this.configService.get<string>(CONFIG.JWT_SECRET);

    return this.jwtService.sign(payload, {
      secret,
      expiresIn,
    });
  }

  // Admin will signup only!
  async signup(data: SignupDto) {
    const user = await this.userModel.findOne({
      email: data.email.toLowerCase(),
    });

    if (user) {
      return SerializeHttpResponse(
        null,
        HttpStatus.BAD_REQUEST,
        AUTH_ERRORS.DUPLICATE_EMAIL,
      );
    }

    const existingUsername = await this.userModel.findOne({
      user_name: data.user_name.toLowerCase(),
    });

    if (existingUsername) {
      return SerializeHttpResponse(
        null,
        HttpStatus.BAD_REQUEST,
        'Username already exists',
      );
    }

    const hashedPassword = await createHashPassword(data.password);

    // TODO: Need to have approval of ADMIN
    await this.userModel.create({
      ...data,
      password: hashedPassword,
      role: USER_ROLES.OWNER,
    });

    const otpData = { email: data.email };

    await this.otpService.generateOTP(
      otpData,
      OTP_TYPE.SIGNUP,
      EMAIL_SUBJECT.SIGNUP_OTP,
    );

    return SerializeHttpResponse(
      true,
      HttpStatus.CREATED,
      AUTH_SUCCESS.ACCOUNT_CREATION,
    );
  }

  async signIn(data: SignInDto) {
    const user = await this.userModel.findOne({
      $or: [
        { email: data.emailOrUsername.toLowerCase() },
        { user_name: data.emailOrUsername.toLowerCase() },
      ],
    });

    if (!user) {
      return SerializeHttpResponse(
        null,
        HttpStatus.UNAUTHORIZED,
        AUTH_ERRORS.INCORRECT_CREDENTIALS,
      );
    }

    const verify = await this.verifyPassword(data.password, user.password);

    if (!verify) {
      return SerializeHttpResponse(
        null,
        HttpStatus.UNAUTHORIZED,
        AUTH_ERRORS.INCORRECT_CREDENTIALS,
      );
    }

    const LOGIN_NOT_ALLOWED = [USER_STATUS.UNAPPROVED, USER_STATUS.INACTIVE];

    if (LOGIN_NOT_ALLOWED.includes(user.status)) {
      return SerializeHttpResponse(
        null,
        HttpStatus.UNAUTHORIZED,
        AUTH_ERRORS.INCORRECT_CREDENTIALS,
      );
    }

    // Check if email is verified - if not, send OTP and require verification
    if (!user.emailVerified) {
      // Automatically send OTP for email verification
      await this.otpService.generateOTP(
        { email: user.email },
        OTP_TYPE.SIGNUP,
        EMAIL_SUBJECT.SIGNUP_OTP,
      );

      return SerializeHttpResponse(
        {
          emailVerified: false,
          email: user.email,
        },
        HttpStatus.FORBIDDEN,
        AUTH_ERRORS.EMAIL_NOT_VERIFIED,
      );
    }

    // Use refresh token feature if enabled, otherwise use old token flow
    if (USE_REFRESH_TOKEN) {
      const tokens = await this.refreshTokenService.generateTokens(
        user._id.toString(),
        user.email,
      );

      return SerializeHttpResponse(
        {
          accessToken: tokens.accessToken,
          refreshToken: tokens.refreshToken,
          expiresIn: tokens.expiresIn,
          refreshExpiresIn: tokens.refreshExpiresIn,
          user: user.toJSON(),
        },
        HttpStatus.OK,
        AUTH_SUCCESS.ACCOUNT_LOGIN,
      );
    } else {
      // Old token flow (backward compatible)
      const token = this.generateToken(
        user._id.toString(),
        user.email,
        DEFAULT_TOKEN_VALIDITY,
        TOKEN_TYPES.SIGNIN_TOKEN,
      );

      return SerializeHttpResponse(
        { token, user: user.toJSON() },
        HttpStatus.OK,
        AUTH_SUCCESS.ACCOUNT_LOGIN,
      );
    }
  }

  async forgotPassword(data: UserEmailDto) {
    const user = await this.userModel.findOne({
      email: data.email.toLowerCase(),
    });

    if (!user) {
      return SerializeHttpResponse(
        null,
        HttpStatus.NOT_FOUND,
        AUTH_ERRORS.USER_NOT_FOUND,
      );
    }

    const token = this.generateToken(
      user._id.toString(),
      user.email,
      EMAIL_TOKEN_VALIDITY,
      TOKEN_TYPES.RESET_PASSWORD_TOKEN,
    );

    const emailData = {
      name: user.name || user.user_name || 'User',
      email: data.email,
      token: token,
      url: this.configService.get<string>(CONFIG.FRONTEND_URL),
    };

    const template = await this.brevoMailService.loadTemplate(
      ITemplates.FORGOT_PASSWORD,
      emailData,
    );

    const subject = 'Forgot Password';
    const sendResponse = await this.brevoMailService.sendEmail(
      data.email,
      subject,
      template,
    );

    if (!sendResponse) {
      SerializeHttpError(
        null,
        HttpStatus.SERVICE_UNAVAILABLE,
        AUTH_ERRORS.FORGOT_PASSWORD,
      );
    }

    return SerializeHttpResponse(
      null,
      HttpStatus.OK,
      AUTH_SUCCESS.FORGOT_PASSWORD,
    );
  }

  async verifyResetPassword(data: VerifyResetPasswordDto) {
    const verifiedToken = await this.verifyToken(
      data.token,
      TOKEN_TYPES.RESET_PASSWORD_TOKEN,
    );

    if (!verifiedToken.success || !verifiedToken.payload) {
      return SerializeHttpResponse(
        null,
        HttpStatus.FORBIDDEN,
        AUTH_ERRORS.INVALID_TOKEN,
      );
    }

    // Validate that the email in the token matches the email in the request
    const tokenEmail = verifiedToken.payload.email?.toLowerCase();
    const requestEmail = data.email.toLowerCase();

    if (tokenEmail !== requestEmail) {
      return SerializeHttpResponse(
        null,
        HttpStatus.BAD_REQUEST,
        'Token does not match the provided email',
      );
    }

    const hashedPassword = await createHashPassword(data.password);

    const user = await this.userModel.findOneAndUpdate(
      { email: requestEmail },
      { password: hashedPassword },
      { new: true },
    );

    // Revoke all existing refresh tokens for security
    if (user) {
      await this.refreshTokenService.revokeAllUserTokens(user._id.toString());
    }

    return SerializeHttpResponse(
      null,
      HttpStatus.OK,
      AUTH_SUCCESS.RESET_PASSWORD,
    );
  }

  async changePassword(userId: string, data: ChangePasswordDto) {
    const user = await this.userModel.findById(userId);

    if (!user) {
      return SerializeHttpResponse(
        null,
        HttpStatus.NOT_FOUND,
        AUTH_ERRORS.USER_NOT_FOUND,
      );
    }

    const isPasswordValid = await this.verifyPassword(
      data.currentPassword,
      user.password,
    );

    if (!isPasswordValid) {
      return SerializeHttpResponse(
        null,
        HttpStatus.BAD_REQUEST,
        AUTH_ERRORS.INCORRECT_CURRENT_PASSWORD,
      );
    }

    const hashedPassword = await createHashPassword(data.newPassword);
    user.password = hashedPassword;
    await user.save();

    // Revoke all existing refresh tokens for security
    // This forces the user to re-authenticate on all devices
    await this.refreshTokenService.revokeAllUserTokens(userId);

    return SerializeHttpResponse(
      null,
      HttpStatus.OK,
      AUTH_SUCCESS.PASSWORD_CHANGED,
    );
  }

  async handleAppleAuth(data: AppleDto) {
    return await this.socialAuthService.verifyAppleToken(data.idToken);
  }

  async handleGoogleAuth(data: GoogleDto) {
    return await this.socialAuthService.verifyGoogleToken(data.token);
  }
}
