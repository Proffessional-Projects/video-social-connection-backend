import { Injectable, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { timingSafeEqual } from 'crypto';
import { CONFIG } from 'src/constants/config.constant';

@Injectable()
export class ApplicationLockService {
  constructor(private readonly configService: ConfigService) {}

  verify(password: string): { success: boolean } {
    const appKey = this.configService.get<string>(CONFIG.APP_KEY);

    if (!appKey) {
      throw new UnauthorizedException('App is locked');
    }

    let isMatch = false;
    try {
      const a = Buffer.from(password);
      const b = Buffer.from(appKey);
      isMatch = a.length === b.length && timingSafeEqual(a, b);
    } catch {
      isMatch = false;
    }

    if (!isMatch) {
      throw new UnauthorizedException('Invalid password');
    }

    return { success: true };
  }
}
