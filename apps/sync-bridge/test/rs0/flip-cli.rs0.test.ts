// The flip/rollback CLI (#3389) against a real change stream: dry-run, a
// stale digest, and an apply that flips one field group through flipMain().
// Shares the flip-bridge harness with flip.rs0.test.ts. Every document is
// synthetic; nothing here prints a value.

import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { FLIP_EXIT, flipMain, type FlipCliDeps } from "../../src/flip/cli.ts";
import { FLIP_INPUT_SCHEMA } from "../../src/flip/input.ts";
import { APP_ROLE, docOf, openFlipBridge } from "./flip-bridge.ts";
import { rs0Test } from "./harness.ts";
import { ID_A } from "../support/ownership-suite.ts";

const PASSWORD = "fake-flip-sentinel";
const HOST = "fake-flip-host.example";
const PG_URL = `postgresql://flip_admin:${PASSWORD}@${HOST}:5432/gogocash?sslmode=verify-full`;
const ENV = { SYNC_BRIDGE_FLIP_PG_URL: PG_URL };
const NOW = new Date(Date.UTC(2026, 9, 8, 12, 0, 0));

rs0Test("flip CLI dry-run, digest-mismatch and apply on a real stream barrier", async (rs) => {
  const bridge = await openFlipBridge(rs, "flip_cli");
  const dir = mkdtempSync(join(tmpdir(), "sync-bridge-flip-cli-rs0-"));
  try {
    await bridge.coll.insertOne(docOf(ID_A));
    const barrier = await bridge.writeBarrier();
    await bridge.sync();

    const inputPath = join(dir, "input.json");
    writeFileSync(
      inputPath,
      JSON.stringify({
        schema: FLIP_INPUT_SCHEMA,
        route: "A",
        scope: { label: "w5", groups: [{ ns: bridge.ns, group: "status" }] },
        specs: [bridge.spec],
        app_roles: [APP_ROLE],
        dml_role: null,
        barrier: {
          database: barrier.database,
          id: barrier.id,
          cluster_time: { t: barrier.clusterTime.t, i: barrier.clusterTime.i },
        },
        barrier_timeout_seconds: 30,
        constraints: null,
      }),
    );

    const base = [
      "flip",
      "--environment",
      "production",
      "--operator",
      "ops.synthetic",
      "--input",
      inputPath,
    ] as const;

    async function run(argv: readonly string[]): Promise<{ code: number; stdout: string; stderr: string }> {
      let stdout = "";
      let stderr = "";
      const deps: FlipCliDeps = {
        env: ENV,
        stdout: { write: (chunk) => (stdout += chunk) },
        stderr: { write: (chunk) => (stderr += chunk) },
        now: () => NOW,
        connect: async () => ({ sql: bridge.sql, close: async () => undefined }),
        buildConsumer: async () => ({
          consumer: bridge.consumer,
          close: async () => undefined,
        }),
      };
      const code = await flipMain(argv, deps);
      assert.ok(!`${stdout}${stderr}`.includes(PASSWORD), "a credential reached the output");
      return { code, stdout, stderr };
    }

    const dry = await run(base);
    assert.equal(dry.code, FLIP_EXIT.OK, dry.stderr);
    assert.match(dry.stdout, /^flip: result: dry-run$/m);
    const digest = /^flip: plan_digest: ([0-9a-f]{16})$/m.exec(dry.stdout)![1]!;

    const mismatch = await run([...base, "--apply", "--confirm-plan-digest", "0000000000000000"]);
    assert.equal(mismatch.code, FLIP_EXIT.DIGEST);
    assert.match(mismatch.stdout, /plan-digest-mismatch/);

    const applied = await run([...base, "--apply", "--confirm-plan-digest", digest]);
    assert.equal(applied.code, FLIP_EXIT.OK, applied.stderr);
    assert.match(applied.stdout, /^flip: result: applied$/m);
    assert.match(applied.stdout, /step_id: cutover-switch/);
    assert.match(applied.stdout, /scope: w5/);
    assert.match(applied.stdout, /ledger draft:/);
  } finally {
    await bridge.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
