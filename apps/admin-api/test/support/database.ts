// The admin read model on PGlite: the approved D1 draft (with the admin
// session snapshot, ddl/draft/admin-session.sql), the forward bridge's own
// schema and checkpoint, and Mongo documents written the bridge's way
// (data-model toPg, then the sync-bridge binder). Every value is synthetic.
import { readFileSync } from "node:fs";

import { PGlite, type Transaction } from "@electric-sql/pglite";
import { pg_trgm } from "@electric-sql/pglite/contrib/pg_trgm";
import { BSON } from "mongodb";

import { modelFor, toPg } from "../../../../packages/data-model/src/index.ts";
import { parseDomains, resolveDomain } from "../../../../packages/db/src/ddl/domains.ts";
import { applyD1Draft } from "../../../../packages/db/src/route-b/apply-draft.ts";
import { validateContract } from "../../../../packages/db/src/validate-contract.ts";
import type { SqlClient } from "../../../../packages/workers-kernel/src/sql.ts";
import { createBinder } from "../../../sync-bridge/src/apply/bind.ts";
import type { SqlClient as BridgeSqlClient, SqlParam, SqlQueryable } from "../../../sync-bridge/src/sql/client.ts";
import { applySyncSchema, createCheckpointStore } from "../../../sync-bridge/src/state/store.ts";

const DB = new URL("../../../../packages/db/", import.meta.url);
const domains = parseDomains(JSON.parse(readFileSync(new URL("ddl/domains.json", DB), "utf8")));

function target(collection: string) {
  const result = validateContract(JSON.parse(readFileSync(new URL(`contracts/code/${collection}.json`, DB), "utf8")));
  if (!result.ok) throw new Error(`${collection}: contract invalid`);
  return { model: modelFor(result.contract), schema: resolveDomain(result.contract, domains) };
}

function bridgeClient(db: PGlite): BridgeSqlClient {
  const run = async (on: PGlite | Transaction, text: string, params?: readonly SqlParam[]) => {
    const result = await on.query<Record<string, unknown>>(text, params === undefined ? [] : [...params]);
    return { rows: result.rows, rowCount: Math.max(result.affectedRows ?? 0, result.rows.length) };
  };
  return {
    query: ((text: string, params?: readonly SqlParam[]) => run(db, text, params)) as SqlQueryable["query"],
    transaction: (fn) =>
      db.transaction((tx) => fn({ query: ((text: string, params?: readonly SqlParam[]) => run(tx, text, params)) as SqlQueryable["query"] })),
  };
}

export interface AdminDatabase {
  readonly db: PGlite;
  /** The Worker's SqlClient over the database; `statements` records every statement it ran. */
  readonly sql: SqlClient & { readonly statements: string[] };
  /** Writes Mongo documents as the bridge does. */
  load(collection: string, ...documents: (Record<string, unknown> | Uint8Array)[]): Promise<void>;
  /** Deletes every row of an identity or app_config table. */
  clear(table: "identity.useradmins" | "identity.admin_roles" | "app_config.admin_regions"): Promise<void>;
  /** Commits one bridge group whose cluster time is `secondsAgo` behind the database clock. */
  bridgeGroup(secondsAgo?: number): Promise<void>;
  close(): Promise<void>;
}

/** A database whose bridge is initialised (STREAMING) but has applied no group yet: stale until bridgeGroup(). */
export async function adminDatabase(): Promise<AdminDatabase> {
  const db = new PGlite({ extensions: { pg_trgm } });
  await applyD1Draft(db);
  const bridge = bridgeClient(db);
  await applySyncSchema(bridge);
  await createCheckpointStore(bridge).init({ startAt: { t: 1_790_000_000, i: 1 }, t0: { t: 1_790_000_000, i: 1 } });
  const statements: string[] = [];
  let srcTs = 1n;
  return {
    db,
    sql: {
      statements,
      async query<Row extends Record<string, unknown>>(text: string, params?: readonly unknown[]) {
        statements.push(text);
        const result = await db.query<Row>(text, params === undefined ? [] : [...params]);
        return { rows: result.rows };
      },
    },
    async load(collection, ...documents) {
      const into = target(collection);
      const binder = createBinder();
      for (const document of documents) {
        srcTs += 1n;
        const raw = document instanceof Uint8Array ? document : BSON.serialize(document);
        await binder.writeRows(bridge, `gogocash.${collection}`, into, toPg(into.model, raw), srcTs);
      }
    },
    async clear(table) {
      await db.exec(`DELETE FROM ${table}`);
    },
    async bridgeGroup(secondsAgo = 0) {
      await db.query(
        `INSERT INTO sync.checkpoint_history (seq, group_max_cluster_time, resume_token, lsn_before)
         VALUES (nextval(pg_get_serial_sequence('sync.checkpoint_history', 'seq')),
                 ((floor(extract(epoch FROM now()))::bigint - $1::bigint) << 32) | 1,
                 '\\x00'::bytea, '0/0'::pg_lsn)`,
        [secondsAgo],
      );
    },
    close: () => db.close(),
  };
}
