// The local snapshot provider on a real postgres:17 with two sessions: the
// path PGlite cannot run, because it has one session and an exported
// snapshot dies with its exporter's transaction.

import assert from "node:assert/strict";

import { exportSnapshot, localSnapshotProvider } from "../../src/point/local-snapshot.ts";
import { ComparePointError, withComparePoint } from "../../src/point/provider.ts";
import type { ComparePoint } from "../../src/point/select.ts";
import { connectPg } from "../../src/sql/pg.ts";
import { SqlError, type SqlQueryable } from "../../src/sql/session.ts";
import { applySyncSchema } from "../support/pglite.ts";
import { freshDatabase, pgTest } from "./harness.ts";

const NS = "test.users";
const ID = new Uint8Array([0x16, 0, 0, 0, 0x10, 0x5f, 0x69, 0x64, 0, 1, 0, 0, 0, 0]);
const OLD_DOC = new Uint8Array([0x0d, 0, 0, 0, 0x10, 0x61, 0, 1, 0, 0, 0, 0]);
const NEW_DOC = new Uint8Array([0x0d, 0, 0, 0, 0x10, 0x61, 0, 2, 0, 0, 0, 0]);

function point(expectedSeq: bigint): ComparePoint {
  return {
    t0Key: 2n,
    expectedSeq,
    nextSeq: expectedSeq + 1n,
    nextLsnBefore: "0/0",
    notBeforeUs: 0n,
    beforeUs: 2_000n,
    targetUs: 1_000n,
  };
}

async function insertGroup(writer: SqlQueryable, gmct: bigint): Promise<void> {
  await writer.query(
    `INSERT INTO sync.checkpoint_history (group_max_cluster_time, resume_token, lsn_before)
     VALUES ($1, $2, pg_current_wal_insert_lsn())`,
    [gmct, new Uint8Array([Number(gmct)])],
  );
}

pgTest("a session opened at an exported snapshot sees the history and docs as of the export, read only", async () => {
  const db = await freshDatabase();
  const writer = await db.connect();
  const holder = await db.connect({ readOnly: true });
  try {
    await applySyncSchema(writer);
    await insertGroup(writer, 1n);
    await insertGroup(writer, 2n);
    await writer.query(
      `INSERT INTO raw.docs (ns, id, doc, cluster_time, token, sha256) VALUES ($1, $2, $3, 2, $4, $5)`,
      [NS, ID, OLD_DOC, new Uint8Array([2]), new Uint8Array(32)],
    );

    const exported = await exportSnapshot(holder);
    try {
      // After the export: group 3 commits and the document changes.
      await insertGroup(writer, 3n);
      await writer.query(`UPDATE raw.docs SET doc = $3, cluster_time = 3 WHERE ns = $1 AND id = $2`, [NS, ID, NEW_DOC]);
      const live = await writer.query<{ seq: bigint }>("SELECT max(seq) AS seq FROM sync.checkpoint_history");
      assert.equal(live.rows[0]!.seq, 3n, "the writer's group 3 is committed");

      const provider = localSnapshotProvider({ connect: () => connectPg(db.url), snapshotId: exported.snapshotId });
      await withComparePoint(provider, point(2n), async (session) => {
        const history = await session.query<{ seq: bigint }>("SELECT max(seq) AS seq FROM sync.checkpoint_history");
        assert.equal(history.rows[0]!.seq, 2n);
        const docs = await session.query<{ doc: Uint8Array }>("SELECT doc FROM raw.docs WHERE ns = $1 AND id = $2", [NS, ID]);
        assert.deepEqual([...docs.rows[0]!.doc], [...OLD_DOC]);
        // Last: a refused statement aborts the transaction.
        await assert.rejects(
          session.query("INSERT INTO sync.checkpoint_history (group_max_cluster_time, resume_token, lsn_before) VALUES (9, '\\x00', '0/0')"),
          (error) => error instanceof SqlError && error.sqlState === "25006",
        );
      });

      // The same snapshot with the wrong expectation aborts before fn.
      let ran = false;
      await assert.rejects(
        withComparePoint(
          localSnapshotProvider({ connect: () => connectPg(db.url), snapshotId: exported.snapshotId }),
          point(3n),
          async () => {
            ran = true;
          },
        ),
        (error) => error instanceof ComparePointError && error.code === "SEQ_MISMATCH",
      );
      assert.equal(ran, false);
    } finally {
      await exported.release();
    }

    // Once the exporter commits, the snapshot can no longer be imported.
    await assert.rejects(
      localSnapshotProvider({ connect: () => connectPg(db.url), snapshotId: exported.snapshotId }).open(point(2n)),
      (error) => error instanceof ComparePointError && error.code === "OPEN_FAILED",
    );
  } finally {
    await holder.end();
    await writer.end();
    await db.drop();
  }
});

pgTest("the production adapter starts read only, names itself and returns int8 as bigint", async () => {
  const db = await freshDatabase();
  const session = await connectPg(db.url);
  try {
    const { rows } = await session.query<{ ro: string; app: string; n: bigint; b: Uint8Array }>(
      "SELECT current_setting('default_transaction_read_only') AS ro, current_setting('application_name') AS app, 7::int8 AS n, '\\x0102'::bytea AS b",
    );
    assert.deepEqual({ ...rows[0]!, b: [...rows[0]!.b] }, { ro: "on", app: "migration-compare", n: 7n, b: [1, 2] });
    await assert.rejects(
      session.query("CREATE TABLE refused (id int)"),
      (error) => error instanceof SqlError && error.sqlState === "25006",
    );
  } finally {
    await session.end();
    await db.drop();
  }
});
