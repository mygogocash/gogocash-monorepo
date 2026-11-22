/**
 * #6402 Part 33: the missing-order claims, and the members, programmes,
 * conversions and fee rate `MissingOrdersService` reads them with. The
 * service reaches its store only through this port; `MongoMissingOrdersAdapter`
 * is the only file that holds the models.
 *
 * Ids cross the port as text (a member, a claim or a programme id); rows come
 * back plain, every field as the store holds it, with nothing added or
 * dropped. A store failure rejects: no method answers empty, zero, null or
 * false when the store fails.
 */
import type { TransactionToken } from 'src/data-access/transaction.port';

import type { AdminCountrySet } from '../scope/admin-geo-scope';

/** A stored claim: plain, every stored field, each value as stored. */
export type MissingOrderClaimRow = Readonly<Record<string, unknown>>;

/**
 * Which claims a count or a list reads. Each criterion that is given narrows
 * the claims; the store applies them in the order below, the order the
 * service built its filter in before the move. At most one of `member` and
 * `memberIds` is given.
 */
export type MissingOrderClaimCriteria = Readonly<{
  /** Only this member's claims (a member id). */
  member?: string;
  /** Only the claims of these members (member ids). An empty list matches none. */
  memberIds?: readonly string[];
  /** Only the claims on this programme (an offer id). */
  offerId?: string;
  /** Only the claims whose programme's network (`offer_snapshot.source`) is this one. */
  partner?: string;
  /** Only the claims in one of these stored statuses. */
  statuses?: readonly string[];
  /**
   * The no-answer frame (#3115): only the claims sent to the partner at least
   * the partner's answer window before this time that have no partner record
   * yet (`missingOrderNoAnswerFilter`, without its status, which `statuses`
   * gives).
   */
  unansweredAsOf?: Date;
  /**
   * Only the claims whose order number, claimant name, claimant email or
   * programme name holds `text`, in any case, as a literal; with `memberId`,
   * also the claims of that member.
   */
  search?: Readonly<{ text: string; memberId?: string }>;
  /** Only the claims filed at or after this time. */
  filedFrom?: Date;
  /** Only the claims filed at or before this time. */
  filedTo?: Date;
}>;

/** The order a page of claims is read in. */
export type MissingOrderClaimOrder =
  /** Newest filed first. */
  | 'newest-filed'
  /** Sent to the partner longest ago first, ties by claim id (the no-answer frame). */
  | 'longest-unanswered';

/** One stored status and its claims: `_id` is the status as stored. */
export type MissingOrderStatusCount = Readonly<{
  _id: unknown;
  count: number;
  /** When the oldest of them was filed. */
  oldestCreatedAt?: unknown;
}>;

/** The mean hours from filing to resolution, as the one row the store answers. */
export type MissingOrderResolutionRow = Readonly<{ avgHours?: number | null }>;

/** A New claim's hand-off to the partner's own claim tool (#3503). */
export type MissingOrderSubmission = Readonly<{
  at: Date;
  /** The admin's id. */
  by: string;
  /** The admin's name, never blank. */
  byName: string;
  /** The partner network, or null when it is not known. */
  to: string | null;
}>;

/** An admin's note on a claim. */
export type MissingOrderNote = Readonly<{
  adminId: string;
  adminName: string;
  text: string;
  at: Date;
}>;

/** A member's stored market, with the member's id. */
export type MissingOrderMemberMarketRow = Readonly<{ market?: unknown }>;

/** A programme's stored names, with its id. */
export type MissingOrderOfferNameRow = Readonly<{
  _id?: unknown;
  offer_name?: string;
  offer_name_display?: string;
}>;

/** One programme a conversion was paid on: its network and its offer number. */
export type MissingOrderCashbackOfferKey = Readonly<{
  source: string;
  offer_id: number;
}>;

/** A programme's cap and upsize window, as stored. */
export type MissingOrderCashbackOfferRow = Readonly<Record<string, unknown>>;

/** A conversion's settlement fields, as stored. */
export type MissingOrderConversionRow = Record<string, unknown>;

/** The live fee rate's two fields, as stored. */
export type MissingOrderFeeRateRow = Readonly<{
  system?: unknown;
  max_cap?: unknown;
}>;

export abstract class MissingOrdersPort {
  /** The claim with this id, or null. */
  abstract findClaim(id: string): Promise<MissingOrderClaimRow | null>;

  /** How many claims match `criteria`. */
  abstract countClaims(criteria: MissingOrderClaimCriteria): Promise<number>;

  /**
   * One page of the claims that match `criteria`, in `order`: `skip` rows
   * passed over, at most `limit` answered.
   */
  abstract listClaimsPage(
    criteria: MissingOrderClaimCriteria,
    order: MissingOrderClaimOrder,
    page: Readonly<{ skip: number; limit: number }>,
  ): Promise<MissingOrderClaimRow[]>;

  /** At most `limit` of the claims that match `criteria`, newest filed first. */
  abstract listNewestClaims(
    criteria: MissingOrderClaimCriteria,
    limit: number,
  ): Promise<MissingOrderClaimRow[]>;

  /**
   * One row per stored status of the claims of `memberIds` (every claim when
   * null), in no set order: how many, and when the oldest was filed.
   *
   * This read and `averageResolutionHours` answer a thenable that starts its
   * read when it is first awaited, as the two aggregations did before the
   * move, so the five stats reads keep their order on the wire.
   */
  abstract countClaimsByStatus(
    memberIds: readonly string[] | null,
  ): PromiseLike<MissingOrderStatusCount[]>;

  /**
   * The mean hours from filing to resolution of the resolved claims of
   * `memberIds` (every claim when null): one row, or none when no claim is
   * resolved.
   */
  abstract averageResolutionHours(
    memberIds: readonly string[] | null,
  ): PromiseLike<MissingOrderResolutionRow[]>;

  /**
   * How many claims of `memberIds` (every claim when null) are in `status`
   * and were resolved at or after `since`.
   */
  abstract countResolvedSince(
    memberIds: readonly string[] | null,
    status: 'approved' | 'rejected',
    since: Date,
  ): Promise<number>;

  /**
   * How many claims of `memberIds` (every claim when null) are in the
   * no-answer frame at `now` (`missingOrderNoAnswerFilter`, with its status).
   */
  abstract countUnanswered(
    memberIds: readonly string[] | null,
    now: Date,
  ): Promise<number>;

  /**
   * Moves the claim from New (`pending`) to Submitted (`under_review`) with
   * its hand-off, inside the run, and answers it as it is after the move;
   * null when there is no such claim or it is no longer New. Two runs that
   * race on one claim move it once.
   */
  abstract markSubmitted(
    id: string,
    submission: MissingOrderSubmission,
    tx: TransactionToken,
  ): Promise<MissingOrderClaimRow | null>;

  /**
   * Adds the note after the claim's notes, inside the run, and answers the
   * claim as it is after; null when there is no such claim.
   */
  abstract appendNote(
    id: string,
    note: MissingOrderNote,
    tx: TransactionToken,
  ): Promise<MissingOrderClaimRow | null>;

  /**
   * The member's market, or null when there is no such member. `memberId` is
   * the claim's member id exactly as the claim holds it, read as the store casts it.
   */
  abstract findMemberMarket(
    memberId: unknown,
  ): Promise<MissingOrderMemberMarketRow | null>;

  /** Whether the member is in one of the markets of `countrySet`. */
  abstract memberInScope(
    memberId: string,
    countrySet: AdminCountrySet,
  ): Promise<boolean>;

  /** The ids of the members in the markets of `countrySet`, in no set order. */
  abstract listMemberIdsInScope(countrySet: AdminCountrySet): Promise<string[]>;

  /** The names of the programmes with these ids, in no set order. */
  abstract findOfferNames(
    offerIds: readonly string[],
  ): Promise<MissingOrderOfferNameRow[]>;

  /**
   * The programmes on any of these networks and offer numbers, with their
   * caps and upsize windows, in no set order.
   */
  abstract findCashbackOffers(
    keys: readonly MissingOrderCashbackOfferKey[],
  ): Promise<MissingOrderCashbackOfferRow[]>;

  /**
   * Whether this store keeps the members' conversions. Without them a claim
   * has no tracked conversions and no settlement, and nothing reads them.
   */
  abstract keepsConversions(): boolean;

  /**
   * At most `limit` of the member's conversions that may be the order
   * `orderNumber` (one of the order fields holds it between separators, in
   * any case), newest conversion first, each with the settlement fields only.
   */
  abstract findTrackedConversions(
    memberId: string,
    orderNumber: string,
    limit: number,
  ): Promise<MissingOrderConversionRow[]>;

  /** The live fee rate, or null when none is stored. */
  abstract findLiveFee(): Promise<MissingOrderFeeRateRow | null>;
}
