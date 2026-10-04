// The pg tier of the least-privilege suite (#3020): the shared suite
// (test/support/least-privilege-suite.ts) on a real postgres:17 through the
// production adapter and the bridge's own lock session (src/sql/pg.ts). Run
// only via `npm run test:pg`, never in ci.yml.
//
// SYNC_BRIDGE_TEST_PG_URL names a disposable server whose user may create
// databases and roles (the conformance workflow's trust-auth postgres
// superuser). Each test creates its own database, owned and prepared by that
// user, and its own LOGIN role holding only test/support/bridge-rw-grants.sql,
// and the bridge connects as that role itself, password-less over the trust
// rule. So every statement runs on a session that is the role, the writer
// lock's included, and a pool connection discarded after a failed statement
// is replaced by another session of the same role: no SET SESSION
// AUTHORIZATION to lose. Without the URL the tier skips; with
// SYNC_BRIDGE_REQUIRE_PG=1 a missing URL fails. The URL is never printed.

import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { after, test } from "node:test";

import { createPgSqlClient, openPgLockSession } from "../../src/sql/pg.ts";
import { createWriterLock } from "../../src/state/writer-lock.ts";
import { leastPrivilegeSuite } from "../support/least-privilege-suite.ts";

const BASE_URL = process.env.SYNC_BRIDGE_TEST_PG_URL;
const REQUIRED = process.env.SYNC_BRIDGE_REQUIRE_PG === "1";

const FAST = { initialBackoffMs: 20, maxBackoffMs: 200, heartbeatMs: 200, confirmTimeoutMs: 5_000 } as const;

if (BASE_URL === undefined || BASE_URL === "") {
  if (REQUIRED) {
    test("pg tier: least privilege", () => {
      assert.fail("SYNC_BRIDGE_REQUIRE_PG=1 but SYNC_BRIDGE_TEST_PG_URL is not set.");
    });
  } else {
    test("pg tier: least privilege", { skip: "SYNC_BRIDGE_TEST_PG_URL is not set" }, () => {});
  }
} else {
  const admin = createPgSqlClient({
    connectionString: BASE_URL,
    applicationName: "sync-bridge-test-admin",
    max: 1,
  });
  after(() => admin.end());

  leastPrivilegeSuite(async () => {
    const suffix = randomBytes(6).toString("hex");
    const name = `sync_bridge_lp_${suffix}`;
    // Roles are cluster-wide: a unique name, dropped in close().
    const role = `bridge_rw_${suffix}`;
    await admin.query(`CREATE DATABASE ${name}`);
    await admin.query(`CREATE ROLE ${role} LOGIN`);
    const ownerUrl = new URL(BASE_URL);
    ownerUrl.pathname = `/${name}`;
    const roleUrl = new URL(ownerUrl);
    roleUrl.username = role;
    roleUrl.password = "";
    const owner = createPgSqlClient({ connectionString: ownerUrl.toString(), applicationName: "sync-bridge-test-owner", max: 1 });
    let commands = 0;
    return {
      role,
      owner,
      targets: () => {
        commands += 1;
        return {
          sql: createPgSqlClient({ connectionString: roleUrl.toString(), applicationName: "sync-bridge-test-lp", max: 3 }),
          lock: createWriterLock(
            () => openPgLockSession({ connectionString: roleUrl.toString(), applicationName: `sync-bridge-test-lp-lock-${commands}` }),
            FAST,
          ),
        };
      },
      close: async () => {
        await owner.end();
        // The database goes first: it holds every grant to the role.
        await admin.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
        await admin.query(`DROP ROLE IF EXISTS ${role}`);
      },
    };
  }, "pg");
}
