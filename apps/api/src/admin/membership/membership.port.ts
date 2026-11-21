/**
 * MembershipPort: the data-access port of the membership tiers and the
 * members' memberships (#6402 Part 21). `MembershipService` reads and writes
 * the tier, membership and member collections only through it.
 * `MongoMembershipAdapter` is the MongoDB side, and every adapter runs
 * `membership.port.contract.ts`.
 *
 * Every method is a query the service sent before the move, call for call:
 * the tier list, a tier's create, edit and delete, the fence an admin tier
 * assignment takes on its tier, the membership counts and list, an admin's
 * tier assignment and cancel, and the reads of the members a list or a write
 * holds to. The members are the user module's records; the admin module reads
 * them here, as it did before the move (#6402 question 2, option A). The
 * service keeps every decision: the checks, the refusals, the audit diff, the
 * page and the answers. The port only reads and writes rows.
 *
 * A tier is a money setting (its price and cashback bonus, #3960), so each
 * tier save and its Platform activity event commit together, and an admin
 * tier assignment and a tier delete never both commit (#4367): the service
 * makes each inside one `TransactionPort.run`, and every write in it takes
 * the run's token.
 *
 * Rows are plain objects (no document methods) with every stored field, each
 * value as the store keeps it: an id stays the store's id (an ObjectId on
 * MongoDB) and a date a date. A tier's assignment fence is the store's own
 * counter and is never answered. The routes answer these rows whole, and the
 * audit event is built from their values, so neither changes with the move.
 * Every id given to the port is 24 hex characters, and every member id it
 * answers is 24 hex characters in lower case.
 *
 * Every method is async, so a failure, even one raised while the query is
 * built, is a rejection. A store failure rejects: no method answers an empty
 * list, a missing row, a zero or `false` for a database that is down.
 * Nothing here logs. No write here creates a row with a unique key besides
 * the id the store makes, so no write answers a duplicate.
 *
 * Two method names keep the text the admin app's parity test reads in
 * `membership.service.ts` (`adminV2MembersQuest.contract-parity.test.ts`):
 * `countDocuments`, which `deleteTier` calls after the RevenueCat refusal, and
 * `findByIdAndUpdate`, which `updateTier` calls after it.
 */
import type { TransactionToken } from 'src/data-access/transaction.port';

import type { AdminCountrySet } from '../scope/admin-geo-scope';

/** A stored tier: plain, every stored field but the fence, each value as stored. */
export type MembershipTierRow = Readonly<Record<string, unknown>>;

/** A stored membership: plain, every stored field, each value as stored. */
export type MembershipRow = Readonly<Record<string, unknown>>;

/**
 * A new tier as the admin sent it (`CreateMembershipTierDto`). The store adds
 * what the tier schema defaults (`price` 0, `currency` THB, `benefits` [],
 * `cashback_bonus_percent` 0, `is_active` true, `sort_order` 0), its id and
 * its `createdAt` and `updatedAt` stamps.
 */
export type NewMembershipTier = Readonly<{
  name: string;
  price?: number;
  currency?: string;
  benefits?: string[];
  cashback_bonus_percent?: number;
  is_active?: boolean;
  sort_order?: number;
}>;

/**
 * The fields an edit sets, in the order the service set them. Only these
 * change; a field left out keeps its stored value.
 */
export type MembershipTierPatch = Readonly<Partial<NewMembershipTier>>;

/**
 * Which memberships a count or a list looks at. Each criterion that is given
 * narrows the read, and a criterion left out does not, so `{}` looks at every
 * membership. The store applies them in the order they are given, as the
 * service built its filter before the move.
 */
export type MembershipCriteria = Readonly<{
  /** Only the memberships of these members (member ids). An empty list matches none. */
  memberIds?: readonly string[];
  /** Only the memberships in this status, as stored. */
  status?: string;
  /**
   * `true`: only the memberships that renew on their own (`will_renew` is
   * true). `false`: only those that do not, a membership that keeps no
   * `will_renew`, or a null one, included.
   */
  renews?: boolean;
  /** Only the memberships on this tier (a tier id). */
  tierId?: string;
  /** Only the memberships created at or after this instant. */
  createdSince?: Date;
}>;

/** One page of a list: how many rows to pass over, and how many to answer at most. */
export type MembershipPage = Readonly<{ skip: number; limit: number }>;

/** How a count runs. */
export type MembershipCountOptions = Readonly<{
  /** Inside this run: the count sees the run's own writes. */
  tx?: TransactionToken;
  /**
   * Bounded by the store's time limit for the admin summaries (5 s): a count
   * that passes it rejects.
   */
  bounded?: boolean;
}>;

export abstract class MembershipPort {
  /**
   * Every tier, lowest `sort_order` first, a tier with no stored sort order
   * ahead of every ordered one. Tiers of one sort order come in no promised
   * order.
   */
  abstract listTiersInOrder(): Promise<MembershipTierRow[]>;

  /**
   * Inside `tx`: stores one new tier and answers it as stored, with the
   * store's defaults, id and stamps. The store's rules refuse a tier with no
   * name: the call rejects and stores nothing.
   */
  abstract createTier(
    tier: NewMembershipTier,
    tx: TransactionToken,
  ): Promise<MembershipTierRow>;

  /**
   * The tier with this id, or null when no tier has it. With `tx`, the read
   * runs inside that transaction and sees its writes; without it, the read
   * sees only what is committed.
   */
  abstract findTierById(
    id: string,
    tx?: TransactionToken,
  ): Promise<MembershipTierRow | null>;

  /**
   * Inside `tx`: sets `patch`'s fields on the tier with this id, moves its
   * `updatedAt` (an empty patch moves only that), and answers the tier as it
   * is after the write. Null when no tier has this id: nothing is written.
   */
  abstract findByIdAndUpdate(
    id: string,
    patch: MembershipTierPatch,
    tx: TransactionToken,
  ): Promise<MembershipTierRow | null>;

  /**
   * Inside `tx`: deletes the tier with this id. Answers how many tiers the
   * delete removed: 1, or 0 when no tier has this id.
   */
  abstract deleteTierById(id: string, tx: TransactionToken): Promise<number>;

  /**
   * Inside `tx`: adds one to the assignment fence of the tier with this id
   * (a tier with none stored gets 1) and changes nothing else, `updatedAt`
   * included. It writes the tier's row, so a tier delete in another run that
   * overlaps this one cannot also commit. Answers how many tiers the write
   * matched: 1, or 0 when no tier has this id.
   */
  abstract bumpAssignmentFence(
    id: string,
    tx: TransactionToken,
  ): Promise<number>;

  /** How many memberships match `criteria`, whatever the page. */
  abstract countDocuments(
    criteria: MembershipCriteria,
    options?: MembershipCountOptions,
  ): Promise<number>;

  /**
   * One page of the matching memberships, newest `createdAt` first (two of
   * one instant in no promised order): `page.skip` rows passed over, then at
   * most `page.limit` rows. Each row's `user_id` is replaced by the member
   * it names, as `{ _id, email, username }` (each field only where the member
   * stores it), and its `tier_id` by the tier, as `{ _id, name, price,
   * currency }`; either is null when no row has that id.
   */
  abstract listNewestFirst(
    criteria: MembershipCriteria,
    page: MembershipPage,
  ): Promise<MembershipRow[]>;

  /**
   * Inside `tx`: an admin's tier assignment. Moves this member's membership
   * onto the tier, when the membership is the admin's own (`source` is
   * `admin`, null or not stored; a RevenueCat one is not changed): it sets
   * `tier_id`, and stamps `tier_assignment_started_at` with the store's clock
   * unless the membership is already on that tier, which keeps its stamp.
   * Answers the membership after the write, its `tier_id` replaced by the
   * tier as `{ _id, name, price, currency }` (null when no tier has that
   * id). Null when the member has no such membership: nothing is written.
   */
  abstract assignTier(
    memberId: string,
    tierId: string,
    tx: TransactionToken,
  ): Promise<MembershipRow | null>;

  /**
   * An admin's cancel, outside any run: sets `status` to `cancelled`,
   * `cancelled_at` to `at` and `cancellation_reason` to `reason` on this
   * member's membership when it is the admin's own (as `assignTier` reads
   * it), and answers it after the write. Null when the member has no such
   * membership: nothing is written.
   */
  abstract cancel(
    memberId: string,
    reason: string,
    at: Date,
  ): Promise<MembershipRow | null>;

  /** Whether this member has a membership of any source, outside any run. */
  abstract hasMembership(memberId: string): Promise<boolean>;

  /**
   * The ids of the members in the admin's markets (`countrySet`; Thailand
   * also holds a member whose market is not stored, or null) whose email or
   * username holds `search`, trimmed, as literal text in any case. With no
   * `search`, every member in those markets. An empty set holds no member,
   * and `'all'` every one. In no promised order. With `bounded`, the read is
   * bounded by the store's time limit for the admin summaries (5 s).
   */
  abstract memberIdsInMarkets(
    search: string | undefined,
    countrySet: AdminCountrySet,
    bounded: boolean,
  ): Promise<string[]>;

  /**
   * Whether the member with this id is in the admin's markets, read as
   * `memberIdsInMarkets` reads them. False when no member has this id.
   */
  abstract memberInMarkets(
    memberId: string,
    countrySet: AdminCountrySet,
  ): Promise<boolean>;
}
