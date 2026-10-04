// Forward ownership on PGlite (#3016 F1, #3014; plan §7.1, §8 and §8.1): the
// shared suite (./support/ownership-suite.ts) on in-process PGlite, then the
// kill walk on a file-backed PGlite around a flip back at T_rb: every
// statement of the T_rb group's transaction and of the next one, then before
// and after each COMMIT. The pg tier walks every group.
//
// Run as a child (SYNC_BRIDGE_OWNERSHIP_CHILD=1 node <this file> <dir>
// <stage>[:<n>] | -), this file is the walk's child instead: it applies the
// walk's groups to the PGlite in <dir> and SIGKILLs itself at the stage.

import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

import { PGlite } from "@electric-sql/pglite";

import {
  ownershipSuite,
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
