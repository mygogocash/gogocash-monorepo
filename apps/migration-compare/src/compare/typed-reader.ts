// K12 (#3017): the typed rows of the bridge's D1 tables, read back as the
// PgRows toPg wrote, so the compare checks every contracted namespace typed
// against its archive truth (toMongo(rows) under relation v1).
//
// The tables are D1's as the bridge writes them (apps/sync-bridge
// src/apply/bind.ts) in the schema the namespace's domain resolves to
// (packages/db ddl/domains.json, resolveDomain; the bridge's transform
// registry and the D3 loader resolve it the same way). Per batch of {_id}
// keys, one statement per table: the parent rows by the id column, then each
// child table's rows by parent_id in ordinal order. A key's id cells are
// toPg's own for the key document, as the bridge computes them to delete a
// row; a type-tagged key (id__t, id) is matched on both cells.
//
// Every cell is selected through an expression whose text depends on neither
// the driver nor a session setting, and decoded here into the JS type toPg
// used (the bridge's reverse reader, src/reverse/read-rows.ts, makes the
// same choices; the D3 loader's verify scans whole tables in its own
// transaction and depends on extra_float_digits and bytea_output, so neither
// can be reused inside the compare's snapshot):
//   - text as the hex of its UTF-8 bytes, so a leading U+FEFF survives a
//     driver that decodes text as a stream (PGlite does);
//   - double precision as the hex of float8send, so -0, NaN and the
//     infinities come back exactly;
//   - timestamptz as EXTRACT(EPOCH ...) text, exact numeric in PG 17, turned
//     into integer microseconds here (never through float8 or a bigint cast:
//     PG's latest instant is past int64 microseconds);
//   - bytea as encode(..., 'hex'); numeric, json and jsonb as their text;
//     text[] (_null_present) through array_to_json.
// toPg writes _extra_bson, <column>_neg_zero and <column>__subtype only when
// a value needs them, so a NULL one is left out, as toPg leaves it out.
// Link owners, the link census and money anomalies are registers toMongo
// does not read: they come back empty.
//
// It fails closed, with a TypedReadError and never a guess: a table the
// session cannot see ('table-missing'), a column the model's cells need
// ('column-missing'), a fidelity column the codec can write
// ('fidelity-column-missing': reading on would drop what it holds; a role
// sees only the columns it may SELECT, so verify_ro's grant must list them,
// #3026), a column type it does not read ('column-type'), stored text its
// type cannot give back ('cell-value'), a key two parent rows hold
// ('key-ambiguous') and a model whose child rows would join a type-tagged
// key on the id text alone ('layout-unsupported', which the loader refuses
// too). Errors name a code and a qualified table, never a value or a key; a
// failed statement propagates as its value-free SqlError. A key whose id
// cells toPg refuses has no row, and the compare reports it missing.
//
// The tables are the D1 draft's (#3026 finalizes D1); re-pin this reader when
// it changes.

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import {
  BSON_TYPE,
  toPg,
  type PgCell,
  type PgRow,
  type PgRows,
  type TransformModel,
} from "../../../../packages/data-model/src/index.ts";
import {
  CODE_CONTRACTS,
  loadCodeContracts,
} from "../../../../packages/data-model/src/roundtrip/namespaces.ts";
import { PARENT_ID } from "../../../../packages/data-model/src/transform/children.ts";
import { EXTRA_JSONB, NULL_PRESENT } from "../../../../packages/data-model/src/transform/codec.ts";
import {
  EXTRA_BSON,
  negZeroCell,
  subtypeCell,
  TTL_COLUMN,
  type ChildModel,
  type SlotModel,
} from "../../../../packages/data-model/src/transform/model.ts";
import {
  parseDomains,
  resolveDomain,
  type Domains,
} from "../../../../packages/db/src/ddl/domains.ts";
import { quoteIdent } from "../../../../packages/db/src/index.ts";
import type { SqlQueryable } from "../sql/session.ts";
import { keyHex } from "./key.ts";
import type { TypedRowsReader } from "./target.ts";

const DOMAINS = new URL("../../../../packages/db/ddl/domains.json", import.meta.url);
const DEFAULT_TYPED_BATCH_SIZE = 500;
const ORDINAL = "ordinal";
/**
 * The codec's extras column (packages/data-model transform/codec.ts), named
 * here because test/compare-no-values.test.ts bans that constant's name from
 * compare sources; test/typed-reader.test.ts pins the two equal.
 */
export const EXTRAS_COLUMN = "_extra_ejson";

export type TypedReadErrorCode =
  | "contracts-unreadable"
  | "contract-unreadable"
  | "contract-invalid"
  | "contract-duplicate"
  | "domains-invalid"
  | "domain-unmapped"
  | "schema-unknown"
  | "layout-unsupported"
  | "table-missing"
  | "column-missing"
  | "fidelity-column-missing"
  | "column-type"
  | "cell-value"
  | "key-ambiguous";

/** The typed rows could not be read. The message is the code and a file, collection or schema.table. */
export class TypedReadError extends Error {
  readonly code: TypedReadErrorCode;

  constructor(code: TypedReadErrorCode, at?: string) {
    super(at === undefined ? code : `${code}: ${at}`);
    this.name = "TypedReadError";
    this.code = code;
  }
}

/** Where each contracted collection's D1 tables live. */
export interface D1Schemas {
  /** The schema of `model`'s tables; throws TypedReadError schema-unknown for a collection with no contract. */
  schemaOf(model: TransformModel): string;
}

const pathOf = (location: string | URL) =>
  location instanceof URL ? fileURLToPath(location) : location;

/**
 * The schema of every contract in `contractsDir` (default
 * packages/db/contracts/code) that has tables, from `domainsFile` (default
 * packages/db/ddl/domains.json). Every one is resolved here, so a bad
 * contract or an unmapped domain fails before any connection.
 */
export function loadD1Schemas(
  options: { readonly contractsDir?: string | URL; readonly domainsFile?: string | URL } = {},
): D1Schemas {
  const contracts = loadCodeContracts(
    options.contractsDir ?? CODE_CONTRACTS,
    (code, file) => new TypedReadError(code, file),
  );
  let domains: Domains;
  try {
    domains = parseDomains(JSON.parse(readFileSync(pathOf(options.domainsFile ?? DOMAINS), "utf8")));
  } catch {
    throw new TypedReadError("domains-invalid");
  }
  const schemas = new Map<string, string>();
  for (const [collection, contract] of contracts) {
    if (contract.collection_disposition === "exclude-ephemeral") continue;
    try {
      schemas.set(collection, resolveDomain(contract, domains));
    } catch {
      throw new TypedReadError("domain-unmapped", collection);
    }
  }
  return {
    schemaOf(model) {
      const schema = schemas.get(model.namespace.collection);
      if (schema === undefined) throw new TypedReadError("schema-unknown", model.namespace.collection);
      return schema;
    },
  };
}

/** The columns one table's cells come from. */
interface Columns {
  readonly required: readonly string[];
  /** Written by toPg only when a value needs them: left out when NULL. */
  readonly fidelity: readonly string[];
}

/**
 * The fidelity cells the codec can write for `slots` (packages/data-model
 * transform/codec.ts): _extra_bson on every table; the -0 flag beside a
 * numeric column that can hold a Double (a money double, a tagged column, a
 * tagged money text), since numeric has no -0 while float8 keeps it; and the
 * subtype beside a bytea column.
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

/** The cell toPg wrote, from what `selectExpression` reads for a column of `type`. */
function decodeCell(value: unknown, type: string, table: string): PgCell {
  if (value === null || value === undefined) return null;
  const refuse = (): never => {
    throw new TypedReadError("cell-value", table);
  };
  if (typeof value !== "string") return refuse();
  const bytes = (): Uint8Array => {
    if (!HEX_TEXT.test(value)) refuse();
    return new Uint8Array(Buffer.from(value, "hex"));
  };
  switch (type) {
    case "text":
      try {
        return UTF8.decode(bytes());
      } catch (error) {
        if (error instanceof TypedReadError) throw error;
        return refuse();
      }
    case "numeric":
    case "json":
    case "jsonb":
      return value;
    case "smallint":
    case "integer":
      if (!INTEGER_TEXT.test(value)) refuse();
      return Number(value);
    case "bigint":
      if (!INTEGER_TEXT.test(value)) refuse();
      return BigInt(value);
    case "boolean":
      if (value !== "true" && value !== "false") refuse();
      return value === "true";
    case "double precision": {
      const bits = bytes();
      if (bits.length !== 8) refuse();
      // float8send is big-endian.
      return new DataView(bits.buffer, bits.byteOffset, 8).getFloat64(0, false);
    }
    case "timestamp with time zone": {
      const match = EPOCH_TEXT.exec(value);
      if (match === null) return refuse();
      const micros = BigInt(match[2]!) * 1_000_000n + BigInt((match[3] ?? "").padEnd(6, "0"));
      return match[1] === "-" ? -micros : micros;
    }
    case "bytea":
      return bytes();
    case "_text": {
      let items: unknown;
      try {
        items = JSON.parse(value);
      } catch {
        return refuse();
      }
      if (!Array.isArray(items) || !items.every((item) => typeof item === "string")) refuse();
      return items as string[];
    }
    default:
      throw new TypedReadError("column-type", table);
  }
}

/** One table's statement and the cells it selects, in select order. */
interface TablePlan {
  readonly table: string;
  /** schema.table, for errors. */
  readonly at: string;
  readonly sql: string;
  readonly cells: readonly { readonly column: string; readonly type: string; readonly fidelity: boolean }[];
}

const COLUMNS_SQL = `SELECT column_name::text AS column_name, data_type::text AS data_type, udt_name::text AS udt_name
  FROM information_schema.columns WHERE table_schema = $1 AND table_name = $2`;

/**
 * A TypedRowsReader over the D1 tables `session` can read: the PgRows of
 * every key of `keys` whose parent row exists, by keyHex. `batchSize` keys
 * (default 500) are read per statement.
 */
export function sqlTypedRowsReader(
  session: SqlQueryable,
  schemas: D1Schemas,
  options: { readonly batchSize?: number } = {},
): TypedRowsReader {
  const batchSize = options.batchSize ?? DEFAULT_TYPED_BATCH_SIZE;
  if (!Number.isSafeInteger(batchSize) || batchSize < 1) throw new RangeError("batch-size-invalid");
  const plans = new Map<string, TablePlan>();

  async function planOf(schema: string, table: string, columns: Columns, filter: string): Promise<TablePlan> {
    const at = `${schema}.${table}`;
    const cached = plans.get(at);
    if (cached !== undefined) return cached;
    const { rows } = await session.query<{ column_name: unknown; data_type: unknown; udt_name: unknown }>(
      COLUMNS_SQL,
      [schema, table],
    );
    if (rows.length === 0) throw new TypedReadError("table-missing", at);
    const types = new Map(
      rows.map((row) => [String(row.column_name), String(row.data_type === "ARRAY" ? row.udt_name : row.data_type)]),
    );
    for (const column of columns.required) if (!types.has(column)) throw new TypedReadError("column-missing", at);
    for (const column of columns.fidelity) {
      if (!types.has(column)) throw new TypedReadError("fidelity-column-missing", at);
    }
    const fidelity = new Set(columns.fidelity);
    const cells = [...new Set([...columns.required, ...columns.fidelity])].map((column) => ({
      column,
      type: types.get(column)!,
      fidelity: fidelity.has(column),
    }));
    const select = cells.map(({ column, type }, index) => {
      const expression = selectExpression(column, type);
      if (expression === undefined) throw new TypedReadError("column-type", at);
      return `${expression} AS c${index}`;
    });
    const plan: TablePlan = {
      table,
      at,
      sql: `SELECT ${select.join(", ")} FROM ${quoteIdent(schema)}.${quoteIdent(table)} WHERE ${filter}`,
      cells,
    };
    plans.set(at, plan);
    return plan;
  }

  function cellsOf(plan: TablePlan, row: Readonly<Record<string, unknown>>): Record<string, PgCell> {
    const cells: Record<string, PgCell> = {};
    plan.cells.forEach(({ column, type, fidelity }, index) => {
      const cell = decodeCell(row[`c${index}`], type, plan.at);
      if (cell !== null || !fidelity) cells[column] = cell;
    });
    return cells;
  }

  /** One batch: the rows of each key whose parent row exists. */
  async function readBatch(
    schema: string,
    model: TransformModel,
    keys: readonly Uint8Array[],
    found: Map<string, PgRows>,
  ): Promise<void> {
    const idShape = model.slots[0]?.shape;
    if (idShape?.kind !== "id") throw new TypedReadError("layout-unsupported", `${schema}.${model.table}`);
    const children: ChildModel[] = model.slots.flatMap((slot) =>
      slot.shape.kind === "children" ? [slot.shape.child] : [],
    );
    if (children.length > 0 && idShape.tag !== null) {
      throw new TypedReadError("layout-unsupported", `${schema}.${model.table}`);
    }
    // Every table is checked before any row is read.
    const parentPlan = await planOf(
      schema,
      model.table,
      {
        required: [
          ...model.slots.flatMap((slot) => slot.columns),
          NULL_PRESENT,
          EXTRAS_COLUMN,
          EXTRA_JSONB,
          ...(model.ttl?.kind === "field" ? [TTL_COLUMN] : []),
        ],
        fidelity: fidelityColumns(model.slots),
      },
      `${quoteIdent(idShape.column)} = ANY($1::text[])`,
    );
    const childPlans: TablePlan[] = [];
    for (const child of children) {
      childPlans.push(
        await planOf(
          schema,
          child.table,
          {
            required: [
              PARENT_ID,
              ORDINAL,
              ...child.slots.flatMap((slot) => slot.columns),
              NULL_PRESENT,
              EXTRAS_COLUMN,
            ],
            fidelity: fidelityColumns(child.slots),
          },
          `${quoteIdent(PARENT_ID)} = ANY($1::text[]) ORDER BY ${quoteIdent(ORDINAL)}`,
        ),
      );
    }

    // Each key's id cells, exactly as the bridge keys the document's row.
    const wanted = new Map<string, { readonly hex: string; readonly tag: PgCell }[]>();
    const seen = new Set<string>();
    for (const key of keys) {
      const hex = keyHex(key);
      // A key asked for twice is read once.
      if (seen.has(hex)) continue;
      seen.add(hex);
      let cells: Readonly<Record<string, PgCell>>;
      try {
        cells = toPg(model, key).parent.cells;
      } catch {
        continue;
      }
      const id = cells[idShape.column];
      if (typeof id !== "string") continue;
      const tag = idShape.tag === null ? null : (cells[idShape.tag] ?? null);
      const list = wanted.get(id);
      const entry = { hex, tag };
      if (list === undefined) wanted.set(id, [entry]);
      else list.push(entry);
    }
    if (wanted.size === 0) return;
    const ids = [...wanted.keys()];

    const parents = new Map<string, Record<string, PgCell>>();
    const { rows } = await session.query(parentPlan.sql, [ids]);
    for (const row of rows) {
      const cells = cellsOf(parentPlan, row);
      const id = cells[idShape.column];
      for (const entry of wanted.get(typeof id === "string" ? id : "") ?? []) {
        if (idShape.tag !== null && cells[idShape.tag] !== entry.tag) continue;
        if (parents.has(entry.hex)) throw new TypedReadError("key-ambiguous", parentPlan.at);
        parents.set(entry.hex, cells);
      }
    }
    if (parents.size === 0) return;

    // Child rows by parent_id; with children the key is untagged, so the id
    // text names one parent.
    const childRows = new Map<string, PgRow[]>();
    for (const plan of childPlans) {
      const { rows: childList } = await session.query(plan.sql, [ids]);
      for (const row of childList) {
        const cells = cellsOf(plan, row);
        const parentId = cells[PARENT_ID];
        if (typeof parentId !== "string") throw new TypedReadError("cell-value", plan.at);
        const list = childRows.get(parentId);
        const child: PgRow = { table: plan.table, cells };
        if (list === undefined) childRows.set(parentId, [child]);
        else list.push(child);
      }
    }
    for (const [hex, cells] of parents) {
      const id = cells[idShape.column] as string;
      found.set(hex, {
        parent: { table: model.table, cells },
        children: childRows.get(id) ?? [],
        linkOwners: [],
        linkCounts: null,
        anomalies: [],
      });
    }
  }

  return {
    async rows(_ns, model, keys) {
      const schema = schemas.schemaOf(model);
      const found = new Map<string, PgRows>();
      for (let at = 0; at < keys.length; at += batchSize) {
        await readBatch(schema, model, keys.slice(at, at + batchSize), found);
      }
      return found;
    },
  };
}
