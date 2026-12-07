import {
  Controller,
  Post,
  Get,
  Patch,
  Body,
  Param,
  HttpStatus,
  UseGuards,
} from '@nestjs/common';
import {
  ApiTags,
  ApiOperation,
  ApiBearerAuth,
  ApiParam,
} from '@nestjs/swagger';
import { SubscriptionService } from './subscription.service';
import { FeatureLimitsService } from './services/feature-limits.service';
import { CreateSubscriptionCheckoutDto } from './dto/create-subscription-checkout.dto';
import { CreateSubscriptionIntentDto } from './dto/create-subscription-intent.dto';
import { CancelSubscriptionDto } from './dto/cancel-subscription.dto';
import { ToggleAutoRechargeDto } from './dto/toggle-auto-recharge.dto';
import { JwtAuthGuard } from 'src/guards/jwt-auth.guard';
import { GetUser } from 'src/decorator/user.decorator';
import Stripe from 'stripe';
import {
  SerializeHttpResponse,
  SuccessResponse,
} from 'src/utils/serializer';
import { STRIPE_SUCCESS } from 'src/constants/api-response/stripe.response';

/**
 * Subscription management controller for Stripe subscriptions.
 * Supports two subscription creation flows:
 * 1. Hosted UI (Checkout Sessions) - Stripe handles card collection
 * 2. Custom UI (Payment Intents) - Uses existing saved cards
 */
@ApiTags('Stripe Subscriptions')
@Controller('stripe/subscriptions')
@ApiBearerAuth()
export class SubscriptionController {
  constructor(
    private readonly subscriptionService: SubscriptionService,
    private readonly featureLimitsService: FeatureLimitsService,
  ) {}

  /**
   * Create subscription using Stripe's hosted Checkout UI
   * Stripe handles card collection and payment method setup
   */
  @Post('checkout')
  @UseGuards(JwtAuthGuard)
  @ApiOperation({
    summary: 'Create subscription using Stripe hosted Checkout UI',
    description:
      'Returns Checkout session URL to redirect user. Stripe handles card collection.',
  })
  async createSubscriptionCheckout(
    @Body() createSubscriptionCheckoutDto: CreateSubscriptionCheckoutDto,
    @GetUser('id') userId: string,
  ): Promise<SuccessResponse<Stripe.Checkout.Session>> {
    return this.subscriptionService.createSubscriptionCheckout(
      userId,
      createSubscriptionCheckoutDto,
    );
  }

  /**
   * Create subscription using custom UI
   * Requires user to have a payment method already saved
   */
  @Post('intent')
  @UseGuards(JwtAuthGuard)
  @ApiOperation({
    summary: 'Create subscription using custom UI',
    description:
      'Requires user to have a saved card. Returns subscription object.',
  })
  async createSubscriptionIntent(
    @Body() createSubscriptionIntentDto: CreateSubscriptionIntentDto,
    @GetUser('id') userId: string,
  ): Promise<SuccessResponse<Stripe.Subscription>> {
    return this.subscriptionService.createSubscriptionIntent(
      userId,
      createSubscriptionIntentDto,
    );
  }

  /**
   * Get user's current active subscription
   */
  @Get()
  @UseGuards(JwtAuthGuard)
  @ApiOperation({ summary: 'Get current active subscription' })
  async getUserSubscription(@GetUser('id') userId: string) {
    return this.subscriptionService.getUserSubscription(userId);
  }

  /**
   * Get all subscription history for user
   */
  @Get('history')
  @UseGuards(JwtAuthGuard)
  @ApiOperation({ summary: 'Get all subscription history for user' })
  async getAllSubscriptions(@GetUser('id') userId: string) {
    return this.subscriptionService.getAllSubscriptions(userId);
  }

  /**
   * Get all available subscription plans (public endpoint)
   */
  @Get('plans')
  @ApiOperation({ summary: 'Get all available subscription plans' })
  async getAvailablePlans() {
    return this.subscriptionService.getAvailablePlans();
  }

  /**
   * Get user's usage stats and limits
   */
  @Get('usage')
  @UseGuards(JwtAuthGuard)
  @ApiOperation({ summary: 'Get current usage stats and limits' })
  async getUsageStats(@GetUser('id') userId: string) {
    const stats = await this.featureLimitsService.getUsageStats(userId);
    return SerializeHttpResponse(
      stats,
      HttpStatus.OK,
      STRIPE_SUCCESS.PLANS_RETRIEVED,
    );
  }

  /**
   * Cancel subscription
   */
  @Post('cancel')
  @UseGuards(JwtAuthGuard)
  @ApiOperation({
    summary: 'Cancel subscription',
    description:
      'Cancels at period end by default. Set cancelAtPeriodEnd=false for immediate cancellation',
  })
  async cancelSubscription(
    @Body() cancelSubscriptionDto: CancelSubscriptionDto,
    @GetUser('id') userId: string,
  ) {
    return this.subscriptionService.cancelSubscription(
      userId,
      cancelSubscriptionDto,
    );
  }

  /**
   * Resume cancelled subscription
   */
  @Post('resume')
  @UseGuards(JwtAuthGuard)
  @ApiOperation({
    summary: 'Resume cancelled subscription',
    description:
      'Undoes a cancellation before the period ends. Subscription continues normally.',
  })
  async resumeSubscription(@GetUser('id') userId: string) {
    return this.subscriptionService.resumeSubscription(userId);
  }

  /**
   * Toggle auto-recharge (auto-renewal) for the current subscription
   */
  @Patch('auto-recharge')
  @UseGuards(JwtAuthGuard)
  @ApiOperation({
    summary: 'Toggle auto-recharge',
    description:
      'Enable or disable automatic renewal at period end. When disabled, the subscription will cancel at the end of the current billing period.',
  })
  async toggleAutoRecharge(
    @Body() dto: ToggleAutoRechargeDto,
    @GetUser('id') userId: string,
  ) {
    return this.subscriptionService.toggleAutoRecharge(userId, dto.autoRecharge);
  }

  /**
   * Verify checkout session after redirect from Stripe
   */
  @Get('verify/:sessionId')
  @UseGuards(JwtAuthGuard)
  @ApiOperation({
    summary: 'Verify checkout session after redirect',
    description:
      'Called after user returns from Stripe. Webhook handles reliable processing in background.',
  })
  @ApiParam({
    name: 'sessionId',
    description: 'Stripe Checkout Session ID',
    example: 'cs_test_a1234567890abcdef',
  })
  async verifySession(@Param('sessionId') sessionId: string) {
    return this.subscriptionService.verifyCheckoutSession(sessionId);
  }
}
