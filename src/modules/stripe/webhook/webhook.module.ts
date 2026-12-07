import { Module, forwardRef } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { MongooseModule } from '@nestjs/mongoose';
import { StripeModule } from '../stripe.module';
import { WebhookController } from './webhook.controller';
import { WebhookService } from './webhook.service';
import {
  Subscription,
  SubscriptionSchema,
} from '../subscription/schemas/subscription.schema';
import {
  UserSubscription,
  UserSubscriptionSchema,
} from '../subscription/schemas/user-subscription.schema';
import { UserModule } from 'src/modules/user/user.module';
import { SubscriptionModule } from '../subscription/subscription.module';

/**
 * Webhook module for handling Stripe webhook events.
 * Processes subscription lifecycle events and syncs to database.
 */
@Module({
  imports: [
    ConfigModule,
    StripeModule,
    MongooseModule.forFeature([
      { name: Subscription.name, schema: SubscriptionSchema },
      { name: UserSubscription.name, schema: UserSubscriptionSchema },
    ]),
    forwardRef(() => UserModule),
    forwardRef(() => SubscriptionModule),
  ],
  controllers: [WebhookController],
  providers: [WebhookService],
  exports: [WebhookService],
})
export class WebhookModule {}
