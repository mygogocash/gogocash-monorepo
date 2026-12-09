import path from 'node:path';

import { Module } from '@nestjs/common';
import { Types } from 'mongoose';
import type { Pool } from 'pg';

import { AuthAdminGuard } from 'src/admin/jwt-auth-admin.guard';
import { RolesGuard } from 'src/admin/roles.guard';
import { AnalyticsService } from 'src/analytics/analytics.service';
import { FirebaseAuthGuard } from 'src/auth/firebase-auth.guard';
import { RateLimitGuard } from 'src/auth/rate-limit.guard';
import { POSTGRES_POOL } from 'src/data-access/data-access.module';
import { LeasePort } from 'src/data-access/lease.port';
import { TermsAcceptanceGuard } from 'src/legal-documents/terms-acceptance.guard';
import { NotificationService } from 'src/notification/notification.service';
import { legacyPurchasePointKey } from 'src/tasks/legacy-reward-identity';
import type { TestPostgres } from 'src/test-support/local-postgres';
import {
  checkEveryStepReplayed,
  jestRunFilter,
} from 'src/test-support/recorded-boot';
import {
  callLog,
  RECORDED_HQ_ADMIN,
  type EffectSource,
} from 'src/test-support/recorded-response';
import { rateCurrencyUSD } from 'src/utils/helper';

import { DailyPointsPort } from './daily-points.port';
import { PostgresDailyPointsAdapter } from './daily-points.postgres.adapter';
import { PointController } from './point.controller';
import { PointService } from './point.service';
import { QuestMediaQaService } from './quest-media-qa.service';
import { QuestRevisionService } from './quest-revision.service';
import { QuestTaskCatalogService } from './quest-task-catalog.service';
import { ReferralProgrammePort } from './referral-programme.port';
import { PostgresReferralProgrammeAdapter } from './referral-programme.postgres.adapter';
import { ReferralProgrammeService } from './referral-programme.service';
import { TasksService } from './tasksService';
import {
  bootPgPointApp,
  describePgPointRecorded,
  freezePgPointClock,
  insertPgConversion,
  insertPgFeeRate,
  insertPgOffer,
  insertPgReferralProgramme,
  insertPgUser,
  loggerErrorLog,
  loggerLogLog,
  loggerWarnLog,
  createPgPointLeaseAdapter,
  pgPointRecordedHttp,
  truncatePgTables,
  withRefusedPgRowWrite,
  type PgHttpServer,
} from './testing/postgres-point-recording-kit';

jest.mock('src/utils/helper', () => {
  const actual =
    jest.requireActual<typeof import('src/utils/helper')>('src/utils/helper');
  return {
    ...actual,
    rateCurrencyUSD: jest.fn().mockResolvedValue({ THB: 35 }),
  };
});

type Row = Record<string, unknown>;

const DIR = path.join(__dirname, '../test-support/recorded/daily-points');
const ROUTE = '/point/save-points';
const FENCE_SWITCH = 'DAILY_POINTS_FENCE_ENABLED';

const PROGRAMME_ID = new Types.ObjectId('659001000000000000000001');
const FEE_RATE_ID = new Types.ObjectId('659002000000000000000001');
const OFFER_ID = new Types.ObjectId('659003000000000000000001');
const INVITER_ID = new Types.ObjectId('659004000000000000000001');
const MEMBER_ID = new Types.ObjectId('659004000000000000000002');
const FROZEN_MEMBER_ID = new Types.ObjectId('659004000000000000000003');
const LONE_MEMBER_ID = new Types.ObjectId('659004000000000000000004');
const LEGACY_CREDITED_CONVERSION_ID = 9599;

const NOW = new Date('2026-11-15T05:00:00.000Z');
const DAY = 24 * 60 * 60 * 1000;
const REPAIR_CUTOFF = new Date(NOW.getTime() - 90 * DAY);
const OFF_FROM = new Date('2026-11-05T05:00:00.000Z');
const BOUGHT = new Date('2026-11-10T05:00:00.000Z');
const APPROVED = new Date('2026-11-12T05:00:00.000Z');

const purchaseId = (n: number): Types.ObjectId =>
  new Types.ObjectId(`659005${String(n).padStart(18, '0')}`);

function without(row: Row, ...keys: string[]): Row {
  const copy = { ...row };
  for (const key of keys) delete copy[key];
  return copy;
}

const member = (id: Types.ObjectId, name: string, extra: Row = {}): Row => ({
  _id: id,
  id_firebase: `fb-${name}`,
  username: name,
  email: `${name}@gogocash.test`,
  country: 'TH',
  market: 'TH',
  wallet_frozen: false,
  disabled: false,
  ...extra,
});

const invitedMember = () =>
  member(MEMBER_ID, 'member', {
    referred_by: INVITER_ID.toHexString(),
    referral_bonus_eligible: true,
  });

function purchase(n: number, userId: Types.ObjectId, extra: Row = {}): Row {
  return {
    _id: purchaseId(n),
    conversion_id: 9500 + n,
    source: 'involve',
    provider_account: 'default',
    provider_conversion_id: `prov-${9500 + n}`,
    offer_id: 101,
    merchant_id: 501,
    offer_name: 'Shop Alpha',
    user_id: userId,
    aff_sub1: `user_id:${userId.toHexString()}`,
    conversion_status: 'approved',
    currency: 'THB',
    sale_amount: 300,
    payout: 40,
    datetime_conversion: BOUGHT,
    ...extra,
  };
}

const unstamped = (n: number, userId: Types.ObjectId, extra: Row = {}): Row =>
  purchase(n, userId, { lifecycle_occurred_at: APPROVED, ...extra });

function ready(n: number, userId: Types.ObjectId, extra: Row = {}): Row {
  const base = purchase(n, userId);
  return {
    ...base,
    legacy_point_reconciliation_status: 'ready',
    legacy_point_reconciliation_version: 1,
    legacy_point_payout_key: legacyPurchasePointKey(base),
    ...extra,
  };
}

describePgPointRecorded('daily-points PG19 recorded parity (#6424)', () => {
  jest.setTimeout(120_000);

  let server: TestPostgres;
  let pool: Pool;
  let schema: string;
  let httpServer: () => PgHttpServer;
  let closeApp: () => Promise<void>;
  let dailyPointsAdapter: PostgresDailyPointsAdapter;

  const pointCalls = callLog();
  const delegateCalls = callLog();

  beforeAll(async () => {
    @Module({
      controllers: [PointController],
      providers: [
        TasksService,
        ReferralProgrammeService,
        {
          provide: ReferralProgrammePort,
          inject: [POSTGRES_POOL],
          useFactory: (pgPool: Pool) =>
            new PostgresReferralProgrammeAdapter(
              pgPool,
              process.env.POSTGRES_SCHEMA,
            ),
        },
        {
          provide: LeasePort,
          inject: [POSTGRES_POOL],
          useFactory: (pgPool: Pool) =>
            createPgPointLeaseAdapter(pgPool, process.env.POSTGRES_SCHEMA!),
        },
        {
          provide: DailyPointsPort,
          inject: [POSTGRES_POOL],
          useFactory: (pgPool: Pool) => {
            dailyPointsAdapter = new PostgresDailyPointsAdapter(
              pgPool,
              process.env.POSTGRES_SCHEMA,
            );
            return dailyPointsAdapter;
          },
        },
        {
          provide: PointService,
          useValue: {
            hasOtherPurchaseCredit: async (...args: unknown[]) => {
              pointCalls.record('hasOtherPurchaseCredit', ...args);
              return args[1] === LEGACY_CREDITED_CONVERSION_ID;
            },
            addPointsToUser: async (...args: unknown[]) => {
              pointCalls.record('addPointsToUser', ...args);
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
        { provide: QuestMediaQaService, useValue: {} },
        { provide: QuestTaskCatalogService, useValue: {} },
        { provide: QuestRevisionService, useValue: {} },
      ],
    })
    class DailyPointsPgModule {}

    const booted = await bootPgPointApp({
      label: 'dailypoints',
      modules: [DailyPointsPgModule],
      guards: [
        AuthAdminGuard,
        RolesGuard,
        FirebaseAuthGuard,
        RateLimitGuard,
        TermsAcceptanceGuard,
      ],
      user: RECORDED_HQ_ADMIN,
      env: {
        CRON_ENABLED: undefined,
        SCHEDULER_LOCK_ENABLED: undefined,
        [FENCE_SWITCH]: undefined,
        PURCHASE_PAYOUT_REPAIR: undefined,
        REFERRAL_BONUS_SETTLE_ENABLED: undefined,
        REFERRAL_BONUS_CLAWBACK_ENABLED: undefined,
        REFERRAL_V2_ENABLED: undefined,
        MAX_CAP_ENFORCE_FROM: undefined,
        UPSIZE_MAX_CAP_ENFORCE_FROM: undefined,
        PAYOUT_RECORD_DUAL_WRITE_ENABLED: undefined,
      },
    });
    server = booted.server;
    pool = booted.pool;
    schema = booted.schema;
    httpServer = () => booted.app.getHttpServer();
    closeApp = booted.close;
  });

  afterAll(async () => {
    try {
      checkEveryStepReplayed(replay.unreplayed(), DIR, jestRunFilter());
    } finally {
      await closeApp?.();
      await server?.stop();
    }
  });

  beforeEach(() => {
    freezePgPointClock(NOW);
    jest.mocked(rateCurrencyUSD).mockResolvedValue({ THB: 35 } as never);
  });

  afterEach(() => {
    jest.restoreAllMocks();
    jest.useRealTimers();
  });

  const effects: Record<string, EffectSource> = {
    PointService: pointCalls.source,
    delegates: delegateCalls.source,
    logs: loggerLogLog(),
    warnings: loggerWarnLog(),
    errors: loggerErrorLog(),
  };

  const replay = pgPointRecordedHttp(() => httpServer(), DIR, { effects });

  type Step = {
    name: string;
    repair?: 'dry' | 'apply';
    payoutRecords?: '1';
    rate?: Record<string, number>;
    programme?: Row;
    fixture: { users?: Row[]; conversions?: Row[] };
    fault?: (fn: () => Promise<void>) => Promise<void>;
  };

  const STEPS: Step[] = [
    {
      name: '01-repair-dry-reports-what-it-would-make-payable-and-writes-nothing',
      repair: 'dry',
      fixture: {
        users: [invitedMember()],
        conversions: [
          unstamped(1, MEMBER_ID),
          unstamped(2, MEMBER_ID, { currency: 'USD', sale_amount: 10 }),
        ],
      },
    },
    {
      name: '02-repair-apply-stamps-each-purchase-then-pays-it-in-the-same-run',
      repair: 'apply',
      fixture: {
        users: [invitedMember()],
        conversions: [
          unstamped(1, MEMBER_ID),
          unstamped(2, MEMBER_ID, { currency: 'USD', sale_amount: 10 }),
        ],
      },
    },
    {
      name: '03-repair-refuses-each-row-the-writer-or-the-plan-would-refuse',
      repair: 'apply',
      fixture: {
        users: [invitedMember()],
        conversions: [
          unstamped(3, MEMBER_ID, { quest_synthetic_reward: true }),
          unstamped(4, MEMBER_ID, {
            legacy_point_reconciliation_status: 'quarantined',
          }),
          without(
            unstamped(5, MEMBER_ID),
            'conversion_id',
            'provider_conversion_id',
          ),
          unstamped(6, MEMBER_ID, {
            aff_sub1: `user_id:${INVITER_ID.toHexString()}`,
          }),
          without(unstamped(7, MEMBER_ID, { user_id: 'member-7' }), 'aff_sub1'),
          without(
            unstamped(8, MEMBER_ID, { aff_sub1: 'user_id:guest' }),
            'user_id',
          ),
          without(unstamped(9, MEMBER_ID), 'user_id', 'aff_sub1'),
          unstamped(10, MEMBER_ID, { currency: 'EUR' }),
          unstamped(11, MEMBER_ID, { legacy_point_amount: 12.5 }),
          unstamped(12, MEMBER_ID, { payout: Infinity }),
          unstamped(13, MEMBER_ID, {
            conversion_id: LEGACY_CREDITED_CONVERSION_ID,
          }),
          unstamped(14, MEMBER_ID),
        ],
      },
    },
    {
      name: '04-repair-read-fails-loudly-the-award-still-pays-and-the-run-fails-last',
      repair: 'apply',
      fixture: {
        users: [invitedMember()],
        conversions: [unstamped(15, MEMBER_ID), ready(16, MEMBER_ID)],
      },
      fault: async (fn) => {
        const spy = jest
          .spyOn(dailyPointsAdapter, 'purchasesToMakePayable')
          .mockRejectedValueOnce(new Error('mongo down'));
        try {
          await fn();
        } finally {
          spy.mockRestore();
        }
      },
    },
    {
      name: '05-repair-a-refused-stamp-leaves-the-later-candidates-stamped-and-the-run-fails-last',
      repair: 'apply',
      fixture: {
        users: [member(LONE_MEMBER_ID, 'lone')],
        conversions: [
          unstamped(17, LONE_MEMBER_ID),
          unstamped(18, LONE_MEMBER_ID),
          unstamped(19, LONE_MEMBER_ID),
        ],
      },
      fault: async (fn) =>
        withRefusedPgRowWrite(
          pool,
          schema,
          'conversions',
          `NEW.id = '${purchaseId(17).toHexString()}'`,
          fn,
        ),
    },
    {
      name: '06-repaired-windows-take-each-branch-and-each-bound',
      repair: 'apply',
      fixture: {
        users: [member(LONE_MEMBER_ID, 'lone')],
        conversions: [
          unstamped(20, LONE_MEMBER_ID),
          without(unstamped(21, LONE_MEMBER_ID), 'lifecycle_occurred_at'),
          unstamped(22, LONE_MEMBER_ID, { lifecycle_occurred_at: null }),
          unstamped(23, LONE_MEMBER_ID, {
            lifecycle_occurred_at: REPAIR_CUTOFF,
          }),
          unstamped(24, LONE_MEMBER_ID, {
            lifecycle_occurred_at: new Date(REPAIR_CUTOFF.getTime() - 1),
          }),
          unstamped(25, LONE_MEMBER_ID, { lifecycle_occurred_at: NOW }),
          without(
            unstamped(26, LONE_MEMBER_ID, {
              datetime_conversion: new Date(NOW.getTime() - 1),
            }),
            'lifecycle_occurred_at',
          ),
          without(
            unstamped(27, LONE_MEMBER_ID, {
              datetime_conversion: new Date(REPAIR_CUTOFF.getTime() - 1),
            }),
            'lifecycle_occurred_at',
          ),
          ready(28, LONE_MEMBER_ID, {
            datetime_conversion: new Date('2026-07-20T05:00:00.000Z'),
            lifecycle_occurred_at: new Date('2026-08-01T05:00:00.000Z'),
            purchase_points_held_at: new Date('2026-08-02T05:00:00.000Z'),
            purchase_points_hold_reason: 'frozen',
          }),
        ],
      },
    },
    {
      name: '07-off-window-takes-the-ten-day-bound-and-a-held-purchase',
      fixture: {
        users: [member(LONE_MEMBER_ID, 'lone')],
        conversions: [
          ready(29, LONE_MEMBER_ID, { datetime_conversion: OFF_FROM }),
          ready(30, LONE_MEMBER_ID, {
            datetime_conversion: new Date(OFF_FROM.getTime() - 1),
          }),
          ready(31, LONE_MEMBER_ID, { datetime_conversion: NOW }),
          ready(32, LONE_MEMBER_ID, {
            datetime_conversion: new Date(NOW.getTime() - 1),
          }),
          ready(33, LONE_MEMBER_ID, {
            datetime_conversion: new Date(OFF_FROM.getTime() - DAY),
            lifecycle_occurred_at: APPROVED,
          }),
          ready(34, LONE_MEMBER_ID, {
            datetime_conversion: new Date('2026-10-01T05:00:00.000Z'),
            purchase_points_held_at: new Date('2026-10-02T05:00:00.000Z'),
            purchase_points_hold_reason: 'frozen',
          }),
          without(ready(35, LONE_MEMBER_ID), 'user_id'),
        ],
      },
    },
    {
      name: '08-award-pays-and-skips-each-kind-with-no-dollar-rate',
      rate: {},
      fixture: {
        users: [invitedMember(), member(LONE_MEMBER_ID, 'lone')],
        conversions: [
          ready(36, MEMBER_ID),
          ready(37, LONE_MEMBER_ID, {
            conversion_id: LEGACY_CREDITED_CONVERSION_ID,
          }),
          ready(38, LONE_MEMBER_ID, { currency: 'USD', sale_amount: 10 }),
          ready(39, LONE_MEMBER_ID, {
            currency: 'USD',
            sale_amount: 10,
            legacy_point_amount: 350,
          }),
        ],
      },
    },
    {
      name: '09-award-holds-a-frozen-members-purchase-on-its-first-night',
      fixture: {
        users: [member(FROZEN_MEMBER_ID, 'frozen', { wallet_frozen: true })],
        conversions: [ready(40, FROZEN_MEMBER_ID)],
      },
    },
    {
      name: '10-award-a-purchase-held-the-night-before-writes-and-logs-nothing',
      fixture: {
        users: [member(FROZEN_MEMBER_ID, 'frozen', { wallet_frozen: true })],
        conversions: [
          ready(41, FROZEN_MEMBER_ID, {
            purchase_points_held_at: new Date('2026-11-14T05:00:00.000Z'),
            purchase_points_hold_reason: 'frozen',
          }),
        ],
      },
    },
    {
      name: '11-award-a-purchase-that-cannot-be-paid-fails-the-run-after-the-next-is-paid',
      fixture: {
        users: [member(LONE_MEMBER_ID, 'lone')],
        conversions: [
          ready(42, LONE_MEMBER_ID, {
            legacy_point_payout_key: 'legacy:purchase:conversion:not-this-one',
          }),
          ready(43, LONE_MEMBER_ID),
        ],
      },
    },
    {
      name: '12-payout-record-dual-write-records-the-inviters-bonus',
      payoutRecords: '1',
      fixture: {
        users: [invitedMember()],
        conversions: [ready(44, MEMBER_ID)],
      },
    },
    {
      name: '13-paused-programme-pays-the-member-and-keeps-the-bonus-owed',
      programme: { referral_bonus_paused: true },
      fixture: {
        users: [invitedMember()],
        conversions: [ready(45, MEMBER_ID)],
      },
    },
  ];

  async function resetTo(step: Step): Promise<void> {
    await truncatePgTables(pool, schema, [
      'quest_provisional_score_leases',
      'payout_records',
      'wallet_adjustments',
      'referralpayouts',
      'conversions',
      'offers',
      'fee_rates',
      'referralprogrammes',
      'users',
    ]);
    await insertPgReferralProgramme(pool, schema, {
      _id: PROGRAMME_ID,
      inviter_reward_percent: 12,
      inviter_max_cap: 1,
      ...step.programme,
    });
    await insertPgFeeRate(pool, schema, {
      _id: FEE_RATE_ID,
      system: 30,
      max_cap: 500,
      referral_bonus_percent: 15,
    });
    await insertPgOffer(pool, schema, {
      _id: OFFER_ID,
      offer_id: 101,
      merchant_id: 501,
      offer_name: 'Shop Alpha',
      source: 'involve',
      status: 'approved',
      max_cap: 500,
    });
    await insertPgUser(pool, schema, {
      _id: INVITER_ID,
      id_firebase: 'fb-inviter',
      username: 'inviter',
      email: 'inviter@gogocash.test',
      country: 'TH',
      market: 'TH',
    });
    for (const user of step.fixture.users ?? []) {
      await insertPgUser(pool, schema, user);
    }
    for (const conv of step.fixture.conversions ?? []) {
      await insertPgConversion(pool, schema, conv);
    }
  }

  async function inStep<T>(step: Step, body: () => Promise<T>): Promise<T> {
    const saved = {
      PURCHASE_PAYOUT_REPAIR: process.env.PURCHASE_PAYOUT_REPAIR,
      PAYOUT_RECORD_DUAL_WRITE_ENABLED:
        process.env.PAYOUT_RECORD_DUAL_WRITE_ENABLED,
    };
    const set = (key: keyof typeof saved, value: string | undefined) => {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    };
    set('PURCHASE_PAYOUT_REPAIR', step.repair);
    set('PAYOUT_RECORD_DUAL_WRITE_ENABLED', step.payoutRecords);
    if (step.rate) {
      jest.mocked(rateCurrencyUSD).mockResolvedValueOnce(step.rate as never);
    }
    try {
      if (step.fault) {
        let out!: T;
        await step.fault(async () => {
          out = await body();
        });
        return out;
      }
      return await body();
    } finally {
      for (const [key, value] of Object.entries(saved)) {
        set(key as keyof typeof saved, value);
      }
    }
  }

  it.each(STEPS.map((step) => [step.name, step] as const))(
    '%s',
    async (name, step) => {
      await resetTo(step);
      await inStep(step, () => replay(name, { method: 'GET', path: ROUTE }));
    },
  );

  describe('with DAILY_POINTS_FENCE_ENABLED=1', () => {
    beforeAll(() => {
      process.env[FENCE_SWITCH] = '1';
    });
    afterAll(() => {
      delete process.env[FENCE_SWITCH];
    });

    it.each(STEPS.map((step) => [step.name, step] as const))(
      '%s (fenced)',
      async (name, step) => {
        await resetTo(step);
        await inStep(step, () => replay(name, { method: 'GET', path: ROUTE }));
      },
    );
  });
});
