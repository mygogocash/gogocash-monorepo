// Reads one document's D1 rows back as the PgRows toPg produced (#3016 R1;
// plan section 8.1, ADR-0002): the inverse of the forward binder
// (../apply/bind.ts), and the ReadRows that toMongoCodec (./codec.ts) takes.
//
// Inside the caller's transaction (the consumer's REPEATABLE READ snapshot)
// the parent row is read by its key column, then each child table's rows by
// parent_id in ordinal order, child tables in layout order (PgRows'
// documented order; toMongo groups child rows by table). The snapshot is
// checked, not assumed. The reader must be given a transaction's
// SqlQueryable: a SqlClient (the pool, the one with transaction()) is
// codec-failed 'transaction-missing' before any statement, since each
// statement on it autocommits under its own snapshot whatever
// default_transaction_isolation says. The first read in each transaction
// runs current_setting('transaction_isolation') before any other statement,
// and anything below REPEATABLE READ is codec-failed
// 'isolation-below-repeatable-read', since READ COMMITTED takes a snapshot
// per statement and the parent and its child rows could come from different
// commits. A transaction is told apart by its SqlQueryable, which both
// adapters make once per transaction; its level cannot change once a
// statement has run. Each table's columns and types come from
// information_schema once and are cached for the life of the reader, as the
// binder caches them.
// Every cell is selected as text through an expression whose output depends
// on neither the driver nor a session setting, and is decoded here into the
// JS type toPg used:
//   - text as the hex of its UTF-8 bytes, decoded here with the BOM kept: a
//     driver may decode a value that starts with U+FEFF as if it were a
//     stream and drop it (PGlite does);
//   - numeric as its decimal text, so 1.0 and 1.00 stay apart;
//   - double precision as the hex of its IEEE 754 bits (float8send), so -0,
//     NaN and the infinities come back exactly whatever extra_float_digits is;
//   - timestamptz as epoch microseconds: EXTRACT(EPOCH ...) is exact numeric
//     text in PG 18, turned into the integer here. Never through float8, and
//     never through a bigint cast: PG's latest instant is past int64 µs;
//   - bytea as hex (encode), whatever bytea_output is; json and jsonb as
//     their text (jsonb is derived, and toMongo never reads it); text[]
//     (_null_present) through array_to_json, so no array literal is parsed.
// toPg writes _extra_bson, <column>_neg_zero and <column>__subtype only when
// a value needs them, so a NULL one is left out, as toPg leaves it out.
// Link-owner rows, the link census and money anomalies are derived
// registers that toMongo does not read: they come back empty.
//
// Fail closed, before any row is read: every column the model's cells need
// must exist in its table. A fidelity column the codec can write and the
// table lacks (a table built before #3026 put them in D1, or one the role
// holds no privilege on) is codec-failed 'fidelity-column-missing', because
// reading on would drop what it holds.
// Any other missing column is 'column-missing', a table with no column the
// role can see 'table-missing', a type this reader does not know
// 'column-type', and stored text its type cannot give back 'cell-value'.
// Two parent rows for one doc_id (a type-tagged key) are key-ambiguous.
// Errors carry a code only; a failed statement propagates as its SqlError,
// which the consumer classifies.

import { BSON_TYPE, type PgCell, type PgRow, type PgRows } from "../../../../packages/data-model/src/index.ts";
import { PARENT_ID } from "../../../../packages/data-model/src/transform/children.ts";
import { EXTRA_EJSON, EXTRA_JSONB, NULL_PRESENT } from "../../../../packages/data-model/src/transform/codec.ts";
import {
  EXTRA_BSON,
  negZeroCell,
  subtypeCell,
  TTL_COLUMN,
  type SlotModel,
} from "../../../../packages/data-model/src/transform/model.ts";
import { quoteIdent } from "../../../../packages/db/src/index.ts";
import type { TypedTarget } from "../apply/bind.ts";
import type { SqlClient, SqlQueryable } from "../sql/client.ts";
import type { ReadRows } from "./codec.ts";
import { ReverseError } from "./project.ts";

const ORDINAL = "ordinal";
/** The isolation levels whose one snapshot covers the whole transaction. */
const SNAPSHOT_LEVELS: ReadonlySet<string> = new Set(["repeatable read", "serializable"]);

/** A codec-failed refusal with a data-model code as its detail. */
function refuse(code: string): never {
  throw new ReverseError("codec-failed", null, code);
}

/** The columns one table's cells come from. */
interface Columns {
  readonly required: readonly string[];
  /** Written by toPg only when a value needs them: left out when NULL. */
  readonly fidelity: readonly string[];
}

/**
 * The fidelity cells the codec can write for `slots` (packages/data-model
 * transform/codec.ts encodeSlot): _extra_bson on every table; the -0 flag
 * beside a numeric column that can hold a Double (a money double, a tagged
 * column, a tagged money text), since numeric has no -0 while float8 keeps
 * it; and the subtype beside a bytea column.
 */
function fidelityColumns(slots: readonly SlotModel[]): string[] {
  const columns = [EXTRA_BSON];
  for (const { shape } of slots) {
    switch (shape.kind) {
      case "scalar":
        if (shape.sql === "numeric" && shape.type === BSON_TYPE.double) columns.push(negZeroCell(shape.column));
        if (shape.sql === "bytea") columns.push(subtypeCell(shape.column));
        break;
      case "tagged":
        columns.push(negZeroCell(shape.column));
        break;
      case "money-text":
        // Without a tag the value is a string: no -0 to keep.
        if (shape.tag !== null) columns.push(negZeroCell(shape.text));
        break;
      default:
        break;
    }
  }
  return columns;
}

/** The SELECT expression for a column of `type`, or undefined for a type this reader does not read. */
function selectExpression(column: string, type: string): string | undefined {
  const name = quoteIdent(column);
  switch (type) {
    case "text":
      return `pg_catalog.encode(pg_catalog.convert_to(${name}, 'UTF8'), 'hex')`;
    case "bytea":
      return `pg_catalog.encode(${name}, 'hex')`;
    case "smallint":
    case "integer":
    case "bigint":
    case "numeric":
    case "boolean":
    case "json":
    case "jsonb":
      return `${name}::text`;
    case "double precision":
      return `pg_catalog.encode(pg_catalog.float8send(${name}), 'hex')`;
    case "timestamp with time zone":
      return `EXTRACT(EPOCH FROM ${name})::text`;
    case "_text":
      return `pg_catalog.array_to_json(${name})::text`;
    default:
      return undefined;
  }
}

const INTEGER_TEXT = /^-?(?:0|[1-9][0-9]*)$/;
const HEX_TEXT = /^(?:[0-9a-f]{2})*$/;
/** Strict, and a leading U+FEFF is part of the value. */
const UTF8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
/** EXTRACT(EPOCH FROM timestamptz) text: whole seconds and up to six fraction digits. */
const EPOCH_TEXT = /^(-?)([0-9]+)(?:\.([0-9]{1,6}))?$/;

function text(value: unknown): string {
  if (typeof value !== "string") refuse("cell-value");
  return value;
}

/** encode(..., 'hex') text as a plain Uint8Array, the type of toPg's bytea cells. */
function bytesOf(value: unknown): Uint8Array {
  const hex = text(value);
  if (!HEX_TEXT.test(hex)) refuse("cell-value");
  return new Uint8Array(Buffer.from(hex, "hex"));
}

/** Epoch seconds text as microseconds, in integer arithmetic. */
function microsOf(value: unknown): bigint {
  const match = EPOCH_TEXT.exec(text(value));
  if (match === null) refuse("cell-value");
  const micros = BigInt(match[2]!) * 1_000_000n + BigInt((match[3] ?? "").padEnd(6, "0"));
  return match[1] === "-" ? -micros : micros;
}

/** The cell toPg wrote, from what `selectExpression` reads for a column of `type`. */
function decodeCell(value: unknown, type: string): PgCell {
  if (value === null) return null;
  switch (type) {
    case "text":
      try {
        return UTF8.decode(bytesOf(value));
      } catch (error) {
        if (error instanceof ReverseError) throw error;
        return refuse("cell-value");
      }
    case "numeric":
    case "json":
    case "jsonb":
      return text(value);
    case "smallint":
    case "integer": {
      const digits = text(value);
      if (!INTEGER_TEXT.test(digits)) refuse("cell-value");
      return Number(digits);
    }
    case "bigint": {
      const digits = text(value);
      if (!INTEGER_TEXT.test(digits)) refuse("cell-value");
      return BigInt(digits);
    }
    case "boolean": {
      const word = text(value);
      if (word !== "true" && word !== "false") refuse("cell-value");
      return word === "true";
    }
    case "double precision": {
      const bits = bytesOf(value);
      if (bits.length !== 8) refuse("cell-value");
      // float8send is big-endian.
      return new DataView(bits.buffer, bits.byteOffset, 8).getFloat64(0, false);
    }
    case "timestamp with time zone":
      return microsOf(value);
    case "bytea":
      return bytesOf(value);
    case "_text": {
      let items: unknown;
      try {
        items = JSON.parse(text(value));
      } catch {
        refuse("cell-value");
      }
      if (!Array.isArray(items) || !items.every((item) => typeof item === "string")) refuse("cell-value");
      return items as string[];
    }
    default:
      return refuse("column-type");
  }
}

/** One table's statement: its cells, in select order, then the key filter. */
interface TablePlan {
  readonly table: string;
  readonly sql: string;
  readonly cells: readonly { readonly column: string; readonly type: string; readonly fidelity: boolean }[];
}

/**
 * The ReadRows of a contracted table: the PgRows toPg produced for the
 * document whose key column holds `docId`, or null when no parent row does.
 * Throws a value-free ReverseError (see the header) and nothing else but the
 * SqlError of a failed statement.
 */
export function createReadRows(target: TypedTarget): ReadRows {
  const { model, schema } = target;
  const idShape = model.slots[0]?.shape;
  const children = model.slots.flatMap((slot) => (slot.shape.kind === "children" ? [slot.shape.child] : []));
  const plans = new Map<string, TablePlan>();
  /** The transactions whose isolation level has been checked. */
  const snapshots = new WeakSet<SqlQueryable>();

  async function planOf(
    tx: SqlQueryable,
    table: string,
    columns: Columns,
    filter: string,
  ): Promise<TablePlan> {
    const cached = plans.get(table);
    if (cached !== undefined) return cached;
    const { rows } = await tx.query<{ column_name: string; data_type: string; udt_name: string }>(
      `SELECT column_name, data_type, udt_name FROM information_schema.columns
       WHERE table_schema = $1 AND table_name = $2`,
      [schema, table],
    );
    if (rows.length === 0) refuse("table-missing");
    const types = new Map(rows.map((row) => [row.column_name, row.data_type === "ARRAY" ? row.udt_name : row.data_type]));
    for (const column of columns.required) if (!types.has(column)) refuse("column-missing");
    for (const column of columns.fidelity) if (!types.has(column)) refuse("fidelity-column-missing");
    const fidelity = new Set(columns.fidelity);
    const cells = [...columns.required, ...columns.fidelity].map((column) => ({
      column,
      type: types.get(column)!,
      fidelity: fidelity.has(column),
    }));
    const select = cells.map(({ column, type }, index) => {
      const expression = selectExpression(column, type);
      if (expression === undefined) refuse("column-type");
      return `${expression} AS c${index}`;
    });
    const plan: TablePlan = {
      table,
      sql: `SELECT ${select.join(", ")} FROM ${quoteIdent(schema)}.${quoteIdent(table)} WHERE ${filter}`,
      cells,
    };
    plans.set(table, plan);
    return plan;
  }

  function cellsOf(plan: TablePlan, row: Readonly<Record<string, unknown>>): Record<string, PgCell> {
    const cells: Record<string, PgCell> = {};
    plan.cells.forEach(({ column, type, fidelity }, index) => {
      const cell = decodeCell(row[`c${index}`] ?? null, type);
      if (cell !== null || !fidelity) cells[column] = cell;
    });
    return cells;
  }

  return async (tx, docId) => {
    if (idShape?.kind !== "id") return refuse("id-missing");
    if (typeof docId !== "string") throw new ReverseError("key-invalid");
    if (typeof (tx as Partial<SqlClient>).transaction === "function") refuse("transaction-missing");
    if (!snapshots.has(tx)) {
      const { rows } = await tx.query<{ level: unknown }>(
        "SELECT pg_catalog.current_setting('transaction_isolation') AS level",
      );
      const level = rows[0]?.level;
      if (typeof level !== "string" || !SNAPSHOT_LEVELS.has(level)) refuse("isolation-below-repeatable-read");
      snapshots.add(tx);
    }
    // Every table is checked before any row is read, so a missing fidelity
    // column refuses a gone row too.
    const parentPlan = await planOf(
      tx,
      model.table,
      {
        required: [
          ...model.slots.flatMap((slot) => slot.columns),
          NULL_PRESENT,
          EXTRA_EJSON,
          EXTRA_JSONB,
          ...(model.ttl?.kind === "field" ? [TTL_COLUMN] : []),
        ],
        fidelity: fidelityColumns(model.slots),
      },
      // Two rows are enough to see a type-tagged key that names more than one.
      `${quoteIdent(idShape.column)} = $1::text LIMIT 2`,
    );
    const childPlans: TablePlan[] = [];
    for (const child of children) {
      childPlans.push(
        await planOf(
          tx,
          child.table,
          {
            required: [
              PARENT_ID,
              ORDINAL,
              ...child.slots.flatMap((slot) => slot.columns),
              NULL_PRESENT,
              EXTRA_EJSON,
            ],
            fidelity: fidelityColumns(child.slots),
          },
          `${quoteIdent(PARENT_ID)} = $1::text ORDER BY ${quoteIdent(ORDINAL)}`,
        ),
      );
    }

    const parent = await tx.query(parentPlan.sql, [docId]);
    if (parent.rows.length === 0) return null;
    if (parent.rows.length > 1) throw new ReverseError("key-ambiguous");
    const rows: PgRow[] = [];
    for (const plan of childPlans) {
      const { rows: found } = await tx.query(plan.sql, [docId]);
      for (const row of found) rows.push({ table: plan.table, cells: cellsOf(plan, row) });
    }
    const result: PgRows = {
      parent: { table: model.table, cells: cellsOf(parentPlan, parent.rows[0]!) },
      children: rows,
      linkOwners: [],
      linkCounts: null,
      anomalies: [],
    };
    return result;
  };
}
