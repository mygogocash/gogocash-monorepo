// The pg tier of the reverse write-ledger suite (#3016 V4a): the shared
// suite on a real postgres:18 through the production adapter
// (src/sql/pg.ts). Run only via `npm run test:pg`, never in ci.yml.
//
// SYNC_BRIDGE_TEST_PG_URL names a disposable server whose user may create
// databases and roles and SET SESSION AUTHORIZATION (the conformance
// workflow's trust-auth postgres superuser). Each test creates its own
// database and its own uniquely named roles, and drops them afterwards.
// Without the URL the tier skips; with SYNC_BRIDGE_REQUIRE_PG=1 a missing URL
// fails. The URL is never printed.

import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { after, test } from "node:test";

import { createPgSqlClient } from "../../src/sql/pg.ts";
import { reverseEchoSuite } from "../support/reverse-echo-suite.ts";

const BASE_URL = process.env.SYNC_BRIDGE_TEST_PG_URL;
const REQUIRED = process.env.SYNC_BRIDGE_REQUIRE_PG === "1";

if (BASE_URL === undefined || BASE_URL === "") {
  if (REQUIRED) {
    test("pg tier: reverse echo", () => {
      assert.fail("SYNC_BRIDGE_REQUIRE_PG=1 but SYNC_BRIDGE_TEST_PG_URL is not set.");
    });
  } else {
    test("pg tier: reverse echo", { skip: "SYNC_BRIDGE_TEST_PG_URL is not set" }, () => {});
  }
} else {
  const admin = createPgSqlClient({
    connectionString: BASE_URL,
    applicationName: "sync-bridge-test-admin",
    max: 1,
  });
  after(() => admin.end());

  const urlOf = (database: string) => {
    const url = new URL(BASE_URL);
    url.pathname = `/${database}`;
    return url.toString();
  };

  reverseEchoSuite(async () => {
    const suffix = randomBytes(6).toString("hex");
    const database = `sync_bridge_e_${suffix}`;
    const roles = { reverse: `echo_reverse_${suffix}`, forward: `echo_forward_${suffix}` };
    await admin.query(`CREATE DATABASE ${database}`);
    // One connection: SET SESSION AUTHORIZATION holds for the statements
    // that follow it.
    const sql = createPgSqlClient({
      connectionString: urlOf(database),
      applicationName: "sync-bridge-test",
      max: 1,
    });
    return {
      sql,
      roles,
      close: async () => {
        await sql.end();
        // The database goes first: it holds every grant to the roles.
        await admin.query(`DROP DATABASE IF EXISTS ${database} WITH (FORCE)`);
        for (const role of Object.values(roles)) await admin.query(`DROP ROLE IF EXISTS ${role}`);
      },
    };
  }, "pg");
}
