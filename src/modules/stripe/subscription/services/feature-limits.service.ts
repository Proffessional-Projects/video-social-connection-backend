import { Injectable, HttpStatus } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import {
  UserSubscription,
  UserSubscriptionDocument,
} from '../schemas/user-subscription.schema';
import {
  Subscription,
  SubscriptionDocument,
  PlanTier,
  FeatureLimits,
} from '../schemas/subscription.schema';
import { SUBSCRIPTION_PLANS } from '../constants/subscription-plans.constant';

export interface FeatureCheckResult {
  allowed: boolean;
  reason?: string;
  currentUsage?: number;
  limit?: number;
  upgradeRequired?: PlanTier;
}

export interface UsageTrackingResult {
  success: boolean;
  newUsage: number;
  limit: number;
  remaining: number;
  dailyUsage?: number;
  dailyLimit?: number;
}

@Injectable()
export class FeatureLimitsService {
  constructor(
    @InjectModel(UserSubscription.name)
    private readonly userSubscriptionModel: Model<UserSubscriptionDocument>,
    @InjectModel(Subscription.name)
    private readonly subscriptionModel: Model<SubscriptionDocument>,
  ) {}

  /**
   * Get user's current subscription and feature limits
   */
  async getUserSubscriptionWithLimits(
    userId: string,
  ): Promise<{ subscription: UserSubscriptionDocument | null; limits: FeatureLimits }> {
    const subscription = await this.userSubscriptionModel
      .findOne({ userId: new Types.ObjectId(userId), isCurrent: true })
      .exec();

    if (!subscription) {
      return {
        subscription: null,
        limits: SUBSCRIPTION_PLANS[PlanTier.FREE].featureLimits,
      };
    }

    const plan = await this.subscriptionModel.findById(subscription.subscriptionId);
    const limits = plan?.featureLimits || SUBSCRIPTION_PLANS[subscription.currentTier].featureLimits;

    return { subscription, limits };
  }

  /**
   * Check if user can use a boolean feature
   */
  async canUseFeature(
    userId: string,
    feature: keyof FeatureLimits,
  ): Promise<FeatureCheckResult> {
    const data = await this.getUserSubscriptionWithLimits(userId);
    const limits = data?.limits || SUBSCRIPTION_PLANS[PlanTier.FREE].featureLimits;
    const currentTier = data?.subscription?.currentTier || PlanTier.FREE;

    const featureValue = limits[feature];

    if (typeof featureValue === 'boolean') {
      if (featureValue) {
        return { allowed: true };
      }
      return {
        allowed: false,
        reason: `${this.formatFeatureName(feature)} is not available on your current plan`,
        upgradeRequired: currentTier === PlanTier.FREE ? PlanTier.BASIC : undefined,
      };
    }

    // Numeric features — use 0 as "blocked"
    if (typeof featureValue === 'number') {
      if (featureValue === 0) {
        return {
          allowed: false,
          reason: `${this.formatFeatureName(feature)} is not available on your current plan`,
          upgradeRequired: currentTier === PlanTier.FREE ? PlanTier.BASIC : undefined,
        };
      }
      return { allowed: true };
    }

    return { allowed: true };
  }

  // ─── Boolean feature checks ────────────────────────────────

  async canUseViralContentDiscovery(userId: string): Promise<FeatureCheckResult> {
    return this.canUseFeature(userId, 'viralContentDiscovery');
  }

  async canUseManualPosting(userId: string): Promise<FeatureCheckResult> {
    return this.canUseFeature(userId, 'manualPosting');
  }

  // ─── Always-blocked features ───────────────────────────────

  async canUseAdvancedSearch(): Promise<FeatureCheckResult> {
    return {
      allowed: false,
      reason: 'This feature is not available currently',
    };
  }

  async canUseChannelAnalytics(): Promise<FeatureCheckResult> {
    return {
      allowed: false,
      reason: 'This feature is not available currently',
    };
  }

  // ─── Tracked usage features (monthly + daily limits) ───────

  /**
   * Track script analyzer usage — 60/month + 2/day for Basic, 0 for Free
   */
  async trackScriptAnalyzerUsage(userId: string): Promise<UsageTrackingResult> {
    const data = await this.getUserSubscriptionWithLimits(userId);
    const limits = data?.limits || SUBSCRIPTION_PLANS[PlanTier.FREE].featureLimits;
    const monthlyLimit = limits.scriptAnalyzerPerMonth;
    const dailyLimit = limits.scriptAnalyzerPerDay;

    if (monthlyLimit === 0) {
      return { success: false, newUsage: 0, limit: 0, remaining: 0 };
    }

    const subscription = await this.ensureUserSubscriptionExists(userId);
    await this.ensureUsageResetDate(userId);
    await this.ensureDailyReset(userId);

    // Re-fetch after potential resets
    const fresh = await this.userSubscriptionModel.findOne({
      userId: new Types.ObjectId(userId), isCurrent: true,
    });

    const monthlyUsage = fresh?.scriptsAnalyzedThisMonth || 0;
    if (monthlyUsage >= monthlyLimit) {
      return { success: false, newUsage: monthlyUsage, limit: monthlyLimit, remaining: 0 };
    }

    const dailyUsage = fresh?.dailyScriptAnalyzerUsed || 0;
    if (dailyLimit > 0 && dailyUsage >= dailyLimit) {
      return {
        success: false, newUsage: monthlyUsage, limit: monthlyLimit,
        remaining: monthlyLimit - monthlyUsage, dailyUsage, dailyLimit,
      };
    }

    await this.userSubscriptionModel.updateOne(
      { userId: new Types.ObjectId(userId), isCurrent: true },
      { $inc: { scriptsAnalyzedThisMonth: 1, dailyScriptAnalyzerUsed: 1 } },
    );

    return {
      success: true, newUsage: monthlyUsage + 1, limit: monthlyLimit,
      remaining: monthlyLimit - monthlyUsage - 1,
      dailyUsage: dailyUsage + 1, dailyLimit,
    };
  }

  /**
   * Track script rewriter usage — 60/month + 2/day for Basic, 0 for Free
   */
  async trackRewriterUsage(userId: string): Promise<UsageTrackingResult> {
    const data = await this.getUserSubscriptionWithLimits(userId);
    const limits = data?.limits || SUBSCRIPTION_PLANS[PlanTier.FREE].featureLimits;
    const monthlyLimit = limits.scriptRewriterPerMonth;
    const dailyLimit = limits.scriptRewriterPerDay;

    if (monthlyLimit === 0) {
      return { success: false, newUsage: 0, limit: 0, remaining: 0 };
    }

    await this.ensureUserSubscriptionExists(userId);
    await this.ensureUsageResetDate(userId);
    await this.ensureDailyReset(userId);

    const fresh = await this.userSubscriptionModel.findOne({
      userId: new Types.ObjectId(userId), isCurrent: true,
    });

    const monthlyUsage = fresh?.rewritesUsedThisMonth || 0;
    if (monthlyUsage >= monthlyLimit) {
      return { success: false, newUsage: monthlyUsage, limit: monthlyLimit, remaining: 0 };
    }

    const dailyUsage = fresh?.dailyRewritesUsed || 0;
    if (dailyLimit > 0 && dailyUsage >= dailyLimit) {
      return {
        success: false, newUsage: monthlyUsage, limit: monthlyLimit,
        remaining: monthlyLimit - monthlyUsage, dailyUsage, dailyLimit,
      };
    }

    await this.userSubscriptionModel.updateOne(
      { userId: new Types.ObjectId(userId), isCurrent: true },
      { $inc: { rewritesUsedThisMonth: 1, dailyRewritesUsed: 1 } },
    );

    return {
      success: true, newUsage: monthlyUsage + 1, limit: monthlyLimit,
      remaining: monthlyLimit - monthlyUsage - 1,
      dailyUsage: dailyUsage + 1, dailyLimit,
    };
  }

  /**
   * Track competitor finder usage — 60/month + 2/day for Basic, 0 for Free
   */
  async trackCompetitorFinderUsage(userId: string): Promise<UsageTrackingResult> {
    const data = await this.getUserSubscriptionWithLimits(userId);
    const limits = data?.limits || SUBSCRIPTION_PLANS[PlanTier.FREE].featureLimits;
    const monthlyLimit = limits.competitorFinderPerMonth;
    const dailyLimit = limits.competitorFinderPerDay;

    if (monthlyLimit === 0) {
      return { success: false, newUsage: 0, limit: 0, remaining: 0 };
    }

    await this.ensureUserSubscriptionExists(userId);
    await this.ensureUsageResetDate(userId);
    await this.ensureDailyReset(userId);

    const fresh = await this.userSubscriptionModel.findOne({
      userId: new Types.ObjectId(userId), isCurrent: true,
    });

    const monthlyUsage = fresh?.competitorFindsUsedThisMonth || 0;
    if (monthlyUsage >= monthlyLimit) {
      return { success: false, newUsage: monthlyUsage, limit: monthlyLimit, remaining: 0 };
    }

    const dailyUsage = fresh?.dailyCompetitorFindsUsed || 0;
    if (dailyLimit > 0 && dailyUsage >= dailyLimit) {
      return {
        success: false, newUsage: monthlyUsage, limit: monthlyLimit,
        remaining: monthlyLimit - monthlyUsage, dailyUsage, dailyLimit,
      };
    }

    await this.userSubscriptionModel.updateOne(
      { userId: new Types.ObjectId(userId), isCurrent: true },
      { $inc: { competitorFindsUsedThisMonth: 1, dailyCompetitorFindsUsed: 1 } },
    );

    return {
      success: true, newUsage: monthlyUsage + 1, limit: monthlyLimit,
      remaining: monthlyLimit - monthlyUsage - 1,
      dailyUsage: dailyUsage + 1, dailyLimit,
    };
  }

  /**
   * Track channel transcripts usage — 10/month for Basic, 0 for Free
   */
  async trackChannelTranscriptsUsage(userId: string): Promise<UsageTrackingResult> {
    const data = await this.getUserSubscriptionWithLimits(userId);
    const limits = data?.limits || SUBSCRIPTION_PLANS[PlanTier.FREE].featureLimits;
    const monthlyLimit = limits.channelTranscriptsPerMonth;

    if (monthlyLimit === 0) {
      return { success: false, newUsage: 0, limit: 0, remaining: 0 };
    }

    await this.ensureUserSubscriptionExists(userId);
    await this.ensureUsageResetDate(userId);

    const fresh = await this.userSubscriptionModel.findOne({
      userId: new Types.ObjectId(userId), isCurrent: true,
    });

    const monthlyUsage = fresh?.channelTranscriptsUsedThisMonth || 0;
    if (monthlyUsage >= monthlyLimit) {
      return { success: false, newUsage: monthlyUsage, limit: monthlyLimit, remaining: 0 };
    }

    await this.userSubscriptionModel.updateOne(
      { userId: new Types.ObjectId(userId), isCurrent: true },
      { $inc: { channelTranscriptsUsedThisMonth: 1 } },
    );

    return {
      success: true, newUsage: monthlyUsage + 1, limit: monthlyLimit,
      remaining: monthlyLimit - monthlyUsage - 1,
    };
  }

  /**
   * Track video transcript usage — 100/month for Basic, 0 for Free
   */
  async trackVideoTranscriptUsage(userId: string): Promise<UsageTrackingResult> {
    const data = await this.getUserSubscriptionWithLimits(userId);
    const limits = data?.limits || SUBSCRIPTION_PLANS[PlanTier.FREE].featureLimits;
    const monthlyLimit = limits.videoTranscriptsPerMonth;

    if (monthlyLimit === 0) {
      return { success: false, newUsage: 0, limit: 0, remaining: 0 };
    }

    await this.ensureUserSubscriptionExists(userId);
    await this.ensureUsageResetDate(userId);

    const fresh = await this.userSubscriptionModel.findOne({
      userId: new Types.ObjectId(userId), isCurrent: true,
    });

    const monthlyUsage = fresh?.videoTranscriptsUsedThisMonth || 0;
    if (monthlyUsage >= monthlyLimit) {
      return { success: false, newUsage: monthlyUsage, limit: monthlyLimit, remaining: 0 };
    }

    await this.userSubscriptionModel.updateOne(
      { userId: new Types.ObjectId(userId), isCurrent: true },
      { $inc: { videoTranscriptsUsedThisMonth: 1 } },
    );

    return {
      success: true, newUsage: monthlyUsage + 1, limit: monthlyLimit,
      remaining: monthlyLimit - monthlyUsage - 1,
    };
  }

  // ─── Usage stats ───────────────────────────────────────────

  async getUsageStats(userId: string) {
    const data = await this.getUserSubscriptionWithLimits(userId);
    const limits = data?.limits || SUBSCRIPTION_PLANS[PlanTier.FREE].featureLimits;
    const sub = data?.subscription;

    return {
      scriptAnalyzer: {
        used: sub?.scriptsAnalyzedThisMonth || 0,
        limit: limits.scriptAnalyzerPerMonth,
        dailyUsed: sub?.dailyScriptAnalyzerUsed || 0,
        dailyLimit: limits.scriptAnalyzerPerDay,
      },
      scriptRewriter: {
        used: sub?.rewritesUsedThisMonth || 0,
        limit: limits.scriptRewriterPerMonth,
        dailyUsed: sub?.dailyRewritesUsed || 0,
        dailyLimit: limits.scriptRewriterPerDay,
      },
      competitorFinder: {
        used: sub?.competitorFindsUsedThisMonth || 0,
        limit: limits.competitorFinderPerMonth,
        dailyUsed: sub?.dailyCompetitorFindsUsed || 0,
        dailyLimit: limits.competitorFinderPerDay,
      },
      channelTranscripts: {
        used: sub?.channelTranscriptsUsedThisMonth || 0,
        limit: limits.channelTranscriptsPerMonth,
      },
      videoTranscripts: {
        used: sub?.videoTranscriptsUsedThisMonth || 0,
        limit: limits.videoTranscriptsPerMonth,
      },
      resetDate: sub?.usageResetDate || this.getNextMonthStart(),
      lastDailyReset: sub?.lastDailyResetDate || null,
    };
  }

  /**
   * Reset all monthly usage counters
   */
  async resetMonthlyUsage(userId: string): Promise<void> {
    await this.userSubscriptionModel.updateOne(
      { userId: new Types.ObjectId(userId), isCurrent: true },
      {
        $set: {
          scriptsAnalyzedThisMonth: 0,
          rewritesUsedThisMonth: 0,
          competitorFindsUsedThisMonth: 0,
          channelTranscriptsUsedThisMonth: 0,
          videoTranscriptsUsedThisMonth: 0,
          dailyScriptAnalyzerUsed: 0,
          dailyRewritesUsed: 0,
          dailyCompetitorFindsUsed: 0,
          usageResetDate: this.getNextMonthStart(),
        },
      },
    );
  }

  // ─── Private helpers ───────────────────────────────────────

  private async ensureUserSubscriptionExists(
    userId: string,
  ): Promise<UserSubscriptionDocument> {
    const userObjectId = new Types.ObjectId(userId);

    let subscription = await this.userSubscriptionModel.findOne({
      userId: userObjectId,
      isCurrent: true,
    });

    if (!subscription) {
      const freePlan = await this.subscriptionModel.findOne({
        tier: PlanTier.FREE,
      });

      subscription = await this.userSubscriptionModel.create({
        userId: userObjectId,
        subscriptionId: freePlan?._id,
        currentTier: PlanTier.FREE,
        status: 'active',
        isCurrent: true,
        scriptsAnalyzedThisMonth: 0,
        rewritesUsedThisMonth: 0,
        competitorFindsUsedThisMonth: 0,
        channelTranscriptsUsedThisMonth: 0,
        videoTranscriptsUsedThisMonth: 0,
        dailyScriptAnalyzerUsed: 0,
        dailyRewritesUsed: 0,
        dailyCompetitorFindsUsed: 0,
        usageResetDate: this.getNextMonthStart(),
        lastDailyResetDate: new Date(),
      });
    }

    return subscription;
  }

  private async ensureUsageResetDate(userId: string): Promise<void> {
    const subscription = await this.userSubscriptionModel.findOne({
      userId: new Types.ObjectId(userId),
      isCurrent: true,
    });

    if (!subscription) return;

    const now = new Date();
    const resetDate = subscription.usageResetDate;

    if (!resetDate || now >= resetDate) {
      await this.resetMonthlyUsage(userId);
    }
  }

  /**
   * Reset daily counters if the date has changed since last reset
   */
  private async ensureDailyReset(userId: string): Promise<void> {
    const subscription = await this.userSubscriptionModel.findOne({
      userId: new Types.ObjectId(userId),
      isCurrent: true,
    });

    if (!subscription) return;

    const now = new Date();
    const lastReset = subscription.lastDailyResetDate;

    if (!lastReset || now.toDateString() !== lastReset.toDateString()) {
      await this.userSubscriptionModel.updateOne(
        { userId: new Types.ObjectId(userId), isCurrent: true },
        {
          $set: {
            dailyScriptAnalyzerUsed: 0,
            dailyRewritesUsed: 0,
            dailyCompetitorFindsUsed: 0,
            lastDailyResetDate: now,
          },
        },
      );
    }
  }

  private getNextMonthStart(): Date {
    const now = new Date();
    return new Date(now.getFullYear(), now.getMonth() + 1, 1);
  }

  private formatFeatureName(feature: keyof FeatureLimits): string {
    const names: Record<keyof FeatureLimits, string> = {
      viralContentDiscovery: 'Viral Content Discovery',
      scriptAnalyzerPerMonth: 'Script Analyzer',
      scriptAnalyzerPerDay: 'Script Analyzer',
      scriptRewriterPerMonth: 'Script Rewriter',
      scriptRewriterPerDay: 'Script Rewriter',
      competitorFinderPerMonth: 'Competitor Finder',
      competitorFinderPerDay: 'Competitor Finder',
      manualPosting: 'Manual Posting',
      channelTranscriptsPerMonth: 'Channel Transcripts',
      videoTranscriptsPerMonth: 'Video Transcripts',
    };

    return names[feature] || feature;
  }
}
