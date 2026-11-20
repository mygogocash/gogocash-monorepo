import type { Type } from '@nestjs/common';
import mongoose, { Types, type Connection, type Model } from 'mongoose';

import { FirebaseAuthGuard } from 'src/auth/firebase-auth.guard';
import { RateLimitGuard } from 'src/auth/rate-limit.guard';
import { TermsAcceptanceGuard } from 'src/legal-documents/terms-acceptance.guard';
import { QuestTaskEngineModule } from 'src/quest-task-engine/quest-task-engine.module';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import {
  useRecordedApp,
  type RecordedRequest,
} from 'src/test-support/recorded-response';
import { changedRowsIn } from 'src/test-support/recorded-rows';

import { CustomerBillingModule } from './customer-billing.module';
import {
  CUSTOMER_BILLING_PROVIDER,
  type CreateBillingPortalSessionInput,
  type CreateCheckoutSessionInput,
  type CustomerSubscriptionStatus,
} from './customer-billing.types';
import type { RevenueCatEntitlementSnapshot } from './revenuecat-entitlement.mapper';
import { REVENUECAT_ENTITLEMENT_PROVIDER } from './revenuecat.types';
import {
  READY_COLLECTIONS,
  READY_INDEXES,
  asideAware,
  beforeCall,
  buildIndexes,
  commandsStartedOn,
  everyLogLine,
  idOf,
  insertedRowsSorted,
  pinObjectIds,
  questTransactionsStandIn,
  rejectAtExec,
  standInLog,
  withCollectionAway,
  withFailingReads,
  withIndexChanged,
  withRefusedWrites,
  wireCommandLog,
  type QuestJournalState,
  type Row,
} from './testing/recording-kit';

/**
 * #6404 Part 1. What a member sees from the eight `customer-billing` routes,
 * recorded on today's code before any of their reads moves behind the
 * data-access layer: checkout, portal and subscription (CustomerBillingService)
 * and the five GoGoPass routes (CustomerEntitlementService). The RevenueCat
 * webhook route is another Part and is not called.
 *
 * Three apps, each the real CustomerBillingModule with its options read from
 * the environment at boot: billing and GoGoPass on (with a purchase opening
 * time an hour before the frozen clock), both off, and GoGoPass on with no
 * opening time (Stripe switched on by its public flag).
 *
 * Stand-ins (the PR names the steps that depend on each):
 * - the Stripe provider (`CUSTOMER_BILLING_PROVIDER`) answers what the step
 *   sets and logs every call with its whole input;
 * - the RevenueCat provider (`REVENUECAT_ENTITLEMENT_PROVIDER`) answers the
 *   step's snapshot and logs the app user id it was asked for;
 * - `QuestTaskEngineModule` is replaced by a module holding only the Quest
 *   journal switch the entitlement service reads (`questTransactionsStandIn`);
 * - the Firebase, terms and rate-limit guards let the step's caller in.
 * A recording of a stand-in is not a recording of the real provider.
 *
 * Every step writes its own rows (members, memberships, the tier, permits,
 * quests) through a second connection, sets its clock, its stand-in answers
 * and its minted ids, so it runs alone and in any order. A step records the
 * request, the answer, every driver command on these collections (whole, as
 * sent, sorted because the GoGoPass reads start together), every log line,
 * the changed rows and the stand-in calls. Every value is synthetic.
 */

/**
 * New RevenueCat ids are drawn with `randomUUID()`: a step lists the ids it
 * draws; past the list they count up from ...0001. Both are reset per step.
 */
jest.mock('node:crypto', () => {
  const actual =
    jest.requireActual<typeof import('node:crypto')>('node:crypto');
  return {
    ...actual,
    randomUUID: () => {
      const slot = globalThis as unknown as {
        __customerBillingUuids?: string[];
        __customerBillingUuidCount?: number;
      };
      const listed = slot.__customerBillingUuids?.shift();
      if (listed) return listed;
      const next = (slot.__customerBillingUuidCount ?? 0) + 1;
      slot.__customerBillingUuidCount = next;
      return `00000000-0000-4000-8000-${String(next).padStart(12, '0')}`;
    },
  };
});

const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

/** The harness's frozen clock: 12:00 on 15 Nov 2026 in Bangkok. */
const NOW = new Date('2026-11-15T05:00:00.000Z');
const OPENS_AT = '2026-11-15T04:00:00.000Z';
const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const at = (offsetMs: number) => new Date(NOW.getTime() + offsetMs);
const SEEDED = new Date('2026-11-01T00:00:00.000Z');

/** RevenueCat app user ids: synthetic, UUID v4-shaped, with letters. */
const app = (n: number) =>
  `6404abcd-0000-4000-8000-${String(n).padStart(12, '0')}`;

const M = {
  member: idOf(1, 1),
  noId: idOf(1, 2),
  emptyId: idOf(1, 3),
  nullId: idOf(1, 4),
  outside: idOf(1, 5),
  disabled: idOf(1, 6),
  pending: idOf(1, 7),
  erased: idOf(1, 8),
  noEmail: idOf(1, 9),
  blankEmail: idOf(1, 10),
  spacedEmail: idOf(1, 11),
  other: idOf(1, 12),
  unknown: idOf(1, 99),
};

/** The pilot list: every member but `outside`; `other` is given in upper case. */
const PILOT = [
  M.member,
  M.noId,
  M.emptyId,
  M.nullId,
  M.disabled,
  M.pending,
  M.erased,
  M.noEmail,
  M.blankEmail,
  M.spacedEmail,
]
  .map((id) => id.toHexString())
  .concat(M.other.toHexString().toUpperCase())
  .join(',');

const TIER = idOf(2, 1);

function memberRows(): Row[] {
  const row = (id: Types.ObjectId, n: number, extra: Row = {}): Row => ({
    _id: id,
    id_firebase: `synthetic-firebase-${n}`,
    email: `member.${n}@example.invalid`,
    createdAt: SEEDED,
    updatedAt: SEEDED,
    ...extra,
  });
  return [
    row(M.member, 1, { revenuecat_app_user_id: app(1) }),
    row(M.noId, 2),
    row(M.emptyId, 3, { revenuecat_app_user_id: '' }),
    row(M.nullId, 4, { revenuecat_app_user_id: null }),
    row(M.outside, 5, { revenuecat_app_user_id: app(5) }),
    row(M.disabled, 6, { revenuecat_app_user_id: app(6), disabled: true }),
    row(M.pending, 7, {
      revenuecat_app_user_id: app(7),
      deletion_requested_at: new Date('2026-11-10T00:00:00.000Z'),
    }),
    row(M.erased, 8, {
      revenuecat_app_user_id: app(8),
      anonymized_at: new Date('2026-11-11T00:00:00.000Z'),
    }),
    {
      _id: M.noEmail,
      id_firebase: 'synthetic-firebase-9',
      revenuecat_app_user_id: app(9),
      createdAt: SEEDED,
      updatedAt: SEEDED,
    },
    row(M.blankEmail, 10, { email: '   ', revenuecat_app_user_id: app(10) }),
    row(M.spacedEmail, 11, {
      email: '  member.11@example.invalid  ',
      revenuecat_app_user_id: app(11),
    }),
    row(M.other, 12, { revenuecat_app_user_id: app(12) }),
  ];
}

const tierRow = (extra: Row = {}): Row => ({
  _id: TIER,
  name: 'Synthetic GoGoPass',
  price: 49,
  currency: 'THB',
  is_active: true,
  createdAt: SEEDED,
  updatedAt: SEEDED,
  ...extra,
});

function membership(user: Types.ObjectId, fields: Row = {}): Row {
  return {
    _id: idOf(4, Number.parseInt(user.toHexString().slice(-2), 16)),
    user_id: user,
    tier_id: TIER,
    tier_assignment_started_at: at(-60 * DAY),
    status: 'active',
    start_date: at(-60 * DAY),
    end_date: at(10 * DAY),
    cancelled_at: null,
    cancellation_reason: null,
    source: 'revenuecat',
    provider_app_user_id: app(1),
    provider_entitlement_id: 'gogopass',
    provider_product_id: 'gogopass_monthly_thb_v2',
    provider_store: 'app_store',
    provider_management_url: 'https://billing.example.invalid/manage',
    provider_environment: 'production',
    provider_status: 'active',
    will_renew: true,
    original_purchase_at: at(-60 * DAY),
    last_verified_at: at(-10 * MINUTE),
    provider_observed_at: at(-DAY),
    provider_entitlement_periods: [],
    createdAt: SEEDED,
    updatedAt: SEEDED,
    ...fields,
  };
}

/** The row without the named keys (a raw insert would store `undefined` as null). */
function without(row: Row, ...keys: string[]): Row {
  const copy = { ...row };
  for (const key of keys) delete copy[key];
  return copy;
}

function permit(slot: number, fields: Row = {}): Row {
  return {
    _id: idOf(5, slot),
    slot,
    status: 'available',
    reconciliation_history: [],
    createdAt: SEEDED,
    updatedAt: SEEDED,
    ...fields,
  };
}

const ATTEMPT = 'aaaaaaaa-6404-4aaa-8aaa-000000000001';
const OTHER_ATTEMPT = 'aaaaaaaa-6404-4aaa-8aaa-000000000002';

/** A live reservation of `user` for `attempt`, until a day after the clock. */
const held = (
  user: Types.ObjectId,
  appUserId: string,
  attempt = ATTEMPT,
  until = at(DAY),
): Row => ({
  status: 'reserved',
  user_id: user,
  app_user_id: appUserId,
  reservation_attempt_id: attempt,
  reserved_until: until,
});

/** `user`'s activated seat under `appUserId`. */
const seat = (
  user: Types.ObjectId,
  appUserId: string,
  extra: Row = {},
): Row => ({
  status: 'activated',
  user_id: user,
  app_user_id: appUserId,
  activated_at: SEEDED,
  ...extra,
});

/** `user`'s purchase started a day before the clock under `appUserId`. */
const startedPurchase = (
  user: Types.ObjectId,
  appUserId: string,
  extra: Row = {},
): Row => ({
  status: 'purchase_started',
  user_id: user,
  app_user_id: appUserId,
  reservation_attempt_id: ATTEMPT,
  purchase_started_at: at(-DAY),
  ...extra,
});

/**
 * Eleven inactive looks, the last exactly 30 minutes ago, on a purchase
 * started exactly 72 hours ago: a lapsed sync of the member's own started
 * purchase releases it (y07).
 */
const ELEVEN_LOOKS: Row = {
  purchase_started_at: at(-72 * 60 * MINUTE),
  provider_inactive_observations: 11,
  last_provider_inactive_at: at(-30 * MINUTE),
  last_provider_status: 'expired',
};

/** A seat holder's RevenueCat id (synthetic members who are not in these steps). */
const seatApp = (group: number, n: number) =>
  `6404abcd-0000-4000-8000-${group}${String(n).padStart(11, '0')}`;

/** `count` slots activated by synthetic members who are not in these steps. */
function takenSlots(count: number, from = 1): Row[] {
  return Array.from({ length: count }, (_, n) =>
    permit(from + n, {
      status: 'activated',
      user_id: idOf(7, from + n),
      app_user_id: seatApp(1, from + n),
      activated_at: SEEDED,
    }),
  );
}

function quest(n: number, fields: Row = {}): Row {
  return {
    _id: idOf(6, n),
    title: `Synthetic quest ${n}`,
    publication_status: 'published',
    status: 'open',
    start_date: at(-30 * DAY),
    end_date: at(30 * DAY),
    reward_model: 'task_v2',
    tasks: [{ task_type: 'spend', enabled: true, points: 10, extra_point: 0 }],
    createdAt: SEEDED,
    updatedAt: SEEDED,
    ...fields,
  };
}

/** A quest GoGoPass is compatible with: in every step unless replaced. */
const COMPATIBLE_QUEST = quest(1);
/** A quest that blocks GoGoPass through one branch alone. */
const LEGACY = { reward_model: 'legacy_v1' };

function active(extra: Row = {}): RevenueCatEntitlementSnapshot {
  return {
    isActive: true,
    status: 'active',
    environment: 'production',
    productId: 'gogopass_monthly_thb_v2',
    store: 'app_store',
    managementUrl: 'https://billing.example.invalid/manage',
    willRenew: true,
    originalAppUserId: app(1),
    originalPurchaseAt: at(-DAY),
    purchasedAt: at(-DAY),
    expiresAt: at(29 * DAY),
    providerObservedAt: at(-MINUTE),
    ...extra,
  } as RevenueCatEntitlementSnapshot;
}

const lapsed = (extra: Row = {}) =>
  active({
    isActive: false,
    status: 'expired',
    expiresAt: at(-MINUTE),
    willRenew: false,
    ...extra,
  });

const NO_SUBSCRIPTION = {
  isActive: false,
  status: 'none',
  originalAppUserId: app(1),
  providerObservedAt: at(-MINUTE),
} as RevenueCatEntitlementSnapshot;

const INVALID = {
  isActive: false,
  status: 'invalid',
} as RevenueCatEntitlementSnapshot;

type StripeAnswers = {
  checkout: { url?: string | null } | Error;
  portal: { url: string } | null | Error;
  status: CustomerSubscriptionStatus | Error;
};

const stripeAnswers = (): StripeAnswers => ({
  checkout: { url: 'https://checkout.example.invalid/session/synthetic-0001' },
  portal: { url: 'https://billing.example.invalid/portal/synthetic-0001' },
  status: {
    enabled: true,
    status: 'active',
    currentPeriodEnd: '2026-12-15T00:00:00.000Z',
  },
});

const stripeLog = standInLog();
const revenuecatLog = standInLog();
const questLog = standInLog();
let stripe: StripeAnswers = stripeAnswers();
let snapshot: RevenueCatEntitlementSnapshot | Error = active();
const journal: QuestJournalState = { enabled: true, journal: 'required' };

/** An `undefined` input field is kept as a marker, as JSON would drop it. */
function shown(input: object): Row {
  return Object.fromEntries(
    Object.entries(input).map(([key, value]) => [
      key,
      value === undefined ? { $undefined: true } : value,
    ]),
  );
}

function answer<T>(call: string, input: object, value: T | Error): T {
  stripeLog.record({
    call,
    input: shown(input),
    ...(value instanceof Error ? { threw: value.message } : {}),
  });
  if (value instanceof Error) throw value;
  return value;
}

const stripeStandIn = {
  createCheckoutSession: async (input: CreateCheckoutSessionInput) =>
    answer('createCheckoutSession', input, stripe.checkout),
  createBillingPortalSession: async (input: CreateBillingPortalSessionInput) =>
    answer('createBillingPortalSession', input, stripe.portal),
  getSubscriptionStatus: async (input: {
    userId: string;
    customerEmail: string;
  }) => answer('getSubscriptionStatus', input, stripe.status),
};

const revenuecatStandIn = {
  getEntitlement: async (appUserId: string) => {
    revenuecatLog.record({
      call: 'getEntitlement',
      appUserId,
      ...(snapshot instanceof Error ? { threw: snapshot.message } : {}),
    });
    if (snapshot instanceof Error) throw snapshot;
    return snapshot;
  },
};

/** Who calls: a step names the member, the app reads it at each request. */
const caller: Record<string, unknown> = {};

const PERMITS = 'gogopass_enrollment_permits';

/** The variables both option factories read, all pinned per app. */
const UNSET_ENV: Record<string, undefined> = Object.fromEntries(
  [
    'STRIPE_BILLING_ENABLED',
    'NEXT_PUBLIC_FEATURE_STRIPE_BILLING',
    'CUSTOMER_FRONTEND_URL',
    'NEXT_PUBLIC_FRONTEND_URL',
    'STRIPE_PRICE_THB_MONTHLY',
    'STRIPE_PRICE_STARTER_MONTHLY',
    'STRIPE_PRICE_PLUS_MONTHLY',
    'STRIPE_PRICE_PRO_MONTHLY',
    'STRIPE_PRICE_THB_ANNUAL',
    'STRIPE_PRICE_STARTER_ANNUAL',
    'STRIPE_PRICE_STARTER_YEARLY',
    'STRIPE_PRICE_PLUS_YEARLY',
    'STRIPE_PRICE_PRO_YEARLY',
    'REVENUECAT_ENTITLEMENTS_ENABLED',
    'REVENUECAT_ENTITLEMENT_ID',
    'REVENUECAT_GOGOPASS_PURCHASE_OPENS_AT',
    'REVENUECAT_GOGOPASS_PILOT_USER_IDS',
    'REVENUECAT_GOGOPASS_TIER_ID',
    'REVENUECAT_GOGOPASS_PRODUCT_IDS',
    'REVENUECAT_ACCEPTED_ENVIRONMENT',
    'REVENUECAT_SECRET_API_KEY',
    'REVENUECAT_RESTORE_BEHAVIOR',
    'REVENUECAT_WEBHOOK_AUTHORIZATION',
    'REVENUECAT_WEBHOOK_HMAC_SECRET',
    'REVENUECAT_API_BASE_URL',
    'RAILWAY_ENVIRONMENT_NAME',
    'GOGOPASS_BILLING_LEDGER_ENABLED',
    'QUEST_TASK_V2_ENABLED',
  ].map((key) => [key, undefined]),
);

/** GoGoPass on: every variable its option factory requires, all synthetic. */
const GOGOPASS_ON = {
  REVENUECAT_ENTITLEMENTS_ENABLED: 'true',
  REVENUECAT_SECRET_API_KEY: 'recorded',
  REVENUECAT_GOGOPASS_PILOT_USER_IDS: PILOT,
  REVENUECAT_GOGOPASS_TIER_ID: TIER.toHexString(),
  REVENUECAT_GOGOPASS_PRODUCT_IDS:
    'gogopass_monthly_thb_v2,gogopass_annual_thb_v2',
  REVENUECAT_ACCEPTED_ENVIRONMENT: 'production',
  REVENUECAT_RESTORE_BEHAVIOR: 'keep_original',
  REVENUECAT_WEBHOOK_AUTHORIZATION: 'a'.repeat(32),
  REVENUECAT_WEBHOOK_HMAC_SECRET: '0'.repeat(64),
};

const ENV_ON = {
  ...UNSET_ENV,
  STRIPE_BILLING_ENABLED: 'true',
  CUSTOMER_FRONTEND_URL: 'https://shop.example.invalid/',
  STRIPE_PRICE_THB_MONTHLY: 'price_synthetic_thb_monthly',
  STRIPE_PRICE_STARTER_MONTHLY: 'price_synthetic_starter_monthly_unused',
  STRIPE_PRICE_PRO_MONTHLY: 'price_synthetic_pro_monthly',
  STRIPE_PRICE_STARTER_YEARLY: 'price_synthetic_starter_yearly',
  STRIPE_PRICE_PRO_YEARLY: 'price_synthetic_pro_yearly',
  ...GOGOPASS_ON,
  REVENUECAT_GOGOPASS_PURCHASE_OPENS_AT: OPENS_AT,
};

const ENV_OFF = {
  ...UNSET_ENV,
  REVENUECAT_GOGOPASS_PILOT_USER_IDS: PILOT,
  REVENUECAT_GOGOPASS_TIER_ID: TIER.toHexString(),
  REVENUECAT_GOGOPASS_PRODUCT_IDS:
    'gogopass_monthly_thb_v2,gogopass_annual_thb_v2',
};

const ENV_UNSCHEDULED = {
  ...UNSET_ENV,
  NEXT_PUBLIC_FEATURE_STRIPE_BILLING: 'yes',
  NEXT_PUBLIC_FRONTEND_URL: 'shop.example.invalid',
  STRIPE_PRICE_THB_MONTHLY: 'price_synthetic_thb_monthly',
  ...GOGOPASS_ON,
  REVENUECAT_ENTITLEMENT_ID: 'gogopass_synthetic',
};

type Around = (run: () => Promise<void>) => Promise<void>;

type Setup = {
  /** The caller's `sub` (default the pilot member); null sends none. */
  as?: Types.ObjectId | string | null;
  /** The whole caller instead of `{ sub }`. */
  user?: Row;
  /** Fields merged into the stored row of the member the step calls as. */
  memberFields?: Row;
  memberships?: Row[];
  permits?: Row[];
  quests?: Row[];
  /** The GoGoPass tier row; null stores none. */
  tier?: Row | null;
  journal?: QuestJournalState;
  snapshot?: RevenueCatEntitlementSnapshot | Error;
  stripe?: Partial<StripeAnswers>;
  /** The ids `randomUUID()` draws first. */
  uuids?: string[];
  now?: Date;
  around?: Around;
};

type Step = [string, RecordedRequest, Setup];

type App = {
  connection: () => Connection;
  rows: () => Connection;
  model: (name: string) => Model<unknown>;
};

const post = (path: string, body?: unknown): RecordedRequest => ({
  method: 'POST',
  path: `/customer-billing/${path}`,
  ...(body === undefined ? {} : { body }),
});
const checkout = (body: Row, key?: string): RecordedRequest => ({
  ...post('checkout', body),
  ...(key === undefined ? {} : { headers: { 'idempotency-key': key } }),
});
const portal = (body?: Row) => post('portal', body);
const subscription = (): RecordedRequest => ({
  method: 'GET',
  path: '/customer-billing/subscription',
});
const status = (): RecordedRequest => ({
  method: 'GET',
  path: '/customer-billing/gogopass',
});
const sync = () => post('gogopass/sync');
const reserve = (attemptId: unknown = ATTEMPT) =>
  post('gogopass/permit', { attemptId });
const release = (attemptId: unknown = ATTEMPT) =>
  post('gogopass/permit/release', { attemptId });
const start = (attemptId: unknown = ATTEMPT) =>
  post('gogopass/permit/start', { attemptId });

/** Boots one app and gives its steps the second connection and the models. */
function recordedBillingApp(
  name: string,
  env: Record<string, string | undefined>,
) {
  let rowsConnection: Connection | undefined;
  let appConnection: () => Connection = () => {
    throw new Error('the app is not started');
  };
  const rows = () => {
    if (!rowsConnection) throw new Error('the rows connection is not open');
    return rowsConnection;
  };
  const tiers = () =>
    appConnection().models.MembershipTier.collection.collectionName;
  const quests = () => appConnection().models.Quest.collection.collectionName;
  const { replay, connection } = useRecordedApp(name, baseMongoUri!, {
    modules: [CustomerBillingModule],
    guards: [FirebaseAuthGuard, TermsAcceptanceGuard, RateLimitGuard],
    user: caller,
    standIns: [
      [QuestTaskEngineModule, questTransactionsStandIn(questLog, journal)],
    ],
    providers: [
      [CUSTOMER_BILLING_PROVIDER as unknown as Type, stripeStandIn],
      [REVENUECAT_ENTITLEMENT_PROVIDER as unknown as Type, revenuecatStandIn],
    ],
    env,
    mongo: { monitorCommands: true },
    effects: {
      commands: wireCommandLog(
        () => appConnection(),
        () => [...READY_COLLECTIONS, tiers(), quests()],
        () => true,
      ),
      logs: everyLogLine(() => appConnection().name),
      users: insertedRowsSorted(
        changedRowsIn(asideAware(rows), 'users', { omitInsertedId: true }),
      ),
      memberships: insertedRowsSorted(
        changedRowsIn(asideAware(rows), 'memberships', {
          omitInsertedId: true,
        }),
      ),
      permits: insertedRowsSorted(
        changedRowsIn(asideAware(rows), PERMITS, { omitInsertedId: true }),
      ),
      stripe: stripeLog.source,
      revenuecat: revenuecatLog.source,
      quest: questLog.source,
    },
  });
  appConnection = connection;

  beforeAll(async () => {
    rowsConnection = await mongoose
      .createConnection(localMongoDatabaseUri(baseMongoUri!, connection().name))
      .asPromise();
    await buildIndexes(rowsConnection, READY_INDEXES);
  });
  afterAll(async () => {
    await rowsConnection?.close();
  });

  const billing: App = {
    connection: () => connection(),
    rows,
    model: (modelName) => connection().models[modelName] as Model<unknown>,
  };

  async function reset(collection: string, docs: Row[]): Promise<void> {
    await rows().collection(collection).deleteMany({});
    if (docs.length > 0) {
      await rows()
        .collection(collection)
        .insertMany(docs as never[]);
    }
  }

  async function prepare(setup: Setup): Promise<void> {
    for (const key of Object.keys(caller)) delete caller[key];
    if (setup.user) Object.assign(caller, setup.user);
    else if (setup.as !== null) {
      caller.sub =
        setup.as === undefined ? M.member.toHexString() : String(setup.as);
    }
    const callerId = String(caller.sub ?? caller.userId ?? '');
    await reset(
      'users',
      memberRows().map((row) =>
        String(row._id) === callerId ? { ...row, ...setup.memberFields } : row,
      ),
    );
    await reset('memberships', setup.memberships ?? []);
    await reset(tiers(), setup.tier === null ? [] : [setup.tier ?? tierRow()]);
    await reset(PERMITS, setup.permits ?? []);
    await reset(quests(), setup.quests ?? [COMPATIBLE_QUEST]);
    Object.assign(
      journal,
      setup.journal ?? { enabled: true, journal: 'required' },
    );
    snapshot = setup.snapshot ?? active();
    stripe = { ...stripeAnswers(), ...setup.stripe };
    const uuids = globalThis as unknown as {
      __customerBillingUuids?: string[];
      __customerBillingUuidCount?: number;
    };
    uuids.__customerBillingUuids = [...(setup.uuids ?? [])];
    uuids.__customerBillingUuidCount = 0;
    jest.setSystemTime(setup.now ?? NOW);
    pinObjectIds();
  }

  const run = async ([name, req, setup]: Step): Promise<void> => {
    await prepare(setup);
    const go = () => replay(name, req);
    await (setup.around ? setup.around(go) : go());
  };

  return { billing, run, tiers, quests };
}

/** Step helpers that need the running app. */
function failures(billing: App, tiers: () => string, quests: () => string) {
  const spying =
    (
      model: string,
      method: string,
      failing: number[],
      siblings?: { collections: () => string[]; count: number },
    ): Around =>
    async (go) => {
      const waiter = siblings
        ? commandsStartedOn(
            billing.connection(),
            siblings.collections(),
            siblings.count,
          )
        : undefined;
      const spy = rejectAtExec(
        billing.model(model),
        method,
        failing,
        waiter ? () => waiter.started : undefined,
      );
      try {
        await go();
      } finally {
        waiter?.stop();
        spy.mockRestore();
      }
    };
  return {
    spying,
    /** Another writer acts right before the `nth` call of `model.method`. */
    secondWriter:
      (
        model: string,
        method: string,
        nth: number,
        action: (rows: Connection) => Promise<void>,
      ): Around =>
      async (go) => {
        const spy = beforeCall(billing.model(model), method, nth, () =>
          action(billing.rows()),
        );
        try {
          await go();
        } finally {
          spy.mockRestore();
        }
      },
    failingReads:
      (collection: () => string): Around =>
      (go) =>
        withFailingReads(billing.rows(), collection(), go),
    refused:
      (collection: string, refusedRow: Row): Around =>
      (go) =>
        withRefusedWrites(billing.rows(), collection, refusedRow, go),
    indexMissing:
      (indexName: string): Around =>
      (go) =>
        withIndexChanged(billing.rows(), READY_INDEXES, indexName, null, go),
    collectionAway:
      (collection: string): Around =>
      (go) =>
        withCollectionAway(billing.rows(), collection, go),
    /** The four reads `toStatus` starts together, but the failing one. */
    statusSiblings: () => ({
      collections: () => [PERMITS, tiers(), quests()],
      count: 3,
    }),
    /** The three reads `assertPurchaseReady` starts together, but the failing one. */
    purchaseSiblings: () => ({
      collections: () => ['memberships', tiers(), quests()],
      count: 2,
    }),
  };
}

const KEY_8 = 'abcdefgh';
const KEY_128 = 'k'.repeat(128);

describeLocalMongo(
  'customer billing routes, recorded responses (#6404 Part 1)',
  () => {
    jest.setTimeout(120_000);

    describe('billing and GoGoPass on', () => {
      const { billing, run, tiers, quests } = recordedBillingApp(
        'customer-billing',
        ENV_ON,
      );
      const f = failures(billing, tiers, quests);

      const steps: Step[] = [
        // ---------------- POST /customer-billing/checkout ----------------
        [
          'c01-checkout-starter-month-with-no-key-takes-the-shared-thb-price',
          checkout({ tier: 'starter', interval: 'month' }),
          {},
        ],
        [
          'c02-checkout-with-a-valid-key-hands-the-key-to-the-provider',
          checkout({ tier: 'starter', interval: 'month' }, 'aaaa_bbbb-0002'),
          {},
        ],
        [
          'c03-checkout-with-an-empty-key-sends-no-key',
          checkout({ tier: 'starter', interval: 'month' }, ''),
          {},
        ],
        [
          'c04-checkout-key-of-eight-characters-is-accepted',
          checkout({ tier: 'starter', interval: 'month' }, KEY_8),
          {},
        ],
        [
          'c05-checkout-key-of-seven-characters-is-refused-before-any-read',
          checkout({ tier: 'starter', interval: 'month' }, KEY_8.slice(1)),
          {},
        ],
        [
          'c06-checkout-key-of-128-characters-is-accepted',
          checkout({ tier: 'starter', interval: 'month' }, KEY_128),
          {},
        ],
        [
          'c07-checkout-key-of-129-characters-is-refused',
          checkout({ tier: 'starter', interval: 'month' }, `${KEY_128}k`),
          {},
        ],
        [
          'c08-checkout-key-with-a-dot-is-refused',
          checkout({ tier: 'starter', interval: 'month' }, 'synthetic.attempt'),
          {},
        ],
        [
          'c09-checkout-in-thai-builds-thai-return-urls',
          checkout({ tier: 'plus', interval: 'month', locale: 'th' }),
          {},
        ],
        [
          'c10-checkout-in-english-builds-english-return-urls',
          checkout({ tier: 'plus', interval: 'month', locale: 'en' }),
          {},
        ],
        [
          'c11-checkout-starter-year-falls-back-to-the-yearly-price',
          checkout({ tier: 'starter', interval: 'year' }),
          {},
        ],
        [
          'c12-checkout-plus-year-with-no-price-answers-503-and-logs-the-plan',
          checkout({ tier: 'plus', interval: 'year' }),
          {},
        ],
        [
          'c13-checkout-pro-month-takes-the-pro-monthly-price',
          checkout({ tier: 'pro', interval: 'month' }),
          {},
        ],
        [
          'c14-checkout-pro-year-takes-the-pro-yearly-price',
          checkout({ tier: 'pro', interval: 'year' }),
          {},
        ],
        [
          'c15-checkout-unknown-tier-is-refused',
          checkout({ tier: 'gold', interval: 'month' }),
          {},
        ],
        [
          'c16-checkout-unknown-interval-is-refused',
          checkout({ tier: 'starter', interval: 'week' }),
          {},
        ],
        [
          'c17-checkout-unknown-locale-is-refused',
          checkout({ tier: 'starter', interval: 'month', locale: 'vi' }),
          {},
        ],
        [
          'c18-checkout-unknown-field-is-refused',
          checkout({ tier: 'starter', interval: 'month', coupon: 'x' }),
          {},
        ],
        [
          'c19-checkout-member-email-is-trimmed-for-the-provider',
          checkout({ tier: 'starter', interval: 'month' }),
          { as: M.spacedEmail },
        ],
        [
          'c20-checkout-member-without-email-answers-401',
          checkout({ tier: 'starter', interval: 'month' }),
          { as: M.noEmail },
        ],
        [
          'c21-checkout-member-with-a-blank-email-answers-401',
          checkout({ tier: 'starter', interval: 'month' }),
          { as: M.blankEmail },
        ],
        [
          'c22-checkout-unknown-member-answers-401',
          checkout({ tier: 'starter', interval: 'month' }),
          { as: M.unknown },
        ],
        [
          'c23-checkout-subject-not-an-objectid-answers-401-user-not-found',
          checkout({ tier: 'starter', interval: 'month' }),
          { as: 'not-an-object-id' },
        ],
        [
          'c24-checkout-member-read-fails-answers-401-user-not-found',
          checkout({ tier: 'starter', interval: 'month' }),
          { around: f.failingReads(() => 'users') },
        ],
        [
          'c25-checkout-without-a-subject-answers-401',
          checkout({ tier: 'starter', interval: 'month' }),
          { as: null },
        ],
        [
          'c26-checkout-subject-given-as-userid-is-used',
          checkout({ tier: 'starter', interval: 'month' }),
          { user: { userId: M.member.toHexString() } },
        ],
        [
          'c27-checkout-provider-answers-no-url-answers-500',
          checkout({ tier: 'starter', interval: 'month' }),
          { stripe: { checkout: { url: null } } },
        ],
        [
          'c28-checkout-provider-throws-answers-500',
          checkout({ tier: 'starter', interval: 'month' }),
          { stripe: { checkout: new Error('stripe stand-in refused') } },
        ],
        // ---------------- POST /customer-billing/portal ----------------
        ['p01-portal-with-no-body-returns-to-the-english-page', portal(), {}],
        ['p02-portal-in-thai', portal({ locale: 'th' }), {}],
        ['p03-portal-in-english', portal({ locale: 'en' }), {}],
        ['p04-portal-unknown-locale-is-refused', portal({ locale: 'vi' }), {}],
        [
          'p05-portal-provider-finds-no-customer-answers-404',
          portal(),
          { stripe: { portal: null } },
        ],
        [
          'p06-portal-member-without-email-answers-401',
          portal(),
          { as: M.noEmail },
        ],
        ['p07-portal-unknown-member-answers-401', portal(), { as: M.unknown }],
        [
          'p08-portal-member-read-fails-answers-401-user-not-found',
          portal(),
          { around: f.failingReads(() => 'users') },
        ],
        [
          'p09-portal-provider-throws-answers-500',
          portal(),
          { stripe: { portal: new Error('stripe stand-in refused') } },
        ],
        // ---------------- GET /customer-billing/subscription ----------------
        [
          's01-subscription-is-the-providers-answer-for-the-member',
          subscription(),
          {},
        ],
        [
          's02-subscription-member-email-is-trimmed-for-the-provider',
          subscription(),
          { as: M.spacedEmail },
        ],
        [
          's03-subscription-member-without-email-is-email-required',
          subscription(),
          { as: M.noEmail },
        ],
        [
          's04-subscription-member-with-a-blank-email-is-email-required',
          subscription(),
          { as: M.blankEmail },
        ],
        [
          's05-subscription-unknown-member-answers-401',
          subscription(),
          { as: M.unknown },
        ],
        [
          's06-subscription-subject-not-an-objectid-answers-401',
          subscription(),
          { as: 'not-an-object-id' },
        ],
        [
          's07-subscription-member-read-fails-answers-401',
          subscription(),
          { around: f.failingReads(() => 'users') },
        ],
        [
          's08-subscription-provider-throws-answers-500',
          subscription(),
          { stripe: { status: new Error('stripe stand-in refused') } },
        ],
        [
          's09-subscription-without-a-subject-answers-401',
          subscription(),
          { as: null },
        ],
        // ---------------- GET /customer-billing/gogopass ----------------
        [
          'g01-status-of-a-member-with-an-id-and-nothing-else-is-open',
          status(),
          {},
        ],
        [
          'g02-status-draws-an-id-for-a-member-without-one',
          status(),
          { as: M.noId },
        ],
        [
          'g03-status-draws-an-id-for-a-member-whose-id-is-empty-text',
          status(),
          { as: M.emptyId },
        ],
        [
          'g04-status-draws-an-id-for-a-member-whose-id-is-null',
          status(),
          { as: M.nullId },
        ],
        [
          'g05-status-id-drawn-is-held-by-another-account-and-is-drawn-again',
          status(),
          { as: M.noId, uuids: [app(12)] },
        ],
        [
          'g06-status-id-drawn-three-times-held-elsewhere-answers-503',
          status(),
          { as: M.noId, uuids: [app(12), app(12), app(12)] },
        ],
        [
          'g07-status-id-write-refused-by-the-store-answers-500',
          status(),
          {
            as: M.noId,
            around: f.refused('users', {
              revenuecat_app_user_id: { $type: 'string' },
            }),
          },
        ],
        [
          'g08-status-of-an-active-member-is-active-with-its-details',
          status(),
          {
            memberships: [membership(M.member)],
            permits: [
              permit(1, {
                status: 'activated',
                user_id: M.member,
                app_user_id: app(1),
                activated_at: SEEDED,
              }),
            ],
          },
        ],
        [
          'g09-status-of-an-ended-membership-is-expired',
          status(),
          {
            memberships: [
              membership(M.member, { status: 'expired', end_date: at(-DAY) }),
            ],
          },
        ],
        [
          'g10-status-with-a-manual-membership-says-manual-membership-conflict',
          status(),
          { memberships: [membership(M.member, { source: 'admin' })] },
        ],
        [
          'g11-status-of-a-member-outside-the-pilot-says-pilot-not-invited',
          status(),
          { as: M.outside },
        ],
        [
          'g12-status-with-the-tier-switched-off-says-tier-unavailable',
          status(),
          { tier: tierRow({ is_active: false }) },
        ],
        [
          'g13-status-with-no-tier-row-says-tier-unavailable',
          status(),
          { tier: null },
        ],
        [
          'g14-status-a-minute-before-purchases-open-says-purchase-not-open',
          status(),
          { now: new Date('2026-11-15T03:59:00.000Z') },
        ],
        [
          'g15-status-at-the-opening-instant-is-open',
          status(),
          { now: new Date(OPENS_AT) },
        ],
        [
          'g16-status-with-quest-v2-off-says-quest-incompatible',
          status(),
          { journal: { enabled: false, journal: 'required' } },
        ],
        [
          'g17-status-when-the-journal-is-not-required-says-quest-incompatible',
          status(),
          { journal: { enabled: true, journal: 'not-required' } },
        ],
        [
          'g18-status-when-the-journal-cannot-be-verified-says-quest-incompatible',
          status(),
          { journal: { enabled: true, journal: 'unverified' } },
        ],
        [
          'g19-status-with-a-quest-not-on-task-v2-says-quest-incompatible',
          status(),
          { quests: [COMPATIBLE_QUEST, quest(2, LEGACY)] },
        ],
        [
          'g20-status-with-a-quest-scored-live-says-quest-incompatible',
          status(),
          {
            quests: [
              COMPATIBLE_QUEST,
              quest(2, { provisional_scoring: { state: 'live' } }),
            ],
          },
        ],
        [
          'g21-status-with-a-quest-scoring-frozen-says-quest-incompatible',
          status(),
          {
            quests: [
              COMPATIBLE_QUEST,
              quest(2, { provisional_scoring: { state: 'frozen' } }),
            ],
          },
        ],
        [
          'g22-status-with-a-brand-purchase-task-with-points-says-quest-incompatible',
          status(),
          {
            quests: [
              COMPATIBLE_QUEST,
              quest(2, {
                tasks: [
                  { task_type: 'brand_purchase', enabled: true, points: 5 },
                ],
              }),
            ],
          },
        ],
        [
          'g23-status-with-a-brand-purchase-task-with-extra-points-says-quest-incompatible',
          status(),
          {
            quests: [
              COMPATIBLE_QUEST,
              quest(2, {
                tasks: [
                  {
                    task_type: 'brand_purchase',
                    points: 0,
                    extra_point: 3,
                  },
                ],
              }),
            ],
          },
        ],
        [
          'g24-status-ignores-a-draft-quest-not-on-task-v2',
          status(),
          {
            quests: [
              COMPATIBLE_QUEST,
              quest(2, { ...LEGACY, publication_status: 'draft' }),
            ],
          },
        ],
        [
          'g25-status-ignores-a-closed-quest-not-on-task-v2',
          status(),
          {
            quests: [
              COMPATIBLE_QUEST,
              quest(2, { ...LEGACY, status: 'close' }),
            ],
          },
        ],
        [
          'g26-status-ignores-a-quest-not-on-task-v2-that-ended-a-millisecond-ago',
          status(),
          {
            quests: [
              COMPATIBLE_QUEST,
              quest(2, { ...LEGACY, end_date: at(-1) }),
            ],
          },
        ],
        [
          'g27-status-counts-a-quest-not-on-task-v2-that-ends-now',
          status(),
          {
            quests: [COMPATIBLE_QUEST, quest(2, { ...LEGACY, end_date: NOW })],
          },
        ],
        [
          'g28-status-ignores-a-switched-off-brand-purchase-task',
          status(),
          {
            quests: [
              COMPATIBLE_QUEST,
              quest(2, {
                tasks: [
                  { task_type: 'brand_purchase', enabled: false, points: 5 },
                ],
              }),
            ],
          },
        ],
        [
          'g29-status-ignores-points-on-another-task-type',
          status(),
          {
            quests: [
              COMPATIBLE_QUEST,
              quest(2, {
                tasks: [
                  {
                    task_type: 'spend',
                    enabled: true,
                    points: 5,
                    extra_point: 5,
                  },
                ],
              }),
            ],
          },
        ],
        [
          'g30-status-ignores-a-brand-purchase-task-with-no-points',
          status(),
          {
            quests: [
              COMPATIBLE_QUEST,
              quest(2, {
                tasks: [
                  {
                    task_type: 'brand_purchase',
                    enabled: true,
                    points: 0,
                    extra_point: 0,
                  },
                ],
              }),
            ],
          },
        ],
        [
          'g31-status-with-99-seats-taken-is-open',
          status(),
          { permits: takenSlots(99) },
        ],
        [
          'g32-status-with-100-seats-taken-says-pilot-capacity-reached',
          status(),
          { permits: takenSlots(100) },
        ],
        [
          'g33-status-counts-a-live-reservation-and-a-started-purchase-as-seats',
          status(),
          {
            permits: [
              ...takenSlots(98),
              permit(99, held(idOf(7, 99), seatApp(2, 99))),
              permit(100, {
                status: 'purchase_started',
                user_id: idOf(7, 100),
                app_user_id: seatApp(2, 100),
                reservation_attempt_id: OTHER_ATTEMPT,
                purchase_started_at: at(-DAY),
              }),
            ],
          },
        ],
        [
          'g34-status-does-not-count-a-reservation-ending-now-or-a-free-slot',
          status(),
          {
            // 99 seats: counting either decoy would make it 100, full.
            permits: [
              ...takenSlots(99),
              permit(
                100,
                held(idOf(7, 100), seatApp(2, 100), OTHER_ATTEMPT, NOW),
              ),
              permit(101),
            ],
          },
        ],
        [
          'g35-status-with-a-live-reservation-of-its-own-is-open-when-full',
          status(),
          {
            permits: [...takenSlots(99), permit(100, held(M.member, app(1)))],
          },
        ],
        [
          'g36-status-with-a-started-purchase-says-reconciliation-pending',
          status(),
          {
            permits: [
              permit(1, {
                status: 'purchase_started',
                user_id: M.member,
                app_user_id: app(1),
                reservation_attempt_id: ATTEMPT,
                purchase_started_at: at(-DAY),
              }),
            ],
          },
        ],
        ['g37-status-unknown-member-answers-401', status(), { as: M.unknown }],
        [
          'g38-status-switched-off-member-answers-401',
          status(),
          { as: M.disabled },
        ],
        [
          'g39-status-member-pending-deletion-answers-401',
          status(),
          { as: M.pending },
        ],
        ['g40-status-erased-member-answers-401', status(), { as: M.erased }],
        [
          'g41-status-subject-not-an-objectid-answers-401-with-no-member-read',
          status(),
          { as: 'not-an-object-id' },
        ],
        ['g42-status-without-a-subject-answers-401', status(), { as: null }],
        [
          'g43-status-with-the-permit-slot-index-missing-answers-503',
          status(),
          { around: f.indexMissing('uniq_gogopass_permit_slot') },
        ],
        [
          'g44-status-with-the-benefit-redemption-collection-missing-answers-503',
          status(),
          { around: f.collectionAway('gogopass_benefit_redemptions') },
        ],
        [
          'g45-status-when-listing-the-webhook-inbox-indexes-fails-answers-503',
          status(),
          { around: f.failingReads(() => 'revenuecat_webhook_inbox') },
        ],
        [
          'g46-status-member-read-fails-answers-500',
          status(),
          { around: f.spying('User', 'findById', [1]) },
        ],
        [
          'g47-status-membership-read-fails-answers-500',
          status(),
          { around: f.spying('Membership', 'findOne', [1]) },
        ],
        [
          'g48-status-seat-count-fails-answers-500',
          status(),
          {
            around: f.spying(
              'GoGoPassEnrollmentPermit',
              'countDocuments',
              [1],
              f.statusSiblings(),
            ),
          },
        ],
        [
          'g49-status-permit-read-fails-answers-500',
          status(),
          {
            around: f.spying(
              'GoGoPassEnrollmentPermit',
              'findOne',
              [1],
              f.statusSiblings(),
            ),
          },
        ],
        [
          'g50-status-tier-read-fails-answers-500',
          status(),
          { around: f.failingReads(tiers) },
        ],
        [
          'g51-status-quest-count-fails-answers-500',
          status(),
          { around: f.failingReads(quests) },
        ],
        [
          'g52-status-of-a-member-listed-in-upper-case-is-in-the-pilot',
          status(),
          { as: M.other },
        ],
        [
          'g53-status-membership-of-a-product-off-the-list-is-not-active',
          status(),
          {
            memberships: [
              membership(M.member, {
                provider_product_id: 'gogopass_weekly_synthetic',
              }),
            ],
          },
        ],
        [
          'g54-status-membership-of-the-sandbox-is-not-active',
          status(),
          {
            memberships: [
              membership(M.member, { provider_environment: 'sandbox' }),
            ],
          },
        ],
        [
          'g55-status-membership-of-another-entitlement-is-not-active',
          status(),
          {
            memberships: [
              membership(M.member, {
                provider_entitlement_id: 'gogopass_other',
              }),
            ],
          },
        ],
        [
          'g56-status-membership-ending-now-is-not-active',
          status(),
          { memberships: [membership(M.member, { end_date: NOW })] },
        ],
        [
          'g57-status-cancelled-membership-is-not-active',
          status(),
          { memberships: [membership(M.member, { status: 'cancelled' })] },
        ],
        [
          'g58-status-membership-with-benefits-ended-is-active-without-benefits',
          status(),
          {
            memberships: [
              membership(M.member, { benefits_terminated_at: at(-DAY) }),
            ],
          },
        ],
        [
          'g59-status-verified-exactly-a-day-ago-has-no-benefits',
          status(),
          {
            memberships: [membership(M.member, { last_verified_at: at(-DAY) })],
          },
        ],
        [
          'g60-status-verified-a-day-less-a-millisecond-ago-has-benefits',
          status(),
          {
            memberships: [
              membership(M.member, { last_verified_at: at(-DAY + 1) }),
            ],
          },
        ],
        [
          'g61-status-verified-a-millisecond-from-now-has-no-benefits',
          status(),
          { memberships: [membership(M.member, { last_verified_at: at(1) })] },
        ],
        [
          'g62-status-with-no-entitlement-period-covering-now-has-no-benefits',
          status(),
          {
            memberships: [
              membership(M.member, {
                provider_entitlement_periods: [
                  {
                    start_date: at(-60 * DAY),
                    end_date: at(-DAY),
                    tier_id: TIER,
                    entitlement_id: 'gogopass',
                    product_id: 'gogopass_monthly_thb_v2',
                    environment: 'production',
                  },
                ],
              }),
            ],
          },
        ],
        [
          'g63-status-id-set-by-another-request-before-the-draw-is-used',
          status(),
          {
            as: M.noId,
            around: f.secondWriter('User', 'findOneAndUpdate', 1, (rows) =>
              rows
                .collection('users')
                .updateOne(
                  { _id: M.noId },
                  { $set: { revenuecat_app_user_id: app(70) } },
                )
                .then(() => undefined),
            ),
          },
        ],
        [
          'g64-status-active-membership-without-a-provider-status-says-active',
          status(),
          {
            memberships: [without(membership(M.member), 'provider_status')],
          },
        ],
        [
          'g65-status-ignores-another-members-membership',
          status(),
          { memberships: [membership(M.other, { source: 'admin' })] },
        ],
        // The id claim re-checks eligibility in its own filter: each step
        // flags the member right before the claim, one guard at a time.
        [
          'g66-status-id-draw-misses-a-member-disabled-before-it-and-answers-401',
          status(),
          {
            as: M.noId,
            around: f.secondWriter('User', 'findOneAndUpdate', 1, (rows) =>
              rows
                .collection('users')
                .updateOne({ _id: M.noId }, { $set: { disabled: true } })
                .then(() => undefined),
            ),
          },
        ],
        [
          'g67-status-id-draw-misses-a-member-marked-pending-deletion-before-it-and-answers-401',
          status(),
          {
            as: M.noId,
            around: f.secondWriter('User', 'findOneAndUpdate', 1, (rows) =>
              rows
                .collection('users')
                .updateOne(
                  { _id: M.noId },
                  { $set: { deletion_requested_at: at(-MINUTE) } },
                )
                .then(() => undefined),
            ),
          },
        ],
        [
          'g68-status-id-draw-misses-a-member-erased-before-it-and-answers-401',
          status(),
          {
            as: M.noId,
            around: f.secondWriter('User', 'findOneAndUpdate', 1, (rows) =>
              rows
                .collection('users')
                .updateOne(
                  { _id: M.noId },
                  { $set: { anonymized_at: at(-MINUTE) } },
                )
                .then(() => undefined),
            ),
          },
        ],
        // ---------------- POST /customer-billing/gogopass/sync ----------------
        [
          'y01-sync-of-a-purchase-activates-the-started-permit-and-writes-the-membership',
          sync(),
          {
            permits: [
              permit(1, {
                status: 'purchase_started',
                user_id: M.member,
                app_user_id: app(1),
                reservation_attempt_id: ATTEMPT,
                purchase_started_at: at(-DAY),
              }),
            ],
          },
        ],
        [
          'y02-sync-of-a-renewal-keeps-the-assignment-start',
          sync(),
          {
            memberships: [membership(M.member, { end_date: at(-DAY) })],
            permits: [
              permit(1, {
                status: 'activated',
                user_id: M.member,
                app_user_id: app(1),
                activated_at: SEEDED,
              }),
            ],
          },
        ],
        [
          'y03-sync-after-a-gap-starts-a-new-assignment',
          sync(),
          {
            memberships: [
              membership(M.member, { end_date: at(-DAY - 6 * MINUTE) }),
            ],
            permits: [
              permit(1, {
                status: 'activated',
                user_id: M.member,
                app_user_id: app(1),
                activated_at: SEEDED,
              }),
            ],
          },
        ],
        [
          'y04-sync-of-an-older-snapshot-keeps-the-stored-membership',
          sync(),
          {
            memberships: [membership(M.member, { provider_observed_at: NOW })],
          },
        ],
        [
          'y05-sync-of-a-lapsed-snapshot-expires-the-membership',
          sync(),
          { snapshot: lapsed(), memberships: [membership(M.member)] },
        ],
        [
          'y06-sync-of-a-lapsed-snapshot-counts-an-inactive-look-at-a-started-purchase',
          sync(),
          {
            snapshot: lapsed(),
            permits: [
              permit(1, {
                status: 'purchase_started',
                user_id: M.member,
                app_user_id: app(1),
                reservation_attempt_id: ATTEMPT,
                purchase_started_at: at(-DAY),
              }),
            ],
          },
        ],
        [
          'y07-sync-twelfth-inactive-look-releases-the-started-purchase',
          sync(),
          {
            snapshot: lapsed(),
            permits: [
              permit(1, {
                status: 'purchase_started',
                user_id: M.member,
                app_user_id: app(1),
                reservation_attempt_id: ATTEMPT,
                purchase_started_at: at(-72 * 60 * MINUTE),
                provider_inactive_observations: 11,
                last_provider_inactive_at: at(-30 * MINUTE),
                last_provider_status: 'expired',
              }),
            ],
          },
        ],
        [
          'y08-sync-inactive-look-within-thirty-minutes-is-not-counted',
          sync(),
          {
            snapshot: lapsed(),
            permits: [
              permit(1, {
                status: 'purchase_started',
                user_id: M.member,
                app_user_id: app(1),
                reservation_attempt_id: ATTEMPT,
                purchase_started_at: at(-72 * 60 * MINUTE),
                provider_inactive_observations: 11,
                last_provider_inactive_at: at(-30 * MINUTE + 1),
                last_provider_status: 'expired',
              }),
            ],
          },
        ],
        [
          'y09-sync-eleven-looks-but-a-purchase-under-72-hours-old-is-counted-not-released',
          sync(),
          {
            snapshot: lapsed(),
            permits: [
              permit(1, {
                status: 'purchase_started',
                user_id: M.member,
                app_user_id: app(1),
                reservation_attempt_id: ATTEMPT,
                purchase_started_at: at(-72 * 60 * MINUTE + 1),
                provider_inactive_observations: 11,
                last_provider_inactive_at: at(-30 * MINUTE),
                last_provider_status: 'expired',
              }),
            ],
          },
        ],
        [
          'y10-sync-ten-looks-is-counted-not-released',
          sync(),
          {
            snapshot: lapsed(),
            permits: [
              permit(1, {
                status: 'purchase_started',
                user_id: M.member,
                app_user_id: app(1),
                reservation_attempt_id: ATTEMPT,
                purchase_started_at: at(-72 * 60 * MINUTE),
                provider_inactive_observations: 10,
                last_provider_inactive_at: at(-30 * MINUTE),
                last_provider_status: 'expired',
              }),
            ],
          },
        ],
        [
          'y11-sync-inactive-look-leaves-another-members-started-purchase',
          sync(),
          {
            snapshot: lapsed(),
            permits: [
              permit(1, {
                status: 'purchase_started',
                user_id: M.other,
                app_user_id: app(1),
                reservation_attempt_id: ATTEMPT,
                purchase_started_at: at(-DAY),
              }),
            ],
          },
        ],
        [
          'y12-sync-of-no-subscription-with-no-membership-clears-the-badge',
          sync(),
          {
            snapshot: NO_SUBSCRIPTION,
            memberFields: { membership_tier: 'gogopass' },
          },
        ],
        [
          'y13-sync-of-an-invalid-answer-answers-503',
          sync(),
          { snapshot: INVALID },
        ],
        [
          'y14-sync-of-a-sandbox-purchase-answers-503',
          sync(),
          { snapshot: active({ environment: 'sandbox' }) },
        ],
        [
          'y15-sync-of-a-product-off-the-list-answers-503',
          sync(),
          { snapshot: active({ productId: 'gogopass_weekly_synthetic' }) },
        ],
        [
          'y16-sync-with-a-manual-membership-answers-409',
          sync(),
          { memberships: [membership(M.member, { source: 'admin' })] },
        ],
        [
          'y17-sync-of-a-purchase-with-the-tier-switched-off-answers-503',
          sync(),
          { tier: tierRow({ is_active: false }) },
        ],
        [
          'y18-sync-of-a-purchase-without-a-started-permit-answers-409',
          sync(),
          {},
        ],
        [
          'y19-sync-of-a-purchase-with-an-activated-permit-writes-no-permit',
          sync(),
          {
            permits: [
              permit(1, {
                status: 'activated',
                user_id: M.member,
                app_user_id: app(1),
                activated_at: SEEDED,
              }),
            ],
          },
        ],
        [
          'y20-sync-membership-write-misses-a-membership-with-benefits-ended-and-reads-it-back',
          sync(),
          {
            memberships: [
              membership(M.member, { benefits_terminated_at: at(-DAY) }),
            ],
            permits: [
              permit(1, {
                status: 'activated',
                user_id: M.member,
                app_user_id: app(1),
                activated_at: SEEDED,
              }),
            ],
          },
        ],
        [
          'y21-sync-lapsed-snapshot-expiry-misses-a-membership-with-benefits-ended-and-reads-it-back',
          sync(),
          {
            snapshot: lapsed(),
            memberships: [
              membership(M.member, { benefits_terminated_at: at(-DAY) }),
            ],
          },
        ],
        [
          'y22-sync-membership-write-refused-by-the-store-answers-500',
          sync(),
          {
            permits: [
              permit(1, {
                status: 'activated',
                user_id: M.member,
                app_user_id: app(1),
                activated_at: SEEDED,
              }),
            ],
            around: f.refused('memberships', { source: 'revenuecat' }),
          },
        ],
        [
          'y23-sync-permit-activation-refused-by-the-store-answers-500',
          sync(),
          {
            permits: [
              permit(1, {
                status: 'purchase_started',
                user_id: M.member,
                app_user_id: app(1),
                reservation_attempt_id: ATTEMPT,
                purchase_started_at: at(-DAY),
              }),
            ],
            around: f.refused(PERMITS, { status: 'activated' }),
          },
        ],
        [
          'y24-sync-badge-write-refused-by-the-store-answers-500',
          sync(),
          {
            permits: [
              permit(1, {
                status: 'activated',
                user_id: M.member,
                app_user_id: app(1),
                activated_at: SEEDED,
              }),
            ],
            around: f.refused('users', { membership_tier: 'gogopass' }),
          },
        ],
        [
          'y25-sync-inactive-look-refused-by-the-store-answers-500',
          sync(),
          {
            snapshot: lapsed(),
            permits: [
              permit(1, {
                status: 'purchase_started',
                user_id: M.member,
                app_user_id: app(1),
                reservation_attempt_id: ATTEMPT,
                purchase_started_at: at(-DAY),
              }),
            ],
            around: f.refused(PERMITS, {
              provider_inactive_observations: { $exists: true },
            }),
          },
        ],
        [
          'y26-sync-expiry-write-refused-by-the-store-answers-500',
          sync(),
          {
            snapshot: lapsed(),
            memberships: [membership(M.member)],
            around: f.refused('memberships', { status: 'expired' }),
          },
        ],
        [
          'y27-sync-membership-read-fails-answers-500',
          sync(),
          { around: f.spying('Membership', 'findOne', [1]) },
        ],
        [
          'y28-sync-provider-fails-answers-500',
          sync(),
          { snapshot: new Error('revenuecat stand-in refused') },
        ],
        [
          'y29-sync-draws-an-id-before-asking-the-provider',
          sync(),
          { as: M.noId, snapshot: NO_SUBSCRIPTION },
        ],
        ['y30-sync-unknown-member-answers-401', sync(), { as: M.unknown }],
        [
          'y31-sync-with-the-permit-slot-index-missing-answers-503',
          sync(),
          { around: f.indexMissing('uniq_gogopass_permit_slot') },
        ],
        [
          'y32-sync-activation-permit-read-fails-answers-500',
          sync(),
          {
            permits: [
              permit(1, {
                status: 'purchase_started',
                user_id: M.member,
                app_user_id: app(1),
                reservation_attempt_id: ATTEMPT,
                purchase_started_at: at(-DAY),
              }),
            ],
            around: f.spying('GoGoPassEnrollmentPermit', 'findOne', [1]),
          },
        ],
        [
          'y33-sync-purchase-tier-read-fails-answers-500',
          sync(),
          { around: f.failingReads(tiers) },
        ],
        [
          'y34-sync-of-no-subscription-ends-a-membership-without-provider-details-now',
          sync(),
          {
            snapshot: NO_SUBSCRIPTION,
            memberships: [
              without(
                membership(M.member),
                'provider_entitlement_id',
                'provider_environment',
                'provider_product_id',
                'provider_entitlement_periods',
              ),
            ],
          },
        ],
        [
          'y35-sync-of-no-subscription-keeps-the-stored-periods-of-a-membership-without-provider-details',
          sync(),
          {
            snapshot: NO_SUBSCRIPTION,
            memberships: [
              without(
                membership(M.member, {
                  provider_entitlement_periods: [
                    {
                      start_date: at(-60 * DAY),
                      end_date: at(10 * DAY),
                      tier_id: TIER,
                      entitlement_id: 'gogopass',
                      product_id: 'gogopass_monthly_thb_v2',
                      environment: 'production',
                    },
                  ],
                }),
                'provider_entitlement_id',
                'provider_environment',
                'provider_product_id',
              ),
            ],
          },
        ],
        [
          'y36-sync-of-a-purchase-with-no-purchase-times-or-renewal-flag-starts-now',
          sync(),
          {
            snapshot: active({
              purchasedAt: undefined,
              originalPurchaseAt: undefined,
              willRenew: undefined,
            }),
            permits: [
              permit(1, {
                status: 'activated',
                user_id: M.member,
                app_user_id: app(1),
                activated_at: SEEDED,
              }),
            ],
          },
        ],
        [
          'y37-sync-renewal-of-a-membership-without-an-assignment-start-keeps-its-start-date',
          sync(),
          {
            memberships: [
              without(
                membership(M.member, { end_date: at(-DAY) }),
                'tier_assignment_started_at',
              ),
            ],
            permits: [
              permit(1, {
                status: 'activated',
                user_id: M.member,
                app_user_id: app(1),
                activated_at: SEEDED,
              }),
            ],
          },
        ],
        [
          'y38-sync-lapsed-membership-turned-manual-before-the-expiry-write-answers-409',
          sync(),
          {
            snapshot: lapsed(),
            memberships: [membership(M.member)],
            around: f.secondWriter(
              'Membership',
              'findOneAndUpdate',
              1,
              (rows) =>
                rows
                  .collection('memberships')
                  .updateOne(
                    { user_id: M.member },
                    { $set: { source: 'admin' } },
                  )
                  .then(() => undefined),
            ),
          },
        ],
        [
          'y39-sync-ignores-another-members-manual-membership',
          sync(),
          {
            memberships: [membership(M.other, { source: 'admin' })],
            permits: [
              permit(1, {
                status: 'activated',
                user_id: M.member,
                app_user_id: app(1),
                activated_at: SEEDED,
              }),
            ],
          },
        ],
        [
          'y40-sync-of-a-lapsed-snapshot-takes-its-product-for-a-membership-without-provider-details',
          sync(),
          {
            snapshot: lapsed(),
            memberships: [
              without(
                membership(M.member),
                'provider_entitlement_id',
                'provider_environment',
                'provider_product_id',
                'provider_entitlement_periods',
              ),
            ],
          },
        ],
        [
          'y41-sync-renewal-replaces-the-open-period-and-keeps-an-older-period-of-another-product',
          sync(),
          {
            memberships: [
              membership(M.member, {
                end_date: at(-DAY),
                provider_entitlement_periods: [
                  {
                    start_date: at(-60 * DAY),
                    end_date: at(-DAY),
                    tier_id: TIER,
                    entitlement_id: 'gogopass',
                    product_id: 'gogopass_monthly_thb_v2',
                    environment: 'production',
                  },
                  {
                    start_date: at(-120 * DAY),
                    end_date: at(-60 * DAY),
                    tier_id: TIER,
                    entitlement_id: 'gogopass',
                    product_id: 'gogopass_annual_thb_v2',
                    environment: 'production',
                  },
                ],
              }),
            ],
            permits: [
              permit(1, {
                status: 'activated',
                user_id: M.member,
                app_user_id: app(1),
                activated_at: SEEDED,
              }),
            ],
          },
        ],
        [
          'y42-sync-badge-write-misses-when-another-request-changed-the-members-revenuecat-id',
          sync(),
          {
            permits: [
              permit(1, {
                status: 'activated',
                user_id: M.member,
                app_user_id: app(1),
                activated_at: SEEDED,
              }),
            ],
            around: f.secondWriter('User', 'findOneAndUpdate', 1, (rows) =>
              rows
                .collection('users')
                .updateOne(
                  { _id: M.member },
                  { $set: { revenuecat_app_user_id: app(71) } },
                )
                .then(() => undefined),
            ),
          },
        ],
        // The permit activation write: a permit that differs from the member's
        // started purchase in one clause each (status, member, app id).
        [
          'y43-sync-of-a-purchase-with-only-a-reservation-answers-409',
          sync(),
          { permits: [permit(1, held(M.member, app(1)))] },
        ],
        [
          'y44-sync-of-a-purchase-leaves-another-members-started-purchase-under-the-same-app-id-and-answers-409',
          sync(),
          { permits: [permit(1, startedPurchase(M.other, app(1)))] },
        ],
        [
          'y45-sync-of-a-purchase-started-under-another-app-id-answers-409',
          sync(),
          { permits: [permit(1, startedPurchase(M.member, app(70)))] },
        ],
        // The membership write: another member's RevenueCat membership, and an
        // observation another writer stores right before the write (newer,
        // then at the snapshot's own instant).
        [
          'y46-sync-of-a-purchase-leaves-another-members-revenuecat-membership',
          sync(),
          {
            memberships: [
              membership(M.other, { provider_app_user_id: app(12) }),
            ],
            permits: [permit(1, startedPurchase(M.member, app(1)))],
          },
        ],
        [
          'y47-sync-membership-write-misses-a-newer-observation-stored-before-it',
          sync(),
          {
            memberships: [membership(M.member)],
            permits: [permit(1, seat(M.member, app(1)))],
            around: f.secondWriter(
              'Membership',
              'findOneAndUpdate',
              1,
              (rows) =>
                rows
                  .collection('memberships')
                  .updateOne(
                    { user_id: M.member },
                    {
                      $set: {
                        provider_observed_at: NOW,
                        end_date: at(5 * DAY),
                      },
                    },
                  )
                  .then(() => undefined),
            ),
          },
        ],
        [
          'y48-sync-membership-write-takes-an-observation-stored-at-the-same-instant',
          sync(),
          {
            memberships: [membership(M.member)],
            permits: [permit(1, seat(M.member, app(1)))],
            around: f.secondWriter(
              'Membership',
              'findOneAndUpdate',
              1,
              (rows) =>
                rows
                  .collection('memberships')
                  .updateOne(
                    { user_id: M.member },
                    {
                      $set: {
                        provider_observed_at: at(-MINUTE),
                        end_date: at(5 * DAY),
                      },
                    },
                  )
                  .then(() => undefined),
            ),
          },
        ],
        // The badge write re-checks the member in its own filter: the member
        // is marked pending deletion right before it.
        [
          'y49-sync-badge-write-misses-a-member-marked-pending-deletion-before-it',
          sync(),
          {
            permits: [permit(1, seat(M.member, app(1)))],
            around: f.secondWriter('User', 'findOneAndUpdate', 1, (rows) =>
              rows
                .collection('users')
                .updateOne(
                  { _id: M.member },
                  { $set: { deletion_requested_at: at(-MINUTE) } },
                )
                .then(() => undefined),
            ),
          },
        ],
        // The activated read before the activation write: a seat that differs
        // from the member's in one clause.
        [
          'y50-sync-of-a-purchase-with-a-seat-activated-under-another-app-id-answers-409',
          sync(),
          { permits: [permit(1, seat(M.member, app(70)))] },
        ],
        [
          'y51-sync-of-a-purchase-with-another-members-seat-under-the-same-app-id-answers-409',
          sync(),
          { permits: [permit(1, seat(M.other, app(1)))] },
        ],
        // The membership write at each call site: the purchase upsert and the
        // expiry write, one clause each.
        [
          'y52-sync-membership-turned-manual-before-the-purchase-write-answers-409',
          sync(),
          {
            memberships: [membership(M.member)],
            permits: [permit(1, seat(M.member, app(1)))],
            around: f.secondWriter(
              'Membership',
              'findOneAndUpdate',
              1,
              (rows) =>
                rows
                  .collection('memberships')
                  .updateOne(
                    { user_id: M.member },
                    { $set: { source: 'admin' } },
                  )
                  .then(() => undefined),
            ),
          },
        ],
        [
          'y53-sync-of-a-purchase-rewrites-a-membership-with-no-observation-time',
          sync(),
          {
            memberships: [
              without(membership(M.member), 'provider_observed_at'),
            ],
            permits: [permit(1, seat(M.member, app(1)))],
          },
        ],
        [
          'y54-sync-of-a-lapsed-snapshot-expires-a-membership-with-no-observation-time',
          sync(),
          {
            snapshot: lapsed(),
            memberships: [
              without(membership(M.member), 'provider_observed_at'),
            ],
          },
        ],
        [
          'y55-sync-of-a-lapsed-snapshot-leaves-another-members-revenuecat-membership',
          sync(),
          {
            snapshot: lapsed(),
            memberships: [
              membership(M.other, { provider_app_user_id: app(12) }),
              membership(M.member),
            ],
          },
        ],
        [
          'y56-sync-expiry-write-misses-a-newer-observation-stored-before-it',
          sync(),
          {
            snapshot: lapsed(),
            memberships: [membership(M.member)],
            around: f.secondWriter(
              'Membership',
              'findOneAndUpdate',
              1,
              (rows) =>
                rows
                  .collection('memberships')
                  .updateOne(
                    { user_id: M.member },
                    {
                      $set: {
                        provider_observed_at: NOW,
                        end_date: at(5 * DAY),
                      },
                    },
                  )
                  .then(() => undefined),
            ),
          },
        ],
        [
          'y57-sync-expiry-write-takes-an-observation-stored-at-the-same-instant',
          sync(),
          {
            snapshot: lapsed(),
            memberships: [membership(M.member)],
            around: f.secondWriter(
              'Membership',
              'findOneAndUpdate',
              1,
              (rows) =>
                rows
                  .collection('memberships')
                  .updateOne(
                    { user_id: M.member },
                    {
                      $set: {
                        provider_observed_at: at(-MINUTE),
                        end_date: at(5 * DAY),
                      },
                    },
                  )
                  .then(() => undefined),
            ),
          },
        ],
        // The badge write's other guards (y42 and y49 pin the RevenueCat id
        // and the pending deletion): one change each right before the write.
        [
          'y58-sync-badge-write-misses-a-member-disabled-before-it',
          sync(),
          {
            permits: [permit(1, seat(M.member, app(1)))],
            around: f.secondWriter('User', 'findOneAndUpdate', 1, (rows) =>
              rows
                .collection('users')
                .updateOne({ _id: M.member }, { $set: { disabled: true } })
                .then(() => undefined),
            ),
          },
        ],
        [
          'y59-sync-badge-write-misses-a-member-erased-before-it',
          sync(),
          {
            permits: [permit(1, seat(M.member, app(1)))],
            around: f.secondWriter('User', 'findOneAndUpdate', 1, (rows) =>
              rows
                .collection('users')
                .updateOne(
                  { _id: M.member },
                  { $set: { anonymized_at: at(-MINUTE) } },
                )
                .then(() => undefined),
            ),
          },
        ],
        [
          'y60-sync-badge-write-leaves-another-member-who-took-the-revenuecat-id-before-it',
          sync(),
          {
            permits: [permit(1, seat(M.member, app(1)))],
            around: f.secondWriter('User', 'findOneAndUpdate', 1, (rows) =>
              rows
                .collection('users')
                .updateOne(
                  { _id: M.member },
                  { $set: { revenuecat_app_user_id: app(71) } },
                )
                .then(() =>
                  rows
                    .collection('users')
                    .updateOne(
                      { _id: M.other },
                      { $set: { revenuecat_app_user_id: app(1) } },
                    ),
                )
                .then(() => undefined),
            ),
          },
        ],
        // The release after inactive looks and the inactive look: a permit
        // that differs in one clause of their shared identity, and a last look
        // stored as null.
        [
          'y61-sync-twelfth-inactive-look-leaves-a-started-purchase-under-another-app-id',
          sync(),
          {
            snapshot: lapsed(),
            permits: [
              permit(1, startedPurchase(M.member, app(70), ELEVEN_LOOKS)),
            ],
          },
        ],
        [
          'y62-sync-twelfth-inactive-look-leaves-another-members-started-purchase-under-the-same-app-id',
          sync(),
          {
            snapshot: lapsed(),
            permits: [
              permit(1, startedPurchase(M.other, app(1), ELEVEN_LOOKS)),
            ],
          },
        ],
        [
          'y63-sync-twelfth-inactive-look-leaves-a-seat-that-carries-eleven-looks',
          sync(),
          {
            snapshot: lapsed(),
            permits: [permit(1, seat(M.member, app(1), ELEVEN_LOOKS))],
          },
        ],
        [
          'y64-sync-inactive-look-counts-a-started-purchase-whose-last-look-is-stored-as-null',
          sync(),
          {
            snapshot: lapsed(),
            permits: [
              permit(
                1,
                startedPurchase(M.member, app(1), {
                  last_provider_inactive_at: null,
                }),
              ),
            ],
          },
        ],
        // ---------------- POST /customer-billing/gogopass/permit ----------------
        ['v01-reserve-takes-slot-one', reserve(), {}],
        [
          'v02-reserve-same-attempt-again-answers-the-held-reservation',
          reserve(),
          { permits: [permit(1, held(M.member, app(1)))] },
        ],
        [
          'v03-reserve-another-attempt-while-one-is-held-answers-409',
          reserve(OTHER_ATTEMPT),
          { permits: [permit(1, held(M.member, app(1)))] },
        ],
        [
          'v04-reserve-with-an-activated-permit-answers-it',
          reserve(),
          {
            permits: [
              permit(1, {
                status: 'activated',
                user_id: M.member,
                app_user_id: app(1),
                activated_at: SEEDED,
              }),
            ],
          },
        ],
        [
          'v05-reserve-same-attempt-with-a-started-purchase-answers-it',
          reserve(),
          {
            permits: [
              permit(1, {
                status: 'purchase_started',
                user_id: M.member,
                app_user_id: app(1),
                reservation_attempt_id: ATTEMPT,
                purchase_started_at: at(-DAY),
              }),
            ],
          },
        ],
        [
          'v06-reserve-another-attempt-with-a-started-purchase-answers-409',
          reserve(OTHER_ATTEMPT),
          {
            permits: [
              permit(1, {
                status: 'purchase_started',
                user_id: M.member,
                app_user_id: app(1),
                reservation_attempt_id: ATTEMPT,
                purchase_started_at: at(-DAY),
              }),
            ],
          },
        ],
        [
          'v07-reserve-after-its-own-reservation-ended-skips-slots-it-cannot-hold-and-takes-its-own',
          reserve(OTHER_ATTEMPT),
          {
            permits: [
              permit(1),
              permit(2),
              permit(3, held(M.member, app(1), ATTEMPT, at(-MINUTE))),
            ],
          },
        ],
        [
          'v08-reserve-passes-a-taken-slot-and-takes-the-next-free-one',
          reserve(),
          {
            permits: [
              permit(1, {
                status: 'activated',
                user_id: M.other,
                app_user_id: app(12),
                activated_at: SEEDED,
              }),
              permit(2),
            ],
          },
        ],
        [
          'v09-reserve-takes-a-slot-whose-reservation-ended-now',
          reserve(),
          { permits: [permit(1, held(M.other, app(12), OTHER_ATTEMPT, NOW))] },
        ],
        [
          'v10-reserve-passes-a-reservation-ending-a-millisecond-later',
          reserve(),
          {
            permits: [
              permit(1, held(M.other, app(12), OTHER_ATTEMPT, at(1))),
              permit(2),
            ],
          },
        ],
        [
          'v11-reserve-with-every-slot-taken-answers-409-pilot-full',
          reserve(),
          { permits: takenSlots(100) },
        ],
        [
          'v12-reserve-outside-the-pilot-answers-403',
          reserve(),
          { as: M.outside },
        ],
        [
          'v13-reserve-with-a-manual-membership-answers-409',
          reserve(),
          { memberships: [membership(M.member, { source: 'admin' })] },
        ],
        [
          'v14-reserve-with-the-tier-switched-off-answers-503',
          reserve(),
          { tier: tierRow({ is_active: false }) },
        ],
        [
          'v15-reserve-a-minute-before-purchases-open-answers-503',
          reserve(),
          { now: new Date('2026-11-15T03:59:00.000Z') },
        ],
        [
          'v16-reserve-with-quest-incompatible-answers-503',
          reserve(),
          { quests: [COMPATIBLE_QUEST, quest(2, LEGACY)] },
        ],
        [
          'v17-reserve-attempt-not-a-uuid-v4-is-refused',
          reserve('aaaaaaaa-6404-1aaa-8aaa-000000000001'),
          {},
        ],
        [
          'v18-reserve-without-an-attempt-is-refused',
          post('gogopass/permit', {}),
          {},
        ],
        [
          'v19-reserve-unknown-member-answers-401',
          reserve(),
          { as: M.unknown },
        ],
        [
          'v20-reserve-with-the-permit-slot-index-missing-answers-503',
          reserve(),
          { around: f.indexMissing('uniq_gogopass_permit_slot') },
        ],
        [
          'v21-reserve-slot-write-refused-by-the-store-answers-500',
          reserve(),
          { around: f.refused(PERMITS, { status: 'reserved' }) },
        ],
        [
          'v22-reserve-permit-read-fails-answers-500',
          reserve(),
          { around: f.spying('GoGoPassEnrollmentPermit', 'findOne', [1]) },
        ],
        [
          'v23-reserve-attempt-in-upper-case-is-stored-in-lower-case',
          reserve(ATTEMPT.toUpperCase()),
          {},
        ],
        [
          'v24-reserve-again-with-the-upper-case-attempt-it-holds-answers-409',
          reserve(ATTEMPT.toUpperCase()),
          { permits: [permit(1, held(M.member, app(1)))] },
        ],
        [
          'v25-reserve-draws-an-id-for-a-member-without-one',
          reserve(),
          { as: M.noId },
        ],
        [
          'v26-reserve-membership-read-fails-answers-500',
          reserve(),
          {
            around: f.spying(
              'Membership',
              'findOne',
              [1],
              f.purchaseSiblings(),
            ),
          },
        ],
        [
          'v27-reserve-tier-read-fails-answers-500',
          reserve(),
          { around: f.failingReads(tiers) },
        ],
        [
          'v28-reserve-quest-count-fails-answers-500',
          reserve(),
          { around: f.failingReads(quests) },
        ],
        [
          'v29-reserve-own-permit-read-after-a-taken-slot-fails-answers-500',
          reserve(),
          {
            permits: [
              permit(1, {
                status: 'activated',
                user_id: M.other,
                app_user_id: app(12),
                activated_at: SEEDED,
              }),
              permit(2),
            ],
            around: f.spying('GoGoPassEnrollmentPermit', 'findOne', [2]),
          },
        ],
        [
          'v30-reserve-loses-slot-one-to-its-own-activation-and-answers-the-activated-permit',
          reserve(),
          {
            around: f.secondWriter(
              'GoGoPassEnrollmentPermit',
              'findOneAndUpdate',
              1,
              (rows) =>
                rows
                  .collection(PERMITS)
                  .insertOne(
                    permit(50, {
                      status: 'activated',
                      user_id: M.member,
                      app_user_id: app(1),
                      activated_at: NOW,
                    }) as never,
                  )
                  .then(() => undefined),
            ),
          },
        ],
        [
          'v31-reserve-loses-slot-one-to-the-same-attempt-and-answers-that-reservation',
          reserve(),
          {
            around: f.secondWriter(
              'GoGoPassEnrollmentPermit',
              'findOneAndUpdate',
              1,
              (rows) =>
                rows
                  .collection(PERMITS)
                  .insertOne(permit(50, held(M.member, app(1))) as never)
                  .then(() => undefined),
            ),
          },
        ],
        [
          'v32-reserve-loses-slot-one-to-another-attempt-and-answers-409',
          reserve(),
          {
            around: f.secondWriter(
              'GoGoPassEnrollmentPermit',
              'findOneAndUpdate',
              1,
              (rows) =>
                rows
                  .collection(PERMITS)
                  .insertOne(
                    permit(50, held(M.member, app(1), OTHER_ATTEMPT)) as never,
                  )
                  .then(() => undefined),
            ),
          },
        ],
        [
          'v33-reserve-ignores-another-members-manual-membership',
          reserve(),
          { memberships: [membership(M.other, { source: 'admin' })] },
        ],
        // The slot write's own clauses: the slot number (slot 3 is stored
        // before slot 2), and the status of the ended-reservation branch (no
        // write today leaves a reservation time on a seat).
        [
          'v34-reserve-takes-the-lowest-free-slot-whatever-order-the-slots-are-stored-in',
          reserve(),
          {
            permits: [permit(1, seat(M.other, app(12))), permit(3), permit(2)],
          },
        ],
        [
          'v35-reserve-passes-a-seat-that-carries-an-ended-reservation-time',
          reserve(),
          {
            permits: [
              permit(1, seat(M.other, app(12), { reserved_until: at(-DAY) })),
              permit(2),
            ],
          },
        ],
        // ---------------- POST /customer-billing/gogopass/permit/release ----------------
        [
          'w01-release-a-held-reservation-frees-the-slot',
          release(),
          { permits: [permit(1, held(M.member, app(1)))] },
        ],
        ['w02-release-with-nothing-held-answers-false', release(), {}],
        [
          'w03-release-another-attempt-answers-false',
          release(OTHER_ATTEMPT),
          { permits: [permit(1, held(M.member, app(1)))] },
        ],
        [
          'w04-release-a-started-purchase-answers-false',
          release(),
          {
            permits: [
              permit(1, {
                status: 'purchase_started',
                user_id: M.member,
                app_user_id: app(1),
                reservation_attempt_id: ATTEMPT,
                purchase_started_at: at(-DAY),
              }),
            ],
          },
        ],
        [
          'w05-release-another-members-reservation-of-the-same-attempt-answers-false',
          release(),
          { permits: [permit(1, held(M.other, app(12)))] },
        ],
        [
          'w06-release-a-reservation-that-ended-frees-it',
          release(),
          { permits: [permit(1, held(M.member, app(1), ATTEMPT, at(-DAY)))] },
        ],
        [
          'w07-release-attempt-in-upper-case-frees-the-lower-case-reservation',
          release(ATTEMPT.toUpperCase()),
          { permits: [permit(1, held(M.member, app(1)))] },
        ],
        [
          'w08-release-of-a-member-outside-the-pilot-frees-it',
          release(),
          { as: M.outside, permits: [permit(1, held(M.outside, app(5)))] },
        ],
        [
          'w09-release-attempt-not-a-uuid-is-refused',
          release('not-a-uuid'),
          {},
        ],
        [
          'w10-release-unknown-member-answers-401',
          release(),
          { as: M.unknown },
        ],
        [
          'w11-release-member-without-an-id-draws-none-and-answers-false',
          release(),
          { as: M.noId },
        ],
        [
          'w12-release-with-the-permit-slot-index-missing-answers-503',
          release(),
          { around: f.indexMissing('uniq_gogopass_permit_slot') },
        ],
        [
          'w13-release-write-refused-by-the-store-answers-500',
          release(),
          {
            permits: [permit(1, held(M.member, app(1)))],
            around: f.refused(PERMITS, { status: 'available' }),
          },
        ],
        [
          'w14-release-member-read-fails-answers-500',
          release(),
          { around: f.spying('User', 'findById', [1]) },
        ],
        // ---------------- POST /customer-billing/gogopass/permit/start ----------------
        [
          't01-start-a-held-reservation-starts-the-purchase',
          start(),
          { permits: [permit(1, held(M.member, app(1)))] },
        ],
        [
          't02-start-a-reservation-ending-now-answers-409',
          start(),
          { permits: [permit(1, held(M.member, app(1), ATTEMPT, NOW))] },
        ],
        [
          't03-start-a-reservation-ending-a-millisecond-later-starts-it',
          start(),
          { permits: [permit(1, held(M.member, app(1), ATTEMPT, at(1)))] },
        ],
        [
          't04-start-another-attempt-answers-409',
          start(OTHER_ATTEMPT),
          { permits: [permit(1, held(M.member, app(1)))] },
        ],
        [
          't05-start-another-members-reservation-answers-409',
          start(),
          { permits: [permit(1, held(M.other, app(1)))] },
        ],
        [
          't06-start-a-reservation-under-another-app-id-answers-409',
          start(),
          { permits: [permit(1, held(M.member, app(50)))] },
        ],
        [
          't07-start-a-free-slot-carrying-the-same-ids-answers-409',
          start(),
          {
            permits: [
              permit(1, { ...held(M.member, app(1)), status: 'available' }),
            ],
          },
        ],
        [
          't08-start-an-already-started-purchase-answers-409',
          start(),
          {
            permits: [
              permit(1, {
                status: 'purchase_started',
                user_id: M.member,
                app_user_id: app(1),
                reservation_attempt_id: ATTEMPT,
                purchase_started_at: at(-DAY),
              }),
            ],
          },
        ],
        ['t09-start-outside-the-pilot-answers-403', start(), { as: M.outside }],
        [
          't10-start-a-minute-before-purchases-open-answers-503',
          start(),
          {
            now: new Date('2026-11-15T03:59:00.000Z'),
            permits: [permit(1, held(M.member, app(1)))],
          },
        ],
        [
          't11-start-with-the-tier-switched-off-answers-503',
          start(),
          {
            tier: tierRow({ is_active: false }),
            permits: [permit(1, held(M.member, app(1)))],
          },
        ],
        [
          't12-start-with-a-manual-membership-answers-409',
          start(),
          {
            memberships: [membership(M.member, { source: 'admin' })],
            permits: [permit(1, held(M.member, app(1)))],
          },
        ],
        [
          't13-start-with-quest-incompatible-answers-503',
          start(),
          {
            journal: { enabled: false, journal: 'required' },
            permits: [permit(1, held(M.member, app(1)))],
          },
        ],
        ['t14-start-attempt-not-a-uuid-is-refused', start('not-a-uuid'), {}],
        ['t15-start-unknown-member-answers-401', start(), { as: M.unknown }],
        [
          't16-start-with-the-permit-slot-index-missing-answers-503',
          start(),
          { around: f.indexMissing('uniq_gogopass_permit_slot') },
        ],
        [
          't17-start-write-refused-by-the-store-answers-500',
          start(),
          {
            permits: [permit(1, held(M.member, app(1)))],
            around: f.refused(PERMITS, { status: 'purchase_started' }),
          },
        ],
        [
          't18-start-attempt-in-upper-case-starts-the-lower-case-reservation',
          start(ATTEMPT.toUpperCase()),
          { permits: [permit(1, held(M.member, app(1)))] },
        ],
      ];

      // Three values per row: a two-value row would hand jest's `done` to the third.
      it.each(steps)('%s', (name, req, setup) => run([name, req, setup]));
    });

    describe('billing and GoGoPass off', () => {
      const { billing, run, tiers, quests } = recordedBillingApp(
        'customer-billing-off',
        ENV_OFF,
      );
      const f = failures(billing, tiers, quests);
      const steps: Step[] = [
        [
          'b01-checkout-with-billing-off-answers-403',
          checkout({ tier: 'starter', interval: 'month' }),
          {},
        ],
        [
          'b02-checkout-with-billing-off-checks-the-body-first',
          checkout({ tier: 'gold', interval: 'month' }),
          {},
        ],
        [
          'b03-checkout-with-billing-off-checks-the-key-first',
          checkout({ tier: 'starter', interval: 'month' }, 'short'),
          {},
        ],
        ['b04-portal-with-billing-off-answers-403', portal(), {}],
        [
          'b05-portal-with-billing-off-checks-the-locale-first',
          portal({ locale: 'vi' }),
          {},
        ],
        [
          'b06-subscription-with-billing-off-is-disabled-with-no-read',
          subscription(),
          {},
        ],
        [
          'b07-status-off-of-an-active-member-is-active-with-its-management-link',
          status(),
          { memberships: [membership(M.member)] },
        ],
        [
          'b08-status-off-of-a-member-without-a-membership-is-not-active',
          status(),
          {},
        ],
        [
          'b09-status-off-ignores-a-manual-membership',
          status(),
          { memberships: [membership(M.member, { source: 'admin' })] },
        ],
        [
          'b10-status-off-of-an-ended-membership-is-not-active',
          status(),
          {
            memberships: [
              membership(M.member, { status: 'expired', end_date: at(-DAY) }),
            ],
          },
        ],
        [
          'b11-status-off-membership-ending-now-is-not-active',
          status(),
          { memberships: [membership(M.member, { end_date: NOW })] },
        ],
        [
          'b12-status-off-cancelled-membership-still-ending-later-is-not-active',
          status(),
          { memberships: [membership(M.member, { status: 'cancelled' })] },
        ],
        [
          'b13-status-off-membership-without-a-management-link-has-none',
          status(),
          {
            memberships: [
              without(membership(M.member), 'provider_management_url'),
            ],
          },
        ],
        [
          'b14-status-off-unknown-member-answers-401',
          status(),
          { as: M.unknown },
        ],
        [
          'b15-status-off-of-a-member-without-an-id-draws-none',
          status(),
          { as: M.noId },
        ],
        [
          'b16-status-off-member-read-fails-answers-500',
          status(),
          { around: f.spying('User', 'findById', [1]) },
        ],
        [
          'b17-status-off-membership-read-fails-answers-500',
          status(),
          { around: f.spying('Membership', 'findOne', [1]) },
        ],
        [
          'b18-sync-off-answers-the-status-without-the-provider',
          sync(),
          { memberships: [membership(M.member)] },
        ],
        ['b19-reserve-off-answers-503', reserve(), {}],
        ['b20-start-off-answers-503', start(), {}],
        [
          'b21-release-off-still-checks-the-indexes-and-frees-the-slot',
          release(),
          { permits: [permit(1, held(M.member, app(1)))] },
        ],
        [
          'b22-release-off-with-the-permit-slot-index-missing-answers-503',
          release(),
          { around: f.indexMissing('uniq_gogopass_permit_slot') },
        ],
        [
          'b23-status-off-of-another-members-membership-is-not-active',
          status(),
          { memberships: [membership(M.other)] },
        ],
      ];
      it.each(steps)('%s', (name, req, setup) => run([name, req, setup]));
    });

    describe('GoGoPass on with no purchase schedule', () => {
      const { run } = recordedBillingApp(
        'customer-billing-unscheduled',
        ENV_UNSCHEDULED,
      );
      const steps: Step[] = [
        [
          'u01-status-with-no-purchase-schedule-has-no-opening-time',
          status(),
          {},
        ],
        [
          'u02-status-under-a-custom-entitlement-does-not-count-a-gogopass-membership',
          status(),
          { memberships: [membership(M.member)] },
        ],
        [
          'u03-reserve-with-no-purchase-schedule-reserves',
          reserve(),
          { now: new Date('2026-11-15T03:59:00.000Z') },
        ],
        [
          'u04-checkout-through-the-public-flag-adds-https-to-the-frontend-host',
          checkout({ tier: 'starter', interval: 'month' }),
          {},
        ],
        [
          'u05-checkout-plus-month-without-a-plus-price-takes-the-shared-thb-price',
          checkout({ tier: 'plus', interval: 'month' }),
          {},
        ],
        [
          'u06-checkout-pro-month-with-no-price-answers-503',
          checkout({ tier: 'pro', interval: 'month' }),
          {},
        ],
      ];
      it.each(steps)('%s', (name, req, setup) => run([name, req, setup]));
    });
  },
);
