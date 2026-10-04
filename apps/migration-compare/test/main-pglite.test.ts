// main() end to end on PGlite (#3017 K6): the CLI's own wiring of the
// disposition register into the night, read back from the --out file, so a
// main that stops passing the register to the compare, or stops recording its
// sha256, fails here. Every input is real: the gzip archive, its sha256 file,
// the signed canary manifest, the register export and the HMAC key file.
//
// Only Postgres is a stand-in: main's connect returns a session over one
// PGlite database. PGlite has one session, so it cannot import an exported
// snapshot; the session stands in for the import by hiding the next group's
// history row inside the point's transaction, as a restore before that group
// would (the real import is proven on postgres:17 in
// test/pg/local-snapshot.pg.test.ts). Synthetic data, registers and random
// keys only.

import assert from "node:assert/strict";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, beforeEach, test } from "node:test";

import {
  applyDisposition,
  parseDispositionRegister,
} from "../../../packages/data-model/src/index.ts";
import { MANIFEST_FORMAT } from "../src/canary/manifest.ts";
import { EXIT, main } from "../src/main.ts";
import { oplogTsKey } from "../src/point/history.ts";
import type { PgConnection, SqlParam } from "../src/sql/session.ts";
import {
  archiveOf,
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

const ARCHIVE_KEY = "mongo/gogocash-production-2026-10-02T190000Z.archive.gz";
// The startup guard accepts it; nothing connects to it (connect is PGlite).
const PG_URL = "postgres://u:SENTINEL_PW@127.0.0.1:1/db?sslmode=verify-full";
const SNAPSHOT = "00000003-0000001B-1";

const CANARY_OID = Uint8Array.from([0x65, 0x70, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1]);
const WIDGET_OID = Uint8Array.from([0x65, 0x71, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1]);
const canaryA = (v: number) => doc(objectId("_id", CANARY_OID), int32("v", v));
const canaryB = doc(str("_id", "canary-b"), int32("v", 0));
// A collection with no code contract, so the night is raw-only.
const WIDGET = doc(
  objectId("_id", WIDGET_OID),
  int32("v", 0),
  str("note", "synthetic note"),
  str("handle", "synthetic-handle"),
);
const ARCHIVE = archiveOf(
  [
    { db: "gogocash", collection: "sync_canary", docs: [canaryA(0), canaryB] },
    { db: "gogocash", collection: "synthetic_widgets", docs: [WIDGET] },
  ],
  [entry(200, 1, noopOp())],
);
const MANIFEST = new TextEncoder().encode(
  JSON.stringify({
    format: MANIFEST_FORMAT,
    night: "2026-10-02",
    archive_key: ARCHIVE_KEY,
    created_at: "2026-10-02T23:00:00.000Z",
    entries: [
      {
        ns: "gogocash.sync_canary",
        id: `objectId:${Buffer.from(CANARY_OID).toString("hex")}`,
        target: "raw",
        path: "v",
        kind: "value",
      },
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

type Conn = Awaited<ReturnType<typeof pgliteConnection>>;
let conn: Conn;
let dir: string;
let paths: {
  readonly archive: string;
  readonly sha256: string;
  readonly manifest: string;
  readonly signature: string;
  readonly publicKey: string;
  readonly register: string;
};
let key: { readonly path: string; readonly hex: string };
/** The URL of every connect main made. */
let connects: string[];

before(async () => {
  dir = mkdtempSync(join(tmpdir(), "main-pglite-"));
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  paths = {
    archive: join(dir, "archive.gz"),
    sha256: join(dir, "archive.sha256"),
    manifest: join(dir, "manifest.json"),
    signature: join(dir, "manifest.sig"),
    publicKey: join(dir, "canary.pub.pem"),
    register: writeRegister(dir, "register.json", [
      { path: "synthetic_widgets.note", decision: "exclude-from-transform" },
      { path: "synthetic_widgets.handle", decision: "hmac" },
    ]),
  };
  writeFileSync(paths.archive, ARCHIVE);
  writeFileSync(paths.sha256, `${createHash("sha256").update(ARCHIVE).digest("hex")}  archive.gz\n`);
  writeFileSync(paths.manifest, MANIFEST);
  writeFileSync(paths.signature, `${sign(null, MANIFEST, privateKey).toString("base64")}\n`);
  writeFileSync(paths.publicKey, publicKey.export({ type: "spki", format: "pem" }).toString());
  key = writeKeyFile(dir, "hmac.key");

  conn = await pgliteConnection();
  await applySyncSchema(conn);
  // T0 is {200, 1}: group 1 is at or before it, group 2 is the next group
  // and its start, an hour ago, is the compare point.
  const nowUs = BigInt(Date.now()) * 1000n;
  for (const [t, agoUs] of [
    [199, 7_200_000_000n],
    [201, 3_600_000_000n],
  ] as const) {
    await conn.query(
      `INSERT INTO sync.checkpoint_history (group_max_cluster_time, resume_token, lsn_before, committed_at)
       VALUES ($1, $2, '0/10'::pg_lsn, to_timestamp(0) + $3::bigint * interval '1 microsecond')`,
      [oplogTsKey({ t, i: 0 }), new Uint8Array([1]), nowUs - agoUs],
    );
  }
  // raw.docs as a bridge applying the same register and key wrote it, with
  // the planted canary change.
  const register = parseDispositionRegister(JSON.parse(readFileSync(paths.register, "utf8")));
  const disposed = applyDisposition(WIDGET, register, {
    collection: "synthetic_widgets",
    hmacKey: Uint8Array.from(Buffer.from(key.hex, "hex")),
  });
  assert.notDeepEqual(disposed, WIDGET);
  const at = clusterTimeOf(150, 1);
  await seedRawDocs(conn, [
    { ns: "gogocash.sync_canary", doc: canaryA(1), clusterTime: at },
    { ns: "gogocash.synthetic_widgets", doc: disposed, clusterTime: at },
  ]);
});

beforeEach(() => {
  connects = [];
});

after(async () => {
  await conn.end();
  rmSync(dir, { recursive: true, force: true });
});

/**
 * main's connect: a session over the PGlite database. The local-snapshot
 * provider's BEGIN and SET TRANSACTION SNAPSHOT become a writable BEGIN and
 * the hiding of every group after group 1, undone by the provider's ROLLBACK.
 */
async function connect(url: string): Promise<PgConnection> {
  connects.push(url);
  return {
    query<Row extends Record<string, unknown>>(text: string, params?: readonly SqlParam[]) {
      if (text === "BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY") return conn.query<Row>("BEGIN");
      if (text === `SET TRANSACTION SNAPSHOT '${SNAPSHOT}'`) {
        return conn.query<Row>("DELETE FROM sync.checkpoint_history WHERE seq > 1");
      }
      return conn.query<Row>(text, params);
    },
    // One shared database: the test ends it.
    end: async () => {},
  };
}

const argv = (out: string, extra: readonly string[] = []) => [
  "night",
  "--archive",
  paths.archive,
  "--archive-key",
  ARCHIVE_KEY,
  "--sha256-file",
  paths.sha256,
  "--manifest",
  paths.manifest,
  "--signature",
  paths.signature,
  "--out",
  out,
  "--provider",
  "local",
  "--snapshot",
  SNAPSHOT,
  "--database",
  "gogocash",
  ...extra,
];

const ENV = () => ({ COMPARE_PG_URL: PG_URL, COMPARE_CANARY_PUBLIC_KEY_FILE: paths.publicKey });

async function run(args: readonly string[], env: Record<string, string | undefined>) {
  const stdout: string[] = [];
  const stderr: string[] = [];
  const code = await main(
    args,
    env,
    { stdout: (line) => stdout.push(line), stderr: (line) => stderr.push(line) },
    { connect },
  );
  const text = [...stdout, ...stderr].join("\n");
  assert.ok(!text.includes("SENTINEL"), "output echoed the connection string");
  assert.ok(!text.includes(key.hex), "output echoed the key");
  assert.ok(!text.includes(dir), "output named a path");
  return { code, stdout, stderr, text };
}

const sha256Of = (path: string) => createHash("sha256").update(readFileSync(path)).digest("hex");

test("main applies --register to the night and records the register's sha256 in --out", async () => {
  const out = join(dir, "applied.json");
  const { code, stdout, text } = await run(argv(out, ["--register", paths.register]), {
    ...ENV(),
    COMPARE_HMAC_KEY_FILE: key.path,
  });
  assert.equal(code, EXIT.COUNTING, text);
  // History, then the compare point, each through main's connect.
  assert.deepEqual(connects, [PG_URL, PG_URL]);

  const recorded = readFileSync(out, "utf8");
  assert.deepEqual(stdout, [recorded.trimEnd()]);
  const outcome = JSON.parse(recorded);
  assert.equal(outcome.schema, "migration-compare-night/v1");
  assert.equal(outcome.archive_key, ARCHIVE_KEY);
  assert.equal(outcome.disposition_register_sha256, sha256Of(paths.register));
  assert.equal(outcome.kind, "verdict");
  assert.equal(outcome.verdict.kind, "COUNTING");
  assert.equal(outcome.report.disposition, "applied");
  assert.equal(outcome.report.raw_bytes_differ, 0);
});

test("the same night without --register is FAIL, recording disposition none and a null register sha256", async () => {
  const out = join(dir, "none.json");
  const { code, text } = await run(argv(out), ENV());
  assert.equal(code, EXIT.FAIL, text);
  assert.deepEqual(connects, [PG_URL, PG_URL]);

  const outcome = JSON.parse(readFileSync(out, "utf8"));
  assert.ok(Object.hasOwn(outcome, "disposition_register_sha256"));
  assert.equal(outcome.disposition_register_sha256, null);
  assert.equal(outcome.verdict.kind, "FAIL");
  assert.ok(outcome.verdict.reasons.includes("unplanned-diff"));
  assert.equal(outcome.report.disposition, "none");
});

test("a register with an hmac row and no usable key fails closed: exit 2, no connection, no --out", async () => {
  for (const [name, env, rule] of [
    ["unset", ENV(), /COMPARE_HMAC_KEY_FILE: hmac-key-required/],
    ["empty", { ...ENV(), COMPARE_HMAC_KEY_FILE: "" }, /COMPARE_HMAC_KEY_FILE: hmac-key-required/],
    ["absent", { ...ENV(), COMPARE_HMAC_KEY_FILE: join(dir, "absent.key") }, /COMPARE_HMAC_KEY_FILE: hmac-key-unreadable/],
  ] as const) {
    connects = [];
    const out = join(dir, `no-key-${name}.json`);
    const { code, text } = await run(argv(out, ["--register", paths.register]), env);
    assert.equal(code, EXIT.USAGE, `${name}: ${text}`);
    assert.match(text, rule, name);
    assert.deepEqual(connects, [], `${name}: main connected`);
    assert.equal(existsSync(out), false, `${name}: an outcome was recorded`);
  }
});
