import { Module } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';

// import { LoggerService } from 'src/shared/logger/logger.service';
import { MediaService } from './media.service';
import { MediaController } from './media.controller';

@Module({
  imports: [ConfigModule],
  controllers: [MediaController],
  providers: [MediaService, ConfigService],
  exports: [MediaService],
})
export class MediaModule {}
