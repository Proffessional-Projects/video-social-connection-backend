import { Model, Connection } from 'mongoose';
import { ConfigService } from '@nestjs/config';
import { InjectModel, InjectConnection } from '@nestjs/mongoose';
import { HttpStatus, Injectable, Logger } from '@nestjs/common';
import { Otp } from './otp.schema';
import {
  CONFIG,
  DEV_OTP,
  DEFAULT_TOKEN_VALIDITY,
  EMAIL_TOKEN_VALIDITY,
  OTP_EXPIRY_MINUTES,
  OTP_LENGTH,
  OTP_MAX_ATTEMPTS,
  OTP_RESEND_COOLDOWN_SECONDS,
  USE_REFRESH_TOKEN,
  USE_TOTP,
} from 'src/constants/config.constant';
import { OtpDto } from './dto/otp.dto';
import { OTP_TYPE } from 'src/types/otp.type';
import { EMAIL_SUBJECT } from 'src/types/email.type';
import { SerializeHttpError, SerializeHttpResponse } from 'src/utils/serializer';
import {
  AUTH_ERRORS,
  AUTH_SUCCESS,
} from 'src/constants/api-response/auth.response';
import { RefreshTokenService } from './refresh-token.service';
import {
  generateSecureOTP,
  generateTOTP,
  generateTOTPSecret,
  verifyTOTP,
} from 'src/utils/auth.util';
import { ITemplates } from 'src/types/templates.type';
import {
  OTP_ERROR,
  OTP_SUCCESS,
} from 'src/constants/api-response/otp.response';
import { TOKEN_TYPES } from 'src/constants/auth.constant';
import { JwtService } from '@nestjs/jwt';
import { UserEmailDto } from './dto/forgot-password.dto';
import { User } from '../user/user.schema';
import { USER_STATUS } from 'src/constants/user.constant';
import { BrevoMailService } from '../email/brevo-email.service';

@Injectable()
export class OtpService {
  private readonly logger = new Logger(OtpService.name, { timestamp: true });
  constructor(
    @InjectModel(User.name) private readonly userModel: Model<User>,
    @InjectModel(Otp.name) private readonly otpModel: Model<Otp>,
    @InjectConnection() private readonly connection: Connection,
    private readonly brevoMailService: BrevoMailService,
    private readonly configService: ConfigService,
    private readonly jwtService: JwtService,
    private readonly refreshTokenService: RefreshTokenService,
  ) {}

  async generateOTP(
    userInput: UserEmailDto,
    accessType: OTP_TYPE,
    subject: EMAIL_SUBJECT,
  ) {
    const user = await this.userModel.findOne({ email: userInput.email });

    if (!user) {
      return SerializeHttpResponse(
        null,
        HttpStatus.NOT_FOUND,
        AUTH_ERRORS.USER_NOT_FOUND,
      );
    }

    // Check for recent OTP to prevent spam
    const recentOtp = await this.otpModel.findOne({
      email: userInput.email,
      accessType,
      isVerified: false,
      createdAt: {
        $gte: new Date(Date.now() - OTP_RESEND_COOLDOWN_SECONDS * 1000),
      },
    });

    if (recentOtp) {
      return SerializeHttpResponse(
        null,
        HttpStatus.TOO_MANY_REQUESTS,
        `Please wait ${OTP_RESEND_COOLDOWN_SECONDS} seconds before requesting a new OTP`,
      );
    }

    // Generate OTP based on configuration
    let otp: string;
    let secret: string | undefined;

    this.logger.log(
      this.configService.get<string>(CONFIG.NODE_ENV),
      'NODE_ENV',
    );
    const isDevelopment =
      this.configService.get<string>(CONFIG.NODE_ENV) === 'development';

    // TEMPORARILY COMMENTED OUT: Testing email delivery in dev mode
    // if (isDevelopment) {
    //   // Use predefined OTP in development environment for easier testing
    //   otp = DEV_OTP;
    // } else
    if (USE_TOTP) {
      // Use TOTP (Time-based OTP) - more secure
      secret = generateTOTPSecret();
      otp = generateTOTP(secret);
    } else {
      // Use cryptographically secure random OTP
      otp = generateSecureOTP(OTP_LENGTH);
    }

    // Calculate expiry time
    const expiresAt = new Date(Date.now() + OTP_EXPIRY_MINUTES * 60 * 1000);

    // Use bulkWrite for atomic operation - invalidate old OTPs and create new one
    // This reduces the race condition window significantly
    await this.otpModel.bulkWrite([
      // First operation: Mark all existing unverified OTPs as verified (invalidate them)
      {
        updateMany: {
          filter: {
            email: userInput.email,
            accessType,
            isVerified: false,
          },
          update: { $set: { isVerified: true } },
        },
      },
      // Second operation: Insert the new OTP
      {
        insertOne: {
          document: {
            otp,
            accessType,
            isVerified: false,
            email: userInput.email,
            secret,
            expiresAt,
            attempts: 0,
          },
        },
      },
    ]);

    // Send OTP via email
    const emailData = {
      otp,
      name: user.name || user.user_name || 'User',
      email: user.email,
    };
    const template = await this.brevoMailService.loadTemplate(
      ITemplates.OTP,
      emailData,
    );

    const sendResponse = await this.brevoMailService.sendEmail(
      user.email,
      subject,
      template,
    );

    if (!sendResponse) {
      SerializeHttpError(
        null,
        HttpStatus.SERVICE_UNAVAILABLE,
        OTP_ERROR.SEND_FAILED,
      );
    }

    return SerializeHttpResponse(true, HttpStatus.OK, OTP_SUCCESS.GENERATE_OTP);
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

  async validateOTP(userInput: OtpDto, accessType: OTP_TYPE) {
    const otpRecord = await this.otpModel.findOne({
      email: userInput.email,
      accessType: accessType,
      isVerified: false,
    });

    if (!otpRecord) {
      return SerializeHttpResponse(
        null,
        HttpStatus.FORBIDDEN,
        OTP_ERROR.OTP_NOT_VERIFIED,
      );
    }

    // Check if OTP has expired
    if (otpRecord.expiresAt && new Date() > otpRecord.expiresAt) {
      return SerializeHttpResponse(
        null,
        HttpStatus.FORBIDDEN,
        OTP_ERROR.OTP_EXPIRED,
      );
    }

    // Check max attempts
    if (otpRecord.attempts >= OTP_MAX_ATTEMPTS) {
      otpRecord.isVerified = true;
      await otpRecord.save();
      return SerializeHttpResponse(
        null,
        HttpStatus.FORBIDDEN,
        'Maximum OTP verification attempts exceeded. Please request a new OTP.',
      );
    }

    // Verify OTP
    let isValid = false;

    if (USE_TOTP && otpRecord.secret) {
      // Verify TOTP
      isValid = verifyTOTP(userInput.otp, otpRecord.secret);
    } else {
      // Verify simple OTP
      isValid = otpRecord.otp === userInput.otp;
    }

    // Update attempts
    otpRecord.attempts += 1;
    otpRecord.lastAttemptAt = new Date();

    if (!isValid) {
      await otpRecord.save();
      const remainingAttempts = OTP_MAX_ATTEMPTS - otpRecord.attempts;
      return SerializeHttpResponse(
        null,
        HttpStatus.FORBIDDEN,
        `Invalid OTP. ${remainingAttempts} attempt(s) remaining.`,
      );
    }

    // OTP is valid
    otpRecord.isVerified = true;
    await otpRecord.save();

    const resetToken = this.generateToken(
      '',
      userInput.email,
      EMAIL_TOKEN_VALIDITY,
      TOKEN_TYPES.RESET_PASSWORD_TOKEN,
    );

    return SerializeHttpResponse(
      { resetToken },
      HttpStatus.OK,
      OTP_SUCCESS.VERIFIED_OTP,
    );
  }

  async resendSignupOTP(userInput: UserEmailDto) {
    const user = await this.userModel.findOne({ email: userInput.email });

    if (!user) {
      return SerializeHttpResponse(
        null,
        HttpStatus.NOT_FOUND,
        AUTH_ERRORS.USER_NOT_FOUND,
      );
    }

    // If already verified, no need to resend
    if (user.emailVerified) {
      return SerializeHttpResponse(
        null,
        HttpStatus.BAD_REQUEST,
        AUTH_ERRORS.EMAIL_ALREADY_VERIFIED,
      );
    }

    return this.generateOTP(userInput, OTP_TYPE.SIGNUP, EMAIL_SUBJECT.SIGNUP_OTP);
  }

  async verifySignupOtp(userInput: OtpDto) {
    const otpRecord = await this.otpModel.findOne({
      email: userInput.email,
      accessType: OTP_TYPE.SIGNUP,
      isVerified: false,
    });

    if (!otpRecord) {
      return SerializeHttpResponse(
        null,
        HttpStatus.FORBIDDEN,
        OTP_ERROR.OTP_NOT_VERIFIED,
      );
    }

    // Check if OTP has expired
    if (otpRecord.expiresAt && new Date() > otpRecord.expiresAt) {
      return SerializeHttpResponse(
        null,
        HttpStatus.FORBIDDEN,
        OTP_ERROR.OTP_EXPIRED,
      );
    }

    // Check max attempts
    if (otpRecord.attempts >= OTP_MAX_ATTEMPTS) {
      otpRecord.isVerified = true;
      await otpRecord.save();
      return SerializeHttpResponse(
        null,
        HttpStatus.FORBIDDEN,
        'Maximum OTP verification attempts exceeded. Please request a new OTP.',
      );
    }

    // Verify OTP
    let isValid = false;

    if (USE_TOTP && otpRecord.secret) {
      isValid = verifyTOTP(userInput.otp, otpRecord.secret);
    } else {
      isValid = otpRecord.otp === userInput.otp;
    }

    // Update attempts
    otpRecord.attempts += 1;
    otpRecord.lastAttemptAt = new Date();

    if (!isValid) {
      await otpRecord.save();
      const remainingAttempts = OTP_MAX_ATTEMPTS - otpRecord.attempts;
      return SerializeHttpResponse(
        null,
        HttpStatus.FORBIDDEN,
        `Invalid OTP. ${remainingAttempts} attempt(s) remaining.`,
      );
    }

    // OTP is valid
    otpRecord.isVerified = true;
    await otpRecord.save();

    const user = await this.userModel.findOneAndUpdate(
      { email: userInput.email.toLowerCase() },
      { emailVerified: true, status: USER_STATUS.ACTIVE },
      { new: true },
    );

    if (!user) {
      return SerializeHttpResponse(
        null,
        HttpStatus.NOT_FOUND,
        AUTH_ERRORS.USER_NOT_FOUND,
      );
    }

    // Auto-login: Return tokens so user is logged in immediately after verification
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
}
