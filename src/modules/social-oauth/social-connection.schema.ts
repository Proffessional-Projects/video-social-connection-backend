/* eslint-disable prettier/prettier */
import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document, Schema as MongooseSchema, Types } from 'mongoose';

export enum SocialPlatform {
  TIKTOK = 'tiktok',
  INSTAGRAM = 'instagram',
  YOUTUBE = 'youtube',
}

@Schema({ timestamps: true })
export class SocialConnection {
  @Prop({
    type: MongooseSchema.Types.ObjectId,
    default: () => new Types.ObjectId(),
    unique: true,
  })
  _id: Types.ObjectId;

  @Prop({ type: MongooseSchema.Types.ObjectId, ref: 'User', required: true })
  userId: Types.ObjectId;

  @Prop({
    type: String,
    enum: Object.values(SocialPlatform),
    required: true,
  })
  platform: SocialPlatform;

  @Prop({ type: String, required: true })
  platformUserId: string;

  @Prop({ type: String, required: true })
  platformUsername: string;

  @Prop({ type: String })
  profileUrl: string;

  @Prop({ type: String, required: true })
  accessToken: string; // Encrypted

  @Prop({ type: String })
  refreshToken: string; // Encrypted

  @Prop({ type: Date })
  tokenExpiry: Date;

  @Prop({ type: [String], default: [] })
  scopes: string[];

  @Prop({ type: Boolean, default: true })
  isActive: boolean;

  @Prop({ type: Date })
  lastRefreshed: Date;
}

export const SocialConnectionSchema =
  SchemaFactory.createForClass(SocialConnection);

export type SocialConnectionDocument = SocialConnection & Document;

// Compound index to ensure one connection per user per platform
SocialConnectionSchema.index({ userId: 1, platform: 1 }, { unique: true });
