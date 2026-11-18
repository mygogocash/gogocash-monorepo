/**
 * TrackingTestOrdersPort: the data-access port of `admin/tracking-test-orders` (#6767; written by
 * scripts/migration/codemod/stage1-port.mjs, finished by hand). The service reads and writes
 * `tracking_test_orders` only through it. `MongoTrackingTestOrdersAdapter` is the MongoDB side,
 * and every adapter runs `tracking-test-orders.port.contract.ts`.
 *
 * Every method is a query the service sent before the move, call for call.
 * A row's id crosses the port as 24 hex characters and times stay `Date`.
 * The checks on an input (the test date window, the trimmed text, the id's
 * shape, the result's name), the defaults the service fills and the admin
 * view stay in the service. No method opens a transaction, and none logs.
 */
import type {
  TrackingTestOrderPlatform,
  TrackingTestOrderResult,
} from './schemas/tracking-test-order.schema';

/** A TrackingTestOrder row as the store answers it: plain, the id as 24 hex characters. */
export type StoredTrackingTestOrder = {
  _id: string;
  tested_at: Date;
  platform: TrackingTestOrderPlatform;
  app_version: string;
  device?: string;
  shop_name: string;
  offer_id?: number;
  order_number?: string;
  result: TrackingTestOrderResult;
  conversion_id?: string;
  note?: string;
  recorded_by_id: string;
  recorded_by_label: string;
  result_updated_at?: Date;
  result_updated_by_id?: string;
  result_updated_by_label?: string;
  createdAt?: Date;
  updatedAt?: Date;
};

/** What setting a result writes. The service has trimmed every text. */
export type TrackingTestOrderResultUpdate = {
  result: TrackingTestOrderResult;
  /** When the result was set, and the signed-in admin who set it. */
  updatedAt: Date;
  updatedById: string;
  updatedByLabel: string;
  /**
   * A partner record id to store. `null` removes the stored one; `undefined`
   * (or an empty string) leaves it as it is.
   */
  conversionId?: string | null;
  /** A note to store; `undefined` (or an empty string) leaves the stored one. */
  note?: string;
};

export abstract class TrackingTestOrdersPort {
  /**
   * TrackingTestOrdersService.list: `find` with `.sort().limit().maxTimeMS().lean().exec()` on TrackingTestOrder, as the service sent it.
   * The newest test first (`tested_at`, then the id, both descending), at
   * most `limit` rows, every field as stored. `limit` is a positive whole
   * number; the service never passes 0, which MongoDB reads as no limit.
   * A read that runs past 3 seconds fails, and a store failure throws: never
   * an empty list for either.
   */
  abstract list(limit: number): Promise<StoredTrackingTestOrder[]>;

  /**
   * TrackingTestOrdersService.record: `create` on TrackingTestOrder, as the service sent it.
   * Adds one row and answers it as stored: a new id, the store's
   * `createdAt` and `updatedAt`, and `result` `waiting` when the row has
   * none. The schema's validators run, so a row they refuse throws and
   * nothing is stored. A store failure throws.
   */
  abstract record(
    doc: Record<string, unknown>,
  ): Promise<StoredTrackingTestOrder>;

  /**
   * TrackingTestOrdersService.updateResult: `findOneAndUpdate` with `.lean().exec()` on TrackingTestOrder, as the service sent it.
   * On the row with this id (24 hex characters), sets the result and who set
   * it when, and the partner record id and the note as `change` says, and
   * answers the row after the write. Answers `null`, and writes nothing,
   * when no row has that id. The schema's validators run on the fields it
   * sets. A store failure throws.
   */
  abstract updateResult(
    id: string,
    change: TrackingTestOrderResultUpdate,
  ): Promise<StoredTrackingTestOrder | null>;
}
