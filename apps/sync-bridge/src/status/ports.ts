/**
 * The real ports of `sync-bridge status` (#3020): one read of the checkpoint
 * with its last history row and the stream-count totals, and a probe of the
 * source through the bridge's own change stream. bin/sync-bridge.ts passes
 * the real clients; the tests pass PGlite and fake streams.
 *
 * Read-only. The SQL is one SELECT over sync.checkpoint,
 * sync.checkpoint_history and sync.stream_counts, which the least-privilege
 * bridge_rw may read (test/support/bridge-rw-grants.sql); the probe is an
 * aggregate and getMores, which bridge_cdc may run. No DDL, no write, no
 * writer lock. The stored resume token goes to the driver only.
 */
import type { MongoClient } from "mongodb";

import { compareTs, type OplogTs } from "../../../../packages/data-model/src/archive/oplog.ts";
import { decodeEvent } from "../capture/decode.ts";
import { openChangeStream, type StreamBatch, type StreamOptions, type StreamStart } from "../capture/stream.ts";
import type { StatusConfig } from "../config.ts";
import { classifyError } from "../main.ts";
import type { SqlClient, SqlQueryable } from "../sql/client.ts";
import { int64ToTs, StoreError, type BridgeState, type HaltKind, type StartMode } from "../state/store.ts";
import type { CheckpointSnapshot, SourceVerdict, StatusPorts } from "./status.ts";

const STATES: readonly string[] = ["STREAMING", "HALTED", "RESEED_REQUIRED"];
const START_MODES: readonly string[] = ["archive-oplog", "empty-oplog-fallback"];
const HALT_KINDS: readonly string[] = ["pre-open", "server", "capture", "apply", "unexpected"];

const isBigint = (value: unknown): value is bigint => typeof value === "bigint";
const isCount = (value: unknown): value is bigint => isBigint(value) && value >= 0n;

/**
 * The checkpoint row, its last checkpoint_history row and the stream counts,
 * in one statement, so all three come from one snapshot. Null when the
 * store has never been initialised; a row the bridge did not write is
 * StoreError bad-row. The times are whole epoch milliseconds, as the store
 * reads them, so both adapters agree whatever their timestamptz parser.
 */
export async function readCheckpoint(sql: SqlQueryable): Promise<CheckpointSnapshot | null> {
  const { rows } = await sql.query<Record<string, unknown>>(
    `SELECT c.state, c.reason, c.halt_kind, c.writer_epoch, c.start_mode, c.start_at, c.t0, c.resume_token,
            floor(extract(epoch FROM c.route_c_stale_since) * 1000)::bigint AS stale_ms,
            h.seq AS last_seq, h.group_max_cluster_time AS last_ct,
            floor(extract(epoch FROM h.committed_at) * 1000)::bigint AS committed_ms,
            s.namespaces, s.inserts, s.updates, s.replaces, s.deletes
     FROM sync.checkpoint c
     LEFT JOIN LATERAL (
       SELECT seq, group_max_cluster_time, committed_at FROM sync.checkpoint_history
       ORDER BY seq DESC LIMIT 1
     ) h ON true
     CROSS JOIN LATERAL (
       SELECT count(DISTINCT ns)::bigint AS namespaces,
              coalesce(sum(events) FILTER (WHERE op = 'insert'), 0)::bigint AS inserts,
              coalesce(sum(events) FILTER (WHERE op = 'update'), 0)::bigint AS updates,
              coalesce(sum(events) FILTER (WHERE op = 'replace'), 0)::bigint AS replaces,
              coalesce(sum(events) FILTER (WHERE op = 'delete'), 0)::bigint AS deletes
       FROM sync.stream_counts
     ) s
     WHERE c.id = 1`,
  );
  const row = rows[0];
  if (row === undefined) return null;
  const { state, reason, halt_kind: haltKind, writer_epoch: epoch, start_mode: startMode, start_at: startAt, t0 } = row;
  const { resume_token: token, stale_ms: staleMs, last_seq: lastSeq, last_ct: lastCt, committed_ms: committedMs } = row;
  const counts = [row.namespaces, row.inserts, row.updates, row.replaces, row.deletes];
  const lastFields = [lastSeq, lastCt, committedMs];
  if (
    typeof state !== "string" ||
    !STATES.includes(state) ||
    (reason !== null && typeof reason !== "string") ||
    (haltKind !== null && (typeof haltKind !== "string" || !HALT_KINDS.includes(haltKind))) ||
    !isCount(epoch) ||
    typeof startMode !== "string" ||
    !START_MODES.includes(startMode) ||
    !isBigint(startAt) ||
    !isBigint(t0) ||
    (token !== null && !(token instanceof Uint8Array)) ||
    (staleMs !== null && !isBigint(staleMs)) ||
    !(lastFields.every((value) => value === null) || lastFields.every(isBigint)) ||
    !counts.every(isCount)
  ) {
    throw new StoreError("bad-row");
  }
  const [namespaces, insert, update, replace, deleted] = counts as bigint[];
  return {
    state: state as BridgeState,
    reason: reason as string | null,
    haltKind: haltKind as HaltKind | null,
    writerEpoch: epoch,
    startMode: startMode as StartMode,
    startAt: int64ToTs(startAt),
    t0: int64ToTs(t0),
    token: token === null ? null : new Uint8Array(token as Uint8Array),
    last:
      lastSeq === null
        ? null
        : { seq: lastSeq as bigint, clusterTime: int64ToTs(lastCt as bigint), committedAt: new Date(Number(committedMs)) },
    routeCStaleSince: staleMs === null ? null : new Date(Number(staleMs)),
    streamCounts: { namespaces: namespaces!, insert: insert!, update: update!, replace: replace!, delete: deleted! },
  };
}

/** Batches read before the probe gives up while no verdict holds: at most about 10 s on an idle stream. */
const PROBE_MAX_BATCHES = 10;
const PROBE_AWAIT_MS = 1_000;

export interface ProbeOptions {
  readonly maxBatches?: number;
}

/**
 * Reads the bridge's change stream from `start`, one event per batch, until
 * one of these holds:
 *
 * - a batch delivers an event: it is the first change event after the
 *   checkpoint, uncommitted (pending), with that reply's operationTime;
 * - an empty batch's postBatchResumeToken has reached the operationTime of
 *   the first reply: the stream delivered nothing from the start up to that
 *   token, so every change event up to it is committed (caught up). The bar
 *   is the first reply's operationTime, so a scan the server cut short, whose
 *   token lags behind, never reads as caught up;
 * - PROBE_MAX_BATCHES batches, or the end of the stream, without either:
 *   unknown, `source-scan-incomplete`.
 *
 * Every failure is an unknown verdict with the value-free code main() would
 * halt with (classifyError); a reply without an operationTime is
 * `operation-time-unknown`, and an event without a clusterTime
 * `malformed-event`. The stream is always ended, which kills its cursor.
 * Writes nothing.
 */
export async function probeSource(
  stream: (start: StreamStart, options: StreamOptions) => AsyncIterable<StreamBatch>,
  start: StreamStart,
  options: ProbeOptions = {},
): Promise<SourceVerdict> {
  const controller = new AbortController();
  const maxBatches = options.maxBatches ?? PROBE_MAX_BATCHES;
  try {
    let target: OplogTs | null = null;
    let batches = 0;
    for await (const batch of stream(start, { batchSize: 1, maxAwaitTimeMS: PROBE_AWAIT_MS, signal: controller.signal })) {
      batches += 1;
      const operationTime = batch.operationTime ?? null;
      target ??= operationTime;
      if (target === null) return { kind: "unknown", code: "operation-time-unknown" };
      const first = batch.events[0];
      if (first !== undefined) {
        const { clusterTime } = decodeEvent(first);
        if (clusterTime === null) return { kind: "unknown", code: "malformed-event" };
        return { kind: "pending", operationTime: operationTime ?? target, firstPending: clusterTime };
      }
      const scanned = batch.resumeClusterTime ?? null;
      if (scanned !== null && compareTs(scanned, target) >= 0) {
        return { kind: "caught-up", operationTime: operationTime ?? target, scannedTo: scanned };
      }
      if (batches >= maxBatches) break;
    }
    return { kind: "unknown", code: "source-scan-incomplete" };
  } catch (error) {
    return { kind: "unknown", code: classifyError(error).code };
  } finally {
    controller.abort();
  }
}

export interface StatusTargets {
  /** Created, not yet connected. */
  readonly mongo: MongoClient;
  readonly sql: SqlClient & { end(): Promise<void> };
}

/** The status ports over the real clients; nothing connects until the first read. */
export function connectStatusPorts(config: StatusConfig, targets: (config: StatusConfig) => StatusTargets): StatusPorts {
  const { mongo, sql } = targets(config);
  const db = mongo.db(config.mongo.database);
  return {
    readCheckpoint: () => readCheckpoint(sql),
    probeSource: (start) => probeSource((from, options) => openChangeStream(db, from, options), start),
    close: async () => {
      await Promise.allSettled([mongo.close(), sql.end()]);
    },
  };
}
