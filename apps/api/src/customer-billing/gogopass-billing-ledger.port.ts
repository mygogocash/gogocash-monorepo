import type { GoGoPassBillingEventRow } from './gogopass-billing-ledger.contract';
import type { GoGoPassIndexInfo } from './gogopass-index.contract';

/**
 * GoGoPassBillingLedgerPort: the data-access port of
 * `GoGoPassBillingLedgerService`, the GoGoPass billing ledger's writer
 * (#6404 Part 1b). The writer reads and writes the store only through it, and
 * `MongoGoGoPassBillingLedgerAdapter` is the MongoDB side; every adapter runs
 * `customer-billing.port.contract.ts`.
 *
 * Each method is one of the three store calls the writer sent before the
 * move, call for call: the raw index read of the ledger, the member read and
 * the insert. Members belong to `user`; the writer reads them here as it did
 * before the move (#6402 question 2, option A). What the writer does with
 * each answer (the five-minute readiness cache, which member is linked, the
 * outcome it returns and the warnings it logs) stays in the service.
 *
 * No method logs. No method answers an empty list, `'missing'` or
 * `'duplicate'` for a store that is down: any other failure rejects with the
 * store's own error, unchanged, so the writer's warning names its class.
 */

/** A member who holds one of an event's RevenueCat ids. */
export type GoGoPassBillingLedgerMember = {
  /**
   * The member's id as 24 lower-case hex characters when the store can link
   * it (an id stored as an ObjectId, or as text of 24 hex characters in
   * either case); null for any other stored id, which the writer never links.
   */
  _id: string | null;
  /** Each of the next three: absent when not stored, otherwise as stored. */
  revenuecat_app_user_id?: unknown;
  deletion_requested_at?: unknown;
  anonymized_at?: unknown;
};

/**
 * One ledger row to insert: the parsed event's fields, the member's own
 * RevenueCat id when one member holds the event's ids, and the member link.
 */
export type GoGoPassBillingLedgerInsert = GoGoPassBillingEventRow & {
  /** The linked member's id, 24 hex characters. Absent: no link. */
  user_id?: string;
};

export abstract class GoGoPassBillingLedgerPort {
  /**
   * The indexes of the ledger collection (`gogopass_billing_events`), each as
   * the store lists it: its `name`, its `key` with the fields in their stored
   * order, and each option it was built with (`unique`,
   * `partialFilterExpression`, `sparse`, `hidden`, `expireAfterSeconds`,
   * `collation`), an option it was not built with being absent.
   * `'missing'` when the collection does not exist; any other failure
   * rejects.
   */
  abstract listLedgerIndexes(): Promise<GoGoPassIndexInfo[] | 'missing'>;

  /**
   * At most two members whose stored RevenueCat id is one of `appUserIds`,
   * compared as the store keeps that id (trimmed and in lower case, so an id
   * asked for in capitals finds the member), in no promised order. Each row
   * carries only the four fields of `GoGoPassBillingLedgerMember`. The writer
   * never asks with an empty list.
   */
  abstract findMembersByAppUserIds(
    appUserIds: readonly string[],
  ): Promise<GoGoPassBillingLedgerMember[]>;

  /**
   * Inserts `row` as one new ledger row, with the member link stored as the
   * member's id, and answers `'inserted'`. Answers `'duplicate'`, writing
   * nothing, when the store's unique event id index, or its unique store
   * transaction index for a money event (`initial`, `renewal`, `refund`,
   * `refund_reversed`), already holds the row. Any other refusal, such as a
   * row the store's own rules reject, rejects with the store's error.
   */
  abstract insertEvent(
    row: GoGoPassBillingLedgerInsert,
  ): Promise<'inserted' | 'duplicate'>;
}
