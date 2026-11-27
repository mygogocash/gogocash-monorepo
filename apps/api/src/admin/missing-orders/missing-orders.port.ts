/**
 * #6402 Part 33: the missing-order claims, and the members, programmes,
 * conversions and fee rate `MissingOrdersService` reads them with. The
 * service reaches its store only through this port; `MongoMissingOrdersAdapter`
 * is the only file that holds the models.
 *
 * #6402 Part 34: the partner tracer's reads (a claim's programme, the
 * member's taps, activations and failed taps, the tap log's start) and the
 * partner-record sync's reads and its one compare-and-set reach the store
 * through the same port.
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

/** A span of time: `from` is in it, `to` is not. */
export type MissingOrderWindow = Readonly<{ from: Date; to: Date }>;

/**
 * A programme as the claim trace reads it: its id, its network and offer
 * number, its names, its brand and its tracking-period fields, as stored.
 */
export type MissingOrderTraceOfferRow = Readonly<Record<string, unknown>>;

/** A member's tracking link: its network, offer number and click times, as stored. */
export type MissingOrderLinkTapRow = Readonly<{
  _id?: unknown;
  source?: string;
  offer_id?: number;
  click_date?: Date[];
  createdAt?: Date;
}>;

/** A member's activation receipt: the offer numbers and the time, as stored. */
export type MissingOrderActivationRow = Readonly<{
  _id?: unknown;
  offer_id?: number;
  catalog_offer_id?: number;
  catalog_offer_source?: string;
  createdAt?: Date;
}>;

/** One failed tap: the network, the offer number, the code and the time, as stored. */
export type MissingOrderFailedTapRow = Readonly<{
  _id?: unknown;
  partner?: string;
  offer_id?: number;
  failure_code?: string;
  occurred_at?: Date;
}>;

/** A row of the tap log, with the time of its tap alone. */
export type MissingOrderTapLogRow = Readonly<{
  _id?: unknown;
  occurred_at?: Date;
}>;

/**
 * A claim as the partner-record sync reads it: who filed it, which order, its
 * status and its link to the partner's record, as stored.
 */
export type MissingOrderOpenClaimRow = Readonly<{
  _id?: unknown;
  user_id?: unknown;
  order_id?: unknown;
  orderId?: unknown;
  status?: string;
  partner_record_status?: string | null;
  partner_record_conversion_ids?: string[] | null;
  partner_record_linked_at?: Date | null;
}>;

/** The claim fields the partner-record sync writes, by their stored names. */
export type MissingOrderPartnerRecordFields = Readonly<Record<string, unknown>>;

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

  // ---- the partner tracer's reads (#6402 Part 34) -------------------------

  /**
   * The programme a claim names, or null when there is no such programme.
   * `offerId` is the claim's programme id exactly as the claim holds it, read
   * as the store casts it; an id the store cannot read rejects.
   */
  abstract findOfferForTrace(
    offerId: unknown,
  ): Promise<MissingOrderTraceOfferRow | null>;

  /**
   * The member's tracking links that can have been tapped in `window`: a link
   * with one click inside it, or a link made inside it. A link whose clicks
   * fall one before and one after the window is not one, in no set order.
   */
  abstract findMemberLinkTaps(
    memberId: string,
    window: MissingOrderWindow,
  ): Promise<MissingOrderLinkTapRow[]>;

  /**
   * The member's activation receipts made in `window`, in no set order. The
   * store keeps a receipt's member as text, so only a receipt held under the
   * member's id as text is the member's.
   */
  abstract findMemberActivations(
    memberId: string,
    window: MissingOrderWindow,
  ): Promise<MissingOrderActivationRow[]>;

  /**
   * Every programme with one of these offer numbers, on any network, in no
   * set order. A number given twice is asked once.
   */
  abstract findOffersByProviderIds(
    offerIds: readonly number[],
  ): Promise<MissingOrderTraceOfferRow[]>;

  /**
   * At most `limit` of the member's failed taps made in `window`, newest
   * first. The read is time-boxed and pinned to the member's tap index, so a
   * slow or unindexed tap log rejects instead of waiting: the caller decides
   * what a failed read means.
   */
  abstract findMemberFailedTaps(
    memberId: string,
    window: MissingOrderWindow,
    limit: number,
  ): Promise<MissingOrderFailedTapRow[]>;

  /**
   * The oldest successful or failed tap of the whole tap log, with the time of
   * its tap alone, or null when there is none. Time-boxed and pinned to the
   * tap log's result and time index, so a slow or unindexed tap log rejects.
   */
  abstract findOldestTap(): Promise<MissingOrderTapLogRow | null>;

  // ---- the partner-record sync (#6402 Part 34) -----------------------------

  /**
   * At most `limit` of the claims in one of `statuses`, oldest filed first,
   * each with the fields the sync reads. A status the claim schema no longer
   * lists (legacy `investigating`) is read like any other.
   */
  abstract listOpenClaims(
    statuses: readonly string[],
    limit: number,
  ): Promise<MissingOrderOpenClaimRow[]>;

  /**
   * Writes `fields` onto the claim only if it is still in `expectedStatus`,
   * and answers whether a claim matched: false when an admin or another run
   * moved it first, or it is gone. No other claim is touched.
   */
  abstract applyPartnerRecord(
    claimId: string,
    expectedStatus: string,
    fields: MissingOrderPartnerRecordFields,
  ): Promise<boolean>;

  /**
   * At most `limit` of the member's conversions that may be the order
   * `orderNumber`, newest conversion first, each with the fields the order's
   * identity and the partner's decision read (and the rejection reason). Not
   * `findTrackedConversions`: another projection, another limit.
   */
  abstract findPartnerRecordConversions(
    memberId: string,
    orderNumber: string,
    limit: number,
  ): Promise<MissingOrderConversionRow[]>;
}
