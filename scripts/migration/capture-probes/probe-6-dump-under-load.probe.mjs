/**
 * Probe 6 (plan §14.2-A.6, for the §6.1 stream start and invariant I4): a
 * `mongodump --oplog` taken under write load. The archive's first and last
 * oplog ts must bound every write its collection scan missed, and a restore
 * with `--oplogReplay` must equal a snapshot at the last oplog ts, which
 * §6.1 takes as T0.
 *
 * WORKLOAD. The run database is dropped first: `--oplog` dumps the whole
 * server, so what earlier probes left would be dumped and restored too.
 * Then `p6_load` is seeded with 20 000 documents of 512 random bytes, and 4
 * writer clients each insert 512-byte documents in a loop. Once every writer
 * has done 500 inserts, mongodump runs inside the probe container (the image's
 * database tools); once it has exited and every writer has done 500 more, the
 * writers stop. The archive is read by the #3046 reader (`archive-meta`) for
 * its oplog bounds, oplog entry count and the collection's dumped count.
 *
 * WHAT IS COMPARED. In a second throwaway container:
 *   scanned   the archive restored without `--oplogReplay`: the ids the
 *             dump's collection scan holds;
 *   replayed  the database dropped, then the archive restored with
 *             `--oplogReplay`: each document's SHA-256 of its raw BSON.
 * Against them: every insert into `p6_load` from the source oplog (`{ id,
 * ts }`, also those nested in applyOps), and the SHA-256 of every source
 * document after the writers stopped.
 *
 * PASS. No write the scan missed has ts < first (`checkOplogBounds`); no
 * scanned write has ts > last (`classifyDumpWindow`); the replayed set is
 * exactly the writes with ts <= last, each byte-equal to its source document
 * (`checkReplay`); and the oplog's inserts are exactly the source documents.
 *
 * NEGATIVE CONTROL. Some write the scan missed has first <= ts <= last, so
 * the oplog section really carried a write (else up to 3 dumps, then
 * INCONCLUSIVE); some write has ts > last, so the load outlived the dump;
 * the archive has oplog entries, and its dumped count equals the scanned
 * restore's; and `checkOplogBounds` on the real data, with first moved just
 * past the earliest such missed write, flags it.
 *
 * VARIANT. The two bound counts, the replay result and mongodump's version.
 * No ts, id or document value leaves this file: cells carry counts only.
 */
import { randomBytes } from "node:crypto";
import { Binary } from "mongodb";

import {
  checkOplogBounds,
  checkReplay,
  classifyDumpWindow,
  countRules,
  parseArchiveMeta,
  tightenedBoundFlagged,
} from "./analyze.mjs";

const COLL = "p6_load";
const SEED_DOCS = 20_000;
const SEED_BATCH = 1000;
const PAD_BYTES = 512;
const WRITERS = 4;
/** Inserts every writer does before the dump starts, and again after it exits. */
const WRITES_EACH_SIDE = 500;
const ATTEMPTS = 3;

const pad = () => new Binary(randomBytes(PAD_BYTES));

/**
 * Start the writers. `seq[k]` is writer k's next id number, kept across
 * attempts so every id is new. No sleeps: `reach(targets)` resolves once
 * writer k has done `targets[k]` inserts in this load, checked after every
 * insert, and rejects if a writer failed.
 */
function startLoad(collections, seq) {
  const done = collections.map(() => 0);
  const waiters = new Set();
  let stopping = false;
  let failure = null;
  const check = () => {
    for (const waiter of waiters) {
      if (failure) waiter.reject(failure);
      else if (done.every((count, k) => count >= waiter.targets[k])) waiter.resolve();
      else continue;
      waiters.delete(waiter);
    }
  };
  const loops = collections.map(async (collection, k) => {
    try {
      while (!stopping) {
        await collection.insertOne({ _id: `p6-w${k}-${seq[k]}`, pad: pad() });
        seq[k] += 1;
        done[k] += 1;
        check();
      }
    } catch (error) {
      failure ??= error;
      stopping = true;
      check();
    }
  });
  return {
    reach(targets) {
      return new Promise((resolve, reject) => {
        waiters.add({ targets, resolve, reject });
        check();
      });
    },
    done: () => [...done],
    async stop() {
      stopping = true;
      await Promise.all(loops);
      if (failure) throw failure;
    },
  };
}

const counted = (findings) =>
  Object.entries(countRules(findings))
    .map(([rule, count]) => `${rule}=${count}`)
    .join(", ");

/** One dump under load, restored twice and compared. */
async function attempt(ctx, collections, seq) {
  const { tools } = ctx;
  const load = startLoad(collections, seq);
  let dump;
  let dumpMs = 0;
  try {
    await load.reach(collections.map(() => WRITES_EACH_SIDE));
    const started = Date.now();
    dump = await tools.dump();
    dumpMs = Date.now() - started;
    if (dump.ok) await load.reach(load.done().map((count) => count + WRITES_EACH_SIDE));
  } finally {
    await load.stop();
  }
  if (!dump.ok) return { verdict: "FAIL", failure: `dump: ${dump.reason}, stderr=${dump.stderr ?? "none"}` };

  const metaRun = await tools.archiveMeta(dump.archive);
  if (!metaRun.ok) return { verdict: "FAIL", failure: `archive-meta: ${metaRun.reason}` };
  const meta = parseArchiveMeta(metaRun.text, { db: ctx.dbName, collection: COLL });
  if (!meta.ok) {
    return { verdict: meta.reason === "empty-oplog" ? "INCONCLUSIVE" : "FAIL", failure: `archive-meta: ${meta.reason}` };
  }

  const target = await tools.restoreDb();
  await target.dropDatabase();
  const scanRestore = await tools.restore(dump.archive);
  if (!scanRestore.ok) {
    return { verdict: "FAIL", failure: `scan-restore: ${scanRestore.reason}, stderr=${scanRestore.stderr ?? "none"}` };
  }
  const scanned = new Set((await ctx.contentHashes(target.collection(COLL))).keys());
  await target.dropDatabase();
  const replayRestore = await tools.restore(dump.archive, { oplogReplay: true });
  if (!replayRestore.ok) {
    return {
      verdict: "FAIL",
      failure: `replay-restore: ${replayRestore.reason}, stderr=${replayRestore.stderr ?? "none"}`,
    };
  }
  const restored = await ctx.contentHashes(target.collection(COLL));
  const expected = await ctx.contentHashes(ctx.db.collection(COLL));
  const writes = await ctx.oplogInserts(COLL);

  const bounds = checkOplogBounds(writes, scanned, meta.first, meta.last);
  const window = classifyDumpWindow(writes, scanned, meta.first, meta.last);
  const replay = checkReplay({ writes, restored, expected, last: meta.last });
  const tightened = tightenedBoundFlagged(writes, scanned, window.earliestInWindowMissing, meta.last);
  const writeIds = new Set(writes.map((write) => write.id));
  const writesComplete =
    writeIds.size === writes.length && writes.length === expected.size && [...expected.keys()].every((id) => writeIds.has(id));
  const scanCount = scanned.size === meta.docs;

  const missingBeforeFirst = countRules(bounds.findings)["missing-before-first"] ?? 0;
  const facts = {
    missingBeforeFirst,
    scannedAfterLast: window.counts.scannedAfterLast,
    windowFindings: window.findings.filter((finding) => finding.rule !== "scanned-after-last"),
    replay,
    writesComplete,
    scanCount,
    tightened,
    window: window.counts,
    entries: meta.entries,
    observed: {
      archiveBytes: dump.archive.length,
      dumpMs,
      oplogEntries: meta.entries,
      archiveDocs: meta.docs,
      scannedDocs: scanned.size,
      restoredDocs: restored.size,
      sourceDocs: expected.size,
      writes: writes.length,
      inWindowMissing: window.counts.inWindowMissing,
      inWindowScanned: window.counts.inWindowScanned,
      afterLast: window.counts.afterLast,
    },
  };
  const holds = bounds.ok && window.ok && replay.ok && writesComplete;
  if (!holds || !scanCount) return { verdict: "FAIL", facts };
  if (window.counts.inWindowMissing === 0 || window.counts.afterLast === 0) return { verdict: "RETRY", facts };
  return { verdict: tightened ? "PASS" : "FAIL", facts };
}

function cells(facts, tools) {
  const replay = facts.replay.ok ? "exact" : `mismatch (${counted(facts.replay.findings)})`;
  const extra = [
    facts.windowFindings.length > 0 ? `window: ${counted(facts.windowFindings)}` : null,
    facts.writesComplete ? null : "oplog-inserts=incomplete",
  ].filter(Boolean);
  return {
    variant: `missing-before-first=${facts.missingBeforeFirst}, scanned-after-last=${facts.scannedAfterLast}, replay=${replay}, tools=mongodump ${tools}${
      extra.length > 0 ? `; ${extra.join("; ")}` : ""
    }`,
    control: `in-window-missing=${facts.window.inWindowMissing}; after-last=${facts.window.afterLast}; tightened-bound=${
      facts.tightened ? "flagged" : "missed"
    }; scan-count=${facts.scanCount ? "match" : "mismatch"}; oplog-entries=${facts.entries}`,
  };
}

async function run(ctx) {
  if (ctx.tools === null || ctx.tools === undefined) {
    return {
      status: "SKIPPED",
      variant: "no-database-tools",
      control: "this target has no mongodump or mongorestore; probe 6 runs with --fresh-container",
    };
  }
  const versions = await ctx.tools.versions();
  if (!versions.ok) {
    return {
      status: "FAIL",
      variant: versions.reason,
      control: `the fresh container must provide mongodump and mongorestore${
        versions.stderr ? `; stderr=${versions.stderr}` : ""
      }`,
    };
  }

  const { db } = ctx;
  await db.dropDatabase();
  await db.createCollection(COLL);
  for (let from = 0; from < SEED_DOCS; from += SEED_BATCH) {
    const batch = Array.from({ length: Math.min(SEED_BATCH, SEED_DOCS - from) }, (_, k) => ({
      _id: `p6-s-${from + k}`,
      pad: pad(),
    }));
    await db.collection(COLL).insertMany(batch, { ordered: false });
  }
  const collections = [];
  for (let k = 0; k < WRITERS; k += 1) {
    const writer = await ctx.connect({ appName: "capture-probes-p6-writer" });
    collections.push(writer.db(ctx.dbName).collection(COLL));
  }

  const seq = collections.map(() => 0);
  // A dump whose scan missed no in-window write proves nothing about the
  // oplog section, so it is retried; a FAIL never is.
  let result;
  let attempts = 0;
  do {
    attempts += 1;
    result = await attempt(ctx, collections, seq);
  } while (result.verdict === "RETRY" && attempts < ATTEMPTS);
  const status = result.verdict === "RETRY" ? "INCONCLUSIVE" : result.verdict;
  const observed = {
    seedDocs: SEED_DOCS,
    writers: WRITERS,
    writesEachSide: WRITES_EACH_SIDE,
    dumpAttempts: attempts,
    ...(result.facts?.observed ?? {}),
    maxRssMiB: ctx.maxRssMiB(),
  };
  if (!result.facts) {
    return {
      status,
      variant: `tools=mongodump ${versions.mongodump}`,
      control: result.failure,
      observed,
    };
  }
  return { status, ...cells(result.facts, versions.mongodump), observed };
}

export default { probe: 6, name: "dump-under-load", run };
