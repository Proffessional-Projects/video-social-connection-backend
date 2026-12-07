import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { BrevoMailService } from 'src/modules/email/brevo-email.service';
import { SUBSCRIPTION_PLANS } from '../constants/subscription-plans.constant';
import { PlanTier } from '../schemas/subscription.schema';

interface UserInfo {
  email: string;
  name: string;
}

@Injectable()
export class SubscriptionEmailService {
  private readonly logger = new Logger(SubscriptionEmailService.name);
  private readonly appUrl: string;
  private readonly supportUrl: string;

  constructor(
    private readonly brevoMailService: BrevoMailService,
    private readonly configService: ConfigService,
  ) {
    this.appUrl = this.configService.get<string>('APP_URL') || 'https://vids.so';
    this.supportUrl = `${this.appUrl}/support`;
  }

  /**
   * Send subscription confirmation email when a new subscription is created
   */
  async sendSubscriptionConfirmation(
    user: UserInfo,
    planTier: PlanTier,
    billingInterval: string,
    amount: number,
    nextBillingDate: Date,
    paymentMethod?: string,
  ): Promise<void> {
    try {
      const plan = SUBSCRIPTION_PLANS[planTier];
      const html = await this.brevoMailService.loadTemplate('subscription-confirmation', {
        userName: user.name || 'there',
        planName: plan.name,
        billingInterval: billingInterval === 'year' ? 'Yearly' : 'Monthly',
        amount: this.formatCurrency(amount),
        nextBillingDate: this.formatDate(nextBillingDate),
        paymentMethod,
        features: plan.features,
        dashboardUrl: `${this.appUrl}/dashboard`,
        supportUrl: this.supportUrl,
      });

      await this.brevoMailService.sendEmail(
        user.email,
        `Welcome to ${plan.name} - Subscription Confirmed`,
        html,
      );

      this.logger.log(`Subscription confirmation email sent to ${user.email}`);
    } catch (error) {
      this.logger.error(`Failed to send subscription confirmation email: ${error.message}`);
    }
  }

  /**
   * Send payment receipt email when a payment is successful
   */
  async sendPaymentReceipt(
    user: UserInfo,
    planTier: PlanTier,
    billingPeriod: string,
    amount: number,
    invoiceNumber: string,
    paymentDate: Date,
    nextBillingDate: Date,
    invoiceUrl?: string,
    paymentMethod?: string,
    tax?: number,
  ): Promise<void> {
    try {
      const plan = SUBSCRIPTION_PLANS[planTier];
      const subtotal = tax ? amount - tax : amount;

      const html = await this.brevoMailService.loadTemplate('payment-receipt', {
        userName: user.name || 'there',
        planName: plan.name,
        billingPeriod: billingPeriod === 'year' ? 'Yearly' : 'Monthly',
        invoiceNumber: invoiceNumber || 'N/A',
        paymentDate: this.formatDate(paymentDate),
        paymentMethod,
        subtotal: this.formatCurrency(subtotal),
        tax: tax ? this.formatCurrency(tax) : null,
        total: this.formatCurrency(amount),
        nextBillingDate: this.formatDate(nextBillingDate),
        invoiceUrl: invoiceUrl || `${this.appUrl}/billing`,
        supportUrl: this.supportUrl,
      });

      await this.brevoMailService.sendEmail(
        user.email,
        `Payment Receipt - ${plan.name} Subscription`,
        html,
      );

      this.logger.log(`Payment receipt email sent to ${user.email}`);
    } catch (error) {
      this.logger.error(`Failed to send payment receipt email: ${error.message}`);
    }
  }

  /**
   * Send payment failure email when a payment fails
   */
  async sendPaymentFailure(
    user: UserInfo,
    planTier: PlanTier,
    amountDue: number,
    attemptedDate: Date,
    gracePeriodDays: number = 7,
    paymentMethod?: string,
    nextRetryDate?: Date,
  ): Promise<void> {
    try {
      const plan = SUBSCRIPTION_PLANS[planTier];

      const html = await this.brevoMailService.loadTemplate('payment-failure', {
        userName: user.name || 'there',
        planName: plan.name,
        amountDue: this.formatCurrency(amountDue),
        attemptedDate: this.formatDate(attemptedDate),
        gracePeriod: gracePeriodDays,
        paymentMethod,
        nextRetryDate: nextRetryDate ? this.formatDate(nextRetryDate) : null,
        updatePaymentUrl: `${this.appUrl}/billing/payment-methods`,
        supportUrl: this.supportUrl,
      });

      await this.brevoMailService.sendEmail(
        user.email,
        `Action Required: Payment Failed for ${plan.name}`,
        html,
      );

      this.logger.log(`Payment failure email sent to ${user.email}`);
    } catch (error) {
      this.logger.error(`Failed to send payment failure email: ${error.message}`);
    }
  }

  /**
   * Send subscription cancellation email
   */
  async sendSubscriptionCancellation(
    user: UserInfo,
    planTier: PlanTier,
    cancellationDate: Date,
    accessUntil?: Date,
    refundAmount?: number,
    canReactivate: boolean = true,
  ): Promise<void> {
    try {
      const plan = SUBSCRIPTION_PLANS[planTier];

      const html = await this.brevoMailService.loadTemplate('subscription-cancellation', {
        userName: user.name || 'there',
        planName: plan.name,
        cancellationDate: this.formatDate(cancellationDate),
        accessUntil: accessUntil ? this.formatDate(accessUntil) : null,
        refundAmount: refundAmount ? this.formatCurrency(refundAmount) : null,
        canReactivate,
        reactivateUrl: `${this.appUrl}/billing/reactivate`,
        feedbackUrl: `${this.appUrl}/feedback`,
        supportUrl: this.supportUrl,
      });

      await this.brevoMailService.sendEmail(
        user.email,
        `Subscription Cancelled - ${plan.name}`,
        html,
      );

      this.logger.log(`Subscription cancellation email sent to ${user.email}`);
    } catch (error) {
      this.logger.error(`Failed to send subscription cancellation email: ${error.message}`);
    }
  }

  /**
   * Send subscription upgrade email
   */
  async sendSubscriptionUpgrade(
    user: UserInfo,
    oldPlanTier: PlanTier,
    newPlanTier: PlanTier,
    billingInterval: string,
    newAmount: number,
    effectiveDate: Date,
    nextBillingDate: Date,
    prorationAmount?: number,
  ): Promise<void> {
    try {
      const oldPlan = SUBSCRIPTION_PLANS[oldPlanTier];
      const newPlan = SUBSCRIPTION_PLANS[newPlanTier];

      // Get features that are new in the upgraded plan
      const newFeatures = newPlan.features.filter(
        (feature) => !oldPlan.features.includes(feature),
      );

      const html = await this.brevoMailService.loadTemplate('subscription-upgrade', {
        userName: user.name || 'there',
        oldPlanName: oldPlan.name,
        newPlanName: newPlan.name,
        billingInterval: billingInterval === 'year' ? 'Yearly' : 'Monthly',
        newAmount: this.formatCurrency(newAmount),
        prorationAmount: prorationAmount ? this.formatCurrency(prorationAmount) : null,
        effectiveDate: this.formatDate(effectiveDate),
        nextBillingDate: this.formatDate(nextBillingDate),
        newFeatures: newFeatures.length > 0 ? newFeatures : newPlan.features,
        dashboardUrl: `${this.appUrl}/dashboard`,
        supportUrl: this.supportUrl,
      });

      await this.brevoMailService.sendEmail(
        user.email,
        `Subscription Upgraded to ${newPlan.name}!`,
        html,
      );

      this.logger.log(`Subscription upgrade email sent to ${user.email}`);
    } catch (error) {
      this.logger.error(`Failed to send subscription upgrade email: ${error.message}`);
    }
  }

  /**
   * Send subscription downgrade email
   */
  async sendSubscriptionDowngrade(
    user: UserInfo,
    oldPlanTier: PlanTier,
    newPlanTier: PlanTier,
    billingInterval: string,
    newAmount: number,
    effectiveDate: Date,
  ): Promise<void> {
    try {
      const oldPlan = SUBSCRIPTION_PLANS[oldPlanTier];
      const newPlan = SUBSCRIPTION_PLANS[newPlanTier];

      const html = await this.brevoMailService.loadTemplate('subscription-downgrade', {
        userName: user.name || 'there',
        oldPlanName: oldPlan.name,
        newPlanName: newPlan.name,
        billingInterval: billingInterval === 'year' ? 'Yearly' : 'Monthly',
        newAmount: this.formatCurrency(newAmount),
        effectiveDate: this.formatDate(effectiveDate),
        subscriptionUrl: `${this.appUrl}/billing`,
        supportUrl: this.supportUrl,
      });

      await this.brevoMailService.sendEmail(
        user.email,
        `Subscription Plan Change Confirmed`,
        html,
      );

      this.logger.log(`Subscription downgrade email sent to ${user.email}`);
    } catch (error) {
      this.logger.error(`Failed to send subscription downgrade email: ${error.message}`);
    }
  }

  /**
   * Format amount as currency string
   */
  private formatCurrency(amountInCents: number): string {
    return `$${(amountInCents / 100).toFixed(2)}`;
  }

  /**
   * Format date for display
   */
  private formatDate(date: Date): string {
    return new Date(date).toLocaleDateString('en-US', {
      year: 'numeric',
      month: 'long',
      day: 'numeric',
    });
  }
}
