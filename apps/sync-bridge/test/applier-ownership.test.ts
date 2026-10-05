// Forward ownership on PGlite (#3016 F1, #3014; plan §7.1, §8 and §8.1): the
// shared suite (./support/ownership-suite.ts) on in-process PGlite, the
// column grants a pausing role needs (and nothing that moves the bridge's
// fences), then the kill walk on a file-backed PGlite around a flip back at
// T_rb: every statement of the T_rb group's transaction and of the next one,
// then before and after each COMMIT. The pg tier walks every group.
//
// Run as a child (SYNC_BRIDGE_OWNERSHIP_CHILD=1 node <this file> <dir>
// <stage>[:<n>] | -), this file is the walk's child instead: it applies the
// walk's groups to the PGlite in <dir> and SIGKILLs itself at the stage.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

import { PGlite } from "@electric-sql/pglite";

import { pauseForward, resumeForward } from "../src/apply/ownership.ts";
import {
  CART_NS,
  ownershipSuite,
  prepareOwnership,
  prepareWalk,
  runWalkChild,
  walkKills,
  walkState,
  WALK_T_RB,
} from "./support/ownership-suite.ts";
import { pgliteSqlClient } from "./support/pglite.ts";

const SELF = fileURLToPath(import.meta.url);
const CHILD = "SYNC_BRIDGE_OWNERSHIP_CHILD";

if (process.env[CHILD] === "1") {
  const dir = process.argv[2];
  const kill = process.argv[3];
  if (dir === undefined || kill === undefined) process.exit(12);
  const db = new PGlite(dir);
  const code = await runWalkChild(pgliteSqlClient(db), kill === "-" ? null : kill);
  await db.close();
  process.exit(code);
} else {
  ownershipSuite(async () => {
    const db = new PGlite();
    return { sql: pgliteSqlClient(db), close: () => db.close() };
  }, "pglite");

  test("pglite: a pausing role needs only SELECT (id) and UPDATE (updated_at) on sync.checkpoint, which cannot move the bridge's fences", { timeout: 120_000 }, async () => {
    const db = new PGlite();
    const sql = pgliteSqlClient(db);
    try {
      await prepareOwnership(sql);
      for (const statement of [
        "CREATE ROLE ownership_planner NOLOGIN",
        "GRANT USAGE ON SCHEMA sync TO ownership_planner",
        "GRANT SELECT (id), UPDATE (updated_at) ON sync.checkpoint TO ownership_planner",
        "GRANT SELECT, INSERT, DELETE ON sync.forward_pause TO ownership_planner",
      ]) {
        await sql.query(statement);
      }
      await sql.query("SET ROLE ownership_planner");
      await pauseForward(sql, CART_NS, ["totals"]);
      await resumeForward(sql, CART_NS, ["totals"]);
      const denied = { name: "SqlError", sqlState: "42501" };
      for (const statement of [
        "UPDATE sync.checkpoint SET resume_token = NULL WHERE id = 1",
        "UPDATE sync.checkpoint SET state = 'HALTED' WHERE id = 1",
        "SELECT resume_token FROM sync.checkpoint",
      ]) {
        await assert.rejects(sql.query(statement), denied);
      }
      await sql.query("RESET ROLE");
      await sql.query("REVOKE UPDATE (updated_at) ON sync.checkpoint FROM ownership_planner");
      await sql.query("SET ROLE ownership_planner");
      await assert.rejects(pauseForward(sql, CART_NS, ["totals"]), denied, "the row lock needs UPDATE on a column");
    } finally {
      await db.close();
    }
  });

  test("pglite: kill -9 at every stage of the groups at and after T_rb applies nothing at or before T_rb and loses nothing after it", { timeout: 175_000 }, async (t) => {
    const dir = mkdtempSync(join(tmpdir(), "sync-bridge-ownership-walk-"));
    try {
      const db = new PGlite(dir);
      try {
        await prepareWalk(pgliteSqlClient(db));
      } finally {
        await db.close();
      }
      const spawn = (kill: string | null) =>
        spawnSync(process.execPath, [SELF, dir, kill ?? "-"], {
          encoding: "utf8",
          env: { ...process.env, [CHILD]: "1" },
          timeout: 60_000,
          killSignal: "SIGTERM",
        });
      const read = async () => {
        const reader = new PGlite(dir);
        try {
          return await walkState(pgliteSqlClient(reader));
        } finally {
          await reader.close();
        }
      };
      const { kills } = await walkKills(spawn, read, { first: WALK_T_RB, last: WALK_T_RB + 1 });
      t.diagnostic(`${kills} SIGKILLs`);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
}
