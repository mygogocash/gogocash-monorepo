/**
 * The pre-apply dump through main() (#3027 S5): the refusal without a dump
 * location, the digest binding, the printed parts, the dump between the
 * pre-checks and the first write, post_counts, and the ledger draft's
 * applied_at. In process, with a recording fake database and a throwaway
 * dump directory.
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmod, lstat, mkdir, mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { test, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";

import { computeInputsSha256, computePlanDigest } from "../src/digest.ts";
import type { DrillEvidenceSource, DrillPass } from "../src/g4.ts";
import { formatAppliedAt } from "../src/ledger-draft.ts";
import { EXIT, createRegistry, main, type Deps, type PreApplyDumpDeps } from "../src/main.ts";
import { CommandRefusedError } from "../src/commands.ts";
import { createDirectoryDumpSink, type PreApplyDumpSink } from "../src/pre-apply-dump.ts";
import type {
  CheckStep,
  CommandDocument,
  CommandReply,
  DatabaseName,
  OpsConnection,
  PreApplyDumpPart,
  RegisteredStep,
  Step,
} from "../src/types.ts";

const ledgerCheck = (await import(
  new URL("../../../scripts/check-migration-ledger.mjs", import.meta.url).href
)) as { validateEntry(text: string): string[] };

const URI = "mongodb://127.0.0.1:27017/gogocash";
const FINGERPRINT = "127.0.0.1:27017/gogocash";
const NOW = new Date("2026-10-02T12:00:00.000Z");
const DAY = 24 * 60 * 60 * 1000;
const KEY = "mongodump/preview/fake-dump-1";
const SEEDED = /synthetic-/;
const REFUSAL =
  "ops-run: Refusing to apply: fake-dump takes a field-only pre-apply dump and no dump location is configured " +
  "(set OPS_RUN_PRE_APPLY_DUMP_PREFIX and OPS_RUN_PRE_APPLY_DUMP_RETENTION_DAYS).\n";

const READS = new Set(["count", "find", "aggregate"]);

type Doc = Record<string, unknown>;

const SEED: Doc[] = [
  { _id: "u1", email: "synthetic-a@example.invalid", secret: "synthetic-secret-1" },
  { _id: "u2", email: "synthetic-b@example.invalid" },
  { _id: "u3", secret: "" },
  { _id: "u4", secret: null, note: "synthetic-note-4" },
];

const PART: PreApplyDumpPart = { name: "secret-fields", ns: "users", filter: { secret: { $exists: true } }, fields: ["secret"] };

function matches(doc: Doc, filter: Doc): boolean {
  return Object.entries(filter).every(([key, condition]) => {
    if (key === "$and") return (condition as Doc[]).every((branch) => matches(doc, branch));
    const ops = condition as { $exists?: boolean; $gt?: string };
    if (ops.$exists !== undefined && Object.hasOwn(doc, key) !== ops.$exists) return false;
    if (ops.$gt !== undefined && !(String(doc[key]) > ops.$gt)) return false;
    return true;
  });
}

interface Sent {
  database: DatabaseName;
  name: string;
  doc: CommandDocument;
}

/** A users collection: count, a paging find, and the unset update the fake step sends. */
class FakeUsers {
  readonly sent: Sent[] = [];
  readonly docs: Doc[] = SEED.map((doc) => ({ ...doc }));
  connects = 0;
  /** Returns whole documents, ignoring the projection, to stand in for a server that does. */
  ignoreProjection = false;
  /** Runs on the live documents just before the update applies, to stand in for a concurrent app write. */
  beforeUpdate: ((docs: Doc[]) => void) | null = null;

  connection(): OpsConnection {
    this.connects += 1;
    return { command: async (database, doc) => this.command(database, doc), close: async () => undefined };
  }

  writes(): Sent[] {
    return this.sent.filter((entry) => !READS.has(entry.name));
  }

  private async command(database: DatabaseName, doc: CommandDocument): Promise<CommandReply> {
    const name = Object.keys(doc)[0] ?? "";
    this.sent.push({ database, name, doc });
    if (name === "count") return { ok: 1, n: this.docs.filter((user) => matches(user, doc.query as Doc)).length };
    if (name === "find") {
      const projection = Object.keys(doc.projection as Doc);
      const page = this.docs
        .filter((user) => matches(user, doc.filter as Doc))
        .sort((a, b) => String(a._id).localeCompare(String(b._id)))
        .slice(0, Number(doc.limit))
        .map((user) => (this.ignoreProjection ? { ...user } : Object.fromEntries(Object.entries(user).filter(([key]) => projection.includes(key)))));
      return { ok: 1, cursor: { id: 0, firstBatch: page } };
    }
    if (name === "aggregate") {
      // The dump's _id type check: every seeded _id is a string.
      const match = (doc.pipeline as Array<{ $match?: Doc }>)[0]!.$match!;
      const any = this.docs.some((user) => matches(user, match));
      return { ok: 1, cursor: { id: 0, firstBatch: any ? [{ _id: "string" }] : [] } };
    }
    if (name === "update") {
      this.beforeUpdate?.(this.docs);
      let n = 0;
      for (const user of this.docs) {
        if (!matches(user, { secret: { $exists: true } })) continue;
        delete user.secret;
        n += 1;
      }
      return { ok: 1, n, nModified: n };
    }
    throw new Error(`fake has no handler for ${name}`);
  }
}

interface FakePlan {
  matched: number;
}

function fakeDumpStep(overrides: Partial<Step<FakePlan>> = {}): Step<FakePlan> {
  const count = async (ctx: { db: { command(database: DatabaseName, doc: CommandDocument): Promise<CommandReply> } }) =>
    Number((await ctx.db.command("target", { count: "users", query: PART.filter })).n);
  const unset = new WeakMap<FakePlan, number>();
  return {
    id: "fake-dump",
    version: 1,
    summary: "Unset secret on users (test double)",
    requiresPreApplyDump: true,
    inputs: { ns: "users", unset: ["secret"] },
    preApplyDump: [PART],
    preApplyDumpCoverage: { "secret-fields": "documents_unset" },
    async plan(ctx) {
      return { matched: await count(ctx) };
    },
    async apply(ctx, plan) {
      const reply = await ctx.db.command("target", { update: "users", updates: [{ q: PART.filter, u: { $unset: { secret: "" } }, multi: true }] });
      unset.set(plan, Number(reply.n));
    },
    appliedCounts(plan) {
      return { documents_unset: unset.get(plan) ?? 0 };
    },
    async verify(ctx) {
      const remaining = await count(ctx);
      return { ok: remaining === 0, reasons: remaining === 0 ? [] : [`${remaining} still carry secret`] };
    },
    counts(plan) {
      return { documents_matched: plan.matched };
    },
    ...overrides,
  };
}

function passAgo(ms: number, runId = "drill-run-41"): DrillEvidenceSource {
  return { newestScheduledPass: async (): Promise<DrillPass> => ({ runId, finishedAt: new Date(NOW.getTime() - ms) }) };
}

/** A dump directory sink that also counts `create` calls, so a refusal can be shown to take no dump. */
function countingSink(prefix: string): PreApplyDumpSink & { creates: number } {
  const inner = createDirectoryDumpSink(prefix);
  const sink = {
    creates: 0,
    create(key: string) {
      sink.creates += 1;
      return inner.create(key);
    },
  };
  return sink;
}

async function dumpDir(t: TestContext): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "ops-run-dump-cli-"));
  await chmod(dir, 0o700);
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

interface RunOptions {
  fake?: FakeUsers;
  steps?: RegisteredStep[];
  dump?: PreApplyDumpDeps;
  g4?: DrillEvidenceSource;
  now?: Date;
}

async function run(argv: string[], options: RunOptions = {}) {
  const fake = options.fake ?? new FakeUsers();
  let stdout = "";
  let stderr = "";
  const deps: Deps = {
    connect: async () => fake.connection(),
    g4: options.g4 ?? passAgo(2 * DAY),
    now: () => options.now ?? NOW,
    env: { OPS_RUN_MONGO_URI: URI },
    steps: createRegistry(options.steps ?? [fakeDumpStep()]),
    stdout: { write: (chunk: string) => (stdout += chunk) },
    stderr: { write: (chunk: string) => (stderr += chunk) },
    stdin: Readable.from([]),
    ...(options.dump ? { preApplyDump: options.dump } : {}),
  };
  const code = await main(argv, deps);
  return { code, stdout, stderr, fake };
}

function digestOf(stdout: string): string {
  const match = /^plan_digest: ([0-9a-f]{16})$/m.exec(stdout);
  assert.ok(match, `no plan_digest line in:\n${stdout}`);
  return match[1]!;
}

const DUMP_KEY = ["--pre-apply-dump", KEY];
const DRY_FLAGS = ["--environment", "preview", ...DUMP_KEY];
const APPLY_FLAGS = ["--apply", "--operator", "kunanon", "--environment", "preview", ...DUMP_KEY];
const DRY = ["fake-dump", ...DRY_FLAGS];
const APPLY = ["fake-dump", ...APPLY_FLAGS];

/** A dry-run, then an apply confirming its digest, against one fake and one dump configuration. */
async function dryThenApply(t: TestContext, options: Omit<RunOptions, "dump"> & { retentionDays?: number } = {}) {
  const prefix = await dumpDir(t);
  const sink = countingSink(prefix);
  const dump = { sink, retentionDays: options.retentionDays ?? 30 };
  const fake = options.fake ?? new FakeUsers();
  const dry = await run(DRY, { ...options, fake, dump });
  assert.equal(dry.code, EXIT.OK, dry.stderr);
  assert.equal(sink.creates, 0, "a dry-run takes no dump");
  const applied = await run([...APPLY, "--confirm-plan-digest", digestOf(dry.stdout)], { ...options, fake, dump });
  return { prefix, sink, fake, dry, applied };
}

// ---------------------------------------------------------------- (a) no dump location

test("(a) --apply of a dump step without a dump location exits 2 before connecting", async () => {
  const { code, stderr, fake } = await run([...APPLY, "--confirm-plan-digest", "0123456789abcdef"]);
  assert.equal(code, EXIT.USAGE);
  assert.equal(stderr, REFUSAL);
  assert.equal(fake.connects, 0);
  assert.deepEqual(fake.writes(), []);
});

// ---------------------------------------------------------------- (b) digest

test("(b) inputs_sha256 binds the dump parts and the retention days; the digest changes with the retention", async (t) => {
  const prefix = await dumpDir(t);
  const digestFor = async (dump?: PreApplyDumpDeps) => digestOf((await run(DRY, dump ? { dump } : {})).stdout);
  const sink = createDirectoryDumpSink(prefix);
  const thirty = await digestFor({ sink, retentionDays: 30 });
  const fortyFive = await digestFor({ sink, retentionDays: 45 });
  const unconfigured = await digestFor();
  assert.notEqual(thirty, fortyFive, "a different deletion window is a different digest");
  assert.notEqual(thirty, unconfigured);
  assert.notEqual(fortyFive, unconfigured);

  const expected = (retentionDays: number | null) =>
    computePlanDigest({
      step: "fake-dump",
      step_version: 1,
      target: FINGERPRINT,
      image_sha: "local",
      inputs_sha256: computeInputsSha256(
        { step: { ns: "users", unset: ["secret"] }, pre_apply_dump: { parts: [PART], retention_days: retentionDays } },
        KEY,
      ),
      g4_run_id: "drill-run-41",
      environment: "preview",
      plan: { matched: 3 },
    });
  assert.equal(thirty, expected(30));
  assert.equal(unconfigured, expected(null));
});

test("(b) a step without a dump keeps today's inputs hash, with or without a dump location", async (t) => {
  const prefix = await dumpDir(t);
  const { preApplyDump: _parts, preApplyDumpCoverage: _coverage, ...rest } = fakeDumpStep({ id: "fake-plain" });
  const plainStep = rest as Step<FakePlan>;
  const argv = ["fake-plain", ...DRY_FLAGS];
  const without = digestOf((await run(argv, { steps: [plainStep] })).stdout);
  const withDump = digestOf((await run(argv, { steps: [plainStep], dump: { sink: createDirectoryDumpSink(prefix), retentionDays: 30 } })).stdout);
  assert.equal(without, withDump);
  assert.equal(
    without,
    computePlanDigest({
      step: "fake-plain",
      step_version: 1,
      target: FINGERPRINT,
      image_sha: "local",
      inputs_sha256: computeInputsSha256({ ns: "users", unset: ["secret"] }, KEY),
      g4_run_id: "drill-run-41",
      environment: "preview",
      plan: { matched: 3 },
    }),
  );
});

// ---------------------------------------------------------------- (c) printed parts

test("(c) a dry-run prints the dump parts and the retention, and takes no dump", async (t) => {
  const prefix = await dumpDir(t);
  const sink = countingSink(prefix);
  const ids: PreApplyDumpPart = { name: "ids", ns: "users", filter: { stamped: { $exists: false } }, fields: [] };
  const twoParts = fakeDumpStep({
    preApplyDump: [{ ...PART, fields: ["secret", "token"] }, ids],
    preApplyDumpCoverage: { "secret-fields": "documents_unset", ids: "documents_unset" },
  });
  const { code, stdout, stderr, fake } = await run(DRY, { steps: [twoParts], dump: { sink, retentionDays: 30 } });
  assert.equal(code, EXIT.OK, stderr);
  assert.match(stdout, /^pre_apply_dump_parts: secret-fields gogocash\.users \[secret, token\]; ids gogocash\.users \[_id only\]$/m);
  assert.match(stdout, /^pre_apply_dump_retention_days: 30$/m);
  assert.match(stdout, new RegExp(`--confirm-plan-digest ${digestOf(stdout)} --pre-apply-dump mongodump/preview/fake-dump-1$`, "m"));
  assert.equal(sink.creates, 0);
  assert.deepEqual(await readdir(prefix), []);
  assert.deepEqual(fake.writes(), []);
  assert.ok(fake.sent.every((entry) => entry.name === "count"), "a dry-run reads no dumped value and takes no type check");
});

test("(c) a dry-run without a dump location says so, lists it among the missing inputs and prints no apply line", async () => {
  const { code, stdout } = await run(DRY);
  assert.equal(code, EXIT.OK);
  assert.match(stdout, /^pre_apply_dump_parts: secret-fields gogocash\.users \[secret\]$/m);
  assert.match(stdout, /^pre_apply_dump_retention_days: \(not configured\)$/m);
  assert.doesNotMatch(stdout, /--confirm-plan-digest/);
  assert.match(stdout, /^To apply: re-run this dry-run with .*OPS_RUN_PRE_APPLY_DUMP_PREFIX and OPS_RUN_PRE_APPLY_DUMP_RETENTION_DAYS.* to get the digest to confirm\.$/m);

  const bare = await run(["fake-dump"]);
  assert.match(
    bare.stdout,
    /re-run this dry-run with --environment <preview\|production> --pre-apply-dump <evidence key> and .*OPS_RUN_PRE_APPLY_DUMP_PREFIX/,
  );
});

// ---------------------------------------------------------------- (d) the dump itself

test("(d) apply takes the dump after the pre-checks and before the first write, and prints where it went", async (t) => {
  const { prefix, sink, fake, applied } = await dryThenApply(t);
  assert.equal(applied.code, EXIT.OK, applied.stderr);
  assert.equal(sink.creates, 1);
  assert.match(
    applied.stdout,
    /^pre_apply_dump: wrote mongodump\/preview\/fake-dump-1 \(documents: secret-fields 3; delete by the end of 2026-10-31 UTC\)$/m,
  );
  assert.deepEqual(fake.writes().map((entry) => entry.name), ["update"]);

  const names = fake.sent.map((entry) => entry.name);
  const firstWrite = names.indexOf("update");
  const finds = names.flatMap((name, index) => (name === "find" ? [index] : []));
  assert.ok(finds.length >= 2, "the part ends on an empty page");
  assert.ok(Math.max(...finds) < firstWrite, "every find comes before the first write");

  const dir = join(prefix, KEY);
  assert.deepEqual((await readdir(dir)).sort(), ["metadata.json", "secret-fields.bson.gz"]);
  const metadata = JSON.parse(await readFile(join(dir, "metadata.json"), "utf8")) as { delete_by: string; plan_digest: string };
  // 2026-10-02 plus 30 retention days, minus one: the last UTC day the dump may exist.
  assert.equal(metadata.delete_by, "2026-10-31");
  assert.equal(metadata.plan_digest, digestOf(applied.stdout));
  assert.doesNotMatch(applied.stdout + applied.stderr, SEEDED);
});

test("(d) a dump failure exits 1 before any write, and an existing key is left untouched", async (t) => {
  const prefix = await dumpDir(t);
  const sink = countingSink(prefix);
  const dump = { sink, retentionDays: 30 };
  const fake = new FakeUsers();
  const digest = digestOf((await run(DRY, { fake, dump })).stdout);
  await mkdir(join(prefix, KEY), { recursive: true, mode: 0o700 });

  const refused = await run([...APPLY, "--confirm-plan-digest", digest], { fake, dump });
  assert.equal(refused.code, EXIT.UNEXPECTED);
  assert.match(refused.stderr, /^ops-run: pre-apply dump failed before any write: PreApplyDumpError \(KEY_EXISTS\)/m);
  assert.deepEqual(fake.writes(), []);
  assert.deepEqual(await readdir(join(prefix, KEY)), [], "the existing key directory is untouched");
  assert.doesNotMatch(refused.stdout, /^verify:/m);
});

test("(d) a document with an unexpected key halts the dump with zero writes, no value printed and no partial directory", async (t) => {
  const fake = new FakeUsers();
  fake.ignoreProjection = true;
  const { prefix, applied } = await dryThenApply(t, { fake });
  assert.equal(applied.code, EXIT.UNEXPECTED);
  assert.match(applied.stderr, /^ops-run: pre-apply dump failed before any write: PreApplyDumpError \(FIELDS\)/m);
  assert.deepEqual(fake.writes(), []);
  await assert.rejects(lstat(join(prefix, KEY)), { code: "ENOENT" });
  assert.doesNotMatch(applied.stdout + applied.stderr, SEEDED);
});

test("(d) a stale digest, a G4 refusal or a ledger pre-check refusal takes no dump and sends no write", async (t) => {
  const prefix = await dumpDir(t);
  const sink = countingSink(prefix);
  const dump = { sink, retentionDays: 30 };

  const fake = new FakeUsers();
  const stale = digestOf((await run(DRY, { fake, dump })).stdout);
  fake.docs.push({ _id: "u5", secret: "synthetic-secret-5" });
  const mismatch = await run([...APPLY, "--confirm-plan-digest", stale], { fake, dump });
  assert.equal(mismatch.code, EXIT.DIGEST_MISMATCH);

  const noG4: DrillEvidenceSource = { newestScheduledPass: async () => null };
  const fresh = digestOf((await run(DRY, { fake, dump, g4: noG4 })).stdout);
  const g4 = await run([...APPLY, "--confirm-plan-digest", fresh], { fake, dump, g4: noG4 });
  assert.equal(g4.code, EXIT.G4_REFUSED);

  // A registry-controlled id the ledger checker rejects stands in for any draft it would refuse.
  const id = "0123456789abcdef01234567";
  const rejected = fakeDumpStep({ id });
  const ledgerFresh = digestOf((await run([id, ...DRY_FLAGS], { fake, dump, steps: [rejected] })).stdout);
  const ledger = await run([id, ...APPLY_FLAGS, "--confirm-plan-digest", ledgerFresh], { fake, dump, steps: [rejected] });
  assert.equal(ledger.code, EXIT.USAGE, ledger.stderr);

  assert.equal(sink.creates, 0);
  assert.deepEqual(await readdir(prefix), []);
  assert.deepEqual(fake.writes(), []);
});

// ---------------------------------------------------------------- (e) post_counts and the ledger draft

test("(e) post_counts gain one dumped count per part, and the draft names the key and the last day the dump may exist", async (t) => {
  const { applied } = await dryThenApply(t);
  assert.equal(applied.code, EXIT.OK, applied.stderr);
  // Per part, never a sum: a sum of parts that overlap cannot be matched against what each update changed.
  assert.match(applied.stdout, /^post_counts: \{"documents_matched":0,"documents_unset":3,"pre_apply_dump_documents_secret_fields":3\}$/m);
  assert.doesNotMatch(applied.stdout, /"pre_apply_dump_documents":/);
  assert.match(applied.stdout, /^pre_counts: \{"documents_matched":3\}$/m);
  const draft = applied.stdout.slice(applied.stdout.indexOf("---\nstep_id:"));
  assert.deepEqual(ledgerCheck.validateEntry(draft), []);
  assert.match(draft, /The pre-apply dump is evidence key mongodump\/preview\/fake-dump-1, to be deleted by the end of 2026-10-31 \(UTC\)\./);
  assert.match(draft, /^run_id: drill-run-41\napplied_at: 2026-10-02T12:00:00Z\n/m);
});

test("(f) an apply that changes more documents of a part than the dump holds fails verify with exit 5, naming the part and both counts", async (t) => {
  const fake = new FakeUsers();
  // A document gains the field after the dump and before the update, so the update unsets one the dump does not hold.
  fake.beforeUpdate = (docs) => docs.push({ _id: "u5", secret: "synthetic-secret-5" });
  const { applied } = await dryThenApply(t, { fake });
  assert.equal(applied.code, EXIT.VERIFY_FAILED, applied.stderr);
  assert.match(
    applied.stderr,
    /^ops-run: verify FAILED after apply: pre-apply dump part secret-fields: the apply changed 4 documents but the dump holds 3, so the dump is not a complete rollback\.$/m,
  );
  assert.doesNotMatch(applied.stdout, /^result: PASS$/m, "no PASS ledger draft");
  assert.doesNotMatch(applied.stdout + applied.stderr, SEEDED);
});

test("(g) the dump runs while the guard is in the read phase: a write attempted during the dump is refused and never sent", async (t) => {
  const prefix = await dumpDir(t);
  const inner = createDirectoryDumpSink(prefix);
  let stepDb: { command(database: DatabaseName, doc: CommandDocument): Promise<CommandReply> } | null = null;
  const attempts: string[] = [];
  // The sink runs inside the dump phase. It tries a write through the same guarded handle the step plans with.
  const probing: PreApplyDumpSink = {
    async create(key: string) {
      const outcome = await stepDb!.command("target", { update: "users", updates: [{ q: {}, u: { $set: { probe: 1 } }, multi: true }] }).then(
        () => "sent",
        (error: unknown) => (error instanceof CommandRefusedError ? error.reason : "other"),
      );
      attempts.push(outcome);
      return inner.create(key);
    },
  };
  const base = fakeDumpStep();
  const step = fakeDumpStep({
    async plan(ctx) {
      stepDb = ctx.db;
      return base.plan(ctx);
    },
  });
  const fake = new FakeUsers();
  const dump = { sink: probing, retentionDays: 30 };
  const dry = await run(DRY, { fake, dump, steps: [step] });
  const applied = await run([...APPLY, "--confirm-plan-digest", digestOf(dry.stdout)], { fake, dump, steps: [step] });
  assert.equal(applied.code, EXIT.OK, applied.stderr);
  assert.deepEqual(attempts, ["writes are refused outside the apply phase"]);
  assert.deepEqual(fake.writes().map((entry) => entry.doc.updates), [[{ q: PART.filter, u: { $unset: { secret: "" } }, multi: true }]], "only the step's own update was sent");
});

test("applied_at is the time verify finished, rounded up to the whole second in UTC", async (t) => {
  assert.equal(formatAppliedAt(new Date("2026-10-02T12:00:00.000Z")), "2026-10-02T12:00:00Z");
  assert.equal(formatAppliedAt(new Date("2026-10-02T12:00:00.001Z")), "2026-10-02T12:00:01Z");
  assert.equal(formatAppliedAt(new Date("2026-12-31T23:59:59.999Z")), "2027-01-01T00:00:00Z");
  assert.throws(() => formatAppliedAt(new Date(Number.NaN)), TypeError);

  const exact = await dryThenApply(t, { now: new Date("2026-10-02T12:00:00.000Z") });
  assert.match(exact.applied.stdout, /^applied_at: 2026-10-02T12:00:00Z$/m);
  const late = await dryThenApply(t, { now: new Date("2026-10-02T12:00:00.001Z") });
  assert.equal(late.applied.code, EXIT.OK, late.applied.stderr);
  assert.match(late.applied.stdout, /^applied_at: 2026-10-02T12:00:01Z$/m);
  assert.deepEqual(ledgerCheck.validateEntry(late.applied.stdout.slice(late.applied.stdout.indexOf("---\nstep_id:"))), []);
});

// ---------------------------------------------------------------- registry

function fakeCheck(overrides: Record<string, unknown> = {}): CheckStep {
  return {
    kind: "check",
    id: "fake-check",
    version: 1,
    summary: "A read-only check (test double)",
    async plan() {
      return {};
    },
    evaluate: () => ({ ok: true, reasons: [], notes: [] }),
    counts: () => ({}),
    ...overrides,
  } as CheckStep;
}

test("the registry refuses a dump spec on a check, without requiresPreApplyDump, or with a malformed part", () => {
  assert.throws(() => createRegistry([fakeCheck({ preApplyDump: [PART] })]), /preApplyDump/);
  assert.throws(() => createRegistry([fakeDumpStep({ requiresPreApplyDump: undefined })]), /requiresPreApplyDump/);
  assert.throws(() => createRegistry([fakeDumpStep({ requiresPreApplyDump: false })]), /requiresPreApplyDump/);

  const malformed: Array<[string, unknown]> = [
    ["not a list", PART],
    ["empty", []],
    ["a bad name", [{ ...PART, name: "Secret Fields" }]],
    ["a name too long", [{ ...PART, name: `a${"b".repeat(32)}` }]],
    ["a duplicate name", [PART, { ...PART }]],
    ["a system collection", [{ ...PART, ns: "system.users" }]],
    ["a dotted collection path", [{ ...PART, ns: "users/../x" }]],
    ["an empty collection", [{ ...PART, ns: "" }]],
    ["a dotted field", [{ ...PART, fields: ["profile.secret"] }]],
    ["an _id field", [{ ...PART, fields: ["_id"] }]],
    ["a repeated field", [{ ...PART, fields: ["secret", "secret"] }]],
    ["fields not a list", [{ ...PART, fields: "secret" }]],
    ["a filter that is not an object", [{ ...PART, filter: [] }]],
    ["a filter that is not plain JSON", [{ ...PART, filter: { at: new Date(0) } }]],
    ["an extra key", [{ ...PART, projection: {} }]],
    ["a missing key", [{ name: PART.name, ns: PART.ns, fields: PART.fields }]],
  ];
  for (const [label, parts] of malformed) {
    assert.throws(() => createRegistry([fakeDumpStep({ preApplyDump: parts as PreApplyDumpPart[] })]), /preApplyDump/, label);
  }
  // Fields may be empty: the part then records _id only.
  assert.deepEqual(createRegistry([fakeDumpStep({ preApplyDump: [{ ...PART, fields: [] }] })]).ids, ["fake-dump"]);
});

test("the registry requires a dump step to map every part, and only its parts, to an appliedCounts key", () => {
  const refused: Array<[string, Partial<Step<FakePlan>>]> = [
    ["no coverage", { preApplyDumpCoverage: undefined }],
    ["a missing part", { preApplyDumpCoverage: {} }],
    ["an unknown part", { preApplyDumpCoverage: { "secret-fields": "documents_unset", other: "documents_unset" } }],
    ["a malformed key", { preApplyDumpCoverage: { "secret-fields": "Documents Unset" } }],
    ["a non-string key", { preApplyDumpCoverage: { "secret-fields": 3 } as unknown as Record<string, string> }],
    ["no appliedCounts", { appliedCounts: undefined }],
  ];
  for (const [label, overrides] of refused) {
    assert.throws(() => createRegistry([fakeDumpStep(overrides)]), /preApplyDumpCoverage|appliedCounts/, label);
  }
  const { preApplyDump: _parts, ...coverageOnly } = fakeDumpStep();
  assert.throws(() => createRegistry([coverageOnly as Step<FakePlan>]), /preApplyDumpCoverage/, "coverage without a dump");
  assert.throws(() => createRegistry([fakeCheck({ preApplyDumpCoverage: {} })]), /preApplyDumpCoverage/, "a check");
});

test("the registry still accepts requiresPreApplyDump without a dump spec (the key-only form)", () => {
  const { preApplyDump: _parts, preApplyDumpCoverage: _coverage, ...keyOnly } = fakeDumpStep();
  assert.deepEqual(createRegistry([keyOnly as Step<FakePlan>]).ids, ["fake-dump"]);
});

test("every irreversible step in the real registry declares a non-empty dump spec", async () => {
  const { registry } = await import("../src/steps/index.ts");
  const irreversible = registry.ids.filter((id) => (registry.get(id) as Step | undefined)?.requiresPreApplyDump === true);
  assert.ok(irreversible.includes("purge-identity-documents"));
  assert.ok(irreversible.includes("backfill-gototrack-detection-retention"));
  for (const id of irreversible) {
    const step = registry.get(id) as Step;
    const parts = step.preApplyDump;
    assert.ok(Array.isArray(parts) && parts.length > 0, `${id} declares the parts its dump takes`);
    assert.deepEqual(Object.keys(step.preApplyDumpCoverage ?? {}).sort(), parts.map((part) => part.name).sort(), `${id} maps every part to an applied count`);
  }
});

// ---------------------------------------------------------------- bin/ops-run.ts

const BIN = fileURLToPath(new URL("../bin/ops-run.ts", import.meta.url));
/** Nothing listens here; a run that reached connect would fail after server selection, not exit 2. */
const UNREACHABLE = "mongodb://127.0.0.1:9/gogocash";

function spawnBin(argv: string[], env: Record<string, string>) {
  const result = spawnSync(process.execPath, [BIN, ...argv], {
    encoding: "utf8",
    env: { PATH: process.env.PATH ?? "", OPS_RUN_MONGO_URI: UNREACHABLE, ...env },
    timeout: 30_000,
  });
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

test("bin: a malformed dump configuration exits 2 at startup with a fixed message that echoes no value", () => {
  const prefix = "OPS_RUN_PRE_APPLY_DUMP_PREFIX";
  const days = "OPS_RUN_PRE_APPLY_DUMP_RETENTION_DAYS";
  const cases: Array<Record<string, string>> = [
    { [prefix]: "/synthetic-dumps" },
    { [days]: "30" },
    { [prefix]: "synthetic-relative", [days]: "30" },
    { [prefix]: "/synthetic-dumps", [days]: "61" },
  ];
  const messages = new Set<string>();
  for (const env of cases) {
    const { status, stdout, stderr } = spawnBin(["purge-identity-documents"], env);
    assert.equal(status, EXIT.USAGE, JSON.stringify(env));
    assert.equal(stdout, "", "nothing ran");
    assert.match(stderr, /^ops-run: refusing to start: OPS_RUN_PRE_APPLY_DUMP_PREFIX and OPS_RUN_PRE_APPLY_DUMP_RETENTION_DAYS must/);
    assert.doesNotMatch(stderr, /synthetic-|\b61\b/, "no value is echoed");
    messages.add(stderr);
  }
  assert.equal(messages.size, 1, "one fixed message for every malformed configuration");
});

test("bin: with no dump location, --apply of the identity purge exits 2 before connecting", () => {
  const { status, stderr } = spawnBin(
    ["purge-identity-documents", ...APPLY_FLAGS, "--confirm-plan-digest", "0123456789abcdef"],
    {},
  );
  assert.equal(status, EXIT.USAGE, stderr);
  assert.equal(
    stderr,
    "ops-run: Refusing to apply: purge-identity-documents takes a field-only pre-apply dump and no dump location is configured " +
      "(set OPS_RUN_PRE_APPLY_DUMP_PREFIX and OPS_RUN_PRE_APPLY_DUMP_RETENTION_DAYS).\n",
  );
});
