// The erasure-replay CLI (I9): dry-run, digest gate, scan exit codes and
// usage refusals through erasureReplayMain(), with fake ports over PGlite.
// Credentials and paths must never reach stdout or stderr.

import assert from "node:assert/strict";
import { test } from "node:test";

import { PGlite } from "@electric-sql/pglite";

import {
  ERASURE_EXIT,
  erasureReplayMain,
  type ErasureCliDeps,
} from "../src/erasure/cli.ts";
import {
  hmacContact,
  recordErasure,
  userIdFromHex,
} from "../src/erasure/index.ts";
import { applySyncSchema } from "../src/state/store.ts";
import { pgliteSqlClient } from "./support/pglite.ts";

const PASSWORD = "fake-erasure-sentinel";
const HOST = "fake-erasure-host.example";
const SENTINELS = [PASSWORD, HOST, "/tmp/secret-path"];
const PG_URL = `postgresql://flip_admin:${PASSWORD}@${HOST}:5432/gogocash?sslmode=verify-full`;
const ENV = { SYNC_BRIDGE_FLIP_PG_URL: PG_URL };
const NOW = new Date(Date.UTC(2026, 9, 8, 12, 0, 0));
const SECRET = "x".repeat(32);
const USER_A = "a".repeat(24);
const RESTORE = "2026-10-01T00:00:00.000Z";
const ERASED_AT = new Date("2026-10-05T00:00:00.000Z");

async function prepareDb(db: PGlite): Promise<ReturnType<typeof pgliteSqlClient>> {
  const sql = pgliteSqlClient(db);
  await applySyncSchema(sql);
  await db.exec(`
    CREATE SCHEMA IF NOT EXISTS identity;
    CREATE TABLE IF NOT EXISTS identity.users (
      id text PRIMARY KEY,
      anonymized_at timestamptz,
      disabled boolean,
      email text,
      mobile text,
      username text,
      "verified_phone_e164" text,
      "avatar_url" text,
      address text,
      city text,
      state text,
      "updatedAt" timestamptz
    );
  `);
  return sql;
}

interface RunOptions {
  readonly argv: readonly string[];
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly seed?: "clean" | "dirty" | "empty";
}

async function runCli(options: RunOptions): Promise<{ code: number; stdout: string; stderr: string }> {
  const db = new PGlite();
  const sql = await prepareDb(db);
  const seed = options.seed ?? "empty";
  if (seed !== "empty") {
    const id = userIdFromHex(USER_A)!;
    if (seed === "dirty") {
      await sql.query(
        `INSERT INTO identity.users (id, anonymized_at, email) VALUES ($1, NULL, 'x@example.invalid')`,
        [USER_A],
      );
    }
    await recordErasure(sql, {
      userId: id,
      emailHmac: hmacContact(SECRET, "x@example.invalid"),
      phoneHmac: null,
      erasedAt: ERASED_AT,
      store: "mongo",
    });
    // clean = ledger entry only (no live identity.users / raw.docs PII).
  }

  let stdout = "";
  let stderr = "";
  const deps: ErasureCliDeps = {
    env: options.env ?? ENV,
    stdout: { write: (chunk) => (stdout += chunk) },
    stderr: { write: (chunk) => (stderr += chunk) },
    now: () => NOW,
    connect: async () => ({
      sql,
      mongo: null,
      close: async () => undefined,
    }),
  };

  try {
    const code = await erasureReplayMain(options.argv, deps);
    const all = `${stdout}${stderr}`;
    for (const sentinel of SENTINELS) {
      assert.ok(!all.includes(sentinel), "a credential or secret path reached the output");
    }
    assert.ok(!all.includes(PASSWORD));
    assert.ok(!all.includes(USER_A), "a user id hex must not reach the output");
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
  "--restore-point",
  RESTORE,
] as const;

test("erasure-replay dry-run prints steps, plan_digest and a clean scan", async () => {
  const first = await runCli({ argv: [...BASE], seed: "empty" });
  assert.equal(first.code, ERASURE_EXIT.OK);
  assert.match(first.stdout, /^erasure-replay: erasure-replay plan on production$/m);
  assert.match(first.stdout, /^erasure-replay: step 1 /m);
  assert.match(first.stdout, /^erasure-replay: plan_digest: ([0-9a-f]{16})$/m);
  assert.match(first.stdout, /^erasure-replay: result: dry-run$/m);
  assert.match(first.stdout, /erased_subjects_present=0/);
  assert.doesNotMatch(first.stdout, /ledger draft/);

  const second = await runCli({ argv: [...BASE], seed: "empty" });
  const digest = /^erasure-replay: plan_digest: ([0-9a-f]{16})$/m.exec(first.stdout)![1]!;
  assert.match(second.stdout, new RegExp(`plan_digest: ${digest}`));
});

test("--t-rb is accepted as an alias for --restore-point", async () => {
  const result = await runCli({
    argv: [
      "--environment",
      "preview",
      "--operator",
      "ops.synthetic",
      "--t-rb",
      RESTORE,
    ],
    seed: "empty",
  });
  assert.equal(result.code, ERASURE_EXIT.OK);
  assert.match(result.stdout, /plan_digest:/);
});

test("dry-run exits non-zero when the dual-store scan is unclean", async () => {
  const dirty = await runCli({ argv: [...BASE], seed: "dirty" });
  assert.equal(dirty.code, ERASURE_EXIT.REFUSED);
  assert.match(dirty.stdout, /^erasure-replay: result: dry-run$/m);
  assert.match(dirty.stdout, /erased_subjects_present=1/);
  assert.match(dirty.stdout, /code: scan-not-zero/);
  assert.match(dirty.stdout, /^erasure-replay: plan_digest: ([0-9a-f]{16})$/m);
});

test("apply with the live digest clears the resurrected subject and prints the ledger draft", async () => {
  const dry = await runCli({ argv: [...BASE], seed: "dirty" });
  assert.equal(dry.code, ERASURE_EXIT.REFUSED);
  const digest = /^erasure-replay: plan_digest: ([0-9a-f]{16})$/m.exec(dry.stdout)![1]!;

  // Fresh dirty store for apply (dry-run above used its own db).
  const applied = await runCli({
    argv: [...BASE, "--apply", "--confirm-plan-digest", digest],
    seed: "dirty",
  });
  assert.equal(applied.code, ERASURE_EXIT.OK);
  assert.match(applied.stdout, /^erasure-replay: result: applied$/m);
  assert.match(applied.stdout, /erased_subjects_present=0/);
  assert.match(applied.stdout, /ledger draft:/);
  assert.match(applied.stdout, /step_id: erasure-ledger-replay/);
  assert.match(applied.stdout, new RegExp(`plan_digest: ${digest}`));
});

test("apply with a stale digest refuses with plan-digest-mismatch and writes nothing", async () => {
  const refused = await runCli({
    argv: [...BASE, "--apply", "--confirm-plan-digest", "0000000000000000"],
    seed: "dirty",
  });
  assert.equal(refused.code, ERASURE_EXIT.DIGEST);
  assert.match(refused.stdout, /^erasure-replay: result: refused$/m);
  assert.match(refused.stdout, /^erasure-replay: code: plan-digest-mismatch$/m);
  assert.doesNotMatch(refused.stdout, /ledger draft/);
});

test("--apply without --confirm-plan-digest is refused before connecting", async () => {
  const refused = await runCli({ argv: [...BASE, "--apply"] });
  assert.equal(refused.code, ERASURE_EXIT.USAGE);
  assert.match(refused.stderr, /one digest approves one apply/);
  assert.equal(refused.stdout, "");
});

test("a connection string in argv is refused unechoed", async () => {
  const refused = await runCli({
    argv: [...BASE, "postgresql://flip_admin:x@host/db"],
  });
  assert.equal(refused.code, ERASURE_EXIT.USAGE);
  assert.match(refused.stderr, /connection string/);
  assert.ok(!refused.stderr.includes("flip_admin"));
});

test("missing SYNC_BRIDGE_FLIP_PG_URL is refused before connecting", async () => {
  const refused = await runCli({ argv: [...BASE], env: {} });
  assert.equal(refused.code, ERASURE_EXIT.USAGE);
  assert.match(refused.stderr, /PG_URL_MISSING/);
});

test("both --restore-point and --t-rb is refused", async () => {
  const refused = await runCli({
    argv: [...BASE, "--t-rb", RESTORE],
  });
  assert.equal(refused.code, ERASURE_EXIT.USAGE);
  assert.match(refused.stderr, /exactly one of --restore-point or --t-rb/);
});

test("--dry-run beats --apply so a mistaken apply writes nothing", async () => {
  const dry = await runCli({
    argv: [...BASE, "--apply", "--confirm-plan-digest", "0123456789abcdef", "--dry-run"],
    seed: "dirty",
  });
  assert.equal(dry.code, ERASURE_EXIT.REFUSED);
  assert.match(dry.stdout, /^erasure-replay: result: dry-run$/m);
  assert.doesNotMatch(dry.stdout, /ledger draft/);
});
