/**
 * The User-model paths in UserService for member identity (#6399 Part 7a).
 *
 * The service builds the filter and the update. This port sends them
 * unchanged. Rows are plain objects (`toJSON()` for a hydrated read, the
 * lean object when `lean` is set). ObjectIds stay ObjectIds. A duplicate
 * unique key throws `DuplicateKeyError`. Any other store failure throws
 * the store's own error. A missing row is null.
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
