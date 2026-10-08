// The pg tier of the flip/rollback CLI (#3389): dry-run, apply and
// digest-mismatch through flipMain() on a real postgres:18. Same harness as
// test/pg/flip.pg.test.ts. Run only via `npm run test:pg`, never in ci.yml.
// The URL is never printed.

import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";

import { createReverseConsumer } from "../../src/reverse/consumer.ts";
import { FLIP_EXIT, flipMain, type FlipCliDeps } from "../../src/flip/cli.ts";
import { FLIP_INPUT_SCHEMA } from "../../src/flip/input.ts";
import { createPgSqlClient } from "../../src/sql/pg.ts";
import {
  BARRIER_AT,
  BARRIER_ID,
  NOTES_SPEC,
  prepareFlip,
  type FlipHarness,
} from "../support/flip-suite.ts";
import { accountsNamespace, memoryTarget, oid } from "../support/reverse-consumer-suite.ts";
import { ACCOUNTS_NS, ACCOUNTS_SPEC } from "../support/reverse-enqueue-suite.ts";

const BASE_URL = process.env.SYNC_BRIDGE_TEST_PG_URL;
const REQUIRED = process.env.SYNC_BRIDGE_REQUIRE_PG === "1";
const ID_A = "65b0000000000000000000a1";
const PASSWORD = "fake-flip-sentinel";
const HOST = "fake-flip-host.example";
const PG_URL = `postgresql://flip_admin:${PASSWORD}@${HOST}:5432/gogocash?sslmode=verify-full`;
const ENV = { SYNC_BRIDGE_FLIP_PG_URL: PG_URL };
const NOW = new Date(Date.UTC(2026, 9, 8, 12, 0, 0));

function flipFile(h: FlipHarness): string {
  return JSON.stringify({
    schema: FLIP_INPUT_SCHEMA,
    route: "A",
    scope: { label: "w4", groups: [{ ns: ACCOUNTS_NS, group: "profile" }] },
    specs: [ACCOUNTS_SPEC, NOTES_SPEC],
    app_roles: [h.app],
    dml_role: null,
    grant_roles: {
      forward: h.grants.forward,
      reverse: h.grants.reverse,
      function_owner: h.grants.functionOwner,
    },
    barrier: {
      database: "gogocash",
      id: BARRIER_ID,
      cluster_time: { t: BARRIER_AT.t, i: BARRIER_AT.i },
    },
    barrier_timeout_seconds: 20,
    constraints: null,
  });
}

async function runCli(
  h: FlipHarness,
  argv: readonly string[],
  input: string,
): Promise<{ code: number; stdout: string; stderr: string }> {
  const dir = mkdtempSync(join(tmpdir(), "sync-bridge-flip-cli-pg-"));
  const inputPath = join(dir, "input.json");
  writeFileSync(inputPath, input);
  let stdout = "";
  let stderr = "";
  const deps: FlipCliDeps = {
    env: ENV,
    stdout: { write: (chunk) => (stdout += chunk) },
    stderr: { write: (chunk) => (stderr += chunk) },
    now: () => NOW,
    connect: async () => ({ sql: h.sql, close: async () => undefined }),
    buildConsumer: async () => {
      const target = memoryTarget();
      target.seed(ACCOUNTS_NS, { _id: oid(ID_A), tier: "gold", email: "a@example.invalid" });
      const consumer = createReverseConsumer({
        sql: h.sql,
        target,
        namespaces: [accountsNamespace()],
      });
      return { consumer, close: async () => undefined };
    },
    readInputFile: async () => input,
  };
  try {
    const code = await flipMain(
      argv.map((arg) => (arg === "__INPUT__" ? inputPath : arg)),
      deps,
    );
    assert.ok(!`${stdout}${stderr}`.includes(PASSWORD), "a credential reached the output");
    return { code, stdout, stderr };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

if (BASE_URL === undefined || BASE_URL === "") {
  if (REQUIRED) {
    test("pg tier: flip CLI", () => {
      assert.fail("SYNC_BRIDGE_REQUIRE_PG=1 but SYNC_BRIDGE_TEST_PG_URL is not set.");
    });
  } else {
    test("pg tier: flip CLI", { skip: "SYNC_BRIDGE_TEST_PG_URL is not set" }, () => {});
  }
} else {
  const admin = createPgSqlClient({
    connectionString: BASE_URL,
    applicationName: "sync-bridge-test-admin",
    max: 1,
  });
  after(() => admin.end());

  test("pg: flip CLI dry-run, digest-mismatch and apply", async () => {
    const suffix = randomBytes(6).toString("hex");
    const name = `sync_bridge_flip_cli_${suffix}`;
    const app = `app_rw_${suffix}`;
    const grants = {
      forward: `bridge_rw_${suffix}`,
      reverse: `bridge_reverse_${suffix}`,
      functionOwner: `mirror_fn_owner_${suffix}`,
    };
    await admin.query(`CREATE DATABASE ${name}`);
    const url = new URL(BASE_URL);
    url.pathname = `/${name}`;
    const sql = createPgSqlClient({
      connectionString: url.toString(),
      applicationName: "sync-bridge-test",
      max: 1,
    });
    const h: FlipHarness = {
      sql,
      app,
      grants,
      close: async () => {
        await sql.end();
        await admin.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
        for (const role of [app, ...Object.values(grants)]) await admin.query(`DROP ROLE IF EXISTS ${role}`);
      },
    };
    try {
      await prepareFlip(h);
      const input = flipFile(h);
      const base = ["flip", "--environment", "production", "--operator", "ops.synthetic", "--input", "__INPUT__"] as const;

      const dry = await runCli(h, base, input);
      assert.equal(dry.code, FLIP_EXIT.OK, dry.stderr);
      assert.match(dry.stdout, /^flip: result: dry-run$/m);
      const digest = /^flip: plan_digest: ([0-9a-f]{16})$/m.exec(dry.stdout)![1]!;

      const mismatch = await runCli(h, [...base, "--apply", "--confirm-plan-digest", "0000000000000000"], input);
      assert.equal(mismatch.code, FLIP_EXIT.DIGEST);
      assert.match(mismatch.stdout, /plan-digest-mismatch/);

      const applied = await runCli(h, [...base, "--apply", "--confirm-plan-digest", digest], input);
      assert.equal(applied.code, FLIP_EXIT.OK, applied.stderr);
      assert.match(applied.stdout, /^flip: result: applied$/m);
      assert.match(applied.stdout, /step_id: cutover-switch/);
      assert.match(applied.stdout, /scope: w4/);
    } finally {
      await h.close();
    }
  });
}
