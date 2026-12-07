import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import { BrevoMailService } from './brevo-email.service';
import { EmailController } from './email.controller';

@Module({
  controllers: [EmailController],
  providers: [BrevoMailService, ConfigService],
  exports: [BrevoMailService],
})
export class EmailModule {}
