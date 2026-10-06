// Lints over the applied D1 draft (#3026, plan §4). Two inputs:
//
// - The SQL text. Postgres truncates an identifier over 63 bytes silently,
//   so the catalog shows only the truncated name and two long names can
//   collapse into one; the text is the only place the full name exists.
//   Generated SQL must also never cast through float8 on its way to numeric.
// - The catalog after the draft is applied: names that differ only in case,
//   the metadata and TTL columns every contract table carries, the row
//   fidelity columns of every child table, and the column type of every
//   money path.
//
// Every problem is one line starting with a bracketed code. Problems name
// schemas, tables, columns and contract paths, never a value.

import type { Contract } from "../contract.ts";
import {
  resolveDomain,
  splitGroupNames,
  tableSplit,
  type Domains,
} from "../ddl/domains.ts";
import { emitContract } from "../ddl/emit.ts";
import { MAX_IDENTIFIER_BYTES, pgName } from "../ddl/identifiers.ts";
import type { CatalogColumn, CatalogName } from "./pg-catalog.ts";

export interface SqlFile {
  readonly name: string;
  readonly sql: string;
}

export interface CatalogSnapshot {
  readonly columns: readonly CatalogColumn[];
  readonly names: readonly CatalogName[];
}

export interface CatalogLintOptions {
  /** The contracts the draft was generated from: they decide the tables checked. */
  readonly contracts: readonly Contract[];
  readonly domains: Domains;
}

const compareText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

// ---------------------------------------------------------------------------
// SQL text
// ---------------------------------------------------------------------------

interface Scanned {
  /** The SQL with comments, string literals and quoted identifiers blanked; newlines kept. */
  readonly code: string;
  readonly quoted: { readonly name: string; readonly offset: number }[];
}

const blank = (text: string) => text.replace(/[^\n]/g, " ");

/**
 * Splits SQL into code and quoted identifiers. Dollar-quoted bodies are
 * scanned as code, because a function body's casts and identifiers count as
 * much as the DDL's; E'' strings with backslash escapes are not expected in
 * generated SQL.
 */
function scan(sql: string): Scanned {
  const parts: string[] = [];
  const quoted: Scanned["quoted"] = [];
  const special = /--|\/\*|['"]/g;
  let at = 0;
  for (;;) {
    special.lastIndex = at;
    const match = special.exec(sql);
    if (match === null) {
      parts.push(sql.slice(at));
      break;
    }
    parts.push(sql.slice(at, match.index));
    const start = match.index;
    let stop: number;
    if (match[0] === "--") {
      const end = sql.indexOf("\n", start);
      stop = end === -1 ? sql.length : end;
    } else if (match[0] === "/*") {
      const end = sql.indexOf("*/", start + 2);
      stop = end === -1 ? sql.length : end + 2;
    } else {
      // A doubled quote inside a literal or identifier is one quote.
      const quote = match[0];
      stop = start + 1;
      for (;;) {
        const next = sql.indexOf(quote, stop);
        if (next === -1) {
          stop = sql.length;
          break;
        }
        stop = next + 1;
        if (sql[stop] !== quote) break;
        stop += 1;
      }
      if (quote === '"') {
        quoted.push({
          name: sql.slice(start + 1, stop - 1).replaceAll('""', '"'),
          offset: start,
        });
      }
    }
    parts.push(blank(sql.slice(start, stop)));
    at = stop;
  }
  return { code: parts.join(""), quoted };
}

const lineAt = (text: string, offset: number) =>
  text.slice(0, offset).split("\n").length;

const UNQUOTED = /[A-Za-z_\u0080-￿][A-Za-z0-9_$\u0080-￿]*/g;
const FLOAT_TO_NUMERIC =
  /(?:\bfloat8|\bdouble\s+precision)\s*\)?\s*::\s*numeric\b/gi;

/**
 * Identifiers over 63 bytes (quoted or not) and casts through float8 to
 * numeric, outside comments and string literals.
 */
export function lintSqlText(files: readonly SqlFile[]): string[] {
  const problems: string[] = [];
  for (const file of files) {
    const { code, quoted } = scan(file.sql);
    const tooLong = (name: string, shown: string, offset: number) => {
      const bytes = Buffer.byteLength(name, "utf8");
      if (bytes > MAX_IDENTIFIER_BYTES) {
        problems.push(
          `[identifier-too-long] ${file.name}:${lineAt(file.sql, offset)}: ${shown} is ${bytes} bytes; Postgres truncates identifiers to ${MAX_IDENTIFIER_BYTES} bytes silently`,
        );
      }
    };
    for (const { name, offset } of quoted) tooLong(name, `"${name}"`, offset);
    for (const match of code.matchAll(UNQUOTED)) {
      tooLong(match[0], match[0], match.index);
    }
    for (const match of code.matchAll(FLOAT_TO_NUMERIC)) {
      problems.push(
        `[float-cast] ${file.name}:${lineAt(file.sql, match.index)}: a cast through float8 to numeric keeps binary float error; cast the original text`,
      );
    }
  }
  return problems;
}

// ---------------------------------------------------------------------------
// Catalog
// ---------------------------------------------------------------------------

/** The columns every contract table carries (emit.ts METADATA), as format_type prints them. */
const METADATA: readonly (readonly [string, string])[] = [
  ["_null_present", "text[]"],
  ["_extra_ejson", "json"],
  ["_extra_bson", "bytea"],
  ["_extra", "jsonb"],
  ["_src_ts", "bigint"],
  ["_image_source", "text"],
  ["_migrated_at", "timestamp(3) with time zone"],
  ["_row_hash", "bytea"],
];
/** The row columns every child table carries beside its leaves (emit.ts childTableBody). */
const CHILD_METADATA: readonly (readonly [string, string])[] = [
  ["_null_present", "text[]"],
  ["_extra_ejson", "json"],
  ["_extra_bson", "bytea"],
];
const TTL_COLUMN = "_ttl_expires_at";
const TTL_TYPE = "timestamp(3) with time zone";
const MONEY_TYPE = /^(?:numeric(?:\(\d+,\d+\))?|bigint)$/;

/** Groups names by their case fold; a group with two spellings is a collision. */
function caseCollisions(snapshot: CatalogSnapshot): string[] {
  const groups = new Map<string, { label: string; names: Set<string> }>();
  const add = (label: string, name: string) => {
    const key = `${label}\u0000${name.toLowerCase()}`;
    const group = groups.get(key) ?? { label, names: new Set<string>() };
    group.names.add(name);
    groups.set(key, group);
  };
  for (const column of snapshot.columns) {
    add(`${column.schema}.${column.table} columns`, column.column);
  }
  for (const name of snapshot.names) {
    if (name.kind === "relation") add(`${name.schema} relations`, name.name);
    if (name.kind === "function") add(`${name.schema} functions`, name.name);
    if (name.kind === "trigger") {
      add(`${name.schema}.${name.table ?? ""} triggers`, name.name);
    }
  }
  return [...groups.values()]
    .filter((group) => group.names.size > 1)
    .map(
      (group) =>
        `[case-collision] ${group.label} ${[...group.names].sort(compareText).join(", ")} differ only in case`,
    );
}

/** Contract paths the emitter defers under a money code, by reason. */
function moneyDeferred(lines: readonly string[]): {
  mixed: Set<string>;
  subdocument: Set<string>;
} {
  const mixed = new Set<string>();
  const subdocument = new Set<string>();
  for (const line of lines) {
    const match = /^\[(money-mixed|money-subdocument)\] money (.+?): /.exec(
      line,
    );
    if (match === null) continue;
    (match[1] === "money-mixed" ? mixed : subdocument).add(match[2]!);
  }
  return { mixed, subdocument };
}

/**
 * Metadata, TTL and money columns of every table derived from a contract,
 * plus case collisions across the whole catalog. A Mongo field named like a
 * metadata column gets a suffixed column from the emitter; if one ever took
 * the name itself, either the metadata column's type check or the case
 * collision check fails.
 */
export function lintCatalog(
  snapshot: CatalogSnapshot,
  options: CatalogLintOptions,
): string[] {
  const problems = caseCollisions(snapshot);
  const columns = new Map<string, CatalogColumn>();
  const tables = new Set<string>();
  for (const column of snapshot.columns) {
    columns.set(`${column.schema}.${column.table}.${column.column}`, column);
    tables.add(`${column.schema}.${column.table}`);
  }

  for (const contract of options.contracts) {
    if (contract.collection_disposition === "exclude-ephemeral") continue;
    const schema = resolveDomain(contract, options.domains);
    const table = pgName(contract.namespace.collection);
    const at = `${schema}.${table}`;
    if (!tables.has(at)) {
      problems.push(`[missing-table] ${at} is not in the catalog`);
      continue;
    }
    const column = (name: string, inTable = table) =>
      columns.get(`${schema}.${inTable}.${name}`);
    const emitted = emitContract(contract, { schema });
    const metadata = (
      inTable: string,
      expected: readonly (readonly [string, string])[],
    ) => {
      for (const [name, type] of expected) {
        const found = column(name, inTable);
        const where = `${schema}.${inTable}.${name}`;
        if (found === undefined) {
          problems.push(`[metadata-column] ${where} is missing`);
        } else if (found.type !== type) {
          problems.push(
            `[metadata-column] ${where} is ${found.type}; it must be ${type}`,
          );
        }
      }
    };

    metadata(table, METADATA);
    const split = tableSplit(contract, schema, options.domains);
    if (split !== null) {
      for (const group of splitGroupNames(split)) {
        metadata(table, [
          [`_null_present_${group}`, "text[]"],
          [`_src_ts_${group}`, "bigint"],
          [`_row_hash_${group}`, "bytea"],
        ]);
      }
    }
    // The codec writes a child row's undeclared keys and its _extra_bson
    // envelope there too.
    const children = new Set(emitted.layout.map((entry) => entry.table));
    children.delete(table);
    for (const child of children) {
      if (tables.has(`${schema}.${child}`)) metadata(child, CHILD_METADATA);
      else
        problems.push(
          `[missing-table] ${schema}.${child} is not in the catalog`,
        );
    }

    const ttl = contract.indexes.some(
      (index) => index.expireAfterSeconds !== undefined,
    );
    const ttlColumn = column(TTL_COLUMN);
    if (ttl && ttlColumn === undefined) {
      problems.push(
        `[ttl-column] ${at}.${TTL_COLUMN} is missing for the TTL index`,
      );
    } else if (ttl && ttlColumn!.type !== TTL_TYPE) {
      problems.push(
        `[ttl-column] ${at}.${TTL_COLUMN} is ${ttlColumn!.type}; it must be timestamptz(3)`,
      );
    } else if (!ttl && ttlColumn !== undefined) {
      problems.push(
        `[ttl-column] ${at}.${TTL_COLUMN} exists, but the contract has no TTL index`,
      );
    }
    const fields = new Set(
      contract.paths
        .filter((path) => path.segments.length === 1)
        .map((path) => path.segments[0]!),
    );
    if (column("expires_at") !== undefined && !fields.has("expires_at")) {
      problems.push(
        `[ttl-column] ${at}.expires_at is not a contract field; the TTL column is ${TTL_COLUMN}`,
      );
    }

    const deferred = moneyDeferred(emitted.deferred);
    for (const path of contract.paths) {
      if (path.money === null) continue;
      const dotted = path.segments.join(".");
      // A Mixed money value the emitter still defers (top-level, or below a
      // subdocument) keeps fidelity only; a Mixed leaf in a child table has a
      // derived numeric (#3026) and is checked below.
      if (deferred.mixed.has(dotted)) continue;
      const [field, second, leaf] = path.segments as [
        string,
        string | undefined,
        string | undefined,
      ];
      const child = pgName(`${table}__${field}`);
      const location =
        path.segments.length === 1
          ? { table, column: pgName(field) }
          : path.segments.length === 2 && second === "*"
            ? { table: child, column: "value" }
            : path.segments.length === 3 && second === "*"
              ? { table: child, column: pgName(leaf!) }
              : path.segments.length === 2
                ? { table, column: pgName(`${field}__${second!}`) }
                : null;
      const found =
        location === null ? undefined : column(location.column, location.table);
      if (found === undefined) {
        // A money leaf deeper in a subdocument array has no column yet.
        if (deferred.subdocument.has(dotted)) continue;
        problems.push(
          location === null
            ? `[money-column] ${at} (money ${dotted}) has no column mapping`
            : `[money-column] ${schema}.${location.table}.${location.column} (money ${dotted}) is missing`,
        );
        continue;
      }
      if (!MONEY_TYPE.test(found.type)) {
        problems.push(
          `[money-column] ${schema}.${location!.table}.${location!.column} (money ${dotted}) is ${found.type}; money must be numeric or bigint`,
        );
      }
      // A money string keeps its original text beside the numeric column.
      const text = column(pgName(`${field}_text`));
      if (
        path.segments.length === 1 &&
        [
          ...path.declared_types,
          ...Object.keys(path.observed_types ?? {}),
        ].includes("string") &&
        (text === undefined || text.type !== "text")
      ) {
        problems.push(
          `[money-column] ${at}.${pgName(`${field}_text`)} (money ${dotted}) must hold the original string as text`,
        );
      }
    }
  }
  return problems.sort(compareText);
}
