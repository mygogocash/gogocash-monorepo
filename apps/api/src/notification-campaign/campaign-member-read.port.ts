import type { NotificationCampaignAudience } from '@gogocash/contracts';
import type { Types } from 'mongoose';

/**
 * The member reads of the notification-campaign module, as a port of the
 * data-access layer (#6400 Part 24b). `CampaignOutboxConsumerService`,
 * `CampaignUpdatesService` and `AdminEmailsService` read the member (the
 * `users` collection, which the user module owns) through it. The founder's
 * rule of 18 Nov 2026 (#6402 question 2, option A): a module reads another
 * module's records in its own adapter. `MongoCampaignMemberReadAdapter` is
 * the MongoDB side, and every adapter runs
 * `campaign-member-read.port.contract.ts`.
 *
 * Every method reads and writes nothing. A store failure throws: no method
 * answers a down database as "no member". Rows are plain rows; ids inside
 * them stay ObjectIds, and stored values come back as stored.
 */

/** One page of a campaign's audience, after a stored cursor. */
export type CampaignAudiencePageQuery = {
  /** The campaign's market (`'TH'` for a legacy campaign with none). */
  market: string;
  /** The campaign's stored audience: countries and membership tiers. */
  audience: NotificationCampaignAudience | undefined;
  /**
   * The outbox row's `cursor_after`: the last id of the previous page. A
   * value that is not an ObjectId reads from the start, as no cursor does.
   */
  cursorAfter?: string;
  /** The most ids the page holds. */
  limit: number;
};

/** A member's address and stored language, for one campaign email. */
export type CampaignMemberEmailRow = {
  _id: Types.ObjectId;
  email?: string;
  locale?: string;
};

/**
 * The member's stored language, and nothing else, as stored: a code the
 * app does not know is answered as it is, and the caller normalizes it.
 */
export type CampaignMemberLocaleRow = {
  _id: Types.ObjectId;
  locale?: string;
};

/** One row of the admin's email member list. */
export type CampaignEmailMemberRow = {
  _id: Types.ObjectId;
  email?: string;
  market?: string;
  country?: string;
  membership_tier?: string;
};

/** One page of the admin's email member list, and the list's whole size. */
export type CampaignEmailMemberPage = {
  total: number;
  page: CampaignEmailMemberRow[];
};

export abstract class CampaignMemberReadPort {
  /**
   * The ids of one page of a campaign's audience: members of the market who
   * are not disabled and not erased, in the audience's countries and tiers
   * when it names any, with an id above the cursor. Ascending by `_id`, at
   * most `limit`. Sends `find({ ...buildCampaignAudienceFilter(market,
   * audience), _id: { $gt: cursor } }).select({ _id: 1 }).sort({ _id: 1 })
   * .limit(limit).lean()`, the read `CampaignOutboxConsumerService.readPage`
   * sent.
   */
  abstract listAudiencePage(
    query: CampaignAudiencePageQuery,
  ): Promise<Types.ObjectId[]>;

  /**
   * The address and stored language of each member among `ids` who can take
   * an email: a string address that is not empty, and `email_verified` true.
   * Another member is never answered. A row holds `_id`, `email` and
   * `locale`, each only when stored; order is the store's. Sends
   * `find({ _id: { $in: ids }, ...emailDeliverableUserMatch() })
   * .select({ email: 1, locale: 1 }).lean()`.
   */
  abstract findEmailRows(
    ids: readonly Types.ObjectId[],
  ): Promise<CampaignMemberEmailRow[]>;

  /**
   * The member's `locale` only, lean. Sends
   * `findById(userId).select({ locale: 1 }).lean()`. A member with no stored
   * language is a row whose only key is `_id`. Null when no member has the id.
   */
  abstract findLocale(
    userId: Types.ObjectId,
  ): Promise<CampaignMemberLocaleRow | null>;

  /**
   * One page of the members of a market whom a campaign email can reach: in
   * the market's audience (not disabled, not erased), deliverable (a
   * verified, non-empty string address) and opted in to email (a preference
   * row with `email_enabled` true). `total` counts them all; `page` skips
   * `skip` of them in ascending `_id` order and holds at most `limit`, each
   * row its `_id`, `email`, `market`, `country` and `membership_tier`, each
   * only when stored. Sends the one aggregation
   * `AdminEmailsService.listMembers` sent.
   */
  abstract listEmailMembersPage(query: {
    market: string;
    skip: number;
    limit: number;
  }): Promise<CampaignEmailMemberPage>;
}
