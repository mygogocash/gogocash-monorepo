// Postgres tier for I9 erasure-ledger replay (#3390). Requires
// SYNC_BRIDGE_TEST_PG_URL; skips otherwise. With SYNC_BRIDGE_REQUIRE_PG=1 a
// missing URL fails.
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { after, test } from "node:test";

import {
  hmacContact,
  recordErasure,
  runErasureReplay,
  userIdFromHex,
} from "../../src/erasure/index.ts";
import { createPgSqlClient } from "../../src/sql/pg.ts";
import { applySyncSchema } from "../../src/state/store.ts";

const BASE_URL = process.env.SYNC_BRIDGE_TEST_PG_URL;
const REQUIRED = process.env.SYNC_BRIDGE_REQUIRE_PG === "1";
const SECRET = "y".repeat(32);
const USER = "c".repeat(24);
const FP = "fedcba9876543210";

if (BASE_URL === undefined || BASE_URL === "") {
  if (REQUIRED) {
    test("pg tier: erasure-ledger replay", () => {
      assert.fail("SYNC_BRIDGE_REQUIRE_PG=1 but SYNC_BRIDGE_TEST_PG_URL is not set.");
    });
  } else {
    test("pg tier: erasure-ledger replay", { skip: "SYNC_BRIDGE_TEST_PG_URL is not set" }, () => {});
  }
} else {
  const admin = createPgSqlClient({
    connectionString: BASE_URL,
    applicationName: "sync-bridge-erasure-admin",
    max: 1,
  });
  after(() => admin.end());

  test("pg: dry-run then digest-gated apply clears a resurrected user", { timeout: 60_000 }, async () => {
    const dbName = `erasure_${randomBytes(6).toString("hex")}`;
    await admin.query(`CREATE DATABASE ${dbName}`);
    const url = new URL(BASE_URL);
    url.pathname = `/${dbName}`;
    const sql = createPgSqlClient({
      connectionString: url.toString(),
      applicationName: "sync-bridge-erasure-test",
      max: 2,
    });
    try {
      await applySyncSchema(sql);
      // One statement per query: node-pg's extended protocol rejects
      // multi-statement strings (sqlState null / transport null).
      await sql.query(`CREATE SCHEMA identity`);
      await sql.query(`
        CREATE TABLE identity.users (
          id text PRIMARY KEY,
          anonymized_at timestamptz,
          disabled boolean,
          email text,
          mobile text,
          username text,
          "verified_phone_e164" text,
          "avatar_url" text,
          address text,
          city text,
          state text,
          "updatedAt" timestamptz
        )
      `);
      await sql.query(
        `INSERT INTO identity.users (id, anonymized_at, email) VALUES ($1, NULL, 'pg@example.invalid')`,
        [USER],
      );
      const userId = userIdFromHex(USER)!;
      await recordErasure(sql, {
        userId,
        emailHmac: hmacContact(SECRET, "pg@example.invalid"),
        phoneHmac: null,
        erasedAt: new Date("2026-10-07T00:00:00.000Z"),
        store: "mongo",
      });

      const input = {
        environment: "production" as const,
        pgFingerprint: FP,
        operator: "pg-tester",
        restorePoint: new Date("2026-10-01T00:00:00.000Z"),
      };
      const dry = await runErasureReplay(sql, input);
      assert.equal(dry.result, "dry-run");
      const applied = await runErasureReplay(sql, input, {
        apply: true,
        confirmPlanDigest: dry.plan.digest,
        now: new Date("2026-10-08T00:00:00.000Z"),
      });
      assert.equal(applied.result, "applied");
      assert.equal(applied.scan?.erasedSubjectsPresent, 0);
      const { rows } = await sql.query<{ email: string | null }>(
        `SELECT email FROM identity.users WHERE id = $1`,
        [USER],
      );
      assert.equal(rows[0]?.email, null);
    } finally {
      await sql.end();
      await admin.query(`DROP DATABASE ${dbName} WITH (FORCE)`);
    }
  });
}
