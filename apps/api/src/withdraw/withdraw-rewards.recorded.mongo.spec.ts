import { createHash } from 'node:crypto';

import { Module } from '@nestjs/common';
import { MongooseModule, getModelToken } from '@nestjs/mongoose';
import mongoose, { type Connection } from 'mongoose';

import { ADMIN_ACTIVITY_PORT_PROVIDER } from 'src/admin/activity/admin-activity.mongo.adapter';
import { AdminActivityService } from 'src/admin/activity/admin-activity.service';
import {
  AdminActivityEvent,
  AdminActivityEventSchema,
} from 'src/admin/activity/schemas/admin-activity-event.schema';
import {
  pinObjectIds,
  rowChanges,
} from 'src/admin/brand-grouping/testing/recorded-effects';
import {
  asCaller,
  atTheSeam,
  failCalls,
  rejectCalls,
  setStepClock,
} from 'src/admin/brand-grouping/testing/recording-kit';
import {
  rejectAtExec,
  withEnv,
} from 'src/admin/gogopass/testing/recorded-reads';
import { AuthAdminGuard } from 'src/admin/jwt-auth-admin.guard';
import {
  Membership,
  MembershipSchema,
} from 'src/admin/membership/schemas/membership.schema';
import {
  STEP_CLOCK,
  fixedId,
  newRowsVia,
  replaceRows,
  warmPool,
  wireCommands,
  type Row,
} from 'src/admin/money-operations/testing/recording-effects';
import {
  RewardKeyRefusal,
  RewardKeyRefusalSchema,
  RewardKeyRelease,
  RewardKeyReleaseSchema,
  ensureRewardKeyIndexes,
} from 'src/admin/rewards/schemas/reward-key.schema';
import { RolesGuard } from 'src/admin/roles.guard';
import { AdminScopeModule } from 'src/admin/scope/admin-scope.module';
import { AdminGuardAccountsModule } from 'src/admin/user-admin/admin-guard-accounts.module';
import {
  WalletAdjustment,
  WalletAdjustmentSchema,
} from 'src/admin/wallets/schemas/wallet-adjustment.schema';
import { AffiliateProviderRegistry } from 'src/affiliate/affiliate-provider.registry';
import { AnalyticsService } from 'src/analytics/analytics.service';
import { FirebaseAuthGuard } from 'src/auth/firebase-auth.guard';
import { RateLimitGuard } from 'src/auth/rate-limit.guard';
import { ReauthProofService } from 'src/auth/reauth-proof.service';
import { CountriesModule } from 'src/countries/countries.module';
import { CountriesService } from 'src/countries/countries.service';
import { RevenueCatConfigurationModule } from 'src/customer-billing/revenuecat-configuration.module';
import { InvolveService } from 'src/involve/involve.service';
import { TermsAcceptanceGuard } from 'src/legal-documents/terms-acceptance.guard';
import { MarketAvailabilityModule } from 'src/market-availability/market-availability.module';
import { NotificationService } from 'src/notification/notification.service';
import { Offer } from 'src/offer/schemas/offer.schema';
import { everyLogEffect } from 'src/offer/testing/every-log-effect';
import { OfferPendingReviewAlertService } from 'src/ops-alert/offer-pending-review-alert.service';
import { OpsAlertService } from 'src/ops-alert/ops-alert.service';
import { PlayIntegrityGuard } from 'src/play-integrity/play-integrity.guard';
import { PointService } from 'src/point/point.service';
import { Quest, QuestSchema } from 'src/point/schemas/quest.schema';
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
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import {
  callLog,
  useRecordedApp,
  type EffectSource,
  type RecordedRequest,
} from 'src/test-support/recorded-response';
import { User, UserSchema } from 'src/user/schemas/user.schema';
import { UserMyCashback } from 'src/user/schemas/user-my-cashback.schema';

import { AdminMemberErasureService } from './admin-member-erasure.service';
import { JobService } from './cronjob/job.service';
import { Conversion, ConversionSchema } from './schemas/conversion.schema';
import { FeeRate } from './schemas/feeRate.schema';
import { GoGoPassBenefitRedemption } from './schemas/gogopass-benefit-redemption.schema';
import { RewardList, RewardListSchema } from './schemas/rewardList.schema';
import { Withdraw } from './schemas/withdraw.schema';
import { WithdrawFeeCoupon } from './schemas/withdraw-fee-coupon.schema';
import { WithdrawFeeCouponRedemption } from './schemas/withdraw-fee-coupon-redemption.schema';
import { WithdrawMethod } from './schemas/withdrawMethod.schema';
import { UserContactOtpService } from './user-contact-otp.service';
import { WithdrawController } from './withdraw.controller';
import { WITHDRAW_READ_PORT_PROVIDER } from './withdraw-read.mongo.adapter';
import { WITHDRAW_STORE_PORT_PROVIDER } from './withdraw-store.mongo.adapter';
import { WithdrawService } from './withdraw.service';

/**
 * #6405 Part 23d: what the reward routes of `WithdrawController` and the
 * quest prize route of `TasksController` answer, which driver commands they
 * send, which rows they change, which audit rows they write and what they
 * tell the services outside the move, recorded on today's code before
 * `WithdrawService` moves behind the data-access layer.
 *
 * Routes:
 * - `PATCH /withdraw/admin/add-reward-conversion` and
 *   `GET /tasks/update-conversions-reward/:id` ->
 *   `adminAddRewardConversionForQuest` (the legacy quest rank payout from
 *   its frozen recipient manifest, with the raw `legacyrewardmanifests`
 *   read and its completion fence);
 * - `POST /withdraw/create-reward-list` -> `createRewardList`;
 * - `POST /withdraw/create-conversion-reward` -> `createConversionReward`
 *   (Create Reward's single give: the conversion path, and the reward record
 *   path behind `REWARD_GRANT_WALLET_ADJUSTMENT_ENABLED=1`);
 * - `POST /withdraw/distribute-quest-rank` -> `distributeQuestRank` (a quest
 *   rank prize paid by hand, which then calls `createConversionReward`).
 *
 * Parts 23a and 23b recorded the manual payout, the settlement routes, the
 * signature and the on-chain create. Part 23c records the bank transfer and
 * the payout-detail correction. The erased-member refusal
 * (`AdminMemberErasureService`) waits on the anonymization rules.
 *
 * `WithdrawRewardsRecordedModule` wires the real controllers and the real
 * `WithdrawService` with the models these routes read or write (`User`,
 * `Conversion`, `Quest`, `RewardList`, `WalletAdjustment`,
 * `RewardKeyRefusal`, `RewardKeyRelease`, `AdminActivityEvent`, and
 * `Membership` for the boot), the real `AdminActivityService` and its port,
 * and the real `AdminScopeModule`, `CountriesModule`,
 * `MarketAvailabilityModule` and `RevenueCatConfigurationModule`. Every guard
 * is replaced; the caller is set per step.
 *
 * STAND-INS:
 * - `PointService.getQuestAdminLeaderboard` (the quest board, #6403's
 *   subject): each step answers its own board (`board`); `board` keeps each
 *   call with the quest id and the caller's scope.
 * - `QuestPrizeConfirmationService.check` (the provisional-score order
 *   check): each step answers its own outcome (`confirmation`), typed from
 *   the real return type, or rejects as a failed order-state read does; the
 *   stand-in refuses an outcome the step's seeded quest could not produce
 *   (`confirmationProblem`); `board` keeps each call. A step with
 *   `noConfirmationService` takes the service away for that step (the caller's
 *   own `check_unavailable`), and puts it back after.
 * - `NotificationService.dispatch`, `OpsAlertService.dispatch` and
 *   `AnalyticsService.capture` keep their calls in `outside`.
 * - Everything these routes never reach (the other models of the service,
 *   `InvolveService`, `UserContactOtpService`, `AdminMemberErasureService`,
 *   `ReauthProofService` and the other services of `TasksController`): an
 *   empty object, so a call would fail the step loudly.
 *
 * KEPT, per step: the request, the status, the headers and the body (byte for
 * byte); every driver command on the ten collections, whole, with every
 * commit and abort; every row change of the eight seeded collections (read
 * through a second connection); the new `admin_activity_events` rows; every
 * log line; and the stand-ins' calls.
 *
 * MONEY. Amounts are binary floats on today's code. The D11 steps record the
 * cap edge in minor units: 10,000.00 THB and 300.00 USD are given, and
 * 10,000.001 THB and 300.000001 USD (rounded up to the next minor unit) are
 * refused.
 *
 * TIME. The legacy payout writes the quest's dates as local calendar days
 * (`toLocaleDateString`), so every quest start and end date here is 12:00
 * UTC, the same calendar day from UTC-11 to UTC+11 (Los Angeles, UTC and
 * Bangkok included), and the recordings replay in each.
 */

/** The raw collection the legacy payout reads its manifest from. */
const MANIFESTS = 'legacyrewardmanifests';
/** The payout records the dual write reads in its dry run. */
const PAYOUT_RECORDS = 'payout_records';

/** 6405, group 0x6a and up, then a counter: the same id on every run. */
const memberId = (n: number) => fixedId(0x6a, n);
const hex = (n: number) => memberId(n).toHexString();
const questId = (n: number) => fixedId(0x6b, n);
const qid = (n: number) => questId(n).toHexString();
const conversionId = (n: number) => fixedId(0x6c, n);
const at = (iso: string) => new Date(iso);

/**
 * The row without its `undefined` keys: the driver would store each as
 * `null`, and a step named for an absent field must not read a null one.
 */
const absentKeysOut = (row: Row): Row =>
  Object.fromEntries(
    Object.entries(row).filter(([, value]) => value !== undefined),
  );

// ── The stand-ins ────────────────────────────────────────────────────────

type BoardRow = {
  rank: number;
  user_id: string;
  reward: number;
  currency?: string;
};
type Board = { data_source?: string; data: BoardRow[] };
/**
 * What the stand-in answers: the type the real service returns, or a failed
 * read. The real `check` never answers `check_unavailable` itself (its caller
 * does, when the service is absent), and a failing order-state read rejects.
 */
type Confirmation = QuestPrizeConfirmation | { rejects: string };

/**
 * The quest states the real `check` can reach each answer from, in its own
 * order: `shouldServeProjection` first (a `shadow` quest is not served), then
 * the frozen guard, then the reads that follow it. A script that no quest of
 * its step could produce is refused, so the stand-in cannot pin an answer the
 * real service would not give for the seeded quest.
 */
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
      // Only the caller answers this, when the service is absent
      // (`noConfirmationService`); the real `check` never does.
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

// ── The module ───────────────────────────────────────────────────────────

const unused = {};
const unusedModels = [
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
  // The other services of TasksController.
  TasksService,
  AffiliateProviderRegistry,
  JobService,
  OfferPendingReviewAlertService,
].map((token) => ({ provide: token, useValue: unused }));

@Module({
  imports: [
    MongooseModule.forFeature([
      { name: User.name, schema: UserSchema },
      { name: Conversion.name, schema: ConversionSchema },
      { name: Quest.name, schema: QuestSchema },
      { name: RewardList.name, schema: RewardListSchema },
      { name: WalletAdjustment.name, schema: WalletAdjustmentSchema },
      { name: RewardKeyRefusal.name, schema: RewardKeyRefusalSchema },
      { name: RewardKeyRelease.name, schema: RewardKeyReleaseSchema },
      { name: Membership.name, schema: MembershipSchema },
      { name: AdminActivityEvent.name, schema: AdminActivityEventSchema },
    ]),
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
    // #7389: AdminActivityService writes through this port.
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
class WithdrawRewardsRecordedModule {}

const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

/** The GoGoPass tier and product the RevenueCat options are booted with. */
const TIER = fixedId(0xff, 1);
const PRODUCT = 'synthetic.gogopass.monthly';

/** The secret the cron route compares its path segment with (synthetic). */
const CRON_SECRET = 'synthetic-recorded-cron-secret';

// ── Seeds ────────────────────────────────────────────────────────────────

const STAMP = at('2099-01-01T05:00:00.000Z');
const ROW_STAMP = at('2099-11-10T05:00:00.000Z');

/** The admin every step comes from; member 6 shares the address. */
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
  // 6: shares the recording admin's address.
  member(6, { email: 'Recorder@Example.invalid' }),
  // 7, 8 and 9: the legacy quest's winners (9 is excluded from the payout).
  member(7),
  member(8),
  member(9),
];

/** A quest that closed on 31/10/2099, every date at 05:00 UTC. */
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

/** The legacy quest `n`, reconciled at version 1 with its own checksum. */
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
  quest: number,
  owner: number,
  rank: number,
  amount: number,
  extra: Partial<Recipient> = {},
): Recipient => ({
  user_id: hex(owner),
  payout_key: legacyRankPayoutKey(qid(quest), hex(owner), rank),
  amount,
  rank,
  currency: 'THB',
  ...extra,
});

/** Quest `n`'s two winners and its excluded third. */
const WINNERS = (n: number): Recipient[] => [
  winner(n, 7, 1, 500),
  winner(n, 8, 2, 250),
  winner(n, 9, 3, 100, {
    excluded: true,
    exclusion_reason: 'Synthetic exclusion: a test account',
  }),
];

/** The rank manifest of quest row `questRow`, ready to pay. */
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
/** What `legacyQuestPayoutConfigChecksum` makes of quest 1 as seeded. */
const LEGACY_CHECKSUM =
  '0cab9651f479c74a68c270aa9e5e2a9c2bd4f707d24ede3489e703b6a6e726cd';
const LEGACY_MANIFEST = manifest(LEGACY, WINNERS(1));

/** A legacy prize conversion already written for quest 1's `r`. */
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
    user_id: new mongoose.Types.ObjectId(r.user_id),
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

/** What the service binds a reward key to (its effect hash, version 2). */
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

/** The provider id the service makes from a reward key. */
const providerIdOf = (key: string) =>
  `admin-reward:${createHash('sha256').update(key).digest('hex')}`;

/** A Create Reward conversion already granted to `user` under `key`. */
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

/** The Create Reward body most steps send: 125.5 THB to member 1. */
const REWARD = {
  reward_type: 'Synthetic giveaway',
  reward_amount: 125.5,
  reward_currency: 'THB',
  user: hex(1),
};

/** The quest the hand-paid rank prizes come from (closed 31/10, settled). */
const PRIZE_QUEST = 10;
const PRIZE_KEY = (rank: number, owner: number) =>
  legacyRankPayoutKey(qid(PRIZE_QUEST), hex(owner), rank);

/** A rank prize of quest 10 already paid to `owner` for `rank`. */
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

/** Quest 14, scored provisionally; `state` is where its board stands. */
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

/**
 * Quest 10's prizes. The real board takes each row's prize from them: a rank
 * with no entry pays 0 THB and the route refuses it as unfunded, so rank 7 is
 * left out on purpose.
 */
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
  // 11: still running at the step clock.
  quest(11, { status: 'open', end_date: at('2099-11-30T12:00:00.000Z') }),
  // 12: ended two days before the clock; the late approvals still settle.
  quest(12, {
    end_date: at('2099-11-13T12:00:00.000Z'),
    reward_distribution_delay_days: 7,
  }),
  // 13: ended, but its stored payout date is after the clock.
  quest(13, {
    reward_distribution_scheduled_at: at('2099-11-20T05:00:00.000Z'),
  }),
  // 14: scored provisionally, so a prize waits for its orders.
  provisionalQuest('frozen'),
];

/** Quest 10's board: rank 1 to member 1, 2 to member 2 and so on. */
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

/** A wallet adjustment that spent `key` on member 1 (the record path). */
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

/** The reward list stored before step 501 replaces it. */
const OLD_LIST: Row = {
  _id: fixedId(0x71, 1),
  name: 'quest',
  data: [{ rank: 1, reward: 300, currency: 'THB' }],
  createdAt: ROW_STAMP,
  updatedAt: ROW_STAMP,
  __v: 0,
};

// ── Steps ────────────────────────────────────────────────────────────────

type Fail = {
  model: string;
  method: string;
  nth?: number;
  how?: 'exec' | 'call' | 'reject';
};
type Handles = { side: () => Connection; connection: () => Connection };
type Around = (go: () => Promise<void>) => Promise<void>;
type Seeds = {
  conversions?: Row[];
  quests?: Row[];
  manifests?: Row[];
  lists?: Row[];
  adjustments?: Row[];
  refusals?: Row[];
  releases?: Row[];
};
type Opts = Seeds & {
  /** Fields the step's caller has instead of the head-office admin's. */
  as?: Row;
  env?: Record<string, string | undefined>;
  board?: Board;
  confirmation?: Confirmation;
  /**
   * The service has no `QuestPrizeConfirmationService` for this step (the
   * optional constructor argument is absent), the only case where the caller
   * itself answers `check_unavailable`. Put back after the step.
   */
  noConfirmationService?: boolean;
  fail?: Fail;
  around?: (handles: Handles) => Around;
};
type Step = [name: string, req: RecordedRequest, opts?: Opts];

const fails = (
  model: string,
  method: string,
  nth = 1,
  how: Fail['how'] = 'exec',
): Opts => ({ fail: { model, method, nth, how } });

/** A rival row lands right before the first call of `model.method`. */
const rivalAt =
  (model: string, method: string, row: Row) =>
  ({ side, connection }: Handles): Around =>
  (go) =>
    atTheSeam(
      connection().model(model),
      method,
      () =>
        side()
          .collection(
            connection().model(Conversion.name).collection.collectionName,
          )
          .insertOne({ ...row }),
      go,
    );

/** Quest 1's manifest is quarantined right before the first prize write. */
const manifestQuarantinedMidRun =
  ({ side, connection }: Handles): Around =>
  (go) =>
    atTheSeam(
      connection().model(Conversion.name),
      'updateOne',
      () =>
        side()
          .collection(MANIFESTS)
          .updateOne(
            { _id: LEGACY_MANIFEST._id },
            { $set: { status: 'quarantined' } },
          ),
      go,
    );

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

/** The two headers a money grant carries; `null` leaves one out. */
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

/** Quest 10's rank 1 prize to member 1, as an admin reviewed it. */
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
    fails(Conversion.name, 'updateOne', 1, 'reject'),
  ],
  [
    '419-a-country-admin-is-refused-before-any-read',
    PAY_LEGACY,
    { as: COUNTRY('TH') },
  ],
  [
    '420-a-manifest-quarantined-mid-run-loses-the-completion-fence',
    PAY_LEGACY,
    { around: manifestQuarantinedMidRun },
  ],
];

const LIST_STEPS: Step[] = [
  [
    '500-the-first-reward-list-is-stored',
    rewardList({
      list: [
        { rank: 1, reward: 1000, currency: 'THB' },
        { rank: 2, reward: 500.5, currency: 'THB' },
      ],
    }),
  ],
  [
    '501-a-new-list-replaces-the-stored-one',
    rewardList({ list: [{ rank: 1, reward: 1200, currency: 'USD' }] }),
    { lists: [OLD_LIST] },
  ],
  ['502-an-empty-list-is-stored', rewardList({ list: [] })],
  [
    '503-a-prize-with-no-currency-is-refused',
    rewardList({ list: [{ rank: 1, reward: 1000 }] }),
    { lists: [OLD_LIST] },
  ],
  ['504-a-list-that-is-not-a-list-is-refused', rewardList({ list: 'rank 1' })],
  [
    '505-a-country-admin-is-refused-before-any-read',
    rewardList({ list: [{ rank: 1, reward: 1000, currency: 'THB' }] }),
    { as: COUNTRY('TH'), lists: [OLD_LIST] },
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
      around: rivalAt(
        User.name,
        'findById',
        grantedRow(28, 'k-628', 1, REWARD.reward_type, 125.5, 'THB'),
      ),
    },
  ],
  [
    '629-a-rival-grant-landing-between-the-read-and-the-write-is-the-answer',
    give('k-629'),
    {
      around: rivalAt(
        Conversion.name,
        'create',
        grantedRow(29, 'k-629', 1, REWARD.reward_type, 125.5, 'THB'),
      ),
    },
  ],
  [
    '630-the-member-lock-failing-rolls-back-and-is-a-server-error',
    give('k-630'),
    fails(User.name, 'findOneAndUpdate'),
  ],
  [
    '631-the-conversion-write-failing-rolls-back-and-is-a-server-error',
    give('k-631'),
    fails(Conversion.name, 'create', 1, 'reject'),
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
  // A spent key is read before the member lock, so a replay answers with the
  // original conversion for a member who is merged, closed or frozen since
  // (steps 614 to 616 refuse a FRESH key for the same members).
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
    { conversions: [rankPrize(1, 1, 1, 500)] },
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
      // Served (`live`) and not frozen: the only quest the real check
      // answers `board_not_frozen` for.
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
    // The caller answers `check_unavailable` only when it has no
    // confirmation service (`withdraw.service.ts`, the `: { confirmed:
    // false, reason: 'check_unavailable' }` branch), so the step takes the
    // service away, not the stand-in's answer.
    { noConfirmationService: true },
  ],
  [
    '727-a-provisional-board-not-served-is-a-conflict',
    prize('k-727', { quest_id: qid(14) }),
    {
      // A `shadow` board is not served: the real check's first guard.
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
      around: rivalAt(User.name, 'findById', rankPrize(34, 1, 1, 500)),
    },
  ],
  [
    '735-a-rival-prize-of-another-amount-landing-first-is-a-conflict',
    prize('k-735'),
    {
      around: rivalAt(User.name, 'findById', rankPrize(35, 1, 1, 450)),
    },
  ],
  [
    '736-the-member-lock-failing-rolls-back-and-is-a-server-error',
    prize('k-736'),
    fails(User.name, 'findOneAndUpdate'),
  ],
  [
    // The real check never answers `check_unavailable`: a failing order-state
    // read rejects, and nothing in `distributeQuestRank` catches it.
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

/** What a recording keeps for an `_id` the database server picked. */
const SERVER_MADE_ID = '(an _id the server picked for an upsert)';

/**
 * Copied from Part 14's recorded spec: `source` (the row changes), with the
 * `_id` of each inserted row that is neither a seeded id (`6405...`) nor one
 * this process minted under `pinObjectIds` (bytes 5 to 9 are `0305060402`)
 * replaced by `SERVER_MADE_ID`. Only an upsert inserts such a row (the
 * refusal store and the legacy prize write `$setOnInsert` with no `_id`), so
 * the server picks one, different on every run. An insert that names its own
 * `_id` keeps it, so a move that swaps an upsert for a create still changes
 * the recording.
 */
function serverIdsMasked(source: EffectSource): EffectSource {
  const minted = (hex: string) =>
    hex.startsWith('6405') || hex.slice(8, 18) === '0305060402';
  return {
    begin: () => source.begin(),
    async end() {
      const out = (await source.end()) as Record<
        string,
        Array<{ op: string; row: Row }>
      >;
      for (const changes of Object.values(out)) {
        for (const change of changes) {
          const id = change.row._id as { $oid?: unknown } | undefined;
          const hex = typeof id?.$oid === 'string' ? id.$oid : String(id);
          if (change.op === 'inserted' && !minted(hex)) {
            change.row._id = SERVER_MADE_ID;
          }
        }
      }
      return out;
    },
  };
}

const SEEDED = [
  User.name,
  Conversion.name,
  Quest.name,
  RewardList.name,
  WalletAdjustment.name,
  RewardKeyRefusal.name,
  RewardKeyRelease.name,
];

describeLocalMongo(
  'withdraw reward routes and the quest prize task, recorded responses (#6405 Part 23d)',
  () => {
    jest.setTimeout(120_000);
    const caller: Row = {};
    let side: Connection | undefined;
    const sideConnection = () => side!;
    const collectionOf = (model: string) =>
      connection().model(model).collection.collectionName;
    const seeded = () => [...SEEDED.map(collectionOf), MANIFESTS];
    const activity = () => collectionOf(AdminActivityEvent.name);
    const commands = wireCommands(
      () => connection(),
      () => [...seeded(), PAYOUT_RECORDS, activity()],
    );

    const { replay, connection, nestApp } = useRecordedApp(
      'withdraw-rewards',
      baseMongoUri!,
      {
        modules: [AdminGuardAccountsModule, WithdrawRewardsRecordedModule],
        guards: [
          FirebaseAuthGuard,
          TermsAcceptanceGuard,
          PlayIntegrityGuard,
          RateLimitGuard,
          AuthAdminGuard,
          RolesGuard,
        ],
        user: caller,
        mongo: { monitorCommands: true },
        bootstrapWork: [[CountriesService.prototype, 'seedCompiledCountries']],
        env: {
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
        },
        newRowsIn: [],
        effects: {
          commands,
          rows: serverIdsMasked(rowChanges(sideConnection, seeded)),
          admin_activity_events: newRowsVia(sideConnection, activity),
          logs: everyLogEffect(),
          board: BOARD_CALLS.source,
          outside: OUTSIDE.source,
        },
      },
    );

    beforeAll(async () => {
      side = await mongoose
        .createConnection(
          localMongoDatabaseUri(baseMongoUri!, connection().db!.databaseName),
          {
            autoIndex: false,
            autoCreate: false,
            serverSelectionTimeoutMS: 10_000,
          },
        )
        .asPromise();
      // Every index exists before a seed, so a row the real collections could
      // not hold is refused here, the unique reward key, quest payout key and
      // provider identity indexes take part in every step, and no collection
      // is first made inside a transaction.
      for (const model of [
        ...SEEDED,
        Membership.name,
        AdminActivityEvent.name,
      ]) {
        await connection().model(model).createIndexes();
      }
      await connection().createCollection(MANIFESTS);
      // The reward key store builds its indexes once per process, on first
      // use; built here, so no step records it.
      await ensureRewardKeyIndexes(connection().model(RewardKeyRefusal.name));
      await ensureRewardKeyIndexes(connection().model(RewardKeyRelease.name));
      await warmPool(connection());
    });

    afterAll(async () => {
      await side?.close();
    });

    it('uses each step number once', () => {
      const numbers = STEPS.map(([name]) => /^\d+/.exec(name)?.[0]);
      expect(numbers.every(Boolean)).toBe(true);
      expect(new Set(numbers).size).toBe(numbers.length);
    });

    it('seeds the legacy quest with the checksum the service computes', () => {
      // A literal, not the seed compared with itself: it moves only when the
      // helper's output for this quest moves. The seed's own value is the
      // helper's, so a helper that answered one string for every quest fails
      // the second line.
      expect(LEGACY.legacy_payout_config_checksum).toBe(LEGACY_CHECKSUM);
      expect(legacyQuestPayoutConfigChecksum(legacyQuest(2) as never)).not.toBe(
        LEGACY_CHECKSUM,
      );
    });

    it('scripts the quest 10 board only with prizes the seeded quest defines', () => {
      const seeded = QUESTS.find((row) => String(row._id) === qid(PRIZE_QUEST));
      const rewards = seeded!.rewards as Array<{
        rank: number;
        reward: number;
        currency: string;
      }>;
      // The producer's name for a board built from the quest's own window.
      expect(BOARD.data_source).toBe('quest_range');
      for (const row of BOARD.data) {
        const defined = rewards.find((prize) => prize.rank === row.rank);
        expect(defined ? defined.reward : 0).toBe(row.reward);
        if (defined) expect(defined.currency).toBe(row.currency);
      }
    });

    it.each(STEPS)('%s', async (name, req, opts = {}) => {
      setStepClock(name, STEP_CLOCK);
      const seeds: Array<[string, Row[]]> = [
        [collectionOf(User.name), USERS],
        [collectionOf(Conversion.name), opts.conversions ?? []],
        [collectionOf(Quest.name), opts.quests ?? [LEGACY, ...QUESTS]],
        [collectionOf(RewardList.name), opts.lists ?? []],
        [collectionOf(WalletAdjustment.name), opts.adjustments ?? []],
        [collectionOf(RewardKeyRefusal.name), opts.refusals ?? []],
        [collectionOf(RewardKeyRelease.name), opts.releases ?? []],
        [MANIFESTS, opts.manifests ?? [LEGACY_MANIFEST]],
      ];
      for (const [collection, rows] of seeds) {
        await replaceRows(side!, collection, rows);
      }
      await replaceRows(side!, activity(), []);
      pinObjectIds();
      board.set(opts.board ?? BOARD);
      confirmation.set(opts.confirmation ?? { confirmed: true });
      const as: Row = { ...structuredClone(ADMIN), ...(opts.as ?? {}) };
      const withdrawService = nestApp().get(WithdrawService) as unknown as {
        prizeConfirmation?: unknown;
      };
      const confirmationService = withdrawService.prizeConfirmation;
      if (opts.noConfirmationService)
        withdrawService.prizeConfirmation = undefined;
      const fail = opts.fail;
      const spy = fail
        ? fail.how === 'call'
          ? failCalls(connection().model(fail.model), fail.method, [
              fail.nth ?? 1,
            ])
          : fail.how === 'reject'
            ? rejectCalls(connection().model(fail.model), fail.method, [
                fail.nth ?? 1,
              ])
            : rejectAtExec(connection().model(fail.model), fail.method, [
                fail.nth ?? 1,
              ])
        : undefined;
      const around: Around = opts.around
        ? opts.around({ side: sideConnection, connection })
        : (go) => go();
      try {
        await withEnv(opts.env ?? {}, () =>
          asCaller(caller, as, () => around(() => replay(name, req))),
        );
      } finally {
        spy?.mockRestore();
        withdrawService.prizeConfirmation = confirmationService;
      }
    });
  },
);
