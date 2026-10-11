import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

import { BSON, ObjectId } from "bson";
import { PGlite } from "@electric-sql/pglite";

import {
  gatherForUserPostgres,
  listUserIdsPostgres,
} from "../src/parity/gather-postgres.ts";
import { PARITY_SECTIONS } from "../src/parity/sections.ts";
import { describePostgresGather } from "../src/parity/describe.ts";
import { shadowReadsEnabled } from "../src/shadow/config.ts";
import { sampleShadowRead } from "../src/shadow/sample.ts";

const API_GATHER = fileURLToPath(
  new URL("../../api/src/migration/parity/gather-for-user-raw.ts", import.meta.url),
);

test("PARITY_SECTIONS matches apps/api RAW_GATHER_SECTIONS names", () => {
  const text = readFileSync(API_GATHER, "utf8");
  for (const name of PARITY_SECTIONS) {
    assert.match(
      text,
      new RegExp(`name: '${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}'`),
      `api gather missing section ${name}`,
    );
  }
});

test("gatherForUserPostgres reads raw.docs and stays value-free in describe", async () => {
  const db = new PGlite();
  await db.exec(`
    CREATE SCHEMA raw;
    CREATE TABLE raw.docs (
      ns text NOT NULL,
      id bytea NOT NULL,
      doc bytea NOT NULL,
      cluster_time bigint NOT NULL DEFAULT 1,
      token bytea NOT NULL DEFAULT decode('00','hex'),
      sha256 bytea NOT NULL,
      PRIMARY KEY (ns, id)
    );
  `);
  const userId = new ObjectId();
  const userDoc = BSON.serialize({
    _id: userId,
    mycashback_linked_ids: [],
  });
  const pointId = new ObjectId();
  const pointDoc = BSON.serialize({
    _id: pointId,
    user_id: userId,
    amount: 5,
  });
  const zeroHash = Buffer.alloc(32, 0);
  await db.query(
    `INSERT INTO raw.docs (ns, id, doc, sha256) VALUES
      ($1, $2, $3, $4),
      ($5, $6, $7, $8)`,
    [
      "app.users",
      Buffer.from(userId.id),
      userDoc,
      zeroHash,
      "app.points",
      Buffer.from(pointId.id),
      pointDoc,
      zeroHash,
    ],
  );

  const sql = {
    query: async <Row extends Record<string, unknown>>(
      text: string,
      params?: readonly unknown[],
    ) => {
      const result = await db.query(text, params as unknown[]);
      return { rows: result.rows as Row[], rowCount: result.rows.length };
    },
  };

  const gathered = await gatherForUserPostgres(
    { sql, database: "app" },
    userId.toHexString(),
  );
  assert.equal(gathered.backend, "postgres");
  assert.equal(gathered.user_present, true);
  assert.equal(gathered.sections.get("users")?.length, 1);
  assert.equal(gathered.sections.get("points")?.length, 1);

  const hmacKey = Buffer.alloc(32, 3);
  const description = describePostgresGather(gathered, hmacKey);
  const text = JSON.stringify(description);
  assert.equal(description.backend, "postgres");
  assert.doesNotMatch(text, /(?<![0-9a-f])[0-9a-f]{24}(?![0-9a-f])/i);
  assert.doesNotMatch(text, /"amount"/);

  const ids = await listUserIdsPostgres({ sql, database: "app" }, null, 10);
  assert.deepEqual(ids, [userId.toHexString()]);

  await db.close();
});

test("gatherForUserPostgres reads the member's saved shops and products, never another member's", async () => {
  const db = new PGlite();
  await db.exec(`
    CREATE SCHEMA raw;
    CREATE TABLE raw.docs (
      ns text NOT NULL,
      id bytea NOT NULL,
      doc bytea NOT NULL,
      cluster_time bigint NOT NULL DEFAULT 1,
      token bytea NOT NULL DEFAULT decode('00','hex'),
      sha256 bytea NOT NULL,
      PRIMARY KEY (ns, id)
    );
  `);
  const member = new ObjectId();
  const other = new ObjectId();
  const rows: [string, Record<string, unknown>][] = [
    ["app.users", { _id: member, mycashback_linked_ids: [] }],
    ["app.saved_items", { _id: new ObjectId(), user_id: member, kind: "shop", ref: "101" }],
    ["app.saved_items", { _id: new ObjectId(), user_id: member, kind: "product", ref: "earbuds" }],
    ["app.saved_items", { _id: new ObjectId(), user_id: other, kind: "shop", ref: "101" }],
  ];
  for (const [ns, doc] of rows) {
    await db.query(`INSERT INTO raw.docs (ns, id, doc, sha256) VALUES ($1, $2, $3, $4)`, [
      ns,
      Buffer.from((doc._id as ObjectId).id),
      BSON.serialize(doc),
      Buffer.alloc(32, 0),
    ]);
  }
  const sql = {
    query: async <Row extends Record<string, unknown>>(
      text: string,
      params?: readonly unknown[],
    ) => {
      const result = await db.query(text, params as unknown[]);
      return { rows: result.rows as Row[], rowCount: result.rows.length };
    },
  };

  const gathered = await gatherForUserPostgres(
    { sql, database: "app" },
    member.toHexString(),
  );

  const saved = gathered.sections.get("saved_items") ?? [];
  assert.equal(saved.length, 2);
  for (const bytes of saved) {
    assert.ok((BSON.deserialize(bytes).user_id as ObjectId).equals(member));
  }

  await db.close();
});

test("shadow sampler is inert unless DB_SHADOW=postgres", async () => {
  assert.equal(shadowReadsEnabled({}), false);
  assert.equal(shadowReadsEnabled({ DB_SHADOW: "postgres" }), true);
  const off = await sampleShadowRead(
    {
      op: "GET /x",
      primary: {},
      readShadow: async () => ({ body: {}, appliedLagMs: 0 }),
    },
    {},
  );
  assert.deepEqual(off, { enabled: false });
  const on = await sampleShadowRead(
    {
      op: "GET /x",
      primary: {},
      readShadow: async () => ({ body: {}, appliedLagMs: 12 }),
    },
    { DB_SHADOW: "postgres" },
  );
  assert.deepEqual(on, { enabled: true, lagMs: 12, compared: true });
});
