import { Inject, Injectable, Optional } from '@nestjs/common';
import { ClientSession, isValidObjectId, Types } from 'mongoose';
import { mongoTokenFor } from 'src/data-access/transaction.mongo.adapter';
import type { TransactionToken } from 'src/data-access/transaction.port';
import {
  CanonicalQuestTask,
  canonicalizeStoredQuestTask,
  QuestTaskProgressResponse,
} from 'src/point/quest-task.contract';
import { parseQuestTaskAwardKey } from 'src/ads/rewarded-ads-double';
import { displayOnlyLedgerPrefix } from 'src/partner/partner-program.contract';
import { assertSamePointLedgerEffect } from 'src/point/point-ledger-idempotency';
import { isPositiveReferralCap } from 'src/point/quest-revision-readiness';
import { Quest } from 'src/point/schemas/quest.schema';
import {
  customerOfferName,
  type LinkedBrandNames,
} from 'src/offer/customer-offer-names';
import {
  MERGE_FAMILY_LINK_PROJECTION,
  MERGED_LIST_PROJECTION,
  MergedAccountUnresolvedError,
  mergeFamilyIds,
  resolveMergedUserId,
  type MergeLinkLoader,
  type MergeLinkRow,
  type MergedListRow,
} from 'src/user/merged-account';
import { attributionRestsOnInviterWord } from 'src/user/referral-claim-settle';
import {
  friendHasVerifiedPhone,
  isReferralV2Enabled,
  REFERRAL_V2_START_LINE_PROVIDER,
  referralV2AppliesToFriend,
  type ReferralV2StartLineProvider,
} from './referral-v2';
import { resolveGoGoPassQuestBonusLedger } from 'src/customer-billing/gogopass-benefits';
import {
  revenueCatHistoricalBenefitMembershipFilter,
  revenueCatMembershipQualifiesForBenefitAt,
} from 'src/customer-billing/revenuecat-benefit-eligibility';
import {
  REVENUECAT_OPTIONS,
  type RevenueCatOptions,
} from 'src/customer-billing/revenuecat.types';
import { NOT_MERGED } from 'src/user/merged-account-lock';
import { QuestTaskAwardsPort, type AwardTx } from './quest-task-awards.port';

import { QuestEngineFailureInjectionHook } from './quest-engine-failure-injection.hook';
import { canonicalConversionIdentity } from './conversion-provider-identity';
import {
  completedFxReferenceDate,
  QUEST_FX_RATE_PROVIDER,
  QuestFxQuote,
  QuestFxRateProvider,
} from './quest-fx-rate.provider';
import {
  transitionQuestProgress,
  QuestProgressState,
} from './quest-progress-state';
import { QuestOutboxDocument } from './schemas/quest-outbox.schema';

type ConversionEventPayload = {
  event_type: string;
  occurred_at?: Date | string;
  transition_version?: number;
  source?: string;
  provider_account?: string;
  provider_conversion_id?: string;
  current?: Record<string, unknown>;
  previous?: Record<string, unknown>;
};

export class QuestFxUnavailableError extends Error {
  readonly code = 'QUEST_FX_UNAVAILABLE';

  constructor(currency: string) {
    super(`No immutable THB FX quote is available for ${currency}.`);
  }
}

export function questAwardIdentity(
  questId: string,
  taskKey: string,
  beneficiaryId: string,
  refereeId?: string,
  stage?: ReferralStage,
): string {
  if (!refereeId) {
    return `quest:${questId}:task:${taskKey}:user:${beneficiaryId}`;
  }
  const pair = `quest:${questId}:task:${taskKey}:referrer:${beneficiaryId}:referee:${refereeId}`;
  /*
   * #2819 R4 — a referral's two halves are separate progress rows and each
   * starts at award epoch 0, so without the stage they minted the same ledger
   * key. The purchased half then found the joined half's row under it: an even
   * task value deduped silently (the inviter never received the second half)
   * and an odd one threw POINT_IDEMPOTENCY_KEY_CONFLICT on every retry.
   *
   * Only the purchased half is suffixed. The joined half — and every
   * `account_created` award, which is the same event — keeps the key it has
   * always had, so a replay or compensation of a row already in the ledger
   * still finds it.
   */
  return stage === 'purchased' ? `${pair}:stage:purchased` : pair;
}

/**
 * Progress delta for source_types that don't come through the affiliate
 * conversion pipeline. Each of these events represents a single, atomic
 * completion (registration = one referee onboarded; partner_action = one
 * S2S event accepted), so the natural unit is +1.
 *
 * Kept as a named function so a future non-conversion source_type doesn't
 * silently fall through to `0` and produce a phantom accepted event with
 * no progress advance.
 */
export function deltaForNonConversionEvent(sourceType: string): number {
  if (sourceType === 'account_registration') return 1;
  if (sourceType === 'partner_action') return 1;
  return 0;
}

/**
 * Contribution snapshot for the non-conversion branch — see
 * `deltaForNonConversionEvent`. Kept parallel so both facts about the event
 * (delta + snapshot) live next to each other rather than being scattered
 * across `applyEffect`.
 */
export function contributionSnapshotForNonConversionEvent(
  sourceType: string,
): Record<string, unknown> {
  if (sourceType === 'account_registration') return { account_created: true };
  if (sourceType === 'partner_action') {
    return { partner_event_accepted: true };
  }
  return {};
}

function numeric(value: unknown): number {
  const parsed = Number(value ?? 0);
  return Number.isFinite(parsed) ? parsed : 0;
}

function objectId(value: unknown): Types.ObjectId | undefined {
  if (value instanceof Types.ObjectId) return value;
  const string = String(value ?? '');
  return isValidObjectId(string) ? new Types.ObjectId(string) : undefined;
}

function isEarningEligible(snapshot: Record<string, unknown> | undefined) {
  return (
    String(snapshot?.conversion_status ?? '').toLowerCase() === 'approved' &&
    numeric(snapshot?.sale_amount) > 0 &&
    numeric(snapshot?.payout) > 0
  );
}

function validDate(value: unknown): Date | undefined {
  const parsed = value instanceof Date ? value : new Date(String(value ?? ''));
  return Number.isNaN(parsed.getTime()) ? undefined : parsed;
}

type MembershipAudienceRecord = {
  tier_id?: unknown;
  tier_assignment_started_at?: unknown;
  status?: unknown;
  start_date?: unknown;
  end_date?: unknown;
  cancelled_at?: unknown;
  benefits_terminated_at?: unknown;
  provider_entitlement_periods?: unknown;
};

function canonicalAudienceTierIds(values: unknown): string[] | null {
  if (!Array.isArray(values) || values.length === 0) return null;
  const ids = values.map((value) => String(value).trim().toLowerCase());
  if (ids.some((value) => !/^[a-f0-9]{24}$/.test(value))) return null;
  return [...new Set(ids)].sort();
}

/** Evaluates the current tier assignment at an immutable event/read time. */
export function membershipQualifiesAt(
  membership: MembershipAudienceRecord | null | undefined,
  configuredTierIds: unknown,
  at: Date,
): boolean {
  if (!membership) return false;
  const tierIds = canonicalAudienceTierIds(configuredTierIds);
  const evaluatedAt = validDate(at);
  if (!tierIds || !evaluatedAt) return false;
  if (
    membership.benefits_terminated_at !== undefined &&
    membership.benefits_terminated_at !== null
  ) {
    const benefitsTerminatedAt = validDate(membership.benefits_terminated_at);
    if (!benefitsTerminatedAt || evaluatedAt >= benefitsTerminatedAt) {
      return false;
    }
  }
  if (
    Array.isArray(membership.provider_entitlement_periods) &&
    membership.provider_entitlement_periods.length > 0
  ) {
    return membership.provider_entitlement_periods.some((candidate) => {
      if (!candidate || typeof candidate !== 'object') return false;
      const period = candidate as Record<string, unknown>;
      const periodTierId = String(period.tier_id ?? '')
        .trim()
        .toLowerCase();
      const periodStart = validDate(period.start_date);
      const periodEnd = validDate(period.end_date);
      return Boolean(
        /^[a-f0-9]{24}$/.test(periodTierId) &&
        tierIds.includes(periodTierId) &&
        periodStart &&
        periodEnd &&
        periodStart <= evaluatedAt &&
        periodEnd >= evaluatedAt,
      );
    });
  }
  const memberTierId = String(membership.tier_id ?? '')
    .trim()
    .toLowerCase();
  const assignmentStartedAt = validDate(membership.tier_assignment_started_at);
  const start = validDate(membership.start_date);
  const end = validDate(membership.end_date);
  if (
    !/^[a-f0-9]{24}$/.test(memberTierId) ||
    !tierIds.includes(memberTierId) ||
    !assignmentStartedAt ||
    !start ||
    !end ||
    assignmentStartedAt > evaluatedAt ||
    start > evaluatedAt ||
    end < evaluatedAt
  ) {
    return false;
  }

  const status = String(membership.status ?? '')
    .trim()
    .toLowerCase();
  const hasCancellationValue =
    membership.cancelled_at !== undefined && membership.cancelled_at !== null;
  const cancelledAt = hasCancellationValue
    ? validDate(membership.cancelled_at)
    : undefined;
  if (hasCancellationValue && (!cancelledAt || cancelledAt <= evaluatedAt)) {
    return false;
  }
  if (status === 'active') return true;
  if (status === 'cancelled') return Boolean(cancelledAt);
  if (status === 'expired') return true;
  return false;
}

export function questEventSelectionDate(
  sourceType: string,
  payload: Record<string, unknown>,
  transitionOccurredAt: Date,
): Date {
  if (sourceType !== 'affiliate_conversion') return transitionOccurredAt;
  const current = payload.current as Record<string, unknown> | undefined;
  return validDate(current?.datetime_conversion) ?? transitionOccurredAt;
}

/**
 * Whether an inviter has ALREADY been paid the "joined" half for this friend,
 * under some other quest.
 *
 * A referral is one event between two specific people: the friend joined, once.
 * The uniqueness index behind the award is
 * `{ quest_id, task_key, progress_scope_key }` — quest-scoped — so the same
 * inviter and the same friend under a DIFFERENT quest is a different row and
 * the index does not stop it.
 *
 * That gap is reachable (audited 2026-09-18). `claimVerifiedPhone` runs on every
 * phone sign-in and enqueues the #2345 phone-verified recovery, whose event is
 * dated NOW, and a non-conversion event picks whatever quest is live at that
 * moment. So a friend who joined during one quest and signed in again during
 * the next earned their inviter the joined points twice.
 *
 * The recovery itself is still needed: a sign-up with no phone OTP settles as
 * `ignored` and pays nobody, which is the case it was written for. The
 * difference is whether an award already exists — so that, not the event, is
 * what this asks.
 */
export function referralJoinedAlreadyPaid(
  existing: { quest_id?: unknown } | null | undefined,
  currentQuestId: unknown,
): boolean {
  if (!existing) return false;
  const prior = String(existing.quest_id ?? '').trim();
  const current = String(currentQuestId ?? '').trim();
  /*
   * Fails OPEN. An id we cannot read must not block a payment: not paying an
   * inviter who is owed is the failure this audit was about, and it is the one
   * nobody notices. A duplicate is visible in the ledger; a miss is not.
   */
  if (!prior || !current) return false;
  // Same quest is not this fence's business — the unique index owns that, and
  // the row is legitimately updated as joined progresses to purchased.
  return prior !== current;
}

export function requalificationCanAward(
  event: Pick<ConversionEventPayload, 'event_type' | 'occurred_at'>,
  questEnd: Date,
): boolean {
  if (event.event_type !== 'requalified') return true;
  const occurredAt = validDate(event.occurred_at);
  return Boolean(occurredAt && occurredAt <= questEnd);
}

export function conversionTransitionPolicy(
  event: Pick<ConversionEventPayload, 'event_type' | 'current' | 'occurred_at'>,
  questEnd: Date,
  audienceEligible: boolean,
  previousActiveValue: number,
  everAudienceQualified: boolean,
) {
  const previouslyActive = previousActiveValue > 0;
  const currentlyEarning =
    event.event_type !== 'reversed' && isEarningEligible(event.current);
  const requalificationWindowOpen = requalificationCanAward(event, questEnd);
  return {
    currentlyEarning,
    shouldEvaluateContribution:
      !currentlyEarning ||
      previouslyActive ||
      ((audienceEligible || everAudienceQualified) &&
        requalificationWindowOpen),
    audienceQualificationDenied:
      currentlyEarning &&
      !previouslyActive &&
      !everAudienceQualified &&
      !audienceEligible,
    requalificationWindowExpired:
      currentlyEarning && !previouslyActive && !requalificationWindowOpen,
  };
}

export async function contributionFromConversion(
  event: Pick<ConversionEventPayload, 'event_type' | 'current' | 'occurred_at'>,
  fx: Pick<QuestFxRateProvider, 'quoteToThb'>,
  previousActiveThbMinor: number,
) {
  if (event.event_type === 'reversed') {
    return {
      delta_thb_minor: -previousActiveThbMinor,
      active_thb_minor: 0,
      snapshot: {
        normalized_thb_minor: 0,
        reversal_of_thb_minor: previousActiveThbMinor,
      },
    };
  }
  if (!isEarningEligible(event.current)) {
    return {
      delta_thb_minor: -previousActiveThbMinor,
      active_thb_minor: 0,
      snapshot: {
        normalized_thb_minor: 0,
        disqualified_thb_minor: previousActiveThbMinor,
      },
    };
  }

  const amount = numeric(event.current?.sale_amount);
  const currency = String(event.current?.currency ?? 'THB').toUpperCase();
  const occurredAt = new Date(String(event.occurred_at ?? ''));
  if (Number.isNaN(occurredAt.getTime())) {
    throw new Error('Conversion transition occurred_at is required for FX.');
  }
  const quote =
    currency === 'THB'
      ? { rate: 1, as_of: occurredAt, source: 'identity:THB' }
      : await fx.quoteToThb(currency, occurredAt);
  if (!quote) throw new QuestFxUnavailableError(currency);
  // #3106 owner call 2: goal progress is not money. It counts an order's
  // value toward a points goal; nobody is paid, charged or shown a balance
  // from it, and FX already moves it on every partner update. So it keeps
  // the nearest whole satang (a 999.999 THB order counts 1,000.00) and is the
  // one written exception to "cut, never round"
  // (knowledge/ledger/conversion-net.md).
  const originalAmountMinor = Math.round(amount * 100);
  const normalized = Math.round(amount * quote.rate * 100);
  return {
    delta_thb_minor: normalized - previousActiveThbMinor,
    active_thb_minor: normalized,
    snapshot: {
      original_amount_minor: originalAmountMinor,
      original_currency: currency,
      fx_rate_to_thb: quote.rate,
      fx_as_of: quote.as_of,
      fx_source: quote.source,
      normalized_thb_minor: normalized,
    },
  };
}

/**
 * #6458 Part 2: the THB quote a conversion event can need, or null when it
 * needs none. It asks in exactly the cases where `contributionFromConversion`
 * asks the rate provider: an affiliate conversion that is not reversed, is
 * earning-eligible, is not in THB and has a valid `occurred_at`. Whether a
 * spend task will read the quote is only known inside the transaction, so an
 * eligible non-THB conversion always asks.
 */
export function questFxQuoteNeededForEvent(
  sourceType: string,
  payload: Record<string, unknown>,
): { currency: string; at: Date } | null {
  if (sourceType !== 'affiliate_conversion') return null;
  const event = payload as ConversionEventPayload;
  if (event.event_type === 'reversed') return null;
  if (!isEarningEligible(event.current)) return null;
  const currency = String(event.current?.currency ?? 'THB').toUpperCase();
  if (currency === 'THB') return null;
  const at = new Date(String(event.occurred_at ?? ''));
  if (Number.isNaN(at.getTime())) return null;
  return { currency, at };
}

type SeededQuestFxQuote = { quote: QuestFxQuote | null } | { error: unknown };

/** One quote per currency and completed reference date. */
function questFxQuoteKey(currency: string, at: Date): string {
  const referenceDate = completedFxReferenceDate(at) ?? 'invalid';
  return `${currency.trim().toUpperCase()}:${referenceDate}`;
}

/**
 * #6458 Part 2: the per-event memo of THB quotes that the outbox transaction
 * reads. It never calls a rate provider. A currency and reference date it was
 * not seeded with answers "no quote", which a spend task turns into the
 * retryable QuestFxUnavailableError, as any missing quote always has. A seeded
 * answer, a failed one included, is the same on every read, so each attempt of
 * the transaction sees the same quote.
 */
export class QuestEventFxQuotes implements QuestFxRateProvider {
  constructor(
    private readonly seeded: ReadonlyMap<
      string,
      SeededQuestFxQuote
    > = new Map(),
  ) {}

  async quoteToThb(currency: string, at: Date): Promise<QuestFxQuote | null> {
    const entry = this.seeded.get(questFxQuoteKey(currency, at));
    if (!entry) return null;
    if ('error' in entry) throw entry.error;
    return entry.quote;
  }
}

/**
 * #6458 Part 2: fetches the one THB quote this event can need
 * (`questFxQuoteNeededForEvent`) and seeds the per-event memo with the answer.
 * The outbox consumer calls it after the lease and before the transaction
 * opens. It never throws: a failed fetch is seeded too, and is only read when
 * a task needs the quote.
 */
export async function prefetchQuestFxQuotesForEvent(
  provider: QuestFxRateProvider,
  sourceType: string,
  payload: Record<string, unknown>,
): Promise<QuestEventFxQuotes> {
  const seeded = new Map<string, SeededQuestFxQuote>();
  const needed = questFxQuoteNeededForEvent(sourceType, payload);
  if (needed) {
    const currency = needed.currency.trim().toUpperCase();
    const key = questFxQuoteKey(currency, needed.at);
    try {
      seeded.set(key, {
        quote: await provider.quoteToThb(currency, needed.at),
      });
    } catch (error) {
      seeded.set(key, { error });
    }
  }
  return new QuestEventFxQuotes(seeded);
}

export function matchesBrandPurchaseTask(
  task: Pick<CanonicalQuestTask, 'task_type'> & {
    offer_id?: number;
    merchant_id?: number;
  },
  conversion: Record<string, unknown>,
): boolean {
  return (
    task.task_type === 'brand_purchase' &&
    Number(task.offer_id) === numeric(conversion.offer_id) &&
    Number(task.merchant_id) === numeric(conversion.merchant_id)
  );
}

/**
 * Why an award was refused. The first two are real caps that were reached.
 * `max_referrals_per_user_missing` is a referral quest with no usable cap at
 * all (#2819 C4): it pays nothing, but it is not a limit the member reached,
 * so it is recorded apart and never reported as `cap_reached`.
 */
type AwardRefusal =
  | 'max_awards_per_user'
  | 'max_referrals_per_user'
  | 'max_referrals_per_user_missing';

type EffectContext = {
  quest: Quest & { _id: Types.ObjectId };
  task: CanonicalQuestTask;
  beneficiaryId: Types.ObjectId;
  refereeId?: Types.ObjectId;
  scopeKey: string;
  target: number;
  /**
   * Points this row pays on completion. Equal to `task.points` for every task
   * type except a two-half `friend_referral`, where each half carries its own
   * share — so `applyEffect` must never reach back to `task.points`.
   */
  awardPoints: number;
  /** Which half of a friend referral this row settles; absent otherwise. */
  referralStage?: ReferralStage;
  sourceAggregateId: string;
  conversion?: ConversionEventPayload;
  // #1060 Phase 8 — carried only for partner_action so applyEffect can pick
  // between the rank-bearing `quest:` ledger namespace and the display-only
  // `partnersoft:` namespace. See applyEffect for the actual routing.
  partnerRankBearing?: boolean;
  partnerKey?: string;
};

/** True only for a refusal by a cap that exists and was reached. */
function capLimitReached(refusal: AwardRefusal | null): boolean {
  return refusal !== null && refusal !== 'max_referrals_per_user_missing';
}

function canonicalTaskForQuest(
  quest: Quest & { _id: Types.ObjectId },
  raw: unknown,
): CanonicalQuestTask {
  const documentLike = raw as {
    toObject?: () => Record<string, unknown>;
  };
  const record =
    typeof documentLike.toObject === 'function'
      ? documentLike.toObject()
      : (raw as Record<string, unknown>);
  return canonicalizeStoredQuestTask(
    String(quest._id),
    record,
    quest.reward_model,
  ) as unknown as CanonicalQuestTask;
}

/**
 * The shop a brand_purchase task points at, as the customer sees it. The name
 * follows the shop page (#2839, #2872): the linked Brand's name from
 * `brandNames`, else the display or partner name without programme text.
 */
export function customerOffer(
  task: CanonicalQuestTask,
  brandNames?: LinkedBrandNames,
) {
  if (task.task_type !== 'brand_purchase') return undefined;
  const populated =
    task.offer &&
    typeof task.offer === 'object' &&
    !(task.offer instanceof Types.ObjectId)
      ? (task.offer as Record<string, unknown>)
      : undefined;
  const id = String(populated?._id ?? task.offer ?? '');
  const logo =
    populated?.logo_desktop ??
    populated?.logo_mobile ??
    populated?.logo_circle ??
    populated?.logo;
  return {
    id,
    name: populated ? customerOfferName(populated, brandNames) : '',
    ...(logo ? { logo_url: String(logo) } : {}),
    ...(id ? { shop_path: `/shop/${encodeURIComponent(id)}` } : {}),
  };
}

/**
 * A friend referral settles in up to two independent halves, each its own
 * progress row: `joined` when the friend's account appears, `purchased` when
 * their first cashback is approved. Two rows rather than one row with a
 * target of two, so the existing award/compensation machinery reverses a
 * refunded purchase without disturbing the half that was already earned.
 */
export type ReferralStage = 'joined' | 'purchased';

/** Days a referred friend has, from signing up, to make a counting purchase. */
export const REFERRAL_PURCHASE_WINDOW_DAYS = 90;

export function referralScopeKey(
  beneficiaryId: Types.ObjectId,
  refereeId: Types.ObjectId,
  stage: ReferralStage,
): string {
  return `referrer:${beneficiaryId.toHexString()}:referee:${refereeId.toHexString()}:stage:${stage}`;
}

/**
 * A progress row that has paid its beneficiary at some point: active now,
 * completed, or awarded in an earlier epoch (#2819 C6). The one definition:
 * the referral fences in this file use it, and so does the admin inviter
 * repair's undo (#2608 D17), which must refuse once the repaired inviter has
 * been paid quest points for the friend.
 */
export function everAwardedProgressFilter() {
  return {
    $or: [
      { active_award: true },
      { completed: true },
      { award_epoch: { $gt: 0 } },
    ],
  };
}

/**
 * `account_created` pays the whole task value the moment the friend joins.
 * `first_earning_conversion` splits it in half.
 *
 * The halves are floor/remainder rather than two rounded halves so they always
 * sum back to the task value. Publish preflight refuses an odd `points` for the
 * split rule, so in practice both halves are equal; this keeps an odd value
 * inherited from older data honest instead of quietly minting or losing a point.
 */
/**
 * True when a purchase falls inside the referred friend's counting window.
 * A purchase dated before the account existed is refused rather than treated
 * as day zero — it means the attribution is wrong, not that it was early.
 */
export function withinReferralPurchaseWindow(
  joinedAt: Date,
  purchasedAt: Date,
  windowDays?: number | null,
): boolean {
  const elapsedMs = purchasedAt.getTime() - joinedAt.getTime();
  if (elapsedMs < 0) return false;
  /*
   * `windowDays` is the friend's OWN stamp (`User.referral_window_days`), set
   * at registration from the programme setting of the day (#2598). It is read
   * from the friend rather than live, so changing the setting can never shorten
   * a window somebody was already promised — the number is on screen to
   * customers, and moving it under an existing friend would retract that.
   *
   * Absent, or anything that is not a whole number of days, falls back to the
   * shipped 90: every account referred before the setting existed carries no
   * stamp, and 90 is precisely what those friends were told.
   */
  const days =
    typeof windowDays === 'number' &&
    Number.isInteger(windowDays) &&
    windowDays >= 1
      ? windowDays
      : REFERRAL_PURCHASE_WINDOW_DAYS;
  return elapsedMs <= days * 24 * 60 * 60 * 1000;
}

/**
 * Which date decides the quest a task's award belongs to.
 *
 * Every other task type is judged on when the event happened — a purchase
 * counts toward the campaign it was made in. A referral cannot be: the friend
 * has REFERRAL_PURCHASE_WINDOW_DAYS to buy something, and cashback then takes
 * weeks more to approve, so the purchased half almost always lands after the
 * campaign closed. Anchoring it to the day the friend JOINED keeps both halves
 * on the same quest — the one that was live when the invite paid off.
 *
 * Falls back to the event date when no join date is known, which keeps the
 * behaviour of an unattributable row identical to the old rule.
 */
export function questTaskWindowDate(
  taskType: string,
  eventSelectionAt: Date,
  refereeJoinedAt: Date | null,
): Date {
  return taskType === 'friend_referral' && refereeJoinedAt
    ? refereeJoinedAt
    : eventSelectionAt;
}

export function referralStageAwardPoints(
  // Structural rather than Pick<CanonicalQuestTask, …>: that type is a union
  // and `completion_rule` lives on only some of its members, so Pick narrows
  // to the shared keys and drops the very field this reads.
  task: {
    points: number;
    completion_rule?: 'account_created' | 'first_earning_conversion';
  },
  stage: ReferralStage,
): number {
  const points = Number(task.points);
  if (task.completion_rule !== 'first_earning_conversion') return points;
  const joined = Math.floor(points / 2);
  return stage === 'joined' ? joined : points - joined;
}

/**
 * #2819 C3 — the one friend_referral task in a quest that may pay a referral.
 *
 * Save and publish refuse a second enabled referral task, but a quest stored
 * before that rule can still hold two, and each would pay every friend: the
 * per-inviter cap lets an already-counted friend through, so a second task was
 * a second payment rather than a refusal. The lowest `sort_order` wins; on a
 * tie the task stored first does, so the choice never depends on anything but
 * the quest document itself.
 */
function primaryReferralTaskKey(
  tasks: ReadonlyArray<
    Pick<CanonicalQuestTask, 'task_key' | 'task_type' | 'enabled'> & {
      sort_order?: number;
    }
  >,
): string | undefined {
  let primary: (typeof tasks)[number] | undefined;
  for (const task of tasks) {
    if (!task.enabled || task.task_type !== 'friend_referral') continue;
    if (!primary || Number(task.sort_order) < Number(primary.sort_order)) {
      primary = task;
    }
  }
  return primary?.task_key;
}

/**
 * Which friend a referral progress row belongs to.
 *
 * A friend's two halves share a `referee_user_id`, so counting distinct keys
 * counts PEOPLE rather than payments. The fallbacks matter: a row is never
 * dropped for lacking an identity, because a dropped row silently understates
 * how many friends a member has invited.
 */
function referralFriendKey(row: {
  referee_user_id?: unknown;
  progress_scope_key?: unknown;
  _id?: unknown;
}): string {
  const refereeId = String(row.referee_user_id ?? '').trim();
  if (refereeId) return refereeId;
  // The scope key carries the same pair; strip the stage so both halves agree.
  const scope = String(row.progress_scope_key ?? '')
    .trim()
    .replace(/:stage:[^:]*$/, '');
  if (scope) return scope;
  return String(row._id ?? '');
}

@Injectable()
export class QuestTaskProgressService {
  constructor(
    private readonly awards: QuestTaskAwardsPort,
    @Inject(QUEST_FX_RATE_PROVIDER)
    private readonly fx: QuestFxRateProvider,
    private readonly failureHook: QuestEngineFailureInjectionHook,
    @Inject(REVENUECAT_OPTIONS)
    private readonly revenueCatOptions: RevenueCatOptions,
    /**
     * #2586 — when REFERRAL_V2_ENABLED was first seen on. Optional: without it
     * there is no line, and every friend stays on the old rules.
     */
    @Optional()
    @Inject(REFERRAL_V2_START_LINE_PROVIDER)
    private readonly referralV2StartLine?: ReferralV2StartLineProvider,
  ) {}

  /**
   * A token for the transaction the caller already opened. No session stays
   * `null`: the adapter then passes `{ session: undefined }`, which is what
   * those calls sent before the move. A session with no open transaction is
   * refused by `mongoTokenFor` (it throws), never sent as no session, so a
   * write cannot fall out of the caller's transaction unseen. This does not
   * call `inTransaction()` (docs/agents/lessons/api, 16 Nov).
   */
  private awardTx(session?: ClientSession | TransactionToken): AwardTx {
    if (!session) return null;
    if (
      typeof session === 'object' &&
      'kind' in session &&
      session.kind === 'transaction-token'
    ) {
      return session;
    }
    return mongoTokenFor(session as ClientSession);
  }

  /** Cached once drawn: the line is written once and never moves. */
  private referralV2Line: Date | null = null;

  /**
   * #2586 rule 5 — whether the approved rules apply to a friend who joined at
   * `friendJoinedAt`. With the switch off this returns false without reading
   * anything, so the flag-off path is the code path that ran before.
   *
   * A failed read of the line is NOT swallowed: it aborts the transaction and
   * the outbox row is retried, rather than judging a friend under the wrong
   * rules.
   */
  private async referralV2Applies(
    friendJoinedAt: Date | null,
  ): Promise<boolean> {
    if (!isReferralV2Enabled()) return false;
    if (!friendJoinedAt || !this.referralV2StartLine) return false;
    if (!this.referralV2Line) {
      this.referralV2Line = await this.referralV2StartLine();
    }
    return referralV2AppliesToFriend({
      enabled: true,
      startedAt: this.referralV2Line,
      friendJoinedAt,
    });
  }

  /**
   * #2586 rule 3 — under the approved rules a join-half event is placed by the
   * day the friend JOINED, not by when the row was written. The phone rescue
   * is dated when the phone was verified, which may be after the quest the
   * friend joined in has ended; that quest is still the one they count for.
   * Null when the rules do not apply, which leaves the event's own date.
   */
  private async referralV2JoinAnchor(
    sourceType: string,
    payload: Record<string, unknown>,
    session: ClientSession | TransactionToken,
  ): Promise<Date | null> {
    if (sourceType !== 'account_registration') return null;
    if (!isReferralV2Enabled()) return null;
    const friendId = objectId(payload.user_id);
    if (!friendId || !objectId(payload.referrer_id)) return null;
    const friend = (await this.awards.userFindById(
      friendId,
      null,
      this.awardTx(session),
      false,
    )) as unknown as { createdAt?: unknown } | null;
    const joinedAt = validDate(friend?.createdAt);
    return (await this.referralV2Applies(joinedAt)) ? joinedAt : null;
  }

  /**
   * #6458 Part 2: the outbox consumer calls this after it leases a row and
   * before its transaction opens, and hands the quotes to
   * `applyOutboxInSession`. Nothing inside the transaction fetches a quote.
   */
  prefetchOutboxFx(
    outbox: QuestOutboxDocument | Record<string, unknown>,
  ): Promise<QuestEventFxQuotes> {
    return prefetchQuestFxQuotesForEvent(
      this.fx,
      String(outbox.source_type),
      (outbox.payload ?? {}) as Record<string, unknown>,
    );
  }

  async applyOutboxInSession(
    outbox: QuestOutboxDocument | Record<string, unknown>,
    session: ClientSession | TransactionToken,
    // #6458 Part 2: the quotes `prefetchOutboxFx` fetched before the
    // transaction opened. Unseeded, every quote answers "no quote".
    eventFx: QuestEventFxQuotes = new QuestEventFxQuotes(),
  ): Promise<Record<string, unknown>> {
    const sourceType = String(outbox.source_type);
    const sourceEventId = String(outbox.source_event_id);
    const payload = (outbox.payload ?? {}) as Record<string, unknown>;
    const existing = await this.awards.ingestionFindOne(
      { source_type: sourceType, source_event_id: sourceEventId },
      this.awardTx(session),
    );
    if (
      existing &&
      ['completed', 'ignored', 'quarantined'].includes(existing.status)
    ) {
      return { duplicate: true, ...(existing.outcome ?? {}) };
    }
    if (!existing) {
      await this.awards.ingestionCreate(
        {
          source_type: sourceType,
          source_event_id: sourceEventId,
          status: 'processing',
        },
        this.awardTx(session),
      );
    } else {
      await this.awards.ingestionUpdateOne(
        { _id: existing._id },
        { $set: { status: 'processing' }, $unset: { error_code: 1 } },
        this.awardTx(session),
      );
    }
    await this.failureHook.afterStage('after_ingestion_claim');

    const occurredAt = validDate(outbox.occurred_at);
    if (!occurredAt) throw new Error('Quest outbox occurred_at is invalid.');
    // Account events select by account creation. Conversion events select by
    // immutable purchase time, so a pending conversion purchased in-window can
    // approve (and later reverse/correct) after the campaign has ended.
    const selectionAt =
      (await this.referralV2JoinAnchor(sourceType, payload, session)) ??
      questEventSelectionDate(sourceType, payload, occurredAt);
    // A conversion carries two candidate anchors: the purchase itself, and —
    // when the buyer was referred — the day they joined, which is what a
    // referral's purchased half is judged on (see questTaskWindowDate). Both
    // windows are searched, then each task is held to its own anchor below.
    const refereeJoinedAt = await this.refereeJoinedAtForEvent(
      sourceType,
      payload,
      session,
    );
    const anchors = [
      selectionAt,
      ...(refereeJoinedAt && refereeJoinedAt.getTime() !== selectionAt.getTime()
        ? [refereeJoinedAt]
        : []),
    ];
    // `close` removes a quest from customer-facing discovery but is not an
    // economic cutoff. A conversion purchased inside the immutable campaign
    // window may approve, reverse, or correct after the campaign is closed.
    const candidates = (await this.awards.questFind(
      {
        reward_model: 'task_v2',
        publication_status: { $ne: 'draft' },
        $or: anchors.map((anchor) => ({
          start_date: { $lte: anchor },
          end_date: { $gte: anchor },
        })),
      },
      this.awardTx(session),
    )) as Array<Quest & { _id: Types.ObjectId }>;
    const outcomes: Array<Record<string, unknown>> = [];
    for (const candidate of candidates) {
      const quest = await this.adoptQuestRevision(candidate, session);
      const questStart = new Date(quest.start_date);
      const questEnd = new Date(quest.end_date);
      if (
        !anchors.some((anchor) => anchor >= questStart && anchor <= questEnd)
      ) {
        continue;
      }
      const tasks = (quest.tasks ?? []).map((task) =>
        canonicalTaskForQuest(quest, task),
      );
      const referralTaskKey = primaryReferralTaskKey(tasks);
      for (const task of tasks) {
        if (!task.enabled) continue;
        // Each task answers to its own anchor. Without this the widened query
        // above would let a purchase made months after a campaign closed
        // satisfy that campaign's brand_purchase task.
        const taskWindowAt = questTaskWindowDate(
          task.task_type,
          selectionAt,
          refereeJoinedAt,
        );
        if (taskWindowAt < questStart || taskWindowAt > questEnd) continue;
        const effect = await this.effectForEvent(
          quest,
          task,
          sourceType,
          String(outbox.aggregate_id),
          payload,
          session,
        );
        if (!effect) continue;
        if (
          task.task_type === 'friend_referral' &&
          task.task_key !== referralTaskKey &&
          !(await this.holdsActiveAward(
            quest._id,
            task.task_key,
            effect.scopeKey,
            session,
          ))
        ) {
          continue;
        }
        const audienceEligible = await this.isAudienceEligibleInSession(
          quest,
          effect.beneficiaryId,
          selectionAt,
          session,
        );
        if (!effect.conversion && !audienceEligible) {
          continue;
        }
        const outcome = await this.applyEffect(
          effect,
          sourceType,
          sourceEventId,
          Number(outbox.transition_version),
          audienceEligible,
          session,
          eventFx,
          selectionAt,
        );
        if (outcome) outcomes.push(outcome);
      }
    }

    const status = outcomes.length > 0 ? 'completed' : 'ignored';
    const outcome = { effects: outcomes, effect_count: outcomes.length };
    await this.awards.ingestionUpdateOne(
      { source_type: sourceType, source_event_id: sourceEventId },
      { $set: { status, outcome, completed_at: new Date() } },
      this.awardTx(session),
    );
    await this.failureHook.afterStage('after_outcome_update');
    return outcome;
  }

  private async adoptQuestRevision(
    candidate: Quest & { _id: Types.ObjectId },
    session: ClientSession | TransactionToken,
  ): Promise<Quest & { _id: Types.ObjectId }> {
    let quest = candidate;
    for (let attempts = 0; attempts < 5; attempts += 1) {
      if (quest.task_v2_state_frozen_at) return quest;
      const revision = Number(quest.config_revision ?? 0);
      const adopted = await this.awards.questUpdateOne(
        {
          _id: quest._id,
          reward_model: 'task_v2',
          publication_status: { $ne: 'draft' },
          config_revision: revision,
          $or: [
            { task_v2_state_frozen_at: { $exists: false } },
            { task_v2_state_frozen_at: null },
            { task_v2_state_frozen_revision: revision },
          ],
        },
        {
          $set: {
            task_v2_state_frozen_at: new Date(),
            task_v2_state_frozen_revision: revision,
            task_v2_state_frozen_reason: 'outbox',
          },
        },
        this.awardTx(session),
      );
      if (adopted.matchedCount === 1) {
        quest.task_v2_state_frozen_at = new Date();
        quest.task_v2_state_frozen_revision = revision;
        quest.task_v2_state_frozen_reason = 'outbox';
        return quest;
      }
      const current = (await this.awards.questFindById(
        quest._id,
        this.awardTx(session),
      )) as (Quest & { _id: Types.ObjectId }) | null;
      if (!current) throw new Error(`Quest ${String(quest._id)} disappeared.`);
      quest = current;
    }
    throw new Error(
      `Quest ${String(candidate._id)} config fence did not converge.`,
    );
  }

  /**
   * The signup date of the user a conversion belongs to, when they were
   * referred by somebody. Null for every other event type, and for a buyer
   * who arrived on their own — in both cases there is no referral half to
   * place and the purchase date is the only anchor that matters.
   */
  private async refereeJoinedAtForEvent(
    sourceType: string,
    payload: Record<string, unknown>,
    session: ClientSession | TransactionToken,
  ): Promise<Date | null> {
    if (sourceType !== 'affiliate_conversion') return null;
    const current = (payload.current ?? {}) as Record<string, unknown>;
    const userId = objectId(current.user_id);
    if (!userId) return null;
    const buyer = (await this.awards.userFindById(
      userId,
      null,
      this.awardTx(session),
      false,
    )) as unknown as { referred_by?: string; createdAt?: unknown } | null;
    if (!buyer?.referred_by) return null;
    return validDate(buyer.createdAt);
  }

  private async effectForEvent(
    quest: Quest & { _id: Types.ObjectId },
    task: CanonicalQuestTask,
    sourceType: string,
    sourceAggregateId: string,
    payload: Record<string, unknown>,
    session: ClientSession | TransactionToken,
  ): Promise<EffectContext | null> {
    if (sourceType === 'account_registration') {
      // Both completion rules pay something here. `account_created` pays the
      // whole task value; `first_earning_conversion` pays the joined half now
      // and leaves the purchased half to the conversion branch below.
      if (task.task_type !== 'friend_referral') return null;
      const beneficiaryId = objectId(payload.referrer_id);
      const refereeId = objectId(payload.user_id);
      if (!beneficiaryId || !refereeId || beneficiaryId.equals(refereeId)) {
        return null;
      }
      // No phone-verification gate. #2246 added one because the flat 50-point
      // signup bonus was farmable, and it made every sign-up method that
      // cannot prove a phone — LINE, Google, Apple, wallet — silently worth
      // nothing to the referrer. Every sign-up method counts; farming is
      // bounded instead by the per-inviter cap (acquireAwardCapacity, #2819)
      // and, for rescued referrals, by the join-date rule just below.
      //
      // #2586 rule 7 — under the approved rules the phone gate is back, for
      // the join half only. A friend with no verified phone pays nothing now;
      // verifying later queues the phone-verified rescue, which pays then.
      if (!(await this.referralV2JoinPhoneGatePasses(refereeId, session))) {
        return null;
      }
      // #4336 slice B2 review M2: the inviter and every account merged
      // into it are one inviter for the fences below.
      const family = await this.mergeFamily(beneficiaryId, session);
      if (
        payload.base_referral_reconciliation_required === true &&
        !(await this.recoveredReferralMayScore(
          quest,
          beneficiaryId,
          refereeId,
          session,
          family,
        ))
      ) {
        return null;
      }
      const scopeKey = referralScopeKey(beneficiaryId, refereeId, 'joined');
      /*
       * One friend earns their inviter the joined points ONCE, ever. The scope
       * key names the pair and the stage and carries no quest, so this asks the
       * real question across every quest that has ever run — which the
       * quest-scoped unique index cannot.
       */
      // Only a row that actually paid counts, and only in another quest. A
      // row this quest's own cap refused, or one refused in an overlapping
      // quest (at its cap, or with none configured), paid nothing, so it must
      // not stand in for a payment here (#2819 C6).
      const priorAward = await this.awards.progressFindOne(
        {
          progress_scope_key: scopeKey,
          quest_id: { $ne: quest._id },
          ...this.everAwardedFilter(),
        },
        null,
        this.awardTx(session),
      );
      if (referralJoinedAlreadyPaid(priorAward, quest._id)) return null;
      if (
        await this.halfPaidToMergedAccount(family, refereeId, 'joined', session)
      ) {
        return null;
      }

      return {
        quest,
        task,
        beneficiaryId,
        refereeId,
        scopeKey,
        target: 1,
        awardPoints: referralStageAwardPoints(task, 'joined'),
        referralStage: 'joined',
        sourceAggregateId,
      };
    }

    // #1060 Phase 8 — partner_action live path. This MUST land before the
    // affiliate-only early return: a partner S2S event is not a conversion,
    // and the source_type/source_event_id it carries (`partner_action` /
    // `partner:<partner_key>:<event_id>`) is what the ingest service
    // put on the outbox.
    if (sourceType === 'partner_action') {
      if (task.task_type !== 'partner_action') return null;
      const partnerKey = String(payload.partner_key ?? '')
        .trim()
        .toLowerCase();
      const actionKey = String(payload.action_key ?? '')
        .trim()
        .toLowerCase();
      if (!partnerKey || !actionKey) return null;
      // (partner_key, action_key) is the composite match. A partner S2S event
      // that names a different action_key must not mint another partner_action
      // task on the same quest — that's how "click ≠ mint" stays honest.
      if (task.partner_key !== partnerKey || task.action_key !== actionKey) {
        return null;
      }
      const beneficiaryId = objectId(payload.user_id);
      if (!beneficiaryId) return null;
      // rank_bearing is authoritative from the outbox payload (ingest reads it
      // from the frozen PartnerAction snapshot). We don't re-derive it from the
      // partner registry here so a mid-flight registry edit can't retro-flip a
      // display-only award onto the rank-bearing leaderboard. Missing/malformed
      // → treat as display-only, which is the safer half of the split.
      const rankBearing = payload.rank_bearing === true;
      return {
        quest,
        task,
        beneficiaryId,
        scopeKey: `user:${beneficiaryId.toHexString()}`,
        target: 1,
        awardPoints: task.points,
        sourceAggregateId,
        partnerRankBearing: rankBearing,
        partnerKey,
      };
    }

    if (sourceType !== 'affiliate_conversion') return null;
    const conversion = payload as ConversionEventPayload;
    const current = conversion.current ?? {};
    const userId = objectId(current.user_id);
    if (!userId) return null;
    if (task.task_type === 'brand_purchase') {
      if (!matchesBrandPurchaseTask(task, current)) {
        return null;
      }
      return {
        quest,
        task,
        beneficiaryId: userId,
        scopeKey: `user:${userId.toHexString()}`,
        target: 1,
        awardPoints: task.points,
        sourceAggregateId,
        conversion,
      };
    }
    if (task.task_type === 'spend_target') {
      return {
        quest,
        task,
        beneficiaryId: userId,
        scopeKey: `user:${userId.toHexString()}`,
        target: task.target_thb_minor,
        awardPoints: task.points,
        sourceAggregateId,
        conversion,
      };
    }
    // partner_action never arrives via affiliate_conversion; friend_referral
    // is the only remaining conversion-driven task type that carries
    // completion_rule. Narrow before reading so CanonicalPartnerActionTask
    // cannot widen the access and break tsc.
    if (task.task_type !== 'friend_referral') return null;
    if (task.completion_rule !== 'first_earning_conversion') return null;
    // #4336 review round 2 (MR2-2): the friend is the account whose tag or
    // click made the order, the `merged_from_user_id` pin on an order a merge
    // moved or forwarded, never the kept account it now sits on. The same
    // friend as the cash bonus (`referralFriendOf`), so a merge pays or takes
    // back no referral half: C's inviter is paid as with no merge.
    const pin = (current as { merged_from_user_id?: unknown })
      .merged_from_user_id;
    const pinnedFriend = pin == null ? null : objectId(pin);
    if (pin != null && !pinnedFriend) return null;
    const friendId = pinnedFriend ?? userId;
    const referee = (await this.awards.userFindById(
      friendId,
      null,
      this.awardTx(session),
      false,
    )) as unknown as {
      referred_by?: string;
      createdAt?: unknown;
      referral_window_days?: number;
    } | null;
    const inviterId = objectId(referee?.referred_by);
    if (!inviterId) return null;
    // #4336 review round 1 money L3: an inviter merged into another account
    // is that account (read raw), before the self check: a kept account
    // invited by its own closed account earns nothing on its own purchase,
    // and no points land on an account nobody can sign in to. A merge link
    // that cannot be followed pays no half (fail closed).
    let beneficiaryId: Types.ObjectId;
    let friendKeptId = friendId;
    // The inviter's rows as the chain was followed, so the kept account's
    // merge list (#4336 slice B2 review M2) costs no read of its own.
    const inviterRows = new Map<string, MergeLinkRow>();
    try {
      beneficiaryId = await resolveMergedUserId(inviterId, async (id) => {
        const row = (await this.awards.userFindById(
          id,
          MERGE_FAMILY_LINK_PROJECTION,
          this.awardTx(session),
          true,
        )) as unknown as MergeLinkRow | null;
        if (row) inviterRows.set(id.toHexString(), row);
        return row;
      });
      if (pinnedFriend) {
        friendKeptId = await resolveMergedUserId(
          pinnedFriend,
          this.awards.mergeLinkLoader(
            this.awardTx(session),
          ) as MergeLinkLoader<MergeLinkRow>,
        );
      }
    } catch (error) {
      if (error instanceof MergedAccountUnresolvedError) return null;
      throw error;
    }
    // The friend, the order's owner and the friend's kept account are one
    // person: an inviter that is any of them is a self-referral.
    if (
      beneficiaryId.equals(friendId) ||
      beneficiaryId.equals(userId) ||
      beneficiaryId.equals(friendKeptId)
    ) {
      return null;
    }
    // The friend has REFERRAL_PURCHASE_WINDOW_DAYS from signing up to buy
    // something that counts. Measured signup → purchase, not signup → cashback
    // approval: a shop can sit on an approval for two months, and the referrer
    // should not lose a half because of the merchant's own settlement pace.
    //
    // A missing or unparseable signup date fails closed. It is the anchor for
    // the whole rule, and guessing it would silently widen the window to
    // forever for exactly the rows whose provenance is already doubtful.
    const joinedAt = validDate(referee?.createdAt);
    const purchasedAt = validDate(current.datetime_conversion);
    if (!joinedAt || !purchasedAt) return null;
    // The friend's own stamped window, not the current setting — see
    // `withinReferralPurchaseWindow`. Unstamped friends keep the shipped 90.
    if (
      !withinReferralPurchaseWindow(
        joinedAt,
        purchasedAt,
        referee?.referral_window_days,
      )
    ) {
      return null;
    }
    const scopeKey = referralScopeKey(beneficiaryId, friendId, 'purchased');
    const family = await this.mergeFamily(
      beneficiaryId,
      session,
      inviterRows.get(beneficiaryId.toHexString()) ?? null,
    );
    // #2586 rule 1 — under the approved rules the purchased half, like the
    // joined half, pays once per friend across every quest. Two overlapping
    // quests both contain the join date, and each would otherwise pay it. A
    // half this quest already holds stays reversible.
    // #4336 slice B2 review M2: a half paid to an account merged into the
    // beneficiary was paid to this inviter, in any quest and under any rules.
    if (
      (((await this.referralV2Applies(joinedAt)) &&
        referralJoinedAlreadyPaid(
          await this.awards.progressFindOne(
            {
              progress_scope_key: scopeKey,
              quest_id: { $ne: quest._id },
              ...this.everAwardedFilter(),
            },
            null,
            this.awardTx(session),
          ),
          quest._id,
        )) ||
        (await this.halfPaidToMergedAccount(
          family,
          friendId,
          'purchased',
          session,
        ))) &&
      !(await this.holdsActiveAward(
        quest._id,
        task.task_key,
        scopeKey,
        session,
      ))
    ) {
      return null;
    }
    // An inviter credited on their own word earns cash from this purchase
    // through `referred_by`, but no quest points (D1). Returning here also
    // writes no progress row, so the friend takes none of the inviter's slots.
    // A half already paid before this check stays reversible: while it is
    // active the only ledger move left to it is a removal.
    if (
      (await this.restsOnInviterWord(friendId, family, session)) &&
      !(await this.holdsActiveAward(
        quest._id,
        task.task_key,
        scopeKey,
        session,
      ))
    ) {
      return null;
    }
    return {
      quest,
      task,
      beneficiaryId,
      refereeId: friendId,
      scopeKey,
      target: 1,
      awardPoints: referralStageAwardPoints(task, 'purchased'),
      referralStage: 'purchased',
      sourceAggregateId,
      conversion,
    };
  }

  /**
   * #2586 rule 7 — true unless the approved rules apply to this friend and
   * they have no verified phone. The friend is read inside the transaction.
   */
  private async referralV2JoinPhoneGatePasses(
    refereeId: Types.ObjectId,
    session: ClientSession | TransactionToken,
  ): Promise<boolean> {
    if (!isReferralV2Enabled()) return true;
    const friend = (await this.awards.userFindById(
      refereeId,
      null,
      this.awardTx(session),
      false,
    )) as unknown as {
      createdAt?: unknown;
      verified_phone_e164?: unknown;
    } | null;
    if (!(await this.referralV2Applies(validDate(friend?.createdAt)))) {
      return true;
    }
    return friendHasVerifiedPhone(friend);
  }

  /**
   * #2819 — whether a RESCUED referral may score in this quest.
   *
   * Both rescue doors — the phone-verified recovery and the reconciler's
   * attribution repair, whose row the claim paths reuse — date their outbox
   * row at the moment of rescue, and an account event picks whichever quest is
   * live then. Without this, a friend who joined months before the quest
   * scored into it the day they next signed in by phone: a historical backfill
   * onto a board that pays prizes. The original sign-up row needs no such
   * check; its own date, which is the join, already chose the quest.
   *
   * Recognised by `base_referral_reconciliation_required`, which the shared
   * builder in referral-phone-verified-recovery.ts puts on every rescue row and
   * the sign-up row never carries.
   *
   * Fails closed. The join date is the whole rule, so a friend whose date is
   * missing or unreadable does not score. So does a row naming an inviter the
   * friend does not have: rescue rows are queued FROM the stored
   * `referred_by`, and this consumer otherwise trusts the payload's inviter.
   */
  private async recoveredReferralMayScore(
    quest: Quest & { _id: Types.ObjectId },
    referrerId: Types.ObjectId,
    refereeId: Types.ObjectId,
    session: ClientSession | TransactionToken,
    family: readonly Types.ObjectId[] = [referrerId],
  ): Promise<boolean> {
    const friend = (await this.awards.userFindById(
      refereeId,
      null,
      this.awardTx(session),
      false,
    )) as unknown as { referred_by?: unknown; createdAt?: unknown } | null;
    if (!objectId(friend?.referred_by)?.equals(referrerId)) return false;
    const joinedAt = validDate(friend?.createdAt);
    const questStart = validDate(quest.start_date);
    if (!joinedAt || !questStart || joinedAt < questStart) return false;
    // The phone rescue is held where it is queued too, but that check can be
    // missed or raced; this is the one at the point of payment (D1).
    return !(await this.restsOnInviterWord(refereeId, family, session));
  }

  /**
   * #4336 slice B2 review M2: the inviter and every account merged into it
   * (`mergeFamilyIds`), read raw inside the transaction. An inviter that was
   * never a kept account is its own family, at the cost of one `_id` read
   * (none when the caller already read its row).
   */
  private async mergeFamily(
    inviterId: Types.ObjectId,
    session: ClientSession | TransactionToken,
    row?: MergeLinkRow | null,
  ): Promise<Types.ObjectId[]> {
    const own =
      row ??
      ((await this.awards.userFindById(
        inviterId,
        MERGE_FAMILY_LINK_PROJECTION,
        this.awardTx(session),
        true,
      )) as unknown as MergeLinkRow | null);
    if (!own) return [inviterId];
    const family = await mergeFamilyIds(
      { ...own, _id: inviterId },
      async (ids) =>
        (await this.awards.userFindLean(
          { _id: { $in: ids } },
          MERGED_LIST_PROJECTION,
          this.awardTx(session),
        )) as unknown as MergedListRow[],
    );
    return family.length > 0 ? family : [inviterId];
  }

  /**
   * #4336 slice B2 review M2: whether this friend's half (`stage`) was
   * already paid to an account merged into the inviter, in this quest or any
   * other. The inviter's own key keeps its own fences (the unique index in
   * this quest, `referralJoinedAlreadyPaid` across quests); this asks only
   * the other keys of the family, so a never-merged inviter sends no query.
   */
  private async halfPaidToMergedAccount(
    family: readonly Types.ObjectId[],
    refereeId: Types.ObjectId,
    stage: ReferralStage,
    session: ClientSession | TransactionToken,
  ): Promise<boolean> {
    const keys = family
      .slice(1)
      .map((id) => referralScopeKey(id, refereeId, stage));
    if (keys.length === 0) return false;
    const paid = await this.awards.progressFindOne(
      { progress_scope_key: { $in: keys }, ...this.everAwardedFilter() },
      null,
      this.awardTx(session),
    );
    return Boolean(paid);
  }

  /**
   * #2819 C2 (owner decision D1) — true when the friend's inviter was
   * established only by that inviter's own unvouched report, which earns cash
   * through `referred_by` but no quest points. The rule itself is
   * `attributionRestsOnInviterWord`, shared with the phone rescue so there is
   * one definition of it.
   *
   * Read inside the transaction, so a failed read aborts and retries the
   * outbox row rather than paying. Without the claim model there is no history
   * to read and the referral scores as it did before the check existed.
   *
   * Residual gap, stated so nobody assumes otherwise: the claim row is written
   * just after `referred_by` and its write failure is swallowed
   * (`creditReferralClaimNow`), so an event processed in between, or after a
   * lost claim row, sees no history and is treated as a link sign-up.
   */
  private async restsOnInviterWord(
    friendId: Types.ObjectId,
    inviters: readonly Types.ObjectId[],
    session: ClientSession | TransactionToken,
  ): Promise<boolean> {
    const claims = await this.awards.approvedClaims(
      friendId,
      this.awardTx(session),
    );
    if (!claims) return false;
    return attributionRestsOnInviterWord(
      claims as unknown as Record<string, unknown>[],
      inviters.map((id) => id.toHexString()),
    );
  }

  /**
   * #2819 — whether a referral row holds an active award. A referral the
   * current rules refuse (an outranked task, C3; an inviter's word, C2)
   * produces no new effect, but an award made before those rules must still
   * be reversible. While it is active, the only ledger move the transition
   * can make is a removal, so letting such a row through pays nothing new.
   */
  private async holdsActiveAward(
    questId: Types.ObjectId,
    taskKey: string,
    scopeKey: string,
    session: ClientSession | TransactionToken,
  ): Promise<boolean> {
    const row = await this.awards.progressFindOne(
      {
        quest_id: questId,
        task_key: taskKey,
        progress_scope_key: scopeKey,
        active_award: true,
      },
      { _id: 1 },
      this.awardTx(session),
    );
    return Boolean(row);
  }

  private everAwardedFilter() {
    return everAwardedProgressFilter();
  }

  private async acquireAwardCapacity(
    quest: Quest & { _id: Types.ObjectId },
    task: CanonicalQuestTask,
    beneficiaryId: Types.ObjectId,
    refereeId: Types.ObjectId | undefined,
    session: ClientSession | TransactionToken,
  ): Promise<AwardRefusal | null> {
    // #4336 (#5199 review M2): a merged beneficiary is not locked, so its
    // award is refused (the transaction aborts), never written to it.
    const locked = await this.awards.userUpdateOne(
      { _id: beneficiaryId, ...NOT_MERGED },
      { $inc: { quest_task_award_lock_seq: 1 } },
      this.awardTx(session),
    );
    if (locked.matchedCount !== 1) {
      await this.awards.refuseMerged(beneficiaryId, this.awardTx(session));
      throw new Error('Quest award-cap beneficiary lock was not acquired.');
    }

    if (task.task_type === 'friend_referral') {
      return this.referralCapacity(quest, beneficiaryId, refereeId, session);
    }

    const awardCap = quest.reward_caps?.max_awards_per_user;
    if (awardCap !== null && awardCap !== undefined) {
      const awards = await this.awards.progressCount(
        {
          quest_id: quest._id,
          beneficiary_user_id: beneficiaryId,
          task_type: { $ne: 'brand_purchase' },
          ...this.everAwardedFilter(),
        },
        this.awardTx(session),
      );
      if (awards >= awardCap) return 'max_awards_per_user';
    }
    return null;
  }

  /**
   * #2819 (owner decision D1) — at most `max_referrals_per_user` distinct
   * friends score for one inviter in one quest, reversing #2538's "no
   * ceiling". The board pays prizes by rank, and uncapped referral points let
   * cheap sign-ups buy it. Referral points stay exempt from
   * `max_awards_per_user`, as #2538 left them.
   *
   * Counted in FRIENDS, not rows: a friend who joined and then bought owns
   * two progress rows, and both halves of a friend who holds a slot pay. The
   * (cap+1)th friend is refused on both halves, and the caller records
   * `cap_reason` on the progress row and in the outcome.
   *
   * A slot is held by any referral row that EVER awarded — `everAwardedFilter`,
   * the rule `max_awards_per_user` has always used and the pre-#2538 referral
   * cap used. A reversal (award_epoch > 0) takes the points back but keeps the
   * slot; only the purchased half can be reversed at all, so in practice a
   * counted friend stays counted.
   *
   * Concurrency: the caller has just incremented `quest_task_award_lock_seq`
   * on this inviter inside the same transaction. Two transactions awarding the
   * same inviter therefore write-conflict on that document; the loser aborts
   * and withTransaction re-runs it on a fresh snapshot that includes the
   * winner's progress row, so the count below can never be read stale and the
   * cap cannot be overrun. Within one process the outbox consumer drains
   * serially, oldest row first, so which friend takes the last slot follows
   * outbox order.
   *
   * Fails closed: a quest that reaches here without a positive cap (saved
   * before #2819, or not through the task save) pays no referral at all rather
   * than paying without limit. That refusal is `max_referrals_per_user_missing`
   * (C4), so neither the member nor an operator reads it as a cap that filled.
   */
  private async referralCapacity(
    quest: Quest & { _id: Types.ObjectId },
    beneficiaryId: Types.ObjectId,
    refereeId: Types.ObjectId | undefined,
    session: ClientSession | TransactionToken,
  ): Promise<
    'max_referrals_per_user' | 'max_referrals_per_user_missing' | null
  > {
    const cap = quest.reward_caps?.max_referrals_per_user;
    if (!isPositiveReferralCap(cap)) return 'max_referrals_per_user_missing';
    if (!refereeId) return 'max_referrals_per_user';
    const counted = await this.awards.progressDistinct(
      'referee_user_id',
      {
        quest_id: quest._id,
        task_type: 'friend_referral',
        beneficiary_user_id: beneficiaryId,
        referee_user_id: { $exists: true },
        ...this.everAwardedFilter(),
      },
      this.awardTx(session),
    );
    if (counted.some((friend) => String(friend) === refereeId.toHexString())) {
      return null;
    }
    return counted.length >= cap ? 'max_referrals_per_user' : null;
  }

  private async isAudienceEligible(
    quest: Quest & { _id: Types.ObjectId },
    userId: Types.ObjectId,
    at: Date,
  ) {
    return this.audienceEligible(quest, userId, at, null);
  }

  private async isAudienceEligibleInSession(
    quest: Quest & { _id: Types.ObjectId },
    userId: Types.ObjectId,
    at: Date,
    session: ClientSession | TransactionToken,
  ) {
    return this.audienceEligible(quest, userId, at, this.awardTx(session));
  }

  private async audienceEligible(
    quest: Quest & { _id: Types.ObjectId },
    userId: Types.ObjectId,
    at: Date,
    tx: AwardTx,
  ) {
    if (quest.audience?.kind !== 'membership_tiers') return true;
    const tierIds = canonicalAudienceTierIds(quest.audience.tier_ids);
    if (!tierIds) return false;
    const membership = (await this.awards.membershipFindOne(
      {
        user_id: userId,
        tier_id: { $in: tierIds.map((tierId) => new Types.ObjectId(tierId)) },
      },
      tx,
      'empty',
    )) as unknown as MembershipAudienceRecord | null;
    return membershipQualifiesAt(membership, tierIds, at);
  }

  private async applyEffect(
    context: EffectContext,
    sourceType: string,
    sourceEventId: string,
    transitionVersion: number,
    audienceEligible: boolean,
    session: ClientSession | TransactionToken,
    eventFx: QuestEventFxQuotes,
    benefitAt: Date,
  ): Promise<Record<string, unknown> | null> {
    const {
      quest,
      task,
      beneficiaryId,
      refereeId,
      scopeKey,
      conversion,
      awardPoints,
    } = context;
    const identity = {
      quest_id: quest._id,
      task_key: task.task_key,
      progress_scope_key: scopeKey,
    };
    const previousProgress = (await this.awards.progressFindOne(
      identity,
      null,
      this.awardTx(session),
    )) as {
      _id?: unknown;
      current_value?: number;
      target_value?: number;
      completed?: boolean;
      active_award?: boolean;
      award_epoch: number;
      active_awarded_points?: unknown;
      active_gogopass_bonus_points?: unknown;
    } | null;
    // Non-conversion events (account_registration, partner_action) each move
    // progress by exactly 1 unit per event — every downstream branch that used
    // to hardcode `account_registration ? 1 : 0` needs partner_action here or
    // an accepted partner event would insert a contribution with delta=0 and
    // never advance the progress row (task_progress.current_value would stay
    // at 0 → no completion → no ledger row = silent no-op on the money path).
    let delta = deltaForNonConversionEvent(sourceType);
    let contributionSnapshot: Record<string, unknown> =
      contributionSnapshotForNonConversionEvent(sourceType);
    let activeValue = 0;
    let conversionIdentity: string | undefined;

    if (conversion) {
      conversionIdentity = canonicalConversionIdentity(
        conversion as unknown as Record<string, unknown>,
      );
      const stateIdentity = {
        ...identity,
        conversion_identity: conversionIdentity,
      };
      const priorState = (await this.awards.conversionFindOne(
        stateIdentity,
        null,
        this.awardTx(session),
      )) as {
        _id?: unknown;
        high_water_version?: unknown;
        active_thb_minor?: unknown;
        active_value?: unknown;
        ever_audience_qualified?: unknown;
      } | null;
      if (
        priorState &&
        transitionVersion <= Number(priorState.high_water_version)
      ) {
        return null;
      }
      const previousActiveValue =
        task.task_type === 'spend_target'
          ? Number(priorState?.active_thb_minor ?? 0)
          : Number(priorState?.active_value ?? 0);
      const historicalPositiveContribution =
        priorState &&
        priorState.ever_audience_qualified !== true &&
        previousActiveValue <= 0
          ? await this.awards.contributionFindOne(
              {
                ...identity,
                source_type: 'affiliate_conversion',
                source_aggregate_id: context.sourceAggregateId,
                delta_value: { $gt: 0 },
              },
              { _id: 1 },
              this.awardTx(session),
            )
          : null;
      // Active value and historical positive contribution are compatibility
      // evidence for states written before ever_audience_qualified existed.
      const everAudienceQualified = Boolean(
        priorState?.ever_audience_qualified === true ||
        previousActiveValue > 0 ||
        historicalPositiveContribution,
      );
      const policy = conversionTransitionPolicy(
        conversion,
        new Date(quest.end_date),
        audienceEligible,
        previousActiveValue,
        everAudienceQualified,
      );
      const nextEverAudienceQualified = Boolean(
        everAudienceQualified ||
        (audienceEligible &&
          policy.currentlyEarning &&
          policy.shouldEvaluateContribution),
      );
      if (task.task_type === 'spend_target') {
        const previousActiveThbMinor = previousActiveValue;
        const normalized = policy.shouldEvaluateContribution
          ? await contributionFromConversion(
              conversion,
              eventFx,
              previousActiveThbMinor,
            )
          : {
              delta_thb_minor: 0,
              active_thb_minor: previousActiveThbMinor,
              snapshot: {
                normalized_thb_minor: previousActiveThbMinor,
                ...(policy.audienceQualificationDenied
                  ? { audience_qualification_denied: true }
                  : {}),
                ...(policy.requalificationWindowExpired
                  ? { requalification_window_expired: true }
                  : {}),
              },
            };
        delta = normalized.delta_thb_minor;
        activeValue = normalized.active_thb_minor;
        contributionSnapshot = normalized.snapshot;
      } else {
        const wasActive = previousActiveValue;
        const nowActive =
          policy.shouldEvaluateContribution && policy.currentlyEarning ? 1 : 0;
        delta = nowActive - wasActive;
        activeValue = nowActive;
        contributionSnapshot = {
          earning_eligible: nowActive === 1,
          prior_earning_eligible: wasActive === 1,
          ...(policy.audienceQualificationDenied
            ? { audience_qualification_denied: true }
            : {}),
          ...(policy.requalificationWindowExpired
            ? { requalification_window_expired: true }
            : {}),
        };
      }
      const conversionStateWrite = await this.awards.conversionUpdateOne(
        priorState
          ? {
              _id: priorState._id,
              high_water_version: priorState.high_water_version,
            }
          : stateIdentity,
        {
          $set: {
            ...stateIdentity,
            high_water_version: transitionVersion,
            high_water_event_id: sourceEventId,
            status: String(conversion.current?.conversion_status ?? 'pending'),
            active_value: activeValue,
            ever_audience_qualified: nextEverAudienceQualified,
            ...(task.task_type === 'spend_target'
              ? { active_thb_minor: activeValue }
              : {}),
          },
        },
        this.awardTx(session),
        !priorState,
      );
      if (
        conversionStateWrite.matchedCount !== 1 &&
        conversionStateWrite.upsertedCount !== 1
      ) {
        throw new Error(
          'Quest conversion-state CAS lost; retry event ingestion.',
        );
      }
      await this.failureHook.afterStage('after_high_water');
    }

    await this.awards.contributionCreate(
      {
        ...identity,
        source_type: sourceType,
        source_aggregate_id: context.sourceAggregateId,
        source_transition_version: transitionVersion,
        source_event_id: sourceEventId,
        delta_value: delta,
        ...contributionSnapshot,
        snapshot: contributionSnapshot,
      },
      this.awardTx(session),
    );
    await this.failureHook.afterStage('after_contribution');

    if (!previousProgress && delta <= 0) return null;
    const previous: QuestProgressState = previousProgress
      ? {
          current_value: Number(previousProgress.current_value),
          target_value: Number(previousProgress.target_value),
          completed: previousProgress.completed,
          active_award: previousProgress.active_award,
          award_epoch: previousProgress.award_epoch,
        }
      : {
          current_value: 0,
          target_value: context.target,
          completed: false,
          active_award: false,
          award_epoch: 0,
        };
    let currentValue: number;
    if (conversion && task.task_type !== 'spend_target') {
      const activeConversions = await this.awards.conversionCount(
        {
          ...identity,
          active_value: 1,
        },
        this.awardTx(session),
      );
      currentValue = Math.min(1, activeConversions);
    } else {
      const rawCurrent = Math.max(0, previous.current_value + delta);
      currentValue =
        task.task_type === 'spend_target'
          ? rawCurrent
          : Math.min(1, rawCurrent);
    }
    // #1060 Phase 8 — leaderboard scans filter the ledger by the `quest:`
    // prefix (see rankBearingLedgerPrefix). A display-only partner_action must
    // NOT land under that prefix, or a partner-attested S2S event would sneak
    // onto the rank-bearing leaderboard alongside on-chain confirmations.
    // Route via displayOnlyLedgerPrefix(partnerKey) so those awards live in
    // `partnersoft:` — same idempotency contract, different namespace.
    const awardIdentity =
      task.task_type === 'partner_action' &&
      context.partnerRankBearing !== true &&
      context.partnerKey
        ? `${displayOnlyLedgerPrefix(context.partnerKey)}quest:${String(quest._id)}:task:${task.task_key}:user:${beneficiaryId.toHexString()}`
        : questAwardIdentity(
            String(quest._id),
            task.task_key,
            beneficiaryId.toHexString(),
            refereeId?.toHexString(),
            context.referralStage,
          );
    let decision = transitionQuestProgress(previous, currentValue, {
      award_identity: awardIdentity,
      awards_points: task.task_type !== 'brand_purchase',
    });

    let capReached: AwardRefusal | null = null;
    const previouslyAwarded = Boolean(
      previousProgress &&
      (previousProgress.active_award ||
        previousProgress.completed ||
        previousProgress.award_epoch > 0),
    );
    if (decision.ledger?.type === 'add' && !previouslyAwarded) {
      capReached = await this.acquireAwardCapacity(
        quest,
        task,
        beneficiaryId,
        refereeId,
        session,
      );
      if (capReached) {
        // Zero current_value so a cap-refused referee row cannot inflate
        // summed progress if a reader forgets to filter (#2349).
        decision = {
          next: {
            ...decision.next,
            completed: false,
            active_award: false,
            current_value: 0,
          },
        };
      }
    }

    let gogopassBonusPoints = 0;
    if (decision.ledger) {
      const expected = {
        user_id: beneficiaryId,
        ...(refereeId ? { referral_id: refereeId } : {}),
        conversion_id: 0,
        point: awardPoints,
        type: decision.ledger.type,
        action: 'quest_task_v2',
        idempotency_key: decision.ledger.idempotency_key,
      };
      await this.awards.pointUpdateOne(
        { idempotency_key: decision.ledger.idempotency_key },
        {
          $setOnInsert: expected,
        },
        this.awardTx(session),
        true,
      );
      const winner = (await this.awards.pointFindOne(
        { idempotency_key: decision.ledger.idempotency_key },
        null,
        this.awardTx(session),
      )) as { point?: unknown } | null;
      if (!winner) {
        throw new Error('Quest task-v2 point write produced no ledger row.');
      }
      assertSamePointLedgerEffect(winner, expected);

      let entitledAtAward = false;
      let originalBonusPoints = 0;
      if (decision.ledger.type === 'add') {
        const verifiedAt = new Date();
        const membership = (await this.awards.membershipFindOne(
          {
            user_id: beneficiaryId,
            ...revenueCatHistoricalBenefitMembershipFilter(
              this.revenueCatOptions,
              verifiedAt,
            ),
          },
          this.awardTx(session),
          'undefined',
        )) as unknown as
          | (MembershipAudienceRecord & {
              source?: unknown;
            })
          | null;
        entitledAtAward = Boolean(
          membership &&
          membership.source === 'revenuecat' &&
          revenueCatMembershipQualifiesForBenefitAt(
            membership as unknown as Record<string, unknown>,
            this.revenueCatOptions,
            benefitAt,
            verifiedAt,
          ),
        );
      } else {
        originalBonusPoints = await this.originalGoGoPassBonusPoints(
          decision.ledger.idempotency_key.replace(/:compensation$/, ''),
          context.referralStage,
          previousProgress?.active_gogopass_bonus_points,
          session,
        );
        // #4012: a reversed plain task award takes its rewarded-ad double back
        // in this session. Referral and partner display-only awards are not
        // plain identities, so they never look up a double.
        if (
          parseQuestTaskAwardKey(
            `${awardIdentity}:epoch:0`,
            beneficiaryId.toHexString(),
          ) !== null
        ) {
          await this.awards.reverseAdDouble(
            awardIdentity,
            this.awardTx(session),
          );
        }
      }
      const bonusLedger = resolveGoGoPassQuestBonusLedger({
        baseLedgerKey: decision.ledger.idempotency_key,
        basePoints: awardPoints,
        entitledAtAward,
        ledgerType: decision.ledger.type,
        originalBonusPoints,
      });
      if (bonusLedger) {
        const expectedBonus = {
          user_id: beneficiaryId,
          ...(refereeId ? { referral_id: refereeId } : {}),
          conversion_id: 0,
          point: bonusLedger.bonusPoints,
          type: bonusLedger.type,
          action: 'quest_task_v2_gogopass_bonus',
          idempotency_key: bonusLedger.bonusLedgerKey,
        };
        await this.awards.pointUpdateOne(
          { idempotency_key: bonusLedger.bonusLedgerKey },
          { $setOnInsert: expectedBonus },
          this.awardTx(session),
          true,
        );
        const bonusWinner = (await this.awards.pointFindOne(
          { idempotency_key: bonusLedger.bonusLedgerKey },
          null,
          this.awardTx(session),
        )) as { point?: unknown } | null;
        if (!bonusWinner) {
          throw new Error('GoGoPass Quest bonus write produced no ledger row.');
        }
        assertSamePointLedgerEffect(bonusWinner, expectedBonus);
        gogopassBonusPoints = bonusLedger.bonusPoints;
      }
      await this.failureHook.afterStage('after_award');
    }

    const previousActiveAwardedPoints = Number(
      previousProgress?.active_awarded_points ??
        (previous.active_award ? awardPoints : 0),
    );
    const previousActiveBonusPoints = Number(
      previousProgress?.active_gogopass_bonus_points ?? 0,
    );
    const nextActiveAwardedPoints =
      decision.ledger?.type === 'add'
        ? awardPoints + gogopassBonusPoints
        : decision.ledger?.type === 'remove'
          ? 0
          : decision.next.active_award
            ? previousActiveAwardedPoints
            : 0;
    const nextActiveBonusPoints =
      decision.ledger?.type === 'add'
        ? gogopassBonusPoints
        : decision.ledger?.type === 'remove'
          ? 0
          : decision.next.active_award
            ? previousActiveBonusPoints
            : 0;

    const now = new Date();
    await this.awards.progressUpdateOne(
      previousProgress ? { _id: previousProgress._id } : identity,
      {
        $set: {
          ...identity,
          beneficiary_user_id: beneficiaryId,
          ...(refereeId ? { referee_user_id: refereeId } : {}),
          task_type: task.task_type,
          current_value: decision.next.current_value,
          target_value: decision.next.target_value,
          completed: decision.next.completed,
          active_award: decision.next.active_award,
          award_epoch: decision.next.award_epoch,
          active_awarded_points: nextActiveAwardedPoints,
          active_gogopass_bonus_points: nextActiveBonusPoints,
          cap_reached: capLimitReached(capReached),
          cap_reason: capReached,
          config_revision: Number(quest.config_revision ?? 0),
          ...(decision.next.completed ? { completed_at: now } : {}),
          ...(decision.ledger?.type === 'remove'
            ? { compensated_at: now }
            : {}),
        },
      },
      this.awardTx(session),
      !previousProgress,
    );
    await this.failureHook.afterStage('after_progress');
    return {
      quest_id: String(quest._id),
      task_key: task.task_key,
      scope_key: scopeKey,
      current: decision.next.current_value,
      completed: decision.next.completed,
      award_epoch: decision.next.award_epoch,
      ledger_key: decision.ledger?.idempotency_key,
      // Award facts for the post-commit notification in QuestOutboxConsumer.
      // Present only when a ledger row was actually written, so "no award" is
      // structurally indistinguishable from "no notification". beneficiary is not
      // a new data class here: scope_key above already embeds the same user id.
      ...(decision.ledger
        ? {
            ledger_type: decision.ledger.type,
            beneficiary_user_id: beneficiaryId.toHexString(),
            points_awarded: awardPoints + gogopassBonusPoints,
          }
        : {}),
      ...(capReached ? { cap_reason: capReached } : {}),
      ...(capLimitReached(capReached) ? { cap_reached: capReached } : {}),
    };
  }

  /**
   * The GoGoPass bonus paid with the award now being reversed, so the reversal
   * takes back exactly that.
   *
   * #2819 C8 — R4 moved the purchased half onto its own ledger key. A half
   * paid before that has its bonus under the historical key, so when nothing
   * sits under the current one the historical key is read instead. That key
   * was shared with the joined half, so what this row itself recorded as its
   * bonus bounds the take-back: a purchased half that recorded none never
   * takes the joined half's.
   */
  private async originalGoGoPassBonusPoints(
    originalBaseKey: string,
    referralStage: ReferralStage | undefined,
    recordedBonusPoints: unknown,
    session: ClientSession | TransactionToken,
  ): Promise<number> {
    const bonusUnder = async (baseKey: string) =>
      Number(
        (
          await this.awards.pointFindOne(
            { idempotency_key: `${baseKey}:gogopass:v1`, type: 'add' },
            null,
            this.awardTx(session),
          )
        )?.point ?? 0,
      );
    const current = await bonusUnder(originalBaseKey);
    if (current > 0 || referralStage !== 'purchased') return current;
    const historicalBaseKey = originalBaseKey.replace(
      /:stage:purchased(?=:epoch:\d+$)/,
      '',
    );
    if (historicalBaseKey === originalBaseKey) return 0;
    const recorded = Math.max(0, numeric(recordedBonusPoints));
    if (recorded === 0) return 0;
    return Math.min(await bonusUnder(historicalBaseKey), recorded);
  }

  /**
   * Post-commit quest completion snapshot for analytics.
   *
   * Called only after the outbox transaction commits — never inside
   * `applyEffect` / `withTransaction`. Returns null when the quest or user
   * cannot be resolved.
   */
  async questCompletionSnapshot(
    questId: string,
    beneficiaryUserId: string,
  ): Promise<{
    complete: boolean;
    tasks_completed: number;
    points_awarded: number;
  } | null> {
    const questObjectId = objectId(questId);
    const beneficiaryId = objectId(beneficiaryUserId);
    if (!questObjectId || !beneficiaryId) return null;
    const quest = await this.awards.questLeanById(questObjectId);
    if (!quest) return null;
    const enabledTasks = ((quest as Quest).tasks ?? [])
      .map((raw) =>
        canonicalTaskForQuest(quest as Quest & { _id: Types.ObjectId }, raw),
      )
      .filter((task) => task.enabled);
    if (enabledTasks.length === 0) {
      return { complete: false, tasks_completed: 0, points_awarded: 0 };
    }
    const rows = (await this.awards.progressFindLean({
      quest_id: questObjectId,
      beneficiary_user_id: beneficiaryId,
    })) as Array<Record<string, unknown>>;
    let tasksCompleted = 0;
    let pointsAwarded = 0;
    for (const task of enabledTasks) {
      const matching = rows.filter(
        (row) => String(row.task_key) === task.task_key,
      );
      const done = matching.some(
        (row) => Boolean(row.completed) || Boolean(row.active_award),
      );
      if (!done) continue;
      tasksCompleted += 1;
      pointsAwarded += matching.reduce(
        (sum, row) =>
          sum +
          Number(
            row.active_awarded_points ??
              (row.active_award || row.completed ? task.points : 0),
          ),
        0,
      );
    }
    return {
      complete: tasksCompleted >= enabledTasks.length,
      tasks_completed: tasksCompleted,
      points_awarded: pointsAwarded,
    };
  }

  async getCustomerProgress(
    userId: string,
    at = new Date(),
  ): Promise<QuestTaskProgressResponse[]> {
    const id = objectId(userId);
    if (!id) return [];
    const quests = (await this.awards.customerQuests({
      reward_model: 'task_v2',
      publication_status: { $ne: 'draft' },
      status: { $ne: 'close' },
      start_date: { $lte: at },
      end_date: { $gte: at },
    })) as Array<Quest & { _id: Types.ObjectId; tasks?: unknown[] }>;
    // #2839 (#2872): one Brand read for every task shop in these quests.
    const brandNames = await this.awards.brandNames(
      quests.flatMap((quest) =>
        (quest.tasks ?? []).map(
          (task) => (task as unknown as { offer?: unknown }).offer,
        ),
      ),
    );
    const response: QuestTaskProgressResponse[] = [];
    for (const quest of quests) {
      if (!(await this.isAudienceEligible(quest, id, at))) continue;
      const rows = (await this.awards.progressFind({
        quest_id: quest._id,
        beneficiary_user_id: id,
      })) as Array<{
        task_key?: string;
        active_award?: boolean;
        completed?: boolean;
        compensated_at?: unknown;
        completed_at?: Date;
        cap_reached?: unknown;
        cap_reason?:
          | 'max_awards_per_user'
          | 'max_referrals_per_user'
          | 'max_referrals_per_user_missing'
          | null;
        current_value?: unknown;
        award_epoch?: number;
        active_awarded_points?: unknown;
        referee_user_id?: unknown;
        progress_scope_key?: unknown;
        _id?: unknown;
      }>;
      const tasks = (quest.tasks ?? [])
        .map((raw) => canonicalTaskForQuest(quest, raw))
        .filter((task) => task.enabled)
        .map((task) => {
          const matching = rows.filter((row) => row.task_key === task.task_key);
          const active = matching.filter((row) => row.active_award);
          const completed = matching.filter((row) => row.completed);
          const compensated = matching.some(
            (row) => row.compensated_at && !row.active_award,
          );
          const capped = matching.find((row) => row.cap_reached);
          // A referral task is measured in FRIENDS. Its rows are halves — a
          // friend who joined and then bought owns two of them — so summing
          // row values reported one friend as two (#2349). Count distinct
          // referees that actually earned something instead.
          const isReferral = task.task_type === 'friend_referral';
          const current = isReferral
            ? new Set([...active, ...completed].map(referralFriendKey)).size
            : matching.reduce((sum, row) => sum + Number(row.current_value), 0);
          const target =
            task.task_type === 'spend_target'
              ? task.target_thb_minor
              : task.task_type === 'brand_purchase'
                ? 1
                : task.task_type === 'partner_action'
                  ? 1
                  : // No target for a referral. The per-inviter cap
                    // (#2819) is enforced when an award is made, and a
                    // refused friend surfaces through `cap_reached` below;
                    // reporting the cap as a finish line would change the
                    // customer copy, which is a product call left open.
                    null;
          // A referral task never reads 'completed' — it used to flip the
          // moment one friend landed, telling the member they were done
          // (#2349).
          const state = (():
            'not_started' | 'in_progress' | 'completed' | 'compensated' => {
            if (isReferral) {
              if (current > 0) return 'in_progress';
              if (compensated) return 'compensated';
              return 'not_started';
            }
            if (active.length > 0 || completed.length > 0) return 'completed';
            if (compensated) return 'compensated';
            if (current > 0) return 'in_progress';
            return 'not_started';
          })();
          return {
            task_key: task.task_key,
            task_type: task.task_type,
            points: task.points,
            wording_en: String(task.wording_en ?? ''),
            wording_th: String(task.wording_th ?? ''),
            ...(task.task_type === 'brand_purchase'
              ? { offer: customerOffer(task, brandNames) }
              : {}),
            // The app cannot describe a referral task without this. An
            // `account_created` task pays its points whole; a
            // `first_earning_conversion` task pays half on sign-up and the rest
            // when the friend's first cashback is approved, and only that one
            // has a purchase window to state. Told nothing, the app defaults to
            // the wrong sentence and promises points it will not pay yet.
            ...(task.task_type === 'friend_referral' &&
            (task.completion_rule === 'account_created' ||
              task.completion_rule === 'first_earning_conversion')
              ? { completion_rule: task.completion_rule }
              : {}),
            // #2586 — the public mirror of REFERRAL_V2_ENABLED. The app words
            // the referral card from it (verified phone before the join half,
            // up to N friends per quest). Absent with the switch off, so the
            // response is byte-for-byte what it was.
            ...(isReferral && isReferralV2Enabled()
              ? {
                  referral_rules: 'v2' as const,
                  ...(isPositiveReferralCap(
                    quest.reward_caps?.max_referrals_per_user,
                  )
                    ? {
                        max_referrals_per_user: Number(
                          quest.reward_caps?.max_referrals_per_user,
                        ),
                      }
                    : {}),
                }
              : {}),
            progress: {
              state,
              current,
              target,
              // Kept as a discriminated string so the customer-app widget
              // renders the "1 of 1" progress bar for partner_action tasks
              // — same shape as friend_referral / brand_purchase completion
              // bars. QuestTaskProgressResponse's `unit` field would ideally
              // extend to 'partner_event'; leaving that for a follow-up so
              // this diff stays surgical (mapper accepts it via
              // parseProgressUnit → 'partner_event').
              unit: (task.task_type === 'spend_target'
                ? 'thb_minor'
                : task.task_type === 'friend_referral'
                  ? 'referral'
                  : task.task_type === 'partner_action'
                    ? 'partner_event'
                    : 'purchase') as
                'purchase' | 'referral' | 'thb_minor' | 'partner_event',
              completion_count: completed.length,
              completed_at: (() => {
                const dates = completed
                  .map((row) => row.completed_at)
                  .filter((value): value is Date => Boolean(value))
                  .sort((left, right) => left.getTime() - right.getTime());
                return dates.length > 0
                  ? dates[dates.length - 1].toISOString()
                  : null;
              })(),
              award_epoch: Math.max(
                0,
                ...matching.map((row) => row.award_epoch),
              ),
              active_awarded_points:
                task.task_type === 'brand_purchase'
                  ? 0
                  : active.reduce(
                      (sum, row) =>
                        sum + Number(row.active_awarded_points ?? task.points),
                      0,
                    ),
              cap_reached: Boolean(capped),
              // `capped` only holds rows with cap_reached; a missing-cap row
              // is written with cap_reached false, so it never lands here.
              cap_reason:
                capped?.cap_reason === 'max_referrals_per_user_missing'
                  ? null
                  : (capped?.cap_reason ?? null),
            },
          };
        });
      response.push({
        quest_id: String(quest._id),
        reward_model: 'task_v2',
        config_revision: Number(quest.config_revision ?? 0),
        window: {
          start_at: new Date(quest.start_date).toISOString(),
          end_at: new Date(quest.end_date).toISOString(),
          timezone: 'Asia/Bangkok',
        },
        tasks,
      });
    }
    return response;
  }
}
