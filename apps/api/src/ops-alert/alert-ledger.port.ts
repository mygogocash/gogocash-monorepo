/**
 * The ops-alert delivery ledger, as a port of the data-access layer
 * (#6401 Part 4). `OpsAlertService` claims a row before it sends, then marks
 * that same key failed or sent. `MongoAlertLedgerAdapter` is the MongoDB
 * side, and every adapter runs `alert-ledger.port.contract.ts`.
 *
 * Writes here run outside a transaction. A duplicate key on the claim is the
 * named result `'duplicate'`: this occurrence was already claimed, and the
 * caller must not send again. Any other store failure throws, and must not
 * look like `'duplicate'`. The document requires a key, so a claim with an
 * empty key throws and is not `'duplicate'`. A row already stored with a
 * missing or empty key is outside the partial unique index, so those rows
 * never collide with each other.
 */

/** One claim. `batch_size` is stored only when the caller set it. */
export type AlertLedgerClaim = {
  event_key: string;
  recipient: string;
  channel: string;
  idempotency_key: string;
  batch_size?: number;
};

/**
 * `'claimed'` means this call inserted the row. `'duplicate'` means the same
 * non-empty key was already stored, so this call changed nothing.
 */
export type AlertLedgerClaimResult = 'claimed' | 'duplicate';

export abstract class AlertLedgerPort {
  /**
   * Inserts the claim with `status: 'claimed'` and no other status field.
   * The same non-empty `idempotency_key` twice answers `'duplicate'` and
   * leaves the first row. An empty key fails the document rule and throws;
   * it is not `'duplicate'`. Any other store failure throws.
   */
  abstract claim(row: AlertLedgerClaim): Promise<AlertLedgerClaimResult>;

  /**
   * Sets `status` to `failed` and `provider_error_kind` to `kind` on the row
   * whose `idempotency_key` is `idempotencyKey`, and on no other row. Throws
   * when the store refuses the write.
   */
  abstract markFailed(idempotencyKey: string, kind: string): Promise<void>;

  /**
   * Sets `status` to `sent`, `provider_message_id` and `sent_at` on the row
   * whose `idempotency_key` is `idempotencyKey`, and on no other row. Throws
   * when the store refuses the write.
   */
  abstract markSent(
    idempotencyKey: string,
    providerMessageId: string,
    sentAt: Date,
  ): Promise<void>;
}
