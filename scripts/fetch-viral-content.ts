import { NestFactory } from '@nestjs/core';
import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { ViralContentModule } from '../src/modules/viral-content/viral-content.module';
import { ViralContentService } from '../src/modules/viral-content/viral-content.service';

// Create a minimal module for fetching viral content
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
class FetchModule {}

async function bootstrap() {
  const app = await NestFactory.createApplicationContext(FetchModule);
  const viralContentService = app.get(ViralContentService);

  console.log('Starting viral content fetch from Apify...');
  console.log('This will fetch from TikTok, Instagram, and YouTube...\n');

  const result = await viralContentService.fetchAndSaveViralContent();

  console.log('\n--- Fetch Result ---');
  console.log(JSON.stringify(result, null, 2));

  await app.close();
  process.exit(0);
}

bootstrap();
