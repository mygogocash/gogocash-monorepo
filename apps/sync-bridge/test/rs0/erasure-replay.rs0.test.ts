// Dual-store I9 drill (#3390 / #3028): Mongo ledger + PGlite Postgres.
// Requires rs0 (SYNC_BRIDGE_TEST_MONGOD or SYNC_BRIDGE_TEST_MONGO_URI).
import assert from "node:assert/strict";
import test from "node:test";

import { PGlite } from "@electric-sql/pglite";
import { ObjectId } from "mongodb";

import {
  hmacContact,
  recordMongoErasure,
  runErasureReplay,
  syncMongoLedgerIntoPostgres,
} from "../../src/erasure/index.ts";
import { applySyncSchema } from "../../src/state/store.ts";
import { pgliteSqlClient } from "../support/pglite.ts";
import { rs0Test } from "./harness.ts";

const SECRET = "z".repeat(32);
const USER = "d".repeat(24);
const FP = "aabbccddeeff0011";

rs0Test("rs0: Mongo ledger sync + Postgres replay clears resurrected subject", async (rs) => {
  const db = rs.client.db(`erasure_${Date.now().toString(36)}`);
  const pg = new PGlite();
  const sql = pgliteSqlClient(pg);
  try {
    await applySyncSchema(sql);
    await pg.exec(`
      CREATE SCHEMA identity;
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
      );
    `);
    await sql.query(
      `INSERT INTO identity.users (id, anonymized_at, email) VALUES ($1, NULL, 'rs0@example.invalid')`,
      [USER],
    );

    const erasedAt = new Date("2026-10-08T12:00:00.000Z");
    assert.equal(
      await recordMongoErasure(db, {
        userIdHex: USER,
        emailHmac: hmacContact(SECRET, "rs0@example.invalid"),
        phoneHmac: null,
        erasedAt,
      }),
      "inserted",
    );
    // Idempotent.
    assert.equal(
      await recordMongoErasure(db, {
        userIdHex: USER,
        emailHmac: hmacContact(SECRET, "rs0@example.invalid"),
        phoneHmac: null,
        erasedAt,
      }),
      "exists",
    );

    const restorePoint = new Date("2026-10-01T00:00:00.000Z");
    const synced = await syncMongoLedgerIntoPostgres(sql, db, restorePoint);
    assert.equal(synced.loaded, 1);
    assert.equal(synced.inserted, 1);

    const input = {
      environment: "preview" as const,
      pgFingerprint: FP,
      operator: "rs0-tester",
      restorePoint,
    };
    const dry = await runErasureReplay(sql, input, { mongoLedger: db, mongo: db });
    assert.equal(dry.result, "dry-run");
    assert.equal(dry.plan.entryCount, 1);

    const applied = await runErasureReplay(sql, input, {
      apply: true,
      mongoLedger: db,
      mongo: db,
      now: new Date("2026-10-08T13:00:00.000Z"),
    });
    assert.equal(applied.result, "applied");
    assert.equal(applied.scan?.erasedSubjectsPresent, 0);
    assert.equal(applied.scan?.postgresPresent, 0);

    // Mongo still has the subject as anonymized? Plant anonymized_at on Mongo
    // so the dual-store scan stays at 0 for the mongo half.
    await db.collection("users").insertOne({
      _id: ObjectId.createFromHexString(USER),
      anonymized_at: erasedAt,
      email: null,
    });
    const rescan = await runErasureReplay(sql, input, {
      apply: true,
      mongoLedger: db,
      mongo: db,
    });
    assert.equal(rescan.result, "already-applied");
    assert.equal(rescan.scan?.erasedSubjectsPresent, 0);
  } finally {
    await db.dropDatabase();
    await pg.close();
  }
});

// Keep the file loadable when rs0 is absent: harness registers a skip.
test("rs0 erasure suite loaded", () => {
  assert.ok(true);
});
