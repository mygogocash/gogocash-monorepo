import { Module } from '@nestjs/common';
import { Types } from 'mongoose';

import { RateLimitGuard } from 'src/auth/rate-limit.guard';
import { FirebaseAuthGuard } from 'src/auth/firebase-auth.guard';
import { TermsAcceptanceGuard } from 'src/legal-documents/terms-acceptance.guard';
import { PointModule } from 'src/point/point.module';
import { PointService } from 'src/point/point.service';
import { optionalLocalMongoUri } from 'src/test-support/local-mongo-uri';
import {
  useRecordedApp,
  type RecordedRequest,
} from 'src/test-support/recorded-response';

import { RewardedAdsModule } from './rewarded-ads.module';

/** Every permit id is a randomUUID: fixed ids, in order. */
jest.mock('node:crypto', () => {
  const actual =
    jest.requireActual<typeof import('node:crypto')>('node:crypto');
  let issued = 0;
  return {
    ...actual,
    randomUUID: () => {
      issued += 1;
      return `00000000-0000-4000-8000-${String(issued).padStart(12, '0')}`;
    },
  };
});

/**
 * The Point ledger stays where it is (#6395 decision 1, until #6403): the
 * status route's earned-points read is a stand-in, and the ledger rows the
 * double reads are written straight to its collection below.
 */
@Module({
  providers: [
    { provide: PointService, useValue: { netPointsForAction: async () => 7 } },
  ],
  exports: [PointService],
})
class PointLedgerStandInModule {}

/**
 * #6395 Part 2: what members see from the rewarded-ad permit routes, recorded
 * on the code before the permit collection moves behind the data-access layer
 * (Part 5). The real module on a real MongoDB (`npm run test:mongo`; skipped
 * unless QA_LOCAL_MONGO_URI is a loopback URI), a frozen clock (12:00 on
 * 15/11/2026 in Bangkok), stubbed sign-in, terms and rate-limit guards, ads
 * and the double on, a cap of two a day. The member has one ad already paid
 * today and today's check-in to double; a second paid ad is written before
 * the last steps. The steps run in order.
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

const MEMBER = new Types.ObjectId('6550aa000000000000000001');
const TODAY = '2026-11-15';
const AT = new Date('2026-11-15T03:30:00.000Z');

const permit = (body: Record<string, unknown>): RecordedRequest => ({
  method: 'POST',
  path: '/ads/rewarded/permit',
  body,
});
const status: RecordedRequest = { method: 'GET', path: '/ads/rewarded/status' };

const STEPS: Array<[string, RecordedRequest]> = [
  ['01-status-fresh', status],
  ['02-permit-unknown-placement', permit({ placementId: 'banner' })],
  [
    '03-permit-daily-bonus-with-grant',
    permit({ placementId: 'daily_bonus', grant: { source: 'daily_checkin' } }),
  ],
  [
    '04-permit-double-quest-not-granted',
    permit({
      placementId: 'double_reward',
      grant: {
        source: 'quest_task',
        questId: '6550bb000000000000000001',
        taskKey: 'task-1',
      },
    }),
  ],
  ['05-permit-daily-bonus', permit({ placementId: 'daily_bonus' })],
  ['06-permit-daily-bonus-again', permit({ placementId: 'daily_bonus' })],
  ['07-status-outstanding', status],
  ['08-permit-checkin-boost', permit({ placementId: 'daily_checkin_boost' })],
  ['09-status-boost-outstanding', status],
];

/** After a second ad is paid today, the member is at the cap. */
const AT_CAP: Array<[string, RecordedRequest]> = [
  ['10-permit-daily-bonus-at-cap', permit({ placementId: 'daily_bonus' })],
  ['11-status-at-cap', status],
];

describeLocalMongo('rewarded-ad permits, recorded responses (#6395)', () => {
  const { replay, connection } = useRecordedApp('rewarded-ads', baseMongoUri!, {
    module: RewardedAdsModule,
    guards: [FirebaseAuthGuard, TermsAcceptanceGuard, RateLimitGuard],
    user: { sub: MEMBER.toHexString() },
    standIns: [[PointModule, PointLedgerStandInModule]],
    env: {
      REWARDED_ADS_ENABLED: '1',
      REWARDED_ADS_POINTS: '3',
      REWARDED_ADS_DAILY_CAP: '2',
      REWARDED_ADS_DOUBLE_ENABLED: '1',
      REWARDED_ADS_DOUBLE_MAX_POINTS: undefined,
      ADMOB_REWARDED_AD_UNIT_IDS: undefined,
    },
  });

  // By collection name: Part 5 moves the model, not the stored rows.
  const paidAd = (n: number, at: Date) =>
    connection()
      .collection('rewarded_ad_permits')
      .insertOne({
        permit_id: `recorded-paid-${n}`,
        user_id: MEMBER,
        placement_id: 'daily_bonus',
        status: 'consumed',
        day_key: TODAY,
        expires_at: new Date(at.getTime() + 15 * 60_000),
        ssv_transaction_id: `recorded-ssv-${n}`,
        createdAt: at,
        updatedAt: at,
      });

  beforeAll(async () => {
    await paidAd(1, AT);
    await connection().models.Point.collection.insertOne({
      user_id: MEMBER,
      point: 10,
      type: 'add',
      action: 'daily_checkin',
      idempotency_key: `daily_checkin:${MEMBER.toHexString()}:${TODAY}`,
      createdAt: AT,
      updatedAt: AT,
    });
  });

  it.each(STEPS)('%s', (name, req) => replay(name, req));

  it('a second ad is paid', async () => {
    await paidAd(2, new Date('2026-11-15T04:10:00.000Z'));
  });

  it.each(AT_CAP)('%s', (name, req) => replay(name, req));
});
