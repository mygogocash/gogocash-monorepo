// Staging tables for an in-place per-group re-seed (plan §7.3): a dedicated
// schema holding LIKE copies of the live mirrored tables. Live is copied in
// full first so PG-owned columns keep a snapshot; only Mongo-owned columns
// are then overwritten from the archive and the stream. Staging never has
// capture triggers, so fills do not enqueue. Never promote a branch over
// PG-owned tables: the swap (./swap.ts) copies Mongo-owned columns only.

import { quoteIdent } from "../../../../packages/db/src/index.ts";
import type { MirrorSpec } from "../reverse/enqueue-trigger.ts";
import type { SqlClient, SqlQueryable } from "../sql/client.ts";
import type { MongoOwnedGroup } from "./owned.ts";

/** The schema every staging table lives in. Fixed; never a domain schema. */
export const STAGING_SCHEMA = "sync_reseed";

export type StagingErrorCode = "staging-present" | "staging-missing" | "table-missing";

/** Staging DDL or copy that cannot proceed. Codes and identifiers only. */
export class StagingError extends Error {
  readonly code: StagingErrorCode;

  constructor(code: StagingErrorCode, detail?: string) {
    super(detail === undefined ? code : `${code}: ${detail}`);
    this.name = "StagingError";
    this.code = code;
  }
}

const q = (schema: string, table: string) => `${quoteIdent(schema)}.${quoteIdent(table)}`;

/** The distinct live (schema, table) pairs the owned groups touch, parent first. */
export function stagingTables(
  specs: readonly MirrorSpec[],
  owned: readonly MongoOwnedGroup[],
): readonly { readonly schema: string; readonly table: string }[] {
  const parents = new Set(owned.map((group) => `${group.schema}\u0000${group.table}`));
  const out: { schema: string; table: string }[] = [];
  for (const spec of specs) {
    if (!parents.has(`${spec.schema}\u0000${spec.table}`)) continue;
    out.push({ schema: spec.schema, table: spec.table });
    for (const child of spec.children ?? []) {
      out.push({ schema: spec.schema, table: child.table });
    }
  }
  return out;
}

/** Whether the staging schema already holds any table. */
export async function stagingPresent(sql: SqlQueryable): Promise<boolean> {
  const { rows } = await sql.query<{ n: bigint }>(
    `SELECT count(*)::bigint AS n FROM information_schema.tables
     WHERE table_schema = $1`,
    [STAGING_SCHEMA],
  );
  return Number(rows[0]?.n ?? 0n) > 0;
}

/**
 * Creates `sync_reseed` and one LIKE copy per live table the owned groups
 * touch, then copies every live row into staging. Refuses when staging
 * already holds tables (drop first). Parents are copied before children.
 */
export async function createStaging(
  sql: SqlClient,
  specs: readonly MirrorSpec[],
  owned: readonly MongoOwnedGroup[],
): Promise<readonly { readonly schema: string; readonly table: string }[]> {
  const tables = stagingTables(specs, owned);
  if (await stagingPresent(sql)) throw new StagingError("staging-present");
  await sql.transaction(async (tx) => {
    await tx.query(`CREATE SCHEMA IF NOT EXISTS ${quoteIdent(STAGING_SCHEMA)}`);
    for (const { schema, table } of tables) {
      const live = q(schema, table);
      const stage = q(STAGING_SCHEMA, table);
      const exists = await tx.query(
        `SELECT 1 FROM information_schema.tables WHERE table_schema = $1 AND table_name = $2`,
        [schema, table],
      );
      if (exists.rows.length === 0) throw new StagingError("table-missing", `${schema}.${table}`);
      await tx.query(
        `CREATE TABLE ${stage} (LIKE ${live} INCLUDING DEFAULTS INCLUDING GENERATED INCLUDING IDENTITY)`,
      );
      await tx.query(`INSERT INTO ${stage} SELECT * FROM ${live}`);
    }
  });
  return tables;
}

/** Drops every staging table and the schema. Safe when nothing is there. */
export async function dropStaging(sql: SqlClient): Promise<void> {
  await sql.query(`DROP SCHEMA IF EXISTS ${quoteIdent(STAGING_SCHEMA)} CASCADE`);
}

/** Remap a live MirrorSpec onto the staging schema (same table names). */
export function stagingSpecOf(spec: MirrorSpec): MirrorSpec {
  return { ...spec, schema: STAGING_SCHEMA };
}
