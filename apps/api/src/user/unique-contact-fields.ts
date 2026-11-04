/**
 * Contact fields that production guards with UNIQUE **sparse** indexes on
 * `users` (`email_1`, `mobile_1`, `uniq_user_verified_phone_e164`; see
 * docs/mongo-index-baseline.md).
 *
 * A sparse index skips only documents where the field is MISSING. An empty
 * string and an explicit `null` are both real, indexed keys, so the first
 * account written with either claims it and every later one fails with E11000
 * (#1668, #2781, #2801, #2812). Clearing one of these fields must therefore
 * remove it with `$unset`, never set it to `''` or `null`.
 *
 * `phone` and `wallet_address` carry the same kind of index in production but
 * are not schema paths, so Mongoose strict mode never writes them.
 */
export const UNIQUE_SPARSE_CONTACT_FIELDS = [
  'email',
  'mobile',
  'verified_phone_e164',
] as const;

export type UniqueSparseContactField =
  (typeof UNIQUE_SPARSE_CONTACT_FIELDS)[number];

/**
 * True for a value that means "no contact": `null`, or a string that is empty
 * after trimming. `undefined` is not a clear; it means "not provided", and
 * Mongoose drops undefined keys from an update anyway.
 */
export function isBlankContactValue(value: unknown): boolean {
  return value === null || (typeof value === 'string' && value.trim() === '');
}

/**
 * Move blank unique-contact values out of an update's implicit (top-level) or
 * explicit `$set` and into `$unset`.
 *
 * When one key is in both, the top-level value wins, as it does when Mongoose
 * casts the update: the `$set` copy is dropped first, so the update never holds
 * one path in both `$set` and `$unset` (a MongoDB path conflict). An
 * `undefined` top-level key is "not provided" and does not win.
 *
 * Returns the input object itself when there is nothing to move, so callers
 * and tests that compare the update by identity or shape see no change on the
 * common path.
 */
export function routeBlankContactsToUnset<T extends Record<string, unknown>>(
  update: T,
): T {
  const cleared: UniqueSparseContactField[] = [];
  const topLevel: Record<string, unknown> = { ...update };
  const explicitSet =
    update.$set && typeof update.$set === 'object'
      ? { ...(update.$set as Record<string, unknown>) }
      : undefined;
  let changed = false;

  for (const field of UNIQUE_SPARSE_CONTACT_FIELDS) {
    // A defined top-level value wins over the same key in `$set`: drop the
    // shadowed `$set` copy first, so one path is never in both operators.
    if (
      explicitSet &&
      topLevel[field] !== undefined &&
      Object.prototype.hasOwnProperty.call(explicitSet, field)
    ) {
      delete explicitSet[field];
      changed = true;
    }
    if (
      Object.prototype.hasOwnProperty.call(topLevel, field) &&
      isBlankContactValue(topLevel[field])
    ) {
      delete topLevel[field];
      cleared.push(field);
      changed = true;
    }
    if (
      explicitSet &&
      Object.prototype.hasOwnProperty.call(explicitSet, field) &&
      isBlankContactValue(explicitSet[field])
    ) {
      delete explicitSet[field];
      if (!cleared.includes(field)) cleared.push(field);
      changed = true;
    }
  }

  if (!changed) return update;

  if (explicitSet) {
    if (Object.keys(explicitSet).length > 0) {
      topLevel.$set = explicitSet;
    } else {
      delete topLevel.$set;
    }
  }
  if (cleared.length > 0) {
    const existingUnset =
      update.$unset && typeof update.$unset === 'object'
        ? (update.$unset as Record<string, unknown>)
        : {};
    topLevel.$unset = {
      ...existingUnset,
      ...Object.fromEntries(cleared.map((field) => [field, ''])),
    };
  }
  return topLevel as T;
}

/** MongoDB duplicate-key error (E11000, or the legacy 11001). */
export function isDuplicateKeyError(err: unknown): boolean {
  if (!err || typeof err !== 'object' || !('code' in err)) return false;
  const code = (err as { code?: unknown }).code;
  return code === 11000 || code === 11001;
}
