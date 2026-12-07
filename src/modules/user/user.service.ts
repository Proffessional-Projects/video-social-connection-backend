/* eslint-disable prettier/prettier */
import { Model, Types } from 'mongoose';
import { InjectModel } from '@nestjs/mongoose';
import {
  UserSuccessMessages,
  UserErrorMessages,
} from 'src/constants/api-response/user.response';
import { User, UserDocument } from './user.schema';
import { Injectable, HttpStatus } from '@nestjs/common';
import {
  createHashPassword,
  comparePassword,
  generatePassword,
  generateSecureOTP,
  generateTOTP,
  generateTOTPSecret,
  verifyTOTP,
} from 'src/utils/auth.util';
import { SerializeHttpResponse } from 'src/utils/serializer';
import { CreateUserDto, UpdateUserDto, ChangeEmailDto, UpdateProfileDto, DeleteAccountDto } from './dto/user.dto';
import { USER_STATUS } from 'src/constants/user.constant';
import { MediaService } from '../media/media.service';
import { FOLDER_NAME } from 'src/constants/media.constant';
import { BrevoMailService } from '../email/brevo-email.service';
import { ITemplates } from 'src/types/templates.type';
import { Otp, OtpDocument } from '../auth/otp.schema';
import { OTP_TYPE } from 'src/types/otp.type';
import { EMAIL_SUBJECT } from 'src/types/email.type';
import { AUTH_PROVIDER } from 'src/constants/auth.constant';
import {
  OTP_EXPIRY_MINUTES,
  OTP_LENGTH,
  OTP_MAX_ATTEMPTS,
  OTP_RESEND_COOLDOWN_SECONDS,
  USE_TOTP,
} from 'src/constants/config.constant';
import { OTP_ERROR, OTP_SUCCESS } from 'src/constants/api-response/otp.response';

@Injectable()
export class UserService {
  constructor(
    @InjectModel(User.name) private readonly userModel: Model<UserDocument>,
    @InjectModel(Otp.name) private readonly otpModel: Model<OtpDocument>,
    private readonly mediaService: MediaService,
    private readonly brevoMailService: BrevoMailService,
  ) {}

  async create(createUserDto: CreateUserDto, file: Express.Multer.File) {
    const existingUser = await this.userModel.findOne({
      email: createUserDto.email.toLowerCase(),
    });

    if (existingUser) {
      return SerializeHttpResponse(
        null,
        HttpStatus.BAD_REQUEST,
        UserErrorMessages.ALREADY_EXISTS,
      );
    }

    const password = generatePassword();
    const hashedPassword = await createHashPassword(password);
    const payload: any = {
      ...createUserDto,
      password: hashedPassword,
      status: USER_STATUS.ACTIVE,
    };

    if (createUserDto.organization) {
      payload.organization = new Types.ObjectId(createUserDto.organization);
    }

    if (file) {
      const folder = `${FOLDER_NAME.PROFILE}/${createUserDto.email}`;
      const resp = await this.mediaService.uploadFile(folder, file);
      payload.avatar = resp?.url || '';
    }

    const user = await this.userModel.create(payload);
    await user.populate('organization');

    const emailPayload = {
      email: user.email,
      invitedUserName: user.name,
      password: password,
      userRole: user.role.toLocaleLowerCase(),
    };

    await this.sendOnBoardingEmail(emailPayload);

    return SerializeHttpResponse(
      user,
      HttpStatus.CREATED,
      UserSuccessMessages.CREATED,
    );
  }

  async sendOnBoardingEmail(payload: {
    email: string;
    invitedUserName: string;
    password: string;
  }) {
    const template = await this.brevoMailService.loadTemplate(
      ITemplates.NEW_USER,
      payload,
    );

    const subject = 'Welcome to "Platform Name"';
    await this.brevoMailService.sendEmail(payload.email, subject, template);
  }

  async findAll() {
    const users = await this.userModel.find().select('-password');
    return SerializeHttpResponse(
      users,
      HttpStatus.OK,
      UserSuccessMessages.RETRIEVED_ALL,
    );
  }

  async findAllUsers(organizationId: string) {
    const users = await this.userModel
      .find({ organization: new Types.ObjectId(organizationId) })
      .select('-password');

    return SerializeHttpResponse(
      users,
      HttpStatus.OK,
      UserSuccessMessages.RETRIEVED_ALL,
    );
  }

  async findOne(id: string) {
    const user = await this.userModel.findById(id).select('-password');

    if (!user) {
      return SerializeHttpResponse(
        null,
        HttpStatus.NOT_FOUND,
        UserErrorMessages.NOT_FOUND,
      );
    }

    return SerializeHttpResponse(
      user,
      HttpStatus.OK,
      UserSuccessMessages.RETRIEVED,
    );
  }

  async update(
    id: string,
    updateUserDto: UpdateUserDto,
    file: Express.Multer.File,
  ) {
    const user = await this.userModel.findById(id);

    if (!user) {
      return SerializeHttpResponse(
        null,
        HttpStatus.NOT_FOUND,
        UserErrorMessages.NOT_FOUND,
      );
    }

    const payload: any = { ...updateUserDto };

    if (updateUserDto.password) {
      payload.password = await createHashPassword(updateUserDto.password);
    }

    if (file) {
      const folder = `${FOLDER_NAME.PROFILE}/${user.email}`;
      const resp = await this.mediaService.uploadFile(folder, file);
      payload.avatar = resp?.url || '';
    }

    const updatedUser = await this.userModel
      .findByIdAndUpdate(id, payload, { new: true })
      .select('-password');

    return SerializeHttpResponse(
      updatedUser,
      HttpStatus.OK,
      UserSuccessMessages.UPDATED,
    );
  }

  /**
   * Update user's Stripe customer ID
   */
  async updateUserStripeCustomerId(
    userId: string,
    stripeCustomerId: string,
  ): Promise<void> {
    await this.userModel.findByIdAndUpdate(userId, { stripeCustomerId });
  }

  async remove(id: string) {
    const user = await this.userModel.findById(id);

    if (!user) {
      return SerializeHttpResponse(
        null,
        HttpStatus.NOT_FOUND,
        UserErrorMessages.NOT_FOUND,
      );
    }

    await this.userModel.findByIdAndDelete(id);

    return SerializeHttpResponse(
      null,
      HttpStatus.OK,
      UserSuccessMessages.DELETED,
    );
  }

  async changeEmail(userId: string, changeEmailDto: ChangeEmailDto) {
    const user = await this.userModel.findById(userId);

    if (!user) {
      return SerializeHttpResponse(
        null,
        HttpStatus.NOT_FOUND,
        UserErrorMessages.NOT_FOUND,
      );
    }

    const isPasswordValid = await comparePassword(
      changeEmailDto.password,
      user.password,
    );

    if (!isPasswordValid) {
      return SerializeHttpResponse(
        null,
        HttpStatus.UNAUTHORIZED,
        UserErrorMessages.INVALID_PASSWORD,
      );
    }

    const existingUser = await this.userModel.findOne({
      email: changeEmailDto.email.toLowerCase(),
    });

    if (existingUser) {
      return SerializeHttpResponse(
        null,
        HttpStatus.BAD_REQUEST,
        UserErrorMessages.ALREADY_EXISTS,
      );
    }

    user.email = changeEmailDto.email.toLowerCase();
    user.emailVerified = false;
    await user.save();

    return SerializeHttpResponse(
      user,
      HttpStatus.OK,
      UserSuccessMessages.EMAIL_UPDATED,
    );
  }

  async updateProfile(userId: string, updateProfileDto: UpdateProfileDto) {
    const user = await this.userModel.findById(userId);

    if (!user) {
      return SerializeHttpResponse(
        null,
        HttpStatus.NOT_FOUND,
        UserErrorMessages.NOT_FOUND,
      );
    }

    // Check if username is being updated and if it's already taken
    if (updateProfileDto.user_name) {
      const existingUser = await this.userModel.findOne({
        user_name: updateProfileDto.user_name.toLowerCase(),
        _id: { $ne: userId },
      });

      if (existingUser) {
        return SerializeHttpResponse(
          null,
          HttpStatus.BAD_REQUEST,
          UserErrorMessages.USERNAME_TAKEN,
        );
      }
    }

    const updateData: any = {};
    if (updateProfileDto.name !== undefined) {
      updateData.name = updateProfileDto.name;
    }
    if (updateProfileDto.user_name !== undefined) {
      updateData.user_name = updateProfileDto.user_name.toLowerCase();
    }

    const updatedUser = await this.userModel
      .findByIdAndUpdate(userId, updateData, { new: true })
      .select('-password');

    return SerializeHttpResponse(
      updatedUser,
      HttpStatus.OK,
      UserSuccessMessages.PROFILE_UPDATED,
    );
  }

  async sendDeleteAccountOtp(userId: string) {
    const user = await this.userModel.findById(userId);

    if (!user) {
      return SerializeHttpResponse(null, HttpStatus.NOT_FOUND, UserErrorMessages.NOT_FOUND);
    }

    const recentOtp = await this.otpModel.findOne({
      email: user.email,
      accessType: OTP_TYPE.DELETE_ACCOUNT,
      isVerified: false,
      createdAt: { $gte: new Date(Date.now() - OTP_RESEND_COOLDOWN_SECONDS * 1000) },
    });

    if (recentOtp) {
      return SerializeHttpResponse(
        null,
        HttpStatus.TOO_MANY_REQUESTS,
        `Please wait ${OTP_RESEND_COOLDOWN_SECONDS} seconds before requesting a new OTP`,
      );
    }

    let otp: string;
    let secret: string | undefined;

    if (USE_TOTP) {
      secret = generateTOTPSecret();
      otp = generateTOTP(secret);
    } else {
      otp = generateSecureOTP(OTP_LENGTH);
    }

    const expiresAt = new Date(Date.now() + OTP_EXPIRY_MINUTES * 60 * 1000);

    await this.otpModel.bulkWrite([
      {
        updateMany: {
          filter: { email: user.email, accessType: OTP_TYPE.DELETE_ACCOUNT, isVerified: false },
          update: { $set: { isVerified: true } },
        },
      },
      {
        insertOne: {
          document: {
            otp,
            accessType: OTP_TYPE.DELETE_ACCOUNT,
            isVerified: false,
            email: user.email,
            secret,
            expiresAt,
            attempts: 0,
          },
        },
      },
    ]);

    const emailData = { otp, name: user.name || user.user_name || 'User', email: user.email };
    const template = await this.brevoMailService.loadTemplate(ITemplates.OTP, emailData);
    await this.brevoMailService.sendEmail(user.email, EMAIL_SUBJECT.DELETE_ACCOUNT_OTP, template);

    return SerializeHttpResponse(true, HttpStatus.OK, OTP_SUCCESS.GENERATE_OTP);
  }

  async deleteAccount(userId: string, deleteAccountDto: DeleteAccountDto) {
    const user = await this.userModel.findById(userId);

    if (!user) {
      return SerializeHttpResponse(null, HttpStatus.NOT_FOUND, UserErrorMessages.NOT_FOUND);
    }

    if (user.provider === AUTH_PROVIDER.GOOGLE) {
      if (!deleteAccountDto.otp) {
        return SerializeHttpResponse(
          null,
          HttpStatus.BAD_REQUEST,
          'OTP is required for Google accounts. Please request an OTP first.',
        );
      }

      const otpRecord = await this.otpModel.findOne({
        email: user.email,
        accessType: OTP_TYPE.DELETE_ACCOUNT,
        isVerified: false,
      });

      if (!otpRecord) {
        return SerializeHttpResponse(null, HttpStatus.FORBIDDEN, OTP_ERROR.OTP_NOT_VERIFIED);
      }

      if (otpRecord.expiresAt && new Date() > otpRecord.expiresAt) {
        return SerializeHttpResponse(null, HttpStatus.FORBIDDEN, OTP_ERROR.OTP_EXPIRED);
      }

      if (otpRecord.attempts >= OTP_MAX_ATTEMPTS) {
        otpRecord.isVerified = true;
        await otpRecord.save();
        return SerializeHttpResponse(
          null,
          HttpStatus.FORBIDDEN,
          'Maximum OTP verification attempts exceeded. Please request a new OTP.',
        );
      }

      let isValid = false;
      if (USE_TOTP && otpRecord.secret) {
        isValid = verifyTOTP(deleteAccountDto.otp, otpRecord.secret);
      } else {
        isValid = otpRecord.otp === deleteAccountDto.otp;
      }

      otpRecord.attempts += 1;
      otpRecord.lastAttemptAt = new Date();

      if (!isValid) {
        await otpRecord.save();
        const remaining = OTP_MAX_ATTEMPTS - otpRecord.attempts;
        return SerializeHttpResponse(
          null,
          HttpStatus.FORBIDDEN,
          `Invalid OTP. ${remaining} attempt(s) remaining.`,
        );
      }

      otpRecord.isVerified = true;
      await otpRecord.save();
    } else {
      if (!deleteAccountDto.password) {
        return SerializeHttpResponse(
          null,
          HttpStatus.BAD_REQUEST,
          'Password is required to delete account.',
        );
      }

      const isPasswordValid = await comparePassword(deleteAccountDto.password, user.password);

      if (!isPasswordValid) {
        return SerializeHttpResponse(null, HttpStatus.UNAUTHORIZED, UserErrorMessages.INVALID_PASSWORD);
      }
    }

    await this.userModel.findByIdAndDelete(userId);

    return SerializeHttpResponse(null, HttpStatus.OK, UserSuccessMessages.ACCOUNT_DELETED);
  }
}
