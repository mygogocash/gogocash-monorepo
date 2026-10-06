// The pg tier of the flip planner and executor (#3016 V6b): the shared suite
// on a real postgres:18 through the production adapter (src/sql/pg.ts). Run
// only via `npm run test:pg`, never in ci.yml.
//
// SYNC_BRIDGE_TEST_PG_URL names a disposable server whose user may create
// databases and roles (the conformance workflow's trust-auth postgres
// superuser). Each test creates its own database and its own uniquely named
// roles, and drops them afterwards. No case switches roles: privileges are
// read with has_*_privilege, and the statements expected to fail (a
// constraint's VALIDATE) fail inside a transaction the adapter rolls back.
// Without the URL the tier skips; with SYNC_BRIDGE_REQUIRE_PG=1 a missing URL
// fails. The URL is never printed.

import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { after, test } from "node:test";

import { createPgSqlClient } from "../../src/sql/pg.ts";
import { flipSuite } from "../support/flip-suite.ts";

const BASE_URL = process.env.SYNC_BRIDGE_TEST_PG_URL;
const REQUIRED = process.env.SYNC_BRIDGE_REQUIRE_PG === "1";

if (BASE_URL === undefined || BASE_URL === "") {
  if (REQUIRED) {
    test("pg tier: flip planner", () => {
      assert.fail("SYNC_BRIDGE_REQUIRE_PG=1 but SYNC_BRIDGE_TEST_PG_URL is not set.");
    });
  } else {
    test("pg tier: flip planner", { skip: "SYNC_BRIDGE_TEST_PG_URL is not set" }, () => {});
  }
} else {
  const admin = createPgSqlClient({
    connectionString: BASE_URL,
    applicationName: "sync-bridge-test-admin",
    max: 1,
  });
  after(() => admin.end());

  flipSuite(async () => {
    const suffix = randomBytes(6).toString("hex");
    const name = `sync_bridge_flip_${suffix}`;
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
    return {
      sql,
      app,
      grants,
      close: async () => {
        await sql.end();
        // The database goes first: it holds every object and grant of the roles.
        await admin.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
        for (const role of [app, ...Object.values(grants)]) await admin.query(`DROP ROLE IF EXISTS ${role}`);
      },
    };
  }, "pg");
}
