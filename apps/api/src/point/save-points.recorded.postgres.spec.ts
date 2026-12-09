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
import { callLog, RECORDED_HQ_ADMIN } from 'src/test-support/recorded-response';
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
  loggerWarnLog,
  createPgPointLeaseAdapter,
  pgPointRecordedHttp,
  truncatePgTables,
  withBrokenPgTable,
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

const DIR = path.join(__dirname, '../test-support/recorded/save-points');
const ROUTE = '/point/save-points';

const PROGRAMME_ID = new Types.ObjectId('657001000000000000000001');
const FEE_RATE_ID = new Types.ObjectId('657002000000000000000001');
const OFFER_ID = new Types.ObjectId('657003000000000000000001');
const INVITER_ID = new Types.ObjectId('657004000000000000000001');
const MEMBER_ID = new Types.ObjectId('657004000000000000000002');
const FROZEN_MEMBER_ID = new Types.ObjectId('657004000000000000000003');

const NOW = new Date('2026-11-15T05:00:00.000Z');
const BOUGHT = new Date('2026-11-10T05:00:00.000Z');
const COMPLETED = new Date('2026-11-11T05:00:00.000Z');

const purchaseId = (n: number): Types.ObjectId =>
  new Types.ObjectId(`657005${String(n).padStart(18, '0')}`);

function readyPurchase(
  n: number,
  userId: Types.ObjectId,
  extra: Row = {},
): Row {
  const base: Row = {
    _id: purchaseId(n),
    conversion_id: 9100 + n,
    source: 'involve',
    provider_account: 'default',
    provider_conversion_id: `prov-${9100 + n}`,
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
    legacy_point_reconciliation_status: 'ready',
    legacy_point_reconciliation_version: 1,
    add_point: false,
    ...extra,
  };
  return {
    legacy_point_payout_key: legacyPurchasePointKey(base),
    ...base,
  };
}

describePgPointRecorded('save-points PG19 recorded parity (#6424)', () => {
  jest.setTimeout(120_000);

  let server: TestPostgres;
  let pool: Pool;
  let schema: string;
  let httpServer: () => PgHttpServer;
  let closeApp: () => Promise<void>;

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
          useFactory: (pgPool: Pool) =>
            new PostgresDailyPointsAdapter(pgPool, process.env.POSTGRES_SCHEMA),
        },
        {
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
        { provide: QuestMediaQaService, useValue: {} },
        { provide: QuestTaskCatalogService, useValue: {} },
        { provide: QuestRevisionService, useValue: {} },
      ],
    })
    class SavePointsPgModule {}

    const booted = await bootPgPointApp({
      label: 'savepoints',
      modules: [SavePointsPgModule],
      guards: [
        AuthAdminGuard,
        RolesGuard,
        FirebaseAuthGuard,
        RateLimitGuard,
        TermsAcceptanceGuard,
      ],
      user: RECORDED_HQ_ADMIN,
      env: {
        CRON_ENABLED: 'false',
        SCHEDULER_LOCK_ENABLED: undefined,
        DAILY_POINTS_FENCE_ENABLED: undefined,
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
    jest.useRealTimers();
  });

  const replay = pgPointRecordedHttp(() => httpServer(), DIR, {
    effects: {
      'PointService.addPointsToUser': pointCalls.source,
      delegates: delegateCalls.source,
      warnings: loggerWarnLog(),
      errors: loggerErrorLog(),
    },
  });

  async function seed(
    options: {
      users?: Row[];
      conversions?: Row[];
    } = {},
  ): Promise<void> {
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
    for (const user of options.users ?? []) {
      await insertPgUser(pool, schema, user);
    }
    for (const conv of options.conversions ?? []) {
      await insertPgConversion(pool, schema, conv);
    }
  }

  const invitedMember = (): Row => ({
    _id: MEMBER_ID,
    id_firebase: 'fb-member',
    username: 'member',
    email: 'member@gogocash.test',
    country: 'TH',
    market: 'TH',
    wallet_frozen: false,
    disabled: false,
    referred_by: INVITER_ID.toHexString(),
    referral_bonus_eligible: true,
  });

  const frozenMember = (): Row => ({
    _id: FROZEN_MEMBER_ID,
    id_firebase: 'fb-frozen',
    username: 'frozen',
    email: 'frozen@gogocash.test',
    country: 'TH',
    market: 'TH',
    wallet_frozen: true,
    disabled: false,
  });

  const loneMember = (): Row => ({
    _id: MEMBER_ID,
    id_firebase: 'fb-member',
    username: 'member',
    email: 'member@gogocash.test',
    country: 'TH',
    market: 'TH',
    wallet_frozen: false,
    disabled: false,
  });

  it('01-nothing-due', async () => {
    await seed();
    await replay('01-nothing-due', { method: 'GET', path: ROUTE });
  });

  it('02-pays-a-ready-purchase-and-its-inviter', async () => {
    await seed({
      users: [invitedMember()],
      conversions: [readyPurchase(1, MEMBER_ID)],
    });
    await replay('02-pays-a-ready-purchase-and-its-inviter', {
      method: 'GET',
      path: ROUTE,
    });
  });

  it('03-holds-a-frozen-members-purchase', async () => {
    await seed({
      users: [frozenMember()],
      conversions: [readyPurchase(1, FROZEN_MEMBER_ID)],
    });
    await replay('03-holds-a-frozen-members-purchase', {
      method: 'GET',
      path: ROUTE,
    });
  });

  it('04-sweep-settles-an-owed-bonus', async () => {
    await seed({
      users: [invitedMember()],
      conversions: [
        readyPurchase(2, MEMBER_ID, {
          legacy_point_reconciliation_status: 'completed',
          legacy_point_amount: 300,
          legacy_point_completed_at: COMPLETED,
          add_point: true,
          referral_bonus_dispatch_status: 'pending',
          referral_bonus_dispatch_attempts: 0,
        }),
      ],
    });
    await replay('04-sweep-settles-an-owed-bonus', {
      method: 'GET',
      path: ROUTE,
    });
  });

  it('05-sweep-records-a-failed-bonus-when-offers-cannot-be-read', async () => {
    await seed({
      users: [invitedMember()],
      conversions: [
        readyPurchase(2, MEMBER_ID, {
          legacy_point_reconciliation_status: 'completed',
          legacy_point_amount: 300,
          legacy_point_completed_at: COMPLETED,
          add_point: true,
          referral_bonus_dispatch_status: 'failed',
          referral_bonus_dispatch_attempts: 2,
          referral_bonus_dispatch_next_attempt_at: NOW,
        }),
      ],
    });
    await withBrokenPgTable(pool, schema, 'offers', async () => {
      await replay(
        '05-sweep-records-a-failed-bonus-when-offers-cannot-be-read',
        { method: 'GET', path: ROUTE },
      );
    });
  });

  it('06-a-purchase-that-cannot-be-paid-fails-the-run', async () => {
    await seed({
      users: [loneMember()],
      conversions: [
        readyPurchase(1, MEMBER_ID, {
          legacy_point_payout_key: 'legacy:purchase:conversion:not-this-one',
        }),
      ],
    });
    await replay('06-a-purchase-that-cannot-be-paid-fails-the-run', {
      method: 'GET',
      path: ROUTE,
    });
  });
});
