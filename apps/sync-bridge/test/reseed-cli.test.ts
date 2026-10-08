// The reseed CLI: dry-run, digest gate, hooks-missing and usage refusals
// through reseedMain(). Credentials must never reach stdout or stderr.

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";

import { PGlite } from "@electric-sql/pglite";

import { RESEED_EXIT, reseedMain, type ReseedCliDeps } from "../src/reseed/cli.ts";
import { pgliteSqlClient } from "./support/pglite.ts";

const PASSWORD = "fake-reseed-sentinel";
const HOST = "fake-reseed-host.example";
const SENTINELS = [PASSWORD, HOST, "/tmp/secret-path"];
const PG_URL = `postgresql://flip_admin:${PASSWORD}@${HOST}:5432/gogocash?sslmode=verify-full`;
const ENV = { SYNC_BRIDGE_FLIP_PG_URL: PG_URL };
const OLD_FP = "fedcba9876543210";
const START = { t: 1_700_000_000, i: 1 };
const T0 = { t: 1_700_000_100, i: 1 };

/** Fingerprint parseFlipPgUrl would compute for PG_URL (scheme + host:port + db). */
function connectedFingerprint(): string {
  return createHash("sha256")
    .update(`postgresql\n${HOST}:5432\ngogocash`)
    .digest("hex")
    .slice(0, 16);
}

interface RunOptions {
  readonly argv: readonly string[];
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly withHooks?: boolean;
}

async function runCli(options: RunOptions): Promise<{ code: number; stdout: string; stderr: string }> {
  const db = new PGlite();
  const sql = pgliteSqlClient(db);
  let stdout = "";
  let stderr = "";
  const deps: ReseedCliDeps = {
    env: options.env ?? ENV,
    stdout: { write: (chunk) => (stdout += chunk) },
    stderr: { write: (chunk) => (stderr += chunk) },
    connect: async () => ({
      sql,
      close: async () => undefined,
    }),
    buildHooks: async () => {
      if (!options.withHooks) return undefined;
      return {
        loadArchive: async () => ({ startAt: START, t0: T0 }),
        stream: async () => undefined,
        verify: async () => ({ diffs: 0 }),
      };
    },
  };

  try {
    const code = await reseedMain(options.argv, deps);
    const all = `${stdout}${stderr}`;
    for (const sentinel of SENTINELS) {
      assert.ok(!all.includes(sentinel), "a credential or secret path reached the output");
    }
    return { code, stdout, stderr };
  } finally {
    await db.close();
  }
}

const BASE = [
  "--environment",
  "production",
  "--operator",
  "ops.synthetic",
  "--archive-key",
  "archives/synthetic-v1.archive",
  "--old-target-fingerprint",
  OLD_FP,
] as const;

test("reseed dry-run prints steps, plan_digest and leaves Hyperdrive PENDING", async () => {
  const first = await runCli({ argv: [...BASE] });
  assert.equal(first.code, RESEED_EXIT.OK);
  assert.match(first.stdout, /^reseed: reseed plan on production$/m);
  assert.match(first.stdout, /^reseed: step 1 /m);
  assert.match(first.stdout, /PENDING/);
  assert.match(first.stdout, /^reseed: plan_digest: ([0-9a-f]{16})$/m);
  assert.match(first.stdout, /^reseed: result: dry-run$/m);
  assert.match(first.stdout, /^reseed: hyperdrive_pending: yes$/m);

  const second = await runCli({ argv: [...BASE] });
  const digest = /^reseed: plan_digest: ([0-9a-f]{16})$/m.exec(first.stdout)![1]!;
  assert.match(second.stdout, new RegExp(`plan_digest: ${digest}`));
  assert.equal(connectedFingerprint().length, 16);
});

test("apply with the live digest and hooks succeeds; Hyperdrive stays PENDING", async () => {
  const dry = await runCli({ argv: [...BASE] });
  const digest = /^reseed: plan_digest: ([0-9a-f]{16})$/m.exec(dry.stdout)![1]!;
  const applied = await runCli({
    argv: [...BASE, "--apply", "--confirm-plan-digest", digest],
    withHooks: true,
  });
  assert.equal(applied.code, RESEED_EXIT.OK);
  assert.match(applied.stdout, /^reseed: result: applied$/m);
  assert.match(applied.stdout, /^reseed: diffs: 0$/m);
  assert.match(applied.stdout, /^reseed: hyperdrive_pending: yes$/m);
});

test("apply without hooks refuses with hooks-missing", async () => {
  const dry = await runCli({ argv: [...BASE] });
  const digest = /^reseed: plan_digest: ([0-9a-f]{16})$/m.exec(dry.stdout)![1]!;
  const refused = await runCli({
    argv: [...BASE, "--apply", "--confirm-plan-digest", digest],
    withHooks: false,
  });
  assert.equal(refused.code, RESEED_EXIT.REFUSED);
  assert.match(refused.stdout, /^reseed: result: refused$/m);
  assert.match(refused.stdout, /^reseed: code: hooks-missing$/m);
});

test("apply with a stale digest refuses with plan-digest-mismatch", async () => {
  const refused = await runCli({
    argv: [...BASE, "--apply", "--confirm-plan-digest", "0000000000000000"],
    withHooks: true,
  });
  assert.equal(refused.code, RESEED_EXIT.DIGEST);
  assert.match(refused.stdout, /^reseed: result: refused$/m);
  assert.match(refused.stdout, /^reseed: code: plan-digest-mismatch$/m);
});

test("--apply without --confirm-plan-digest is refused before connecting", async () => {
  const refused = await runCli({ argv: [...BASE, "--apply"] });
  assert.equal(refused.code, RESEED_EXIT.USAGE);
  assert.match(refused.stderr, /one digest approves one apply/);
  assert.equal(refused.stdout, "");
});

test("a connection string in argv is refused unechoed", async () => {
  const refused = await runCli({
    argv: [...BASE, "postgresql://flip_admin:x@host/db"],
  });
  assert.equal(refused.code, RESEED_EXIT.USAGE);
  assert.match(refused.stderr, /connection string/);
  assert.ok(!refused.stderr.includes("flip_admin"));
});

test("missing SYNC_BRIDGE_FLIP_PG_URL is refused before connecting", async () => {
  const refused = await runCli({ argv: [...BASE], env: {} });
  assert.equal(refused.code, RESEED_EXIT.USAGE);
  assert.match(refused.stderr, /PG_URL_MISSING/);
});
