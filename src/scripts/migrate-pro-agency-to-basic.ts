import { NestFactory } from '@nestjs/core';
import { AppModule } from '../app.module';
import { getModelToken } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import {
  Subscription,
  SubscriptionDocument,
  PlanTier,
} from '../modules/stripe/subscription/schemas/subscription.schema';

/**
 * Migration script: Move all PRO/AGENCY users to BASIC plan.
 *
 * What it does:
 * 1. Finds the new BASIC plan document in DB
 * 2. Updates all UserSubscription records with tier 'pro' or 'agency' → 'basic'
 * 3. Updates all User records with currentPlanTier 'pro' or 'agency' → 'basic'
 * 4. Initializes new usage tracking fields to 0 on all UserSubscription records
 *
 * Usage:
 *   npx ts-node -r tsconfig-paths/register src/scripts/migrate-pro-agency-to-basic.ts
 *
 * Safe to run multiple times — idempotent.
 */

async function migrate() {
  console.log('Starting PRO/AGENCY → BASIC migration...\n');

  const app = await NestFactory.createApplicationContext(AppModule);

  try {
    const subscriptionModel = app.get<Model<SubscriptionDocument>>(
      getModelToken('Subscription'),
    );
    const userSubscriptionModel = app.get<Model<any>>(
      getModelToken('UserSubscription'),
    );
    const userModel = app.get<Model<any>>(getModelToken('User'));

    // 1. Find the BASIC plan
    const basicPlan = await subscriptionModel.findOne({ tier: PlanTier.BASIC, isActive: true });
    if (!basicPlan) {
      console.error('BASIC plan not found in DB. Run seed-subscription-plans.ts first.');
      return;
    }
    console.log(`Found BASIC plan: ${basicPlan._id} ($${(basicPlan.monthlyPrice / 100).toFixed(2)}/mo)\n`);

    // 2. Migrate UserSubscription records: pro/agency → basic
    const subResult = await userSubscriptionModel.updateMany(
      { currentTier: { $in: ['pro', 'agency'] } },
      {
        $set: {
          currentTier: PlanTier.BASIC,
          subscriptionId: basicPlan._id,
        },
      },
    );
    console.log(`UserSubscription: ${subResult.modifiedCount} records migrated from pro/agency → basic`);

    // 3. Migrate User records: pro/agency → basic
    const userResult = await userModel.updateMany(
      { currentPlanTier: { $in: ['pro', 'agency'] } },
      { $set: { currentPlanTier: PlanTier.BASIC } },
    );
    console.log(`User: ${userResult.modifiedCount} records migrated from pro/agency → basic`);

    // 4. Initialize new usage fields on ALL UserSubscription records (sets 0 if missing)
    const initResult = await userSubscriptionModel.updateMany(
      {
        $or: [
          { rewritesUsedThisMonth: { $exists: false } },
          { competitorFindsUsedThisMonth: { $exists: false } },
          { channelTranscriptsUsedThisMonth: { $exists: false } },
          { videoTranscriptsUsedThisMonth: { $exists: false } },
          { dailyScriptAnalyzerUsed: { $exists: false } },
          { dailyRewritesUsed: { $exists: false } },
          { dailyCompetitorFindsUsed: { $exists: false } },
        ],
      },
      {
        $set: {
          rewritesUsedThisMonth: 0,
          competitorFindsUsedThisMonth: 0,
          channelTranscriptsUsedThisMonth: 0,
          videoTranscriptsUsedThisMonth: 0,
          dailyScriptAnalyzerUsed: 0,
          dailyRewritesUsed: 0,
          dailyCompetitorFindsUsed: 0,
        },
      },
    );
    console.log(`UserSubscription: ${initResult.modifiedCount} records initialized with new usage fields`);

    // 5. Clean up removed fields from old schema
    const cleanupResult = await userSubscriptionModel.updateMany(
      {
        $or: [
          { pendingSubscriptionId: { $exists: true } },
          { pendingTier: { $exists: true } },
          { scheduledChangeAt: { $exists: true } },
          { stripeSubscriptionScheduleId: { $exists: true } },
          { analyticsChannelsUsedThisMonth: { $exists: true } },
        ],
      },
      {
        $unset: {
          pendingSubscriptionId: '',
          pendingTier: '',
          scheduledChangeAt: '',
          stripeSubscriptionScheduleId: '',
          analyticsChannelsUsedThisMonth: '',
        },
      },
    );
    console.log(`UserSubscription: ${cleanupResult.modifiedCount} records cleaned up (removed old fields)`);

    console.log('\nMigration completed successfully!');
  } catch (error) {
    console.error('Migration error:', error);
    throw error;
  } finally {
    await app.close();
  }
}

migrate()
  .then(() => process.exit(0))
  .catch((error) => {
    console.error(error);
    process.exit(1);
  });
