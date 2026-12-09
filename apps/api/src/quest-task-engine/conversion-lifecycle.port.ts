import type { TransactionToken } from 'src/data-access/transaction.port';

import type { MerchantOrderIdentity } from './merchant-order-claim';

/**
 * #6403 Part 9b, PR B: the conversion lifecycle's legacy (pre-task-v2) path
 * reads and writes the conversion row only through this port. Part 9b's
 * remainder moves the rest: the durable journal path (its conversion reads,
 * the projection write, the transition and outbox rows), the quarantine
 * records and the merchant-order claim both paths share.
 *
 * A conversion row is addressed by its legacy key: `{ conversion_id }` for an
 * Involve row before the provider tuple, otherwise the canonical provider
 * address (`source`, `provider_account`, `provider_conversion_id`). The key is
 * matched by equality, exactly as given.
 *
 * The journal path runs inside the transaction its service opens; its
 * methods take that transaction's token, and each write commits or rolls
 * back with it. A store error, a unique-key refusal included, escapes as the
 * store's own error, as it did on main: the service's retry reads it.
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

/**
 * Where the journal path's projection write lands (`projectJournalConversion`).
 * `insert`: no row was read, so the write upserts at the canonical address.
 * `adopt`: the row was read with no lifecycle yet, so it is written only while
 * its `lifecycle_transition_version` is still 0 or missing. `advance`: the
 * row was read at `highWater`, so it is written only while it is still there.
 * `onlyIfStoredMatches` is the caller's guard (#5185), passed through
 * unchanged.
 */
export type JournalProjectionTarget =
  | { kind: 'insert'; address: LegacyConversionKey }
  | {
      kind: 'adopt';
      id: unknown;
      onlyIfStoredMatches?: Record<string, unknown>;
    }
  | {
      kind: 'advance';
      id: unknown;
      highWater: number;
      onlyIfStoredMatches?: Record<string, unknown>;
    };

/** A quarantine record, unique on its `ambiguity_key`. */
export type ConversionQuarantineRow = {
  ambiguity_key: string;
} & Record<string, unknown>;

/** A merchant-order claim, unique on its `_id` (the claim id). */
export type MerchantOrderClaimRow = {
  _id: string;
  canonical_identity: string;
  merchant_id: number;
  source: string;
  provider_account: string;
  provider_conversion_id: string;
  created_at: Date;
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

  /**
   * The journal path's read of the row at this canonical address, in the
   * run, cast as `findLegacyConversion` answers it. Null when none matches.
   */
  abstract findJournalConversion(
    address: LegacyConversionKey,
    tx: TransactionToken,
  ): Promise<LegacyConversionRow | null>;

  /**
   * The Involve row stored before the provider tuple, in the run, cast as
   * `findLegacyConversion` answers it: `conversion_id` equal to this number,
   * no `provider_conversion_id` stored, and `source` either `involve` or not
   * stored. Null when none matches.
   */
  abstract findUnmigratedInvolveConversion(
    conversionId: number,
    tx: TransactionToken,
  ): Promise<LegacyConversionRow | null>;

  /**
   * Whether the row with this `_id` still matches the caller's guard
   * (#5185), read in the run. Reads the id only.
   */
  abstract journalConversionMatchesGuard(
    id: unknown,
    onlyIfStoredMatches: Record<string, unknown>,
    tx: TransactionToken,
  ): Promise<boolean>;

  /**
   * The journal path's compare-and-set: sets `set` on the row `target`
   * names while it still meets the target's conditions, in the run. Only an
   * `insert` target inserts. True when a row was written; false when the
   * conditions no longer hold, and then nothing changes.
   */
  abstract projectJournalConversion(
    target: JournalProjectionTarget,
    set: LegacyConversionRow,
    tx: TransactionToken,
  ): Promise<boolean>;

  /**
   * Inserts one transition row in the run. A row with the same transition
   * id, or the same conversion and version, is refused with the store's
   * unique-key error.
   */
  abstract insertJournalTransition(
    row: LegacyConversionRow,
    tx: TransactionToken,
  ): Promise<void>;

  /**
   * Inserts one outbox event in the run. An event with the same source type
   * and source event id is refused with the store's unique-key error.
   */
  abstract insertJournalOutbox(
    row: LegacyConversionRow,
    tx: TransactionToken,
  ): Promise<void>;

  /**
   * Inserts the quarantine record unless one with its `ambiguity_key` is
   * stored. A stored record keeps every field the caller writes, its `_id`
   * and its `createdAt`; on MongoDB the schema's timestamps still move its
   * `updatedAt`, as the service's write did on main. With `tx` the write
   * commits or rolls back with the run; with `null` it lands at once.
   */
  abstract insertQuarantineIfAbsent(
    row: ConversionQuarantineRow,
    tx: TransactionToken | null,
  ): Promise<void>;

  /**
   * A stored conversion that already holds this merchant order, cast as
   * `findLegacyConversion` answers it (a line claim looks only for an
   * operator's whole-order row). Null when none does, and null without a
   * read when the identity has nothing to look for (a line of a line-item
   * programme). With `tx` the read is in the run.
   */
  abstract findMerchantOrderOwner(
    identity: MerchantOrderIdentity,
    tx?: TransactionToken,
  ): Promise<LegacyConversionRow | null>;

  /**
   * Claims the merchant order: inserts `row` unless a claim with its `_id`
   * is stored (a stored claim is left as it is), then answers the stored
   * claim, read back by `_id`; null when none can be read. With `null`, a
   * rival that inserted the same claim first is not an error: its claim is
   * answered. With `tx`, that refusal escapes as the store's error, so the
   * run aborts.
   */
  abstract claimMerchantOrder(
    row: MerchantOrderClaimRow,
    tx: TransactionToken | null,
  ): Promise<Record<string, unknown> | null>;

  /** The stored merchant-order claim with this id, outside any run. */
  abstract findMerchantOrderClaim(
    claimId: string,
  ): Promise<Record<string, unknown> | null>;
}
