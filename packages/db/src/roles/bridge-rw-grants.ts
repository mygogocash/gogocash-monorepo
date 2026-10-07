// bridge_rw table and column grants for roles.sql (#3026).
//
// Privilege shape follows apps/sync-bridge/test/support/bridge-rw-grants.sql
// (the #3020 least-privilege fixture). Column lists come from the sync-bridge
// state schema and the D1 draft CREATE TABLE statements, so codec cells
// (_extra_bson, <c>_neg_zero, <c>__subtype) stay in the grant when the
// emitter adds them. _migrated_at and _row_hash stay off the list: they are
// the loader's and the compare's.
//
// Typed tables are the fixture's examples (every group Mongo-owned): the
// full catalog's column grants still flip with apps/sync-bridge/src/flip/grants.ts.
// Apply as the schema owner. Table GRANTs are existence-guarded so roles.sql
// still applies to an empty database (pg18-proof).

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { quoteIdent } from "../ddl/identifiers.ts";

const PACKAGE_ROOT = join(dirname(fileURLToPath(import.meta.url)), "../..");
const REPO_ROOT = join(PACKAGE_ROOT, "../..");

const FOREIGN_METADATA = new Set(["_migrated_at", "_row_hash"]);
const PARENT_KEY = "id";
const CHILD_PARENT = "parent_id";

/** Schemas the forward bridge needs beyond the eight D1 domain schemas. */
export const BRIDGE_SCHEMAS = ["raw", "sync"] as const;

/** Whole-object grants on the bridge's own tables, from the fixture. */
export const BRIDGE_TABLE_PRIVILEGES: Readonly<
  Record<string, readonly string[]>
> = {
  "raw.docs": ["SELECT", "INSERT", "UPDATE", "DELETE"],
  "sync.checkpoint": ["SELECT", "INSERT", "UPDATE"],
  "sync.checkpoint_history": ["SELECT", "INSERT"],
  "sync.delete_log": ["INSERT"],
  "sync.image_rebuilds": ["INSERT"],
  "sync.money_conversion_anomalies": ["SELECT", "INSERT", "UPDATE"],
  "sync.stream_counts": ["SELECT", "INSERT", "UPDATE"],
  "sync.unmapped_events": ["SELECT", "INSERT"],
};

export const BRIDGE_SEQUENCES = [
  "sync.checkpoint_history_seq_seq",
  "sync.unmapped_events_seq_seq",
] as const;

export const BRIDGE_WAL_FUNCTION = "pg_catalog.pg_current_wal_insert_lsn()";

export const TYPED_TABLES = [
  { relation: "identity.siwenonces", kind: "parent" },
  { relation: "money_core.usermycashbacks", kind: "parent" },
  { relation: "money_core.usermycashbacks__balance", kind: "child" },
] as const;

export type TypedTableKind = (typeof TYPED_TABLES)[number]["kind"];

const SCHEMA_FILES = [
  join(REPO_ROOT, "apps/sync-bridge/src/state/sync-schema.sql"),
  join(PACKAGE_ROOT, "ddl/draft/sync.sql"),
  join(PACKAGE_ROOT, "ddl/draft/identity.sql"),
  join(PACKAGE_ROOT, "ddl/draft/money_core.sql"),
] as const;

/** Quote when PostgreSQL would fold or reject a bare identifier. */
export function emitIdent(name: string): string {
  return /^[a-z_][a-z0-9_]*$/.test(name) && !name.startsWith("__")
    ? name
    : quoteIdent(name);
}

const compareText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

function firstIdent(item: string): string | null {
  const quoted = /^"((?:[^"]|"")*)"/.exec(item);
  if (quoted !== null) return quoted[1]!.replaceAll('""', '"');
  const bare = /^([A-Za-z_][A-Za-z0-9_$]*)/.exec(item);
  return bare?.[1] ?? null;
}

function splitColumns(body: string): string[] {
  const items: string[] = [];
  let current = "";
  let depth = 0;
  for (const ch of body) {
    if (ch === "(") depth += 1;
    if (ch === ")") depth -= 1;
    if (ch === "," && depth === 0) {
      items.push(current.trim());
      current = "";
    } else current += ch;
  }
  items.push(current.trim());
  const columns: string[] = [];
  for (const item of items) {
    if (item === "") continue;
    if (
      /^(PRIMARY\s+KEY|UNIQUE|CHECK|CONSTRAINT|FOREIGN\s+KEY|EXCLUDE)\b/i.test(
        item,
      )
    ) {
      continue;
    }
    const name = firstIdent(item);
    if (name === null) {
      throw new Error(
        `BRIDGE_RW_GRANTS column name missing: ${item.slice(0, 48)}`,
      );
    }
    columns.push(name);
  }
  return columns;
}

/**
 * Column names of `schema.table` from a CREATE TABLE body, in table order.
 * Accepts the sync-schema IF NOT EXISTS form and the quoted D1 draft form.
 */
export function parseTableColumns(
  sql: string,
  schema: string,
  table: string,
): string[] {
  const names = [
    `${schema}.${table}`,
    `${quoteIdent(schema)}.${quoteIdent(table)}`,
    `${schema}.${quoteIdent(table)}`,
  ];
  for (const name of names) {
    const header = new RegExp(
      String.raw`CREATE\s+TABLE(?:\s+IF\s+NOT\s+EXISTS)?\s+${name.replaceAll(
        /[.*+?^${}()|[\]\\]/g,
        "\\$&",
      )}\s*\(`,
      "i",
    );
    const match = header.exec(sql);
    if (match === null) continue;
    const start = match.index + match[0].length;
    let depth = 1;
    let end = start;
    while (end < sql.length && depth > 0) {
      const ch = sql[end]!;
      if (ch === "(") depth += 1;
      else if (ch === ")") depth -= 1;
      end += 1;
    }
    if (depth !== 0) {
      throw new Error(`BRIDGE_RW_GRANTS unterminated CREATE TABLE ${name}`);
    }
    return splitColumns(sql.slice(start, end - 1));
  }
  throw new Error(`BRIDGE_RW_GRANTS missing CREATE TABLE ${schema}.${table}`);
}

function readSchemaSql(): string {
  return SCHEMA_FILES.map((file) => readFileSync(file, "utf8")).join("\n\n");
}

/** Columns the bridge may SELECT/INSERT, in table order. */
export function bridgeWritableColumns(
  sql: string,
  schema: string,
  table: string,
): string[] {
  return parseTableColumns(sql, schema, table).filter(
    (column) => !FOREIGN_METADATA.has(column),
  );
}

function columnList(columns: readonly string[]): string {
  return columns.map(emitIdent).join(", ");
}

function grantOn(
  clauses: readonly string[],
  object: string,
  role = "bridge_rw",
): string {
  return `GRANT ${clauses.join(", ")} ON ${object} TO ${role}`;
}

function ifRegclass(regclass: string, statement: string): string {
  return `  IF to_regclass('${regclass}') IS NOT NULL THEN\n    ${statement};\n  END IF;`;
}

function ifRegprocedure(signature: string, statement: string): string {
  // A non-superuser provider role may see the function and still lack
  // GRANT OPTION on it (PlanetScale default postgres: UNVERIFIED). Swallow
  // insufficient_privilege so roles.sql still applies; roles:diff defers
  // a missing pg_catalog privilege instead of FAIL.
  return [
    `  IF to_regprocedure('${signature}') IS NOT NULL THEN`,
    "    BEGIN",
    `      ${statement};`,
    "    EXCEPTION",
    "      WHEN insufficient_privilege THEN",
    "        NULL;",
    "    END;",
    "  END IF;",
  ].join("\n");
}

function typedGrants(sql: string): string[] {
  const out: string[] = [];
  for (const { relation, kind } of TYPED_TABLES) {
    const [schema, table] = relation.split(".");
    const written = bridgeWritableColumns(sql, schema!, table!);
    if (kind === "parent") {
      const inserted = written;
      const selected = written;
      const updated = written.filter((column) => column !== PARENT_KEY);
      out.push(
        ifRegclass(
          relation,
          grantOn(
            [
              `SELECT (${columnList(selected)})`,
              `INSERT (${columnList(inserted)})`,
              `UPDATE (${columnList(updated)})`,
            ],
            relation,
          ),
        ),
      );
      out.push(ifRegclass(relation, grantOn(["DELETE"], relation)));
    } else {
      out.push(
        ifRegclass(
          relation,
          grantOn(
            [
              `SELECT (${emitIdent(CHILD_PARENT)})`,
              `INSERT (${columnList(written)})`,
            ],
            relation,
          ),
        ),
      );
      out.push(ifRegclass(relation, grantOn(["DELETE"], relation)));
    }
  }
  return out;
}

/**
 * The SQL block spliced into roles.sql between the BRIDGE_RW GRANTS markers.
 * Safe on an empty database: schemas are IF NOT EXISTS, table grants no-op
 * when the relation is missing.
 */
export function generateBridgeRwGrantSql(
  schemaSql: string = readSchemaSql(),
): string {
  const tableIfs = Object.entries(BRIDGE_TABLE_PRIVILEGES)
    .sort(([a], [b]) => compareText(a, b))
    .map(([relation, privileges]) =>
      ifRegclass(relation, grantOn(privileges, relation)),
    );
  const sequenceIfs = BRIDGE_SEQUENCES.map((name) =>
    ifRegclass(name, `GRANT USAGE ON SEQUENCE ${name} TO bridge_rw`),
  );
  const functionIf = ifRegprocedure(
    BRIDGE_WAL_FUNCTION,
    `GRANT EXECUTE ON FUNCTION ${BRIDGE_WAL_FUNCTION} TO bridge_rw`,
  );
  const lines = [
    "CREATE SCHEMA IF NOT EXISTS raw;",
    "CREATE SCHEMA IF NOT EXISTS sync;",
    "",
    "GRANT USAGE ON SCHEMA raw, sync TO bridge_rw;",
    "",
    "DO $$",
    "BEGIN",
    ...tableIfs,
    ...sequenceIfs,
    functionIf,
    ...typedGrants(schemaSql),
    "END",
    "$$;",
  ];
  return lines.join("\n");
}

const BEGIN_MARKER = "-- BEGIN BRIDGE_RW GRANTS";
const END_MARKER = "-- END BRIDGE_RW GRANTS";

/** The generated block currently embedded in `rolesSql`, or null. */
export function extractBridgeRwGrantSql(rolesSql: string): string | null {
  const begin = rolesSql.indexOf(BEGIN_MARKER);
  const end = rolesSql.indexOf(END_MARKER);
  if (begin < 0 || end < begin) return null;
  return rolesSql.slice(begin + BEGIN_MARKER.length, end).trim();
}
