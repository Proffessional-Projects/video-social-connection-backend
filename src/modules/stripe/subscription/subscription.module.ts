import { Module, forwardRef } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { StripeModule } from '../stripe.module';
import { CardModule } from '../card/card.module';
import {
  Subscription,
  SubscriptionSchema,
} from './schemas/subscription.schema';
import {
  UserSubscription,
  UserSubscriptionSchema,
} from './schemas/user-subscription.schema';
import { SubscriptionService } from './subscription.service';
import { SubscriptionController } from './subscription.controller';
import { FeatureLimitsService } from './services/feature-limits.service';
import { SubscriptionEmailService } from './services/subscription-email.service';
import { UserModule } from 'src/modules/user/user.module';
import { EmailModule } from 'src/modules/email/email.module';

/**
 * Subscription module for managing Stripe subscriptions.
 * This module handles:
 * - Hosted UI subscription creation via Checkout Sessions
 * - Custom UI subscription creation with existing cards
 * - Subscription upgrades (immediate) and downgrades (scheduled)
 * - Subscription cancellation and resumption
 * - Subscription lifecycle management
 * - Feature limits enforcement based on plan tier
 */
@Module({
  imports: [
    MongooseModule.forFeature([
      { name: Subscription.name, schema: SubscriptionSchema },
      { name: UserSubscription.name, schema: UserSubscriptionSchema },
    ]),
    StripeModule,
    CardModule,
    EmailModule,
    forwardRef(() => UserModule),
  ],
  providers: [SubscriptionService, FeatureLimitsService, SubscriptionEmailService],
  controllers: [SubscriptionController],
  exports: [SubscriptionService, FeatureLimitsService, SubscriptionEmailService],
})
export class SubscriptionModule {}
