// The night end to end on PGlite: the real point selection, seq guard,
// compare, HMAC ids and verdict, with a signed manifest. Only the provider is
// a stand-in (PGlite has one session, so it serves the point directly; the
// snapshot import is the real-Postgres tier's job). Synthetic data, synthetic
// disposition registers and random HMAC keys only.

import assert from "node:assert/strict";
import { generateKeyPairSync, sign } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, beforeEach, test } from "node:test";

import {
  applyDisposition,
  DispositionError,
  parseDispositionRegister,
} from "../../../packages/data-model/src/index.ts";
import {
  ed25519Verifier,
  loadCanaryManifest,
  MANIFEST_FORMAT,
} from "../src/canary/manifest.ts";
import { runCompare } from "../src/compare/run-compare.ts";
import { sqlTargetReader } from "../src/compare/target.ts";
import { loadDisposition } from "../src/disposition.ts";
import { runNight, type NightOutcome } from "../src/night.ts";
import { oplogTsKey, readHistoryWindow } from "../src/point/history.ts";
import type { ComparePointProvider } from "../src/point/provider.ts";
import {
  archiveOf,
  archiveStream,
  clusterTimeOf,
  doc,
  entry,
  int32,
  noopOp,
  objectId,
  seedRawDocs,
  str,
} from "./support/archives.ts";
import { writeKeyFile, writeRegister } from "./support/disposition.ts";
import { applySyncSchema, pgliteConnection } from "./support/pglite.ts";

const OID = Uint8Array.from([0x65, 0x70, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1]);
const OID_HEX = Buffer.from(OID).toString("hex");
const T0 = { t: 200, i: 1 };
const ARCHIVE_KEY = "mongo/gogocash-production-2026-10-02T190000Z.archive.gz";
// 2026-10-03T00:00:00Z, an hour before "now".
const BASE_US = 1_790_985_600_000_000n;
const NOW_US = BASE_US + 3_600_000_000n;

const USER_OID = Uint8Array.from([0x65, 0x71, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1]);
const canaryA = (v: number) => doc(objectId("_id", OID), int32("v", v));
const canaryB = doc(str("_id", "canary-b"), int32("v", 0));
const userAt = (v: number) => doc(objectId("_id", USER_OID), int32("v", v));
const user = userAt(0);
const ARCHIVE = archiveOf(
  [
    { db: "gogocash", collection: "sync_canary", docs: [canaryA(0), canaryB] },
    { db: "gogocash", collection: "users", docs: [user] },
  ],
  [entry(T0.t, T0.i, noopOp())],
);

const { publicKey, privateKey } = generateKeyPairSync("ed25519");
const verifier = ed25519Verifier(publicKey.export({ type: "spki", format: "pem" }).toString());
const MANIFEST_BYTES = new TextEncoder().encode(
  JSON.stringify({
    format: MANIFEST_FORMAT,
    night: "2026-10-02",
    archive_key: ARCHIVE_KEY,
    created_at: "2026-10-02T23:00:00.000Z",
    entries: [
      { ns: "gogocash.sync_canary", id: `objectId:${OID_HEX}`, target: "raw", path: "v", kind: "value" },
      {
        ns: "gogocash.sync_canary",
        id: `string:${Buffer.from("canary-b").toString("hex")}`,
        target: "raw",
        path: "",
        kind: "missing-in-target",
      },
    ],
  }),
);
const SIGNATURE = new TextEncoder().encode(`${sign(null, MANIFEST_BYTES, privateKey).toString("base64")}\n`);

type Conn = Awaited<ReturnType<typeof pgliteConnection>>;
let conn: Conn;
/** No code contracts: every namespace is raw-only. */
let noContracts: string;
/** Registers and key files, kept out of the contracts directory. */
let fixtures: string;

before(async () => {
  noContracts = mkdtempSync(join(tmpdir(), "night-pglite-"));
  fixtures = mkdtempSync(join(tmpdir(), "night-pglite-fixtures-"));
  conn = await pgliteConnection();
  await applySyncSchema(conn);
  for (const [t, at] of [
    [199, BASE_US],
    [201, BASE_US + 10_000_000n],
  ] as const) {
    await conn.query(
      `INSERT INTO sync.checkpoint_history (group_max_cluster_time, resume_token, lsn_before, committed_at)
       VALUES ($1, $2, '0/10'::pg_lsn, to_timestamp(0) + $3::bigint * interval '1 microsecond')`,
      [oplogTsKey({ t, i: 0 }), new Uint8Array([1]), at],
    );
  }
});

beforeEach(async () => {
  await conn.query("TRUNCATE raw.docs");
});

after(async () => {
  await conn.end();
  rmSync(noContracts, { recursive: true, force: true });
  rmSync(fixtures, { recursive: true, force: true });
});

interface NightOptions {
  readonly archive?: Uint8Array;
  readonly dispose?: (ns: string, raw: Uint8Array) => Uint8Array;
}

async function night(
  options: NightOptions = {},
): Promise<{ outcome: NightOutcome; log: string[] }> {
  const log: string[] = [];
  // History row 2 is the next group; restore "to" it by hiding it, as a
  // point-in-time restore before that group would.
  const provider: ComparePointProvider = {
    kind: "local-snapshot",
    async open() {
      await conn.query("BEGIN");
      await conn.query("DELETE FROM sync.checkpoint_history WHERE seq > 1");
      return {
        session: conn,
        label: "pglite",
        async close() {
          await conn.query("ROLLBACK");
        },
      };
    },
  };
  const outcome = await runNight({
    archive: () => archiveStream(options.archive ?? ARCHIVE),
    archiveMeta: async () => ({ sha256: "x", t0: T0 }),
    expectedSha256: async () => "x",
    history: (t0Key) => readHistoryWindow(conn, t0Key),
    provider,
    manifest: (runStartedAtMs) =>
      loadCanaryManifest(MANIFEST_BYTES, SIGNATURE, verifier, {
        night: "2026-10-02",
        archiveKey: ARCHIVE_KEY,
        runStartedAtMs,
        database: "gogocash",
      }),
    compare: (archive, session, t0) =>
      runCompare(archive, sqlTargetReader(session), {
        t0,
        database: "gogocash",
        contractsDir: noContracts,
        ...(options.dispose === undefined ? {} : { dispose: options.dispose }),
      }),
    record: async () => {
      log.push("record");
    },
    ping: async () => {
      log.push("ping");
      return "PASS";
    },
    nowUs: () => NOW_US,
  });
  return { outcome, log };
}

const at = clusterTimeOf(150, 1);

test("the planted canaries, and nothing else, make a COUNTING night", async () => {
  await seedRawDocs(conn, [
    { ns: "gogocash.sync_canary", doc: canaryA(1), clusterTime: at },
    { ns: "gogocash.users", doc: user, clusterTime: at },
  ]);
  const { outcome, log } = await night();
  assert.equal(outcome.kind, "verdict");
  assert.ok(outcome.kind === "verdict");
  assert.deepEqual(outcome.verdict, {
    kind: "COUNTING",
    reasons: [],
    planned: 2,
    found: 2,
    missed: 0,
    unplanned: 0,
    unresolved: 0,
  });
  assert.equal(outcome.expectedSeq, "1");
  assert.deepEqual(log, ["record", "ping"]);
});

test("a real diff beside the canaries is FAIL; a canary the compare missed is VOID", async () => {
  await seedRawDocs(conn, [
    { ns: "gogocash.sync_canary", doc: canaryA(1), clusterTime: at },
    { ns: "gogocash.users", doc: userAt(5), clusterTime: at },
  ]);
  const fail = await night();
  assert.ok(fail.outcome.kind === "verdict");
  assert.equal(fail.outcome.verdict.kind, "FAIL");
  assert.deepEqual(fail.log, ["record", "ping"]);

  await conn.query("TRUNCATE raw.docs");
  await seedRawDocs(conn, [
    { ns: "gogocash.sync_canary", doc: canaryA(0), clusterTime: at },
    { ns: "gogocash.users", doc: user, clusterTime: at },
  ]);
  const missed = await night();
  assert.ok(missed.outcome.kind === "verdict");
  assert.equal(missed.outcome.verdict.kind, "VOID");
  assert.deepEqual(missed.outcome.verdict.reasons, ["missed-canary"]);
  assert.deepEqual(missed.log, ["record"]);
});

// --- The disposition register (#3017 K6) -----------------------------------

const USER_WITH_FIELDS = doc(
  objectId("_id", USER_OID),
  int32("v", 0),
  str("note", "synthetic note"),
  str("handle", "synthetic-handle"),
);
const DISPOSITION_ARCHIVE = archiveOf(
  [
    { db: "gogocash", collection: "sync_canary", docs: [canaryA(0), canaryB] },
    { db: "gogocash", collection: "users", docs: [USER_WITH_FIELDS] },
  ],
  [entry(T0.t, T0.i, noopOp())],
);

/** raw.docs as a bridge with the same register writes it. */
function bridgeWritten(registerFile: string, keyHex: string): Uint8Array {
  const register = parseDispositionRegister(JSON.parse(readFileSync(registerFile, "utf8")));
  return applyDisposition(USER_WITH_FIELDS, register, {
    collection: "users",
    hmacKey: Uint8Array.from(Buffer.from(keyHex, "hex")),
  });
}

test("with the bridge's register applied, disposed raw.docs rows make a COUNTING night", async () => {
  const registerFile = writeRegister(fixtures, "register.json", [
    { path: "users.note", decision: "exclude-from-transform" },
    { path: "users.handle", decision: "hmac" },
  ]);
  const key = writeKeyFile(fixtures, "hmac.key");
  const disposed = bridgeWritten(registerFile, key.hex);
  assert.notDeepEqual(disposed, USER_WITH_FIELDS);
  await seedRawDocs(conn, [
    { ns: "gogocash.sync_canary", doc: canaryA(1), clusterTime: at },
    { ns: "gogocash.users", doc: disposed, clusterTime: at },
  ]);

  const { dispose } = loadDisposition({ registerFile, registerStatus: "signed", hmacKeyFile: key.path });
  const applied = await night({ archive: DISPOSITION_ARCHIVE, dispose });
  assert.ok(applied.outcome.kind === "verdict");
  assert.equal(applied.outcome.verdict.kind, "COUNTING");
  assert.equal(applied.outcome.report.disposition, "applied");
  assert.equal(applied.outcome.report.raw_bytes_differ, 0);
  assert.deepEqual(applied.log, ["record", "ping"]);

  // The same rows without the register: every disposed field is a diff.
  const none = await night({ archive: DISPOSITION_ARCHIVE });
  assert.ok(none.outcome.kind === "verdict");
  assert.equal(none.outcome.verdict.kind, "FAIL");
  assert.ok(none.outcome.verdict.reasons.includes("unplanned-diff"));
  assert.equal(none.outcome.report.disposition, "none");
});

test("a document the register cannot dispose crashes the night: no record, no ping, the point closed", async () => {
  const registerFile = writeRegister(fixtures, "purge.json", [
    { path: "users.note", decision: "purge-before-migrate" },
  ]);
  await seedRawDocs(conn, [
    { ns: "gogocash.sync_canary", doc: canaryA(1), clusterTime: at },
    { ns: "gogocash.users", doc: USER_WITH_FIELDS, clusterTime: at },
  ]);
  const { dispose } = loadDisposition({ registerFile, registerStatus: "signed" });
  let log: string[] = [];
  await assert.rejects(
    async () => {
      log = (await night({ archive: DISPOSITION_ARCHIVE, dispose })).log;
    },
    (error: unknown) => error instanceof DispositionError && error.code === "purged-path-present",
  );
  assert.deepEqual(log, []);
  // The provider rolled back: the hidden history row is back.
  const { rows } = await conn.query<{ n: number }>("SELECT count(*)::int AS n FROM sync.checkpoint_history");
  assert.equal(rows[0]!.n, 2);
});
