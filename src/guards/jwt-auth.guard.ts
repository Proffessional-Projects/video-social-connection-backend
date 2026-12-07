import { Model } from 'mongoose';
import * as jwt from 'jsonwebtoken';
import {
  Injectable,
  ExecutionContext,
  CanActivate,
  UnauthorizedException,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { ConfigService } from '@nestjs/config';
import { NOT_ALLOWED_USERS } from 'src/constants/user.constant';
import { User, UserDocument } from 'src/modules/user/user.schema';
import { AUTH_ERRORS } from 'src/constants/api-response/auth.response';
import { CONFIG } from 'src/constants/config.constant';

@Injectable()
export class JwtAuthGuard implements CanActivate {
  constructor(
    @InjectModel(User.name) private userModel: Model<UserDocument>,
    private readonly configService: ConfigService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest();
    const authorizationHeader = request.headers.authorization;

    if (!authorizationHeader || !authorizationHeader.startsWith('Bearer ')) {
      throw new UnauthorizedException(AUTH_ERRORS.UNAUTHORIZED);
    }

    const token = authorizationHeader.substring(7);
    const jwtSecret = this.configService.get<string>(CONFIG.JWT_SECRET);

    if (!jwtSecret) {
      throw new UnauthorizedException(AUTH_ERRORS.UNAUTHORIZED);
    }

    let tokenPayload: jwt.JwtPayload;
    try {
      tokenPayload = jwt.verify(token, jwtSecret) as jwt.JwtPayload;
    } catch {
      throw new UnauthorizedException(AUTH_ERRORS.UNAUTHORIZED);
    }

    if (!tokenPayload) {
      throw new UnauthorizedException(AUTH_ERRORS.UNAUTHORIZED);
    }

    const userId = tokenPayload?.sub;
    let user: UserDocument | null;
    try {
      user = await this.userModel.findById(userId);
    } catch {
      throw new UnauthorizedException(AUTH_ERRORS.UNAUTHORIZED);
    }

    if (!user) {
      throw new UnauthorizedException(AUTH_ERRORS.UNAUTHORIZED);
    }

    if (NOT_ALLOWED_USERS.includes(user.status)) {
      throw new UnauthorizedException(AUTH_ERRORS.UNAUTHORIZED);
    }

    request['user'] = { id: tokenPayload.sub, email: tokenPayload.email };
    request['organizationId'] = request.headers['x-organization-id'];

    return true;
  }
}
