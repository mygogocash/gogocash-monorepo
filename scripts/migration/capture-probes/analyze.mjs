/**
 * Pure analyzers for the change-stream capture-assumption probes (#3045, plan
 * §14.2-A).
 *
 * WHY. Plan §6.1 and §7.1 rest on server behaviour nobody has measured here:
 * that a transaction's events arrive as one contiguous (lsid, txnNumber) run,
 * that a transaction straddling `startAtOperationTime` is emitted whole or not
 * at all, how 8.x batched writes share a clusterTime, and that a split event
 * reassembles. The probes capture a stream; these functions decide what it
 * shows. They are pure so the decisions are unit-tested without a server.
 *
 * WHAT THEY SEE. Event metadata only, built by harness.mjs `eventMeta`:
 * `{ seq, batch, op, coll, ct: {t, i}, lsid, txn, docKey, split, fields }`,
 * where `lsid` and `docKey` are per-run salted hashes and `txn` is the
 * txnNumber as a decimal string. Findings name a rule and a group key (built
 * from those hashes); callers report `countRules(findings)`, never the keys.
 */

/** Compare two `{t, i}` timestamps: seconds first, then the increment. */
export function tsCompare(a, b) {
  if (a.t !== b.t) return a.t < b.t ? -1 : 1;
  if (a.i !== b.i) return a.i < b.i ? -1 : 1;
  return 0;
}

export const tsKey = (ts) => `${ts.t}:${ts.i}`;

const tsMax = (a, b) => (tsCompare(a, b) >= 0 ? a : b);
const tsMin = (a, b) => (tsCompare(a, b) <= 0 ? a : b);

/**
 * The §7.1 group key. Events that carry an lsid (transactions and retryable
 * writes) key by (lsid, txnNumber); events without one (8.x batched writes,
 * plain writes) key by their identical clusterTime.
 */
export function eventKey(event) {
  if (event.lsid) return `txn:${event.lsid}:${event.txn}`;
  return `ct:${tsKey(event.ct)}`;
}

/**
 * Maximal runs of events with the same key, in stream order. A getMore batch
 * boundary never closes a group: only a key change does.
 */
export function groupEvents(events) {
  const groups = [];
  for (const event of events) {
    const key = eventKey(event);
    const last = groups.at(-1);
    if (last && last.key === key) {
      last.events.push(event);
      last.minCt = tsMin(last.minCt, event.ct);
      last.maxCt = tsMax(last.maxCt, event.ct);
      continue;
    }
    groups.push({
      key,
      kind: event.lsid ? "txn" : "clusterTime",
      events: [event],
      minCt: event.ct,
      maxCt: event.ct,
    });
  }
  return groups;
}

/**
 * Contiguity of every group, plus two optional checks:
 * - `expected`: Map(key → op count). A group whose run size differs is
 *   `count-mismatch`; an expected key never seen is `missing-group`.
 * - `closedGroups`: how a consumer cut the stream into groups (arrays of the
 *   same event objects). Two adjacent closed groups with one key mean the
 *   consumer cut a group: `closed-at-getmore` when the cut sits on a batch
 *   boundary, `split-group` otherwise.
 */
export function checkGroupContiguity(events, { expected, closedGroups } = {}) {
  const findings = [];
  const groups = groupEvents(events);
  const seen = new Map();
  for (const group of groups) {
    if (seen.has(group.key)) {
      // Report each interleaved key once, however many runs it was cut into.
      if (seen.get(group.key) === 1) {
        findings.push({ rule: "interleaved", key: group.key });
      }
      seen.set(group.key, seen.get(group.key) + 1);
    } else {
      seen.set(group.key, 1);
    }
  }

  if (expected) {
    for (const [key, count] of expected) {
      const runs = groups.filter((group) => group.key === key);
      if (runs.length === 0) {
        findings.push({ rule: "missing-group", key });
        continue;
      }
      const observed = runs.reduce((sum, run) => sum + run.events.length, 0);
      if (observed !== count) findings.push({ rule: "count-mismatch", key });
    }
  }

  if (closedGroups) {
    for (let index = 1; index < closedGroups.length; index += 1) {
      const before = closedGroups[index - 1];
      const after = closedGroups[index];
      if (before.length === 0 || after.length === 0) continue;
      const tail = before.at(-1);
      const head = after[0];
      const key = eventKey(tail);
      if (key !== eventKey(head)) continue;
      findings.push({
        rule: tail.batch !== head.batch ? "closed-at-getmore" : "split-group",
        key,
      });
    }
  }

  return { ok: findings.length === 0, findings };
}

/**
 * Reassemble one `$changeStreamSplitLargeEvent` event from its fragments, in
 * the order they arrived. Every fragment must carry `splitEvent`, agree on
 * `of`, arrive as fragment 1..of in order, and deliver disjoint top-level
 * fields. The reassembled event's `_id` is the last fragment's resume token.
 * Returns `event: null` on any finding, so a caller cannot use a partial one.
 */
export function reassembleSplit(fragments) {
  const findings = [];
  if (fragments.length === 0) {
    return { ok: false, findings: [{ rule: "no-fragments" }], event: null };
  }
  if (fragments.some((fragment) => !fragment.splitEvent)) {
    findings.push({ rule: "not-a-fragment" });
    return { ok: false, findings, event: null };
  }

  const of = fragments[0].splitEvent.of;
  if (fragments.some((fragment) => fragment.splitEvent.of !== of)) {
    findings.push({ rule: "of-mismatch" });
  }
  const numbers = fragments.map((fragment) => fragment.splitEvent.fragment);
  const inOrder = numbers.every((n, index) => index === 0 || n > numbers[index - 1]);
  if (!inOrder) findings.push({ rule: "out-of-order" });
  const distinct = new Set(numbers);
  const complete =
    fragments.length === of &&
    distinct.size === of &&
    numbers.every((n) => Number.isInteger(n) && n >= 1 && n <= of);
  if (!complete) findings.push({ rule: "missing-fragment" });

  const event = {};
  for (const fragment of fragments) {
    for (const [field, value] of Object.entries(fragment)) {
      if (field === "_id" || field === "splitEvent") continue;
      if (Object.hasOwn(event, field)) {
        findings.push({ rule: "duplicate-field", field });
        continue;
      }
      event[field] = value;
    }
  }
  if (findings.length > 0) return { ok: false, findings, event: null };
  event._id = fragments.at(-1)._id;
  return { ok: true, findings, event };
}

/**
 * The §6.1 / I4 bound for a dump taken under write load: every write missing
 * from the scanned data must have ts >= the archive's first oplog ts, because
 * only those are replayed (by the oplog section, or by the stream that starts
 * at the first oplog ts). A missing write before `first` is lost.
 */
export function checkOplogBounds(writes, scannedIds, first, last) {
  if (tsCompare(first, last) > 0) {
    return { ok: false, findings: [{ rule: "inverted-bounds" }] };
  }
  const findings = [];
  for (const write of writes) {
    if (scannedIds.has(write.id)) continue;
    if (tsCompare(write.ts, first) < 0) {
      findings.push({ rule: "missing-before-first", id: write.id });
    }
  }
  return { ok: findings.length === 0, findings };
}

/**
 * Probe 2: streams opened at several start points against one transaction of
 * `group.size` events whose max clusterTime is `group.maxCt`. Each stream must
 * emit all of the group or none (`partial-group`), and all exactly when
 * start <= maxCt (`bound-violated`), which is what makes the §6.1 rule "skip a
 * group only if its max clusterTime <= T0" sound.
 */
export function classifyStraddle(runs, group) {
  const findings = [];
  const outcomes = runs.map((run) => {
    const outcome =
      run.emitted === 0 ? "none" : run.emitted === group.size ? "all" : "partial";
    const expected = tsCompare(run.start, group.maxCt) <= 0 ? "all" : "none";
    if (outcome === "partial") findings.push({ rule: "partial-group", label: run.label });
    else if (outcome !== expected) findings.push({ rule: "bound-violated", label: run.label });
    return { label: run.label, outcome, expected };
  });
  return { ok: findings.length === 0, findings, outcomes };
}

/** Probe 3: how many events share a clusterTime, and which metadata is set. */
export function clusterTimeStats(events) {
  const perTs = new Map();
  for (const event of events) {
    const key = tsKey(event.ct);
    perTs.set(key, (perTs.get(key) ?? 0) + 1);
  }
  return {
    events: events.length,
    distinctClusterTimes: perTs.size,
    maxEventsPerClusterTime: Math.max(0, ...perTs.values()),
    withLsid: events.filter((event) => Boolean(event.lsid)).length,
    withTxnNumber: events.filter((event) => event.txn !== null && event.txn !== undefined)
      .length,
    withTxnOpIndex: events.filter((event) => event.txnOpIndex === true).length,
  };
}

/**
 * clusterTimes shared by events of more than one owner (by default the
 * namespace). Identical-clusterTime grouping would merge those owners' writes
 * into one group, so any hit fails the §7.1 non-lsid rule.
 */
export function sharedClusterTimes(events, ownerOf = (event) => event.coll) {
  const owners = new Map();
  for (const event of events) {
    const key = tsKey(event.ct);
    if (!owners.has(key)) owners.set(key, new Set());
    owners.get(key).add(ownerOf(event));
  }
  return [...owners]
    .filter(([, set]) => set.size > 1)
    .map(([ct, set]) => ({ ct, owners: [...set].sort() }));
}

/**
 * Whether two owners' events alternate in the stream (a then b then a, or the
 * reverse): the evidence that two concurrent writers really overlapped, so a
 * "never shared a clusterTime" result is not trivially true.
 */
export function rangesInterleave(events, a, b, ownerOf = (event) => event.coll) {
  const sequence = events
    .map(ownerOf)
    .filter((owner) => owner === a || owner === b)
    .filter((owner, index, all) => index === 0 || owner !== all[index - 1]);
  return sequence.length >= 3;
}

/** Findings as `{rule: count}`: the only form a result may carry. */
export function countRules(findings) {
  const counts = {};
  for (const finding of findings) counts[finding.rule] = (counts[finding.rule] ?? 0) + 1;
  return counts;
}

/**
 * Probe 4: a payload label from one SHA-256 comparison and nothing else, so a
 * fragment count or a reassembly finding cannot turn it into "mismatch".
 */
export function shaLabel(actual, expected) {
  if (actual === null || actual === undefined) return "absent";
  return actual === expected ? "match" : "mismatch";
}

/**
 * The top-level fields a change event (or split fragment) may carry. Names
 * outside this list reduce to `other`, so a cell never carries an unexpected
 * name verbatim.
 */
const EVENT_FIELDS = new Set([
  "_id",
  "clusterTime",
  "collectionUUID",
  "documentKey",
  "fullDocument",
  "fullDocumentBeforeChange",
  "lsid",
  "ns",
  "operationDescription",
  "operationType",
  "splitEvent",
  "to",
  "txnNumber",
  "updateDescription",
  "wallTime",
]);

/** Field names as a sorted `+`-joined enum: `_id+splitEvent+updateDescription`. */
export function fieldEnum(names) {
  const known = [...new Set(names.map((name) => (EVENT_FIELDS.has(name) ? name : "other")))];
  return known.length === 0 ? "none" : known.sort().join("+");
}

/**
 * Probe 3: per-entry oplog metadata (multiOpType, lsid presence) as a label.
 * A missing value or `false` reads `absent`, `true` reads `present`, a small
 * integer reads as itself; distinct labels join with `+`, `absent` last.
 */
export function valueSetLabel(values) {
  const labels = new Set();
  for (const value of values) {
    if (value === null || value === undefined || value === false) labels.add("absent");
    else if (value === true) labels.add("present");
    else if (Number.isInteger(value) && value >= 0 && value < 100) labels.add(String(value));
    else throw new TypeError("value-set: expected a small integer, a flag or nothing");
  }
  if (labels.size === 0) return "none";
  const rank = (label) => (label === "absent" ? 2 : label === "present" ? 1 : 0);
  return [...labels].sort((a, b) => rank(a) - rank(b) || (a < b ? -1 : a > b ? 1 : 0)).join("+");
}

/**
 * Probe 6: where each write into the dumped collection falls against the
 * archive's oplog bounds [first, last] (§6.1: the stream starts at first, and
 * T0 is last). `writes` are `{ id, ts }` inserts read from the source oplog;
 * `scannedIds` are the ids the dump's collection scan holds. Counts, plus:
 * - `scanned-after-last`: the scan holds a write after T0, so the snapshot
 *   is not a point at T0;
 * - `scanned-not-written`: the scan holds an id no write produced, so the
 *   write list is incomplete and no other count can be trusted;
 * - `inverted-bounds`.
 * A missing write before first is counted only; `checkOplogBounds` is the
 * check that fails on it. `earliestInWindowMissing` anchors the control in
 * `tightenedBoundFlagged`, and never leaves the probe.
 */
export function classifyDumpWindow(writes, scannedIds, first, last) {
  const counts = {
    writes: writes.length,
    scanned: 0,
    missingBeforeFirst: 0,
    inWindowMissing: 0,
    inWindowScanned: 0,
    afterLast: 0,
    scannedAfterLast: 0,
  };
  if (tsCompare(first, last) > 0) {
    return { ok: false, findings: [{ rule: "inverted-bounds" }], counts, earliestInWindowMissing: null };
  }
  const findings = [];
  const written = new Set();
  let earliestInWindowMissing = null;
  for (const write of writes) {
    written.add(write.id);
    const scanned = scannedIds.has(write.id);
    if (scanned) counts.scanned += 1;
    if (tsCompare(write.ts, last) > 0) {
      counts.afterLast += 1;
      if (scanned) {
        counts.scannedAfterLast += 1;
        findings.push({ rule: "scanned-after-last", id: write.id });
      }
    } else if (tsCompare(write.ts, first) >= 0) {
      if (scanned) {
        counts.inWindowScanned += 1;
      } else {
        counts.inWindowMissing += 1;
        earliestInWindowMissing = earliestInWindowMissing
          ? tsMin(earliestInWindowMissing, write.ts)
          : write.ts;
      }
    } else if (!scanned) {
      counts.missingBeforeFirst += 1;
    }
  }
  for (const id of scannedIds) {
    if (!written.has(id)) findings.push({ rule: "scanned-not-written", id });
  }
  return { ok: findings.length === 0, findings, counts, earliestInWindowMissing };
}

/**
 * Probe 6 control: rerun `checkOplogBounds` on the real data with first moved
 * one increment past the earliest in-window write the scan missed. It must
 * flag `missing-before-first`; otherwise the bound check could not have
 * caught an archive whose first ts came too late. No anchor: false.
 */
export function tightenedBoundFlagged(writes, scannedIds, earliest, last) {
  if (!earliest) return false;
  const first = { t: earliest.t, i: earliest.i + 1 };
  const { findings } = checkOplogBounds(writes, scannedIds, first, tsMax(first, last));
  return findings.some((finding) => finding.rule === "missing-before-first");
}

/**
 * Probe 6: the restore with `--oplogReplay` must equal exactly the writes
 * with ts <= last (T0), each byte-equal to its source document. `restored`
 * and `expected` map an id to a content hash (SHA-256 of the raw BSON).
 * - `lost-at-or-before-last`: a write at or before T0 is not restored;
 * - `present-after-last`: a write after T0 is restored;
 * - `content-mismatch`: a restored write's hash differs from its source
 *   document's, or the source has no document to compare against;
 * - `unexpected-doc`: a restored id no write produced.
 */
export function checkReplay({ writes, restored, expected, last }) {
  const findings = [];
  const written = new Set();
  let atOrBeforeLast = 0;
  for (const write of writes) {
    written.add(write.id);
    const present = restored.has(write.id);
    if (tsCompare(write.ts, last) <= 0) {
      atOrBeforeLast += 1;
      if (!present) findings.push({ rule: "lost-at-or-before-last", id: write.id });
      else if (!expected.has(write.id) || restored.get(write.id) !== expected.get(write.id)) {
        findings.push({ rule: "content-mismatch", id: write.id });
      }
    } else if (present) {
      findings.push({ rule: "present-after-last", id: write.id });
    }
  }
  for (const id of restored.keys()) {
    if (!written.has(id)) findings.push({ rule: "unexpected-doc", id });
  }
  return { ok: findings.length === 0, findings, counts: { atOrBeforeLast, restored: restored.size } };
}

const ARCHIVE_META_SCHEMA = "archive-meta/v1";
const isOplogTs = (ts) =>
  Boolean(ts) && Number.isInteger(ts.t) && Number.isInteger(ts.i) && ts.t >= 0 && ts.i >= 0;

/**
 * Probe 6: read one line of `archive-meta/v1` (packages/data-model
 * bin/archive-meta.ts, #3046) for the oplog bounds, the oplog entry count and
 * the dumped count of one namespace. A refusal is a reason enum, never a
 * value: `not-json`, `wrong-schema`, `empty-oplog` (first_ts null: no write
 * landed in the dump window), `bad-ts`, `bad-oplog` (bounds but no entry
 * count), `inverted-bounds`,
 * `missing-namespace`, `namespace-not-terminated` (no EOF block).
 */
export function parseArchiveMeta(text, { db, collection }) {
  const refuse = (reason) => ({
    ok: false,
    reason,
    first: null,
    last: null,
    entries: null,
    docs: null,
    toolVersion: null,
  });
  let meta;
  try {
    meta = JSON.parse(text);
  } catch {
    return refuse("not-json");
  }
  if (!meta || typeof meta !== "object" || meta.schema !== ARCHIVE_META_SCHEMA) {
    return refuse("wrong-schema");
  }
  const oplog = meta.oplog ?? {};
  if (oplog.first_ts === null) return refuse("empty-oplog");
  if (!isOplogTs(oplog.first_ts) || !isOplogTs(oplog.last_ts)) return refuse("bad-ts");
  if (!Number.isInteger(oplog.entries) || oplog.entries < 1) return refuse("bad-oplog");
  const first = { t: oplog.first_ts.t, i: oplog.first_ts.i };
  const last = { t: oplog.last_ts.t, i: oplog.last_ts.i };
  if (tsCompare(first, last) > 0) return refuse("inverted-bounds");
  const namespaces = Array.isArray(meta.namespaces) ? meta.namespaces : [];
  const ns = namespaces.find((entry) => entry?.db === db && entry?.collection === collection);
  if (!ns || !Number.isInteger(ns.docs) || ns.docs < 0) return refuse("missing-namespace");
  if (ns.eof !== true) return refuse("namespace-not-terminated");
  return {
    ok: true,
    reason: null,
    first,
    last,
    entries: oplog.entries,
    docs: ns.docs,
    toolVersion: typeof meta.tool_version === "string" ? meta.tool_version : null,
  };
}
