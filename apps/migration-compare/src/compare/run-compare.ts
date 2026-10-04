// The exact compare run (#3017 K3, Amendment A1.4): the nightly archive's
// truth at T0 against raw.docs, and optionally against the typed rows, read
// from a point-in-time copy of Postgres.
//
// One pass over the #3046 archive reader. Documents stay raw bytes from the
// archive to equivalentV1 (plan section 0.1): nothing is parsed, serialized
// or checksummed. Only `database`, the one database the bridge mirrors, is
// compared (./database.ts): the admin, config and local databases are
// skipped, and every other database's documents are counted in
// other_database_documents and its window writes ignored. A raw.docs row of
// any other database is still an extra (step 3): the bridge never writes one.
//
// 1. Every dumped document of a compared namespace (./models.ts) becomes the
//    truth dispose(ns, raw) (identity by default), keyed by its {_id}
//    (./key.ts), and is batched per namespace. Each batch reads its raw.docs
//    rows in one query: a missing row is missing-in-target; otherwise
//    relation v1's diffs are reported with target 'raw', and a v1-equal row
//    whose bytes differ is counted in raw_bytes_differ, which fails the
//    night (I2 asks for byte-exact). With a TypedRowsReader, a contracted namespace is also
//    compared against toMongo(model, rows), with target 'typed'.
// 2. The archive's oplog (the dump window) is indexed by ./window.ts, which
//    replays a $v:2 delta exactly when the window holds its pre-image. At the
//    end each touched document's dump result is replaced: present compares
//    the window's document exactly; absent makes a remaining row
//    extra-in-target; unresolved withdraws the dump result (the document is
//    neither checked nor equal) and reports one diff of kind 'unresolved'
//    with window 'unresolved', whatever the row holds. The compare cannot
//    say what T0 held, so a row that matches the dump proves nothing: it is
//    what a bridge that missed the write would leave. The verdict makes a
//    night with any unresolved document VOID. A transaction whose chain the
//    window does not hold, or a document the window could not retain, makes
//    the run incomplete.
// 3. A namespace whose raw.docs row count exceeds the rows matched to truth
//    keys is streamed by key, and every key that is neither a truth key
//    (./key-digests.ts) nor touched by the window is extra-in-target.
//    Namespaces present only in raw.docs are all extras.
//
// Output holds namespaces, value-free paths (contracted namespaces print only
// declared names; raw-only namespaces print top-level names only), kinds,
// counts and per-run HMAC ids. Keys, key hex and
// values stay in memory. Diffs beyond the cap are dropped from the list while
// diff_count stays the total; a touched document's dropped dump diffs leave
// the list, so a truncated list can hold fewer than the cap.

import {
  archiveSource,
  compareTs,
  readArchive,
  type OplogTs,
} from "../../../../packages/data-model/src/archive/index.ts";
import { validateDocument } from "../../../../packages/data-model/src/bson-walk.ts";
import {
  equivalentV1,
  RELATION_V1,
  toMongo,
  type DiffKindV1,
  type PgRows,
  type TransformModel,
} from "../../../../packages/data-model/src/index.ts";
import { documentIds } from "../../../../packages/data-model/src/roundtrip/hmac-id.ts";
import {
  reportPath,
  type DeclaredNames,
} from "../../../../packages/data-model/src/roundtrip/report-path.ts";
import { isUserDatabase, SYSTEM_DATABASES } from "./database.ts";
import { documentKeyOf, keyHex } from "./key.ts";
import { KeyDigestSet } from "./key-digests.ts";
import {
  CompareInputError,
  namespaceModels,
  type NamespaceModel,
} from "./models.ts";
import type { TargetReader, TypedRowsReader } from "./target.ts";
import { windowIndexer, type WindowIndex } from "./window.ts";


export const COMPARE_DIFF_CAP = 10_000;
const DEFAULT_BATCH_SIZE = 500;
const MAX_UINT32 = 0xffff_ffff;

export type CompareDiffKind =
  | DiffKindV1
  | "missing-in-target"
  | "extra-in-target"
  | "transform-error"
  /** The dump window leaves the document's T0 state unknown. */
  | "unresolved";

export interface CompareDiff {
  readonly ns: string;
  /** `hmac:<64 hex>` of the document's _id; null for a malformed document. */
  readonly id: string | null;
  readonly target: "raw" | "typed";
  /** A value-free relation v1 path; '' for a whole-document diff. */
  readonly path: string;
  readonly kind: CompareDiffKind;
  /** 'unresolved' when the dump window cannot say what T0 held. */
  readonly window: "exact" | "unresolved";
}

export interface CompareOptions {
  /** The expected T0: the archive's last oplog ts. */
  readonly t0: OplogTs;
  /** The one user database the bridge mirrors; the only one compared. */
  readonly database: string;
  /** Directory of code contracts; default packages/db/contracts/code. */
  readonly contractsDir?: string | URL;
  /** The disposition the bridge applies; default identity. */
  readonly dispose?: (ns: string, raw: Uint8Array) => Uint8Array;
  readonly typed?: TypedRowsReader | null;
  /** Documents per raw.docs read; default 500. */
  readonly batchSize?: number;
  /** Diffs kept in the list; default COMPARE_DIFF_CAP. */
  readonly diffCap?: number;
  /** The dump window's document budget (./window.ts); default 64 MiB. */
  readonly maxRetainedBytes?: number;
}

export interface CompareReport {
  readonly relation: typeof RELATION_V1;
  /** The compared database. */
  readonly database: string;
  readonly t0: OplogTs;
  readonly t0_observed: OplogTs | null;
  readonly disposition: "none" | "applied";
  readonly typed: "checked" | "not-checked";
  /** T0 truth documents of the compared database, excluded included. */
  readonly documents: number;
  /** Dumped documents of other user databases: counted, never compared. */
  readonly other_database_documents: number;
  readonly excluded: number;
  readonly checked: number;
  readonly equal: number;
  readonly raw_bytes_differ: number;
  readonly window: {
    readonly entries: number;
    readonly touched: number;
    readonly inserted: number;
    readonly deleted: number;
    /** Documents whose T0 state the window leaves unknown; each is one diff. */
    readonly unresolved: number;
    /** Namespaces plus whole databases the window leaves unresolved. */
    readonly unresolved_namespaces: number;
    /** Transactions whose chain the window does not hold from its start. */
    readonly broken_transactions: number;
    /** Transactions with chunks and no commit by T0 (their keys are unresolved). */
    readonly open_transactions: number;
    readonly overflow: boolean;
    /** In-window update entries that are deltas ($v:2), not whole documents. */
    readonly deltas: number;
    /** Deltas replayed exactly onto a document the window held. */
    readonly deltas_applied: number;
    /** Deltas with no window-held pre-image (the base was the dump): unresolved. */
    readonly deltas_without_pre_image: number;
    /** Deltas the applier refused: unresolved, never guessed. */
    readonly deltas_refused: number;
  };
  readonly extras: number;
  readonly rows_after_t0: number;
  readonly diff_count: number;
  readonly diffs_truncated: boolean;
  readonly namespaces: readonly {
    readonly ns: string;
    readonly model: "contract" | "raw-only" | "excluded";
    readonly documents: number;
    readonly rows: number;
    readonly diffs: number;
  }[];
  readonly complete: boolean;
}

export interface CompareRun {
  readonly report: CompareReport;
  readonly diffs: readonly CompareDiff[];
  /** The run's HMAC id of a {_id} key document. */
  idOfKey(key: Uint8Array): string | null;
}

interface NamespaceState {
  readonly model: NamespaceModel;
  documents: number;
  excluded: number;
  checked: number;
  /** Dumped documents the window left unresolved: neither checked nor equal. */
  unresolved: number;
  /** Truth keys whose raw.docs row was found. */
  matched: number;
  /** Rows of window-deleted keys, already reported as extras. */
  knownExtraRows: number;
  diffs: number;
  rows: bigint;
  digests: KeyDigestSet | null;
  pending: Pending[];
}

interface Pending {
  readonly key: Uint8Array;
  readonly hex: string;
  readonly truth: Uint8Array;
}

/** One compared document's result, kept only when it is not the default. */
interface Outcome {
  readonly checked: boolean;
  readonly equal: boolean;
  readonly bytesDiffer: boolean;
  readonly matched: boolean;
  readonly diffs: number;
}

/** A checked document whose row matched, byte for byte. */
const DEFAULT_OUTCOME: Outcome = Object.freeze({
  checked: true,
  equal: true,
  bytesDiffer: false,
  matched: true,
  diffs: 0,
});

const isDefault = (o: Outcome) =>
  o.checked && o.equal && !o.bytesDiffer && o.matched && o.diffs === 0;

type TypedBatch =
  | {
      readonly ok: true;
      readonly model: TransformModel;
      readonly rows: ReadonlyMap<string, PgRows>;
    }
  | { readonly ok: false; readonly path: string };

const sameBytes = (a: Uint8Array, b: Uint8Array) =>
  Buffer.compare(
    Buffer.from(a.buffer, a.byteOffset, a.byteLength),
    Buffer.from(b.buffer, b.byteOffset, b.byteLength),
  ) === 0;

/**
 * A TransformError's value-free path, matched by name as the roundtrip does;
 * any other failure has no path.
 */
function transformPathOf(error: unknown): string {
  if (!(error instanceof Error) || error.name !== "TransformError") return "";
  const { path } = error as Error & { path?: unknown };
  return typeof path === "string" ? path : "";
}

const TOP_LEVEL_NAME = /^([A-Za-z_$][A-Za-z0-9_$-]*)/;
const NOTHING_DECLARED: DeclaredNames = new Map();

/**
 * The declared names a raw-only namespace prints: its path's top-level name
 * alone. Relation v1 prints any name that reads like schema, and a handle,
 * referral code or domain stored as a nested field name does, so every name
 * below the top level becomes `<key:undeclared>` (report-path.ts). The
 * masking is deterministic, so canary paths still compare exactly.
 */
function topLevelOnly(path: string): DeclaredNames {
  const name = TOP_LEVEL_NAME.exec(path)?.[1];
  return name === undefined ? NOTHING_DECLARED : new Map([["", new Set([name])]]);
}

function checkOptions(options: CompareOptions): {
  batchSize: number;
  diffCap: number;
  t0Key: bigint;
} {
  const { t, i } = options.t0 ?? {};
  const uint32 = (n: unknown) =>
    typeof n === "number" && Number.isInteger(n) && n >= 0 && n <= MAX_UINT32;
  if (!uint32(t) || !uint32(i)) throw new CompareInputError("t0-invalid");
  if (!isUserDatabase(options.database)) {
    throw new CompareInputError("database-invalid");
  }
  const batchSize = options.batchSize ?? DEFAULT_BATCH_SIZE;
  if (!Number.isSafeInteger(batchSize) || batchSize < 1) {
    throw new CompareInputError("batch-size-invalid");
  }
  const diffCap = options.diffCap ?? COMPARE_DIFF_CAP;
  if (!Number.isSafeInteger(diffCap) || diffCap < 0) {
    throw new CompareInputError("diff-cap-invalid");
  }
  // The int64 raw.docs.cluster_time holds: (t << 32) | i, computed here so
  // this module needs nothing of the point-selection code.
  return { batchSize, diffCap, t0Key: (BigInt(t!) << 32n) | BigInt(i!) };
}

export async function runCompare(
  archive: AsyncIterable<Uint8Array>,
  target: TargetReader,
  options: CompareOptions,
): Promise<CompareRun> {
  const { batchSize, diffCap, t0Key } = checkOptions(options);
  const models = namespaceModels(options.contractsDir);
  const dispose = options.dispose ?? ((_ns: string, raw: Uint8Array) => raw);
  const typed = options.typed ?? null;
  const idOf = documentIds();
  const idOfKey = (key: Uint8Array) => idOf(key);
  const database = options.database;
  const window = windowIndexer(
    options.maxRetainedBytes === undefined
      ? { database }
      : { database, maxRetainedBytes: options.maxRetainedBytes },
  );

  const states = new Map<string, NamespaceState>();
  const outcomes = new Map<string, Outcome>();
  const stored = new Map<string, CompareDiff[]>();
  let storedCount = 0;
  let diffCount = 0;
  let checked = 0;
  let equal = 0;
  let rawBytesDiffer = 0;
  let extras = 0;
  let malformedSlots = 0;
  let otherDatabaseDocuments = 0;

  const stateOf = (ns: string): NamespaceState => {
    let state = states.get(ns);
    if (state === undefined) {
      state = {
        model: models.resolve(ns),
        documents: 0,
        excluded: 0,
        checked: 0,
        unresolved: 0,
        matched: 0,
        knownExtraRows: 0,
        diffs: 0,
        rows: 0n,
        digests: null,
        pending: [],
      };
      states.set(ns, state);
    }
    return state;
  };

  // Diffs are kept per document slot so a touched document's dump result
  // can be withdrawn once the window is known.
  const slotOf = (ns: string, hex: string) => `${ns}\u0000${hex}`;

  const addDiffs = (
    state: NamespaceState,
    slot: string,
    list: CompareDiff[],
  ) => {
    diffCount += list.length;
    state.diffs += list.length;
    const room = diffCap - storedCount;
    if (list.length === 0 || room <= 0) return;
    const keep = list.length <= room ? list : list.slice(0, room);
    const existing = stored.get(slot);
    if (existing === undefined) stored.set(slot, [...keep]);
    else existing.push(...keep);
    storedCount += keep.length;
  };

  const markUnresolved = (slot: string) => {
    const kept = stored.get(slot);
    if (kept !== undefined) {
      stored.set(
        slot,
        kept.map((diff) => ({ ...diff, window: "unresolved" as const })),
      );
    }
  };

  const diffOf = (
    state: NamespaceState,
    id: string | null,
    targetName: "raw" | "typed",
    path: string,
    kind: CompareDiffKind,
    windowState: CompareDiff["window"] = "exact",
  ): CompareDiff => ({
    ns: state.model.ns,
    id,
    target: targetName,
    path: reportPath(state.model.declared ?? topLevelOnly(path), path),
    kind,
    window: windowState,
  });

  const record = (
    state: NamespaceState,
    hex: string,
    outcome: Outcome,
    list: CompareDiff[],
  ) => {
    if (outcome.checked) {
      checked += 1;
      state.checked += 1;
    }
    if (outcome.equal) equal += 1;
    if (outcome.bytesDiffer) rawBytesDiffer += 1;
    if (outcome.matched) state.matched += 1;
    const slot = slotOf(state.model.ns, hex);
    if (!isDefault(outcome)) outcomes.set(slot, outcome);
    addDiffs(state, slot, list);
  };

  /** Withdraws a document's earlier result (its dump result). */
  const undo = (state: NamespaceState, hex: string) => {
    const slot = slotOf(state.model.ns, hex);
    const outcome = outcomes.get(slot) ?? DEFAULT_OUTCOME;
    if (outcome.checked) {
      checked -= 1;
      state.checked -= 1;
    }
    if (outcome.equal) equal -= 1;
    if (outcome.bytesDiffer) rawBytesDiffer -= 1;
    if (outcome.matched) state.matched -= 1;
    diffCount -= outcome.diffs;
    state.diffs -= outcome.diffs;
    const kept = stored.get(slot);
    if (kept !== undefined) {
      storedCount -= kept.length;
      stored.delete(slot);
    }
    outcomes.delete(slot);
  };

  const recordMalformed = (state: NamespaceState) => {
    malformedSlots += 1;
    addDiffs(state, `${state.model.ns}\u0000#${malformedSlots}`, [
      diffOf(state, null, "raw", "", "malformed"),
    ]);
  };

  const truthOf = (ns: string, raw: Uint8Array): Uint8Array => {
    const truth = dispose(ns, raw);
    if (!(truth instanceof Uint8Array)) {
      throw new CompareInputError("dispose-not-bytes");
    }
    return truth;
  };

  const typedBatch = async (
    state: NamespaceState,
    keys: readonly Uint8Array[],
  ): Promise<TypedBatch | null> => {
    if (typed === null || state.model.kind !== "contract") return null;
    let model: TransformModel;
    try {
      model = state.model.typedModel();
    } catch (error) {
      return { ok: false, path: transformPathOf(error) };
    }
    return {
      ok: true,
      model,
      rows: await typed.rows(state.model.ns, model, keys),
    };
  };

  const typedDiffs = (
    state: NamespaceState,
    id: string | null,
    item: Pending,
    batch: TypedBatch,
  ): CompareDiff[] => {
    if (!batch.ok)
      return [diffOf(state, id, "typed", batch.path, "transform-error")];
    const rows = batch.rows.get(item.hex);
    if (rows === undefined) {
      return [diffOf(state, id, "typed", "", "missing-in-target")];
    }
    let rebuilt: Uint8Array;
    try {
      rebuilt = toMongo(batch.model, rows);
    } catch (error) {
      return [
        diffOf(state, id, "typed", transformPathOf(error), "transform-error"),
      ];
    }
    return equivalentV1(item.truth, rebuilt).diffs.map((diff) =>
      diffOf(state, id, "typed", diff.path, diff.kind),
    );
  };

  /** Compares one batch of truth documents of one namespace. */
  const compareItems = async (
    state: NamespaceState,
    items: readonly Pending[],
  ) => {
    if (items.length === 0) return;
    const keys = items.map((item) => item.key);
    const rows = await target.rawDocs(state.model.ns, keys);
    const typedRows = await typedBatch(state, keys);
    for (const item of items) {
      const id = idOfKey(item.key);
      const list: CompareDiff[] = [];
      const row = rows.get(item.hex);
      let bytesDiffer = false;
      if (row === undefined) {
        list.push(diffOf(state, id, "raw", "", "missing-in-target"));
      } else {
        const result = equivalentV1(item.truth, row);
        if (!result.equal) {
          for (const diff of result.diffs) {
            list.push(diffOf(state, id, "raw", diff.path, diff.kind));
          }
        } else if (!sameBytes(item.truth, row)) {
          bytesDiffer = true;
        }
      }
      if (typedRows !== null)
        list.push(...typedDiffs(state, id, item, typedRows));
      record(
        state,
        item.hex,
        {
          checked: true,
          equal: list.length === 0,
          bytesDiffer,
          matched: row !== undefined,
          diffs: list.length,
        },
        list,
      );
    }
  };

  const flush = async (state: NamespaceState) => {
    const items = state.pending;
    if (items.length === 0) return;
    state.pending = [];
    await compareItems(state, items);
  };

  /** A truth document entering the compare: malformed, or keyed and queued. */
  const admit = (state: NamespaceState, raw: Uint8Array): Pending | null => {
    let key: Uint8Array | null;
    try {
      validateDocument(raw);
      key = documentKeyOf(raw);
    } catch {
      key = null;
    }
    if (key === null) {
      recordMalformed(state);
      return null;
    }
    return { key, hex: keyHex(key), truth: truthOf(state.model.ns, raw) };
  };

  // 1. The dump, in one pass; the oplog feeds the window index.
  for await (const event of readArchive(archiveSource(archive))) {
    if (event.kind === "oplog") {
      window.add(event.bytes);
      continue;
    }
    if (event.kind === "namespace-eof") {
      const state = states.get(`${event.db}.${event.collection}`);
      if (state !== undefined) await flush(state);
      continue;
    }
    if (event.kind !== "document" || SYSTEM_DATABASES.has(event.db)) continue;
    if (event.db !== database) {
      otherDatabaseDocuments += 1;
      continue;
    }
    const state = stateOf(`${event.db}.${event.collection}`);
    state.documents += 1;
    if (state.model.kind === "excluded") {
      state.excluded += 1;
      continue;
    }
    const item = admit(state, event.bytes);
    if (item === null) continue;
    state.digests ??= new KeyDigestSet();
    state.digests.add(item.key);
    state.pending.push(item);
    if (state.pending.length >= batchSize) await flush(state);
  }
  for (const state of states.values()) await flush(state);
  const index = window.finish();
  for (const state of states.values()) state.digests?.seal();

  // 2. The window's last word replaces the dump's for every touched document.
  let touched = 0;
  let inserted = 0;
  let deleted = 0;
  let unresolved = 0;
  for (const [ns, byKey] of index.touched) {
    const state = stateOf(ns);
    if (state.model.kind === "excluded") continue;
    const present: Pending[] = [];
    const absent: Uint8Array[] = [];
    for (const [hex, touch] of byKey) {
      touched += 1;
      const inDump = state.digests?.has(touch.key) ?? false;
      if (inDump) undo(state, hex);
      if (touch.state === "unresolved") {
        // Never checked and never equal, so it can neither pass nor hide.
        unresolved += 1;
        if (inDump) state.unresolved += 1;
        addDiffs(state, slotOf(ns, hex), [
          diffOf(state, idOfKey(touch.key), "raw", "", "unresolved", "unresolved"),
        ]);
        continue;
      }
      if (touch.state === "present") {
        if (!inDump) {
          state.documents += 1;
          inserted += 1;
        }
        const item = admit(state, touch.doc!);
        if (item !== null) present.push(item);
      } else {
        if (inDump) {
          state.documents -= 1;
          deleted += 1;
        }
        absent.push(touch.key);
      }
    }
    for (let at = 0; at < present.length; at += batchSize) {
      await compareItems(state, present.slice(at, at + batchSize));
    }
    if (absent.length > 0) {
      const rows = await target.rawDocs(ns, absent);
      for (const key of absent) {
        const hex = keyHex(key);
        if (!rows.has(hex)) continue;
        extras += 1;
        state.knownExtraRows += 1;
        addDiffs(state, slotOf(ns, hex), [
          diffOf(state, idOfKey(key), "raw", "", "extra-in-target"),
        ]);
      }
    }
  }

  // 3. Rows no truth key accounts for.
  for (const [ns, rows] of await target.rawCounts()) {
    const state = stateOf(ns);
    state.rows = rows;
    if (state.model.kind === "excluded") continue;
    if (rows <= BigInt(state.matched + state.knownExtraRows)) continue;
    const touchedKeys = index.touched.get(ns);
    for await (const key of target.rawKeys(ns)) {
      const hex = keyHex(key);
      if (touchedKeys?.has(hex) === true) continue;
      if (state.digests?.has(key) === true) continue;
      let id: string | null;
      try {
        id = idOfKey(key);
      } catch {
        id = null;
      }
      extras += 1;
      addDiffs(state, `extra\u0000${slotOf(ns, hex)}`, [
        diffOf(state, id, "raw", "", "extra-in-target"),
      ]);
    }
  }

  // A namespace the window drops or renames has no exact T0 state at all.
  for (const [slot, list] of stored) {
    if (list.length > 0 && index.namespaceUnresolved(list[0]!.ns)) {
      markUnresolved(slot);
    }
  }

  const rowsAfter = await target.rowsAfter(t0Key);
  const unresolvedNamespaces =
    index.unresolvedNamespaces.size + index.unresolvedDatabases.size;
  const ordered = [...states.values()].sort((a, b) =>
    a.model.ns < b.model.ns ? -1 : a.model.ns > b.model.ns ? 1 : 0,
  );
  // Every truth document is checked, excluded, unresolved by the window (and
  // reported as an unresolved diff) or in an unresolved namespace.
  const covered = ordered.every(
    (state) =>
      index.namespaceUnresolved(state.model.ns) ||
      state.documents === state.checked + state.excluded + state.unresolved,
  );
  const diffs = [...stored.values()].flat();
  const t0Observed = index.lastTs;
  const sum = (pick: (state: NamespaceState) => number) =>
    ordered.reduce((total, state) => total + pick(state), 0);

  const report: CompareReport = {
    relation: RELATION_V1,
    database,
    t0: { t: options.t0.t, i: options.t0.i },
    t0_observed:
      t0Observed === null ? null : { t: t0Observed.t, i: t0Observed.i },
    disposition: options.dispose === undefined ? "none" : "applied",
    typed: typed === null ? "not-checked" : "checked",
    documents: sum((state) => state.documents),
    other_database_documents: otherDatabaseDocuments,
    excluded: sum((state) => state.excluded),
    checked,
    equal,
    raw_bytes_differ: rawBytesDiffer,
    window: {
      entries: index.entries,
      touched,
      inserted,
      deleted,
      unresolved,
      unresolved_namespaces: unresolvedNamespaces,
      broken_transactions: index.brokenTransactions,
      open_transactions: index.openTransactions,
      overflow: index.overflow,
      deltas: index.deltas,
      deltas_applied: index.deltasApplied,
      deltas_without_pre_image: index.deltasWithoutPreImage,
      deltas_refused: index.deltasRefused,
    },
    extras,
    rows_after_t0: Number(rowsAfter),
    diff_count: diffCount,
    diffs_truncated: diffCount > diffs.length,
    namespaces: ordered.map((state) => ({
      ns: state.model.ns,
      model: state.model.kind,
      documents: state.documents,
      rows: Number(state.rows),
      diffs: state.diffs,
    })),
    complete:
      t0Observed !== null &&
      compareTs(t0Observed, options.t0) === 0 &&
      rowsAfter === 0n &&
      unresolvedNamespaces === 0 &&
      index.brokenTransactions === 0 &&
      !index.overflow &&
      covered,
  };
  return { report, diffs, idOfKey };
}
