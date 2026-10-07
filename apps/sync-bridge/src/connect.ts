/**
 * Composes the real ports for main() (#3020): the MongoDB client, the Postgres
 * client, the single-writer lock, the checkpoint store, the capture modules
 * and the applier.
 * bin/sync-bridge.ts passes the real factories; the tests pass fakes.
 *
 * The order keeps a failure from leaving a client open, which would keep the
 * process alive after main() reports its exit code: the transform registry is
 * built first, because it reads files only, then the canary plan (the
 * withheld-event hook), then the clients and the lock are created, and every
 * step after that runs inside one try that closes all of them before
 * rethrowing. The lock opens its own session only when `run` acquires it, and
 * close() ends that session, which releases the lock.
 *
 * The pre-open check is composed with the collections it requires (plan §7:
 * every contracted, non-exclude-ephemeral collection of the configured
 * database), read from the code contracts right after the registry, before
 * any client exists. The 5-minute checks read the same database and the
 * same windows (`checks`; src/ops/checks.ts).
 *
 * `init` applies the bridge's own schema (CREATE ... IF NOT EXISTS, then the
 * control columns) before the store is read, and only when one of its
 * objects is missing: on a schema the owner created in full it runs no DDL,
 * so the least-privilege bridge_rw can record the bounds. `run` and
 * `clear-halt` never run DDL.
 *
 * When `parts.ownership` is set, `init` also creates the reverse tables the
 * stray sink needs and installs V1's capture triggers. `run` and
 * `clear-halt` only check those tables exist, and refuse when one is
 * missing. With no ownership option the applier is built as before.
 *
 * It also holds the clear-halt probe (`probeHalt`), because the probe is the
 * one place that composes the stream, the grouper and the applier outside the
 * run loop.
 */
import type { MongoClient } from "mongodb";

import type { OplogTs } from "../../../packages/data-model/src/archive/oplog.ts";
import { createApplier, HaltError, type SourceImageReader } from "./apply/applier.ts";
import type { ForwardOwnership } from "./apply/ownership.ts";
import type { TransformRegistry } from "./apply/transform-registry.ts";
import { loadCanaryWithholdFromConfig } from "./canary/withhold.ts";
import type { BridgeChange } from "./capture/fold.ts";
import { Grouper, type TxnGroup } from "./capture/grouper.ts";
import { createSnapshotImageReader } from "./capture/image-read.ts";
import { contractedCollections, namespacesWithoutImages, preOpenCheck, windowCheck } from "./capture/preopen.ts";
import { openChangeStream, type StreamBatch } from "./capture/stream.ts";
import type { BridgeConfig } from "./config.ts";
import { classifyError, type ProbeResult, type StreamStart } from "./main.ts";
import type { AlertSink, Report } from "./ops/types.ts";
import type { MirrorSpec } from "./reverse/enqueue-trigger.ts";
import {
  createStrayForward,
  installForwardOwnership,
  OwnershipConfigError,
  OwnershipNotReady,
  ownershipTablesPresent,
  strayKeyAccepted,
  type StrayForward,
} from "./reverse/stray/forward-sink.ts";
import { EchoError } from "./reverse/echo/paths-hash.ts";
import { StrayError, type StrayMode } from "./reverse/stray/classify.ts";
import type { SqlClient } from "./sql/client.ts";
import { applySyncSchema, createCheckpointStore, StoreError } from "./state/store.ts";
import type { WriterLock } from "./state/writer-lock.ts";

export interface Targets {
  /** Created, not yet connected. */
  readonly mongo: MongoClient;
  readonly sql: SqlClient & { end(): Promise<void> };
  /** The single-writer lock on its own dedicated session, not yet acquired. */
  readonly lock: WriterLock;
}

/**
 * Field-group ownership for this process. Absent, the applier never reads
 * sync.ownership and the stray sink is not built. The key is injected by
 * the caller, at least 32 bytes, and is never logged.
 */
export interface ForwardRunOwnership {
  readonly mirrors: readonly MirrorSpec[];
  /** Each namespace's top-level paths, keyed by namespace then group. */
  readonly paths: Readonly<Record<string, Readonly<Record<string, readonly string[]>>>>;
  readonly key: Uint8Array;
  readonly mode?: StrayMode;
  /** Where a committed stray page goes. Absent, the report line is the notice. */
  readonly alerts?: AlertSink;
  readonly report?: Report;
}

export interface ConnectParts {
  /** Reads the code contracts and builds the transform registry. */
  registry(): TransformRegistry;
  /** Creates both clients and the lock without connecting any of them. */
  targets(config: BridgeConfig): Targets;
  now(): Date;
  /**
   * The collections the pre-open check requires in `database`; absent, every
   * contracted, non-exclude-ephemeral collection of packages/db/contracts/code.
   */
  contracted?(database: string): readonly string[];
  /** Set when a flip's field groups are in force. Unset, run matches a build without it. */
  readonly ownership?: ForwardRunOwnership;
}

/** A spec or a key the sink refuses, as USAGE. The code only: never a value. */
function sinkConfigError(error: unknown): OwnershipConfigError | null {
  if (error instanceof OwnershipConfigError) return error;
  if (error instanceof StrayError || error instanceof EchoError) {
    return new OwnershipConfigError(`the stray sink cannot be built (${error.code})`);
  }
  if (error instanceof HaltError && error.code.startsWith("ownership-spec")) {
    return new OwnershipConfigError(`the ownership spec was refused (${error.code})`);
  }
  return null;
}

export async function connectPorts(config: BridgeConfig, parts: ConnectParts) {
  const ownership = parts.ownership;
  if (ownership !== undefined && !strayKeyAccepted(ownership.key)) {
    throw new OwnershipConfigError("the stray HMAC key is missing or shorter than 32 bytes");
  }
  const registry = parts.registry();
  const withhold = loadCanaryWithholdFromConfig(config);
  const database = config.mongo.database;
  const contracted = { database, collections: parts.contracted?.(database) ?? contractedCollections(database) };
  const { mongo, sql, lock } = parts.targets(config);
  const closeAll = async () => {
    await Promise.allSettled([mongo.close(), sql.end(), lock.close()]);
  };
  try {
    await mongo.connect();
    if (config.command === "init") {
      await applySyncSchema(sql);
      if (ownership !== undefined) await installForwardOwnership(sql, ownership.mirrors);
    } else if (ownership !== undefined && !(await ownershipTablesPresent(sql))) {
      throw new OwnershipNotReady();
    }
    const db = mongo.db(database);
    const images = createSnapshotImageReader(db);
    let forward: StrayForward | null = null;
    let forwardOwnership: ForwardOwnership | undefined;
    if (ownership !== undefined) {
      try {
        forward = createStrayForward({
          mirrors: ownership.mirrors,
          paths: ownership.paths,
          key: ownership.key,
          registry,
          ...(ownership.mode === undefined ? {} : { mode: ownership.mode }),
          ...(ownership.alerts === undefined ? {} : { alerts: ownership.alerts }),
          ...(ownership.report === undefined ? {} : { report: ownership.report }),
        });
      } catch (error) {
        const refused = sinkConfigError(error);
        if (refused !== null) throw refused;
        throw error;
      }
      forwardOwnership = { mirrors: ownership.mirrors, sink: forward.sink };
    }
    const applyOwnership = forwardOwnership === undefined ? {} : { ownership: forwardOwnership };
    let applier;
    try {
      applier = createApplier({ sql, registry, images, ...applyOwnership });
    } catch (error) {
      const refused = sinkConfigError(error);
      if (refused !== null) throw refused;
      throw error;
    }
    const pageStrays = forward === null ? undefined : forward.page.bind(forward);
    const grouperOf = (t0: OplogTs) =>
      new Grouper({ t0, ...(withhold === null ? {} : { withhold: withhold.matches.bind(withhold) }) });
    const loopbackMargin = config.preopenMarginSeconds === 0 ? { marginSeconds: 0 as const } : {};
    return {
      store: createCheckpointStore(sql),
      preOpen: (start: StreamStart, options: { readonly resumeAt?: OplogTs | null } = {}) =>
        preOpenCheck(mongo, start, parts.now(), { resumeAt: options.resumeAt ?? null, contracted, ...loopbackMargin }),
      stream: (start: StreamStart) => openChangeStream(db, start),
      grouper: grouperOf,
      applier,
      writerLock: lock,
      probe: (start: StreamStart, t0: OplogTs) =>
        probeHalt(
          {
            sql,
            registry,
            images,
            stream: (from, options) => openChangeStream(db, from, options),
            ...applyOwnership,
            ...(withhold === null ? {} : { withhold: withhold.matches.bind(withhold) }),
          },
          start,
          t0,
        ),
      ...(pageStrays === undefined ? {} : { pageStrays: () => pageStrays(sql) }),
      checks: {
        imagesMissing: (options: { readonly maxTimeMS: number }) => namespacesWithoutImages(mongo, database, options),
        window: (at: OplogTs, options: { readonly archive: boolean; readonly maxTimeMS: number }) =>
          windowCheck(mongo, at, parts.now(), { ...options, ...loopbackMargin }),
      },
      close: closeAll,
    };
  } catch (error) {
    // The original error is the one worth reporting; a failed close of a
    // client that never connected adds nothing to it.
    await closeAll();
    throw error;
  }
}

export interface ProbeParts {
  readonly sql: SqlClient;
  readonly registry: TransformRegistry;
  /** The applier's source check of a rebuilt post-image; the probe checks it too. */
  readonly images?: SourceImageReader;
  /** Opens the change stream; the probe ends it through `signal` and by leaving the iteration. */
  stream(start: StreamStart, options: { readonly signal: AbortSignal }): AsyncIterable<StreamBatch>;
  /**
   * The same specs and sink the run's applier uses. The probe's transaction
   * rolls back, so the sink may write only through the `tx` it is given.
   */
  readonly ownership?: ForwardOwnership;
  /**
   * The most batches read while no group is open (30). While one is open
   * the probe reads on until it closes or the grouper's own limits refuse
   * it, as the run loop would.
   */
  readonly maxBatches?: number;
  /** The same withheld-event hook the run's grouper uses. */
  readonly withhold?: (change: BridgeChange) => boolean;
}

const PROBE_MAX_BATCHES = 30;

/** Thrown to roll the probe's transaction back once the group has applied. */
class ProbeRollback extends Error {
  constructor() {
    super("probe-rollback");
    this.name = "ProbeRollback";
  }
}

/**
 * The clear-halt probe: opens the stream at the stored start, reads batches
 * into a new Grouper(t0) until one closes a group, and applies that first
 * group with the bridge's own applier (with the same source check of a
 * rebuilt post-image). It gives up after 30 batches only while no group is
 * open: a group the grouper still holds is read to its end, because the run
 * loop would apply it and a probe that could not would never clear its halt.
 * Nothing it writes survives:
 *
 * - The applier's transaction first runs `UPDATE sync.checkpoint SET state =
 *   'STREAMING' WHERE state = 'HALTED'`, because the applier advances the
 *   token only on a STREAMING row. No HALTED row means the halt changed
 *   (code halt-changed).
 * - Once the applier's own work has finished, the probe records that and
 *   throws a rollback sentinel, so the transaction, and with it the rows,
 *   raw.docs, the token, the history row and the state, roll back.
 * - The applier wraps whatever escapes its transaction, the sentinel
 *   included, in a HaltError, so success is judged by the recorded flag,
 *   never by the error. Without the flag the HaltError is the real failure.
 *
 * The stream is always aborted. A stream or capture failure becomes a
 * value-free code, with `reseed` for the plan §7.3 server triggers.
 */
export async function probeHalt(parts: ProbeParts, start: StreamStart, t0: OplogTs): Promise<ProbeResult> {
  const controller = new AbortController();
  const maxBatches = parts.maxBatches ?? PROBE_MAX_BATCHES;
  try {
    const grouper = new Grouper({
      t0,
      ...(parts.withhold === undefined ? {} : { withhold: parts.withhold }),
    });
    let group: TxnGroup | null = null;
    let batches = 0;
    for await (const batch of parts.stream(start, { signal: controller.signal })) {
      batches += 1;
      group = grouper.push(batch)[0] ?? null;
      if (group !== null || (batches >= maxBatches && !grouper.open)) break;
    }
    if (group === null) return { ok: true, applied: false };

    let applied = false;
    const rollback = new ProbeRollback();
    const probeSql: SqlClient = {
      query: (text, params) => parts.sql.query(text, params),
      transaction: (fn) =>
        parts.sql.transaction(async (tx) => {
          const reopened = await tx.query(
            "UPDATE sync.checkpoint SET state = 'STREAMING' WHERE id = 1 AND state = 'HALTED' RETURNING id",
          );
          if (reopened.rows.length !== 1) throw new StoreError("halt-changed");
          await fn(tx);
          applied = true;
          throw rollback;
        }),
    };
    try {
      await createApplier({
        sql: probeSql,
        registry: parts.registry,
        ...(parts.images === undefined ? {} : { images: parts.images }),
        ...(parts.ownership === undefined ? {} : { ownership: parts.ownership }),
      }).apply(group);
    } catch (error) {
      if (applied) return { ok: true, applied: true };
      const { code, reseed } = classifyError(error);
      return { ok: false, code, reseed };
    }
    // The transaction cannot commit: the sentinel always ends it.
    throw new Error("the probe transaction committed");
  } catch (error) {
    const { code, reseed } = classifyError(error);
    return { ok: false, code, reseed };
  } finally {
    controller.abort();
  }
}
