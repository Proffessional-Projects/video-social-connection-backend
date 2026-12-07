import { NestFactory } from '@nestjs/core';
import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { ViralContentModule } from '../src/modules/viral-content/viral-content.module';
import { ViralContentService } from '../src/modules/viral-content/viral-content.service';

// Create a minimal module for import that doesn't include OpenAI
@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      cache: true,
    }),
    MongooseModule.forRootAsync({
      imports: [ConfigModule],
      useFactory: (configService: ConfigService) => ({
        uri:
          configService.get<string>('MONGODB_URI') ||
          'mongodb://localhost:27017/newDb',
      }),
      inject: [ConfigService],
    }),
    ViralContentModule,
  ],
})
class ImportModule {}

async function bootstrap() {
  const app = await NestFactory.createApplicationContext(ImportModule);
  const viralContentService = app.get(ViralContentService);

  console.log('Starting social content import...');
  const result = await viralContentService.importAllSocialContentData();
  console.log('Import result:', result);

  await app.close();
  process.exit(0);
}

bootstrap();
