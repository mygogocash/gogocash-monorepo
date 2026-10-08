// The nightly runner (#3017 K9): src/service/runner.ts and src/service/r2.ts.
//
// Every night is real from the archive on: main() runs in process on the
// synthetic night of test/support/night-fixture.ts, over PGlite (the
// local-snapshot stand-in) instead of Postgres. Only the object store, the
// clock and the dead-man are fakes, so these tests pin the runner's own
// behaviour: which key it picks, the bounded WAIT retry, the record it writes,
// the one ping, and that the archive is gone on every path. The aws-cli store
// is driven against a fake `aws` executable. Synthetic data and keys only.

import assert from "node:assert/strict";
import { createHash, generateKeyPairSync } from "node:crypto";
import { chmodSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, afterEach, beforeEach, test } from "node:test";

import { awsCliObjectStore, R2Error, r2ConfigFromEnv, type ObjectStore } from "../src/service/r2.ts";
import { runnerConfigFromEnv } from "../src/service/config.ts";
import { mainEnvOf, retrySleepMs, runNightly } from "../src/service/runner.ts";
import {
  ARCHIVE_LABEL,
  DATABASE,
  nextGroupSql,
  nightFixture,
  runSqlScript,
  snapshotStandIn,
  SNAPSHOT_ID,
  type NightFixture,
} from "./support/night-fixture.ts";
import { writeKeyFile, writeRegister } from "./support/disposition.ts";
import { pgliteConnection } from "./support/pglite.ts";

const NIGHT = "2026-10-02";
const keyAt = (night: string, time: string, label = ARCHIVE_LABEL) => `mongo/${label}-${night}T${time}Z.archive.gz`;
const NEWEST = keyAt(NIGHT, "171500");
const MANIFEST_PREFIX = "compare/canary/";
const manifestKey = (night: string) => `${MANIFEST_PREFIX}${night}.manifest.json`;
const signatureKey = (night: string) => `${MANIFEST_PREFIX}${night}.manifest.sig`;
const MANIFEST_KEY = manifestKey(NIGHT);
const SIGNATURE_KEY = signatureKey(NIGHT);
// The startup guard accepts it; nothing connects to it (connect is PGlite).
const PG_URL = "postgres://u:SENTINEL_PW@127.0.0.1:1/db?sslmode=verify-full";
const DEADMAN_URL = "https://deadman.invalid/SENTINEL_TOKEN";
/** 21:00 UTC on the night, four hours after the 17:00 UTC backup. */
const START_MS = Date.parse(`${NIGHT}T21:00:00.000Z`);

type Conn = Awaited<ReturnType<typeof pgliteConnection>>;

const scratch = mkdtempSync(join(tmpdir(), "service-runner-"));
after(() => rmSync(scratch, { recursive: true, force: true }));

let conn: Conn;
let dir: string;
let workRoot: string;
let publicKeyFile: string;
let connects: number;
let pings: string[];
let sleeps: number[];

beforeEach(async () => {
  dir = mkdtempSync(join(scratch, "case-"));
  workRoot = mkdtempSync(join(dir, "work-"));
  publicKeyFile = join(dir, "canary.pub.pem");
  conn = await pgliteConnection();
  connects = 0;
  pings = [];
  sleeps = [];
});

afterEach(async () => {
  await conn.end();
});

/** Seeds the night and writes its public key; `withNextGroup` adds group 2, an hour old. */
async function seed(night: NightFixture, { withNextGroup = true } = {}): Promise<void> {
  writeFileSync(publicKeyFile, night.publicKeyPem);
  await runSqlScript(conn, night.seedSql);
  if (withNextGroup) await runSqlScript(conn, nextGroupSql(60));
}

/** A canary public key for a run that never reaches the manifest (main checks the key first). */
function writePublicKey(): void {
  writeFileSync(publicKeyFile, generateKeyPairSync("ed25519").publicKey.export({ type: "spki", format: "pem" }).toString());
}

interface FakeStore {
  readonly store: ObjectStore;
  readonly listed: string[];
  readonly fetched: { key: string; destination: string }[];
}

/** An object store holding `objects`; list filters by prefix, as S3 does. */
function fakeStore(objects: ReadonlyMap<string, Uint8Array | string>, extraKeys: readonly string[] = []): FakeStore {
  const listed: string[] = [];
  const fetched: { key: string; destination: string }[] = [];
  const keys = [...extraKeys, ...objects.keys()];
  return {
    listed,
    fetched,
    store: {
      async list(prefix) {
        listed.push(prefix);
        return keys.filter((key) => key.startsWith(prefix));
      },
      async fetch(key, destination) {
        fetched.push({ key, destination });
        const body = objects.get(key);
        if (body === undefined) throw new R2Error("r2-fetch-failed", 1);
        await writeFile(destination, body, { flag: "wx" });
      },
    },
  };
}

/** The night's four objects: the archive and its sidecar, the manifest and its signature. */
function nightObjects(night: NightFixture, sha256File = night.sha256File): Map<string, Uint8Array | string> {
  const date = /-(\d{4}-\d{2}-\d{2})T\d{6}Z\.archive\.gz$/.exec(night.archiveKey)![1]!;
  return new Map<string, Uint8Array | string>([
    [night.archiveKey, night.archive],
    [`${night.archiveKey}.sha256`, sha256File],
    [manifestKey(date), night.manifest],
    [signatureKey(date), night.signature],
  ]);
}

const ENV = (extra: Record<string, string | undefined> = {}): Record<string, string | undefined> => ({
  COMPARE_PROVIDER: "local",
  COMPARE_SNAPSHOT: SNAPSHOT_ID,
  COMPARE_DATABASE: DATABASE,
  COMPARE_ENVIRONMENT: "preview",
  COMPARE_ARCHIVE_LABEL: ARCHIVE_LABEL,
  COMPARE_MANIFEST_PREFIX: MANIFEST_PREFIX,
  COMPARE_PG_URL: PG_URL,
  COMPARE_CANARY_PUBLIC_KEY_FILE: publicKeyFile,
  COMPARE_DEADMAN_URL: DEADMAN_URL,
  ...extra,
});

interface RunResult {
  readonly code: number;
  readonly stdout: string[];
  readonly stderr: string[];
  readonly text: string;
  /** The one record on stdout, parsed. */
  readonly record: Record<string, any> | null;
  /** For each ping, what was already written: stdout lines and COMPARE_EVIDENCE_DIR's files. */
  readonly pingedAfter: readonly { readonly records: number; readonly evidence: readonly string[] | null }[];
}

async function run(
  store: FakeStore | null,
  env: Record<string, string | undefined>,
  {
    argv = [],
    onSleep = async () => {},
    connect = snapshotStandIn(conn, () => (connects += 1)),
    root = workRoot,
  }: {
    argv?: readonly string[];
    onSleep?: (n: number) => Promise<void>;
    connect?: Parameters<typeof runNightly>[2]["connect"];
    root?: string;
  } = {},
): Promise<RunResult> {
  const stdout: string[] = [];
  const stderr: string[] = [];
  const pingedAfter: { records: number; evidence: readonly string[] | null }[] = [];
  let nowMs = START_MS;
  let storeBuilt = 0;
  const code = await runNightly(argv, env, {
    store: () => {
      storeBuilt += 1;
      if (store === null) throw new Error("the store must not be built");
      return store.store;
    },
    clock: {
      nowMs: () => nowMs,
      async sleep(ms) {
        sleeps.push(ms);
        nowMs += ms;
        await onSleep(sleeps.length);
      },
    },
    ping: async (url) => {
      pings.push(url);
      const evidenceDir = env.COMPARE_EVIDENCE_DIR;
      pingedAfter.push({ records: stdout.length, evidence: evidenceDir === undefined ? null : readdirSync(evidenceDir) });
      return "PASS";
    },
    connect,
    workRoot: root,
    io: { stdout: (line) => stdout.push(line), stderr: (line) => stderr.push(line) },
  });
  if (store === null) assert.equal(storeBuilt, 0, "the store was built");
  const text = [...stdout, ...stderr].join("\n");
  for (const secret of ["SENTINEL", workRoot, dir]) {
    assert.ok(!text.includes(secret), `output echoed ${secret === "SENTINEL" ? "a secret" : "a path"}`);
  }
  assert.ok(stdout.length <= 1, `at most one stdout line: ${stdout.join("\n")}`);
  for (const { records } of pingedAfter) assert.equal(records, 1, "the dead-man was pinged before the record");
  return { code, stdout, stderr, text, record: stdout.length === 1 ? JSON.parse(stdout[0]!) : null, pingedAfter };
}

/** Every file the runner fetched is gone, and so is its work directory. */
function assertNothingLeft(store: FakeStore): void {
  assert.ok(store.fetched.length > 0, "the runner fetched something");
  for (const { destination } of store.fetched) assert.equal(existsSync(destination), false, "a fetched file is left behind");
  assert.deepEqual(readdirSync(workRoot), [], "the work directory is left behind");
}

test("picks the newest archive of the night, runs it COUNTING, records once, pings once and removes the archive", async () => {
  const night = nightFixture({ archiveKey: NEWEST });
  await seed(night);
  const store = fakeStore(nightObjects(night), [
    keyAt("2026-10-01", "235959"),
    keyAt(NIGHT, "170000"),
    keyAt(NIGHT, "165959"),
    `${keyAt(NIGHT, "171500")}.meta.json`,
    keyAt(NIGHT, "180000", `${ARCHIVE_LABEL}-other`),
    `mongo/.incoming/${ARCHIVE_LABEL}-${NIGHT}T190000Z.archive.gz`,
  ]);
  const { code, record, text, stderr } = await run(store, ENV());
  assert.equal(code, 0, text);
  assert.deepEqual(store.listed, [`mongo/${ARCHIVE_LABEL}-${NIGHT}T`], "one read-only listing of the night's prefix");
  assert.deepEqual(
    store.fetched.map(({ key }) => key),
    [NEWEST, `${NEWEST}.sha256`, MANIFEST_KEY, SIGNATURE_KEY],
    "the newest key of the night, its sidecar, then the manifest and its signature",
  );
  assert.ok(record);
  assert.equal(record.schema, "migration-compare-nightly/v1");
  assert.equal(record.environment, "preview");
  assert.equal(record.night, NIGHT);
  assert.equal(record.archive_key, NEWEST);
  assert.equal(record.attempts, 1);
  assert.equal(record.exit, 0);
  assert.equal(record.reason, null);
  assert.equal(record.outcome.schema, "migration-compare-night/v1");
  assert.equal(record.outcome.verdict.kind, "COUNTING");
  assert.equal(record.evidence.schema, "d4-compare-night/v1");
  assert.equal(record.evidence.verdict, "EXACT");
  assert.equal(record.evidence.night, NIGHT);
  assert.equal(record.evidence.environment, "preview");
  assert.deepEqual(pings, [DEADMAN_URL], "one ping, after the record");
  assert.equal(connects, 2, "the history read and the compare point");
  assert.ok(stderr.some((line) => line === "migration-compare-nightly: deadman PASS"), text);
  assert.ok(!stderr.some((line) => /deadman not configured/.test(line)), "main does not ping or report the dead-man itself");
  assertNothingLeft(store);
});

test("with COMPARE_REGISTER_FILE the night applies the register and records its sha256", async () => {
  const night = nightFixture({ archiveKey: NEWEST });
  await seed(night);
  const register = writeRegister(dir, "identity.json", [{ path: "synthetic_absent.note", decision: "keep" }]);
  const store = fakeStore(nightObjects(night));
  const { code, record, text } = await run(store, ENV({ COMPARE_REGISTER_FILE: register }));
  assert.equal(code, 0, text);
  assert.equal(record?.outcome.verdict.kind, "COUNTING");
  assert.equal(record?.outcome.report.disposition, "applied");
  assert.equal(
    record?.outcome.disposition_register_sha256,
    createHash("sha256").update(readFileSync(register)).digest("hex"),
  );
  assert.deepEqual(pings, [DEADMAN_URL]);
  assertNothingLeft(store);
});

test("a register with an hmac row and no key is refused before the archive is listed", async () => {
  const night = nightFixture();
  writeFileSync(publicKeyFile, night.publicKeyPem);
  const register = writeRegister(dir, "hmac.json", [{ path: "users.handle", decision: "hmac" }]);
  const store = fakeStore(nightObjects(night));
  const { code, record, text } = await run(store, ENV({ COMPARE_REGISTER_FILE: register }));
  assert.equal(code, 2, text);
  assert.match(text, /COMPARE_HMAC_KEY_FILE: hmac-key-required/);
  assert.deepEqual(store.listed, []);
  assert.deepEqual(store.fetched, []);
  assert.equal(record, null);
  assert.deepEqual(pings, []);
  assert.equal(connects, 0);
});

test("COMPARE_HMAC_KEY_FILE with COMPARE_REGISTER_FILE is allowed: COUNTING, disposition applied", async () => {
  const night = nightFixture({ archiveKey: NEWEST });
  await seed(night);
  const key = writeKeyFile(dir, "ok.key");
  const register = writeRegister(dir, "hmac-ok.json", [{ path: "users.handle", decision: "hmac" }]);
  const store = fakeStore(nightObjects(night));
  const { code, record, text } = await run(
    store,
    ENV({ COMPARE_REGISTER_FILE: register, COMPARE_HMAC_KEY_FILE: key.path }),
  );
  assert.equal(code, 0, text);
  assert.equal(record?.outcome.verdict.kind, "COUNTING");
  assert.equal(record?.outcome.report.disposition, "applied");
  assert.ok(!text.includes(key.hex), "the hmac key was echoed");
  assertNothingLeft(store);
});

test("a sidecar that does not match the archive is refused with no connection, no ping and nothing left", async () => {
  const night = nightFixture();
  await seed(night);
  const store = fakeStore(nightObjects(night, `${"0".repeat(64)}  -\n`));
  const { code, record, text } = await run(store, ENV());
  assert.equal(code, 4, text);
  assert.equal(connects, 0, "nothing connected");
  assert.deepEqual(pings, []);
  assert.ok(record);
  assert.equal(record.exit, 4);
  assert.equal(record.outcome.kind, "refuse");
  assert.equal(record.outcome.reason, "archive-sha-mismatch");
  assert.equal(record.evidence, null, "a refused night has no exit evidence");
  assertNothingLeft(store);
});

test("two WAITs then COUNTING: sleeps for each hint, retries in process on the same files, and pings once", async () => {
  const night = nightFixture();
  await seed(night, { withNextGroup: false });
  const store = fakeStore(nightObjects(night));
  const { code, record, text, stderr } = await run(store, ENV(), {
    async onSleep(n) {
      // After the first WAIT (no group after T0 yet) the bridge applies
      // group 2; after the second (its start is under 5 minutes old) time
      // passes. main reads the real clock, so the row's age moves instead.
      if (n === 1) await runSqlScript(conn, nextGroupSql(1));
      if (n === 2) await conn.query("UPDATE sync.checkpoint_history SET committed_at = now() - interval '60 minutes' WHERE seq = 2");
    },
  });
  assert.equal(code, 0, text);
  assert.equal(sleeps.length, 2, `two sleeps: ${sleeps.join(",")}`);
  assert.equal(sleeps[0], 60_000, "BRIDGE_BEHIND has no hint: the default retry");
  assert.ok(sleeps[1]! > 200_000 && sleeps[1]! <= 240_000, `TOO_RECENT waits for its hint, about 4 minutes: ${sleeps[1]}`);
  assert.ok(stderr.some((line) => line.includes("night WAIT BRIDGE_BEHIND")), text);
  assert.ok(stderr.some((line) => line.includes("night WAIT TOO_RECENT")), text);
  assert.equal(store.fetched.length, 4, "the archive is fetched once, not per attempt");
  assert.ok(record);
  assert.equal(record.attempts, 3);
  assert.equal(record.outcome.verdict.kind, "COUNTING");
  assert.deepEqual(pings, [DEADMAN_URL], "one ping for the night, none for the WAITs");
  assertNothingLeft(store);
});

test("a WAIT that would sleep past the deadline exits 75 without pinging, so the dead-man pages", async () => {
  const night = nightFixture();
  await seed(night, { withNextGroup: false });
  const store = fakeStore(nightObjects(night));
  const { code, record, text } = await run(store, ENV({ COMPARE_WAIT_DEADLINE_SECONDS: "90" }));
  assert.equal(code, 75, text);
  assert.deepEqual(sleeps, [60_000], "the second 60 s sleep would end past the 90 s deadline");
  assert.deepEqual(pings, []);
  assert.ok(record);
  assert.equal(record.attempts, 2);
  assert.equal(record.exit, 75);
  assert.equal(record.reason, "wait-deadline");
  assert.equal(record.outcome.kind, "wait");
  assert.equal(record.evidence, null);
  assert.match(text, /wait-deadline/);
  assertNothingLeft(store);
});

test("the retry sleep is the hint, capped at 15 minutes, 60 s without one and at least 1 s; a deadline of 0 never retries", async () => {
  assert.equal(retrySleepMs(null), 60_000);
  assert.equal(retrySleepMs(240_001), 240_001);
  assert.equal(retrySleepMs(3_600_000), 900_000);
  assert.equal(retrySleepMs(0), 1_000);
  assert.equal(retrySleepMs(Number.NaN), 60_000);
  const night = nightFixture();
  await seed(night, { withNextGroup: false });
  const store = fakeStore(nightObjects(night));
  const { code, record } = await run(store, ENV({ COMPARE_WAIT_DEADLINE_SECONDS: "0" }));
  assert.equal(code, 75);
  assert.deepEqual(sleeps, []);
  assert.equal(record?.attempts, 1);
  assertNothingLeft(store);
});

test("a FAIL night is recorded and pinged, and the archive is gone", async () => {
  const night = nightFixture({ unplannedDiff: true });
  await seed(night);
  const store = fakeStore(nightObjects(night));
  const { code, record, text } = await run(store, ENV());
  assert.equal(code, 1, text);
  assert.ok(record);
  assert.equal(record.outcome.verdict.kind, "FAIL");
  assert.equal(record.evidence.verdict, "DIFF");
  assert.deepEqual(pings, [DEADMAN_URL]);
  assertNothingLeft(store);
});

test("a crash in the night never pings, and the archive is gone", async () => {
  const night = nightFixture();
  await seed(night);
  const store = fakeStore(nightObjects(night));
  const { code, record, text } = await run(store, ENV(), {
    connect: async () => {
      throw new Error("synthetic connect failure");
    },
  });
  assert.equal(code, 70, text);
  assert.match(text, /crash: Error/);
  assert.deepEqual(pings, []);
  assert.ok(record);
  assert.equal(record.exit, 70);
  assert.equal(record.outcome, null, "a crashed night records nothing");
  assertNothingLeft(store);
});

test("a fetch that fails is recorded as r2-fetch-failed: exit 70, no connection, no ping, and the archive already fetched is gone", async () => {
  const night = nightFixture();
  await seed(night);
  // The likeliest real failure: the night's manifest is not uploaded yet.
  const objects = nightObjects(night);
  objects.delete(MANIFEST_KEY);
  const store = fakeStore(objects);
  const { code, record, text } = await run(store, ENV());
  assert.equal(code, 70, text);
  assert.match(text, /crash: fetching the manifest failed: r2-fetch-failed/);
  assert.deepEqual(
    store.fetched.map(({ key }) => key),
    [night.archiveKey, `${night.archiveKey}.sha256`, MANIFEST_KEY],
    "the signature is not fetched after the manifest failed",
  );
  assert.ok(record);
  assert.equal(record.exit, 70);
  assert.equal(record.reason, "r2-fetch-failed");
  assert.equal(record.archive_key, night.archiveKey);
  assert.equal(record.attempts, 0);
  assert.equal(record.outcome, null);
  assert.equal(connects, 0, "nothing connected");
  assert.deepEqual(pings, []);
  assertNothingLeft(store);
});

test("a listing that fails is recorded as r2-list-failed: exit 70, no fetch and no ping", async () => {
  writePublicKey();
  const base = fakeStore(new Map());
  const store: FakeStore = {
    ...base,
    store: {
      ...base.store,
      async list(prefix) {
        base.listed.push(prefix);
        throw new R2Error("r2-list-failed", 255);
      },
    },
  };
  const { code, record, text } = await run(store, ENV());
  assert.equal(code, 70, text);
  assert.match(text, /crash: listing the night's archives failed: r2-list-failed \(exit 255\)/);
  assert.deepEqual(store.listed, [`mongo/${ARCHIVE_LABEL}-${NIGHT}T`]);
  assert.deepEqual(store.fetched, []);
  assert.ok(record);
  assert.equal(record.exit, 70);
  assert.equal(record.reason, "r2-list-failed");
  assert.equal(record.archive_key, null);
  assert.equal(record.outcome, null);
  assert.deepEqual(pings, []);
  assert.deepEqual(readdirSync(workRoot), []);
});

test("a crash in the runner itself records nothing and never pings, and the files already fetched are gone", async () => {
  const night = nightFixture();
  await seed(night);
  const base = fakeStore(nightObjects(night));
  // Not an R2Error: the sidecar is written, then the store throws.
  const store: FakeStore = {
    ...base,
    store: {
      ...base.store,
      async fetch(key, destination) {
        await base.store.fetch(key, destination);
        if (key.endsWith(".sha256")) throw new TypeError("synthetic store crash");
      },
    },
  };
  const { code, record, text } = await run(store, ENV());
  assert.equal(code, 70, text);
  assert.match(text, /migration-compare-nightly: crash: TypeError$/m);
  assert.equal(record, null, "a runner crash writes no record");
  assert.equal(store.fetched.length, 2, "the archive and the sidecar were written");
  assert.equal(connects, 0);
  assert.deepEqual(pings, []);
  assertNothingLeft(store);
});

test("main's environment drops the dead-man URL and the store's credentials, and carries the run id", () => {
  writePublicKey();
  const env = ENV(R2_ENV);
  const mainEnv = mainEnvOf(env, runnerConfigFromEnv(env), NIGHT, START_MS);
  for (const name of [
    "COMPARE_DEADMAN_URL",
    "COMPARE_R2_ACCOUNT_ID",
    "COMPARE_R2_BUCKET",
    "COMPARE_R2_ACCESS_KEY_ID",
    "COMPARE_R2_SECRET_ACCESS_KEY",
  ]) {
    assert.equal(name in mainEnv, false, `${name} reaches main`);
  }
  for (const secret of ["SENTINEL_TOKEN", "SENTINEL_ACCESS_KEY_ID", "SENTINEL_SECRET_ACCESS_KEY"]) {
    assert.ok(!JSON.stringify(mainEnv).includes(secret), `${secret} reaches main`);
  }
  assert.equal(mainEnv.COMPARE_PG_URL, PG_URL);
  assert.equal(mainEnv.COMPARE_CANARY_PUBLIC_KEY_FILE, publicKeyFile);
  assert.equal(mainEnv.COMPARE_SNAPSHOT, SNAPSHOT_ID);
  assert.equal(mainEnv.COMPARE_RUN_ID, `nightly-preview-${NIGHT}-${START_MS}`, "a run id derived per run");
  assert.equal(env.COMPARE_RUN_ID, undefined, "the runner's own environment is unchanged");
  const rerun = { ...env, COMPARE_RUN_ID: "rerun-2026-10-02.1" };
  assert.equal(mainEnvOf(rerun, runnerConfigFromEnv(rerun), NIGHT, START_MS).COMPARE_RUN_ID, "rerun-2026-10-02.1");
});

test("an evidence directory write that fails after the verdict crashes the run: no ping, the archive is gone", async () => {
  const night = nightFixture();
  await seed(night);
  const store = fakeStore(nightObjects(night));
  const { code, text } = await run(store, ENV({ COMPARE_EVIDENCE_DIR: join(dir, "absent") }));
  assert.equal(code, 70, text);
  assert.match(text, /crash: /);
  assert.deepEqual(pings, []);
  assertNothingLeft(store);
});

test("with COMPARE_EVIDENCE_DIR the night's exit evidence is written there for the D4 tracker, before the ping", async () => {
  const night = nightFixture();
  await seed(night);
  const store = fakeStore(nightObjects(night));
  const evidenceDir = mkdtempSync(join(dir, "evidence-"));
  const { code, record, text, pingedAfter } = await run(store, ENV({ COMPARE_EVIDENCE_DIR: evidenceDir }));
  assert.equal(code, 0, text);
  assert.deepEqual(readdirSync(evidenceDir), [`compare-night-preview-${NIGHT}.json`]);
  const written = JSON.parse(readFileSync(join(evidenceDir, `compare-night-preview-${NIGHT}.json`), "utf8"));
  assert.deepEqual(written, record?.evidence);
  assert.deepEqual(pings, [DEADMAN_URL]);
  assert.deepEqual(
    pingedAfter,
    [{ records: 1, evidence: [`compare-night-preview-${NIGHT}.json`] }],
    "the evidence file and the record were written before the ping",
  );
});

test("no archive for the night is refused: exit 4, a record, no fetch and no ping", async () => {
  writePublicKey();
  const store = fakeStore(new Map(), [keyAt("2026-10-01", "170000"), `${keyAt(NIGHT, "170000")}.sha256`]);
  const { code, record, text } = await run(store, ENV());
  assert.equal(code, 4, text);
  assert.deepEqual(store.fetched, []);
  assert.deepEqual(pings, []);
  assert.ok(record);
  assert.equal(record.reason, "no-archive");
  assert.equal(record.archive_key, null);
  assert.deepEqual(readdirSync(workRoot), []);
});

test("COMPARE_NIGHT runs another night than the clock's, with that night's manifest", async () => {
  const night = nightFixture({ archiveKey: keyAt("2026-10-01", "170000") });
  await seed(night);
  const store = fakeStore(nightObjects(night), [keyAt(NIGHT, "170000")]);
  const { code, record, text } = await run(store, ENV({ COMPARE_NIGHT: "2026-10-01" }));
  assert.equal(code, 0, text);
  assert.deepEqual(store.listed, [`mongo/${ARCHIVE_LABEL}-2026-10-01T`]);
  assert.deepEqual(
    store.fetched.map(({ key }) => key).slice(2),
    [manifestKey("2026-10-01"), signatureKey("2026-10-01")],
  );
  assert.equal(record?.night, "2026-10-01");
  assert.equal(record?.evidence.night, "2026-10-01");
  assertNothingLeft(store);
});

test("refusals before anything is fetched name a variable or a rule, never a value", async () => {
  const cases: ReadonlyArray<[string, Record<string, string | undefined>, readonly string[], number, RegExp]> = [
    ["an argument", ENV(), [PG_URL], 2, /takes no arguments \(not echoed\)/],
    ["no environment", {}, [], 2, /COMPARE_PROVIDER is not set/],
    [
      "planetscale with a local snapshot still set",
      ENV({ COMPARE_PROVIDER: "planetscale" }),
      [],
      2,
      /COMPARE_SNAPSHOT is only valid with COMPARE_PROVIDER=local/,
    ],
    [
      "planetscale without COMPARE_PLANETSCALE_*",
      ENV({ COMPARE_PROVIDER: "planetscale", COMPARE_SNAPSHOT: undefined }),
      [],
      2,
      /COMPARE_PLANETSCALE_\*: config-missing/,
    ],
    ["an unknown provider", ENV({ COMPARE_PROVIDER: "neon" }), [], 2, /COMPARE_PROVIDER must be local or planetscale/],
    ["no snapshot with local", ENV({ COMPARE_SNAPSHOT: undefined }), [], 2, /COMPARE_SNAPSHOT is not set/],
    ["no database", ENV({ COMPARE_DATABASE: "" }), [], 2, /COMPARE_DATABASE is not set/],
    ["a system database", ENV({ COMPARE_DATABASE: "admin" }), [], 2, /COMPARE_DATABASE is not a user database/],
    ["no environment name", ENV({ COMPARE_ENVIRONMENT: undefined }), [], 2, /COMPARE_ENVIRONMENT is not set/],
    ["another environment", ENV({ COMPARE_ENVIRONMENT: "staging" }), [], 2, /COMPARE_ENVIRONMENT must be preview or production/],
    ["no label", ENV({ COMPARE_ARCHIVE_LABEL: undefined }), [], 2, /COMPARE_ARCHIVE_LABEL is not set/],
    ["a label with a slash", ENV({ COMPARE_ARCHIVE_LABEL: "a/b" }), [], 2, /COMPARE_ARCHIVE_LABEL is not a backup label/],
    ["no manifest prefix", ENV({ COMPARE_MANIFEST_PREFIX: undefined }), [], 2, /COMPARE_MANIFEST_PREFIX is not set/],
    ["a manifest prefix with ..", ENV({ COMPARE_MANIFEST_PREFIX: "a/../b/" }), [], 2, /COMPARE_MANIFEST_PREFIX is not a key prefix/],
    ["a bad night", ENV({ COMPARE_NIGHT: "2026-02-30" }), [], 2, /COMPARE_NIGHT is not a calendar date/],
    ["a bad deadline", ENV({ COMPARE_WAIT_DEADLINE_SECONDS: "1e3" }), [], 2, /COMPARE_WAIT_DEADLINE_SECONDS must be a whole number of seconds/],
    ["a deadline into the next night", ENV({ COMPARE_WAIT_DEADLINE_SECONDS: "72001" }), [], 2, /COMPARE_WAIT_DEADLINE_SECONDS must be at most 72000/],
    ["a relative evidence dir", ENV({ COMPARE_EVIDENCE_DIR: "evidence" }), [], 2, /COMPARE_EVIDENCE_DIR must be an absolute path/],
    ["an http dead-man", ENV({ COMPARE_DEADMAN_URL: "http://deadman.invalid/SENTINEL" }), [], 2, /COMPARE_DEADMAN_URL must be an https URL \(not echoed\)/],
    ["a bad run id", ENV({ COMPARE_RUN_ID: "has space" }), [], 2, /COMPARE_RUN_ID is not 1 to 128/],
  ];
  for (const [name, env, argv, expected, message] of cases) {
    sleeps = [];
    const result = await run(null, env, { argv });
    assert.equal(result.code, expected, `${name}: ${result.text}`);
    assert.match(result.text, message, name);
    assert.equal(result.record, null, `${name}: nothing is recorded`);
    assert.deepEqual(readdirSync(workRoot), [], `${name}: nothing is written`);
  }
  assert.deepEqual(pings, []);
});

test("main's variables are checked with main's own rules before the archive is listed or fetched", async () => {
  const night = nightFixture();
  writeFileSync(publicKeyFile, night.publicKeyPem);
  const notAKey = join(dir, "not-a-key.pem");
  writeFileSync(notAKey, "not a key\n");
  const cases: ReadonlyArray<[string, Record<string, string | undefined>, number, RegExp]> = [
    ["no connection string", { COMPARE_PG_URL: undefined }, 2, /COMPARE_PG_URL is not set/],
    [
      "a connection string without verify-full",
      { COMPARE_PG_URL: "postgres://u:SENTINEL_PW@127.0.0.1:1/db?sslmode=require" },
      2,
      /COMPARE_PG_URL must set sslmode=verify-full/,
    ],
    ["TLS verification switched off", { NODE_TLS_REJECT_UNAUTHORIZED: "0" }, 2, /NODE_TLS_REJECT_UNAUTHORIZED=0 turns off certificate verification/],
    ["no canary public key", { COMPARE_CANARY_PUBLIC_KEY_FILE: undefined }, 2, /COMPARE_CANARY_PUBLIC_KEY_FILE is not set/],
    ["an unreadable canary public key", { COMPARE_CANARY_PUBLIC_KEY_FILE: join(dir, "absent.pem") }, 2, /COMPARE_CANARY_PUBLIC_KEY_FILE cannot be read/],
    ["a canary public key that is not one", { COMPARE_CANARY_PUBLIC_KEY_FILE: notAKey }, 2, /COMPARE_CANARY_PUBLIC_KEY_FILE is not an Ed25519 public key/],
    ["a malformed snapshot id", { COMPARE_SNAPSHOT: "not a snapshot" }, 2, /COMPARE_SNAPSHOT is not a snapshot id \(not echoed\)/],
    ["an HMAC key without a register", { COMPARE_HMAC_KEY_FILE: join(dir, "hmac.key") }, 2, /COMPARE_HMAC_KEY_FILE is set without COMPARE_REGISTER_FILE/],
    ["a register status without a register", { COMPARE_REGISTER_STATUS: "any" }, 2, /COMPARE_REGISTER_STATUS is set without COMPARE_REGISTER_FILE/],
    ["a relative register file", { COMPARE_REGISTER_FILE: "register.json" }, 2, /COMPARE_REGISTER_FILE must be an absolute path/],
    [
      "an enabled fallback",
      { COMPARE_FALLBACK_RECHECK: "1", COMPARE_FALLBACK_LEDGER_ENTRY: "2026-10-05-fallback" },
      4,
      /refused: fallback-not-built/,
    ],
    ["a malformed fallback flag", { COMPARE_FALLBACK_RECHECK: "yes" }, 2, /COMPARE_FALLBACK_RECHECK: flag-invalid/],
  ];
  for (const [name, extra, expected, message] of cases) {
    const store = fakeStore(nightObjects(night));
    const result = await run(store, ENV(extra));
    assert.equal(result.code, expected, `${name}: ${result.text}`);
    assert.match(result.text, message, name);
    assert.deepEqual(store.listed, [], `${name}: nothing is listed`);
    assert.deepEqual(store.fetched, [], `${name}: nothing is fetched`);
    assert.equal(result.record, null, `${name}: nothing is recorded`);
    assert.ok(!result.text.includes(notAKey), `${name}: a path is echoed`);
    assert.deepEqual(readdirSync(workRoot), [], `${name}: nothing is written`);
  }
  assert.equal(connects, 0);
  assert.deepEqual(pings, []);
});

test("a work directory that cannot be made is a crash: exit 70, no record, no fetch and no ping", async () => {
  writePublicKey();
  const store = fakeStore(new Map());
  const { code, record, text } = await run(store, ENV(), { root: join(dir, "absent") });
  assert.equal(code, 70, text);
  assert.match(text, /crash: Error ENOENT/);
  assert.equal(record, null);
  assert.deepEqual(store.listed, []);
  assert.deepEqual(pings, []);
});

test("an object store the environment cannot configure is a usage refusal, naming the variable", async () => {
  writePublicKey();
  const stderr: string[] = [];
  const code = await runNightly([], ENV(), {
    store: (env) => awsCliObjectStore(r2ConfigFromEnv(env)),
    clock: { nowMs: () => START_MS, sleep: async () => {} },
    workRoot,
    io: { stdout: () => assert.fail("nothing is recorded"), stderr: (line) => stderr.push(line) },
  });
  assert.equal(code, 2);
  assert.match(stderr.join("\n"), /COMPARE_R2_ACCOUNT_ID is not set/);
});

// ---------------------------------------------------------------------------
// The aws-cli object store, against a fake `aws`.
// ---------------------------------------------------------------------------

const R2_ENV = {
  COMPARE_R2_ACCOUNT_ID: "0123456789abcdef0123456789abcdef",
  COMPARE_R2_BUCKET: "gogocash-mongo-backups",
  COMPARE_R2_ACCESS_KEY_ID: "SENTINEL_ACCESS_KEY_ID",
  COMPARE_R2_SECRET_ACCESS_KEY: "SENTINEL_SECRET_ACCESS_KEY",
};

/**
 * A fake aws that appends its argv and AWS_* environment to `log` as one
 * JSON line, answers a list with LIST_ANSWER (verbatim), writes FETCHED to a
 * get-object's output file, and fails with the secret on stderr for the
 * bucket "failing-bucket".
 */
function fakeAws(root: string, listAnswer: string): { bin: string; log: string } {
  const bin = join(root, "aws");
  const log = join(root, "aws.log");
  writeFileSync(
    bin,
    [
      "#!/usr/bin/env node",
      'const fs = require("node:fs");',
      "const args = process.argv.slice(2);",
      "const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => k.startsWith('AWS_') || k.startsWith('COMPARE_')));",
      `fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify({ args, env, keys: Object.keys(process.env) }) + "\\n");`,
      'if (args.includes("failing-bucket")) { process.stderr.write("denied " + (process.env.AWS_SECRET_ACCESS_KEY ?? "") + "\\n"); process.exit(255); }',
      `if (args[1] === "list-objects-v2") { process.stdout.write(${JSON.stringify(listAnswer)}); process.exit(0); }`,
      'if (args[1] === "get-object") { fs.writeFileSync(args[args.length - 1], "FETCHED"); process.stdout.write("{}\\n"); process.exit(0); }',
      "process.exit(3);",
      "",
    ].join("\n"),
  );
  chmodSync(bin, 0o755);
  return { bin, log };
}

const logLines = (log: string) =>
  readFileSync(log, "utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line) as { args: string[]; env: Record<string, string>; keys: string[] });

test("r2ConfigFromEnv names a missing or malformed variable and never echoes a value", () => {
  for (const [name, env, message] of [
    ["account", { ...R2_ENV, COMPARE_R2_ACCOUNT_ID: undefined }, /COMPARE_R2_ACCOUNT_ID is not set/],
    ["account shape", { ...R2_ENV, COMPARE_R2_ACCOUNT_ID: "SENTINEL.evil" }, /COMPARE_R2_ACCOUNT_ID is not a Cloudflare account id/],
    ["bucket", { ...R2_ENV, COMPARE_R2_BUCKET: "" }, /COMPARE_R2_BUCKET is not set/],
    ["bucket shape", { ...R2_ENV, COMPARE_R2_BUCKET: "SENTINEL/x" }, /COMPARE_R2_BUCKET is not a bucket name/],
    ["key id", { ...R2_ENV, COMPARE_R2_ACCESS_KEY_ID: undefined }, /COMPARE_R2_ACCESS_KEY_ID is not set/],
    ["secret", { ...R2_ENV, COMPARE_R2_SECRET_ACCESS_KEY: undefined }, /COMPARE_R2_SECRET_ACCESS_KEY is not set/],
    ["secret space", { ...R2_ENV, COMPARE_R2_SECRET_ACCESS_KEY: "SENTINEL x" }, /COMPARE_R2_SECRET_ACCESS_KEY has a space or a control character/],
  ] as const) {
    assert.throws(() => r2ConfigFromEnv(env), (error: Error) => {
      assert.equal(error.name, "ConfigError", name);
      assert.match(error.message, message, name);
      assert.ok(!error.message.includes("SENTINEL"), `${name}: echoed a value`);
      return true;
    });
  }
});

/** aws's whole environment, by name: PATH, the credentials, the endpoint and R2's settings. */
const AWS_CHILD_KEYS = [
  "AWS_ACCESS_KEY_ID",
  "AWS_DEFAULT_REGION",
  "AWS_EC2_METADATA_DISABLED",
  "AWS_ENDPOINT_URL",
  "AWS_MAX_ATTEMPTS",
  "AWS_PAGER",
  "AWS_REQUEST_CHECKSUM_CALCULATION",
  "AWS_RESPONSE_CHECKSUM_VALIDATION",
  "AWS_RETRY_MODE",
  "AWS_SECRET_ACCESS_KEY",
  "PATH",
];

/**
 * The variables the runner's own process holds in production, set on this
 * process for the duration of `body`: the Postgres URL, the dead-man URL,
 * and an unrelated variable an inherited environment would also carry.
 */
async function withProcessSentinels(body: () => Promise<void>): Promise<void> {
  const sentinels: Record<string, string> = {
    COMPARE_PG_URL: "postgres://u:SENTINEL_PW@h/db?sslmode=verify-full",
    COMPARE_DEADMAN_URL: "https://deadman.invalid/SENTINEL_TOKEN",
    SENTINEL_INHERITED: "SENTINEL_INHERITED_VALUE",
  };
  const saved = Object.fromEntries(Object.keys(sentinels).map((name) => [name, process.env[name]]));
  Object.assign(process.env, sentinels);
  try {
    await body();
  } finally {
    for (const [name, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
}

test("the aws-cli store lists and fetches with credentials and endpoint in the child's environment only", async () => {
  const root = mkdtempSync(join(scratch, "aws-"));
  const { bin, log } = fakeAws(root, JSON.stringify(["mongo/a-2026-10-02T170000Z.archive.gz", "mongo/b"]));
  const store = awsCliObjectStore(r2ConfigFromEnv(R2_ENV), { awsBin: bin });
  const destination = join(root, "archive.gz");
  await withProcessSentinels(async () => {
    assert.deepEqual(await store.list("mongo/a-2026-10-02T"), ["mongo/a-2026-10-02T170000Z.archive.gz", "mongo/b"]);
    await store.fetch("mongo/a-2026-10-02T170000Z.archive.gz", destination);
  });
  assert.equal(readFileSync(destination, "utf8"), "FETCHED");
  assert.equal(process.env.COMPARE_PG_URL, undefined, "the sentinels are removed again");

  const [list, fetch] = logLines(log);
  assert.deepEqual(list!.args, [
    "s3api",
    "list-objects-v2",
    "--bucket",
    "gogocash-mongo-backups",
    "--prefix",
    "mongo/a-2026-10-02T",
    "--query",
    "Contents[].Key",
    "--output",
    "json",
  ]);
  assert.deepEqual(fetch!.args, [
    "s3api",
    "get-object",
    "--bucket",
    "gogocash-mongo-backups",
    "--key",
    "mongo/a-2026-10-02T170000Z.archive.gz",
    destination,
  ]);
  for (const call of [list!, fetch!]) {
    assert.ok(!call.args.join(" ").includes("SENTINEL"), "a credential reached argv");
    assert.ok(!call.args.join(" ").includes(R2_ENV.COMPARE_R2_ACCOUNT_ID), "the endpoint reached argv");
    assert.equal(call.env.AWS_ACCESS_KEY_ID, R2_ENV.COMPARE_R2_ACCESS_KEY_ID);
    assert.equal(call.env.AWS_SECRET_ACCESS_KEY, R2_ENV.COMPARE_R2_SECRET_ACCESS_KEY);
    assert.equal(call.env.AWS_ENDPOINT_URL, `https://${R2_ENV.COMPARE_R2_ACCOUNT_ID}.r2.cloudflarestorage.com`);
    assert.equal(call.env.AWS_DEFAULT_REGION, "auto");
    assert.equal(call.env.AWS_REQUEST_CHECKSUM_CALCULATION, "when_required");
    assert.equal(call.env.AWS_RESPONSE_CHECKSUM_VALIDATION, "when_required");
    assert.equal(call.env.AWS_EC2_METADATA_DISABLED, "true");
    // macOS's CoreFoundation sets __CF_USER_TEXT_ENCODING inside the fake
    // aws's own node process when it starts; it is not inherited (the
    // SENTINEL_INHERITED variable above is not), and Linux never sets it.
    const keys = call.keys.filter((key) => key !== "__CF_USER_TEXT_ENCODING").sort();
    assert.deepEqual(keys, AWS_CHILD_KEYS, "aws's environment is exactly PATH and the AWS_* names");
    assert.ok(!JSON.stringify(call).includes("SENTINEL_PW"), "the Postgres URL reached aws");
    assert.ok(!JSON.stringify(call).includes("SENTINEL_TOKEN"), "the dead-man URL reached aws");
    assert.ok(!JSON.stringify(call).includes("SENTINEL_INHERITED"), "this process's environment reached aws");
  }
});

test("the aws-cli store reads an empty listing as no keys and refuses a malformed one", async () => {
  const root = mkdtempSync(join(scratch, "aws-"));
  const empty = awsCliObjectStore(r2ConfigFromEnv(R2_ENV), { awsBin: fakeAws(root, "null\n").bin });
  assert.deepEqual(await empty.list("mongo/"), []);
  const other = mkdtempSync(join(scratch, "aws-"));
  const malformed = awsCliObjectStore(r2ConfigFromEnv(R2_ENV), { awsBin: fakeAws(other, '{"Contents": 1}').bin });
  await assert.rejects(malformed.list("mongo/"), (error: Error) => {
    assert.ok(error instanceof R2Error);
    assert.equal(error.code, "r2-list-invalid");
    return true;
  });
});

test("an aws failure is an R2Error with its exit status, never aws's stderr", async () => {
  const root = mkdtempSync(join(scratch, "aws-"));
  const store = awsCliObjectStore(r2ConfigFromEnv({ ...R2_ENV, COMPARE_R2_BUCKET: "failing-bucket" }), {
    awsBin: fakeAws(root, "[]").bin,
  });
  for (const attempt of [() => store.list("mongo/"), () => store.fetch("mongo/x", join(root, "x"))]) {
    await assert.rejects(attempt(), (error: Error) => {
      assert.ok(error instanceof R2Error);
      assert.match(error.code, /^r2-(?:list|fetch)-failed$/);
      assert.equal(error.status, 255);
      assert.ok(!error.message.includes("SENTINEL"), "aws's stderr reached the error");
      return true;
    });
  }
  assert.equal(existsSync(join(root, "x")), false, "a failed fetch leaves no file");
});
