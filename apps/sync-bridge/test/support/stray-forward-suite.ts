// The forward run's stray sink (#3016 V5b): a group applied through the real
// applier, with the stray detector as its OwnedEventSink, records a
// Postgres-owned write that no reverse write matches and pages it once.
// Written once and run on PGlite (`npm test`) and on postgres:18
// (test/pg/stray-forward.pg.test.ts). Only the pg tier counts as conformance.
// Every value is synthetic. The HMAC key is the fixed test key, never a real one.

import assert from "node:assert/strict";
import { test } from "node:test";

import { BSON, ObjectId, Timestamp } from "mongodb";

import { quoteIdent } from "../../../../packages/db/src/index.ts";
import { createApplier } from "../../src/apply/applier.ts";
import { probeHalt } from "../../src/connect.ts";
import type { Alert } from "../../src/ops/types.ts";
import { recordIntent } from "../../src/reverse/echo/ledger.ts";
import { createPathsHasher } from "../../src/reverse/echo/paths-hash.ts";
import { createStrayForward, installForwardOwnership } from "../../src/reverse/stray/forward-sink.ts";
import { createStrayIdHasher } from "../../src/reverse/stray/detector.ts";
import { createCheckpointStore } from "../../src/state/store.ts";
import type { SqlClient } from "../../src/sql/client.ts";
import type { StreamStart } from "../../src/capture/stream.ts";
import { batch } from "./events.ts";
import {
  ct,
  deltaOf,
  groupOf,
  T0,
  upsertOf,
  type MakeSql,
} from "./applier-suite.ts";
import {
  CART_NS,
  CART_SCHEMA,
  CART_TABLE,
  cartDoc,
  changeOf,
  ID_A,
  ownershipRegistry,
  prepareOwnership,
  setOwner,
} from "./ownership-suite.ts";
/** A fixed 32-byte key. Tests inject it. It is not a production key. */
export const STRAY_KEY = new Uint8Array(32).fill(0x3c);
const PLANTED = "synthetic-planted-status";

/** Top-level Mongo fields of the commerce_carts split, one list per group. */
export const CART_PATHS: Readonly<Record<string, readonly string[]>> = {
  core: ["currency", "user_id", "createdAt", "updatedAt"],
  status: ["status"],
  totals: ["subtotal_amount"],
  items: ["items"],
};

const CART = `${quoteIdent(CART_SCHEMA)}.${quoteIdent(CART_TABLE)}`;
const hex = (bytes: Uint8Array) => Buffer.from(bytes).toString("hex");

interface StrayRow extends Record<string, unknown> {
  readonly ns: string;
  readonly id_hmac: string;
  readonly paths: readonly string[];
  readonly kind: string;
  readonly mode: string;
  readonly paged: boolean;
}

async function strayRows(sql: SqlClient): Promise<StrayRow[]> {
  const { rows } = await sql.query<StrayRow>(
    `SELECT ns, encode(id_hmac, 'hex') AS id_hmac, paths, kind, mode, paged_at IS NOT NULL AS paged
     FROM sync.stray_writes ORDER BY seq`,
  );
  return [...rows];
}

async function cartId(sql: SqlClient): Promise<string> {
  const { rows } = await sql.query<{ id: string }>(`SELECT id FROM ${CART} WHERE id = $1::text`, [ID_A]);
  const id = rows[0]?.id;
  assert.equal(typeof id, "string");
  return id!;
}

function assertLinesClean(lines: readonly string[]): void {
  const text = lines.join("\n");
  assert.equal(text.includes(PLANTED), false, "a report line carries a field value");
  assert.equal(text.includes(ID_A), false, "a report line carries a document id");
}

export function strayForwardSuite(makeSql: MakeSql, label: string): void {
  const withDb = (name: string, body: (sql: SqlClient) => Promise<void>) =>
    test(`${label}: ${name}`, { timeout: 120_000 }, async () => {
      const harness = await makeSql();
      try {
        await body(harness.sql);
      } finally {
        await harness.close();
      }
    });

  withDb(
    "a forward-applied update of a Postgres-owned path with no reverse write is recorded and paged once",
    async (sql) => {
      const spec = await prepareOwnership(sql);
      await installForwardOwnership(sql, [spec]);
      const pages: Alert[] = [];
      const lines: string[] = [];
      const forward = createStrayForward({
        mirrors: [spec],
        paths: { [CART_NS]: CART_PATHS },
        key: STRAY_KEY,
        registry: ownershipRegistry(),
        alerts: { send: async (alert) => void pages.push(alert) },
        report: (line) => lines.push(line),
      });
      const applier = createApplier({
        sql,
        registry: ownershipRegistry(),
        ownership: { mirrors: [spec], sink: forward.sink },
      });
      await applier.apply(groupOf(ct(10), 1, [upsertOf(CART_NS, ID_A, cartDoc(ID_A))]));
      await setOwner(sql, "status", "pg");
      const docId = await cartId(sql);
      const image = cartDoc(ID_A, { status: PLANTED });
      await applier.apply({
        ...groupOf(ct(20), 2, [upsertOf(CART_NS, ID_A, image)]),
        changes: [changeOf("update", ID_A, image, deltaOf([["status", PLANTED]]))],
      });
      const before = await strayRows(sql);
      assert.equal(before.length, 1);
      assert.equal(before[0]!.ns, CART_NS);
      assert.deepEqual([...before[0]!.paths], ["status"]);
      assert.equal(before[0]!.kind, "stray");
      assert.equal(before[0]!.mode, "per-group");
      assert.equal(before[0]!.paged, false);
      assert.equal(before[0]!.id_hmac, hex(createStrayIdHasher(STRAY_KEY).hash(CART_NS, docId)));
      await forward.page(sql);
      assert.deepEqual(pages, [{ kind: "reverse.stray-write", code: "reverse.stray-write", ns: CART_NS }]);
      assert.equal((await strayRows(sql))[0]!.paged, true);
      await forward.page(sql);
      assert.equal(pages.length, 1, "a paged row is not paged again");
      assertLinesClean(lines);
    },
  );

  withDb("a matching reverse write is an echo and records no stray", async (sql) => {
    const spec = await prepareOwnership(sql);
    await installForwardOwnership(sql, [spec]);
    const lines: string[] = [];
    const forward = createStrayForward({
      mirrors: [spec],
      paths: { [CART_NS]: CART_PATHS },
      key: STRAY_KEY,
      registry: ownershipRegistry(),
      report: (line) => lines.push(line),
    });
    const applier = createApplier({
      sql,
      registry: ownershipRegistry(),
      ownership: { mirrors: [spec], sink: forward.sink },
    });
    await applier.apply(groupOf(ct(10), 1, [upsertOf(CART_NS, ID_A, cartDoc(ID_A))]));
    await setOwner(sql, "status", "pg");
    const docId = await cartId(sql);
    const image = cartDoc(ID_A, { status: PLANTED });
    const hash = createPathsHasher(STRAY_KEY).hash(
      { ns: CART_NS, docId, group: "status", paths: CART_PATHS.status! },
      { kind: "post-image", bytes: image },
    );
    await recordIntent(sql, [{ ns: CART_NS, docId, group: "status", hash }]);
    await applier.apply({
      ...groupOf(ct(20), 2, [upsertOf(CART_NS, ID_A, image)]),
      changes: [changeOf("update", ID_A, image, deltaOf([["status", PLANTED]]))],
    });
    assert.equal((await strayRows(sql)).length, 0);
    const echoed = await sql.query<{ n: bigint }>(
      "SELECT count(*) AS n FROM sync.mirror_writes WHERE echoed_at IS NOT NULL",
    );
    assert.equal(Number(echoed.rows[0]!.n), 1);
    assertLinesClean(lines);
  });

  withDb("the clear-halt probe rolls the stray row back", async (sql) => {
    const spec = await prepareOwnership(sql);
    await installForwardOwnership(sql, [spec]);
    await setOwner(sql, "status", "pg");
    await createCheckpointStore(sql).markHalted("transform-failed", "apply");
    const lines: string[] = [];
    const forward = createStrayForward({
      mirrors: [spec],
      paths: { [CART_NS]: CART_PATHS },
      key: STRAY_KEY,
      registry: ownershipRegistry(),
      report: (line) => lines.push(line),
    });
    const at = ct(10);
    const image = cartDoc(ID_A, { status: PLANTED });
    const rawEvent = BSON.serialize(
      new Map<string, unknown>([
        ["_id", new Map([["_data", "8266f00000000000012b0429296e1404"]])],
        ["operationType", "insert"],
        ["clusterTime", new Timestamp({ t: at.t, i: at.i })],
        ["ns", new Map<string, unknown>([
          ["db", "gogocash"],
          ["coll", "commerce_carts"],
        ])],
        ["documentKey", new Map<string, unknown>([["_id", new ObjectId(ID_A)]])],
        ["fullDocument", BSON.deserialize(image)],
      ]),
    );
    const start: StreamStart = { kind: "archive", startAt: T0 };
    const result = await probeHalt(
      {
        sql,
        registry: ownershipRegistry(),
        ownership: { mirrors: [spec], sink: forward.sink },
        stream: () =>
          (async function* () {
            yield batch([rawEvent], "past");
          })(),
      },
      start,
      T0,
    );
    assert.equal(result.ok, true, result.ok ? "applied" : result.code);
    if (result.ok) assert.equal(result.applied, true);
    assert.equal((await strayRows(sql)).length, 0, "the probe's transaction rolled the stray row back");
    const left = await sql.query<{ n: bigint }>(`SELECT count(*) AS n FROM ${CART}`);
    assert.equal(Number(left.rows[0]!.n), 0, "the probe's transaction rolled the insert back");
    assertLinesClean(lines);
  });
}
