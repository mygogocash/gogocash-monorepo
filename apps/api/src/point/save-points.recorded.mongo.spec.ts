import { readFileSync } from 'node:fs';
import path from 'node:path';

import { Logger, Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { Types, type Connection } from 'mongoose';
import request from 'supertest';

import { AuthAdminGuard } from 'src/admin/jwt-auth-admin.guard';
import { RolesGuard } from 'src/admin/roles.guard';
import {
  WalletAdjustment,
  WalletAdjustmentSchema,
} from 'src/admin/wallets/schemas/wallet-adjustment.schema';
import { AnalyticsService } from 'src/analytics/analytics.service';
import { FirebaseAuthGuard } from 'src/auth/firebase-auth.guard';
import { RateLimitGuard } from 'src/auth/rate-limit.guard';
import { LEASE_PORT_PROVIDER } from 'src/data-access/lease.mongo.adapter';
import { TermsAcceptanceGuard } from 'src/legal-documents/terms-acceptance.guard';
import { NotificationService } from 'src/notification/notification.service';
import { Offer, OfferSchema } from 'src/offer/schemas/offer.schema';
import {
  QuestProvisionalScoreLease,
  QuestProvisionalScoreLeaseSchema,
} from 'src/quest-provisional-score/schemas/quest-provisional-score-lease.schema';
import { legacyPurchasePointKey } from 'src/tasks/legacy-reward-identity';
import { optionalLocalMongoUri } from 'src/test-support/local-mongo-uri';
import {
  RECORDED_HQ_ADMIN,
  callLog,
  useRecordedApp,
  type EffectSource,
  type RecordedRequest,
} from 'src/test-support/recorded-response';
import { changedRowsIn } from 'src/test-support/recorded-rows';
import { mongoCommandLog } from 'src/test-support/recorded-service-call';
import { User, UserSchema } from 'src/user/schemas/user.schema';
import {
  Conversion,
  ConversionSchema,
} from 'src/withdraw/schemas/conversion.schema';
import { FeeRate, FeeRateSchema } from 'src/withdraw/schemas/feeRate.schema';

import { DAILY_POINTS_PORT_PROVIDER } from './daily-points.mongo.adapter';
import { REFERRAL_PROGRAMME_PORT_PROVIDER } from './referral-programme.mongo.adapter';
import { PointController } from './point.controller';
import { PointService } from './point.service';
import { QuestMediaQaService } from './quest-media-qa.service';
import { QuestRevisionService } from './quest-revision.service';
import { QuestTaskCatalogService } from './quest-task-catalog.service';
import { ReferralProgrammeService } from './referral-programme.service';
import { Point, PointSchema } from './schemas/point.schema';
import {
  ReferralPayout,
  ReferralPayoutSchema,
} from './schemas/referral-payout.schema';
import {
  ReferralProgramme,
  ReferralProgrammeSchema,
} from './schemas/referral-programme.schema';
import { TasksService } from './tasksService';

/**
 * #6403 (fix first: the overlap fence): `GET /point/save-points`, the manual
 * daily points run, recorded on main `059669fbf4` before the fence existed.
 *
 * The route runs `TasksService.handleCron`, the same pass the midnight cron
 * runs on the worker. It is recorded as the API runs it: `CRON_ENABLED=false`,
 * so the payout repair, the settle step and the clawback stay off, and only the
 * purchase award and the unsettled-bonus sweep move money.
 *
 * Every step starts from its own fixture (each collection the pass touches is
 * emptied and seeded again, and the ObjectId counter starts at zero), so the
 * same step can be run again with the fence's switch on and compared with the
 * file made on main: with `DAILY_POINTS_FENCE_ENABLED` unset the steps replay
 * the files unedited, and with it set to `1` only the lease commands are new,
 * plus the 409 when another run holds the lease.
 *
 * The strings below are written out, not imported, so this file also runs on
 * main, where the switch-on tests fail (no lease is taken and no 409 exists).
 */

jest.mock('src/utils/helper', () => {
  const actual =
    jest.requireActual<typeof import('src/utils/helper')>('src/utils/helper');
  return {
    ...actual,
    rateCurrencyUSD: jest.fn().mockResolvedValue({ THB: 35 }),
  };
});

const LEASES = 'quest_provisional_score_leases';
const LEASE_KEY = 'point:daily-points:v1';
const FENCE_SWITCH = 'DAILY_POINTS_FENCE_ENABLED';
const ROUTE = '/point/save-points';

/** Every collection the pass reads or writes, and the lease's. */
const COMMAND_COLLECTIONS = [
  'conversions',
  'points',
  'referralpayouts',
  'users',
  'feerates',
  'offers',
  'referralprogrammes',
  'walletadjustments',
  LEASES,
] as const;

const PROGRAMME_ID = new Types.ObjectId('657001000000000000000001');
const FEE_RATE_ID = new Types.ObjectId('657002000000000000000001');
const OFFER_ID = new Types.ObjectId('657003000000000000000001');
const INVITER_ID = new Types.ObjectId('657004000000000000000001');
const MEMBER_ID = new Types.ObjectId('657004000000000000000002');
const FROZEN_MEMBER_ID = new Types.ObjectId('657004000000000000000003');
const PURCHASE_ID = new Types.ObjectId('657005000000000000000001');
const OWED_ID = new Types.ObjectId('657005000000000000000002');

const pointCalls = callLog();
const delegateCalls = callLog();

@Module({
  imports: [
    MongooseModule.forFeature([
      { name: Conversion.name, schema: ConversionSchema },
      { name: Point.name, schema: PointSchema },
      { name: User.name, schema: UserSchema },
      { name: FeeRate.name, schema: FeeRateSchema },
      { name: ReferralPayout.name, schema: ReferralPayoutSchema },
      { name: Offer.name, schema: OfferSchema },
      { name: WalletAdjustment.name, schema: WalletAdjustmentSchema },
      { name: ReferralProgramme.name, schema: ReferralProgrammeSchema },
      {
        name: QuestProvisionalScoreLease.name,
        schema: QuestProvisionalScoreLeaseSchema,
      },
    ]),
  ],
  controllers: [PointController],
  providers: [
    TasksService,
    // The admin settings the pass reads, on their real models.
    ReferralProgrammeService,
    REFERRAL_PROGRAMME_PORT_PROVIDER,
    // The lease the fence takes; on main nothing injects it.
    LEASE_PORT_PROVIDER,
    DAILY_POINTS_PORT_PROVIDER,
    {
      // The Point ledger is outside the fence: its calls are recorded.
      provide: PointService,
      useValue: {
        hasOtherPurchaseCredit: async () => false,
        addPointsToUser: async (...args: unknown[]) => {
          pointCalls.record(...args);
          return {};
        },
      },
    },
    {
      provide: NotificationService,
      useValue: {
        dispatch: async (...args: unknown[]) => {
          delegateCalls.record('NotificationService.dispatch', ...args);
          return { status: 'sent' };
        },
      },
    },
    {
      provide: AnalyticsService,
      useValue: {
        capture: async (...args: unknown[]) => {
          delegateCalls.record('AnalyticsService.capture', ...args);
        },
      },
    },
    // The controller's other routes; the run never reaches them.
    { provide: QuestMediaQaService, useValue: {} },
    { provide: QuestTaskCatalogService, useValue: {} },
    { provide: QuestRevisionService, useValue: {} },
  ],
})
class SavePointsRecordedModule {}

const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

const get = (route: string): RecordedRequest => ({
  method: 'GET',
  path: route,
});

/**
 * Each Nest `Logger.warn` call, an object argument as JSON: the held purchase
 * line is a structured object that `String()` would print as `[object Object]`.
 */
function loggerWarnLog(): EffectSource {
  let spy: jest.SpyInstance | undefined;
  return {
    begin() {
      spy?.mockRestore();
      spy = jest
        .spyOn(Logger.prototype, 'warn')
        .mockImplementation(() => undefined);
    },
    end() {
      const lines = (spy?.mock.calls ?? []).map((call) =>
        call.map((part) =>
          typeof part === 'string' ? part : JSON.stringify(part),
        ),
      );
      spy?.mockRestore();
      spy = undefined;
      return lines;
    },
  };
}

/**
 * The first argument of each Nest `Logger.error` call, never the stack. The
 * error filter's arrow is written `->`, so the recordings stay ASCII.
 */
function loggerErrorLog(): EffectSource {
  let spy: jest.SpyInstance | undefined;
  return {
    begin() {
      spy?.mockRestore();
      spy = jest
        .spyOn(Logger.prototype, 'error')
        .mockImplementation(() => undefined);
    },
    end() {
      const lines = (spy?.mock.calls ?? []).map((call) =>
        String(call[0]).replace(/\u2192/g, '->'),
      );
      spy?.mockRestore();
      spy = undefined;
      return lines;
    },
  };
}

function readyPurchase(
  id: Types.ObjectId,
  userId: Types.ObjectId,
  conversionId: number,
  extra: Record<string, unknown> = {},
) {
  const base = {
    _id: id,
    conversion_id: conversionId,
    source: 'involve',
    provider_account: 'default',
    provider_conversion_id: `prov-${conversionId}`,
    offer_id: 101,
    merchant_id: 501,
    offer_name: 'Shop Alpha',
    user_id: userId,
    aff_sub1: `user_id:${userId.toHexString()}`,
    conversion_status: 'approved',
    currency: 'THB',
    sale_amount: 300,
    payout: 40,
    datetime_conversion: new Date('2026-11-10T05:00:00.000Z'),
    legacy_point_reconciliation_status: 'ready',
    legacy_point_reconciliation_version: 1,
  };
  return {
    ...base,
    legacy_point_payout_key: legacyPurchasePointKey(base),
    ...extra,
  };
}

/** A completed purchase whose inviter bonus is still owed (the sweep's row). */
function owedPurchase(attempts: number) {
  return readyPurchase(OWED_ID, MEMBER_ID, 9102, {
    add_point: true,
    legacy_point_reconciliation_status: 'completed',
    legacy_point_amount: 300,
    legacy_point_completed_at: new Date('2026-11-11T05:00:00.000Z'),
    referral_bonus_dispatch_status: 'pending',
    referral_bonus_dispatch_attempts: attempts,
  });
}

const member = (
  id: Types.ObjectId,
  name: string,
  extra: Record<string, unknown> = {},
) => ({
  _id: id,
  id_firebase: `fb-${name}`,
  username: name,
  email: `${name}@gogocash.test`,
  country: 'TH',
  market: 'TH',
  wallet_frozen: false,
  disabled: false,
  referred_by: INVITER_ID.toHexString(),
  referral_bonus_eligible: true,
  ...extra,
});

type Fixture = {
  users?: Record<string, unknown>[];
  conversions?: Record<string, unknown>[];
};

type Step = {
  name: string;
  fixture: Fixture;
  /** Something wrong with the store for this step; returns the undo. */
  fault?: (connection: Connection) => () => void;
};

const STEPS: Step[] = [
  { name: '01-nothing-due', fixture: {} },
  {
    name: '02-pays-a-ready-purchase-and-its-inviter',
    fixture: {
      users: [member(MEMBER_ID, 'member')],
      conversions: [readyPurchase(PURCHASE_ID, MEMBER_ID, 9101)],
    },
  },
  {
    name: '03-holds-a-frozen-members-purchase',
    fixture: {
      users: [member(FROZEN_MEMBER_ID, 'frozen', { wallet_frozen: true })],
      conversions: [readyPurchase(PURCHASE_ID, FROZEN_MEMBER_ID, 9103)],
    },
  },
  {
    name: '04-sweep-settles-an-owed-bonus',
    fixture: {
      users: [member(MEMBER_ID, 'member')],
      conversions: [owedPurchase(2)],
    },
  },
  {
    name: '05-sweep-records-a-failed-bonus-when-offers-cannot-be-read',
    fixture: {
      users: [member(MEMBER_ID, 'member')],
      conversions: [owedPurchase(2)],
    },
    fault: (connection) => {
      const spy = jest
        .spyOn(connection.model(Offer.name), 'find')
        .mockImplementation(() => {
          throw new Error('mongo down');
        });
      return () => spy.mockRestore();
    },
  },
  {
    name: '06-a-purchase-that-cannot-be-paid-fails-the-run',
    fixture: {
      users: [member(MEMBER_ID, 'member')],
      conversions: [
        readyPurchase(PURCHASE_ID, MEMBER_ID, 9106, {
          // The writer recomputes the key and refuses one that differs.
          legacy_point_payout_key: 'legacy:purchase:conversion:not-this-one',
        }),
      ],
    },
  },
];

/** Set per connection or per second, as in recorded-response.ts. */
const TRANSPORT_HEADERS = new Set(['connection', 'date', 'keep-alive']);

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** A lease command with each minted owner token written as one placeholder. */
function withoutOwnerTokens(value: unknown): unknown {
  if (typeof value === 'string' && UUID.test(value)) return '<owner token>';
  if (Array.isArray(value)) return value.map(withoutOwnerTokens);
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>).map(([key, inner]) => [
        key,
        withoutOwnerTokens(inner),
      ]),
    );
  }
  return value;
}

describeLocalMongo('GET /point/save-points, recorded (#6403)', () => {
  const connRef = (): Connection => connection();
  const effects: Record<string, EffectSource> = {
    conversions: changedRowsIn(connRef, 'conversions', {
      omitInsertedId: true,
    }),
    referralpayouts: changedRowsIn(connRef, 'referralpayouts', {
      omitInsertedId: true,
    }),
    referralprogrammes: changedRowsIn(connRef, 'referralprogrammes'),
    'PointService.addPointsToUser': pointCalls.source,
    delegates: delegateCalls.source,
    warnings: loggerWarnLog(),
    errors: loggerErrorLog(),
    commands: mongoCommandLog(connRef, COMMAND_COLLECTIONS),
  };
  const { replay, connection, server } = useRecordedApp(
    'save-points',
    baseMongoUri!,
    {
      modules: [SavePointsRecordedModule],
      guards: [
        AuthAdminGuard,
        RolesGuard,
        FirebaseAuthGuard,
        RateLimitGuard,
        TermsAcceptanceGuard,
      ],
      user: RECORDED_HQ_ADMIN,
      env: {
        // The API's own settings: it never owns the crons.
        CRON_ENABLED: 'false',
        [FENCE_SWITCH]: undefined,
        PURCHASE_PAYOUT_REPAIR: undefined,
        REFERRAL_BONUS_SETTLE_ENABLED: undefined,
        REFERRAL_BONUS_CLAWBACK_ENABLED: undefined,
        REFERRAL_V2_ENABLED: undefined,
        MAX_CAP_ENFORCE_FROM: undefined,
        PAYOUT_RECORD_DUAL_WRITE_ENABLED: undefined,
      },
      mongo: { monitorCommands: true },
      effects,
    },
  );

  const objectId = Types.ObjectId as unknown as {
    PROCESS_UNIQUE: Uint8Array;
    index: number;
  };

  beforeAll(async () => {
    // Every id this process mints is the frozen time, a fixed process part
    // and a counter that each step starts at zero.
    objectId.PROCESS_UNIQUE = new Uint8Array([6, 4, 0, 3, 1]);
    // The lease's unique key, as production holds it (stage-0-evidence.md).
    // The schema has autoIndex off, so the boot does not build it.
    await connection().model(QuestProvisionalScoreLease.name).createIndexes();
  });

  /** Empties what the pass touches and seeds `fixture` on the shared base. */
  async function resetTo(fixture: Fixture): Promise<void> {
    for (const name of COMMAND_COLLECTIONS) {
      await connection().collection(name).deleteMany({});
    }
    await connection().collection('referralprogrammes').insertOne({
      _id: PROGRAMME_ID,
      inviter_reward_percent: 12,
      inviter_max_cap: 1,
    });
    await connection().collection('feerates').insertOne({
      _id: FEE_RATE_ID,
      system: 30,
      max_cap: 500,
      referral_bonus_percent: 15,
    });
    await connection().collection('offers').insertOne({
      _id: OFFER_ID,
      offer_id: 101,
      merchant_id: 501,
      offer_name: 'Shop Alpha',
      source: 'involve',
      status: 'approved',
      max_cap: 500,
    });
    await connection()
      .collection('users')
      .insertMany([
        {
          _id: INVITER_ID,
          id_firebase: 'fb-inviter',
          username: 'inviter',
          email: 'inviter@gogocash.test',
          country: 'TH',
          market: 'TH',
        },
        ...(fixture.users ?? []),
      ]);
    if (fixture.conversions?.length) {
      await connection()
        .collection('conversions')
        .insertMany(
          // A copy: insertMany writes `_id` into what it is given.
          fixture.conversions.map((row) => ({ ...row })),
        );
    }
    objectId.index = 0;
  }

  describe('with the switch unset: the recordings made on main', () => {
    it.each(STEPS.map((step) => [step.name, step] as const))(
      '%s',
      async (name, step) => {
        await resetTo(step.fixture);
        const undo = step.fault?.(connection());
        try {
          await replay(name, get(ROUTE));
        } finally {
          undo?.();
        }
      },
    );
  });

  /** The step as `replay` builds it, without comparing it to a file. */
  async function liveStep(req: RecordedRequest) {
    for (const source of Object.values(effects)) await source.begin();
    const res = await request(server()).get(req.path);
    const json = /\bjson\b/.test(String(res.headers['content-type']));
    const live = {
      request: req,
      response: {
        status: res.status,
        headers: Object.fromEntries(
          Object.keys(res.headers)
            .filter((header) => !TRANSPORT_HEADERS.has(header))
            .sort()
            .map((header) => [header, res.headers[header]]),
        ),
        body: json ? JSON.parse(res.text) : res.text,
      },
      effects: {} as Record<string, unknown>,
    };
    for (const [key, source] of Object.entries(effects)) {
      live.effects[key] = await source.end();
    }
    live.effects = JSON.parse(JSON.stringify(live.effects));
    return live;
  }

  function recording(name: string): unknown {
    return JSON.parse(
      readFileSync(
        path.join(
          __dirname,
          '..',
          'test-support',
          'recorded',
          'save-points',
          `${name}.json`,
        ),
        'utf8',
      ),
    );
  }

  /**
   * The driver's `new` flag in a recorded findAndModify, written through a
   * key: the sweep that refuses Mongoose's deprecated option of that name in
   * code (common/mongoose-return-document.sweep.spec.ts) reads text, and a
   * recorded command is not an option.
   */
  const RETURNS_NEW = 'new';

  /**
   * Mongoose's timestamps add this stage to each pipeline write of the lease
   * (its schema has `timestamps: true`), with the frozen time.
   */
  const STAMPED = {
    $set: { updatedAt: { $date: '2026-11-15T05:00:00.000Z' } },
  };

  /** What a run that finds the lease free sends to the lease's collection. */
  const LEASE_TAKEN_AND_RELEASED = [
    {
      op: 'findAndModify',
      collection: LEASES,
      filter: {
        lease_key: LEASE_KEY,
        $expr: { $lte: ['$expires_at', '$$NOW'] },
      },
      update: [
        {
          $set: {
            lease_key: { $ifNull: ['$lease_key', LEASE_KEY] },
            owner_token: '<owner token>',
            expires_at: { $add: ['$$NOW', 60_000] },
            createdAt: { $ifNull: ['$createdAt', '$$NOW'] },
          },
        },
        STAMPED,
      ],
      upsert: false,
      [RETURNS_NEW]: true,
    },
    {
      op: 'find',
      collection: LEASES,
      filter: { lease_key: LEASE_KEY },
      limit: 1,
      sort: null,
      projection: { _id: 1 },
    },
    {
      op: 'findAndModify',
      collection: LEASES,
      filter: { lease_key: LEASE_KEY, owner_token: { $exists: false } },
      update: [
        {
          $set: {
            lease_key: { $ifNull: ['$lease_key', LEASE_KEY] },
            owner_token: '<owner token>',
            expires_at: { $add: ['$$NOW', 60_000] },
            createdAt: { $ifNull: ['$createdAt', '$$NOW'] },
          },
        },
        STAMPED,
      ],
      upsert: true,
      [RETURNS_NEW]: true,
    },
    {
      op: 'update',
      collection: LEASES,
      filter: { lease_key: LEASE_KEY, owner_token: '<owner token>' },
      update: [{ $set: { expires_at: { $add: ['$$NOW', 0] } } }, STAMPED],
      upsert: false,
      multi: false,
    },
  ];

  /**
   * The three row sources read their collection when a step ends, while the
   * command log still listens: every recording ends with these, on main too.
   */
  const ROW_SOURCE_READS = [
    'conversions',
    'referralpayouts',
    'referralprogrammes',
  ].map((collection) => ({
    op: 'find',
    collection,
    filter: {},
    limit: null,
    sort: {},
    projection: null,
  }));

  describe('with DAILY_POINTS_FENCE_ENABLED=1', () => {
    beforeAll(() => {
      process.env[FENCE_SWITCH] = '1';
    });
    afterAll(() => {
      delete process.env[FENCE_SWITCH];
    });

    it.each(STEPS.map((step) => [step.name, step] as const))(
      '%s: the same answer and effects as on main, and only the lease commands are new',
      async (name, step) => {
        await resetTo(step.fixture);
        const undo = step.fault?.(connection());
        let live: Awaited<ReturnType<typeof liveStep>>;
        try {
          live = await liveStep(get(ROUTE));
        } finally {
          undo?.();
        }
        const commands = live.effects.commands as Array<{
          collection?: unknown;
        }>;
        expect({
          ...live,
          effects: {
            ...live.effects,
            commands: commands.filter((c) => c.collection !== LEASES),
          },
        }).toStrictEqual(recording(name));
        expect(
          withoutOwnerTokens(commands.filter((c) => c.collection === LEASES)),
        ).toStrictEqual(LEASE_TAKEN_AND_RELEASED);
      },
    );

    it('answers 409 DAILY_POINTS_RUN_IN_PROGRESS while another run holds the lease, and sends nothing but the lease read', async () => {
      await resetTo(STEPS[1].fixture);
      // Another process's run: taken a moment ago, 60 s to go.
      await connection()
        .collection(LEASES)
        .insertOne({
          lease_key: LEASE_KEY,
          owner_token: 'another-run',
          expires_at: new Date('2099-01-01T00:00:00.000Z'),
        });

      const live = await liveStep(get(ROUTE));

      expect(live.response.status).toBe(409);
      expect(live.response.body).toStrictEqual({
        statusCode: 409,
        message:
          'A daily points run is already in progress. Nothing was run. Try again when it has finished.',
        code: 'DAILY_POINTS_RUN_IN_PROGRESS',
        timestamp: '2026-11-15T05:00:00.000Z',
        path: ROUTE,
      });
      expect({
        conversions: live.effects.conversions,
        referralpayouts: live.effects.referralpayouts,
        referralprogrammes: live.effects.referralprogrammes,
        points: live.effects['PointService.addPointsToUser'],
        delegates: live.effects.delegates,
        warnings: live.effects.warnings,
        commands: withoutOwnerTokens(live.effects.commands),
      }).toStrictEqual({
        conversions: [],
        referralpayouts: [],
        referralprogrammes: [],
        points: [],
        delegates: [],
        warnings: [],
        // The take finds the record unexpired, reads that it exists, and
        // stops: the run's first read of conversions never happens. The three
        // reads after it are the row sources' own, as in every recording.
        commands: [
          ...LEASE_TAKEN_AND_RELEASED.slice(0, 2),
          ...ROW_SOURCE_READS,
        ],
      });
      expect(live.effects.errors).toStrictEqual([
        'GET /point/save-points -> 409: A daily points run is already in progress. Nothing was run. Try again when it has finished.',
      ]);
    });
  });
});
