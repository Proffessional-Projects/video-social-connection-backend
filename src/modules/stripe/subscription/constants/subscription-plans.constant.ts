import { FeatureLimits, PlanTier } from '../schemas/subscription.schema';

/**
 * ─── BASIC PLAN LIMITS (edit here) ───────────────────────────
 * Change these values to adjust limits. Set all to 1 during QA
 * to quickly test quota exhaustion.
 */
export const BASIC_PLAN_LIMITS = {
  monthlyPriceCents: 3000,          // $30
  scriptAnalyzerPerMonth: 60,
  scriptAnalyzerPerDay: 2,
  scriptRewriterPerMonth: 60,
  scriptRewriterPerDay: 2,
  competitorFinderPerMonth: 60,
  competitorFinderPerDay: 4,
  channelTranscriptsPerMonth: 50,
  videoTranscriptsPerMonth: 100,
};

export interface PlanDefinition {
  name: string;
  tier: PlanTier;
  description: string;
  monthlyPrice: number;
  yearlyPrice: number;
  currency: string;
  featureLimits: FeatureLimits;
  features: string[];
  disabledFeatures: string[];
  isMostPopular: boolean;
  sortOrder: number;
}

export const SUBSCRIPTION_PLANS: Record<PlanTier, PlanDefinition> = {
  [PlanTier.FREE]: {
    name: 'Free',
    tier: PlanTier.FREE,
    description: 'Viral content discovery only',
    monthlyPrice: 0,
    yearlyPrice: 0,
    currency: 'usd',
    featureLimits: {
      viralContentDiscovery: true,
      scriptAnalyzerPerMonth: 0,
      scriptAnalyzerPerDay: 0,
      scriptRewriterPerMonth: 0,
      scriptRewriterPerDay: 0,
      competitorFinderPerMonth: 0,
      competitorFinderPerDay: 0,
      manualPosting: false,
      channelTranscriptsPerMonth: 0,
      videoTranscriptsPerMonth: 0,
    },
    features: [
      'Basic viral content discovery',
    ],
    disabledFeatures: [
      'No script analyzer',
      'No script rewriter',
      'No competitor finder',
      'No manual posting',
      'No transcripts',
      'No advanced search',
      'No channel analytics',
    ],
    isMostPopular: false,
    sortOrder: 0,
  },

  [PlanTier.BASIC]: {
    name: 'Basic',
    tier: PlanTier.BASIC,
    description: 'Full access to all core features with monthly limits',
    monthlyPrice: BASIC_PLAN_LIMITS.monthlyPriceCents,
    yearlyPrice: 0,
    currency: 'usd',
    featureLimits: {
      viralContentDiscovery: true,
      scriptAnalyzerPerMonth: BASIC_PLAN_LIMITS.scriptAnalyzerPerMonth,
      scriptAnalyzerPerDay: BASIC_PLAN_LIMITS.scriptAnalyzerPerDay,
      scriptRewriterPerMonth: BASIC_PLAN_LIMITS.scriptRewriterPerMonth,
      scriptRewriterPerDay: BASIC_PLAN_LIMITS.scriptRewriterPerDay,
      competitorFinderPerMonth: BASIC_PLAN_LIMITS.competitorFinderPerMonth,
      competitorFinderPerDay: BASIC_PLAN_LIMITS.competitorFinderPerDay,
      manualPosting: true,
      channelTranscriptsPerMonth: BASIC_PLAN_LIMITS.channelTranscriptsPerMonth,
      videoTranscriptsPerMonth: BASIC_PLAN_LIMITS.videoTranscriptsPerMonth,
    },
    features: [
      'Viral content discovery',
      'Script analyzer (60/month, 2/day)',
      'Script rewriter (60/month, 2/day)',
      'Competitor finder (60/month, 2/day)',
      'Unlimited manual posting',
      'Channel transcripts (10/month)',
      'Video transcripts (100/month)',
    ],
    disabledFeatures: [
      'No advanced search',
      'No channel analytics /analyze',
    ],
    isMostPopular: true,
    sortOrder: 1,
  },
};

/**
 * Billing intervals
 */
export enum BillingInterval {
  MONTHLY = 'month',
  YEARLY = 'year',
}

/**
 * Support types by plan
 */
export const SUPPORT_TYPE: Record<PlanTier, string> = {
  [PlanTier.FREE]: 'community',
  [PlanTier.BASIC]: 'priority',
};
