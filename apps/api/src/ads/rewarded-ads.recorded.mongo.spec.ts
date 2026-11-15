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
import { RewardedAdsSsvVerifier } from './rewarded-ads-ssv-verifier';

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
 * earned-points read and the mint are a stand-in, and the ledger row the
 * double reads is written straight to its collection below.
 */
@Module({
  providers: [
    {
      provide: PointService,
      useValue: {
        netPointsForAction: async () => 7,
        addPointsToUser: async () => undefined,
      },
    },
  ],
  exports: [PointService],
})
class PointLedgerStandInModule {}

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
 * permit routes, recorded on the code before the permit collection moves
 * behind the data-access layer (Part 5). The real module on a real MongoDB
 * (`npm run test:mongo`; skipped unless QA_LOCAL_MONGO_URI is a loopback
 * URI), a frozen clock (12:00 on 15/11/2026 in Bangkok), stubbed sign-in,
 * terms and rate-limit guards, an unsigned callback check, ads and the double
 * on, a cap of three a day. The member has one ad already paid today and
 * today's check-in to double. The steps run in order: refused and issued
 * permits, then callbacks that consume the check-in boost and a daily bonus
 * up to the cap.
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

const MEMBER = new Types.ObjectId('6550aa000000000000000001');
const OTHER_MEMBER = '6550aa000000000000000002';
const TODAY = '2026-11-15';
const AT = new Date('2026-11-15T03:30:00.000Z');
const PERMIT = (n: number) =>
  `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

const permit = (body: Record<string, unknown>): RecordedRequest => ({
  method: 'POST',
  path: '/ads/rewarded/permit',
  body,
});
const status: RecordedRequest = { method: 'GET', path: '/ads/rewarded/status' };
const ssv = (
  customData: string,
  transactionId: string,
  userId = MEMBER.toHexString(),
): RecordedRequest => ({
  method: 'GET',
  path: `/ads/rewarded/ssv?ad_unit=ca-app-pub-1%2F2&custom_data=${customData}&transaction_id=${transactionId}&user_id=${userId}&signature=unsigned&key_id=1`,
});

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
  ['10-ssv-unknown-permit', ssv('recorded-unknown', 'tx-unknown')],
  ['11-ssv-other-member', ssv(PERMIT(2), 'tx-boost-1', OTHER_MEMBER)],
  ['12-ssv-replaced-permit', ssv(PERMIT(1), 'tx-bonus-0')],
  ['13-ssv-checkin-boost', ssv(PERMIT(2), 'tx-boost-1')],
  ['14-ssv-checkin-boost-replay', ssv(PERMIT(2), 'tx-boost-1')],
  ['15-ssv-checkin-boost-other-transaction', ssv(PERMIT(2), 'tx-boost-2')],
  ['16-status-boost-paid', status],
  [
    '17-permit-checkin-boost-again',
    permit({ placementId: 'daily_checkin_boost' }),
  ],
  ['18-permit-daily-bonus-last', permit({ placementId: 'daily_bonus' })],
  ['19-ssv-daily-bonus', ssv(PERMIT(3), 'tx-bonus-1')],
  ['20-ssv-daily-bonus-replay', ssv(PERMIT(3), 'tx-bonus-1')],
  ['21-status-at-cap', status],
  ['22-permit-daily-bonus-at-cap', permit({ placementId: 'daily_bonus' })],
];

describeLocalMongo('rewarded-ad permits, recorded responses (#6395)', () => {
  const { replay, connection } = useRecordedApp('rewarded-ads', baseMongoUri!, {
    module: RewardedAdsModule,
    guards: [FirebaseAuthGuard, TermsAcceptanceGuard, RateLimitGuard],
    user: { sub: MEMBER.toHexString() },
    standIns: [[PointModule, PointLedgerStandInModule]],
    providers: [[RewardedAdsSsvVerifier, unsignedSsv]],
    env: {
      REWARDED_ADS_ENABLED: '1',
      REWARDED_ADS_POINTS: '3',
      REWARDED_ADS_DAILY_CAP: '3',
      REWARDED_ADS_DOUBLE_ENABLED: '1',
      REWARDED_ADS_DOUBLE_MAX_POINTS: undefined,
      ADMOB_REWARDED_AD_UNIT_IDS: undefined,
    },
  });

  beforeAll(async () => {
    // By collection name: Part 5 moves the model, not the stored rows.
    await connection()
      .collection('rewarded_ad_permits')
      .insertOne({
        permit_id: 'recorded-paid-1',
        user_id: MEMBER,
        placement_id: 'daily_bonus',
        status: 'consumed',
        day_key: TODAY,
        expires_at: new Date('2026-11-15T03:45:00.000Z'),
        ssv_transaction_id: 'recorded-ssv-1',
        createdAt: AT,
        updatedAt: AT,
      });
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
});
