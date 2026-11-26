import type { AdminCountrySet } from './scope/admin-geo-scope';

/**
 * One link of the admin deep-link list, every stored field of the link, with
 * `offer` (the whole offer it joins) and `user` (its member's `_id` and, when
 * stored, `email`). Every id, nested ones included, is its 24 hex characters;
 * every other value is as stored.
 */
export type DeepLinkListRow = Record<string, unknown>;

/**
 * The admin deep-link list (`GET /admin/get-deep-link-list`, #6402 Part 31).
 * It rejects when the store fails; it never answers an empty list for a
 * store failure.
 */
export abstract class AdminDeepLinkListPort {
  /**
   * Every stored link, in the store's natural order, that joins both:
   * - an offer with the link's offer number and the link's source (a missing
   *   or null source reads as `'involve'` on both sides); when several
   *   offers do, the first one stored;
   * - its member, when the member is in `countrySet`'s markets (`'all'` is
   *   every member; a member with no market, or a null one, is read as
   *   Thailand's), read as `_id` and `email` only.
   *
   * A link that joins no offer or no member is left out. An empty list of
   * markets matches no member, so it answers no link.
   */
  abstract listDeepLinks(
    countrySet: AdminCountrySet,
  ): Promise<DeepLinkListRow[]>;
}
