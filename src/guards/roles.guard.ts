import {
  Injectable,
  CanActivate,
  ExecutionContext,
  UnauthorizedException,
} from '@nestjs/common';
import { Model } from 'mongoose';
import { Reflector } from '@nestjs/core';
import { InjectModel } from '@nestjs/mongoose';
import { USER_ROLES } from 'src/constants/user.constant';
import { User, UserDocument } from 'src/modules/user/user.schema';
import { AUTH_ERRORS } from 'src/constants/api-response/auth.response';

@Injectable()
export class RolesGuard implements CanActivate {
  constructor(
    private reflector: Reflector,
    @InjectModel(User.name) private userModel: Model<UserDocument>,
  ) {}

  async canActivate(context: ExecutionContext) {
    const requiredRoles = this.reflector.getAllAndOverride<USER_ROLES[]>(
      'roles',
      [context.getHandler(), context.getClass()],
    );

    if (!requiredRoles) {
      return true;
    }

    const { user } = context.switchToHttp().getRequest();

    let userData: UserDocument | null;
    try {
      userData = await this.userModel.findById(user.id);
    } catch {
      throw new UnauthorizedException(AUTH_ERRORS.UNAUTHORIZED);
    }

    if (!userData) {
      throw new UnauthorizedException(AUTH_ERRORS.UNAUTHORIZED);
    }

    return requiredRoles.some((role) => userData.role === role);
  }
}
