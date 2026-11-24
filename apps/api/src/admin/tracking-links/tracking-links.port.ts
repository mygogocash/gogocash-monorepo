/**
 * Which tracking links an admin list asks for (#6402 Part 31). Every id is a
 * member id as 24 hex characters. A link is in the list when every part that
 * is set holds.
 */
export type TrackingLinkCriteria = {
  /** Only this member's links, or null for every member. */
  memberId: string | null;
  /**
   * A search, or null for none. A link matches the search when ANY of these
   * holds: its source equals `source` exactly; its member is `memberId` (set
   * only when the search text is a member id); its member is one of
   * `emailMemberIds` (an empty list adds no branch).
   */
  search: {
    source: string;
    memberId: string | null;
    emailMemberIds: readonly string[];
  } | null;
  /**
   * Only the links of these members (an admin scoped to some markets), or
   * null for every member (head office). An empty list matches no link.
   */
  scopeMemberIds: readonly string[] | null;
};

/**
 * One stored tracking link, every field as stored, with each id as its 24 hex
 * characters. `user_id` is the member as a row of `_id` and the `email` the
 * member has (the key is absent when the member has no email), or null when
 * the link names a member that has no row.
 */
export type TrackingLinkRow = {
  _id: unknown;
  user_id?: unknown;
  offer_id?: number;
  deeplink?: string;
  source?: string;
  click_date?: Date[];
  createdAt?: Date;
  updatedAt?: Date;
};

/** An offer's number and name, as stored (the name may be absent). */
export type TrackingLinkOfferNameRow = {
  offer_id: number;
  offer_name?: string;
};

/**
 * The tracking links the admin Tracking Links page lists (#2882, #6402 Part
 * 31): every link a member was issued, and the offer names beside them. Every
 * method rejects when the store fails; none answers an empty list or a zero
 * for a store failure.
 */
export abstract class TrackingLinksPort {
  /**
   * One page of the links that meet `criteria`, the most recently updated
   * first (a link with no update time last), `limit` links after the first
   * `(page - 1) * limit`.
   */
  abstract listLinks(
    criteria: TrackingLinkCriteria,
    page: number,
    limit: number,
  ): Promise<TrackingLinkRow[]>;

  /** How many links meet `criteria`, on every page. */
  abstract countLinks(criteria: TrackingLinkCriteria): Promise<number>;

  /**
   * The number and name of every offer whose number is one of `offerIds`,
   * each offer once, in no promised order; any source. Only those two fields
   * and the offer's own id.
   */
  abstract offerNames(
    offerIds: readonly number[],
  ): Promise<TrackingLinkOfferNameRow[]>;
}
