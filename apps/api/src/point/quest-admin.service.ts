import {
  BadRequestException,
  ConflictException,
  HttpException,
  Inject,
  Injectable,
  Optional,
  ServiceUnavailableException,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { ClientSession, Model, Types } from 'mongoose';
import { Offer } from 'src/offer/schemas/offer.schema';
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
import { Deeplink } from 'src/involve/schemas/deeplink.schema';
import { requireObjectId } from 'src/common/mongo-query';
import { deriveQuestStatus } from './quest-status';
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
import { MembershipTier } from 'src/admin/membership/schemas/membership-tier.schema';
import { QuestEconomicMutationPolicy } from './quest-economic-mutation-policy.service';
import { questConfigWarnings } from './quest-config-warnings';
import { savedRewardLockViolation } from './quest-reward-lock';
import {
  overlappingQuestFilter,
  questWindowOverlapConflict,
} from './quest-window-overlap';
import { normalizeQuestType, questWindowOverlapScope } from './quest-type';
import {
  QUEST_DIRECT_CREATE_DISABLED,
  enabledReferralTaskCount,
  isPositiveReferralCap,
  isQuestRevisionWorkflowEnabled,
} from './quest-revision-readiness';
import { sanitizeAdminQuestRecord } from './quest-admin-record';
import { QuestProvisionalScoreReadService } from 'src/quest-provisional-score/quest-provisional-score.read.service';
import type { AdminActor } from '../admin/activity/admin-activity.actor';
import { AdminActivityService } from '../admin/activity/admin-activity.service';
import { assertGoGoPassQuestCompatible } from 'src/customer-billing/gogopass-quest-compatibility';
import {
  HQ_ACCESS,
  isHqCountrySet,
  type AdminGeoAccess,
} from 'src/admin/scope/admin-geo-scope';
import {
  assertQuestVisible,
  questVisibleToCountrySet,
} from './quest-geo-scope';
import {
  ACTIVE_OFFER_FILTER,
  canonicalQuestTasksForRead,
  NormalizedQuestReward,
  normalizeQuestAudience,
  normalizeQuestRewardCaps,
  QUEST_TASK_OFFER_SELECT,
  withCanonicalQuestTasks,
  withEffectiveQuestStatus,
} from './quest-service-shared';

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

type NormalizedQuestTask = CanonicalQuestTask;

type NormalizedQuestRewardDistribution = {
  reward_distribution_mode: QuestRewardDistributionMode;
  reward_distribution_delay_days: number;
  reward_distribution_scheduled_at: Date | null;
};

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

@Injectable()
export class QuestAdminService {
  constructor(
    @InjectModel(Offer.name) private offerModel: Model<Offer>,
    @InjectModel(Quest.name) private questModel: Model<Quest>,
    @InjectModel(Deeplink.name) private deeplinkModel: Model<Deeplink>,
    @InjectModel(MembershipTier.name)
    private membershipTierModel: Model<MembershipTier>,
    private readonly questMediaWrite: QuestMediaWriteService,
    private readonly questEconomicMutationPolicy: QuestEconomicMutationPolicy,
    // #1300 — forensic record for mid-campaign task economics edits.
    private readonly adminActivity: AdminActivityService,
    @Optional()
    @Inject(QUEST_TASK_STATE_INSPECTOR)
    private readonly questTaskStateInspector?: QuestTaskStateInspector,
    @Optional()
    private readonly questProvisionalScore?: QuestProvisionalScoreReadService,
  ) {}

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

  private adminQuestRecord(
    quest: Record<string, any>,
    options: { canonicalize?: boolean } = {},
  ): Record<string, any> {
    const sanitized = sanitizeAdminQuestRecord(quest);
    const record = (
      options.canonicalize ? withCanonicalQuestTasks(sanitized) : sanitized
    ) as Record<string, unknown>;
    // Computed from the STORED quest rather than the canonicalised copy: the
    // warning is about what the operator configured, and canonicalisation can
    // materialise tasks a live quest does not actually have stored — which is
    // precisely the confusion that let GGQ September 2026 look healthy while
    // its task list was empty.
    return { ...record, config_warnings: questConfigWarnings(quest) };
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

  private async assertActiveMembershipAudienceTiers(
    audience: QuestAudience,
    session?: ClientSession,
  ): Promise<void> {
    if (audience.kind !== 'membership_tiers') return;
    const tierIds = audience.tier_ids.map(
      (tierId) => new Types.ObjectId(tierId),
    );
    const rows = await this.membershipTierModel
      .find(
        { _id: { $in: tierIds }, is_active: true },
        { _id: 1 },
        session ? { session } : {},
      )
      .lean();
    const activeIds = new Set(
      rows.map((row) => String((row as { _id: unknown })._id).toLowerCase()),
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

  private revisionClause(
    field: 'campaign_revision' | 'config_revision',
    expected: number,
    current: unknown,
  ): Record<string, unknown> {
    return current === undefined && expected === 0
      ? {
          $or: [{ [field]: 0 }, { [field]: { $exists: false } }],
        }
      : { [field]: expected };
  }

  private questMutationFilter(
    questId: Types.ObjectId,
    clauses: Array<Record<string, unknown>>,
  ): Record<string, unknown> {
    const filter: Record<string, unknown> = { _id: questId };
    const orClauses: unknown[][] = [];
    for (const clause of clauses) {
      if (Array.isArray(clause.$or)) {
        orClauses.push(clause.$or as unknown[]);
      } else {
        Object.assign(filter, clause);
      }
    }
    if (orClauses.length === 1) filter.$or = orClauses[0];
    if (orClauses.length > 1) {
      filter.$and = orClauses.map(($or) => ({ $or }));
    }
    return filter;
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
        async (state: QuestTaskStateInspection, session: ClientSession) => {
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
          return commit(state, session);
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

  private async normalizeQuestTasks(
    quest: Partial<Quest> | Record<string, any>,
    payload: UpdateQuestTasksDto,
    rewardModel: 'legacy_v1' | 'task_v2',
  ): Promise<NormalizedQuestTask[]> {
    const rawTasks = (payload.tasks ?? []) as Array<Record<string, any>>;
    const seenOffers = new Set<string>();
    const seenTaskKeys = new Set<string>();
    const existingTaskKeys = new Set(
      canonicalQuestTasksForRead(quest).map((task) => task.task_key),
    );
    const existingTasksByKey = new Map(
      canonicalQuestTasksForRead(quest).map((task) => [task.task_key, task]),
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
        : await this.offerModel
            .find({
              _id: { $in: brandOfferIds },
              ...ACTIVE_OFFER_FILTER,
            } as any)
            .lean();
    const offersById = new Map(
      (offers as any[]).map((offer) => [String(offer._id), offer]),
    );
    if (offersById.size !== brandOfferIds.length) {
      throw new HttpException(
        "This brand isn't live. Remove it, or ask for it to be switched on.",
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

  private async mirrorActiveQuestExtraPoints(
    quest: Partial<Quest> | any,
    tasks: NormalizedQuestTask[],
    session?: ClientSession,
  ) {
    const questStatus =
      quest?.start_date && quest?.end_date
        ? deriveQuestStatus(quest.start_date, quest.end_date)
        : quest?.status;
    if (questStatus !== 'open') {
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
    const resetOfferIds = previousActiveOfferIds.filter(
      (id) => !nextActiveIds.has(id.toHexString()),
    );

    await this.offerModel.updateMany(
      { _id: { $in: resetOfferIds } },
      { $set: { extra_point: 1 } },
      session ? { session } : {},
    );

    if (nextActiveTasks.length === 0) return;
    await this.offerModel.bulkWrite(
      nextActiveTasks.map((task) => ({
        updateOne: {
          filter: { _id: task.offer },
          update: { $set: { extra_point: task.extra_point } },
        },
      })),
      session ? { session } : {},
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
    const quest = await this.questModel.findById(questId).lean();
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
    const audience = normalizeQuestAudience(
      payload.audience ?? (quest as any).audience,
      { requireCanonicalTierIds: true },
    );
    const rewardCaps = normalizeQuestRewardCaps(
      payload.reward_caps ?? (quest as any).reward_caps,
    );
    const currentTasks = canonicalQuestTasksForRead(quest as any);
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
      session?: ClientSession,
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

      const revisionFilter =
        (quest as any).config_revision === undefined
          ? {
              $or: [
                { config_revision: 0 },
                { config_revision: { $exists: false } },
              ],
            }
          : { config_revision: expectedRevision };
      const filter: Record<string, unknown> = { _id: questId };
      if ((quest as any).config_revision === undefined) {
        filter.$and = [revisionFilter];
      } else {
        Object.assign(filter, revisionFilter);
      }
      if (economicChange) {
        // The DB fence has to match whichever gate let this through. Before
        // start it is still "not started yet". Once running, that fence can
        // never match, so mirror the settlement fence instead: refuse if the
        // window closed between the policy check and this write.
        const startDate = new Date((quest as any).start_date);
        const questStarted =
          Number.isNaN(startDate.getTime()) ||
          startDate.getTime() <= now.getTime();
        if (questStarted) {
          const openWindowFence = {
            $or: [
              { end_date: { $exists: false } },
              { end_date: null },
              { end_date: { $gt: now } },
            ],
          };
          if (Array.isArray(filter.$and)) {
            (filter.$and as unknown[]).push(openWindowFence);
          } else {
            filter.$and = [openWindowFence];
          }
        } else {
          filter.start_date = { $gt: now };
        }
        if ((quest as any).revision_of) {
          filter.publication_status = 'draft';
        }
        if (rewardModel === 'task_v2') {
          const noStateFence = {
            $or: [
              { task_v2_state_frozen_at: { $exists: false } },
              { task_v2_state_frozen_at: null },
            ],
          };
          if (Array.isArray(filter.$and)) {
            (filter.$and as unknown[]).push(noStateFence);
          } else {
            filter.$or = noStateFence.$or;
          }
        }
      }

      const updatedQuest = await this.questModel
        .findOneAndUpdate(
          filter,
          { $set: patch, $inc: { config_revision: 1 } },
          { returnDocument: 'after', ...(session ? { session } : {}) },
        )
        .populate({ path: 'tasks.offer', select: QUEST_TASK_OFFER_SELECT })
        .lean();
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
          await this.adminActivity.appendRequired(auditInput, session);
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

  async updateQuestRewards(id: string, payload: UpdateQuestRewardsDto) {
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
    const quest = await this.questModel.findById(questId).lean();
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
      session?: ClientSession,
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
      const clauses = [
        this.revisionClause(
          'config_revision',
          expectedRevision,
          (quest as any).config_revision,
        ),
      ];
      // The pre-start fence cannot match a running quest, so once started the
      // write carries the settlement fence instead.
      const rewardStart = new Date((quest as any).start_date);
      const rewardQuestStarted =
        Number.isNaN(rewardStart.getTime()) ||
        rewardStart.getTime() <= now.getTime();
      clauses.push(
        rewardQuestStarted
          ? {
              $or: [
                { end_date: { $exists: false } },
                { end_date: null },
                { end_date: { $gt: now } },
              ],
            }
          : { start_date: { $gt: now } },
      );
      if ((quest as any).revision_of) {
        clauses.push({ publication_status: 'draft' });
      }
      if (rewardModel === 'task_v2') {
        clauses.push({
          $or: [
            { task_v2_state_frozen_at: { $exists: false } },
            { task_v2_state_frozen_at: null },
          ],
        });
      }
      const updated = await this.questModel
        .findOneAndUpdate(
          this.questMutationFilter(questId, clauses),
          {
            $set: { rewards: normalizedRewards, ...rewardDistribution },
            $inc: { config_revision: 1 },
          },
          { returnDocument: 'after', ...(session ? { session } : {}) },
        )
        .populate({ path: 'tasks.offer', select: QUEST_TASK_OFFER_SELECT })
        .lean();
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
      return this.adminQuestRecord(updated as any, { canonicalize: true });
    };

    if (rewardModel !== 'task_v2') return persist();
    return this.taskV2EconomicCommitFence(id, quest)(persist);
  }

  async getQuestTaskDeeplinkSummary(
    id: string,
    access: AdminGeoAccess = HQ_ACCESS,
  ) {
    if (!Types.ObjectId.isValid(id)) {
      throw new HttpException('Invalid quest id', 400);
    }

    const quest = await this.questModel
      .findById(new Types.ObjectId(id))
      .populate({ path: 'tasks.offer', select: QUEST_TASK_OFFER_SELECT })
      .lean();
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

    const summaries = await this.deeplinkModel.aggregate([
      {
        $match: {
          $or: taskKeys,
        },
      },
      {
        $project: {
          offer_id: 1,
          merchant_id: 1,
          deeplink: 1,
          latest_click: { $max: '$click_date' },
        },
      },
      {
        $sort: { latest_click: -1 },
      },
      {
        $group: {
          _id: { offer_id: '$offer_id', merchant_id: '$merchant_id' },
          generated_count: { $sum: 1 },
          latest_click: { $max: '$latest_click' },
          sample_deeplink: { $first: '$deeplink' },
        },
      },
    ]);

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

  async createQuest(
    createQuestDto: CreateQuestDto,
    files: QuestBannerFiles = {},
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
      : await this.questModel
          .findOne({ _id: questId })
          .select('quest_type')
          .lean();
    const questType = isCreateRequest
      ? normalizeQuestType(
          (createQuestDto as { quest_type?: unknown }).quest_type,
        )
      : normalizeQuestType(
          (storedQuestType as { quest_type?: unknown } | null)?.quest_type,
        );
    const overlapScope = questWindowOverlapScope(questType);
    const overlapping = overlapScope
      ? ((await this.questModel
          .findOne(
            overlappingQuestFilter(
              new Date(createQuestDto.start_date),
              new Date(createQuestDto.end_date),
              { excludeQuestId: questId, scope: overlapScope },
            ),
          )
          .lean()) as { name?: unknown } | null)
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
    const existingQuest = await this.questModel.findById(questId);
    if (!isCreateRequest && !existingQuest) {
      throw new HttpException('Quest not found', 404);
    }
    const existingQuestRecord = (existingQuest?.toObject?.() ??
      existingQuest ??
      {}) as Record<string, unknown>;
    if (
      qaMarker &&
      !isCreateRequest &&
      String(existingQuestRecord.qa_marker ?? '') !== qaMarker
    ) {
      throw new BadRequestException(
        'QA marker does not own the existing quest',
      );
    }
    for (const revisionField of [
      'campaign_revision',
      'config_revision',
    ] as const) {
      if (existingQuest?.$isDefault?.(revisionField)) {
        delete existingQuestRecord[revisionField];
      }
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
            ...(existingQuest?.toObject?.() ?? existingQuest ?? {}),
            end_date: createQuestDto.end_date ?? existingQuest?.end_date,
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
      questPatch.tasks = canonicalQuestTasksForRead(existingQuestRecord).map(
        (task) => ({
          ...task,
          task_key: revisedQuestTaskKey(
            String(questId),
            task.task_key,
            expectedConfigRevision + 1,
          ),
        }),
      );
    }

    if (selectedFiles.size === 0) {
      if (!existingQuest) {
        throw new BadRequestException(
          'All four quest banners are required when creating a quest.',
        );
      }
      const persist = async (
        _state?: QuestTaskStateInspection,
        session?: ClientSession,
      ) => {
        const now = new Date();
        const clauses = [
          this.revisionClause(
            'campaign_revision',
            expectedRevision,
            existingQuestRecord.campaign_revision,
          ),
        ];
        if (campaignEconomicChange) {
          clauses.push(
            this.revisionClause(
              'config_revision',
              expectedConfigRevision,
              existingQuestRecord.config_revision,
            ),
          );
        }
        if (campaignEconomicChange) {
          clauses.push({ start_date: { $gt: now } });
          if (existingQuestRecord.revision_of) {
            clauses.push({ publication_status: 'draft' });
          }
        }
        if (taskV2EconomicChange) {
          clauses.push({
            $or: [
              { task_v2_state_frozen_at: { $exists: false } },
              { task_v2_state_frozen_at: null },
            ],
          });
        }
        const increment = campaignEconomicChange
          ? { campaign_revision: 1, config_revision: 1 }
          : { campaign_revision: 1 };
        const saved = await this.questModel.findOneAndUpdate(
          this.questMutationFilter(questId, clauses),
          { $set: questPatch, $inc: increment },
          { returnDocument: 'after', ...(session ? { session } : {}) },
        );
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
    return this.adminQuestRecord(saved as any, { canonicalize: true });
  }

  async updateQuestCampaign(
    questId: string,
    updateQuestCampaignDto: UpdateQuestCampaignDto,
    files: QuestBannerFiles = {},
  ) {
    return this.createQuest({ ...updateQuestCampaignDto, _id: questId }, files);
  }

  async closeQuest(closeQuestDto: CloseQuestDto) {
    const questId = requireObjectId(closeQuestDto.quest_id, 'quest id');
    const expectedCampaignRevision = closeQuestDto.expected_campaign_revision;
    const updated = await this.questModel
      .findOneAndUpdate(
        this.questMutationFilter(questId, [
          this.revisionClause(
            'campaign_revision',
            expectedCampaignRevision,
            undefined,
          ),
          { publication_status: { $ne: 'draft' } },
          { status: { $ne: 'close' } },
        ]),
        {
          $set: { status: 'close' },
          $inc: { campaign_revision: 1 },
        },
        { returnDocument: 'after' },
      )
      .lean();
    if (!updated) {
      throw new ConflictException({
        code: QUEST_CONFIG_REVISION_CONFLICT,
        message:
          'Quest status changed or this revision is still a draft. Reload and try again.',
      });
    }
    return this.adminQuestRecord(
      withEffectiveQuestStatus(withCanonicalQuestTasks(updated as any)),
    );
  }

  async getQuestProvisionalScoreStatus(id: string) {
    if (!this.questProvisionalScore) {
      throw new ServiceUnavailableException(
        'Quest provisional score status is unavailable',
      );
    }
    return this.questProvisionalScore.adminStatus(id);
  }

  async getQuestAdmin(access: AdminGeoAccess = HQ_ACCESS) {
    const filter = {
      // status: 'open',
      // start_date: {
      //   $gte: new Date(startDate),
      //   $lte: new Date(endDate),
      // },
    };
    const quests = await this.questModel
      .find(filter)
      .populate({ path: 'tasks.offer', select: QUEST_TASK_OFFER_SELECT })
      .lean();
    const visible = isHqCountrySet(access.countrySet)
      ? quests
      : quests.filter((quest) =>
          questVisibleToCountrySet(quest, access.countrySet),
        );
    return visible.map((quest) =>
      this.adminQuestRecord(
        withEffectiveQuestStatus(withCanonicalQuestTasks(quest as any)),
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
}
