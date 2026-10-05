// Kill injection on a file-backed PGlite: a real process is SIGKILLed inside
// group 2's transaction, at each of the applier's two cut points, and the
// reopened database must hold group 1's state only. A fresh applier then
// applies group 2 exactly once.
//
//   afterRowsWritten  between the group's row writes and its checkpoint write;
//   beforeCommit      after every write, the checkpoint_history row included,
//                     and before COMMIT.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

import { PGlite } from "@electric-sql/pglite";

import { createApplier } from "../src/apply/applier.ts";
import {
  assertGroupTwoOnce,
  assertOnlyGroupOne,
  KILL_GROUP_2,
  testRegistry,
} from "./support/applier-suite.ts";
import { pgliteSqlClient } from "./support/pglite.ts";

const CHILD = fileURLToPath(new URL("./support/kill-child.ts", import.meta.url));

for (const cut of ["afterRowsWritten", "beforeCommit"]) {
  test(`a SIGKILL at ${cut} leaves group 1 only; the group then applies exactly once`, { timeout: 140_000 }, async () => {
    const dir = mkdtempSync(join(tmpdir(), "sync-bridge-kill-"));
    try {
      const child = spawnSync(process.execPath, [CHILD, dir, cut], {
        encoding: "utf8",
        timeout: 120_000,
        killSignal: "SIGTERM",
      });
      assert.equal(child.signal, "SIGKILL", `child ended with ${child.status ?? child.signal}: ${child.stderr}`);

      const db = new PGlite(dir);
      try {
        const sql = pgliteSqlClient(db);
        await assertOnlyGroupOne(sql);
        await createApplier({ sql, registry: testRegistry() }).apply(KILL_GROUP_2);
        await assertGroupTwoOnce(sql);
      } finally {
        await db.close();
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
}
