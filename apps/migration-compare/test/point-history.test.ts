import assert from "node:assert/strict";
import { after, before, test } from "node:test";

import { oplogTsKey, readHistoryWindow, type CheckpointHistoryRow } from "../src/point/history.ts";
import { selectComparePoint } from "../src/point/select.ts";
import type { SqlParam, SqlQueryable } from "../src/sql/session.ts";
import { applySyncSchema, pgliteConnection } from "./support/pglite.ts";

type Conn = Awaited<ReturnType<typeof pgliteConnection>>;

/** Five groups; the third one's commit time carries a .123457 s fraction. */
const ROWS = [
  { t: 100, i: 1, lsn: "0/1000", at: "2026-10-03 01:00:00+00" },
  { t: 100, i: 5, lsn: "0/2A00", at: "2026-10-03 01:00:10+00" },
  { t: 101, i: 0, lsn: "0/3B10", at: "2026-10-03 01:00:20.123457+00" },
  { t: 101, i: 9, lsn: "1/40", at: "2026-10-03 01:00:30+00" },
  { t: 102, i: 0, lsn: "1/5000", at: "2026-10-03 01:00:40+00" },
];

// 2026-10-03T01:00:00Z in microseconds.
const ONE_AM_US = 1_790_989_200_000_000n;

let conn: Conn;

before(async () => {
  conn = await pgliteConnection();
  await applySyncSchema(conn);
  for (const r of ROWS) {
    await conn.query(
      `INSERT INTO sync.checkpoint_history (group_max_cluster_time, resume_token, lsn_before, committed_at)
       VALUES ($1, $2, $3::pg_lsn, $4::timestamptz)`,
      [oplogTsKey({ t: r.t, i: r.i }), new Uint8Array([1, 2, 3]), r.lsn, r.at],
    );
  }
});

after(async () => {
  await conn.end();
});

/** A wrapper that records each statement, to pin how many reads run. */
function recording(inner: SqlQueryable): SqlQueryable & { readonly texts: string[] } {
  const texts: string[] = [];
  return {
    texts,
    query: (text: string, params?: readonly SqlParam[]) => {
      texts.push(text);
      return inner.query(text, params);
    },
  } as SqlQueryable & { readonly texts: string[] };
}

/** The whole table, read independently of readHistoryWindow, for comparison. */
async function fullHistory(): Promise<CheckpointHistoryRow[]> {
  const { rows } = await conn.query<{
    seq: bigint;
    group_max_cluster_time: bigint;
    lsn_before: string;
    committed_at_us: bigint;
  }>(
    `SELECT seq, group_max_cluster_time, lsn_before::text AS lsn_before,
            (extract(epoch FROM committed_at) * 1000000)::bigint AS committed_at_us
       FROM sync.checkpoint_history ORDER BY seq`,
  );
  return rows.map((r) => ({
    seq: r.seq,
    groupMaxClusterTime: r.group_max_cluster_time,
    lsnBefore: r.lsn_before,
    committedAtUs: r.committed_at_us,
  }));
}

test("the window over 5 rows is the first row, the row at or before T0 and the next, ascending", async () => {
  const between = await readHistoryWindow(conn, oplogTsKey({ t: 100, i: 7 }));
  assert.deepEqual(
    between.map((r) => r.seq),
    [1n, 2n, 3n],
  );
  const equal = await readHistoryWindow(conn, oplogTsKey({ t: 101, i: 9 }));
  assert.deepEqual(
    equal.map((r) => r.seq),
    [1n, 4n, 5n],
  );
  // The first row is also the row at T0: deduped, never listed twice.
  const first = await readHistoryWindow(conn, oplogTsKey({ t: 100, i: 1 }));
  assert.deepEqual(
    first.map((r) => r.seq),
    [1n, 2n],
  );
  // At or after the last group there is no next row.
  const last = await readHistoryWindow(conn, oplogTsKey({ t: 900, i: 0 }));
  assert.deepEqual(
    last.map((r) => r.seq),
    [1n, 5n],
  );
  for (const window of [between, equal, first, last]) assert.ok(window.length <= 3);
});

test("only PK-ordered reads run, and the next-row read only after a row at or before T0", async () => {
  const found = recording(conn);
  await readHistoryWindow(found, oplogTsKey({ t: 100, i: 7 }));
  assert.equal(found.texts.length, 3);
  assert.match(found.texts[0]!, /ORDER BY seq ASC LIMIT 1/);
  assert.match(found.texts[1]!, /WHERE group_max_cluster_time <= \$1 ORDER BY seq DESC LIMIT 1/);
  assert.match(found.texts[2]!, /WHERE seq > \$1 ORDER BY seq ASC LIMIT 1/);
  for (const text of found.texts) {
    assert.match(text, /FROM sync\.checkpoint_history/);
    assert.doesNotMatch(text, /ORDER BY (?!seq )/);
  }

  const before = recording(conn);
  assert.deepEqual(
    (await readHistoryWindow(before, oplogTsKey({ t: 99, i: 0 }))).map((r) => r.seq),
    [1n],
  );
  assert.equal(before.texts.length, 2, "no next-row read without a row at or before T0");
});

test("an empty history reads as an empty window", async () => {
  const empty = await pgliteConnection();
  try {
    await applySyncSchema(empty);
    assert.deepEqual(await readHistoryWindow(empty, oplogTsKey({ t: 100, i: 5 })), []);
  } finally {
    await empty.end();
  }
});

test("lsn_before comes back as text, exactly as Postgres prints it", async () => {
  const window = await readHistoryWindow(conn, oplogTsKey({ t: 101, i: 0 }));
  assert.deepEqual(
    window.map((r) => r.lsnBefore),
    ["0/1000", "0/3B10", "1/40"],
  );
  for (const r of window) assert.equal(typeof r.lsnBefore, "string");
});

test("committedAtUs keeps a .123457 fraction to the microsecond", async () => {
  const window = await readHistoryWindow(conn, oplogTsKey({ t: 101, i: 0 }));
  assert.equal(window[1]!.seq, 3n);
  assert.equal(window[1]!.committedAtUs, ONE_AM_US + 20_123_457n);
  assert.equal(window[0]!.committedAtUs, ONE_AM_US);
  assert.equal(window[2]!.committedAtUs, ONE_AM_US + 30_000_000n);
});

test("seq and group_max_cluster_time are bigint even below 2^53", async () => {
  const window = await readHistoryWindow(conn, oplogTsKey({ t: 100, i: 7 }));
  for (const r of window) {
    assert.equal(typeof r.seq, "bigint");
    assert.equal(typeof r.groupMaxClusterTime, "bigint");
    assert.equal(typeof r.committedAtUs, "bigint");
  }
  assert.equal(window[1]!.groupMaxClusterTime, oplogTsKey({ t: 100, i: 5 }));
});

test("selecting over the window equals selecting over the whole history", async () => {
  const all = await fullHistory();
  assert.equal(all.length, ROWS.length);
  const nowUs = ONE_AM_US + 3_600_000_000n;
  for (const t0 of [
    { t: 99, i: 0 },
    { t: 100, i: 1 },
    { t: 100, i: 3 },
    { t: 100, i: 5 },
    { t: 101, i: 0 },
    { t: 101, i: 9 },
    { t: 102, i: 0 },
    { t: 103, i: 0 },
  ]) {
    const window = await readHistoryWindow(conn, oplogTsKey(t0));
    assert.deepEqual(selectComparePoint(window, t0, nowUs), selectComparePoint(all, t0, nowUs), JSON.stringify(t0));
  }
});
