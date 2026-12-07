import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document, Schema as MongooseSchema, Types } from 'mongoose';

export enum RewriteSessionStatus {
  DRAFT = 'draft',
  AWAITING_STYLE_APPROVAL = 'awaiting_style_approval',
  AWAITING_FINAL_APPROVAL = 'awaiting_final_approval',
  COMPLETED = 'completed',
  CANCELLED = 'cancelled',
}

@Schema({ timestamps: true, collection: 'rewrite_sessions' })
export class RewriteSession {
  @Prop({
    type: MongooseSchema.Types.ObjectId,
    default: () => new Types.ObjectId(),
    unique: true,
  })
  _id: Types.ObjectId;

  @Prop({ type: MongooseSchema.Types.ObjectId, ref: 'User', required: true, index: true })
  userId: Types.ObjectId;

  @Prop({ type: String, required: true })
  script: string;

  @Prop({ type: String, required: true })
  referenceChannelUrl: string;

  @Prop({ type: Number, required: true, default: 10 })
  n: number;

  @Prop({ type: String, default: null })
  customInstructions: string | null;

  @Prop({
    type: String,
    enum: Object.values(RewriteSessionStatus),
    default: RewriteSessionStatus.DRAFT,
    index: true,
  })
  status: RewriteSessionStatus;

  @Prop({
    type: Object,
    default: {
      channelName: null,
      channelDescription: null,
      subscriberCount: null,
      videoCount: null,
    },
  })
  referenceChannel: {
    channelName: string | null;
    channelDescription: string | null;
    subscriberCount: number | null;
    videoCount: number | null;
  };

  @Prop({ type: [String], default: [] })
  contentSamples: string[];

  @Prop({ type: Object, default: null })
  styleProfile: any;

  @Prop({ type: String, default: null })
  rewrittenScript: string | null;

  @Prop({ type: Object, default: null })
  styleChanges: any;

  @Prop({
    type: Object,
    default: {
      totalVideosFound: 0,
      videosUsedForStyle: 0,
      transcriptsFetched: 0,
      transcriptsFailed: 0,
    },
  })
  samplesAnalyzed: {
    totalVideosFound: number;
    videosUsedForStyle: number;
    transcriptsFetched: number;
    transcriptsFailed: number;
  };

  @Prop({ type: Number, default: 0 })
  styleRevisionCount: number;

  @Prop({ type: Number, default: 0 })
  rewriteRevisionCount: number;

  @Prop({ type: Number, default: 3 })
  maxStyleRevisions: number;

  @Prop({ type: Number, default: 3 })
  maxRewriteRevisions: number;

  @Prop({ type: [String], default: [] })
  styleFeedbackHistory: string[];

  @Prop({ type: [String], default: [] })
  rewriteFeedbackHistory: string[];

  @Prop({
    type: Object,
    default: {
      estimatedInputTokens: 0,
      estimatedOutputTokens: 0,
      totalAiCalls: 0,
    },
  })
  tokenUsage: {
    estimatedInputTokens: number;
    estimatedOutputTokens: number;
    totalAiCalls: number;
  };

  @Prop({ type: Date, default: null })
  completedAt: Date | null;

  createdAt: Date;
  updatedAt: Date;
}

export const RewriteSessionSchema = SchemaFactory.createForClass(RewriteSession);
export type RewriteSessionDocument = RewriteSession & Document;

RewriteSessionSchema.index({ userId: 1, createdAt: -1 });
RewriteSessionSchema.index({ userId: 1, status: 1, createdAt: -1 });
