/**
 * The media module's port of the data-access layer (Neon move, S1.6, #6396
 * Part 1). `MediaOriginalArchiveService` writes the original-archive mapping
 * only through it. `MongoMediaAdapter` is the MongoDB side, and every adapter
 * runs the shared contract in `media.port.contract.ts`.
 *
 * One row per served object key. The key is the upsert filter, so one call
 * updates a row that is already there. A duplicate key is only a concurrent
 * insert the filter did not match; that error is left to escape, and the
 * service logs it and continues. The service never reads the store's error
 * code. Any other store failure throws too.
 */
export type MediaOriginalRecord = {
  object_key: string;
  served_url: string;
  folder: string;
  drive_file_id: string;
  drive_url: string;
  content_type?: string;
  sha256?: string;
};

export abstract class MediaPort {
  /**
   * Inserts the mapping, or replaces every stored field when `object_key` is
   * already there. Resolves when the write is accepted. Throws when the store
   * refuses it, including a duplicate key from a concurrent insert.
   */
  abstract upsertOriginal(record: MediaOriginalRecord): Promise<void>;
}
