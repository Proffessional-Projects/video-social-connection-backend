import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document } from 'mongoose';

/**
 * Plan tier enum - simplified to Free/Basic
 */
export enum PlanTier {
  FREE = 'free',
  BASIC = 'basic',
}

/**
 * Feature limits interface for tracking plan restrictions
 */
export interface FeatureLimits {
  viralContentDiscovery: boolean;
  scriptAnalyzerPerMonth: number;
  scriptAnalyzerPerDay: number;
  scriptRewriterPerMonth: number;
  scriptRewriterPerDay: number;
  competitorFinderPerMonth: number;
  competitorFinderPerDay: number;
  manualPosting: boolean;
  channelTranscriptsPerMonth: number;
  videoTranscriptsPerMonth: number;
}

/**
 * Subscription Plan schema for storing available subscription plans.
 * Supports monthly billing only (Basic plan is $30/month).
 */
export type SubscriptionDocument = Subscription & Document;

@Schema({ timestamps: true })
export class Subscription {
  @Prop({ required: true })
  name: string;

  @Prop({ required: true, enum: PlanTier })
  tier: PlanTier;

  @Prop({ required: false })
  stripePriceIdMonthly?: string;

  @Prop({ required: false })
  stripePriceIdYearly?: string;

  @Prop({ required: false })
  description?: string;

  @Prop({ required: true, type: Number })
  monthlyPrice: number;

  @Prop({ required: true, type: Number })
  yearlyPrice: number;

  @Prop({ default: 'usd' })
  currency: string;

  @Prop({ type: Object, required: true })
  featureLimits: FeatureLimits;

  @Prop({ type: [String], required: false })
  features?: string[];

  @Prop({ type: [String], required: false })
  disabledFeatures?: string[];

  @Prop({ default: true })
  isActive: boolean;

  @Prop({ default: false })
  isMostPopular: boolean;

  @Prop({ default: 0 })
  sortOrder: number;
}

export const SubscriptionSchema = SchemaFactory.createForClass(Subscription);
