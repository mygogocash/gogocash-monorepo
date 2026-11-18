import { Injectable, type Provider } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { type Model, Types } from 'mongoose';

import { TrackingTestOrder } from './schemas/tracking-test-order.schema';
import {
  type StoredTrackingTestOrder,
  type TrackingTestOrderResultUpdate,
  TrackingTestOrdersPort,
} from './tracking-test-orders.port';

/** Every read is bounded: a slow plan fails instead of holding the pool. */
const READ_MAX_TIME_MS = 3_000;

/** A stored row with its id as 24 hex characters; every other field as read. */
function withHexId(row: Record<string, unknown>): StoredTrackingTestOrder {
  return { ...row, _id: String(row._id) } as unknown as StoredTrackingTestOrder;
}

/**
 * `TrackingTestOrdersPort` on MongoDB (#6767; written by the stage-1 codemod,
 * finished by hand). Each method sends the query the service sent before the
 * move, call for call:
 * - `list`: `find({})` with `.sort({ tested_at: -1, _id: -1 }).limit(limit)
 *   .maxTimeMS(3000).lean().exec()` (was TrackingTestOrdersService.list);
 * - `record`: `create(doc)`, answered as `toObject()` (was
 *   TrackingTestOrdersService.record);
 * - `updateResult`: `findOneAndUpdate({ _id }, { $set, $unset? },
 *   { returnDocument: 'after', runValidators: true }).lean().exec()`, the
 *   update built from `change` with the keys in the order the service built
 *   them (was TrackingTestOrdersService.updateResult).
 * Only the id leaves as a string; no error is caught here.
 */
@Injectable()
export class MongoTrackingTestOrdersAdapter extends TrackingTestOrdersPort {
  constructor(
    @InjectModel(TrackingTestOrder.name)
    private readonly model: Model<TrackingTestOrder>,
  ) {
    super();
  }

  async list(limit: number): Promise<StoredTrackingTestOrder[]> {
    const rows = (await this.model
      .find({})
      .sort({ tested_at: -1, _id: -1 })
      .limit(limit)
      .maxTimeMS(READ_MAX_TIME_MS)
      .lean()
      .exec()) as unknown as Record<string, unknown>[];
    return rows.map(withHexId);
  }

  async record(doc: Record<string, unknown>): Promise<StoredTrackingTestOrder> {
    const created = await this.model.create(doc);
    return withHexId(created.toObject() as unknown as Record<string, unknown>);
  }

  async updateResult(
    id: string,
    change: TrackingTestOrderResultUpdate,
  ): Promise<StoredTrackingTestOrder | null> {
    const set: Record<string, unknown> = {
      result: change.result,
      result_updated_at: change.updatedAt,
      result_updated_by_id: change.updatedById,
      result_updated_by_label: change.updatedByLabel,
    };
    if (change.conversionId) set.conversion_id = change.conversionId;
    if (change.note) set.note = change.note;
    const update: Record<string, unknown> = { $set: set };
    // A null clears the partner record link; an absent key leaves it as it is.
    if (change.conversionId === null) update.$unset = { conversion_id: '' };
    const updated = (await this.model
      .findOneAndUpdate({ _id: new Types.ObjectId(id) }, update, {
        returnDocument: 'after',
        runValidators: true,
      })
      .lean()
      .exec()) as unknown as Record<string, unknown> | null;
    return updated ? withHexId(updated) : null;
  }
}

/** The admin/tracking-test-orders port, on MongoDB, for a module's providers. */
export const TRACKING_TEST_ORDERS_PORT_PROVIDER: Provider = {
  provide: TrackingTestOrdersPort,
  useClass: MongoTrackingTestOrdersAdapter,
};
