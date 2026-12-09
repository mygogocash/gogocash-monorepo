/**
 * CompensationOrderPort: the data-access port of the compensation order
 * helper `admin/rewards/compensation-order.ts` (#6405 Part 17c). It holds the
 * four reads behind a compensation's shop and its three grant-time refusals:
 * - the shop the admin's offer ID names (`resolveCompensationShop`);
 * - the member's earlier compensation for the order, their partner rows for
 *   the order, and their open missing-order claim on it
 *   (`assertCompensationAllowed`).
 *
 * `MongoCompensationOrderAdapter` is the MongoDB side; every adapter runs
 * `compensation-order.port.contract.ts`. The helper keeps sending its own
 * calls until Part 17c PR C moves it onto this port.
 *
 * Each method is one read the helper sends today, call for call. Every
 * decision stays in the helper: the explicit-then-legacy order of the shop
 * lookups, the shop checks, the three refusals and their order, which
 * partner row names the order (`orderNumberKeysOf`), the rejected-status
 * rule, the Bangkok day and every error code and text.
 *
 * Rows are plain objects (no document methods) and lean: each value as the
 * store keeps it, an id an ObjectId and a date a date, with no schema
 * default and no cast. A member id given to the port is an ObjectId, as the
 * helper holds it; an order number key is the helper's normalized key
 * (`normalizeClaimOrderNumber`).
 *
 * Transactions: the three refusal reads run inside the wallet adjustment's
 * transaction in production, so each takes `tx: TransactionToken | null`.
 * With a token the read sees the run's own writes; with null it reads
 * outside any transaction, as the helper's `.session(null)` does. The shop
 * read takes no token: the helper sends it before the run opens.
 *
 * Failures: a store failure rejects; no method answers null or an empty
 * list for a database that is down. No method throws at once, none writes
 * and none logs.
 */
import type { Types } from 'mongoose';

import type { TransactionToken } from 'src/data-access/transaction.port';

/** Which catalogue rows a shop lookup reads: Involve's own, or the legacy rows that carry no source. */
export type CompensationShopSource = 'involve' | 'unset';

/** A catalogue offer as the shop lookup selects it: its id, merchant id and name, as stored. */
export type CompensationShopOfferRow = {
  readonly _id: unknown;
  readonly merchant_id?: unknown;
  readonly offer_name?: unknown;
};

/** A stored wallet adjustment: every field as stored (no projection). */
export type CompensationLineRow = { readonly createdAt?: unknown } & Readonly<
  Record<string, unknown>
>;

/** A partner row as the tracked-order read selects it (`TRACKED_ORDER_PROJECTION`), as stored. */
export type TrackedOrderRow = Readonly<Record<string, unknown>>;

/** A stored missing-order claim: every field as stored (no projection). */
export type OrderClaimRow = { readonly status?: unknown } & Readonly<
  Record<string, unknown>
>;

export abstract class CompensationOrderPort {
  /**
   * The catalogue offer with this offer ID from one source: `'involve'`
   * reads the rows whose `source` is `involve`; `'unset'` reads the legacy
   * rows that store no `source` at all (a stored null is a source). Answers
   * the first such row's `_id`, `merchant_id` and `offer_name` as stored,
   * and no other field; null when none matches.
   */
  abstract findShopOffer(
    shopOfferId: number,
    source: CompensationShopSource,
  ): Promise<CompensationShopOfferRow | null>;

  /**
   * The member's earliest compensation credit for this order: the wallet
   * adjustment of this member with `type: 'credit'`, `reward_kind:
   * 'compensation'` and this `compensation_order.order_number_key`, the one
   * with the lowest `createdAt`. Answers every stored field as stored; null
   * when the member has none for the order.
   */
  abstract findEarliestOrderCompensation(
    tx: TransactionToken | null,
    userId: Types.ObjectId,
    orderNumberKey: string,
  ): Promise<CompensationLineRow | null>;

  /**
   * The member's partner rows that may carry this order number: rows in the
   * member's scope (their `user_id`, or the legacy `aff_sub1` tag
   * `user_id:<hex>`) whose `adv_sub1` to `adv_sub5` hold the number as a
   * whole value or as one `|` part, letter case ignored. A narrowing read
   * only: the helper decides which row names the order. Answers each row's
   * `_id` and the fields of `TRACKED_ORDER_PROJECTION` as stored, whatever
   * their status, in no promised order (the read sends no sort); an empty
   * list when none matches.
   */
  abstract findTrackedOrderRows(
    tx: TransactionToken | null,
    userId: Types.ObjectId,
    orderNumberKey: string,
  ): Promise<TrackedOrderRow[]>;

  /**
   * The member's first missing-order claim on this order number whose
   * `status` is not exactly `rejected` (a missing status counts): its
   * `order_id`, or the legacy `orderId`, is the number, letter case and
   * surrounding spaces ignored. Answers every stored field as stored; null
   * when there is none.
   */
  abstract findOpenOrderClaim(
    tx: TransactionToken | null,
    userId: Types.ObjectId,
    orderNumberKey: string,
  ): Promise<OrderClaimRow | null>;
}
