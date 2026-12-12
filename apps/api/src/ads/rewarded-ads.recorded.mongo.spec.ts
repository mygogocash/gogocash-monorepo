import { Global, Module } from '@nestjs/common';
import { Types } from 'mongoose';

import { AnalyticsService } from 'src/analytics/analytics.service';
import { MemberGuardAccountsModule } from 'src/auth/member-guard-accounts.module';
import { RateLimitGuard } from 'src/auth/rate-limit.guard';
import { FirebaseAuthGuard } from 'src/auth/firebase-auth.guard';
import { DailyCheckinModule } from 'src/daily-checkin/daily-checkin.module';
import { DailyCheckinService } from 'src/daily-checkin/daily-checkin.service';
import { TermsAcceptanceGuard } from 'src/legal-documents/terms-acceptance.guard';
import { PointModule } from 'src/point/point.module';
import { PointService } from 'src/point/point.service';
import { optionalLocalMongoUri } from 'src/test-support/local-mongo-uri';
import {
  callLog,
  useRecordedApp,
  type RecordedRequest,
} from 'src/test-support/recorded-response';

import { RewardedAdsModule } from './rewarded-ads.module';
import { RewardedAdsSsvVerifier } from './rewarded-ads-ssv-verifier';

/**
 * #6658 import-time heartbeat token. SchedulerHeartbeatWriter draws
 * `randomUUID()` from 'crypto' when its file loads. Importing
 * RewardedAdsModule evaluates PointModule, which imports OpsAlertModule, so
 * that token is spent before any permit. The counter is a globalThis string
 * (the jest.mock factory is hoisted, so it cannot close over a const) and
 * the assignment below drops that one id after the imports. Permit ids stay
 * …0001 onward. Money and points logic is untouched.
 */
(globalThis as unknown as Record<string, number>).__rewardedAdsRecordedUuid = 0;

/** Every permit id is a randomUUID: fixed ids, in order. Both specifiers. */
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

/**
 * The Point ledger stays where it is (#6395 decision 1, until #6403), so the
 * ads module's PointService is a stand-in. Every mint it is asked for is
 * logged and recorded with the step (member, points, conversion id, action,
 * idempotency key), so a changed amount or key fails the replay.
 */
const mints = callLog();

/**
 * Writes a mint's ledger row as the real PointService would, so the reads
 * that ask whether an ad's points were written (#9095: a double's offer and
 * its boost's `claimed`) see the same ledger as in production. Set once the
 * app is up.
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

/** The check-in's product events (PostHog), logged and recorded the same way. */
const events = callLog();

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

/**
 * The real verifier checks Google's signature with keys it fetches. The
 * stand-in reads the callback's fields from its query string, unsigned.
 */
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

/**
 * #6395 Part 2: what members (and AdMob's callback) see from the rewarded-ad
 * permit routes, and the daily check-in status that counts consumed permits
 * for its ad boost, recorded on the code before the permit collection moves
 * behind the data-access layer (Part 5). The real modules on a real MongoDB
 * (`npm run test:mongo`; skipped unless QA_LOCAL_MONGO_URI is a loopback
 * URI), a frozen clock (12:00 on 15/11/2026 in Bangkok, then 16 minutes
 * later), stubbed sign-in, terms and rate-limit guards, an unsigned callback
 * check, ads, the double and the check-in on, a cap of four ads a day.
 *
 * The member has one ad paid today and three yesterday (only today's count
 * toward the cap). The steps run in order: the check-in claim, refused and
 * issued permits, callbacks that consume the check-in boost and daily
 * bonuses, then, after the clock passes a permit's 15 minutes, its expiry.
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

const MEMBER = new Types.ObjectId('6550aa000000000000000001');
const OTHER_MEMBER = '6550aa000000000000000002';
const PERMIT = (n: number) =>
  `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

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
  ['13-ssv-other-member', ssv('GET', PERMIT(2), 'tx-boost-1', OTHER_MEMBER)],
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
];

/** After 12:16, the permit issued at 12:00 (step 24) has expired. */
const AFTER_EXPIRY: Array<[string, RecordedRequest]> = [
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

describeLocalMongo('rewarded-ad permits, recorded responses (#6395)', () => {
  const { replay, connection } = useRecordedApp('rewarded-ads', baseMongoUri!, {
    modules: [
      MemberGuardAccountsModule,
      RewardedAdsModule,
      DailyCheckinModule,
      AnalyticsStandInModule,
    ],
    guards: [FirebaseAuthGuard, TermsAcceptanceGuard, RateLimitGuard],
    user: { sub: MEMBER.toHexString() },
    standIns: [[PointModule, PointLedgerStandInModule]],
    providers: [[RewardedAdsSsvVerifier, unsignedSsv]],
    bootstrapWork: [[DailyCheckinService.prototype, 'ensureStorageReady']],
    effects: {
      'PointService.addPointsToUser': mints.source,
      'AnalyticsService.capture': events.source,
    },
    env: {
      REWARDED_ADS_ENABLED: '1',
      REWARDED_ADS_POINTS: '3',
      REWARDED_ADS_DAILY_CAP: '4',
      REWARDED_ADS_DOUBLE_ENABLED: '1',
      REWARDED_ADS_DOUBLE_MAX_POINTS: undefined,
      ADMOB_REWARDED_AD_UNIT_IDS: undefined,
      DAILY_CHECKIN_ENABLED: '1',
      DAILY_CHECKIN_SCHEDULE: '10,10,10,10,15,15,25',
    },
  });

  beforeAll(async () => {
    writeLedgerRow = async ([userId, point, conversionId, action, key]) => {
      const at = new Date();
      // A replayed key writes nothing, as the real write replays it.
      await connection()
        .collection('points')
        .updateOne(
          { idempotency_key: key },
          {
            $setOnInsert: {
              user_id: new Types.ObjectId(String(userId)),
              point,
              conversion_id: conversionId,
              type: 'add',
              action,
              idempotency_key: key,
              createdAt: at,
              updatedAt: at,
            },
          },
          { upsert: true },
        );
    };
    await connection().models.User.collection.insertOne({ _id: MEMBER });
    // By collection name: Part 5 moves the model, not the stored rows.
    const paid = (n: number, day: string, at: string) => {
      const paidAt = new Date(at);
      return {
        permit_id: `recorded-paid-${n}`,
        user_id: MEMBER,
        placement_id: 'daily_bonus',
        status: 'consumed',
        day_key: day,
        expires_at: new Date(paidAt.getTime() + 15 * 60_000),
        ssv_transaction_id: `recorded-ssv-${n}`,
        // Paid in full (#9095: only a paid permit is a grant).
        points_settled_at: paidAt,
        createdAt: paidAt,
        updatedAt: paidAt,
      };
    };
    await connection()
      .collection('rewarded_ad_permits')
      .insertMany([
        paid(1, '2026-11-14', '2026-11-14T02:00:00.000Z'),
        paid(2, '2026-11-14', '2026-11-14T03:00:00.000Z'),
        paid(3, '2026-11-14', '2026-11-14T04:00:00.000Z'),
        paid(4, '2026-11-15', '2026-11-15T03:30:00.000Z'),
      ]);
  });

  it.each(STEPS)('%s', (name, req) => replay(name, req));

  it('16 minutes pass', () => {
    jest.setSystemTime(new Date('2026-11-15T05:16:00.000Z'));
  });

  it.each(AFTER_EXPIRY)('%s', (name, req) => replay(name, req));
});
