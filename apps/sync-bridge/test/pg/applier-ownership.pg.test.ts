// The pg tier of forward ownership (#3016 F1, #3014; plan §7.1, §8 and
// §8.1): the shared suite (../support/ownership-suite.ts) on a real
// postgres:17 through the production adapter (src/sql/pg.ts), then the kill
// walk over every group around a flip back at T_rb: a child SIGKILLed after
// every statement of each group's transaction and before and after each
// COMMIT, its session ended by the kill. Run only via `npm run test:pg`.
//
// SYNC_BRIDGE_TEST_PG_URL names a disposable server. Each test creates its own
// database and drops it afterwards. Without the URL the tier skips; with
// SYNC_BRIDGE_REQUIRE_PG=1 a missing URL fails. The walk's child (this file,
// re-run with SYNC_BRIDGE_OWNERSHIP_CHILD=1) gets its database URL through its
// environment, never argv, and nothing prints it.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { fileURLToPath } from "node:url";
import { after, test } from "node:test";

import { createPgSqlClient } from "../../src/sql/pg.ts";
import {
  ownershipSuite,
  prepareWalk,
  runWalkChild,
  walkKills,
  walkState,
  WALK_GROUPS,
} from "../support/ownership-suite.ts";

const SELF = fileURLToPath(import.meta.url);
const CHILD = "SYNC_BRIDGE_OWNERSHIP_CHILD";
const CHILD_URL = "SYNC_BRIDGE_OWNERSHIP_PG_URL";
const BASE_URL = process.env.SYNC_BRIDGE_TEST_PG_URL;
const REQUIRED = process.env.SYNC_BRIDGE_REQUIRE_PG === "1";

if (process.env[CHILD] === "1") {
  const url = process.env[CHILD_URL];
  const kill = process.argv[2];
  if (url === undefined || url === "" || kill === undefined) process.exit(12);
  const sql = createPgSqlClient({ connectionString: url, applicationName: "sync-bridge-ownership-child" });
  const code = await runWalkChild(sql, kill === "-" ? null : kill);
  await sql.end();
  process.exit(code);
} else if (BASE_URL === undefined || BASE_URL === "") {
  if (REQUIRED) {
    test("pg tier: forward ownership", () => {
      assert.fail("SYNC_BRIDGE_REQUIRE_PG=1 but SYNC_BRIDGE_TEST_PG_URL is not set.");
    });
  } else {
    test("pg tier: forward ownership", { skip: "SYNC_BRIDGE_TEST_PG_URL is not set" }, () => {});
  }
} else {
  const admin = createPgSqlClient({ connectionString: BASE_URL, applicationName: "sync-bridge-test-admin", max: 1 });
  after(() => admin.end());

  /** A fresh database on the test server; `drop` removes it, sessions and all. */
  const freshDatabase = async () => {
    const name = `sync_bridge_t_${randomBytes(6).toString("hex")}`;
    await admin.query(`CREATE DATABASE ${name}`);
    const url = new URL(BASE_URL);
    url.pathname = `/${name}`;
    return { url: url.toString(), drop: () => admin.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`) };
  };

  ownershipSuite(async () => {
    const database = await freshDatabase();
    const sql = createPgSqlClient({ connectionString: database.url, applicationName: "sync-bridge-test" });
    return {
      sql,
      close: async () => {
        await sql.end();
        await database.drop();
      },
    };
  }, "pg");

  test("pg: kill -9 at every stage of every group around a flip back at T_rb applies nothing at or before T_rb and loses nothing after it", { timeout: 600_000 }, async (t) => {
    const database = await freshDatabase();
    const sql = createPgSqlClient({ connectionString: database.url, applicationName: "sync-bridge-test", max: 1 });
    try {
      await prepareWalk(sql);
      const spawn = (kill: string | null) =>
        spawnSync(process.execPath, [SELF, kill ?? "-"], {
          encoding: "utf8",
          env: { ...process.env, [CHILD]: "1", [CHILD_URL]: database.url },
          timeout: 60_000,
          killSignal: "SIGTERM",
        });
      const { kills } = await walkKills(spawn, () => walkState(sql), { first: 1, last: WALK_GROUPS.length });
      t.diagnostic(`${kills} SIGKILLs`);
    } finally {
      await sql.end();
      await database.drop();
    }
  });
}
