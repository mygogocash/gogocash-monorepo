// Unit tests for I9 erasure-ledger replay (#3390): dry-run default,
// digest-gated apply, idempotent re-apply, scan post-condition.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";

import { PGlite } from "@electric-sql/pglite";

import {
  applyErasureToPostgres,
  ERASURE_REPLAY_STEP_ID,
  hmacContact,
  listErasureEntriesNewerThan,
  recordErasure,
  runErasureReplay,
  scanErasedSubjects,
  userIdFromHex,
} from "../src/erasure/index.ts";
import { applySyncSchema } from "../src/state/store.ts";
import { pgliteSqlClient } from "./support/pglite.ts";

const SECRET = "x".repeat(32);
const USER_A = "a".repeat(24);
const USER_B = "b".repeat(24);
const FP = "0123456789abcdef";
const OPERATOR = "test-operator";

async function withDb(fn: (sql: ReturnType<typeof pgliteSqlClient>, db: PGlite) => Promise<void>): Promise<void> {
  const db = new PGlite();
  const sql = pgliteSqlClient(db);
  await applySyncSchema(sql);
  await db.exec(`
    CREATE SCHEMA IF NOT EXISTS identity;
    CREATE TABLE IF NOT EXISTS identity.users (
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
  await fn(sql, db);
  await db.close();
}

function oid(hex: string): Uint8Array {
  const id = userIdFromHex(hex);
  assert.ok(id);
  return id;
}

test("recordErasure is idempotent and listNewerThan filters by restore point", async () => {
  await withDb(async (sql) => {
    const t0 = new Date("2026-10-01T00:00:00.000Z");
    const t1 = new Date("2026-10-02T00:00:00.000Z");
    const email = hmacContact(SECRET, "a@example.invalid");
    assert.equal(
      await recordErasure(sql, {
        userId: oid(USER_A),
        emailHmac: email,
        phoneHmac: null,
        erasedAt: t0,
        store: "mongo",
      }),
      "inserted",
    );
    assert.equal(
      await recordErasure(sql, {
        userId: oid(USER_A),
        emailHmac: email,
        phoneHmac: null,
        erasedAt: t0,
        store: "mongo",
      }),
      "exists",
    );
    await recordErasure(sql, {
      userId: oid(USER_B),
      emailHmac: null,
      phoneHmac: hmacContact(SECRET, "+66123456789"),
      erasedAt: t1,
      store: "mongo",
    });
    const newer = await listErasureEntriesNewerThan(sql, new Date("2026-10-01T12:00:00.000Z"));
    assert.equal(newer.length, 1);
    assert.equal(Buffer.from(newer[0]!.userId).toString("hex"), USER_B);
  });
});

test("apply + scan: resurrected user is cleared; PASS when present = 0", async () => {
  await withDb(async (sql) => {
    const erasedAt = new Date("2026-10-03T00:00:00.000Z");
    await sql.query(
      `INSERT INTO identity.users (id, anonymized_at, email, mobile) VALUES ($1, NULL, 'live@example.invalid', '0812345678')`,
      [USER_A],
    );
    const { documentKeyOf, USERS_NS } = await import("../src/erasure/ids.ts");
    await sql.query(
      `INSERT INTO raw.docs (ns, id, doc, cluster_time, token, sha256)
       VALUES ($1, $2, $3, 1, $3, $4)`,
      [
        USERS_NS,
        documentKeyOf(oid(USER_A)),
        Buffer.from([1, 2, 3]),
        createHash("sha256").update("x").digest(),
      ],
    );
    await recordErasure(sql, {
      userId: oid(USER_A),
      emailHmac: hmacContact(SECRET, "live@example.invalid"),
      phoneHmac: null,
      erasedAt,
      store: "mongo",
    });
    const entry = (await listErasureEntriesNewerThan(sql, new Date("2026-10-01T00:00:00.000Z")))[0]!;
    const before = await scanErasedSubjects(sql, [entry]);
    assert.equal(before.erasedSubjectsPresent, 1);

    await applyErasureToPostgres(sql, entry, new Date("2026-10-04T00:00:00.000Z"));
    const after = await scanErasedSubjects(sql, [entry]);
    assert.equal(after.erasedSubjectsPresent, 0);
    assert.equal(after.postgresPresent, 0);

    const { rows } = await sql.query<{ anonymized_at: Date | null; email: string | null }>(
      `SELECT anonymized_at, email FROM identity.users WHERE id = $1`,
      [USER_A],
    );
    assert.ok(rows[0]?.anonymized_at);
    assert.equal(rows[0]?.email, null);
  });
});

test("runErasureReplay dry-run writes nothing; apply needs digest on production; re-apply is already-applied", async () => {
  await withDb(async (sql) => {
    const restorePoint = new Date("2026-10-01T00:00:00.000Z");
    const erasedAt = new Date("2026-10-05T00:00:00.000Z");
    await sql.query(
      `INSERT INTO identity.users (id, anonymized_at, email) VALUES ($1, NULL, 'x@example.invalid')`,
      [USER_A],
    );
    await recordErasure(sql, {
      userId: oid(USER_A),
      emailHmac: hmacContact(SECRET, "x@example.invalid"),
      phoneHmac: null,
      erasedAt,
      store: "mongo",
    });

    const input = {
      environment: "production" as const,
      pgFingerprint: FP,
      operator: OPERATOR,
      restorePoint,
    };

    const dry = await runErasureReplay(sql, input);
    assert.equal(dry.result, "dry-run");
    assert.equal(dry.plan.facts.step, ERASURE_REPLAY_STEP_ID);
    assert.match(dry.plan.digest, /^[0-9a-f]{16}$/);
    assert.equal(dry.plan.entryCount, 1);
    const stillLive = await sql.query<{ n: bigint }>(
      `SELECT count(*)::bigint AS n FROM identity.users WHERE anonymized_at IS NULL`,
    );
    assert.equal(Number(stillLive.rows[0]?.n ?? 0n), 1);

    const unconfirmed = await runErasureReplay(sql, input, { apply: true });
    assert.equal(unconfirmed.result, "refused");
    assert.equal(unconfirmed.code, "confirmation-required");

    const wrong = await runErasureReplay(sql, input, {
      apply: true,
      confirmPlanDigest: "0123456789abcdef",
    });
    assert.equal(wrong.result, "refused");
    assert.equal(wrong.code, "plan-digest-mismatch");

    const applied = await runErasureReplay(sql, input, {
      apply: true,
      confirmPlanDigest: dry.plan.digest,
      now: new Date("2026-10-06T00:00:00.000Z"),
    });
    assert.equal(applied.result, "applied");
    assert.equal(applied.scan?.erasedSubjectsPresent, 0);
    assert.ok(applied.ledgerDraft);
    assert.match(applied.ledgerDraft!, /step_id: erasure-ledger-replay/);
    assert.match(applied.ledgerDraft!, /erased_subjects_present=0/);

    const againDry = await runErasureReplay(sql, input);
    const again = await runErasureReplay(sql, input, {
      apply: true,
      confirmPlanDigest: againDry.plan.digest,
    });
    assert.equal(again.result, "already-applied");
    assert.equal(again.applied, 0);
    assert.equal(again.scan?.erasedSubjectsPresent, 0);
  });
});

test("preview apply without confirmPlanDigest is allowed", async () => {
  await withDb(async (sql) => {
    const restorePoint = new Date("2026-09-01T00:00:00.000Z");
    await recordErasure(sql, {
      userId: oid(USER_B),
      emailHmac: null,
      phoneHmac: null,
      erasedAt: new Date("2026-09-15T00:00:00.000Z"),
      store: "mongo",
    });
    const result = await runErasureReplay(
      sql,
      {
        environment: "preview",
        pgFingerprint: FP,
        operator: OPERATOR,
        restorePoint,
      },
      { apply: true },
    );
    assert.equal(result.result, "applied");
    assert.equal(result.scan?.erasedSubjectsPresent, 0);
  });
});
