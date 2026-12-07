import { Injectable, Logger } from '@nestjs/common';
import {
  getNicheKeywords,
  getAllNiches,
} from '../../config/niche-keywords.config';
import { SPAM_PHRASES, HASHTAG_THRESHOLDS } from '../../config/virality.config';

export interface HashtagAnalysis {
  totalHashtags: number;
  nicheMatchCount: number;
  nicheMatchRatio: number;
  hashtagDiversityScore: number;
  spamIndicators: string[];
}

export interface ContentRelevance {
  titleRelevance: number; // 0-1: Does title match niche?
  descriptionRelevance: number; // 0-1: Does description match niche?
  hashtagRelevance: number; // 0-1: From hashtag analysis
  overallRelevance: number; // 0-1: Weighted average
  isLikelySpam: boolean;
  spamIndicators: string[];
}

export interface FinalScore {
  viralityScore: number; // 0-1: How viral is it?
  relevanceScore: number; // 0-1: How relevant to niche?
  combinedScore: number; // 0-1: Final ranking score
  isLikelySpam: boolean;
  penalties: string[];
}

export interface VideoContent {
  title?: string;
  description?: string;
  hashtags?: string[];
  views?: number;
  likes?: number;
  comments?: number;
}

@Injectable()
export class RelevanceAnalyzerService {
  private readonly logger = new Logger(RelevanceAnalyzerService.name);
  private readonly allNiches = getAllNiches();

  /**
   * Analyze hashtags for spam and relevance
   */
  analyzeHashtags(
    videoHashtags: string[],
    targetNiche: string,
  ): HashtagAnalysis {
    const totalHashtags = videoHashtags.length;

    // Count hashtags that match target niche
    const nicheKeywords = getNicheKeywords(targetNiche);
    const nicheMatchCount = videoHashtags.filter((tag) =>
      nicheKeywords.some((keyword) =>
        tag.toLowerCase().includes(keyword.toLowerCase()),
      ),
    ).length;

    const nicheMatchRatio =
      totalHashtags > 0 ? nicheMatchCount / totalHashtags : 0;

    // Check how many OTHER niches the hashtags cover
    const otherNichesMatched = this.allNiches
      .filter((n) => n !== targetNiche)
      .filter((niche) => {
        const keywords = getNicheKeywords(niche);
        return videoHashtags.some((tag) =>
          keywords.some((kw) => tag.toLowerCase().includes(kw.toLowerCase())),
        );
      });

    const hashtagDiversityScore = otherNichesMatched.length / this.allNiches.length;

    // Identify spam indicators
    const spamIndicators: string[] = [];
    if (totalHashtags > HASHTAG_THRESHOLDS.excessive) {
      spamIndicators.push('excessive_hashtags');
    }
    if (nicheMatchRatio < HASHTAG_THRESHOLDS.lowNicheMatch && totalHashtags > 0) {
      spamIndicators.push('low_niche_match');
    }
    if (hashtagDiversityScore > HASHTAG_THRESHOLDS.highDiversity) {
      spamIndicators.push('multi_niche_spam');
    }
    if (otherNichesMatched.length >= HASHTAG_THRESHOLDS.multiNiche) {
      spamIndicators.push('hashtag_stuffing');
    }

    return {
      totalHashtags,
      nicheMatchCount,
      nicheMatchRatio,
      hashtagDiversityScore,
      spamIndicators,
    };
  }

  /**
   * Analyze content relevance to target niche
   */
  analyzeContentRelevance(
    video: VideoContent,
    targetNiche: string,
  ): ContentRelevance {
    const nicheKeywords = getNicheKeywords(targetNiche);

    // Title relevance (exact and partial matches)
    const titleLower = (video.title || '').toLowerCase();
    const titleMatches = nicheKeywords.filter((kw) =>
      titleLower.includes(kw.toLowerCase()),
    ).length;
    const titleRelevance = Math.min(titleMatches / 2, 1); // Cap at 1.0

    // Description relevance
    const descLower = (video.description || '').toLowerCase();
    const descMatches = nicheKeywords.filter((kw) =>
      descLower.includes(kw.toLowerCase()),
    ).length;
    const descriptionRelevance = Math.min(descMatches / 3, 1);

    // Hashtag analysis
    const hashtagAnalysis = this.analyzeHashtags(
      video.hashtags || [],
      targetNiche,
    );
    const hashtagRelevance = hashtagAnalysis.nicheMatchRatio;

    // Spam detection
    const contentText = `${video.title || ''} ${video.description || ''}`;
    const hasSpamPhrases = this.containsSpamPhrases(contentText);

    const spamSignals = [
      hashtagAnalysis.spamIndicators.length >= 2,
      hashtagAnalysis.totalHashtags > 20,
      titleRelevance === 0 && hashtagRelevance > 0.3, // Hashtags but title doesn't match
      hasSpamPhrases,
    ];

    const spamIndicators: string[] = [...hashtagAnalysis.spamIndicators];
    if (hasSpamPhrases) {
      spamIndicators.push('spam_phrases');
    }
    if (titleRelevance === 0 && hashtagRelevance > 0.3) {
      spamIndicators.push('hashtag_mismatch');
    }

    const isLikelySpam = spamSignals.filter(Boolean).length >= 2;

    // Check for engagement quality (high views but very low comments = bought views)
    if (video.views && video.comments !== undefined) {
      const commentRate = video.comments / video.views;
      if (video.views > 10000 && commentRate < 0.0001) {
        // Less than 0.01% comment rate
        spamIndicators.push('low_engagement_quality');
      }
    }

    // Weighted overall relevance
    const overallRelevance = isLikelySpam
      ? 0
      : titleRelevance * 0.4 +
        descriptionRelevance * 0.25 +
        hashtagRelevance * 0.35;

    return {
      titleRelevance,
      descriptionRelevance,
      hashtagRelevance,
      overallRelevance,
      isLikelySpam,
      spamIndicators,
    };
  }

  /**
   * Calculate final combined score (virality × relevance)
   */
  calculateFinalScore(
    viralityScore: number,
    video: VideoContent,
    targetNiche: string,
  ): FinalScore {
    // Calculate relevance
    const relevance = this.analyzeContentRelevance(video, targetNiche);

    // Apply penalties
    const penalties: string[] = [];
    let penaltyMultiplier = 1.0;

    if (relevance.isLikelySpam) {
      penalties.push('spam_detected');
      penaltyMultiplier *= 0.1; // 90% penalty
    }

    if (relevance.overallRelevance < 0.2) {
      penalties.push('low_relevance');
      penaltyMultiplier *= 0.3; // 70% penalty
    }

    if (relevance.titleRelevance === 0 && relevance.hashtagRelevance > 0.5) {
      penalties.push('hashtag_mismatch');
      penaltyMultiplier *= 0.5; // 50% penalty
    }

    // Combined score: Virality weighted by relevance
    const combinedScore =
      viralityScore * relevance.overallRelevance * penaltyMultiplier;

    return {
      viralityScore,
      relevanceScore: relevance.overallRelevance,
      combinedScore,
      isLikelySpam: relevance.isLikelySpam,
      penalties,
    };
  }

  /**
   * Check if text contains spam phrases
   */
  private containsSpamPhrases(text: string): boolean {
    const lower = text.toLowerCase();
    return SPAM_PHRASES.some((phrase) => lower.includes(phrase));
  }

  /**
   * Batch analyze relevance for multiple videos
   */
  batchAnalyzeRelevance(
    videos: VideoContent[],
    targetNiche: string,
  ): ContentRelevance[] {
    return videos.map((video) => this.analyzeContentRelevance(video, targetNiche));
  }
}
