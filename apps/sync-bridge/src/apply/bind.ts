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
// toPg writes the codec cells (_extra_bson, <column>_neg_zero and
// <column>__subtype; packages/data-model transform/model.ts) only when a
// value needs them, so the parent upsert writes NULL to each codec column of
// the table that has no cell: an envelope, -0 flag or subtype never outlives
// the image that needed it. A column the role holds no privilege on is
// hidden from information_schema, so it is neither written nor cleared: the
// role's column grants must list the codec columns (#3026 role manifest).
//
// With a WriteScope (./ownership.ts; plan §8.1), a write binds only the
// columns of the field groups forward apply owns: every cell is still checked
// against the DDL, a withheld group's columns and child tables are left as
// stored, and _null_present keeps the stored membership of a withheld field.
//
// Failures are HaltErrors whose message is the code and the namespace only.

import type {
  PgCell,
  PgRow,
  PgRows,
  TransformModel,
} from "../../../../packages/data-model/src/index.ts";
import { toPg } from "../../../../packages/data-model/src/index.ts";
import { EXTRA_BSON, negZeroCell, subtypeCell } from "../../../../packages/data-model/src/transform/model.ts";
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

/**
 * What a forward write may touch in a split document (./ownership.ts builds
 * it from the namespace's split spec and the withheld groups).
 */
export interface WriteScope {
  /** Parent columns the write sets. The primary key is always bound, and never updated. */
  readonly columns: ReadonlySet<string>;
  /** Parent columns of the withheld groups: checked, left as stored. Any other cell halts. */
  readonly withheld: ReadonlySet<string>;
  /** _null_present names of the withheld fields: their stored membership is kept. */
  readonly keptPresence: readonly string[];
  /** Child tables the write replaces; every other child table is left as stored. */
  readonly children: ReadonlySet<string>;
  /** Whether the money anomaly at this Mongo path belongs to a group the write owns. */
  anomaly(path: string): boolean;
}

/** One field for changedFields: its parent columns, its _null_present name and its child table. */
export interface FieldColumns {
  readonly columns: readonly string[];
  readonly presence: string | null;
  readonly child: string | null;
}

export interface Binder {
  /**
   * Upserts the parent row (only the cells' columns, NULL in each codec
   * column with no cell, plus _src_ts and _image_source), replaces every
   * child table's rows for the parent and upserts the money anomaly rows.
   * With a scope, only what the scope owns: a codec column only when the
   * scope's columns list it.
   */
  writeRows(
    tx: SqlQueryable,
    ns: string,
    target: TypedTarget,
    rows: PgRows,
    srcTs: bigint,
    imageSource?: ImageSource,
    scope?: WriteScope,
  ): Promise<void>;
  /**
   * Which of `fields` the stored row differs from `rows` in: a column by its
   * text under the column's own type (so numeric 1.0 and 1.00, float8 0 and
   * -0, and jsonb 1 and 1.0 differ), a field's _null_present membership, and
   * a child table's rows, as text, in ordinal order. A document with no
   * stored row compares with all NULLs and no child rows. `extras` is the
   * stored _extra_ejson text. Writes nothing.
   */
  changedFields(
    tx: SqlQueryable,
    ns: string,
    target: TypedTarget,
    rows: PgRows,
    fields: readonly FieldColumns[],
  ): Promise<{ readonly changed: readonly boolean[]; readonly extras: string | null }>;
  /** Whether the document's parent row is stored. */
  rowExists(tx: SqlQueryable, ns: string, target: TypedTarget, documentKey: Uint8Array): Promise<boolean>;
  /** Deletes the document's child rows, then its parent row. */
  deleteRows(
    tx: SqlQueryable,
    ns: string,
    target: TypedTarget,
    documentKey: Uint8Array,
  ): Promise<void>;
  /** Deletes the document's rows in `tables` (child tables of its model) and nothing else. */
  deleteChildRows(
    tx: SqlQueryable,
    ns: string,
    target: TypedTarget,
    documentKey: Uint8Array,
    tables: ReadonlySet<string>,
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
const NULL_PRESENT = "_null_present";
const EXTRA_EJSON = "_extra_ejson";
const ORDINAL = "ordinal";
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

  /**
   * Column list and expressions for `cells`; every cell needs a column. With
   * `keep`, every cell is still checked, but only the kept ones are bound;
   * a cell neither kept nor `withheld` halts.
   */
  function bindCells(
    statement: Statement,
    ns: string,
    shape: TableShape,
    cells: Readonly<Record<string, PgCell>>,
    filter?: { readonly keep: (column: string) => boolean; readonly withheld: ReadonlySet<string> },
  ): { names: string[]; values: string[] } {
    const names: string[] = [];
    const values: string[] = [];
    for (const [column, cell] of Object.entries(cells)) {
      const type = shape.columns.get(column);
      // Every cell has a D1 column, the codec cells included since #3026: a
      // stray one is drift, a table built before #3026, or a column the role
      // holds no privilege on (information_schema hides it).
      if (type === undefined) throw new HaltError("column-not-in-ddl", ns);
      const kept = filter === undefined || filter.keep(column);
      // A withheld cell is only checked: its parameter goes nowhere.
      const value = expression(kept ? statement : new Statement(), type, cell);
      if (value === undefined) throw new HaltError("cell-type", ns);
      if (!kept) {
        if (!filter!.withheld.has(column)) throw new HaltError("ownership-column-unowned", ns);
        continue;
      }
      names.push(quoteIdent(column));
      values.push(value);
    }
    return { names, values };
  }

  /** `column = value` for each primary key column, from the key cells as an upsert would write them. */
  function keyMatch(
    statement: Statement,
    ns: string,
    shape: TableShape,
    cells: Readonly<Record<string, PgCell>>,
    alias: string,
  ): string {
    return shape.primaryKey
      .map((column) => {
        const type = shape.columns.get(column)!;
        const cell = cells[column];
        const value = cell === undefined ? undefined : expression(statement, type, cell);
        if (value === undefined || cell === null) {
          throw new HaltError("primary-key-cell-missing", ns);
        }
        return `${alias}${quoteIdent(column)} = ${value}`;
      })
      .join(" AND ");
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
    owned?: ReadonlySet<string>,
  ): Promise<void> {
    const tables = childTables(target.model).filter((table) => owned === undefined || owned.has(table));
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

  /**
   * The table's codec columns: _extra_bson, and the -0 flag and subtype the
   * codec names after a model column, when the table has them. A name a
   * Mongo field holds is that field's own column, never a codec cell.
   */
  function codecColumns(shape: TableShape, model: TransformModel): string[] {
    const own = new Set(model.slots.flatMap((slot) => slot.columns));
    return [EXTRA_BSON, ...[...own].flatMap((column) => [negZeroCell(column), subtypeCell(column)])].filter(
      (column) => shape.columns.has(column) && !own.has(column),
    );
  }

  /**
   * The parent cells a scoped write binds: _null_present without the
   * withheld names (the stored ones are merged back on conflict).
   */
  function scopedCells(
    ns: string,
    cells: Readonly<Record<string, PgCell>>,
    scope: WriteScope,
  ): Readonly<Record<string, PgCell>> {
    if (scope.keptPresence.length === 0 || !(NULL_PRESENT in cells)) return cells;
    const names = cells[NULL_PRESENT];
    if (!Array.isArray(names)) throw new HaltError("cell-type", ns);
    const kept = new Set(scope.keptPresence);
    return { ...cells, [NULL_PRESENT]: names.filter((name) => !kept.has(name)) };
  }

  return {
    async writeRows(tx, ns, target, rows, srcTs, imageSource = "post-image", scope) {
      // A plain-JS caller could pass anything; only the two sources are written.
      if (!IMAGE_SOURCES.has(imageSource)) throw new HaltError("image-source-invalid", ns);
      // identity.mycashback_link_owner has no writer yet: refuse, never drop.
      if (rows.linkOwners.length > 0) throw new HaltError("link-owner-pending", ns);
      const shape = await shapeOf(tx, ns, target.schema, rows.parent.table);
      const cells: Record<string, PgCell> = { ...rows.parent.cells };
      for (const column of codecColumns(shape, target.model)) {
        if (!Object.hasOwn(cells, column) && (scope === undefined || scope.columns.has(column))) {
          cells[column] = null;
        }
      }
      const statement = new Statement();
      const { names, values } =
        scope === undefined
          ? bindCells(statement, ns, shape, cells)
          : bindCells(statement, ns, shape, scopedCells(ns, cells, scope), {
              keep: (column) =>
                column === NULL_PRESENT || shape.primaryKey.includes(column) || scope.columns.has(column),
              withheld: scope.withheld,
            });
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
      const presence = quoteIdent(NULL_PRESENT);
      // A withheld field's membership is the stored row's, after the written names.
      const merged = (column: string) =>
        `${column} = ARRAY(SELECT m.name FROM (
           SELECT a.name, 0 AS part, a.k FROM unnest(EXCLUDED.${presence}) WITH ORDINALITY AS a(name, k)
           UNION ALL
           SELECT b.name, 1, b.k FROM unnest(${shape.name}.${presence}) WITH ORDINALITY AS b(name, k)
           WHERE b.name = ANY (${statement.param(scope!.keptPresence)}::text[])
         ) m ORDER BY m.part, m.k)`;
      const updates = names
        .filter((column) => !key.includes(column))
        .map((column) =>
          column === presence && scope !== undefined && scope.keptPresence.length > 0
            ? merged(column)
            : `${column} = EXCLUDED.${column}`,
        );
      await tx.query(
        `INSERT INTO ${shape.name} (${names.join(", ")}) VALUES (${values.join(", ")})
         ON CONFLICT (${key.join(", ")}) ${
           updates.length === 0 ? "DO NOTHING" : `DO UPDATE SET ${updates.join(", ")}`
         }`,
        statement.params,
      );

      await deleteChildren(tx, ns, target, rows.parent.cells[PARENT_KEY], scope?.children);
      for (const child of rows.children) {
        if (scope === undefined || scope.children.has(child.table)) await insertRow(tx, ns, target.schema, child);
      }

      for (const anomaly of rows.anomalies) {
        if (scope !== undefined && !scope.anomaly(anomaly.path)) continue;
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
      const where = keyMatch(statement, ns, shape, cells, "");
      await tx.query(`DELETE FROM ${shape.name} WHERE ${where}`, statement.params);
    },

    async deleteChildRows(tx, ns, target, documentKey, tables) {
      const { cells } = toPg(target.model, documentKey).parent;
      await deleteChildren(tx, ns, target, cells[PARENT_KEY], tables);
    },

    async rowExists(tx, ns, target, documentKey) {
      const { cells } = toPg(target.model, documentKey).parent;
      const shape = await shapeOf(tx, ns, target.schema, target.model.table);
      const statement = new Statement();
      const where = keyMatch(statement, ns, shape, cells, "");
      const { rows } = await tx.query(`SELECT 1 AS found FROM ${shape.name} WHERE ${where}`, statement.params);
      return rows.length > 0;
    },

    async changedFields(tx, ns, target, rows, fields) {
      const shape = await shapeOf(tx, ns, target.schema, rows.parent.table);
      const statement = new Statement();
      const cells = rows.parent.cells;
      /** The cell as the column's own type would store it; a missing cell is NULL. */
      const typed = (table: TableShape, column: string, cell: PgCell | undefined): string => {
        const type = table.columns.get(column);
        if (type === undefined) throw new HaltError("column-not-in-ddl", ns);
        const value = expression(statement, type, cell ?? null);
        if (value === undefined) throw new HaltError("cell-type", ns);
        return value;
      };
      const listed = cells[NULL_PRESENT] ?? [];
      if (!Array.isArray(listed)) throw new HaltError("cell-type", ns);
      const parentKey = cells[PARENT_KEY];
      const tests: string[] = [];
      for (const field of fields) {
        const parts = field.columns.map(
          (column) =>
            `(t.${quoteIdent(column)})::text IS DISTINCT FROM (${typed(shape, column, cells[column])})::text`,
        );
        if (field.presence !== null) {
          const name = statement.param(field.presence);
          const listedNow = statement.param(listed.includes(field.presence));
          parts.push(`coalesce(${name}::text = ANY (t.${quoteIdent(NULL_PRESENT)}), false) <> ${listedNow}::boolean`);
        }
        if (field.child !== null) {
          if (typeof parentKey !== "string") throw new HaltError("cell-type", ns);
          const child = await shapeOf(tx, ns, target.schema, field.child);
          const mine = rows.children.filter((row) => row.table === field.child);
          const key = statement.param(parentKey);
          const parent = `c.${quoteIdent(PARENT_ID)} = ${key}::text`;
          if (mine.length === 0) {
            parts.push(`EXISTS (SELECT 1 FROM ${child.name} c WHERE ${parent})`);
          } else {
            const columns = [...new Set(mine.flatMap((row) => Object.keys(row.cells)))].sort();
            const stored = `ROW(${columns.map((column) => `c.${quoteIdent(column)}`).join(", ")})::text`;
            const written = mine.map(
              (row) => `ROW(${columns.map((column) => typed(child, column, row.cells[column])).join(", ")})::text`,
            );
            const before = `SELECT coalesce(array_agg(${stored} ORDER BY c.${quoteIdent(ORDINAL)}), ARRAY[]::text[])
              FROM ${child.name} c WHERE ${parent}`;
            parts.push(`(${before}) IS DISTINCT FROM ARRAY[${written.join(", ")}]::text[]`);
          }
        }
        tests.push(parts.length === 0 ? "false" : `(${parts.join(" OR ")})`);
      }
      const where = keyMatch(statement, ns, shape, cells, "t.");
      const extras = shape.columns.has(EXTRA_EJSON) ? `t.${quoteIdent(EXTRA_EJSON)}::text` : "NULL::text";
      const { rows: found } = await tx.query<{ changed: boolean[]; extras: string | null }>(
        `SELECT ARRAY[${tests.length === 0 ? "" : tests.join(", ")}]::boolean[] AS changed, ${extras} AS extras
         FROM (SELECT 1) AS one LEFT JOIN ${shape.name} t ON ${where}`,
        statement.params,
      );
      const row = found[0]!;
      return { changed: row.changed, extras: row.extras };
    },
  };
}
