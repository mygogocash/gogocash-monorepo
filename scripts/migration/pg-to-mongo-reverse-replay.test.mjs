import assert from "node:assert/strict";
import test from "node:test";

import { loadDrivers } from "./mongo-to-pg-copy.mjs";
import {
  buildReverseLogDdl,
  confirmMatchesMongoTarget,
  main as reverseMain,
  parseReverseReplayArgs,
  reconstructMongoDoc,
  replayPostgresToMongo,
} from "./pg-to-mongo-reverse-replay.mjs";

const { mongodb } = loadDrivers();
const { ObjectId, Decimal128 } = mongodb;

test("parseReverseReplayArgs refuses CLI URIs and validates --confirm-target", () => {
  assert.throws(
    () =>
      parseReverseReplayArgs(["mongodb://user:pass@mongo.internal:27017/db"]),
    (err) => err?.codeName === "UriArgument",
  );
  assert.throws(
    () => parseReverseReplayArgs(["--replay-pg-uri=postgres://a:b@h/db"]),
    (err) => err?.codeName === "UriArgument",
  );

  const dry = parseReverseReplayArgs(["--dry-run"]);
  assert.equal(dry.dry, true);

  assert.equal(
    confirmMatchesMongoTarget(
      "mongodb://user:pass@mongo.railway.internal:27017/gogocash",
      "mongo.railway.internal",
    ),
    true,
  );
  assert.equal(
    confirmMatchesMongoTarget(
      "mongodb://user:pass@mongo.railway.internal:27017/gogocash",
      "wrong.host",
    ),
    false,
  );
});

test("buildReverseLogDdl validates identifiers and emits trigger capture DDL across CORE_TABLE_ORDER", () => {
  assert.throws(
    () => buildReverseLogDdl({ schema: "bad-schema!" }),
    (err) => err?.codeName === "BadSchema",
  );
  assert.throws(
    () =>
      buildReverseLogDdl({ schema: "public", tables: ["users; DROP TABLE x"] }),
    (err) => err?.codeName === "InvalidIdentifier",
  );

  const ddl = buildReverseLogDdl({
    schema: "public",
    tables: ["users", "conversions", "withdraws"],
  });
  assert.match(ddl, /pg_reverse_write_log/);
  assert.match(ddl, /pg_reverse_replay_checkpoints/);
  assert.match(ddl, /trg_r_users/);
  assert.match(ddl, /trg_r_conversions/);
  assert.match(ddl, /trg_r_withdraws/);

  // Zero-arg call must succeed across all 206 CORE_TABLE_ORDER + child tables
  const fullDdl = buildReverseLogDdl();
  assert.match(fullDdl, /ON "public"\."withdraw_payout_identifier_rejections"/);
});

test("reconstructMongoDoc restores ObjectId, Decimal128, Date, and nested fields", () => {
  const convId = "65f000000000000000000011";
  const userId = "65f000000000000000000022";
  const doc = reconstructMongoDoc(
    "conversions",
    {
      id: convId,
      conversion_id: "9001",
      offer_id: "10",
      offer_name: "Shopee TH",
      merchant_id: "5",
      user_id: userId,
      conversion_status: "approved",
      datetime_conversion: "2026-12-08T01:00:00.000Z",
      currency: "THB",
      sale_amount: "123.45",
      payout: "12.34",
      tap_id: "65f000000000000000000099",
      tap_occurred_at: "2026-12-08T00:30:00.000Z",
      created_at: "2026-12-08T01:00:00.000Z",
    },
    { ObjectIdCtor: ObjectId, Decimal128Ctor: Decimal128 },
  );

  assert.equal(doc._id instanceof ObjectId, true);
  assert.equal(doc._id.toHexString(), convId);
  assert.equal(doc.user_id instanceof ObjectId, true);
  assert.equal(doc.user_id.toHexString(), userId);
  assert.equal(doc.sale_amount instanceof Decimal128, true);
  assert.equal(doc.sale_amount.toString(), "123.45");
  assert.equal(doc.payout instanceof Decimal128, true);
  assert.equal(doc.payout.toString(), "12.34");
  assert.equal(doc.datetime_conversion instanceof Date, true);
  assert.equal(doc.createdAt instanceof Date, true);
});

test("replayPostgresToMongo is idempotent across re-runs and fails closed on unreplayable entries", async () => {
  const convId = "65f000000000000000000033";
  const userId = "65f000000000000000000044";
  const logRows = [
    {
      seq: "1",
      table_name: "conversions",
      op: "I",
      row_id: convId,
      row_data: {
        id: convId,
        conversion_id: "9002",
        offer_id: "10",
        offer_name: "Lazada",
        merchant_id: "5",
        user_id: userId,
        conversion_status: "pending",
        datetime_conversion: "2026-12-08T02:00:00.000Z",
        currency: "THB",
        sale_amount: "50.00",
        payout: "5.00",
      },
      captured_at: new Date("2026-12-08T02:00:00.000Z"),
    },
    {
      seq: "2",
      table_name: "conversions",
      op: "D",
      row_id: convId,
      row_data: null,
      captured_at: new Date("2026-12-08T02:01:00.000Z"),
    },
  ];

  let checkpoint = 0;
  const mongoDocs = new Map();
  const fakePgPool = {
    async query(sql, params = []) {
      const text = String(sql);
      if (
        text.includes("pg_reverse_replay_checkpoints") &&
        text.includes("SELECT")
      ) {
        return { rows: [{ last_seq: String(checkpoint) }] };
      }
      if (text.includes("pg_reverse_write_log")) {
        const afterSeq = Number(params[0] ?? 0);
        return {
          rows: logRows.filter((r) => Number(r.seq) > afterSeq),
        };
      }
      if (
        text.includes("pg_reverse_replay_checkpoints") &&
        text.includes("INSERT")
      ) {
        checkpoint = Number(params[0]);
        return { rows: [] };
      }
      return { rows: [] };
    },
  };
  const fakeMongoClient = {
    db() {
      return {
        collection(name) {
          return {
            async replaceOne(filter, doc) {
              mongoDocs.set(`${name}:${String(filter._id)}`, doc);
              return { acknowledged: true };
            },
            async deleteOne(filter) {
              mongoDocs.delete(`${name}:${String(filter._id)}`);
              return { acknowledged: true };
            },
          };
        },
      };
    },
  };

  const first = await replayPostgresToMongo({
    pgPool: fakePgPool,
    mongoClient: fakeMongoClient,
    mongoDbName: "gogocash",
    schema: "public",
    ObjectIdCtor: ObjectId,
    Decimal128Ctor: Decimal128,
  });
  assert.equal(first.ok, true);
  assert.equal(first.applied, 2);
  assert.equal(first.lastSeq, 2);
  assert.equal(mongoDocs.size, 0);

  // Second run must be a no-op (idempotent)
  const second = await replayPostgresToMongo({
    pgPool: fakePgPool,
    mongoClient: fakeMongoClient,
    mongoDbName: "gogocash",
    schema: "public",
    ObjectIdCtor: ObjectId,
    Decimal128Ctor: Decimal128,
  });
  assert.equal(second.ok, true);
  assert.equal(second.applied, 0);
  assert.equal(second.lastSeq, 2);

  // Corrupt/unknown table entry must fail closed immediately
  logRows.push({
    seq: "3",
    table_name: "unknown_table",
    op: "I",
    row_id: convId,
    row_data: {},
    captured_at: new Date("2026-12-08T02:02:00.000Z"),
  });
  const failed = await replayPostgresToMongo({
    pgPool: fakePgPool,
    mongoClient: fakeMongoClient,
    mongoDbName: "gogocash",
    schema: "public",
    ObjectIdCtor: ObjectId,
    Decimal128Ctor: Decimal128,
  });
  assert.equal(failed.ok, false);
  assert.equal(failed.seq, 3);
  assert.equal(failed.table, "unknown_table");
  assert.equal(failed.reason, "UnknownTable");
  assert.equal(checkpoint, 2);
});

test("replayPostgresToMongo rebuilds child arrays for user_mycashback_links and user_mycashback_balances and --dry-run opens zero connections", async () => {
  const userId = "65f000000000000000000055";
  const mcbId = "65f000000000000000000066";
  const entryId = "65f000000000000000000077";

  const dryOut = [];
  const dryRes = await reverseMain(
    ["--dry-run"],
    {},
    {
      stdout: { write: (s) => dryOut.push(String(s)) },
      stderr: { write: () => {} },
    },
  );
  assert.equal(dryRes.ok, true);
  assert.equal(dryRes.dry, true);
  assert.match(dryOut.join(""), /dry-run: schema=public/);

  const updates = [];
  const fakePgPool = {
    async query(sql, params = []) {
      const text = String(sql);
      if (
        text.includes("pg_reverse_replay_checkpoints") &&
        text.includes("SELECT")
      ) {
        return { rows: [{ last_seq: "0" }] };
      }
      if (text.includes("pg_reverse_write_log")) {
        if (Number(params[0] ?? 0) > 0) return { rows: [] };
        return {
          rows: [
            {
              seq: "1",
              table_name: "user_mycashback_links",
              op: "I",
              row_id: userId,
              row_data: {
                user_id: userId,
                array_index: 0,
                mycashback_id: mcbId,
              },
            },
            {
              seq: "2",
              table_name: "user_mycashback_balances",
              op: "I",
              row_id: mcbId,
              row_data: {
                user_mycashback_id: mcbId,
                array_index: 0,
                entry_id: entryId,
                amount: "88.50",
                currency: "THB",
              },
            },
            {
              seq: "3",
              table_name: "user_mycashback_balances",
              op: "I",
              row_id: "65f000000000000000000088",
              row_data: {
                user_mycashback_id: "65f000000000000000000088",
                balance_stored: false,
                array_index: 0,
                entry_id: null,
              },
            },
          ],
        };
      }
      if (text.includes('"user_mycashback_links"')) {
        return { rows: [{ mycashback_id: mcbId }] };
      }
      if (text.includes('"user_mycashback_balances"')) {
        if (params[0] === "65f000000000000000000088") {
          return {
            rows: [
              {
                balance_stored: false,
                entry_id: null,
              },
            ],
          };
        }
        return {
          rows: [
            {
              balance_stored: true,
              entry_id: entryId,
              amount: "88.50",
              currency: "THB",
              last_updated: "2026-12-08T00:00:00.000Z",
              created_at: "2026-12-07T00:00:00.000Z",
              updated_at: "2026-12-08T00:00:00.000Z",
            },
          ],
        };
      }
      return { rows: [] };
    },
  };
  const fakeMongoClient = {
    db() {
      return {
        collection(name) {
          return {
            async updateOne(filter, update) {
              updates.push({ name, filter, update });
              return { acknowledged: true };
            },
          };
        },
      };
    },
  };

  const res = await replayPostgresToMongo({
    pgPool: fakePgPool,
    mongoClient: fakeMongoClient,
    mongoDbName: "gogocash",
    schema: "public",
    ObjectIdCtor: ObjectId,
    Decimal128Ctor: Decimal128,
  });
  assert.equal(res.ok, true);
  assert.equal(res.applied, 3);
  assert.equal(updates.length, 3);
  assert.equal(updates[0].name, "users");
  assert.equal(
    updates[0].update.$set.mycashback_linked_ids[0].toHexString(),
    mcbId,
  );
  assert.equal(updates[1].name, "usermycashbacks");
  assert.equal(updates[1].update.$set.balance[0].amount.toString(), "88.50");
  assert.equal(
    updates[1].update.$set.balance[0].lastUpdated.toISOString(),
    "2026-12-08T00:00:00.000Z",
  );
  assert.equal(
    updates[1].update.$set.balance[0].createdAt.toISOString(),
    "2026-12-07T00:00:00.000Z",
  );
  assert.equal(
    updates[1].update.$set.balance[0].updatedAt.toISOString(),
    "2026-12-08T00:00:00.000Z",
  );
  assert.equal(updates[1].update.$set.balance[0].last_updated, undefined);
  assert.deepEqual(updates[2].update, { $unset: { balance: "" } });
});

test("replayPostgresToMongo handles identity_key, keyless_identity, and text _id tables", async () => {
  const userId = "65f0000000000000000000aa";
  const hexTextId = "65f0000000000000000000bb";
  const ops = [];
  let checkpoint = 0;

  const fakePgPool = {
    async query(sql, params = []) {
      const text = String(sql);
      if (
        text.includes("pg_reverse_replay_checkpoints") &&
        text.includes("SELECT")
      ) {
        return { rows: [{ last_seq: String(checkpoint) }] };
      }
      if (text.includes("pg_reverse_write_log")) {
        const since = Number(params[0] ?? 0);
        if (since > 0) return { rows: [] };
        return {
          rows: [
            {
              seq: "1",
              table_name: "market_app_chrome",
              op: "I",
              row_id: "42",
              row_data: {
                id: 42,
                market: "TH",
                slot: "home_banner",
                destination: "/shop",
                updated_at: "2026-12-08T01:00:00.000Z",
                updated_by: "admin@gogocash.co",
              },
            },
            {
              seq: "2",
              table_name: "daily_checkin_first_claim_fences",
              op: "U",
              row_id: userId,
              row_data: {
                user_id: userId,
                claims: 1,
              },
            },
            {
              seq: "3",
              table_name: "daily_checkin_first_claim_fences",
              op: "D",
              row_id: userId,
              row_data: {
                user_id: userId,
                claims: 1,
              },
            },
            {
              seq: "4",
              table_name: "partner_order_notices",
              op: "I",
              row_id: "7",
              row_data: {
                id: 7,
                received_at: "2026-12-08T01:00:00.000Z",
                partner: "involve",
                outcome: "accepted",
                reason: "ok",
              },
            },
            {
              seq: "5",
              table_name: "scheduled_flow_health",
              op: "D",
              row_id: hexTextId,
              row_data: {
                id: hexTextId,
                flow: hexTextId,
              },
            },
          ],
        };
      }
      if (text.includes("pg_reverse_replay_checkpoints")) {
        checkpoint = Number(params[0]);
        return { rows: [] };
      }
      return { rows: [] };
    },
  };

  const fakeMongoClient = {
    db() {
      return {
        collection(name) {
          return {
            async replaceOne(filter, doc, options) {
              ops.push({ type: "replaceOne", name, filter, doc, options });
              return { acknowledged: true };
            },
            async deleteOne(filter) {
              ops.push({ type: "deleteOne", name, filter });
              return { acknowledged: true };
            },
          };
        },
      };
    },
  };

  const res = await replayPostgresToMongo({
    pgPool: fakePgPool,
    mongoClient: fakeMongoClient,
    mongoDbName: "gogocash",
    schema: "public",
    ObjectIdCtor: ObjectId,
    Decimal128Ctor: Decimal128,
  });
  assert.equal(res.ok, true);
  assert.equal(res.applied, 5);
  assert.equal(ops[0].name, "market_app_chrome");
  assert.deepEqual(ops[0].filter, { market: "TH", slot: "home_banner" });
  assert.equal(ops[0].doc._id, undefined);
  assert.equal(ops[1].name, "daily_checkin_first_claim_fences");
  assert.equal(ops[1].filter.user_id instanceof ObjectId, true);
  assert.equal(ops[2].type, "deleteOne");
  assert.equal(ops[2].filter.user_id instanceof ObjectId, true);
  assert.equal(ops[3].name, "partner_order_notices");
  assert.equal(ops[3].doc._id, undefined);
  assert.equal(ops[4].type, "deleteOne");
  assert.equal(ops[4].name, "scheduled_flow_health");
  assert.equal(typeof ops[4].filter._id, "string");
  assert.equal(ops[4].filter._id, hexTextId);
});
