import {
  Injectable,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';
import Stripe from 'stripe';

import {
  CommerceCheckoutSession,
  CommercePaymentProvider,
  CommerceWebhookEvent,
  CreateCommerceCheckoutInput,
} from './commerce-payment.provider';

@Injectable()
export class StripeCommercePaymentProvider implements CommercePaymentProvider {
  private readonly logger = new Logger(StripeCommercePaymentProvider.name);
  private stripe?: Stripe;

  async createCheckoutSession(
    input: CreateCommerceCheckoutInput,
  ): Promise<CommerceCheckoutSession> {
    const stripe = this.getStripe();

    const session = await stripe.checkout.sessions.create(
      {
        mode: 'payment',
        client_reference_id: input.orderId,
        success_url: input.successUrl,
        cancel_url: input.cancelUrl,
        metadata: {
          order_id: input.orderId,
          order_number: input.orderNumber,
          user_id: input.userId,
        },
        line_items: input.lineItems.map((item) => ({
          quantity: item.quantity,
          price_data: {
            currency: item.currency.toLowerCase(),
            unit_amount: item.unitAmount,
            product_data: {
              name: item.name,
            },
          },
        })),
      },
      { idempotencyKey: input.idempotencyKey },
    );

    if (!session.url) {
      this.logger.error(
        'Commerce checkout session returned no redirect URL from the payment provider.',
      );
      throw new ServiceUnavailableException(
        'Payments are temporarily unavailable. Please try again later or contact support.',
      );
    }

    return {
      provider: 'stripe',
      providerSessionId: session.id,
      checkoutUrl: session.url,
    };
  }

  async parseWebhook(
    payload: unknown,
    signature?: string,
  ): Promise<CommerceWebhookEvent> {
    const webhookSecret = process.env.STRIPE_COMMERCE_WEBHOOK_SECRET;

    // SECURITY (prod-readiness F3): fail CLOSED. This route is public and its
    // events mark orders paid + commit inventory, so an unverified payload must
    // never be trusted. Previously, a missing secret fell through to
    // `payload as Stripe.Event`, letting any anonymous caller forge a
    // `checkout.session.completed` for a checkout session id they already know
    // (it is in their redirect URL) and self-confirm an unpaid order. We now
    // require the secret and a valid signature unconditionally.
    if (!webhookSecret) {
      this.logger.error(
        'Commerce Stripe webhook rejected: STRIPE_COMMERCE_WEBHOOK_SECRET is not configured.',
      );
      throw new ServiceUnavailableException(
        'Payments are temporarily unavailable. Please try again later or contact support.',
      );
    }
    if (!signature) {
      throw new ServiceUnavailableException('Missing Stripe signature');
    }
    const body =
      typeof payload === 'string' || Buffer.isBuffer(payload)
        ? payload
        : JSON.stringify(payload);
    const event: Stripe.Event = this.getStripe().webhooks.constructEvent(
      body,
      signature,
      webhookSecret,
    );

    const dataObject = event.data?.object as { id?: string } | undefined;
    return {
      id: event.id,
      type: event.type,
      providerSessionId: dataObject?.id,
    };
  }

  private getStripe(): Stripe {
    if (!this.stripe) {
      const apiKey = process.env.STRIPE_SECRET_KEY;
      if (!apiKey) {
        this.logger.error(
          'Commerce payments are not configured (missing STRIPE_SECRET_KEY).',
        );
        throw new ServiceUnavailableException(
          'Payments are temporarily unavailable. Please try again later or contact support.',
        );
      }
      // Pinned to the API version `stripe@22.4.0` targets — the SDK's types
      // enforce the match, so this moves in lockstep with the package. Bumping
      // the SDK changes which Stripe API version outbound calls use, so treat
      // this line as part of the upgrade's blast radius, not a type fix.
      this.stripe = new Stripe(apiKey, { apiVersion: '2026-07-29.dahlia' });
    }
    return this.stripe;
  }
}
