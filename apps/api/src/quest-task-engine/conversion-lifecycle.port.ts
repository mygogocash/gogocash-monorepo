/**
 * #6403 Part 9b, PR B: the conversion lifecycle's legacy (pre-task-v2) path
 * reads and writes the conversion row only through this port. The journal
 * path, the merchant-order claim and the quarantine records it shares with
 * the legacy path stay on the service until their transactional callers move
 * with them.
 *
 * A conversion row is addressed by its legacy key: `{ conversion_id }` for an
 * Involve row before the provider tuple, otherwise the canonical provider
 * address (`source`, `provider_account`, `provider_conversion_id`). The key is
 * matched by equality, exactly as given.
 */

/** A conversion row as a plain object (ids may still be `ObjectId`). */
export type LegacyConversionRow = Record<string, unknown>;

/** The equality key of one conversion row; see the file comment. */
export type LegacyConversionKey = Record<string, unknown>;

/**
 * The row as a guarded write read it: `stored` exactly as stored (no casts),
 * and the fields the write sets. A guarded write lands only while every one
 * of those fields, plus `updatedAt`, `conversion_status` and `payout`, still
 * holds the stored value (missing and null match each other).
 *
 * An embedded document is compared field by field in stored order, as
 * MongoDB's `$eq` does: `{ a, b }` and `{ b, a }` differ, also inside an
 * array. A store whose documents ignore key order (a `jsonb` column) must
 * keep this rule, or say before the switch that it cannot; the contract's
 * "in stored order" cases bind it.
 */
export type LegacyReadState = {
  stored: LegacyConversionRow;
  writtenFields: readonly string[];
};

/** The conditions a legacy update must still find on the row. */
export type LegacyUpdateConditions = {
  /**
   * Fields first written by this update: each must still be absent. Absent
   * means not stored; a stored null is a set field, as on main (`$exists:
   * false`). A store that cannot tell null from missing must say so before
   * the switch, and decide which behaviour it keeps.
   */
  absentFields: readonly string[];
  /**
   * The caller's `onlyIfStoredMatches` (#5185), a filter on the stored row.
   * It is passed through unchanged.
   */
  onlyIfStoredMatches?: Record<string, unknown>;
  /** The guarded read (#6358 Part 2 A1); absent when the guard is off. */
  readState?: LegacyReadState;
};

export abstract class ConversionLifecyclePort {
  /**
   * The row with this key as the schema casts it (a hydrated read), as a
   * plain row holding only the fields the schema declares, and carrying the
   * schema's default for each field the row does not store; null when none
   * matches. Several matches answer the store's first.
   */
  abstract findLegacyConversion(
    key: LegacyConversionKey,
  ): Promise<LegacyConversionRow | null>;

  /**
   * One read of the row with this key, answered twice: `stored` exactly as
   * stored (a lean read, no casts; the guard's clause is built from it) and
   * `row` as the schema casts that same stored row, as `findLegacyConversion`
   * answers it. Null when none matches.
   */
  abstract findLegacyConversionAsStored(key: LegacyConversionKey): Promise<{
    stored: LegacyConversionRow;
    row: LegacyConversionRow;
  } | null>;

  /**
   * Whether a row with this key still matches the caller's guard (#5185).
   * Reads the id only.
   */
  abstract legacyConversionMatchesGuard(
    key: LegacyConversionKey,
    onlyIfStoredMatches: Record<string, unknown>,
  ): Promise<boolean>;

  /**
   * Whether the row with this key is still as `readState` read it (#6358
   * Part 2 A1). Reads the id only.
   */
  abstract legacyConversionStillAsRead(
    key: LegacyConversionKey,
    readState: LegacyReadState,
  ): Promise<boolean>;

  /**
   * The guarded first write (#6358 Part 2 A1): insert only. Writes `fields`
   * with `createdAt` and `updatedAt` set to one clock reading and answers
   * true; on a row that already has this key it changes nothing, not even
   * `updatedAt`, and answers false. Throws when the store's answer does not
   * say which happened.
   */
  abstract insertLegacyConversionIfAbsent(
    key: LegacyConversionKey,
    fields: LegacyConversionRow,
  ): Promise<boolean>;

  /**
   * The unguarded first write: an upsert on the key plus every immutable
   * field as stored (`immutable`, each by equality). It sets `mutable`, and
   * on insert also `immutable`. A unique index refusal (a rival inserted the
   * key first) escapes as the store's error.
   */
  abstract upsertFirstLegacyConversion(
    key: LegacyConversionKey,
    immutable: LegacyConversionRow,
    mutable: LegacyConversionRow,
  ): Promise<void>;

  /**
   * The unguarded first write's retry after a lost insert: sets `mutable` on
   * the row with the key and every immutable field as given; never inserts.
   * True when a row matched.
   */
  abstract retryFirstLegacyConversion(
    key: LegacyConversionKey,
    immutable: LegacyConversionRow,
    mutable: LegacyConversionRow,
  ): Promise<boolean>;

  /**
   * Sets `set` on the row with this key while it still meets every one of
   * `conditions`; never inserts. True when a row matched.
   */
  abstract updateLegacyConversion(
    key: LegacyConversionKey,
    set: LegacyConversionRow,
    conditions: LegacyUpdateConditions,
  ): Promise<boolean>;
}
