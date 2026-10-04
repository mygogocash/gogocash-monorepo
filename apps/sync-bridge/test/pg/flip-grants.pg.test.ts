// The pg tier of the flip grant generator (#3016 V6d): the shared suite on a
// real postgres:17 through the production adapter (src/sql/pg.ts). Run only
// via `npm run test:pg`, never in ci.yml.
//
// SYNC_BRIDGE_TEST_PG_URL names a disposable server whose user may create
// databases and roles and SET SESSION AUTHORIZATION (the conformance
// workflow's trust-auth postgres superuser). Roles are cluster-wide, so each
// test creates its own database and uniquely named roles with the attributes
// and memberships packages/db/roles/roles.sql gives the manifest's roles, and
// drops them afterwards. Without the URL the tier skips; with
// SYNC_BRIDGE_REQUIRE_PG=1 a missing URL fails. The URL is never printed.

import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { after, test } from "node:test";

import { quoteIdent } from "../../../../packages/db/src/index.ts";
import { createPgSqlClient } from "../../src/sql/pg.ts";
import { flipGrantsSuite } from "../support/flip-grants-suite.ts";

const BASE_URL = process.env.SYNC_BRIDGE_TEST_PG_URL;
const REQUIRED = process.env.SYNC_BRIDGE_REQUIRE_PG === "1";

if (BASE_URL === undefined || BASE_URL === "") {
  if (REQUIRED) {
    test("pg tier: flip grants", () => {
      assert.fail("SYNC_BRIDGE_REQUIRE_PG=1 but SYNC_BRIDGE_TEST_PG_URL is not set.");
    });
  } else {
    test("pg tier: flip grants", { skip: "SYNC_BRIDGE_TEST_PG_URL is not set" }, () => {});
  }
} else {
  const admin = createPgSqlClient({
    connectionString: BASE_URL,
    applicationName: "sync-bridge-test-admin",
    max: 1,
  });
  after(() => admin.end());

  flipGrantsSuite(async () => {
    const suffix = randomBytes(6).toString("hex");
    const name = `sync_bridge_g_${suffix}`;
    const roles = {
      forward: `bridge_rw_${suffix}`,
      reverse: `bridge_reverse_${suffix}`,
      functionOwner: `mirror_fn_owner_${suffix}`,
    };
    const app = `customer_rw_${suffix}`;
    const usage = `domain_usage_${suffix}`;
    await admin.query(`CREATE DATABASE ${name}`);
    const url = new URL(BASE_URL);
    url.pathname = `/${name}`;
    // One connection: SET SESSION AUTHORIZATION holds for the statements
    // that follow it, including the applier's transactions.
    const sql = createPgSqlClient({
      connectionString: url.toString(),
      applicationName: "sync-bridge-test",
      max: 1,
    });
    let created = false;
    return {
      sql,
      roles,
      app,
      usage,
      // As roles.sql creates them: NOINHERIT, no elevated attribute, the
      // function owner NOLOGIN, each a member of the USAGE-only group with
      // INHERIT TRUE and SET FALSE.
      createRoles: async () => {
        created = true;
        await admin.query(`CREATE ROLE ${quoteIdent(usage)} NOLOGIN NOINHERIT`);
        for (const [role, login] of [
          [roles.forward, true],
          [roles.reverse, true],
          [roles.functionOwner, false],
          [app, true],
        ] as const) {
          await admin.query(`CREATE ROLE ${quoteIdent(role)} ${login ? "LOGIN" : "NOLOGIN"} NOINHERIT`);
          await admin.query(`GRANT ${quoteIdent(usage)} TO ${quoteIdent(role)} WITH INHERIT TRUE, SET FALSE`);
        }
      },
      close: async () => {
        await sql.end();
        // The database goes first: it holds every grant to the roles and the
        // functions the owner test hands to the function owner.
        await admin.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
        if (!created) return;
        for (const role of [roles.forward, roles.reverse, roles.functionOwner, app, usage]) {
          await admin.query(`DROP ROLE IF EXISTS ${quoteIdent(role)}`);
        }
      },
    };
  }, "pg");
}
