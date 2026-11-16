import type { Types } from 'mongoose';

import type { PartnerEventReceipt } from './schemas/partner-event-receipt.schema';

/**
 * The partner event receipts' port of the data-access layer (Neon move,
 * S1.5, #6395). `PartnerIngestService` and
 * `PartnerIdentityReattributionService` read and write `partner_event_receipts`
 * only through it; `MongoPartnerEventReceiptAdapter` is the MongoDB side, and
 * every adapter runs the shared contract in
 * `partner-event-receipt.port.contract.ts`.
 *
 * Rows come back as stored, unchecked. The store keeps one receipt per
 * `(partner_key, event_id)`.
 */
export type StoredPartnerEventReceipt = PartnerEventReceipt & {
  _id: Types.ObjectId;
  createdAt?: Date;
  updatedAt?: Date;
};

/** A whole receipt to write. The store adds `_id` and the time stamps. */
export type PartnerEventReceiptRow = Pick<
  PartnerEventReceipt,
  | 'partner_key'
  | 'credential_env'
  | 'event_id'
  | 'action_key'
  | 'outcome'
  | 'config_revision'
> &
  Partial<
    Pick<
      PartnerEventReceipt,
      | 'quarantine_reason'
      | 'rejection_code'
      | 'rejection_message'
      | 'user_id'
      | 'identity_provider'
      | 'external_user_id'
      | 'occurred_at'
      | 'amount_minor'
      | 'tx_hash'
      | 'log_index'
      | 'chain_id'
    >
  >;

export abstract class PartnerEventReceiptPort {
  /** The receipt of this exact partner and event, or null. */
  abstract findByEvent(
    partnerKey: string,
    eventId: string,
  ): Promise<StoredPartnerEventReceipt | null>;

  /**
   * How many accepted LIVE receipts of this exact partner were created at or
   * after `since`. A failure throws, never zero.
   */
  abstract countAcceptedLiveSince(
    partnerKey: string,
    since: Date,
  ): Promise<number>;

  /**
   * Adds one receipt. A receipt with the same partner and event already
   * stored is `'duplicate'` and changes nothing; any other failure throws.
   */
  abstract insert(
    row: PartnerEventReceiptRow,
  ): Promise<'inserted' | 'duplicate'>;

  /**
   * Every receipt parked as `PARTNER_IDENTITY_UNLINKED` with no user, for
   * this provider and external user. Order is the store's.
   */
  abstract findUnlinkedQuarantined(
    provider: string,
    externalUserId: string,
  ): Promise<StoredPartnerEventReceipt[]>;

  /**
   * One compare-and-set: when the receipt is still parked as
   * `PARTNER_IDENTITY_UNLINKED` with no user, sets its user, makes it
   * `accepted` and clears the reason; true when it did. Otherwise changes
   * nothing and answers false.
   */
  abstract acceptUnlinked(
    receiptId: Types.ObjectId,
    userId: Types.ObjectId,
  ): Promise<boolean>;

  /**
   * One compare-and-set: when the receipt is still parked as
   * `PARTNER_IDENTITY_UNLINKED` with no user, sets only its user and leaves
   * it quarantined. Otherwise changes nothing.
   */
  abstract stampUnlinkedUser(
    receiptId: Types.ObjectId,
    userId: Types.ObjectId,
  ): Promise<void>;
}
