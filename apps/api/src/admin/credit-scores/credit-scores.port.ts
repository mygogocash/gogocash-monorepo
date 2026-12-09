/**
 * CreditScoresPort: the data-access port of `admin/credit-scores`.
 * `CreditScoresService` reaches the store only through it. The reads that
 * write nothing moved in #6402 Part 23a: the members list and its count, the
 * members per tier and the members a search matched, the scoring config, one
 * member for the detail, the audit trail and the score history, and the four
 * inputs of a member's score. The three methods that write moved in Part 23b:
 * the config save, an admin's override of a member's score, and the member's
 * own rating, which stores a new score when it changes. `MongoCreditScoresAdapter`
 * is the MongoDB side, and every adapter runs `credit-scores.port.contract.ts`.
 *
 * Every method is one call the service sent before the move, call for call,
 * so a method holds the same call where the service sent it twice: the
 * detail's and the audit trail's member read are two methods, and one
 * method adds an audit row for the override and for the rating. The config,
 * the audit trail and the GoGoPass memberships are the admin module's own.
 * The members belong to `user` and the conversions to `withdraw`; they are
 * read and written here as they were before the move (#6402 question 2,
 * option A).
 *
 * Markets: `'all'` reads every member. A list of markets reads a member whose
 * `market` is one of them, and, when the home market (`TH`) is in the list, a
 * member with no market or a null one. An empty list reads no member (the
 * service never asks with one).
 *
 * Timing: every method sends its read when it is called, as the store's own
 * query did, and returns the promise of its answer. A read that cannot even
 * be built throws at once, so a list of reads the service builds stops there
 * and sends no later read.
 *
 * No method returns a store type: a member id crosses as text, 24 hex
 * characters in lower case, and so does every other store id in a row; counts
 * and sums are numbers. A row has exactly the fields its caller reads (an
 * audit trail row has every stored field, because the route answers it
 * whole): a field the stored row lacks is absent, one stored as null stays
 * null, and every other value crosses as stored. A store failure rejects: no
 * method answers an empty list, a zero, a missing row or `'stale'` for a
 * database that is down. No method logs.
 *
 * Writes: each write stamps the row's `updatedAt`, and a new row's
 * `createdAt`, with the time it is written. A write whose precondition no
 * longer holds writes nothing and answers `'stale'`; one that matches a row
 * answers `'written'`, even when the values it sets are already stored.
 */
import type { RevenueCatOptions } from 'src/customer-billing/revenuecat.types';
import type { AdminCountrySet } from '../scope/admin-geo-scope';
import type {
  CreditScoreTier,
  CreditScoreWeights,
} from './schemas/credit-score-config.schema';

/** The tier a member with no stored tier shows as, and filters as. */
export const NO_CREDIT_TIER = 'none';

/**
 * Default four-tier ladder returned when no config document is stored, and
 * persisted on a first partial config insert (#5285).
 *
 * #1426 — `benefit_keys` is what the customer app consumes; `benefits` stays
 * admin-facing prose. Keys are CUMULATIVE up the ladder so a tier lists
 * everything it grants, not only what it adds.
 */
export const DEFAULT_CREDIT_SCORE_TIERS: CreditScoreTier[] = [
  {
    name: 'Bronze',
    min_score: 0,
    max_score: 200,
    color: '#CD7F32',
    benefits: ['Basic cashback'],
    benefit_keys: ['cashback_every_purchase', 'standard_payout', 'all_quests'],
  },
  {
    name: 'Silver',
    min_score: 201,
    max_score: 500,
    color: '#C0C0C0',
    benefits: ['Basic cashback', 'Priority support'],
    benefit_keys: [
      'cashback_every_purchase',
      'standard_payout',
      'all_quests',
      'priority_support',
      'exclusive_quests',
    ],
  },
  {
    name: 'Gold',
    min_score: 501,
    max_score: 800,
    color: '#FFD700',
    benefits: ['Enhanced cashback', 'Priority support', 'Exclusive offers'],
    benefit_keys: [
      'cashback_every_purchase',
      'standard_payout',
      'all_quests',
      'priority_support',
      'exclusive_quests',
      'exclusive_offers',
    ],
  },
  {
    name: 'Platinum',
    min_score: 801,
    max_score: 1000,
    color: '#E5E4E2',
    benefits: [
      'Maximum cashback',
      'VIP support',
      'Exclusive offers',
      'Early access',
    ],
    benefit_keys: [
      'cashback_every_purchase',
      'standard_payout',
      'all_quests',
      'priority_support',
      'exclusive_quests',
      'exclusive_offers',
      'vip_support',
      'early_access',
    ],
  },
];

/** The members list's filters, as the admin sent them. */
export type CreditScoreListQuery = {
  countrySet: AdminCountrySet;
  /**
   * Text to look for. When it is not empty, a member whose email or username
   * contains it, its outer spaces trimmed, case ignored, every character
   * matching itself (no pattern). A text of spaces alone keeps every member
   * with an email or a username.
   */
  search?: string;
  /**
   * A stored tier, matched exactly (case and all) after its outer spaces are
   * trimmed. `none` also matches a member whose tier is missing or null.
   * Absent or empty keeps every tier.
   */
  tier?: string;
  /** The lowest score kept, itself included. */
  minScore?: number;
  /** The highest score kept, itself included. */
  maxScore?: number;
};

/** The list's filters without the tier: each tier frame of the counts sets its own. */
export type CreditScoreCountQuery = Omit<CreditScoreListQuery, 'tier'>;

/** Which rows of the list: skip the first `skip`, then at most `limit`. */
export type CreditScoreListWindow = { skip: number; limit: number };

/** One row of the members list. */
export type CreditScoreListRow = {
  _id: string;
  email?: string;
  username?: string;
  credit_score?: number;
  credit_tier?: string;
  createdAt?: unknown;
};

/** How many members hold one stored tier: `null` for a missing or null tier. */
export type CreditTierCount = { tier: string | null; count: number };

/** The scoring config as stored: its bands, its weights and its ceiling. */
export type CreditScoreConfigRow = {
  tiers?: CreditScoreTier[];
  weights?: CreditScoreWeights;
  max_score?: number;
};

/** The member as the detail reads it. */
export type CreditScoreMemberRow = {
  _id: string;
  email?: string;
  username?: string;
  credit_score?: number;
  credit_tier?: string;
  createdAt?: unknown;
  market?: unknown;
};

/** The member as the audit trail reads it: only its market. */
export type CreditScoreMarketRow = { market?: unknown };

/** The member as the score history reads it. */
export type ScoreHistoryMemberRow = {
  createdAt?: unknown;
  credit_score?: number;
  credit_tier?: string;
  market?: unknown;
};

/** One whole audit trail row: every stored field, store ids as text. */
export type ScoreChangeRow = Record<string, unknown>;

/** The audit row a history range opens after: the score and tier it set, and when. */
export type ScoreChangeBeforeRow = {
  new_score: number;
  new_tier: string;
  createdAt: Date;
};

/** An audit row from a history range's start on. */
export type ScoreChangeInRangeRow = ScoreChangeBeforeRow & {
  previous_score: number;
  previous_tier: string;
};

/** The member as its score reads it: when the account opened. */
export type ScoredMemberRow = { createdAt?: unknown };

/** A save of the scoring config: each field the admin changed, whole. */
export type CreditScoreConfigPatch = {
  tiers?: Array<
    Omit<CreditScoreTier, 'benefits' | 'benefit_keys'> & {
      benefits?: string[];
      benefit_keys?: string[];
    }
  >;
  weights?: Partial<CreditScoreWeights>;
  max_score?: number;
};

/** The member as an override reads it: its market, erasure, score and tier. */
export type OverrideMemberRow = {
  market?: unknown;
  anonymized_at?: unknown;
  credit_score?: number;
  credit_tier?: string;
};

/** A score and the tier it names, as a write stores them. */
export type ScoreAndTier = { credit_score: number; credit_tier: string };

/**
 * The score and tier a member held when it was read, each null where none
 * was stored (null also stands for a field the member lacks).
 */
export type HeldScore = {
  credit_score: number | null;
  credit_tier: string | null;
};

/** What a write that has a precondition did. */
export type ScoreWrite = 'written' | 'stale';

/** An audit row to add for a member: every field but the member and the stamps. */
export type ScoreChangeInput = {
  previous_score: number;
  new_score: number;
  previous_tier: string;
  new_tier: string;
  change_type: string;
  reason: string;
  admin_id: string | null;
  admin_label?: string | null;
  admin_role?: string | null;
  score_breakdown: Record<string, unknown>;
};

/** The member as its own rating reads it: its score, tier and profile checks. */
export type RatedMemberRow = {
  credit_score?: number;
  credit_tier?: string;
  email_verified?: unknown;
  mobile?: unknown;
  username?: unknown;
  birthdate?: unknown;
};

/** A GoGoPass membership row whole, store ids as text. */
export type BoostMembershipRow = Record<string, unknown>;

/** The newest audit row as the rating reads it: what it was and the score it set. */
export type LatestScoreChangeRow = {
  change_type?: unknown;
  new_score?: unknown;
};

/** The member's score and tier as stored now. */
export type CurrentScoreRow = { credit_score?: number; credit_tier?: string };

export abstract class CreditScoresPort {
  /**
   * The members that match `query`, the highest stored score first (members
   * with the same score in no promised order), after the first `skip`, at
   * most `limit`. Each row has the member's id and, where stored, its email,
   * username, score, tier and `createdAt`.
   */
  abstract listMembers(
    query: CreditScoreListQuery,
    window: CreditScoreListWindow,
  ): Promise<CreditScoreListRow[]>;

  /** How many members match `query`, whatever the window. */
  abstract countMembers(query: CreditScoreListQuery): Promise<number>;

  /**
   * How many members that match `query` hold each stored tier, one entry per
   * tier as stored (as text; case kept), in no promised order. A member with
   * a missing or null tier counts under `null`; a stored `none` is its own
   * entry. No entry has a count of 0. Stops after 5 seconds and fails.
   */
  abstract countMembersPerTier(
    query: CreditScoreCountQuery,
  ): Promise<CreditTierCount[]>;

  /**
   * The ids of the members that match `query`, the highest id (the newest
   * member) first, at most 100. Stops after 5 seconds and fails.
   */
  abstract listMatchedMemberIds(
    query: CreditScoreCountQuery,
  ): Promise<string[]>;

  /** The stored scoring config (there is at most one), or null when none is. */
  abstract findConfig(): Promise<CreditScoreConfigRow | null>;

  /**
   * Member `memberId` with its id and, where stored, its email, username,
   * score, tier, `createdAt` and market; null when there is no such member.
   */
  abstract findDetailMember(
    memberId: string,
  ): Promise<CreditScoreMemberRow | null>;

  /** Member `memberId`'s market (absent when none is stored); null when there is no such member. */
  abstract findAuditMember(
    memberId: string,
  ): Promise<CreditScoreMarketRow | null>;

  /**
   * Every audit row of member `memberId`, the newest `createdAt` first (rows
   * of one instant in no promised order), each whole as stored.
   */
  abstract listScoreChanges(memberId: string): Promise<ScoreChangeRow[]>;

  /**
   * Member `memberId`'s `createdAt`, score, tier and market, each where
   * stored; null when there is no such member.
   */
  abstract findHistoryMember(
    memberId: string,
  ): Promise<ScoreHistoryMemberRow | null>;

  /**
   * Member `memberId`'s newest audit row stored before `start` (strictly),
   * the higher row id first when two share the instant: its new score, its
   * new tier and its `createdAt`. Null when there is none.
   */
  abstract findScoreChangeBefore(
    memberId: string,
    start: Date,
  ): Promise<ScoreChangeBeforeRow | null>;

  /**
   * Member `memberId`'s audit rows stored at or after `start`, the oldest
   * first, the lower row id first when two share the instant: each with its
   * previous and new score and tier and its `createdAt`.
   */
  abstract listScoreChangesFrom(
    memberId: string,
    start: Date,
  ): Promise<ScoreChangeInRangeRow[]>;

  /** Member `memberId`'s `createdAt` (absent when none is stored); null when there is no such member. */
  abstract findScoredMember(memberId: string): Promise<ScoredMemberRow | null>;

  /** How many conversions member `memberId` has. */
  abstract countConversions(memberId: string): Promise<number>;

  /**
   * The sum of the `sale_amount` of member `memberId`'s conversions; an
   * amount that is not a number adds nothing, and no conversion sums to 0.
   */
  abstract sumConversionSpend(memberId: string): Promise<number>;

  /** How many members name `memberId`, exactly as given, as the member who referred them. */
  abstract countReferredMembers(memberId: string): Promise<number>;

  /* ---- Part 23b: the config save, the override and the member's rating ---- */

  /**
   * Writes each field of `patch` whole over the stored config, leaving every
   * field it does not name as stored. With no config stored it stores one
   * from `patch`, the rest at the shipped defaults (`DEFAULT_CREDIT_SCORE_TIERS`,
   * every weight 0.25, a ceiling of 1000); it never stores a second config.
   * Answers the config as stored after the write: its bands, weights and
   * ceiling.
   */
  abstract saveConfig(
    patch: CreditScoreConfigPatch,
  ): Promise<CreditScoreConfigRow | null>;

  /**
   * Member `memberId`'s market, erasure stamp (`anonymized_at`), score and
   * tier, each where stored; null when there is no such member.
   */
  abstract findOverrideMember(
    memberId: string,
  ): Promise<OverrideMemberRow | null>;

  /**
   * Sets member `memberId`'s score and tier to `next`, unless the member is
   * gone or erased (an `anonymized_at` that is neither missing nor null):
   * then it writes nothing and answers `'stale'`.
   */
  abstract setOverrideScore(
    memberId: string,
    next: ScoreAndTier,
  ): Promise<ScoreWrite>;

  /**
   * Adds one audit row for member `memberId`, with `change` as given and a
   * new row id. An admin label or role it leaves out is stored as null, and
   * an empty `score_breakdown` is not stored. Answers the row as stored,
   * with its id, `createdAt`, `updatedAt` and `__v` (0), ids as text.
   */
  abstract addScoreChange(
    memberId: string,
    change: ScoreChangeInput,
  ): Promise<ScoreChangeRow>;

  /**
   * Member `memberId`'s score, tier, `email_verified`, `mobile`, `username`
   * and `birthdate`, each where stored; null when there is no such member.
   */
  abstract findRatedMember(memberId: string): Promise<RatedMemberRow | null>;

  /**
   * Member `memberId`'s GoGoPass membership that gives the rating boost at
   * `at`, whole: from RevenueCat (`source`), `active`, of the tier, the
   * entitlement and the store environment `options` name and one of its
   * products, started at or before `at`, ending after it, and verified in
   * the 24 hours up to `at` (a check exactly 24 hours before counts). Null
   * when there is none, and always when `options` names no tier or no
   * product. Only the tier, the products, the entitlement and the
   * environment are read from `options`.
   */
  abstract findBoostMembership(
    memberId: string,
    options: RevenueCatOptions,
    at: Date,
  ): Promise<BoostMembershipRow | null>;

  /**
   * Member `memberId`'s newest audit row (the higher row id first when two
   * share the instant): what kind of change it was and the score it set,
   * each where stored. Null when the member has none.
   */
  abstract findLatestScoreChange(
    memberId: string,
  ): Promise<LatestScoreChangeRow | null>;

  /**
   * Sets member `memberId`'s score and tier to `next` only while the member
   * still holds `held` (a null in `held` matches a field stored as null or
   * not stored). Otherwise, or with no such member, it writes nothing and
   * answers `'stale'`. No other member is written.
   */
  abstract setCalculatedScore(
    memberId: string,
    held: HeldScore,
    next: ScoreAndTier,
  ): Promise<ScoreWrite>;

  /** Member `memberId`'s score and tier, each where stored; null when there is no such member. */
  abstract findCurrentScore(memberId: string): Promise<CurrentScoreRow | null>;

  /** How many conversions member `memberId` has from `start` on (`start` itself counts). */
  abstract countConversionsSince(
    memberId: string,
    start: Date,
  ): Promise<number>;

  /**
   * The sum of the `sale_amount` of member `memberId`'s conversions from
   * `start` on; an amount that is not a number adds nothing, and no
   * conversion sums to 0.
   */
  abstract sumConversionSpendSince(
    memberId: string,
    start: Date,
  ): Promise<number>;
}
