import { NestFactory } from '@nestjs/core';
import { AppModule } from '../app.module';
import { getModelToken } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import {
  Subscription,
  SubscriptionDocument,
  PlanTier,
} from '../modules/stripe/subscription/schemas/subscription.schema';
import { SUBSCRIPTION_PLANS } from '../modules/stripe/subscription/constants/subscription-plans.constant';

/**
 * Seed script to populate subscription plans in the database.
 *
 * Usage:
 *   npx ts-node -r tsconfig-paths/register src/scripts/seed-subscription-plans.ts
 *
 * IMPORTANT: Before running this script in production:
 * 1. Create the Basic product and monthly price in Stripe Dashboard
 * 2. Update the STRIPE_PRICE_IDS below with the actual price ID
 */

const STRIPE_PRICE_IDS = {
  [PlanTier.FREE]: {
    monthly: null, // Free plan doesn't need a Stripe price
  },
  [PlanTier.BASIC]: {
    monthly: 'price_1T7XHmJ88ky8xtGvxRCW1BHE',
  },
};

async function seedSubscriptionPlans() {
  console.log('Starting subscription plans seeding...\n');

  const app = await NestFactory.createApplicationContext(AppModule);

  try {
    const subscriptionModel = app.get<Model<SubscriptionDocument>>(
      getModelToken(Subscription.name),
    );

    // Deactivate old PRO/AGENCY plans if they exist
    const deactivated = await subscriptionModel.updateMany(
      { tier: { $in: ['pro', 'agency'] } },
      { $set: { isActive: false } },
    );
    if (deactivated.modifiedCount > 0) {
      console.log(`Deactivated ${deactivated.modifiedCount} old PRO/AGENCY plans\n`);
    }

    for (const tier of Object.values(PlanTier)) {
      const planDef = SUBSCRIPTION_PLANS[tier];
      const priceIds = STRIPE_PRICE_IDS[tier];

      console.log(`Processing ${planDef.name} plan...`);

      const existingPlan = await subscriptionModel.findOne({ tier });

      const planData = {
        name: planDef.name,
        tier: planDef.tier,
        description: planDef.description,
        monthlyPrice: planDef.monthlyPrice,
        yearlyPrice: planDef.yearlyPrice,
        currency: planDef.currency,
        featureLimits: planDef.featureLimits,
        features: planDef.features,
        disabledFeatures: planDef.disabledFeatures,
        isMostPopular: planDef.isMostPopular,
        sortOrder: planDef.sortOrder,
        stripePriceIdMonthly: priceIds.monthly,
        stripePriceIdYearly: null,
        isActive: true,
      };

      if (existingPlan) {
        await subscriptionModel.updateOne({ tier }, { $set: planData });
        console.log(`  Updated ${planDef.name} plan`);
      } else {
        await subscriptionModel.create(planData);
        console.log(`  Created ${planDef.name} plan`);
      }

      console.log(`  - Monthly: $${(planDef.monthlyPrice / 100).toFixed(2)}`);
      console.log(`  - Features: ${planDef.features.length} enabled`);
      console.log('');
    }

    console.log('Subscription plans seeding completed successfully!');
    console.log('\n--- IMPORTANT ---');
    console.log(
      'Remember to update STRIPE_PRICE_IDS in this script with actual Stripe Price IDs',
    );
    console.log('after creating the Basic product in your Stripe Dashboard.\n');

    const allPlans = await subscriptionModel.find({ isActive: true }).sort({ sortOrder: 1 });
    console.log('Active plans in database:');
    console.log('----------------------------');
    for (const plan of allPlans) {
      console.log(
        `${plan.name} (${plan.tier}): $${(plan.monthlyPrice / 100).toFixed(2)}/mo`,
      );
    }
  } catch (error) {
    console.error('Error seeding subscription plans:', error);
    throw error;
  } finally {
    await app.close();
  }
}

seedSubscriptionPlans()
  .then(() => process.exit(0))
  .catch((error) => {
    console.error(error);
    process.exit(1);
  });
