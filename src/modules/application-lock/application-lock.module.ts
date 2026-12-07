import { Module } from '@nestjs/common';
import { ApplicationLockController } from './application-lock.controller';
import { ApplicationLockService } from './application-lock.service';

@Module({
  controllers: [ApplicationLockController],
  providers: [ApplicationLockService],
})
export class ApplicationLockModule {}
