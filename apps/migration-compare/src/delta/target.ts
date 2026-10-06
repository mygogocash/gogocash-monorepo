// What the in-window delta verify (#3011, #3017) reads from Postgres beyond
// the nightly compare's TargetReader (../compare/target.ts), whose rawDocs it
// reuses. Two tables record what the #3020 bridge applied, each row at its
// change's cluster time: raw.docs holds every document it wrote, and
// sync.delete_log every delete, which leaves no raw.docs row (plan §7):
//
// - keysAfter lists a table's keys after a cluster time, by keyset over its
//   primary key ((ns, id) for raw.docs, (ns, id, cluster_time) for the delete
//   log, so a key deleted twice is listed twice), so no page re-reads a row
//   and no document is fetched: only the keys of documents that changed are
//   read, never a whole namespace.
// - countAfter counts the same rows.
//   Neither table indexes cluster_time, so a page is cheap only while the
//   planner walks the primary key from the last key and filters on
//   cluster_time; a plan that scans and sorts instead rereads the rest of
//   the table on every page. The rehearsal checks the plan (EXPLAIN) and the
//   cost against the §6 budget before a window relies on it.
// - Given namespaces (a Route A wave's collections), both read only theirs.
// - checkpointAt reads the newest committed group's clusterTime, the
//   statement apps/sync-bridge/src/flip/barrier.ts polls for lag 0.
// - databaseHasRows tells whether raw.docs holds any row of a database,
//   whenever written: a prefix range over the primary key's ns, so it stops
//   at the first row and reads no document.
//
// Every value stays bytes; nothing is decoded. Errors name a column, never
// its content.

import type { SqlParam, SqlQueryable, SqlRows } from "../sql/session.ts";

const DEFAULT_BATCH_SIZE = 500;

/** The bridge's two records of what it applied. */
export type ChangedTable = "raw.docs" | "sync.delete_log";

/** One key the bridge wrote or deleted after a cluster time. */
export interface ChangedRow {
  readonly ns: string;
  /** The {_id} key document, as the table's id column holds it. */
  readonly key: Uint8Array;
}

export interface ChangedRowsReader {
  /**
   * Every row of `table` whose cluster_time is after `afterKey`
   * ((t << 32) | i), by primary key; only those of `namespaces` when given.
   */
  keysAfter(
    table: ChangedTable,
    afterKey: bigint,
    namespaces?: readonly string[],
  ): AsyncIterable<ChangedRow>;
  /** The count of the rows keysAfter lists. */
  countAfter(
    table: ChangedTable,
    afterKey: bigint,
    namespaces?: readonly string[],
  ): Promise<bigint>;
  /** The newest committed group's group_max_cluster_time, or null with no group. */
  checkpointAt(): Promise<bigint | null>;
  /** True when raw.docs holds a row of `database` ('<database>.<collection>'). */
  databaseHasRows(database: string): Promise<boolean>;
}

interface Statements {
  readonly first: string;
  readonly next: string;
  readonly count: string;
}

/**
 * The keyset's statements over `table`. The next page's row comparison walks
 * the primary key from the last key returned; ns is COLLATE "C", so the order
 * is byte order on every column. A scope adds `ns = ANY($2::text[])` and
 * shifts the later parameters by one.
 */
function statementsFor(table: ChangedTable, scoped: boolean): Statements {
  const key = table === "raw.docs" ? "ns, id" : "ns, id, cluster_time";
  const last =
    table === "raw.docs" ? ["text", "bytea"] : ["text", "bytea", "bigint"];
  const from = scoped ? 3 : 2;
  const where = `FROM ${table} WHERE cluster_time > $1${scoped ? " AND ns = ANY($2::text[])" : ""}`;
  const after = last.map((type, k) => `$${from + k}::${type}`).join(", ");
  return {
    first: `SELECT ${key} ${where} ORDER BY ${key} LIMIT $${from}`,
    next: `SELECT ${key} ${where} AND (${key}) > (${after}) ORDER BY ${key} LIMIT $${from + last.length}`,
    count: `SELECT count(*) AS n ${where}`,
  };
}

const STATEMENTS: Readonly<Record<ChangedTable, readonly [Statements, Statements]>> = {
  "raw.docs": [statementsFor("raw.docs", false), statementsFor("raw.docs", true)],
  "sync.delete_log": [
    statementsFor("sync.delete_log", false),
    statementsFor("sync.delete_log", true),
  ],
};
const CHECKPOINT_AT =
  "SELECT group_max_cluster_time AS at FROM sync.checkpoint_history ORDER BY seq DESC LIMIT 1";
/**
 * In byte order, the namespaces of a database are exactly those from
 * '<database>.' up to, not including, '<database>/' ('/' follows '.'), and a
 * database name holds neither.
 */
const DATABASE_HAS_ROWS = `SELECT EXISTS (
  SELECT 1 FROM raw.docs
  WHERE ns >= ($1::text || '.') COLLATE "C" AND ns < ($1::text || '/') COLLATE "C"
) AS found`;

export function sqlChangedRowsReader(
  session: SqlQueryable,
  options: { readonly batchSize?: number } = {},
): ChangedRowsReader {
  const batchSize = options.batchSize ?? DEFAULT_BATCH_SIZE;
  if (!Number.isSafeInteger(batchSize) || batchSize < 1) {
    throw new RangeError("batch-size-invalid");
  }
  const pick = (table: ChangedTable, namespaces?: readonly string[]) => ({
    statements: STATEMENTS[table][namespaces === undefined ? 0 : 1],
    scope: namespaces === undefined ? [] : [namespaces],
  });
  return {
    async *keysAfter(table, afterKey, namespaces) {
      const { statements, scope } = pick(table, namespaces);
      let last: readonly SqlParam[] | null = null;
      for (;;) {
        const params: readonly SqlParam[] =
          last === null
            ? [afterKey, ...scope, batchSize]
            : [afterKey, ...scope, ...last, batchSize];
        const { rows }: SqlRows<{ ns: unknown; id: unknown; cluster_time?: unknown }> =
          await session.query(last === null ? statements.first : statements.next, params);
        for (const row of rows) {
          if (typeof row.ns !== "string") throw new TypeError("text-expected: ns");
          if (!(row.id instanceof Uint8Array)) throw new TypeError("bytea-expected: id");
          if (table === "raw.docs") {
            last = [row.ns, row.id];
          } else {
            if (typeof row.cluster_time !== "bigint") {
              throw new TypeError("int8-expected: cluster_time");
            }
            last = [row.ns, row.id, row.cluster_time];
          }
          yield { ns: row.ns, key: row.id };
        }
        if (rows.length < batchSize) return;
      }
    },

    async countAfter(table, afterKey, namespaces) {
      const { statements, scope } = pick(table, namespaces);
      const { rows } = await session.query<{ n: unknown }>(statements.count, [
        afterKey,
        ...scope,
      ]);
      const n = rows[0]?.n;
      if (typeof n !== "bigint") throw new TypeError("int8-expected: n");
      return n;
    },

    async checkpointAt() {
      const { rows } = await session.query<{ at: unknown }>(CHECKPOINT_AT);
      const at = rows[0]?.at;
      if (at === undefined) return null;
      if (typeof at !== "bigint") throw new TypeError("int8-expected: at");
      return at;
    },

    async databaseHasRows(database) {
      const { rows } = await session.query<{ found: unknown }>(DATABASE_HAS_ROWS, [
        database,
      ]);
      const found = rows[0]?.found;
      if (typeof found !== "boolean") throw new TypeError("bool-expected: found");
      return found;
    },
  };
}
