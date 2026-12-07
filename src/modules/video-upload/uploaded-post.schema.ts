import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document, Types } from 'mongoose';

@Schema({ timestamps: true })
export class UploadedPost {
  @Prop({ type: Types.ObjectId, ref: 'User', required: true })
  userId: Types.ObjectId;

  @Prop({ type: String, required: true })
  videoS3Url: string;

  @Prop({ type: String })
  videoS3Key: string;

  @Prop({ type: String, required: true })
  caption: string;

  @Prop({ type: String })
  hashtags: string;

  @Prop({
    type: Object,
    default: {},
  })
  platforms: {
    tiktok?: {
      postId: string;
      url: string;
      status: string;
      error?: string;
    };
    instagram?: {
      postId: string;
      url: string;
      status: string;
      error?: string;
    };
    youtube?: {
      postId: string;
      url: string;
      status: string;
      error?: string;
    };
  };
}

export const UploadedPostSchema = SchemaFactory.createForClass(UploadedPost);

export type UploadedPostDocument = UploadedPost & Document;

// Index for faster queries
UploadedPostSchema.index({ userId: 1, createdAt: -1 });

