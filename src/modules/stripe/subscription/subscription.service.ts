import { Injectable, HttpStatus } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { StripeService } from '../stripe.service';
import {
  Subscription,
  SubscriptionDocument,
} from './schemas/subscription.schema';
import {
  UserSubscription,
  UserSubscriptionDocument,
} from './schemas/user-subscription.schema';
import { CreateSubscriptionCheckoutDto } from './dto/create-subscription-checkout.dto';
import { CreateSubscriptionIntentDto } from './dto/create-subscription-intent.dto';
import { CancelSubscriptionDto } from './dto/cancel-subscription.dto';
import { SubscriptionStatusEnum } from './enums/subscription-status.enum';
import { PlanTier } from './schemas/subscription.schema';
import { UserService } from 'src/modules/user/user.service';
import { CardService } from '../card/card.service';
import Stripe from 'stripe';
import {
  SerializeHttpResponse,
  SerializeHttpError,
  SuccessResponse,
} from 'src/utils/serializer';
import {
  STRIPE_SUCCESS,
  STRIPE_ERRORS,
} from 'src/constants/api-response/stripe.response';
import { SubscriptionEmailService } from './services/subscription-email.service';

/**
 * Subscription service for managing Stripe subscriptions.
 *
 * ARCHITECTURE NOTES:
 * - Direct API operations immediately sync database after Stripe calls
 * - Webhooks act as backup/verification (see webhook.service.ts TODOs)
 * - This ensures data consistency if webhook fails or is delayed
 * - All Stripe changes trigger immediate DB updates for UX responsiveness
 *
 * Webhook handlers (empty by default):
 * - customer.subscription.created: Create user_subscription for Checkout Sessions
 * - customer.subscription.updated: Sync status/plan changes
 * - customer.subscription.deleted: Mark as CANCELED
 * - invoice.payment_succeeded: Confirm subscription activation
 * - invoice.payment_failed: Mark as PAST_DUE
 */
@Injectable()
export class SubscriptionService {
  constructor(
    @InjectModel(Subscription.name)
    private readonly subscriptionModel: Model<SubscriptionDocument>,
    @InjectModel(UserSubscription.name)
    private readonly userSubscriptionModel: Model<UserSubscriptionDocument>,
    private readonly stripeService: StripeService,
    private readonly userService: UserService,
    private readonly cardService: CardService,
    private readonly subscriptionEmailService: SubscriptionEmailService,
  ) { }

  /**
   * Create subscription using Stripe's hosted Checkout UI
   * Stripe handles card collection and payment method setup
   */
  async createSubscriptionCheckout(
    userId: string,
    dto: CreateSubscriptionCheckoutDto,
  ): Promise<SuccessResponse<Stripe.Checkout.Session>> {
    const stripe = this.stripeService.getStripeClient();
    const userResult = await this.userService.findOne(userId);
    if (!userResult || !userResult.data) {
      return SerializeHttpError(
        null,
        HttpStatus.NOT_FOUND,
        STRIPE_ERRORS.CUSTOMER_NOT_FOUND,
      );
    }
    const user = userResult.data;

    // Get/create Stripe customer
    let stripeCustomerId = user.stripeCustomerId;
    if (!stripeCustomerId) {
      // Create Stripe customer if doesn't exist
      try {
        const customer = await stripe.customers.create({
          email: user.email,
          name: user.name || undefined,
          metadata: {
            userId: userId.toString(),
          },
        });
        stripeCustomerId = customer.id;

        // Save customer ID to user record
        await this.userService.updateUserStripeCustomerId(
          userId,
          customer.id,
        );
      } catch (error) {
        return SerializeHttpError(
          null,
          HttpStatus.INTERNAL_SERVER_ERROR,
          'Failed to create Stripe customer',
        );
      }
    }

    // Check if user already has an active subscription
    const existingSubscription = await this.userSubscriptionModel
      .findOne({
        userId: new Types.ObjectId(userId),
        isCurrent: true,
      })
      .populate('subscriptionId');

    // Allow checkout if:
    // 1. No existing subscription, OR
    // 2. Existing subscription is free tier (no Stripe subscription)
    if (existingSubscription && existingSubscription.stripeSubscriptionId) {
      return SerializeHttpError(
        null,
        HttpStatus.BAD_REQUEST,
        STRIPE_ERRORS.SUBSCRIPTION_ALREADY_EXISTS,
      );
    }

    // Find subscription plan in database
    const plan = await this.subscriptionModel.findOne({
      $or: [
        { stripePriceIdMonthly: dto.priceId },
        { stripePriceIdYearly: dto.priceId },
      ],
    });

    if (!plan) {
      return SerializeHttpError(
        null,
        HttpStatus.BAD_REQUEST,
        STRIPE_ERRORS.INVALID_PLAN,
      );
    }

    // Create Checkout Session for subscription
    try {
      const session = await stripe.checkout.sessions.create({
        mode: 'subscription',
        customer: stripeCustomerId,
        success_url: dto.successUrl + '?session_id={CHECKOUT_SESSION_ID}',
        cancel_url: dto.cancelUrl,
        line_items: [
          {
            price: dto.priceId,
            quantity: 1,
          },
        ],
        subscription_data: {
          metadata: {
            userId: userId.toString(),
            ...dto.metadata,
          },
        },
        metadata: {
          userId: userId.toString(),
          ...dto.metadata,
        },
      });

      // For Checkout Sessions, subscription is created AFTER payment
      // We can't create user_subscription here yet since session.subscription is null
      // The webhook will create it when checkout.session.completed is received
      // See handleCheckoutSessionCompleted in webhook.service.ts

      return SerializeHttpResponse(
        session,
        HttpStatus.CREATED,
        STRIPE_SUCCESS.SUBSCRIPTION_CREATED,
      );
    } catch (error) {
      return SerializeHttpError(
        null,
        HttpStatus.BAD_REQUEST,
        STRIPE_ERRORS.SUBSCRIPTION_CREATION_FAILED,
      );
    }
  }

  /**
   * Create subscription using custom UI
   * Requires user to have a payment method already saved
   */
  async createSubscriptionIntent(
    userId: string,
    dto: CreateSubscriptionIntentDto,
  ): Promise<SuccessResponse<Stripe.Subscription>> {
    const stripe = this.stripeService.getStripeClient();
    const userResult = await this.userService.findOne(userId);
    if (!userResult || !userResult.data) {
      return SerializeHttpError(
        null,
        HttpStatus.NOT_FOUND,
        STRIPE_ERRORS.CUSTOMER_NOT_FOUND,
      );
    }
    const user = userResult.data;

    // Get/create Stripe customer
    let stripeCustomerId = user.stripeCustomerId;
    if (!stripeCustomerId) {
      // Create Stripe customer if doesn't exist
      try {
        const customer = await stripe.customers.create({
          email: user.email,
          name: user.name || undefined,
          metadata: {
            userId: userId.toString(),
          },
        });
        stripeCustomerId = customer.id;

        // Save customer ID to user record
        await this.userService.updateUserStripeCustomerId(
          userId,
          customer.id,
        );
      } catch (error) {
        return SerializeHttpError(
          null,
          HttpStatus.INTERNAL_SERVER_ERROR,
          'Failed to create Stripe customer',
        );
      }
    }

    // Check if user already has an active subscription
    const userObjectId = new Types.ObjectId(userId);
    const existingSubscription = await this.userSubscriptionModel
      .findOne({
        userId: userObjectId,
        isCurrent: true,
      })
      .populate('subscriptionId');

    // Allow subscription creation if:
    // 1. No existing subscription, OR
    // 2. Existing subscription is free tier (no Stripe subscription)
    if (existingSubscription && existingSubscription.stripeSubscriptionId) {
      return SerializeHttpError(
        null,
        HttpStatus.BAD_REQUEST,
        STRIPE_ERRORS.SUBSCRIPTION_ALREADY_EXISTS,
      );
    }

    // Get or validate payment method
    let paymentMethodId = dto.paymentMethodId;
    if (!paymentMethodId) {
      //We try to get user's default card, if not found, we use the first card
      // Below we are using card module feel free to attach your own card module
      const cardsResponse = await this.cardService.getCards(userId);
      if (!cardsResponse.data || cardsResponse.data.length === 0) {
        return SerializeHttpError(
          null,
          HttpStatus.BAD_REQUEST,
          STRIPE_ERRORS.PAYMENT_METHOD_REQUIRED,
        );
      }
      const defaultCard = cardsResponse.data.find((card) => card.isDefault);
      paymentMethodId = defaultCard
        ? defaultCard.stripePaymentMethodId
        : cardsResponse.data[0].stripePaymentMethodId;
    } else {
      // Deduplicate: if the same physical card (by fingerprint) is already attached,
      // reuse the existing PM instead of attaching a duplicate.
      const newPm = await stripe.paymentMethods.retrieve(paymentMethodId);
      if (newPm.card?.fingerprint) {
        const existingPms = await stripe.paymentMethods.list({
          customer: stripeCustomerId,
          type: 'card',
        });
        const duplicate = existingPms.data.find(
          (pm) => pm.card?.fingerprint === newPm.card?.fingerprint,
        );
        if (duplicate) {
          paymentMethodId = duplicate.id;
        } else {
          // Attach the new PM so it stays on the customer for future use
          await stripe.paymentMethods.attach(paymentMethodId, {
            customer: stripeCustomerId,
          });
        }
      }
    }

    // Find subscription plan in database
    const plan = await this.subscriptionModel.findOne({
      $or: [
        { stripePriceIdMonthly: dto.priceId },
        { stripePriceIdYearly: dto.priceId },
      ],
    });

    if (!plan) {
      return SerializeHttpError(
        null,
        HttpStatus.BAD_REQUEST,
        STRIPE_ERRORS.INVALID_PLAN,
      );
    }

    try {
      // Create Stripe subscription
      const subscription = await stripe.subscriptions.create({
        customer: stripeCustomerId,
        items: [
          {
            price: dto.priceId,
          },
        ],
        default_payment_method: paymentMethodId,
        payment_behavior: 'error_if_incomplete',
        metadata: {
          userId: userId.toString(),
          ...dto.metadata,
        },
      });

      // For Intent flow, subscription is created IMMEDIATELY
      // We can create user_subscription record right away since we have the subscription object
      const subscriptionItem = subscription.items.data[0];
      const userSubscription = new this.userSubscriptionModel({
        userId: userObjectId,
        subscriptionId: plan._id,
        stripeSubscriptionId: subscription.id,
        status: subscription.status as SubscriptionStatusEnum,
        currentPeriodEnd: subscriptionItem?.current_period_end
          ? new Date(subscriptionItem.current_period_end * 1000)
          : undefined,
        isCurrent: true,
      });
      await userSubscription.save();

      return SerializeHttpResponse(
        subscription,
        HttpStatus.CREATED,
        STRIPE_SUCCESS.SUBSCRIPTION_CREATED,
      );
    } catch (error) {
      return SerializeHttpError(
        null,
        HttpStatus.BAD_REQUEST,
        STRIPE_ERRORS.SUBSCRIPTION_CREATION_FAILED,
      );
    }
  }

  /**
   * Get user's current active subscription
   * Returns free tier info if user has no subscription record
   */
  async getUserSubscription(
    userId: string,
  ): Promise<SuccessResponse<UserSubscriptionDocument | null>> {
    const userObjectId = new Types.ObjectId(userId);
    let subscription = await this.userSubscriptionModel
      .findOne({ userId: userObjectId, isCurrent: true })
      .populate('subscriptionId')
      .exec();

    if (!subscription) {
      // Create free tier subscription for new users
      const freePlan = await this.subscriptionModel.findOne({
        tier: PlanTier.FREE,
      });

      await this.userSubscriptionModel.create({
        userId: userObjectId,
        subscriptionId: freePlan?._id,
        currentTier: PlanTier.FREE,
        status: SubscriptionStatusEnum.ACTIVE,
        isCurrent: true,
        scriptsAnalyzedThisMonth: 0,
        rewritesUsedThisMonth: 0,
        competitorFindsUsedThisMonth: 0,
        channelTranscriptsUsedThisMonth: 0,
        videoTranscriptsUsedThisMonth: 0,
        dailyScriptAnalyzerUsed: 0,
        dailyRewritesUsed: 0,
        dailyCompetitorFindsUsed: 0,
      });

      // Fetch the newly created subscription with populated fields
      subscription = await this.userSubscriptionModel
        .findOne({ userId: userObjectId, isCurrent: true })
        .populate('subscriptionId')
        .exec();
    }

    return SerializeHttpResponse(
      subscription,
      HttpStatus.OK,
      STRIPE_SUCCESS.SUBSCRIPTION_RETRIEVED,
    );
  }

  /**
   * Get all subscription history for user
   */
  async getAllSubscriptions(
    userId: string,
  ): Promise<SuccessResponse<UserSubscriptionDocument[]>> {
    const subscriptions = await this.userSubscriptionModel
      .find({ userId: new Types.ObjectId(userId) })
      .populate('subscriptionId')

      .sort({ createdAt: -1 })
      .exec();

    return SerializeHttpResponse(
      subscriptions,
      HttpStatus.OK,
      STRIPE_SUCCESS.SUBSCRIPTIONS_RETRIEVED,
    );
  }

  /**
   * Get all available subscription plans
   */
  async getAvailablePlans(): Promise<SuccessResponse<SubscriptionDocument[]>> {
    const plans = await this.subscriptionModel
      .find({ isActive: true })
      .sort({ amount: 1 })
      .exec();

    return SerializeHttpResponse(
      plans,
      HttpStatus.OK,
      STRIPE_SUCCESS.PLANS_RETRIEVED,
    );
  }

  /**
   * Cancel subscription - effective from next billing cycle by default
   */
  async cancelSubscription(
    userId: string,
    dto: CancelSubscriptionDto,
  ): Promise<SuccessResponse<Stripe.Subscription>> {
    const stripe = this.stripeService.getStripeClient();

    // Get current active subscription
    const userSubscription = await this.userSubscriptionModel
      .findOne({ userId: new Types.ObjectId(userId), isCurrent: true })
      .populate('subscriptionId')

      .exec();

    if (!userSubscription || !userSubscription.stripeSubscriptionId) {
      // Cannot cancel free tier
      return SerializeHttpError(
        null,
        HttpStatus.BAD_REQUEST,
        STRIPE_ERRORS.CANNOT_CANCEL_FREE_TIER,
      );
    }

    try {
      const cancelAtPeriodEnd = dto.cancelAtPeriodEnd ?? true;

      if (cancelAtPeriodEnd) {
        // Cancel at period end (default behavior)
        const updatedSub = await stripe.subscriptions.update(
          userSubscription.stripeSubscriptionId,
          {
            cancel_at_period_end: true,
          },
        );

        userSubscription.canceledAt = new Date();
        userSubscription.status = (updatedSub as any)
          .status as SubscriptionStatusEnum;
        await userSubscription.save();

        return SerializeHttpResponse(
          updatedSub,
          HttpStatus.OK,
          STRIPE_SUCCESS.SUBSCRIPTION_CANCELED,
        );
      } else {
        // Cancel immediately
        const canceledSub = await stripe.subscriptions.cancel(
          userSubscription.stripeSubscriptionId,
        );

        userSubscription.status = SubscriptionStatusEnum.CANCELED;
        userSubscription.isCurrent = false;
        userSubscription.canceledAt = new Date();
        await userSubscription.save();

        return SerializeHttpResponse(
          canceledSub,
          HttpStatus.OK,
          STRIPE_SUCCESS.SUBSCRIPTION_CANCELED,
        );
      }
    } catch (error) {
      return SerializeHttpError(
        null,
        HttpStatus.BAD_REQUEST,
        STRIPE_ERRORS.SUBSCRIPTION_CANCEL_FAILED,
      );
    }
  }

  /**
   * Resume a cancelled subscription
   */
  async resumeSubscription(
    userId: string,
  ): Promise<SuccessResponse<Stripe.Subscription>> {
    const stripe = this.stripeService.getStripeClient();

    // Get current active subscription
    const userSubscription = await this.userSubscriptionModel
      .findOne({ userId: new Types.ObjectId(userId), isCurrent: true })
      .populate('subscriptionId')

      .exec();

    if (!userSubscription || !userSubscription.stripeSubscriptionId) {
      // Cannot resume free tier
      return SerializeHttpError(
        null,
        HttpStatus.BAD_REQUEST,
        STRIPE_ERRORS.CANNOT_RESUME_FREE_TIER,
      );
    }

    if (!userSubscription.canceledAt) {
      return SerializeHttpError(
        null,
        HttpStatus.BAD_REQUEST,
        'Subscription is not cancelled',
      );
    }

    try {
      const updatedSub = await stripe.subscriptions.update(
        userSubscription.stripeSubscriptionId,
        {
          cancel_at_period_end: false,
        },
      );

      userSubscription.canceledAt = undefined;
      userSubscription.resumesAt = new Date();
      userSubscription.status = (updatedSub as any)
        .status as SubscriptionStatusEnum;
      await userSubscription.save();

      return SerializeHttpResponse(
        updatedSub,
        HttpStatus.OK,
        STRIPE_SUCCESS.SUBSCRIPTION_RESUMED,
      );
    } catch (error) {
      return SerializeHttpError(
        null,
        HttpStatus.BAD_REQUEST,
        STRIPE_ERRORS.SUBSCRIPTION_UPDATE_FAILED,
      );
    }
  }

  /**
   * Toggle auto-recharge (auto-renewal) for the current subscription.
   * autoRecharge=true  → cancel_at_period_end=false (renews normally)
   * autoRecharge=false → cancel_at_period_end=true  (stops at period end)
   */
  async toggleAutoRecharge(
    userId: string,
    autoRecharge: boolean,
  ): Promise<SuccessResponse<any>> {
    const stripe = this.stripeService.getStripeClient();

    const userSubscription = await this.userSubscriptionModel
      .findOne({ userId: new Types.ObjectId(userId), isCurrent: true })
      .exec();

    if (!userSubscription || !userSubscription.stripeSubscriptionId) {
      return SerializeHttpError(
        null,
        HttpStatus.BAD_REQUEST,
        STRIPE_ERRORS.NO_STRIPE_SUBSCRIPTION,
      );
    }

    try {
      await stripe.subscriptions.update(
        userSubscription.stripeSubscriptionId,
        { cancel_at_period_end: !autoRecharge },
      );

      userSubscription.cancelAtPeriodEnd = !autoRecharge;
      await userSubscription.save();

      return SerializeHttpResponse(
        { autoRecharge },
        HttpStatus.OK,
        STRIPE_SUCCESS.AUTO_RECHARGE_UPDATED,
      );
    } catch (error) {
      return SerializeHttpError(
        null,
        HttpStatus.BAD_REQUEST,
        STRIPE_ERRORS.SUBSCRIPTION_UPDATE_FAILED,
      );
    }
  }

  /**
   * Verify checkout session after redirect from Stripe
   */
  async verifyCheckoutSession(
    sessionId: string,
  ): Promise<SuccessResponse<Stripe.Checkout.Session>> {
    const stripe = this.stripeService.getStripeClient();

    try {
      const session = await stripe.checkout.sessions.retrieve(sessionId);

      if (
        session.payment_status === 'paid' &&
        session.mode === 'subscription'
      ) {
        return SerializeHttpResponse(
          session,
          HttpStatus.OK,
          STRIPE_SUCCESS.SESSION_VERIFIED,
        );
      }

      return SerializeHttpError(
        null,
        HttpStatus.BAD_REQUEST,
        STRIPE_ERRORS.SESSION_NOT_FOUND,
      );
    } catch (error) {
      return SerializeHttpError(
        null,
        HttpStatus.BAD_REQUEST,
        STRIPE_ERRORS.SESSION_NOT_FOUND,
      );
    }
  }
}
