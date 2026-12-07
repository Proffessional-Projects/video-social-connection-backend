import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document, Types } from 'mongoose';
import { User } from 'src/modules/user/user.schema';
import { Subscription, PlanTier } from './subscription.schema';
import { SubscriptionStatusEnum } from '../enums/subscription-status.enum';
import { BillingInterval } from '../constants/subscription-plans.constant';

export type UserSubscriptionDocument = UserSubscription & Document;

@Schema({ timestamps: true })
export class UserSubscription {
  @Prop({ type: Types.ObjectId, ref: 'User', required: true })
  userId: Types.ObjectId;

  @Prop({ type: Types.ObjectId, ref: 'Subscription', required: false })
  subscriptionId?: Types.ObjectId;

  @Prop({ required: false })
  stripeSubscriptionId?: string;

  @Prop({
    type: String,
    enum: SubscriptionStatusEnum,
    default: SubscriptionStatusEnum.ACTIVE,
  })
  status: SubscriptionStatusEnum;

  @Prop({
    type: String,
    enum: PlanTier,
    default: PlanTier.FREE,
  })
  currentTier: PlanTier;

  @Prop({
    type: String,
    enum: BillingInterval,
    default: BillingInterval.MONTHLY,
  })
  billingInterval: BillingInterval;

  @Prop({ required: false })
  currentPeriodStart?: Date;

  @Prop({ required: false })
  currentPeriodEnd?: Date;

  @Prop({ required: false })
  canceledAt?: Date;

  @Prop({ default: false })
  cancelAtPeriodEnd: boolean;

  @Prop({ required: false })
  resumesAt?: Date;

  @Prop({ default: false })
  isPaused: boolean;

  @Prop({ default: true })
  isCurrent: boolean;

  @Prop({ required: false })
  invoiceId?: string;

  @Prop({ required: false })
  paymentMethodLast4?: string;

  @Prop({ required: false })
  paymentMethodBrand?: string;

  @Prop({ required: false })
  paymentMethodExpiry?: string;

  // Monthly usage tracking
  @Prop({ default: 0 })
  scriptsAnalyzedThisMonth: number;

  @Prop({ default: 0 })
  rewritesUsedThisMonth: number;

  @Prop({ default: 0 })
  competitorFindsUsedThisMonth: number;

  @Prop({ default: 0 })
  channelTranscriptsUsedThisMonth: number;

  @Prop({ default: 0 })
  videoTranscriptsUsedThisMonth: number;

  // Daily usage tracking
  @Prop({ default: 0 })
  dailyScriptAnalyzerUsed: number;

  @Prop({ default: 0 })
  dailyRewritesUsed: number;

  @Prop({ default: 0 })
  dailyCompetitorFindsUsed: number;

  @Prop({ required: false })
  lastDailyResetDate?: Date;

  @Prop({ required: false })
  usageResetDate?: Date;
}

export const UserSubscriptionSchema =
  SchemaFactory.createForClass(UserSubscription);

// Create index for efficient queries
UserSubscriptionSchema.index({ userId: 1, isCurrent: 1 });
UserSubscriptionSchema.index({ stripeSubscriptionId: 1 });
