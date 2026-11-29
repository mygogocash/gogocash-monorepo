import { createHash } from 'node:crypto';
import type { Type } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import mongoose, { type Connection } from 'mongoose';
import { FirebaseAuthGuard } from 'src/auth/firebase-auth.guard';
import { RateLimitGuard } from 'src/auth/rate-limit.guard';
import { TermsAcceptanceGuard } from 'src/legal-documents/terms-acceptance.guard';
import { QuestTaskEngineModule } from 'src/quest-task-engine/quest-task-engine.module';
import { localMongoDatabaseUri } from 'src/test-support/local-mongo-uri';
import { changedRowsIn } from 'src/test-support/recorded-rows';
import { CustomerBillingModule } from '../customer-billing.module';
import {
  CUSTOMER_BILLING_OPTIONS,
  CUSTOMER_BILLING_PROVIDER,
} from '../customer-billing.types';
import type { RevenueCatEntitlementSnapshot } from '../revenuecat-entitlement.mapper';
import {
  REVENUECAT_ENTITLEMENT_PROVIDER,
  REVENUECAT_OPTIONS,
  type RevenueCatOptions,
} from '../revenuecat.types';
import {
  asideAware,
  buildIndexes,
  everyLogLine,
  idOf,
  insertedRowsSorted,
  pinObjectIds,
  questTransactionsStandIn,
  READY_COLLECTIONS,
  READY_INDEXES,
  standInLog,
  wireCommandLog,
} from './recording-kit';

export const NOW = new Date('2026-11-15T05:00:00.000Z');
export const MINUTE = 60_000;
export const HOUR = 60 * MINUTE;
export const at = (offset: number) => new Date(NOW.getTime() + offset);
export const INBOX = 'revenuecat_webhook_inbox';
export const LEDGER = 'gogopass_billing_events';
export const MEMBERSHIPS = 'memberships';
export const PERMITS = 'gogopass_enrollment_permits';
export const PRODUCT = 'gogopass_monthly_thb_v2';
export const TIER = idOf(17, 1);
export const appId = (n: number) => `synthetic-revenuecat-member-${n}`;
export const memberId = (n: number) => idOf(18, n);
export const digest = (input: string) =>
  createHash('sha256').update(input).digest('hex');

export function active(appUserId: string): RevenueCatEntitlementSnapshot {
  return {
    isActive: true,
    status: 'active',
    environment: 'production',
    productId: PRODUCT,
    store: 'app_store',
    willRenew: true,
    originalAppUserId: appUserId,
    originalPurchaseAt: at(-HOUR),
    purchasedAt: at(-HOUR),
    expiresAt: at(30 * 24 * HOUR),
    providerObservedAt: at(-MINUTE),
  };
}

export function revenueCatRecording(database: string, sortedCommands: boolean) {
  let served: Connection;
  let rows: Connection;
  const provider = standInLog();
  const quest = standInLog();
  const options: RevenueCatOptions = {
    acceptedEnvironment: 'production',
    apiBaseUrl: 'https://revenuecat.invalid',
    apiKey: '',
    enabled: true,
    entitlementId: 'gogopass',
    pilotUserIds: [],
    productIds: [PRODUCT],
    purchaseOpensAt: null,
    restoreBehavior: 'keep_original',
    tierId: TIER.toHexString(),
    webhookAuthorization: digest('synthetic recording authorization'),
    webhookHmacSecret: digest('synthetic recording signing material'),
  };
  const fetchEntitlement = jest.fn(async (id: string) => active(id));

  const effects = {
    commands: wireCommandLog(
      () => served,
      () => [
        ...READY_COLLECTIONS,
        LEDGER,
        served.models.MembershipTier.collection.collectionName,
        served.models.Quest.collection.collectionName,
      ],
      () => sortedCommands,
    ),
    logs: everyLogLine(() => database),
    revenuecat: {
      begin: provider.source.begin,
      end: () => {
        const calls = provider.source.end() as Array<{ appUserId: string }>;
        // Parallel refresh tasks can reach the provider in either order.
        return sortedCommands
          ? calls.sort((a, b) => a.appUserId.localeCompare(b.appUserId, 'en'))
          : calls;
      },
    },
    quest: quest.source,
    ...Object.fromEntries(
      ['users', MEMBERSHIPS, PERMITS, INBOX, LEDGER].map((name) => [
        name,
        insertedRowsSorted(
          changedRowsIn(
            asideAware(() => rows),
            name,
            {
              // MongoDB creates the membership upsert's id with its own clock.
              omitInsertedId: name === MEMBERSHIPS,
            },
          ),
        ),
      ]),
    ),
  };

  async function boot(baseUri: string) {
    jest.useFakeTimers({
      now: NOW,
      doNotFake: [
        'hrtime',
        'nextTick',
        'performance',
        'queueMicrotask',
        'setImmediate',
        'clearImmediate',
        'setInterval',
        'clearInterval',
        'setTimeout',
        'clearTimeout',
      ],
    });
    const uri = localMongoDatabaseUri(baseUri, database);
    rows = await mongoose.createConnection(uri).asPromise();
    await rows.dropDatabase();
    await buildIndexes(rows, READY_INDEXES);
    await rows.createCollection(LEDGER);
    const allow = { canActivate: () => true };
    return Test.createTestingModule({
      imports: [
        MongooseModule.forRoot(uri, {
          retryAttempts: 0,
          autoIndex: false,
          autoCreate: false,
          monitorCommands: true,
          connectionFactory: (connection: Connection) => {
            served = connection;
            return connection;
          },
        }),
        CustomerBillingModule,
      ],
    })
      .overrideGuard(FirebaseAuthGuard)
      .useValue(allow)
      .overrideGuard(TermsAcceptanceGuard)
      .useValue(allow)
      .overrideGuard(RateLimitGuard)
      .useValue(allow)
      .overrideModule(QuestTaskEngineModule)
      .useModule(
        questTransactionsStandIn(quest, {
          enabled: false,
          journal: 'not-required',
        }),
      )
      .overrideProvider(CUSTOMER_BILLING_OPTIONS as unknown as Type)
      .useValue({ enabled: false })
      .overrideProvider(CUSTOMER_BILLING_PROVIDER as unknown as Type)
      .useValue({})
      .overrideProvider(REVENUECAT_OPTIONS as unknown as Type)
      .useValue(options)
      .overrideProvider(REVENUECAT_ENTITLEMENT_PROVIDER as unknown as Type)
      .useValue({
        getEntitlement: (id: string) => {
          provider.record({ appUserId: id });
          return fetchEntitlement(id);
        },
      })
      .compile();
  }

  async function reset() {
    jest.setSystemTime(NOW);
    pinObjectIds();
    options.enabled = true;
    fetchEntitlement.mockReset().mockImplementation(async (id) => active(id));
    await Promise.all(
      ['users', MEMBERSHIPS, PERMITS, INBOX, LEDGER].map((name) =>
        rows.collection(name).deleteMany({}),
      ),
    );
  }

  async function close() {
    jest.restoreAllMocks();
    await rows?.dropDatabase().catch(() => undefined);
    await rows?.close();
    await served?.close();
    jest.useRealTimers();
  }

  async function member(n: number, fields: Record<string, unknown> = {}) {
    await rows.collection('users').insertOne({
      _id: memberId(n),
      revenuecat_app_user_id: appId(n),
      ...fields,
    });
  }

  async function seedTier() {
    await rows
      .collection(served.models.MembershipTier.collection.collectionName)
      .replaceOne(
        { _id: TIER },
        {
          _id: TIER,
          name: 'Synthetic GoGoPass',
          price: 49,
          currency: 'THB',
          is_active: true,
        },
        { upsert: true },
      );
  }

  return {
    boot,
    reset,
    close,
    member,
    seedTier,
    effects,
    options,
    fetchEntitlement,
    rows: () => rows,
    served: () => served,
  };
}
