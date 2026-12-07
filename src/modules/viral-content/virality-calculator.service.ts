import { Injectable, Logger } from '@nestjs/common';
import {
  VIRALITY_CONFIG,
  DEFAULT_WEIGHTS,
  PLATFORM_WEIGHTS,
  ViralityWeights,
} from '../../config/virality.config';

export interface ViralityMetrics {
  engagementRate: number;
  viewVelocity: number;
  viralityMultiplier: number;
  recencyScore: number;
  viralityScore: number;
  isViral: boolean;
  viralityTier: 'mega_viral' | 'viral' | 'trending' | 'growing' | 'normal';
}

export interface VideoData {
  views: number;
  likes: number;
  comments: number;
  shares?: number;
  publishedAt: Date | string;
  authorFollowerCount?: number;
  platform?: string;
  contentType?: string;
}

@Injectable()
export class ViralityCalculatorService {
  private readonly logger = new Logger(ViralityCalculatorService.name);

  /**
   * Calculate virality score for a video
   */
  calculateViralityScore(
    video: VideoData,
    customWeights?: ViralityWeights,
  ): ViralityMetrics {
    const now = Date.now();
    const publishedAt = new Date(video.publishedAt).getTime();
    const ageHours = (now - publishedAt) / 3600000;

    // Get platform-specific weights or use custom/default
    const weights =
      customWeights ||
      (video.platform && PLATFORM_WEIGHTS[video.platform.toLowerCase()]) ||
      DEFAULT_WEIGHTS;

    // 1. Engagement Rate (normalized to 0-1, capped at 20%)
    const rawEngagementRate =
      (video.likes + video.comments + (video.shares || 0)) /
      Math.max(video.views, 1);
    const normalizedEngagement = Math.min(
      rawEngagementRate / VIRALITY_CONFIG.normalization.maxEngagementRate,
      1,
    );

    // 2. View Velocity (normalized, 100K/hour = 1.0)
    const rawViewVelocity = video.views / Math.max(ageHours, 1);
    const normalizedVelocity = Math.min(
      rawViewVelocity / VIRALITY_CONFIG.normalization.maxViewVelocity,
      1,
    );

    // 3. Virality Multiplier (normalized, 100x = 1.0)
    const rawMultiplier =
      video.authorFollowerCount && video.authorFollowerCount > 0
        ? video.views / video.authorFollowerCount
        : 0;
    const normalizedMultiplier = Math.min(
      rawMultiplier / VIRALITY_CONFIG.normalization.maxViralityMultiplier,
      1,
    );

    // 4. Recency Score (linear decay over 168 hours / 7 days)
    const maxAgeHours = VIRALITY_CONFIG.normalization.maxAgeHours;
    const recencyScore = Math.max(0, 1 - ageHours / maxAgeHours);

    // 5. Apply platform-specific multipliers
    let platformAdjustedVelocity = normalizedVelocity;
    if (video.platform) {
      const platformKey = video.platform.toLowerCase();
      const multipliers = VIRALITY_CONFIG.platformMultipliers[platformKey];
      if (multipliers) {
        platformAdjustedVelocity *= multipliers.velocityBoost;
      }
    }

    // 6. Apply content type multipliers
    let contentTypeAdjustment = 1.0;
    if (video.contentType) {
      const typeKey = video.contentType.toLowerCase();
      const multiplier = VIRALITY_CONFIG.contentTypeMultipliers[typeKey];
      if (multiplier) {
        contentTypeAdjustment = multiplier;
      }
    }

    // 7. Weighted Composite Score
    const viralityScore =
      (normalizedEngagement * weights.engagementRate +
        platformAdjustedVelocity * weights.viewVelocity +
        normalizedMultiplier * weights.viralityMultiplier +
        recencyScore * weights.recency) *
      contentTypeAdjustment;

    // 8. Determine Viral Status
    const isViral =
      rawEngagementRate >= VIRALITY_CONFIG.thresholds.minEngagementRate &&
      rawViewVelocity >= VIRALITY_CONFIG.thresholds.minViewVelocity &&
      ageHours <= VIRALITY_CONFIG.thresholds.maxAgeHours;

    // 9. Determine Tier
    const viralityTier = this.determineViralityTier(
      viralityScore,
      rawEngagementRate,
      rawViewVelocity,
      rawMultiplier,
    );

    return {
      engagementRate: rawEngagementRate,
      viewVelocity: rawViewVelocity,
      viralityMultiplier: rawMultiplier,
      recencyScore,
      viralityScore,
      isViral,
      viralityTier,
    };
  }

  /**
   * Determine virality tier based on score and metrics
   */
  private determineViralityTier(
    viralityScore: number,
    engagementRate: number,
    viewVelocity: number,
    viralityMultiplier: number,
  ): 'mega_viral' | 'viral' | 'trending' | 'growing' | 'normal' {
    const tiers = VIRALITY_CONFIG.thresholds.tiers;

    if (
      viralityScore >= tiers.mega_viral.score &&
      viralityMultiplier >= tiers.mega_viral.multiplier
    ) {
      return 'mega_viral';
    } else if (
      viralityScore >= tiers.viral.score ||
      (viewVelocity > tiers.viral.velocity &&
        engagementRate > tiers.viral.engagement)
    ) {
      return 'viral';
    } else if (
      viralityScore >= tiers.trending.score ||
      viewVelocity > tiers.trending.velocity
    ) {
      return 'trending';
    } else if (viralityScore >= tiers.growing.score) {
      return 'growing';
    } else {
      return 'normal';
    }
  }

  /**
   * Batch calculate virality scores for multiple videos
   */
  batchCalculateViralityScores(videos: VideoData[]): ViralityMetrics[] {
    return videos.map((video) => this.calculateViralityScore(video));
  }

  /**
   * Check if a video meets minimum viral thresholds
   */
  meetsViralThreshold(video: VideoData): boolean {
    const now = Date.now();
    const publishedAt = new Date(video.publishedAt).getTime();
    const ageHours = (now - publishedAt) / 3600000;

    const engagementRate =
      (video.likes + video.comments + (video.shares || 0)) /
      Math.max(video.views, 1);
    const viewVelocity = video.views / Math.max(ageHours, 1);
    const viralityMultiplier =
      video.authorFollowerCount && video.authorFollowerCount > 0
        ? video.views / video.authorFollowerCount
        : 0;

    return (
      engagementRate >= VIRALITY_CONFIG.thresholds.minEngagementRate &&
      viewVelocity >= VIRALITY_CONFIG.thresholds.minViewVelocity &&
      viralityMultiplier >= VIRALITY_CONFIG.thresholds.minViralityMultiplier &&
      ageHours <= VIRALITY_CONFIG.thresholds.maxAgeHours
    );
  }
}
