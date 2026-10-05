// The pg tier: the shared applier suite and the kill test, at both cut
// points, on a real postgres:17 through the production adapter
// (src/sql/pg.ts). Run only via `npm run test:pg`, never in ci.yml.
//
// SYNC_BRIDGE_TEST_PG_URL names a disposable server, for example
// postgres://postgres@127.0.0.1:55432/postgres. Each test creates its own
// database and drops it afterwards. Without the URL the tier skips; with
// SYNC_BRIDGE_REQUIRE_PG=1 a missing URL fails, so CI cannot pass by
// skipping. The URL is handed to the kill child through its environment,
// never argv, and is never printed.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { fileURLToPath } from "node:url";
import { after, test } from "node:test";

import { createApplier } from "../../src/apply/applier.ts";
import { createPgSqlClient } from "../../src/sql/pg.ts";
import {
  applierSuite,
  assertGroupTwoOnce,
  assertOnlyGroupOne,
  KILL_GROUP_2,
  testRegistry,
} from "../support/applier-suite.ts";

const BASE_URL = process.env.SYNC_BRIDGE_TEST_PG_URL;
const REQUIRED = process.env.SYNC_BRIDGE_REQUIRE_PG === "1";
const CHILD = fileURLToPath(new URL("../support/kill-child.ts", import.meta.url));

if (BASE_URL === undefined || BASE_URL === "") {
  if (REQUIRED) {
    test("pg tier", () => {
      assert.fail("SYNC_BRIDGE_REQUIRE_PG=1 but SYNC_BRIDGE_TEST_PG_URL is not set.");
    });
  } else {
    test("pg tier", { skip: "SYNC_BRIDGE_TEST_PG_URL is not set" }, () => {});
  }
} else {
  const admin = createPgSqlClient({
    connectionString: BASE_URL,
    applicationName: "sync-bridge-test-admin",
    max: 1,
  });
  after(() => admin.end());

  /** A fresh database on the test server; `drop` removes it, sessions and all. */
  const freshDatabase = async () => {
    const name = `sync_bridge_t_${randomBytes(6).toString("hex")}`;
    await admin.query(`CREATE DATABASE ${name}`);
    const url = new URL(BASE_URL);
    url.pathname = `/${name}`;
    return {
      url: url.toString(),
      drop: () => admin.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`),
    };
  };

  applierSuite(async () => {
    const database = await freshDatabase();
    const sql = createPgSqlClient({
      connectionString: database.url,
      applicationName: "sync-bridge-test",
    });
    return {
      sql,
      close: async () => {
        await sql.end();
        await database.drop();
      },
    };
  }, "pg");

  for (const cut of ["afterRowsWritten", "beforeCommit"]) {
    test(`pg: a SIGKILL at ${cut} rolls back on disconnect; the group then applies once`, { timeout: 140_000 }, async () => {
      const database = await freshDatabase();
      try {
        const child = spawnSync(process.execPath, [CHILD, "--pg", cut], {
          encoding: "utf8",
          timeout: 120_000,
          killSignal: "SIGTERM",
          env: { ...process.env, SYNC_BRIDGE_KILL_PG_URL: database.url },
        });
        assert.equal(child.signal, "SIGKILL", `child ended with ${child.status ?? child.signal}`);

        const sql = createPgSqlClient({
          connectionString: database.url,
          applicationName: "sync-bridge-test",
        });
        try {
          await assertOnlyGroupOne(sql);
          // The server may still be ending the killed session; the re-apply
          // waits for its row locks, then sees group 1's committed state.
          await createApplier({ sql, registry: testRegistry() }).apply(KILL_GROUP_2);
          await assertGroupTwoOnce(sql);
        } finally {
          await sql.end();
        }
      } finally {
        await database.drop();
      }
    });
  }
}
