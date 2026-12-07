
import { NestFactory } from '@nestjs/core';
import { AppModule } from '../app.module';
import { WebhookService } from '../modules/stripe/webhook/webhook.service';
import { StripeService } from '../modules/stripe/stripe.service';
import { Types } from 'mongoose';

async function forceSync(userId: string) {
    const app = await NestFactory.createApplicationContext(AppModule);
    const webhookService = app.get(WebhookService);
    const stripeService = app.get(StripeService);

    console.log(`Syncing subscription for user: ${userId}`);

    try {
        const stripe = stripeService.getStripeClient();

        // 1. Get user's Customer ID (we don't have direct access here easily without importing User model, 
        //    so let's search subscriptions by metadata or just iterate recent ones if testing)
        //    Actually, better: search subscriptions by metadata['userId']

        const searchResult = await stripe.subscriptions.search({
            query: `metadata['userId']:'${userId}' AND status:'active'`,
        });

        if (searchResult.data.length === 0) {
            console.error('No active Stripe subscription found for this user metadata!');
            process.exit(1);
        }

        const subscription = searchResult.data[0];
        console.log(`Found Stripe Subscription: ${subscription.id}`);

        // 2. Force update
        await (webhookService as any).createOrUpdateUserSubscription(userId, subscription);

        console.log('✅ Local database updated successfully!');
    } catch (err) {
        console.error('Error syncing:', err);
    } finally {
        await app.close();
    }
}

// User ID from your metadata
const USER_ID = '6967372b8617dc91b8e34181';

forceSync(USER_ID);
