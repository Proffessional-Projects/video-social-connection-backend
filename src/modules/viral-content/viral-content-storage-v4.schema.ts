import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document, Schema as MongooseSchema, Types } from 'mongoose';

export enum SocialPlatformV4 {
  YOUTUBE = 'youtube',
  INSTAGRAM = 'instagram',
  TIKTOK = 'tiktok',
}

export enum ContentTypeV4 {
  VIDEO = 'video',
  SHORT = 'short',
  REEL = 'reel',
  PHOTO = 'photo',
  SLIDESHOW = 'slideshow',
}

@Schema({ timestamps: true, collection: 'viralcontentstoragesv4' })
export class ViralContentStorageV4 {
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
    enum: Object.values(SocialPlatformV4),
    required: true,
    index: true,
  })
  platform: SocialPlatformV4;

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
  url: string;

  @Prop({
    type: String,
    enum: Object.values(ContentTypeV4),
    default: ContentTypeV4.VIDEO,
    index: true,
  })
  contentType: ContentTypeV4;

  @Prop({ type: Number })
  width: number;

  @Prop({ type: Number })
  height: number;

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
  duration: number;

  @Prop({ type: Date, index: -1 })
  publishedAt: Date;

  @Prop({ type: String })
  location: string;

  @Prop({ type: String, index: true })
  region: string;

  @Prop({ type: String, required: true, index: true })
  category: string;

  @Prop({ type: String })
  language: string;

  @Prop({ type: String, default: 'none' })
  textSearchLanguage: string;

  @Prop({ type: String })
  musicArtist: string;

  @Prop({ type: String })
  musicTitle: string;

  @Prop({ type: String })
  musicId: string;

  @Prop({ type: Boolean, default: false })
  isSponsored: boolean;

  @Prop({ type: Boolean, default: false })
  isAd: boolean;

  @Prop({ type: String })
  searchText: string;

  @Prop({ type: MongooseSchema.Types.Mixed })
  platformSpecificData: Record<string, any>;

  @Prop({ type: Date, default: Date.now })
  fetchedAt: Date;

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

  @Prop({ type: Number })
  relevanceScore: number;

  @Prop({ type: Number, index: -1 })
  combinedScore: number;

  @Prop({ type: Boolean, default: false, index: true })
  isLikelySpam: boolean;

  @Prop({ type: [String], default: [] })
  spamIndicators: string[];

  @Prop({ type: Number })
  hashtagCount: number;

  @Prop({ type: Number })
  nicheMatchRatio: number;

  @Prop({ type: Number })
  hashtagDiversityScore: number;
}

export const ViralContentStorageV4Schema = SchemaFactory.createForClass(
  ViralContentStorageV4,
);

export type ViralContentStorageV4Document = ViralContentStorageV4 & Document;

ViralContentStorageV4Schema.index(
  { title: 'text', searchText: 'text' },
  { default_language: 'none', language_override: 'textSearchLanguage' },
);

ViralContentStorageV4Schema.index({ niches: 1, fetchedAt: -1 });
ViralContentStorageV4Schema.index({ platform: 1, views: -1 });
ViralContentStorageV4Schema.index({ niches: 1, platform: 1, views: -1 });
ViralContentStorageV4Schema.index({ platform: 1, category: 1, publishedAt: -1 });
ViralContentStorageV4Schema.index({ platform: 1, region: 1, views: -1 });
ViralContentStorageV4Schema.index({ category: 1, publishedAt: -1 });
ViralContentStorageV4Schema.index({ region: 1, views: -1 });
ViralContentStorageV4Schema.index({ publishedAt: -1 });
ViralContentStorageV4Schema.index({ viralityScore: -1, publishedAt: -1 });
ViralContentStorageV4Schema.index({ isViral: 1, platform: 1, viralityScore: -1 });
ViralContentStorageV4Schema.index({ viralityTier: 1, niches: 1, viralityScore: -1 });
ViralContentStorageV4Schema.index({ platform: 1, viralityTier: 1, publishedAt: -1 });
ViralContentStorageV4Schema.index({ combinedScore: -1 });
ViralContentStorageV4Schema.index({ isLikelySpam: 1, combinedScore: -1 });
ViralContentStorageV4Schema.index({ publishedAt: -1, combinedScore: -1 });
ViralContentStorageV4Schema.index({
  niches: 1,
  isLikelySpam: 1,
  publishedAt: -1,
  combinedScore: -1,
});
ViralContentStorageV4Schema.index({
  niches: 1,
  platform: 1,
  isLikelySpam: 1,
  publishedAt: -1,
  combinedScore: -1,
});

// TTL index - auto-delete content not refreshed in 30 days
// Using fetchedAt (not publishedAt) so old YouTube videos aren't deleted immediately
ViralContentStorageV4Schema.index(
  { fetchedAt: 1 },
  { expireAfterSeconds: 2592000 },
);
