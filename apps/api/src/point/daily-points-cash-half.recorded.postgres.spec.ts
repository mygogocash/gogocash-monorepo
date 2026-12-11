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
  insertPgReferralPayout,
  insertPgReferralProgramme,
  insertPgUser,
  loggerErrorLog,
  loggerLogLog,
  loggerWarnLog,
  createPgPointLeaseAdapter,
  pgPointRecordedHttp,
  truncatePgTables,
  withBrokenPgTable,
  withReadOnlyPgTable,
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

const DIR = path.join(
  __dirname,
  '../test-support/recorded/daily-points-cash-half',
);
const ROUTE = '/point/save-points';
const FENCE_SWITCH = 'DAILY_POINTS_FENCE_ENABLED';
const BONUS_OFFER_NAME = 'referral_bonus_conversion';

const PROGRAMME_ID = new Types.ObjectId('65b001000000000000000001');
const FEE_RATE_ID = new Types.ObjectId('65b002000000000000000001');
const OFFER_ID = new Types.ObjectId('65b003000000000000000001');
const INVITER_ID = new Types.ObjectId('65b004000000000000000001');
const MEMBER_ID = new Types.ObjectId('65b004000000000000000002');
const UNSTAMPED_MEMBER_ID = new Types.ObjectId('65b004000000000000000003');
const LONE_MEMBER_ID = new Types.ObjectId('65b004000000000000000004');

const NOW = new Date('2026-11-15T05:00:00.000Z');
const BOUGHT = new Date('2026-11-10T05:00:00.000Z');
const COMPLETED = new Date('2026-11-13T05:00:00.000Z');
const FRIEND_BOUGHT = new Date('2026-10-20T03:00:00.000Z');
const MINTED_PENDING = new Date('2026-11-01T03:00:00.000Z');
const MINTED_PAID = new Date('2026-10-22T03:00:00.000Z');
const PARTNER_PAID_AT = new Date('2026-11-05T03:00:00.000Z');
const NIGHT_BEFORE = new Date('2026-11-14T05:00:00.000Z');

const purchaseId = (n: number): Types.ObjectId =>
  new Types.ObjectId(`65b005${String(n).padStart(18, '0')}`);
const bonusId = (n: number): Types.ObjectId =>
  new Types.ObjectId(`65b006${String(n).padStart(18, '0')}`);
const payoutId = (n: number): Types.ObjectId =>
  new Types.ObjectId(`65b007${String(n).padStart(18, '0')}`);

const friendKey = (id: number): string =>
  String(friendOrder(id).legacy_point_payout_key);
const bonusKey = (id: number): string =>
  `referral:bonus:v1:source:${friendKey(id)}`;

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

const unstampedMember = () =>
  member(UNSTAMPED_MEMBER_ID, 'unstamped', {
    referred_by: INVITER_ID.toHexString(),
  });

function purchase(n: number, userId: Types.ObjectId, extra: Row = {}): Row {
  return {
    _id: purchaseId(n),
    conversion_id: 9800 + n,
    source: 'involve',
    provider_account: 'default',
    provider_conversion_id: `prov-${9800 + n}`,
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

function owed(
  n: number,
  userId: Types.ObjectId,
  attempts: number,
  extra: Row = {},
): Row {
  return ready(n, userId, {
    legacy_point_reconciliation_status: 'completed',
    legacy_point_amount: 300,
    legacy_point_completed_at: COMPLETED,
    add_point: true,
    referral_bonus_dispatch_status: 'pending',
    referral_bonus_dispatch_attempts: attempts,
    ...extra,
  });
}

function friendOrder(id: number, extra: Row = {}): Row {
  const base: Row = {
    _id: purchaseId(id),
    conversion_id: id,
    source: 'involve',
    provider_account: 'default',
    provider_conversion_id: `friend-${id}`,
    offer_id: 101,
    merchant_id: 501,
    offer_name: 'Shop Alpha',
    user_id: MEMBER_ID,
    aff_sub1: `user_id:${MEMBER_ID.toHexString()}`,
    conversion_status: 'approved',
    partner_status: 'approved',
    currency: 'THB',
    sale_amount: 700,
    payout: 100,
    datetime_conversion: FRIEND_BOUGHT,
  };
  return {
    ...base,
    legacy_point_payout_key: legacyPurchasePointKey(base),
    ...extra,
  };
}

function bonus(n: number, id: number, extra: Row = {}): Row {
  return {
    _id: bonusId(n),
    conversion_id: -id,
    source: 'involve',
    offer_name: BONUS_OFFER_NAME,
    user_id: INVITER_ID,
    aff_sub1: `user_id:${INVITER_ID.toHexString()}`,
    conversion_status: 'pending',
    payout: 10.5,
    currency: 'THB',
    datetime_conversion: MINTED_PENDING,
    referral_bonus_payout_key: bonusKey(id),
    referral_bonus_source_conversion_id: id,
    ...extra,
  };
}

function payoutRow(id: number, extra: Row = {}): Row {
  return {
    _id: payoutId(id),
    referrer_id: INVITER_ID,
    referee_id: MEMBER_ID,
    source_conversion_id: id,
    source_payout_key: friendKey(id),
    source_amount: 100,
    percent: 15,
    bonus_amount: 10.5,
    idempotency_key: bonusKey(id),
    createdAt: MINTED_PENDING,
    ...extra,
  };
}

describePgPointRecorded(
  'daily-points-cash-half PG19 recorded parity (#6424)',
  () => {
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
                return false;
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
      class DailyPointsCashHalfPgModule {}

      const booted = await bootPgPointApp({
        label: 'cashhalf',
        modules: [DailyPointsCashHalfPgModule],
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

    const replay = pgPointRecordedHttp(() => httpServer(), DIR, {
      effects,
      normalizeRecordedEffect(key, recorded, live) {
        if (key !== 'errors') return { recorded, live };
        const recErrs = [...((recorded as string[]) ?? [])];
        const liveErrs = [...((live as string[]) ?? [])];
        const mapPair = (livePrefix: string, recLine: string) => {
          const lIdx = liveErrs.findIndex((e) => e.startsWith(livePrefix));
          const rIdx = recErrs.indexOf(recLine);
          if (lIdx >= 0 && rIdx >= 0) {
            liveErrs[lIdx] = recErrs[rIdx];
          }
        };
        mapPair(
          'referral bonus sweep could not record an outcome:',
          'referral bonus sweep could not record an outcome: MongoServerError',
        );
        mapPair(
          'Referral bonus settle failed on',
          'Referral bonus settle could not settle one bonus: MongoServerError.',
        );
        mapPair(
          'Referral bonus clawback could not take back one bonus:',
          'Referral bonus clawback could not take back one bonus: MongoServerError.',
        );
        return { recorded: recErrs, live: liveErrs };
      },
    });

    type Step = {
      name: string;
      settle?: '1' | 'dry-run';
      clawback?: '1' | 'dry-run';
      programme?: Row;
      fixture: {
        users?: Row[];
        conversions?: Row[];
        referralPayouts?: Row[];
      };
      before?: () => Promise<void>;
      fault?: (fn: () => Promise<void>) => Promise<void>;
    };

    const STEPS: Step[] = [
      {
        name: '01-sweep-pays-each-owed-bonus-and-records-its-outcome',
        fixture: {
          users: [invitedMember(), member(LONE_MEMBER_ID, 'lone')],
          conversions: [
            ready(1, MEMBER_ID),
            owed(2, MEMBER_ID, 2),
            owed(3, LONE_MEMBER_ID, 0),
            owed(4, MEMBER_ID, 1, { referral_bonus_dispatch_percent: 20 }),
          ],
        },
      },
      {
        name: '02-sweep-waits-without-spending-an-attempt-for-a-friend-not-stamped-yet',
        fixture: {
          users: [unstampedMember()],
          conversions: [owed(5, UNSTAMPED_MEMBER_ID, 3)],
        },
      },
      {
        name: '03-sweep-counts-a-failed-attempt-and-exhausts-the-eighth',
        fixture: {
          users: [invitedMember()],
          conversions: [owed(6, MEMBER_ID, 2), owed(7, MEMBER_ID, 7)],
        },
        fault: (fn) => withBrokenPgTable(pool, schema, 'offers', fn),
      },
      {
        name: '04-sweep-reads-only-owed-bonuses-that-are-due',
        fixture: {
          users: [member(LONE_MEMBER_ID, 'lone')],
          conversions: [
            without(
              owed(10, LONE_MEMBER_ID, 0),
              'referral_bonus_dispatch_attempts',
            ),
            owed(11, LONE_MEMBER_ID, 0, {
              referral_bonus_dispatch_status: 'failed',
              referral_bonus_dispatch_next_attempt_at: NOW,
            }),
            owed(12, LONE_MEMBER_ID, 7, { conversion_status: 'paid' }),
            owed(13, LONE_MEMBER_ID, 0, {
              referral_bonus_dispatch_status: 'settled',
            }),
            owed(14, LONE_MEMBER_ID, 0, {
              referral_bonus_dispatch_status: 'exhausted',
            }),
            owed(15, LONE_MEMBER_ID, 8),
            owed(16, LONE_MEMBER_ID, 0, {
              referral_bonus_dispatch_next_attempt_at: new Date(
                NOW.getTime() + 1,
              ),
            }),
            owed(17, LONE_MEMBER_ID, 0, { conversion_status: 'pending' }),
            owed(18, LONE_MEMBER_ID, 0, { conversion_status: ' approved' }),
            owed(19, LONE_MEMBER_ID, 0, { add_point: false }),
            owed(20, LONE_MEMBER_ID, 0, {
              legacy_point_reconciliation_status: 'quarantined',
            }),
          ],
        },
      },
      {
        name: '05-sweep-a-refused-outcome-write-is-logged-and-the-next-row-is-still-recorded',
        fixture: {
          users: [member(LONE_MEMBER_ID, 'lone')],
          conversions: [
            owed(21, LONE_MEMBER_ID, 0),
            owed(22, LONE_MEMBER_ID, 0),
          ],
        },
        fault: (fn) =>
          withRefusedPgRowWrite(
            pool,
            schema,
            'conversions',
            `NEW.id = '${purchaseId(21).toHexString()}'`,
            fn,
          ),
      },
      {
        name: '06-sweep-read-fails-after-the-award-and-the-run-stops-before-settle-and-clawback',
        settle: '1',
        clawback: '1',
        fixture: {
          users: [member(LONE_MEMBER_ID, 'lone')],
          conversions: [ready(23, LONE_MEMBER_ID), owed(24, LONE_MEMBER_ID, 0)],
        },
        fault: async (fn) => {
          const spy = jest
            .spyOn(dailyPointsAdapter, 'owedReferralBonuses')
            .mockRejectedValueOnce(new Error('mongo down'));
          try {
            await fn();
          } finally {
            spy.mockRestore();
          }
        },
      },
      {
        name: '07-settle-apply-promotes-voids-waits-and-frees-a-slot-left-counted',
        settle: '1',
        fixture: {
          users: [invitedMember()],
          conversions: [
            friendOrder(9901, {
              partner_status: 'paid',
              partner_paid_at: PARTNER_PAID_AT,
            }),
            friendOrder(9902, {
              conversion_status: 'rejected',
              partner_status: 'rejected',
            }),
            friendOrder(9903),
            bonus(1, 9901),
            bonus(2, 9902),
            bonus(3, 9903),
            bonus(4, 9904),
            bonus(5, 9905, {
              conversion_status: 'rejected',
              referral_bonus_void_reason: 'source_rejected',
              referral_bonus_slot_freed_at: null,
            }),
          ],
          referralPayouts: [
            payoutRow(9901),
            payoutRow(9902),
            payoutRow(9903),
            payoutRow(9905, { voided_at: null }),
          ],
        },
      },
      {
        name: '08-settle-dry-run-reports-what-it-would-do-and-writes-nothing',
        settle: 'dry-run',
        fixture: {
          users: [invitedMember()],
          conversions: [
            friendOrder(9901, {
              partner_status: 'paid',
              partner_paid_at: PARTNER_PAID_AT,
            }),
            friendOrder(9902, {
              conversion_status: 'rejected',
              partner_status: 'rejected',
            }),
            bonus(1, 9901),
            bonus(2, 9902),
          ],
          referralPayouts: [payoutRow(9901), payoutRow(9902)],
        },
      },
      {
        name: '09-settle-and-clawback-skip-while-payouts-are-on-hold',
        settle: '1',
        clawback: '1',
        programme: { referral_bonus_paused: true },
        fixture: {
          users: [invitedMember()],
          conversions: [
            friendOrder(9901, {
              partner_status: 'paid',
              partner_paid_at: PARTNER_PAID_AT,
            }),
            bonus(1, 9901),
            friendOrder(9906, {
              conversion_status: 'rejected',
              partner_status: 'rejected',
            }),
            bonus(6, 9906, {
              conversion_status: 'approved',
              datetime_conversion: MINTED_PAID,
            }),
          ],
          referralPayouts: [payoutRow(9901), payoutRow(9906)],
        },
      },
      {
        name: '10-an-unreadable-hold-skips-settle-and-clawback-and-fails-the-run-last',
        settle: '1',
        clawback: '1',
        fixture: {
          users: [invitedMember()],
          conversions: [
            friendOrder(9901, {
              partner_status: 'paid',
              partner_paid_at: PARTNER_PAID_AT,
            }),
            bonus(1, 9901),
          ],
          referralPayouts: [payoutRow(9901)],
        },
        fault: async (fn) => {
          const spy = jest
            .spyOn(ReferralProgrammeService.prototype, 'rewardSettings')
            .mockRejectedValue(new Error('settings down'));
          try {
            await fn();
          } finally {
            spy.mockRestore();
          }
        },
      },
      {
        name: '11-settle-a-promotion-the-server-refuses-fails-the-run-last-after-the-void',
        settle: '1',
        fixture: {
          users: [invitedMember()],
          conversions: [
            friendOrder(9901, {
              partner_status: 'paid',
              partner_paid_at: PARTNER_PAID_AT,
            }),
            friendOrder(9902, {
              conversion_status: 'rejected',
              partner_status: 'rejected',
            }),
            bonus(1, 9901),
            bonus(2, 9902),
          ],
          referralPayouts: [payoutRow(9901), payoutRow(9902)],
        },
        fault: (fn) =>
          withRefusedPgRowWrite(
            pool,
            schema,
            'conversions',
            `NEW.id = '${bonusId(1).toHexString()}' AND NEW.conversion_status = 'approved'`,
            fn,
          ),
      },
      {
        name: '12-clawback-apply-takes-back-a-paid-bonus-whose-order-was-rejected',
        clawback: '1',
        fixture: {
          users: [invitedMember()],
          conversions: [
            friendOrder(9906, {
              conversion_status: 'rejected',
              partner_status: 'rejected',
            }),
            friendOrder(9907),
            bonus(6, 9906, {
              conversion_status: 'approved',
              datetime_conversion: MINTED_PAID,
            }),
            bonus(7, 9907, {
              conversion_status: 'approved',
              datetime_conversion: MINTED_PAID,
            }),
          ],
          referralPayouts: [payoutRow(9906), payoutRow(9907)],
        },
      },
      {
        name: '13-clawback-gives-back-a-bonus-whose-order-is-approved-again-and-only-gives-back',
        fixture: {
          users: [invitedMember()],
          conversions: [
            friendOrder(9908, { partner_reversal_open_at: NIGHT_BEFORE }),
            bonus(8, 9908, {
              conversion_status: 'approved',
              datetime_conversion: MINTED_PAID,
            }),
          ],
          referralPayouts: [payoutRow(9908)],
        },
        before: async () => {
          const report = await dailyPointsAdapter.clawBackReferralBonuses(
            {
              logger: {
                log: () => undefined,
                warn: (message: string) => {
                  throw new Error(`setup warned: ${message}`);
                },
                error: (message: string) => {
                  throw new Error(`setup failed: ${message}`);
                },
              },
            },
            { mode: 'apply', now: NIGHT_BEFORE },
          );
          if (report.tookBack !== 1 || report.failed !== 0) {
            throw new Error(
              `setup did not take bonus 8 back alone: ${JSON.stringify(report)}`,
            );
          }
          await pool.query(
            `UPDATE "${schema}".conversions
             SET partner_reversal_open_at = NULL
             WHERE id = $1`,
            [purchaseId(9908).toHexString()],
          );
          await insertPgConversion(
            pool,
            schema,
            friendOrder(9909, {
              conversion_status: 'rejected',
              partner_status: 'rejected',
            }),
          );
          await insertPgConversion(
            pool,
            schema,
            bonus(9, 9909, {
              conversion_status: 'approved',
              datetime_conversion: MINTED_PAID,
            }),
          );
          await insertPgReferralPayout(pool, schema, payoutRow(9909));
        },
      },
      {
        name: '14-clawback-dry-run-reports-and-writes-nothing',
        clawback: 'dry-run',
        fixture: {
          users: [invitedMember()],
          conversions: [
            friendOrder(9906, {
              conversion_status: 'rejected',
              partner_status: 'rejected',
            }),
            bonus(6, 9906, {
              conversion_status: 'approved',
              datetime_conversion: MINTED_PAID,
            }),
          ],
          referralPayouts: [payoutRow(9906)],
        },
      },
      {
        name: '15-clawback-a-line-the-server-refuses-fails-the-run-last',
        clawback: '1',
        fixture: {
          users: [invitedMember()],
          conversions: [
            friendOrder(9906, {
              conversion_status: 'rejected',
              partner_status: 'rejected',
            }),
            bonus(6, 9906, {
              conversion_status: 'approved',
              datetime_conversion: MINTED_PAID,
            }),
          ],
          referralPayouts: [payoutRow(9906)],
        },
        fault: (fn) =>
          withReadOnlyPgTable(pool, schema, 'wallet_adjustments', fn),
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
      for (const payout of step.fixture.referralPayouts ?? []) {
        await insertPgReferralPayout(pool, schema, payout);
      }
      if (step.before) await step.before();
    }

    async function inStep<T>(step: Step, body: () => Promise<T>): Promise<T> {
      const saved = {
        REFERRAL_BONUS_SETTLE_ENABLED:
          process.env.REFERRAL_BONUS_SETTLE_ENABLED,
        REFERRAL_BONUS_CLAWBACK_ENABLED:
          process.env.REFERRAL_BONUS_CLAWBACK_ENABLED,
      };
      const set = (key: keyof typeof saved, value: string | undefined) => {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      };
      set('REFERRAL_BONUS_SETTLE_ENABLED', step.settle);
      set('REFERRAL_BONUS_CLAWBACK_ENABLED', step.clawback);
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
          await inStep(step, () =>
            replay(name, { method: 'GET', path: ROUTE }),
          );
        },
      );
    });
  },
);
