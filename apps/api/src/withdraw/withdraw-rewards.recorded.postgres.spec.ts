import { createHash } from 'node:crypto';

import { Module, type INestApplication } from '@nestjs/common';
import { getModelToken } from '@nestjs/mongoose';
import { Types } from 'mongoose';
import type { Pool } from 'pg';

import { ADMIN_ACTIVITY_PORT_PROVIDER } from 'src/admin/activity/admin-activity.mongo.adapter';
import { AdminActivityService } from 'src/admin/activity/admin-activity.service';
import { AdminActivityEvent } from 'src/admin/activity/schemas/admin-activity-event.schema';
import { pinObjectIds } from 'src/admin/brand-grouping/testing/recorded-effects';
import { asCaller } from 'src/admin/brand-grouping/testing/recording-kit';
import { withEnv } from 'src/admin/gogopass/testing/recorded-reads';
import { AuthAdminGuard } from 'src/admin/jwt-auth-admin.guard';
import { Membership } from 'src/admin/membership/schemas/membership.schema';
import {
  STEP_CLOCK,
  fixedId,
  type Row,
} from 'src/admin/money-operations/testing/recording-effects';
import {
  RewardKeyRefusal,
  RewardKeyRelease,
} from 'src/admin/rewards/schemas/reward-key.schema';
import { RolesGuard } from 'src/admin/roles.guard';
import { AdminScopeModule } from 'src/admin/scope/admin-scope.module';
import { AdminGuardAccountsModule } from 'src/admin/user-admin/admin-guard-accounts.module';
import { WalletAdjustment } from 'src/admin/wallets/schemas/wallet-adjustment.schema';
import { AffiliateProviderRegistry } from 'src/affiliate/affiliate-provider.registry';
import { AnalyticsService } from 'src/analytics/analytics.service';
import { FirebaseAuthGuard } from 'src/auth/firebase-auth.guard';
import { RateLimitGuard } from 'src/auth/rate-limit.guard';
import { ReauthProofService } from 'src/auth/reauth-proof.service';
import { CountriesModule } from 'src/countries/countries.module';
import { CountriesService } from 'src/countries/countries.service';
import { DataAccessModule } from 'src/data-access/data-access.module';
import { RevenueCatConfigurationModule } from 'src/customer-billing/revenuecat-configuration.module';
import { InvolveService } from 'src/involve/involve.service';
import { TermsAcceptanceGuard } from 'src/legal-documents/terms-acceptance.guard';
import { MarketAvailabilityModule } from 'src/market-availability/market-availability.module';
import { NotificationService } from 'src/notification/notification.service';
import { Offer } from 'src/offer/schemas/offer.schema';
import { bootPgOfferApp } from 'src/offer/testing/postgres-offer-recording-kit';
import { OfferPendingReviewAlertService } from 'src/ops-alert/offer-pending-review-alert.service';
import { OpsAlertService } from 'src/ops-alert/ops-alert.service';
import { PlayIntegrityGuard } from 'src/play-integrity/play-integrity.guard';
import { PointService } from 'src/point/point.service';
import { Quest } from 'src/point/schemas/quest.schema';
import {
  QuestPrizeConfirmationService,
  type QuestPrizeConfirmation,
} from 'src/quest-provisional-score/quest-prize-confirmation.service';
import { legacyRankPayoutKey } from 'src/tasks/legacy-reward-identity';
import {
  legacyQuestPayoutConfigChecksum,
  legacyRewardManifestHash,
} from 'src/tasks/legacy-reward-manifest';
import { TasksController } from 'src/tasks/tasks.controller';
import { TasksService } from 'src/tasks/tasks.service';
import {
  callLog,
  type RecordedRequest,
} from 'src/test-support/recorded-response';
import { User } from 'src/user/schemas/user.schema';
import { UserMyCashback } from 'src/user/schemas/user-my-cashback.schema';

import { AdminMemberErasureService } from './admin-member-erasure.service';
import { JobService } from './cronjob/job.service';
import { Conversion } from './schemas/conversion.schema';
import { FeeRate } from './schemas/feeRate.schema';
import { GoGoPassBenefitRedemption } from './schemas/gogopass-benefit-redemption.schema';
import { RewardList } from './schemas/rewardList.schema';
import { Withdraw } from './schemas/withdraw.schema';
import { WithdrawFeeCoupon } from './schemas/withdraw-fee-coupon.schema';
import { WithdrawFeeCouponRedemption } from './schemas/withdraw-fee-coupon-redemption.schema';
import { WithdrawMethod } from './schemas/withdrawMethod.schema';
import {
  assertAllRecordedStepsReplayed,
  assertPgConfiguredIfRequired,
  describePgOfferRecorded,
  freezeStepClock,
  insertPgConversion,
  pgOfferRecordedHttp,
  recordedSuiteDir,
  replacePgConversions,
  replacePgLegacyRewardManifests,
  replacePgQuests,
  replacePgRewardKeyRefusals,
  replacePgRewardKeyReleases,
  replacePgUsers,
  replacePgWalletAdjustments,
} from './testing/withdraw.recorded.postgres.kit';
import { UserContactOtpService } from './user-contact-otp.service';
import { WithdrawController } from './withdraw.controller';
import { WITHDRAW_READ_PORT_PROVIDER } from './withdraw-read.mongo.adapter';
import { WITHDRAW_STORE_PORT_PROVIDER } from './withdraw-store.mongo.adapter';
import { WithdrawService } from './withdraw.service';

assertPgConfiguredIfRequired();

const SUITE = 'withdraw-rewards';

const memberId = (n: number) => fixedId(0x6a, n);
const hex = (n: number) => memberId(n).toHexString();
const questId = (n: number) => fixedId(0x6b, n);
const qid = (n: number) => questId(n).toHexString();
const conversionId = (n: number) => fixedId(0x6c, n);
const at = (iso: string) => new Date(iso);

const absentKeysOut = (row: Row): Row =>
  Object.fromEntries(
    Object.entries(row).filter(([, value]) => value !== undefined),
  );

type BoardRow = {
  rank: number;
  user_id: string;
  reward: number;
  currency?: string;
};
type Board = { data_source?: string; data: BoardRow[] };
type Confirmation = QuestPrizeConfirmation | { rejects: string };

function confirmationProblem(
  script: Confirmation,
  state: string | undefined,
): string | null {
  if ('rejects' in script) {
    return state === 'frozen' ? null : 'a failing read needs a frozen quest';
  }
  if (!('reason' in script)) {
    return state === 'frozen' ? null : 'a confirmed prize needs a frozen quest';
  }
  const served = state === 'live' || state === 'frozen';
  const reason: string = script.reason;
  const count = (script as { unconfirmedOrders?: unknown }).unconfirmedOrders;
  switch (reason) {
    case 'projection_not_served':
      return served ? 'a served quest is never answered not served' : null;
    case 'board_not_frozen':
      return state === 'live'
        ? null
        : 'only a served quest that is not frozen answers not frozen';
    case 'orders_not_confirmed':
      if (!(Number.isInteger(count) && (count as number) > 0)) {
        return 'unconfirmedOrders is a count of orders, 1 or more';
      }
      return state === 'frozen'
        ? null
        : 'the reads behind this answer need a frozen quest';
    case 'holder_changed':
      return state === 'frozen'
        ? null
        : 'the reads behind this answer need a frozen quest';
    case 'check_unavailable':
      return 'the real check never answers check_unavailable: use noConfirmationService';
    default:
      return `${reason} is not a reason the service gives`;
  }
}

const BOARD_CALLS = callLog();
const board = (() => {
  let script: Board = { data: [] };
  return {
    set(next: Board) {
      script = next;
    },
    standIn: {
      getQuestAdminLeaderboard: async (id: string, access: unknown) => {
        BOARD_CALLS.record(
          'PointService.getQuestAdminLeaderboard',
          id,
          (access as { scope?: unknown } | undefined)?.scope ?? null,
        );
        return {
          ...(script.data_source ? { data_source: script.data_source } : {}),
          data: script.data.map((row) => ({ ...row })),
        };
      },
    },
  };
})();

const confirmation = (() => {
  let script: Confirmation = { confirmed: true };
  return {
    set(next: Confirmation) {
      script = next;
    },
    standIn: {
      check: async (
        quest: {
          _id?: unknown;
          provisional_scoring?: { state?: string };
        },
        rank: number,
        user: string,
      ): Promise<QuestPrizeConfirmation> => {
        BOARD_CALLS.record(
          'QuestPrizeConfirmationService.check',
          String(quest?._id ?? ''),
          rank,
          user,
        );
        const problem = confirmationProblem(
          script,
          quest?.provisional_scoring?.state,
        );
        if (problem) {
          throw new Error(
            `The scripted answer cannot come from the seeded quest: ${problem}`,
          );
        }
        if ('rejects' in script) throw new Error(script.rejects);
        return { ...script };
      },
    },
  };
})();

const OUTSIDE = callLog();
const NOTIFICATION_STAND_IN = {
  dispatch: async (input: unknown) => {
    OUTSIDE.record('NotificationService.dispatch', input);
  },
};
const OPS_ALERT_STAND_IN = {
  dispatch: async (input: unknown) => {
    OUTSIDE.record('OpsAlertService.dispatch', input);
  },
};
const ANALYTICS_STAND_IN = {
  capture: async (event: string, actor: unknown, properties: unknown) => {
    OUTSIDE.record('AnalyticsService.capture', event, actor, properties);
  },
};

const unused = {};
const unusedModels = [
  User.name,
  Conversion.name,
  Quest.name,
  RewardList.name,
  WalletAdjustment.name,
  RewardKeyRefusal.name,
  RewardKeyRelease.name,
  AdminActivityEvent.name,
  Membership.name,
  Withdraw.name,
  FeeRate.name,
  Offer.name,
  WithdrawMethod.name,
  UserMyCashback.name,
  WithdrawFeeCoupon.name,
  WithdrawFeeCouponRedemption.name,
  GoGoPassBenefitRedemption.name,
].map((name) => ({ provide: getModelToken(name), useValue: unused }));
const unusedServices = [
  InvolveService,
  UserContactOtpService,
  AdminMemberErasureService,
  ReauthProofService,
  TasksService,
  AffiliateProviderRegistry,
  JobService,
  OfferPendingReviewAlertService,
].map((token) => ({ provide: token, useValue: unused }));

@Module({
  imports: [
    DataAccessModule,
    AdminScopeModule,
    RevenueCatConfigurationModule,
    CountriesModule,
    MarketAvailabilityModule,
  ],
  controllers: [WithdrawController, TasksController],
  providers: [
    WithdrawService,
    WITHDRAW_STORE_PORT_PROVIDER,
    WITHDRAW_READ_PORT_PROVIDER,
    AdminActivityService,
    ADMIN_ACTIVITY_PORT_PROVIDER,
    { provide: PointService, useValue: board.standIn },
    { provide: QuestPrizeConfirmationService, useValue: confirmation.standIn },
    { provide: NotificationService, useValue: NOTIFICATION_STAND_IN },
    { provide: OpsAlertService, useValue: OPS_ALERT_STAND_IN },
    { provide: AnalyticsService, useValue: ANALYTICS_STAND_IN },
    ...unusedModels,
    ...unusedServices,
  ],
})
class WithdrawRewardsRecordedPgModule {}

const TIER = fixedId(0xff, 1);
const PRODUCT = 'synthetic.gogopass.monthly';
const CRON_SECRET = 'synthetic-recorded-cron-secret';

const STAMP = at('2099-01-01T05:00:00.000Z');
const ROW_STAMP = at('2099-11-10T05:00:00.000Z');

const ADMIN_ID = 'recorder-admin';
const ADMIN_EMAIL = 'recorder@example.invalid';
const ADMIN: Row = {
  sub: ADMIN_ID,
  username: ADMIN_EMAIL,
  email: ADMIN_EMAIL,
  role: 'superadmin',
  scope: { kind: 'hq' },
};
const COUNTRY = (...codes: string[]): Row => ({
  scope: { kind: 'country', countryCodes: codes },
});

function member(n: number, extra: Row = {}): Row {
  return absentKeysOut({
    _id: memberId(n),
    id_firebase: `synthetic-firebase-uid-${n}`,
    username: `Synthetic Member ${n}`,
    email: `member.${n}@example.invalid`,
    market: 'TH',
    createdAt: STAMP,
    updatedAt: STAMP,
    ...extra,
  });
}

const USERS: Row[] = [
  member(1),
  member(2, { wallet_frozen: true }),
  member(3, { merged_into_user_id: memberId(1) }),
  member(4, { anonymized_at: at('2099-10-01T05:00:00.000Z') }),
  member(5, { disabled: true }),
  member(6, { email: 'Recorder@Example.invalid' }),
  member(7),
  member(8),
  member(9),
];

function quest(n: number, extra: Row = {}): Row {
  return absentKeysOut({
    _id: questId(n),
    name: `Synthetic quest ${n}`,
    timezone: 'Asia/Bangkok',
    audience: { kind: 'all' },
    reward_caps: {},
    tasks: [],
    start_date: at('2099-10-01T12:00:00.000Z'),
    end_date: at('2099-10-31T12:00:00.000Z'),
    status: 'close',
    reward_status: false,
    reward_distribution_mode: 'campaign_end',
    reward_distribution_delay_days: 0,
    reward_distribution_scheduled_at: null,
    facebook_post: '',
    facebook_page: '',
    line: '',
    banner_en: '',
    banner_th: '',
    sub_banner_en: '',
    sub_banner_th: '',
    rewards: [
      { rank: 1, reward: 500, currency: 'THB' },
      { rank: 2, reward: 250, currency: 'THB' },
      { rank: 3, reward: 100, currency: 'THB' },
    ],
    createdAt: STAMP,
    updatedAt: STAMP,
    ...extra,
  });
}

function legacyQuest(n: number, extra: Row = {}, checksum?: string): Row {
  const row = quest(n, {
    legacy_payout_reconciliation_status: 'ready',
    legacy_payout_reconciliation_version: 1,
    ...extra,
  });
  return {
    ...row,
    legacy_payout_config_checksum:
      checksum ?? legacyQuestPayoutConfigChecksum(row as never),
  };
}

type Recipient = {
  user_id: string;
  payout_key: string;
  amount: number;
  rank: number;
  currency: string;
  excluded?: boolean;
  exclusion_reason?: string;
};

const winner = (
  questNum: number,
  owner: number,
  rank: number,
  amount: number,
  extra: Partial<Recipient> = {},
): Recipient => ({
  user_id: hex(owner),
  payout_key: legacyRankPayoutKey(qid(questNum), hex(owner), rank),
  amount,
  rank,
  currency: 'THB',
  ...extra,
});

const WINNERS = (n: number): Recipient[] => [
  winner(n, 7, 1, 500),
  winner(n, 8, 2, 250),
  winner(n, 9, 3, 100, {
    excluded: true,
    exclusion_reason: 'Synthetic exclusion: a test account',
  }),
];

function manifest(
  questRow: Row,
  recipients: Recipient[],
  extra: Row = {},
): Row {
  const id = String(questRow._id);
  return {
    _id: fixedId(0x6d, Number.parseInt(id.slice(-4), 16)),
    manifest_key: `legacy:quest:${id}:manifest:rank`,
    quest_id: id,
    reward_type: 'rank',
    reconciliation_version: 1,
    status: 'ready',
    recipients,
    manifest_hash: legacyRewardManifestHash(
      id,
      'rank',
      1,
      recipients,
      undefined,
      String(questRow.legacy_payout_config_checksum),
    ),
    quest_config_checksum: questRow.legacy_payout_config_checksum,
    ...extra,
  };
}

const LEGACY = legacyQuest(1);
const LEGACY_MANIFEST = manifest(LEGACY, WINNERS(1));

function legacyPrize(n: number, r: Recipient, extra: Row = {}): Row {
  return absentKeysOut({
    _id: conversionId(n),
    conversion_id: -n,
    provider_conversion_id: r.payout_key,
    provider_account: 'legacy-quest',
    quest_payout_key: r.payout_key,
    offer_id: 0,
    offer_name: 'reward_conversion_quest',
    merchant_id: 0,
    adv_sub3: qid(1),
    adv_sub5: String(r.rank),
    conversion_status: 'approved',
    aff_sub1: `user_id:${r.user_id}`,
    user_id: new Types.ObjectId(r.user_id),
    currency: r.currency,
    payout: r.amount,
    sale_amount: 0,
    source: 'involve',
    quest_synthetic_reward: true,
    createdAt: ROW_STAMP,
    updatedAt: ROW_STAMP,
    ...extra,
  });
}

function rewardEffect(
  user: number,
  type: string,
  amount: number,
  currency: string,
  actor = ADMIN_ID,
): string {
  return createHash('sha256')
    .update(
      JSON.stringify({
        version: 2,
        actor_id: actor,
        user_id: hex(user),
        reward_type: type,
        reward_amount: amount,
        reward_currency: currency,
      }),
    )
    .digest('hex');
}

const providerIdOf = (key: string) =>
  `admin-reward:${createHash('sha256').update(key).digest('hex')}`;

function grantedRow(
  n: number,
  key: string,
  user: number,
  type: string,
  amount: number,
  currency: string,
  extra: Row = {},
): Row {
  return absentKeysOut({
    _id: conversionId(n),
    conversion_id: 9_000_000 + n,
    provider_conversion_id: providerIdOf(key),
    provider_account: 'admin-reward',
    offer_id: 0,
    offer_name: 'reward_conversion_quest',
    merchant_id: 0,
    adv_sub1: type,
    adv_sub2: type,
    adv_sub3: '',
    adv_sub4: '',
    adv_sub5: '',
    conversion_status: 'approved',
    aff_sub1: `user_id:${hex(user)}`,
    user_id: memberId(user),
    currency,
    payout: amount,
    sale_amount: 0,
    base_payout: 0,
    bonus_payout: 0,
    flagged: false,
    lifecycle_transition_version: 0,
    source: 'involve',
    quest_synthetic_reward: true,
    reward_idempotency_key: key,
    reward_idempotency_effect_hash: rewardEffect(user, type, amount, currency),
    reward_idempotency_actor_id: ADMIN_ID,
    createdAt: ROW_STAMP,
    updatedAt: ROW_STAMP,
    ...extra,
  });
}

const REWARD = {
  reward_type: 'Synthetic giveaway',
  reward_amount: 125.5,
  reward_currency: 'THB',
  user: hex(1),
};

const PRIZE_QUEST = 10;
const PRIZE_KEY = (rank: number, owner: number) =>
  legacyRankPayoutKey(qid(PRIZE_QUEST), hex(owner), rank);

function rankPrize(
  n: number,
  owner: number,
  rank: number,
  amount: number,
  extra: Row = {},
): Row {
  return grantedRow(
    n,
    `recorded-key-prize-${n}`,
    owner,
    `GoGoQuest rank ${rank}`,
    amount,
    'THB',
    {
      adv_sub3: qid(PRIZE_QUEST),
      adv_sub5: String(rank),
      quest_payout_key: PRIZE_KEY(rank, owner),
      ...extra,
    },
  );
}

function provisionalQuest(state: 'shadow' | 'live' | 'frozen'): Row {
  return quest(14, {
    provisional_scoring: {
      policy: 'tracked_pending_v1',
      state,
      projection_version: 1,
      window_start_at: at('2099-10-01T05:00:00.000Z'),
      window_end_exclusive_at: at('2099-10-31T05:00:00.000Z'),
      arrival_grace_end_at: at('2099-11-07T05:00:00.000Z'),
      frozen_at: at('2099-11-08T05:00:00.000Z'),
    },
  });
}

const PRIZE_QUEST_REWARDS = [
  { rank: 1, reward: 500, currency: 'THB' },
  { rank: 2, reward: 250, currency: 'THB' },
  { rank: 3, reward: 100, currency: 'THB' },
  { rank: 4, reward: 50, currency: 'THB' },
  { rank: 5, reward: 50, currency: 'THB' },
  { rank: 6, reward: 50, currency: 'THB' },
  { rank: 8, reward: 12.5, currency: 'USD' },
];

const QUESTS: Row[] = [
  quest(PRIZE_QUEST, { rewards: PRIZE_QUEST_REWARDS }),
  quest(11, { status: 'open', end_date: at('2099-11-30T12:00:00.000Z') }),
  quest(12, {
    end_date: at('2099-11-13T12:00:00.000Z'),
    reward_distribution_delay_days: 7,
  }),
  quest(13, {
    reward_distribution_scheduled_at: at('2099-11-20T05:00:00.000Z'),
  }),
  provisionalQuest('frozen'),
];

const BOARD: Board = {
  data_source: 'quest_range',
  data: [
    { rank: 1, user_id: hex(1), reward: 500, currency: 'THB' },
    { rank: 2, user_id: hex(2), reward: 250, currency: 'THB' },
    { rank: 3, user_id: hex(3), reward: 100, currency: 'THB' },
    { rank: 4, user_id: hex(4), reward: 50, currency: 'THB' },
    { rank: 5, user_id: hex(5), reward: 50, currency: 'THB' },
    { rank: 6, user_id: hex(6), reward: 50, currency: 'THB' },
    { rank: 7, user_id: hex(7), reward: 0, currency: 'THB' },
    { rank: 8, user_id: hex(8), reward: 12.5, currency: 'USD' },
  ],
};

function adjustmentRow(n: number, key: string, extra: Row = {}): Row {
  return absentKeysOut({
    _id: fixedId(0x6e, n),
    user_id: memberId(1),
    type: 'credit',
    amount: 125.5,
    currency: 'THB',
    reason: 'Synthetic giveaway',
    reward_kind: 'giveaway',
    admin_id: ADMIN_ID,
    admin_name: ADMIN_EMAIL,
    idempotency_key: key,
    idempotency_effect_hash: 'b'.repeat(64),
    createdAt: ROW_STAMP,
    updatedAt: ROW_STAMP,
    ...extra,
  });
}

function releaseRow(n: number, key: string, owner: number): Row {
  return {
    _id: fixedId(0x6f, n),
    idempotency_key: key,
    user_id: memberId(owner),
    refusal_code: 'wallet_frozen',
    asked_by_id: 'another-admin',
    asked_by: 'another@example.invalid',
    released_by_id: 'approver-admin',
    released_by: 'approver@example.invalid',
    reason: 'Synthetic release',
    released_at: ROW_STAMP,
  };
}

function refusalRow(n: number, key: string, owner: number): Row {
  return {
    _id: fixedId(0x70, n),
    idempotency_key: key,
    user_id: memberId(owner),
    actor_id: 'another-admin',
    actor_label: 'another@example.invalid',
    code: 'wallet_frozen',
    source: 'single',
    createdAt: ROW_STAMP,
  };
}

type PgHook =
  | { type: 'failQuery'; match: string; match2?: string; nth?: number }
  | { type: 'rivalConversion'; match: string; match2?: string; row: Row }
  | { type: 'manifestQuarantined' };

type Seeds = {
  conversions?: Row[];
  quests?: Row[];
  manifests?: Row[];
  adjustments?: Row[];
  refusals?: Row[];
  releases?: Row[];
};
type Opts = Seeds & {
  as?: Row;
  env?: Record<string, string | undefined>;
  board?: Board;
  confirmation?: Confirmation;
  noConfirmationService?: boolean;
  pgHook?: PgHook;
};
type Step = [name: string, req: RecordedRequest, opts?: Opts];

const PAY_LEGACY: RecordedRequest = {
  method: 'PATCH',
  path: '/withdraw/admin/add-reward-conversion',
};
const cron = (secret: string): RecordedRequest => ({
  method: 'GET',
  path: `/tasks/update-conversions-reward/${secret}`,
});
const rewardList = (body: unknown): RecordedRequest => ({
  method: 'POST',
  path: '/withdraw/create-reward-list',
  body,
});

function grantHeaders(
  key: string | null,
  expected: string | null = ADMIN_ID,
): Record<string, string> {
  return {
    ...(key === null ? {} : { 'idempotency-key': key }),
    ...(expected === null ? {} : { 'x-expected-admin-id': expected }),
  };
}
const give = (
  key: string | null,
  extra: Row = {},
  expected: string | null = ADMIN_ID,
): RecordedRequest => ({
  method: 'POST',
  path: '/withdraw/create-conversion-reward',
  headers: grantHeaders(key, expected),
  body: absentKeysOut({ ...REWARD, ...extra }),
});

const RANK = {
  quest_id: qid(PRIZE_QUEST),
  rank: 1,
  expected_amount: 500,
  expected_currency: 'THB',
  user: hex(1),
  reason: 'Synthetic rank prize, paid by hand',
};
const prize = (
  key: string | null,
  extra: Row = {},
  expected: string | null = ADMIN_ID,
): RecordedRequest => ({
  method: 'POST',
  path: '/withdraw/distribute-quest-rank',
  headers: grantHeaders(key, expected),
  body: absentKeysOut({ ...RANK, ...extra }),
});
const rankOf = (rank: number, owner: number, extra: Row = {}): Row => {
  const row = BOARD.data.find((entry) => entry.rank === rank)!;
  return {
    rank,
    user: hex(owner),
    expected_amount: row.reward,
    expected_currency: row.currency ?? 'THB',
    ...extra,
  };
};

const RECORD_SWITCH = { REWARD_GRANT_WALLET_ADJUSTMENT_ENABLED: '1' };
const RECORD = {
  reward_kind: 'giveaway',
  reason: 'Synthetic campaign giveaway',
  reference: 'synthetic-campaign-1',
};

const LEGACY_STEPS: Step[] = [
  ['400-a-due-quest-pays-its-winners-and-skips-the-excluded-one', PAY_LEGACY],
  ['401-the-cron-route-pays-the-same-due-quest', cron(CRON_SECRET)],
  [
    '402-the-cron-route-with-another-secret-reads-nothing',
    cron('another-secret'),
  ],
  ['403-no-quest-is-due-answers-false', PAY_LEGACY, { quests: [] }],
  [
    '404-a-quest-paid-days-after-its-end-is-not-yet-due',
    PAY_LEGACY,
    {
      quests: [
        legacyQuest(1, {
          reward_distribution_mode: 'after_days',
          reward_distribution_delay_days: 30,
        }),
      ],
    },
  ],
  [
    '405-a-quest-paid-by-hand-is-never-due',
    PAY_LEGACY,
    { quests: [legacyQuest(1, { reward_distribution_mode: 'manual' })] },
  ],
  [
    '406-a-quest-already-paid-is-not-read-again',
    PAY_LEGACY,
    {
      quests: [
        {
          ...LEGACY,
          legacy_rank_payout_completed_at: at('2099-11-01T05:00:00.000Z'),
        },
      ],
    },
  ],
  [
    '407-a-quest-not-reconciled-is-not-paid',
    PAY_LEGACY,
    {
      quests: [
        legacyQuest(1, { legacy_payout_reconciliation_status: 'pending' }),
      ],
    },
  ],
  [
    '408-a-quest-changed-after-its-reconciliation-is-a-conflict',
    PAY_LEGACY,
    {
      quests: [
        legacyQuest(
          1,
          { rewards: [{ rank: 1, reward: 900 }] },
          String(LEGACY.legacy_payout_config_checksum),
        ),
      ],
    },
  ],
  [
    '409-a-due-quest-with-no-manifest-is-a-server-error',
    PAY_LEGACY,
    { manifests: [] },
  ],
  [
    '410-a-quarantined-manifest-is-a-server-error',
    PAY_LEGACY,
    { manifests: [{ ...LEGACY_MANIFEST, status: 'quarantined' }] },
  ],
  [
    '411-a-winner-amount-unlike-the-quest-prize-is-a-conflict',
    PAY_LEGACY,
    {
      manifests: [
        manifest(LEGACY, [winner(1, 7, 1, 400), ...WINNERS(1).slice(1)]),
      ],
    },
  ],
  [
    '412-a-quest-with-no-prizes-and-a-payable-winner-is-a-conflict',
    PAY_LEGACY,
    (() => {
      const bare = legacyQuest(1, { rewards: [] });
      return { quests: [bare], manifests: [manifest(bare, WINNERS(1))] };
    })(),
  ],
  [
    '413-a-winner-already-paid-alike-is-kept-and-the-quest-completes',
    PAY_LEGACY,
    { conversions: [legacyPrize(1, WINNERS(1)[0])] },
  ],
  [
    '414-a-winner-already-paid-another-amount-is-a-conflict',
    PAY_LEGACY,
    { conversions: [legacyPrize(1, WINNERS(1)[0], { payout: 499 })] },
  ],
  [
    '415-the-second-winner-in-conflict-leaves-the-first-paid',
    PAY_LEGACY,
    {
      conversions: [legacyPrize(2, WINNERS(1)[1], { user_id: memberId(9) })],
    },
  ],
  [
    '416-a-completed-manifest-pays-again-alike-and-completes-the-quest',
    PAY_LEGACY,
    {
      conversions: [
        legacyPrize(1, WINNERS(1)[0]),
        legacyPrize(2, WINNERS(1)[1]),
      ],
      manifests: [
        {
          ...LEGACY_MANIFEST,
          status: 'completed',
          completed_at: at('2099-11-14T05:00:00.000Z'),
        },
      ],
    },
  ],
  [
    '417-two-due-quests-pay-the-first-and-leave-the-second',
    PAY_LEGACY,
    {
      quests: [LEGACY, legacyQuest(2)],
      manifests: [LEGACY_MANIFEST, manifest(legacyQuest(2), WINNERS(2))],
    },
  ],
  [
    '418-the-prize-write-failing-is-a-server-error',
    PAY_LEGACY,
    {
      pgHook: {
        type: 'failQuery',
        match: 'INSERT INTO',
        match2: 'conversions',
      },
    },
  ],
  [
    '419-a-country-admin-is-refused-before-any-read',
    PAY_LEGACY,
    { as: COUNTRY('TH') },
  ],
  [
    '420-a-manifest-quarantined-mid-run-loses-the-completion-fence',
    PAY_LEGACY,
    { pgHook: { type: 'manifestQuarantined' } },
  ],
];

/**
 * Reward-list writes (`500`, `501`, `502`) are intentionally unprovisioned in
 * PostgreSQL (`PostgresWithdrawStoreAdapter.replaceQuestRewardList` throws
 * `503 reward_lists table is not provisioned in PostgreSQL.` and no `reward_lists`
 * migration exists). Validation and RBAC routes (`503`, `504`, `505`) fail before
 * reaching the store and replay identically on PG.
 */
const NOT_POSTGRES = new Map<string, string>([
  [
    '500-the-first-reward-list-is-stored',
    'reward_lists table is not provisioned in PostgreSQL',
  ],
  [
    '501-a-new-list-replaces-the-stored-one',
    'reward_lists table is not provisioned in PostgreSQL',
  ],
  [
    '502-an-empty-list-is-stored',
    'reward_lists table is not provisioned in PostgreSQL',
  ],
]);

const LIST_STEPS: Step[] = [
  [
    '503-a-prize-with-no-currency-is-refused',
    rewardList({ list: [{ rank: 1, reward: 1000 }] }),
  ],
  ['504-a-list-that-is-not-a-list-is-refused', rewardList({ list: 'rank 1' })],
  [
    '505-a-country-admin-is-refused-before-any-read',
    rewardList({ list: [{ rank: 1, reward: 1000, currency: 'THB' }] }),
    { as: COUNTRY('TH') },
  ],
];

const GIVE_STEPS: Step[] = [
  ['600-a-thb-reward-is-given-as-an-approved-conversion', give('k-600')],
  [
    '601-same-key-and-same-reward-is-the-first-conversion',
    give('recorded-key-granted'),
    {
      conversions: [
        grantedRow(
          1,
          'recorded-key-granted',
          1,
          REWARD.reward_type,
          125.5,
          'THB',
        ),
      ],
    },
  ],
  [
    '602-same-key-with-another-amount-is-a-conflict',
    give('recorded-key-granted', { reward_amount: 126 }),
    {
      conversions: [
        grantedRow(
          1,
          'recorded-key-granted',
          1,
          REWARD.reward_type,
          125.5,
          'THB',
        ),
      ],
    },
  ],
  ['603-no-idempotency-key-is-refused', give(null)],
  ['604-a-key-with-a-space-is-refused', give('k 604')],
  [
    '605-no-expected-admin-header-is-a-conflict-before-the-service',
    give('k-605', {}, null),
  ],
  [
    '606-an-expected-admin-that-is-not-the-caller-is-a-conflict',
    give('k-606', {}, 'another-admin'),
  ],
  [
    '607-the-idempotency-index-not-attested-is-unavailable',
    give('k-607'),
    { env: { REWARD_CONVERSION_IDEMPOTENCY_INDEX_READY: undefined } },
  ],
  [
    '608-a-country-admin-is-refused-before-any-read',
    give('k-608'),
    { as: COUNTRY('TH') },
  ],
  [
    '609-a-member-with-no-account-is-refused-and-the-key-recorded',
    give('k-609', { user: hex(99) }),
  ],
  ['610-the-thb-cap-itself-is-given', give('k-610', { reward_amount: 10000 })],
  [
    '611-a-thousandth-of-a-baht-over-the-cap-is-refused-and-recorded',
    give('k-611', { reward_amount: 10000.001 }),
  ],
  [
    '612-the-usd-cap-itself-is-given',
    give('k-612', { reward_amount: 300, reward_currency: 'USD' }),
  ],
  [
    '613-a-millionth-of-a-dollar-over-the-cap-is-refused',
    give('k-613', { reward_amount: 300.000001, reward_currency: 'USD' }),
  ],
  [
    '614-a-frozen-wallet-is-refused-and-the-key-recorded',
    give('k-614', { user: hex(2) }),
  ],
  [
    '615-a-merged-account-is-refused-and-the-key-recorded',
    give('k-615', { user: hex(3) }),
  ],
  [
    '616-a-closed-account-is-refused-and-the-key-recorded',
    give('k-616', { user: hex(4) }),
  ],
  [
    '617-a-disabled-account-is-refused-and-the-key-recorded',
    give('k-617', { user: hex(5) }),
  ],
  [
    '618-the-admins-own-member-account-is-refused',
    give('k-618', { user: hex(6) }),
  ],
  [
    '619-a-compensation-is-refused-and-the-key-recorded',
    give('k-619', { reward_kind: 'compensation' }),
  ],
  [
    '620-a-not-for-order-mark-with-the-record-switch-off-is-refused',
    give('k-620', {
      reward_kind: 'compensation',
      not_for_order: true,
      reference: 'TICKET-620',
    }),
  ],
  [
    '621-a-released-key-is-refused',
    give('recorded-key-released'),
    { releases: [releaseRow(1, 'recorded-key-released', 1)] },
  ],
  [
    '622-a-key-refused-for-another-member-is-a-conflict',
    give('recorded-key-refused'),
    { refusals: [refusalRow(1, 'recorded-key-refused', 2)] },
  ],
  [
    '623-a-key-refused-for-this-member-is-given-now',
    give('recorded-key-refused'),
    { refusals: [refusalRow(1, 'recorded-key-refused', 1)] },
  ],
  [
    '624-a-key-spent-on-a-reward-record-is-a-conflict',
    give('recorded-key-record'),
    { adjustments: [adjustmentRow(1, 'recorded-key-record')] },
  ],
  [
    '625-an-amount-with-seven-decimals-is-refused',
    give('k-625', { reward_amount: 1.0000001 }),
  ],
  [
    '626-a-member-that-is-not-an-id-is-refused',
    give('k-626', { user: 'not-an-id' }),
  ],
  [
    '627-a-currency-other-than-thb-or-usd-is-refused',
    give('k-627', { reward_currency: 'EUR' }),
  ],
  [
    '628-a-rival-grant-with-the-same-key-landing-first-is-the-answer',
    give('k-628'),
    {
      pgHook: {
        type: 'rivalConversion',
        match: 'UPDATE',
        match2: 'withdraw_lock_seq',
        row: grantedRow(28, 'k-628', 1, REWARD.reward_type, 125.5, 'THB'),
      },
    },
  ],
  [
    '629-a-rival-grant-landing-between-the-read-and-the-write-is-the-answer',
    give('k-629'),
    {
      pgHook: {
        type: 'rivalConversion',
        match: 'INSERT INTO',
        match2: 'conversions',
        row: grantedRow(29, 'k-629', 1, REWARD.reward_type, 125.5, 'THB'),
      },
    },
  ],
  [
    '630-the-member-lock-failing-rolls-back-and-is-a-server-error',
    give('k-630'),
    {
      pgHook: {
        type: 'failQuery',
        match: 'UPDATE',
        match2: 'withdraw_lock_seq',
      },
    },
  ],
  [
    '631-the-conversion-write-failing-rolls-back-and-is-a-server-error',
    give('k-631'),
    {
      pgHook: {
        type: 'failQuery',
        match: 'INSERT INTO',
        match2: 'conversions',
      },
    },
  ],
  [
    '632-the-payout-record-dry-run-logs-after-the-commit',
    give('k-632'),
    { env: { PAYOUT_RECORD_DUAL_WRITE_ENABLED: 'dry-run' } },
  ],
  [
    '640-with-the-record-switch-on-a-giveaway-is-a-reward-record',
    give('k-640', RECORD),
    { env: RECORD_SWITCH },
  ],
  [
    '641-with-the-record-switch-on-a-key-granted-as-a-conversion-is-that-conversion',
    give('recorded-key-granted', RECORD),
    {
      env: RECORD_SWITCH,
      conversions: [
        grantedRow(
          1,
          'recorded-key-granted',
          1,
          REWARD.reward_type,
          125.5,
          'THB',
        ),
      ],
    },
  ],
  [
    '642-with-the-record-switch-on-a-compensation-not-for-an-order-is-given',
    give('k-642', {
      reward_kind: 'compensation',
      reason: 'Synthetic compensation, not for an order',
      reference: 'TICKET-642',
      not_for_order: true,
    }),
    { env: RECORD_SWITCH },
  ],
  [
    '643-with-the-record-switch-on-a-compensation-for-an-order-is-refused',
    give('k-643', { ...RECORD, reward_kind: 'compensation' }),
    { env: RECORD_SWITCH },
  ],
  [
    '644-with-the-record-switch-on-over-the-cap-is-refused',
    give('k-644', { ...RECORD, reward_amount: 10000.01 }),
    { env: RECORD_SWITCH },
  ],
  [
    '645-with-the-record-switch-on-a-frozen-wallet-is-refused',
    give('k-645', { ...RECORD, user: hex(2) }),
    { env: RECORD_SWITCH },
  ],
  [
    '646-with-the-record-switch-on-no-reason-is-refused',
    give('k-646', { reward_kind: 'giveaway' }),
    { env: RECORD_SWITCH },
  ],
  [
    '647-with-the-record-switch-on-a-released-key-is-refused',
    give('recorded-key-released', RECORD),
    {
      env: RECORD_SWITCH,
      releases: [releaseRow(1, 'recorded-key-released', 1)],
    },
  ],
  ...(
    [
      ['648-a-spent-key-replays-for-a-member-merged-since', 3],
      ['649-a-spent-key-replays-for-a-member-closed-since', 4],
      ['650-a-spent-key-replays-for-a-member-frozen-since', 2],
    ] as const
  ).map(([name, owner]): Step => [
    name,
    give('recorded-key-granted', { user: hex(owner) }),
    {
      conversions: [
        grantedRow(
          1,
          'recorded-key-granted',
          owner,
          REWARD.reward_type,
          125.5,
          'THB',
        ),
      ],
    },
  ]),
];

const PRIZE_STEPS: Step[] = [
  ['700-a-rank-prize-is-paid-as-a-quest-conversion', prize('k-700')],
  [
    '701-the-same-rank-already-paid-alike-is-the-first-conversion',
    prize('k-701'),
    {
      conversions: [
        rankPrize(1, 1, 1, 500, {
          base_payout: undefined,
          bonus_payout: undefined,
          flagged: undefined,
          lifecycle_transition_version: undefined,
        }),
      ],
    },
  ],
  [
    '702-the-same-rank-paid-another-amount-is-a-conflict',
    prize('k-702'),
    { conversions: [rankPrize(1, 1, 1, 400)] },
  ],
  [
    '703-the-member-already-paid-for-another-rank-is-a-conflict',
    prize('k-703'),
    {
      conversions: [
        rankPrize(1, 1, 2, 250, { quest_payout_key: PRIZE_KEY(2, 1) }),
      ],
    },
  ],
  [
    '704-another-member-paid-for-this-rank-is-a-conflict',
    prize('k-704'),
    {
      conversions: [
        rankPrize(1, 9, 1, 500, { quest_payout_key: PRIZE_KEY(1, 9) }),
      ],
    },
  ],
  ['705-no-such-quest-is-not-found', prize('k-705', { quest_id: qid(99) })],
  [
    '706-a-quest-still-running-is-a-conflict',
    prize('k-706', { quest_id: qid(11) }),
  ],
  [
    '707-a-quest-still-settling-late-approvals-is-a-conflict',
    prize('k-707', { quest_id: qid(12) }),
  ],
  [
    '708-a-stored-payout-date-after-now-is-a-conflict',
    prize('k-708', { quest_id: qid(13) }),
  ],
  [
    '709-a-board-from-another-round-is-a-conflict',
    prize('k-709'),
    { board: { ...BOARD, data_source: 'latest_available' } },
  ],
  ['710-a-rank-with-no-holder-is-a-conflict', prize('k-710', { rank: 9 })],
  [
    '711-a-rank-now-held-by-another-member-is-a-conflict',
    prize('k-711', { user: hex(9) }),
  ],
  [
    '712-a-rank-with-no-prize-is-refused',
    prize('k-712', rankOf(7, 7, { expected_amount: 1 })),
  ],
  [
    '713-a-prize-unlike-the-reviewed-amount-is-a-conflict',
    prize('k-713', { expected_amount: 499 }),
  ],
  ['714-a-usd-prize-is-paid-in-usd', prize('k-714', rankOf(8, 8))],
  [
    '715-a-frozen-wallet-still-takes-a-rank-prize',
    prize('k-715', rankOf(2, 2)),
  ],
  [
    '716-a-merged-account-is-refused-and-the-key-not-recorded',
    prize('k-716', rankOf(3, 3)),
  ],
  [
    '717-a-closed-account-still-takes-a-rank-prize',
    prize('k-717', rankOf(4, 4)),
  ],
  [
    '718-a-disabled-account-still-takes-a-rank-prize',
    prize('k-718', rankOf(5, 5)),
  ],
  [
    '719-the-admins-own-member-account-is-refused',
    prize('k-719', rankOf(6, 6)),
  ],
  [
    '720-a-released-key-is-refused',
    prize('recorded-key-released'),
    { releases: [releaseRow(1, 'recorded-key-released', 1)] },
  ],
  [
    '721-a-key-spent-on-another-grant-is-a-conflict',
    prize('recorded-key-granted'),
    {
      conversions: [
        grantedRow(
          1,
          'recorded-key-granted',
          1,
          REWARD.reward_type,
          125.5,
          'THB',
        ),
      ],
    },
  ],
  [
    '722-a-provisional-quest-with-its-orders-confirmed-is-paid',
    prize('k-722', { quest_id: qid(14) }),
  ],
  [
    '723-a-provisional-quest-with-orders-not-confirmed-is-a-conflict',
    prize('k-723', { quest_id: qid(14) }),
    {
      confirmation: {
        confirmed: false,
        reason: 'orders_not_confirmed',
        unconfirmedOrders: 1,
      },
    },
  ],
  [
    '724-a-provisional-board-not-frozen-is-a-conflict',
    prize('k-724', { quest_id: qid(14) }),
    {
      quests: [LEGACY, ...QUESTS.slice(0, -1), provisionalQuest('live')],
      confirmation: { confirmed: false, reason: 'board_not_frozen' },
    },
  ],
  [
    '725-a-provisional-holder-changed-is-a-conflict',
    prize('k-725', { quest_id: qid(14) }),
    { confirmation: { confirmed: false, reason: 'holder_changed' } },
  ],
  [
    '726-a-provisional-check-unavailable-is-a-conflict',
    prize('k-726', { quest_id: qid(14) }),
    { noConfirmationService: true },
  ],
  [
    '727-a-provisional-board-not-served-is-a-conflict',
    prize('k-727', { quest_id: qid(14) }),
    {
      quests: [LEGACY, ...QUESTS.slice(0, -1), provisionalQuest('shadow')],
      confirmation: { confirmed: false, reason: 'projection_not_served' },
    },
  ],
  [
    '728-the-idempotency-index-not-attested-is-unavailable',
    prize('k-728'),
    { env: { REWARD_CONVERSION_IDEMPOTENCY_INDEX_READY: undefined } },
  ],
  [
    '729-a-country-admin-is-refused-before-any-read',
    prize('k-729'),
    { as: COUNTRY('TH') },
  ],
  ['730-no-idempotency-key-is-refused', prize(null)],
  [
    '731-an-expected-admin-that-is-not-the-caller-is-a-conflict',
    prize('k-731', {}, 'another-admin'),
  ],
  ['732-rank-zero-is-refused', prize('k-732', { rank: 0 })],
  ['733-no-reason-is-refused', prize('k-733', { reason: '   ' })],
  [
    '734-a-rival-prize-alike-landing-first-is-the-answer',
    prize('k-734'),
    {
      pgHook: {
        type: 'rivalConversion',
        match: 'UPDATE',
        match2: 'withdraw_lock_seq',
        row: rankPrize(34, 1, 1, 500),
      },
    },
  ],
  [
    '735-a-rival-prize-of-another-amount-landing-first-is-a-conflict',
    prize('k-735'),
    {
      pgHook: {
        type: 'rivalConversion',
        match: 'UPDATE',
        match2: 'withdraw_lock_seq',
        row: rankPrize(35, 1, 1, 450),
      },
    },
  ],
  [
    '736-the-member-lock-failing-rolls-back-and-is-a-server-error',
    prize('k-736'),
    {
      pgHook: {
        type: 'failQuery',
        match: 'UPDATE',
        match2: 'withdraw_lock_seq',
      },
    },
  ],
  [
    '737-a-provisional-order-check-failing-is-a-server-error',
    prize('k-737', { quest_id: qid(14) }),
    { confirmation: { rejects: 'Synthetic order-state read failure' } },
  ],
];

const STEPS: Step[] = [
  ...LEGACY_STEPS,
  ...LIST_STEPS,
  ...GIVE_STEPS,
  ...PRIZE_STEPS,
];

describePgOfferRecorded(
  'withdraw reward routes and the quest prize task against real PostgreSQL 19 (#6424)',
  () => {
    jest.setTimeout(120_000);
    const caller: Row = {};
    const schema = 'public';
    let pool: Pool;
    let app: INestApplication;
    let closeAll: (() => Promise<void>) | undefined;

    const replayHttp = pgOfferRecordedHttp(
      () => app.getHttpServer(),
      recordedSuiteDir(SUITE),
      {
        effects: {
          board: BOARD_CALLS.source,
          outside: OUTSIDE.source,
        },
      },
    );

    const ENV = {
      FIREBASE_API_KEY: CRON_SECRET,
      REWARD_CONVERSION_IDEMPOTENCY_INDEX_READY: 'true',
      REWARD_GRANT_WALLET_ADJUSTMENT_ENABLED: undefined,
      PAYOUT_RECORD_DUAL_WRITE_ENABLED: undefined,
      WITHDRAW_APPROVAL_ACCOUNTANT_ONLY: undefined,
      CRON_ENABLED: undefined,
      REVENUECAT_ENTITLEMENTS_ENABLED: undefined,
      REVENUECAT_ENTITLEMENT_ID: undefined,
      REVENUECAT_GOGOPASS_TIER_ID: TIER.toHexString(),
      REVENUECAT_GOGOPASS_PRODUCT_IDS: PRODUCT,
      REVENUECAT_ACCEPTED_ENVIRONMENT: 'production',
      REVENUECAT_GOGOPASS_PILOT_USER_IDS: undefined,
      REVENUECAT_GOGOPASS_PURCHASE_OPENS_AT: undefined,
    };

    const replayed = new Set<string>();
    const rawClientQueries = new WeakMap<
      object,
      (...args: unknown[]) => Promise<unknown>
    >();
    let origPoolQuery: (...args: unknown[]) => Promise<unknown>;
    let origPoolConnect: () => Promise<object>;
    let activeQueryHandler:
      | ((
          execOrig: (...args: unknown[]) => Promise<unknown>,
          sql: string,
          args: unknown[],
        ) => Promise<unknown>)
      | null = null;

    beforeAll(async () => {
      const booted = await bootPgOfferApp({
        modules: [AdminGuardAccountsModule, WithdrawRewardsRecordedPgModule],
        guards: [
          FirebaseAuthGuard,
          TermsAcceptanceGuard,
          PlayIntegrityGuard,
          RateLimitGuard,
          AuthAdminGuard,
          RolesGuard,
        ],
        user: caller,
        env: ENV,
        schema,
      });
      app = booted.app;
      pool = booted.pool;
      closeAll = booted.close;

      origPoolQuery = pool.query.bind(pool) as (
        ...args: unknown[]
      ) => Promise<unknown>;
      origPoolConnect = pool.connect.bind(pool) as () => Promise<object>;
      const sqlOf = (args: unknown[]) => {
        const first = args[0] as { text?: unknown } | string | undefined;
        return typeof first === 'string'
          ? first
          : typeof first?.text === 'string'
            ? first.text
            : '';
      };
      (
        pool as unknown as { query: (...args: unknown[]) => Promise<unknown> }
      ).query = (...args: unknown[]) =>
        activeQueryHandler
          ? activeQueryHandler(origPoolQuery, sqlOf(args), args)
          : origPoolQuery(...args);
      (pool as unknown as { connect: () => Promise<unknown> }).connect =
        async () => {
          const client = await origPoolConnect();
          if (!rawClientQueries.has(client)) {
            const raw = (
              client as { query: (...a: unknown[]) => Promise<unknown> }
            ).query.bind(client);
            rawClientQueries.set(client, raw);
            (client as { query: (...a: unknown[]) => Promise<unknown> }).query =
              (...args: unknown[]) =>
                activeQueryHandler
                  ? activeQueryHandler(raw, sqlOf(args), args)
                  : raw(...args);
          }
          return client;
        };

      await app.get(CountriesService).seedCompiledCountries();
    });

    afterAll(async () => {
      jest.useRealTimers();
      await closeAll?.();
      assertAllRecordedStepsReplayed(SUITE, replayed, NOT_POSTGRES);
    });

    afterEach(() => {
      activeQueryHandler = null;
      jest.restoreAllMocks();
      jest.useRealTimers();
    });

    it('throws explicit ServiceUnavailableException on unprovisioned reward_lists write', async () => {
      await asCaller(caller, structuredClone(ADMIN), async () => {
        const res = await rewardListRequest(app, {
          list: [{ rank: 1, reward: 1000, currency: 'THB' }],
        });
        expect(res.status).toBe(503);
        expect(res.body).toMatchObject({
          message: 'reward_lists table is not provisioned in PostgreSQL.',
        });
      });
    });

    it.each(STEPS)('%s', async (name, req, opts = {}) => {
      freezeStepClock(name, STEP_CLOCK);

      await replacePgUsers(pool, schema, USERS);
      await replacePgConversions(pool, schema, opts.conversions ?? []);
      await replacePgQuests(pool, schema, opts.quests ?? [LEGACY, ...QUESTS]);
      await replacePgWalletAdjustments(pool, schema, opts.adjustments ?? []);
      await replacePgRewardKeyRefusals(pool, schema, opts.refusals ?? []);
      await replacePgRewardKeyReleases(pool, schema, opts.releases ?? []);
      await replacePgLegacyRewardManifests(
        pool,
        schema,
        opts.manifests ?? [LEGACY_MANIFEST],
      );
      await pool.query(
        `TRUNCATE TABLE "${schema}".admin_activity_events, "${schema}".payout_records CASCADE`,
      );
      pinObjectIds();

      board.set(opts.board ?? BOARD);
      confirmation.set(opts.confirmation ?? { confirmed: true });
      const as: Row = { ...structuredClone(ADMIN), ...(opts.as ?? {}) };
      const withdrawService = app.get(WithdrawService) as unknown as {
        prizeConfirmation?: unknown;
      };
      const confirmationService = withdrawService.prizeConfirmation;
      if (opts.noConfirmationService) {
        withdrawService.prizeConfirmation = undefined;
      }

      const hook = opts.pgHook;
      if (hook?.type === 'failQuery') {
        let hits = 0;
        const targetNth = hook.nth ?? 1;
        activeQueryHandler = async (execOrig, sql, args) => {
          if (
            sql.includes(hook.match) &&
            (!hook.match2 || sql.includes(hook.match2))
          ) {
            hits += 1;
            if (hits === targetNth) {
              throw Object.assign(new Error('synthetic pg query failure'), {
                code: 'XX000',
              });
            }
          }
          return execOrig(...args);
        };
      } else if (hook?.type === 'rivalConversion') {
        let fired = false;
        activeQueryHandler = async (execOrig, sql, args) => {
          if (
            !fired &&
            sql.includes(hook.match) &&
            (!hook.match2 || sql.includes(hook.match2))
          ) {
            fired = true;
            activeQueryHandler = null;
            await insertPgConversion(pool, schema, hook.row);
          }
          return execOrig(...args);
        };
      } else if (hook?.type === 'manifestQuarantined') {
        let fired = false;
        activeQueryHandler = async (execOrig, sql, args) => {
          if (
            !fired &&
            sql.includes('INSERT INTO') &&
            sql.includes('conversions')
          ) {
            fired = true;
            activeQueryHandler = null;
            await origPoolQuery(
              `UPDATE "${schema}".legacy_reward_manifests SET status = 'quarantined' WHERE id = $1`,
              [String(LEGACY_MANIFEST._id)],
            );
          }
          return execOrig(...args);
        };
      }

      try {
        await withEnv(opts.env ?? {}, () =>
          asCaller(caller, as, async () => {
            await replayHttp(name, req);
            replayed.add(name);
          }),
        );
      } finally {
        activeQueryHandler = null;
        withdrawService.prizeConfirmation = confirmationService;
      }
    });
  },
);

async function rewardListRequest(
  app: INestApplication,
  body: unknown,
): Promise<{ status: number; body: unknown }> {
  const { default: request } = await import('supertest');
  const res = await request(app.getHttpServer())
    .post('/withdraw/create-reward-list')
    .send(body as Record<string, unknown>);
  return { status: res.status, body: res.body };
}
