/**
 * The FX module's port of the data-access layer (Neon move, S1.6, #6396
 * Part 1). The rate store and the two health services read and write only
 * through it. `MongoFxAdapter` is the MongoDB side, and every adapter runs
 * the shared contract in `fx.port.contract.ts`.
 *
 * Writes here run outside a transaction, so none take a transaction token.
 * A duplicate key on the snapshot upsert is the named result `'duplicate'`:
 * another writer stored this base first, and the row is left as it is. A
 * duplicate key on a health write is not that answer. It throws, like any
 * other store failure, and the service logs the error's name.
 *
 * `rates` is the free-form object stored on the snapshot (`@Prop({ type:
 * Object })`). The port round-trips it. The service decides which keys are
 * currency codes before it calls.
 */

/** One stored FX table. `_id` is the uppercase base, a business key. */
export type StoredFxSnapshot = {
  _id: string;
  rates: Record<string, number>;
  fetched_at: Date;
  source?: string;
  bot_day?: string | null;
};

/** The fields an upsert sets. The base is the method's id, not one of these. */
export type FxSnapshotWrite = {
  rates: Record<string, number>;
  fetched_at: Date;
  source: string;
  bot_day: string | null;
};

/**
 * `'stored'` means the write was accepted (inserted, or replaced an older
 * table). `'duplicate'` means the unique base was already stored with a fetch
 * time this write does not beat, so nothing changed.
 */
export type FxSnapshotUpsertResult = 'stored' | 'duplicate';

/**
 * One FX-source health row. `_id` names what is failing: the BOT source, or
 * `fallback-fx-refused:<CODE>`. Dates are the clock of the server that saw
 * the failure.
 */
export type StoredFxHealth = {
  _id: string;
  failing_since: Date;
  last_failed_at: Date;
  refused_pairs?: string[];
};

export abstract class FxPort {
  /**
   * The snapshot whose id is this exact base, or null when there is none.
   * A plain row. Throws when the store cannot be read.
   */
  abstract findSnapshot(id: string): Promise<StoredFxSnapshot | null>;

  /**
   * Upserts the snapshot when none is stored or the stored `fetched_at` is
   * strictly older than `write.fetched_at`. A duplicate key, the base
   * appearing under a filter that did not match, answers `'duplicate'` and
   * leaves the stored row. Any other store failure throws.
   */
  abstract upsertSnapshotIfOlder(
    id: string,
    write: FxSnapshotWrite,
  ): Promise<FxSnapshotUpsertResult>;

  /**
   * Deletes the health row with this id. A missing row is success. Throws
   * when the store refuses the delete.
   */
  abstract deleteHealth(id: string): Promise<void>;

  /**
   * Records one more failure of `id` at `at` (upsert). The outage start
   * restarts at `at` when the previous failure is more than six hours before
   * it, or there is none; otherwise the earliest start is kept. The last
   * failure only moves forward. An earlier `at` that stays inside the gap
   * pulls the start back to `at` and leaves the last failure where it is.
   * Returns the plain row after the write. Throws when the store fails.
   */
  abstract noteHealthFailure(
    id: string,
    at: Date,
  ): Promise<StoredFxHealth | null>;

  /**
   * Records one more refusal of `id` at `at` for `pairs` (upsert). The
   * episode moves as `noteHealthFailure` does. The pair list becomes `pairs`
   * when the episode restarts, and the union of the stored list and `pairs`
   * otherwise. Returns the plain row after the write. Throws when the store
   * fails.
   */
  abstract noteHealthRefusal(
    id: string,
    pairs: readonly string[],
    at: Date,
  ): Promise<StoredFxHealth | null>;

  /**
   * Removes `pairs` from the health rows `ids` that list one of them.
   * Answers how many rows changed. Zero is a real answer: no row listed a
   * pair. Throws when the store fails, and does not answer zero for that.
   */
  abstract removeRefusedPairs(
    ids: readonly string[],
    pairs: readonly string[],
  ): Promise<number>;

  /**
   * Deletes health rows in `ids` whose pair list is empty and whose last
   * failure is at or before `at`. A row that still lists a pair, or whose
   * last failure is later than `at`, stays. Throws when the store fails.
   */
  abstract deleteClearedRefusals(
    ids: readonly string[],
    at: Date,
  ): Promise<void>;
}
