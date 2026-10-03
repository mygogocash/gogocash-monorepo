// The one-transaction applier (#3020 S2; plan section 7.1).
//
// A group is one source transaction (or one clusterTime) already folded per
// document by foldTransaction. It is applied in ONE Postgres transaction:
//   1. the WAL insert position before any write (checkpoint_history.lsn_before);
//   2. per document: the clusterTime regression guard on raw.docs, then the
//      disposed post-image into raw.docs and its typed rows, or the delete
//      and its delete_log entry;
//   3. the group's other expanded events as metadata rows;
//   4. the resume token into sync.checkpoint, refused unless STREAMING, and
//      one checkpoint_history row.
// Any failure rolls the whole group back and surfaces as a HaltError: there
// is no per-row skip, and a halt never moves the checkpoint.

import { createHash } from "node:crypto";

import {
  toPg,
  type FoldResult,
} from "../../../../packages/data-model/src/index.ts";
import type { OplogTs } from "../../../../packages/data-model/src/archive/oplog.ts";
import { SqlError, type SqlClient, type SqlQueryable } from "../sql/client.ts";
import { StoreError, tsToInt64 } from "../state/store.ts";
import { createBinder, HaltError } from "./bind.ts";
import { haltOf, type TransformRegistry } from "./transform-registry.ts";

export { HaltError };

export interface ApplyGroup {
  /** The group's commit clusterTime: every event of a transaction shares it. */
  readonly maxClusterTime: OplogTs;
  /** The resume token after the group's last event, as raw BSON. */
  readonly resumeToken: Uint8Array;
  readonly results: readonly FoldResult[];
  /** The group's events that change no document (create, drop, rename, ...). */
  readonly expanded: readonly {
    readonly operationType: string;
    readonly ns: string | null;
  }[];
}

/** Test-only fault injection points; production never passes them. */
export interface ApplierHooks {
  afterRowsWritten?(): Promise<void>;
  beforeCommit?(): Promise<void>;
}

export interface ApplyOutcome {
  /** The checkpoint_history row the group committed. */
  readonly seq: bigint;
  readonly upserts: number;
  readonly deletes: number;
  /** Documents of exclude-ephemeral collections, written nowhere. */
  readonly excluded: number;
}

export interface Applier {
  apply(group: ApplyGroup): Promise<ApplyOutcome>;
}

/**
 * Expanded events that end or replace a namespace the bridge mirrors. Until
 * S4 decides the policy, they stop the stream before anything is written.
 */
const HALTING = new Set(["drop", "rename", "dropDatabase", "invalidate"]);

/** A HaltError for anything raised while applying, value-free. */
function haltFrom(error: unknown, ns: string | null): HaltError {
  if (error instanceof HaltError) return error;
  if (error instanceof SqlError) return new HaltError("sql-error", ns, error.sqlState);
  if (error instanceof StoreError) return new HaltError(error.code, ns);
  return haltOf(error, ns, "apply-failed");
}

const sha256 = (bytes: Uint8Array): Uint8Array =>
  new Uint8Array(createHash("sha256").update(bytes).digest());

export function createApplier(deps: {
  readonly sql: SqlClient;
  readonly registry: TransformRegistry;
  readonly hooks?: ApplierHooks;
}): Applier {
  const { sql, registry, hooks } = deps;
  const binder = createBinder();

  /** Applies one folded document; returns how it was counted. */
  async function applyResult(
    tx: SqlQueryable,
    result: FoldResult,
    clusterTime: bigint,
    token: Uint8Array,
  ): Promise<"upsert" | "delete" | "excluded"> {
    const { ns, documentKey } = result;
    const target = registry.resolve(ns);
    if (target === "excluded") return "excluded";

    const prior = await tx.query<{ cluster_time: bigint }>(
      "SELECT cluster_time FROM raw.docs WHERE ns = $1::text AND id = $2::bytea FOR UPDATE",
      [ns, documentKey],
    );
    const seen = prior.rows[0]?.cluster_time;
    // An equal clusterTime is the same group again (a commit whose outcome
    // was unknown); only an older one is a regression.
    if (seen !== undefined && seen > clusterTime) {
      throw new HaltError("src-ts-regressed", ns);
    }

    switch (result.kind) {
      case "image-missing":
        // S4 rebuilds the image from the base row and the update description.
        throw new HaltError("image-missing", ns);
      case "upsert": {
        const doc = registry.dispose(ns, result.postImage);
        await tx.query(
          `INSERT INTO raw.docs (ns, id, doc, cluster_time, token, sha256)
           VALUES ($1::text, $2::bytea, $3::bytea, $4::bigint, $5::bytea, $6::bytea)
           ON CONFLICT (ns, id) DO UPDATE SET
             doc = EXCLUDED.doc,
             cluster_time = EXCLUDED.cluster_time,
             token = EXCLUDED.token,
             sha256 = EXCLUDED.sha256`,
          [ns, documentKey, doc, clusterTime, token, sha256(doc)],
        );
        if (target !== "raw-only") {
          const rows = toPg(target.model, doc);
          await binder.writeRows(tx, ns, target, rows, clusterTime);
        }
        return "upsert";
      }
      case "delete": {
        if (target !== "raw-only") {
          await binder.deleteRows(tx, ns, target, documentKey);
        }
        await tx.query("DELETE FROM raw.docs WHERE ns = $1::text AND id = $2::bytea", [
          ns,
          documentKey,
        ]);
        await tx.query(
          `INSERT INTO sync.delete_log (ns, id, cluster_time)
           VALUES ($1::text, $2::bytea, $3::bigint) ON CONFLICT DO NOTHING`,
          [ns, documentKey, clusterTime],
        );
        return "delete";
      }
    }
  }

  return {
    async apply(group) {
      for (const event of group.expanded) {
        if (HALTING.has(event.operationType)) {
          throw new HaltError("expanded-halt", event.ns);
        }
      }
      let clusterTime: bigint;
      try {
        clusterTime = tsToInt64(group.maxClusterTime);
      } catch (error) {
        throw haltFrom(error, null);
      }
      const token = group.resumeToken;

      try {
        return await sql.transaction(async (tx) => {
          const before = await tx.query<{ lsn: string }>(
            "SELECT pg_current_wal_insert_lsn()::text AS lsn",
          );
          const lsn = before.rows[0]!.lsn;

          const counts = { upsert: 0, delete: 0, excluded: 0 };
          for (const result of group.results) {
            try {
              counts[await applyResult(tx, result, clusterTime, token)] += 1;
            } catch (error) {
              throw haltFrom(error, result.ns);
            }
          }
          for (const event of group.expanded) {
            // Interim: S4 owns the final policy for each event type.
            await tx.query(
              `INSERT INTO sync.unmapped_events (ns, operation_type, cluster_time, token)
               VALUES ($1::text, $2::text, $3::bigint, $4::bytea)`,
              [event.ns, event.operationType, clusterTime, token],
            );
          }

          await hooks?.afterRowsWritten?.();

          const advanced = await tx.query<{ last_seq: bigint }>(
            `UPDATE sync.checkpoint SET
               resume_token = $1::bytea,
               last_seq = nextval(pg_get_serial_sequence('sync.checkpoint_history', 'seq')),
               updated_at = now()
             WHERE id = 1 AND state = 'STREAMING'
             RETURNING last_seq`,
            [token],
          );
          const seq = advanced.rows[0]?.last_seq;
          if (seq === undefined) {
            const exists = await tx.query("SELECT 1 FROM sync.checkpoint WHERE id = 1");
            throw new HaltError(
              exists.rows.length === 0 ? "checkpoint-missing" : "checkpoint-not-streaming",
              null,
            );
          }
          await tx.query(
            `INSERT INTO sync.checkpoint_history (seq, group_max_cluster_time, resume_token, lsn_before)
             VALUES ($1::bigint, $2::bigint, $3::bytea, $4::text::pg_lsn)`,
            [seq, clusterTime, token, lsn],
          );

          await hooks?.beforeCommit?.();
          return {
            seq,
            upserts: counts.upsert,
            deletes: counts.delete,
            excluded: counts.excluded,
          };
        });
      } catch (error) {
        throw haltFrom(error, null);
      }
    },
  };
}
