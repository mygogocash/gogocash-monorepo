import { createHmac, randomUUID } from 'node:crypto';
import type { Connection } from 'mongoose';
import { Types } from 'mongoose';

import type { GoGoPassRequiredIndex } from '../src/customer-billing/gogopass-index.contract';
import {
  migrateRequiredIndexes,
  type GoGoPassIndexDatabase,
} from '../src/customer-billing/gogopass-index.migration';
import {
  mapRevenueCatSubscriber,
  type RevenueCatEntitlementSnapshot,
} from '../src/customer-billing/revenuecat-entitlement.mapper';
import type { RevenueCatOptions } from '../src/customer-billing/revenuecat.types';

/**
 * Shared fixtures for the GoGoPass stress suites (gogopass-stress-*.e2e-spec).
 * RevenueCat is faked only at the network boundary: the fake serves real v1
 * `GET /subscribers` bodies through the production mapper, and webhooks are
 * signed exactly the way RevenueCat signs them, so everything from the HMAC
 * check down is production code.
 */

export const MONTHLY = 'gogopass_monthly_thb_v2';
export const ANNUAL = 'gogopass_annual_thb_v2';
export const DAY = 24 * 60 * 60 * 1_000;

export function stressRevenueCatOptions(
  overrides: Partial<RevenueCatOptions> = {},
): RevenueCatOptions {
  return {
    acceptedEnvironment: 'production',
    apiBaseUrl: 'https://api.revenuecat.com/v1',
    apiKey: 'stress-only',
    enabled: true,
    entitlementId: 'gogopass',
    pilotUserIds: [],
    productIds: [ANNUAL, MONTHLY],
    purchaseOpensAt: null,
    restoreBehavior: 'keep_original',
    tierId: new Types.ObjectId().toHexString(),
    webhookAuthorization: 'Bearer stress-only',
    webhookHmacSecret: 'stress-only-hmac',
    ...overrides,
  };
}

/** What RevenueCat currently knows about one subscriber's GoGoPass plan. */
export type StressPlan = {
  billingIssueAt?: Date;
  environment?: 'production' | 'sandbox';
  expiresAt: Date;
  graceExpiresAt?: Date;
  originalPurchaseAt: Date;
  periodType?: 'intro' | 'normal' | 'trial';
  productId: string;
  purchasedAt: Date;
  store?: string;
  unsubscribedAt?: Date;
};

function iso(value: Date | undefined): string | null {
  return value ? value.toISOString() : null;
}

function subscriberBody(
  appUserId: string,
  plan: StressPlan | null,
  observedAt: number,
) {
  if (!plan) {
    return {
      request_date_ms: observedAt,
      subscriber: {
        entitlements: {},
        original_app_user_id: appUserId,
        subscriptions: {},
      },
    };
  }
  return {
    request_date_ms: observedAt,
    subscriber: {
      entitlements: {
        gogopass: {
          expires_date: plan.expiresAt.toISOString(),
          grace_period_expires_date: iso(plan.graceExpiresAt),
          product_identifier: plan.productId,
          purchase_date: plan.purchasedAt.toISOString(),
        },
      },
      management_url: 'https://apps.apple.com/account/subscriptions',
      original_app_user_id: appUserId,
      subscriptions: {
        [plan.productId]: {
          billing_issues_detected_at: iso(plan.billingIssueAt),
          expires_date: plan.expiresAt.toISOString(),
          grace_period_expires_date: iso(plan.graceExpiresAt),
          is_sandbox: plan.environment === 'sandbox',
          original_purchase_date: plan.originalPurchaseAt.toISOString(),
          period_type: plan.periodType ?? 'normal',
          purchase_date: plan.purchasedAt.toISOString(),
          store: plan.store ?? 'app_store',
          unsubscribe_detected_at: iso(plan.unsubscribedAt),
        },
      },
    },
  };
}

type Gate = { observed: (at: number) => void; released: Promise<void> };

/**
 * RevenueCat at the network boundary. `request_date_ms` strictly increases
 * across every pull (the projection's monotonic fence reads it), a pull can
 * be held after it observed (to force a stale write), and a random delay
 * shuffles the order in which concurrent pulls return.
 */
export class FakeRevenueCat {
  readonly pulls: Array<{
    active: boolean;
    appUserId: string;
    observedAt: number;
  }> = [];
  private readonly truths = new Map<string, StressPlan | null>();
  private readonly gates = new Map<string, Gate[]>();
  private readonly flips = new Map<
    string,
    { afterPulls: number; plan: StressPlan | null }
  >();
  private sequence = 0;

  constructor(
    private readonly entitlementId: string,
    private readonly jitterMs = 0,
  ) {}

  set(appUserId: string, plan: StressPlan | null): void {
    this.truths.set(appUserId, plan);
    this.flips.delete(appUserId);
  }

  /** RevenueCat's truth for `appUserId` changes after this many more pulls. */
  flipAfter(appUserId: string, pulls: number, plan: StressPlan | null): void {
    this.flips.set(appUserId, {
      afterPulls: this.pullsOf(appUserId) + pulls,
      plan,
    });
  }

  /** Holds the next pull for `appUserId` after it has observed. */
  hold(appUserId: string): {
    observedAt: Promise<number>;
    release: () => void;
  } {
    let release!: () => void;
    let observed!: (at: number) => void;
    const released = new Promise<void>((resolve) => (release = resolve));
    const observedAt = new Promise<number>((resolve) => (observed = resolve));
    const queue = this.gates.get(appUserId) ?? [];
    queue.push({ observed, released });
    this.gates.set(appUserId, queue);
    return { observedAt, release };
  }

  pullsOf(appUserId: string): number {
    return this.pulls.filter((pull) => pull.appUserId === appUserId).length;
  }

  readonly getEntitlement = async (
    appUserId: string,
  ): Promise<RevenueCatEntitlementSnapshot> => {
    const flip = this.flips.get(appUserId);
    if (flip && this.pullsOf(appUserId) >= flip.afterPulls) {
      this.truths.set(appUserId, flip.plan);
      this.flips.delete(appUserId);
    }
    this.sequence += 1;
    const observedAt = Date.now() + this.sequence;
    const snapshot = mapRevenueCatSubscriber(
      subscriberBody(appUserId, this.truths.get(appUserId) ?? null, observedAt),
      this.entitlementId,
    );
    this.pulls.push({ active: snapshot.isActive, appUserId, observedAt });
    const gate = this.gates.get(appUserId)?.shift();
    if (gate) {
      gate.observed(observedAt);
      await gate.released;
    } else if (this.jitterMs > 0) {
      await new Promise((resolve) =>
        setTimeout(resolve, Math.floor(Math.random() * this.jitterMs)),
      );
    }
    return snapshot;
  };
}

/** A RevenueCat webhook `event` object with the fields the code reads. */
export function rcEvent(
  appUserId: string,
  type: string,
  fields: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    aliases: [appUserId],
    app_user_id: appUserId,
    currency: 'THB',
    environment: 'PRODUCTION',
    event_timestamp_ms: Date.now(),
    id: `stress-${randomUUID()}`,
    original_app_user_id: appUserId,
    store: 'APP_STORE',
    type,
    ...fields,
  };
}

/** The exact input RevenueCatWebhookService.handle receives from the controller. */
export function signedDelivery(
  options: Pick<
    RevenueCatOptions,
    'webhookAuthorization' | 'webhookHmacSecret'
  >,
  event: Record<string, unknown>,
) {
  const rawBody = Buffer.from(JSON.stringify({ api_version: '1.0', event }));
  const timestamp = Math.floor(Date.now() / 1_000);
  const digest = createHmac('sha256', options.webhookHmacSecret)
    .update(`${timestamp}.`)
    .update(rawBody)
    .digest('hex');
  return {
    authorization: options.webhookAuthorization,
    payload: JSON.parse(rawBody.toString('utf8')) as unknown,
    rawBody,
    signature: `t=${timestamp},v1=${digest}`,
  };
}

/**
 * Builds the production index list on `name -> collectionName(name)` with the
 * real migration (unique and partial options included), so the stress runs
 * hit the same fences production relies on.
 */
export async function applyRequiredIndexes(
  connection: Connection,
  required: readonly GoGoPassRequiredIndex[],
  collectionName: (name: string) => string,
): Promise<void> {
  const db = connection.db!;
  const database = {
    collection: (name: string) => db.collection(collectionName(name)),
  } as unknown as GoGoPassIndexDatabase;
  const rows = await migrateRequiredIndexes(database, required, {
    apply: true,
  });
  const notReady = rows.filter((row) => !row.ready);
  if (notReady.length > 0) {
    throw new Error(`Index setup failed: ${JSON.stringify(notReady)}`);
  }
}
