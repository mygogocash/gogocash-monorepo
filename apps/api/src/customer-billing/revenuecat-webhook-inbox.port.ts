/**
 * RevenueCatWebhookInboxPort: the data-access port of
 * `RevenueCatWebhookService`, the RevenueCat webhook's inbox (#6404 Part 5).
 * The service reads and writes the inbox only through it, and
 * `MongoRevenueCatWebhookInboxAdapter` is the MongoDB side; every adapter
 * runs `revenuecat-webhook-inbox.port.contract.ts`.
 *
 * Each method is one of the seven inbox calls the service sent before the
 * move, call for call; `findEvent` is the one read its three lookups share.
 * The inbox keeps one row per RevenueCat event id (the store's unique event
 * id index): the event's type, the hash of the body first delivered under
 * that id, its status and, while one delivery processes it, that delivery's
 * processing lease. The lease is a claim on the row, not a transaction:
 * `claim` takes it in one compare-and-set, and `settle` or `settleFailed`
 * ends it in one update fenced on the event id, the lease id and the
 * `processing` status. The lease runs on the application's clock, as before
 * the move: the service hands in `now` and the expiry.
 *
 * The service hands in event ids and types already trimmed and never empty
 * (the webhook parser's rule), a body hash of 64 lower-case hex characters
 * and a lease id that is a lower-case version 4 UUID. What the service does
 * with each answer (the body-hash comparison, the replies to a duplicate, a
 * reused id or a held lease, the billing ledger, the entitlement sync and the
 * failure codes) stays in the service.
 *
 * No method logs. None answers null, false or `'duplicate'` for a store that
 * is down: any failure rejects with the store's own error, unchanged.
 */

/** The statuses an inbox row moves through. */
export type RevenueCatWebhookInboxStatus =
  'received' | 'processing' | 'processed' | 'unmatched' | 'failed';

/** The two fields of an event's inbox row the webhook reads, as stored. */
export type RevenueCatWebhookInboxEvent = {
  body_sha256: string;
  status: RevenueCatWebhookInboxStatus;
};

/** A new event's row, as the webhook first stores it. */
export type RevenueCatWebhookInboxReceipt = {
  body_sha256: string;
  event_id: string;
  event_type: string;
};

/** One delivery's processing lease on an event's row. */
export type RevenueCatWebhookInboxLease = {
  eventId: string;
  leaseId: string;
};

export abstract class RevenueCatWebhookInboxPort {
  /**
   * The inbox row of `eventId`, with only its body hash and status, or null
   * when the inbox holds none.
   */
  abstract findEvent(
    eventId: string,
  ): Promise<RevenueCatWebhookInboxEvent | null>;

  /**
   * Stores `receipt` as the event's new row with the status `received`, and
   * answers `'inserted'`. Answers `'duplicate'`, writing nothing, when a
   * unique index refuses the row; the inbox's only one is the event id's, so
   * today that means the inbox already holds a row for the event id. Any
   * other refusal, such as a body hash the store's rules reject, rejects.
   */
  abstract insertReceived(
    receipt: RevenueCatWebhookInboxReceipt,
  ): Promise<'inserted' | 'duplicate'>;

  /**
   * Takes the processing lease on the event's row for `leaseId` when the row
   * is `received` or `failed`, or is `processing` under a lease that expired
   * at or before `now`: the row becomes `processing`, started at `now`, held
   * by `leaseId` until `expiresAt`, and loses its failure code and processed
   * time. True when the lease was taken; false, writing nothing, when the row
   * is held by a live lease, is `processed` or `unmatched`, or does not
   * exist. A lease id the store's rules reject rejects, writing nothing.
   */
  abstract claim(
    lease: RevenueCatWebhookInboxLease & { now: Date; expiresAt: Date },
  ): Promise<boolean>;

  /**
   * Ends the lease with `status` at `processedAt`: the row becomes
   * `processed` or `unmatched` and loses its failure code and its lease
   * fields. Writes nothing unless the event's row is `processing` under
   * `leaseId`.
   */
  abstract settle(
    lease: RevenueCatWebhookInboxLease & {
      status: 'processed' | 'unmatched';
      processedAt: Date;
    },
  ): Promise<void>;

  /**
   * Ends the lease as a failure: the row becomes `failed` with
   * `failureCode` and loses its lease fields; its other fields stay as
   * stored. Writes nothing unless the event's row is `processing` under
   * `leaseId`.
   */
  abstract settleFailed(
    lease: RevenueCatWebhookInboxLease & { failureCode: string },
  ): Promise<void>;
}
