/**
 * Probe 1 (plan §14.2-A.1, for §7.1 groups): every event of one transaction
 * shares (lsid, txnNumber), the events arrive as one contiguous run, and the
 * run has one event per operation.
 *
 * WORKLOAD. Three transactions run concurrently on three sessions, their
 * operations interleaved with non-transaction writes from a second client:
 *   T1  3 updates to one document;
 *   T2  insert → update of one document;
 *   T3  insert → delete of one document, plus an insert into the other
 *       collection (two collections in one transaction);
 *   T4  6 × 3 MiB inserts (≈ 18 MiB), which the server must write as more
 *       than one applyOps oplog entry, with second-client writes between its
 *       operations.
 * T3's and T4's commits each race a burst of BURST second-client writes
 * (Promise.all), so writes are in flight while the commit entries are
 * written. The stream is read with batchSize 3, so getMore boundaries fall
 * inside transactions.
 *
 * NEGATIVE CONTROLS. T4 has ≥ 2 oplog entries (read from local.oplog.rs),
 * a shuffled copy of the captured stream is flagged `interleaved`, and a
 * consumer that cut groups at getMore boundaries is flagged at least once.
 * Recorded with them: how many oplog entries that are not T4's lie between
 * T4's first and last entry (`t4-foreign-in-span`, expected 0), and how many
 * burst writes landed before and after T4's commit (observed).
 *
 * VARIANT. Whether the events of one transaction share one clusterTime,
 * whether that clusterTime is the transaction's last (commit) oplog entry,
 * and whether a transaction event carries a top-level txnOpIndex.
 */
import { randomBytes } from "node:crypto";
import { Binary } from "mongodb";

import { checkGroupContiguity, countRules, eventKey, groupEvents, tsCompare } from "./analyze.mjs";


const MiB = 1024 * 1024;
const BURST = 8;
const TXN_OPTIONS = { readConcern: { level: "snapshot" }, writeConcern: { w: "majority" } };

async function run(ctx) {
  const { db, hash } = ctx;
  await db.createCollection("p1_a");
  await db.createCollection("p1_b");
  const a = db.collection("p1_a");
  const b = db.collection("p1_b");
  await a.insertOne({ _id: "t1-doc", n: 0 });

  const other = await ctx.connect({ appName: "capture-probes-other" });
  const otherB = other.db(ctx.dbName).collection("p1_b");
  let background = 0;
  const backgroundWrite = () => {
    background += 1;
    const id = `bg-${background}`;
    return otherB.insertOne({ _id: id, n: background }).then(() => id);
  };
  const burst = () => Array.from({ length: BURST }, () => backgroundWrite());

  const start = await ctx.marker("p1-start");
  const sessions = [1, 2, 3, 4].map(() => ctx.client.startSession());
  const [s1, s2, s3, s4] = sessions;
  try {
    for (const session of [s1, s2, s3]) session.startTransaction(TXN_OPTIONS);

    // Round 1
    await a.updateOne({ _id: "t1-doc" }, { $inc: { n: 1 } }, { session: s1 });
    await backgroundWrite();
    await b.insertOne({ _id: "t2-doc", n: 0 }, { session: s2 });
    await a.insertOne({ _id: "t3-doc", n: 0 }, { session: s3 });
    await backgroundWrite();
    // Round 2
    await a.updateOne({ _id: "t1-doc" }, { $inc: { n: 1 } }, { session: s1 });
    await b.updateOne({ _id: "t2-doc" }, { $set: { n: 1 } }, { session: s2 });
    await backgroundWrite();
    await b.insertOne({ _id: "t3-other", n: 0 }, { session: s3 });
    // Round 3
    await a.updateOne({ _id: "t1-doc" }, { $inc: { n: 1 } }, { session: s1 });
    await a.deleteOne({ _id: "t3-doc" }, { session: s3 });
    await backgroundWrite();
    // Commits, out of start order, with a write between them.
    await s2.commitTransaction();
    await backgroundWrite();
    await s1.commitTransaction();
    await backgroundWrite();
    // T3's commit races a burst of second-client writes.
    await Promise.all([s3.commitTransaction(), ...burst()]);

    // T4: a transaction over 16 MiB, with other writes between its operations,
    // and a burst racing its multi-entry commit.
    s4.startTransaction(TXN_OPTIONS);
    for (let k = 0; k < 6; k += 1) {
      await b.insertOne({ _id: `t4-${k}`, blob: new Binary(randomBytes(3 * MiB)) }, { session: s4 });
      await backgroundWrite();
    }
    const [, ...t4BurstIds] = await Promise.all([s4.commitTransaction(), ...burst()]);

    const end = await ctx.marker("p1-end");
    const keyOf = (session) =>
      `txn:${hash(session.id.id.buffer)}:${String(session.serverSession.txnNumber)}`;
    const expected = new Map([
      [keyOf(s1), 3],
      [keyOf(s2), 2],
      [keyOf(s3), 3],
      [keyOf(s4), 6],
    ]);
    const t4Entries = await ctx.oplogTxnEntries(s4.id.id, s4.serverSession.txnNumber);
    const t4First = t4Entries.at(0)?.ts;
    const t4Last = t4Entries.at(-1)?.ts;
    const t4Foreign = t4First
      ? await ctx.oplogForeignBetween(s4.id.id, s4.serverSession.txnNumber, t4First, t4Last)
      : -1;
    const burstTimes = t4First ? await ctx.oplogInsertTimes("p1_b", t4BurstIds) : [];
    const burstBefore = burstTimes.filter((ts) => tsCompare(ts, t4First) < 0).length;
    const burstAfter = burstTimes.filter((ts) => tsCompare(ts, t4Last) > 0).length;

    const captured = await ctx.capture({
      start: start.ts,
      until: (meta) => ctx.isMarker(meta, end),
      options: { showExpandedEvents: true },
      batchSize: 3,
    });
    if (captured.error) {
      return {
        status: "FAIL",
        variant: "stream-error",
        control: `error=${captured.error}`,
      };
    }
    const events = captured.events.filter((meta) => meta.coll === "p1_a" || meta.coll === "p1_b");
    const contiguity = checkGroupContiguity(events, { expected });

    // Negative control 1: move T1's first event to the end of the stream.
    const t1Key = keyOf(s1);
    const firstT1 = events.findIndex((meta) => eventKey(meta) === t1Key);
    const shuffled = [...events.slice(0, firstT1), ...events.slice(firstT1 + 1), events[firstT1]];
    const shuffledFlagged = !checkGroupContiguity(shuffled).ok;

    // Negative control 2: a consumer that closed a group at every getMore
    // boundary would split every transaction that spans one.
    const naive = [];
    for (const meta of events) {
      const last = naive.at(-1);
      if (last && eventKey(last.at(-1)) === eventKey(meta) && last.at(-1).batch === meta.batch) {
        last.push(meta);
      } else naive.push([meta]);
    }
    const getMoreCuts = countRules(
      checkGroupContiguity(events, { closedGroups: naive }).findings,
    )["closed-at-getmore"] ?? 0;

    // Variant: one clusterTime per transaction, and is it the commit entry's?
    const txnGroups = groupEvents(events).filter((group) => expected.has(group.key));
    const sharedClusterTime = txnGroups.every((group) => tsCompare(group.minCt, group.maxCt) === 0);
    const t4Group = txnGroups.find((group) => group.key === keyOf(s4));
    const commitEntry = t4Entries.at(-1);
    const atCommitEntry =
      Boolean(t4Group && commitEntry) && tsCompare(t4Group.maxCt, commitEntry.ts) === 0;

    const txnEvents = events.filter((meta) => expected.has(eventKey(meta)));
    const txnOpIndex = txnEvents.filter((meta) => meta.txnOpIndex).length;

    const multiEntry = t4Entries.length >= 2;
    const ok = contiguity.ok && shuffledFlagged && multiEntry && getMoreCuts > 0;
    const findings = Object.entries(countRules(contiguity.findings))
      .map(([rule, count]) => `${rule}=${count}`)
      .join(", ");
    return {
      status: ok ? "PASS" : "FAIL",
      variant: `txn-clustertime=${sharedClusterTime ? "shared" : "per-entry"}, multi-entry-txn-ct=${
        atCommitEntry ? "commit-entry" : "other"
      }, txnOpIndex-field=${txnOpIndex === 0 ? "absent" : `present-${txnOpIndex}`}`,
      control: `t4-oplog-entries=${t4Entries.length}; t4-foreign-in-span=${t4Foreign}; shuffled-copy=${
        shuffledFlagged ? "flagged" : "missed"
      }; getmore-cuts=${getMoreCuts}${findings ? `; findings: ${findings}` : ""}`,
      observed: {
        events: events.length,
        transactions: txnGroups.length,
        groups: groupEvents(events).length,
        backgroundWrites: background,
        backgroundWithLsid: events.filter((meta) => meta.lsid && !expected.has(eventKey(meta))).length,
        batches: captured.batches,
        t4OplogEntries: t4Entries.length,
        t4PartialEntries: t4Entries.filter((entry) => entry.partial).length,
        t4ForeignInSpan: t4Foreign,
        commitBurstSize: BURST,
        t4BurstBeforeCommit: burstBefore,
        t4BurstAfterCommit: burstAfter,
        txnEventsWithTxnOpIndex: txnOpIndex,
        sharedClusterTime,
        maxRssMiB: ctx.maxRssMiB(),
      },
    };
  } finally {
    for (const session of sessions) await session.endSession().catch(() => {});
  }
}

export default { probe: 1, name: "txn-contiguity", run };
