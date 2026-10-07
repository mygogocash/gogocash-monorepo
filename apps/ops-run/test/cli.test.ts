import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { Readable } from "node:stream";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

import { UsageError, parseArgs } from "../src/cli.ts";
import type { DrillEvidenceSource, DrillPass } from "../src/g4.ts";
import { EXIT, createRegistry, main, type Deps } from "../src/main.ts";
import type { Target } from "../src/target.ts";
import type { CheckStep, CommandDocument, CommandReply, DatabaseName, OpsConnection, RegisteredStep, Step } from "../src/types.ts";

const ledgerCheck = (await import(
  new URL("../../../scripts/check-migration-ledger.mjs", import.meta.url).href
)) as { validateEntry(text: string): string[] };

// Spelled out here rather than imported from commands.ts, so a widened
// allowlist there cannot quietly widen what these tests accept as a read.
const READ_ONLY = new Set([
  "listCollections",
  "listDatabases",
  "count",
  "aggregate",
  "find",
  "usersInfo",
  "rolesInfo",
  "getClusterParameter",
  "getParameter",
  "serverStatus",
  "replSetGetStatus",
  "hello",
  "ping",
  "getCmdLineOpts",
]);

const SECRET = "s3cr3t-pa55";
const URI = `mongodb://ops_user:${SECRET}@mongo-b.internal:27017,mongo-a.internal:27017/gogocash?replicaSet=rs0&authSource=admin`;
const NOW = new Date("2026-10-02T12:00:00.000Z");
const DAY = 24 * 60 * 60 * 1000;

interface Sent {
  database: DatabaseName;
  name: string;
  doc: CommandDocument;
}

/** An in-memory stand-in for the target: collections and their pre/post-image flag. */
class FakeMongo {
  readonly sent: Sent[] = [];
  readonly collections = new Map<string, boolean>();
  connects: Array<{ target: Target; appName: string }> = [];
  closed = 0;

  constructor(collections: Record<string, boolean>) {
    for (const [name, enabled] of Object.entries(collections)) this.collections.set(name, enabled);
  }

  connection(): OpsConnection {
    return {
      command: async (database, doc) => this.command(database, doc),
      close: async () => {
        this.closed += 1;
      },
    };
  }

  writes(): Sent[] {
    return this.sent.filter((entry) => !READ_ONLY.has(entry.name));
  }

  private async command(database: DatabaseName, doc: CommandDocument): Promise<CommandReply> {
    const name = Object.keys(doc)[0] ?? "";
    this.sent.push({ database, name, doc });
    switch (name) {
      case "listCollections":
        return {
          ok: 1,
          cursor: {
            firstBatch: [...this.collections].map(([collection, enabled]) => ({
              name: collection,
              type: "collection",
              options: { changeStreamPreAndPostImages: { enabled } },
            })),
          },
        };
      case "collMod":
        this.collections.set(String(doc.collMod), true);
        return { ok: 1 };
      case "ping":
        return { ok: 1 };
      default:
        return { ok: 1 };
    }
  }
}

type ImagesPlan = Array<{ ns: string; enabled: boolean }>;

/** A step shaped like images-on, written against the fake so this suite needs no real step. */
function fakeImagesStep(overrides: Partial<Step<ImagesPlan>> = {}): Step<ImagesPlan> {
  const step: Step<ImagesPlan> = {
    id: "fake-images",
    version: 1,
    summary: "Enable pre- and post-images on every collection (test double)",
    async plan(ctx) {
      const reply = await ctx.db.command("target", { listCollections: 1, nameOnly: false });
      const batch = (reply.cursor as { firstBatch: Array<{ name: string; options: { changeStreamPreAndPostImages: { enabled: boolean } } }> }).firstBatch;
      return batch
        .filter((entry) => !entry.options.changeStreamPreAndPostImages.enabled)
        .map((entry) => ({ ns: `${ctx.database}.${entry.name}`, enabled: true }))
        .sort((a, b) => a.ns.localeCompare(b.ns));
    },
    async apply(ctx, plan) {
      for (const entry of plan) {
        await ctx.db.command("target", {
          collMod: entry.ns.slice(ctx.database.length + 1),
          changeStreamPreAndPostImages: { enabled: true },
        });
      }
    },
    async verify(ctx) {
      const remaining = await step.plan(ctx);
      return { ok: remaining.length === 0, reasons: remaining.map((entry) => `${entry.ns} still disabled`) };
    },
    counts(plan) {
      return { collections_to_enable: plan.length };
    },
    ...overrides,
  };
  return step;
}

function passAgo(ms: number, runId = "drill-run-41"): DrillEvidenceSource {
  return { newestScheduledPass: async (): Promise<DrillPass> => ({ runId, finishedAt: new Date(NOW.getTime() - ms) }) };
}

const NO_PASS: DrillEvidenceSource = { newestScheduledPass: async () => null };

interface RunOptions {
  fake?: FakeMongo;
  steps?: RegisteredStep[];
  env?: Record<string, string | undefined>;
  g4?: DrillEvidenceSource;
  /** A clock for runs that wait; NOW otherwise. */
  now?: () => Date;
  pendingDeletionWait?: Deps["pendingDeletionWait"];
}

async function run(argv: string[], options: RunOptions = {}) {
  const fake = options.fake ?? new FakeMongo({ offers: false, users: false, wallets: true });
  let stdout = "";
  let stderr = "";
  const deps: Deps = {
    connect: async (target, appName) => {
      fake.connects.push({ target, appName });
      return fake.connection();
    },
    g4: options.g4 ?? passAgo(2 * DAY),
    now: options.now ?? (() => NOW),
    env: options.env ?? { OPS_RUN_MONGO_URI: URI },
    steps: createRegistry(options.steps ?? [fakeImagesStep()]),
    stdout: { write: (chunk: string) => (stdout += chunk) },
    stderr: { write: (chunk: string) => (stderr += chunk) },
    stdin: Readable.from([]),
    ...(options.pendingDeletionWait ? { pendingDeletionWait: options.pendingDeletionWait } : {}),
  };
  const code = await main(argv, deps);
  return { code, stdout, stderr, fake };
}

/** A clock that only moves when the run sleeps, and the wait that sleeps on it. */
function fakeClock(timeoutMs = 60_000, intervalMs = 5_000) {
  let at = NOW.getTime();
  const slept: number[] = [];
  return {
    slept,
    now: () => new Date(at),
    wait: {
      timeoutMs,
      intervalMs,
      async sleep(ms: number) {
        slept.push(ms);
        at += ms;
      },
    },
  };
}

/** A pendingDeletions that answers `counts` in turn, then repeats the last. */
function answering(counts: number[]): () => Promise<number> {
  let index = 0;
  return async () => counts[Math.min(index++, counts.length - 1)]!;
}

function digestOf(stdout: string): string {
  const match = /^plan_digest: ([0-9a-f]{16})$/m.exec(stdout);
  assert.ok(match, `no plan_digest line in:\n${stdout}`);
  return match[1]!;
}

const APPLY = ["--apply", "--operator", "kunanon", "--environment", "preview"];
/** The digest inputs apply requires, passed on a dry-run so its digest can confirm that apply. */
const DRY = ["--environment", "preview"];

function assertValueFree(output: string) {
  assert.ok(!output.includes(SECRET), "output must never contain the password");
  assert.doesNotMatch(output, /mongodb:\/\//, "output must never contain the connection string");
  assert.doesNotMatch(output, /ops_user|authSource|replicaSet/, "output must never contain credentials or options");
}

// ---- argv parsing -------------------------------------------------------

test("parseArgs: a bare step id is a dry-run", () => {
  const options = parseArgs(["images-on"]);
  assert.equal(options.stepId, "images-on");
  assert.equal(options.apply, false);
});

test("parseArgs: --dry-run beats --apply in either order", () => {
  assert.equal(parseArgs(["s", "--apply", "--dry-run"]).apply, false);
  assert.equal(parseArgs(["s", "--dry-run", "--apply"]).apply, false);
  assert.equal(parseArgs(["s", "--apply"]).apply, true);
});

test("parseArgs: accepts --flag value and --flag=value", () => {
  const spaced = parseArgs(["s", "--operator", "kunanon", "--environment", "production", "--confirm-plan-digest", "0123456789ABCDEF"]);
  const joined = parseArgs(["s", "--operator=kunanon", "--environment=production", "--confirm-plan-digest=0123456789ABCDEF"]);
  assert.deepEqual(spaced, joined);
  assert.equal(spaced.operator, "kunanon");
  assert.equal(spaced.environment, "production");
  assert.equal(spaced.confirmPlanDigest, "0123456789abcdef");
});

test("parseArgs: refuses unknown, repeated, valueless and malformed flags", () => {
  for (const argv of [
    ["s", "--g4-source", "fake"],
    ["s", "--uri", "x"],
    ["s", "--operator", "a", "--operator", "b"],
    ["s", "--operator"],
    ["s", "--operator", "--apply"],
    ["s", "--operator", "Has Space"],
    ["s", "--operator", "someone@example.com"],
    ["s", "--operator", "x".repeat(65)],
    ["s", "--environment", "staging"],
    ["s", "--confirm-plan-digest", "123"],
    ["s", "--pre-apply-dump", "s3://bucket/key"],
    ["s", "--apply=true"],
    ["s", "other-step"],
    ["--apply"],
    [],
  ]) {
    assert.throws(() => parseArgs(argv), UsageError, JSON.stringify(argv));
  }
});

test("parseArgs: --post-apply is a flag without a value, off by default", () => {
  assert.equal(parseArgs(["s"]).postApply, false);
  assert.equal(parseArgs(["s", "--post-apply"]).postApply, true);
  assert.equal(parseArgs(["s", "--post-apply", "--environment", "preview"]).environment, "preview");
  for (const argv of [["s", "--post-apply=true"], ["s", "--post-apply=1"]]) {
    assert.throws(() => parseArgs(argv), /--post-apply takes no value/, JSON.stringify(argv));
  }
});

test("parseArgs: a dump key or operator the ledger checker would reject is refused before anything runs", () => {
  for (const argv of [
    ["s", "--pre-apply-dump", "mongodump/mongo.railway.internal/x.archive.gz"],
    ["s", "--pre-apply-dump", "mongodump/0123456789abcdef01234567.archive.gz"],
    ["s", "--pre-apply-dump", "mongodump/app.up.railway.app/x.gz"],
    ["s", "--operator", "0123456789abcdef01234567"],
    ["s", "--operator", "ops.railway.internal"],
  ]) {
    assert.throws(
      () => parseArgs(argv),
      (error: unknown) => error instanceof UsageError && /ledger/.test(error.message) && !/railway|0123456789abcdef/.test(error.message),
      JSON.stringify(argv),
    );
  }
});

test("parseArgs: a dump key with an empty, '.' or '..' segment is refused, so it can never be written as a directory", () => {
  for (const key of ["a/./b", "a/../b", "a/", "a//b", "a/.", "a/..", "mongodump/preview/../x"]) {
    assert.throws(
      () => parseArgs(["s", "--pre-apply-dump", key]),
      (error: unknown) => error instanceof UsageError && /--pre-apply-dump/.test(error.message) && /segment/.test(error.message) && !error.message.includes(key),
      key,
    );
  }
  for (const key of ["mongodump/preview/run-1", "a/.hidden/b", "a/..x", "a.b/c_d-e"]) {
    assert.equal(parseArgs(["s", "--pre-apply-dump", key]).preApplyDump, key);
  }
});

test("main: a dump key with a '.' or '..' segment exits 2 on a dry-run and an apply, and never connects", async () => {
  const step = fakeImagesStep({ id: "fake-purge", requiresPreApplyDump: true });
  for (const argv of [
    ["fake-purge", ...DRY, "--pre-apply-dump", "mongodump/preview/./x"],
    ["fake-purge", ...APPLY, "--confirm-plan-digest", "0123456789abcdef", "--pre-apply-dump", "mongodump/../x"],
  ]) {
    const { code, stdout, stderr, fake } = await run(argv, { steps: [step] });
    assert.equal(code, EXIT.USAGE, stderr);
    assert.equal(stdout, "", "no plan and no 'To apply this plan' line");
    assert.equal(fake.connects.length, 0);
    assert.deepEqual(fake.sent, []);
  }
});

test("main: a dump key the ledger checker would reject exits 2 and never connects", async () => {
  const step = fakeImagesStep({ id: "fake-purge", requiresPreApplyDump: true });
  for (const key of ["mongodump/mongo.railway.internal/x.archive.gz", "mongodump/0123456789abcdef01234567.archive.gz"]) {
    const { code, stderr, fake } = await run(["fake-purge", ...APPLY, "--confirm-plan-digest", "0123456789abcdef", "--pre-apply-dump", key], {
      steps: [step],
    });
    assert.equal(code, EXIT.USAGE, key);
    assert.match(stderr, /--pre-apply-dump/);
    assert.equal(fake.connects.length, 0);
  }
});

test("apply is refused up front, with zero writes, when the ledger draft it would print would be rejected", async () => {
  // A step id is registry-controlled, so this stands in for any planned value
  // that passes its own shape check but not the ledger checker.
  const id = "0123456789abcdef01234567";
  const fake = new FakeMongo({ offers: false });
  const step = fakeImagesStep({ id });
  const fresh = digestOf((await run([id, ...DRY], { fake, steps: [step] })).stdout);
  const { code, stderr } = await run([id, ...APPLY, "--confirm-plan-digest", fresh], { fake, steps: [step] });
  assert.equal(code, EXIT.USAGE, stderr);
  assert.match(stderr, /Refusing to apply: the ledger draft for this run would be rejected \(scripts\/check-migration-ledger\.mjs: 24-hex id\)/);
  assert.deepEqual(fake.writes(), []);
});

test("parseArgs: a connection string in argv is refused and never echoed", () => {
  for (const argv of [["s", URI], ["s", `--operator=${URI}`], [URI]]) {
    assert.throws(
      () => parseArgs(argv),
      (error: unknown) => error instanceof UsageError && !error.message.includes(SECRET) && /OPS_RUN_MONGO_URI/.test(error.message),
    );
  }
});

// ---- main: dry-run ------------------------------------------------------

test("no flags is a dry-run: exit 0, a printed plan_digest, only reads sent", async () => {
  const { code, stdout, stderr, fake } = await run(["fake-images"]);
  assert.equal(code, EXIT.OK, stderr);
  assert.match(stdout, /^plan_digest: [0-9a-f]{16}$/m);
  assert.match(stdout, /gogocash\.offers/);
  assert.match(stdout, /target: mongo-a\.internal:27017,mongo-b\.internal:27017\/gogocash$/m);
  assert.match(stdout, /dry-run: no write command was sent/);
  assert.ok(fake.sent.length > 0, "a dry-run reads the live state");
  assert.deepEqual(fake.writes(), []);
  assert.equal(fake.closed, 1);
  assertValueFree(stdout + stderr);
});

test("a dry-run is deterministic for the same live state", async () => {
  const first = digestOf((await run(["fake-images"])).stdout);
  const second = digestOf((await run(["fake-images"])).stdout);
  assert.equal(first, second);
});

test("a dry-run reports G4 but does not require it", async () => {
  for (const g4 of [NO_PASS, passAgo(8 * DAY), { newestScheduledPass: async () => Promise.reject(new Error("down")) }]) {
    const { code, stdout, fake } = await run(["fake-images"], { g4 });
    assert.equal(code, EXIT.OK);
    assert.match(stdout, /^g4: (MISSING|STALE|UNREADABLE)/m);
    assert.deepEqual(fake.writes(), []);
  }
});

test("the G4 run id is bound into the digest", async () => {
  const a = digestOf((await run(["fake-images"], { g4: passAgo(DAY, "drill-run-41") })).stdout);
  const b = digestOf((await run(["fake-images"], { g4: passAgo(DAY, "drill-run-42") })).stdout);
  assert.notEqual(a, b);
});

test("the environment is bound into the digest: a preview dry-run digest cannot confirm a production apply", async () => {
  const preview = digestOf((await run(["fake-images", "--environment", "preview"])).stdout);
  const production = digestOf((await run(["fake-images", "--environment", "production"])).stdout);
  assert.notEqual(preview, production, "the same plan under preview and production must give different digests");

  const fake = new FakeMongo({ offers: false, users: false });
  const fromPreview = digestOf((await run(["fake-images", "--environment", "preview"], { fake })).stdout);
  const crossed = await run(
    ["fake-images", "--apply", "--operator", "kunanon", "--environment", "production", "--confirm-plan-digest", fromPreview],
    { fake },
  );
  assert.equal(crossed.code, EXIT.DIGEST_MISMATCH, crossed.stderr);
  assert.deepEqual(fake.writes(), []);
  const matching = await run(["fake-images", ...APPLY, "--confirm-plan-digest", fromPreview], { fake });
  assert.equal(matching.code, EXIT.OK, matching.stderr);
});

test("a dry-run without --environment prints no apply line and says what to re-run it with", async () => {
  const { code, stdout } = await run(["fake-images"]);
  assert.equal(code, EXIT.OK);
  assert.doesNotMatch(stdout, /--confirm-plan-digest/);
  assert.match(stdout, /re-run this dry-run with --environment <preview\|production> to get the digest to confirm/);

  const ready = await run(["fake-images", ...DRY]);
  const digest = digestOf(ready.stdout);
  assert.match(ready.stdout, new RegExp(`--apply --operator <name> --environment preview --confirm-plan-digest ${digest}$`, "m"));
  assert.doesNotMatch(ready.stdout, /re-run this dry-run/);
});

test("a dry-run of a step that needs a dump, without --pre-apply-dump, prints no apply line", async () => {
  const step = fakeImagesStep({ id: "fake-purge", requiresPreApplyDump: true });
  const { code, stdout } = await run(["fake-purge", ...DRY], { steps: [step] });
  assert.equal(code, EXIT.OK);
  assert.doesNotMatch(stdout, /--confirm-plan-digest/, "a digest computed without the dump key can never confirm the apply");
  assert.match(stdout, /re-run this dry-run with --pre-apply-dump <evidence key> to get the digest to confirm/);

  const both = await run(["fake-purge"], { steps: [step] });
  assert.match(both.stdout, /re-run this dry-run with --environment <preview\|production> --pre-apply-dump <evidence key> to get the digest to confirm/);

  const key = ["--pre-apply-dump", "mongodump/preview/2026-10-02.archive.gz"];
  const ready = await run(["fake-purge", ...DRY, ...key], { steps: [step] });
  assert.match(
    ready.stdout,
    new RegExp(`--confirm-plan-digest ${digestOf(ready.stdout)} --pre-apply-dump mongodump/preview/2026-10-02\\.archive\\.gz$`, "m"),
  );
});

test("the image sha is bound into the digest and defaults to local", async () => {
  const local = await run(["fake-images"]);
  assert.match(local.stdout, /^image_sha: local$/m);
  const built = await run(["fake-images"], { env: { OPS_RUN_MONGO_URI: URI, OPS_RUN_IMAGE_SHA: "c".repeat(40) } });
  assert.notEqual(digestOf(built.stdout), digestOf(local.stdout));
  const bad = await run(["fake-images"], { env: { OPS_RUN_MONGO_URI: URI, OPS_RUN_IMAGE_SHA: "not a sha" } });
  assert.equal(bad.code, EXIT.USAGE);
  assert.equal(bad.fake.connects.length, 0);
});

test("--apply plus --dry-run is a dry-run, even with a fresh digest and a G4 PASS", async () => {
  const fresh = digestOf((await run(["fake-images", ...DRY])).stdout);
  const { code, stdout, stderr, fake } = await run(["fake-images", ...APPLY, "--confirm-plan-digest", fresh, "--dry-run"]);
  assert.equal(code, EXIT.OK, stderr);
  assert.match(stdout, /dry-run: no write command was sent/);
  assert.match(stderr, /--dry-run overrides --apply/);
  assert.deepEqual(fake.writes(), []);
  assert.equal([...fake.collections.values()].filter((enabled) => !enabled).length, 2, "nothing changed");
});

test("the appName names the step and the operator", async () => {
  const dry = await run(["fake-images", ...DRY]);
  assert.equal(dry.fake.connects[0]?.appName, "ops-run/fake-images/dry-run");
  const fresh = digestOf(dry.stdout);
  const applied = await run(["fake-images", ...APPLY, "--confirm-plan-digest", fresh]);
  assert.equal(applied.fake.connects[0]?.appName, "ops-run/fake-images/kunanon");
});

// ---- main: refusals -----------------------------------------------------

test("--apply without --confirm-plan-digest exits 2 with zero non-read commands", async () => {
  const { code, stderr, fake } = await run(["fake-images", ...APPLY]);
  assert.equal(code, EXIT.USAGE);
  assert.match(stderr, /--confirm-plan-digest is required/);
  assert.deepEqual(fake.writes(), []);
});

test("--apply without --operator or --environment exits 2 before connecting", async () => {
  const fresh = "0123456789abcdef";
  for (const argv of [
    ["fake-images", "--apply", "--environment", "preview", "--confirm-plan-digest", fresh],
    ["fake-images", "--apply", "--operator", "kunanon", "--confirm-plan-digest", fresh],
  ]) {
    const { code, fake } = await run(argv);
    assert.equal(code, EXIT.USAGE, JSON.stringify(argv));
    assert.equal(fake.connects.length, 0);
  }
});

test("a step that needs a pre-apply dump refuses apply without one", async () => {
  const step = fakeImagesStep({ id: "fake-purge", requiresPreApplyDump: true });
  const withoutKey = await run(["fake-purge", ...APPLY, "--confirm-plan-digest", "0123456789abcdef"], { steps: [step] });
  assert.equal(withoutKey.code, EXIT.USAGE);
  assert.match(withoutKey.stderr, /--pre-apply-dump/);
  assert.equal(withoutKey.fake.connects.length, 0);

  // The key is bound into the digest: a dry-run without it gives another digest.
  const key = ["--pre-apply-dump", "mongodump/preview/2026-10-02.archive.gz"];
  const bare = digestOf((await run(["fake-purge", ...DRY], { steps: [step] })).stdout);
  const bound = digestOf((await run(["fake-purge", ...DRY, ...key], { steps: [step] })).stdout);
  assert.notEqual(bare, bound);
  const stale = await run(["fake-purge", ...APPLY, ...key, "--confirm-plan-digest", bare], { steps: [step] });
  assert.equal(stale.code, EXIT.DIGEST_MISMATCH);
  const applied = await run(["fake-purge", ...APPLY, ...key, "--confirm-plan-digest", bound], { steps: [step] });
  assert.equal(applied.code, EXIT.OK, applied.stderr);
});

test("--apply with a stale digest exits 3, sends no write and prints the fresh digest", async () => {
  const fake = new FakeMongo({ offers: false, users: false, wallets: true });
  const stale = digestOf((await run(["fake-images", ...DRY], { fake })).stdout);
  fake.collections.set("payouts", false);

  const { code, stdout, stderr } = await run(["fake-images", ...APPLY, "--confirm-plan-digest", stale], { fake });
  assert.equal(code, EXIT.DIGEST_MISMATCH);
  assert.deepEqual(fake.writes(), []);
  const fresh = digestOf(stdout);
  assert.notEqual(fresh, stale);
  assert.ok(stderr.includes(fresh), "the refusal must print the fresh digest");
  assert.equal(digestOf((await run(["fake-images", ...DRY], { fake })).stdout), fresh);
  assertValueFree(stdout + stderr);
});

test("--apply with a fresh digest but no G4 PASS exits 4 with zero writes", async () => {
  const throwing: DrillEvidenceSource = {
    newestScheduledPass: async () => Promise.reject(Object.assign(new Error("x"), { code: "G4_EVIDENCE_SOURCE_NOT_CONFIGURED" })),
  };
  for (const g4 of [NO_PASS, passAgo(8 * DAY), throwing]) {
    const fake = new FakeMongo({ offers: false, users: true });
    const fresh = digestOf((await run(["fake-images", ...DRY], { fake, g4 })).stdout);
    const { code, stderr } = await run(["fake-images", ...APPLY, "--confirm-plan-digest", fresh], { fake, g4 });
    assert.equal(code, EXIT.G4_REFUSED, stderr);
    assert.match(stderr, /G4/);
    assert.deepEqual(fake.writes(), []);
  }
});

test("an unknown step exits 2 and never connects", async () => {
  const { code, stderr, fake } = await run(["no-such-step"]);
  assert.equal(code, EXIT.USAGE);
  assert.match(stderr, /unknown step/);
  assert.match(stderr, /fake-images/, "the refusal lists the known steps");
  assert.equal(fake.connects.length, 0);
});

test("a URI without a database exits 2 and never connects", async () => {
  for (const uri of [
    "mongodb://mongo-a.internal:27017",
    "mongodb://mongo-a.internal:27017/",
    "mongodb://mongo-a.internal:27017/?replicaSet=rs0",
    `mongodb+srv://ops_user:${SECRET}@cluster.example.net/?retryWrites=true`,
  ]) {
    const { code, stderr, fake } = await run(["fake-images"], { env: { OPS_RUN_MONGO_URI: uri } });
    assert.equal(code, EXIT.USAGE, uri);
    assert.match(stderr, /database/);
    assert.equal(fake.connects.length, 0);
    assertValueFree(stderr);
  }
});

test("a missing or malformed OPS_RUN_MONGO_URI exits 2 and never connects", async () => {
  for (const env of [{}, { OPS_RUN_MONGO_URI: "" }, { OPS_RUN_MONGO_URI: `http://u:${SECRET}@host/db` }]) {
    const { code, stderr, fake } = await run(["fake-images"], { env });
    assert.equal(code, EXIT.USAGE);
    assert.match(stderr, /OPS_RUN_MONGO_URI/);
    assert.equal(fake.connects.length, 0);
    assert.ok(!stderr.includes(SECRET));
  }
});

test("aggregate with $out or $merge is refused as a write and never reaches the database", async () => {
  for (const stage of [{ $out: "copy" }, { $merge: { into: "copy" } }]) {
    const step = fakeImagesStep({
      async plan(ctx) {
        await ctx.db.command("target", { aggregate: "users", pipeline: [{ $match: {} }, stage], cursor: {} });
        return [];
      },
    });
    const { code, stderr, fake } = await run(["fake-images"], { steps: [step] });
    assert.equal(code, EXIT.UNEXPECTED);
    assert.match(stderr, /refused aggregate/);
    assert.deepEqual(fake.sent.filter((entry) => entry.name === "aggregate"), []);
    assert.equal(fake.closed, 1);
  }
});

test("a write attempted while planning is refused and never sent", async () => {
  const step = fakeImagesStep({
    async plan(ctx) {
      await ctx.db.command("target", { collMod: "users", changeStreamPreAndPostImages: { enabled: true } });
      return [];
    },
  });
  const { code, stderr, fake } = await run(["fake-images"], { steps: [step] });
  assert.equal(code, EXIT.UNEXPECTED);
  assert.match(stderr, /refused collMod/);
  assert.deepEqual(fake.writes(), []);
});

test("a write attempted while verifying is refused, so verify cannot repair what apply missed", async () => {
  const fake = new FakeMongo({ offers: false });
  const step = fakeImagesStep({
    async verify(ctx) {
      await ctx.db.command("target", { collMod: "offers", changeStreamPreAndPostImages: { enabled: true } });
      return { ok: true, reasons: [] };
    },
  });
  const fresh = digestOf((await run(["fake-images", ...DRY], { fake, steps: [step] })).stdout);
  const { code, stderr } = await run(["fake-images", ...APPLY, "--confirm-plan-digest", fresh], { fake, steps: [step] });
  assert.equal(code, EXIT.UNEXPECTED);
  assert.match(stderr, /refused collMod/);
  assert.equal(fake.writes().length, 1, "only the apply-phase collMod was sent");
});

// ---- main: read-only checks (#3013) ----------------------------------------

interface FakeCheckReport {
  collections: number;
  enabled: number;
}

/** A read-only check written against the fake: every collection has pre- and post-images. */
function fakeCheck(overrides: Partial<CheckStep<FakeCheckReport>> = {}): CheckStep<FakeCheckReport> {
  return {
    kind: "check",
    id: "fake-check",
    version: 1,
    summary: "Every collection has pre- and post-images (test double)",
    async plan(ctx) {
      const reply = await ctx.db.command("target", { listCollections: 1, nameOnly: false });
      const batch = (reply.cursor as { firstBatch: Array<{ options: { changeStreamPreAndPostImages: { enabled: boolean } } }> }).firstBatch;
      return { collections: batch.length, enabled: batch.filter((entry) => entry.options.changeStreamPreAndPostImages.enabled).length };
    },
    evaluate(report) {
      const off = report.collections - report.enabled;
      return off === 0 ? { ok: true, reasons: [], notes: [] } : { ok: false, reasons: [`${off} collections have images off.`], notes: [] };
    },
    counts(report) {
      return { collections: report.collections, collections_enabled: report.enabled };
    },
    ...overrides,
  };
}

test("a check that passes exits 0 with its report, digest and PASS, reads only and no apply line", async () => {
  const fake = new FakeMongo({ offers: true, users: true });
  const { code, stdout, stderr } = await run(["fake-check", "--environment", "preview"], { fake, steps: [fakeCheck()] });
  assert.equal(code, EXIT.OK, stderr);
  assert.match(stdout, /^ops-run fake-check v1 \(check\)$/m);
  assert.match(stdout, /^counts: \{"collections":2,"collections_enabled":2\}$/m);
  assert.match(stdout, /^plan_digest: [0-9a-f]{16}$/m);
  assert.match(stdout, /^check: PASS$/m);
  assert.match(stdout, /^check: read-only; no write command was sent \(1 read commands\)\.$/m);
  assert.doesNotMatch(stdout, /To apply/);
  assert.equal(stderr, "");
  assert.deepEqual(fake.sent.map((entry) => entry.name), ["listCollections"]);
  assert.equal(fake.closed, 1);
  assertValueFree(stdout + stderr);
});

test("a check that fails exits 6 with each reason, on stdout and stderr, and sends no write", async () => {
  const fake = new FakeMongo({ offers: false, users: true, wallets: false });
  const { code, stdout, stderr } = await run(["fake-check"], { fake, steps: [fakeCheck()] });
  assert.equal(code, EXIT.CHECK_FAILED);
  assert.equal(EXIT.CHECK_FAILED, 6);
  assert.match(stdout, /^check: FAIL$/m);
  assert.match(stdout, /^check: 2 collections have images off\.$/m);
  assert.match(stderr, /^ops-run: fake-check check FAILED: 2 collections have images off\. Nothing was written\.$/m);
  assert.deepEqual(fake.writes(), []);
  assert.equal(fake.closed, 1);
});

test("--apply on a check exits 2 before connecting, even with a digest, an operator and an environment", async () => {
  const fake = new FakeMongo({ offers: true });
  const { code, stderr } = await run(["fake-check", ...APPLY, "--confirm-plan-digest", "0123456789abcdef"], {
    fake,
    steps: [fakeCheck()],
  });
  assert.equal(code, EXIT.USAGE);
  assert.match(stderr, /Refusing to apply: fake-check is a read-only check and has no apply/);
  assert.equal(fake.connects.length, 0);
});

test("--apply --dry-run on a check runs the check, because --dry-run wins", async () => {
  const { code, stdout } = await run(["fake-check", "--apply", "--dry-run"], {
    fake: new FakeMongo({ offers: true }),
    steps: [fakeCheck()],
  });
  assert.equal(code, EXIT.OK);
  assert.match(stdout, /^check: PASS$/m);
});

test("a check never reaches the apply phase: a write in its plan is refused and never sent", async () => {
  const check = fakeCheck({
    async plan(ctx) {
      await ctx.db.command("target", { collMod: "users", changeStreamPreAndPostImages: { enabled: true } });
      return { collections: 0, enabled: 0 };
    },
  });
  const { code, stderr, fake } = await run(["fake-check"], { steps: [check] });
  assert.equal(code, EXIT.UNEXPECTED);
  assert.match(stderr, /plan failed before any write: refused collMod: writes are refused outside the apply phase/);
  assert.deepEqual(fake.writes(), []);
});

test("a check whose evaluate throws exits 1 before any write, by error name only", async () => {
  const check = fakeCheck({
    evaluate() {
      throw new RangeError("a value: someone@example.com");
    },
  });
  const { code, stderr, fake } = await run(["fake-check"], { steps: [check] });
  assert.equal(code, EXIT.UNEXPECTED);
  assert.match(stderr, /check failed before any write: RangeError$/m);
  assert.doesNotMatch(stderr, /someone@example\.com/);
  assert.deepEqual(fake.writes(), []);
});

test("--post-apply on a step that changes the target exits 2 before connecting", async () => {
  const fake = new FakeMongo({ offers: true });
  const { code, stderr } = await run(["fake-images", "--post-apply"], { fake });
  assert.equal(code, EXIT.USAGE);
  assert.match(stderr, /^ops-run: --post-apply applies only to a read-only check that accepts it; fake-images does not\.$/m);
  assert.equal(fake.connects.length, 0);
});

test("--post-apply on a check that does not accept it exits 2 before connecting", async () => {
  const fake = new FakeMongo({ offers: true });
  const { code, stderr } = await run(["fake-check", "--post-apply"], { fake, steps: [fakeCheck()] });
  assert.equal(code, EXIT.USAGE);
  assert.match(stderr, /--post-apply applies only to a read-only check that accepts it; fake-check does not/);
  assert.equal(fake.connects.length, 0);
});

test("a check that accepts --post-apply sees it in its context, binds it into the digest and prints its notes", async () => {
  const seen: boolean[] = [];
  const check = fakeCheck({
    acceptsPostApply: true,
    async plan(ctx) {
      seen.push(ctx.postApply);
      await ctx.db.command("target", { listCollections: 1, nameOnly: false });
      return { collections: 2, enabled: ctx.postApply ? 2 : 1 };
    },
    evaluate(report) {
      return report.enabled === report.collections
        ? { ok: true, reasons: [], notes: ["post-apply: judged on the configuration alone."] }
        : { ok: false, reasons: ["1 collections have images off."], notes: [] };
    },
  });
  const weekly = await run(["fake-check", ...DRY], { steps: [check] });
  const postApply = await run(["fake-check", ...DRY, "--post-apply"], { steps: [check] });
  assert.deepEqual(seen, [false, true]);
  assert.equal(weekly.code, EXIT.CHECK_FAILED);
  assert.equal(postApply.code, EXIT.OK, postApply.stderr);
  assert.match(postApply.stdout, /^check: PASS\ncheck: note: post-apply: judged on the configuration alone\.$/m);
  assert.notEqual(digestOf(weekly.stdout), digestOf(postApply.stdout));
  assert.deepEqual(postApply.fake.writes(), []);
});

// ---- main: apply ----------------------------------------------------------

test("--apply with a fresh digest and a G4 PASS applies, verifies and prints a valid ledger draft", async () => {
  const fake = new FakeMongo({ offers: false, users: false, wallets: true });
  const fresh = digestOf((await run(["fake-images", ...DRY], { fake })).stdout);
  const { code, stdout, stderr } = await run(
    ["fake-images", ...APPLY, "--confirm-plan-digest", ` ${fresh.toUpperCase()} `],
    { fake },
  );
  assert.equal(code, EXIT.OK, stderr);
  assert.deepEqual(
    fake.writes().map((entry) => [entry.name, entry.doc.collMod]),
    [["collMod", "offers"], ["collMod", "users"]],
  );
  assert.ok([...fake.collections.values()].every(Boolean));
  assert.match(stdout, /^verify: PASS$/m);

  const draft = stdout.slice(stdout.indexOf("---\nstep_id:"));
  assert.deepEqual(ledgerCheck.validateEntry(draft), []);
  assert.match(draft, /^step_id: fake-images$/m);
  assert.match(draft, /^environment: preview$/m);
  assert.match(draft, new RegExp(`^plan_digest: ${fresh}$`, "m"));
  assert.match(draft, /^operator: kunanon$/m);
  assert.match(draft, /^pre_counts: \{"collections_to_enable":2\}$/m);
  assert.match(draft, /^post_counts: \{"collections_to_enable":0\}$/m);
  assert.match(draft, /^run_id: drill-run-41$/m);
  assert.match(draft, /^result: PASS$/m);
  assertValueFree(stdout + stderr);
});

test("the ledger draft's post_counts add the step's applied counts to the re-plan", async () => {
  const fake = new FakeMongo({ offers: false, users: false });
  const step = fakeImagesStep({ appliedCounts: (plan) => ({ collections_changed: plan.length }) });
  const fresh = digestOf((await run(["fake-images", ...DRY], { fake, steps: [step] })).stdout);
  const { code, stdout, stderr } = await run(["fake-images", ...APPLY, "--confirm-plan-digest", fresh], { fake, steps: [step] });
  assert.equal(code, EXIT.OK, stderr);
  assert.match(stdout, /^post_counts: \{"collections_changed":2,"collections_to_enable":0\}$/m);
});

test("a verify failure after apply exits 5", async () => {
  const fake = new FakeMongo({ offers: false });
  const step = fakeImagesStep({ verify: async () => ({ ok: false, reasons: ["gogocash.offers still disabled"] }) });
  const fresh = digestOf((await run(["fake-images", ...DRY], { fake, steps: [step] })).stdout);
  const { code, stdout, stderr } = await run(["fake-images", ...APPLY, "--confirm-plan-digest", fresh], { fake, steps: [step] });
  assert.equal(code, EXIT.VERIFY_FAILED);
  assert.match(stderr, /verify FAILED/);
  assert.match(stderr, /gogocash\.offers still disabled/);
  assert.doesNotMatch(stdout, /^result: PASS$/m, "no PASS ledger draft after a failed verify");
});

test("a verify failure after apply prints applied_at for the FAIL ledger entry", async () => {
  const fake = new FakeMongo({ offers: false });
  const step = fakeImagesStep({ verify: async () => ({ ok: false, reasons: ["gogocash.offers still disabled"] }) });
  const fresh = digestOf((await run(["fake-images", ...DRY], { fake, steps: [step] })).stdout);
  const { code, stderr } = await run(["fake-images", ...APPLY, "--confirm-plan-digest", fresh], { fake, steps: [step] });
  assert.equal(code, EXIT.VERIFY_FAILED);
  assert.match(stderr, /^ops-run: applied_at: 2026-10-02T12:00:00Z \(record it in this run's FAIL ledger entry; the archive rule reads it\)\.$/m);
});

test("an apply that fails after a write exits 1 and prints applied_at; one that fails before any write prints none", async () => {
  const fake = new FakeMongo({ offers: false, users: false });
  const afterWrite = fakeImagesStep({
    async apply(ctx) {
      await ctx.db.command("target", { collMod: "offers", changeStreamPreAndPostImages: { enabled: true } });
      throw Object.assign(new Error("synthetic server text"), { name: "MongoServerError", codeName: "Interrupted" });
    },
  });
  const fresh = digestOf((await run(["fake-images", ...DRY], { fake, steps: [afterWrite] })).stdout);
  const failed = await run(["fake-images", ...APPLY, "--confirm-plan-digest", fresh], { fake, steps: [afterWrite] });
  assert.equal(failed.code, EXIT.UNEXPECTED);
  assert.match(failed.stderr, /^ops-run: apply failed after 1 write commands: MongoServerError \(Interrupted\)\./m);
  assert.match(failed.stderr, /^ops-run: applied_at: 2026-10-02T12:00:00Z \(record it in this run's FAIL ledger entry; the archive rule reads it\)\.$/m);
  assert.doesNotMatch(failed.stderr, /synthetic server text/);

  const clean = new FakeMongo({ offers: false });
  const beforeWrite = fakeImagesStep({
    async apply() {
      throw new RangeError("before any write");
    },
  });
  const digest = digestOf((await run(["fake-images", ...DRY], { fake: clean, steps: [beforeWrite] })).stdout);
  const refused = await run(["fake-images", ...APPLY, "--confirm-plan-digest", digest], { fake: clean, steps: [beforeWrite] });
  assert.equal(refused.code, EXIT.UNEXPECTED);
  assert.match(refused.stderr, /apply failed after 0 write commands: RangeError/);
  assert.doesNotMatch(refused.stderr, /applied_at/, "nothing was written, so there is no apply time to record");
  assert.match(refused.stderr, /\. Nothing was written, so the target is unchanged\.$/m);
  assert.doesNotMatch(refused.stderr, /partly changed|ledger as FAIL/, "a run that wrote nothing changed nothing");
  assert.deepEqual(clean.writes(), []);
});

test("a step whose apply arms deletions takes applied_at only after pendingDeletions reads zero, and says how long it waited", async () => {
  const fake = new FakeMongo({ offers: false });
  const step = fakeImagesStep({ pendingDeletions: answering([3, 1, 0]) });
  const fresh = digestOf((await run(["fake-images", ...DRY], { fake, steps: [step] })).stdout);
  const clock = fakeClock(60_000, 5_000);
  const { code, stdout, stderr } = await run(["fake-images", ...APPLY, "--confirm-plan-digest", fresh], {
    fake,
    steps: [step],
    now: clock.now,
    pendingDeletionWait: clock.wait,
  });
  assert.equal(code, EXIT.OK, stderr);
  assert.deepEqual(clock.slept, [5_000, 5_000], "two pauses between three reads");
  assert.match(stdout, /^pending deletions: 3 documents are past their deadline; waiting up to 60 s for the server to delete them before taking applied_at\.$/m);
  assert.match(stdout, /^pending deletions: none left after 10 s\.$/m);
  const draft = stdout.slice(stdout.indexOf("---\nstep_id:"));
  assert.deepEqual(ledgerCheck.validateEntry(draft), []);
  assert.match(draft, /^applied_at: 2026-10-02T12:00:10Z$/m, "after the deletions, not when verify finished");
  assert.match(draft, /^post_counts: \{"collections_to_enable":0,"documents_awaiting_deletion":0\}$/m);
});

test("deletions still pending at the bound withhold applied_at and exit 5, with no PASS draft", async () => {
  const fake = new FakeMongo({ offers: false });
  const step = fakeImagesStep({ pendingDeletions: answering([2]) });
  const fresh = digestOf((await run(["fake-images", ...DRY], { fake, steps: [step] })).stdout);
  const clock = fakeClock(12_000, 5_000);
  const { code, stdout, stderr } = await run(["fake-images", ...APPLY, "--confirm-plan-digest", fresh], {
    fake,
    steps: [step],
    now: clock.now,
    pendingDeletionWait: clock.wait,
  });
  assert.equal(code, EXIT.VERIFY_FAILED);
  assert.deepEqual(clock.slept, [5_000, 5_000, 2_000], "the last pause stops at the bound");
  assert.match(stderr, /^ops-run: pending deletions FAILED after apply: 2 documents past their deadline still await deletion after 12 s\.$/m);
  assert.match(stderr, /^ops-run: the target was changed; record this run in the ledger as FAIL\.$/m);
  assert.match(stderr, /^ops-run: applied_at withheld: 2 documents past their deadline still await deletion after 12 s/m);
  assert.doesNotMatch(stdout + stderr, /^(?:ops-run: )?applied_at: /m, "no applied_at at all");
  assert.doesNotMatch(stdout, /^result: PASS$/m);
});

test("a verify failure of a step that arms deletions waits for them before printing applied_at", async () => {
  const fake = new FakeMongo({ offers: false });
  const step = fakeImagesStep({
    pendingDeletions: answering([2, 0]),
    verify: async () => ({ ok: false, reasons: ["gogocash.offers still disabled"] }),
  });
  const fresh = digestOf((await run(["fake-images", ...DRY], { fake, steps: [step] })).stdout);
  const clock = fakeClock(60_000, 5_000);
  const { code, stderr } = await run(["fake-images", ...APPLY, "--confirm-plan-digest", fresh], {
    fake,
    steps: [step],
    now: clock.now,
    pendingDeletionWait: clock.wait,
  });
  assert.equal(code, EXIT.VERIFY_FAILED);
  assert.match(stderr, /^ops-run: applied_at: 2026-10-02T12:00:05Z /m);
});

test("a pendingDeletions that throws or answers a malformed count exits 1 and withholds applied_at", async () => {
  for (const pendingDeletions of [
    async () => {
      throw Object.assign(new Error("synthetic server text"), { name: "MongoServerError", codeName: "HostUnreachable" });
    },
    async () => -1,
    async () => 1.5,
  ]) {
    const fake = new FakeMongo({ offers: false });
    const step = fakeImagesStep({ pendingDeletions });
    const fresh = digestOf((await run(["fake-images", ...DRY], { fake, steps: [step] })).stdout);
    const { code, stdout, stderr } = await run(["fake-images", ...APPLY, "--confirm-plan-digest", fresh], { fake, steps: [step] });
    assert.equal(code, EXIT.UNEXPECTED, stderr);
    assert.match(stderr, /^ops-run: pending deletions failed after 1 write commands: /m);
    assert.match(stderr, /^ops-run: applied_at withheld: reading the pending deletions failed/m);
    assert.doesNotMatch(stdout, /^result: PASS$/m);
    assert.doesNotMatch(stderr, /synthetic server text/);
  }
});

test("a step that throws exits 1 with its error name only", async () => {
  const step = fakeImagesStep({
    async plan() {
      throw Object.assign(new Error(`E11000 duplicate key { email: "someone@example.com" } ${URI}`), {
        name: "MongoServerError",
        codeName: "DuplicateKey",
      });
    },
  });
  const { code, stdout, stderr, fake } = await run(["fake-images"], { steps: [step] });
  assert.equal(code, EXIT.UNEXPECTED);
  assert.match(stderr, /MongoServerError \(DuplicateKey\)/);
  assert.doesNotMatch(stderr, /someone@example\.com/);
  assertValueFree(stdout + stderr);
  assert.equal(fake.closed, 1);
});

test("--help prints usage with every registered step and exits 0 without connecting", async () => {
  const { code, stdout, fake } = await run(["--help"]);
  assert.equal(code, EXIT.OK);
  assert.match(stdout, /fake-images/);
  assert.match(stdout, /OPS_RUN_MONGO_URI/);
  assert.equal(fake.connects.length, 0);
});

// ---- registry -----------------------------------------------------------

test("the registry refuses duplicate ids and malformed steps", () => {
  assert.throws(() => createRegistry([fakeImagesStep(), fakeImagesStep()]), /duplicate/);
  assert.throws(() => createRegistry([fakeImagesStep({ id: "Bad Id" })]), /id/);
  assert.throws(() => createRegistry([fakeImagesStep({ version: 0 })]), /version/);
  assert.throws(() => createRegistry([fakeImagesStep({ version: 1.5 })]), /version/);
  assert.throws(() => createRegistry([{ ...fakeImagesStep(), verify: undefined } as unknown as Step]), /verify/);
  assert.throws(() => createRegistry([{ ...fakeImagesStep(), appliedCounts: 5 } as unknown as Step]), /appliedCounts/);
  assert.throws(() => createRegistry([{ ...fakeImagesStep(), pendingDeletions: 5 } as unknown as Step]), /pendingDeletions/);
  const registry = createRegistry([fakeImagesStep({ id: "b-step" }), fakeImagesStep({ id: "a-step" })]);
  assert.deepEqual(registry.ids, ["a-step", "b-step"]);
  assert.equal(registry.get("a-step")?.id, "a-step");
  assert.equal(registry.get("missing"), undefined);
});

test("the real registry lists exactly the steps of #3042 and #3027, the oplog-window check of #3013, the images-coverage check of #3012, the preimage-storage check of #3014, the sync barrier of #3016 and the g6-roles create/revoke/drift steps of #3015", async () => {
  const { registry } = await import("../src/steps/index.ts");
  assert.deepEqual(registry.ids, [
    "backfill-gototrack-detection-retention",
    "g6-roles-create",
    "g6-roles-drift",
    "g6-roles-revoke",
    "images-coverage",
    "images-off",
    "images-on",
    "oplog-retention",
    "oplog-window",
    "preimage-storage",
    "purge-identity-documents",
    "sync-barrier",
  ]);
  assert.equal((registry.get("oplog-window") as { kind?: unknown } | undefined)?.kind, "check");
  assert.equal((registry.get("images-coverage") as { kind?: unknown } | undefined)?.kind, "check");
  assert.equal((registry.get("preimage-storage") as { kind?: unknown } | undefined)?.kind, "check");
  assert.equal((registry.get("g6-roles-drift") as { kind?: unknown } | undefined)?.kind, "check");
  assert.equal((registry.get("g6-roles-create") as { kind?: unknown } | undefined)?.kind, undefined);
  assert.equal((registry.get("g6-roles-revoke") as { kind?: unknown } | undefined)?.kind, undefined);
});

test("the registry refuses a check that could write or cannot judge", () => {
  const noop = async () => undefined;
  const malformed: Array<[string, unknown]> = [
    ["apply", { ...fakeCheck(), apply: noop }],
    ["verify", { ...fakeCheck(), verify: async () => ({ ok: true, reasons: [] }) }],
    ["appliedCounts", { ...fakeCheck(), appliedCounts: () => ({}) }],
    ["requiresPreApplyDump", { ...fakeCheck(), requiresPreApplyDump: true }],
    ["pendingDeletions", { ...fakeCheck(), pendingDeletions: async () => 0 }],
    ["evaluate", { ...fakeCheck(), evaluate: undefined }],
    ["counts", { ...fakeCheck(), counts: undefined }],
  ];
  for (const [field, check] of malformed) {
    assert.throws(() => createRegistry([check as RegisteredStep]), new RegExp(field), field);
  }
  assert.throws(() => createRegistry([{ ...fakeImagesStep(), kind: "other" } as unknown as RegisteredStep]), /kind/);
  assert.deepEqual(createRegistry([fakeCheck(), fakeImagesStep()]).ids, ["fake-check", "fake-images"]);
});

// ---- the real binary, on paths that never reach a database ----------------

const BIN = fileURLToPath(new URL("../bin/ops-run.ts", import.meta.url));

function spawnBin(argv: string[], env: Record<string, string> = {}, nodeFlags: string[] = []) {
  const result = spawnSync(process.execPath, [...nodeFlags, BIN, ...argv], {
    encoding: "utf8",
    env: { PATH: process.env.PATH ?? "", ...env },
    timeout: 30_000,
  });
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

test("bin: --apply without --confirm-plan-digest exits 2 before connecting", () => {
  const { status, stderr } = spawnBin(["images-on", "--apply"], { OPS_RUN_MONGO_URI: URI });
  assert.equal(status, EXIT.USAGE);
  assert.match(stderr, /Refusing to apply: --confirm-plan-digest is required/);
  assertValueFree(stderr);
});

test("bin: --apply on the read-only oplog-window check exits 2 before connecting", () => {
  const { status, stderr } = spawnBin(["oplog-window", "--apply", "--operator", "kunanon", "--environment", "preview"], {
    OPS_RUN_MONGO_URI: URI,
  });
  assert.equal(status, EXIT.USAGE);
  assert.match(stderr, /Refusing to apply: oplog-window is a read-only check and has no apply/);
  assertValueFree(stderr);
});

test("bin: --apply on images-coverage exits 2 before connecting", () => {
  const { status, stderr } = spawnBin(["images-coverage", "--apply", "--operator", "kunanon", "--environment", "preview"], {
    OPS_RUN_MONGO_URI: URI,
  });
  assert.equal(status, EXIT.USAGE);
  assert.match(stderr, /Refusing to apply: images-coverage is a read-only check and has no apply/);
  assertValueFree(stderr);
});

test("bin: --apply on preimage-storage exits 2 before connecting", () => {
  const { status, stderr } = spawnBin(["preimage-storage", "--apply", "--operator", "kunanon", "--environment", "preview"], {
    OPS_RUN_MONGO_URI: URI,
  });
  assert.equal(status, EXIT.USAGE);
  assert.match(stderr, /Refusing to apply: preimage-storage is a read-only check and has no apply/);
  assertValueFree(stderr);
});

test("bin: --post-apply on a step that changes the target exits 2 before connecting", () => {
  const { status, stderr } = spawnBin(["oplog-retention", "--post-apply"], { OPS_RUN_MONGO_URI: URI });
  assert.equal(status, EXIT.USAGE);
  assert.match(stderr, /--post-apply applies only to a read-only check that accepts it; oplog-retention does not/);
  assertValueFree(stderr);
});

test("bin: a URI without a database exits 2", () => {
  const { status, stderr } = spawnBin(["images-on"], { OPS_RUN_MONGO_URI: "mongodb://127.0.0.1:1/?directConnection=true" });
  assert.equal(status, EXIT.USAGE);
  assert.match(stderr, /names no database/);
});

test("bin: a connection string in argv exits 2 and is not echoed", () => {
  const { status, stdout, stderr } = spawnBin(["images-on", URI]);
  assert.equal(status, EXIT.USAGE);
  assertValueFree(stdout + stderr);
});

const PRELOAD_REFUSAL = /^ops-run: refusing to start: NODE_OPTIONS or node command-line flags are set/m;

test("bin: refuses to start, exit 2, when NODE_OPTIONS is set, because a preload hook could swap the G4 source", () => {
  const hook = "--import=data:text/javascript,globalThis.hooked=1";
  for (const value of ["--no-warnings", hook, " "]) {
    const { status, stdout, stderr } = spawnBin(["--help"], { NODE_OPTIONS: value });
    assert.equal(status, EXIT.USAGE, JSON.stringify(value));
    assert.match(stderr, PRELOAD_REFUSAL);
    assert.doesNotMatch(stdout, /Usage:/, "main() never ran");
    assert.ok(!stderr.includes("globalThis.hooked"), "the refusal never echoes NODE_OPTIONS");
  }
});

test("bin: refuses to start, exit 2, when node was given command-line flags", () => {
  for (const flags of [["--no-warnings"], ["--import=data:text/javascript,globalThis.hooked=1"]]) {
    const { status, stdout, stderr } = spawnBin(["--help"], {}, flags);
    assert.equal(status, EXIT.USAGE, JSON.stringify(flags));
    assert.match(stderr, PRELOAD_REFUSAL);
    assert.doesNotMatch(stdout, /Usage:/);
  }
});

test("bin: an empty NODE_OPTIONS and no node flags start normally", () => {
  const { status, stdout, stderr } = spawnBin(["--help"], { NODE_OPTIONS: "" });
  assert.equal(status, EXIT.OK, stderr);
  assert.match(stdout, /Usage:/);
});
