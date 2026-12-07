/**
 * Background Jobs Module Socket.IO Event Constants
 *
 * This file contains all Socket.IO event names used in the background jobs module.
 * These constants ensure consistency between client and server event names.
 *
 * Usage:
 * - Server → Client: Events that server emits to clients for job updates
 */
export enum JOB_EVENTS {
  // Server → Client Events
  JOB_UPDATE = 'job:update',
  JOB_COMPLETE = 'job:complete',
  JOB_FAILED = 'job:failed',

  // Client → Server Events
  SUBSCRIBE = 'subscribe',

  // Connection Events
  ERROR = 'error',
  CONNECTED = 'connected',
}

/**
 * Progress milestones for semantic search jobs
 */
export const SEMANTIC_SEARCH_PROGRESS = {
  AI_ENHANCEMENT: { progress: 10, message: 'Enhancing search query with AI...' },
  FETCHING_TIKTOK: { progress: 40, message: 'Fetching TikTok content...' },
  FETCHING_INSTAGRAM: { progress: 60, message: 'Fetching Instagram content...' },
  FETCHING_YOUTUBE: { progress: 80, message: 'Fetching YouTube content...' },
  CALCULATING_SCORES: { progress: 90, message: 'Calculating virality scores...' },
  COMPLETE: { progress: 100, message: 'Search complete' },
} as const;

/**
 * Progress milestones for competitor finder jobs
 */
export const COMPETITOR_FINDER_PROGRESS = {
  SCRAPING_CHANNEL: { progress: 30, message: 'Analyzing target channel...' },
  ANALYZING_KEYWORDS: { progress: 40, message: 'Extracting niches and keywords...' },
  SEARCHING_COMPETITORS: { progress: 80, message: 'Searching for similar channels...' },
  RANKING_RESULTS: { progress: 90, message: 'Ranking competitors...' },
  COMPLETE: { progress: 100, message: 'Competitor analysis complete' },
} as const;

/**
 * Progress milestones for channel analyzer jobs
 */
export const CHANNEL_ANALYZER_PROGRESS = {
  EXTRACTING_CHANNEL_ID: { progress: 10, message: 'Extracting channel information...' },
  FETCHING_CHANNEL_INFO: { progress: 25, message: 'Fetching channel details...' },
  FETCHING_SHORTS: { progress: 40, message: 'Retrieving channel shorts...' },
  FILTERING_BY_DATE: { progress: 55, message: 'Filtering videos by date range...' },
  CALCULATING_METRICS: { progress: 70, message: 'Calculating performance metrics...' },
  FINDING_OUTLIERS: { progress: 85, message: 'Identifying outlier videos...' },
  SAVING_ANALYSIS: { progress: 95, message: 'Saving analysis results...' },
  COMPLETE: { progress: 100, message: 'Channel analysis complete' },
} as const;
