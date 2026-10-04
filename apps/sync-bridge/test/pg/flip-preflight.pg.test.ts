// The pg tier of the flip and rollback preflight (#3016 V6a): the shared
// suite on a real postgres:17 through the production adapter
// (src/sql/pg.ts). Run only via `npm run test:pg`, never in ci.yml.
//
// SYNC_BRIDGE_TEST_PG_URL names a disposable server whose user may create
// databases and roles (the conformance workflow's trust-auth postgres
// superuser). Each test creates its own database and its own uniquely named
// roles, and drops them afterwards. The preflight only reads, so no case
// switches roles or expects a statement to fail. Without the URL the tier
// skips; with SYNC_BRIDGE_REQUIRE_PG=1 a missing URL fails. The URL is never
// printed.

import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { after, test } from "node:test";

import { createPgSqlClient } from "../../src/sql/pg.ts";
import { flipPreflightSuite } from "../support/flip-preflight-suite.ts";

const BASE_URL = process.env.SYNC_BRIDGE_TEST_PG_URL;
const REQUIRED = process.env.SYNC_BRIDGE_REQUIRE_PG === "1";

if (BASE_URL === undefined || BASE_URL === "") {
  if (REQUIRED) {
    test("pg tier: flip preflight", () => {
      assert.fail("SYNC_BRIDGE_REQUIRE_PG=1 but SYNC_BRIDGE_TEST_PG_URL is not set.");
    });
  } else {
    test("pg tier: flip preflight", { skip: "SYNC_BRIDGE_TEST_PG_URL is not set" }, () => {});
  }
} else {
  const admin = createPgSqlClient({
    connectionString: BASE_URL,
    applicationName: "sync-bridge-test-admin",
    max: 1,
  });
  after(() => admin.end());

  flipPreflightSuite(async () => {
    const suffix = randomBytes(6).toString("hex");
    const name = `sync_bridge_f_${suffix}`;
    const roles = {
      app: `app_rw_${suffix}`,
      bridge: `bridge_rw_${suffix}`,
      owner: `capture_owner_${suffix}`,
      via: `capture_via_${suffix}`,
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
      roles,
      close: async () => {
        await sql.end();
        // The database goes first: it holds every object and grant of the roles.
        await admin.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
        for (const role of Object.values(roles)) await admin.query(`DROP ROLE IF EXISTS ${role}`);
      },
    };
  }, "pg");
}
