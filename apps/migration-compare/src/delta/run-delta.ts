// The in-window delta verify (#3011, #3017; zero-loss plan §8 step 2 and
// §9.4 T+15-45). The full verify ran at T-60 on a copy of Postgres restored
// to the T-60 barrier. In the window, once the writes are fenced and the
// in-window barrier is applied (lag 0, apps/sync-bridge/src/flip/barrier.ts),
// this checks every document that changed after the T-60 barrier, and only
// those, between the fenced, read-only Mongo and raw.docs, under relation v1.
//
// Inputs: `since`, the T-60 barrier's clusterTime, and `until`, the
// in-window barrier's (ops-run's sync-barrier step prints each as
// operation_time). The changed keys are the union of two lists, so neither
// side can hide a loss:
//   - the live side: every document change to `database` after `since`, from
//     the LiveSource. A write the bridge missed is listed only here, and a
//     delete leaves no row to list at all;
//   - the target side: every raw.docs key whose cluster_time is after `since`
//     (./target.ts). A row the bridge wrote with no matching change is
//     listed only here. A row of another database is an extra at once: the
//     bridge mirrors one database and never writes one, so it is not read
//     from the live side.
// Each changed key of a compared namespace is read from both sides in
// batches (never one query per document) and judged as the nightly compare
// judges a T0 document: absent on both is equal (a delete both applied);
// a row with no live document is extra-in-target; a live document with no row
// is missing-in-target; otherwise the live document, disposed as the bridge
// disposes it (`dispose`, identity by default), is compared with the row
// under equivalentV1, and a v1-equal row whose bytes differ counts in
// raw_bytes_differ (plan invariant I2 asks for byte-exact). A key no change
// touched is never read from either side. Excluded (exclude-ephemeral)
// namespaces are counted, never read, as in the nightly compare; typed rows
// are not checked (typed: not-checked).
//
// The verdict is PASS only when there is no diff and no raw-bytes-differ
// row, and the comparison was exact. Each way it can fail is a reason:
//   - diff: any diff, listed or past the cap;
//   - raw-bytes-differ: a v1-equal row that is not byte-exact;
//   - barrier-not-applied: the bridge's newest group is before `until`, so
//     lag is not 0;
//   - changed-after-barrier: a compared namespace changed after `until`,
//     read at the start and again at the end, so the live state is not the
//     state the barrier proves applied (the fence did not hold);
//   - target-moved: raw.docs holds a row after `until`, at the start or the
//     end, or the rows after `since` at the end are not the keys listed;
//   - namespace-unresolved: a drop, rename or other namespace-level change
//     (or a database-level one) in the compared database, whose keys its
//     changes cannot list.
//
// LiveSource contract (the adapter over the fenced Mongo is not built yet;
// tests use a synthetic stand-in): changesAfter yields every change committed
// after `since` through the newest one when read, each at its commit's
// clusterTime, with document keys as the change stream's documentKey bytes
// (the {_id} document raw.docs.id holds); it rejects when it can no longer
// prove it holds every change after `since` (the oplog rolled past it).
// documents reads the live documents by key. Its errors must be value-free.
// Postgres is read on one read-only session.
//
// Not covered yet, and failing closed: a namespace whose every field group
// Postgres already owns (a Route A flip before this one) has a frozen
// raw.docs (plan §7.2, apps/sync-bridge/src/apply/ownership.ts), so a
// reverse-mirror write to it in the window reads as a diff and the verdict is
// FAIL, never a false PASS. Skipping frozen namespaces needs the bridge's
// split specs to tell which are frozen.
//
// Output holds namespaces, value-free paths (declared names only in a
// contracted namespace, top-level names only in a raw-only one), kinds,
// counts and per-run HMAC ids. Keys, key hex and values stay in memory.

import {
  compareTs,
  type OplogTs,
} from "../../../../packages/data-model/src/archive/index.ts";
import {
  equivalentV1,
  RELATION_V1,
} from "../../../../packages/data-model/src/index.ts";
import { documentIds } from "../../../../packages/data-model/src/roundtrip/hmac-id.ts";
import {
  reportPath,
  type DeclaredNames,
} from "../../../../packages/data-model/src/roundtrip/report-path.ts";
import { isUserDatabase } from "../compare/database.ts";
import { documentKeyOf, keyHex } from "../compare/key.ts";
import { namespaceModels, type NamespaceModel } from "../compare/models.ts";
import { COMPARE_DIFF_CAP, type CompareDiffKind } from "../compare/run-compare.ts";
import type { TargetReader } from "../compare/target.ts";
import type { ChangedRowsReader } from "./target.ts";

const DEFAULT_BATCH_SIZE = 500;
const MAX_UINT32 = 0xffff_ffff;

/** One change the live source reports, at its commit's clusterTime. */
export type LiveChange =
  /** An insert, update, replace or delete of one document. */
  | {
      readonly kind: "document";
      readonly clusterTime: OplogTs;
      readonly ns: string;
      /** The documentKey: the {_id} document raw.docs.id holds. */
      readonly key: Uint8Array;
    }
  /** drop, rename and the like: the namespace's keys cannot be listed. */
  | {
      readonly kind: "namespace";
      readonly clusterTime: OplogTs;
      readonly ns: string;
    }
  /** dropDatabase and the like: no key of the database can be listed. */
  | {
      readonly kind: "database";
      readonly clusterTime: OplogTs;
      readonly database: string;
    };

/** The fenced, read-only Mongo (see the contract above). */
export interface LiveSource {
  /** Every change to `database` after `since`, through the newest when read. */
  changesAfter(database: string, since: OplogTs): AsyncIterable<LiveChange>;
  /** The live documents of `keys` in `ns`, by keyHex; absent keys are left out. */
  documents(
    ns: string,
    keys: readonly Uint8Array[],
  ): Promise<ReadonlyMap<string, Uint8Array>>;
}

export interface DeltaSources {
  readonly live: LiveSource;
  /** raw.docs by key and rows after a cluster time (../compare/target.ts). */
  readonly target: Pick<TargetReader, "rawDocs" | "rowsAfter">;
  /** raw.docs keys after a cluster time and the newest group (./target.ts). */
  readonly changed: ChangedRowsReader;
}

export interface DeltaOptions {
  /** The T-60 barrier's clusterTime: the full verify covers up to it. */
  readonly since: OplogTs;
  /** The in-window barrier's clusterTime, applied (lag 0). */
  readonly until: OplogTs;
  /** The one user database the bridge mirrors; the only one compared. */
  readonly database: string;
  /** Directory of code contracts; default packages/db/contracts/code. */
  readonly contractsDir?: string | URL;
  /** The disposition the bridge applies; default identity. */
  readonly dispose?: (ns: string, raw: Uint8Array) => Uint8Array;
  /** Keys per read of either side; default 500. */
  readonly batchSize?: number;
  /** Diffs kept in the list; default COMPARE_DIFF_CAP. */
  readonly diffCap?: number;
}

export type DeltaDiffKind = Exclude<
  CompareDiffKind,
  "unresolved" | "transform-error"
>;

export interface DeltaDiff {
  readonly ns: string;
  /** `hmac:<64 hex>` of the document's _id; null for a malformed key. */
  readonly id: string | null;
  /** A value-free relation v1 path; '' for a whole-document diff. */
  readonly path: string;
  readonly kind: DeltaDiffKind;
}

export type DeltaFailReason =
  | "barrier-not-applied"
  | "changed-after-barrier"
  | "diff"
  | "namespace-unresolved"
  | "raw-bytes-differ"
  | "target-moved";

export interface DeltaReport {
  readonly relation: typeof RELATION_V1;
  /** The compared database. */
  readonly database: string;
  readonly since: OplogTs;
  readonly until: OplogTs;
  readonly verdict: "PASS" | "FAIL";
  /** Empty exactly when the verdict is PASS. */
  readonly reasons: readonly DeltaFailReason[];
  readonly disposition: "none" | "applied";
  readonly typed: "not-checked";
  /** The bridge's newest group's clusterTime; null with no group. */
  readonly checkpoint_at: OplogTs | null;
  /** Changes the live source listed after `since`, every database. */
  readonly live_changes: number;
  /** Of those, changes to another database: ignored. */
  readonly other_database_changes: number;
  /** Changes to a compared namespace after `until` (the larger of two reads). */
  readonly changed_after_barrier: number;
  /** Namespaces, plus the database, whose keys the changes cannot list. */
  readonly unresolved_namespaces: number;
  /** raw.docs keys listed after `since`, every namespace. */
  readonly target_keys_listed: number;
  /** raw.docs rows after `since`, counted at the end. */
  readonly target_rows_after_since: number;
  /** raw.docs rows after `until`, the larger of the start and end counts. */
  readonly target_rows_after_until: number;
  /** Distinct changed keys of excluded namespaces: never read. */
  readonly excluded: number;
  /** Distinct changed keys of compared namespaces: each read once per side. */
  readonly keys: number;
  readonly checked: number;
  readonly equal: number;
  /** Equal keys absent on both sides. */
  readonly absent: number;
  readonly raw_bytes_differ: number;
  readonly diff_count: number;
  readonly diffs_truncated: boolean;
  readonly namespaces: readonly {
    readonly ns: string;
    readonly model: "contract" | "raw-only" | "excluded";
    /** Distinct keys the live side listed. */
    readonly live_keys: number;
    /** Distinct keys the target side listed. */
    readonly target_keys: number;
    /** Distinct keys compared: the union of the two. */
    readonly keys: number;
    readonly diffs: number;
  }[];
}

export interface DeltaRun {
  readonly report: DeltaReport;
  readonly diffs: readonly DeltaDiff[];
}

export type DeltaInputErrorCode =
  | "since-invalid"
  | "until-invalid"
  | "window-invalid"
  | "database-invalid"
  | "batch-size-invalid"
  | "diff-cap-invalid"
  | "dispose-not-bytes"
  /** A change outside the window asked for, or not of the contract's shape. */
  | "change-invalid"
  /** A live document whose _id is not the key it was read by. */
  | "live-document-mismatch";

/** A bad option or a live source outside its contract. The message is the code alone. */
export class DeltaInputError extends Error {
  readonly code: DeltaInputErrorCode;

  constructor(code: DeltaInputErrorCode) {
    super(code);
    this.name = "DeltaInputError";
    this.code = code;
  }
}

interface KeyState {
  readonly key: Uint8Array;
  readonly hex: string;
  live: boolean;
  target: boolean;
}

interface NamespaceState {
  readonly model: NamespaceModel;
  readonly keys: Map<string, KeyState>;
  /** Target-side keys of another database or malformed: diffs, never read. */
  unread: number;
  diffs: number;
}

const isUint32 = (n: unknown): n is number =>
  typeof n === "number" && Number.isInteger(n) && n >= 0 && n <= MAX_UINT32;

/** A clusterTime the sync tables can order: uint32 parts, a non-zero time. */
function isClusterTime(ts: unknown): ts is OplogTs {
  if (typeof ts !== "object" || ts === null) return false;
  const { t, i } = ts as { t?: unknown; i?: unknown };
  return isUint32(t) && isUint32(i) && t > 0;
}

/** The int64 the sync tables hold: (t << 32) | i. */
const keyOfTs = (ts: OplogTs): bigint => (BigInt(ts.t) << 32n) | BigInt(ts.i);
const tsOfKey = (key: bigint): OplogTs => ({
  t: Number(key >> 32n),
  i: Number(key & 0xffff_ffffn),
});

const sameBytes = (a: Uint8Array, b: Uint8Array) =>
  Buffer.compare(
    Buffer.from(a.buffer, a.byteOffset, a.byteLength),
    Buffer.from(b.buffer, b.byteOffset, b.byteLength),
  ) === 0;

/** True when `key` is exactly the {_id} document of itself: a documentKey. */
function isDocumentKey(key: unknown): key is Uint8Array {
  if (!(key instanceof Uint8Array)) return false;
  try {
    const own = documentKeyOf(key);
    return own !== null && sameBytes(own, key);
  } catch {
    return false;
  }
}

/** The hex of `raw`'s {_id} key, or null when it has none or is malformed. */
function keyHexOf(raw: Uint8Array): string | null {
  try {
    const key = documentKeyOf(raw);
    return key === null ? null : keyHex(key);
  } catch {
    return null;
  }
}

const TOP_LEVEL_NAME = /^([A-Za-z_$][A-Za-z0-9_$-]*)/;
const NOTHING_DECLARED: DeclaredNames = new Map();

/**
 * The declared names a raw-only namespace prints: its path's top-level name
 * alone, exactly as ../compare/run-compare.ts masks it, because a handle or
 * referral code stored as a nested field name reads like schema.
 */
function topLevelOnly(path: string): DeclaredNames {
  const name = TOP_LEVEL_NAME.exec(path)?.[1];
  return name === undefined
    ? NOTHING_DECLARED
    : new Map([["", new Set([name])]]);
}

function checkOptions(options: DeltaOptions): {
  batchSize: number;
  diffCap: number;
} {
  if (!isClusterTime(options.since)) throw new DeltaInputError("since-invalid");
  if (!isClusterTime(options.until)) throw new DeltaInputError("until-invalid");
  if (compareTs(options.since, options.until) >= 0) {
    throw new DeltaInputError("window-invalid");
  }
  if (!isUserDatabase(options.database)) {
    throw new DeltaInputError("database-invalid");
  }
  const batchSize = options.batchSize ?? DEFAULT_BATCH_SIZE;
  if (!Number.isSafeInteger(batchSize) || batchSize < 1) {
    throw new DeltaInputError("batch-size-invalid");
  }
  const diffCap = options.diffCap ?? COMPARE_DIFF_CAP;
  if (!Number.isSafeInteger(diffCap) || diffCap < 0) {
    throw new DeltaInputError("diff-cap-invalid");
  }
  return { batchSize, diffCap };
}

/** The change, checked against the contract: committed after `after`. */
function checkChange(change: LiveChange, after: OplogTs): LiveChange {
  if (
    typeof change !== "object" ||
    change === null ||
    !isClusterTime(change.clusterTime) ||
    compareTs(change.clusterTime, after) <= 0
  ) {
    throw new DeltaInputError("change-invalid");
  }
  const valid =
    change.kind === "document"
      ? typeof change.ns === "string" && isDocumentKey(change.key)
      : change.kind === "namespace"
        ? typeof change.ns === "string"
        : change.kind === "database" && typeof change.database === "string";
  if (!valid) throw new DeltaInputError("change-invalid");
  return change;
}

export async function runDeltaVerify(
  sources: DeltaSources,
  options: DeltaOptions,
): Promise<DeltaRun> {
  const { batchSize, diffCap } = checkOptions(options);
  const { live, target, changed } = sources;
  const { since, until, database } = options;
  const sinceKey = keyOfTs(since);
  const untilKey = keyOfTs(until);
  const models = namespaceModels(options.contractsDir);
  const dispose = options.dispose ?? ((_ns: string, raw: Uint8Array) => raw);
  const idOf = documentIds();
  const idOfKey = (key: Uint8Array): string | null => {
    try {
      return idOf(key);
    } catch {
      return null;
    }
  };

  /** A 'db.coll' namespace of the compared database. */
  const compared = (ns: string): boolean =>
    ns.startsWith(`${database}.`) && ns.length > database.length + 1;

  const states = new Map<string, NamespaceState>();
  const stateOf = (ns: string): NamespaceState => {
    let state = states.get(ns);
    if (state === undefined) {
      state = {
        model: models.resolve(ns),
        keys: new Map(),
        unread: 0,
        diffs: 0,
      };
      states.set(ns, state);
    }
    return state;
  };
  const excludedKeys = new Set<string>();
  const unresolvedNamespaces = new Set<string>();
  let databaseUnresolved = false;

  const diffs: DeltaDiff[] = [];
  let diffCount = 0;
  const addDiff = (
    state: NamespaceState,
    id: string | null,
    path: string,
    kind: DeltaDiffKind,
  ) => {
    diffCount += 1;
    state.diffs += 1;
    if (diffs.length >= diffCap) return;
    diffs.push({
      ns: state.model.ns,
      id,
      path: reportPath(state.model.declared ?? topLevelOnly(path), path),
      kind,
    });
  };

  const markKey = (
    state: NamespaceState,
    key: Uint8Array,
    side: "live" | "target",
  ) => {
    const hex = keyHex(key);
    if (state.model.kind === "excluded") {
      excludedKeys.add(`${state.model.ns}\u0000${hex}`);
      return;
    }
    let entry = state.keys.get(hex);
    if (entry === undefined) {
      entry = { key, hex, live: false, target: false };
      state.keys.set(hex, entry);
    }
    entry[side] = true;
  };

  // 1. Lag 0, and no row past the in-window barrier: read before anything else.
  const checkpoint = await changed.checkpointAt();
  const rowsAfterUntilStart = await target.rowsAfter(untilKey);

  // 2. The live side's changes after the T-60 barrier.
  let liveChanges = 0;
  let otherDatabaseChanges = 0;
  let afterBarrierStart = 0;
  for await (const raw of live.changesAfter(database, since)) {
    const change = checkChange(raw, since);
    liveChanges += 1;
    const afterBarrier = compareTs(change.clusterTime, until) > 0;
    if (change.kind === "database") {
      if (change.database !== database) {
        otherDatabaseChanges += 1;
        continue;
      }
      databaseUnresolved = true;
      if (afterBarrier) afterBarrierStart += 1;
      continue;
    }
    if (!compared(change.ns)) {
      otherDatabaseChanges += 1;
      continue;
    }
    const state = stateOf(change.ns);
    if (state.model.kind === "excluded") {
      if (change.kind === "document") markKey(state, change.key, "live");
      continue;
    }
    if (afterBarrier) afterBarrierStart += 1;
    if (change.kind === "namespace") unresolvedNamespaces.add(change.ns);
    else markKey(state, change.key, "live");
  }

  // 3. The target side's keys after the T-60 barrier.
  let listed = 0;
  for await (const { ns, key } of changed.keysAfter(sinceKey)) {
    listed += 1;
    const state = stateOf(ns);
    if (!compared(ns)) {
      state.unread += 1;
      addDiff(state, idOfKey(key), "", "extra-in-target");
    } else if (!isDocumentKey(key)) {
      state.unread += 1;
      addDiff(state, null, "", "malformed");
    } else {
      markKey(state, key, "target");
    }
  }

  // 4. Every changed key, read from both sides in batches.
  let checked = 0;
  let equal = 0;
  let absent = 0;
  let rawBytesDiffer = 0;
  const ordered = [...states.values()].sort((a, b) =>
    a.model.ns < b.model.ns ? -1 : a.model.ns > b.model.ns ? 1 : 0,
  );
  for (const state of ordered) {
    const ns = state.model.ns;
    const entries = [...state.keys.values()];
    for (let at = 0; at < entries.length; at += batchSize) {
      const batch = entries.slice(at, at + batchSize);
      const keys = batch.map((entry) => entry.key);
      const docs = await live.documents(ns, keys);
      const rows = await target.rawDocs(ns, keys);
      for (const { key, hex } of batch) {
        checked += 1;
        const id = idOfKey(key);
        const doc = docs.get(hex);
        const row = rows.get(hex);
        if (doc === undefined) {
          if (row === undefined) {
            equal += 1;
            absent += 1;
          } else {
            addDiff(state, id, "", "extra-in-target");
          }
          continue;
        }
        if (!(doc instanceof Uint8Array) || keyHexOf(doc) !== hex) {
          throw new DeltaInputError("live-document-mismatch");
        }
        const truth = dispose(ns, doc);
        if (!(truth instanceof Uint8Array)) {
          throw new DeltaInputError("dispose-not-bytes");
        }
        if (row === undefined) {
          addDiff(state, id, "", "missing-in-target");
          continue;
        }
        const result = equivalentV1(truth, row);
        if (!result.equal) {
          for (const diff of result.diffs) {
            addDiff(state, id, diff.path, diff.kind);
          }
          continue;
        }
        equal += 1;
        if (!sameBytes(truth, row)) rawBytesDiffer += 1;
      }
    }
  }

  // 5. The closing reads: neither store moved past the in-window barrier.
  const rowsAfterUntilEnd = await target.rowsAfter(untilKey);
  const rowsAfterSince = await target.rowsAfter(sinceKey);
  let afterBarrierEnd = 0;
  for await (const raw of live.changesAfter(database, until)) {
    const change = checkChange(raw, until);
    if (change.kind === "database") {
      if (change.database === database) afterBarrierEnd += 1;
    } else if (
      compared(change.ns) &&
      models.resolve(change.ns).kind !== "excluded"
    ) {
      afterBarrierEnd += 1;
    }
  }

  const changedAfterBarrier = Math.max(afterBarrierStart, afterBarrierEnd);
  const rowsAfterUntil =
    rowsAfterUntilStart > rowsAfterUntilEnd
      ? rowsAfterUntilStart
      : rowsAfterUntilEnd;
  const unresolved = unresolvedNamespaces.size + (databaseUnresolved ? 1 : 0);
  const reasons: DeltaFailReason[] = [];
  if (checkpoint === null || checkpoint < untilKey) {
    reasons.push("barrier-not-applied");
  }
  if (changedAfterBarrier > 0) reasons.push("changed-after-barrier");
  if (diffCount > 0) reasons.push("diff");
  if (unresolved > 0) reasons.push("namespace-unresolved");
  if (rawBytesDiffer > 0) reasons.push("raw-bytes-differ");
  if (rowsAfterUntil > 0n || rowsAfterSince !== BigInt(listed)) {
    reasons.push("target-moved");
  }

  const count = (state: NamespaceState, pick: (entry: KeyState) => boolean) =>
    [...state.keys.values()].filter(pick).length;
  const report: DeltaReport = {
    relation: RELATION_V1,
    database,
    since: { t: since.t, i: since.i },
    until: { t: until.t, i: until.i },
    verdict: reasons.length === 0 ? "PASS" : "FAIL",
    reasons,
    disposition: options.dispose === undefined ? "none" : "applied",
    typed: "not-checked",
    checkpoint_at: checkpoint === null ? null : tsOfKey(checkpoint),
    live_changes: liveChanges,
    other_database_changes: otherDatabaseChanges,
    changed_after_barrier: changedAfterBarrier,
    unresolved_namespaces: unresolved,
    target_keys_listed: listed,
    target_rows_after_since: Number(rowsAfterSince),
    target_rows_after_until: Number(rowsAfterUntil),
    excluded: excludedKeys.size,
    keys: ordered.reduce((total, state) => total + state.keys.size, 0),
    checked,
    equal,
    absent,
    raw_bytes_differ: rawBytesDiffer,
    diff_count: diffCount,
    diffs_truncated: diffCount > diffs.length,
    namespaces: ordered
      .filter((state) => state.model.kind !== "excluded")
      .map((state) => ({
        ns: state.model.ns,
        model: state.model.kind,
        live_keys: count(state, (entry) => entry.live),
        target_keys: count(state, (entry) => entry.target) + state.unread,
        keys: state.keys.size,
        diffs: state.diffs,
      })),
  };
  // Diffs in namespace order, each namespace's in the order found.
  const byNs = [...diffs].sort((a, b) =>
    a.ns < b.ns ? -1 : a.ns > b.ns ? 1 : 0,
  );
  return { report, diffs: byNs };
}
