import {
  Injectable,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';
import { createHash } from 'node:crypto';
import Stripe from 'stripe';
import type {
  CreateBillingPortalSessionInput,
  CreateCheckoutSessionInput,
  CustomerBillingProvider,
  CustomerSubscriptionStatus,
} from './customer-billing.types';

/**
 * The Idempotency-Key Stripe gets for one checkout attempt: a hash of the
 * member, the price, the tier, the interval, both return URLs and the id the
 * app made for this attempt.
 *
 * The same attempt sent again (a retry after a timeout) gives the same key, so
 * Stripe hands back the first session. A new attempt carries a new app id, so
 * a member who walked away and starts again gets a fresh session, not the old
 * one. Stripe refuses a reused key whose parameters differ, so every parameter
 * is in the hash: a changed price or URL is a different key. It is a hash so
 * no member id or attempt id is sent as the key itself.
 */
function checkoutIdempotencyKey(input: CreateCheckoutSessionInput): string {
  return createHash('sha256')
    .update(
      JSON.stringify([
        'customer-billing-checkout',
        input.userId,
        input.priceId,
        input.tier,
        input.interval,
        input.successUrl,
        input.cancelUrl,
        input.attemptKey,
      ]),
    )
    .digest('hex');
}

@Injectable()
export class StripeCustomerBillingProvider implements CustomerBillingProvider {
  private readonly logger = new Logger(StripeCustomerBillingProvider.name);
  private stripe: Stripe | null = null;

  async createCheckoutSession(input: CreateCheckoutSessionInput) {
    const session = await this.getStripe().checkout.sessions.create(
      {
        cancel_url: input.cancelUrl,
        client_reference_id: input.userId,
        customer_email: input.customerEmail,
        line_items: [{ price: input.priceId, quantity: 1 }],
        metadata: {
          gogocash_user_id: input.userId,
          interval: input.interval,
          tier: input.tier,
        },
        mode: 'subscription',
        subscription_data: {
          metadata: {
            gogocash_user_id: input.userId,
            interval: input.interval,
            tier: input.tier,
          },
        },
        success_url: input.successUrl,
      },
      input.attemptKey
        ? { idempotencyKey: checkoutIdempotencyKey(input) }
        : undefined,
    );

    return { url: session.url };
  }

  async createBillingPortalSession(input: CreateBillingPortalSessionInput) {
    const customer = await this.findCustomer(input.customerEmail, input.userId);
    if (!customer) return null;

    // No idempotency key here on purpose: a portal link is short lived, and a
    // replayed key would hand back an old, expired link for up to 24 hours.
    const session = await this.getStripe().billingPortal.sessions.create({
      customer: customer.id,
      return_url: input.returnUrl,
    });

    return { url: session.url };
  }

  async getSubscriptionStatus(input: {
    userId: string;
    customerEmail: string;
  }): Promise<CustomerSubscriptionStatus> {
    const customer = await this.findCustomer(input.customerEmail, input.userId);
    if (!customer) {
      return {
        enabled: true,
        status: 'none',
      };
    }

    const subscriptions = await this.getStripe().subscriptions.list({
      customer: customer.id,
      limit: 1,
      status: 'all',
    });
    const subscription = subscriptions.data[0];
    if (!subscription) {
      return {
        enabled: true,
        status: 'none',
      };
    }

    return {
      currentPeriodEnd: subscription.items.data[0]?.current_period_end
        ? new Date(
            subscription.items.data[0].current_period_end * 1000,
          ).toISOString()
        : undefined,
      enabled: true,
      status: subscription.status,
    };
  }

  private async findCustomer(email: string, userId: string) {
    const customers = await this.getStripe().customers.list({
      email,
      limit: 10,
    });

    return (
      customers.data.find(
        (customer) => customer.metadata?.gogocash_user_id === userId,
      ) ?? customers.data[0]
    );
  }

  private getStripe(): Stripe {
    if (this.stripe) return this.stripe;

    const secretKey = process.env.STRIPE_SECRET_KEY?.trim();
    if (!secretKey) {
      this.logger.error(
        'Customer billing is not configured (missing STRIPE_SECRET_KEY).',
      );
      throw new ServiceUnavailableException(
        'Billing is temporarily unavailable. Please try again later or contact support.',
      );
    }

    this.stripe = new Stripe(secretKey);
    return this.stripe;
  }
}
