import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document, Schema as MongooseSchema, Types } from 'mongoose';

export enum SocialPlatform {
  YOUTUBE = 'youtube',
  INSTAGRAM = 'instagram',
  TIKTOK = 'tiktok',
}

export enum ContentType {
  VIDEO = 'video',
  SHORT = 'short',
  REEL = 'reel',
  PHOTO = 'photo',
  SLIDESHOW = 'slideshow',
}

@Schema({ timestamps: true, collection: 'viralcontentstoragesv2' })
export class ViralContentStorageV2 {
  @Prop({
    type: MongooseSchema.Types.ObjectId,
    default: () => new Types.ObjectId(),
    unique: true,
  })
  _id: Types.ObjectId;

  @Prop({ type: String, required: true, unique: true })
  videoId: string;

  @Prop({
    type: String,
    enum: Object.values(SocialPlatform),
    required: true,
    index: true,
  })
  platform: SocialPlatform;

  @Prop({ type: [String], default: [], required: true })
  niches: string[];

  @Prop({ type: String, required: true })
  title: string;

  @Prop({ type: String })
  description: string;

  @Prop({ type: String })
  thumbnail: string;

  @Prop({ type: String, required: true })
  videoUrl: string;

  @Prop({ type: String })
  url: string; // Main content URL

  // Content type
  @Prop({
    type: String,
    enum: Object.values(ContentType),
    default: ContentType.VIDEO,
    index: true,
  })
  contentType: ContentType;

  // Dimensions
  @Prop({ type: Number })
  width: number;

  @Prop({ type: Number })
  height: number;

  // Engagement metrics
  @Prop({ type: Number, default: 0, index: -1 })
  views: number;

  @Prop({ type: Number, default: 0 })
  likes: number;

  @Prop({ type: Number, default: 0 })
  shares: number;

  @Prop({ type: Number, default: 0 })
  comments: number;

  @Prop({ type: [String], default: [], index: true })
  hashtags: string[];

  @Prop({ type: [String], default: [] })
  mentions: string[];

  @Prop({ type: String })
  authorName: string;

  @Prop({ type: String })
  authorUrl: string;

  @Prop({ type: String })
  authorAvatar: string;

  @Prop({ type: String })
  authorUsername: string;

  @Prop({ type: String })
  authorId: string;

  @Prop({ type: Boolean, default: false })
  authorVerified: boolean;

  @Prop({ type: Number })
  authorFollowersCount: number;

  @Prop({ type: Number })
  duration: number; // in seconds

  @Prop({ type: Date, index: -1 })
  publishedAt: Date;

  // Location/Region
  @Prop({ type: String })
  location: string;

  @Prop({ type: String, index: true })
  region: string; // Extracted region code (UK, US, RSA, etc.)

  // Content metadata
  @Prop({ type: String, required: true, index: true })
  category: string; // Category from input field

  @Prop({ type: String })
  language: string; // ISO language code (e.g., "en", "es")

  @Prop({ type: String, default: 'none' })
  textSearchLanguage: string; // MongoDB-supported language for text indexing (mapped from language field)

  // Music/Audio
  @Prop({ type: String })
  musicArtist: string;

  @Prop({ type: String })
  musicTitle: string;

  @Prop({ type: String })
  musicId: string;

  // Content flags
  @Prop({ type: Boolean, default: false })
  isSponsored: boolean;

  @Prop({ type: Boolean, default: false })
  isAd: boolean;

  // Search/Filter optimization
  @Prop({ type: String })
  searchText: string; // Combined searchable text

  // Additional metadata
  @Prop({ type: MongooseSchema.Types.Mixed })
  platformSpecificData: Record<string, any>;

  @Prop({ type: Date, default: Date.now })
  fetchedAt: Date;

  // Virality Metrics (computed)
  @Prop({ type: Number, index: -1 })
  engagementRate: number;

  @Prop({ type: Number, index: -1 })
  viewVelocity: number;

  @Prop({ type: Number })
  viralityMultiplier: number;

  @Prop({ type: Number, index: -1 })
  viralityScore: number;

  @Prop({ type: Boolean, default: false, index: true })
  isViral: boolean;

  @Prop({
    type: String,
    enum: ['mega_viral', 'viral', 'trending', 'growing', 'normal'],
    default: 'normal',
    index: true,
  })
  viralityTier: string;

  @Prop({ type: Date })
  metricsCalculatedAt: Date;

  // Relevance Metrics (for spam detection)
  @Prop({ type: Number })
  relevanceScore: number;

  @Prop({ type: Number, index: -1 })
  combinedScore: number; // viralityScore × relevanceScore

  @Prop({ type: Boolean, default: false, index: true })
  isLikelySpam: boolean;

  @Prop({ type: [String], default: [] })
  spamIndicators: string[];

  // Hashtag Analysis
  @Prop({ type: Number })
  hashtagCount: number;

  @Prop({ type: Number })
  nicheMatchRatio: number;

  @Prop({ type: Number })
  hashtagDiversityScore: number;
}

export const ViralContentStorageV2Schema = SchemaFactory.createForClass(
  ViralContentStorageV2,
);

export type ViralContentStorageV2Document = ViralContentStorageV2 & Document;

// Text index with language override to prevent unsupported language errors (e.g., Korean "ko")
// Using "none" disables language-specific stemming but allows all content to be indexed
ViralContentStorageV2Schema.index(
  { title: 'text', searchText: 'text' },
  { default_language: 'none', language_override: 'textSearchLanguage' },
);

// Indexes for faster queries
ViralContentStorageV2Schema.index({ niches: 1, fetchedAt: -1 });
ViralContentStorageV2Schema.index({ platform: 1, views: -1 });
ViralContentStorageV2Schema.index({ niches: 1, platform: 1, views: -1 });

// New indexes for enhanced filtering
ViralContentStorageV2Schema.index({
  platform: 1,
  category: 1,
  publishedAt: -1,
});
ViralContentStorageV2Schema.index({ platform: 1, region: 1, views: -1 });
ViralContentStorageV2Schema.index({ category: 1, publishedAt: -1 });
ViralContentStorageV2Schema.index({ region: 1, views: -1 });
ViralContentStorageV2Schema.index({ publishedAt: -1 });

// Indexes for virality queries
ViralContentStorageV2Schema.index({ viralityScore: -1, publishedAt: -1 });
ViralContentStorageV2Schema.index({
  isViral: 1,
  platform: 1,
  viralityScore: -1,
});
ViralContentStorageV2Schema.index({
  viralityTier: 1,
  niches: 1,
  viralityScore: -1,
});
ViralContentStorageV2Schema.index({
  platform: 1,
  viralityTier: 1,
  publishedAt: -1,
});
ViralContentStorageV2Schema.index({ combinedScore: -1 });
ViralContentStorageV2Schema.index({ isLikelySpam: 1, combinedScore: -1 });

// Compound index for default sort (recency first, then relevancy)
ViralContentStorageV2Schema.index({ publishedAt: -1, combinedScore: -1 });

// Optimized compound index for by-niches endpoint (covers main query pattern)
// Supports: niches filter + optional platform + spam filter + default sort
ViralContentStorageV2Schema.index({
  niches: 1,
  isLikelySpam: 1,
  publishedAt: -1,
  combinedScore: -1,
});
ViralContentStorageV2Schema.index({
  niches: 1,
  platform: 1,
  isLikelySpam: 1,
  publishedAt: -1,
  combinedScore: -1,
});

// TTL index - auto-delete content older than 30 days based on publishedAt
ViralContentStorageV2Schema.index(
  { publishedAt: 1 },
  { expireAfterSeconds: 2592000 }, // 30 days = 30 * 24 * 60 * 60
);
