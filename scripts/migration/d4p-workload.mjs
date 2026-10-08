#!/usr/bin/env node
/**
 * d4p-workload — drive every (collection x op) cell of the D4-P workload plan
 * against a throwaway replica set and report what a change stream observed
 * (#3014, P3).
 *
 * WHY. The D4-P preview run must show that the bridge saw insert, update,
 * replace and delete on every collection the code reaches. This script is the
 * scripted half of that workload: it writes synthetic documents only, and its
 * coverage report says which cells a change stream actually observed.
 *
 * PLAN. The targets are the committed code contracts with at least one
 * code_ref (packages/db/contracts/code, basis "reachable-from-code-refs"),
 * each times the four ops, `--per-op N` times each (1 to 100, default 1). A
 * contract without code refs is listed as excluded. See
 * lib/workload-plan.mjs.
 *
 * TARGETS. Exactly one of:
 *   --fresh-container   `docker run --rm` of WORKLOAD_IMAGE (tag@sha256 only)
 *                       through the capture-probe harness, under the name
 *                       d4p-workload-<run>-<hex>; rs0 is initiated through
 *                       the driver.
 *   WORKLOAD_MONGO_URI  one loopback node of a replica set, talked to
 *                       directly. `--initiate` runs replSetInitiate on a
 *                       NotYetInitialized node only when its dbPath lies under
 *                       the temp dir, or WORKLOAD_ALLOW_INITIATE names its
 *                       port.
 * A target that is not loopback, not a replica set, or that holds any database
 * other than admin, config, local or d4p_workload_* is refused (exit 4). With
 * no target the run is SKIPPED (exit 0), or exit 3 with
 * WORKLOAD_REQUIRE_MONGO=1.
 *
 * GATED PREVIEW MODE (off by default). `--allow-preview` plus
 * `D4P_WORKLOAD_ALLOW_PREVIEW=1` skips the loopback host check so the
 * founder can aim WORKLOAD_MONGO_URI at mongo-preview for the D4-P sample
 * writes (d4p-run-runbook §3 / §7). The database allow-list is unchanged:
 * only admin, config, local and d4p_workload_* are accepted, so the script
 * still never writes into an application database. Either flag alone is
 * refused (exit 2). `--fresh-container` rejects `--allow-preview`.
 *
 * WRITES. Only to the database d4p_workload_<sanitized run id>
 * (WORKLOAD_RUN_ID, default local-<hex>). A marker insert into `_d4p_marker`
 * opens `db.watch` at its operationTime; then, per collection, perOp
 * insertOne, updateOne ($set), replaceOne and deleteOne; then an end-marker
 * insert, and the stream is read until that event. Every event is reduced at
 * once to { coll, op }; its documentKey and fullDocument are never kept. The
 * database is dropped, and a container this run started is removed, in a
 * finally block.
 *
 * VALUES. The report holds collection names, op names, counts, the run id, the
 * server version and the target label, and is checked by
 * assertCoverageValueFree before it is written (`--out`, mode 0600) or
 * printed. The script never prints a connection string, a document, an id or
 * a server error message; errors are reported by code name.
 *
 * TRACKER EVIDENCE. The D4 exit tracker (d4-exit-status.mjs) ignores the
 * report above; it reads `d4-coverage/v1` files. `--evidence-out <dir>` also
 * writes one, `coverage-workload-preview.json` (environment preview, source
 * workload, each planned collection's observed insert, update, replace and
 * delete counts), mode 0600, into an existing directory this process can
 * write. A file of that name already there is never overwritten: the run is
 * refused (exit 2) before any target is reached. Only a PASS run writes it,
 * so a run with a missing cell or an unexpected event never counts toward the
 * tracker's coverage. It is written before the `--out` report, so a failed
 * evidence write leaves no `--out` report saying PASS for a run that exits 1.
 *
 * PROVENANCE. Despite its labels, the file records this script's own change
 * stream on the throwaway loopback replica set above, never preview and never
 * the bridge. The tracker counts it toward the preview coverage exit, and
 * under `--env production` as preview workload counts topping up production
 * coverage (d4-production-runbook.md §10). Until the founder decides whether
 * production may count a local run's file (#3014), never put it in a
 * production `--evidence` directory.
 *
 * USAGE.
 *   WORKLOAD_MONGO_URI='mongodb://127.0.0.1:27017/?replicaSet=rs0&directConnection=true' \
 *     node scripts/migration/d4p-workload.mjs --initiate --per-op 2 --out "${TMPDIR:-/tmp}/d4p-coverage.json" \
 *     --evidence-out "${TMPDIR:-/tmp}/d4p-evidence"
 *   WORKLOAD_IMAGE='mongo:8.0.28@sha256:…' \
 *     node scripts/migration/d4p-workload.mjs --fresh-container
 *
 * Exit 0 PASS (or SKIPPED with no target), 1 FAIL, 2 usage, 3 no target while
 * required, 4 the target was refused.
 */
import { randomBytes } from "node:crypto";
import { accessSync, chmodSync, constants, existsSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { MongoClient, ObjectId } from "mongodb";

import {
  assertLoopback,
  ensureReplicaSet,
  errorCode,
  startContainer,
  stopContainer,
  stopOnSignal,
} from "./capture-probes/harness.mjs";
import {
  CoverageReportError,
  EVIDENCE_FILE,
  assertCoverageValueFree,
  coverageReport,
  renderCoverageTable,
  tallyEvents,
  workloadEvidence,
} from "./lib/workload-coverage.mjs";
import { buildWorkloadPlan } from "./lib/workload-plan.mjs";
import { loadCodeContracts } from "./lib/writer-map.mjs";

const LOG = "[d4p-workload]";
const USAGE =
  "usage: d4p-workload.mjs [--fresh-container] [--initiate] [--allow-preview] [--per-op N] [--out <file>] [--evidence-out <dir>]";
const IMAGE_REF = /^mongo:\d+\.\d+\.\d+@sha256:[0-9a-f]{64}$/;
const RUN_ID = /^[A-Za-z0-9._-]{1,64}$/;
const PER_OP = /^[1-9]\d{0,2}$/;
const MAX_PER_OP = 100;
const ALLOWED_DATABASES = /^(?:admin|config|local|d4p_workload_[a-z0-9_]+)$/;
const MARKER = "_d4p_marker";
/** A database name has fewer than 64 characters: the prefix is 13. */
const DB_SUFFIX_MAX = 50;
const STREAM_DEADLINE_MS = 90_000;
const CLIENT_OPTIONS = Object.freeze({
  // Talk to the seed only: topology discovery could reach a member that is
  // not loopback.
  directConnection: true,
  serverSelectionTimeoutMS: 30_000,
  appName: "d4p-workload",
});

class WorkloadError extends Error {
  constructor(message, exitCode) {
    super(message);
    this.name = "WorkloadError";
    this.exitCode = exitCode;
  }
}

export function parseArgs(argv) {
  const args = {
    freshContainer: false,
    initiate: false,
    allowPreview: false,
    perOp: 1,
    out: null,
    evidenceOut: null,
  };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--fresh-container") args.freshContainer = true;
    else if (arg === "--initiate") args.initiate = true;
    else if (arg === "--allow-preview") args.allowPreview = true;
    else if (arg === "--per-op" && argv[index + 1]) {
      const value = argv[++index];
      if (!PER_OP.test(value) || Number(value) > MAX_PER_OP) return null;
      args.perOp = Number(value);
    } else if (arg === "--out" && argv[index + 1]) args.out = argv[++index];
    else if (arg === "--evidence-out" && argv[index + 1]) args.evidenceOut = argv[++index];
    else return null;
  }
  return args;
}

/**
 * Preview gate: both `--allow-preview` and D4P_WORKLOAD_ALLOW_PREVIEW=1, or
 * neither. Exactly one is refused. Fresh containers stay loopback-only.
 */
export function previewGateOf(args, env) {
  const envOn = env.D4P_WORKLOAD_ALLOW_PREVIEW === "1";
  if (args.allowPreview && args.freshContainer) {
    throw new WorkloadError("--allow-preview cannot be combined with --fresh-container", 2);
  }
  if (args.allowPreview !== envOn) {
    throw new WorkloadError(
      args.allowPreview
        ? "D4P_WORKLOAD_ALLOW_PREVIEW=1 is required with --allow-preview"
        : "D4P_WORKLOAD_ALLOW_PREVIEW=1 requires --allow-preview",
      2,
    );
  }
  return args.allowPreview;
}

function assertWorkloadLoopback(client) {
  try {
    assertLoopback(client);
  } catch {
    throw new WorkloadError("WORKLOAD_MONGO_URI must name loopback hosts only", 4);
  }
  if (client.options.srvHost) {
    throw new WorkloadError("WORKLOAD_MONGO_URI must not be a mongodb+srv URI", 4);
  }
}

/**
 * Refuse a client whose seeds are not loopback (unless previewGate), or whose
 * server holds any database but admin, config, local and this script's
 * d4p_workload_*.
 */
export async function assertWorkloadThrowaway(client, { previewGate = false } = {}) {
  if (!previewGate) assertWorkloadLoopback(client);
  else if (client.options.srvHost) {
    throw new WorkloadError("WORKLOAD_MONGO_URI must not be a mongodb+srv URI", 4);
  }
  const { databases } = await client
    .db("admin")
    .command({ listDatabases: 1, nameOnly: true })
    .catch((error) => {
      throw new WorkloadError(`cannot list databases (${errorCode(error)})`, 4);
    });
  const foreign = databases.filter((db) => !ALLOWED_DATABASES.test(db.name)).length;
  if (foreign > 0) {
    throw new WorkloadError(`target holds ${foreign} non-workload database(s); refusing`, 4);
  }
}

/**
 * A client for the target. Loopback is required unless previewGate; nothing
 * here opens a connection.
 */
function clientFor(uri, { previewGate = false } = {}) {
  let parsed;
  try {
    parsed = new MongoClient(uri);
  } catch {
    throw new WorkloadError("WORKLOAD_MONGO_URI is not a valid connection string", 2);
  }
  if (!previewGate) assertWorkloadLoopback(parsed);
  else if (parsed.options.srvHost) {
    throw new WorkloadError("WORKLOAD_MONGO_URI must not be a mongodb+srv URI", 4);
  }
  if (parsed.options.hosts.length !== 1) {
    throw new WorkloadError("WORKLOAD_MONGO_URI must name exactly one host", 2);
  }
  return new MongoClient(uri, CLIENT_OPTIONS);
}

/**
 * Refuse an `--evidence-out` that is not an existing directory, that this
 * process cannot create a file in, or that already holds an evidence file,
 * before any target is reached. No message echoes the path.
 */
function assertEvidenceDir(dir) {
  let isDirectory = false;
  try {
    isDirectory = statSync(dir).isDirectory();
  } catch {
    // Reported below without the path.
  }
  if (!isDirectory) throw new WorkloadError("--evidence-out must name an existing directory", 2);
  try {
    // Creating a file needs write and search permission on the directory.
    accessSync(dir, constants.W_OK | constants.X_OK);
  } catch {
    throw new WorkloadError("--evidence-out must name a directory this process can write", 2);
  }
  if (existsSync(join(dir, EVIDENCE_FILE))) {
    throw new WorkloadError(`--evidence-out already holds ${EVIDENCE_FILE}; refusing to overwrite it`, 2);
  }
}

/**
 * Write a PASS report's tracker evidence to `dir/coverage-workload-preview.json`
 * with mode 0600 and return the path. The file is created exclusively, so an
 * earlier file is never replaced (EEXIST). A FAIL report is refused by
 * workloadEvidence before anything is written.
 */
export function writeWorkloadEvidence(dir, report) {
  const evidence = workloadEvidence(report);
  const path = join(dir, EVIDENCE_FILE);
  writeFileSync(path, `${JSON.stringify(evidence, null, 2)}\n`, { mode: 0o600, flag: "wx" });
  // `mode` is subject to the umask; the file is ours, so set it exactly.
  chmodSync(path, 0o600);
  return path;
}

/**
 * Write a checked report's files and return whether the tracker evidence was
 * written: the evidence when `evidenceOut` is set and the report PASSed, then
 * the `--out` report when `out` is set. A FAIL report writes no evidence and
 * is not an error. The evidence goes first, so a failed evidence write
 * (EEXIST after the pre-check, EACCES) leaves no `--out` report saying PASS
 * for a run that exits 1; a failed `--out` write after it leaves the evidence
 * of a run that did PASS.
 */
export function writeReportFiles(report, { out = null, evidenceOut = null } = {}) {
  const wroteEvidence = evidenceOut !== null && report.status === "PASS";
  if (wroteEvidence) writeWorkloadEvidence(evidenceOut, report);
  if (out) {
    writeFileSync(out, `${JSON.stringify(report, null, 2)}\n`, { mode: 0o600 });
    // `mode` applies only when the file is created.
    chmodSync(out, 0o600);
  }
  return wroteEvidence;
}

const workloadDbName = (runId) =>
  `d4p_workload_${runId.toLowerCase().replace(/[^a-z0-9]/g, "_").slice(0, DB_SUFFIX_MAX)}`;

/** A marker insert outside any session; its operationTime opens the stream. */
async function marker(db, id) {
  const reply = await db.command({ insert: MARKER, documents: [{ _id: id }] });
  return reply.operationTime;
}

/** perOp synthetic documents, each inserted, updated, replaced and deleted. */
async function driveCollection(db, collection, perOp) {
  const coll = db.collection(collection);
  const ids = [];
  for (let seq = 1; seq <= perOp; seq += 1) {
    const _id = new ObjectId();
    await coll.insertOne({ _id, d4p_seq: seq });
    ids.push(_id);
  }
  for (const _id of ids) await coll.updateOne({ _id }, { $set: { d4p_step: "updated" } });
  for (const [index, _id] of ids.entries()) {
    await coll.replaceOne({ _id }, { d4p_seq: index + 1, d4p_step: "replaced" });
  }
  for (const _id of ids) await coll.deleteOne({ _id });
}

/**
 * Read the stream until the end marker, reducing each event to { coll, op }
 * as it arrives. The raw event is not retained.
 */
async function readUntil(stream, endId) {
  const events = [];
  const deadline = Date.now() + STREAM_DEADLINE_MS;
  while (Date.now() < deadline) {
    const change = await stream.tryNext();
    if (change === null) continue;
    const coll = typeof change.ns?.coll === "string" ? change.ns.coll : null;
    const op = typeof change.operationType === "string" ? change.operationType : null;
    if (coll === MARKER && op === "insert" && change.documentKey?._id === endId) return events;
    events.push({ coll, op });
  }
  throw new WorkloadError("the change stream did not reach the end marker in time", 1);
}

async function run(argv, env) {
  const args = parseArgs(argv);
  if (!args) {
    console.error(USAGE);
    return 2;
  }
  const runId = env.WORKLOAD_RUN_ID ?? `local-${randomBytes(3).toString("hex")}`;
  if (!RUN_ID.test(runId)) {
    throw new WorkloadError("WORKLOAD_RUN_ID must match [A-Za-z0-9._-]{1,64}", 2);
  }
  if (args.evidenceOut !== null) assertEvidenceDir(args.evidenceOut);
  const previewGate = previewGateOf(args, env);
  let uri;
  if (args.freshContainer) {
    if (!IMAGE_REF.test(env.WORKLOAD_IMAGE ?? "")) {
      throw new WorkloadError("WORKLOAD_IMAGE must be mongo:<x.y.z>@sha256:<digest>", 2);
    }
  } else if (env.WORKLOAD_MONGO_URI) {
    uri = env.WORKLOAD_MONGO_URI;
  } else {
    const required = env.WORKLOAD_REQUIRE_MONGO === "1";
    console.error(
      `${LOG} no target: set WORKLOAD_MONGO_URI or pass --fresh-container${required ? "" : " (SKIPPED)"}`,
    );
    return required ? 3 : 0;
  }

  const contracts = loadCodeContracts();
  const plan = buildWorkloadPlan(contracts, { perOp: args.perOp });
  const collections = [...new Set(plan.cells.map((cell) => cell.collection))];
  const dbName = workloadDbName(runId);

  let container = null;
  let uninstallSignals = () => {};
  let client = null;
  let guarded = false;
  try {
    if (args.freshContainer) {
      const name = `d4p-workload-${runId}-${randomBytes(4).toString("hex")}`.toLowerCase();
      uninstallSignals = stopOnSignal(name);
      container = startContainer(env.WORKLOAD_IMAGE, name);
      uri = `mongodb://127.0.0.1:${container.port}/?directConnection=true`;
    }
    client = clientFor(uri, { previewGate });
    await client.connect();
    const host = client.options.hosts[0];
    const info = await client.db("admin").command({ buildInfo: 1 });
    const serverVersion = /^\d+\.\d+\.\d+/.exec(String(info.version))?.[0];
    if (!serverVersion) throw new WorkloadError("the server version is not x.y.z", 1);
    await ensureReplicaSet(client, {
      initiate: Boolean(container) || args.initiate,
      memberHost: container ? "127.0.0.1:27017" : `${host.host}:${host.port}`,
      ownContainer: Boolean(container),
      port: host.port,
      allowPort: env.WORKLOAD_ALLOW_INITIATE,
    });
    await assertWorkloadThrowaway(client, { previewGate });
    guarded = true;

    const started = Date.now();
    console.error(
      `${LOG} server ${serverVersion}: ${plan.cells.length} cells over ${collections.length} collections, perOp ${plan.perOp}` +
        (previewGate ? " (preview gate)" : ""),
    );
    const db = client.db(dbName);
    const startAtOperationTime = await marker(db, `start-${randomBytes(4).toString("hex")}`);
    const stream = db.watch([], { startAtOperationTime, batchSize: 1000, maxAwaitTimeMS: 500 });
    let events;
    try {
      for (const collection of collections) await driveCollection(db, collection, plan.perOp);
      const endId = `end-${randomBytes(4).toString("hex")}`;
      await marker(db, endId);
      events = await readUntil(stream, endId);
    } finally {
      await stream.close().catch(() => {});
    }

    const report = coverageReport(plan, tallyEvents(events), {
      runId,
      serverVersion,
      target: container ? "fresh-container" : "existing-replica-set",
    });
    assertCoverageValueFree(report, {
      collections: contracts.map((contract) => contract.namespace.collection),
    });
    const wroteEvidence = writeReportFiles(report, args);
    if (args.evidenceOut !== null) {
      console.error(
        wroteEvidence
          ? `${LOG} evidence: wrote ${EVIDENCE_FILE} (d4-coverage/v1, preview, workload)`
          : `${LOG} evidence: none written; only a PASS run writes ${EVIDENCE_FILE}`,
      );
    }
    const { cells, covered, missing, unexpected } = report.totals;
    console.log(renderCoverageTable(report));
    console.log(
      `Coverage ${report.status}: ${covered}/${cells} cells covered, ${missing} missing, ${unexpected} unexpected, ${plan.excluded.length} excluded (run ${runId}, ${report.run.target}, server ${serverVersion})`,
    );
    console.error(`${LOG} ${report.status} in ${Math.round((Date.now() - started) / 100) / 10}s`);
    return report.status === "PASS" ? 0 : 1;
  } finally {
    // Only a target that passed the guard is ever written to or cleaned up.
    if (guarded) {
      await client
        .db(dbName)
        .dropDatabase()
        .catch((error) => {
          console.error(`${LOG} could not drop the workload database (${errorCode(error)})`);
        });
    }
    if (client) await client.close().catch(() => {});
    if (container) stopContainer(container.name);
    uninstallSignals();
  }
}

/** Run the workload; every failure becomes an exit code and a value-free line. */
export async function main(argv, env = process.env) {
  try {
    return await run(argv, env);
  } catch (error) {
    if (error instanceof CoverageReportError) {
      console.error(`${LOG} report refused: ${error.message}`);
      return 1;
    }
    if (Number.isInteger(error?.exitCode)) {
      // WorkloadError, or the harness's own error: both are value-free by
      // construction. The harness names its PROBE_ variables.
      console.error(`${LOG} ${String(error.message).replaceAll("PROBE_", "WORKLOAD_")}`);
      return error.exitCode;
    }
    console.error(`${LOG} failed (${errorCode(error)})`);
    return 1;
  }
}

const invoked = process.argv[1] && realpathSync(process.argv[1]);
if (invoked === realpathSync(fileURLToPath(import.meta.url))) {
  main(process.argv.slice(2), process.env).then((code) => {
    process.exitCode = code;
  });
}
