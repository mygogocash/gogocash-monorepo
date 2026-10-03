/**
 * Composes the real ports for main() (#3020): the MongoDB client, the Postgres
 * client, the checkpoint store, the capture modules and the applier.
 * bin/sync-bridge.ts passes the real factories; the tests pass fakes.
 *
 * The order keeps a failure from leaving a client open, which would keep the
 * process alive after main() reports its exit code: the transform registry is
 * built first, because it reads files only, then both clients are created,
 * and every step after that runs inside one try that closes both clients
 * before rethrowing.
 *
 * `init` applies the bridge's own schema (CREATE ... IF NOT EXISTS) before the
 * store is read; `run` never runs DDL.
 */
import type { MongoClient } from "mongodb";

import type { OplogTs } from "../../../packages/data-model/src/archive/oplog.ts";
import { createApplier } from "./apply/applier.ts";
import type { TransformRegistry } from "./apply/transform-registry.ts";
import { Grouper } from "./capture/grouper.ts";
import { preOpenCheck } from "./capture/preopen.ts";
import { openChangeStream } from "./capture/stream.ts";
import type { BridgeConfig } from "./config.ts";
import type { StreamStart } from "./main.ts";
import type { SqlClient } from "./sql/client.ts";
import { applySyncSchema, createCheckpointStore } from "./state/store.ts";

export interface Targets {
  /** Created, not yet connected. */
  readonly mongo: MongoClient;
  readonly sql: SqlClient & { end(): Promise<void> };
}

export interface ConnectParts {
  /** Reads the code contracts and builds the transform registry. */
  registry(): TransformRegistry;
  /** Creates both clients without connecting either. */
  targets(config: BridgeConfig): Targets;
  now(): Date;
}

export async function connectPorts(config: BridgeConfig, parts: ConnectParts) {
  const registry = parts.registry();
  const { mongo, sql } = parts.targets(config);
  const closeAll = async () => {
    await Promise.allSettled([mongo.close(), sql.end()]);
  };
  try {
    await mongo.connect();
    if (config.command === "init") await applySyncSchema(sql);
    const db = mongo.db(config.mongo.database);
    return {
      store: createCheckpointStore(sql),
      preOpen: (start: StreamStart) => preOpenCheck(mongo, start, parts.now()),
      stream: (start: StreamStart) => openChangeStream(db, start),
      grouper: (t0: OplogTs) => new Grouper({ t0 }),
      applier: createApplier({ sql, registry }),
      close: closeAll,
    };
  } catch (error) {
    // The original error is the one worth reporting; a failed close of a
    // client that never connected adds nothing to it.
    await closeAll();
    throw error;
  }
}
