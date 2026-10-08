// The flip/rollback CLI (#3389): dry-run, apply, digest-mismatch and usage
// refusals through flipMain(), with fake ports over the flip suite's PGlite
// install. Credentials and paths must never reach stdout or stderr.

import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { PGlite } from "@electric-sql/pglite";

import { createReverseConsumer } from "../src/reverse/consumer.ts";
import { FLIP_EXIT, flipMain, type FlipCliDeps } from "../src/flip/cli.ts";
import { runFlip } from "../src/flip/flip.ts";
import { MANIFEST_ROLES } from "../src/flip/grants.ts";
import { FLIP_INPUT_SCHEMA } from "../src/flip/input.ts";
import { pgliteSqlClient } from "./support/pglite.ts";
import {
  BARRIER_AT,
  BARRIER_ID,
  flipInput,
  NOTES_SPEC,
  prepareFlip,
  type FlipHarness,
} from "./support/flip-suite.ts";
import { accountsNamespace, memoryTarget, oid } from "./support/reverse-consumer-suite.ts";
import { ACCOUNTS_NS, ACCOUNTS_SPEC } from "./support/reverse-enqueue-suite.ts";

const PASSWORD = "fake-flip-sentinel";
const HOST = "fake-flip-host.example";
const SENTINELS = [PASSWORD, HOST, "/tmp/secret-path"];
const PG_URL = `postgresql://flip_admin:${PASSWORD}@${HOST}:5432/gogocash?sslmode=verify-full`;
const ENV = { SYNC_BRIDGE_FLIP_PG_URL: PG_URL };
const NOW = new Date(Date.UTC(2026, 9, 8, 12, 0, 0));
const ID_A = "65b0000000000000000000a1";

function flipFile(): string {
  return JSON.stringify({
    schema: FLIP_INPUT_SCHEMA,
    route: "A",
    scope: { label: "w4", groups: [{ ns: ACCOUNTS_NS, group: "profile" }] },
    specs: [ACCOUNTS_SPEC, NOTES_SPEC],
    app_roles: ["app_rw"],
    dml_role: null,
    barrier: {
      database: "gogocash",
      id: BARRIER_ID,
      cluster_time: { t: BARRIER_AT.t, i: BARRIER_AT.i },
    },
    barrier_timeout_seconds: 20,
    constraints: null,
  });
}

function rollbackFile(): string {
  return JSON.stringify({
    schema: FLIP_INPUT_SCHEMA,
    route: "A",
    scope: { label: "w4", groups: [{ ns: ACCOUNTS_NS, group: "profile" }] },
    specs: [ACCOUNTS_SPEC, NOTES_SPEC],
    app_roles: ["app_rw"],
    fence_roles: ["app_rw"],
    max_batches: 100,
  });
}

interface RunOptions {
  readonly argv: readonly string[];
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly input?: string;
  readonly prepare?: (h: FlipHarness) => Promise<void>;
  /** When set, the harness is flipped first (for rollback cases). */
  readonly flipped?: boolean;
}

async function runCli(options: RunOptions): Promise<{ code: number; stdout: string; stderr: string }> {
  const dir = mkdtempSync(join(tmpdir(), "sync-bridge-flip-cli-"));
  const inputPath = join(dir, "input.json");
  writeFileSync(inputPath, options.input ?? (options.argv[0] === "rollback" ? rollbackFile() : flipFile()));
  const db = new PGlite();
  const sql = pgliteSqlClient(db);
  const h: FlipHarness = { sql, app: "app_rw", grants: MANIFEST_ROLES, close: () => db.close() };
  await prepareFlip(h);
  if (options.flipped) {
    const dry = await runFlip(sql, flipInput(h));
    const applied = await runFlip(sql, flipInput(h), { apply: true, confirmPlanDigest: dry.plan.digest });
    assert.equal(applied.result, "applied");
  }
  await options.prepare?.(h);

  let stdout = "";
  let stderr = "";
  const deps: FlipCliDeps = {
    env: options.env ?? ENV,
    stdout: { write: (chunk) => (stdout += chunk) },
    stderr: { write: (chunk) => (stderr += chunk) },
    now: () => NOW,
    connect: async () => ({
      sql,
      close: async () => undefined,
    }),
    buildConsumer: async () => {
      const target = memoryTarget();
      target.seed(ACCOUNTS_NS, { _id: oid(ID_A), tier: "gold", email: "a@example.invalid" });
      const consumer = createReverseConsumer({
        sql,
        target,
        namespaces: [accountsNamespace()],
      });
      return { consumer, close: async () => undefined };
    },
    readInputFile: async () => options.input ?? (options.argv[0] === "rollback" ? rollbackFile() : flipFile()),
  };

  // Replace --input placeholder with the real absolute path.
  const argv = options.argv.map((arg) => (arg === "__INPUT__" ? inputPath : arg));
  try {
    const code = await flipMain(argv, deps);
    const all = `${stdout}${stderr}`;
    for (const sentinel of SENTINELS) {
      assert.ok(!all.includes(sentinel), "a credential or secret path reached the output");
    }
    assert.ok(!all.includes(PASSWORD));
    return { code, stdout, stderr };
  } finally {
    await h.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

const BASE = ["--environment", "production", "--operator", "ops.synthetic", "--input", "__INPUT__"] as const;

test("flip dry-run prints steps and a stable plan_digest and writes nothing", async () => {
  const first = await runCli({ argv: ["flip", ...BASE] });
  assert.equal(first.code, FLIP_EXIT.OK);
  assert.match(first.stdout, /^flip: flip plan on production$/m);
  assert.match(first.stdout, /^flip: step 1 /m);
  assert.match(first.stdout, /^flip: plan_digest: ([0-9a-f]{16})$/m);
  assert.match(first.stdout, /^flip: result: dry-run$/m);
  assert.doesNotMatch(first.stdout, /ledger draft/);

  const second = await runCli({ argv: ["flip", ...BASE] });
  const digest = /^flip: plan_digest: ([0-9a-f]{16})$/m.exec(first.stdout)![1]!;
  assert.match(second.stdout, new RegExp(`plan_digest: ${digest}`));
});

test("flip apply with the live digest moves ownership and prints the ledger draft", async () => {
  const dry = await runCli({ argv: ["flip", ...BASE] });
  const digest = /^flip: plan_digest: ([0-9a-f]{16})$/m.exec(dry.stdout)![1]!;
  const applied = await runCli({
    argv: ["flip", ...BASE, "--apply", "--confirm-plan-digest", digest],
  });
  assert.equal(applied.code, FLIP_EXIT.OK);
  assert.match(applied.stdout, /^flip: result: applied$/m);
  assert.match(applied.stdout, /ledger draft:/);
  assert.match(applied.stdout, /step_id: cutover-switch/);
  assert.match(applied.stdout, /scope: w4/);
  assert.match(applied.stdout, new RegExp(`plan_digest: ${digest}`));
});

test("flip --apply with a stale digest refuses with plan-digest-mismatch and writes nothing", async () => {
  const refused = await runCli({
    argv: ["flip", ...BASE, "--apply", "--confirm-plan-digest", "0000000000000000"],
  });
  assert.equal(refused.code, FLIP_EXIT.DIGEST);
  assert.match(refused.stdout, /^flip: result: refused$/m);
  assert.match(refused.stdout, /^flip: code: plan-digest-mismatch$/m);
  assert.doesNotMatch(refused.stdout, /ledger draft/);
});

test("--apply without --confirm-plan-digest is refused before connecting", async () => {
  const refused = await runCli({ argv: ["flip", ...BASE, "--apply"] });
  assert.equal(refused.code, FLIP_EXIT.USAGE);
  assert.match(refused.stderr, /one digest approves one apply/);
  assert.equal(refused.stdout, "");
});

test("a connection string in argv is refused unechoed", async () => {
  const refused = await runCli({
    argv: ["flip", ...BASE, "postgresql://flip_admin:x@host/db"],
  });
  assert.equal(refused.code, FLIP_EXIT.USAGE);
  assert.match(refused.stderr, /connection string/);
  assert.ok(!refused.stderr.includes("flip_admin"));
});

test("missing SYNC_BRIDGE_FLIP_PG_URL is refused before connecting", async () => {
  const refused = await runCli({ argv: ["flip", ...BASE], env: {} });
  assert.equal(refused.code, FLIP_EXIT.USAGE);
  assert.match(refused.stderr, /PG_URL_MISSING/);
});

test("rollback dry-run prints steps and PENDING external steps", async () => {
  const dry = await runCli({ argv: ["rollback", ...BASE], flipped: true });
  assert.equal(dry.code, FLIP_EXIT.OK);
  assert.match(dry.stdout, /^flip: rollback plan on production$/m);
  assert.match(dry.stdout, /PENDING/);
  assert.match(dry.stdout, /^flip: plan_digest: ([0-9a-f]{16})$/m);
  assert.match(dry.stdout, /^flip: result: dry-run$/m);
});

test("rollback apply with the live digest and digest-mismatch", async () => {
  const dry = await runCli({ argv: ["rollback", ...BASE], flipped: true });
  const digest = /^flip: plan_digest: ([0-9a-f]{16})$/m.exec(dry.stdout)![1]!;

  const mismatch = await runCli({
    argv: ["rollback", ...BASE, "--apply", "--confirm-plan-digest", "1111111111111111"],
    flipped: true,
  });
  assert.equal(mismatch.code, FLIP_EXIT.DIGEST);
  assert.match(mismatch.stdout, /plan-digest-mismatch/);

  const applied = await runCli({
    argv: ["rollback", ...BASE, "--apply", "--confirm-plan-digest", digest],
    flipped: true,
  });
  assert.equal(applied.code, FLIP_EXIT.OK);
  assert.match(applied.stdout, /^flip: result: applied$/m);
  assert.match(applied.stdout, /step_id: cutover-rollback/);
  assert.match(applied.stdout, /scope: w4/);
});

test("--dry-run beats --apply", async () => {
  const dry = await runCli({
    argv: ["flip", ...BASE, "--apply", "--confirm-plan-digest", "aaaaaaaaaaaaaaaa", "--dry-run"],
  });
  assert.equal(dry.code, FLIP_EXIT.OK);
  assert.match(dry.stdout, /result: dry-run/);
});
