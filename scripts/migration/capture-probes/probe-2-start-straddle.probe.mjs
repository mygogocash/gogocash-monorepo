/**
 * Probe 2 (plan §14.2-A.2, for the §6.1 skip rule): how a transaction that
 * straddles `startAtOperationTime` is emitted.
 *
 * WORKLOAD. One transaction of 12 × 3 MiB inserts (≈ 36 MiB), which the
 * server writes as at least three applyOps oplog entries. Its entry
 * timestamps are read from local.oplog.rs, and four streams open at:
 *   first-entry   the first (partialTxn) entry's ts;
 *   middle-entry  a middle (partialTxn) entry's ts;
 *   commit        the last entry's ts;
 *   commit+1      one increment after it.
 * Each stream reads to the same end marker.
 *
 * PASS. No stream emits part of the group, and a stream emits all of it
 * exactly when its start <= the group's max clusterTime (analyze.mjs
 * `classifyStraddle`). That is what makes "skip a group only if its max
 * clusterTime <= T0" sound. A partial group fails the probe, and §6.1 and
 * §7.1 must be redesigned before #3020.
 *
 * NEGATIVE CONTROL. The transaction really has >= 3 oplog entries, so the
 * first and middle starts really fall inside it.
 */
import { randomBytes } from "node:crypto";
import { Binary } from "mongodb";

import { classifyStraddle, countRules, eventKey, groupEvents, tsCompare } from "./analyze.mjs";


const MiB = 1024 * 1024;
const DOCS = 12;

async function run(ctx) {
  const { db, hash } = ctx;
  await db.createCollection("p2_big");
  const big = db.collection("p2_big");
  const session = ctx.client.startSession();
  try {
    session.startTransaction({ readConcern: { level: "snapshot" }, writeConcern: { w: "majority" } });
    for (let k = 0; k < DOCS; k += 1) {
      await big.insertOne({ _id: `p2-${k}`, blob: new Binary(randomBytes(3 * MiB)) }, { session });
    }
    await session.commitTransaction();
    const txnNumber = session.serverSession.txnNumber;
    const key = `txn:${hash(session.id.id.buffer)}:${String(txnNumber)}`;
    const entries = await ctx.oplogTxnEntries(session.id.id, txnNumber);
    const end = await ctx.marker("p2-end");
    if (entries.length < 3) {
      return {
        status: "INCONCLUSIVE",
        variant: "not-multi-entry",
        control: `oplog-entries=${entries.length}`,
        observed: { oplogEntries: entries.length },
      };
    }

    const commit = entries.at(-1).ts;
    const starts = [
      { label: "first-entry", start: entries[0].ts },
      { label: "middle-entry", start: entries[Math.floor((entries.length - 1) / 2)].ts },
      { label: "commit", start: commit },
      { label: "commit+1", start: { t: commit.t, i: commit.i + 1 } },
    ];
    const runs = [];
    let groupMaxCt = null;
    let groupCts = 0;
    for (const { label, start } of starts) {
      const captured = await ctx.capture({
        start,
        until: (meta) => ctx.isMarker(meta, end),
        options: { showExpandedEvents: true },
        batchSize: 4,
      });
      if (captured.error) {
        return { status: "FAIL", variant: "stream-error", control: `${label} error=${captured.error}` };
      }
      const mine = captured.events.filter((meta) => eventKey(meta) === key);
      if (mine.length > 0) {
        const [group] = groupEvents(mine);
        groupMaxCt = groupMaxCt && tsCompare(groupMaxCt, group.maxCt) >= 0 ? groupMaxCt : group.maxCt;
        groupCts = Math.max(groupCts, new Set(mine.map((meta) => `${meta.ct.t}:${meta.ct.i}`)).size);
      }
      runs.push({ label, start, emitted: mine.length });
    }

    // If no stream emitted the group the bound is the commit entry; that
    // case already fails `bound-violated` for the first-entry start.
    const verdict = classifyStraddle(runs, { size: DOCS, maxCt: groupMaxCt ?? commit });
    const groupAtCommit = groupMaxCt !== null && tsCompare(groupMaxCt, commit) === 0;
    const findings = Object.entries(countRules(verdict.findings))
      .map(([rule, count]) => `${rule}=${count}`)
      .join(", ");
    return {
      status: verdict.ok ? "PASS" : "FAIL",
      variant: `${verdict.outcomes.map((o) => `${o.label}=${o.outcome}`).join(", ")}, group-ct=${
        groupAtCommit && groupCts === 1 ? "commit-entry" : groupCts > 1 ? "per-entry" : "other"
      }`,
      control: `oplog-entries=${entries.length}; partial-entries=${
        entries.filter((entry) => entry.partial).length
      }${findings ? `; findings: ${findings}` : ""}`,
      observed: {
        oplogEntries: entries.length,
        groupSize: DOCS,
        distinctGroupClusterTimes: groupCts,
        maxRssMiB: ctx.maxRssMiB(),
      },
    };
  } finally {
    await session.endSession().catch(() => {});
  }
}

export default { probe: 2, name: "start-straddle", run };
