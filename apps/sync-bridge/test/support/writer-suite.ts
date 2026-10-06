// The single-writer guarantee through main() (#3020, #3012), written once and
// run on two engines: PGlite with an in-memory lock server in `npm test`
// (test/single-writer.test.ts) and a real postgres:18 with the bridge's own
// lock session in the pg tier (test/pg/single-writer.pg.test.ts).
//
// Each bridge is main(["run"]) with the real store and applier on the shared
// database, a stream the test feeds (an empty batch every few milliseconds
// stands for an idle getMore), an identity grouper and the harness's writer
// lock. numReplicas 1 does not stop a Railway deploy from running the old and
// the new bridge at once; these cases are that overlap, a lock session that
// a failover ends, and a writer whose lock was taken over before it noticed.
// Every value is synthetic.

import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import { test } from "node:test";

import { createApplier, type ApplyGroup } from "../../src/apply/applier.ts";
import { EXIT, main, type Ports } from "../../src/main.ts";
import type { SqlClient } from "../../src/sql/client.ts";
import { createCheckpointStore } from "../../src/state/store.ts";
import type { LockWaitCause } from "../../src/state/writer-lock.ts";
import {
  checkpointOf,
  ct,
  groupOf,
  historyOf,
  NS,
  prepareDatabase,
  siweDoc,
  testRegistry,
  tokenOf,
  upsertOf,
} from "./applier-suite.ts";

/** The writer lock as main() and the ports' close() use it (src/state/writer-lock.ts WriterLock). */
export interface SuiteLock {
  acquire(
    onWait?: (attempt: number, nextInMs: number, cause: LockWaitCause, transport: string | null) => void,
  ): Promise<bigint | null>;
  readonly held: boolean;
  confirm(): Promise<void>;
  close(): Promise<void>;
}

export interface TestLock {
  readonly lock: SuiteLock;
  /** Ends the lock's session from outside, as a dropped connection or pg_terminate_backend does. */
  kill(): Promise<void>;
}

export interface WriterHarness {
  readonly sql: SqlClient;
  /** A new writer lock on its own session, not yet acquired: one bridge process's. */
  lock(): Promise<TestLock>;
  close(): Promise<void>;
}

export type MakeWriterHarness = () => Promise<WriterHarness>;

/** Satisfies the config's rules; nothing connects to either (the ports are injected). */
const ENV = {
  SYNC_BRIDGE_MONGO_URI: "mongodb://127.0.0.1:27017/gogocash?replicaSet=rs0",
  SYNC_BRIDGE_PG_URL: "postgresql://127.0.0.1:5432/gogocash?sslmode=verify-full",
};

const ID_A = "65a0000000000000000000a1";
const ID_B = "65a0000000000000000000b2";
const G1 = groupOf(ct(10), 1, [upsertOf(NS, ID_A, siweDoc(ID_A, "g1"))], [], [{ ns: NS, op: "insert", events: 1 }]);
const G2 = groupOf(ct(20), 2, [upsertOf(NS, ID_B, siweDoc(ID_B, "g2"))], [], [{ ns: NS, op: "insert", events: 1 }]);
const G3 = groupOf(ct(30), 3, [upsertOf(NS, ID_A, siweDoc(ID_A, "g3"))], [], [{ ns: NS, op: "update", events: 1 }]);

type Batch = readonly ApplyGroup[];

interface Bridge {
  readonly lock: SuiteLock;
  /** Queues one batch carrying these groups. */
  feed(...groups: ApplyGroup[]): void;
  /** Ends the stream once the queue is empty; main() then returns 0. */
  end(): void;
  readonly done: Promise<number>;
  readonly exited: () => boolean;
  readonly output: () => string;
}

/** Every bridge a case started, so a failed case still stops them all. */
const live = new Set<Bridge>();

function startBridge(sql: SqlClient, lock: SuiteLock): Bridge {
  const queue: Batch[] = [];
  let ended = false;
  let exited = false;
  let output = "";
  const ports: Ports<Batch, ApplyGroup> = {
    store: createCheckpointStore(sql),
    preOpen: async () => ({ ok: true as const }),
    stream: () =>
      (async function* () {
        for (;;) {
          const batch = queue.shift();
          if (batch !== undefined) {
            yield batch;
            continue;
          }
          if (ended) return;
          await delay(5);
          yield [];
        }
      })(),
    grouper: () => ({ push: (batch: Batch) => batch, open: false }),
    applier: createApplier({ sql, registry: testRegistry() }),
    probe: async () => {
      throw new Error("this suite never probes");
    },
    writerLock: lock,
    close: () => lock.close(),
  };
  const done = main<Batch, ApplyGroup>(["run"], {
    env: ENV,
    stdout: { write: (chunk: string) => (output += chunk) },
    stderr: { write: (chunk: string) => (output += chunk) },
    readFile: async () => {
      throw new Error("run reads no file");
    },
    now: () => new Date(),
    connect: async () => ports,
  }).finally(() => {
    exited = true;
  });
  const bridge: Bridge = {
    lock,
    feed: (...groups) => void queue.push(groups),
    end: () => {
      ended = true;
    },
    done,
    exited: () => exited,
    output: () => output,
  };
  live.add(bridge);
  return bridge;
}

/** Ends every bridge still running: its stream, and its lock (which also ends a wait). */
async function stopAll(): Promise<void> {
  const bridges = [...live];
  live.clear();
  for (const bridge of bridges) bridge.end();
  await Promise.allSettled(bridges.map((bridge) => bridge.lock.close()));
  await Promise.allSettled(bridges.map((bridge) => within(bridge.done, "a bridge stops at cleanup", 5_000)));
}

/**
 * The real lock, but blind to its loss until `see()`: `held` reads true and
 * confirm() passes, as for a process whose session the server has ended
 * (a partition, a failover) before its heartbeat or the session's end
 * reached it. Acquisition, and every acquisition after see(), is the real one.
 */
function blind(inner: SuiteLock): SuiteLock & { see(): void } {
  let blinded = true;
  return {
    acquire: (onWait) => inner.acquire(onWait),
    get held() {
      return blinded || inner.held;
    },
    confirm: async () => {
      if (!blinded) await inner.confirm();
    },
    close: () => inner.close(),
    see: () => {
      blinded = false;
    },
  };
}

async function waitFor(condition: () => boolean | Promise<boolean>, what: string, timeoutMs = 10_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!(await condition())) {
    if (Date.now() > deadline) assert.fail(`timed out: ${what}`);
    await delay(10);
  }
}

async function within<T>(promise: Promise<T>, what: string, timeoutMs = 10_000): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`timed out: ${what}`)), timeoutMs);
  });
  try {
    return await Promise.race([promise, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

const historyTokens = async (sql: SqlClient) => (await historyOf(sql)).map((row) => row.token);

const writerEpoch = async (sql: SqlClient) =>
  (await sql.query<{ writer_epoch: bigint }>("SELECT writer_epoch FROM sync.checkpoint WHERE id = 1")).rows[0]!.writer_epoch;

export function writerSuite(make: MakeWriterHarness, label: string): void {
  const withHarness = (name: string, body: (harness: WriterHarness) => Promise<void>) =>
    test(`${label}: ${name}`, { timeout: 60_000 }, async () => {
      const harness = await make();
      try {
        await prepareDatabase(harness.sql);
        await body(harness);
      } finally {
        await stopAll();
        await harness.close();
      }
    });

  withHarness("a second bridge cannot take the writer lock: it applies nothing until the first exits, then resumes after it", async (harness) => {
    const { sql } = harness;
    const first = startBridge(sql, (await harness.lock()).lock);
    first.feed(G1);
    await waitFor(async () => (await historyOf(sql)).length === 1, "the first bridge commits g1");

    // The second bridge's stream, from wherever it resumes, delivers g1
    // again and then g2.
    const second = startBridge(sql, (await harness.lock()).lock);
    second.feed(G1, G2);
    await delay(300);
    assert.deepEqual(await historyTokens(sql), [tokenOf(1)], "the second bridge applied nothing while the first held the lock");
    assert.equal(second.exited(), false, "the second bridge waits; it does not exit");
    assert.match(second.output(), /waiting for the writer lock/);

    first.end();
    assert.equal(await within(first.done, "the first bridge exits"), EXIT.OK);
    // It resumes at g1's checkpoint: g1 is the committed group again (a
    // no-op) and g2 applies once.
    await waitFor(async () => (await historyOf(sql)).length === 2, "the second bridge takes the lock and applies g2");
    second.end();
    assert.equal(await within(second.done, "the second bridge exits"), EXIT.OK);
    assert.deepEqual(await historyTokens(sql), [tokenOf(1), tokenOf(2)]);
    const { rows } = await sql.query<{ events: bigint }>("SELECT events FROM sync.stream_counts WHERE op = 'insert'");
    assert.deepEqual(rows.map((row) => row.events), [2n], "each group counted exactly once");
    assert.equal(await writerEpoch(sql), 2n, "each acquisition claimed an epoch");
  });

  withHarness("a bridge whose lock session is ended (a failover) stops applying, takes the lock again in process and resumes: it never exits", async (harness) => {
    const { sql } = harness;
    const held = await harness.lock();
    const bridge = startBridge(sql, held.lock);
    bridge.feed(G1);
    await waitFor(async () => (await historyOf(sql)).length === 1, "the bridge commits g1");
    assert.equal(await writerEpoch(sql), 1n);

    await held.kill();
    // It notices, stops applying and claims the lock again on a new session.
    await waitFor(() => /took the writer lock again/.test(bridge.output()), "the bridge takes the lock again");
    assert.match(bridge.output(), /stopped applying \(writer-lock-lost\)/);
    assert.equal(bridge.exited(), false, "no exit, so no supervisor restart is spent");
    assert.equal(await writerEpoch(sql), 2n);
    const checkpoint = await checkpointOf(sql);
    assert.equal(checkpoint.state, "STREAMING", "a process that lost the lock marks nothing");
    assert.deepEqual(checkpoint.resume_token, tokenOf(1));

    // It resumes from the stored checkpoint: g1 again is a no-op, g2 applies once.
    bridge.feed(G1, G2);
    await waitFor(async () => (await historyOf(sql)).length === 2, "the bridge applies g2 after the re-take");
    bridge.end();
    assert.equal(await within(bridge.done, "the bridge exits"), EXIT.OK);
    assert.deepEqual(await historyTokens(sql), [tokenOf(1), tokenOf(2)]);
  });

  withHarness("a writer whose lock was taken over before it noticed cannot commit, even while the holder is idle: it waits for the lock instead of exiting", async (harness) => {
    const { sql } = harness;
    const staleLock = await harness.lock();
    const unseeing = blind(staleLock.lock);
    const stale = startBridge(sql, unseeing);
    await waitFor(() => /starting at the archive start/.test(stale.output()), "the stale bridge has resumed");
    // The server ends its session; the process has not heard yet.
    await staleLock.kill();

    // The new holder claims epoch 2 and stays idle: the checkpoint token is
    // the one the stale writer read, so only the epoch tells them apart.
    const holder = startBridge(sql, (await harness.lock()).lock);
    await waitFor(async () => (await writerEpoch(sql)) === 2n, "the holder claims the next epoch");
    const before = await checkpointOf(sql);

    stale.feed(G1);
    await waitFor(() => /stopped applying \(writer-epoch-fenced\)/.test(stale.output()), "the stale writer is fenced");
    assert.deepEqual(await historyTokens(sql), [], "the stale writer committed nothing");
    assert.deepEqual(await checkpointOf(sql), before, "and marked nothing");
    // It waits for the lock the holder has, without exiting.
    unseeing.see();
    await waitFor(() => /waiting for the writer lock/.test(stale.output()), "the stale writer waits for the lock");
    assert.equal(stale.exited(), false);

    holder.feed(G1, G2);
    await waitFor(async () => (await historyOf(sql)).length === 2, "the holder applies g1 and g2");
    holder.end();
    assert.equal(await within(holder.done, "the holder exits"), EXIT.OK);
    // The holder's exit frees the lock: the old process claims epoch 3 and
    // resumes after the holder's last group.
    stale.feed(G2, G3);
    await waitFor(async () => (await historyOf(sql)).length === 3, "the old process resumes after the holder");
    stale.end();
    assert.equal(await within(stale.done, "the old process exits"), EXIT.OK);
    assert.deepEqual(await historyTokens(sql), [tokenOf(1), tokenOf(2), tokenOf(3)]);
    assert.equal(await writerEpoch(sql), 3n);
    assert.equal((await checkpointOf(sql)).state, "STREAMING");
  });
}
