import { ConflictException } from '@nestjs/common';

import type { AdminActor } from 'src/admin/activity/admin-activity.actor';
import type { AppendActivityInput } from 'src/admin/activity/admin-activity.service';
import type { AdminCountrySet } from 'src/admin/scope/admin-geo-scope';
import {
  closedAccountPointsRefusal,
  disabledAccountPointsRefusal,
  frozenWalletPointsRefusal,
  isAccountClosed,
  isAccountDisabled,
  isWalletFrozen,
} from 'src/admin/wallets/frozen-wallet-refusal';
import { assertNotOwnMemberCredit } from 'src/admin/two-person-approval';
import type { TransactionToken } from 'src/data-access/transaction.port';
import type { LinkedBrandNames } from 'src/offer/customer-offer-names';

import {
  assertSamePointLedgerEffect,
  type PointLedgerEffect,
} from './point-ledger-idempotency';
import type { QuestType } from './quest-type';

export type UpsertIdempotentPointInput = {
  userId: string;
  point: number;
  conversion_id: number;
  type: 'add' | 'remove';
  action: string;
  idempotency_key: string;
};

export type UpsertIdempotentPointResult = {
  value: Record<string, unknown> | null;
  inserted: boolean;
};

/**
 * `creditPointsUnderMemberLock`: `inserted` or `replayed` carry the ledger row
 * under the key; `merged` (the member holds a merge pointer), `closed`
 * (`isAccountClosed`: anonymized, or a deletion scheduled; only when the
 * caller refuses closed members) and `missing` (no such member) wrote no
 * points; `refused` (a refusal the caller's record had already stored, read
 * under the lock) wrote nothing. Without a record nothing is written on a
 * refusal, the lock included; with one, `closed` commits the lock bump with
 * the refusal the record stored.
 */
export type MemberLockedPointCreditResult =
  | { outcome: 'inserted'; value: Record<string, unknown> }
  | { outcome: 'replayed'; value: Record<string, unknown> }
  | { outcome: 'merged' }
  | { outcome: 'closed' }
  | { outcome: 'missing' }
  | { outcome: 'refused' };

/**
 * The caller's own record of what a locked credit decided, read and written
 * inside the credit's transaction, under the member lock (#9095 follow-up).
 * The rewarded-ad writers keep it on the permit, so a refusal and the credit
 * it refused can no longer pass each other: a refusal stored under the lock
 * stands against every later credit of that permit, and a paid credit commits
 * with its paid mark. `tx` is the store's token for the credit's transaction
 * (null on a store that has none, such as the fake). A rejection from any of
 * the three rolls the whole credit back and reaches the caller as the same
 * error, the record's own included.
 */
export type MemberLockedCreditRecord = {
  /**
   * Read on the locked row, after the merge check: true when a refusal is
   * already stored, and the credit answers `refused` and writes nothing.
   */
  refusedBefore(tx: TransactionToken | null): Promise<boolean>;
  /**
   * Called for a closed member, when refused: stores the refusal in the
   * transaction that holds the lock, which then commits and answers `closed`.
   */
  storeClosedRefusal(tx: TransactionToken | null): Promise<void>;
  /** Called after the insert: the paid mark, committed with the row. */
  markPaid(tx: TransactionToken | null): Promise<void>;
};

/**
 * What a locked credit refuses besides a merged or missing member: a closed
 * member (`isAccountClosed`) only when `closed` is true, and, with a
 * `record`, a credit whose refusal the record already holds. The rewarded-ad
 * writers (the SSV callback and the settlement sweep) refuse closed members
 * and pass the permit's record (#9095 follow-up).
 */
export type MemberLockedCreditRefusals = {
  closed: boolean;
  record?: MemberLockedCreditRecord;
};

/** `memberMergeState`: a stored merge pointer of any shape is `merged`. */
export type MemberMergeState = 'merged' | 'open' | 'missing';

export type InsertPointNoKeyInput = {
  userId: string;
  point: number;
  conversion_id: number;
  action: string;
};

export type CommitAdminPointGrantInput = {
  recipientId: string;
  ledgerEffect: {
    user_id: unknown;
    conversion_id: number;
    point: number;
    type: 'add';
    action: string;
    idempotency_key: string;
  };
  requestKey: string | undefined;
  actor: AdminActor;
  activityInput: (pointId: string) => AppendActivityInput;
  appendMongoActivity: (
    input: AppendActivityInput,
    session: unknown,
  ) => Promise<void>;
};

export type CommitAdminPointGrantResult = {
  granted: Record<string, unknown> | undefined;
  replayed: boolean;
};

export type QuestRankUserConversionsResult = {
  username: string;
  email: string;
  conversions: Array<Record<string, unknown>>;
};

export type LegacyQuestExtraOffer = {
  merchant_id: number;
  extra_point: number;
};

export type LegacyQuestRankParts = {
  extraPointReference: Array<Record<string, unknown>>;
  pointsList: Array<Record<string, unknown>>;
  addPointSocial: Array<Record<string, unknown>>;
};

export type DeeplinkSummaryRow = {
  _id: { offer_id: number; merchant_id: number };
  generated_count: number;
  latest_click: Date | null;
  sample_deeplink: string | null;
};

export type UpdateQuestTasksStoreInput = {
  questId: string;
  expectedRevision: number;
  currentConfigRevisionUndefined: boolean;
  economicChange: boolean;
  questStarted: boolean;
  requireDraftPublication: boolean;
  requireUnfrozenTaskV2: boolean;
  now: Date;
  patch: Record<string, unknown>;
  session?: unknown;
};

export type MirrorActiveQuestExtraPointsInput = {
  resetOfferIds: readonly string[];
  activeOfferPoints: ReadonlyArray<{ offerId: string; extraPoint: number }>;
  session?: unknown;
};

export type UpdateQuestRewardsStoreInput = {
  questId: string;
  expectedRevision: number;
  currentConfigRevisionUndefined: boolean;
  rewardQuestStarted: boolean;
  requireDraftPublication: boolean;
  requireUnfrozenTaskV2: boolean;
  now: Date;
  patch: Record<string, unknown>;
  session?: unknown;
};

export type UpdateQuestCampaignStoreInput = {
  questId: string;
  expectedRevision: number;
  currentCampaignRevisionUndefined: boolean;
  campaignEconomicChange: boolean;
  expectedConfigRevision: number;
  currentConfigRevisionUndefined: boolean;
  requireDraftPublication: boolean;
  taskV2EconomicChange: boolean;
  now: Date;
  patch: Record<string, unknown>;
  session?: unknown;
};

/**
 * Validates that an existing admin-point row matches the requested ledger effect,
 * then either replays it (when `requestKey` is set) or throws a conflict.
 */
export function acceptExistingAdminPointGrant(
  existing: unknown,
  ledgerEffect: PointLedgerEffect,
  requestKey: string | undefined,
): Record<string, unknown> {
  const durable = assertSamePointLedgerEffect(existing, ledgerEffect) as Record<
    string,
    unknown
  >;
  if (!requestKey) {
    throw new ConflictException({
      message:
        'Those points were already granted to that member. Granting again ' +
        'would credit them twice. Send a distinct Idempotency-Key, or ' +
        'change the point name, if a second grant is intended.',
      point_id: String(durable?._id),
      point: durable?.point,
    });
  }
  return durable;
}

/**
 * Enforces self-credit, closed, disabled, and frozen-wallet checks on a locked
 * recipient member row before inserting an admin point grant.
 */
export function assertLockedAdminPointRecipientOpen(
  member: Record<string, unknown>,
  actor: AdminActor,
): void {
  assertNotOwnMemberCredit({
    adminEmail: actor.email,
    memberEmail: member.email,
  });
  if (isAccountClosed(member)) {
    throw closedAccountPointsRefusal();
  }
  if (isAccountDisabled(member)) {
    throw disabledAccountPointsRefusal();
  }
  if (isWalletFrozen(member)) {
    throw frozenWalletPointsRefusal();
  }
}

/**
 * Storage boundary for `PointService` (Neon move, Wave 4D-4b).
 * Keeps Mongoose models, connections, sessions, and raw duplicate codes out
 * of `point.service.ts`.
 */
export abstract class PointStorePort {
  abstract upsertIdempotentPoint(
    input: UpsertIdempotentPointInput,
  ): Promise<UpsertIdempotentPointResult>;

  /**
   * A keyed points credit that never lands on a merged account, nor on a
   * closed one when `refusals.closed`. In one transaction: a row already
   * under the key answers first (`replayed`, no second write, wherever a
   * merge has moved it); else the member row is locked (`withdraw_lock_seq`,
   * as the admin grant does) with NOT_MERGED, any stored merge pointer is
   * refused on the locked row, then a refusal `refusals.record` already
   * holds (`refused`), then (when refused) a closed member, and the row is
   * inserted, with the record's paid mark. A refused or missing member writes
   * no points. Without a record it writes nothing, the lock included (a
   * refusal on the locked row rolls the lock back); with one, a closed member
   * commits the lock bump with the refusal the record stores, and `refused`
   * still writes nothing. A row under the key that a rival committed
   * meanwhile, or a rival insert of the same key, answers `replayed` with
   * its row, before any refusal.
   */
  abstract creditPointsUnderMemberLock(
    input: UpsertIdempotentPointInput,
    refusals: MemberLockedCreditRefusals,
  ): Promise<MemberLockedPointCreditResult>;

  /**
   * Whether the member holds a merge pointer, read lean (any stored shape is
   * `merged`), or `missing` when there is no such member.
   */
  abstract memberMergeState(userId: string): Promise<MemberMergeState>;

  abstract insertPointIfNoLegacyDuplicate(
    input: InsertPointNoKeyInput,
  ): Promise<{ row: Record<string, unknown>; inserted: boolean }>;

  abstract findUserIdById(id: string): Promise<string | null>;

  abstract findUsersByFieldIn(
    field: 'email' | 'mobile',
    candidates: readonly string[],
    limit: number,
  ): Promise<Array<Record<string, unknown>>>;

  abstract commitAdminPointGrant(
    input: CommitAdminPointGrantInput,
  ): Promise<CommitAdminPointGrantResult>;

  abstract userExists(userId: string): Promise<boolean>;

  abstract findQuestRankConversionUsers(input: {
    startDate?: string;
    endDate?: string;
    userId?: string;
    countrySet: AdminCountrySet;
  }): Promise<Array<{ user_id: string }>>;

  abstract findQuestRankUserConversions(
    userId: string,
    startDate: string,
    endDate: string,
  ): Promise<QuestRankUserConversionsResult>;

  abstract findPublishedQuestCoveringRange(
    startDate: string,
    endDate: string,
  ): Promise<Record<string, unknown> | null>;

  abstract findTaskV2QuestRankRows(
    questId: string,
    userId?: string,
  ): Promise<Array<Record<string, unknown>>>;

  abstract findLegacyExtraPointOffers(
    hiddenOfferIds: readonly string[],
  ): Promise<LegacyQuestExtraOffer[]>;

  abstract findLegacyQuestRankParts(input: {
    startDate: string;
    endDate: string;
    extraOffer: readonly LegacyQuestExtraOffer[];
    userId?: string;
  }): Promise<LegacyQuestRankParts>;

  abstract findLatestPointConversionDate(): Promise<Date | null>;

  abstract findLiveQuestById(
    id: string,
    now: Date,
  ): Promise<Record<string, unknown> | null>;

  abstract findQuestById(id: string): Promise<Record<string, unknown> | null>;

  abstract findQuestByIdForAdminLeaderboard(
    id: string,
    includeOfferCountries: boolean,
  ): Promise<Record<string, unknown> | null>;

  abstract findQuestRankPayoutConversions(
    questId: string,
    userIds: readonly string[],
  ): Promise<Array<Record<string, unknown>>>;

  abstract findQuestByIdWithOffers(
    id: string,
  ): Promise<Record<string, unknown> | null>;

  abstract aggregateDeeplinkSummaries(
    taskKeys: ReadonlyArray<{ offer_id: number; merchant_id: number }>,
  ): Promise<DeeplinkSummaryRow[]>;

  abstract findActiveOffersByIds(
    offerIds: readonly string[],
  ): Promise<Array<Record<string, unknown>>>;

  abstract findActiveMembershipTierIds(
    tierIds: readonly string[],
    session?: unknown,
  ): Promise<string[]>;

  abstract updateQuestTasks(
    input: UpdateQuestTasksStoreInput,
  ): Promise<Record<string, unknown> | null>;

  abstract mirrorActiveQuestExtraPoints(
    input: MirrorActiveQuestExtraPointsInput,
  ): Promise<void>;

  abstract updateQuestRewards(
    input: UpdateQuestRewardsStoreInput,
  ): Promise<Record<string, unknown> | null>;

  abstract findStoredQuestType(questId: string): Promise<unknown>;

  abstract findOverlappingQuest(input: {
    startDate: Date;
    endDate: Date;
    excludeQuestId: string;
    questType: QuestType;
  }): Promise<{ name?: unknown } | null>;

  abstract findQuestForCampaignWrite(
    questId: string,
  ): Promise<Record<string, unknown> | null>;

  abstract updateQuestCampaign(
    input: UpdateQuestCampaignStoreInput,
  ): Promise<Record<string, unknown> | null>;

  abstract closeQuest(
    questId: string,
    expectedCampaignRevision: number,
  ): Promise<Record<string, unknown> | null>;

  abstract findLiveQuests(): Promise<Array<Record<string, unknown>>>;

  abstract findOpenGgqQuestWithOffers(): Promise<Record<
    string,
    unknown
  > | null>;

  abstract loadLinkedBrandNames(
    offers: Iterable<unknown>,
  ): Promise<LinkedBrandNames>;

  abstract findAllQuestsWithOffers(): Promise<Array<Record<string, unknown>>>;

  abstract findOpenGgqQuest(): Promise<Record<string, unknown> | null>;

  abstract findSocialRewardsByUser(
    userId: string,
  ): Promise<Array<Record<string, unknown>>>;

  abstract findReconciledOpenGgqQuest(): Promise<Record<
    string,
    unknown
  > | null>;

  abstract upsertSocialReward(input: {
    userId: string;
    questId: string;
    type: string;
    action: string;
    payoutKey: string;
  }): Promise<Record<string, unknown> | null>;

  abstract findSocialRewardByIdAndUser(
    id: string,
    userId: string,
  ): Promise<Record<string, unknown> | null>;

  abstract findReconciledQuestById(
    questId: string,
  ): Promise<Record<string, unknown> | null>;

  abstract countCompletedSocialRewards(
    questId: string,
    userId: string,
  ): Promise<number>;

  abstract claimSocialRewardIfUnclaimed(input: {
    id: string;
    userId: string;
    payoutKey: string;
  }): Promise<Record<string, unknown> | null>;

  abstract findPublishedQuests(): Promise<Array<Record<string, unknown>>>;

  abstract findQuestEndTRoundConversions(
    startDate: string,
    endDate: string,
    countrySet: AdminCountrySet,
  ): Promise<Array<Record<string, unknown>>>;

  abstract userIdsInMarketScope(
    userIds: readonly string[],
    countrySet: AdminCountrySet,
  ): Promise<Set<string>>;
}
