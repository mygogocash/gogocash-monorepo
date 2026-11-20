import path from 'node:path';

import { Logger, type Type } from '@nestjs/common';
import { MongooseModule, getConnectionToken } from '@nestjs/mongoose';
import { Test, type TestingModule } from '@nestjs/testing';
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
  checkEveryStepReplayed,
  jestRunFilter,
} from 'src/test-support/recorded-boot';
import { changedRowsIn } from 'src/test-support/recorded-rows';
import { recordedServiceCalls } from 'src/test-support/recorded-service-call';

import { CustomerBillingModule } from './customer-billing.module';
import { CUSTOMER_BILLING_PROVIDER } from './customer-billing.types';
import { GoGoPassBillingLedgerDataModule } from './gogopass-billing-ledger-data.module';
import { GoGoPassBillingLedgerService } from './gogopass-billing-ledger.service';
import { GoGoPassBillingMemberDataService } from './gogopass-billing-member-data.service';
import { GoGoPassIndexReadinessService } from './gogopass-index-readiness.service';
import { REVENUECAT_ENTITLEMENT_PROVIDER } from './revenuecat.types';
import {
  READY_COLLECTIONS,
  READY_INDEXES,
  buildIndexes,
  commandsStartedOn,
  everyLogLine,
  idOf,
  pinObjectIds,
  questTransactionsStandIn,
  rejectAtExec,
  settle,
  standInLog,
  withCollectionAway,
  withFailingReads,
  withIndexChanged,
  withRefusedWrites,
  wireCommandLog,
  type IndexSpec,
  type Row,
} from './testing/recording-kit';

/**
 * #6404 Part 1. Three services of `customer-billing` that no route of the
 * folder reaches alone, recorded by service call on today's code, before any
 * of them moves behind the data-access layer:
 * - `GoGoPassIndexReadinessService.assertReady`, the raw `indexes()` read of
 *   the five GoGoPass collections that closes every GoGoPass write with a 503;
 * - `GoGoPassBillingLedgerService.recordWebhookEvent`, the ledger writer the
 *   RevenueCat webhook calls (its raw `indexes()` read, cached for five
 *   minutes, the member read and the insert);
 * - `GoGoPassBillingMemberDataService`, the member reads of the ledger (the
 *   admin member page and the PDPA export).
 *
 * The services come from the real modules through Nest, so a move that adds
 * a constructor dependency inside those modules replays these files without
 * editing this spec. The webhook route, the entitlement refresh and the
 * customer entitlement service are other Parts. The Stripe and RevenueCat
 * providers and the Quest journal are stand-ins that none of these calls
 * reaches (each throws if called).
 *
 * The database has a fixed name, so a server error message that names a
 * namespace repeats; it is dropped before and after. Every Date is frozen at
 * 12:00 on 15 Nov 2026 in Bangkok, every instant passed in is absolute, and
 * every step sets up the rows, indexes and cache it needs, so steps run alone
 * and in any order. Commands are the whole wire command without the session
 * fields; rows are read through a second connection, so only the code under
 * record is in the command log. Every value is synthetic.
 */
const RECORDED_AT = new Date('2026-11-15T05:00:00.000Z');
const DATABASE = 'recorded_customer_billing_services_6404';
const LEDGER = 'gogopass_billing_events';
const RECORDINGS = path.join(
  __dirname,
  '../test-support/recorded/customer-billing-services',
);

const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

/** The ledger's four indexes as its migration builds them today, written out. */
const LEDGER_INDEXES: readonly IndexSpec[] = [
  {
    collection: LEDGER,
    key: { event_id: 1 },
    options: { name: 'uniq_gogopass_billing_event_id', unique: true },
  },
  {
    collection: LEDGER,
    key: { store: 1, store_transaction_id: 1, event_type: 1 },
    options: {
      name: 'uniq_gogopass_billing_store_transaction_event',
      unique: true,
      partialFilterExpression: {
        event_type: {
          $in: ['initial', 'renewal', 'refund', 'refund_reversed'],
        },
      },
    },
  },
  {
    collection: LEDGER,
    key: { user_id: 1, event_type: 1, observed_at: 1 },
    options: {
      name: 'gogopass_billing_user_events',
      partialFilterExpression: { user_id: { $type: 'objectId' } },
    },
  },
  {
    collection: LEDGER,
    key: { app_user_id: 1 },
    options: {
      name: 'gogopass_billing_app_user',
      partialFilterExpression: { app_user_id: { $type: 'string' } },
    },
  },
];

/**
 * RevenueCat app user ids: synthetic and UUID-shaped like the minted ones,
 * with letters, so an upper-case spelling differs from the stored one.
 */
const app = (n: number) =>
  `6404abcd-0000-4000-8000-${String(n).padStart(12, '0')}`;

const MEMBER = idOf(1, 1);
const ALIAS_MEMBER = idOf(1, 2);
const PENDING_MEMBER = idOf(1, 3);
const ERASED_MEMBER = idOf(1, 4);
const TWIN_A = idOf(1, 5);
const TWIN_B = idOf(1, 6);
const TEXT_ID_MEMBER = 'synthetic-text-id-member';
const NULL_DELETION_MEMBER = idOf(1, 8);
const OTHER_MEMBER = idOf(1, 9);
const NO_APP_MEMBER = idOf(1, 10);
const BLANK_APP_MEMBER = idOf(1, 11);
const UNKNOWN_MEMBER = idOf(1, 99);

const SEEDED = new Date('2026-11-01T00:00:00.000Z');

/** Every member row the ledger and member-data steps read. */
function memberRows(): Row[] {
  const base = (id: unknown, n: number, extra: Row = {}): Row => ({
    _id: id,
    email: `member.${n}@example.invalid`,
    createdAt: SEEDED,
    updatedAt: SEEDED,
    ...extra,
  });
  return [
    base(MEMBER, 1, { revenuecat_app_user_id: app(1) }),
    base(ALIAS_MEMBER, 2, { revenuecat_app_user_id: app(2) }),
    base(PENDING_MEMBER, 3, {
      revenuecat_app_user_id: app(3),
      deletion_requested_at: new Date('2026-11-10T00:00:00.000Z'),
    }),
    base(ERASED_MEMBER, 4, {
      revenuecat_app_user_id: app(4),
      anonymized_at: new Date('2026-11-11T00:00:00.000Z'),
    }),
    base(TWIN_A, 5, { revenuecat_app_user_id: app(5) }),
    base(TWIN_B, 6, { revenuecat_app_user_id: app(6) }),
    base(TEXT_ID_MEMBER, 7, { revenuecat_app_user_id: app(7) }),
    base(NULL_DELETION_MEMBER, 8, {
      revenuecat_app_user_id: app(8),
      deletion_requested_at: null,
    }),
    base(OTHER_MEMBER, 9, { revenuecat_app_user_id: app(9) }),
    base(NO_APP_MEMBER, 10),
    base(BLANK_APP_MEMBER, 11, { revenuecat_app_user_id: '   ' }),
  ];
}

const minutes = (n: number) => n * 60_000;
const at = (offsetMs: number) => new Date(RECORDED_AT.getTime() + offsetMs);
const ms = (iso: string) => new Date(iso).getTime();

/** A RevenueCat webhook body with one event. */
function payload(event: Row): Row {
  return { api_version: '1.0', event };
}

/** An initial purchase of the monthly plan, named by `appUserId` alone. */
function initial(eventId: string, appUserId: string, extra: Row = {}): Row {
  return payload({
    id: eventId,
    type: 'INITIAL_PURCHASE',
    app_user_id: appUserId,
    product_id: 'gogopass_monthly_thb_v2',
    period_type: 'NORMAL',
    purchased_at_ms: ms('2026-11-15T04:59:00.000Z'),
    expiration_at_ms: ms('2026-12-15T04:59:00.000Z'),
    event_timestamp_ms: ms('2026-11-15T04:59:30.000Z'),
    environment: 'PRODUCTION',
    store: 'APP_STORE',
    transaction_id: `txn-${eventId}`,
    original_transaction_id: `txn-${eventId}`,
    currency: 'THB',
    price_in_purchased_currency: 49,
    is_family_share: false,
    ...extra,
  });
}

const SWITCH_ON = { GOGOPASS_BILLING_LEDGER_ENABLED: '1' };
const FAR_FUTURE = new Date('2100-01-01T00:00:00.000Z');

/** One ledger row as stored, for the member reads. */
function ledgerRow(n: number, fields: Row): Row {
  return {
    _id: idOf(3, n),
    provider: 'revenuecat',
    verification: 'reported',
    event_id: `synthetic-stored-event-${n}`,
    provider_event_type: 'RENEWAL',
    store: 'app_store',
    store_transaction_id: `synthetic-stored-txn-${n}`,
    received_at: new Date('2026-11-01T00:00:00.000Z'),
    createdAt: new Date('2026-11-01T00:00:00.000Z'),
    ...fields,
  };
}

const date = (iso: string) => new Date(iso);

/** The row without the named keys (a raw insert would store `undefined` as null). */
function without(row: Row, ...keys: string[]): Row {
  const copy = { ...row };
  for (const key of keys) delete copy[key];
  return copy;
}

/**
 * Runs `run` with `GOGOPASS_BILLING_LEDGER_ENABLED=1` in `process.env`, for a
 * call made without its `env` argument (the default reads `process.env`).
 */
async function withSwitchInProcessEnv<T>(run: () => Promise<T>): Promise<T> {
  const saved = process.env.GOGOPASS_BILLING_LEDGER_ENABLED;
  process.env.GOGOPASS_BILLING_LEDGER_ENABLED = '1';
  try {
    return await run();
  } finally {
    if (saved === undefined) delete process.env.GOGOPASS_BILLING_LEDGER_ENABLED;
    else process.env.GOGOPASS_BILLING_LEDGER_ENABLED = saved;
  }
}

/**
 * The ledger rows the member reads see. Each row after the first two is a
 * decoy for one clause of the member read filter or of the first-trial read,
 * named in its comment.
 */
function memberLedgerRows(): Row[] {
  return [
    // MEMBER's own linked rows.
    ledgerRow(1, {
      user_id: MEMBER,
      app_user_id: app(1),
      event_type: 'initial',
      period_type: 'trial',
      environment: 'production',
      product_id: 'gogopass_monthly_thb_v2',
      price_minor: 0,
      currency: 'THB',
      purchased_at: date('2026-10-01T00:00:00.000Z'),
      expires_at: date('2026-11-01T00:00:00.000Z'),
      observed_at: date('2026-10-01T00:00:00.000Z'),
    }),
    ledgerRow(2, {
      user_id: MEMBER,
      app_user_id: app(1),
      event_type: 'renewal',
      period_type: 'normal',
      environment: 'production',
      product_id: 'gogopass_monthly_thb_v2',
      price_minor: 4900,
      currency: 'THB',
      is_family_share: false,
      observed_at: date('2026-10-15T00:00:00.000Z'),
    }),
    // The app-id branch of the $or: no member link, MEMBER's RevenueCat id.
    ledgerRow(3, {
      app_user_id: app(1),
      event_type: 'cancel',
      reason: 'unsubscribe',
      environment: 'production',
      observed_at: date('2026-10-20T00:00:00.000Z'),
    }),
    // The member-link guard: MEMBER's RevenueCat id, linked to another account.
    ledgerRow(4, {
      user_id: OTHER_MEMBER,
      app_user_id: app(1),
      event_type: 'renewal',
      environment: 'production',
      observed_at: date('2026-10-21T00:00:00.000Z'),
    }),
    // Another member's linked row.
    ledgerRow(5, {
      user_id: OTHER_MEMBER,
      app_user_id: app(9),
      event_type: 'initial',
      environment: 'production',
      observed_at: date('2026-10-22T00:00:00.000Z'),
    }),
    // Another member's unlinked row (only its RevenueCat id).
    ledgerRow(6, {
      app_user_id: app(9),
      event_type: 'cancel',
      environment: 'production',
      observed_at: date('2026-10-23T00:00:00.000Z'),
    }),
    // A sandbox trial, the earliest trial of all: never the first trial.
    ledgerRow(7, {
      user_id: MEMBER,
      app_user_id: app(1),
      event_type: 'initial',
      period_type: 'trial',
      environment: 'sandbox',
      observed_at: date('2026-09-01T00:00:00.000Z'),
    }),
    // A later production trial: the first trial is the earliest, not this one.
    ledgerRow(8, {
      user_id: MEMBER,
      app_user_id: app(1),
      event_type: 'initial',
      period_type: 'trial',
      environment: 'production',
      observed_at: date('2026-10-10T00:00:00.000Z'),
    }),
    // A member link stored as null (not missing), MEMBER's RevenueCat id, and
    // no store (the page shows `unknown`).
    without(
      ledgerRow(9, {
        user_id: null,
        app_user_id: app(1),
        event_type: 'uncancel',
        environment: 'production',
        observed_at: date('2026-10-25T00:00:00.000Z'),
      }),
      'store',
    ),
    // A row with no event time: counted, never shown.
    ledgerRow(10, {
      user_id: MEMBER,
      app_user_id: app(1),
      event_type: 'billing_issue',
      environment: 'production',
    }),
    // Two rows at one instant: the newer id comes first, newest-first.
    ledgerRow(11, {
      user_id: MEMBER,
      app_user_id: app(1),
      event_type: 'product_change',
      new_product_id: 'gogopass_annual_thb_v2',
      environment: 'production',
      observed_at: date('2026-10-30T00:00:00.000Z'),
    }),
    ledgerRow(12, {
      user_id: MEMBER,
      app_user_id: app(1),
      event_type: 'renewal',
      environment: 'production',
      observed_at: date('2026-10-30T00:00:00.000Z'),
    }),
    // A trial with no environment ($ne sandbox keeps it): the first trial.
    ledgerRow(13, {
      user_id: MEMBER,
      app_user_id: app(1),
      event_type: 'initial',
      period_type: 'trial',
      observed_at: date('2026-09-15T00:00:00.000Z'),
    }),
    // The earliest row of all is not a trial: never the first trial.
    ledgerRow(14, {
      user_id: MEMBER,
      app_user_id: app(1),
      event_type: 'initial',
      period_type: 'normal',
      environment: 'production',
      observed_at: date('2026-08-01T00:00:00.000Z'),
    }),
    // NO_APP_MEMBER's own row.
    ledgerRow(15, {
      user_id: NO_APP_MEMBER,
      event_type: 'initial',
      environment: 'production',
      observed_at: date('2026-10-05T00:00:00.000Z'),
    }),
    // A row with neither a link nor a RevenueCat id: no member's.
    ledgerRow(16, {
      event_type: 'cancel',
      environment: 'production',
      observed_at: date('2026-10-06T00:00:00.000Z'),
    }),
    // A row whose RevenueCat id is empty text: no member's. A blank member id
    // is cast to empty text (the schema trims), so a clause for it would
    // select this row.
    ledgerRow(17, {
      app_user_id: '',
      event_type: 'cancel',
      environment: 'production',
      observed_at: date('2026-10-07T00:00:00.000Z'),
    }),
    // BLANK_APP_MEMBER's own row.
    ledgerRow(18, {
      user_id: BLANK_APP_MEMBER,
      event_type: 'initial',
      environment: 'production',
      observed_at: date('2026-10-08T00:00:00.000Z'),
    }),
  ];
}

/**
 * MEMBER's own row stored under an earlier RevenueCat id (an anonymous id
 * before log-in): unlike rows 1 and 2, it matches the member read only through
 * its member link, the other branch of the `$or`.
 */
function olderIdRow(): Row {
  return ledgerRow(19, {
    user_id: MEMBER,
    app_user_id: '$RCAnonymousID:synthetic0119',
    event_type: 'renewal',
    environment: 'production',
    observed_at: date('2026-10-31T00:00:00.000Z'),
  });
}

describeLocalMongo(
  'GoGoPass billing services, recorded output and effects (#6404 Part 1)',
  () => {
    jest.setTimeout(120_000);
    let moduleRef: TestingModule;
    /** The services' own connection, the one whose commands are recorded. */
    let served: Connection;
    /** A second connection for the spec's own reads and writes. */
    let rows: Connection;
    let readiness: GoGoPassIndexReadinessService;
    let ledger: GoGoPassBillingLedgerService;
    let memberData: GoGoPassBillingMemberDataService;
    const untouched = standInLog();
    /** True for a step whose reads start together (the member page). */
    let concurrentReads = false;
    afterEach(() => {
      concurrentReads = false;
    });

    const replay = recordedServiceCalls(RECORDINGS, {
      effects: {
        commands: wireCommandLog(
          () => served,
          () => [...READY_COLLECTIONS, LEDGER],
          () => concurrentReads,
        ),
        logs: everyLogLine(),
        ledgerRows: changedRowsIn(() => rows, LEDGER),
        standIns: untouched.source,
      },
    });

    const refuse = (name: string) => () => {
      untouched.record({ call: name });
      throw new Error(`${name} is not reached by these service calls`);
    };

    beforeAll(async () => {
      jest.useFakeTimers({
        now: RECORDED_AT,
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
      const uri = localMongoDatabaseUri(baseMongoUri!, DATABASE);
      rows = await mongoose.createConnection(uri).asPromise();
      await rows.dropDatabase();
      const letIn = { canActivate: () => true };
      moduleRef = await Test.createTestingModule({
        imports: [
          MongooseModule.forRoot(uri, {
            retryAttempts: 0,
            autoIndex: false,
            autoCreate: false,
            monitorCommands: true,
            // Kept as soon as it exists, so a boot that fails still closes it.
            connectionFactory: (connection: Connection) => {
              served = connection;
              return connection;
            },
          }),
          CustomerBillingModule,
          GoGoPassBillingLedgerDataModule,
        ],
      })
        // The routes' guards are not under record here (no route is called).
        .overrideGuard(FirebaseAuthGuard)
        .useValue(letIn)
        .overrideGuard(TermsAcceptanceGuard)
        .useValue(letIn)
        .overrideGuard(RateLimitGuard)
        .useValue(letIn)
        .overrideModule(QuestTaskEngineModule)
        .useModule(
          questTransactionsStandIn(untouched, {
            enabled: false,
            journal: 'not-required',
          }),
        )
        .overrideProvider(CUSTOMER_BILLING_PROVIDER as unknown as Type)
        .useValue({
          createCheckoutSession: refuse('createCheckoutSession'),
          createBillingPortalSession: refuse('createBillingPortalSession'),
          getSubscriptionStatus: refuse('getSubscriptionStatus'),
        })
        .overrideProvider(REVENUECAT_ENTITLEMENT_PROVIDER as unknown as Type)
        .useValue({ getEntitlement: refuse('getEntitlement') })
        .compile();
      served = moduleRef.get<Connection>(getConnectionToken());
      readiness = moduleRef.get(GoGoPassIndexReadinessService);
      ledger = moduleRef.get(GoGoPassBillingLedgerService);
      memberData = moduleRef.get(GoGoPassBillingMemberDataService, {
        strict: false,
      });
      await buildIndexes(rows, READY_INDEXES);
      await buildIndexes(rows, LEDGER_INDEXES);
    });

    afterAll(async () => {
      jest.restoreAllMocks();
      await rows?.dropDatabase().catch(() => undefined);
      await rows?.close();
      if (moduleRef) await moduleRef.close();
      else await served?.close();
      jest.useRealTimers();
      checkEveryStepReplayed(replay.unreplayed(), RECORDINGS, jestRunFilter());
    });

    const ledgerModel = (): Model<unknown> =>
      served.models.GoGoPassBillingEvent as Model<unknown>;
    const userModel = (): Model<unknown> =>
      served.models.User as Model<unknown>;

    /** The members and ledger rows of every step, written fresh. */
    async function seed(ledgerRows: Row[] = []): Promise<void> {
      await rows.collection('users').deleteMany({});
      await rows.collection('users').insertMany(memberRows() as never[]);
      await rows.collection(LEDGER).deleteMany({});
      if (ledgerRows.length > 0) {
        await rows.collection(LEDGER).insertMany(ledgerRows as never[]);
      }
      pinObjectIds();
    }

    /**
     * Empties the ledger writer's readiness cache, whatever earlier steps left
     * in it: a read far in the future with one index missing answers "not
     * ready", which always sets the cache to empty. Its warning is silenced;
     * it is not part of any step.
     */
    async function emptyLedgerCache(): Promise<void> {
      const quiet = jest
        .spyOn(Logger.prototype, 'warn')
        .mockImplementation(() => undefined);
      try {
        await withIndexChanged(
          rows,
          LEDGER_INDEXES,
          'gogopass_billing_app_user',
          null,
          () =>
            ledger.recordWebhookEvent(
              initial('synthetic-cache-reset', app(1)),
              FAR_FUTURE,
              SWITCH_ON,
            ),
        );
      } finally {
        quiet.mockRestore();
      }
    }

    // ---------------------------------------------------------------------
    // GoGoPassIndexReadinessService.assertReady: one `indexes()` read per
    // collection, in order, until the first collection that fails.
    // ---------------------------------------------------------------------
    describe('assertReady', () => {
      const ready = (state: string) => ({
        service: 'GoGoPassIndexReadinessService',
        method: 'assertReady',
        state,
      });
      const check = () => settle(() => readiness.assertReady());

      it('r01 with all twelve indexes in place resolves after five reads', () =>
        replay(
          'r01-all-twelve-indexes-in-place-resolves',
          ready('ready'),
          check,
        ));

      READY_INDEXES.forEach((spec, n) => {
        const step = `r${String(n + 2).padStart(2, '0')}`;
        it(`${step} without ${spec.options.name} answers 503`, () =>
          replay(
            `${step}-without-${spec.options.name}-answers-503`,
            ready(`${spec.collection}.${spec.options.name} missing`),
            () =>
              withIndexChanged(
                rows,
                READY_INDEXES,
                spec.options.name,
                null,
                check,
              ),
          ));
      });

      const lookalikes: Array<
        [string, string, string, { key: Record<string, 1 | -1>; options: Row }]
      > = [
        [
          'r14-membership-user-index-under-its-legacy-name-resolves',
          'memberships.user_id_1 in place of uniq_membership_user_id',
          'uniq_membership_user_id',
          { key: { user_id: 1 }, options: { name: 'user_id_1', unique: true } },
        ],
        [
          'r15-membership-user-index-under-another-name-answers-503',
          'memberships index named membership_user_lookalike',
          'uniq_membership_user_id',
          {
            key: { user_id: 1 },
            options: { name: 'membership_user_lookalike', unique: true },
          },
        ],
        [
          'r16-permit-expiry-index-on-another-key-answers-503',
          'gogopass_permit_status_expiry on status and reserved_until descending',
          'gogopass_permit_status_expiry',
          {
            key: { status: 1, reserved_until: -1 },
            options: { name: 'gogopass_permit_status_expiry' },
          },
        ],
        [
          'r17-permit-expiry-index-with-its-fields-in-the-other-order-resolves',
          'gogopass_permit_status_expiry on reserved_until then status',
          'gogopass_permit_status_expiry',
          {
            key: { reserved_until: 1, status: 1 },
            options: { name: 'gogopass_permit_status_expiry' },
          },
        ],
        [
          'r18-permit-slot-index-not-unique-answers-503',
          'uniq_gogopass_permit_slot without unique',
          'uniq_gogopass_permit_slot',
          { key: { slot: 1 }, options: { name: 'uniq_gogopass_permit_slot' } },
        ],
        [
          'r19-permit-expiry-index-made-unique-answers-503',
          'gogopass_permit_status_expiry made unique',
          'gogopass_permit_status_expiry',
          {
            key: { status: 1, reserved_until: 1 },
            options: { name: 'gogopass_permit_status_expiry', unique: true },
          },
        ],
        [
          'r20-permit-app-user-index-with-another-partial-filter-answers-503',
          'uniq_gogopass_permit_app_user filtered on $type string alone',
          'uniq_gogopass_permit_app_user',
          {
            key: { app_user_id: 1 },
            options: {
              name: 'uniq_gogopass_permit_app_user',
              unique: true,
              partialFilterExpression: { app_user_id: { $type: 'string' } },
            },
          },
        ],
        [
          'r21-permit-user-index-without-its-partial-filter-answers-503',
          'uniq_gogopass_permit_user with no partial filter',
          'uniq_gogopass_permit_user',
          {
            key: { user_id: 1 },
            options: { name: 'uniq_gogopass_permit_user', unique: true },
          },
        ],
        [
          'r22-permit-slot-index-with-a-partial-filter-answers-503',
          'uniq_gogopass_permit_slot with a partial filter',
          'uniq_gogopass_permit_slot',
          {
            key: { slot: 1 },
            options: {
              name: 'uniq_gogopass_permit_slot',
              unique: true,
              partialFilterExpression: { slot: { $type: 'number' } },
            },
          },
        ],
        [
          'r23-membership-user-index-made-sparse-answers-503',
          'uniq_membership_user_id made sparse',
          'uniq_membership_user_id',
          {
            key: { user_id: 1 },
            options: {
              name: 'uniq_membership_user_id',
              unique: true,
              sparse: true,
            },
          },
        ],
        [
          'r24-benefit-usage-index-hidden-answers-503',
          'gogopass_monthly_benefit_usage hidden',
          'gogopass_monthly_benefit_usage',
          {
            key: { user_id: 1, benefit_key: 1, period_start: 1 },
            options: { name: 'gogopass_monthly_benefit_usage', hidden: true },
          },
        ],
        [
          'r25-webhook-event-index-with-an-expiry-answers-503',
          'uniq_revenuecat_webhook_event_id with expireAfterSeconds',
          'uniq_revenuecat_webhook_event_id',
          {
            key: { event_id: 1 },
            options: {
              name: 'uniq_revenuecat_webhook_event_id',
              unique: true,
              expireAfterSeconds: 3600,
            },
          },
        ],
        [
          'r26-withdraw-benefit-index-with-a-language-collation-answers-503',
          'uniq_gogopass_withdraw_benefit with the en collation',
          'uniq_gogopass_withdraw_benefit',
          {
            key: { withdraw_id: 1, benefit_key: 1 },
            options: {
              name: 'uniq_gogopass_withdraw_benefit',
              unique: true,
              collation: { locale: 'en' },
            },
          },
        ],
      ];
      for (const [name, state, replaced, lookalike] of lookalikes) {
        it(name, () =>
          replay(name, ready(state), () =>
            withIndexChanged(rows, READY_INDEXES, replaced, lookalike, check),
          ),
        );
      }

      READY_COLLECTIONS.forEach((collection, n) => {
        const step = `r${String(n + 27).padStart(2, '0')}`;
        it(`${step} with ${collection} missing answers 503`, () =>
          replay(
            `${step}-collection-${collection}-missing-answers-503`,
            ready(`${collection} missing`),
            () => withCollectionAway(rows, collection, check),
          ));
      });

      it('r32 when listing the users indexes fails answers 503', () =>
        replay(
          'r32-listing-the-users-indexes-fails-answers-503',
          ready('users is a view'),
          () => withFailingReads(rows, 'users', check),
        ));

      it('r33 when listing the last collection fails answers 503', () =>
        replay(
          'r33-listing-the-benefit-redemption-indexes-fails-answers-503',
          ready('gogopass_benefit_redemptions is a view'),
          () => withFailingReads(rows, 'gogopass_benefit_redemptions', check),
        ));

      it('r34 an extra index beside the required ones resolves', () =>
        replay(
          'r34-an-extra-index-beside-the-required-ones-resolves',
          ready('extra index on gogopass_enrollment_permits'),
          async () => {
            await rows
              .collection('gogopass_enrollment_permits')
              .createIndex({ slot: -1 }, { name: 'synthetic_extra_index' });
            try {
              return await check();
            } finally {
              await rows
                .collection('gogopass_enrollment_permits')
                .dropIndex('synthetic_extra_index');
            }
          },
        ));
    });

    // ---------------------------------------------------------------------
    // GoGoPassBillingLedgerService.recordWebhookEvent: never throws; one of
    // disabled, ignored, not_ready, recorded, duplicate, failed.
    // ---------------------------------------------------------------------
    describe('recordWebhookEvent', () => {
      const write = (
        state: string,
        event: Row,
        receivedAt: Date,
        env: Row,
      ) => ({
        service: 'GoGoPassBillingLedgerService',
        method: 'recordWebhookEvent',
        state,
        payload: event,
        receivedAt: receivedAt.toISOString(),
        env,
      });
      const record = (event: Row, receivedAt: Date, env: Row) =>
        settle(() =>
          ledger.recordWebhookEvent(
            event,
            receivedAt,
            env as NodeJS.ProcessEnv,
          ),
        );
      /** One ledger step: cache emptied, rows fresh, then the call. */
      const step = (
        name: string,
        state: string,
        event: Row,
        options: {
          receivedAt?: Date;
          env?: Row;
          stored?: Row[];
          around?: (run: () => Promise<unknown>) => Promise<unknown>;
          before?: () => Promise<void>;
        } = {},
      ) => {
        const receivedAt = options.receivedAt ?? RECORDED_AT;
        const env = options.env ?? SWITCH_ON;
        const around = options.around ?? ((run) => run());
        return replay(
          name,
          write(state, event, receivedAt, env),
          () => around(() => record(event, receivedAt, env)),
          async () => {
            await emptyLedgerCache();
            await seed(options.stored ?? []);
            await options.before?.();
          },
        );
      };

      it('l01 the switch unset answers disabled and reads nothing', () =>
        step(
          'l01-switch-unset-answers-disabled-and-reads-nothing',
          'GOGOPASS_BILLING_LEDGER_ENABLED unset',
          initial('synthetic-event-0101', app(1)),
          { env: {} },
        ));

      it('l02 the switch true (not 1) answers disabled', () =>
        step(
          'l02-switch-true-is-not-1-and-answers-disabled',
          'GOGOPASS_BILLING_LEDGER_ENABLED=true',
          initial('synthetic-event-0102', app(1)),
          { env: { GOGOPASS_BILLING_LEDGER_ENABLED: 'true' } },
        ));

      it('l03 a body without an event is ignored', () =>
        step(
          'l03-body-without-an-event-is-ignored-and-reads-nothing',
          'no event',
          { api_version: '1.0' },
        ));

      it('l04 an event without an id is ignored', () =>
        step(
          'l04-event-without-an-id-is-ignored',
          'event id missing',
          payload({ type: 'RENEWAL', app_user_id: app(1) }),
        ));

      it('l05 an event type the ledger does not keep is ignored', () =>
        step(
          'l05-test-event-type-is-ignored',
          'type TEST',
          payload({
            id: 'synthetic-event-0105',
            type: 'TEST',
            app_user_id: app(1),
          }),
        ));

      it('l33 a member named in upper case is found by the lower-case read', () =>
        step(
          'l33-member-named-in-upper-case-is-found-by-the-lower-case-read',
          'app_user_id sent in upper case',
          initial('synthetic-event-0133', app(1).toUpperCase()),
        ));

      it('l34 a call without its env argument reads the switch from the process', () =>
        replay(
          'l34-call-without-an-env-argument-reads-the-switch-from-the-process',
          {
            service: 'GoGoPassBillingLedgerService',
            method: 'recordWebhookEvent',
            state: 'no env argument, process switch 1',
            payload: initial('synthetic-event-0134', app(1)),
            receivedAt: RECORDED_AT.toISOString(),
          },
          () =>
            withSwitchInProcessEnv(() =>
              settle(() =>
                ledger.recordWebhookEvent(
                  initial('synthetic-event-0134', app(1)),
                  RECORDED_AT,
                ),
              ),
            ),
          async () => {
            await emptyLedgerCache();
            await seed();
          },
        ));

      it('l06 a linked member is recorded with the member link', () =>
        step(
          'l06-initial-purchase-of-a-member-is-recorded-with-the-member-link',
          'member found by app_user_id',
          initial('synthetic-event-0106', app(1)),
        ));

      it('l07 an event named by an alias records the account own id', () =>
        step(
          'l07-member-found-by-an-alias-is-recorded-with-the-accounts-own-id',
          'member found by aliases',
          initial('synthetic-event-0107', '$RCAnonymousID:synthetic0107', {
            aliases: ['$RCAnonymousID:synthetic0107', app(2)],
          }),
        ));

      it('l08 an event named by its original app user id', () =>
        step(
          'l08-member-found-by-the-original-app-user-id',
          'member found by original_app_user_id',
          initial('synthetic-event-0108', '$RCAnonymousID:synthetic0108', {
            original_app_user_id: app(1),
          }),
        ));

      it('l09 a transfer names the member in transferred_to', () =>
        step(
          'l09-transfer-names-the-member-in-transferred-to',
          'member found by transferred_to',
          payload({
            id: 'synthetic-event-0109',
            type: 'TRANSFER',
            transferred_from: ['$RCAnonymousID:synthetic0109'],
            transferred_to: [app(1)],
            store: 'PLAY_STORE',
            environment: 'PRODUCTION',
            event_timestamp_ms: ms('2026-11-15T04:58:00.000Z'),
          }),
        ));

      it('l10 no account holds an id: the row keeps the event id, unlinked', () =>
        step(
          'l10-no-account-holds-an-id-and-the-row-is-unlinked',
          'no member',
          initial('synthetic-event-0110', app(50)),
        ));

      it('l11 two accounts hold the ids: the row is unlinked', () =>
        step(
          'l11-two-accounts-hold-the-ids-and-the-row-is-unlinked',
          'two members',
          initial('synthetic-event-0111', app(5), { aliases: [app(6)] }),
        ));

      it('l12 an erased account: the row is unlinked', () =>
        step(
          'l12-erased-account-and-the-row-is-unlinked',
          'member anonymized',
          initial('synthetic-event-0112', app(4)),
        ));

      it('l13 an account pending deletion keeps its id without the link', () =>
        step(
          'l13-account-pending-deletion-keeps-its-id-without-the-link',
          'member deletion_requested_at set',
          initial('synthetic-event-0113', app(3)),
        ));

      it('l14 an account whose deletion time is null is linked', () =>
        step(
          'l14-account-whose-deletion-time-is-null-is-linked',
          'member deletion_requested_at null',
          initial('synthetic-event-0114', app(8)),
        ));

      it('l15 an account whose id is text: the row is unlinked', () =>
        step(
          'l15-account-whose-id-is-text-and-the-row-is-unlinked',
          'member _id stored as text',
          initial('synthetic-event-0115', app(7)),
        ));

      it('l16 an event with no app user id is recorded with no member read', () =>
        step(
          'l16-event-with-no-app-user-id-is-recorded-with-no-member-read',
          'no app user ids',
          payload({
            id: 'synthetic-event-0116',
            type: 'BILLING_ISSUE',
            store: 'APP_STORE',
            environment: 'PRODUCTION',
            event_timestamp_ms: ms('2026-11-15T04:57:00.000Z'),
          }),
        ));

      it('l17 the same event id again is a duplicate', () =>
        step(
          'l17-same-event-id-again-is-a-duplicate',
          'event id stored',
          initial('synthetic-event-0117', app(1)),
          {
            stored: [
              ledgerRow(117, {
                event_id: 'synthetic-event-0117',
                event_type: 'initial',
                store_transaction_id: 'txn-synthetic-event-0117-first',
                observed_at: date('2026-11-15T04:00:00.000Z'),
              }),
            ],
          },
        ));

      it('l18 a money event on a stored store transaction is a duplicate', () =>
        step(
          'l18-money-event-on-a-stored-store-transaction-is-a-duplicate',
          'store, transaction and type stored under another event id',
          initial('synthetic-event-0118', app(1), {
            transaction_id: 'synthetic-shared-txn-0118',
          }),
          {
            stored: [
              ledgerRow(118, {
                event_id: 'synthetic-event-0118-first',
                event_type: 'initial',
                store_transaction_id: 'synthetic-shared-txn-0118',
                observed_at: date('2026-11-15T04:00:00.000Z'),
              }),
            ],
          },
        ));

      it('l19 a cancel on a stored store transaction is recorded', () =>
        step(
          'l19-cancel-on-a-stored-store-transaction-is-recorded',
          'store and transaction stored for a cancel',
          payload({
            id: 'synthetic-event-0119',
            type: 'CANCELLATION',
            cancel_reason: 'UNSUBSCRIBE',
            app_user_id: app(1),
            store: 'APP_STORE',
            transaction_id: 'synthetic-shared-txn-0119',
            environment: 'PRODUCTION',
            currency: 'THB',
            price_in_purchased_currency: 49,
            event_timestamp_ms: ms('2026-11-15T04:56:00.000Z'),
          }),
          {
            stored: [
              ledgerRow(119, {
                event_id: 'synthetic-event-0119-first',
                event_type: 'cancel',
                store_transaction_id: 'synthetic-shared-txn-0119',
                observed_at: date('2026-11-15T04:00:00.000Z'),
              }),
            ],
          },
        ));

      it('l20 a refund is stored negative', () =>
        step(
          'l20-customer-support-cancellation-is-a-refund-stored-negative',
          'CANCELLATION with CUSTOMER_SUPPORT',
          payload({
            id: 'synthetic-event-0120',
            type: 'CANCELLATION',
            cancel_reason: 'CUSTOMER_SUPPORT',
            app_user_id: app(1),
            store: 'APP_STORE',
            transaction_id: 'synthetic-txn-0120',
            environment: 'PRODUCTION',
            currency: 'THB',
            price_in_purchased_currency: 49,
            event_timestamp_ms: ms('2026-11-15T04:55:00.000Z'),
          }),
        ));

      it('l21 a write the store refuses answers failed and warns', () =>
        step(
          'l21-write-refused-by-the-store-answers-failed-and-warns',
          'insert refused (validator)',
          initial('synthetic-event-0121', app(1)),
          {
            around: (run) =>
              withRefusedWrites(
                rows,
                LEDGER,
                { event_id: 'synthetic-event-0121' },
                run,
              ),
          },
        ));

      it('l22 a member read that fails answers failed and warns', () =>
        step(
          'l22-member-read-fails-answers-failed-and-warns',
          'users read fails',
          initial('synthetic-event-0122', app(1)),
          { around: (run) => withFailingReads(rows, 'users', run) },
        ));

      it('l23 the ledger collection missing answers not ready and warns', () =>
        step(
          'l23-ledger-collection-missing-answers-not-ready-and-warns',
          'gogopass_billing_events missing',
          initial('synthetic-event-0123', app(1)),
          { around: (run) => withCollectionAway(rows, LEDGER, run) },
        ));

      LEDGER_INDEXES.forEach((spec, n) => {
        const name = `l${24 + n}`;
        it(`${name} without ${spec.options.name} answers not ready`, () =>
          step(
            `${name}-without-${spec.options.name}-answers-not-ready-and-warns`,
            `${spec.options.name} missing`,
            initial(`synthetic-event-01${24 + n}`, app(1)),
            {
              around: (run) =>
                withIndexChanged(
                  rows,
                  LEDGER_INDEXES,
                  spec.options.name,
                  null,
                  run,
                ),
            },
          ));
      });

      it('l28 an event id index that is not unique answers not ready', () =>
        step(
          'l28-event-id-index-not-unique-answers-not-ready-and-warns',
          'uniq_gogopass_billing_event_id without unique',
          initial('synthetic-event-0128', app(1)),
          {
            around: (run) =>
              withIndexChanged(
                rows,
                LEDGER_INDEXES,
                'uniq_gogopass_billing_event_id',
                {
                  key: { event_id: 1 },
                  options: { name: 'uniq_gogopass_billing_event_id' },
                },
                run,
              ),
          },
        ));

      it('l29 listing the ledger indexes fails: failed and a warning', () =>
        step(
          'l29-listing-the-ledger-indexes-fails-answers-failed-and-warns',
          'gogopass_billing_events is a view',
          initial('synthetic-event-0129', app(1)),
          { around: (run) => withFailingReads(rows, LEDGER, run) },
        ));

      /** Warms the cache with a ready answer at `warmAt` (its row is not part of the step). */
      const warm = (warmAt: Date) => async () => {
        await ledger.recordWebhookEvent(
          initial(`synthetic-cache-warm-${warmAt.getTime()}`, app(1)),
          warmAt,
          SWITCH_ON,
        );
      };

      it('l30 a ready answer is reused 5 minutes less 1 ms later', () =>
        step(
          'l30-ready-answer-reused-five-minutes-less-a-millisecond-later-with-an-index-lost',
          'ready at T, read at T+299999ms with gogopass_billing_app_user missing',
          initial('synthetic-event-0130', app(1)),
          {
            receivedAt: at(minutes(5) - 1),
            before: warm(RECORDED_AT),
            around: (run) =>
              withIndexChanged(
                rows,
                LEDGER_INDEXES,
                'gogopass_billing_app_user',
                null,
                run,
              ),
          },
        ));

      it('l31 a ready answer expires 5 minutes later', () =>
        step(
          'l31-ready-answer-expires-five-minutes-later-and-is-read-again',
          'ready at T, read at T+300000ms with gogopass_billing_app_user missing',
          initial('synthetic-event-0131', app(1)),
          {
            receivedAt: at(minutes(5)),
            before: warm(RECORDED_AT),
            around: (run) =>
              withIndexChanged(
                rows,
                LEDGER_INDEXES,
                'gogopass_billing_app_user',
                null,
                run,
              ),
          },
        ));

      it('l32 a not-ready answer is not reused', () =>
        step(
          'l32-not-ready-answer-is-not-reused-and-is-read-again',
          'ready at T, not ready at T+5min, read at T+1ms',
          initial('synthetic-event-0132', app(1)),
          {
            receivedAt: at(1),
            before: async () => {
              await warm(RECORDED_AT)();
              const quiet = jest
                .spyOn(Logger.prototype, 'warn')
                .mockImplementation(() => undefined);
              try {
                await withIndexChanged(
                  rows,
                  LEDGER_INDEXES,
                  'gogopass_billing_app_user',
                  null,
                  () =>
                    ledger.recordWebhookEvent(
                      initial('synthetic-cache-negative-0132', app(1)),
                      at(minutes(5)),
                      SWITCH_ON,
                    ),
                );
              } finally {
                quiet.mockRestore();
              }
            },
          },
        ));
    });

    // ---------------------------------------------------------------------
    // GoGoPassBillingMemberDataService: the member read rules, the page and
    // the first trial, and the PDPA export.
    // ---------------------------------------------------------------------
    describe('member data', () => {
      const pageCall = (state: string, input: Row) => ({
        service: 'GoGoPassBillingMemberDataService',
        method: 'pageForMember',
        state,
        ...input,
      });
      const page = (
        name: string,
        state: string,
        userId: Types.ObjectId | null,
        pageNumber?: number,
        limit?: number,
        env: Row = {},
        around: (run: () => Promise<unknown>) => Promise<unknown> = (run) =>
          run(),
        ledgerRows: Row[] = memberLedgerRows(),
      ) =>
        replay(
          name,
          pageCall(state, {
            userId: userId ? userId.toHexString() : null,
            page: pageNumber ?? { $undefined: true },
            limit: limit ?? { $undefined: true },
            env,
          }),
          () =>
            around(() =>
              settle(() =>
                memberData.pageForMember(
                  userId,
                  pageNumber,
                  limit,
                  env as NodeJS.ProcessEnv,
                ),
              ),
            ),
          async () => {
            concurrentReads = true;
            await seed(ledgerRows);
          },
        );

      it('m01 no member answers an empty page and reads nothing', () =>
        page(
          'm01-no-member-answers-an-empty-page-and-reads-nothing',
          'userId null',
          null,
        ));

      it('m02 no member with the switch on says recording', () =>
        page(
          'm02-no-member-with-the-switch-on-says-recording',
          'userId null, switch 1',
          null,
          undefined,
          undefined,
          SWITCH_ON,
        ));

      it('m03 an unknown member answers an empty page after one read', () =>
        page(
          'm03-unknown-member-answers-an-empty-page',
          'no account',
          UNKNOWN_MEMBER,
        ));

      it('m04 an erased member answers an empty page', () =>
        page(
          'm04-erased-member-answers-an-empty-page',
          'anonymized',
          ERASED_MEMBER,
        ));

      it('m05 a member sees their rows newest first and their first trial', () =>
        page(
          'm05-member-sees-own-rows-newest-first-and-the-first-trial',
          'member with a RevenueCat id',
          MEMBER,
        ));

      it('m06 page 2 of 3', () =>
        page('m06-page-two-of-three-rows', 'page 2, limit 3', MEMBER, 2, 3));

      it('m07 limit 0 falls back to the default 20', () =>
        page('m07-limit-zero-falls-back-to-twenty', 'limit 0', MEMBER, 1, 0));

      it('m08 limit 500 is held to 100', () =>
        page(
          'm08-limit-five-hundred-is-held-to-one-hundred',
          'limit 500',
          MEMBER,
          1,
          500,
        ));

      it('m09 a negative limit is held to 1', () =>
        page('m09-negative-limit-is-held-to-one', 'limit -5', MEMBER, 1, -5));

      it('m10 page 5000 is held to 1000', () =>
        page(
          'm10-page-five-thousand-is-held-to-one-thousand',
          'page 5000',
          MEMBER,
          5000,
          2,
        ));

      it('m11 a fractional page is cut to its whole part', () =>
        page(
          'm11-page-two-point-seven-reads-page-two',
          'page 2.7, limit 3',
          MEMBER,
          2.7,
          3,
        ));

      it('m12 a member without a RevenueCat id sees only linked rows', () =>
        page(
          'm12-member-without-a-revenuecat-id-sees-only-linked-rows',
          'no revenuecat_app_user_id',
          NO_APP_MEMBER,
        ));

      it('m13 a member with a blank RevenueCat id sees only linked rows', () =>
        page(
          'm13-member-with-a-blank-revenuecat-id-sees-only-linked-rows',
          'revenuecat_app_user_id blank',
          BLANK_APP_MEMBER,
        ));

      it('m18 a call without its env argument reads the switch from the process', () =>
        replay(
          'm18-call-without-an-env-argument-reads-the-switch-from-the-process',
          pageCall('no env argument, process switch 1', {
            userId: null,
            page: { $undefined: true },
            limit: { $undefined: true },
          }),
          () =>
            withSwitchInProcessEnv(() =>
              settle(() => memberData.pageForMember(null)),
            ),
          async () => {
            concurrentReads = true;
            await seed(memberLedgerRows());
          },
        ));

      it('m19 a member sees a linked row stored under an older RevenueCat id', () =>
        page(
          'm19-member-sees-a-linked-row-under-an-older-revenuecat-id',
          'member with a RevenueCat id and a linked row under an older id',
          MEMBER,
          undefined,
          undefined,
          {},
          undefined,
          [...memberLedgerRows(), olderIdRow()],
        ));

      it('m14 the account read fails', () =>
        page(
          'm14-account-read-fails-and-the-call-rejects',
          'users findById rejects',
          MEMBER,
          undefined,
          undefined,
          {},
          async (run) => {
            const spy = rejectAtExec(userModel(), 'findById', [1]);
            try {
              return await run();
            } finally {
              spy.mockRestore();
            }
          },
        ));

      /** Fails one of the three page reads, after the other two have started. */
      const failPageRead =
        (method: string) => async (run: () => Promise<unknown>) => {
          const others = commandsStartedOn(served, LEDGER, 2);
          const spy = rejectAtExec(
            ledgerModel(),
            method,
            [1],
            () => others.started,
          );
          try {
            return await run();
          } finally {
            others.stop();
            spy.mockRestore();
          }
        };

      it('m15 the page read fails', () =>
        page(
          'm15-page-read-fails-and-the-call-rejects',
          'ledger find rejects',
          MEMBER,
          undefined,
          undefined,
          {},
          failPageRead('find'),
        ));

      it('m16 the count fails', () =>
        page(
          'm16-count-fails-and-the-call-rejects',
          'ledger countDocuments rejects',
          MEMBER,
          undefined,
          undefined,
          {},
          failPageRead('countDocuments'),
        ));

      it('m17 the first-trial read fails', () =>
        page(
          'm17-first-trial-read-fails-and-the-call-rejects',
          'ledger findOne rejects',
          MEMBER,
          undefined,
          undefined,
          {},
          failPageRead('findOne'),
        ));

      const gather = (
        name: string,
        state: string,
        userId: string,
        around: (run: () => Promise<unknown>) => Promise<unknown> = (run) =>
          run(),
        ledgerRows: Row[] = memberLedgerRows(),
      ) =>
        replay(
          name,
          {
            service: 'GoGoPassBillingMemberDataService',
            method: 'gatherForUser',
            state,
            userId,
          },
          () => around(() => settle(() => memberData.gatherForUser(userId))),
          () => seed(ledgerRows),
        );

      it('x01 an id that is not an ObjectId exports nothing and reads nothing', () =>
        gather(
          'x01-id-that-is-not-an-objectid-exports-nothing',
          'bad id',
          'not-an-object-id',
        ));

      it('x02 an unknown member exports nothing', () =>
        gather(
          'x02-unknown-member-exports-nothing',
          'no account',
          UNKNOWN_MEMBER.toHexString(),
        ));

      it('x03 an erased member exports nothing', () =>
        gather(
          'x03-erased-member-exports-nothing',
          'anonymized',
          ERASED_MEMBER.toHexString(),
        ));

      it('x04 a member exports every own row oldest first', () =>
        gather(
          'x04-member-exports-every-own-row-oldest-first',
          'member with a RevenueCat id',
          MEMBER.toHexString(),
        ));

      it('x05 a member without a RevenueCat id exports only linked rows', () =>
        gather(
          'x05-member-without-a-revenuecat-id-exports-only-linked-rows',
          'no revenuecat_app_user_id',
          NO_APP_MEMBER.toHexString(),
        ));

      it('x06 the export read fails', () =>
        gather(
          'x06-export-read-fails-and-the-call-rejects',
          'ledger find rejects',
          MEMBER.toHexString(),
          async (run) => {
            const spy = rejectAtExec(ledgerModel(), 'find', [1]);
            try {
              return await run();
            } finally {
              spy.mockRestore();
            }
          },
        ));

      it('x07 the account read of the export fails', () =>
        gather(
          'x07-export-account-read-fails-and-the-call-rejects',
          'users findById rejects',
          MEMBER.toHexString(),
          async (run) => {
            const spy = rejectAtExec(userModel(), 'findById', [1]);
            try {
              return await run();
            } finally {
              spy.mockRestore();
            }
          },
        ));

      it('x08 a member exports a linked row stored under an older RevenueCat id', () =>
        gather(
          'x08-member-exports-a-linked-row-under-an-older-revenuecat-id',
          'member with a RevenueCat id and a linked row under an older id',
          MEMBER.toHexString(),
          undefined,
          [...memberLedgerRows(), olderIdRow()],
        ));
    });
  },
);
