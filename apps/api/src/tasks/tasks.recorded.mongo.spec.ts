import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { Types, type Connection } from 'mongoose';

import { AuthAdminGuard } from 'src/admin/jwt-auth-admin.guard';
import { RolesGuard } from 'src/admin/roles.guard';
import { AffiliateProviderRegistry } from 'src/affiliate/affiliate-provider.registry';
import { AnalyticsService } from 'src/analytics/analytics.service';
import { RateLimitGuard } from 'src/auth/rate-limit.guard';
import { ConversionIngestService } from 'src/involve/conversion-ingest.service';
import { InvolveService } from 'src/involve/involve.service';
import { NotificationService } from 'src/notification/notification.service';
import { Offer } from 'src/offer/entities/offer.entity';
import { OfferSchema } from 'src/offer/schemas/offer.schema';
import { OfferPendingReviewAlertService } from 'src/ops-alert/offer-pending-review-alert.service';
import { PointService } from 'src/point/point.service';
import { REFERRAL_PROGRAMME_PORT_PROVIDER } from 'src/point/referral-programme.mongo.adapter';
import { ReferralProgrammeService } from 'src/point/referral-programme.service';
import { Point, PointSchema } from 'src/point/schemas/point.schema';
import { Quest, QuestSchema } from 'src/point/schemas/quest.schema';
import {
  ReferralProgramme,
  ReferralProgrammeSchema,
} from 'src/point/schemas/referral-programme.schema';
import {
  ReferralPayout,
  ReferralPayoutSchema,
} from 'src/point/schemas/referral-payout.schema';
import { QuestTaskTransactionService } from 'src/quest-task-engine/quest-task-transaction.service';
import {
  QuestConversionTransition,
  QuestConversionTransitionSchema,
} from 'src/quest-task-engine/schemas/quest-conversion-transition.schema';
import { optionalLocalMongoUri } from 'src/test-support/local-mongo-uri';
import {
  RECORDED_HQ_ADMIN,
  callLog,
  useRecordedApp,
  type RecordedRequest,
} from 'src/test-support/recorded-response';
import { changedRowsIn } from 'src/test-support/recorded-rows';
import { User, UserSchema } from 'src/user/schemas/user.schema';
import { JobService } from 'src/withdraw/cronjob/job.service';
import {
  Conversion,
  ConversionSchema,
} from 'src/withdraw/schemas/conversion.schema';
import { FeeRate, FeeRateSchema } from 'src/withdraw/schemas/feeRate.schema';
import { WithdrawService } from 'src/withdraw/withdraw.service';

import {
  legacyPurchasePointKey,
  legacySpecialPointKey,
} from './legacy-reward-identity';
import {
  legacyQuestPayoutConfigChecksum,
  legacyRewardManifestHash,
  legacyRewardManifestKey,
} from './legacy-reward-manifest';
import {
  LegacyRewardManifestRecord,
  LegacyRewardManifestSchema,
} from './schemas/legacy-reward-manifest.schema';
import { TasksController } from './tasks.controller';
import { TASKS_PORT_PROVIDER } from './tasks.mongo.adapter';
import { TasksService } from './tasks.service';

jest.mock('src/utils/helper', () => {
  const actual =
    jest.requireActual<typeof import('src/utils/helper')>('src/utils/helper');
  return {
    ...actual,
    rateCurrencyUSD: jest.fn().mockResolvedValue({ THB: 35 }),
  };
});

const VALID_SECRET = 'recorded-tasks-secret';
const WRONG_SECRET = 'wrong-tasks-secret';

const FEE_RATE_ID = new Types.ObjectId('656001000000000000000001');
const OFFER_ID = new Types.ObjectId('656002000000000000000001');
const INVITER_ID = new Types.ObjectId('656003000000000000000001');
const OPEN_USER_ID = new Types.ObjectId('656003000000000000000002');
const HELD_USER_ID = new Types.ObjectId('656003000000000000000003');
const CLOSED_USER_ID = new Types.ObjectId('656003000000000000000004');
const SPECIAL_USER_ID = new Types.ObjectId('656003000000000000000005');

const CONV_OPEN_ID = new Types.ObjectId('656004000000000000000001');
const CONV_HELD_ID = new Types.ObjectId('656004000000000000000002');
const CONV_CLOSED_ID = new Types.ObjectId('656004000000000000000003');
const CONV_PAID_ID = new Types.ObjectId('656004000000000000000004');
const CONV_CANONICAL_ID = new Types.ObjectId('656004000000000000000005');
const CONV_NO_IDENTITY_ID = new Types.ObjectId('656004000000000000000006');
const CONV_PENDING_1_ID = new Types.ObjectId('656004000000000000000007');
const CONV_PENDING_2_ID = new Types.ObjectId('656004000000000000000008');
const CONV_REJECTED_ID = new Types.ObjectId('656004000000000000000009');
const CONV_ZERO_PAYOUT_ID = new Types.ObjectId('65600400000000000000000a');
const CONV_OLD_HELD_ID = new Types.ObjectId('65600400000000000000000b');
const CONV_REVERSED_ID = new Types.ObjectId('65600400000000000000000c');
const CONV_QUARANTINED_ID = new Types.ObjectId('65600400000000000000000d');
const CONV_SHOPEE_ID = new Types.ObjectId('65600400000000000000000e');
const TRANSITION_PAID_ID = new Types.ObjectId('656005000000000000000001');
const TRANSITION_REVERSED_V1_ID = new Types.ObjectId(
  '656005000000000000000002',
);
const TRANSITION_REVERSED_V2_ID = new Types.ObjectId(
  '656005000000000000000003',
);
const TRANSITION_QUARANTINED_ID = new Types.ObjectId(
  '656005000000000000000004',
);

const QUEST_READY_ID = new Types.ObjectId('656006000000000000000001');
const QUEST_MISMATCH_ID = new Types.ObjectId('656006000000000000000002');
const QUEST_FENCE_ID = new Types.ObjectId('656006000000000000000003');
const QUEST_OPEN_ID = new Types.ObjectId('656006000000000000000004');
const QUEST_LATER_ID = new Types.ObjectId('656006000000000000000005');
const MANIFEST_READY_ID = new Types.ObjectId('656007000000000000000001');
const MANIFEST_FENCE_ID = new Types.ObjectId('656007000000000000000002');
const MANIFEST_OPEN_ID = new Types.ObjectId('656007000000000000000003');
const MANIFEST_LATER_ID = new Types.ObjectId('656007000000000000000004');
const MANIFEST_MISMATCH_ID = new Types.ObjectId('656007000000000000000005');
const EXCLUDED_USER_ID = new Types.ObjectId('656003000000000000000006');

const pointCalls = callLog();
const ingestCalls = callLog();
const involveCalls = callLog();
const delegateCalls = callLog();

let onPointCredit: (() => Promise<void>) | undefined;
let journalRequired = true;

@Module({
  imports: [
    MongooseModule.forFeature([
      { name: Conversion.name, schema: ConversionSchema },
      { name: Offer.name, schema: OfferSchema },
      { name: Quest.name, schema: QuestSchema },
      { name: Point.name, schema: PointSchema },
      { name: User.name, schema: UserSchema },
      { name: FeeRate.name, schema: FeeRateSchema },
      { name: ReferralPayout.name, schema: ReferralPayoutSchema },
      { name: ReferralProgramme.name, schema: ReferralProgrammeSchema },
      {
        name: QuestConversionTransition.name,
        schema: QuestConversionTransitionSchema,
      },
      {
        name: LegacyRewardManifestRecord.name,
        schema: LegacyRewardManifestSchema,
      },
    ]),
  ],
  controllers: [TasksController],
  providers: [
    // Production injects this through PointModule. The read needs the two
    // models only; the activity log is optional and this path never writes it.
    ReferralProgrammeService,
    REFERRAL_PROGRAMME_PORT_PROVIDER,
    TasksService,
    TASKS_PORT_PROVIDER,
    {
      provide: PointService,
      useValue: {
        hasOtherPurchaseCredit: async () => false,
        addPointsToUser: async (...args: unknown[]) => {
          pointCalls.record(...args);
          if (onPointCredit) await onPointCredit();
          return {};
        },
      },
    },
    {
      provide: ConversionIngestService,
      useValue: {
        upsertConversion: async (payload: unknown, options: unknown) => {
          ingestCalls.record('upsertConversion', payload, options);
          return { status: 'saved' };
        },
        upsertFromAuthoritativePull: async (
          conversion: unknown,
          source: unknown,
        ) => {
          ingestCalls.record('upsertFromAuthoritativePull', conversion, source);
          return { status: 'saved' };
        },
      },
    },
    {
      provide: InvolveService,
      useValue: {
        getConversionAll: async (
          paging: { page: number; limit: number },
          filter: Record<string, unknown>,
        ) => {
          involveCalls.record(paging, filter);
          if (paging.page === 1) {
            return {
              data: {
                data: [{ conversion_id: 9301, conversion_status: 'approved' }],
                nextPage: true,
              },
            };
          }
          return {
            data: {
              data: [{ conversion_id: 9302, conversion_status: 'rejected' }],
              nextPage: false,
            },
          };
        },
      },
    },
    {
      provide: QuestTaskTransactionService,
      useValue: {
        durableJournalRequired: async () => journalRequired,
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
    {
      provide: JobService,
      useValue: {
        syncConversion: async () => {
          delegateCalls.record('JobService.syncConversion');
        },
        reconcileInvolveHistoricalCohorts: async (monthsBack: number) => {
          delegateCalls.record(
            'JobService.reconcileInvolveHistoricalCohorts',
            monthsBack,
          );
          return {
            cohorts: [
              {
                cohort: '2026-09',
                start: '2026-09-01',
                end: '2026-09-30',
                ingested: 2,
                skippedFinal: 0,
                skippedBackwards: 0,
                skippedNeverStoredBeforeFloor: 0,
                failedRows: 0,
              },
            ],
            totalIngested: 2,
            savedConversionIds: ['9301', '9302'],
          };
        },
      },
    },
    {
      provide: WithdrawService,
      useValue: {
        adminAddRewardConversionForQuest: async () => {
          delegateCalls.record(
            'WithdrawService.adminAddRewardConversionForQuest',
          );
        },
      },
    },
    {
      provide: AffiliateProviderRegistry,
      useValue: {
        registeredProviders: () => [
          {
            source: 'involve',
            isEnabled: () => true,
            syncOffers: async () => {
              delegateCalls.record('AffiliateProvider.syncOffers', 'involve');
              return { upserted: 3 };
            },
          },
        ],
      },
    },
    {
      provide: OfferPendingReviewAlertService,
      useValue: {
        sweepAndAlert: async () => {
          delegateCalls.record('OfferPendingReviewAlertService.sweepAndAlert');
          return { alerted: 0, status: 'noop' };
        },
      },
    },
  ],
})
class TasksRecordedModule {}

const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

const get = (path: string): RecordedRequest => ({ method: 'GET', path });

function readyPurchaseRow(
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
    currency: 'USD',
    sale_amount: 10,
    payout: 20,
    datetime_conversion: new Date('2026-11-10T05:00:00.000Z'),
    legacy_point_reconciliation_status: 'ready',
    legacy_point_reconciliation_version: 1,
    ...extra,
  };
  return {
    ...base,
    legacy_point_payout_key: legacyPurchasePointKey(base),
  };
}

function closedQuestDoc(questId: Types.ObjectId) {
  return {
    _id: questId,
    campaign_revision: 1,
    config_revision: 1,
    reward_model: 'legacy_v1' as const,
    timezone: 'Asia/Bangkok' as const,
    audience: { kind: 'all' as const, tier_ids: [] },
    reward_caps: {
      max_awards_per_user: null,
      max_referrals_per_user: null,
    },
    tasks: [],
    start_date: new Date('2026-10-01T00:00:00.000Z'),
    end_date: new Date('2026-10-31T23:59:59.000Z'),
    status: 'close',
    reward_status: false,
    reward_distribution_mode: 'campaign_end' as const,
    reward_distribution_delay_days: 0,
    reward_distribution_scheduled_at: null,
    rewards: [],
    facebook_page: '',
    facebook_post: '',
    line: '',
    legacy_payout_reconciliation_status: 'ready' as const,
    legacy_payout_reconciliation_version: 1,
  };
}

function specialManifestDoc(
  manifestId: Types.ObjectId,
  questId: Types.ObjectId,
  checksum: string,
  extraRecipients: Array<{
    userId: Types.ObjectId;
    amount: number;
    excluded?: boolean;
    exclusion_reason?: string;
  }> = [],
) {
  const recipients = [
    {
      user_id: SPECIAL_USER_ID.toHexString(),
      payout_key: legacySpecialPointKey(questId, SPECIAL_USER_ID),
      amount: 150,
    },
    ...extraRecipients.map((extra) => ({
      user_id: extra.userId.toHexString(),
      payout_key: legacySpecialPointKey(questId, extra.userId),
      amount: extra.amount,
      ...(extra.excluded ? { excluded: true } : {}),
      ...(extra.exclusion_reason
        ? { exclusion_reason: extra.exclusion_reason }
        : {}),
    })),
  ];
  return {
    _id: manifestId,
    manifest_key: legacyRewardManifestKey(questId, 'special-next-round'),
    quest_id: questId,
    reward_type: 'special-next-round' as const,
    reconciliation_version: 1,
    status: 'ready' as const,
    recipients: recipients.map((r) => ({
      ...r,
      user_id: new Types.ObjectId(r.user_id),
    })),
    quest_config_checksum: checksum,
    manifest_hash: legacyRewardManifestHash(
      questId,
      'special-next-round',
      1,
      recipients,
      undefined,
      checksum,
    ),
  };
}

describeLocalMongo('tasks routes and effects, recorded (#6401 Part 2)', () => {
  const connRef = (): Connection => connection();
  const { replay, connection } = useRecordedApp('tasks', baseMongoUri!, {
    modules: [TasksRecordedModule],
    guards: [AuthAdminGuard, RolesGuard, RateLimitGuard],
    user: RECORDED_HQ_ADMIN,
    env: {
      FIREBASE_API_KEY: VALID_SECRET,
      INVOLVE_RECONCILIATION_ENABLED: undefined,
      PAYOUT_RECORD_DUAL_WRITE_ENABLED: undefined,
      MAX_CAP_ENFORCE_FROM: undefined,
      // Boot draws a v2 start line only when this is the word "true".
      REFERRAL_V2_ENABLED: undefined,
    },
    newRowsIn: ['referralpayouts'],
    effects: {
      conversions: changedRowsIn(connRef, 'conversions', {
        omitInsertedId: true,
      }),
      quests: changedRowsIn(connRef, 'quests'),
      legacyrewardmanifests: changedRowsIn(connRef, 'legacyrewardmanifests'),
      'PointService.addPointsToUser': pointCalls.source,
      ConversionIngestService: ingestCalls.source,
      'InvolveService.getConversionAll': involveCalls.source,
      ControllerDelegates: delegateCalls.source,
    },
  });

  beforeAll(async () => {
    onPointCredit = undefined;
    await connection().collection('feerates').insertOne({
      _id: FEE_RATE_ID,
      system: 30,
      max_cap: 500,
      referral_bonus_percent: 15,
    });
    // 12% and a ceiling of 1, against the shipped 15% and no ceiling.
    await connection()
      .model(ReferralProgramme.name)
      .updateOne(
        {},
        { $set: { inviter_reward_percent: 12, inviter_max_cap: 1 } },
        { upsert: true },
      );
    await connection().collection('offers').insertOne({
      _id: OFFER_ID,
      offer_id: 101,
      merchant_id: 501,
      offer_name: 'Shop Alpha',
      source: 'involve',
      status: 'approved',
      max_cap: 500,
    });
    await connection().collection('users').insertOne({
      _id: INVITER_ID,
      id_firebase: 'fb-inviter',
      username: 'inviter',
      email: 'inviter@gogocash.test',
      country: 'TH',
      market: 'TH',
    });
  });

  it.each<[string, RecordedRequest]>([
    [
      '01-wrong-secret-update-offers',
      get(`/tasks/update-offers/${WRONG_SECRET}`),
    ],
    [
      '02-wrong-secret-update-points',
      get(`/tasks/update-points/${WRONG_SECRET}`),
    ],
    [
      '03-wrong-secret-update-conversions',
      get(`/tasks/update-conversions/${WRONG_SECRET}`),
    ],
    [
      '04-wrong-secret-update-conversions-reward',
      get(`/tasks/update-conversions-reward/${WRONG_SECRET}`),
    ],
    [
      '05-wrong-secret-update-conversions-paid-to-approved',
      get(`/tasks/update-conversions-paid-to-approved/${WRONG_SECRET}`),
    ],
    [
      '06-wrong-secret-update-status-conversions-is-pending',
      get(`/tasks/update-status-conversions-is-pending/${WRONG_SECRET}`),
    ],
    [
      '07-wrong-secret-get-spacial-point-next-round',
      get(`/tasks/get-spacial-point-next-round/${WRONG_SECRET}`),
    ],
    [
      '08-wrong-secret-reconcile-conversions',
      get(`/tasks/reconcile-conversions/${WRONG_SECRET}`),
    ],
    ['09-update-offers', get(`/tasks/update-offers/${VALID_SECRET}`)],
    ['10-update-conversions', get(`/tasks/update-conversions/${VALID_SECRET}`)],
    [
      '11-update-conversions-reward',
      get(`/tasks/update-conversions-reward/${VALID_SECRET}`),
    ],
    [
      '12-reconcile-conversions',
      get(`/tasks/reconcile-conversions/${VALID_SECRET}?months=3`),
    ],
  ])('%s', (name, req) => replay(name, req));

  it('seed open member and ready purchase', async () => {
    await connection().collection('users').insertOne({
      _id: OPEN_USER_ID,
      id_firebase: 'fb-open',
      username: 'openmember',
      email: 'open@gogocash.test',
      country: 'TH',
      market: 'TH',
      wallet_frozen: false,
      disabled: false,
      referred_by: INVITER_ID.toHexString(),
      referral_bonus_eligible: true,
    });
    await connection()
      .collection('conversions')
      .insertMany([
        readyPurchaseRow(CONV_OPEN_ID, OPEN_USER_ID, 9001),
        readyPurchaseRow(CONV_REJECTED_ID, OPEN_USER_ID, 9004, {
          conversion_status: 'rejected',
        }),
        readyPurchaseRow(CONV_ZERO_PAYOUT_ID, OPEN_USER_ID, 9005, {
          payout: 0,
        }),
        readyPurchaseRow(CONV_OLD_HELD_ID, OPEN_USER_ID, 9006, {
          datetime_conversion: new Date('2026-09-01T05:00:00.000Z'),
          purchase_points_held_at: new Date('2026-09-15T05:00:00.000Z'),
        }),
      ]);
  });

  it('13-points-open-member', () =>
    replay(
      '13-points-open-member',
      get(`/tasks/update-points/${VALID_SECRET}`),
    ));

  it('seed held member and ready purchase', async () => {
    await connection().collection('users').insertOne({
      _id: HELD_USER_ID,
      id_firebase: 'fb-held',
      username: 'heldmember',
      email: 'held@gogocash.test',
      country: 'TH',
      market: 'TH',
      wallet_frozen: true,
      disabled: false,
    });
    await connection()
      .collection('conversions')
      .insertOne(
        readyPurchaseRow(CONV_HELD_ID, HELD_USER_ID, 9002, {
          legacy_point_amount: 120,
        }),
      );
  });

  it('14-points-held-member', () =>
    replay(
      '14-points-held-member',
      get(`/tasks/update-points/${VALID_SECRET}`),
    ));

  it('seed closed member and ready purchase', async () => {
    await connection()
      .collection('users')
      .insertOne({
        _id: CLOSED_USER_ID,
        id_firebase: 'fb-closed',
        username: 'closedmember',
        email: 'closed@gogocash.test',
        country: 'TH',
        market: 'TH',
        disabled: true,
        anonymized_at: new Date('2026-10-01T00:00:00.000Z'),
      });
    await connection()
      .collection('conversions')
      .insertOne(
        readyPurchaseRow(CONV_CLOSED_ID, CLOSED_USER_ID, 9003, {
          legacy_point_amount: 90,
        }),
      );
  });

  it('15-points-closed-member', () =>
    replay(
      '15-points-closed-member',
      get(`/tasks/update-points/${VALID_SECRET}`),
    ));

  it('seed paid-to-approved candidates and transition', async () => {
    await connection()
      .collection('conversions')
      .insertMany([
        {
          _id: CONV_PAID_ID,
          conversion_id: 9201,
          source: 'involve',
          provider_account: 'default',
          provider_conversion_id: 'inv-9201',
          offer_id: 101,
          merchant_id: 501,
          offer_name: 'Shop Alpha',
          conversion_status: 'Paid',
          sale_amount: 200,
          payout: 10,
        },
        {
          _id: CONV_CANONICAL_ID,
          conversion_id: 9202,
          source: 'involve',
          provider_account: 'default',
          provider_conversion_id: 'inv-9202',
          offer_id: 101,
          merchant_id: 501,
          offer_name: 'Shop Alpha',
          conversion_status: 'approved',
          sale_amount: 200,
          payout: 10,
        },
        {
          _id: CONV_NO_IDENTITY_ID,
          source: 'involve',
          offer_id: 101,
          merchant_id: 501,
          offer_name: 'Shop Alpha',
          conversion_status: '  paid  ',
          sale_amount: 100,
          payout: 5,
        },
        {
          _id: CONV_REVERSED_ID,
          conversion_id: 9203,
          source: 'involve',
          provider_account: 'default',
          provider_conversion_id: 'inv-9203',
          offer_id: 101,
          merchant_id: 501,
          offer_name: 'Shop Alpha',
          conversion_status: 'Paid',
          sale_amount: 200,
          payout: 10,
        },
        {
          _id: CONV_QUARANTINED_ID,
          conversion_id: 9204,
          source: 'involve',
          provider_account: 'default',
          provider_conversion_id: 'inv-9204',
          offer_id: 101,
          merchant_id: 501,
          offer_name: 'Shop Alpha',
          conversion_status: 'Paid',
          sale_amount: 200,
          payout: 10,
        },
      ]);
    await connection()
      .collection('quest_conversion_transitions')
      .insertMany([
        {
          _id: TRANSITION_PAID_ID,
          transition_id: 'tr-9201',
          source: 'involve',
          provider_account: 'default',
          provider_conversion_id: 'inv-9201',
          transition_version: 1,
          to_status: 'approved',
          event_type: 'approved',
          occurred_at: new Date('2026-11-15T05:00:00.000Z'),
          ordering_key: 'ord-9201',
          payload_hash: 'hash-9201',
          current: {},
          quarantined: false,
        },
        {
          _id: TRANSITION_REVERSED_V1_ID,
          transition_id: 'tr-9203-v1',
          source: 'involve',
          provider_account: 'default',
          provider_conversion_id: 'inv-9203',
          transition_version: 1,
          to_status: 'approved',
          event_type: 'approved',
          occurred_at: new Date('2026-11-14T05:00:00.000Z'),
          ordering_key: 'ord-9203-v1',
          payload_hash: 'hash-9203-v1',
          current: {},
          quarantined: false,
        },
        {
          _id: TRANSITION_REVERSED_V2_ID,
          transition_id: 'tr-9203-v2',
          source: 'involve',
          provider_account: 'default',
          provider_conversion_id: 'inv-9203',
          transition_version: 2,
          to_status: 'rejected',
          event_type: 'rejected',
          occurred_at: new Date('2026-11-15T04:00:00.000Z'),
          ordering_key: 'ord-9203-v2',
          payload_hash: 'hash-9203-v2',
          current: {},
          quarantined: false,
        },
        {
          _id: TRANSITION_QUARANTINED_ID,
          transition_id: 'tr-9204',
          source: 'involve',
          provider_account: 'default',
          provider_conversion_id: 'inv-9204',
          transition_version: 1,
          to_status: 'approved',
          event_type: 'approved',
          occurred_at: new Date('2026-11-15T05:00:00.000Z'),
          ordering_key: 'ord-9204',
          payload_hash: 'hash-9204',
          current: {},
          quarantined: true,
        },
      ]);
  });

  it('16-paid-to-approved', () =>
    replay(
      '16-paid-to-approved',
      get(`/tasks/update-conversions-paid-to-approved/${VALID_SECRET}`),
    ));

  it('21-paid-to-approved-journal-off', async () => {
    journalRequired = false;
    try {
      await replay(
        '21-paid-to-approved-journal-off',
        get(`/tasks/update-conversions-paid-to-approved/${VALID_SECRET}`),
      );
    } finally {
      journalRequired = true;
    }
  });

  it('seed pending conversions for pull', async () => {
    await connection()
      .collection('conversions')
      .insertMany([
        {
          _id: CONV_PENDING_1_ID,
          conversion_id: 9301,
          source: 'involve',
          offer_id: 101,
          merchant_id: 501,
          offer_name: 'Shop Alpha',
          conversion_status: 'pending',
        },
        {
          _id: CONV_PENDING_2_ID,
          conversion_id: 9302,
          source: null,
          offer_id: 101,
          merchant_id: 501,
          offer_name: 'Shop Alpha',
          conversion_status: 'pending',
        },
        {
          _id: CONV_SHOPEE_ID,
          conversion_id: 9303,
          source: 'shopee',
          offer_id: 101,
          merchant_id: 501,
          offer_name: 'Shop Alpha',
          conversion_status: 'pending',
        },
      ]);
  });

  it('17-pending-pull', () =>
    replay(
      '17-pending-pull',
      get(`/tasks/update-status-conversions-is-pending/${VALID_SECRET}`),
    ));

  it('22-pending-pull-switched-off', async () => {
    process.env.INVOLVE_RECONCILIATION_ENABLED = 'false';
    try {
      await replay(
        '22-pending-pull-switched-off',
        get(`/tasks/update-status-conversions-is-pending/${VALID_SECRET}`),
      );
    } finally {
      delete process.env.INVOLVE_RECONCILIATION_ENABLED;
    }
  });

  it('seed ready quest and manifest for special points', async () => {
    const open = { ...closedQuestDoc(QUEST_OPEN_ID), status: 'open' };
    const openChecksum = legacyQuestPayoutConfigChecksum(open);
    const later = {
      ...closedQuestDoc(QUEST_LATER_ID),
      reward_distribution_mode: 'after_days' as const,
      reward_distribution_scheduled_at: new Date('2026-12-15T00:00:00.000Z'),
    };
    const laterChecksum = legacyQuestPayoutConfigChecksum(later);
    const ready = closedQuestDoc(QUEST_READY_ID);
    const readyChecksum = legacyQuestPayoutConfigChecksum(ready);
    await connection()
      .collection('quests')
      .insertMany([
        { ...open, legacy_payout_config_checksum: openChecksum },
        { ...later, legacy_payout_config_checksum: laterChecksum },
        { ...ready, legacy_payout_config_checksum: readyChecksum },
      ]);
    await connection()
      .collection('legacyrewardmanifests')
      .insertMany([
        specialManifestDoc(MANIFEST_OPEN_ID, QUEST_OPEN_ID, openChecksum),
        specialManifestDoc(MANIFEST_LATER_ID, QUEST_LATER_ID, laterChecksum),
        specialManifestDoc(MANIFEST_READY_ID, QUEST_READY_ID, readyChecksum, [
          {
            userId: EXCLUDED_USER_ID,
            amount: 80,
            excluded: true,
            exclusion_reason: 'reviewed out',
          },
        ]),
      ]);
  });

  it('18-special-points-ready', () =>
    replay(
      '18-special-points-ready',
      get(`/tasks/get-spacial-point-next-round/${VALID_SECRET}`),
    ));

  it('seed checksum-mismatch quest for special points', async () => {
    const config = closedQuestDoc(QUEST_MISMATCH_ID);
    const checksum = legacyQuestPayoutConfigChecksum(config);
    await connection()
      .collection('quests')
      .insertOne({ ...config, legacy_payout_config_checksum: '0'.repeat(64) });
    await connection()
      .collection('legacyrewardmanifests')
      .insertOne(
        specialManifestDoc(MANIFEST_MISMATCH_ID, QUEST_MISMATCH_ID, checksum),
      );
  });

  it('19-special-points-checksum-mismatch', () =>
    replay(
      '19-special-points-checksum-mismatch',
      get(`/tasks/get-spacial-point-next-round/${VALID_SECRET}`),
    ));

  it('retire mismatch quest and seed lost-fence quest and manifest', async () => {
    await connection()
      .collection('quests')
      .updateOne(
        { _id: QUEST_MISMATCH_ID },
        { $set: { legacy_payout_reconciliation_status: 'quarantined' } },
      );
    const config = closedQuestDoc(QUEST_FENCE_ID);
    const checksum = legacyQuestPayoutConfigChecksum(config);
    await connection()
      .collection('quests')
      .insertOne({ ...config, legacy_payout_config_checksum: checksum });
    await connection()
      .collection('legacyrewardmanifests')
      .insertOne(
        specialManifestDoc(MANIFEST_FENCE_ID, QUEST_FENCE_ID, checksum),
      );
    onPointCredit = async () => {
      onPointCredit = undefined;
      await connection()
        .collection('legacyrewardmanifests')
        .updateOne(
          { _id: MANIFEST_FENCE_ID },
          { $set: { status: 'quarantined' } },
        );
    };
  });

  it('20-special-points-lost-fence', async () => {
    try {
      await replay(
        '20-special-points-lost-fence',
        get(`/tasks/get-spacial-point-next-round/${VALID_SECRET}`),
      );
    } finally {
      onPointCredit = undefined;
    }
  });
});
