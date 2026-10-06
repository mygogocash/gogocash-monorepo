// The pg tier of the forward stray sink (#3016 V5b): the shared suite on a
// real postgres:17 through the production adapter (src/sql/pg.ts). Run only
// via `npm run test:pg`. Without SYNC_BRIDGE_TEST_PG_URL the tier skips.
// The URL is never printed.

import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { after, test } from "node:test";

import { createPgSqlClient } from "../../src/sql/pg.ts";
import { strayForwardSuite } from "../support/stray-forward-suite.ts";

const BASE_URL = process.env.SYNC_BRIDGE_TEST_PG_URL;
const REQUIRED = process.env.SYNC_BRIDGE_REQUIRE_PG === "1";

if (BASE_URL === undefined || BASE_URL === "") {
  if (REQUIRED) {
    test("pg tier: stray forward", () => {
      assert.fail("SYNC_BRIDGE_REQUIRE_PG=1 but SYNC_BRIDGE_TEST_PG_URL is not set.");
    });
  } else {
    test("pg tier: stray forward", { skip: "SYNC_BRIDGE_TEST_PG_URL is not set" }, () => {});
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

  strayForwardSuite(async () => {
    const suffix = randomBytes(6).toString("hex");
    const database = `sync_bridge_sf_${suffix}`;
    await admin.query(`CREATE DATABASE ${database}`);
    const sql = createPgSqlClient({
      connectionString: urlOf(database),
      applicationName: "sync-bridge-test",
      max: 1,
    });
    return {
      sql,
      close: async () => {
        await sql.end();
        await admin.query(`DROP DATABASE IF EXISTS ${database} WITH (FORCE)`);
      },
    };
  }, "pg");
}
