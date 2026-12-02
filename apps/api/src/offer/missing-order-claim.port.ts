/**
 * A member's missing-order claims behind the offer module (#6463 Part 12):
 * `POST /offer/saveMissingOrder` (file a claim) and `POST /offer/missing-order`
 * (list the member's claims). `MongoMissingOrderClaimAdapter` is the MongoDB
 * side. Every adapter runs `missing-order-claim.port.contract.ts`.
 *
 * `OfferService` keeps every decision: the claim's fields and their checks, the
 * evidence, whether an order is already known, what the claim copies. The port
 * only reads and writes rows, and it never decides, so the one write is an
 * intent method (`createMissingOrderClaim`).
 *
 * Rows are plain objects. Identifiers are hex strings. Dates stay dates. A
 * store failure throws, and so does an id that is not an id: a call never
 * answers `false`, `0` or an empty list for a database that is down. The one
 * exception is `findClaimTapSnapshot`, whose caller has always saved the
 * claim without a tap when the tap log cannot answer. Nothing here logs.
 *
 * The member a claim is filed for and the member beside each claim in the
 * list (`User`, #6399), the conversions that may already hold the claimed
 * order (`Conversion`, #6405) and the tap a claim copies (`TrackingTap`,
 * #6398) are records of other modules. They are read here by the founder's
 * rule for such records (#6402 question 2, option A); the first two moved in
 * from the service in #6463 Part 18.
 */
import type { MissionOrderStatus } from './schemas/missing-order.schema';

/** A stored claim. Identifiers are strings. No bson value. */
export type MissingOrderClaimRow = { _id: string } & Record<string, unknown>;

/**
 * The fields of an offer a claim copies when it is filed: the programme's
 * `source` and provider id, and the name the member sees. The offer's `_id` is
 * always there. A field the offer does not store is not there.
 */
export const CLAIM_OFFER_FIELDS = [
  'source',
  'offer_id',
  'offer_name',
  'offer_name_display',
] as const;
export type ClaimOfferRow = { _id: string } & Partial<
  Record<(typeof CLAIM_OFFER_FIELDS)[number], unknown>
>;

/**
 * The fields a claim reads of the member it is filed for (#6463 Part 18): the
 * ones its customer snapshot copies, and the merge pointer that refuses a
 * closed account. The member's `_id` is always there. A field the member does
 * not store is not there.
 */
export const CLAIM_MEMBER_FIELDS = [
  'username',
  'name',
  'email',
  'mobile',
  'phone',
  'merged_into_user_id',
] as const;
export type ClaimMemberRow = { _id: string } & Partial<
  Record<(typeof CLAIM_MEMBER_FIELDS)[number], unknown>
>;

/**
 * A conversion of the member's that may hold the claimed order: its `_id` and
 * the fields of `TRACKED_ORDER_PROJECTION` that it stores, and no other.
 */
export type TrackedOrderCandidateRow = { _id: string } & Record<
  string,
  unknown
>;

/**
 * The key facts of a member's tap on a programme, as the claim stores them
 * (#3109): ids, time, partner, flow and app build, never a link or a User-Agent.
 * `tap_id` is the tap's id as a hex string.
 */
export interface ClaimTapSnapshot {
  tap_id: string;
  tap_occurred_at: Date;
  tap_partner: string;
  tap_flow: string;
  tap_client_platform?: string;
  tap_client_version?: string;
}

/** Which tap a new claim would copy. */
export interface ClaimTapLookup {
  userId: string;
  /** The offer's `source`. */
  partner: string;
  /** The offer's provider id. */
  providerOfferId: number;
  /** The purchase date; it may carry no time. */
  purchaseDate: Date;
}

/**
 * A claim to store, with the fields as the claim keeps them. `user_id` and
 * `offer_id` are hex strings. The tap fields are the optional
 * `ClaimTapSnapshot` fields, spread in beside the rest.
 */
export type NewMissingOrderClaim = {
  user_id: string;
  offer_id: string;
  customer_snapshot: {
    name: string | null;
    email: string | null;
    phone: string | null;
  };
  offer_snapshot: { source: string; provider_offer_id: number; name: string };
  evidence_refs: string[];
  order_id: string;
  purchase_date: Date;
  remarks: string;
  order_amount: number;
  currency: string;
  status: MissionOrderStatus;
  notes: unknown[];
  schema_version: number;
  dedupe_key: string;
} & Partial<ClaimTapSnapshot>;

/** The member's own claims a read is about. */
export interface ClaimListQuery {
  /**
   * Text the claim's order id contains, in any case. Every character is
   * literal: `.*(` finds an order id that holds those three characters. Empty
   * text finds every claim that has an order id.
   */
  search: string;
  /** Only claims in this status. */
  status?: MissionOrderStatus;
  /** Only claims bought on or after this date. */
  purchasedFrom?: Date;
  /** Only claims bought on or before this date. */
  purchasedTo?: Date;
}

/** Which rows of a member's list one page holds. */
export interface ClaimPage {
  /** How many of the member's matching claims come before the page. */
  skip: number;
  /** The most claims the page holds. */
  limit: number;
}

/** What the list reads of the offer beside a claim: its `_id` and its name. */
export type ClaimListOffer = { _id: string; offer_name?: unknown };

/** What the list reads of the member beside a claim. */
export type ClaimListMember = {
  _id: string;
  name?: unknown;
  email?: unknown;
};

/**
 * A claim in the list, with its offer in `offer_id` and its member in
 * `user_id`:
 * - the offer or the member, when it is stored;
 * - `null`, when the claim names one that is not stored, or stores `null`;
 * - no key at all, when the claim stores none.
 * A stored array names its first element, as populate joined it, except a
 * stored array whose first element is an array or an object holding an `_id`,
 * which populate joins differently; see the fuzz spec
 * (`missing-order-claim.populate-fuzz.mongo.spec.ts`).
 * Every other field is the claim's own, as stored, with the store's defaults
 * for what the claim lacks: `status` 'pending', `currency` 'THB' and `remarks`
 * '' (so the legacy `note` is not shown in their place).
 */
export type ClaimWithRefsRow = Omit<
  MissingOrderClaimRow,
  'offer_id' | 'user_id'
> & {
  offer_id?: ClaimListOffer | null;
  user_id?: ClaimListMember | null;
};

export abstract class MissingOrderClaimPort {
  /**
   * The offer a claim is filed against, with the fields of
   * `CLAIM_OFFER_FIELDS` that it stores and its `_id`, and no other field.
   * `null` for an offer that is not stored. An id that is not an id throws and
   * reads nothing.
   */
  abstract findClaimOffer(offerId: string): Promise<ClaimOfferRow | null>;

  /**
   * The member a claim is filed for (#6463 Part 18), with the fields of
   * `CLAIM_MEMBER_FIELDS` that the member stores and its `_id`, and no other
   * field. `null` for a member that is not stored. Contact fields keep their
   * stored types so the snapshot can apply its text-only rule.
   *
   * The read is prepared at the call and sent only when its answer is first
   * asked for (`then`, `await`, or a `Promise.all` that takes it), once,
   * however often it is asked for. A failure while it is prepared, an id
   * that is not an id among them, throws at the call and sends nothing. The
   * service prepares it before it calls `findClaimOffer` and hands both to
   * one `Promise.all`: so a member read that cannot be prepared stops the
   * offer read from starting, and the offer read is sent first, as when the
   * service sent both itself.
   */
  abstract findClaimMember(userId: string): Promise<ClaimMemberRow | null>;

  /**
   * The member's own conversions that may hold this order number (#3094,
   * #6463 Part 18): each conversion of this member in which one of the
   * merchant-order fields (`MERCHANT_ORDER_ADV_SUB_FIELDS`) holds the number as
   * its whole value or as one whole `|`-separated part, in any case, with
   * spaces around it ignored. Every character of the number is literal.
   * Another member's conversion is never read. At most
   * `MISSING_ORDER_TRACKED_LOOKUP_LIMIT` rows, in no promised order. A
   * narrowing read only: the service decides with `trackedOrderIdentity`.
   * Only identifiers are converted to hex. Other projected fields keep
   * their stored types for that decision.
   *
   * Prepared at the call and sent when first asked for, as
   * `findClaimMember` is. The service hands it to one `Promise.all` before
   * `hasOpenClaimForOrder`, which sends its read at the call: so the open
   * claim read is sent first, as it always was, and a conversion read that
   * cannot be prepared stops the open claim read from starting.
   */
  abstract findTrackedOrderCandidates(
    userId: string,
    orderNumber: string,
  ): Promise<TrackedOrderCandidateRow[]>;

  /**
   * The tap a new claim copies: the member's newest successful tap on this
   * partner programme before the end of the purchase day (strictly before
   * midnight of the day after `purchaseDate`), as a snapshot. `undefined` when
   * no tap qualifies, when the newest one cannot be copied (it lacks a
   * partner or a flow), when `providerOfferId` is not a finite number (nothing
   * is read), and when the tap log cannot answer: a claim without a tap is
   * saved as it always was, so this call never rejects for a store failure.
   * The build fields are left out unless they are a known platform and a
   * dotted numeric version. An id that is not an id throws and reads nothing.
   */
  abstract findClaimTapSnapshot(
    lookup: ClaimTapLookup,
  ): Promise<ClaimTapSnapshot | undefined>;

  /**
   * Whether this member has an open claim for this order number: a claim in
   * any status but `rejected`, whose `order_id` (or, on legacy rows, whose
   * `orderId`) is this whole number, in any case, with spaces around it
   * ignored. Another member's claim never counts. Every character of the
   * number is literal. Reads at most one row. An id that is not an id throws.
   */
  abstract hasOpenClaimForOrder(
    userId: string,
    orderNumber: string,
  ): Promise<boolean>;

  /**
   * Stores one new claim and answers the claim row it stored: the fields given
   * (ids as hex), an `_id`, the two stamps `createdAt` and `updatedAt` (equal,
   * and the time of the write), and the store's defaults. It never looks for
   * a row first. Two claims with the same `dedupe_key` cannot both be stored:
   * the second call rejects, stores nothing and leaves the first claim as it
   * was. The rejection is the store's own error, unchanged. An id that is not
   * an id throws and stores nothing.
   */
  abstract createMissingOrderClaim(
    claim: NewMissingOrderClaim,
  ): Promise<MissingOrderClaimRow>;

  /**
   * One page of this member's claims that match the query, each with its
   * offer and member (see `ClaimWithRefsRow`). Only this member's rows. No
   * order is promised, and none is sent. The offers are read once for the page,
   * the members once, and neither when the page is empty or no claim on it
   * names one. A claim that stores an offer id or a member id the store cannot
   * read as an id fails the whole page, as it always did, and so does a failure
   * to read either.
   */
  abstract listClaims(
    userId: string,
    query: ClaimListQuery,
    page: ClaimPage,
  ): Promise<ClaimWithRefsRow[]>;

  /** How many of this member's claims match the query, whatever the page. */
  abstract countClaims(userId: string, query: ClaimListQuery): Promise<number>;
}
