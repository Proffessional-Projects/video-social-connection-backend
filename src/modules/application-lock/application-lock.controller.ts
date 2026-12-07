import { Body, Controller, Post } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { ApplicationLockService } from './application-lock.service';
import { UnlockDto } from './dto/unlock.dto';

@Controller('application-lock')
@ApiTags('Application Lock')
export class ApplicationLockController {
  constructor(private readonly applicationLockService: ApplicationLockService) {}

  @Post('verify')
  @Throttle({ short: { limit: 5, ttl: 60000 }, medium: { limit: 10, ttl: 300000 } })
  verify(@Body() unlockDto: UnlockDto) {
    return this.applicationLockService.verify(unlockDto.password);
  }
}
