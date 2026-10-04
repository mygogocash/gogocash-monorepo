// One bridge process for the crash-consistency and soak tests (#3018 C2,
// #3020 S5). It runs main() with the real ports (src/connect.ts connectPorts:
// the real stream, grouper, applier, store and probe) on a replica set and
// either a disposable Postgres or a file-backed PGlite, through the stage
// wrappers of ./stages.ts, and SIGKILLs itself at the armed cut. The kill
// tests and the soak spawn it, kill it (or let it kill itself) and spawn it
// again on the same targets. Modeled on ./kill-child.ts and
// test/rs0/fallback.rs0.test.ts.
//
//   node test/support/stage-child.ts [--kill-at <stage>[:<n>]]
//     [--fault <error|ack-lost|terminate>@<stage>[:<n>]] [--redeliver]
//     [--pause-at <stage>[:<n>]] -- <bridge argv>
//
// --redeliver applies every closed group twice; the second apply must be a
// no-op that reports the same checkpoint_history seq (exit 15 otherwise).
//
// --pause-at stops the process with SIGSTOP at that cut, once, after writing
// `stage-child: paused at <stage>:<n>` to stderr; the parent acts on the
// stopped process (test/e2e/outage.e2e.test.ts stops an engine) and sends
// SIGCONT, and the process goes on from the cut.
//
// The writer lock is the production one: on Postgres its own dedicated
// session (a SIGKILL ends it, so the restarted child takes the lock as soon
// as the server notices), on PGlite the database's one session.
//
// Targets come from the environment, never argv:
//   SYNC_BRIDGE_E2E_MONGO_URI     a loopback replica set URI naming the test database
//   SYNC_BRIDGE_E2E_PGLITE_DIR    a file-backed PGlite directory, or
//   SYNC_BRIDGE_E2E_PG_URL        a disposable Postgres database
//   SYNC_BRIDGE_E2E_ARCHIVE_META  the archive-meta/v1 JSON that `init` reads
//   SYNC_BRIDGE_E2E_UNTIL         "<t>.<i>": end the stream once a group at or
//                                 after that clusterTime is committed (absent:
//                                 stream until killed)
//   SYNC_BRIDGE_E2E_TRACE         a file every cut appends one value-free line to
//   SYNC_BRIDGE_E2E_BATCH_SIZE    the stream's batchSize (default: the bridge's own)
//   SYNC_BRIDGE_E2E_DEADLINE_MS   exit 14 after this long
//   SYNC_BRIDGE_E2E_PAGE_URL      a loopback https paging webhook (./https-stub.ts):
//                                 alerts go there through the real pager
//                                 (src/ops/pager.ts, built by opsFromEnv)
//   SYNC_BRIDGE_E2E_DEADMAN_URL   a loopback https dead-man: the real heartbeat
//                                 (src/ops/deadman.ts) pings it on every beat
//   SYNC_BRIDGE_E2E_DEADMAN_INTERVAL_MS  that heartbeat's least interval
//                                 (default: the bridge's own 60 s)
//   SYNC_BRIDGE_E2E_CONTRACTS_DIR the code contracts the registry reads
//                                 (default: testRegistry()'s)
//
// The ops URLs use test-only names, never SYNC_BRIDGE_PAGE_URL or
// SYNC_BRIDGE_DEADMAN_URL, so a shell that holds a real one cannot page from a
// test, and each must name a loopback host. The child trusts the stub's test
// CA through NODE_EXTRA_CA_CERTS; no certificate check is turned off. With a
// dead-man URL, every heartbeat stop is traced as `heartbeat-stop <n>`.
//
// The pre-open check runs with a 0 s margin, because a replica set minutes
// old holds no 24 h of oplog; everything else is the production composition.
//
// Exit codes: main()'s own (0, 2, 3, 4, 5); 12 a bad invocation; 13 the armed
// kill was never reached (KILL_MISSED); 14 the deadline passed; 15 a
// re-delivered group was not a no-op.

import { appendFileSync } from "node:fs";

import { PGlite } from "@electric-sql/pglite";
import { MongoClient } from "mongodb";

import type { OplogTs } from "../../../../packages/data-model/src/archive/oplog.ts";
import { compareTs } from "../../../../packages/data-model/src/archive/oplog.ts";
import { createTransformRegistry } from "../../src/apply/transform-registry.ts";
import type { TxnGroup } from "../../src/capture/grouper.ts";
import { preOpenCheck } from "../../src/capture/preopen.ts";
import { openChangeStream, type StreamBatch } from "../../src/capture/stream.ts";
import { connectPorts } from "../../src/connect.ts";
import { main, type Ports } from "../../src/main.ts";
import { OpsConfigError, parseCredentialUrl } from "../../src/ops/credential-url.ts";
import { createDeadman } from "../../src/ops/deadman.ts";
import { opsFromEnv, type Ops } from "../../src/ops/from-env.ts";
import type { SqlClient } from "../../src/sql/client.ts";
import { createPgSqlClient, openPgLockSession } from "../../src/sql/pg.ts";
import { createWriterLock, type WriterLock } from "../../src/state/writer-lock.ts";
import { testRegistry } from "./applier-suite.ts";
import { pgliteSqlClient, pgliteWriterLock } from "./pglite.ts";
import { Cuts, KILL_MISSED, parseFaultSpec, parseStageSpec, stagedPorts, stagedSql, type CutsOptions } from "./stages.ts";

type BridgePorts = Ports<StreamBatch, TxnGroup>;

const BAD_INVOCATION = 12;
const DEADLINE = 14;
const NOT_A_NO_OP = 15;
/** Satisfies the config's Postgres URL rules; never connected (the targets below are used instead). */
const CONFIG_PG_URL = "postgresql://bridge_rw@127.0.0.1:5432/gogocash?sslmode=verify-full";

function usage(why: string): never {
  process.stderr.write(`stage-child: ${why}\n`);
  process.exit(BAD_INVOCATION);
}

const args = process.argv.slice(2);
const split = args.indexOf("--");
if (split < 0) usage("missing -- before the bridge argv");
const bridgeArgv = args.slice(split + 1);
const options: { kill?: CutsOptions["kill"]; pause?: CutsOptions["pause"]; fault?: CutsOptions["fault"]; redeliver: boolean } = {
  redeliver: false,
};
for (let k = 0; k < split; k += 1) {
  const flag = args[k]!;
  try {
    if (flag === "--kill-at") options.kill = parseStageSpec(args[++k] ?? "");
    else if (flag === "--pause-at") options.pause = parseStageSpec(args[++k] ?? "");
    else if (flag === "--fault") options.fault = parseFaultSpec(args[++k] ?? "");
    else if (flag === "--redeliver") options.redeliver = true;
    else usage(`unknown flag ${flag}`);
  } catch (error) {
    usage((error as Error).message);
  }
}
const command = bridgeArgv[0];

const env = process.env;
const mongoUri = env.SYNC_BRIDGE_E2E_MONGO_URI ?? usage("SYNC_BRIDGE_E2E_MONGO_URI is not set");
const pgliteDir = env.SYNC_BRIDGE_E2E_PGLITE_DIR;
const pgUrl = env.SYNC_BRIDGE_E2E_PG_URL;
if ((pgliteDir === undefined) === (pgUrl === undefined)) usage("set exactly one of SYNC_BRIDGE_E2E_PGLITE_DIR and SYNC_BRIDGE_E2E_PG_URL");
if (options.fault?.kind === "terminate" && pgliteDir !== undefined) usage("a terminate fault needs a Postgres backend");

function parseTs(text: string): OplogTs {
  const match = /^(\d+)\.(\d+)$/.exec(text);
  if (match === null) usage("SYNC_BRIDGE_E2E_UNTIL is not <t>.<i>");
  return { t: Number(match[1]), i: Number(match[2]) };
}
const until = env.SYNC_BRIDGE_E2E_UNTIL === undefined ? null : parseTs(env.SYNC_BRIDGE_E2E_UNTIL);
const batchSize = env.SYNC_BRIDGE_E2E_BATCH_SIZE === undefined ? undefined : Number(env.SYNC_BRIDGE_E2E_BATCH_SIZE);
const tracePath = env.SYNC_BRIDGE_E2E_TRACE;
const contractsDir = env.SYNC_BRIDGE_E2E_CONTRACTS_DIR;

const LOOPBACK = new Set(["127.0.0.1", "localhost", "[::1]"]);

/** A test-only ops URL, or undefined when unset; refused unless it names a loopback host. Never echoed. */
function loopbackUrl(name: string): string | undefined {
  const raw = env[name];
  if (raw === undefined || raw === "") return undefined;
  let host: string;
  try {
    host = new URL(raw).hostname;
  } catch {
    usage(`${name} is not a URL`);
  }
  if (!LOOPBACK.has(host)) usage(`${name} must name a loopback host`);
  return raw;
}
const pageUrl = loopbackUrl("SYNC_BRIDGE_E2E_PAGE_URL");
const deadmanUrl = loopbackUrl("SYNC_BRIDGE_E2E_DEADMAN_URL");
const deadmanIntervalMs = env.SYNC_BRIDGE_E2E_DEADMAN_INTERVAL_MS === undefined ? undefined : Number(env.SYNC_BRIDGE_E2E_DEADMAN_INTERVAL_MS);
if (deadmanIntervalMs !== undefined && !(Number.isInteger(deadmanIntervalMs) && deadmanIntervalMs > 0)) {
  usage("SYNC_BRIDGE_E2E_DEADMAN_INTERVAL_MS is not a positive integer");
}

if (env.SYNC_BRIDGE_E2E_DEADLINE_MS !== undefined) {
  setTimeout(() => {
    process.stderr.write("stage-child: deadline passed\n");
    process.exit(DEADLINE);
  }, Number(env.SYNC_BRIDGE_E2E_DEADLINE_MS)).unref();
}

// Synchronous, so a line written just before a SIGKILL is never lost.
const trace = tracePath === undefined ? undefined : (line: string) => appendFileSync(tracePath, `${command} ${process.pid} ${line}\n`);
const cuts = new Cuts({
  ...(options.kill === undefined ? {} : { kill: options.kill }),
  ...(options.pause === undefined ? {} : { pause: options.pause }),
  ...(options.fault === undefined ? {} : { fault: options.fault }),
  ...(trace === undefined ? {} : { trace }),
});

/** Value-free lines, as bin/sync-bridge.ts reports them. */
const report = (line: string) => {
  process.stderr.write(`sync-bridge: ${line}\n`);
};

/**
 * The real ops ports on the test URLs: the pager as opsFromEnv builds it, and
 * the dead-man with the interval the test asks for (opsFromEnv's own, 60 s,
 * when it asks for none).
 */
function realOps(): Ops {
  try {
    const ops = opsFromEnv(
      { SYNC_BRIDGE_PAGE_URL: pageUrl, SYNC_BRIDGE_DEADMAN_URL: deadmanIntervalMs === undefined ? deadmanUrl : undefined },
      { fetch: globalThis.fetch, now: () => new Date(), report },
    );
    const url = deadmanIntervalMs === undefined ? null : parseCredentialUrl(deadmanUrl, "deadman");
    if (url === null || deadmanIntervalMs === undefined) return ops;
    const heartbeat = createDeadman({ url, fetch: globalThis.fetch, now: () => performance.now(), minIntervalMs: deadmanIntervalMs, report });
    return { ...ops, heartbeat };
  } catch (error) {
    usage(error instanceof OpsConfigError ? error.code : "the ops URLs were refused");
  }
}
const ops = realOps();
let heartbeatStops = 0;

function baseTargets(): { sql: SqlClient & { end(): Promise<void> }; lock: WriterLock } {
  if (pgUrl !== undefined) {
    return {
      sql: createPgSqlClient({ connectionString: pgUrl, applicationName: "sync-bridge-stage-child" }),
      lock: createWriterLock(() => openPgLockSession({ connectionString: pgUrl, applicationName: "sync-bridge-stage-child-lock" })),
    };
  }
  const db = new PGlite(pgliteDir!);
  return { sql: { ...pgliteSqlClient(db), end: () => db.close() }, lock: pgliteWriterLock(db) };
}

/** The clusterTime of the last group this process committed, or the stored one at start. */
let reached: OplogTs | null = null;
const past = (ts: OplogTs | null) => until !== null && ts !== null && compareTs(ts, until) >= 0;

async function connect(config: Parameters<typeof connectPorts>[0]): Promise<BridgePorts> {
  const mongo = new MongoClient(config.mongo.uri, { serverSelectionTimeoutMS: 10_000 });
  const target = baseTargets();
  const sql = stagedSql(target.sql, cuts, () => command === "run");
  const real: BridgePorts = await connectPorts(config, {
    registry: () => (contractsDir === undefined ? testRegistry() : createTransformRegistry({ contractsDir })),
    targets: () => ({ mongo, sql, lock: target.lock }),
    now: () => new Date(),
  });
  if (command === "run") reached = (await real.store.loadControl())?.resumeAt ?? null;

  const db = mongo.db(config.mongo.database);
  const base: BridgePorts = {
    ...real,
    preOpen: (start, opts) => preOpenCheck(mongo, start, new Date(), { marginSeconds: 0, resumeAt: opts?.resumeAt ?? null }),
    ...(batchSize === undefined ? {} : { stream: (start) => openChangeStream(db, start, { batchSize }) }),
    applier: options.redeliver
      ? {
          apply: async (group) => {
            const first = (await real.applier.apply(group)) as { seq: bigint };
            const again = (await real.applier.apply(group)) as { seq: bigint; upserts: number; deletes: number };
            if (again.seq !== first.seq || again.upserts !== 0 || again.deletes !== 0) {
              process.stderr.write("stage-child: a re-delivered group was applied again\n");
              process.exit(NOT_A_NO_OP);
            }
            return first;
          },
          resumeFrom: (token, epoch) => real.applier.resumeFrom(token, epoch),
        }
      : real.applier,
  };
  const staged = stagedPorts(base, cuts);
  return {
    ...staged,
    applier: {
      apply: async (group) => {
        const outcome = await staged.applier.apply(group);
        reached = group.maxClusterTime;
        return outcome;
      },
      resumeFrom: (token, epoch) => staged.applier.resumeFrom(token, epoch),
    },
    // Ends the stream once the group at UNTIL is committed, so main() returns 0.
    stream: (start) =>
      (async function* () {
        if (past(reached)) return;
        for await (const batch of staged.stream(start)) {
          yield batch;
          if (past(reached)) return;
        }
      })(),
  };
}

const code = await main<StreamBatch, TxnGroup>(bridgeArgv, {
  env: { ...env, SYNC_BRIDGE_MONGO_URI: mongoUri, SYNC_BRIDGE_PG_URL: CONFIG_PG_URL },
  stdout: process.stdout,
  stderr: process.stderr,
  readFile: async () => {
    const meta = env.SYNC_BRIDGE_E2E_ARCHIVE_META;
    if (meta === undefined) throw Object.assign(new Error("no archive meta"), { code: "ENOENT" });
    return meta;
  },
  now: () => new Date(),
  connect,
  ...(ops.alerts === undefined ? {} : { alerts: ops.alerts }),
  heartbeat: {
    beat: () => {
      ops.heartbeat?.beat();
      cuts.port("after-beat");
    },
    stop: () => {
      if (ops.heartbeat === undefined) return;
      heartbeatStops += 1;
      trace?.(`heartbeat-stop ${heartbeatStops}`);
      ops.heartbeat.stop();
    },
  },
});
process.exit(cuts.killArmed ? KILL_MISSED : code);
