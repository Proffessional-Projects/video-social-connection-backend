import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { StripeService } from '../stripe.service';
import {
  UserSubscription,
  UserSubscriptionDocument,
} from '../subscription/schemas/user-subscription.schema';
import {
  Subscription,
  SubscriptionDocument,
  PlanTier,
} from '../subscription/schemas/subscription.schema';
import { SubscriptionStatusEnum } from '../subscription/enums/subscription-status.enum';
import { BillingInterval } from '../subscription/constants/subscription-plans.constant';
import { SubscriptionEmailService } from '../subscription/services/subscription-email.service';
import { User } from 'src/modules/user/user.schema';
import Stripe from 'stripe';

/**
 * Webhook service for handling Stripe events.
 * Implements full subscription lifecycle management.
 */
@Injectable()
export class WebhookService {
  private readonly logger = new Logger(WebhookService.name);
  private readonly webhookSecret: string;

  constructor(
    private readonly configService: ConfigService,
    private readonly stripeService: StripeService,
    private readonly subscriptionEmailService: SubscriptionEmailService,
    @InjectModel(UserSubscription.name)
    private readonly userSubscriptionModel: Model<UserSubscriptionDocument>,
    @InjectModel(Subscription.name)
    private readonly subscriptionModel: Model<SubscriptionDocument>,
    @InjectModel('User')
    private readonly userModel: Model<User>,
  ) {
    this.webhookSecret =
      this.configService.get<string>('STRIPE_WEBHOOK_SECRET') || '';
    if (!this.webhookSecret) {
      this.logger.warn(
        'STRIPE_WEBHOOK_SECRET is not configured. Webhook signature verification will be disabled.',
      );
    }
  }

  getWebhookSecret(): string {
    return this.webhookSecret;
  }

  constructEvent(
    body: Buffer,
    signature: string,
    secret: string,
  ): Stripe.Event {
    const stripe = this.stripeService.getStripeClient();
    return stripe.webhooks.constructEvent(body, signature, secret);
  }

  /**
   * Handle checkout session completed event
   * Creates user subscription record for checkout flow
   */
  async handleCheckoutSessionCompleted(event: Stripe.Event) {
    const session = event.data.object as Stripe.Checkout.Session;

    if (session.mode === 'subscription') {
      this.logger.log(
        `Subscription checkout completed: session ${session.id}`,
      );

      const userId = session.metadata?.userId;
      const subscriptionId = session.subscription as string;

      if (!userId || !subscriptionId) {
        this.logger.error('Missing userId or subscriptionId in checkout session');
        return;
      }

      // Fetch the full subscription details from Stripe
      const stripe = this.stripeService.getStripeClient();
      const stripeSubscription = await stripe.subscriptions.retrieve(subscriptionId);

      await this.createOrUpdateUserSubscription(userId, stripeSubscription);

      // If this is an upgrade, cancel the old subscription
      if (session.metadata?.isUpgrade === 'true' && session.metadata?.oldStripeSubscriptionId) {
        try {
          await stripe.subscriptions.cancel(session.metadata.oldStripeSubscriptionId);
          this.logger.log(
            `Canceled old subscription ${session.metadata.oldStripeSubscriptionId} after upgrade`,
          );
        } catch (cancelError) {
          this.logger.error(
            `Failed to cancel old subscription ${session.metadata.oldStripeSubscriptionId}: ${cancelError.message}`,
          );
        }
      }

      // Send subscription confirmation email
      const user = await this.userModel.findById(userId);
      if (user) {
        const plan = await this.findPlanByPriceId(stripeSubscription.items.data[0]?.price.id);
        const subscriptionItem = stripeSubscription.items.data[0];
        const interval = subscriptionItem?.price.recurring?.interval;

        await this.subscriptionEmailService.sendSubscriptionConfirmation(
          { email: user.email, name: user.name },
          plan?.tier || PlanTier.FREE,
          interval || 'month',
          subscriptionItem?.price.unit_amount || 0,
          subscriptionItem?.current_period_end
            ? new Date(subscriptionItem.current_period_end * 1000)
            : new Date(),
        );
      }
    }
  }

  /**
   * Handle subscription created event
   * Creates/updates user subscription record
   */
  async handleSubscriptionCreated(event: Stripe.Event) {
    const stripeSubscription = event.data.object as Stripe.Subscription;
    const customerId = stripeSubscription.customer as string;

    this.logger.log(`Subscription created: ${stripeSubscription.id}`);

    // Find user by Stripe customer ID
    const user = await this.userModel.findOne({ stripeCustomerId: customerId });
    if (!user) {
      this.logger.error(`User not found for Stripe customer: ${customerId}`);
      return;
    }

    await this.createOrUpdateUserSubscription(user._id.toString(), stripeSubscription);
  }

  /**
   * Handle subscription updated event
   * Syncs status changes, plan changes, and cancellation
   */
  async handleSubscriptionUpdated(event: Stripe.Event) {
    const stripeSubscription = event.data.object as Stripe.Subscription;

    this.logger.log(`Subscription updated: ${stripeSubscription.id}`);

    const userSubscription = await this.userSubscriptionModel.findOne({
      stripeSubscriptionId: stripeSubscription.id,
    });

    if (!userSubscription) {
      this.logger.error(
        `UserSubscription not found for Stripe subscription: ${stripeSubscription.id}`,
      );
      return;
    }

    // Update status
    userSubscription.status = stripeSubscription.status as SubscriptionStatusEnum;

    // Update period dates (in Stripe SDK v19+, these are on SubscriptionItem)
    const subscriptionItem = stripeSubscription.items.data[0];
    if (subscriptionItem?.current_period_start) {
      userSubscription.currentPeriodStart = new Date(
        subscriptionItem.current_period_start * 1000,
      );
    }
    if (subscriptionItem?.current_period_end) {
      userSubscription.currentPeriodEnd = new Date(
        subscriptionItem.current_period_end * 1000,
      );
    }

    // Handle cancellation
    if (stripeSubscription.cancel_at_period_end) {
      userSubscription.cancelAtPeriodEnd = true;
      userSubscription.canceledAt = stripeSubscription.canceled_at
        ? new Date(stripeSubscription.canceled_at * 1000)
        : new Date();
    } else {
      userSubscription.cancelAtPeriodEnd = false;
      userSubscription.canceledAt = undefined;
    }

    // Update plan if changed
    const priceId = stripeSubscription.items.data[0]?.price.id;
    if (priceId) {
      const plan = await this.findPlanByPriceId(priceId);
      if (plan) {
        userSubscription.subscriptionId = plan._id;
        userSubscription.currentTier = plan.tier;

        // Update user's current plan tier
        await this.userModel.updateOne(
          { _id: userSubscription.userId },
          { currentPlanTier: plan.tier },
        );
      }
    }

    // Update payment method info
    if (stripeSubscription.default_payment_method) {
      const stripe = this.stripeService.getStripeClient();
      try {
        const pm = await stripe.paymentMethods.retrieve(
          stripeSubscription.default_payment_method as string,
        );
        if (pm.card) {
          userSubscription.paymentMethodLast4 = pm.card.last4;
          userSubscription.paymentMethodBrand = pm.card.brand;
          userSubscription.paymentMethodExpiry = `${pm.card.exp_month}/${pm.card.exp_year}`;
        }
      } catch (err) {
        this.logger.warn('Could not fetch payment method details');
      }
    }

    await userSubscription.save();
    this.logger.log(`UserSubscription updated: ${userSubscription._id}`);
  }

  /**
   * Handle subscription deleted event
   * Marks subscription as canceled and updates user plan to FREE
   */
  async handleSubscriptionDeleted(event: Stripe.Event) {
    const stripeSubscription = event.data.object as Stripe.Subscription;

    this.logger.log(`Subscription deleted: ${stripeSubscription.id}`);

    const userSubscription = await this.userSubscriptionModel.findOne({
      stripeSubscriptionId: stripeSubscription.id,
    });

    if (!userSubscription) {
      this.logger.error(
        `UserSubscription not found for deleted subscription: ${stripeSubscription.id}`,
      );
      return;
    }

    // Mark as canceled and no longer current
    userSubscription.status = SubscriptionStatusEnum.CANCELED;
    userSubscription.isCurrent = false;
    userSubscription.canceledAt = new Date();
    await userSubscription.save();

    // Send cancellation email
    const user = await this.userModel.findById(userSubscription.userId);
    if (user) {
      await this.subscriptionEmailService.sendSubscriptionCancellation(
        { email: user.email, name: user.name },
        userSubscription.currentTier,
        new Date(),
        userSubscription.currentPeriodEnd,
      );
    }

    // Revert user to free tier
    await this.userModel.updateOne(
      { _id: userSubscription.userId },
      { currentPlanTier: PlanTier.FREE, subscriptionExpiresAt: null },
    );

    // Create a new free tier subscription for the user
    const freePlan = await this.subscriptionModel.findOne({ tier: PlanTier.FREE });
    if (freePlan) {
      await this.userSubscriptionModel.create({
        userId: userSubscription.userId,
        subscriptionId: freePlan._id,
        currentTier: PlanTier.FREE,
        status: SubscriptionStatusEnum.ACTIVE,
        isCurrent: true,
        billingInterval: BillingInterval.MONTHLY,
      });
    }

    this.logger.log(`User reverted to FREE tier after subscription deletion`);
  }

  /**
   * Handle invoice payment succeeded event
   * Confirms subscription activation and resets usage counters
   */
  async handleInvoicePaymentSucceeded(event: Stripe.Event) {
    const invoice = event.data.object as Stripe.Invoice;

    this.logger.log(`Invoice payment succeeded: ${invoice.id}`);

    if (!(invoice as any).subscription) {
      return; // Not a subscription invoice
    }

    const userSubscription = await this.userSubscriptionModel.findOne({
      stripeSubscriptionId: (invoice as any).subscription as string,
    });

    if (!userSubscription) {
      this.logger.warn(
        `UserSubscription not found for invoice: ${invoice.id}`,
      );
      return;
    }

    // Confirm subscription is active
    if (userSubscription.status === SubscriptionStatusEnum.INCOMPLETE) {
      userSubscription.status = SubscriptionStatusEnum.ACTIVE;
    }

    // Update invoice ID
    userSubscription.invoiceId = invoice.id;

    // Reset all usage counters on successful renewal
    if (invoice.billing_reason === 'subscription_cycle') {
      userSubscription.scriptsAnalyzedThisMonth = 0;
      userSubscription.rewritesUsedThisMonth = 0;
      userSubscription.competitorFindsUsedThisMonth = 0;
      userSubscription.channelTranscriptsUsedThisMonth = 0;
      userSubscription.videoTranscriptsUsedThisMonth = 0;
      userSubscription.dailyScriptAnalyzerUsed = 0;
      userSubscription.dailyRewritesUsed = 0;
      userSubscription.dailyCompetitorFindsUsed = 0;
      userSubscription.usageResetDate = new Date(
        new Date().getFullYear(),
        new Date().getMonth() + 1,
        1,
      );
    }

    await userSubscription.save();
    this.logger.log(`UserSubscription confirmed active: ${userSubscription._id}`);

    // Send payment receipt email
    const user = await this.userModel.findById(userSubscription.userId);
    if (user) {
      await this.subscriptionEmailService.sendPaymentReceipt(
        { email: user.email, name: user.name },
        userSubscription.currentTier,
        userSubscription.billingInterval || 'month',
        invoice.amount_paid || 0,
        invoice.number || invoice.id,
        new Date(),
        userSubscription.currentPeriodEnd || new Date(),
        invoice.hosted_invoice_url || undefined,
        userSubscription.paymentMethodBrand && userSubscription.paymentMethodLast4
          ? `${userSubscription.paymentMethodBrand} ****${userSubscription.paymentMethodLast4}`
          : undefined,
        (invoice as any).tax || undefined,
      );
    }
  }

  /**
   * Handle payment failed event
   * Updates subscription status to past_due
   */
  async handlePaymentFailed(event: Stripe.Event) {
    const invoice = event.data.object as Stripe.Invoice;

    this.logger.log(`Payment failed for invoice: ${invoice.id}`);

    if (!(invoice as any).subscription) {
      return;
    }

    const userSubscription = await this.userSubscriptionModel.findOne({
      stripeSubscriptionId: (invoice as any).subscription as string,
    });

    if (userSubscription) {
      userSubscription.status = SubscriptionStatusEnum.PAST_DUE;
      await userSubscription.save();
      this.logger.log(`Subscription marked as PAST_DUE: ${userSubscription._id}`);

      // Send payment failure email
      const user = await this.userModel.findById(userSubscription.userId);
      if (user) {
        await this.subscriptionEmailService.sendPaymentFailure(
          { email: user.email, name: user.name },
          userSubscription.currentTier,
          invoice.amount_due || 0,
          new Date(),
          7, // grace period days
          userSubscription.paymentMethodBrand && userSubscription.paymentMethodLast4
            ? `${userSubscription.paymentMethodBrand} ****${userSubscription.paymentMethodLast4}`
            : undefined,
          invoice.next_payment_attempt
            ? new Date(invoice.next_payment_attempt * 1000)
            : undefined,
        );
      }
    }
  }

  /**
   * Handle unhandled event
   */
  async handleUnhandledEvent(event: Stripe.Event) {
    this.logger.debug(`Unhandled webhook event type: ${event.type}`);
  }

  /**
   * Helper: Create or update user subscription from Stripe subscription
   */
  private async createOrUpdateUserSubscription(
    userId: string,
    stripeSubscription: Stripe.Subscription,
  ): Promise<void> {
    const priceId = stripeSubscription.items.data[0]?.price.id;
    const interval = stripeSubscription.items.data[0]?.price.recurring?.interval;

    // Find the plan by price ID
    const plan = await this.findPlanByPriceId(priceId);
    if (!plan) {
      this.logger.error(`Plan not found for price ID: ${priceId}`);
      return;
    }

    // Extract period timestamps from subscription item (Stripe SDK v19+)
    const subscriptionItem = stripeSubscription.items.data[0];
    const periodStart = subscriptionItem?.current_period_start;
    const periodEnd = subscriptionItem?.current_period_end;

    if (!periodStart || !periodEnd) {
      this.logger.error(
        `Missing period dates in subscription item: start=${periodStart}, end=${periodEnd}`,
      );
      return;
    }

    const currentPeriodStart = new Date(periodStart * 1000);
    const currentPeriodEnd = new Date(periodEnd * 1000);

    // Convert userId string to ObjectId
    const userObjectId = new Types.ObjectId(userId);

    // Deactivate any existing current subscriptions
    await this.userSubscriptionModel.updateMany(
      { userId: userObjectId, isCurrent: true },
      { isCurrent: false },
    );

    // Check if subscription already exists
    let userSubscription = await this.userSubscriptionModel.findOne({
      stripeSubscriptionId: stripeSubscription.id,
    });

    if (userSubscription) {
      // Update existing
      userSubscription.subscriptionId = plan._id;
      userSubscription.currentTier = plan.tier;
      userSubscription.status = stripeSubscription.status as SubscriptionStatusEnum;
      userSubscription.billingInterval =
        interval === 'year' ? BillingInterval.YEARLY : BillingInterval.MONTHLY;
      userSubscription.currentPeriodStart = currentPeriodStart;
      userSubscription.currentPeriodEnd = currentPeriodEnd;
      userSubscription.isCurrent = true;
    } else {
      // Create new
      userSubscription = new this.userSubscriptionModel({
        userId: userObjectId,
        subscriptionId: plan._id,
        stripeSubscriptionId: stripeSubscription.id,
        currentTier: plan.tier,
        status: stripeSubscription.status as SubscriptionStatusEnum,
        billingInterval:
          interval === 'year' ? BillingInterval.YEARLY : BillingInterval.MONTHLY,
        currentPeriodStart,
        currentPeriodEnd,
        isCurrent: true,
        scriptsAnalyzedThisMonth: 0,
        rewritesUsedThisMonth: 0,
        competitorFindsUsedThisMonth: 0,
        channelTranscriptsUsedThisMonth: 0,
        videoTranscriptsUsedThisMonth: 0,
        dailyScriptAnalyzerUsed: 0,
        dailyRewritesUsed: 0,
        dailyCompetitorFindsUsed: 0,
        usageResetDate: new Date(
          new Date().getFullYear(),
          new Date().getMonth() + 1,
          1,
        ),
      });
    }

    await userSubscription.save();

    // Update user's current plan tier
    await this.userModel.updateOne(
      { _id: userObjectId },
      {
        currentPlanTier: plan.tier,
        subscriptionExpiresAt: currentPeriodEnd,
      },
    );

    this.logger.log(
      `UserSubscription created/updated for user ${userId} with plan ${plan.name}`,
    );
  }

  /**
   * Helper: Find plan by Stripe price ID
   */
  private async findPlanByPriceId(priceId: string): Promise<SubscriptionDocument | null> {
    return this.subscriptionModel.findOne({
      $or: [
        { stripePriceIdMonthly: priceId },
        { stripePriceIdYearly: priceId },
      ],
    });
  }
}
