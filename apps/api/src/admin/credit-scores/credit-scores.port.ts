/**
 * CreditScoresPort: the data-access port of the reads of `admin/credit-scores`
 * that write nothing (#6402 Part 23a). `CreditScoresService` sends them only
 * through it: the members list and its count, the members per tier and the
 * members a search matched, the scoring config, one member for the detail,
 * the audit trail and the score history, and the four inputs of a member's
 * score. `MongoCreditScoresAdapter` is the MongoDB side, and every adapter
 * runs `credit-scores.port.contract.ts`. Nothing here writes: the config
 * save, the override and the member's own rating read still use the models
 * until Part 23b.
 *
 * Every method is one read the service sent before the move, call for call,
 * so two methods hold the same read where the service sent it twice (the
 * detail's and the audit trail's member read). The config and the audit
 * trail are the admin module's own. The members belong to `user` and the
 * conversions to `withdraw`; they are read here as they were before the move
 * (#6402 question 2, option A).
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
 * method answers an empty list, a zero or a missing row for a database that
 * is down. No method logs.
 */
import type { AdminCountrySet } from '../scope/admin-geo-scope';
import type {
  CreditScoreTier,
  CreditScoreWeights,
} from './schemas/credit-score-config.schema';

/** The tier a member with no stored tier shows as, and filters as. */
export const NO_CREDIT_TIER = 'none';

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
}
