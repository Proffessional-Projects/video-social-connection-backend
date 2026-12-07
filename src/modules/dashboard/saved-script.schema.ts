import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document, Types } from 'mongoose';

@Schema({ timestamps: true })
export class SavedScript {
  @Prop({ type: Types.ObjectId, ref: 'User', required: true })
  userId: Types.ObjectId;

  @Prop({ type: String, required: true })
  title: string;

  @Prop({ type: String, required: true })
  content: string;

  @Prop({ type: String, enum: ['analyzed', 'rewritten'], required: true })
  type: string;

  // Analysis data (if type is 'analyzed')
  @Prop({ type: Number })
  hookQuality: number;

  @Prop({ type: Number })
  pacing: number;

  @Prop({ type: String })
  tone: string;

  @Prop({ type: String })
  callToAction: string; // 'Strong' or 'Weak'

  @Prop({ type: [String], default: [] })
  strengths: string[];

  @Prop({ type: [String], default: [] })
  retentionIssues: string[];

  @Prop({ type: [String], default: [] })
  improvementSuggestions: string[];

  // Rewrite data (if type is 'rewritten')
  @Prop({ type: String })
  originalScript: string;

  @Prop({ type: String })
  referenceChannel: string;

  @Prop({ type: String })
  referenceChannelUrl: string;

  @Prop({ type: Object })
  styleChanges: {
    tone?: string[];
    structure?: string[];
  };
  @Prop({ type: String })
  summary: string;

  @Prop({ type: Number })
  engagementScore: number;

  @Prop({ type: String })
  audienceTargeting: string;

  @Prop({ type: Object })
  hookAnalysis: any;

  @Prop({ type: Object })
  structureBreakdown: any;

  @Prop({ type: String })
  ctaAnalysis: string;

  @Prop({ type: String })
  toneAnalysis: string;
}

export const SavedScriptSchema = SchemaFactory.createForClass(SavedScript);

export type SavedScriptDocument = SavedScript & Document;

// Index for faster queries
SavedScriptSchema.index({ userId: 1, createdAt: -1 });

