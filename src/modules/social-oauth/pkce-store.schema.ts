/* eslint-disable prettier/prettier */
import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document } from 'mongoose';

@Schema({ timestamps: true })
export class PkceStore extends Document {
  @Prop({ required: true, unique: true, index: true })
  state: string;

  @Prop({ required: false })
  codeVerifier: string;

  @Prop({ required: true })
  userId: string;

  @Prop({ required: true })
  platform: string;

  @Prop({ required: true, index: true })
  expiresAt: Date;

  @Prop({ required: false })
  redirectPath: string;

  @Prop({ default: Date.now })
  createdAt: Date;
}

export const PkceStoreSchema = SchemaFactory.createForClass(PkceStore);

// TTL index to auto-delete expired entries
PkceStoreSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

