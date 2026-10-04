// `export-evidence` (#3020 S4): the exit codes, nothing written on a refusal
// or failure, and no credential on stdout or stderr. The bridge's store is
// in-process PGlite and the source is a fake collection lister; every value
// is synthetic.

import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { PGlite } from "@electric-sql/pglite";

import { evaluateD4Exit, parseEvidenceFile, readEvidence } from "../../../scripts/migration/d4-exit-status.mjs";
import type { BridgeConfig } from "../src/config.ts";
import type { CollectionLister } from "../src/evidence/collect.ts";
import { EXPORT_EXIT, exportEvidenceMain, type EvidencePorts, type ExportDeps } from "../src/evidence/cli.ts";
import { SqlError, type SqlClient } from "../src/sql/client.ts";
import { applySyncSchema, createCheckpointStore } from "../src/state/store.ts";
import { START, T0 } from "./support/applier-suite.ts";
import { pgliteSqlClient } from "./support/pglite.ts";

const PASSWORD = "Sentinel-Evidence-Pa55";
const HOST = "sentinel-evidence-host.internal";
const SENTINELS = [PASSWORD, HOST, "sentinel-scan-detail", "sentinel-connect-detail"];
const ENV = {
  SYNC_BRIDGE_MONGO_URI: `mongodb://bridge_cdc:${PASSWORD}@${HOST}:27017/gogocash?replicaSet=rs0`,
  SYNC_BRIDGE_PG_URL: `postgresql://bridge_rw:${PASSWORD}@${HOST}:5432/gogocash?sslmode=verify-full`,
};
const NOW = new Date(Date.UTC(2026, 9, 4, 6, 0, 0));

type Store = "absent" | "no-row" | "STREAMING" | "HALTED" | "RESEED_REQUIRED";

interface RunOptions {
  readonly argv?: (out: string) => readonly string[];
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly store?: Store;
  readonly streamCounts?: boolean;
  readonly connectThrows?: boolean;
  readonly queryThrows?: boolean;
  readonly scanThrows?: boolean;
  /** Prepares the output directory before the run. */
  readonly prepare?: (out: string) => void;
}

interface Run {
  readonly code: number;
  readonly stdout: string;
  readonly stderr: string;
  readonly files: string[];
  readonly read: (name: string) => string;
  readonly connected: BridgeConfig[];
  readonly closed: number;
  /** The tracker's verdict on the dead-letters criterion over the directory after the run. */
  readonly deadLetters: { status: string; reason: string };
}

const LISTER: CollectionLister = {
  listCollections: () => ({
    toArray: async () => [
      { name: "with_images", options: { changeStreamPreAndPostImages: { enabled: true } } },
      { name: "no_images", options: {} },
      { name: "images_off", options: { changeStreamPreAndPostImages: { enabled: false } } },
      { name: "system.views", options: {} },
    ],
  }),
};

async function prepareStore(sql: SqlClient, store: Store, streamCounts: boolean): Promise<void> {
  if (store === "absent") return;
  await applySyncSchema(sql);
  if (store === "no-row") return;
  const checkpoint = createCheckpointStore(sql);
  await checkpoint.init({ startAt: START, t0: T0 });
  if (streamCounts) {
    await sql.query(
      `INSERT INTO sync.stream_counts (ns, op, events) VALUES
         ('gogocash.users', 'insert', 3), ('gogocash.users', 'update', 9),
         ('gogocash.wallets', 'delete', 1), ('gogocash.bad name', 'insert', 1)`,
    );
    await sql.query(
      "INSERT INTO sync.unmapped_events (ns, operation_type, cluster_time, token) VALUES ('gogocash.users', 'create', 1, '\\x00')",
    );
  }
  if (store === "HALTED") await checkpoint.markHalted("sql-error");
  if (store === "RESEED_REQUIRED") await checkpoint.markReseedRequired("ChangeStreamHistoryLost");
}

async function runExport(options: RunOptions = {}): Promise<Run> {
  const out = mkdtempSync(join(tmpdir(), "sync-bridge-export-"));
  // Created on connect only, so a refusal before connect costs no database.
  let db: PGlite | null = null;
  const connected: BridgeConfig[] = [];
  let closed = 0;
  let stdout = "";
  let stderr = "";
  try {
    options.prepare?.(out);
    const sqlOf = async (): Promise<SqlClient> => {
      if (options.queryThrows) {
        return {
          query: async () => {
            throw new SqlError("42501");
          },
          transaction: async () => {
            throw new SqlError("42501");
          },
        };
      }
      db = new PGlite();
      const base = pgliteSqlClient(db);
      await prepareStore(base, options.store ?? "STREAMING", options.streamCounts ?? true);
      return base;
    };
    const lister: CollectionLister = options.scanThrows
      ? {
          listCollections: () => ({
            toArray: async () => {
              throw new Error(`sentinel-scan-detail ${HOST}`);
            },
          }),
        }
      : LISTER;
    const deps: ExportDeps = {
      env: options.env ?? ENV,
      stdout: { write: (chunk: string) => (stdout += chunk) },
      stderr: { write: (chunk: string) => (stderr += chunk) },
      now: () => NOW,
      connect: async (config): Promise<EvidencePorts> => {
        connected.push(config);
        if (options.connectThrows) throw new Error(`sentinel-connect-detail ${PASSWORD}`);
        return {
          sql: await sqlOf(),
          db: lister,
          close: async () => {
            closed += 1;
          },
        };
      },
    };
    const argv = options.argv?.(out) ?? ["--environment", "preview", "--out", out];
    const code = await exportEvidenceMain(argv, deps);
    const files = readdirSync(out).sort();
    const contents = new Map(files.map((name) => [name, readFileSync(join(out, name), "utf8")]));
    const verdict = evaluateD4Exit({
      environment: "preview",
      ledger: null,
      evidence: readEvidence({ dir: out }),
      coverageMin: 1,
      expectedCollections: [],
      lastApply: null,
      now: NOW.getTime(),
    }) as { criteria: Array<{ id: string; status: string; reason: string }> };
    const deadLetters = verdict.criteria.find((item) => item.id === "dead-letters")!;
    const all = `${stdout}${stderr}`;
    for (const sentinel of [...SENTINELS, out]) {
      assert.ok(!all.includes(sentinel), "a credential, error detail or path reached the output");
    }
    return {
      code,
      stdout,
      stderr,
      files,
      read: (name) => contents.get(name)!,
      connected,
      closed,
      deadLetters: { status: deadLetters.status, reason: deadLetters.reason },
    };
  } finally {
    await (db as PGlite | null)?.close();
    chmodSync(out, 0o700);
    rmSync(out, { recursive: true, force: true });
  }
}

test("exit 0: both files written as the tracker reads them, value-free output, the ports closed", async () => {
  const run = await runExport();
  assert.equal(run.code, EXPORT_EXIT.OK);
  assert.deepEqual(run.files, ["bridge-metrics-preview.json", "coverage-stream-preview.json"]);
  assert.equal(run.connected.length, 1);
  assert.equal(run.connected[0]!.command, "run");
  assert.equal(run.connected[0]!.mongo.database, "gogocash");
  assert.equal(run.closed, 1);

  const metrics = parseEvidenceFile(run.read("bridge-metrics-preview.json"));
  assert.deepEqual(metrics, {
    kind: "bridgeMetrics",
    record: {
      schema: "d4-bridge-metrics/v1",
      environment: "preview",
      exported_at: "2026-10-04T06:00:00.000Z",
      dead_letters: 0,
      namespaces_without_images: 2,
      unresolved_unmapped_events: 1,
    },
  });
  const coverage = parseEvidenceFile(run.read("coverage-stream-preview.json"));
  assert.deepEqual(coverage, {
    kind: "coverage",
    record: {
      schema: "d4-coverage/v1",
      environment: "preview",
      source: "stream",
      collections: [
        { collection: "users", insert: 3, update: 9, replace: 0, delete: 0 },
        { collection: "wallets", insert: 0, update: 0, replace: 0, delete: 1 },
      ],
    },
  });
  assert.match(run.stdout, /bridge-metrics-preview\.json/);
  assert.match(run.stdout, /coverage-stream-preview\.json: 2 collections, 1 namespace skipped/);
  assert.equal(run.stderr, "");
});

test("exit 0 on a HALTED store: the halted group is the one dead letter", async () => {
  const run = await runExport({ store: "HALTED", argv: (out) => ["--out", out, "--environment", "production"] });
  assert.equal(run.code, EXPORT_EXIT.OK);
  const metrics = parseEvidenceFile(run.read("bridge-metrics-production.json"));
  assert.equal(metrics.kind, "bridgeMetrics");
  assert.ok("record" in metrics);
  assert.equal(metrics.record.dead_letters, 1);
  assert.match(run.stdout, /HALTED/);
});

test("exit 0 replaces an earlier export rather than adding a second coverage file", async () => {
  const run = await runExport({
    prepare: (out) => writeFileSync(join(out, "coverage-stream-preview.json"), "{\"stale\":true}"),
  });
  assert.equal(run.code, EXPORT_EXIT.OK);
  assert.deepEqual(run.files, ["bridge-metrics-preview.json", "coverage-stream-preview.json"]);
  assert.equal(parseEvidenceFile(run.read("coverage-stream-preview.json")).kind, "coverage");
});

/** An earlier export, from an hour before NOW, while the store was STREAMING. */
function staleMetrics(out: string): void {
  writeFileSync(
    join(out, "bridge-metrics-preview.json"),
    JSON.stringify({
      schema: "d4-bridge-metrics/v1",
      environment: "preview",
      exported_at: "2026-10-04T05:00:00.000Z",
      dead_letters: 0,
      namespaces_without_images: 0,
      unresolved_unmapped_events: 0,
    }),
  );
}

test("exit 3: RESEED_REQUIRED still replaces the metrics with one dead letter, so the tracker reads NOT_MET", async () => {
  const run = await runExport({ store: "RESEED_REQUIRED", prepare: staleMetrics });
  assert.equal(run.code, EXPORT_EXIT.RESEED_REQUIRED);
  assert.deepEqual(run.files, ["bridge-metrics-preview.json", "coverage-stream-preview.json"]);
  const metrics = parseEvidenceFile(run.read("bridge-metrics-preview.json"));
  assert.ok(metrics.kind === "bridgeMetrics" && "record" in metrics);
  assert.equal(metrics.record.dead_letters, 1);
  assert.equal(metrics.record.exported_at, NOW.toISOString());
  assert.deepEqual(run.deadLetters, { status: "NOT_MET", reason: "nonzero" });
  assert.match(run.stderr, /RESEED_REQUIRED/);
  assert.equal(run.closed, 1);
});

test("exit 4 on a store that is not STREAMING removes the earlier metrics, so no stale zero survives", async () => {
  for (const store of ["HALTED", "RESEED_REQUIRED"] as const) {
    const run = await runExport({ store, scanThrows: true, prepare: staleMetrics });
    assert.equal(run.code, EXPORT_EXIT.FAILED, store);
    assert.deepEqual(run.files, [], store);
    assert.match(run.stderr, /scan-failed/);
    assert.match(run.stderr, /removed the earlier bridge-metrics-preview\.json/);
    assert.equal(run.deadLetters.status, "NOT_MET", store);
  }
  // A STREAMING store keeps it: the earlier export was true, and the tracker ages it out after 24 h.
  const streaming = await runExport({ scanThrows: true, prepare: staleMetrics });
  assert.equal(streaming.code, EXPORT_EXIT.FAILED);
  assert.deepEqual(streaming.files, ["bridge-metrics-preview.json"]);
});

test("exit 5: a store that was never initialised writes nothing", async () => {
  for (const store of ["absent", "no-row"] as const) {
    const run = await runExport({ store });
    assert.equal(run.code, EXPORT_EXIT.NOT_INITIALISED, store);
    assert.deepEqual(run.files, [], store);
    assert.match(run.stderr, /not initialised/);
    assert.equal(run.closed, 1);
  }
});

test("exit 4: a connect, query, scan or write failure writes nothing and prints no detail", async () => {
  const connect = await runExport({ connectThrows: true });
  assert.equal(connect.code, EXPORT_EXIT.FAILED);
  assert.deepEqual(connect.files, []);
  assert.match(connect.stderr, /connect-failed/);
  assert.equal(connect.closed, 0);

  const query = await runExport({ queryThrows: true });
  assert.equal(query.code, EXPORT_EXIT.FAILED);
  assert.deepEqual(query.files, []);
  assert.match(query.stderr, /query-failed \(sql-error 42501\)/);
  assert.equal(query.closed, 1);

  const scan = await runExport({ scanThrows: true });
  assert.equal(scan.code, EXPORT_EXIT.FAILED);
  assert.deepEqual(scan.files, []);
  assert.match(scan.stderr, /scan-failed/);
  assert.equal(scan.closed, 1);

  // A directory the exporter cannot write into.
  const write = await runExport({ prepare: (out) => chmodSync(out, 0o500) });
  assert.equal(write.code, EXPORT_EXIT.FAILED);
  assert.deepEqual(write.files, []);
  assert.match(write.stderr, /write-failed/);
});

test("exit 2: usage and configuration refusals connect to nothing and write nothing", async () => {
  const cases: Array<{ argv?: (out: string) => readonly string[]; env?: Record<string, string | undefined>; code: RegExp }> = [
    { argv: () => [], code: /USAGE/ },
    { argv: (out) => ["--out", out], code: /USAGE/ },
    { argv: () => ["--environment", "preview"], code: /USAGE/ },
    { argv: (out) => ["--environment", "staging", "--out", out], code: /USAGE/ },
    { argv: (out) => ["--environment", "preview", "--environment", "preview", "--out", out], code: /USAGE/ },
    { argv: (out) => ["--environment", "preview", "--out", out, "--extra"], code: /USAGE/ },
    { argv: (out) => ["run", "--environment", "preview", "--out", out], code: /USAGE/ },
    { argv: () => ["--environment", "preview", "--out"], code: /USAGE/ },
    { argv: (out) => ["--environment", "preview", "--out", join(out, "missing")], code: /OUT_DIR_INVALID/ },
    { argv: (out) => ["--environment", "preview", "--out", join(out, "a-file")], code: /OUT_DIR_INVALID/ },
    // A connection string in argv is refused before anything else, unechoed.
    { argv: (out) => ["--environment", "preview", "--out", out, ENV.SYNC_BRIDGE_PG_URL], code: /USAGE/ },
    { argv: () => ["--environment", "preview", "--out", ENV.SYNC_BRIDGE_MONGO_URI], code: /USAGE/ },
    { env: { SYNC_BRIDGE_MONGO_URI: ENV.SYNC_BRIDGE_MONGO_URI }, code: /PG_URL_MISSING/ },
    { env: { ...ENV, SYNC_BRIDGE_MONGO_URI: `mongodb://u:${PASSWORD}@${HOST}/admin` }, code: /MONGO_URI_SERVER_DATABASE/ },
    { env: { ...ENV, NODE_TLS_REJECT_UNAUTHORIZED: "0" }, code: /PG_TLS_VERIFY_DISABLED/ },
  ];
  for (const { argv, env, code } of cases) {
    const run = await runExport({
      ...(argv === undefined ? {} : { argv }),
      ...(env === undefined ? {} : { env }),
      prepare: (out) => writeFileSync(join(out, "a-file"), ""),
    });
    assert.equal(run.code, EXPORT_EXIT.USAGE, String(code));
    assert.match(run.stderr, code);
    assert.deepEqual(run.connected, []);
    assert.deepEqual(run.files, ["a-file"]);
    assert.equal(run.stdout, "");
  }
});
