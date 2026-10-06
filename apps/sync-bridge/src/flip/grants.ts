// The reverse path's table and column grants, per field-group ownership
// (#3016 V6d; plan section 8.1, rollback step 5, and ADR-0002). Plan 8.1:
// "Forward writes only Mongo-owned groups and reverse only PG-owned groups,
// both enforced by column grants."
//
// For the three roles of packages/db/roles/roles.sql that the reverse path
// uses, generated from the MirrorSpecs and the ownership rows:
//
// - bridge_rw, the forward bridge, on each mirrored table: SELECT on every
//   column but _migrated_at and _row_hash, whoever owns the groups. Forward
//   ownership (#3016 F1) reads the table's shape from information_schema,
//   which hides the columns a role holds no privilege on, compares the stored
//   PG-owned columns and child rows for echo matching and stray detection,
//   and checks that a row exists before a split delete. INSERT on the key,
//   the Mongo-owned groups' columns and the metadata it writes; UPDATE on the
//   same minus the key, which no one updates (an UPDATE of the key is a
//   different document, ADR-0002); DELETE only while no group of the
//   namespace is PG-owned, since a delete removes every group. A child
//   table, whose rows the binder replaces, gets SELECT on its parent column,
//   INSERT and DELETE while its group is Mongo-owned, and SELECT on its
//   columns once it is PG-owned. Where bridge_rw may write nothing on a table
//   (every group PG-owned, or a PG-owned child table) it gets REFERENCES on
//   the key column: information_schema's table_constraints leaves out a table
//   whose reader holds only SELECT on it, and the binder reads the primary
//   key there. REFERENCES reads and writes nothing; it lets its holder add a
//   foreign key to the table from a table the holder owns, and bridge_rw
//   owns no table, holds CREATE on no schema (roles.sql, and the #3020
//   fixture below), and a temporary table cannot reference a permanent one.
//   With every group Mongo-owned this is the shape of the
//   #3020 least-privilege fixture (test/support/bridge-rw-grants.sql, #3233),
//   which proves the forward run on it: _migrated_at and _row_hash belong to
//   the loader and the compare, not the bridge. _null_present holds every
//   group's presence names, so no column grant can split it: while any group
//   is Mongo-owned bridge_rw may write it, and keeping the PG-owned names is
//   the forward binder's job.
// - bridge_reverse, the consumer, on each mirrored table: SELECT on every
//   column, and nothing else, so it cannot write an app table.
// - mirror_fn_owner, the owner of the SECURITY DEFINER enqueue functions:
//   nothing on any app table. It needs USAGE on their schema, for the
//   %ROWTYPE they declare, which domain_usage gives it.
// - On sync.*: USAGE on the schema for all three. The consumer's documented
//   set (ADR-0002, consumer role grants): ownership SELECT, mirror_outbox
//   SELECT and DELETE, mirror_consumer SELECT and UPDATE, plus INSERT on V4's
//   mirror_writes. The function owner: mirror_outbox INSERT, ownership
//   SELECT, and SELECT on the outbox's (ns, doc_id, field_group, xid), since
//   PostgreSQL checks SELECT on the arbiter columns of the functions'
//   ON CONFLICT (xid, ns, doc_id, field_group) DO NOTHING; without it every
//   captured write fails 42501. Those four columns are value-free. bridge_rw:
//   ownership SELECT (forward apply reads it in each group's snapshot),
//   mirror_writes SELECT and UPDATE (echoed_at) for echo matching,
//   stray_writes INSERT, and EXECUTE on sync.stray_writes_take_unpaged(integer)
//   and sync.stray_writes_purge() so the forward run can page and purge.
//
// Set semantics: each touched table first loses every privilege the three
// roles hold on it (REVOKE ALL on a table also revokes its column
// privileges), then gets exactly the generated set, so applying twice
// changes nothing, a flip removes bridge_rw's writes on the flipped groups,
// and a rollback to Mongo ownership restores them. The two stray functions
// get the same treatment (REVOKE ALL ON FUNCTION from the three roles, then
// GRANT EXECUTE to bridge_rw only). REVOKE removes only grants made by the
// applying role, or by the owner when a superuser applies; apply as the
// tables' owner. Nothing here grants a privilege to PUBLIC, an app role or a
// group: a table privilege granted to domain_usage would reach every
// manifest role, the function owner included. So applyFlipGrants then reads
// the roles' effective privileges, inherited and PUBLIC ones included, and
// fails the transaction (grant-not-effective) if any is more than the
// ownership allows.
//
// When it runs: at the install, with every group Mongo-owned, before the
// enqueue functions and the TRUNCATE guard are handed to the function owner
// (ALTER FUNCTION ... OWNER TO), since from that moment every write to a
// mirrored table runs them as the owner, and they read sync.ownership first;
// then at each flip and at rollback step 5, in the transaction that writes
// the ownership rows. The whole set needs V4's and V5's tables, so until they
// exist the install runs functionOwnerGrantStatements, the owner's part
// alone, which names neither.
//
// Columns are the tables' columns as `columns` gives them (readTableColumns),
// checked by the capture's own spec check first, so the grants cover exactly
// the columns the triggers diff. A column added later is outside every grant
// until the install and this run again, so a forward or reverse read or
// write that names it fails 42501: a halt, never a silent write.
//
// Domain-table grants for the Workers wait for D1 final (#3026). The forward
// state's own tables (sync.checkpoint and the rest, raw.docs) are not here.
// The hand-off itself is the install's step, not this file's: a
// non-superuser can do it only if it may SET ROLE to the owner and the owner
// has CREATE on sync.

import { quoteIdent } from "../../../../packages/db/src/index.ts";
import type { SqlQueryable } from "../sql/client.ts";
import {
  enqueueTriggerStatements,
  readTableColumns,
  type MirrorSpec,
  type TableColumns,
} from "../reverse/enqueue-trigger.ts";

/** The three roles the grants name; roles.sql creates them. */
export interface GrantRoles {
  /** The forward bridge. */
  readonly forward: string;
  /** The reverse-mirror consumer. */
  readonly reverse: string;
  /** The NOLOGIN owner of the enqueue functions. */
  readonly functionOwner: string;
}

/** The role names in packages/db/roles/roles.sql. */
export const MANIFEST_ROLES: GrantRoles = {
  forward: "bridge_rw",
  reverse: "bridge_reverse",
  functionOwner: "mirror_fn_owner",
};

/** One sync.ownership row; a group with no row is Mongo-owned. */
export interface OwnershipRow {
  readonly ns: string;
  readonly fieldGroup: string;
  readonly owner: "mongo" | "pg";
}

/** One mirrored namespace: its capture spec and every column of each table it names. */
export interface GrantNamespace {
  readonly spec: MirrorSpec;
  readonly columns: TableColumns;
}

export type GrantSpecErrorCode =
  | "role-name"
  | "roles-not-distinct"
  | "ns-duplicate"
  | "table-duplicate"
  | "ownership-owner"
  | "ownership-duplicate"
  | "ownership-unknown"
  | "grant-not-effective";

/** Input the generator refuses. The message is the code and identifiers only. */
export class GrantSpecError extends Error {
  // A plain field, not a parameter property, so Node's type stripping can run
  // this file directly.
  readonly code: GrantSpecErrorCode;

  constructor(code: GrantSpecErrorCode, detail: string) {
    super(`${code} ${detail}`);
    this.name = "GrantSpecError";
    this.code = code;
  }
}

/** The reverse path's sync tables, in statement order; V4 and V5 add the last two. */
const SYNC_TABLES = [
  "sync.ownership",
  "sync.mirror_outbox",
  "sync.mirror_consumer",
  "sync.mirror_writes",
  "sync.stray_writes",
] as const;

/**
 * The metadata the forward bridge writes: _src_ts and _image_source
 * (src/apply/bind.ts), _ttl_expires_at (a toPg cell) and _null_present. The
 * other MIRROR_METADATA_COLUMNS, _migrated_at and _row_hash, are the loader's
 * and the compare's.
 */
const FORWARD_METADATA = new Set(["_src_ts", "_image_source", "_ttl_expires_at", "_null_present"]);
/** The metadata no bridge role writes. */
const FOREIGN_METADATA = new Set(["_migrated_at", "_row_hash"]);
const DEFAULT_ID = "id";
const DEFAULT_PARENT = "parent_id";
/** A role name as roles.sql writes them; pg_ is reserved and PUBLIC is not a role. */
const ROLE_NAME = /^[a-z][a-z0-9_]{0,62}$/;

const relation = (schema: string, table: string) => `${quoteIdent(schema)}.${quoteIdent(table)}`;
const columnList = (columns: readonly string[]) => columns.map(quoteIdent).join(", ");

/** The three role names, checked and quoted. */
function checkRoles(roles: GrantRoles): GrantRoles {
  const names = [roles.forward, roles.reverse, roles.functionOwner];
  for (const name of names) {
    if (typeof name !== "string" || !ROLE_NAME.test(name) || name.startsWith("pg_") || name === "public") {
      throw new GrantSpecError("role-name", "role");
    }
  }
  if (new Set(names).size !== names.length) throw new GrantSpecError("roles-not-distinct", "roles");
  return {
    forward: quoteIdent(roles.forward),
    reverse: quoteIdent(roles.reverse),
    functionOwner: quoteIdent(roles.functionOwner),
  };
}

/** The PG-owned groups per namespace; refuses a row that names no spec group. */
function pgOwnedGroups(
  namespaces: readonly GrantNamespace[],
  ownership: readonly OwnershipRow[],
): Map<string, Set<string>> {
  const groups = new Map(namespaces.map(({ spec }) => [spec.ns, new Set(spec.groups.map((group) => group.name))]));
  const owned = new Map(namespaces.map(({ spec }) => [spec.ns, new Set<string>()]));
  const seen = new Set<string>();
  for (const row of ownership) {
    const key = `${row.ns}.${row.fieldGroup}`;
    if (row.owner !== "mongo" && row.owner !== "pg") throw new GrantSpecError("ownership-owner", key);
    if (seen.has(key)) throw new GrantSpecError("ownership-duplicate", key);
    seen.add(key);
    if (!groups.get(row.ns)?.has(row.fieldGroup)) throw new GrantSpecError("ownership-unknown", key);
    if (row.owner === "pg") owned.get(row.ns)!.add(row.fieldGroup);
  }
  return owned;
}

/** GRANT `privileges` (each `NAME` or `NAME (columns)`, empty ones left out) on `target` to `to`. */
function grant(privileges: readonly (readonly [string, readonly string[] | null])[], target: string, to: string): string[] {
  const clauses = privileges.flatMap(([name, columns]) => {
    if (columns === null) return [name];
    return columns.length === 0 ? [] : [`${name} (${columnList(columns)})`];
  });
  return clauses.length === 0 ? [] : [`GRANT ${clauses.join(", ")} ON ${target} TO ${to}`];
}

/** One namespace's tables: REVOKE ALL from the three roles, then the generated set. */
function namespaceStatements(
  { spec, columns }: GrantNamespace,
  pgOwned: ReadonlySet<string>,
  forward: string,
  reverse: string,
  all: string,
): string[] {
  const parentColumns = columns.get(spec.table)!;
  const idColumn = spec.idColumn ?? DEFAULT_ID;
  const mongoColumns = new Set(spec.groups.filter((group) => !pgOwned.has(group.name)).flatMap((group) => group.columns));
  // Table order, so the statements are deterministic.
  const readable = parentColumns.filter((column) => !FOREIGN_METADATA.has(column));
  const writable =
    mongoColumns.size === 0
      ? []
      : parentColumns.filter((column) => column === idColumn || mongoColumns.has(column) || FORWARD_METADATA.has(column));
  const parent = relation(spec.schema, spec.table);
  const statements = [
    `REVOKE ALL ON ${parent} FROM ${all}`,
    ...grant(
      [
        ["SELECT", readable],
        ["INSERT", writable],
        ["UPDATE", writable.filter((column) => column !== idColumn)],
        ...(pgOwned.size === 0 ? [["DELETE", null] as const] : []),
        ...(writable.length === 0 ? [["REFERENCES", [idColumn]] as const] : []),
      ],
      parent,
      forward,
    ),
    ...grant([["SELECT", parentColumns]], parent, reverse),
  ];
  for (const child of spec.children ?? []) {
    const childColumns = columns.get(child.table)!;
    const target = relation(spec.schema, child.table);
    const parentColumn = child.parentColumn ?? DEFAULT_PARENT;
    const childOwn = childColumns.filter((column) => !FOREIGN_METADATA.has(column));
    statements.push(
      `REVOKE ALL ON ${target} FROM ${all}`,
      ...grant(
        pgOwned.has(child.group)
          ? [
              ["SELECT", childOwn],
              ["REFERENCES", [parentColumn]],
            ]
          : [
              ["SELECT", [parentColumn]],
              ["INSERT", childOwn],
              ["DELETE", null],
            ],
        target,
        forward,
      ),
      ...grant([["SELECT", childColumns]], target, reverse),
    );
  }
  return statements;
}

/** The function owner's grant on the outbox: INSERT, and SELECT on the ON CONFLICT arbiter. */
const ownerOutboxGrant = (owner: string) =>
  `GRANT INSERT, SELECT (ns, doc_id, field_group, xid) ON sync.mirror_outbox TO ${owner}`;

/**
 * What the function owner needs from the moment it owns the enqueue
 * functions and the TRUNCATE guard, whoever owns the groups: every write to a
 * mirrored table runs them, and they read sync.ownership first. The install
 * runs these before its ALTER FUNCTION ... OWNER TO. They only add, so a
 * second run changes nothing, and they name none of V4's and V5's tables, so
 * the hand-off need not wait for them. flipGrantStatements grants the same.
 */
export function functionOwnerGrantStatements(roles: GrantRoles = MANIFEST_ROLES): string[] {
  const { functionOwner: owner } = checkRoles(roles);
  return [
    `GRANT USAGE ON SCHEMA sync TO ${owner}`,
    `GRANT SELECT ON sync.ownership TO ${owner}`,
    ownerOutboxGrant(owner),
  ];
}

/**
 * The grant SQL for the reverse path under `ownership`, one statement per
 * entry, to run in one transaction with the ownership rows it reflects (the
 * install, a flip, or rollback step 5). `namespaces` must hold every mirrored namespace,
 * each with every column of its tables (readTableColumns); an ownership row
 * that names a namespace or group no spec defines is refused. Needs the
 * sync tables of V1 to V5.
 */
export function flipGrantStatements(
  namespaces: readonly GrantNamespace[],
  ownership: readonly OwnershipRow[],
  roles: GrantRoles = MANIFEST_ROLES,
): string[] {
  const { forward, reverse, functionOwner: owner } = checkRoles(roles);
  const all = `${forward}, ${reverse}, ${owner}`;

  const nsSeen = new Set<string>();
  const tablesSeen = new Set<string>();
  for (const { spec, columns } of namespaces) {
    // The capture's own check: the grants cover exactly the columns it diffs.
    enqueueTriggerStatements(spec, columns);
    if (nsSeen.has(spec.ns)) throw new GrantSpecError("ns-duplicate", spec.ns);
    nsSeen.add(spec.ns);
    for (const table of [spec.table, ...(spec.children ?? []).map((child) => child.table)]) {
      const key = `${spec.schema}.${table}`;
      if (tablesSeen.has(key)) throw new GrantSpecError("table-duplicate", key);
      tablesSeen.add(key);
    }
  }
  const pgOwned = pgOwnedGroups(namespaces, ownership);

  return [
    `GRANT USAGE ON SCHEMA sync TO ${all}`,
    `REVOKE ALL ON ${SYNC_TABLES.join(", ")} FROM ${all}`,
    `GRANT SELECT ON sync.ownership TO ${all}`,
    ownerOutboxGrant(owner),
    `GRANT SELECT, DELETE ON sync.mirror_outbox TO ${reverse}`,
    `GRANT SELECT, UPDATE ON sync.mirror_consumer TO ${reverse}`,
    `GRANT INSERT ON sync.mirror_writes TO ${reverse}`,
    `GRANT SELECT, UPDATE (echoed_at) ON sync.mirror_writes TO ${forward}`,
    `GRANT INSERT ON sync.stray_writes TO ${forward}`,
    `REVOKE ALL ON FUNCTION sync.stray_writes_take_unpaged(integer), sync.stray_writes_purge() FROM ${all}`,
    `GRANT EXECUTE ON FUNCTION sync.stray_writes_take_unpaged(integer), sync.stray_writes_purge() TO ${forward}`,
    ...namespaces.flatMap((namespace) =>
      namespaceStatements(namespace, pgOwned.get(namespace.spec.ns)!, forward, reverse, all),
    ),
  ];
}

/**
 * Applies the grants for the ownership sync.ownership holds in `tx`, with
 * each table's live columns read in the same transaction. Run it in the
 * transaction that writes the ownership rows, so the two never disagree.
 * `specs` must be every mirrored namespace. Then checks the roles' effective
 * privileges (checkEffective) and throws grant-not-effective, which rolls the
 * transaction back, if a grant it does not control gives one more.
 */
export async function applyFlipGrants(
  tx: SqlQueryable,
  specs: readonly MirrorSpec[],
  roles: GrantRoles = MANIFEST_ROLES,
): Promise<void> {
  const namespaces: GrantNamespace[] = [];
  for (const spec of specs) {
    const tables = [spec.table, ...(spec.children ?? []).map((child) => child.table)];
    namespaces.push({ spec, columns: await readTableColumns(tx, spec.schema, tables) });
  }
  const { rows } = await tx.query<{ ns: string; field_group: string; owner: OwnershipRow["owner"] }>(
    "SELECT ns, field_group, owner FROM sync.ownership ORDER BY ns, field_group",
  );
  const ownership = rows.map((row) => ({ ns: row.ns, fieldGroup: row.field_group, owner: row.owner }));
  for (const statement of flipGrantStatements(namespaces, ownership, roles)) await tx.query(statement);
  await checkEffective(tx, namespaces, pgOwnedGroups(namespaces, ownership), roles);
}

/**
 * What the roles can now do on each mirrored table, inherited and PUBLIC
 * privileges included (has_*_privilege), must be no more than the ownership
 * allows: bridge_rw writes no PG-owned column but the key (which it may
 * insert, never update) and deletes or truncates nothing in a namespace with
 * a PG-owned group; the consumer and the function owner write nothing; the
 * function owner reads nothing. REVOKE ALL takes back only the applying
 * role's own grants, so a grant to domain_usage, to PUBLIC or by another
 * grantor would survive it. Throws grant-not-effective with the table, which
 * rolls the caller's transaction back.
 */
async function checkEffective(
  tx: SqlQueryable,
  namespaces: readonly GrantNamespace[],
  pgOwned: ReadonlyMap<string, ReadonlySet<string>>,
  roles: GrantRoles,
): Promise<void> {
  for (const { spec, columns } of namespaces) {
    const owned = pgOwned.get(spec.ns)!;
    const idColumn = spec.idColumn ?? DEFAULT_ID;
    const pgColumns = spec.groups.filter((group) => owned.has(group.name)).flatMap((group) => group.columns);
    const tables = [
      {
        table: spec.table,
        insert: pgColumns.filter((column) => column !== idColumn),
        update: pgColumns,
        whole: owned.size > 0,
      },
      ...(spec.children ?? []).map((child) => {
        const pgChild = owned.has(child.group);
        const held = pgChild ? columns.get(child.table)! : [];
        return { table: child.table, insert: held, update: held, whole: pgChild };
      }),
    ];
    for (const { table, insert, update, whole } of tables) {
      const { rows } = await tx.query<{ excess: boolean }>(
        `SELECT EXISTS (SELECT FROM unnest($3::text[]) AS c
                         WHERE has_column_privilege($1::text::name, $2::text::regclass, c, 'INSERT'))
             OR EXISTS (SELECT FROM unnest($4::text[]) AS c
                         WHERE has_column_privilege($1::text::name, $2::text::regclass, c, 'UPDATE'))
             OR ($5::boolean AND has_table_privilege($1::text::name, $2::text::regclass, 'DELETE, TRUNCATE'))
             OR EXISTS (SELECT FROM unnest($6::text[]) AS r
                         WHERE has_any_column_privilege(r::name, $2::text::regclass, 'INSERT, UPDATE')
                            OR has_table_privilege(r::name, $2::text::regclass, 'DELETE, TRUNCATE'))
             OR has_any_column_privilege($7::text::name, $2::text::regclass, 'SELECT') AS excess`,
        [
          roles.forward,
          relation(spec.schema, table),
          insert,
          update,
          whole,
          [roles.reverse, roles.functionOwner],
          roles.functionOwner,
        ],
      );
      if (rows[0]?.excess !== false) throw new GrantSpecError("grant-not-effective", `${spec.schema}.${table}`);
    }
  }
}
