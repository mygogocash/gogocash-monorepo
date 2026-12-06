import { ORDER_NUMBER_KEY_FIELDS } from 'src/admin/rewards/compensation-order';

import {
  ORDER_NUMBER_KEYS_BACKFILL_FILTER,
  type OrderNumberKeysBackfillRow,
} from './conversion-order-number-keys';
import { ConversionOrderNumberKeysPort } from './conversion-order-number-keys.port';

/**
 * The two Conversion model calls the adapter sends: the shape of the model
 * the CLI opens, as `runOrderNumberKeysBackfill` took it before the move.
 */
export type OrderNumberKeysBackfillConversionModel = {
  find(
    filter: Record<string, unknown>,
    projection: Record<string, 1>,
  ): { lean(): { cursor(): AsyncIterable<OrderNumberKeysBackfillRow> } };
  updateOne(
    filter: Record<string, unknown>,
    update: { $set: { order_number_keys: string[] } },
    options?: { timestamps?: boolean },
  ): Promise<{ modifiedCount?: number }>;
};

/**
 * `ConversionOrderNumberKeysPort` on MongoDB (#6405 Part 34c). Each method is
 * the call `runOrderNumberKeysBackfill` sent before the move, with the same
 * filter, projection, update and options on the same model: the read is
 * `find(...).lean().cursor()` with no sort, and the write is one guarded
 * `updateOne` with `timestamps: false`, so the schema does not stamp
 * `updatedAt` on a bookkeeping write. The model stays `conversionModel`, so
 * the call-site inventory reads both calls as Conversion model calls.
 */
export class MongoConversionOrderNumberKeysAdapter extends ConversionOrderNumberKeysPort {
  constructor(
    private readonly conversionModel: OrderNumberKeysBackfillConversionModel,
  ) {
    super();
  }

  unkeyedRows(): AsyncIterable<OrderNumberKeysBackfillRow> {
    const projection: Record<string, 1> = { _id: 1 };
    for (const field of ORDER_NUMBER_KEY_FIELDS) projection[field] = 1;
    return this.conversionModel
      .find(ORDER_NUMBER_KEYS_BACKFILL_FILTER, projection)
      .lean()
      .cursor();
  }

  async keyOnce(id: unknown, keys: string[]): Promise<boolean> {
    // timestamps: false: a key is bookkeeping, so updatedAt keeps the row's
    // last real change (the schema sets timestamps on every update).
    const result = await this.conversionModel.updateOne(
      { _id: id, order_number_keys: { $exists: false } },
      { $set: { order_number_keys: keys } },
      { timestamps: false },
    );
    return result.modifiedCount === 1;
  }
}
