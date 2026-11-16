import type { Types } from 'mongoose';

import type { EmailProviderErrorKind } from '../email/email-delivery-error';

/**
 * The `campaign_recipients` collection as a port of the data-access layer
 * (#6400 Part 17). The collection holds one row per (campaign, member), and its
 * unique index `uniq_campaign_recipient` is the guard that stops a member being
 * notified twice for one campaign: a batch that is replayed, or two drains on
 * the same batch, both try to insert the row and only one wins. Part 17 moved
 * the three calls that touched it: the claim and the dispatch-result write of
 * `CampaignOutboxConsumerService`, and the index setup of
 * `NotificationCampaignService`. `MongoCampaignRecipientAdapter` is the MongoDB
 * side, and every adapter runs `campaign-recipient.port.contract.ts`.
 *
 * The claim is taken BEFORE a send and is never released: a missing
 * notification is better than a duplicate push that cannot be recalled. The
 * port has no method that deletes or releases a row.
 */

/** The row `claimMember` stores. Every field is the caller's. */
export type CampaignRecipientClaim = {
  readonly campaignId: Types.ObjectId;
  readonly userId: Types.ObjectId;
  /** The send attempt that claims the member. Audit only, never part of the key. */
  readonly sendToken: string;
  /** When the claim was taken. The caller's clock, not the store's. */
  readonly claimedAt: Date;
};

/** What was sent to one member, as the consumer records it after a dispatch. */
export type CampaignRecipientDispatch = {
  /** The transport outcome: `push_status`, `'sent'`, `'in_app'` or `'skipped'`. */
  readonly status: string;
  /** Stored as `push_status` only when it is a non-empty string. */
  readonly pushStatus?: string;
  /** Stored as `email_error_kind` only when it is a non-empty string. */
  readonly emailErrorKind?: EmailProviderErrorKind;
};

/**
 * Whether a dispatch result changed a row. `'lost'` means no row for that
 * (campaign, member) exists: nothing was written, and no row is created.
 * Callers today do not act on it.
 */
export type CampaignRecipientWrite = 'applied' | 'lost';

export abstract class CampaignRecipientPort {
  /**
   * Builds the collection's indexes (the unique (campaign, member) index among
   * them) and resolves when they exist, also when they already did. Rejects
   * when the store refuses them. Nothing is deleted. The guard of `claimMember`
   * is that index, so it must exist before the first claim: without it two
   * claims for one (campaign, member) both answer `'claimed'`.
   */
  abstract ensureIndexes(): Promise<void>;

  /**
   * Takes the (campaign, member) claim: inserts one row with the campaign,
   * member, send token and `claimedAt` exactly as given. Answers `'claimed'`
   * when it stored the row. Answers `'held'` when a row for that (campaign,
   * member) already exists, whatever its send token: that row stays exactly as
   * it was (its token, its claim time and any dispatch result already written)
   * and nothing is written. The same member in another campaign, and another
   * member in the same campaign, are separate claims. Any other failure
   * throws, and is never answered as `'held'`: a store that is down must not
   * look like a member who was already notified. Many callers at once for one
   * (campaign, member) end with one row, one answering `'claimed'` and the
   * rest `'held'`. The clock is never read here.
   */
  abstract claimMember(
    claim: CampaignRecipientClaim,
  ): Promise<'claimed' | 'held'>;

  /**
   * Records what was sent to a claimed member: `dispatch_status` is always
   * set, `push_status` and `email_error_kind` only when given (an earlier value
   * of either stays when none is given). No other field of the row changes, and
   * only the row of that (campaign, member) is touched. Answers `'applied'`
   * when the row was found, `'lost'` when there is none: nothing is created, so
   * a result for a member who never claimed changes nothing. A missing id
   * matches no row. A store failure throws.
   */
  abstract recordDispatch(
    campaignId: Types.ObjectId,
    userId: Types.ObjectId,
    dispatch: CampaignRecipientDispatch,
  ): Promise<CampaignRecipientWrite>;
}
