// Binds one document's D2 rows (packages/data-model toPg) to its D1 tables
// (#3020 S2; plan sections 4 and 7.1).
//
// Each table's columns, types and primary key are read from
// information_schema once and cached for the life of the binder. Every cell
// is bound with an explicit cast chosen by the column's type, so both
// adapters send the same text and nothing is inferred:
//   - numeric takes decimal text only; a JS number is refused, so money never
//     travels as a binary float;
//   - double precision is sent as text written here, so -0 keeps its sign;
//   - a timestamptz cell (epoch microseconds) is split into whole days and the
//     remainder, added to the epoch as a timestamp and read at UTC. The single
//     `bigint * interval` product goes through float8 and rounds past 2^53 us
//     (9999-12-31 23:59:59.999 lands on .999008), and day arithmetic on a
//     timestamptz would follow the session's daylight-saving rules.
//
// Failures are HaltErrors whose message is the code and the namespace only.

import type {
  PgCell,
  PgRow,
  PgRows,
  TransformModel,
} from "../../../../packages/data-model/src/index.ts";
import { toPg } from "../../../../packages/data-model/src/index.ts";
import { quoteIdent } from "../../../../packages/db/src/index.ts";
import type { SqlParam, SqlQueryable } from "../sql/client.ts";

/**
 * The applier's stop signal: the group did not commit and the checkpoint did
 * not move. The message is the code and the namespace only; `sqlState` is set
 * when a statement failed. Re-exported by ./applier.ts, its public home.
 */
export class HaltError extends Error {
  // Plain fields, not parameter properties, so Node's type stripping can run
  // this file directly.
  readonly code: string;
  readonly ns: string | null;
  readonly sqlState: string | null;

  constructor(code: string, ns: string | null, sqlState: string | null = null) {
    super(ns === null ? code : `${code} ${ns}`);
    this.name = "HaltError";
    this.code = code;
    this.ns = ns;
    this.sqlState = sqlState;
  }
}

/** A contracted namespace: its codec model and the schema its tables live in. */
export interface TypedTarget {
  readonly model: TransformModel;
  readonly schema: string;
}

/** Where a row's image came from: the stream's post-image, or a delta rebuild (plan §7.1). */
export type ImageSource = "post-image" | "delta";

export interface Binder {
  /**
   * Upserts the parent row (only the cells' columns, plus _src_ts and
   * _image_source), replaces every child table's rows for the parent and
   * upserts the money anomaly rows.
   */
  writeRows(
    tx: SqlQueryable,
    ns: string,
    target: TypedTarget,
    rows: PgRows,
    srcTs: bigint,
    imageSource?: ImageSource,
  ): Promise<void>;
  /** Deletes the document's child rows, then its parent row. */
  deleteRows(
    tx: SqlQueryable,
    ns: string,
    target: TypedTarget,
    documentKey: Uint8Array,
  ): Promise<void>;
}

interface TableShape {
  readonly name: string;
  /** Column name to information_schema data_type ('ARRAY' becomes its udt, e.g. '_text'). */
  readonly columns: ReadonlyMap<string, string>;
  readonly primaryKey: readonly string[];
}

const SRC_TS = "_src_ts";
const IMAGE_SOURCE = "_image_source";
const IMAGE_SOURCES: ReadonlySet<string> = new Set<ImageSource>(["post-image", "delta"]);
const PARENT_ID = "parent_id";
const PARENT_KEY = "id";
const ANOMALIES = "sync.money_conversion_anomalies";

const MICROS_PER_DAY = 86_400_000_000n;

/** A float8 literal Postgres reads back to the same double. */
function float8Text(value: number): string {
  if (Number.isNaN(value)) return "NaN";
  if (value === Number.POSITIVE_INFINITY) return "Infinity";
  if (value === Number.NEGATIVE_INFINITY) return "-Infinity";
  if (Object.is(value, -0)) return "-0";
  // The shortest round-trip form; float8in parses it exactly.
  return String(value);
}

class Statement {
  readonly params: SqlParam[] = [];

  /** A $n placeholder for `value`. */
  param(value: SqlParam): string {
    this.params.push(value);
    return `$${this.params.length}`;
  }
}

/**
 * The SQL expression for one cell in a column of `type`, or undefined when
 * the cell does not fit the column. NULL needs no parameter.
 */
function expression(
  statement: Statement,
  type: string,
  cell: PgCell,
): string | undefined {
  if (cell === null) return "NULL";
  switch (type) {
    case "text":
      return typeof cell === "string" ? `${statement.param(cell)}::text` : undefined;
    case "smallint":
    case "integer":
      return typeof cell === "number" && Number.isInteger(cell)
        ? `${statement.param(cell)}::${type}`
        : undefined;
    case "bigint":
      return typeof cell === "bigint" ||
        (typeof cell === "number" && Number.isSafeInteger(cell))
        ? `${statement.param(BigInt(cell))}::bigint`
        : undefined;
    case "double precision":
      return typeof cell === "number"
        ? `${statement.param(float8Text(cell))}::text::float8`
        : undefined;
    case "numeric":
      return typeof cell === "string"
        ? `${statement.param(cell)}::text::numeric`
        : undefined;
    case "boolean":
      return typeof cell === "boolean" ? `${statement.param(cell)}::boolean` : undefined;
    case "bytea":
      return cell instanceof Uint8Array ? `${statement.param(cell)}::bytea` : undefined;
    case "json":
    case "jsonb":
      return typeof cell === "string" ? `${statement.param(cell)}::text::${type}` : undefined;
    case "_text":
      return Array.isArray(cell) && cell.every((item) => typeof item === "string")
        ? `${statement.param(cell)}::text[]`
        : undefined;
    case "timestamp with time zone": {
      if (typeof cell !== "bigint") return undefined;
      // Truncating division: days and remainder share the cell's sign.
      const days = cell / MICROS_PER_DAY;
      const rest = cell % MICROS_PER_DAY;
      return `((timestamp 'epoch' + ${statement.param(Number(days))}::integer * interval '1 day' + ${statement.param(rest)}::bigint * interval '1 microsecond') AT TIME ZONE 'UTC')`;
    }
    default:
      return undefined;
  }
}

export function createBinder(): Binder {
  const shapes = new Map<string, TableShape>();

  async function shapeOf(
    tx: SqlQueryable,
    ns: string,
    schema: string,
    table: string,
  ): Promise<TableShape> {
    const name = `${quoteIdent(schema)}.${quoteIdent(table)}`;
    const cached = shapes.get(name);
    if (cached !== undefined) return cached;
    const columns = await tx.query<{ column_name: string; data_type: string; udt_name: string }>(
      `SELECT column_name, data_type, udt_name FROM information_schema.columns
       WHERE table_schema = $1 AND table_name = $2`,
      [schema, table],
    );
    if (columns.rows.length === 0) throw new HaltError("table-missing", ns);
    const key = await tx.query<{ column_name: string }>(
      `SELECT k.column_name FROM information_schema.table_constraints c
       JOIN information_schema.key_column_usage k
         ON k.constraint_schema = c.constraint_schema AND k.constraint_name = c.constraint_name
        AND k.table_schema = c.table_schema AND k.table_name = c.table_name
       WHERE c.constraint_type = 'PRIMARY KEY' AND c.table_schema = $1 AND c.table_name = $2
       ORDER BY k.ordinal_position`,
      [schema, table],
    );
    if (key.rows.length === 0) throw new HaltError("primary-key-missing", ns);
    const shape: TableShape = {
      name,
      columns: new Map(
        columns.rows.map((row) => [
          row.column_name,
          row.data_type === "ARRAY" ? row.udt_name : row.data_type,
        ]),
      ),
      primaryKey: key.rows.map((row) => row.column_name),
    };
    shapes.set(name, shape);
    return shape;
  }

  /** Column list and expressions for `cells`; every cell needs a column. */
  function bindCells(
    statement: Statement,
    ns: string,
    shape: TableShape,
    cells: Readonly<Record<string, PgCell>>,
  ): { names: string[]; values: string[] } {
    const names: string[] = [];
    const values: string[] = [];
    for (const [column, cell] of Object.entries(cells)) {
      const type = shape.columns.get(column);
      // _extra_bson, <column>_neg_zero and <column>__subtype have no column
      // until #3026 (ROW_COLUMNS_NOT_IN_DDL); any other stray cell is drift.
      if (type === undefined) throw new HaltError("column-not-in-ddl", ns);
      const value = expression(statement, type, cell);
      if (value === undefined) throw new HaltError("cell-type", ns);
      names.push(quoteIdent(column));
      values.push(value);
    }
    return { names, values };
  }

  function childTables(model: TransformModel): string[] {
    return model.slots.flatMap((slot) =>
      slot.shape.kind === "children" ? [slot.shape.child.table] : [],
    );
  }

  async function deleteChildren(
    tx: SqlQueryable,
    ns: string,
    target: TypedTarget,
    parentKey: PgCell | undefined,
  ): Promise<void> {
    const tables = childTables(target.model);
    if (tables.length === 0) return;
    if (typeof parentKey !== "string") throw new HaltError("cell-type", ns);
    for (const table of tables) {
      const shape = await shapeOf(tx, ns, target.schema, table);
      await tx.query(`DELETE FROM ${shape.name} WHERE ${quoteIdent(PARENT_ID)} = $1::text`, [
        parentKey,
      ]);
    }
  }

  async function insertRow(
    tx: SqlQueryable,
    ns: string,
    schema: string,
    row: PgRow,
  ): Promise<void> {
    const shape = await shapeOf(tx, ns, schema, row.table);
    const statement = new Statement();
    const { names, values } = bindCells(statement, ns, shape, row.cells);
    await tx.query(
      `INSERT INTO ${shape.name} (${names.join(", ")}) VALUES (${values.join(", ")})`,
      statement.params,
    );
  }

  return {
    async writeRows(tx, ns, target, rows, srcTs, imageSource = "post-image") {
      // A plain-JS caller could pass anything; only the two sources are written.
      if (!IMAGE_SOURCES.has(imageSource)) throw new HaltError("image-source-invalid", ns);
      // identity.mycashback_link_owner has no writer yet: refuse, never drop.
      if (rows.linkOwners.length > 0) throw new HaltError("link-owner-pending", ns);
      const shape = await shapeOf(tx, ns, target.schema, rows.parent.table);
      const statement = new Statement();
      const { names, values } = bindCells(statement, ns, shape, rows.parent.cells);
      const key = shape.primaryKey.map(quoteIdent);
      if (!key.every((column) => names.includes(column))) {
        throw new HaltError("primary-key-cell-missing", ns);
      }
      if (shape.columns.has(SRC_TS)) {
        names.push(quoteIdent(SRC_TS));
        values.push(`${statement.param(srcTs)}::bigint`);
      }
      if (shape.columns.has(IMAGE_SOURCE)) {
        names.push(quoteIdent(IMAGE_SOURCE));
        values.push(`${statement.param(imageSource)}::text`);
      }
      const updates = names
        .filter((column) => !key.includes(column))
        .map((column) => `${column} = EXCLUDED.${column}`);
      await tx.query(
        `INSERT INTO ${shape.name} (${names.join(", ")}) VALUES (${values.join(", ")})
         ON CONFLICT (${key.join(", ")}) ${
           updates.length === 0 ? "DO NOTHING" : `DO UPDATE SET ${updates.join(", ")}`
         }`,
        statement.params,
      );

      await deleteChildren(tx, ns, target, rows.parent.cells[PARENT_KEY]);
      for (const child of rows.children) await insertRow(tx, ns, target.schema, child);

      for (const anomaly of rows.anomalies) {
        await tx.query(
          `INSERT INTO ${ANOMALIES}
             (collection, _id, path, f8_bits, shortest_decimal, proposed_minor, residue_class)
           VALUES ($1::text, $2::text, $3::text, $4::bigint, $5::text, $6::text::numeric, $7::text)
           ON CONFLICT (collection, _id, path) DO UPDATE SET
             f8_bits = EXCLUDED.f8_bits,
             shortest_decimal = EXCLUDED.shortest_decimal,
             proposed_minor = EXCLUDED.proposed_minor,
             residue_class = EXCLUDED.residue_class`,
          [
            anomaly.collection,
            anomaly._id,
            anomaly.path,
            anomaly.f8_bits,
            anomaly.shortest_decimal,
            anomaly.proposed_minor,
            anomaly.residue_class,
          ],
        );
      }
    },

    async deleteRows(tx, ns, target, documentKey) {
      // The key cells exactly as an upsert of this document would write them.
      const { cells } = toPg(target.model, documentKey).parent;
      const shape = await shapeOf(tx, ns, target.schema, target.model.table);
      await deleteChildren(tx, ns, target, cells[PARENT_KEY]);
      const statement = new Statement();
      const where = shape.primaryKey.map((column) => {
        const type = shape.columns.get(column)!;
        const cell = cells[column];
        const value = cell === undefined ? undefined : expression(statement, type, cell);
        if (value === undefined || cell === null) {
          throw new HaltError("primary-key-cell-missing", ns);
        }
        return `${quoteIdent(column)} = ${value}`;
      });
      await tx.query(`DELETE FROM ${shape.name} WHERE ${where.join(" AND ")}`, statement.params);
    },
  };
}
