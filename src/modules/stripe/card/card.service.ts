import { Injectable, HttpStatus } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { StripeService } from '../stripe.service';
import { Card, CardDocument } from './schemas/card.schema';
import { AddCardDto } from './dto/add-card.dto';
import { UserService } from 'src/modules/user/user.service';
import {
  SerializeHttpResponse,
  SerializeHttpError,
  SuccessResponse,
} from 'src/utils/serializer';
import {
  STRIPE_SUCCESS,
  STRIPE_ERRORS,
} from 'src/constants/api-response/stripe.response';

@Injectable()
export class CardService {
  constructor(
    @InjectModel(Card.name)
    private readonly cardModel: Model<CardDocument>,
    private readonly stripeService: StripeService,
    private readonly userService: UserService,
  ) {}

  async addCard(
    userId: string,
    addCardDto: AddCardDto,
  ): Promise<SuccessResponse<any>> {
    const userResult = await this.userService.findOne(userId);
    if (!userResult || !userResult.data) {
      return SerializeHttpError(
        null,
        HttpStatus.NOT_FOUND,
        STRIPE_ERRORS.CUSTOMER_NOT_FOUND,
      );
    }
    const user = userResult.data;

    const stripe = this.stripeService.getStripeClient();

    // Ensure user has a Stripe customer
    let stripeCustomerId = user.stripeCustomerId;
    if (!stripeCustomerId) {
      const stripeCustomer =
        await this.stripeService.getOrCreateStripeCustomer(user as any);
      stripeCustomerId = stripeCustomer.id;
      await this.userService.update(
        userId,
        { stripeCustomerId } as any,
        undefined as any,
      );
    }

    // Get existing payment methods to check for duplicates and determine if this is first card
    const existingPaymentMethods = await stripe.paymentMethods.list({
      customer: stripeCustomerId,
      type: 'card',
    });

    // Get fingerprint of the new card before attaching
    const newPaymentMethod = await stripe.paymentMethods.retrieve(
      addCardDto.paymentMethodId,
    );

    if (newPaymentMethod.type !== 'card' || !newPaymentMethod.card) {
      return SerializeHttpError(
        null,
        HttpStatus.BAD_REQUEST,
        STRIPE_ERRORS.INVALID_PAYMENT_METHOD,
      );
    }

    // Check for duplicate fingerprint before attaching
    const duplicateCard = existingPaymentMethods.data.find(
      (pm) => pm.card?.fingerprint === newPaymentMethod.card?.fingerprint,
    );

    if (duplicateCard) {
      return SerializeHttpError(
        null,
        HttpStatus.BAD_REQUEST,
        STRIPE_ERRORS.DUPLICATE_CARD,
      );
    }

    // Attach payment method to customer
    try {
      await stripe.paymentMethods.attach(addCardDto.paymentMethodId, {
        customer: stripeCustomerId,
      });
    } catch (attachError) {
      return SerializeHttpError(
        null,
        HttpStatus.BAD_REQUEST,
        STRIPE_ERRORS.PAYMENT_METHOD_ATTACHMENT_FAILED,
      );
    }

    // If this is the first card, set it as default
    const isFirstCard = existingPaymentMethods.data.length === 0;
    if (isFirstCard) {
      await stripe.customers.update(stripeCustomerId, {
        invoice_settings: {
          default_payment_method: addCardDto.paymentMethodId,
        },
      });
    }

    // Return card data in consistent format
    const card = newPaymentMethod.card;
    return SerializeHttpResponse(
      {
        _id: addCardDto.paymentMethodId,
        stripePaymentMethodId: addCardDto.paymentMethodId,
        last4: card.last4,
        brand: card.brand,
        expiryMonth: card.exp_month,
        expiryYear: card.exp_year,
        isDefault: isFirstCard,
        createdAt: new Date(),
      },
      HttpStatus.CREATED,
      STRIPE_SUCCESS.CARD_ADDED,
    );
  }

  async getCards(userId: string): Promise<SuccessResponse<any[]>> {
    const userResult = await this.userService.findOne(userId);
    if (!userResult || !userResult.data) {
      return SerializeHttpResponse(
        [],
        HttpStatus.OK,
        STRIPE_SUCCESS.CARDS_RETRIEVED,
      );
    }

    const user = userResult.data;
    if (!user.stripeCustomerId) {
      return SerializeHttpResponse(
        [],
        HttpStatus.OK,
        STRIPE_SUCCESS.CARDS_RETRIEVED,
      );
    }

    const stripe = this.stripeService.getStripeClient();

    // Fetch cards directly from Stripe
    const paymentMethods = await stripe.paymentMethods.list({
      customer: user.stripeCustomerId,
      type: 'card',
    });

    // Get customer to check default payment method
    const customer = await stripe.customers.retrieve(user.stripeCustomerId);
    const defaultPaymentMethodId =
      customer.deleted !== true
        ? customer.invoice_settings?.default_payment_method
        : null;

    const cards = paymentMethods.data.map((pm) => ({
      _id: pm.id,
      stripePaymentMethodId: pm.id,
      last4: pm.card?.last4,
      brand: pm.card?.brand,
      expiryMonth: pm.card?.exp_month,
      expiryYear: pm.card?.exp_year,
      isDefault: pm.id === defaultPaymentMethodId,
      createdAt: new Date(pm.created * 1000),
    }));

    // Sort: default first, then by creation date
    cards.sort((a, b) => {
      if (a.isDefault !== b.isDefault) return a.isDefault ? -1 : 1;
      return b.createdAt.getTime() - a.createdAt.getTime();
    });

    return SerializeHttpResponse(
      cards,
      HttpStatus.OK,
      STRIPE_SUCCESS.CARDS_RETRIEVED,
    );
  }

  // TODO: Add proper admin role guard before enabling this method
  // async getAllCards(): Promise<SuccessResponse<CardDocument[]>> {
  //   const cards = await this.cardModel
  //     .find()
  //     .populate('userId')
  //     .sort({ userId: 1, isDefault: -1, createdAt: -1 })
  //     .exec();

  //   return SerializeHttpResponse(
  //     cards,
  //     HttpStatus.OK,
  //     STRIPE_SUCCESS.CARDS_RETRIEVED,
  //   );
  // }

  async deleteCard(
    userId: string,
    paymentMethodId: string,
  ): Promise<SuccessResponse<null>> {
    const userResult = await this.userService.findOne(userId);
    if (!userResult || !userResult.data) {
      return SerializeHttpError(
        null,
        HttpStatus.NOT_FOUND,
        STRIPE_ERRORS.CUSTOMER_NOT_FOUND,
      );
    }
    const user = userResult.data;

    if (!user.stripeCustomerId) {
      return SerializeHttpError(
        null,
        HttpStatus.BAD_REQUEST,
        STRIPE_ERRORS.CARD_NOT_FOUND,
      );
    }

    const stripe = this.stripeService.getStripeClient();

    // Verify the payment method belongs to this customer
    const isAttached = await this.isPaymentMethodAttached(
      paymentMethodId,
      user.stripeCustomerId,
    );

    if (!isAttached) {
      return SerializeHttpError(
        null,
        HttpStatus.NOT_FOUND,
        STRIPE_ERRORS.CARD_NOT_FOUND,
      );
    }

    // Check if this is the default payment method
    const customer = await stripe.customers.retrieve(user.stripeCustomerId);
    const isDefault =
      customer.deleted !== true &&
      customer.invoice_settings?.default_payment_method === paymentMethodId;

    // Detach the payment method
    try {
      await stripe.paymentMethods.detach(paymentMethodId);
    } catch (stripeError) {
      return SerializeHttpError(
        null,
        HttpStatus.BAD_REQUEST,
        STRIPE_ERRORS.PAYMENT_METHOD_DETACHMENT_FAILED,
      );
    }

    // If this was the default card, set another card as default
    if (isDefault) {
      const remainingMethods = await stripe.paymentMethods.list({
        customer: user.stripeCustomerId,
        type: 'card',
      });

      if (remainingMethods.data.length > 0) {
        await stripe.customers.update(user.stripeCustomerId, {
          invoice_settings: {
            default_payment_method: remainingMethods.data[0].id,
          },
        });
      } else {
        await stripe.customers.update(user.stripeCustomerId, {
          invoice_settings: {
            default_payment_method: null as any,
          },
        });
      }
    }

    return SerializeHttpResponse(
      null,
      HttpStatus.OK,
      STRIPE_SUCCESS.CARD_DELETED,
    );
  }

  async setDefaultCard(
    userId: string,
    paymentMethodId: string,
  ): Promise<SuccessResponse<any>> {
    const userResult = await this.userService.findOne(userId);
    if (!userResult || !userResult.data) {
      return SerializeHttpError(
        null,
        HttpStatus.NOT_FOUND,
        STRIPE_ERRORS.CUSTOMER_NOT_FOUND,
      );
    }
    const user = userResult.data;

    if (!user.stripeCustomerId) {
      return SerializeHttpError(
        null,
        HttpStatus.BAD_REQUEST,
        STRIPE_ERRORS.CARD_NOT_FOUND,
      );
    }

    const stripe = this.stripeService.getStripeClient();

    // Verify the payment method belongs to this customer
    const isAttached = await this.isPaymentMethodAttached(
      paymentMethodId,
      user.stripeCustomerId,
    );

    if (!isAttached) {
      return SerializeHttpError(
        null,
        HttpStatus.NOT_FOUND,
        STRIPE_ERRORS.CARD_NOT_FOUND,
      );
    }

    // Update Stripe customer default payment method
    await stripe.customers.update(user.stripeCustomerId, {
      invoice_settings: {
        default_payment_method: paymentMethodId,
      },
    });

    // Get the payment method details to return
    const paymentMethod = await stripe.paymentMethods.retrieve(paymentMethodId);

    return SerializeHttpResponse(
      {
        _id: paymentMethodId,
        stripePaymentMethodId: paymentMethodId,
        last4: paymentMethod.card?.last4,
        brand: paymentMethod.card?.brand,
        expiryMonth: paymentMethod.card?.exp_month,
        expiryYear: paymentMethod.card?.exp_year,
        isDefault: true,
      },
      HttpStatus.OK,
      STRIPE_SUCCESS.CARD_SET_DEFAULT,
    );
  }

  private async isPaymentMethodAttached(
    paymentMethodId: string,
    customerId: string,
  ): Promise<boolean> {
    try {
      const stripe = this.stripeService.getStripeClient();
      const paymentMethod =
        await stripe.paymentMethods.retrieve(paymentMethodId);
      return paymentMethod.customer === customerId;
    } catch (error) {
      return false;
    }
  }
}
