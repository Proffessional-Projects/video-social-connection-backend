export interface ViralityWeights {
  engagementRate: number; // Weight for engagement
  viewVelocity: number; // Weight for view speed
  viralityMultiplier: number; // Weight for audience outperformance
  recency: number; // Weight for freshness
}

// Default weights (can be adjusted per platform)
export const DEFAULT_WEIGHTS: ViralityWeights = {
  engagementRate: 0.3,
  viewVelocity: 0.3,
  viralityMultiplier: 0.25,
  recency: 0.15,
};

// Platform-specific weights
export const PLATFORM_WEIGHTS: Record<string, ViralityWeights> = {
  tiktok: {
    engagementRate: 0.25,
    viewVelocity: 0.35, // TikTok favors rapid growth
    viralityMultiplier: 0.25,
    recency: 0.15,
  },
  instagram: {
    engagementRate: 0.35, // Instagram values engagement
    viewVelocity: 0.25,
    viralityMultiplier: 0.25,
    recency: 0.15,
  },
  youtube: {
    engagementRate: 0.25,
    viewVelocity: 0.25,
    viralityMultiplier: 0.3, // YouTube values reaching new audiences
    recency: 0.2,
  },
};

export const VIRALITY_CONFIG = {
  thresholds: {
    // Minimum thresholds to be considered "viral"
    minEngagementRate: 0.03, // 3%
    minViewVelocity: 5000, // 5K views/hour
    minViralityMultiplier: 5, // 5x follower count
    maxAgeHours: 168, // 7 days

    // Tier thresholds
    tiers: {
      mega_viral: { score: 0.8, multiplier: 50 },
      viral: { score: 0.6, velocity: 20000, engagement: 0.05 },
      trending: { score: 0.4, velocity: 5000 },
      growing: { score: 0.2 },
    },
  },

  // Platform-specific adjustments
  platformMultipliers: {
    tiktok: {
      velocityBoost: 1.2, // TikTok videos spread faster
      engagementNorm: 0.06, // Higher baseline engagement
    },
    instagram: {
      velocityBoost: 1.0,
      engagementNorm: 0.03,
    },
    youtube: {
      velocityBoost: 0.8, // YouTube has slower spread
      engagementNorm: 0.04,
    },
  },

  // Content type adjustments
  contentTypeMultipliers: {
    short: 1.2, // Shorts/Reels spread faster
    reel: 1.2,
    video: 1.0,
    slideshow: 0.9,
  },

  // Normalization constants
  normalization: {
    maxEngagementRate: 0.2, // 20% engagement rate = 1.0 normalized
    maxViewVelocity: 100000, // 100K views/hour = 1.0 normalized
    maxViralityMultiplier: 100, // 100x follower count = 1.0 normalized
    maxAgeHours: 168, // 7 days for recency decay
  },
};

// Spam detection phrases
export const SPAM_PHRASES = [
  'link in bio',
  'dm for',
  'dm me',
  'check bio',
  'free course',
  'make money',
  'dropshipping',
  'crypto',
  'nft',
  'forex',
  'trading signals',
  'follow for follow',
  'f4f',
  'l4l',
  'click link',
  'swipe up',
];

// Hashtag spam thresholds
export const HASHTAG_THRESHOLDS = {
  excessive: 15, // More than 15 hashtags is suspicious
  multiNiche: 4, // Using hashtags from 4+ different niches is spam
  lowNicheMatch: 0.2, // Less than 20% of hashtags matching the niche
  highDiversity: 0.5, // Hashtags covering more than 50% of all niches
};

// Minimum thresholds for storing content (filters out low-engagement content)
export const MINIMUM_STORAGE_THRESHOLDS = {
  tiktok: {
    minViews: 5000,
    minLikes: 200,
    minViralityScore: 0.1,
    requireViews: true, // Views are reliable on TikTok
  },
  instagram: {
    minViews: 1000, // Lower threshold - Instagram view counts are unreliable
    minLikes: 500, // Rely more on likes for Instagram
    minViralityScore: 0.05,
    requireViews: false, // Views often return 0 on Instagram, don't require them
  },
  youtube: {
    minViews: 5000,
    minLikes: 100,
    minViralityScore: 0.1,
    requireViews: true, // Views are reliable on YouTube
  },
  // Default fallback for any other platform
  default: {
    minViews: 5000,
    minLikes: 200,
    minViralityScore: 0.1,
    requireViews: true,
  },
};
