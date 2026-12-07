import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document, Types } from 'mongoose';

@Schema({ timestamps: true })
export class ChannelAnalysis {
  @Prop({ type: Types.ObjectId, ref: 'User', required: true })
  userId: Types.ObjectId;

  @Prop({ type: String, required: true })
  channelId: string;

  @Prop({ type: String, required: true })
  searchUrl: string;

  @Prop({ type: String, required: true })
  channelName: string;

  @Prop({ type: String })
  channelUrl: string;

  @Prop({ type: Number, required: true })
  subscribers: number;

  @Prop({ type: Number, default: 0 })
  totalRecentShorts: number;

  @Prop({ type: Number, default: 0 })
  totalVideos: number;

  @Prop({ type: Number, default: 0 })
  avgViews: number;

  @Prop({ type: String })
  uploadFrequency: string;

  @Prop({ type: Number, default: 0 })
  totalViews: number;

  @Prop({ type: Boolean, default: false })
  isGrowing: boolean;

  @Prop({ type: Array, default: [] })
  performanceTrend: { week: string; avgViews: number }[];

  @Prop({ type: Array, default: [] })
  outlierVideos: {
    title: string;
    views: number;
    likes: number;
    date: Date;
    isOutlier: boolean;
    videoId: string;
  }[];

  @Prop({ type: Array, default: [] })
  recentShorts: {
    title: string;
    views: number;
    likes: number;
    date: Date;
    videoId: string;
    thumbnail: string;
  }[];
}

export const ChannelAnalysisSchema =
  SchemaFactory.createForClass(ChannelAnalysis);

export type ChannelAnalysisDocument = ChannelAnalysis & Document;

// Index for faster queries
ChannelAnalysisSchema.index({ userId: 1, channelId: 1 });
ChannelAnalysisSchema.index({ userId: 1, createdAt: -1 });
