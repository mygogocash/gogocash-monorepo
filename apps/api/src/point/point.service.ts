import {
  BadRequestException,
  ConflictException,
  HttpException,
  Inject,
  Injectable,
  Logger,
  Optional,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { CreatePointDto } from './dto/create-point.dto';
import { UpdatePointDto } from './dto/update-point.dto';
import { Types } from 'mongoose';
import { sumNetLedgerPoints } from './net-ledger-points';
import { Point } from './schemas/point.schema';
import { convertToTHB } from 'src/utils/helper';
import { GroupedConversion } from './interface/point.interface';
import { withCustomerOfferName } from 'src/offer/customer-offer-names';
import { AnalyticsService } from 'src/analytics/analytics.service';
import {
  Quest,
  QuestReward,
  QuestRewardDistributionMode,
  QuestTask,
} from './schemas/quest.schema';
import {
  CloseQuestDto,
  CreateQuestDto,
  UpdateQuestCampaignDto,
  UpdateQuestRewardsDto,
  UpdateQuestTasksDto,
} from './dto/create-quest.dto';
import { PointLedgerReadPort } from './point-ledger-read.port';
import {
  PointStorePort,
  type MemberLockedCreditRefusals,
  type MemberMergeState,
} from './point-store.port';
import {
  mongoPointStoreAdapterFromLegacyArgs,
  mongoPointStoreAdapterFromLegacyFields,
} from './point-store.mongo.adapter';
import {
  summariseReferralFriends,
  type ReferralFriendSummary,
} from './referral-invite-summary';
import {
  referralBonusStateOf,
  referralBonusTakenBackOf,
} from './referral-bonus-state';
import { requireObjectId } from 'src/common/mongo-query';
import { deriveQuestStatus, withDerivedQuestStatus } from './quest-status';
import { formatBangkokQuestDate } from './quest-range-containment';
import { createHash } from 'node:crypto';
import {
  deterministicQuestId,
  questMediaPayloadHash,
  QuestMediaWriteService,
} from './quest-media-write.service';
import {
  QuestBannerFiles,
  validateQuestBannerFiles,
} from './quest-media.validation';
import { assertQuestMediaQaMutationEnabled } from './quest-media-qa.guard';
import {
  CanonicalQuestTask,
  canonicalizeStoredQuestTask,
  effectiveQuestRewardModel,
  hasQuestTaskConfigChange,
  hasQuestTaskEconomicChange,
  hasQuestTaskIdentityChange,
  newQuestTaskKey,
  revisedQuestTaskKey,
  QUEST_CONFIG_REVISION_CONFLICT,
  QUEST_TASK_CONFIG_FROZEN,
  QUEST_TASK_STATE_INSPECTOR,
  QUEST_TASK_STATE_INSPECTOR_UNAVAILABLE,
  QUEST_TIMEZONE,
  QuestEconomicCommitFence,
  QuestAudience,
  QuestRewardCaps,
  QuestTaskStateInspection,
  QuestTaskStateInspector,
} from './quest-task.contract';
import { normalizeHiddenBackupOfferIds } from './quest-hidden-backup-brands';
import {
  mergeMerchantPriceCatalogue,
  questPaysTaskBrandsOnly,
  rangeStartPaysTaskBrandsOnly,
} from '../quest-provisional-score/quest-merchant-bonus-overlay';
import { assertSamePointLedgerEffect } from './point-ledger-idempotency';
import {
  ADMIN_POINT_GRANT_CONVERSION_ID,
  ADMIN_POINT_RECIPIENT_MATCH_LIMIT,
  adminPointLedgerKey,
  adminPointRecipientLookup,
  normalizeAdminPointGrant,
  requireAdminPointRequestKey,
} from './admin-point-grant';
import {
  normalizeClaimEmail,
  normalizeThaiPhone,
} from 'src/user/mycashback-claim';
import {
  legacyQuestPayoutConfigChecksum,
  legacySocialRewardAllowlist,
} from 'src/tasks/legacy-reward-manifest';
import {
  legacyRankPayoutKey,
  legacySocialPayoutKey,
} from 'src/tasks/legacy-reward-identity';
import { QuestEconomicMutationPolicy } from './quest-economic-mutation-policy.service';
import { questConfigWarnings } from './quest-config-warnings';
import { savedRewardLockViolation } from './quest-reward-lock';

/**
 * Minimum enabled tasks a quest must reach BEFORE it starts.
 *
 * Kept in step with MIN_TASKS in the admin form
 * (apps/admin/src/components/quest/questStepState.ts). The two disagreed until
 * 1 Sep 2026 — the browser demanded five while the server accepted one — so a
 * quest the server would happily store could not be built in the UI.
 */
const MIN_QUEST_TASKS_BEFORE_START = 5;

/**
 * Minimum for a quest that is already running.
 *
 * Deliberately lower. The five-task standard is an editorial rule about what a
 * campaign should launch with; once people are competing, the only thing that
 * must hold is that the quest is not emptied underneath them. Applying five
 * here would strand every historical quest holding fewer — six of the eight
 * that exist — with no way to fix even a typo.
 */
const MIN_QUEST_TASKS_WHILE_LIVE = 1;
import { questWindowOverlapConflict } from './quest-window-overlap';
import { normalizeQuestType, questWindowOverlapScope } from './quest-type';
import { assertQuestRangeWindow } from './quest-range-window';
import {
  QUEST_DIRECT_CREATE_DISABLED,
  enabledReferralTaskCount,
  isPositiveReferralCap,
  isQuestRevisionWorkflowEnabled,
} from './quest-revision-readiness';
import { sanitizeAdminQuestRecord } from './quest-admin-record';
import { QuestProvisionalScoreReadService } from 'src/quest-provisional-score/quest-provisional-score.read.service';
import { QuestProvisionalScoreService } from 'src/quest-provisional-score/quest-provisional-score.service';
import { PUBLIC_QUEST_FIELDS } from './quest-public-fields';
import { orderLiveQuests } from './quest-live-list';
import { publicLeaderboardName } from './public-display-name';
import type { AdminActor } from '../admin/activity/admin-activity.actor';
import {
  auditActivityValue,
  diffActivityFields,
  summarizeActivityChanges,
} from '../admin/activity/admin-activity-changes';
import { AdminActivityService } from '../admin/activity/admin-activity.service';
import { assertGoGoPassQuestCompatible } from 'src/customer-billing/gogopass-quest-compatibility';
import {
  HQ_ACCESS,
  assertMintingIsHq,
  isEmptyCountryAssignment,
  isHqCountrySet,
  type AdminGeoAccess,
} from 'src/admin/scope/admin-geo-scope';
import {
  assertQuestVisible,
  questVisibleToCountrySet,
} from './quest-geo-scope';

/**
 * How long the customer reads reuse one computed range board.
 *
 * The app polls the dated quest routes every 30 s per open screen, and a
 * covering-quest miss sends each poll through the legacy aggregation over the
 * whole points ledger. Reusing a board for one poll interval caps that at one
 * computation per range per process. Admin and payout callers read
 * getQuestRankListOfPoint directly and are never served from this cache.
 */
const QUEST_RANGE_BOARD_TTL_MS = 30_000;

/**
 * Most ranges held at once. The public `check-points` route takes the range
 * from its path, so the cache must not grow with whatever a client sends.
 */
const QUEST_RANGE_BOARD_MAX_ENTRIES = 16;

const PUBLIC_QUEST_TASK_FIELDS = [
  'task_key',
  'task_type',
  'offer',
  'offer_id',
  'merchant_id',
  'extra_point',
  'points',
  'completion_rule',
  'spend_scope',
  'target_thb_minor',
  'sort_order',
  'enabled',
  'wording',
  'wording_en',
  'wording_th',
] as const;

const PUBLIC_QUEST_TASK_OFFER_FIELDS = [
  '_id',
  'offer_id',
  'merchant_id',
  'offer_name',
  'offer_name_display',
  'logo',
  'logo_circle',
  'logo_mobile',
  'logo_desktop',
  'disabled',
  'status',
  'extra_point',
] as const;

type NormalizedQuestTask = CanonicalQuestTask;

type NormalizedQuestReward = {
  rank: number;
  reward: number;
  currency: string;
};

type NormalizedQuestRewardDistribution = {
  reward_distribution_mode: QuestRewardDistributionMode;
  reward_distribution_delay_days: number;
  reward_distribution_scheduled_at: Date | null;
};

/**
 * The friend a referral row is about.
 *
 * `referral_id` arrives either populated (an object with `_id`) or as a bare id,
 * depending on which half of the list the row came from. Read in one place so
 * the credited rows, the synthetic joined rows and the per-friend summary all
 * agree on what a friend's key is — they did not before, and a mismatch here
 * silently drops a row's purchase data.
 */
interface ReferralPointish {
  referral_id?: unknown;
}

/**
 * A plain, spreadable view of a referral row.
 *
 * `credited` comes back hydrated from Mongoose, but the same shape arrives as a
 * plain object from `.lean()` and from tests. Spreading a Mongoose document
 * copies its internals rather than its fields, and calling `toObject()` on a
 * plain object throws — so decide per row instead of assuming either.
 */
function plainRow(row: unknown): Record<string, unknown> {
  const candidate = row as { toObject?: () => Record<string, unknown> };
  return typeof candidate?.toObject === 'function'
    ? candidate.toObject()
    : { ...(row as Record<string, unknown>) };
}

function refereeIdOf(row: ReferralPointish): string {
  const referred = row.referral_id;
  const value =
    referred && typeof referred === 'object' && '_id' in referred
      ? (referred as { _id?: unknown })._id
      : referred;
  return value ? String(value) : '';
}

/**
 * Does this save add or reprice a referral term (#2819 review C4)?
 *
 * True when the per-inviter cap moves, or when the save leaves an enabled
 * referral task that was not already enabled with the same key, points and
 * completion rule. A points or rule change mints a new task key (see
 * hasQuestTaskIdentityChange), so a repriced task reads as a new one here.
 * Removing or switching off a referral task is never an addition.
 */
function addsOrChangesReferralTerms(
  before: { caps: unknown; tasks: ReadonlyArray<Record<string, unknown>> },
  after: { caps: unknown; tasks: ReadonlyArray<Record<string, unknown>> },
): boolean {
  const cap = (caps: unknown) =>
    (caps as { max_referrals_per_user?: unknown } | null | undefined)
      ?.max_referrals_per_user ?? null;
  if (cap(before.caps) !== cap(after.caps)) return true;

  const terms = (tasks: ReadonlyArray<Record<string, unknown>>) =>
    tasks
      .filter(
        (task) =>
          task.enabled !== false && task.task_type === 'friend_referral',
      )
      .map((task) =>
        JSON.stringify([
          String(task.task_key ?? ''),
          Number(task.points ?? task.extra_point),
          String(task.completion_rule ?? ''),
        ]),
      );
  const existing = new Set(terms(before.tasks));
  return terms(after.tasks).some((term) => !existing.has(term));
}

/**
 * A shared board: the array and each row are frozen, so callers copy fields
 * out and never write to it. Rows stay `any`, as getQuestRankListOfPoint's are,
 * so the customer methods keep their existing return types.
 */
type QuestRangeBoard = ReadonlyArray<any>;

@Injectable()
export class PointService {
  private readonly logger = new Logger(PointService.name);

  /**
   * Customer range boards keyed by [startDate, endDate], least recently read
   * first. An entry is stored as soon as its computation starts, so concurrent
   * readers share it, and expires QUEST_RANGE_BOARD_TTL_MS after it resolves.
   * A computation still running after that long is no longer shared, and a
   * failed one is dropped, so the next read starts afresh.
   */
  private readonly questRangeBoards = new Map<
    string,
    { board: Promise<QuestRangeBoard>; expiresAt: number }
  >();

  private readonly pointStore?: PointStorePort;
  private readonly analytics: AnalyticsService;
  private readonly questMediaWrite: QuestMediaWriteService;
  private readonly questEconomicMutationPolicy: QuestEconomicMutationPolicy;
  // #1300 — forensic record for mid-campaign task economics edits.
  private readonly adminActivity: AdminActivityService;
  // #6403 Part 11c-1: the Point ledger reads (balance, net points, the
  // other-credit check, the referral list and the monthly sums).
  private readonly ledgerReads: PointLedgerReadPort;
  private readonly questTaskStateInspector?: QuestTaskStateInspector;
  private readonly questProvisionalScore?: QuestProvisionalScoreReadService;
  private readonly questProvisionalScoreEngine?: QuestProvisionalScoreService;

  constructor(
    store: PointStorePort,
    analytics: AnalyticsService,
    questMediaWrite: QuestMediaWriteService,
    questEconomicMutationPolicy: QuestEconomicMutationPolicy,
    adminActivity: AdminActivityService,
    ledgerReads: PointLedgerReadPort,
    questTaskStateInspector?: QuestTaskStateInspector,
    questProvisionalScore?: QuestProvisionalScoreReadService,
    questProvisionalScoreEngine?: QuestProvisionalScoreService,
  );
  constructor(
    userModel: unknown,
    pointModel?: unknown,
    conversionModel?: unknown,
    offerModel?: unknown,
    analytics?: unknown,
    questModel?: unknown,
    socialRewardModel?: unknown,
    deeplinkModel?: unknown,
    membershipTierModel?: unknown,
    questMediaWrite?: unknown,
    questEconomicMutationPolicy?: unknown,
    adminActivity?: unknown,
    ledgerReads?: unknown,
    questTaskStateInspector?: unknown,
    questProvisionalScore?: unknown,
    questProvisionalScoreEngine?: unknown,
    brandModel?: unknown,
  );
  constructor(
    @Inject(PointStorePort) storeOrUserModel: PointStorePort,
    analyticsOrPointModel: AnalyticsService,
    questMediaWriteOrConversionModel: QuestMediaWriteService,
    questEconomicMutationPolicyOrOfferModel: QuestEconomicMutationPolicy,
    adminActivityOrAnalytics: AdminActivityService,
    ledgerReadsOrQuest: PointLedgerReadPort,
    @Optional()
    @Inject(QUEST_TASK_STATE_INSPECTOR)
    questTaskStateInspectorOrSocial?: QuestTaskStateInspector,
    @Optional()
    questProvisionalScoreOrDeeplink?: QuestProvisionalScoreReadService,
    @Optional()
    questProvisionalScoreEngineOrMembershipTier?: QuestProvisionalScoreService,
    ...legacyArgs: unknown[]
  ) {
    if (storeOrUserModel instanceof PointStorePort) {
      this.pointStore = storeOrUserModel;
      this.analytics = analyticsOrPointModel;
      this.questMediaWrite = questMediaWriteOrConversionModel;
      this.questEconomicMutationPolicy =
        questEconomicMutationPolicyOrOfferModel;
      this.adminActivity = adminActivityOrAnalytics;
      this.ledgerReads = ledgerReadsOrQuest;
      this.questTaskStateInspector = questTaskStateInspectorOrSocial;
      this.questProvisionalScore = questProvisionalScoreOrDeeplink;
      this.questProvisionalScoreEngine =
        questProvisionalScoreEngineOrMembershipTier;
    } else {
      const allArgs: unknown[] = [
        storeOrUserModel,
        analyticsOrPointModel,
        questMediaWriteOrConversionModel,
        questEconomicMutationPolicyOrOfferModel,
        adminActivityOrAnalytics,
        ledgerReadsOrQuest,
        questTaskStateInspectorOrSocial,
        questProvisionalScoreOrDeeplink,
        questProvisionalScoreEngineOrMembershipTier,
        ...legacyArgs,
      ];
      this.pointStore = mongoPointStoreAdapterFromLegacyArgs(allArgs);
      this.analytics = allArgs[4] as AnalyticsService;
      this.questMediaWrite = allArgs[9] as QuestMediaWriteService;
      this.questEconomicMutationPolicy =
        allArgs[10] as QuestEconomicMutationPolicy;
      this.adminActivity = allArgs[11] as AdminActivityService;
      this.ledgerReads = allArgs[12] as PointLedgerReadPort;
      this.questTaskStateInspector = allArgs[13] as
        QuestTaskStateInspector | undefined;
      this.questProvisionalScore = allArgs[14] as
        QuestProvisionalScoreReadService | undefined;
      this.questProvisionalScoreEngine = allArgs[15] as
        QuestProvisionalScoreService | undefined;
    }
  }

  private store(): PointStorePort {
    if (this.pointStore) return this.pointStore;
    return mongoPointStoreAdapterFromLegacyFields(
      this as unknown as Record<string, unknown>,
    );
  }

  private assertLegacyPayoutConfigEditable(
    quest: Record<string, any>,
    changed: boolean,
  ) {
    if (!changed) return;
    if (effectiveQuestRewardModel(quest.reward_model) !== 'legacy_v1') return;
    if (
      quest.legacy_payout_resolution_started_at ||
      quest.legacy_payout_resolution_command_key ||
      quest.legacy_payout_config_checksum
    ) {
      throw new ConflictException(
        'Legacy quest reward configuration is frozen after reconciliation begins',
      );
    }
  }

  private publicQuestRecord(
    quest: Record<string, any>,
    options: { canonicalize?: boolean } = {},
  ) {
    const canonical = options.canonicalize
      ? this.withCanonicalQuestTasks(quest)
      : quest;
    const publicQuest = Object.fromEntries(
      PUBLIC_QUEST_FIELDS.filter((field) => field in canonical).map((field) => [
        field,
        canonical[field],
      ]),
    ) as Record<string, any>;
    if (Array.isArray(canonical.tasks)) {
      publicQuest.tasks = canonical.tasks.map((task: Record<string, any>) => {
        const publicTask = Object.fromEntries(
          PUBLIC_QUEST_TASK_FIELDS.filter((field) => field in task).map(
            (field) => [field, task[field]],
          ),
        ) as Record<string, any>;
        if (task.offer && typeof task.offer === 'object') {
          publicTask.offer = Object.fromEntries(
            PUBLIC_QUEST_TASK_OFFER_FIELDS.filter(
              (field) => field in task.offer,
            ).map((field) => [field, task.offer[field]]),
          );
        }
        return publicTask;
      });
    }
    const scoring = this.questProvisionalScore?.publicMetadata(canonical);
    if (scoring) publicQuest.scoring = scoring;
    return this.withEffectiveQuestStatus(publicQuest);
  }

  private adminQuestRecord(
    quest: Record<string, any>,
    options: { canonicalize?: boolean } = {},
  ): Record<string, any> {
    const sanitized = sanitizeAdminQuestRecord(quest);
    const record = (
      options.canonicalize ? this.withCanonicalQuestTasks(sanitized) : sanitized
    ) as Record<string, unknown>;
    // Computed from the STORED quest rather than the canonicalised copy: the
    // warning is about what the operator configured, and canonicalisation can
    // materialise tasks a live quest does not actually have stored — which is
    // precisely the confusion that let GGQ September 2026 look healthy while
    // its task list was empty.
    return { ...record, config_warnings: questConfigWarnings(quest) };
  }

  private withEffectiveQuestStatus(quest: Record<string, any>) {
    if (quest.status === 'close') {
      return { ...quest, status: 'close' as const };
    }
    return withDerivedQuestStatus(
      quest as Record<string, any> & {
        start_date: Date | string;
        end_date: Date | string;
      },
    );
  }

  private assertLegacyPayoutConfigChecksum(quest: Record<string, any>) {
    const expected = String(quest.legacy_payout_config_checksum ?? '');
    if (
      !/^[a-f0-9]{64}$/.test(expected) ||
      legacyQuestPayoutConfigChecksum({ ...quest, _id: quest._id }) !== expected
    ) {
      throw new ConflictException(
        'Legacy quest reward configuration changed after reconciliation',
      );
    }
    return expected;
  }

  /**
   * #3100: true when this member's ledger already holds a purchase credit for
   * this conversion that this payout did not write. The retired nightly job
   * credited purchases with no idempotency key, so the writer's own fence cannot
   * see those rows, and paying again would credit the purchase twice. A credit
   * that carries this payout's key is the writer's own earlier attempt and does
   * not count. A balance-only purchase credit (#3100 slice 3) counts like a
   * purchase credit: it pays the same purchase.
   */
  async hasOtherPurchaseCredit(
    userId: string,
    conversionId: unknown,
    payoutKey: string,
  ): Promise<boolean> {
    return this.ledgerReads.hasOtherPurchaseCredit(
      new Types.ObjectId(userId),
      conversionId,
      payoutKey,
    );
  }

  /**
   * One member's net points for one ledger action (adds minus removes), such as
   * the rewarded-ad points `GET /ads/rewarded/status` shows. `point_user_type_v1`
   * ({ user_id, type }) serves the lookup; the action is a fetch filter.
   */
  async netPointsForAction(userId: string, action: string): Promise<number> {
    const rows = await this.ledgerReads.netLedgerRowsForAction(
      new Types.ObjectId(userId),
      action,
    );
    return sumNetLedgerPoints(rows);
  }

  async addPointsToUser(
    userId: string,
    points: number,
    conversion_id: number,
    action?: string,
    idempotencyKey?: string,
  ): Promise<Point> {
    const resolvedAction = action || 'purchase';
    const emitPointsGranted = async () => {
      await this.analytics.capture(
        'points_granted',
        {
          userId,
          distinctId: userId,
          platform: 'api',
        },
        {
          points,
          reason: resolvedAction,
          source: 'conversion_approval',
        },
      );
    };

    if (idempotencyKey !== undefined) {
      const key = idempotencyKey.trim();
      if (!key || key.length > 512) {
        throw new BadRequestException(
          'idempotencyKey must be a nonempty string',
        );
      }
      const pointEntry = {
        user_id: new Types.ObjectId(userId),
        point: points,
        conversion_id,
        type: 'add',
        action: resolvedAction,
        idempotency_key: key,
      };
      const { value, inserted } = await this.store().upsertIdempotentPoint({
        userId,
        point: points,
        conversion_id,
        type: 'add',
        action: resolvedAction,
        idempotency_key: key,
      });
      const durable = assertSamePointLedgerEffect(value, pointEntry);
      if (inserted) {
        await emitPointsGranted();
      }
      await this.refreshQuestProjectionForPoint(durable as unknown as Point);
      return durable as unknown as Point;
    }

    const { row, inserted } = await this.store().insertPointIfNoLegacyDuplicate(
      {
        userId,
        point: points,
        conversion_id,
        action: resolvedAction,
      },
    );
    if (inserted) {
      await emitPointsGranted();
    }
    await this.refreshQuestProjectionForPoint(row as unknown as Point);
    return row as unknown as Point;
  }

  /**
   * A keyed credit that never lands on a merged account, nor on a closed one
   * when `refusals.closed` (#9046 C1). For the rewarded-ad writers: the SSV
   * callback, and the settlement sweep that pays late, after a merge or a
   * deletion may have closed the member. A row already under the key answers
   * first, so a paid key never pays twice, and it must hold this same effect,
   * as in `addPointsToUser` (409 POINT_IDEMPOTENCY_KEY_CONFLICT otherwise). A
   * new row locks the member with NOT_MERGED in its own transaction and
   * refuses any merge pointer, then a refusal `refusals.record` already holds
   * (`refused`), then (when refused) a closed member, on the locked row; the
   * record stores a closed member's refusal, and the paid mark of a new row,
   * in that same transaction (#9095 follow-up). `merged`, `closed`,
   * `missing` and `refused` wrote no points; the caller decides what
   * follows.
   */
  async addPointsUnderMemberLock(
    userId: string,
    points: number,
    conversion_id: number,
    action: string,
    idempotencyKey: string,
    refusals: MemberLockedCreditRefusals,
  ): Promise<
    'inserted' | 'replayed' | 'merged' | 'closed' | 'missing' | 'refused'
  > {
    const key = idempotencyKey.trim();
    if (!key || key.length > 512) {
      throw new BadRequestException('idempotencyKey must be a nonempty string');
    }
    // Points are whole (#9046 review). Both stores keep the amount as a
    // float (Postgres `double precision`) and would store a fraction as
    // given, so it is refused here, as on the take-back below.
    if (!Number.isSafeInteger(points) || points < 0) {
      throw new BadRequestException('points must be a non-negative integer');
    }
    const credit = await this.store().creditPointsUnderMemberLock(
      {
        userId,
        point: points,
        conversion_id,
        type: 'add',
        action,
        idempotency_key: key,
      },
      refusals,
    );
    if (
      credit.outcome === 'merged' ||
      credit.outcome === 'closed' ||
      credit.outcome === 'missing' ||
      credit.outcome === 'refused'
    ) {
      return credit.outcome;
    }
    const durable = assertSamePointLedgerEffect(credit.value, {
      user_id: new Types.ObjectId(userId),
      point: points,
      conversion_id,
      type: 'add',
      action,
      idempotency_key: key,
    });
    if (credit.outcome === 'inserted') {
      await this.analytics.capture(
        'points_granted',
        { userId, distinctId: userId, platform: 'api' },
        { points, reason: action, source: 'conversion_approval' },
      );
    }
    await this.refreshQuestProjectionForPoint(durable as unknown as Point);
    return credit.outcome;
  }

  /**
   * Whether the member holds a merge pointer (any stored shape), read lean,
   * or `missing`. For a writer that must know a merge did not land between
   * two of its steps (the rewarded-ad quest double's reversal check).
   */
  memberMergeState(userId: string): Promise<MemberMergeState> {
    return this.store().memberMergeState(userId);
  }

  /**
   * Grant points to one member on an operator's authority (MONEY).
   *
   * Replaces a Next.js mock that reported success and wrote nothing. Four
   * safety decisions, each pinned by a test in admin-create-point.spec:
   *
   *  1. RECIPIENT. The form collects "email or mobile", so this resolves both —
   *     but only through exact, indexed `$in` lookups over the stored spellings,
   *     re-compared in memory afterwards. Zero exact matches is a refusal and
   *     so is more than one: `user.schema.ts` records why guessing is unsafe
   *     (a recycled Thai mobile silently re-targets whose balance moves).
   *  2. WHOLE UNITS. A point has no minor unit and the balance is an unrounded
   *     `sum(add) - sum(remove)` aggregation, so a fractional grant is refused
   *     rather than accumulating float error across a member's history.
   *  3. IDEMPOTENCY. Neither caller sends an Idempotency-Key, so the ledger key
   *     is derived from the effect (recipient + label + amount) and the partial
   *     unique index on `points.idempotency_key` is the fence. A repeat is
   *     reported as a CONFLICT naming the earlier grant — never as a second
   *     credit and never as a silent replay reporting success, which is exactly
   *     the mock behaviour this route removes. A client that supplies a key
   *     gets true replay semantics instead.
   *  4. AUDIT. The ledger row and its activity record commit in one
   *     transaction, so a privileged credit cannot exist without its forensic
   *     record.
   *
   * Deliberately does NOT reuse `addPointsToUser`: that writer is not
   * session-aware, so the audit append could not be atomic with the credit.
   * Its quest-projection refresh is also irrelevant here — it only fires for
   * `referral` and `reward_quest_social:*`, and grants are namespaced away
   * from both.
   */
  async adminCreatePoint(
    input: { point_name?: unknown; point_amount?: unknown; user?: unknown },
    actor: AdminActor,
    requestKeyRaw?: unknown,
    access: AdminGeoAccess = HQ_ACCESS,
  ) {
    const command = normalizeAdminPointGrant(input);
    const requestKey = requireAdminPointRequestKey(requestKeyRaw);
    assertMintingIsHq(access);
    const recipientId = await this.resolveAdminPointRecipient(
      command.recipient,
    );
    const idempotencyKey = adminPointLedgerKey({
      userId: recipientId,
      action: command.action,
      points: command.points,
      requestKey,
    });
    const ledgerEffect = {
      user_id: new Types.ObjectId(recipientId),
      conversion_id: ADMIN_POINT_GRANT_CONVERSION_ID,
      point: command.points,
      type: 'add' as const,
      action: command.action,
      idempotency_key: idempotencyKey,
    };

    const { granted, replayed } = await this.store().commitAdminPointGrant({
      recipientId,
      ledgerEffect,
      requestKey,
      actor,
      activityInput: (pointId) => ({
        actor_type: 'admin',
        actor_id: actor.id,
        actor_label: actor.label,
        action: 'point.admin_granted',
        entity_type: 'point',
        entity_id: pointId,
        summary: `Granted ${command.points} points (${command.pointName})`,
        metadata: {
          user_id: recipientId,
          points: command.points,
          point_name: command.pointName,
          ledger_action: command.action,
          idempotency_mode: requestKey ? 'request_key' : 'effect',
        },
      }),
      appendMongoActivity: (activityInput, session) =>
        this.adminActivity.appendRequired(activityInput, session as never),
    });

    if (!granted) {
      throw new ConflictException('The points grant was not committed.');
    }

    if (!replayed) {
      // After commit, and never allowed to fail the request: the credit and its
      // audit record are already durable, so a 500 here would only send the
      // operator into a retry that then reports a duplicate.
      try {
        await this.analytics.capture(
          'points_granted',
          {
            userId: recipientId,
            distinctId: recipientId,
            platform: 'api',
          },
          {
            points: command.points,
            reason: command.action,
            source: 'admin_grant',
          },
        );
      } catch {
        this.logger.error(
          'admin_point_grant_analytics_failed code=post_commit_capture',
        );
      }
    }

    return {
      point_id: String(granted._id),
      point_name: command.pointName,
      point: command.points,
      user_id: recipientId,
      /** True when this response replays an earlier grant rather than crediting. */
      duplicate: replayed,
    };
  }

  /**
   * Resolve the grant recipient to exactly one member id, or refuse.
   *
   * Every query asks for exact stored values so it stays indexable, and every
   * returned row is re-compared against the normalized input before it can be
   * credited. That second gate is why a query widened by a later edit can
   * produce nothing worse than a refusal.
   */
  private async resolveAdminPointRecipient(recipient: string): Promise<string> {
    const lookup = adminPointRecipientLookup(recipient);

    if (lookup.kind === 'id') {
      const foundId = await this.store().findUserIdById(lookup.id);
      if (!foundId) {
        throw new BadRequestException('That member does not exist.');
      }
      return foundId;
    }

    const field = lookup.kind === 'email' ? 'email' : 'mobile';
    const rows = await this.store().findUsersByFieldIn(
      field,
      lookup.storedCandidates,
      ADMIN_POINT_RECIPIENT_MATCH_LIMIT,
    );

    const exact = rows.filter((row) =>
      lookup.kind === 'email'
        ? normalizeClaimEmail(row.email) === lookup.normalized
        : normalizeThaiPhone(row.mobile) === lookup.normalized,
    );
    if (exact.length === 0) {
      throw new BadRequestException('That member does not exist.');
    }
    if (exact.length > 1) {
      throw new ConflictException({
        message:
          'That contact matches more than one member, so the recipient is ' +
          'ambiguous. Grant by member id instead.',
        matches: exact.length,
      });
    }
    return String(exact[0]._id);
  }

  private async refreshQuestProjectionForPoint(point: Point): Promise<void> {
    const row = point as Point & {
      _id?: unknown;
      action?: string;
    };
    const action = String(row.action ?? '');
    if (
      !this.questProvisionalScoreEngine ||
      (action !== 'referral' && !action.startsWith('reward_quest_social')) ||
      !row._id
    ) {
      return;
    }
    try {
      await this.questProvisionalScoreEngine.refreshPointDerivedProjection(
        row._id,
      );
    } catch {
      // The Point row is already durable and can affect legacy behavior.
      // Never roll it back because the isolated Quest projection refresh
      // failed; the leased one-minute Point scanner is the recovery path.
      this.logger.error(
        'quest_provisional_score_point_refresh_failed code=post_persist_refresh',
      );
    }
  }

  /**
   * Compensating ledger row for a payout that must be undone.
   *
   * `getPoint` computes the balance as sum(add) - sum(remove), so a reversal
   * appends rather than edits — history stays append-only and auditable. The
   * idempotency key is REQUIRED (unlike the add path, which tolerates a
   * legacy un-keyed mode): an un-keyed retry here would double-debit a user.
   */
  async removePointsFromUser(
    userId: string,
    points: number,
    conversion_id: number,
    action: string | undefined,
    idempotencyKey: string,
  ): Promise<Point> {
    const key = idempotencyKey?.trim() ?? '';
    if (!key || key.length > 512) {
      throw new BadRequestException('idempotencyKey must be a nonempty string');
    }
    if (!Number.isSafeInteger(points) || points < 0) {
      throw new BadRequestException('points must be a non-negative integer');
    }
    const resolvedAction = action || 'purchase_reversal';
    const pointEntry = {
      user_id: new Types.ObjectId(userId),
      point: points,
      conversion_id,
      type: 'remove',
      action: resolvedAction,
      idempotency_key: key,
    };
    const { value, inserted } = await this.store().upsertIdempotentPoint({
      userId,
      point: points,
      conversion_id,
      type: 'remove',
      action: resolvedAction,
      idempotency_key: key,
    });
    const durable = assertSamePointLedgerEffect(value, pointEntry);
    if (inserted) {
      await this.analytics.capture(
        'points_clawed_back',
        {
          userId,
          distinctId: userId,
          platform: 'api',
        },
        {
          points,
          reason: resolvedAction,
          source: 'conversion_reversal',
        },
      );
    }
    return durable as unknown as Point;
  }

  create(_createPointDto: CreatePointDto) {
    void _createPointDto;
    return 'This action adds a new point';
  }

  findAll() {
    return `This action returns all point`;
  }

  async getPoint(id: string) {
    const user = await this.ledgerReads.findMember(new Types.ObjectId(id));
    if (!user) {
      return { point: 0 };
    }
    const totalPointsAdd = await this.ledgerReads.pointTotal(user._id, 'add');
    const totalPointsRemove = await this.ledgerReads.pointTotal(
      user._id,
      'remove',
    );
    const totalPoints =
      totalPointsAdd - totalPointsRemove > -1
        ? totalPointsAdd - totalPointsRemove
        : 0;
    return { point: totalPoints };
  }

  update(id: number, _updatePointDto: UpdatePointDto) {
    void _updatePointDto;
    return `This action updates a #${id} point`;
  }

  remove(id: number) {
    return `This action removes a #${id} point`;
  }

  async getListReferral(id: string) {
    const user = await this.ledgerReads.findMember(new Types.ObjectId(id));
    if (!user) {
      return [];
    }
    /*
     * `select` is the privacy boundary, and it belongs here rather than in the
     * client.
     *
     * These populates used to hand back WHOLE user documents, so a member
     * received every field on each friend they invited — email and mobile among
     * them — and `apps/app/src/api/referralMapper.ts` masked it afterwards. A
     * mask on the client protects nobody: the data has already crossed the wire,
     * sat in any proxy log, and is readable by anyone calling the API directly.
     * It was also a PDPA exposure, handing a friend's contact details to another
     * member with no consent step anywhere.
     *
     * Named fields only. A wildcard would silently start leaking whatever the
     * User schema grows next, which is exactly how this got here. The adapter
     * (`referralCreditRows`) holds the select.
     */
    const credited = await this.ledgerReads.referralCreditRows(user._id);

    /*
     * Friends who joined, which since #2352 is every referred friend.
     *
     * Signing up pays nothing now, so there is no ledger row to list — the
     * `credited` rows above are historical, from the era of the flat 50-point
     * bonus. `User.referred_by` is the durable record, and these synthetic
     * rows are what a member actually sees today. Referral POINTS live on the
     * quest screen, not here.
     *
     * They carry `type: 'joined'` and no points. Only `_id` and `username` are
     * selected: the referrer has no business seeing a friend's contact details,
     * and unlike the populated rows above this half is not a legacy leak the
     * client has to mask after the fact.
     */
    const creditedRefereeIds = new Set(
      credited
        .map((row) => refereeIdOf(row as unknown as ReferralPointish))
        .filter(Boolean),
    );

    const invited = await this.ledgerReads.invitedFriends(
      user._id.toHexString(),
    );

    const pending = invited
      .filter((row) => !creditedRefereeIds.has(String(row._id)))
      .map((row) => ({
        _id: `joined:${String(row._id)}`,
        createdAt: (row as { createdAt?: Date }).createdAt,
        point: 0,
        referral_id: { _id: String(row._id), username: row.username },
        type: 'joined',
        action: 'referral',
      }));

    /*
     * Which of these friends have actually SHOPPED, and what they have paid the
     * inviter.
     *
     * The client used to answer the first question by hardcoding every live row
     * as "account", so the invitation list's "Shopped with Us" tab was empty for
     * every member, always. It could not do better: nothing in the payload above
     * carries a purchase. The answer has to be made here.
     */
    const summaries = await this.summariseInvitedFriends(
      user._id,
      invited.map((row) => row._id as Types.ObjectId),
    );
    const decorate = <T>(
      row: T,
      refereeId: string,
    ): T &
      Partial<
        Record<
          | 'has_shopped'
          | 'bonus_conversion_count'
          | 'bonus_earned'
          | 'bonus_taken_back_count'
          | 'bonus_pending'
          | 'bonus_pending_count',
          unknown
        >
      > => {
      const summary = summaries.byFriend.get(refereeId);
      return {
        ...row,
        has_shopped: summary?.hasShopped ?? false,
        bonus_conversion_count: summary?.bonusConversionCount ?? 0,
        bonus_earned: summary?.bonusEarned ?? 0,
        // 18B (#4812): of the paid bonuses, how many were taken back. Earned
        // stays gross; the app says "Taken back" beside it.
        bonus_taken_back_count: summary?.bonusTakenBackCount ?? 0,
        // #3484 S2b: the bonus still waiting for the partner, beside what is earned.
        bonus_pending: summary?.bonusPending ?? 0,
        // The waiting purchases, counted beside the dots. The app does not read it yet.
        bonus_pending_count: summary?.bonusPendingCount ?? 0,
        bonus_currency: summaries.currency,
      };
    };

    return [
      ...credited.map((row) =>
        decorate(
          plainRow(row),
          refereeIdOf(row as unknown as ReferralPointish),
        ),
      ),
      ...pending.map((row) => decorate(row, refereeIdOf(row))),
    ];
  }

  /**
   * The two signals behind a friend's row, resolved in one place.
   *
   * They are deliberately separate queries because they answer different
   * questions. An approved conversion means the friend shopped, whether or not
   * it earned anything — a purchase made while the bonus was switched off, or
   * their eleventh, pays nothing but is still shopping. A payout row is money
   * the inviter was actually paid, which is what the row's dots and total count.
   */
  private async summariseInvitedFriends(
    referrerId: Types.ObjectId,
    friendIds: readonly Types.ObjectId[],
  ): Promise<{
    byFriend: ReadonlyMap<string, ReferralFriendSummary>;
    currency: string;
  }> {
    if (friendIds.length === 0) {
      return { byFriend: new Map(), currency: '' };
    }

    const [purchaserIds, payoutRows, latestBonus] = await Promise.all([
      /*
       * Scoped by the indexed `user_id`, so the tolerant user-scoped status
       * match is the right one — a row stored as 'Paid' is displayed as settled
       * cashback elsewhere and must count here too. `notASyntheticPayoutFilter`
       * is load-bearing: a friend's OWN referral bonus and quest prize are
       * conversions on their account but are not purchases, and without this a
       * friend who never shopped would appear under "Shopped with Us".
       */
      this.ledgerReads.approvedPurchaserIds(friendIds),
      this.ledgerReads.referralPayouts(referrerId, friendIds),
      /*
       * ReferralPayout records the amount but not the currency, so it comes from
       * the money itself: the inviter's most recent referral-bonus conversion.
       * One value for the whole list — a member trades in one market, and when
       * they have no bonus yet every total is zero and the currency is unused.
       */
      this.ledgerReads.latestReferralBonusCurrency(referrerId),
    ]);

    /*
     * #3484 S2b: each payout reads as the state of its bonus row. The bonus
     * rows are read by key in one query; a payout with no key has no bonus row,
     * so its state comes from the payout alone.
     */
    const payouts = payoutRows;
    const payoutKeys = [
      ...new Set(
        payouts
          .map((row) => String(row.idempotency_key ?? ''))
          .filter((key) => key !== ''),
      ),
    ];
    const bonusRows =
      payoutKeys.length === 0
        ? []
        : await this.ledgerReads.referralBonusRows(payoutKeys);
    const bonusByKey = new Map(
      bonusRows.map((row) => [String(row.referral_bonus_payout_key), row]),
    );

    return {
      byFriend: summariseReferralFriends({
        approvedPurchaserIds: purchaserIds.map((id) => String(id)),
        payouts: payouts.map((row) => {
          const input = {
            bonus: bonusByKey.get(String(row.idempotency_key ?? '')) ?? null,
            payout: row,
          };
          return {
            refereeId: String(row.referee_id ?? ''),
            bonusAmount: Number(row.bonus_amount ?? 0),
            state: referralBonusStateOf(input),
            takenBack: referralBonusTakenBackOf(input),
          };
        }),
      }),
      currency: String(latestBonus?.currency ?? ''),
    };
  }

  async getQuestRankList(
    startDate: string,
    endDate: string,
    userId?: string,
    access: AdminGeoAccess = HQ_ACCESS,
  ) {
    if (isEmptyCountryAssignment(access.countrySet)) {
      return [];
    }
    const groupedConversion = await this.store().findQuestRankConversionUsers({
      startDate,
      endDate,
      userId,
      countrySet: access.countrySet,
    });
    // console.log('groupedConversion', groupedConversion);

    const listsUserConversion = await Promise.all(
      groupedConversion.map(async (item) => {
        const userId = item.user_id;
        const { username, email, conversions } =
          await this.store().findQuestRankUserConversions(
            userId,
            startDate,
            endDate,
          );
        return {
          user_id: userId,
          username,
          email,
          conversion: conversions as any[],
        };
      }),
    );
    // console.log('listsUserConversion', listsUserConversion);

    const groupedByCurrency: GroupedConversion[] = await Promise.all(
      listsUserConversion.map(async (item) => {
        const group: Record<string, any> = {};

        for (const conv of item.conversion) {
          const currency = conv.currency;
          if (!group[currency]) {
            group[currency] = {
              currencyOld: currency,
              currency: currency,
              totalSaleAmount: 0,
              items: [],
              rate: 0,
              saleAmount: 0,
            };
          }
          if (currency === 'THB') {
            group[currency].totalSaleAmount += conv.sale_amount || 0;
            group[currency].rate = 1;
            group[currency].saleAmount += conv.sale_amount || 0;
            group[currency].currencyOld = 'THB';
            group[currency].currency = 'THB';
          } else if (currency === 'USD') {
            const converted = await convertToTHB(
              currency,
              conv.sale_amount || 0,
            );
            group[currency].saleAmount += conv.sale_amount || 0;
            group[currency].totalSaleAmount += converted.amount || 0;
            group[currency].rate = converted.exchangeRate || 0;
            group[currency].currencyOld = 'USD';
            group[currency].currency = 'THB';
          } else {
            // Ingest normalization (involve/conversion-currency-normalization)
            // prices every conversion to THB/USD before persist, so only a
            // legacy row that predates it can land here. Alert and exclude it
            // explicitly — this used to fall through silently and value the
            // row at ZERO in the quest rank.
            this.logger.error(
              `Quest rank valuation skipped conversion ${String(
                conv.conversion_id ?? 'unknown',
              )}: unsupported ledger currency ${currency}`,
            );
            delete group[currency];
          }
          // group[currency].items.push(conv);
        }
        return {
          ...item,
          point: Object.values(group).reduce(
            (sum, conv) => sum + (conv.totalSaleAmount || 0),
            0,
          ),
          conversion: Object.values(group),
        };
      }),
    );
    // console.log('groupedByCurrency', groupedByCurrency);
    const sortedData = groupedByCurrency.sort((a, b) => {
      const totalA = a.conversion.reduce(
        (sum, conv) => sum + (conv.totalSaleAmount || 0),
        0,
      );
      const totalB = b.conversion.reduce(
        (sum, conv) => sum + (conv.totalSaleAmount || 0),
        0,
      );
      return totalB - totalA; // Sort in descending order
    });
    return sortedData;
  }

  async getMyQuestRankList(
    userId: string,
    startDate?: string,
    endDate?: string,
  ) {
    if (!(await this.store().userExists(userId))) {
      throw new UnauthorizedException('User not found');
    }
    const conversion = await this.getQuestRankList(startDate, endDate, userId);
    const myConversion = conversion.find((item) => item.user_id === userId);
    return {
      ...myConversion,
      rank: conversion.findIndex((item) => item.user_id === userId) + 1,
    };
  }

  async getQuestRankListOfPoint(
    startDate: string,
    endDate: string,
    userId?: string,
  ) {
    // Reward-model branch (L1): task_v2 awards use conversion_id: 0 and are
    // dropped by the legacy $lookup/$unwind. Route them through the ledger
    // prefix path. legacy_v1 stays on the APPEND-ONLY aggregation below —
    // do not refactor that body; it feeds frozen payout manifests.
    const coveringQuest = (await this.findPublishedQuestCoveringRange(
      startDate,
      endDate,
    )) as (Partial<Quest> & { _id?: unknown; reward_model?: string }) | null;
    if (
      coveringQuest &&
      this.questProvisionalScore?.shouldServeProjection(coveringQuest)
    ) {
      return this.questProvisionalScore.leaderboard(coveringQuest, userId);
    }
    if (
      coveringQuest &&
      effectiveQuestRewardModel(coveringQuest.reward_model) === 'task_v2'
    ) {
      return this.getTaskV2QuestRankListOfPoint(
        String(coveringQuest._id),
        userId,
      );
    }

    if (!coveringQuest) {
      // A miss here is usually a date seam, not an absent quest: the route
      // carries Bangkok day strings and this path degrades to the legacy
      // aggregation, which serves a different number than the quest's own
      // scoring projection. Say it out loud — the fallback used to be silent.
      this.logger.warn(
        `quest_leaderboard_covering_quest_miss start=${startDate} end=${endDate}`,
      );
    }

    const extraOffer = await this.getQuestExtraPointTasksForRange(
      startDate,
      endDate,
    );

    const { extraPointReference, pointsList, addPointSocial } =
      (await this.store().findLegacyQuestRankParts({
        startDate,
        endDate,
        extraOffer,
        userId,
      })) as {
        extraPointReference: Array<Record<string, any>>;
        pointsList: Array<Record<string, any>>;
        addPointSocial: Array<Record<string, any>>;
      };
    // แปลง pointsList เป็น Map เพื่อให้ค้นหา User ได้ไวขึ้น (O(1))
    const pointsMap = new Map();
    // console.log('point', addPointSocial);
    pointsList.forEach((p) => pointsMap.set(p._id.toString(), p));

    // วนลูปรายชื่อคนที่ได้แต้ม Referral
    extraPointReference.forEach((ref) => {
      const userIdStr = ref._id.toString();

      if (pointsMap.has(userIdStr)) {
        // กรณีที่ 1: User มีอยู่ใน pointsList อยู่แล้ว -> เอาแต้มบวกเพิ่มเข้าไป
        const existingUser = pointsMap.get(userIdStr);
        existingUser.point += ref.totalExtraPoints;
        existingUser.extra_point_referral = ref.totalExtraPoints; // เก็บ record ไว้ว่าได้แต้ม referral เท่าไหร่
      } else {
        // กรณีที่ 2: User ไม่เคยมีใน pointsList เลย (ได้แต่แต้ม Referral อย่างเดียว) -> เพิ่มข้อมูลใหม่เข้าไปเลย
        const newUserObj = {
          _id: ref._id,
          user_id: ref._id,
          username: ref.user.username, // ได้มาจาก $lookup ใน extraPointReference
          email: ref.user.email,
          point: ref.totalExtraPoints, // คะแนนรวมมีแค่จาก referral
          extra_point_referral: ref.totalExtraPoints,
          conversion: [], // ไม่มีประวัติการซื้อ
          extra_point_received: 0,
          bonus_over_300_received: 0,
          // The social loop below adds the social points to this row.
          point_social_reward: 0,
        };

        pointsList.push(newUserObj); // ดันใส่ Array หลัก
        pointsMap.set(userIdStr, newUserObj);
      }
    });

    addPointSocial.forEach((social) => {
      const userIdStr = social._id.toString();
      if (pointsMap.has(userIdStr)) {
        const existingUser = pointsMap.get(userIdStr);
        existingUser.point += social.totalAddPointSocial;
        existingUser.point_social_reward = social.totalAddPointSocial; // เก็บ record ไว้ว่าได้แต้มจาก Social Reward เท่าไหร่
      } else {
        const newUserObj = {
          _id: social._id,
          user_id: social._id,
          username: social.username,
          email: social.email,
          point: social.totalAddPointSocial, // คะแนนรวมมีแค่จาก Social Reward
          extra_point_referral: 0,
          conversion: [], // ไม่มีประวัติการซื้อ
          extra_point_received: 0,
          bonus_over_300_received: 0,
          point_social_reward: social.totalAddPointSocial,
        };

        pointsList.push(newUserObj);
      }
    });

    // 4. 🟢 จัดเรียงคะแนน (Sort) ใหม่ทั้งหมด จากมากไปน้อย
    // Mongo does not promise a stable order for equal-score aggregation rows.
    // The legacy reward evidence generator reads this list twice and hashes
    // the rank slice, so an explicit immutable identity tie-breaker prevents
    // false snapshot drift without changing anybody's points. Funded ties
    // remain a hard refuse in legacy-reward-evidence-generator.
    pointsList.sort((a, b) => {
      const pointOrder = Number(b.point) - Number(a.point);
      if (pointOrder !== 0) return pointOrder;

      const aUserId = String(a.user_id ?? a._id);
      const bUserId = String(b.user_id ?? b._id);
      if (aUserId === bUserId) return 0;
      return aUserId < bUserId ? -1 : 1;
    });

    return pointsList;
  }

  /**
   * getQuestRankListOfPoint(startDate, endDate) for the customer reads, reused
   * for QUEST_RANGE_BOARD_TTL_MS. The rows are frozen because every caller
   * shares them; callers build their own response objects from them.
   */
  private questRangeBoard(
    startDate: string,
    endDate: string,
  ): Promise<QuestRangeBoard> {
    // Every caller here is a customer read, the public check-points route
    // among them: only whole-day windows within the bound reach the
    // aggregation (or the cache).
    assertQuestRangeWindow(startDate, endDate);
    const key = JSON.stringify([startDate, endDate]);
    const now = Date.now();
    const cached = this.questRangeBoards.get(key);
    if (cached && cached.expiresAt > now) {
      // Re-insert so the boards being polled stay at the recent end.
      this.questRangeBoards.delete(key);
      this.questRangeBoards.set(key, cached);
      return cached.board;
    }

    for (const [entryKey, entry] of this.questRangeBoards) {
      if (entry.expiresAt <= now) this.questRangeBoards.delete(entryKey);
    }
    if (this.questRangeBoards.size >= QUEST_RANGE_BOARD_MAX_ENTRIES) {
      // Map iteration is insertion order: the first key is least recently read.
      const oldest = this.questRangeBoards.keys().next().value;
      if (oldest !== undefined) this.questRangeBoards.delete(oldest);
    }

    const entry = {
      board: this.getQuestRankListOfPoint(startDate, endDate).then(
        (rows): QuestRangeBoard =>
          Object.freeze(rows.map((row) => Object.freeze(row))),
      ),
      expiresAt: now + QUEST_RANGE_BOARD_TTL_MS,
    };
    this.questRangeBoards.set(key, entry);
    entry.board.then(
      () => {
        entry.expiresAt = Date.now() + QUEST_RANGE_BOARD_TTL_MS;
      },
      () => {
        if (this.questRangeBoards.get(key) === entry) {
          this.questRangeBoards.delete(key);
        }
      },
    );
    return entry.board;
  }

  // Public leaderboard projection of getQuestRankListOfPoint. SECURITY
  // (prod-readiness F1): the `check-points` route is unauthenticated, so its
  // rows must never expose PII (`email`) or per-user merchant purchase history
  // (`unique_merchants` / `conversion`). Only leaderboard/rank fields are
  // returned — the exact set the customer quest mappers read. Admin analytics
  // (getSpacialPointNextRound, get-quest-all) keep the full shape via
  // getQuestRankListOfPoint directly.
  // Reward-model awareness is inherited from getQuestRankListOfPoint (L1).
  async getPublicQuestLeaderboard(startDate: string, endDate: string) {
    const rows = await this.questRangeBoard(startDate, endDate);
    return rows.map((row, index) =>
      this.toPublicQuestLeaderboardRow(row, index),
    );
  }

  /**
   * The live quest with this id, or a 404. Same visibility rule as
   * `quests-live`, so a closed or scheduled quest cannot be probed by id.
   */
  private async findLiveQuestById(id: string) {
    if (!Types.ObjectId.isValid(id)) {
      throw new HttpException('Invalid quest id', 400);
    }
    const quest = await this.store().findLiveQuestById(id, new Date());
    if (!quest) {
      throw new HttpException('Quest not found', 404);
    }
    return quest as Partial<Quest> & { _id?: unknown; reward_model?: string };
  }

  /**
   * Rank rows for ONE named quest.
   *
   * The range-addressed reads resolve "the quest covering these dates" and are
   * pinned to GGQ, because a sponsor quest covering the same dates is usually
   * newer and would take the monthly campaign's board. Naming the quest removes
   * the ambiguity, which is what the quest chooser needs.
   *
   * The legacy_v1 refusal below is not a missing feature, it is the data model:
   * a legacy Point row carries a user, an amount and a time, and NO quest. Two
   * quests running over the same dates therefore share one pool of points by
   * construction, and there is no filter that can separate them. Serving the
   * range board here would print the monthly campaign's numbers under a
   * sponsor's name. task_v2 anchors every award to `quest:<id>:task:…`, which is
   * what makes a per-quest board possible at all.
   */
  private async questRankRowsForQuest(
    quest: Partial<Quest> & { _id?: unknown; reward_model?: string },
    userId?: string,
  ) {
    if (this.questProvisionalScore?.shouldServeProjection(quest)) {
      return this.questProvisionalScore.leaderboard(quest, userId);
    }
    if (effectiveQuestRewardModel(quest.reward_model) === 'task_v2') {
      return this.getTaskV2QuestRankListOfPoint(String(quest._id), userId);
    }
    if (normalizeQuestType((quest as any).quest_type) === 'sponsor') {
      throw new HttpException(
        'This quest scores on legacy_v1, which counts points by date and cannot separate quests that overlap. Set reward_model=task_v2 to give it a leaderboard of its own.',
        409,
      );
    }
    return this.getQuestRankListOfPoint(
      this.formatQuestDate((quest as any).start_date),
      this.formatQuestDate((quest as any).end_date),
      userId,
    );
  }

  /** Public, PII-stripped leaderboard for one named quest. */
  async getQuestLeaderboardForQuest(questId: string) {
    const quest = await this.findLiveQuestById(questId);
    const rows = await this.questRankRowsForQuest(quest);
    return rows.map((row: Record<string, any>, index: number) =>
      this.toPublicQuestLeaderboardRow(row, index),
    );
  }

  /**
   * The signed-in customer's own bundle for one named quest: the same
   * PII-stripped board plus where they stand in it, off one snapshot.
   */
  async getQuestLiveRankBundleForQuest(userId: string, questId: string) {
    if (!Types.ObjectId.isValid(userId)) {
      throw new UnauthorizedException('User not found');
    }
    if (!(await this.store().userExists(userId))) {
      throw new UnauthorizedException('User not found');
    }
    const quest = await this.findLiveQuestById(questId);
    const rows = await this.questRankRowsForQuest(quest);
    const leaderboard = rows.map((row: Record<string, any>, index: number) =>
      this.toPublicQuestLeaderboardRow(row, index),
    );
    // Found on the source rows: the public projection carries no member id.
    const rankIndex = rows.findIndex(
      (row: Record<string, any>) => row.user_id?.toString() === userId,
    );
    return {
      leaderboard,
      my_rank:
        rankIndex >= 0
          ? { ...leaderboard[rankIndex], rank: rankIndex + 1 }
          : { rank: 0 },
    };
  }

  /**
   * One authenticated customer read for the visible live Quest route. Keeping
   * leaderboard + My Rank on the same immutable projection snapshot lets the
   * app poll every 30 seconds and refresh on foreground without doubling its
   * rank-related HTTP request budget. The leaderboard remains PII-stripped.
   */
  async getQuestLiveRankBundle(
    userId: string,
    startDate: string,
    endDate: string,
  ) {
    if (!Types.ObjectId.isValid(userId)) {
      throw new UnauthorizedException('User not found');
    }
    if (!(await this.store().userExists(userId))) {
      throw new UnauthorizedException('User not found');
    }

    const rows = await this.questRangeBoard(startDate, endDate);
    const leaderboard = rows.map((row, index) =>
      this.toPublicQuestLeaderboardRow(row, index),
    );
    // Found on the source rows: the public projection carries no member id.
    const rankIndex = rows.findIndex(
      (row) => row.user_id?.toString() === userId,
    );
    return {
      leaderboard,
      my_rank:
        rankIndex >= 0
          ? { ...leaderboard[rankIndex], rank: rankIndex + 1 }
          : { rank: 0 },
    };
  }

  // Reward-model awareness is inherited from getQuestRankListOfPoint (L1).
  async getMyQuestRankListOfPoint(
    userId: string,
    startDate: string,
    endDate: string,
  ) {
    if (!(await this.store().userExists(userId))) {
      throw new UnauthorizedException('User not found');
    }
    const conversion = await this.questRangeBoard(startDate, endDate);
    const rank =
      conversion.findIndex((item) => item.user_id?.toString() === userId) + 1;
    const myConversion = conversion.find((item) => {
      return item.user_id?.toString() === userId;
    });
    return {
      ...myConversion,
      rank,
    };
  }

  /**
   * No member ObjectId leaves in this row. GET /user/referrer/:code still
   * resolves a raw ObjectId to that member's unmasked username and avatar, so
   * an id here would undo the name masking for anyone who can read the board.
   * `_id` stays only as a list key: the 1-based rank, unique within one
   * response and meaningless outside it.
   */
  private toPublicQuestLeaderboardRow(row: Record<string, any>, index: number) {
    return {
      _id: `rank-${index + 1}`,
      username: publicLeaderboardName(row.username, row.user_id ?? row._id),
      point: row.point ?? 0,
      extra_point_received: row.extra_point_received ?? 0,
      extra_point_referral: row.extra_point_referral ?? 0,
      point_social_reward: row.point_social_reward ?? 0,
      bonus_over_300_received: row.bonus_over_300_received ?? 0,
    };
  }

  /**
   * Pinned to GGQ. Both callers are money-path — the public leaderboard and
   * the frozen payout manifest — and both take the newest quest covering the
   * range. A sponsor quest covering the same dates would usually be newer, so
   * an unpinned lookup would hand the monthly campaign's leaderboard and
   * payout to a sponsor quest. Sponsor leaderboards are resolved by quest id,
   * never by date range.
   */
  private async findPublishedQuestCoveringRange(
    startDate: string,
    endDate: string,
  ) {
    return this.store().findPublishedQuestCoveringRange(startDate, endDate);
  }

  private async getTaskV2QuestRankListOfPoint(
    questId: string,
    userId?: string,
  ) {
    return this.store().findTaskV2QuestRankRows(questId, userId) as Promise<
      any[]
    >;
  }

  private questTaskOfferObjectId(
    task: Partial<QuestTask> | any,
  ): Types.ObjectId | null {
    const raw = task?.offer?._id ?? task?.offer;
    if (!raw) return null;
    const value =
      raw instanceof Types.ObjectId ? raw.toHexString() : String(raw);
    return Types.ObjectId.isValid(value) ? new Types.ObjectId(value) : null;
  }

  private normalizeQuestAudience(
    value: unknown,
    options: { requireCanonicalTierIds?: boolean } = {},
  ): QuestAudience {
    const audience = value as { kind?: unknown; tier_ids?: unknown[] } | null;
    if (!audience || audience.kind === 'all') return { kind: 'all' };
    if (audience.kind !== 'membership_tiers') {
      throw new HttpException('Quest audience is invalid', 400);
    }
    const tierIds = [
      ...new Set(
        (audience.tier_ids ?? [])
          .map((tier) => String(tier).trim().toLowerCase())
          .filter(Boolean),
      ),
    ];
    if (tierIds.length === 0) {
      throw new HttpException(
        'Quest membership-tier audience requires at least one tier',
        400,
      );
    }
    if (
      options.requireCanonicalTierIds &&
      tierIds.some((tierId) => !/^[a-f0-9]{24}$/.test(tierId))
    ) {
      throw new BadRequestException({
        code: 'QUEST_MEMBERSHIP_TIER_ID_INVALID',
        message:
          'Quest membership tiers must use canonical membership tier IDs. Reload the tier list and try again.',
      });
    }
    return { kind: 'membership_tiers', tier_ids: tierIds.sort() };
  }

  private async assertActiveMembershipAudienceTiers(
    audience: QuestAudience,
    session?: unknown,
  ): Promise<void> {
    if (audience.kind !== 'membership_tiers') return;
    const activeIds = new Set(
      await this.store().findActiveMembershipTierIds(
        audience.tier_ids,
        session,
      ),
    );
    const unavailable = audience.tier_ids.filter(
      (tierId) => !activeIds.has(tierId),
    );
    if (unavailable.length > 0) {
      throw new BadRequestException({
        code: 'QUEST_MEMBERSHIP_TIERS_UNAVAILABLE',
        message:
          'A member group you chose is no longer available. Reload the list.',
        tier_ids: unavailable,
      });
    }
  }

  private normalizeQuestRewardCaps(value: unknown): QuestRewardCaps {
    const caps = (value ?? {}) as {
      max_awards_per_user?: unknown;
      max_referrals_per_user?: unknown;
    };
    const normalize = (raw: unknown, field: string) => {
      if (raw === undefined || raw === null || raw === '') return null;
      const amount = Number(raw);
      if (!Number.isSafeInteger(amount) || amount < 1 || amount > 1_000_000) {
        throw new HttpException(`${field} must be a positive integer`, 400);
      }
      return amount;
    };
    return {
      max_awards_per_user: normalize(
        caps.max_awards_per_user,
        'max_awards_per_user',
      ),
      max_referrals_per_user: normalize(
        caps.max_referrals_per_user,
        'max_referrals_per_user',
      ),
    };
  }

  private assertRewardModelSupportsEligibilityConfig(
    rewardModel: 'legacy_v1' | 'task_v2',
    audience: QuestAudience,
    rewardCaps: QuestRewardCaps,
  ): void {
    if (
      rewardModel !== 'legacy_v1' ||
      (audience.kind === 'all' &&
        rewardCaps.max_awards_per_user === null &&
        rewardCaps.max_referrals_per_user === null)
    ) {
      return;
    }
    throw new BadRequestException({
      code: 'QUEST_LEGACY_ADVANCED_CONFIG_UNSUPPORTED',
      message:
        'legacy_v1 supports only audience.kind=all with null reward caps. Set reward_model=task_v2 for membership audiences or per-user reward caps.',
    });
  }

  private taskV2EconomicCommitFence(
    questId: string,
    quest: Partial<Quest> | Record<string, unknown>,
    nextStartDate?: Date,
    nextEndDate?: Date,
  ): QuestEconomicCommitFence {
    if (!this.questTaskStateInspector) {
      throw new HttpException(
        {
          code: QUEST_TASK_STATE_INSPECTOR_UNAVAILABLE,
          message:
            'Quest task state cannot be inspected safely. Try again after the task engine is available.',
        },
        503,
      );
    }
    return (commit) =>
      this.questTaskStateInspector!.withTaskConfigEditFence(
        questId,
        async (state: QuestTaskStateInspection, session: unknown) => {
          const now = new Date();
          const currentStart = new Date((quest as any).start_date);
          const nextStart = nextStartDate ?? currentStart;
          const hasStarted =
            Number.isNaN(currentStart.getTime()) || currentStart <= now;
          const nextWindowHasStarted =
            Number.isNaN(nextStart.getTime()) || nextStart <= now;
          const hasEffect = Boolean(
            (quest as any).task_v2_state_frozen_at ||
            state.has_outbox ||
            state.has_progress ||
            state.has_award,
          );
          if (hasStarted || nextWindowHasStarted || hasEffect) {
            throw new ConflictException({
              code: QUEST_TASK_CONFIG_FROZEN,
              message:
                'Quest economics are frozen after start or progress. Create a new revision with a future window.',
            });
          }
          return commit(state, session as never);
        },
        {
          start_at:
            nextStartDate ??
            new Date((quest as Record<string, any>).start_date),
          end_at:
            nextEndDate ?? new Date((quest as Record<string, any>).end_date),
        },
      );
  }

  private canonicalQuestTasksForRead(
    quest: Partial<Quest> | Record<string, any>,
  ): CanonicalQuestTask[] {
    const questId = String((quest as any)?._id ?? 'unknown-quest');
    return ((quest as any)?.tasks ?? []).map((task: any) =>
      canonicalizeStoredQuestTask(questId, task, (quest as any)?.reward_model),
    ) as CanonicalQuestTask[];
  }

  private withCanonicalQuestTasks<T extends Record<string, any>>(quest: T): T {
    return {
      ...quest,
      reward_model: effectiveQuestRewardModel(quest.reward_model),
      config_revision: Number(quest.config_revision ?? 0),
      timezone: quest.timezone ?? QUEST_TIMEZONE,
      audience: this.normalizeQuestAudience(quest.audience),
      reward_caps: this.normalizeQuestRewardCaps(quest.reward_caps),
      tasks: this.canonicalQuestTasksForRead(quest),
    };
  }

  private async normalizeQuestTasks(
    quest: Partial<Quest> | Record<string, any>,
    payload: UpdateQuestTasksDto,
    rewardModel: 'legacy_v1' | 'task_v2',
  ): Promise<NormalizedQuestTask[]> {
    const rawTasks = (payload.tasks ?? []) as Array<Record<string, any>>;
    const seenOffers = new Set<string>();
    const seenTaskKeys = new Set<string>();
    const existingTaskKeys = new Set(
      this.canonicalQuestTasksForRead(quest).map((task) => task.task_key),
    );
    const existingTasksByKey = new Map(
      this.canonicalQuestTasksForRead(quest).map((task) => [
        task.task_key,
        task,
      ]),
    );
    const reusableBrandOffersByTaskKey = new Map<
      string,
      { _id: Types.ObjectId; offer_id: number; merchant_id: number }
    >();
    const brandOfferIds = rawTasks.flatMap((task) => {
      const taskType =
        task.task_type ??
        (rewardModel === 'legacy_v1' ? 'brand_purchase' : undefined);
      if (taskType !== 'brand_purchase') return [];
      if (!Types.ObjectId.isValid(task.offer)) {
        throw new HttpException('Invalid quest task offer id', 400);
      }
      const offerId = String(task.offer);
      if (seenOffers.has(offerId)) {
        throw new HttpException('This brand is already in the list.', 400);
      }
      seenOffers.add(offerId);
      const requestedKey = task.task_key ? String(task.task_key) : '';
      const existing = requestedKey
        ? existingTasksByKey.get(requestedKey)
        : undefined;
      const existingBrand =
        existing?.task_type === 'brand_purchase' ? existing : undefined;
      const existingOfferId = existingBrand
        ? this.questTaskOfferObjectId(existingBrand)
        : null;
      const existingOfferProviderId = Number(existingBrand?.offer_id);
      const existingMerchantId = Number(existingBrand?.merchant_id);
      const preservesStoredIdentity = Boolean(
        existingBrand &&
        existingOfferId?.equals(new Types.ObjectId(offerId)) &&
        Number(existingBrand?.points) ===
          Number(task.points ?? task.extra_point) &&
        (existing.enabled !== false) === (task.enabled ?? true) &&
        Number.isSafeInteger(existingOfferProviderId) &&
        Number.isSafeInteger(existingMerchantId) &&
        (task.offer_id === undefined ||
          Number(task.offer_id) === existingOfferProviderId) &&
        (task.merchant_id === undefined ||
          Number(task.merchant_id) === existingMerchantId),
      );
      if (preservesStoredIdentity && existingOfferId) {
        reusableBrandOffersByTaskKey.set(requestedKey, {
          _id: existingOfferId,
          offer_id: existingOfferProviderId,
          merchant_id: existingMerchantId,
        });
        return [];
      }
      return [new Types.ObjectId(offerId)];
    });

    const offers =
      brandOfferIds.length === 0
        ? []
        : await this.store().findActiveOffersByIds(
            brandOfferIds.map((id) => id.toHexString()),
          );
    const offersById = new Map(
      (offers as any[]).map((offer) => [String(offer._id), offer]),
    );
    if (offersById.size !== brandOfferIds.length) {
      throw new HttpException(
        "This brand can't be used in a quest right now. Remove it.",
        400,
      );
    }

    return rawTasks.map((task, index) => {
      const taskType =
        task.task_type ??
        (rewardModel === 'legacy_v1' ? 'brand_purchase' : undefined);
      if (
        taskType !== 'brand_purchase' &&
        taskType !== 'friend_referral' &&
        taskType !== 'spend_target'
      ) {
        throw new HttpException('Quest task_type is invalid', 400);
      }
      if (rewardModel === 'legacy_v1' && taskType !== 'brand_purchase') {
        throw new HttpException(
          'legacy_v1 quests support only brand_purchase tasks',
          400,
        );
      }

      const points = Number(task.points ?? task.extra_point);
      if (!Number.isSafeInteger(points) || points < 1 || points > 10000) {
        throw new HttpException('Points must be between 1 and 10,000.', 400);
      }

      const requestedKey = task.task_key ? String(task.task_key) : '';
      if (requestedKey && !existingTaskKeys.has(requestedKey)) {
        throw new HttpException(
          'Quest task task_key is server-owned and does not belong to this quest',
          400,
        );
      }
      let taskKey = requestedKey || newQuestTaskKey();
      if (seenTaskKeys.has(taskKey)) {
        throw new HttpException('Quest tasks cannot duplicate task_key', 400);
      }
      seenTaskKeys.add(taskKey);

      const wordingEn =
        String(task.wording_en ?? '').trim() ||
        String(task.wording ?? '').trim();
      const wordingTh = String(task.wording_th ?? '').trim();
      if (!wordingEn && !wordingTh) {
        throw new HttpException(
          'Each task needs wording in English or Thai.',
          400,
        );
      }
      const common = {
        task_key: taskKey,
        task_type: taskType,
        points,
        sort_order: index,
        enabled: task.enabled ?? true,
        wording: wordingEn || wordingTh,
        wording_en: wordingEn,
        wording_th: wordingTh,
        notes: String(task.notes ?? '').trim(),
      };

      let normalized: NormalizedQuestTask;
      if (taskType === 'brand_purchase') {
        const offer =
          reusableBrandOffersByTaskKey.get(requestedKey) ??
          offersById.get(String(task.offer));
        const offerId = Number(offer?.offer_id);
        const merchantId = Number(offer?.merchant_id);
        if (
          !Number.isSafeInteger(offerId) ||
          !Number.isSafeInteger(merchantId)
        ) {
          throw new HttpException(
            'Selected offer is missing provider or merchant identity',
            400,
          );
        }
        normalized = {
          ...common,
          task_type: 'brand_purchase',
          offer: new Types.ObjectId(String(offer._id)),
          offer_id: offerId,
          merchant_id: merchantId,
          extra_point: points,
        };
      } else if (taskType === 'friend_referral') {
        if (
          task.completion_rule !== 'account_created' &&
          task.completion_rule !== 'first_earning_conversion'
        ) {
          throw new HttpException(
            'Quest referral completion_rule is invalid',
            400,
          );
        }
        normalized = {
          ...common,
          task_type: 'friend_referral',
          completion_rule: task.completion_rule,
        };
      } else {
        const target = Number(task.target_thb_minor);
        if (
          task.spend_scope !== 'any_shop_via_ggc' ||
          !Number.isSafeInteger(target) ||
          target < 1
        ) {
          throw new HttpException('Quest spend target is invalid', 400);
        }
        normalized = {
          ...common,
          task_type: 'spend_target',
          spend_scope: 'any_shop_via_ggc',
          target_thb_minor: target,
        };
      }

      const existing = requestedKey
        ? existingTasksByKey.get(requestedKey)
        : undefined;
      if (
        existing &&
        hasQuestTaskIdentityChange(
          existing as unknown as Record<string, unknown>,
          normalized as unknown as Record<string, unknown>,
        )
      ) {
        taskKey = newQuestTaskKey();
        normalized.task_key = taskKey;
      }
      return normalized;
    });
  }

  /**
   * #2819 (owner decision D1): referral points come from ONE task, capped per
   * inviter, reversing #2538.
   *
   * One task: two would each pay for the same friend — the once-per-pair fence
   * in the award path carries no task key, while the award rows are keyed by
   * task — so a referral-only quest padded to the five-task minimum with extra
   * referral tasks multiplied every friend's points. A switched-off task pays
   * nothing and is left alone, so the operator can keep an old one parked.
   *
   * Capped: the board pays prizes by rank, so an uncapped referral task lets
   * cheap sign-ups buy rank. The award path refuses to pay a referral on a
   * quest without a cap, so this is where the operator hears about it rather
   * than at the first silent refusal.
   *
   * Only an ECONOMIC save reaches this, after the mutation policy has let it
   * through (review C4). Wording never moves what a quest pays, and an ended
   * quest's economics are refused by the settlement freeze, whose reason is
   * the one that applies. Before start the rules hold for any economic save,
   * because the cap can still be set. Once running, the cap is frozen with the
   * other campaign terms (QuestEconomicMutationPolicy,
   * touches_non_task_economics), so a quest stored before these rules could
   * never comply; there they judge only a referral term this save adds or
   * reprices. Taking a referral task away, or switching it off, only ever pays
   * less and is never refused.
   */
  private assertReferralTermsSaveable(input: {
    currentCaps: unknown;
    currentTasks: ReadonlyArray<Record<string, unknown>>;
    nextCaps: QuestRewardCaps;
    nextTasks: ReadonlyArray<Record<string, unknown>>;
    questStarted: boolean;
  }): void {
    if (
      input.questStarted &&
      !addsOrChangesReferralTerms(
        { caps: input.currentCaps, tasks: input.currentTasks },
        { caps: input.nextCaps, tasks: input.nextTasks },
      )
    ) {
      return;
    }
    const referralTasks = enabledReferralTaskCount(input.nextTasks);
    if (referralTasks > 1) {
      throw new BadRequestException({
        code: 'QUEST_REFERRAL_TASK_DUPLICATE',
        message:
          'A quest can have only one friend referral task. Remove the extra one or switch it off.',
      });
    }
    if (
      referralTasks > 0 &&
      !isPositiveReferralCap(input.nextCaps.max_referrals_per_user)
    ) {
      throw new BadRequestException({
        code: 'QUEST_REFERRAL_CAP_REQUIRED',
        message:
          'A friend referral task needs a limit on how many friends each member can score. Set max_referrals_per_user to 1 or more, or switch the referral task off.',
      });
    }
  }

  private normalizeQuestRewards(
    payload: UpdateQuestRewardsDto,
  ): NormalizedQuestReward[] {
    const seenRanks = new Set<number>();

    return [...(payload.rewards ?? [])]
      .map((item) => {
        const rank = Number(item.rank);
        const reward = Number(item.reward);
        const currency = (item.currency?.trim() || 'THB').toUpperCase();

        if (!Number.isInteger(rank) || rank < 1 || rank > 100) {
          throw new HttpException(
            'Prize place must be between 1 and 100.',
            400,
          );
        }
        if (!Number.isFinite(reward) || reward < 0 || reward > 1000000) {
          throw new HttpException(
            'Prize amount must be between 0 and 1,000,000.',
            400,
          );
        }
        if (!currency || currency.length > 12) {
          throw new HttpException("That currency isn't supported.", 400);
        }
        if (seenRanks.has(rank)) {
          throw new HttpException(
            'Two prizes have the same place. Change one.',
            400,
          );
        }
        seenRanks.add(rank);

        return { rank, reward, currency };
      })
      .sort((a, b) => a.rank - b.rank);
  }

  private normalizeQuestRewardDistribution(
    payload: Partial<UpdateQuestRewardsDto>,
    quest: Partial<Quest> | any,
  ): NormalizedQuestRewardDistribution {
    const mode = (payload.reward_distribution_mode ||
      quest?.reward_distribution_mode ||
      'campaign_end') as QuestRewardDistributionMode;

    if (!['manual', 'campaign_end', 'after_days'].includes(mode)) {
      throw new HttpException('Quest reward distribution mode is invalid', 400);
    }

    const rawDelay =
      mode === 'after_days'
        ? Number(
            payload.reward_distribution_delay_days ??
              quest?.reward_distribution_delay_days ??
              7,
          )
        : 0;

    if (
      !Number.isInteger(rawDelay) ||
      rawDelay < 0 ||
      rawDelay > 365 ||
      (mode === 'after_days' && rawDelay < 1)
    ) {
      throw new HttpException(
        'Quest reward distribution delay must be between 1 and 365 days',
        400,
      );
    }

    const endDate = new Date(quest?.end_date);
    const scheduledAt =
      mode === 'manual' || Number.isNaN(endDate.getTime())
        ? null
        : new Date(endDate.getTime() + rawDelay * 86_400_000);

    return {
      reward_distribution_mode: mode,
      reward_distribution_delay_days: rawDelay,
      reward_distribution_scheduled_at: scheduledAt,
    };
  }

  private formatQuestDate(value: Date | string): string {
    return formatBangkokQuestDate(value);
  }

  private shouldUseLatestAvailableLeaderboardFallback(): boolean {
    return process.env.NODE_ENV !== 'production';
  }

  private questMonthRangeForDate(value: Date | string) {
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return null;

    const start = new Date(
      Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), 1),
    );
    const end = new Date(
      Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 0),
    );

    return {
      startDate: this.formatQuestDate(start),
      endDate: this.formatQuestDate(end),
    };
  }

  private async getLatestAvailableQuestLeaderboardRange() {
    const latestConversionDate =
      await this.store().findLatestPointConversionDate();

    return this.questMonthRangeForDate(latestConversionDate ?? undefined);
  }

  private rewardForRank(
    rewards: Array<Partial<QuestReward>> | undefined,
    rank: number,
  ): NormalizedQuestReward {
    const reward = (rewards ?? []).find((item) => Number(item.rank) === rank);
    return {
      rank,
      reward: Number(reward?.reward ?? 0),
      currency: (reward?.currency || 'THB').toUpperCase(),
    };
  }

  private async mirrorActiveQuestExtraPoints(
    quest: Partial<Quest> | any,
    tasks: NormalizedQuestTask[],
    session?: unknown,
  ) {
    const questStatus =
      quest?.start_date && quest?.end_date
        ? deriveQuestStatus(quest.start_date, quest.end_date)
        : quest?.status;
    if (questStatus !== 'open') {
      return;
    }
    // A quest that pays its own task brands only reads no brand's
    // extra_point, so copying task points onto brands would only leave stale
    // numbers behind. Earlier quests keep the copy they were run with.
    if (questPaysTaskBrandsOnly(quest)) {
      return;
    }

    const previousActiveOfferIds = (quest.tasks ?? [])
      .filter(
        (task: Partial<QuestTask>) =>
          task.enabled !== false &&
          (task.task_type === undefined || task.task_type === 'brand_purchase'),
      )
      .map((task: Partial<QuestTask>) => this.questTaskOfferObjectId(task))
      .filter((id: Types.ObjectId | null): id is Types.ObjectId => Boolean(id));
    const nextActiveTasks = tasks.filter(
      (
        task,
      ): task is Extract<CanonicalQuestTask, { task_type: 'brand_purchase' }> =>
        task.enabled && task.task_type === 'brand_purchase',
    );
    const nextActiveIds = new Set(
      nextActiveTasks.map((task) => String(task.offer)),
    );
    const resetOfferIds = previousActiveOfferIds
      .filter((id) => !nextActiveIds.has(id.toHexString()))
      .map((id) => id.toHexString());

    await this.store().mirrorActiveQuestExtraPoints({
      resetOfferIds,
      activeOfferPoints: nextActiveTasks.map((task) => ({
        offerId: String(task.offer),
        extraPoint: task.extra_point,
      })),
      session,
    });
  }

  private async getQuestExtraPointTasksForRange(
    startDate: string,
    endDate: string,
  ): Promise<Array<{ merchant_id: number; extra_point: number }>> {
    const quest = await this.findPublishedQuestCoveringRange(
      startDate,
      endDate,
    );

    const questTasks = ((quest as any)?.tasks ?? [])
      .filter(
        (task: Partial<QuestTask>) =>
          task.enabled !== false &&
          (task.task_type === undefined ||
            task.task_type === 'brand_purchase') &&
          Number(task.points ?? task.extra_point) > 1 &&
          Number.isFinite(Number(task.merchant_id)),
      )
      .sort(
        (a: Partial<QuestTask>, b: Partial<QuestTask>) =>
          Number(a.sort_order ?? 0) - Number(b.sort_order ?? 0),
      )
      .map((task: Partial<QuestTask>) => ({
        merchant_id: Number(task.merchant_id),
        extra_point: Number(task.points ?? task.extra_point),
      }));

    // task_v2 never takes the Offer fallback, with or without stored tasks.
    if (effectiveQuestRewardModel((quest as any)?.reward_model) === 'task_v2') {
      return questTasks;
    }

    // From the January 2027 GGQ, extra points come only from that month's
    // task brands: a brand's own extra_point never pays.
    // Folded to one entry per merchant at its highest price: the rank
    // aggregation sums every entry, so two tasks naming offers of the same
    // merchant must still pay that merchant once.
    // With no covering quest (a missed lookup, or the gap between GGQs) the
    // range start decides, so a 2027 range never falls back to brand numbers.
    if (
      quest
        ? questPaysTaskBrandsOnly(quest as any)
        : rangeStartPaysTaskBrandsOnly(startDate)
    ) {
      return mergeMerchantPriceCatalogue(questTasks, []);
    }

    // Brands the operator switched off in the Quest editor. The customer
    // catalogue drops the same ids, so what is paid and what is shown stay in
    // step; pricing a hidden brand here would move money for a row nobody saw.
    const hidden = normalizeHiddenBackupOfferIds(
      (quest as any)?.hidden_backup_offer_ids,
    ).map((id) => String(id));
    const offers = await this.store().findLegacyExtraPointOffers(hidden);

    // Overlay, not all-or-nothing: a stored task prices its own merchant and
    // every other qualifying offer keeps paying. The previous rule returned
    // `questTasks` whole whenever it was non-empty, which silently dropped
    // offer merchants no task covered.
    return mergeMerchantPriceCatalogue(
      questTasks,
      offers as unknown as { merchant_id: number; extra_point: number }[],
    );
  }

  async updateQuestTasks(
    id: string,
    payload: UpdateQuestTasksDto,
    actor?: AdminActor,
  ) {
    if (!Types.ObjectId.isValid(id)) {
      throw new HttpException('Invalid quest id', 400);
    }

    const questId = new Types.ObjectId(id);
    const quest = await this.store().findQuestById(id);
    if (!quest) {
      throw new HttpException(
        'This quest no longer exists. Go back to the quest list.',
        404,
      );
    }

    let rewardModel: 'legacy_v1' | 'task_v2';
    try {
      rewardModel = effectiveQuestRewardModel(
        payload.reward_model ?? (quest as any).reward_model,
      );
    } catch (error) {
      throw new HttpException((error as Error).message, 400);
    }
    /*
      A sponsor quest scores per quest, always (founder call 2026-09-02).

      Creation stamps it task_v2, but the reward model is settled again on
      every task-config save — the admin derives it from the task list and can
      arrive at legacy_v1. Letting that through would take a live sponsor
      quest's leaderboard away without anyone touching the leaderboard: legacy
      points record a user, an amount and a time and no quest, so a sponsor
      running alongside the monthly campaign becomes indistinguishable from it.

      Checked before the task-shape rules so the operator reads the reason
      that actually applies rather than "legacy_v1 supports only
      brand_purchase tasks", which is a symptom of this.

      GGQ is untouched: it never overlaps another GGQ, and every quest in the
      catalogue today is legacy_v1.
    */
    if (
      normalizeQuestType((quest as any).quest_type) === 'sponsor' &&
      rewardModel !== 'task_v2'
    ) {
      throw new BadRequestException({
        code: 'QUEST_SPONSOR_REQUIRES_TASK_V2',
        message:
          'A sponsor quest must score per quest. legacy_v1 counts points by date with no quest attached, so it cannot be told apart from a campaign running over the same days. Set reward_model=task_v2.',
      });
    }
    const expectedRevision = Number(payload.expected_config_revision ?? 0);
    const currentRevision = Number((quest as any).config_revision ?? 0);
    if (
      !Number.isSafeInteger(expectedRevision) ||
      expectedRevision < 0 ||
      expectedRevision !== currentRevision
    ) {
      throw new ConflictException({
        code: QUEST_CONFIG_REVISION_CONFLICT,
        message: 'Quest task configuration changed. Reload and try again.',
      });
    }

    let normalizedTasks = await this.normalizeQuestTasks(
      quest as any,
      payload,
      rewardModel,
    );
    const timezone =
      payload.timezone ?? (quest as any).timezone ?? QUEST_TIMEZONE;
    if (timezone !== QUEST_TIMEZONE) {
      throw new HttpException('Quest timezone must be Asia/Bangkok', 400);
    }
    const audience = this.normalizeQuestAudience(
      payload.audience ?? (quest as any).audience,
      { requireCanonicalTierIds: true },
    );
    const rewardCaps = this.normalizeQuestRewardCaps(
      payload.reward_caps ?? (quest as any).reward_caps,
    );
    const currentTasks = this.canonicalQuestTasksForRead(quest as any);
    const globalIdentityChange = hasQuestTaskEconomicChange(
      {
        reward_model: (quest as any).reward_model,
        timezone: (quest as any).timezone,
        audience: (quest as any).audience,
        reward_caps: (quest as any).reward_caps,
        tasks: [],
      },
      {
        reward_model: rewardModel,
        timezone,
        audience,
        reward_caps: rewardCaps,
        tasks: [],
      },
    );
    if (globalIdentityChange) {
      normalizedTasks = normalizedTasks.map((task) => ({
        ...task,
        task_key: newQuestTaskKey(),
      })) as NormalizedQuestTask[];
    }
    // The admin always sends the whole list, like the task list. An absent
    // field therefore means "no backup brand is switched off", not "leave
    // whatever was there" — a merge would make un-hiding impossible.
    const hiddenBackupOfferIds = normalizeHiddenBackupOfferIds(
      payload.hidden_backup_offer_ids,
    );
    const nextConfig = {
      reward_model: rewardModel,
      timezone,
      start_date: (quest as any).start_date,
      end_date: (quest as any).end_date,
      audience,
      reward_caps: rewardCaps,
      tasks: normalizedTasks as unknown as Array<Record<string, unknown>>,
      hidden_backup_offer_ids: hiddenBackupOfferIds,
    };
    assertGoGoPassQuestCompatible({
      ...nextConfig,
      provisional_scoring: (quest as any).provisional_scoring,
    });
    const currentEconomicConfig = {
      reward_model: (quest as any).reward_model,
      timezone: (quest as any).timezone,
      start_date: (quest as any).start_date,
      end_date: (quest as any).end_date,
      audience: (quest as any).audience,
      reward_caps: (quest as any).reward_caps,
      tasks: currentTasks as unknown as Array<Record<string, unknown>>,
      hidden_backup_offer_ids: (quest as any).hidden_backup_offer_ids,
    };
    const economicChange = hasQuestTaskEconomicChange(
      currentEconomicConfig,
      nextConfig,
    );
    /**
     * Did anything OTHER than the task list move?
     *
     * Holding tasks constant and re-running the same comparator isolates the
     * rest of the payload — audience, per-user caps, reward_model, timezone —
     * without restating its normalisation, which is where a hand-rolled diff
     * would drift. A live campaign may edit tasks; those it may not.
     */
    const nonTaskEconomicChange = hasQuestTaskEconomicChange(
      {
        ...currentEconomicConfig,
        tasks: nextConfig.tasks,
        // Held constant alongside `tasks`: switching a backup brand off is a
        // change to the TASK LIST, which a running campaign may make. Leaving
        // it out here would classify it as a campaign-level edit and refuse it
        // for exactly the quests the operator needs to fix.
        hidden_backup_offer_ids: nextConfig.hidden_backup_offer_ids,
      },
      nextConfig,
    );
    const configChange = hasQuestTaskConfigChange(
      {
        reward_model: (quest as any).reward_model,
        timezone: (quest as any).timezone,
        start_date: (quest as any).start_date,
        end_date: (quest as any).end_date,
        audience: (quest as any).audience,
        reward_caps: (quest as any).reward_caps,
        tasks: currentTasks as unknown as Array<Record<string, unknown>>,
        hidden_backup_offer_ids: (quest as any).hidden_backup_offer_ids,
      },
      nextConfig,
    );
    if (!configChange) {
      this.assertRewardModelSupportsEligibilityConfig(
        rewardModel,
        audience,
        rewardCaps,
      );
      return this.adminQuestRecord(quest as any, { canonicalize: true });
    }
    this.assertLegacyPayoutConfigEditable(quest as any, economicChange);
    this.assertRewardModelSupportsEligibilityConfig(
      rewardModel,
      audience,
      rewardCaps,
    );
    const patch = {
      reward_model: rewardModel,
      timezone,
      audience,
      reward_caps: rewardCaps,
      tasks: normalizedTasks,
      hidden_backup_offer_ids: hiddenBackupOfferIds,
    };

    const persist = async (
      state?: {
        has_outbox: boolean;
        has_progress: boolean;
        has_award: boolean;
      },
      session?: unknown,
    ) => {
      const now = new Date();
      if (economicChange) {
        // Task economics, unlike campaign economics, may move while the
        // campaign runs. Before start this defers to the stricter campaign
        // gate; after end_date it still refuses.
        this.questEconomicMutationPolicy.assertTaskEconomicMutationAllowed(
          quest as any,
          state,
          { now, touches_non_task_economics: nonTaskEconomicChange },
        );
      }

      if (audience.kind === 'membership_tiers' && economicChange) {
        await this.assertActiveMembershipAudienceTiers(audience, session);
      }

      if (economicChange) {
        this.assertReferralTermsSaveable({
          currentCaps: (quest as any).reward_caps,
          currentTasks: currentTasks as unknown as Array<
            Record<string, unknown>
          >,
          nextCaps: rewardCaps,
          nextTasks: normalizedTasks as unknown as Array<
            Record<string, unknown>
          >,
          questStarted:
            deriveQuestStatus(
              (quest as any).start_date,
              (quest as any).end_date,
              now,
            ) !== 'scheduled',
        });
      }

      // The "at least 5 tasks" rule lived only in the admin form. The server
      // accepted an empty list, so a quest could go live with nothing to do —
      // GGQ September 2026 started earning with zero stored tasks while the
      // catalogue fallback filled the screen and nothing looked wrong.
      //
      // Five, matching the admin form (operator decision, 1 Sep 2026, revising
      // an earlier call of one). The form and the server previously disagreed:
      // the browser demanded five while the server accepted one, so the form
      // blocked quests the server would have taken. Disabled tasks do not
      // count, since a quest whose every task is switched off is empty to a
      // customer.
      //
      // MIN_TASKS in apps/admin/.../questStepState.ts is the same number and
      // must move with it.
      //
      // Placed last on purpose. Every other check names a specific field the
      // operator set and is the more useful error when both are wrong, so
      // completeness is the final gate before the write rather than the first.
      const enabledTaskCount = normalizedTasks.filter(
        (task) => task.enabled !== false,
      ).length;
      // Three tiers, by where the quest is in its life:
      //   not started -> the full editorial standard applies
      //   running     -> only "do not empty it underneath the entrants"
      //   finished    -> nothing; it is history, and its content is settled
      const questStatus = deriveQuestStatus(
        (quest as any).start_date,
        (quest as any).end_date,
      );
      const minimumTasks =
        questStatus === 'scheduled'
          ? MIN_QUEST_TASKS_BEFORE_START
          : questStatus === 'open'
            ? MIN_QUEST_TASKS_WHILE_LIVE
            : 0;
      if (enabledTaskCount < minimumTasks) {
        throw new BadRequestException(
          minimumTasks === MIN_QUEST_TASKS_BEFORE_START
            ? `A quest needs at least ${minimumTasks} tasks before it starts — you have ${enabledTaskCount}.`
            : 'A running quest must keep at least one task.',
        );
      }

      const startDate = new Date((quest as any).start_date);
      const questStarted =
        Number.isNaN(startDate.getTime()) ||
        startDate.getTime() <= now.getTime();
      const updatedQuest = await this.store().updateQuestTasks({
        questId: questId.toHexString(),
        expectedRevision,
        currentConfigRevisionUndefined:
          (quest as any).config_revision === undefined,
        economicChange,
        questStarted,
        requireDraftPublication: Boolean((quest as any).revision_of),
        requireUnfrozenTaskV2: rewardModel === 'task_v2',
        now,
        patch,
        session,
      });
      if (!updatedQuest) {
        throw new ConflictException({
          code: economicChange
            ? QUEST_TASK_CONFIG_FROZEN
            : QUEST_CONFIG_REVISION_CONFLICT,
          message: economicChange
            ? 'Quest economics became frozen while saving. Reload and create a new revision.'
            : 'Quest task configuration changed. Reload and try again.',
        });
      }

      // #1300 — a MID-CAMPAIGN task economics edit is the case this audit
      // exists for: before start the change is still a draft, and after the
      // window closes the policy refuses outright. Recorded only when the write
      // actually landed, so a lost CAS never leaves a phantom row.
      //
      // appendRequired inside the session on purpose: for a running campaign
      // this is a money-shaped change, and a failed forensic write must abort
      // the mutation rather than let it commit unrecorded.
      const auditStartDate = new Date((quest as any).start_date);
      const campaignWasRunning =
        Number.isNaN(auditStartDate.getTime()) ||
        auditStartDate.getTime() <= now.getTime();
      if (economicChange && campaignWasRunning) {
        const auditInput = {
          actor_type: 'admin' as const,
          actor_id: actor?.id,
          actor_label: actor?.label,
          action: 'quest.tasks.updated_mid_campaign',
          entity_type: 'quest',
          entity_id: String(questId),
          summary: `Quest tasks edited while the campaign was running (${normalizedTasks.length} task(s)).`,
          metadata: {
            config_revision: (updatedQuest as any)?.config_revision,
            task_count: normalizedTasks.length,
            touches_non_task_economics: nonTaskEconomicChange,
          },
        };
        if (session) {
          await this.adminActivity.appendRequired(auditInput, session as never);
        } else {
          await this.adminActivity.append(auditInput);
        }
      }

      await this.mirrorActiveQuestExtraPoints(quest, normalizedTasks, session);
      return this.adminQuestRecord(updatedQuest as any, {
        canonicalize: true,
      });
    };

    if (rewardModel !== 'task_v2') return persist();
    if (!this.questTaskStateInspector) {
      throw new HttpException(
        {
          code: QUEST_TASK_STATE_INSPECTOR_UNAVAILABLE,
          message:
            'Quest task state cannot be inspected safely. Try again after the task engine is available.',
        },
        503,
      );
    }
    return this.questTaskStateInspector.withTaskConfigEditFence(id, persist);
  }

  async updateQuestRewards(
    id: string,
    payload: UpdateQuestRewardsDto,
    actor?: AdminActor,
  ) {
    if (!Types.ObjectId.isValid(id)) {
      throw new HttpException('Invalid quest id', 400);
    }

    const normalizedRewards = this.normalizeQuestRewards(payload);
    // A quest with no prizes still runs and still counts points, so members
    // compete for nothing. The admin form already refuses to advance without a
    // funded prize tier, but that rule lived only in the browser and the
    // server accepted an empty list.
    if (normalizedRewards.length === 0) {
      throw new BadRequestException(
        'A quest needs at least one prize. Add a prize before saving.',
      );
    }
    const questId = new Types.ObjectId(id);
    const quest = await this.store().findQuestById(id);
    if (!quest) {
      throw new HttpException('Quest not found', 404);
    }
    const expectedRevision = Number(payload.expected_config_revision);
    const currentRevision = Number((quest as any).config_revision ?? 0);
    if (
      !Number.isSafeInteger(expectedRevision) ||
      expectedRevision < 0 ||
      expectedRevision !== currentRevision
    ) {
      throw new ConflictException({
        code: QUEST_CONFIG_REVISION_CONFLICT,
        message: 'Quest reward configuration changed. Reload and try again.',
      });
    }
    const rewardDistribution = this.normalizeQuestRewardDistribution(
      payload,
      quest,
    );
    const currentRewards = ((quest as any).rewards ?? [])
      .map((reward: Partial<QuestReward>) => ({
        rank: Number(reward.rank),
        reward: Number(reward.reward),
        currency: String(reward.currency || 'THB').toUpperCase(),
      }))
      .sort(
        (left: NormalizedQuestReward, right: NormalizedQuestReward) =>
          left.rank - right.rank,
      );
    const currentDistribution = this.normalizeQuestRewardDistribution(
      {},
      quest,
    );
    const economicChange =
      JSON.stringify({ rewards: currentRewards, ...currentDistribution }) !==
      JSON.stringify({ rewards: normalizedRewards, ...rewardDistribution });
    if (!economicChange) {
      return this.adminQuestRecord(quest as any, { canonicalize: true });
    }

    let rewardModel: 'legacy_v1' | 'task_v2';
    try {
      rewardModel = effectiveQuestRewardModel((quest as any).reward_model);
    } catch (error) {
      throw new HttpException((error as Error).message, 400);
    }
    this.assertLegacyPayoutConfigEditable(quest as any, economicChange);
    /*
      Once the quest is running, a prize that is ALREADY SAVED is fixed.
      Entrants are competing for the amounts on their screen, and a prize table
      that can still move is a promise that can still be broken.

      This replaced `acknowledge_live_reward_change`, which asked whether the
      operator MEANT to break the promise rather than stopping them — and the
      member whose prize changed never saw the dialog. Adding a rank stays
      allowed: it takes nothing from anyone already competing.
    */
    if (
      deriveQuestStatus((quest as any).start_date, (quest as any).end_date) !==
      'scheduled'
    ) {
      const lockViolation = savedRewardLockViolation(
        currentRewards,
        normalizedRewards,
      );
      if (lockViolation) {
        throw new BadRequestException(lockViolation);
      }
    }
    const persist = async (
      state?: QuestTaskStateInspection,
      session?: unknown,
    ) => {
      const now = new Date();
      // Rewards may move while the campaign runs, but only once the caller
      // acknowledges that entrants are already competing for these amounts.
      this.questEconomicMutationPolicy.assertRewardMutationAllowed(
        quest as any,
        state,
        {
          now,
          acknowledged: Boolean(payload.acknowledge_live_reward_change),
        },
      );
      const rewardStart = new Date((quest as any).start_date);
      const rewardQuestStarted =
        Number.isNaN(rewardStart.getTime()) ||
        rewardStart.getTime() <= now.getTime();
      const updated = await this.store().updateQuestRewards({
        questId: questId.toHexString(),
        expectedRevision,
        currentConfigRevisionUndefined:
          (quest as any).config_revision === undefined,
        rewardQuestStarted,
        requireDraftPublication: Boolean((quest as any).revision_of),
        requireUnfrozenTaskV2: rewardModel === 'task_v2',
        now,
        patch: { rewards: normalizedRewards, ...rewardDistribution },
        session,
      });
      if (!updated) {
        throw new ConflictException({
          code: economicChange
            ? QUEST_TASK_CONFIG_FROZEN
            : QUEST_CONFIG_REVISION_CONFLICT,
          message: economicChange
            ? 'Quest economics became frozen while saving. Reload and create a new revision.'
            : 'Quest reward configuration changed. Reload and try again.',
        });
      }
      if (actor?.id && economicChange) {
        await this.adminActivity.append({
          actor_type: 'admin',
          actor_id: actor.id,
          actor_label: actor.label,
          action: 'quest.rewards.updated',
          entity_type: 'quest',
          entity_id: String(questId),
          summary: 'Updated quest rewards',
          metadata: {
            changes: [
              {
                field: 'rewards',
                from: auditActivityValue(currentRewards),
                to: auditActivityValue(normalizedRewards),
              },
            ],
          },
        });
      }
      return this.adminQuestRecord(updated as any, { canonicalize: true });
    };

    if (rewardModel !== 'task_v2') return persist();
    return this.taskV2EconomicCommitFence(id, quest)(persist);
  }

  async getQuestAdminLeaderboard(
    id: string,
    access: AdminGeoAccess = HQ_ACCESS,
    userId?: string,
  ) {
    if (!Types.ObjectId.isValid(id)) {
      throw new HttpException('Invalid quest id', 400);
    }

    const quest = (await this.store().findQuestByIdForAdminLeaderboard(
      id,
      !isHqCountrySet(access.countrySet),
    )) as any;
    if (!quest) {
      throw new HttpException('Quest not found', 404);
    }
    assertQuestVisible(quest, access);

    const startDate = this.formatQuestDate(quest.start_date);
    const endDate = this.formatQuestDate(quest.end_date);
    let sourceStartDate = startDate;
    let sourceEndDate = endDate;
    let dataSource: 'quest_range' | 'latest_available' = 'quest_range';
    const rewardModel = effectiveQuestRewardModel((quest as any).reward_model);
    // task_v2: rank from this quest's ledger prefix only. Never fall back to
    // a conversion-month range from another (likely legacy) quest.
    let leaderboard: Array<Record<string, unknown>> = [];
    if (!isEmptyCountryAssignment(access.countrySet)) {
      const provisional =
        this.questProvisionalScore?.shouldServeProjection(quest) ?? false;
      leaderboard = provisional
        ? await this.questProvisionalScore!.leaderboard(quest)
        : rewardModel === 'task_v2'
          ? await this.getTaskV2QuestRankListOfPoint(String((quest as any)._id))
          : await this.getQuestRankListOfPoint(startDate, endDate);

      if (
        !provisional &&
        rewardModel !== 'task_v2' &&
        leaderboard.length === 0 &&
        this.shouldUseLatestAvailableLeaderboardFallback()
      ) {
        const latestRange =
          await this.getLatestAvailableQuestLeaderboardRange();
        if (
          latestRange &&
          (latestRange.startDate !== startDate ||
            latestRange.endDate !== endDate)
        ) {
          const latestLeaderboard = await this.getQuestRankListOfPoint(
            latestRange.startDate,
            latestRange.endDate,
          );

          if (latestLeaderboard.length > 0) {
            leaderboard = latestLeaderboard;
            sourceStartDate = latestRange.startDate;
            sourceEndDate = latestRange.endDate;
            dataSource = 'latest_available';
          }
        }
      }
    }

    // Worldwide ranks first. Country tokens only drop out-of-scope PII —
    // they must not re-rank. Minting still uses getQuestRankListOfPoint.
    const ranked = leaderboard.map((row: Record<string, unknown>, index) => {
      const rank = index + 1;
      const reward = this.rewardForRank((quest as any).rewards, rank);
      return {
        rank,
        user_id: String(row.user_id ?? row._id ?? ''),
        username: String(row.username ?? ''),
        email: String(row.email ?? ''),
        point: Number(row.point ?? 0),
        extra_point_received: Number(row.extra_point_received ?? 0),
        extra_point_referral: Number(row.extra_point_referral ?? 0),
        point_social_reward: Number(row.point_social_reward ?? 0),
        bonus_over_300_received: Number(row.bonus_over_300_received ?? 0),
        reward: reward.reward,
        currency: reward.currency,
      };
    });
    const payouts = await this.questRankPayoutIndex(
      String((quest as any)._id),
      ranked,
    );
    const data = ranked.map((row) => {
      if (row.reward <= 0) {
        return {
          ...row,
          payout_status: 'not_funded' as const,
          payout_conversion_id: null,
          payout_conversion_number: null,
        };
      }
      const paid = payouts.get(`${row.rank}:${row.user_id}`);
      return {
        ...row,
        payout_status: paid ? ('paid' as const) : ('unpaid' as const),
        payout_conversion_id: paid?.id ?? null,
        payout_conversion_number: paid?.conversionId ?? null,
      };
    });
    const allowedUserIds = await this.userIdsInMarketScope(
      data.map((row) => row.user_id),
      access,
    );

    const effectiveStatus = this.withEffectiveQuestStatus(quest as any).status;

    const scopedData =
      allowedUserIds === null
        ? data
        : data.filter((row) => allowedUserIds.has(row.user_id));
    const targetUserId = typeof userId === 'string' ? userId.trim() : '';

    return {
      data_source: dataSource,
      empty_range_start_date:
        dataSource === 'latest_available' ? startDate : undefined,
      empty_range_end_date:
        dataSource === 'latest_available' ? endDate : undefined,
      source_start_date: sourceStartDate,
      source_end_date: sourceEndDate,
      quest: {
        _id: String((quest as any)._id),
        start_date: quest.start_date,
        end_date: quest.end_date,
        status: effectiveStatus,
        reward_status: quest.reward_status,
        reward_distribution_mode:
          (quest as any).reward_distribution_mode ?? 'campaign_end',
        reward_distribution_delay_days: Number(
          (quest as any).reward_distribution_delay_days ?? 0,
        ),
        reward_distribution_scheduled_at:
          (quest as any).reward_distribution_scheduled_at ?? null,
        scoring: this.questProvisionalScore?.publicMetadata(quest),
      },
      rewards: [...((quest as any).rewards ?? [])].sort(
        (a: Partial<QuestReward>, b: Partial<QuestReward>) =>
          Number(a.rank ?? 0) - Number(b.rank ?? 0),
      ),
      data: targetUserId
        ? scopedData.filter((row) => row.user_id === targetUserId)
        : scopedData,
    };
  }

  private async questRankPayoutIndex(
    questId: string,
    rows: Array<{ rank: number; user_id: string; reward: number }>,
  ): Promise<Map<string, { id: string; conversionId: number | null }>> {
    const paid = new Map<string, { id: string; conversionId: number | null }>();
    const funded = rows.filter((row) => row.reward > 0 && row.user_id);
    if (funded.length === 0) return paid;

    const conversions = await this.store().findQuestRankPayoutConversions(
      questId,
      funded.map((row) => row.user_id),
    );

    for (const row of funded) {
      let payoutKey: string | null = null;
      try {
        payoutKey = legacyRankPayoutKey(questId, row.user_id, row.rank);
      } catch {
        payoutKey = null;
      }
      const match = conversions.find((conversion) => {
        const userId = String(conversion.user_id ?? '');
        const rank = String(conversion.adv_sub5 ?? '');
        const quest = String(conversion.adv_sub3 ?? '');
        const key = String(conversion.quest_payout_key ?? '');
        if (payoutKey && key === payoutKey) return true;
        return (
          userId === row.user_id &&
          quest === questId &&
          rank === String(row.rank)
        );
      });
      if (match?._id) {
        const conversionId = Number(match.conversion_id);
        paid.set(`${row.rank}:${row.user_id}`, {
          id: String(match._id),
          conversionId: Number.isFinite(conversionId) ? conversionId : null,
        });
      }
    }
    return paid;
  }

  async getQuestTaskDeeplinkSummary(
    id: string,
    access: AdminGeoAccess = HQ_ACCESS,
  ) {
    if (!Types.ObjectId.isValid(id)) {
      throw new HttpException('Invalid quest id', 400);
    }

    const quest = await this.store().findQuestByIdWithOffers(id);
    if (!quest) {
      throw new HttpException('Quest not found', 404);
    }
    assertQuestVisible(quest, access);

    const enabledTasks = ((quest as any).tasks ?? []).filter(
      (task: Partial<QuestTask>) =>
        task.enabled !== false &&
        (task.task_type === undefined || task.task_type === 'brand_purchase'),
    );
    const taskKeys = enabledTasks.map((task: Partial<QuestTask>) => ({
      offer_id: Number(task.offer_id),
      merchant_id: Number(task.merchant_id),
    }));

    if (taskKeys.length === 0) return { data: [] };

    const summaries = await this.store().aggregateDeeplinkSummaries(taskKeys);

    const summaryByKey = new Map(
      summaries.map((row) => [
        `${row._id.offer_id}:${row._id.merchant_id}`,
        row,
      ]),
    );

    return {
      data: enabledTasks
        .sort(
          (a: Partial<QuestTask>, b: Partial<QuestTask>) =>
            Number(a.sort_order ?? 0) - Number(b.sort_order ?? 0),
        )
        .map((task: Partial<QuestTask> | any) => {
          const key = `${task.offer_id}:${task.merchant_id}`;
          const summary = summaryByKey.get(key);
          const offer = task.offer ?? {};
          const offerObjectId =
            offer?._id && Types.ObjectId.isValid(String(offer._id))
              ? String(offer._id)
              : String(task.offer ?? '');
          return {
            offer_id: Number(task.offer_id),
            merchant_id: Number(task.merchant_id),
            offer: offerObjectId,
            offer_name: offer.offer_name_display || offer.offer_name || '',
            extra_point: Number(task.points ?? task.extra_point),
            sort_order: Number(task.sort_order ?? 0),
            tracking_link: offer.tracking_link ?? '',
            customer_path: offerObjectId ? `/shop/${offerObjectId}` : '',
            generated_count: summary?.generated_count ?? 0,
            latest_click: summary?.latest_click ?? null,
            sample_deeplink: summary?.sample_deeplink ?? '',
          };
        }),
    };
  }

  private readonly questCampaignAuditFields = [
    'name',
    'start_date',
    'end_date',
    'description_en',
    'description_th',
    'facebook_post',
    'facebook_page',
    'line',
    'quest_type',
    'status',
  ] as const;

  private async appendQuestCampaignActivity(input: {
    actor?: AdminActor;
    questId: string;
    isCreate: boolean;
    before?: Record<string, unknown> | null;
    after: Record<string, unknown>;
  }): Promise<void> {
    if (!input.actor?.id) return;
    const fields = [...this.questCampaignAuditFields];
    const beforeRow = Object.fromEntries(
      fields.map((field) => [field, input.before?.[field] ?? null]),
    );
    const afterRow = Object.fromEntries(
      fields.map((field) => [field, input.after[field]]),
    );
    const changes = diffActivityFields(beforeRow, afterRow, fields);
    if (changes.length === 0) return;
    await this.adminActivity.append({
      actor_type: 'admin',
      actor_id: input.actor.id,
      actor_label: input.actor.label,
      action: input.isCreate ? 'quest.created' : 'quest.updated',
      entity_type: 'quest',
      entity_id: input.questId,
      summary: summarizeActivityChanges(changes),
      metadata: { changes },
    });
  }

  async createQuest(
    createQuestDto: CreateQuestDto,
    files: QuestBannerFiles = {},
    actor?: AdminActor,
  ) {
    const requestKey = createQuestDto.request_key?.trim();
    if (!requestKey) {
      throw new BadRequestException('request_key is required');
    }
    const expectedRevision = Number(createQuestDto.campaign_revision ?? 0);
    if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 0) {
      throw new BadRequestException(
        'campaign_revision must be zero or greater',
      );
    }
    const expectedConfigRevision = Number(
      createQuestDto.expected_config_revision,
    );
    if (
      !Number.isSafeInteger(expectedConfigRevision) ||
      expectedConfigRevision < 0
    ) {
      throw new BadRequestException(
        'expected_config_revision must be zero or greater',
      );
    }
    const isCreateRequest = !createQuestDto._id;
    // GGQ is the core monthly feature for every member; GoGoPass is a paid
    // add-on for some. This used to call assertGoGoPassQuestCompatible({}) —
    // an EMPTY record, so it inspected nothing and could never pass while
    // entitlements were on. It was an unconditional block wearing the wording
    // of a configuration error ("requires reward_model=task_v2"), naming a
    // setting that exists nowhere in the admin, and it fired BEFORE the
    // helpful QUEST_DIRECT_CREATE_DISABLED message that tells operators to
    // create a revision instead. Direct creation of a quest was impossible.
    //
    // An add-on must not be able to veto the core feature. The three call
    // sites that inspect a REAL quest record (task save, schedule change,
    // revision publish) are unchanged; only the empty-record block is gone.
    const qaMarker = createQuestDto.qa_marker?.trim();
    const qaCleanupNonce = createQuestDto.qa_cleanup_nonce?.trim();
    if (Boolean(qaMarker) !== Boolean(qaCleanupNonce)) {
      throw new BadRequestException(
        'qa_marker and qa_cleanup_nonce must be supplied together',
      );
    }
    if (qaMarker) {
      if (!requestKey.startsWith('quest-media:qa:')) {
        throw new BadRequestException(
          'QA markers require a quest-media:qa command',
        );
      }
      assertQuestMediaQaMutationEnabled();
    }
    if (isCreateRequest && isQuestRevisionWorkflowEnabled() && !qaMarker) {
      throw new ConflictException({
        code: QUEST_DIRECT_CREATE_DISABLED,
        message:
          'Direct Quest creation is disabled while revision workflow is enabled. Create a future revision from an existing Quest.',
      });
    }
    if (isCreateRequest) {
      // Runs before banner validation, media upload, and persistence so a
      // rejected window never commits a campaign the task and reward stages
      // would then refuse to configure.
      this.questEconomicMutationPolicy.assertFutureStartWindow(
        new Date(createQuestDto.start_date),
      );
    }
    const questId = createQuestDto._id
      ? requireObjectId(String(createQuestDto._id), 'quest id')
      : deterministicQuestId(requestKey);

    // One live campaign at a time. Overlap protection previously existed ONLY
    // in the revision preflight, so two quests created from the admin form
    // could both cover the same dates — and because every customer read takes
    // the newest by start_date, the older one would vanish from the app with
    // no error raised anywhere. Checked before media upload and persistence so
    // a rejected window never leaves an orphaned banner in storage.
    // Narrowed to the quest KIND. A sponsor quest buys its own competition
    // and runs alongside the monthly campaign on purpose, so its scope is
    // null and the check is skipped outright rather than run against a filter
    // built to match nothing.
    // The kind is fixed at creation. An EDIT reads the stored kind and
    // ignores whatever the request claims: relabelling a live GGQ as a sponsor
    // quest would exempt it from this very rule, and two GGQs live at once is
    // the silent failure the rule exists to stop.
    // `questId` is minted for a create too, so the create/edit split has to
    // come from `isCreateRequest` — keying on the id would read a stored kind
    // that does not exist yet and land every sponsor create back on GGQ.
    const storedQuestType = isCreateRequest
      ? null
      : await this.store().findStoredQuestType(String(questId));
    const questType = isCreateRequest
      ? normalizeQuestType(
          (createQuestDto as { quest_type?: unknown }).quest_type,
        )
      : normalizeQuestType(storedQuestType);
    const overlapScope = questWindowOverlapScope(questType);
    const overlapping = overlapScope
      ? await this.store().findOverlappingQuest({
          startDate: new Date(createQuestDto.start_date),
          endDate: new Date(createQuestDto.end_date),
          excludeQuestId: String(questId),
          questType,
        })
      : null;
    if (overlapping) {
      throw questWindowOverlapConflict(
        typeof overlapping.name === 'string' ? overlapping.name : null,
      );
    }

    // Validate and decode the complete selected set before media preparation,
    // durable intent creation, object storage, or quest persistence. Banner
    // strings in the request body are never consulted as upload proof.
    const selectedFiles = await validateQuestBannerFiles(
      files,
      isCreateRequest,
    );
    const existingQuest = await this.store().findQuestForCampaignWrite(
      String(questId),
    );
    if (!isCreateRequest && !existingQuest) {
      throw new HttpException('Quest not found', 404);
    }
    const existingQuestRecord = (existingQuest ?? {}) as Record<
      string,
      unknown
    >;
    if (
      qaMarker &&
      !isCreateRequest &&
      String(existingQuestRecord.qa_marker ?? '') !== qaMarker
    ) {
      throw new BadRequestException(
        'QA marker does not own the existing quest',
      );
    }
    const scheduleEconomicChange = Boolean(
      !isCreateRequest &&
      existingQuest &&
      (new Date(existingQuestRecord.start_date as Date | string).getTime() !==
        new Date(createQuestDto.start_date).getTime() ||
        new Date(existingQuestRecord.end_date as Date | string).getTime() !==
          new Date(createQuestDto.end_date).getTime()),
    );
    const socialRewardEconomicChange = Boolean(
      !isCreateRequest &&
      existingQuest &&
      (String(existingQuestRecord.facebook_page ?? '') !==
        String(createQuestDto.facebook_page ?? '') ||
        String(existingQuestRecord.facebook_post ?? '') !==
          String(createQuestDto.facebook_post ?? '') ||
        String(existingQuestRecord.line ?? '') !==
          String(createQuestDto.line ?? '')),
    );
    if (scheduleEconomicChange) {
      assertGoGoPassQuestCompatible(existingQuestRecord);
    }
    const campaignEconomicChange =
      scheduleEconomicChange || socialRewardEconomicChange;
    if (
      campaignEconomicChange &&
      expectedConfigRevision !==
        Number(existingQuestRecord.config_revision ?? 0)
    ) {
      throw new ConflictException({
        code: QUEST_CONFIG_REVISION_CONFLICT,
        message: 'Quest schedule changed. Reload and try again.',
      });
    }
    let existingRewardModel: 'legacy_v1' | 'task_v2' = 'legacy_v1';
    if (existingQuest) {
      try {
        existingRewardModel = effectiveQuestRewardModel(
          existingQuestRecord.reward_model,
        );
      } catch (error) {
        throw new HttpException((error as Error).message, 400);
      }
    }
    const taskV2EconomicChange =
      campaignEconomicChange && existingRewardModel === 'task_v2';
    const taskV2TaskIdentityChange =
      scheduleEconomicChange && existingRewardModel === 'task_v2';
    if (campaignEconomicChange) {
      this.questEconomicMutationPolicy.assertEconomicMutationAllowed(
        existingQuestRecord,
        undefined,
        { next_start_date: new Date(createQuestDto.start_date) },
      );
    }
    const legacyPayoutConfigChange = Boolean(
      existingQuest && campaignEconomicChange,
    );
    this.assertLegacyPayoutConfigEditable(
      existingQuestRecord,
      legacyPayoutConfigChange,
    );
    const economicCommitFence = taskV2EconomicChange
      ? this.taskV2EconomicCommitFence(
          String(questId),
          existingQuestRecord,
          new Date(createQuestDto.start_date),
          new Date(createQuestDto.end_date),
        )
      : undefined;
    const commandRewardDistribution = this.normalizeQuestRewardDistribution(
      {},
      isCreateRequest
        ? { end_date: createQuestDto.end_date }
        : {
            ...existingQuestRecord,
            end_date:
              createQuestDto.end_date ??
              (existingQuestRecord.end_date as Date | string | undefined),
          },
    );
    const rewardDistribution =
      isCreateRequest || scheduleEconomicChange
        ? commandRewardDistribution
        : {};
    /*
      The three social links are optional, so ABSENT and EMPTY must not mean
      the same thing. Writing them unconditionally put `undefined` into `$set`
      whenever a client left one out, which is a silent way to blank a stored
      link. An omitted field now leaves what is stored alone; an empty string
      is still written, because that is the operator clearing the box.

      Built as its own object so it can be spread into the SAME slot the three
      fields always occupied. `questMediaPayloadHash` hashes
      `JSON.stringify(questPatch)`, so key order is part of the retry identity:
      moving these after `rewardDistribution` changes the hash of an otherwise
      identical request and breaks idempotent replay.
    */
    const socialLinkPatch: Record<string, unknown> = {};
    for (const field of ['facebook_post', 'facebook_page', 'line'] as const) {
      if (createQuestDto[field] !== undefined) {
        socialLinkPatch[field] = createQuestDto[field];
      }
    }
    const questPatch: Record<string, unknown> = {
      start_date: createQuestDto.start_date,
      end_date: createQuestDto.end_date,
      ...socialLinkPatch,
      ...rewardDistribution,
    };
    /*
      A rename is a label change, not an economic one — it stays out of
      campaignEconomicChange on purpose, so correcting a typo on a running
      quest cannot trip the config-revision fence. Only written when the
      request carries one, so an older admin build that does not send the
      field cannot blank an existing name.
    */
    if (createQuestDto.name !== undefined) {
      questPatch.name = createQuestDto.name;
    }
    /*
      The customer-facing card line, per language. Appended AFTER the existing
      keys rather than joined to `socialLinkPatch`: `questMediaPayloadHash`
      hashes `JSON.stringify(questPatch)`, so slotting these in beside the
      social links would move every existing payload's replay identity. An
      admin build that does not send them adds no key and hashes exactly as
      before.

      Same `!== undefined` rule as the social links — absent leaves the stored
      value alone, empty string is the operator clearing the box.
    */
    for (const field of ['description_en', 'description_th'] as const) {
      if (createQuestDto[field] !== undefined) {
        questPatch[field] = createQuestDto[field];
      }
    }
    if (isCreateRequest) {
      questPatch.status = deriveQuestStatus(
        createQuestDto.start_date,
        createQuestDto.end_date,
      );
      // Only written for a sponsor quest. Absent already reads as GGQ, and
      // `questMediaPayloadHash` hashes `JSON.stringify(questPatch)` — writing
      // the default kind would change the replay identity of every ordinary
      // create for no gain.
      if (questType === 'sponsor') {
        questPatch.quest_type = 'sponsor';
        // A sponsor quest runs ALONGSIDE the monthly campaign, so it only has
        // a leaderboard of its own if every point it awards is stamped with
        // the quest that awarded it. legacy_v1 stores a user, an amount and a
        // time and no quest, so two quests over the same dates share one pool
        // by construction — the exact situation a sponsor quest creates.
        // Founder call 2026-09-02: always the per-quest model.
        //
        // Same hash rule as the kind: only written for sponsor quests, so an
        // ordinary GGQ create hashes exactly as it did before.
        questPatch.reward_model = 'task_v2';
      }
    }
    if (qaMarker) questPatch.qa_marker = qaMarker;
    if (taskV2TaskIdentityChange) {
      questPatch.tasks = this.canonicalQuestTasksForRead(
        existingQuestRecord,
      ).map((task) => ({
        ...task,
        task_key: revisedQuestTaskKey(
          String(questId),
          task.task_key,
          expectedConfigRevision + 1,
        ),
      }));
    }

    if (selectedFiles.size === 0) {
      if (!existingQuest) {
        throw new BadRequestException(
          'All four quest banners are required when creating a quest.',
        );
      }
      const persist = async (
        _state?: QuestTaskStateInspection,
        session?: unknown,
      ) => {
        const now = new Date();
        const saved = await this.store().updateQuestCampaign({
          questId: String(questId),
          expectedRevision,
          currentCampaignRevisionUndefined:
            existingQuestRecord.campaign_revision === undefined,
          campaignEconomicChange,
          expectedConfigRevision,
          currentConfigRevisionUndefined:
            existingQuestRecord.config_revision === undefined,
          requireDraftPublication: Boolean(existingQuestRecord.revision_of),
          taskV2EconomicChange,
          now,
          patch: questPatch,
          session,
        });
        if (!saved) {
          throw new ConflictException({
            code: taskV2EconomicChange
              ? QUEST_TASK_CONFIG_FROZEN
              : campaignEconomicChange
                ? QUEST_TASK_CONFIG_FROZEN
                : QUEST_CONFIG_REVISION_CONFLICT,
            message: campaignEconomicChange
              ? 'Quest economics became frozen while saving. Reload and create a new revision.'
              : 'This quest changed while you were editing. Reload and try again.',
          });
        }
        await this.appendQuestCampaignActivity({
          actor,
          questId: String(questId),
          isCreate: isCreateRequest,
          before: existingQuestRecord as unknown as Record<string, unknown>,
          after: saved as unknown as Record<string, unknown>,
        });
        return this.adminQuestRecord(saved as any, { canonicalize: true });
      };
      return economicCommitFence ? economicCommitFence(persist) : persist();
    }

    const uploads = [...selectedFiles].map(([role, file]) => ({ role, file }));
    const qaCleanupNonceHash = qaCleanupNonce
      ? createHash('sha256').update(qaCleanupNonce).digest('hex')
      : undefined;
    const payloadHash = await questMediaPayloadHash({
      questId,
      expectedRevision,
      expectedConfigRevision,
      economicChange: campaignEconomicChange,
      taskV2EconomicChange,
      requireDraftPublication: Boolean(
        campaignEconomicChange && existingQuestRecord.revision_of,
      ),
      questPatch: { ...questPatch, ...commandRewardDistribution },
      uploads,
      ...(qaMarker ? { qaMarker } : {}),
      ...(qaCleanupNonceHash ? { qaCleanupNonceHash } : {}),
    });
    const saved = await this.questMediaWrite.execute({
      requestKey,
      payloadHash,
      questId,
      expectedRevision,
      expectedConfigRevision,
      economicChange: campaignEconomicChange,
      taskV2EconomicChange,
      requireDraftPublication: Boolean(
        campaignEconomicChange && existingQuestRecord.revision_of,
      ),
      questPatch,
      uploads,
      ...(economicCommitFence ? { commitFence: economicCommitFence } : {}),
      ...(qaMarker ? { qaMarker } : {}),
      ...(qaCleanupNonceHash ? { qaCleanupNonceHash } : {}),
    });
    await this.appendQuestCampaignActivity({
      actor,
      questId: String(questId),
      isCreate: isCreateRequest,
      before: existingQuestRecord as unknown as Record<string, unknown>,
      after: saved as unknown as Record<string, unknown>,
    });
    return this.adminQuestRecord(saved as any, { canonicalize: true });
  }

  async updateQuestCampaign(
    questId: string,
    updateQuestCampaignDto: UpdateQuestCampaignDto,
    files: QuestBannerFiles = {},
    actor?: AdminActor,
  ) {
    return this.createQuest(
      { ...updateQuestCampaignDto, _id: questId },
      files,
      actor,
    );
  }

  async closeQuest(closeQuestDto: CloseQuestDto, actor?: AdminActor) {
    const questId = requireObjectId(closeQuestDto.quest_id, 'quest id');
    const before = await this.store().findQuestById(String(questId));
    const expectedCampaignRevision = closeQuestDto.expected_campaign_revision;
    const updated = await this.store().closeQuest(
      String(questId),
      expectedCampaignRevision,
    );
    if (!updated) {
      throw new ConflictException({
        code: QUEST_CONFIG_REVISION_CONFLICT,
        message:
          'Quest status changed or this revision is still a draft. Reload and try again.',
      });
    }
    if (actor?.id && before) {
      await this.adminActivity.append({
        actor_type: 'admin',
        actor_id: actor.id,
        actor_label: actor.label,
        action: 'quest.closed',
        entity_type: 'quest',
        entity_id: String(questId),
        summary: 'status open → close',
        metadata: {
          changes: [
            {
              field: 'status',
              from: auditActivityValue((before as { status?: unknown }).status),
              to: 'close',
            },
          ],
        },
      });
    }
    return this.adminQuestRecord(
      this.withEffectiveQuestStatus(
        this.withCanonicalQuestTasks(updated as any),
      ),
    );
  }

  /**
   * Every quest running right now, GGQ and sponsor quests together.
   *
   * `getQuestOpen` answers "THE quest", which only had one right answer while
   * a single campaign could be live. This is the list the customer's quest
   * index renders; tapping a card opens that quest by id.
   *
   * Deliberately unpinned — this is the one read that WANTS every kind. Tasks
   * are dropped from each row: a list of cards does not need them, and
   * carrying every task of every live quest makes the payload grow with the
   * catalogue.
   */
  async getLiveQuests() {
    const quests = await this.store().findLiveQuests();
    return orderLiveQuests(quests as Record<string, any>[]).map((quest) => {
      const { tasks: _tasks, ...withoutTasks } = this.publicQuestRecord(
        quest as any,
      ) as Record<string, unknown>;
      return withoutTasks;
    });
  }

  async getQuestOpen() {
    const quest = await this.store().findOpenGgqQuestWithOffers();
    return quest
      ? this.publicQuestRecord(
          await this.withCustomerTaskOfferNames(quest as any),
        )
      : quest;
  }

  /**
   * #2839 (#2872): a customer quest names each task's shop like the shop page:
   * the linked Brand's name, else the display or partner name without programme
   * text. Only `offer_name_display` changes. `brand_id` is dropped by the public
   * field allowlist. Admin quest reads never come through here.
   */
  private async withCustomerTaskOfferNames(
    quest: Record<string, any>,
  ): Promise<Record<string, any>> {
    const tasks: unknown[] = Array.isArray(quest.tasks) ? quest.tasks : [];
    const populated = (offer: unknown): offer is Record<string, unknown> =>
      Boolean(offer) &&
      typeof offer === 'object' &&
      !(offer instanceof Types.ObjectId);
    const offers = tasks
      .map((task) => (task as { offer?: unknown } | null)?.offer)
      .filter(populated);
    if (offers.length === 0) return quest;
    const brandNames = await this.store().loadLinkedBrandNames(offers);
    return {
      ...quest,
      tasks: tasks.map((task) => {
        const offer = (task as { offer?: unknown } | null)?.offer;
        return populated(offer)
          ? {
              ...(task as Record<string, unknown>),
              offer: withCustomerOfferName(offer, brandNames),
            }
          : task;
      }),
    };
  }

  async getQuestProvisionalScoreStatus(id: string) {
    if (!this.questProvisionalScore) {
      throw new ServiceUnavailableException(
        'Quest provisional score status is unavailable',
      );
    }
    return this.questProvisionalScore.adminStatus(id);
  }

  /** Viewer-safe live-scoring flag for Quest home (#4246 BE-14). */
  async getQuestLiveScoring(id: string) {
    if (!this.questProvisionalScore) {
      throw new ServiceUnavailableException(
        'Quest provisional score status is unavailable',
      );
    }
    return this.questProvisionalScore.liveScoring(id);
  }

  async getQuestAdmin(access: AdminGeoAccess = HQ_ACCESS) {
    const quests = await this.store().findAllQuestsWithOffers();
    const visible = isHqCountrySet(access.countrySet)
      ? quests
      : quests.filter((quest) =>
          questVisibleToCountrySet(quest, access.countrySet),
        );
    return visible.map((quest) =>
      this.adminQuestRecord(
        this.withEffectiveQuestStatus(
          this.withCanonicalQuestTasks(quest as any),
        ),
      ),
    );
  }

  getQuestManagementCapabilities() {
    const revisionWorkflowEnabled = isQuestRevisionWorkflowEnabled();
    return {
      revision_workflow_enabled: revisionWorkflowEnabled,
      direct_create_enabled: !revisionWorkflowEnabled,
    };
  }

  async getQuestSocial(userId: string) {
    const quest = await this.store().findOpenGgqQuest();
    if (!quest) {
      throw new HttpException(
        'There are no active quests right now. Please check back later.',
        400,
      );
    }
    const socialRewards = await this.store().findSocialRewardsByUser(userId);
    return {
      quest: this.publicQuestRecord(quest as any),
      socialRewards,
    };
  }
  async questSocial(userId: string, type: string, action: string) {
    if (![type, action].every((value) => /^[^:\s]+$/.test(value?.trim()))) {
      throw new HttpException('Invalid social reward identity', 400);
    }
    const quest = await this.store().findReconciledOpenGgqQuest();
    if (!quest) {
      throw new HttpException(
        'There are no active quests right now. Please check back later.',
        400,
      );
    }
    this.assertLegacyPayoutConfigChecksum(quest as any);
    const normalizedType = type.trim();
    const normalizedAction = action.trim();
    const allowlist = legacySocialRewardAllowlist(quest as any);
    if (
      !allowlist.some(
        (pair) =>
          pair.type === normalizedType && pair.action === normalizedAction,
      )
    ) {
      throw new HttpException(
        'Social reward is not configured for this quest',
        400,
      );
    }
    const payoutKey = legacySocialPayoutKey(
      quest._id as any,
      userId,
      normalizedType,
      normalizedAction,
    );
    return this.store().upsertSocialReward({
      userId,
      questId: String(quest._id),
      type: normalizedType,
      action: normalizedAction,
      payoutKey,
    });
  }

  async updateQuestSocial(userId: string, id: string) {
    const socialReward = (await this.store().findSocialRewardByIdAndUser(
      id,
      userId,
    )) as any;
    if (!socialReward) {
      throw new HttpException('Social reward not found', 404);
    }
    const quest = await this.store().findReconciledQuestById(
      String(socialReward.quest_id),
    );
    if (!quest) {
      throw new HttpException('Legacy quest rewards are not reconciled', 409);
    }
    this.assertLegacyPayoutConfigChecksum(quest as any);
    const allowlist = legacySocialRewardAllowlist(quest as any);
    if (
      !allowlist.some(
        (pair) =>
          pair.type === socialReward.type &&
          pair.action === socialReward.action,
      )
    ) {
      throw new HttpException('Social reward is not configured', 409);
    }
    const payoutKey = legacySocialPayoutKey(
      socialReward.quest_id,
      userId,
      socialReward.type,
      socialReward.action,
    );
    if (socialReward.legacy_payout_key !== payoutKey) {
      throw new HttpException('Social reward identity mismatch', 409);
    }
    if (socialReward.reward_status) return socialReward;
    const completedClaims = await this.store().countCompletedSocialRewards(
      String(socialReward.quest_id),
      userId,
    );
    if (completedClaims >= allowlist.length) {
      throw new HttpException('Social reward campaign cap reached', 409);
    }
    // prod-readiness F8 (reviewed): this credits legacy social-quest points on
    // the user's self-report — there is no server-side proof the social action
    // (follow/share) actually happened. This was reviewed and is intentional for
    // now: (a) these points are NOT withdrawable — checkWithdraw/MyCashback never
    // read the Point ledger, so this is a leaderboard/reward-integrity matter,
    // not a money path; (b) the credit is idempotent (addPointsToUser dedupes on
    // the payoutKey below, and the atomic reward_status flip guards concurrency);
    // (c) it is bounded per quest by the allowlist-size cap above. Whether to
    // require verification (e.g. gate behind admin approval, like referral
    // approve) is a PRODUCT decision, not a bug fix — do not change this credit
    // path without that sign-off, as it removes instant social rewards.
    await this.addPointsToUser(
      userId,
      50,
      0,
      `reward_quest_social:${socialReward.type}:${socialReward.action}:${socialReward._id.toString()}`,
      payoutKey,
    );
    return this.store().claimSocialRewardIfUnclaimed({
      id: String(socialReward._id),
      userId,
      payoutKey,
    });
  }

  async getQuestAll() {
    const quest = await this.store().findPublishedQuests();
    if (!quest || quest.length === 0) {
      throw new HttpException(
        'There are no active quests right now. Please check back later.',
        400,
      );
    }
    return quest.map((item) =>
      this.publicQuestRecord(item as any, { canonicalize: true }),
    );
  }

  async getQuestEndTRound(
    startDate: string,
    endDate: string,
    access: AdminGeoAccess = HQ_ACCESS,
  ) {
    if (isEmptyCountryAssignment(access.countrySet)) {
      return [];
    }
    const consversion = await this.store().findQuestEndTRoundConversions(
      startDate,
      endDate,
      access.countrySet,
    );
    if (!consversion || consversion.length === 0) {
      throw new HttpException(
        'There are no active quests right now. Please check back later.',
        400,
      );
    }
    return consversion;
  }

  async getMyPointSumEveryMonth(userId: string) {
    const quest = await this.ledgerReads.publishedQuests();
    const rangeDate = quest.map((item) => {
      const start = item.start_date.toISOString().split('T')[0];
      const end = item.end_date.toISOString().split('T')[0];
      return { start, end, sumPoint: 0 };
    });

    const data = rangeDate.map(async (item) => {
      const point = await this.ledgerReads.pointsInWindow(
        new Types.ObjectId(userId),
        new Date(item.start),
        new Date(item.end),
      );

      return {
        ...item,
        sumPoint: point ? point.totalPoints : 0,
        list_of_point: point ? point.list_of_point : [],
      };
    });
    const point = await Promise.all(data);

    // if (!point || point.length === 0) {
    //   throw new HttpException('No point found', 404);
    // }
    return {
      point,
    };
  }

  async getSpacialPointNextRound(
    startDate: string,
    endDate: string,
    access: AdminGeoAccess = HQ_ACCESS,
  ) {
    if (isEmptyCountryAssignment(access.countrySet)) {
      return [];
    }
    // Worldwide ranks first. Country tokens only drop out-of-scope PII —
    // they must not re-rank. Minting cron omits access and stays HQ.
    const leaderboard = await this.getQuestRankListOfPoint(startDate, endDate);
    const allowedUserIds = await this.userIdsInMarketScope(
      leaderboard.map((row) => String(row.user_id ?? row._id ?? '')),
      access,
    );

    const result = leaderboard.map((user, index) => {
      const rank = index + 1;
      let specialPoint = 0;
      const breakdown = {
        rank_bonus: 0,
        social_bonus: 0,
        spend_bonus: 0,
      };

      // 1. ถ้าอยู่อันดับ 1-10 ได้ 80 point
      if (rank <= 10) {
        breakdown.rank_bonus = 80;
        specialPoint += 80;
      }

      // 2. ถ้ามี action reward_quest_social ได้ 80 point
      if (user.point_social_reward && user.point_social_reward > 0) {
        breakdown.social_bonus = 80;
        specialPoint += 80;
      }

      // 3. ถ้าใช้จ่ายเกิน 300 ได้ 30 point
      if (user.point >= 300) {
        breakdown.spend_bonus = 30;
        specialPoint += 30;
      }

      return {
        user_id: user.user_id,
        username: user.username,
        email: user.email,
        rank,
        current_point: user.point,
        special_point_next_round: specialPoint,
        breakdown,
      };
    });

    // กรองเฉพาะคนที่ได้ special point
    return result.filter((item) => {
      if (item.special_point_next_round <= 0) return false;
      return (
        allowedUserIds === null || allowedUserIds.has(String(item.user_id))
      );
    });
  }

  /** HQ → null (no filter). Country → in-scope user ids. Missing market is fail-closed. */
  private async userIdsInMarketScope(
    userIds: readonly string[],
    access: AdminGeoAccess,
  ): Promise<Set<string> | null> {
    if (isHqCountrySet(access.countrySet)) return null;
    return this.store().userIdsInMarketScope(userIds, access.countrySet);
  }
}
