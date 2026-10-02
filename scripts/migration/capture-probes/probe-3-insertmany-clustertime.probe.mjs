/**
 * Probe 3 (plan §14.2-A.3, for the §7.1 non-lsid rule): do the events of one
 * `insertMany` share a clusterTime on 8.x, which session metadata do they
 * carry, and can identical-clusterTime grouping ever merge two writers.
 *
 * WORKLOAD.
 *   forms       Outside any transaction, insertMany of 500 small documents,
 *               unordered and ordered, each from a client with retryable
 *               writes on and from one with them off.
 *   padded      insertMany of 500 documents padded to 16 KiB, which the server
 *               writes as many applyOps entries, not one.
 *   concurrent  Two clients (retryable writes on, as the API runs) insert 500
 *               padded documents each into two collections at once, for up to
 *               5 rounds until their entries interleave in the stream.
 * The oplog shape of every write (applyOps entries, op counts, lsid,
 * txnNumber, multiOpType) is read from local.oplog.rs for comparison.
 *
 * PASS. Every write delivers all its events, every clusterTime group of the
 * padded write is exactly one applyOps entry, and no clusterTime is shared by
 * the two concurrent writers.
 *
 * NEGATIVE CONTROL. The concurrent writers really interleaved in the stream
 * (otherwise "never shared" is trivially true and the probe is INCONCLUSIVE),
 * and a copy of the stream with one clusterTime forced onto both writers is
 * flagged by `sharedClusterTimes`.
 *
 * VARIANT. Events per clusterTime per form; whether the events carry an lsid;
 * per class of form (retry: retryable writes on, plain: off) whether the
 * applyOps entries carry an lsid and a txnNumber, and their multiOpType;
 * whether a top-level txnOpIndex exists.
 */
import {
  clusterTimeStats,
  groupEvents,
  rangesInterleave,
  sharedClusterTimes,
  valueSetLabel,
} from "./analyze.mjs";


const DOCS = 500;
const ROUNDS = 5;
const PAD = "x".repeat(16 * 1024);
const FORMS = [
  { label: "unordered-retry", ordered: false, retry: true },
  { label: "ordered-retry", ordered: true, retry: true },
  { label: "unordered-plain", ordered: false, retry: false },
  { label: "ordered-plain", ordered: true, retry: false },
];

const docs = (prefix, padded) =>
  Array.from({ length: DOCS }, (_, k) =>
    padded ? { _id: `${prefix}-${k}`, k, pad: PAD } : { _id: `${prefix}-${k}`, k },
  );
const collName = (label) => `p3_${label.replaceAll("-", "_")}`;

async function run(ctx) {
  const { db } = ctx;
  const plain = await ctx.connect({ retryWrites: false, appName: "capture-probes-plain" });
  const peer = await ctx.connect({ appName: "capture-probes-peer" });
  for (const form of FORMS) await db.createCollection(collName(form.label));
  await db.createCollection("p3_padded");
  for (let round = 1; round <= ROUNDS; round += 1) {
    await db.createCollection(`p3_conc_a_${round}`);
    await db.createCollection(`p3_conc_b_${round}`);
  }

  const start = await ctx.marker("p3-start");
  for (const form of FORMS) {
    const client = form.retry ? ctx.client : plain;
    await client
      .db(ctx.dbName)
      .collection(collName(form.label))
      .insertMany(docs(form.label, false), { ordered: form.ordered });
  }
  await db.collection("p3_padded").insertMany(docs("padded", true), { ordered: false });
  const concurrentStart = await ctx.marker("p3-concurrent");
  for (let round = 1; round <= ROUNDS; round += 1) {
    await Promise.all([
      db.collection(`p3_conc_a_${round}`).insertMany(docs("a", true), { ordered: false }),
      peer.db(ctx.dbName).collection(`p3_conc_b_${round}`).insertMany(docs("b", true), { ordered: false }),
    ]);
  }
  const end = await ctx.marker("p3-end");

  const captured = await ctx.capture({
    start: start.ts,
    until: (meta) => ctx.isMarker(meta, end),
    batchSize: 1000,
  });
  if (captured.error) {
    return { status: "FAIL", variant: "stream-error", control: `error=${captured.error}` };
  }
  const of = (coll) => captured.events.filter((meta) => meta.coll === coll);

  const perForm = [];
  for (const form of FORMS) {
    const oplog = await ctx.oplogWritesFor(collName(form.label), start.ts);
    perForm.push({ ...form, stats: clusterTimeStats(of(collName(form.label))), oplog });
  }
  const formsComplete = perForm.every((form) => form.stats.events === DOCS);

  const padded = of("p3_padded");
  const paddedOplog = await ctx.oplogWritesFor("p3_padded", start.ts);
  const paddedGroups = groupEvents(padded);
  // One clusterTime group per applyOps entry, of the same size, in order.
  const groupsAreEntries =
    padded.length === DOCS &&
    paddedGroups.length === paddedOplog.applyOps.length &&
    paddedGroups.every((group, index) => group.events.length === paddedOplog.applyOps[index].ops);

  let interleavedRound = 0;
  let shared = 0;
  let concurrentEvents = 0;
  let mergedFlagged = false;
  let concurrentEntries = 0;
  for (let round = 1; round <= ROUNDS; round += 1) {
    const a = `p3_conc_a_${round}`;
    const b = `p3_conc_b_${round}`;
    const events = captured.events.filter((meta) => meta.coll === a || meta.coll === b);
    concurrentEvents += events.length;
    shared += sharedClusterTimes(events).length;
    concurrentEntries +=
      (await ctx.oplogWritesFor(a, concurrentStart.ts)).applyOps.length +
      (await ctx.oplogWritesFor(b, concurrentStart.ts)).applyOps.length;
    if (!interleavedRound && rangesInterleave(events, a, b)) interleavedRound = round;
    if (round === 1) {
      const firstA = events.find((meta) => meta.coll === a);
      const firstB = events.findIndex((meta) => meta.coll === b);
      const merged = events.map((meta, index) => (index === firstB ? { ...meta, ct: firstA.ct } : meta));
      mergedFlagged = sharedClusterTimes(merged).length > 0;
    }
  }
  const concurrentComplete = concurrentEvents === DOCS * 2 * ROUNDS;

  const eventLsid = perForm.reduce((sum, form) => sum + form.stats.withLsid, 0) +
    clusterTimeStats(padded).withLsid;
  // Per class of form, the set of values the applyOps entries carry.
  const entriesOf = (retry) =>
    perForm.filter((form) => form.retry === retry).flatMap((form) => form.oplog.applyOps);
  const perClass = (field) =>
    `retry=${valueSetLabel(entriesOf(true).map((entry) => entry[field]))}, plain=${valueSetLabel(
      entriesOf(false).map((entry) => entry[field]),
    )}`;
  const txnOpIndex = perForm.some((form) => form.stats.withTxnOpIndex > 0) ? "present" : "absent";

  const failed = !formsComplete || !groupsAreEntries || !concurrentComplete || shared > 0 || !mergedFlagged;
  const status = failed ? "FAIL" : interleavedRound === 0 ? "INCONCLUSIVE" : "PASS";
  return {
    status,
    variant: `${perForm.map((form) => `${form.label}=${form.stats.distinctClusterTimes}ct`).join(", ")}, padded-16KiB=${
      paddedGroups.length
    }ct; lsid-in-events=${eventLsid === 0 ? "absent" : `present-${eventLsid}`}; lsid-in-oplog: ${perClass(
      "lsid",
    )}; txnNumber-in-oplog: ${perClass("txnNumber")}; multiOpType: ${perClass(
      "multiOpType",
    )}; txnOpIndex-field=${txnOpIndex}`,
    control: `concurrent-interleaved=${
      interleavedRound ? `round-${interleavedRound}` : "never"
    }; shared-ct-across-writers=${shared}; merged-copy=${mergedFlagged ? "flagged" : "missed"}; ct-group-per-applyOps=${
      groupsAreEntries ? "yes" : "no"
    }`,
    observed: {
      docsPerWrite: DOCS,
      rounds: ROUNDS,
      interleavedRound,
      sharedAcrossWriters: shared,
      concurrentEvents,
      concurrentApplyOpsEntries: concurrentEntries,
      paddedClusterTimes: paddedGroups.length,
      paddedApplyOpsEntries: paddedOplog.applyOps.length,
      paddedPlainInsertEntries: paddedOplog.plain,
      eventsWithLsid: eventLsid,
      maxRssMiB: ctx.maxRssMiB(),
      ...Object.fromEntries(
        perForm.flatMap((form) => {
          const key = form.label.replace(/-(\w)/g, (_, c) => c.toUpperCase());
          return [
            [`${key}ClusterTimes`, form.stats.distinctClusterTimes],
            [`${key}MaxPerCt`, form.stats.maxEventsPerClusterTime],
            [`${key}ApplyOpsEntries`, form.oplog.applyOps.length],
            [`${key}OplogLsid`, form.oplog.applyOps.filter((entry) => entry.lsid).length],
            [`${key}OplogTxnNumber`, form.oplog.applyOps.filter((entry) => entry.txnNumber).length],
            [`${key}MultiOpType`, form.oplog.applyOps.filter((entry) => entry.multiOpType !== null).length],
          ];
        }),
      ),
    },
  };
}

export default { probe: 3, name: "insertmany-clustertime", run };
