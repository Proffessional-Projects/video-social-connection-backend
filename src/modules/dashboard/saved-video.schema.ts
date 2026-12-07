import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document, Types } from 'mongoose';

@Schema({ timestamps: true })
export class SavedVideo {
  @Prop({ type: Types.ObjectId, ref: 'User', required: true })
  userId: Types.ObjectId;

  @Prop({ type: String, required: true })
  videoId: string;

  @Prop({ type: String, required: true })
  platform: string; // tiktok, instagram, youtube

  @Prop({ type: [String], default: [] })
  niches: string[];

  @Prop({ type: String, required: true })
  title: string;

  @Prop({ type: String })
  description: string;

  @Prop({ type: String })
  thumbnail: string;

  @Prop({ type: String })
  videoUrl: string;

  @Prop({ type: String })
  url: string;

  @Prop({ type: String })
  contentType: string;

  @Prop({ type: Number })
  width: number;

  @Prop({ type: Number })
  height: number;

  @Prop({ type: Number, default: 0 })
  views: number;

  @Prop({ type: Number, default: 0 })
  likes: number;

  @Prop({ type: Number, default: 0 })
  shares: number;

  @Prop({ type: Number, default: 0 })
  comments: number;

  @Prop({ type: [String], default: [] })
  hashtags: string[];

  @Prop({ type: [String], default: [] })
  mentions: string[];

  @Prop({ type: String })
  authorName: string;

  @Prop({ type: String })
  authorUsername: string;

  @Prop({ type: String })
  authorUrl: string;

  @Prop({ type: String })
  authorAvatar: string;

  @Prop({ type: String })
  authorId: string;

  @Prop({ type: Boolean, default: false })
  authorVerified: boolean;

  @Prop({ type: Number })
  authorFollowersCount: number;

  @Prop({ type: Number })
  duration: number; // in seconds

  @Prop({ type: Date })
  publishedAt: Date;

  @Prop({ type: String })
  category: string;

  @Prop({ type: String })
  location: string;

  @Prop({ type: String })
  region: string;

  @Prop({ type: String })
  language: string;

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

  @Prop({ type: Object })
  platformSpecificData: Record<string, any>;

  @Prop({ type: Number })
  engagementRate: number;

  @Prop({ type: Number })
  viewVelocity: number;

  @Prop({ type: Number })
  viralityMultiplier: number;

  @Prop({ type: Number })
  viralityScore: number;

  @Prop({ type: String })
  viralityTier: string;

  @Prop({ type: Date })
  metricsCalculatedAt: Date;

  @Prop({ type: Number })
  relevanceScore: number;

  @Prop({ type: Number })
  combinedScore: number;

  @Prop({ type: Boolean, default: false })
  isViral: boolean;

  @Prop({ type: Boolean, default: false })
  isLikelySpam: boolean;

  @Prop({ type: [String], default: [] })
  spamIndicators: string[];

  @Prop({ type: Number })
  hashtagCount: number;

  @Prop({ type: Number })
  nicheMatchRatio: number;

  @Prop({ type: Number })
  hashtagDiversityScore: number;

  @Prop({ type: Date })
  fetchedAt: Date;
}

export const SavedVideoSchema = SchemaFactory.createForClass(SavedVideo);

export type SavedVideoDocument = SavedVideo & Document;

// Index for faster queries
SavedVideoSchema.index({ userId: 1, createdAt: -1 });
SavedVideoSchema.index({ userId: 1, videoId: 1 }, { unique: true });

