// The pg tier of the rollback planner and executor (#3016 V6c): the shared
// suite on a real postgres:18 through the production adapter
// (src/sql/pg.ts), plus what PGlite's single backend cannot show: step 1
// terminating a live session of the fence role, which then cannot write. Run
// only via `npm run test:pg`, never in ci.yml.
//
// SYNC_BRIDGE_TEST_PG_URL names a disposable server whose user may create
// databases and roles (the conformance workflow's trust-auth postgres
// superuser). Each test creates its own database and its own uniquely named
// roles, and drops them afterwards. The planner's own statements never switch
// roles; the app role's session is a pool of its own, so the write it is
// refused discards only that pool's connection. Without the URL the tier
// skips; with SYNC_BRIDGE_REQUIRE_PG=1 a missing URL fails. The URL is never
// printed.

import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { after, test } from "node:test";

import { SqlError } from "../../src/sql/client.ts";
import { createPgSqlClient } from "../../src/sql/pg.ts";
import type { FlipHarness } from "../support/flip-suite.ts";
import { dryThenApply, rollbackSuite, withFlipped } from "../support/rollback-suite.ts";

const BASE_URL = process.env.SYNC_BRIDGE_TEST_PG_URL;
const REQUIRED = process.env.SYNC_BRIDGE_REQUIRE_PG === "1";

if (BASE_URL === undefined || BASE_URL === "") {
  if (REQUIRED) {
    test("pg tier: rollback planner", () => {
      assert.fail("SYNC_BRIDGE_REQUIRE_PG=1 but SYNC_BRIDGE_TEST_PG_URL is not set.");
    });
  } else {
    test("pg tier: rollback planner", { skip: "SYNC_BRIDGE_TEST_PG_URL is not set" }, () => {});
  }
} else {
  const admin = createPgSqlClient({
    connectionString: BASE_URL,
    applicationName: "sync-bridge-test-admin",
    max: 1,
  });
  after(() => admin.end());

  /** A fresh database and roles; `url` is the database's own URL. */
  async function harness(): Promise<FlipHarness & { readonly url: URL }> {
    const suffix = randomBytes(6).toString("hex");
    const name = `sync_bridge_rb_${suffix}`;
    const app = `app_rw_${suffix}`;
    const grants = {
      forward: `bridge_rw_${suffix}`,
      reverse: `bridge_reverse_${suffix}`,
      functionOwner: `mirror_fn_owner_${suffix}`,
    };
    await admin.query(`CREATE DATABASE ${name}`);
    const url = new URL(BASE_URL!);
    url.pathname = `/${name}`;
    const sql = createPgSqlClient({ connectionString: url.toString(), applicationName: "sync-bridge-test", max: 1 });
    return {
      sql,
      app,
      grants,
      url,
      close: async () => {
        await sql.end();
        // The database goes first: it holds every object and grant of the roles.
        await admin.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
        for (const role of [app, ...Object.values(grants)]) await admin.query(`DROP ROLE IF EXISTS ${role}`);
      },
    };
  }

  rollbackSuite(harness, "pg");

  test("pg: step 1 terminates the fence role's live session, and a new one cannot write the scope's tables", { timeout: 150_000 }, async () => {
    let url: URL | null = null;
    await withFlipped(
      async () => {
        const h = await harness();
        url = h.url;
        return h;
      },
      async (f) => {
        await f.h.sql.query(`ALTER ROLE ${f.h.app} LOGIN`);
        const appUrl = new URL(url!);
        appUrl.username = f.h.app;
        const open = () => createPgSqlClient({ connectionString: appUrl.toString(), applicationName: "sync-bridge-test-app", max: 1 });
        const session = open();
        let pid: number;
        try {
          pid = (await session.query<{ pid: number }>("SELECT pg_backend_pid() AS pid")).rows[0]!.pid;
          const result = await dryThenApply(f);
          assert.equal(result.result, "applied", `stopped: ${result.code} ${result.detail}`);
          assert.equal(result.terminated, 1);
        } finally {
          await session.end();
        }
        const { rows } = await f.h.sql.query<{ n: bigint }>("SELECT count(*) AS n FROM pg_stat_activity WHERE pid = $1::int", [pid]);
        assert.equal(Number(rows[0]!.n), 0, "the session is gone");
        // A new session of the role logs in, and the fence refuses its write.
        const fresh = open();
        try {
          await assert.rejects(
            fresh.query("UPDATE app.accounts SET tier = 'silver'"),
            (error: unknown) => error instanceof SqlError && error.sqlState === "42501",
          );
        } finally {
          await fresh.end();
        }
      },
    );
  });
}
