import { Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { AppController } from './app.controller';
import { AppService } from './app.service';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { ThrottlerModule, ThrottlerGuard } from '@nestjs/throttler';
import { OneSignalModule } from './modules/onesignal/onesignal.module';
import { UserModule } from './modules/user/user.module';
import { AuthModule } from './modules/auth/auth.module';
import { MediaModule } from './modules/media/media.module';
import { EmailModule } from './modules/email/email.module';
import { CONFIG } from './constants/config.constant';
import { MongooseModule } from '@nestjs/mongoose';
import { NotificationsModule } from './modules/notifications/notifications.module';
import { OnboardingModule } from './modules/onboarding/onboarding.module';
import { SocialOAuthModule } from './modules/social-oauth/social-oauth.module';
import { DashboardModule } from './modules/dashboard/dashboard.module';
import { ViralContentModule } from './modules/viral-content/viral-content.module';
import { ChannelAnalyticsModule } from './modules/channel-analytics/channel-analytics.module';
import { AIModule } from './modules/ai/ai.module';
import { ScriptAnalyzerModule } from './modules/script-analyzer/script-analyzer.module';
import { ScriptRewriterModule } from './modules/script-rewriter/script-rewriter.module';
import { VideoUploadModule } from './modules/video-upload/video-upload.module';
import { AdvancedCreatorSearchModule } from './modules/advanced-creator-search/advanced-creator-search.module';
import { StripeModule } from './modules/stripe/stripe.module';
import { SubscriptionModule } from './modules/stripe/subscription/subscription.module';
import { CardModule } from './modules/stripe/card/card.module';
import { PaymentModule } from './modules/stripe/payment/payment.module';
import { InvoiceModule } from './modules/stripe/invoice/invoice.module';
import { WebhookModule } from './modules/stripe/webhook/webhook.module';
import { BackgroundJobsModule } from './modules/background-jobs/background-jobs.module';
import { ApplicationLockModule } from './modules/application-lock/application-lock.module';

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      cache: true,
    }),
    // Global rate limiting: 100 requests per minute by default
    ThrottlerModule.forRoot([
      {
        name: 'short',
        ttl: 1000, // 1 second
        limit: 3, // 3 requests per second
      },
      {
        name: 'medium',
        ttl: 10000, // 10 seconds
        limit: 20, // 20 requests per 10 seconds
      },
      {
        name: 'long',
        ttl: 60000, // 1 minute
        limit: 100, // 100 requests per minute
      },
    ]),
    MongooseModule.forRootAsync({
      imports: [ConfigModule],
      useFactory: (configService: ConfigService) => ({
        uri: configService.get<string>(CONFIG.MONGODB_URI),
      }),
      inject: [ConfigService],
    }),
    OneSignalModule,
    UserModule,
    AuthModule,
    MediaModule,
    EmailModule,
    NotificationsModule,
    OnboardingModule,
    SocialOAuthModule,
    DashboardModule,
    ViralContentModule,
    ChannelAnalyticsModule,
    AIModule,
    ScriptAnalyzerModule,
    ScriptRewriterModule,
    VideoUploadModule,
    AdvancedCreatorSearchModule,
    // Stripe/Billing modules
    StripeModule,
    SubscriptionModule,
    CardModule,
    PaymentModule,
    InvoiceModule,
    WebhookModule,
    BackgroundJobsModule,
    ApplicationLockModule,
  ],
  controllers: [AppController],
  providers: [
    AppService,
    // Enable global rate limiting
    {
      provide: APP_GUARD,
      useClass: ThrottlerGuard,
    },
  ],
})
export class AppModule {}
