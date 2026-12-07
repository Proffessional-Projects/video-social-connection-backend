import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document, Schema as MongooseSchema, Types } from 'mongoose';

export interface SearchLogEntry {
  query: string;
  timestamp: Date;
  platforms: string[];
  resultCount: number;
}

@Schema({ timestamps: true, collection: 'customsearchratelimits' })
export class CustomSearchRateLimit {
  @Prop({
    type: MongooseSchema.Types.ObjectId,
    default: () => new Types.ObjectId(),
    unique: true,
  })
  _id: Types.ObjectId;

  @Prop({ type: MongooseSchema.Types.ObjectId, required: true, index: true })
  userId: Types.ObjectId;

  @Prop({ required: true, index: true })
  date: string; // YYYY-MM-DD format for daily tracking

  @Prop({ default: 0 })
  searchCount: number; // searches made today

  @Prop({ type: [Object], default: [] })
  searches: SearchLogEntry[]; // detailed log of searches
}

export const CustomSearchRateLimitSchema = SchemaFactory.createForClass(
  CustomSearchRateLimit,
);

export type CustomSearchRateLimitDocument = CustomSearchRateLimit & Document;

// Compound index for fast lookup
CustomSearchRateLimitSchema.index({ userId: 1, date: 1 }, { unique: true });

// TTL index - automatically delete old rate limit records after 7 days
CustomSearchRateLimitSchema.index(
  { createdAt: 1 },
  { expireAfterSeconds: 7 * 24 * 60 * 60 },
);
