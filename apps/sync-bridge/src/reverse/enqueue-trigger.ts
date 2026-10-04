// The reverse mirror's capture triggers (#3016 V1; plan section 8.1 and
// ADR-0002): per mirrored table, an AFTER INSERT OR UPDATE OR DELETE row
// trigger that enqueues (ns, doc_id, field_group, xid) into
// sync.mirror_outbox when a Postgres-owned group really changed, whoever
// wrote it. This replaces the approved program's session_user = 'bridge_rw'
// loop suppression: a forward-applied write that repeats a group's stored
// bytes is no change and enqueues nothing, so it cannot echo, and a write
// that does change a PG-owned group is captured even when the bridge made it.
//
// - Ownership is read at run time from sync.ownership, so the triggers are
//   always installed and a flip is one ownership UPDATE, with no DDL.
// - The diff is byte-exact: a group's columns are compared by their stored
//   image (the record image operator, *<>), never by = or IS DISTINCT FROM,
//   which call numeric 1.0 and 1.00, float8 0 and -0, and jsonb 1 and 1.0
//   equal. A group's presence is its fields' membership in _null_present.
//   The bridge's bookkeeping columns (MIRROR_METADATA_COLUMNS) are never part
//   of a diff.
// - INSERT enqueues each PG-owned group that holds a value (a non-NULL
//   column, or a field listed in _null_present). DELETE enqueues every
//   PG-owned group. A child-table row enqueues its parent's group, for the
//   old parent and the new one.
// - A column added after the install (DDL without a re-run) belongs to no
//   group, so an UPDATE that changes it, or an INSERT that gives it a value,
//   enqueues every PG-owned group: over-capture, never a silent miss. A child
//   row's diff covers every column but its install-time metadata. A dropped
//   or renamed column the function names fails an INSERT or UPDATE (42703)
//   while the namespace has a PG-owned group. Re-running the install
//   re-checks the spec.
// - The functions are SECURITY DEFINER with search_path pinned to
//   pg_catalog, pg_temp, so writers need no privilege on sync.* (plan §4.2),
//   and a writer's own search_path cannot redirect them. They run no dynamic
//   SQL: every identifier and literal is fixed when the SQL is generated.
// - The triggers are ENABLE ALWAYS, so session_replication_role = replica
//   does not skip them, and a TRUNCATE is refused while the namespace has a
//   PG-owned group (./schema.ts), since TRUNCATE fires no row trigger.
//
// The spec is checked before any SQL is written, and a bad one throws a
// MirrorSpecError: every column of the parent table must belong to exactly
// one group unless it is metadata, so no column is outside capture at
// install time. Errors name the rule and identifiers only, never a value.

import { createHash } from "node:crypto";

import { pgName, quoteIdent } from "../../../../packages/db/src/index.ts";
import type { SqlClient, SqlQueryable } from "../sql/client.ts";
import { REVERSE_SCHEMA_STATEMENTS } from "./schema.ts";

/** One field group of the parent table: the unit ownership flips (plan §8.1). */
export interface FieldGroupSpec {
  /** Lower-case snake case, at most 63 characters; stored in sync.ownership. */
  readonly name: string;
  /** The parent-table columns of the group's fields: value, <f>_state, <f>_text and fidelity columns. */
  readonly columns: readonly string[];
  /** The names _null_present lists for the group's fields (ColumnLayout.presenceName). */
  readonly presenceNames?: readonly string[];
}

/** A child table (an array kept in rows): it belongs, whole, to one group of its parent. */
export interface ChildTableSpec {
  readonly table: string;
  readonly group: string;
  /** The column holding the parent's key (default parent_id). */
  readonly parentColumn?: string;
}

/** One mirrored namespace: its parent table, its groups and its child tables. */
export interface MirrorSpec {
  /** The Mongo namespace, `db.collection`, as sync.ownership and the outbox store it. */
  readonly ns: string;
  /** The Postgres schema of the parent table and its child tables. */
  readonly schema: string;
  readonly table: string;
  /** The parent column holding the document's key (default id). */
  readonly idColumn?: string;
  readonly groups: readonly FieldGroupSpec[];
  readonly children?: readonly ChildTableSpec[];
}

/** Every column of each table the spec names, by table name. */
export type TableColumns = ReadonlyMap<string, readonly string[]>;

export type MirrorSpecErrorCode =
  | "ns-shape"
  | "groups-missing"
  | "group-name"
  | "group-duplicate"
  | "group-empty"
  | "table-missing"
  | "id-column"
  | "column-reserved"
  | "column-unknown"
  | "column-in-two-groups"
  | "column-unassigned"
  | "presence-name"
  | "presence-in-two-groups"
  | "presence-without-column"
  | "child-table"
  | "child-group-unknown"
  | "child-parent-column";

/** A spec the generator refuses. The message is the code and identifiers only. */
export class MirrorSpecError extends Error {
  // A plain field, not a parameter property, so Node's type stripping can run
  // this file directly.
  readonly code: MirrorSpecErrorCode;

  constructor(code: MirrorSpecErrorCode, detail: string) {
    super(`${code} ${detail}`);
    this.name = "MirrorSpecError";
    this.code = code;
  }
}

/**
 * Columns that are never part of a diff: the bridge's bookkeeping (_src_ts,
 * _image_source, _migrated_at, _row_hash) and the TTL expiry derived from a
 * date field (_ttl_expires_at). The D1 emitter's other metadata columns
 * (_extra_ejson, _extra) carry source data and belong to a group.
 */
export const MIRROR_METADATA_COLUMNS: readonly string[] = [
  "_src_ts",
  "_image_source",
  "_migrated_at",
  "_row_hash",
  "_ttl_expires_at",
];

const NULL_PRESENT = "_null_present";
const DEFAULT_ID = "id";
const DEFAULT_PARENT = "parent_id";
const ENQUEUE_TRIGGER = "mirror_enqueue";
const TRUNCATE_TRIGGER = "mirror_truncate_guard";

/** A group name is stored and compared as data; the shape keeps it boring. */
const GROUP_NAME = /^[a-z][a-z0-9_]{0,62}$/;
/**
 * A field name as _null_present lists it. It becomes a SQL literal, so a
 * quote, a backslash or a control character is refused rather than escaped.
 */
const PRESENCE_NAME = /^[^\u0000-\u001f\u007f'\\]+$/;
/** `db.collection`, from the characters GoGoCash namespaces use. */
const NS_SHAPE = /^[A-Za-z0-9_-]+\.[A-Za-z0-9_.-]+$/;

const PINNED = "SECURITY DEFINER SET search_path = pg_catalog, pg_temp";

const literal = (text: string) => `'${text.replaceAll("'", "''")}'`;
const textArray = (items: readonly string[]) =>
  items.length === 0 ? "ARRAY[]::text[]" : `ARRAY[${items.map(literal).join(", ")}]::text[]`;
const relation = (schema: string, table: string) => `${quoteIdent(schema)}.${quoteIdent(table)}`;

/** A dollar-quote tag that cannot occur in the body it wraps. */
function dollarQuote(body: string): string {
  let tag = "$fn$";
  while (body.includes(tag)) tag = `${tag.slice(0, -1)}_$`;
  return `${tag}\n${body}\n${tag}`;
}

interface CheckedGroup {
  readonly name: string;
  readonly columns: readonly string[];
  readonly presenceNames: readonly string[];
}

interface CheckedChild {
  readonly table: string;
  readonly group: string;
  readonly parentColumn: string;
  /** The metadata columns the child table had at install time: the only ones its diff ignores. */
  readonly metadata: readonly string[];
}

interface CheckedSpec {
  readonly ns: string;
  readonly schema: string;
  readonly table: string;
  readonly idColumn: string;
  /** Every column of the parent table at install time, metadata included. */
  readonly parentColumns: readonly string[];
  readonly groups: readonly CheckedGroup[];
  readonly hasNullPresent: boolean;
  readonly children: readonly CheckedChild[];
}

function columnsOf(columns: TableColumns, table: string): readonly string[] {
  const found = columns.get(table);
  if (found === undefined || found.length === 0) throw new MirrorSpecError("table-missing", table);
  return found;
}

/** Fails closed on anything that could leave a column outside capture or make the SQL ambiguous. */
function check(spec: MirrorSpec, columns: TableColumns): CheckedSpec {
  if (typeof spec.ns !== "string" || !NS_SHAPE.test(spec.ns)) {
    throw new MirrorSpecError("ns-shape", "namespace");
  }
  if (typeof spec.schema !== "string" || spec.schema === "") {
    throw new MirrorSpecError("table-missing", "schema");
  }
  if (spec.groups.length === 0) throw new MirrorSpecError("groups-missing", spec.table);

  const names = new Set<string>();
  for (const group of spec.groups) {
    if (typeof group.name !== "string" || !GROUP_NAME.test(group.name)) {
      throw new MirrorSpecError("group-name", spec.table);
    }
    if (names.has(group.name)) throw new MirrorSpecError("group-duplicate", group.name);
    names.add(group.name);
    if (group.columns.length === 0) throw new MirrorSpecError("group-empty", group.name);
  }

  const parent = columnsOf(columns, spec.table);
  const present = new Set(parent);
  const reserved = new Set([...MIRROR_METADATA_COLUMNS, NULL_PRESENT]);
  const owner = new Map<string, string>();
  for (const group of spec.groups) {
    for (const column of group.columns) {
      if (reserved.has(column)) throw new MirrorSpecError("column-reserved", `${spec.table}.${column}`);
      if (!present.has(column)) throw new MirrorSpecError("column-unknown", `${spec.table}.${column}`);
      if (owner.has(column)) throw new MirrorSpecError("column-in-two-groups", `${spec.table}.${column}`);
      owner.set(column, group.name);
    }
  }
  for (const column of parent) {
    if (!reserved.has(column) && !owner.has(column)) {
      throw new MirrorSpecError("column-unassigned", `${spec.table}.${column}`);
    }
  }
  const idColumn = spec.idColumn ?? DEFAULT_ID;
  if (!owner.has(idColumn)) throw new MirrorSpecError("id-column", `${spec.table}.${idColumn}`);

  const hasNullPresent = present.has(NULL_PRESENT);
  const claimed = new Set<string>();
  for (const group of spec.groups) {
    for (const name of group.presenceNames ?? []) {
      if (typeof name !== "string" || !PRESENCE_NAME.test(name)) {
        throw new MirrorSpecError("presence-name", group.name);
      }
      if (claimed.has(name)) throw new MirrorSpecError("presence-in-two-groups", group.name);
      claimed.add(name);
    }
  }
  if (claimed.size > 0 && !hasNullPresent) {
    throw new MirrorSpecError("presence-without-column", spec.table);
  }

  const seen = new Set<string>([spec.table]);
  const children = (spec.children ?? []).map((child): CheckedChild => {
    if (seen.has(child.table)) throw new MirrorSpecError("child-table", child.table);
    seen.add(child.table);
    const childColumns = columnsOf(columns, child.table);
    if (!names.has(child.group)) throw new MirrorSpecError("child-group-unknown", child.table);
    const parentColumn = child.parentColumn ?? DEFAULT_PARENT;
    if (!childColumns.includes(parentColumn)) {
      throw new MirrorSpecError("child-parent-column", `${child.table}.${parentColumn}`);
    }
    return {
      table: child.table,
      group: child.group,
      parentColumn,
      metadata: childColumns.filter((column) => MIRROR_METADATA_COLUMNS.includes(column)),
    };
  });

  return {
    ns: spec.ns,
    schema: spec.schema,
    table: spec.table,
    idColumn,
    parentColumns: [...parent],
    groups: spec.groups.map((group) => ({
      name: group.name,
      columns: [...group.columns],
      presenceNames: [...(group.presenceNames ?? [])],
    })),
    hasNullPresent,
    children,
  };
}

/** One outbox row; a second change in the same transaction is absorbed by the unique key. */
const enqueue = (ns: string, doc: string, group: string) =>
  `INSERT INTO sync.mirror_outbox (ns, doc_id, field_group, xid) VALUES (${literal(ns)}, ${doc}, ${literal(group)}, pg_catalog.pg_current_xact_id()) ON CONFLICT (xid, ns, doc_id, field_group) DO NOTHING;`;

/** One outbox row for every group of `groups` that v_owned (the PG-owned groups) holds. */
const enqueueOwned = (ns: string, doc: string, groups: readonly string[]) =>
  `INSERT INTO sync.mirror_outbox (ns, doc_id, field_group, xid) SELECT ${literal(ns)}, ${doc}, g.name, pg_catalog.pg_current_xact_id() FROM pg_catalog.unnest(v_owned) AS g(name) WHERE g.name = ANY (${textArray(groups)}) ON CONFLICT (xid, ns, doc_id, field_group) DO NOTHING;`;

/** The distinct names of `row`._null_present that `filter` keeps, sorted, as one array. */
const presenceSet = (row: "OLD" | "NEW", filter: string) =>
  `ARRAY(SELECT DISTINCT u.p FROM pg_catalog.unnest(${row}.${NULL_PRESENT}) AS u(p) WHERE ${filter} ORDER BY u.p)`;

/**
 * Postgres passes at most 100 arguments to a function (FUNC_MAX_ARGS), and
 * D1 tables reach 176 columns, so num_nonnulls takes them in chunks.
 */
const MAX_ARGS = 100;

/** True when NEW holds a non-NULL value in any of `columns`. */
function holdsValue(columns: readonly string[]): string {
  const chunks: string[] = [];
  for (let start = 0; start < columns.length; start += MAX_ARGS) {
    const args = columns.slice(start, start + MAX_ARGS).map((column) => `NEW.${quoteIdent(column)}`);
    chunks.push(`pg_catalog.num_nonnulls(${args.join(", ")}) > 0`);
  }
  return chunks.join(" OR ");
}

/** The masked-candidate diff: OLD with the group's columns taken from NEW, compared by image. */
const imageChanged = (columns: readonly string[]) => [
  "    v_cand := OLD;",
  ...columns.map((column) => `    v_cand.${quoteIdent(column)} := NEW.${quoteIdent(column)};`),
];

/**
 * v_rest: `base` with every install-time column taken from NEW. It differs
 * from NEW, by image, exactly when a column the install did not see (one
 * added since) differs from `base`. Such a change belongs to no group, so the
 * caller enqueues every PG-owned group: over-capture, never under-capture.
 */
const outsideChanged = (base: "OLD" | "NULL", columns: readonly string[], indent: string) => [
  `${indent}v_rest := ${base};`,
  ...columns.map((column) => `${indent}v_rest.${quoteIdent(column)} := NEW.${quoteIdent(column)};`),
];

function parentFunction(spec: CheckedSpec, name: string): string {
  const { ns } = spec;
  const id = quoteIdent(spec.idColumn);
  const oldDoc = `OLD.${id}::text`;
  const newDoc = `NEW.${id}::text`;
  const groupNames = spec.groups.map((group) => group.name);
  const allPresence = spec.groups.flatMap((group) => group.presenceNames);
  const unclaimed = `NOT (u.p = ANY (${textArray(allPresence)}))`;

  const onInsert = spec.groups.map((group) => {
    const values = holdsValue(group.columns);
    const listed =
      group.presenceNames.length > 0
        ? ` OR coalesce(NEW.${NULL_PRESENT} && ${textArray(group.presenceNames)}, false)`
        : "";
    return `    IF ${literal(group.name)} = ANY (v_owned) AND (${values}${listed}) THEN ${enqueue(ns, newDoc, group.name)} END IF;`;
  });

  const onUpdate = spec.groups.flatMap((group) => {
    const presence =
      group.presenceNames.length > 0
        ? ` OR ${presenceSet("OLD", `u.p = ANY (${textArray(group.presenceNames)})`)} IS DISTINCT FROM ${presenceSet("NEW", `u.p = ANY (${textArray(group.presenceNames)})`)}`
        : "";
    return [
      `  IF ${literal(group.name)} = ANY (v_owned) THEN`,
      ...imageChanged(group.columns),
      `    IF v_cand OPERATOR(pg_catalog.*<>) OLD${presence} THEN ${enqueue(ns, newDoc, group.name)} END IF;`,
      "  END IF;",
    ];
  });

  // A presence name no group claims cannot be attributed: every PG-owned
  // group is enqueued rather than none.
  const unclaimedOnInsert = spec.hasNullPresent
    ? [
        `    IF EXISTS (SELECT 1 FROM pg_catalog.unnest(NEW.${NULL_PRESENT}) AS u(p) WHERE ${unclaimed}) THEN ${enqueueOwned(ns, newDoc, groupNames)} END IF;`,
      ]
    : [];
  const unclaimedOnUpdate = spec.hasNullPresent
    ? [
        `  IF ${presenceSet("OLD", unclaimed)} IS DISTINCT FROM ${presenceSet("NEW", unclaimed)} THEN ${enqueueOwned(ns, newDoc, groupNames)} END IF;`,
      ]
    : [];

  const body = [
    "DECLARE",
    "  v_owned text[];",
    `  v_cand ${relation(spec.schema, spec.table)}%ROWTYPE;`,
    `  v_rest ${relation(spec.schema, spec.table)}%ROWTYPE;`,
    "BEGIN",
    `  SELECT coalesce(array_agg(o.field_group), ARRAY[]::text[]) INTO v_owned FROM sync.ownership o WHERE o.ns = ${literal(ns)} AND o.owner = 'pg';`,
    "  IF cardinality(v_owned) = 0 THEN RETURN NULL; END IF;",
    "  IF TG_OP = 'INSERT' THEN",
    ...onInsert,
    ...unclaimedOnInsert,
    // A value in a column added after the install belongs to no group.
    ...outsideChanged("NULL", spec.parentColumns, "    "),
    `    IF v_rest OPERATOR(pg_catalog.*<>) NEW THEN ${enqueueOwned(ns, newDoc, groupNames)} END IF;`,
    "    RETURN NULL;",
    "  END IF;",
    "  IF TG_OP = 'DELETE' THEN",
    `    ${enqueueOwned(ns, oldDoc, groupNames)}`,
    "    RETURN NULL;",
    "  END IF;",
    // A changed key is a different document: both keys, every PG-owned group.
    `  IF ${oldDoc} IS DISTINCT FROM ${newDoc} THEN`,
    `    ${enqueueOwned(ns, oldDoc, groupNames)}`,
    `    ${enqueueOwned(ns, newDoc, groupNames)}`,
    "    RETURN NULL;",
    "  END IF;",
    // A column added after the install: a change to it belongs to no group.
    ...outsideChanged("OLD", spec.parentColumns, "  "),
    `  IF v_rest OPERATOR(pg_catalog.*<>) NEW THEN`,
    `    ${enqueueOwned(ns, newDoc, groupNames)}`,
    "    RETURN NULL;",
    "  END IF;",
    ...onUpdate,
    ...unclaimedOnUpdate,
    "  RETURN NULL;",
    "END;",
  ].join("\n");
  return `CREATE OR REPLACE FUNCTION ${name}() RETURNS trigger LANGUAGE plpgsql ${PINNED} AS ${dollarQuote(body)}`;
}

function childFunction(spec: CheckedSpec, child: CheckedChild, name: string): string {
  const { ns } = spec;
  const parent = quoteIdent(child.parentColumn);
  const body = [
    "DECLARE",
    `  v_cand ${relation(spec.schema, child.table)}%ROWTYPE;`,
    "BEGIN",
    `  IF NOT EXISTS (SELECT 1 FROM sync.ownership o WHERE o.ns = ${literal(ns)} AND o.field_group = ${literal(child.group)} AND o.owner = 'pg') THEN RETURN NULL; END IF;`,
    // The row belongs whole to one group: NEW with the install-time metadata
    // taken from OLD, so a column added since is part of the diff.
    "  IF TG_OP = 'UPDATE' THEN",
    "    v_cand := NEW;",
    ...child.metadata.map((column) => `    v_cand.${quoteIdent(column)} := OLD.${quoteIdent(column)};`),
    "    IF NOT (v_cand OPERATOR(pg_catalog.*<>) OLD) THEN RETURN NULL; END IF;",
    "  END IF;",
    `  IF TG_OP IN ('UPDATE', 'DELETE') THEN ${enqueue(ns, `OLD.${parent}::text`, child.group)} END IF;`,
    `  IF TG_OP IN ('INSERT', 'UPDATE') THEN ${enqueue(ns, `NEW.${parent}::text`, child.group)} END IF;`,
    "  RETURN NULL;",
    "END;",
  ].join("\n");
  return `CREATE OR REPLACE FUNCTION ${name}() RETURNS trigger LANGUAGE plpgsql ${PINNED} AS ${dollarQuote(body)}`;
}

/**
 * The table's enqueue function in sync: readable, plus 8 hex of the exact
 * (schema, table) pair, so app/accounts__links and app__accounts/links can
 * never share a function that CREATE OR REPLACE would silently swap.
 */
function functionName(schema: string, table: string): string {
  const pair = createHash("sha256").update(JSON.stringify([schema, table])).digest("hex").slice(0, 8);
  return `sync.${quoteIdent(pgName(`mirror_enqueue__${schema}__${table}__${pair}`))}`;
}

/** The enqueue function, both triggers and their ALWAYS mode for one table. */
function tableStatements(spec: CheckedSpec, table: string, fn: (name: string) => string): string[] {
  const target = relation(spec.schema, table);
  const name = functionName(spec.schema, table);
  return [
    fn(name),
    `REVOKE ALL ON FUNCTION ${name}() FROM PUBLIC`,
    `CREATE OR REPLACE TRIGGER ${ENQUEUE_TRIGGER} AFTER INSERT OR UPDATE OR DELETE ON ${target} FOR EACH ROW EXECUTE FUNCTION ${name}()`,
    `ALTER TABLE ${target} ENABLE ALWAYS TRIGGER ${ENQUEUE_TRIGGER}`,
    `CREATE OR REPLACE TRIGGER ${TRUNCATE_TRIGGER} BEFORE TRUNCATE ON ${target} FOR EACH STATEMENT EXECUTE FUNCTION sync.mirror_truncate_guard(${literal(spec.ns)})`,
    `ALTER TABLE ${target} ENABLE ALWAYS TRIGGER ${TRUNCATE_TRIGGER}`,
  ];
}

/**
 * The capture SQL for one namespace, one statement per entry, to run after
 * ./schema.ts: the parent table's function and triggers, then each child
 * table's. Idempotent (CREATE OR REPLACE). `columns` must hold every column
 * of the parent and of each child table (readTableColumns).
 */
export function enqueueTriggerStatements(spec: MirrorSpec, columns: TableColumns): string[] {
  const checked = check(spec, columns);
  return [
    ...tableStatements(checked, checked.table, (name) => parentFunction(checked, name)),
    ...checked.children.flatMap((child) =>
      tableStatements(checked, child.table, (name) => childFunction(checked, child, name)),
    ),
  ];
}

/**
 * Every live column of each table, in table order, from pg_attribute rather
 * than information_schema, which hides columns the caller holds no privilege
 * on. A missing table is absent from the map.
 */
export async function readTableColumns(
  sql: SqlQueryable,
  schema: string,
  tables: readonly string[],
): Promise<Map<string, string[]>> {
  const columns = new Map<string, string[]>();
  for (const table of tables) {
    const { rows } = await sql.query<{ name: string }>(
      `SELECT a.attname::text AS name FROM pg_catalog.pg_attribute a
       WHERE a.attrelid = to_regclass(format('%I.%I', $1::text, $2::text))
         AND a.attnum > 0 AND NOT a.attisdropped
       ORDER BY a.attnum`,
      [schema, table],
    );
    if (rows.length > 0) columns.set(table, rows.map((row) => row.name));
  }
  return columns;
}

/**
 * Installs (or replaces) one namespace's capture in one transaction: the
 * capture tables, then the spec checked against the tables as they stand.
 * Any DDL on a mirrored table must run this again.
 */
export async function installEnqueueTriggers(sql: SqlClient, spec: MirrorSpec): Promise<void> {
  await sql.transaction(async (tx) => {
    for (const statement of REVERSE_SCHEMA_STATEMENTS) await tx.query(statement);
    const tables = [spec.table, ...(spec.children ?? []).map((child) => child.table)];
    const columns = await readTableColumns(tx, spec.schema, tables);
    for (const statement of enqueueTriggerStatements(spec, columns)) await tx.query(statement);
  });
}
