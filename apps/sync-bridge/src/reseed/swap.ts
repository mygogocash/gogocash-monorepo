// Atomic swap of Mongo-owned columns and child tables from staging onto the
// live branch (plan §7.3 step 3), then completeReseed on the checkpoint.
// PG-owned columns and child tables are never written. Presence (_null_present)
// is merged: live keeps PG-owned field membership, staging supplies
// Mongo-owned membership. Documents only in staging are inserted with
// PG-owned columns left NULL; documents only on live have their Mongo-owned
// columns cleared. Never promote a branch over PG-owned tables.

import { quoteIdent } from "../../../../packages/db/src/index.ts";
import type { OplogTs } from "../../../../packages/data-model/src/archive/oplog.ts";
import type { MirrorSpec } from "../reverse/enqueue-trigger.ts";
import type { SqlClient, SqlQueryable } from "../sql/client.ts";
import { createCheckpointStore, type StartMode } from "../state/store.ts";
import type { MongoOwnedGroup } from "./owned.ts";
import { STAGING_SCHEMA, StagingError, stagingPresent } from "./staging.ts";

export type SwapErrorCode = "staging-missing" | "id-column";

export class SwapError extends Error {
  readonly code: SwapErrorCode;

  constructor(code: SwapErrorCode, detail?: string) {
    super(detail === undefined ? code : `${code}: ${detail}`);
    this.name = "SwapError";
    this.code = code;
  }
}

export interface SwapBounds {
  readonly startAt: OplogTs;
  readonly t0: OplogTs;
  readonly mode?: StartMode;
  readonly operator: string;
}

export interface SwapResult {
  /** Parent rows whose Mongo-owned columns were updated from staging. */
  readonly updated: number;
  /** Parent rows inserted from staging (new in Mongo during the re-seed). */
  readonly inserted: number;
  /** Parent rows whose Mongo-owned columns were cleared (gone from Mongo). */
  readonly cleared: number;
}

const q = (schema: string, table: string) => `${quoteIdent(schema)}.${quoteIdent(table)}`;

interface ParentPlan {
  readonly schema: string;
  readonly table: string;
  readonly idColumn: string;
  readonly columns: readonly string[];
  readonly presenceNames: readonly string[];
  readonly pgPresenceNames: readonly string[];
  readonly children: readonly { readonly table: string; readonly parentColumn: string }[];
}

/** Collapse owned groups per parent table for one UPDATE / INSERT / clear. */
function parentsOf(specs: readonly MirrorSpec[], owned: readonly MongoOwnedGroup[]): readonly ParentPlan[] {
  const byTable = new Map<string, ParentPlan>();
  const pgPresence = new Map<string, string[]>();
  const ownedKeys = new Set(owned.map((group) => `${group.ns}\u0000${group.group}`));

  for (const spec of specs) {
    const pk = `${spec.schema}\u0000${spec.table}`;
    const pgNames: string[] = [];
    for (const group of spec.groups) {
      if (ownedKeys.has(`${spec.ns}\u0000${group.name}`)) continue;
      for (const name of group.presenceNames ?? []) pgNames.push(name);
    }
    pgPresence.set(pk, pgNames);
  }

  for (const group of owned) {
    const pk = `${group.schema}\u0000${group.table}`;
    const existing = byTable.get(pk);
    if (existing === undefined) {
      byTable.set(pk, {
        schema: group.schema,
        table: group.table,
        idColumn: group.idColumn,
        columns: [...group.columns],
        presenceNames: [...group.presenceNames],
        pgPresenceNames: pgPresence.get(pk) ?? [],
        children: [...group.children],
      });
      continue;
    }
    if (existing.idColumn !== group.idColumn) {
      throw new SwapError("id-column", `${group.schema}.${group.table}`);
    }
    const columns = new Set([...existing.columns, ...group.columns]);
    const presence = new Set([...existing.presenceNames, ...group.presenceNames]);
    const children = [...existing.children];
    for (const child of group.children) {
      if (!children.some((entry) => entry.table === child.table)) children.push(child);
    }
    byTable.set(pk, {
      ...existing,
      columns: [...columns],
      presenceNames: [...presence],
      children,
    });
  }
  return [...byTable.values()];
}

/**
 * Swaps Mongo-owned columns and child tables from staging onto live in one
 * transaction with completeReseed. Staging must already exist.
 */
export async function swapStaging(
  sql: SqlClient,
  specs: readonly MirrorSpec[],
  owned: readonly MongoOwnedGroup[],
  bounds: SwapBounds,
): Promise<SwapResult> {
  if (!(await stagingPresent(sql))) throw new SwapError("staging-missing");
  const parents = parentsOf(specs, owned);
  let updated = 0;
  let inserted = 0;
  let cleared = 0;

  await sql.transaction(async (tx) => {
    for (const parent of parents) {
      const counts = await swapParent(tx, parent);
      updated += counts.updated;
      inserted += counts.inserted;
      cleared += counts.cleared;
    }
    await createCheckpointStore(txAsClient(tx)).completeReseed(bounds);
  });

  return { updated, inserted, cleared };
}

/** A SqlQueryable that also exposes transaction as a no-op nest for the store. */
function txAsClient(tx: SqlQueryable): SqlClient {
  return {
    query: (text, params) => tx.query(text, params),
    transaction: async (fn) => fn(tx),
  };
}

async function swapParent(
  tx: SqlQueryable,
  parent: ParentPlan,
): Promise<{ updated: number; inserted: number; cleared: number }> {
  const live = q(parent.schema, parent.table);
  const stage = q(STAGING_SCHEMA, parent.table);
  const id = quoteIdent(parent.idColumn);
  const cols = parent.columns.map((column) => quoteIdent(column));

  // Merge _null_present: keep live's PG-owned names, take staging's Mongo-owned names.
  const presenceSql = presenceMergeSql(parent.presenceNames, parent.pgPresenceNames);

  const setList = [
    ...cols.map((column) => `${column} = s.${column}`),
    ...(presenceSql === null ? [] : [`_null_present = ${presenceSql}`]),
  ];

  const updated = await tx.query(
    `UPDATE ${live} AS l SET ${setList.join(", ")}
     FROM ${stage} AS s
     WHERE l.${id} = s.${id}
     RETURNING l.${id}`,
  );

  // New in Mongo: insert the staging row (PG-owned columns are whatever the
  // fill left — typically NULL after a Mongo-only load onto a copy).
  const inserted = await tx.query(
    `INSERT INTO ${live}
     SELECT s.* FROM ${stage} AS s
     WHERE NOT EXISTS (SELECT 1 FROM ${live} AS l WHERE l.${id} = s.${id})
     RETURNING ${id}`,
  );

  // Gone from Mongo: clear Mongo-owned columns; keep the row for PG-owned groups.
  const clearSets = [
    ...cols.map((column) => `${column} = NULL`),
    ...(presenceSql === null
      ? []
      : [
          `_null_present = ARRAY(SELECT x FROM unnest(_null_present) AS x WHERE x <> ALL ($1::text[]))`,
        ]),
  ];
  const cleared =
    clearSets.length === 0
      ? { rows: [] as unknown[] }
      : await tx.query(
          `UPDATE ${live} AS l SET ${clearSets.join(", ")}
           WHERE NOT EXISTS (SELECT 1 FROM ${stage} AS s WHERE s.${id} = l.${id})
           RETURNING l.${id}`,
          presenceSql === null ? [] : [parent.presenceNames],
        );

  for (const child of parent.children) {
    await swapChild(tx, parent.schema, child.table, child.parentColumn, parent.table, parent.idColumn);
  }

  return {
    updated: updated.rows.length,
    inserted: inserted.rows.length,
    cleared: cleared.rows.length,
  };
}

/**
 * Replace every child row whose parent is in staging; drop child rows whose
 * parent lost its Mongo-owned document on staging.
 */
async function swapChild(
  tx: SqlQueryable,
  schema: string,
  childTable: string,
  parentColumn: string,
  parentTable: string,
  idColumn: string,
): Promise<void> {
  const live = q(schema, childTable);
  const stage = q(STAGING_SCHEMA, childTable);
  const stageParent = q(STAGING_SCHEMA, parentTable);
  const parentCol = quoteIdent(parentColumn);
  const id = quoteIdent(idColumn);

  // The whole child table belongs to a Mongo-owned group: replace it from
  // staging. Parents only on live (gone from Mongo) keep no child rows.
  await tx.query(`DELETE FROM ${live}`);
  await tx.query(
    `INSERT INTO ${live}
     SELECT s.* FROM ${stage} AS s
     WHERE EXISTS (SELECT 1 FROM ${stageParent} AS p WHERE p.${id} = s.${parentCol})`,
  );
}

/**
 * SQL expression for the merged _null_present array: staging's Mongo-owned
 * names plus live's PG-owned names. Null when neither side lists presence.
 */
function presenceMergeSql(
  mongoNames: readonly string[],
  pgNames: readonly string[],
): string | null {
  if (mongoNames.length === 0 && pgNames.length === 0) return null;
  const mongoLit = textArrayLiteral(mongoNames);
  const pgLit = textArrayLiteral(pgNames);
  return `(
    ARRAY(SELECT x FROM unnest(COALESCE(s._null_present, ARRAY[]::text[])) AS x WHERE x = ANY (${mongoLit}))
    || ARRAY(SELECT x FROM unnest(COALESCE(l._null_present, ARRAY[]::text[])) AS x WHERE x = ANY (${pgLit}))
  )`;
}

function textArrayLiteral(values: readonly string[]): string {
  if (values.length === 0) return "ARRAY[]::text[]";
  return `ARRAY[${values.map((value) => `'${value.replaceAll("'", "''")}'`).join(", ")}]::text[]`;
}
