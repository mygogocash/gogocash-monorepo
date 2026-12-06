import type { OrderNumberKeysBackfillRow } from './conversion-order-number-keys';

/**
 * ConversionOrderNumberKeysPort: the data-access port of the order number key
 * backfill (#3132; #6405 Part 34c). `runOrderNumberKeysBackfill` reads the
 * partner rows no write has keyed yet and keys each once, only through this
 * port. The CLI (`backfill:conversion-order-number-keys`) builds
 * `MongoConversionOrderNumberKeysAdapter` over the Conversion model it opens.
 * Every adapter runs `conversion-order-number-keys.port.contract.ts`.
 *
 * Nothing here reads or writes a status, an amount or a payout: a row's
 * `order_number_keys` is bookkeeping for the compensation hold's search.
 *
 * No method opens a transaction, retries, or swallows a store failure.
 */
export abstract class ConversionOrderNumberKeysPort {
  /**
   * The rows whose `order_number_keys` field is absent (a stored empty list
   * or a stored null is a key, so such a row is not selected), each with its
   * `_id` and the order fields `orderNumberKeysOf` reads and nothing else, in
   * the store's own order (no sort). A store failure rejects from the
   * iteration.
   */
  abstract unkeyedRows(): AsyncIterable<OrderNumberKeysBackfillRow>;

  /**
   * Sets `order_number_keys` to `keys` on the row `id`, only while the field
   * is still absent, and changes nothing else on the row (its `updatedAt`
   * included). True when this call keyed the row; false when no row was
   * keyed: the row was keyed meanwhile, or no row has that id. Rejects on a
   * store failure.
   */
  abstract keyOnce(id: unknown, keys: string[]): Promise<boolean>;
}
