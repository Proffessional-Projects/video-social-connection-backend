import { JwtModule } from '@nestjs/jwt';
import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { UserService } from '../user/user.service';
import { MediaService } from '../media/media.service';
import { CONFIG } from 'src/constants/config.constant';
import { User, UserSchema } from '../user/user.schema';
import { JwtStrategy } from 'src/strategies/jwt.strategy';
import { OtpService } from 'src/modules/auth/otp.service';
import { BrevoMailService } from '../email/brevo-email.service';
import { AuthService } from 'src/modules/auth/auth.service';
import { SocialAuthService } from 'src/modules/auth/social-auth.service';
import { RefreshTokenService } from 'src/modules/auth/refresh-token.service';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { EmailModule } from 'src/modules/email/email.module';
import { Otp, OtpSchema } from 'src/modules/auth/otp.schema';
import {
  RefreshToken,
  RefreshTokenSchema,
} from 'src/modules/auth/refresh-token.schema';
import { AuthController } from 'src/modules/auth/auth.controller';

const MODEL = [
  { name: User.name, schema: UserSchema },
  { name: Otp.name, schema: OtpSchema },
  { name: RefreshToken.name, schema: RefreshTokenSchema },
];

@Module({
  imports: [
    MongooseModule.forFeature(MODEL),
    EmailModule,
    JwtModule.registerAsync({
      global: true,
      imports: [ConfigModule],
      inject: [ConfigService],
      useFactory: (configService: ConfigService) => {
        return {
          secret: configService.get<string>(CONFIG.JWT_SECRET),
        };
      },
    }),
  ],
  controllers: [AuthController],
  providers: [
    AuthService,
    SocialAuthService,
    RefreshTokenService,
    OtpService,
    UserService,
    JwtStrategy,
    BrevoMailService,
    MediaService,
    ConfigService,
  ],
  exports: [AuthService, JwtStrategy, RefreshTokenService],
})
export class AuthModule {}
