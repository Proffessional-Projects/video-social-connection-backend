import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document, Schema as MongooseSchema, Types } from 'mongoose';

export interface CachedCompetitor {
  channelId: string;
  channelName: string;
  channelUrl?: string;
  channelThumbnail?: string;
  subscribers: number;
  subscriberScore: number;
  relevanceScore: number;
  totalScore: number;
  similarityPercentage: number;
  commonTopics: string[];
  sampleVideo?: {
    title: string;
    views: number;
    likes: number;
    videoUrl: string;
  };
}

@Schema({ timestamps: true, collection: 'competitorcache' })
export class CompetitorCache {
  @Prop({
    type: MongooseSchema.Types.ObjectId,
    default: () => new Types.ObjectId(),
    unique: true,
  })
  _id: Types.ObjectId;

  @Prop({ required: true, index: true })
  channelId: string; // Target channel ID being analyzed

  @Prop({ required: true })
  channelUrl: string; // Original URL used for search

  @Prop({ required: true, index: true, unique: true })
  cacheKey: string; // Hash of channelId for fast lookup

  @Prop({ type: Object, required: true })
  targetChannel: {
    channelId: string;
    channelName: string;
    channelUrl: string;
    subscribers: number;
    channelThumbnail?: string;
    videoCount: number;
    detectedNiches: string[];
  };

  @Prop({ type: [String], default: [] })
  extractedKeywords: string[];

  @Prop({ type: [Object], default: [] })
  competitors: CachedCompetitor[];

  @Prop({ type: [String], default: [] })
  insights: string[];

  @Prop({ required: true })
  fetchedAt: Date;

  @Prop({ required: true, index: true })
  expiresAt: Date; // TTL index - auto-delete after expiry

  @Prop({ default: 0 })
  hitCount: number; // how many times this cache was accessed

  @Prop({ type: Object })
  metadata: {
    competitorCount: number;
    fetchDurationMs: number;
  };
}

export const CompetitorCacheSchema = SchemaFactory.createForClass(CompetitorCache);

export type CompetitorCacheDocument = CompetitorCache & Document;

// TTL index - automatically delete documents after expiresAt
CompetitorCacheSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

// Index for fast cache lookup
CompetitorCacheSchema.index({ cacheKey: 1, expiresAt: 1 });

// Index for channel lookup
CompetitorCacheSchema.index({ channelId: 1, expiresAt: 1 });
