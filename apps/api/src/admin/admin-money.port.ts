/**
 * AdminMoneyPort: the data-access port of the money half of the root file
 * `admin/admin.service.ts` (#6405 Part 32). This first slice holds the fee
 * singleton (`feerates`) and the fee structure's terms history
 * (`brand_terms_versions`):
 * - the fee reads: `getFeeRate`, `getReferralBonusPercent`, and the fee the
 *   conversion list and its export price their rows with (`getConversionAll`,
 *   `exportConversionList`);
 * - the fee save's reads and writes inside its run (`updateFeeRate`): the
 *   stored record, the update or the first save, and the terms version.
 *
 * Later slices of Part 32 add the withdrawal and conversion calls.
 * `MongoAdminMoneyAdapter` is the MongoDB side; every adapter runs
 * `admin-money.port.contract.ts`. `AdminService` keeps sending its own calls
 * until Part 33 moves it onto this port.
 *
 * Each method is one call the service sends today, call for call. Who may
 * read or save the fee, what a save sets, and every refusal are decided in
 * the service and are not changed here.
 *
 * Rows are plain objects (no document methods), with each value as the store
 * keeps it: an id stays the store's id (an ObjectId on MongoDB) and a date a
 * date. A read the service made lean answers the row as stored; a read or
 * write it made through the schema answers the schema's values (its defaults
 * and casts, and every stored field, declared or not), as the document's
 * JSON did. A fee record id given to the port is its 24 hex characters (the
 * service refuses any other id first).
 *
 * Transactions: the fee save's calls run only inside its run, so each takes
 * `tx: TransactionToken`. A write with the token commits or aborts with the
 * run. A duplicate key a write meets inside the run rejects with
 * `DuplicateKeyError`, spoils the token and ends the run, even when the
 * caller swallows it (#6557, #7278). Any other failure rejects as the store
 * threw it.
 *
 * Failures: a store failure rejects; no method answers null, an empty list or
 * a row for a database that is down. No method throws at once, and none
 * logs.
 */
import type { TransactionToken } from 'src/data-access/transaction.port';

/** A stored fee record: plain, every field the read answers, each value as the store keeps it. */
export type FeeRateRow = { readonly _id: unknown } & Readonly<
  Record<string, unknown>
>;

/** A new fee record, as the save builds it, saved with the schema's checks: `buildFeeRateUpdate`'s fields. */
export type FeeRateFields = Readonly<Record<string, unknown>>;

/** One fee structure terms version, as `brandTermsVersionRecord` builds it. */
export type FeeTermsVersionRecord = Readonly<Record<string, unknown>>;

export abstract class AdminMoneyPort {
  /**
   * Every fee record, in the order the store holds them, each through the
   * schema: its defaults for the fields a row lacks, each value cast, every
   * stored field kept (`getFeeRate`). An empty list when none is stored.
   */
  abstract listFeeRates(): Promise<FeeRateRow[]>;

  /**
   * The first fee record the store holds, through the schema, as
   * `listFeeRates` answers it (the conversion list and its export). Null
   * when none is stored.
   */
  abstract firstFeeRate(): Promise<FeeRateRow | null>;

  /**
   * The first fee record's `_id` and `referral_bonus_percent`, as stored (a
   * lean read: no default, no cast). The field is absent when the record
   * does not store it. Null when none is stored.
   */
  abstract referralBonusPercentRow(): Promise<FeeRateRow | null>;

  /**
   * Inside the run: the fee record with this id, every stored field as
   * stored (a lean read from the run's snapshot, so it sees the run's own
   * writes). Null when none has the id.
   */
  abstract feeRateInRun(
    id: string,
    tx: TransactionToken,
  ): Promise<FeeRateRow | null>;

  /**
   * Inside the run: sets these fields on the fee record with this id, and
   * answers the record after the write, through the schema. The store casts
   * each field to its path's type but runs no other check, as the save's
   * update always did. With no record of that id the write creates it with
   * the id, the fields and the schema's defaults (an upsert).
   */
  abstract setFeeRate(
    id: string,
    fields: FeeRateFields,
    tx: TransactionToken,
  ): Promise<FeeRateRow>;

  /**
   * Inside the run: saves a new fee record of these fields, checked against
   * the schema (a value outside a path's bounds rejects with the schema's
   * own error, and nothing is stored). Answers the new record's id (24 lower
   * case hex characters) and the record as saved, through the schema.
   */
  abstract createFeeRate(
    fields: FeeRateFields,
    tx: TransactionToken,
  ): Promise<{ id: string; row: FeeRateRow }>;

  /**
   * Inside the run: appends one fee structure terms version, checked against
   * the schema and stamped `recorded_at`. Answers `'added'`, or `undefined`
   * when this adapter has no terms history store: then nothing is written
   * and nothing fails, as the save skipped the version without the model.
   */
  abstract addFeeTermsVersion(
    record: FeeTermsVersionRecord,
    tx: TransactionToken,
  ): Promise<'added' | undefined>;
}
