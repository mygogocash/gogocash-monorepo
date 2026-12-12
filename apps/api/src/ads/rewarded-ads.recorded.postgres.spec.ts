import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { Global, Module } from '@nestjs/common';
import { Types } from 'mongoose';
import type { Pool } from 'pg';

import { AnalyticsService } from 'src/analytics/analytics.service';
import { MemberGuardAccountsModule } from 'src/auth/member-guard-accounts.module';
import { FirebaseAuthGuard } from 'src/auth/firebase-auth.guard';
import { RateLimitGuard } from 'src/auth/rate-limit.guard';
import { DailyCheckinModule } from 'src/daily-checkin/daily-checkin.module';
import { DailyCheckinService } from 'src/daily-checkin/daily-checkin.service';
import {
  pgSql,
  pgTable,
  toPgExecutor,
  type PgQueryExecutor,
} from 'src/data-access/postgres/pg-sql';
import { TermsAcceptanceGuard } from 'src/legal-documents/terms-acceptance.guard';
import { PointModule } from 'src/point/point.module';
import { PointService } from 'src/point/point.service';
import {
  callLog,
  type RecordedRequest,
} from 'src/test-support/recorded-response';
import {
  assertReplayedAll,
  bootPgTestServer,
  createPgHttpApp,
  describeWhenPg,
  encodeJson,
  RECORDED_NOW,
  replayPgHttpRecording,
  saveEnv,
} from 'src/affiliate/testing/networks-recorded.postgres';

import { RewardedAdsModule } from './rewarded-ads.module';
import { RewardedAdsSsvVerifier } from './rewarded-ads-ssv-verifier';

(globalThis as unknown as Record<string, number>).__rewardedAdsRecordedUuid = 0;

jest.mock('node:crypto', () => {
  const actual =
    jest.requireActual<typeof import('node:crypto')>('node:crypto');
  return {
    ...actual,
    randomUUID: () => {
      const slot = globalThis as unknown as Record<string, number>;
      const next = (slot.__rewardedAdsRecordedUuid ?? 0) + 1;
      slot.__rewardedAdsRecordedUuid = next;
      return `00000000-0000-4000-8000-${String(next).padStart(12, '0')}`;
    },
  };
});
jest.mock('crypto', () => {
  const actual = jest.requireActual<typeof import('crypto')>('crypto');
  return {
    ...actual,
    randomUUID: () => {
      const slot = globalThis as unknown as Record<string, number>;
      const next = (slot.__rewardedAdsRecordedUuid ?? 0) + 1;
      slot.__rewardedAdsRecordedUuid = next;
      return `00000000-0000-4000-8000-${String(next).padStart(12, '0')}`;
    },
  };
});

const DIR = join(__dirname, '../test-support/recorded/rewarded-ads');
const MEMBER = new Types.ObjectId('6550aa000000000000000001');
const PERMIT = (n: number) =>
  `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

const mints = callLog();
const events = callLog();

/**
 * Writes a mint's ledger row as the real PointService would, so the reads
 * that ask whether an ad's points were written (#9095: a double's offer and
 * its boost's `claimed`) see the same ledger as in production. Set once the
 * database is up.
 */
let writeLedgerRow: ((args: unknown[]) => Promise<void>) | undefined;

@Module({
  providers: [
    {
      provide: PointService,
      useValue: {
        netPointsForAction: async () => 7,
        addPointsToUser: async (...args: unknown[]) => mints.record(...args),
        // The ad callback writes under the member lock since #9046. Its first
        // five arguments are the ones addPointsToUser took, so it logs them
        // under the same recorded effect and the recordings pin the same
        // ledger writes; the sixth (what the lock refuses) is pinned by the
        // service's own specs.
        addPointsUnderMemberLock: async (...args: unknown[]) => {
          mints.record(...args.slice(0, 5));
          await writeLedgerRow?.(args);
          return 'inserted';
        },
        memberMergeState: async () => 'open',
      },
    },
  ],
  exports: [PointService],
})
class PointLedgerStandInModule {}

@Global()
@Module({
  providers: [
    {
      provide: AnalyticsService,
      useValue: { capture: (...args: unknown[]) => events.record(...args) },
    },
  ],
  exports: [AnalyticsService],
})
class AnalyticsStandInModule {}

const unsignedSsv = {
  verify: async (queryString: string) => {
    const query = new URLSearchParams(queryString);
    return {
      ad_unit: query.get('ad_unit') ?? undefined,
      custom_data: query.get('custom_data') ?? '',
      transaction_id: query.get('transaction_id') ?? '',
      user_id: query.get('user_id') ?? '',
      key_id: 'recorded',
    };
  },
};

const permit = (body: Record<string, unknown>): RecordedRequest => ({
  method: 'POST',
  path: '/ads/rewarded/permit',
  body,
});
const status: RecordedRequest = { method: 'GET', path: '/ads/rewarded/status' };
const checkin: RecordedRequest = {
  method: 'GET',
  path: '/rewards/daily-checkin',
};
const ssv = (
  method: 'GET' | 'POST',
  customData: string,
  transactionId: string,
  userId = MEMBER.toHexString(),
): RecordedRequest => ({
  method,
  path: `/ads/rewarded/ssv?ad_unit=ca-app-pub-1%2F2&custom_data=${customData}&transaction_id=${transactionId}&user_id=${userId}&signature=unsigned&key_id=1`,
});

const STEPS: Array<[string, RecordedRequest]> = [
  ['01-checkin-status-unclaimed', checkin],
  [
    '02-checkin-claim',
    {
      method: 'POST',
      path: '/rewards/daily-checkin/claim',
      headers: { 'idempotency-key': 'checkin-2026-11-15' },
      body: {},
    },
  ],
  ['03-status-fresh', status],
  ['04-permit-unknown-placement', permit({ placementId: 'banner' })],
  [
    '05-permit-daily-bonus-with-grant',
    permit({ placementId: 'daily_bonus', grant: { source: 'daily_checkin' } }),
  ],
  [
    '06-permit-double-quest-not-granted',
    permit({
      placementId: 'double_reward',
      grant: {
        source: 'quest_task',
        questId: '6550bb000000000000000001',
        taskKey: 'task-1',
      },
    }),
  ],
  ['07-permit-daily-bonus', permit({ placementId: 'daily_bonus' })],
  ['08-permit-daily-bonus-again', permit({ placementId: 'daily_bonus' })],
  ['09-status-outstanding', status],
  ['10-permit-checkin-boost', permit({ placementId: 'daily_checkin_boost' })],
  ['11-status-boost-outstanding', status],
  ['12-ssv-unknown-permit', ssv('GET', 'recorded-unknown', 'tx-unknown')],
  [
    '13-ssv-other-member',
    ssv('GET', PERMIT(2), 'tx-boost-1', '6550aa000000000000000002'),
  ],
  ['14-ssv-replaced-permit', ssv('GET', PERMIT(1), 'tx-bonus-0')],
  ['15-ssv-checkin-boost', ssv('GET', PERMIT(2), 'tx-boost-1')],
  ['16-ssv-checkin-boost-replay', ssv('POST', PERMIT(2), 'tx-boost-1')],
  [
    '17-ssv-checkin-boost-other-transaction',
    ssv('POST', PERMIT(2), 'tx-boost-2'),
  ],
  ['18-checkin-status-boosted', checkin],
  ['19-status-boost-paid', status],
  [
    '20-permit-checkin-boost-again',
    permit({ placementId: 'daily_checkin_boost' }),
  ],
  ['21-permit-daily-bonus-second', permit({ placementId: 'daily_bonus' })],
  ['22-ssv-daily-bonus', ssv('POST', PERMIT(3), 'tx-bonus-1')],
  ['23-ssv-daily-bonus-replay', ssv('GET', PERMIT(3), 'tx-bonus-1')],
  ['24-permit-daily-bonus-third', permit({ placementId: 'daily_bonus' })],
  ['25-status-permit-expired', status],
  ['26-ssv-expired-permit', ssv('GET', PERMIT(4), 'tx-bonus-2')],
  [
    '27-permit-daily-bonus-after-expiry',
    permit({ placementId: 'daily_bonus' }),
  ],
  ['28-ssv-daily-bonus-last', ssv('GET', PERMIT(5), 'tx-bonus-3')],
  ['29-status-at-cap', status],
  ['30-permit-daily-bonus-at-cap', permit({ placementId: 'daily_bonus' })],
  ['31-checkin-status-at-cap', checkin],
];

const AFTER_EXPIRY = new Date('2026-11-15T05:16:00.000Z');

describeWhenPg('RewardedAds recorded PG parity', () => {
  jest.setTimeout(120_000);
  const replayed = new Set<string>();
  const restoreEnv = saveEnv([
    'DATA_STORE',
    'POSTGRES_URL',
    'REWARDED_ADS_ENABLED',
    'REWARDED_ADS_DOUBLE_ENABLED',
    'REWARDED_ADS_DAILY_CAP',
    'REWARDED_ADS_POINTS',
    'REWARDED_ADS_DOUBLE_MAX_POINTS',
    'DAILY_CHECKIN_ENABLED',
    'DAILY_CHECKIN_SCHEDULE',
  ]);
  let pool: Pool;
  let db: PgQueryExecutor;
  let stopPg: () => Promise<void>;
  let app: Awaited<ReturnType<typeof createPgHttpApp>>['app'];
  let closeApp: () => Promise<void>;

  beforeAll(async () => {
    process.env.DATA_STORE = 'postgres';
    process.env.POSTGRES_URL =
      'postgres://testuser:testpass@127.0.0.1:5432/test?sslmode=require';
    process.env.REWARDED_ADS_ENABLED = '1';
    process.env.REWARDED_ADS_DOUBLE_ENABLED = '1';
    process.env.REWARDED_ADS_DAILY_CAP = '4';
    process.env.REWARDED_ADS_POINTS = '3';
    process.env.REWARDED_ADS_DOUBLE_MAX_POINTS = '50';
    process.env.DAILY_CHECKIN_ENABLED = '1';
    process.env.DAILY_CHECKIN_SCHEDULE = '10,10,10,10,15,15,25';

    jest.useFakeTimers({
      doNotFake: [
        'nextTick',
        'setImmediate',
        'setTimeout',
        'clearTimeout',
        'setInterval',
        'clearInterval',
        'performance',
      ],
    });
    jest.setSystemTime(RECORDED_NOW);

    const pg = await bootPgTestServer('public');
    pool = pg.pool;
    db = toPgExecutor(pool);
    writeLedgerRow = async ([userId, point, conversionId, action, key]) => {
      await db.execute(pgSql`
        INSERT INTO ${pgTable('points', 'public')} (
          id, user_id, user_id_kind, conversion_id, point, type, action,
          idempotency_key, created_at, updated_at
        )
        SELECT
          ${new Types.ObjectId().toHexString()},
          ${String(userId)},
          'objectid',
          ${Number(conversionId)}::double precision,
          ${Number(point)}::double precision,
          'add',
          ${String(action)},
          ${String(key)},
          now(),
          now()
        -- A replayed key writes nothing, as the real write replays it.
        WHERE NOT EXISTS (
          SELECT 1 FROM ${pgTable('points', 'public')}
          WHERE idempotency_key = ${String(key)}
        )
      `);
    };
    stopPg = pg.stop;

    jest
      .spyOn(
        DailyCheckinService.prototype as unknown as {
          ensureStorageReady: () => Promise<void>;
        },
        'ensureStorageReady',
      )
      .mockResolvedValue(undefined);

    await db.execute(pgSql`
      INSERT INTO ${pgTable('users', 'public')} (
        id, id_firebase, market, username, disabled, created_at
      )
      VALUES (
        ${MEMBER.toHexString()},
        'firebase-rewarded-ads-member',
        'TH',
        'rewarded_member',
        false,
        ${new Date('2026-10-01T00:00:00.000Z').toISOString()}::timestamptz
      )
    `);

    const permitsTable = pgTable('rewarded_ad_permits', 'public');
    const seedPermits = [
      {
        permitId: 'seed-today-1',
        dayKey: '2026-11-15',
        updatedAt: '2026-11-15T03:30:00.000Z',
        expiresAt: '2026-11-15T03:45:00.000Z',
        txId: 'seed-tx-today-1',
      },
      {
        permitId: 'seed-yday-1',
        dayKey: '2026-11-14',
        updatedAt: '2026-11-14T10:00:00.000Z',
        expiresAt: '2026-11-14T10:15:00.000Z',
        txId: 'seed-tx-yday-1',
      },
      {
        permitId: 'seed-yday-2',
        dayKey: '2026-11-14',
        updatedAt: '2026-11-14T11:00:00.000Z',
        expiresAt: '2026-11-14T11:15:00.000Z',
        txId: 'seed-tx-yday-2',
      },
      {
        permitId: 'seed-yday-3',
        dayKey: '2026-11-14',
        updatedAt: '2026-11-14T12:00:00.000Z',
        expiresAt: '2026-11-14T12:15:00.000Z',
        txId: 'seed-tx-yday-3',
      },
    ];
    for (const p of seedPermits) {
      await db.execute(pgSql`
        INSERT INTO ${permitsTable} (
          id, permit_id, user_id, placement_id, status, day_key,
          expires_at, ssv_transaction_id, point_idempotency_key,
          reward_points, points_settled_at, created_at, updated_at
        )
        VALUES (
          ${new Types.ObjectId().toHexString()},
          ${p.permitId},
          ${MEMBER.toHexString()},
          'daily_bonus',
          'consumed',
          ${p.dayKey},
          ${p.expiresAt}::timestamptz,
          ${p.txId},
          ${`ad:${p.permitId}`},
          '3',
          ${p.updatedAt}::timestamptz,
          ${p.updatedAt}::timestamptz,
          ${p.updatedAt}::timestamptz
        )
      `);
    }

    const built = await createPgHttpApp({
      pool,
      modules: [
        MemberGuardAccountsModule,
        RewardedAdsModule,
        DailyCheckinModule,
        AnalyticsStandInModule,
      ],
      guards: [FirebaseAuthGuard, TermsAcceptanceGuard, RateLimitGuard],
      user: {
        _id: MEMBER.toHexString(),
        userId: MEMBER.toHexString(),
        sub: MEMBER.toHexString(),
        market: 'TH',
      },
      overrideModules: [
        { target: PointModule, replacement: PointLedgerStandInModule },
      ],
      overrideProviders: [
        { token: RewardedAdsSsvVerifier, useValue: unsignedSsv },
      ],
    });
    app = built.app;
    closeApp = built.close;
    (
      globalThis as unknown as Record<string, number>
    ).__rewardedAdsRecordedUuid = 0;
  });

  afterAll(async () => {
    jest.useRealTimers();
    restoreEnv();
    try {
      await closeApp?.();
      assertReplayedAll(DIR, replayed);
    } finally {
      await stopPg?.();
    }
  });

  it.each(STEPS)('%s', async (name, req) => {
    if (name === '25-status-permit-expired') {
      jest.setSystemTime(AFTER_EXPIRY);
    }
    mints.source.begin();
    events.source.begin();
    await replayPgHttpRecording({
      app,
      dir: DIR,
      name,
      req,
      replayed,
      normalizeBody: (body) => {
        if (
          body &&
          typeof body === 'object' &&
          'lastGrantAt' in body &&
          typeof (body as Record<string, unknown>).lastGrantAt === 'string' &&
          (name === '19-status-boost-paid' ||
            name === '25-status-permit-expired' ||
            name === '29-status-at-cap')
        ) {
          // PG adapter sets updated_at = now() on the server (wall clock, not fake timers).
          return {
            ...(body as Record<string, unknown>),
            lastGrantAt:
              name === '29-status-at-cap'
                ? AFTER_EXPIRY.toISOString()
                : RECORDED_NOW.toISOString(),
          };
        }
        return body;
      },
    });
    const rec = JSON.parse(readFileSync(join(DIR, `${name}.json`), 'utf8')) as {
      effects?: {
        'PointService.addPointsToUser'?: unknown[];
        'AnalyticsService.capture'?: unknown[];
      };
    };
    const recordedMints = mints.source.end();
    const recordedEvents = events.source.end();
    if (rec.effects?.['PointService.addPointsToUser']) {
      expect(encodeJson(recordedMints)).toEqual(
        rec.effects['PointService.addPointsToUser'],
      );
    }
    if (rec.effects?.['AnalyticsService.capture']) {
      expect(encodeJson(recordedEvents)).toEqual(
        rec.effects['AnalyticsService.capture'],
      );
    }
  });
});
