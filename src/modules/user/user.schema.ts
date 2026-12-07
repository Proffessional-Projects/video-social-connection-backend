/* eslint-disable prettier/prettier */
import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document, Types, Schema as MongooseSchema } from 'mongoose';
import { USER_ROLES, USER_STATUS } from 'src/constants/user.constant';
import { AUTH_PROVIDER } from 'src/constants/auth.constant';
import { PlanTier } from 'src/modules/stripe/subscription/schemas/subscription.schema';

@Schema({ timestamps: true })
export class User {
  @Prop({
    type: MongooseSchema.Types.ObjectId,
    default: () => new Types.ObjectId(),
    unique: true,
  })
  _id: Types.ObjectId;

  @Prop({ required: false, trim: true, type: String })
  name: string;

  @Prop({
    trim: true,
    unique: true,
    type: String,
    required: true,
    lowercase: true,
  })
  email: string;

  @Prop({
    trim: true,
    unique: true,
    type: String,
    required: true,
    lowercase: true,
  })
  user_name: string;

  @Prop({ required: false, trim: true, type: String })
  phone?: string;

  @Prop({ required: true, enum: Object.values(USER_ROLES), type: String })
  role: USER_ROLES;

  @Prop({ required: true, type: String })
  password: string;

  @Prop({ required: true, default: false, type: Boolean })
  emailVerified: boolean;

  @Prop({ required: true, default: false, type: Boolean })
  isOnboarded: boolean;

  @Prop({
    required: true,
    type: String,
    default: USER_STATUS.PENDING,
    enum: Object.values(USER_STATUS),
  })
  status: USER_STATUS;

  @Prop({ type: String })
  avatar: string;

  @Prop({
    type: String,
    enum: Object.values(AUTH_PROVIDER),
    default: AUTH_PROVIDER.CUSTOM,
  })
  provider: AUTH_PROVIDER;

  @Prop({ type: String })
  stripeCustomerId: string;

  @Prop({ type: String })
  paypalCustomerId: string;

  @Prop({ type: String })
  paypalSubscriptionId: string;

  @Prop({
    type: String,
    enum: [PlanTier.FREE, PlanTier.BASIC],
    default: PlanTier.FREE,
  })
  currentPlanTier: PlanTier;

  @Prop({ type: Date })
  subscriptionExpiresAt: Date;

  @Prop({ type: [String], default: [] })
  contentNiches: string[];

  @Prop({ type: [String], default: [] })
  connectedPlatforms: string[];
}

export const UserSchema = SchemaFactory.createForClass(User);

export type UserDocument = User & Document;

UserSchema.methods.toJSON = function () {
  const user = this.toObject();
  delete user.password;
  return user;
};

UserSchema.virtual('socialConnections', {
  ref: 'SocialConnection',
  localField: '_id',
  foreignField: 'userId',
});

UserSchema.set('toObject', { virtuals: true });
UserSchema.set('toJSON', { virtuals: true });
