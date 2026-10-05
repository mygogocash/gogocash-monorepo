import assert from "node:assert/strict";
import { after, before, test } from "node:test";

import {
  ComparePointError,
  assertRestoredSeq,
  withComparePoint,
  type ComparePointProvider,
  type OpenedPoint,
} from "../src/point/provider.ts";
import type { ComparePoint } from "../src/point/select.ts";
import { SqlError, type SqlQueryable } from "../src/sql/session.ts";
import { applySyncSchema, pgliteConnection } from "./support/pglite.ts";

type Conn = Awaited<ReturnType<typeof pgliteConnection>>;

const POINT: ComparePoint = {
  t0Key: (100n << 32n) | 5n,
  expectedSeq: 2n,
  nextSeq: 3n,
  nextLsnBefore: "0/3000",
  notBeforeUs: 1_791_244_810_000_000n,
  beforeUs: 1_791_244_820_000_000n,
  targetUs: 1_791_244_819_999_000n,
};

let restored: Conn;
let empty: Conn;

async function insertHistory(conn: SqlQueryable, count: number): Promise<void> {
  for (let n = 0; n < count; n += 1) {
    await conn.query(
      `INSERT INTO sync.checkpoint_history (group_max_cluster_time, resume_token, lsn_before)
       VALUES ($1, $2, '0/10'::pg_lsn)`,
      [BigInt(n + 1), new Uint8Array([n])],
    );
  }
}

before(async () => {
  restored = await pgliteConnection();
  await applySyncSchema(restored);
  await insertHistory(restored, 2);
  empty = await pgliteConnection();
  await applySyncSchema(empty);
});

after(async () => {
  await restored.end();
  await empty.end();
});

function codeOf(error: unknown): string | undefined {
  return error instanceof ComparePointError ? error.code : undefined;
}

test("assertRestoredSeq passes when max(seq) is the expected seq", async () => {
  await assertRestoredSeq(restored, 2n);
});

test("assertRestoredSeq refuses a different max(seq) with SEQ_MISMATCH and seq numbers only", async () => {
  await assert.rejects(assertRestoredSeq(restored, 3n), (error) => {
    assert.ok(error instanceof ComparePointError);
    assert.equal(error.code, "SEQ_MISMATCH");
    assert.equal(error.message, "SEQ_MISMATCH expected=3 restored=2");
    return true;
  });
  await assert.rejects(assertRestoredSeq(restored, 1n), (error) => codeOf(error) === "SEQ_MISMATCH");
});

test("assertRestoredSeq refuses an empty history with HISTORY_EMPTY", async () => {
  await assert.rejects(assertRestoredSeq(empty, 0n), (error) => {
    assert.equal(codeOf(error), "HISTORY_EMPTY");
    assert.equal((error as Error).message, "HISTORY_EMPTY expected=0");
    return true;
  });
});

interface FakeProvider extends ComparePointProvider {
  readonly events: string[];
}

/** A provider whose opened session is `session`, recording open and close. */
function fakeProvider(session: SqlQueryable, closeError?: Error): FakeProvider {
  const events: string[] = [];
  return {
    kind: "local-snapshot",
    events,
    async open(point: ComparePoint): Promise<OpenedPoint> {
      events.push(`open ${point.expectedSeq}`);
      return {
        label: "fake",
        session: {
          query: (text, params) => {
            events.push(`query ${text.includes("max(seq)") ? "max(seq)" : "other"}`);
            return session.query(text, params);
          },
        },
        async close() {
          events.push("close");
          if (closeError) throw closeError;
        },
      };
    },
  };
}

test("withComparePoint opens, guards the seq, runs fn and closes on success", async () => {
  const provider = fakeProvider(restored);
  const result = await withComparePoint(provider, POINT, async (session) => {
    provider.events.push("fn");
    const { rows } = await session.query<{ n: bigint }>("SELECT count(*) AS n FROM sync.checkpoint_history");
    return rows[0]!.n;
  });
  assert.equal(result, 2n);
  assert.deepEqual(provider.events, ["open 2", "query max(seq)", "fn", "query other", "close"]);
});

test("withComparePoint closes and rethrows when fn throws", async () => {
  const provider = fakeProvider(restored);
  const boom = new Error("fn failed");
  await assert.rejects(
    withComparePoint(provider, POINT, async () => {
      throw boom;
    }),
    (error) => error === boom,
  );
  assert.deepEqual(provider.events, ["open 2", "query max(seq)", "close"]);
});

test("withComparePoint closes without running fn on a seq mismatch", async () => {
  const provider = fakeProvider(restored);
  let ran = false;
  await assert.rejects(
    withComparePoint(provider, { ...POINT, expectedSeq: 3n }, async () => {
      ran = true;
    }),
    (error) => codeOf(error) === "SEQ_MISMATCH",
  );
  assert.equal(ran, false);
  assert.deepEqual(provider.events, ["open 3", "query max(seq)", "close"]);
});

test("a close failure after success throws CLOSE_FAILED with the close error as cause", async () => {
  const closeError = new SqlError("08006");
  const provider = fakeProvider(restored, closeError);
  await assert.rejects(
    withComparePoint(provider, POINT, async () => "ok"),
    (error) => {
      assert.equal(codeOf(error), "CLOSE_FAILED");
      assert.equal((error as Error).message, "CLOSE_FAILED");
      assert.equal((error as Error).cause, closeError);
      return true;
    },
  );
  assert.deepEqual(provider.events, ["open 2", "query max(seq)", "close"]);
});

test("a close failure after a failure keeps the original error, with the close error as its cause", async () => {
  const closeError = new SqlError("08006");
  const boom = new Error("fn failed");
  await assert.rejects(
    withComparePoint(fakeProvider(restored, closeError), POINT, async () => {
      throw boom;
    }),
    (error) => {
      assert.equal(error, boom);
      assert.equal(boom.cause, closeError);
      return true;
    },
  );

  // The guard's own error is kept the same way.
  await assert.rejects(
    withComparePoint(fakeProvider(restored, closeError), { ...POINT, expectedSeq: 9n }, async () => "never"),
    (error) => {
      assert.equal(codeOf(error), "SEQ_MISMATCH");
      assert.equal((error as Error).cause, closeError);
      return true;
    },
  );

  // An error that already has a cause keeps it rather than losing it.
  const earlier = new Error("earlier");
  const caused = new Error("fn failed", { cause: earlier });
  await assert.rejects(
    withComparePoint(fakeProvider(restored, closeError), POINT, async () => {
      throw caused;
    }),
    (error) => error === caused && caused.cause === earlier,
  );
});

test("a failed open is rethrown and nothing is closed", async () => {
  const openError = new ComparePointError("OPEN_FAILED");
  let ran = false;
  const provider: ComparePointProvider = {
    kind: "local-snapshot",
    open: async () => {
      throw openError;
    },
  };
  await assert.rejects(
    withComparePoint(provider, POINT, async () => {
      ran = true;
    }),
    (error) => error === openError,
  );
  assert.equal(ran, false);
});
