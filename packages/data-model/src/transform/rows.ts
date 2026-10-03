// The row shapes toPg produces and toMongo consumes (D2, plan section 4).
//
// A PgRow is an in-memory image of one Postgres row: its cells use the JS
// types a driver would bind, so a cell is never a BSON wrapper. A few cells
// have no column in the D1 draft yet (see ROW_COLUMNS_NOT_IN_DDL in
// ./model.ts); every other cell is a column of the emitted table.

import type { LinkCounts, LinkOwnerRow } from "./link-owner.ts";
import type { MoneyAnomaly } from "./money.ts";

export type PgCell =
  | null
  | boolean
  | number
  | bigint
  | string
  | Uint8Array
  | readonly string[];

export interface PgRow {
  table: string;
  cells: Readonly<Record<string, PgCell>>;
}

export interface PgRows {
  parent: PgRow;
  /** Child-table rows, grouped by field in layout order, then by ordinal. */
  children: readonly PgRow[];
  /** identity.mycashback_link_owner rows; empty outside users. */
  linkOwners: readonly LinkOwnerRow[];
  /** The users link census for this document; null outside users. */
  linkCounts: LinkCounts | null;
  /** sync.money_conversion_anomalies rows for money doubles in typed cells. */
  anomalies: readonly MoneyAnomaly[];
}

/**
 * A document or row the codec cannot carry. The message is the code and a
 * value-free path (declared schema names and array positions only), never a
 * value or an undeclared key.
 */
export class TransformError extends Error {
  // Plain fields, not parameter properties, so Node's type stripping can run
  // this file directly (the roundtrip CLI imports it).
  readonly code: string;
  readonly path: string;

  constructor(code: string, path: string) {
    super(path === "" ? code : `${code} at ${path}`);
    this.name = "TransformError";
    this.code = code;
    this.path = path;
  }
}
