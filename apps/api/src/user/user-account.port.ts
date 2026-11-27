/**
 * The User-model paths in UserService for member identity (#6399 Part 7a).
 *
 * The service builds the filter and the update. This port sends them
 * unchanged, and `user-account.port.contract.ts` holds every store to what
 * main's model calls did:
 * - a row is a plain object. A read, and a write without `lean`, answer
 *   main's hydrated row (`Model.hydrate(row).toJSON()`): the stored fields
 *   plus the schema's defaults, ObjectIds and Dates as such, no `id`
 *   virtual. A `lean` write answers the stored row itself;
 * - a filter matches as MongoDB matches it: `null` matches a row that lacks
 *   the field, and an array field matches a value it holds;
 * - a write answers the row from before it unless `returnDocument` is
 *   `'after'`. It stamps `updatedAt`; a plain field beside operators is a
 *   `$set`; `$addToSet` takes `$each`. An upsert's insert also stores the
 *   filter's equality fields, the schema's defaults, `createdAt` and
 *   `__v: 0`;
 * - an `exists` with a hint fails when the store has no index of that name,
 *   rather than scanning;
 * - a duplicate unique key throws `DuplicateKeyError`; a bad id throws
 *   Mongoose's `CastError`; any other store failure throws the store's own
 *   error. A missing row is null.
 */

export type UserAccountWriteOptions = {
  upsert?: boolean;
  returnDocument?: 'before' | 'after';
  runValidators?: boolean;
  lean?: boolean;
};

export abstract class UserAccountPort {
  /** `findOne(filter)`, unprojected. */
  abstract findOne(
    filter: Record<string, unknown>,
  ): Promise<Record<string, unknown> | null>;

  /** `findById(id)`, unprojected. */
  abstract findById(id: unknown): Promise<Record<string, unknown> | null>;

  /** `countDocuments(filter, { limit })`. */
  abstract count(
    filter: Record<string, unknown>,
    limit: number,
  ): Promise<number>;

  /**
   * `exists(filter)`, then `.hint(hint)` when a hint is given.
   * True when a row matches.
   */
  abstract exists(
    filter: Record<string, unknown>,
    hint?: string,
  ): Promise<boolean>;

  /** `findByIdAndUpdate(id, update, options)`. */
  abstract modifyById(
    id: unknown,
    update: Record<string, unknown>,
    options: UserAccountWriteOptions,
  ): Promise<Record<string, unknown> | null>;

  /** `findOneAndUpdate(filter, update, options)`. */
  abstract modifyOne(
    filter: Record<string, unknown>,
    update: Record<string, unknown>,
    options: UserAccountWriteOptions,
  ): Promise<Record<string, unknown> | null>;
}
