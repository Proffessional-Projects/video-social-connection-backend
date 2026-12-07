import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document, Schema as MongooseSchema, Types } from 'mongoose';
import { SocialPlatform } from '../viral-content-storage-v2.schema';

export interface CachedVideoItem {
  videoId: string;
  platform: SocialPlatform | string;
  title: string;
  description?: string;
  thumbnail?: string;
  videoUrl: string;
  url?: string;
  contentType?: string;
  duration?: number;
  views: number;
  likes: number;
  comments: number;
  shares?: number;
  publishedAt?: Date;
  authorName?: string;
  authorUsername?: string;
  authorUrl?: string;
  authorAvatar?: string;
  authorFollowersCount?: number;
  hashtags: string[];
  viralityScore?: number;
  engagementRate?: number;
  viralityTier?: string;
  niches?: string[];
  isLikelySpam?: boolean;
}

@Schema({ timestamps: true, collection: 'customviralsearchcache' })
export class CustomViralSearchCache {
  @Prop({
    type: MongooseSchema.Types.ObjectId,
    default: () => new Types.ObjectId(),
    unique: true,
  })
  _id: Types.ObjectId;

  @Prop({ required: true, index: true })
  searchQuery: string; // normalized: lowercase, trimmed (e.g., "family guy")

  @Prop({ required: true, index: true, unique: true })
  searchHash: string; // MD5 hash of normalized query + platforms for fast lookup

  @Prop({ type: [String], enum: Object.values(SocialPlatform), index: true })
  platforms: SocialPlatform[]; // which platforms were searched

  @Prop({ type: [Object], default: [] })
  results: CachedVideoItem[]; // cached video results

  @Prop({ required: true })
  fetchedAt: Date; // when this search was executed

  @Prop({ required: true, index: true })
  expiresAt: Date; // TTL index - auto-delete after expiry

  @Prop({ default: 0 })
  hitCount: number; // how many times this cache was accessed (for analytics)

  @Prop({ type: Object })
  metadata: {
    totalResults: number;
    tiktokCount: number;
    instagramCount: number;
    youtubeCount: number;
    fetchDurationMs: number;
    enhancedTerms?: string[];
  };
}

export const CustomViralSearchCacheSchema = SchemaFactory.createForClass(
  CustomViralSearchCache,
);

export type CustomViralSearchCacheDocument = CustomViralSearchCache & Document;

// TTL index - automatically delete documents after expiresAt
CustomViralSearchCacheSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

// Index for fast cache lookup
CustomViralSearchCacheSchema.index({ searchHash: 1, expiresAt: 1 });

// Index for analytics queries
CustomViralSearchCacheSchema.index({ hitCount: -1, fetchedAt: -1 });
