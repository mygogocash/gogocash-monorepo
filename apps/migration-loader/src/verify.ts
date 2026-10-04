// The D3 verify suite (#3022, plan section 6 step 3), reused at every freeze.
//
// It reads the archive a second time, applies the same disposition with the
// same HMAC key, and compares what the load should have written with what
// the target holds:
//   - I1, counts: per namespace, the archive's documents against the parent
//     table's count(*) and the load report; every child table, the
//     link-owner table and the anomaly register against the toPg totals.
//   - I2, fidelity over 100% of documents: each loaded row set is rebuilt
//     with toMongo and compared with the disposed archive bytes under
//     relation v1.
//   - I3, money exactness (verify-money.ts): each money double, int32 and
//     int64 against its numeric cell by exact decimal, the anomaly register
//     against the values not exact at their scale, and exact sums per
//     (document, user, currency, field), archive against target.
//   - I6, the constraint build and the sparse and partial unique counts
//     (verify-indexes.ts): every built post-load step PASSed in the load
//     report, and each built unique with a WHERE holds as many rows on the
//     target, under its own predicate, as the census evaluator indexes
//     among the disposed archive documents the load wrote.
//   - I7, id sets: an archive key with no row is `missing`, a row with no
//     archive document is `extra`.
//   - orphans (verify-orphans.ts): the census's scan 7 (the user-key map,
//     orphans and unresolvable references included) over the disposed
//     archive documents the load wrote equals the same scan over the
//     documents rebuilt from the target, per (namespace, path, relation).
//   - anomalies (verify-anomalies.ts): the census's money rules over the
//     disposed archive documents the load wrote against the register on the
//     target, per (collection, path, residue_class): exact where the census
//     and toPg read every currency at one scale, bounded by the
//     currency-unjudged rows where they do not.
//   - frozen counts (verify-frozen.ts): per loaded namespace, the load
//     report, the archive read again, the parent count(*) at verify start
//     and the parent count(*) after the last check agree, and so does a
//     --frozen-counts file when one is given.
//   - media (verify-media.ts), non-gating: per (namespace, field) of the
//     api's stored-media fields, the target holds no more dangling values
//     (neither empty nor a canonical R2 ref) than the archive, nor with
//     --previous-verify than the previous report's target.
// I2, I3 and I7 come from one merge join per namespace: the disposed archive
// bytes are spooled to disk keyed by rowKey and read back in key order,
// beside a cursor over the parent table in the same byte order and a cursor
// per child table in (parent_id, ordinal) order.
//
// No check is SKIPPED. The report's result is FAIL when a gating check
// fails: every check but media, which is gating:false, printed and never
// part of the result.
//
// The report is value-free (plan section 14.1): namespaces, table names,
// counts, diff kinds, paths and HMAC ids. A path in a namespace with a code
// contract prints only the names the contract declares (report-path.ts, as
// runRoundtrip does). An archive document is named by documentIds' HMAC of
// its _id; a row with no document by an HMAC of its key text. Both use the
// per-run key, which nothing here prints or stores.

import { createHmac } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";

import type { DispositionRegister } from "../../../packages/data-model/src/apply-disposition.ts";
import { applyDisposition } from "../../../packages/data-model/src/apply-disposition.ts";
import {
  archiveSource,
  readArchive,
} from "../../../packages/data-model/src/archive/index.ts";
import { equivalentV1, RELATION_V1 } from "../../../packages/data-model/src/equivalence.ts";
import { documentIds } from "../../../packages/data-model/src/roundtrip/hmac-id.ts";
import {
  declaredNamesOf,
  reportPath,
  type DeclaredNames,
} from "../../../packages/data-model/src/roundtrip/report-path.ts";
import type { PgCell, PgRow, PgRows } from "../../../packages/data-model/src/transform/rows.ts";
import { toMongo } from "../../../packages/data-model/src/transform/to-mongo.ts";
import { toPg } from "../../../packages/data-model/src/transform/to-pg.ts";
import { CatalogError, readCatalog } from "./catalog.ts";
import { compareKeys, rowKey } from "./keys.ts";
import type { LoadReport } from "./load.ts";
import {
  qualifiedName,
  type CatalogTable,
  type LoaderPort,
  type QualifiedTable,
} from "./ports/types.ts";
import { scanTable } from "./read-rows.ts";
import { createSortedSpool, type SortedSpool } from "./spool.ts";
import { AnomalyCheck, type AnomalyTotals } from "./verify-anomalies.ts";
import {
  compareFrozen,
  countParents,
  countRows,
  type FrozenCounts,
  type FrozenTotals,
} from "./verify-frozen.ts";
import { IndexCheck, IndexLayoutError } from "./verify-indexes.ts";
import { MediaCheck, type MediaReport, type PreviousMedia } from "./verify-media.ts";
import { MoneyCheck, MoneyLayoutError, type NamespaceMoney } from "./verify-money.ts";
import { CensusSide, compareOrphans, type OrphanTotals } from "./verify-orphans.ts";
import {
  planTarget,
  type NamespaceTarget,
  type PlanTargetInput,
  type TargetPlan,
} from "./target.ts";
import { monotonicClock, timed, type Clock } from "./timing.ts";

const DEFAULT_SAMPLE_CAP = 100;
/** Diffs sampled per failing document; `failures` counts documents. */
const DIFF_CAP = 5;
const SCAN_BATCH = 5000;
const PARENT_ID = "parent_id";
const ORDINAL = "ordinal";

export type CheckId =
  | "I1"
  | "I2"
  | "I3"
  | "I6"
  | "I7"
  | "orphans"
  | "anomalies"
  | "frozen-counts"
  | "media";
/** SKIPPED is only in reports written before every check landed; the verify writes none. */
export type CheckResult = "PASS" | "FAIL" | "SKIPPED";

export interface SampleEntry {
  readonly ns: string;
  /** `hmac:<64 hex>`, or null where there is no document (a count). */
  readonly id: string | null;
  /** A value-free path, or for a count the qualified table name. */
  readonly path: string;
  readonly kind: string;
}

export interface VerifyCheck {
  readonly id: CheckId;
  readonly result: CheckResult;
  readonly reason: string | null;
  readonly failures: number;
  /** I1 only: count(*) per qualified table. */
  readonly rows?: Readonly<Record<string, number>>;
  /** I3 only: the money values compared one by one. */
  readonly values?: number;
  /** I6 only: the sparse and partial uniques whose counts were compared. */
  readonly indexes?: number;
  /**
   * I6, orphans and anomalies: where the archive-side count comes from, the
   * census evaluator and not mongod (I6 "archive-evaluator", orphans and
   * anomalies "census-evaluator").
   */
  readonly oracle?: "archive-evaluator" | "census-evaluator";
  /** orphans only: the archive side's scan 7 totals. */
  readonly totals?: OrphanTotals;
  /** anomalies only: the reconciliation's counts. */
  readonly reconciliation?: AnomalyTotals;
  /** frozen-counts only: what was compared. */
  readonly frozen?: FrozenTotals;
  /** media only: false, a non-gating check that never fails the result. */
  readonly gating?: false;
  /** media only: the per-field counts on each side. */
  readonly media?: MediaReport;
  readonly sample: readonly SampleEntry[];
}

export interface VerifyReport {
  readonly version: 1;
  readonly relation: typeof RELATION_V1;
  readonly result: "PASS" | "FAIL";
  /** Archive documents in loaded namespaces (not system, not excluded). */
  readonly documents: number;
  /** Documents compared under relation v1 (I2). */
  readonly checked: number;
  readonly equal: number;
  readonly excluded: number;
  readonly system_skipped: number;
  readonly checks: readonly VerifyCheck[];
  readonly timings: { readonly t_verify_ms: number };
}

export interface VerifyOptions {
  readonly archive: AsyncIterable<Uint8Array>;
  readonly port: LoaderPort;
  readonly contracts: PlanTargetInput["contracts"];
  readonly domains: PlanTargetInput["domains"];
  readonly register: DispositionRegister;
  readonly hmacKey?: Uint8Array;
  readonly expectDb: string;
  /** A directory for the spool; each run makes its own 0700 subdirectory. */
  readonly spoolDir: string;
  /** At least 32 random bytes; it keys every HMAC id and is never output. */
  readonly runKey: Uint8Array;
  readonly loadReport: LoadReport;
  readonly sampleCap?: number;
  readonly clock?: Clock;
  /** Must match the load's scope; default 'all', as for the load. */
  readonly scope?: PlanTargetInput["scope"];
  /** --frozen-counts: namespace to documents, compared when given. */
  readonly frozenCounts?: FrozenCounts;
  /** --previous-verify: the previous report's media counts, compared when given. */
  readonly previousMedia?: PreviousMedia;
}

export type VerifyErrorCode =
  | "sample-cap-invalid"
  | "no-prelude"
  | "order-mismatch"
  | "unsupported-layout";

/** The verify could not run to a result. Code and a name only. */
class VerifyError extends Error {
  readonly code: VerifyErrorCode;

  constructor(code: VerifyErrorCode, name?: string) {
    super(name === undefined ? code : `${code}: ${name}`);
    this.name = "VerifyError";
    this.code = code;
  }
}

/** One failing check's tally and its capped sample. */
class Tally {
  failures = 0;
  readonly sample: SampleEntry[] = [];
  readonly cap: number;

  constructor(cap: number) {
    this.cap = cap;
  }

  fail(entries: readonly SampleEntry[]): void {
    this.failures += 1;
    for (const entry of entries) {
      if (this.sample.length >= this.cap) return;
      this.sample.push(entry);
    }
  }
}

interface NamespaceState {
  readonly target: NamespaceTarget;
  readonly declared: DeclaredNames | null;
  readonly spool: SortedSpool;
  documents: number;
  /** Rows toPg made for this namespace, per qualified table. */
  readonly expected: Map<string, number>;
}

/** An async iterator with a one-item lookahead. */
class Peek<T> {
  private readonly iterator: AsyncIterator<T>;
  private head: IteratorResult<T> | null = null;

  constructor(source: AsyncIterable<T>) {
    this.iterator = source[Symbol.asyncIterator]();
  }

  async peek(): Promise<T | undefined> {
    if (this.head === null) this.head = await this.iterator.next();
    return this.head.done === true ? undefined : this.head.value;
  }

  async take(): Promise<T | undefined> {
    const value = await this.peek();
    this.head = null;
    return value;
  }

  async close(): Promise<void> {
    await this.iterator.return?.();
  }
}

/** The code of a thrown error, without its message: messages can name a path. */
function codeOf(error: unknown): string {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === "string" && /^[a-z0-9-]{1,40}$/i.test(code)
    ? code
    : "unexpected";
}

/** A TransformError's path, which its contract keeps value-free. */
function pathOf(error: unknown): string {
  if (!(error instanceof Error) || error.name !== "TransformError") return "";
  const path = (error as { path?: unknown }).path;
  return typeof path === "string" ? path : "";
}

const tableKey = qualifiedName;

function rowsOf(parent: PgRow, children: readonly PgRow[]): PgRows {
  return { parent, children, linkOwners: [], linkCounts: null, anomalies: [] };
}

/** The catalog of the tables that exist; a missing table is left out, not thrown. */
async function presentCatalog(
  port: LoaderPort,
  tables: readonly QualifiedTable[],
): Promise<Map<string, CatalogTable>> {
  const out = new Map<string, CatalogTable>();
  for (const table of tables) {
    try {
      for (const [name, entry] of await readCatalog(port, [table])) out.set(name, entry);
    } catch (error) {
      if (!(error instanceof CatalogError) || error.code !== "table-missing") throw error;
    }
  }
  return out;
}

/**
 * Verifies a load against its archive. Throws a VerifyError when it cannot
 * reach a result (no prelude, a target whose key order disagrees with the
 * spool, or a layout it cannot merge); every other difference is a FAIL in
 * the report, never a throw.
 */
export async function verifyLoad(options: VerifyOptions): Promise<VerifyReport> {
  const sampleCap = options.sampleCap ?? DEFAULT_SAMPLE_CAP;
  if (!Number.isSafeInteger(sampleCap) || sampleCap < 0) {
    throw new VerifyError("sample-cap-invalid");
  }
  const clock = options.clock ?? monotonicClock;
  const { value, ms } = await timed(clock, () => runVerify(options, sampleCap));
  return { ...value, timings: { t_verify_ms: ms } };
}

async function runVerify(
  options: VerifyOptions,
  sampleCap: number,
): Promise<Omit<VerifyReport, "timings">> {
  const { port, register, hmacKey, runKey } = options;
  const idOf = documentIds(runKey);
  const keyId = (key: string) =>
    `hmac:${createHmac("sha256", Uint8Array.from(runKey)).update(key).digest("hex")}`;
  const i1 = new Tally(sampleCap);
  const i2 = new Tally(sampleCap);
  const i3 = new Tally(sampleCap);
  const i6 = new Tally(sampleCap);
  const i7 = new Tally(sampleCap);
  const orphans = new Tally(sampleCap);
  const anomalies = new Tally(sampleCap);
  const frozen = new Tally(sampleCap);
  const media = new Tally(sampleCap);
  let orphanTotals: OrphanTotals | null = null;
  let anomalyTotals: AnomalyTotals | null = null;
  let frozenTotals: FrozenTotals | null = null;
  let mediaReport: MediaReport | null = null;
  // Frozen counts: every archive namespace's documents, and each loaded
  // namespace's parent table with its count(*) at verify start.
  const seen = new Map<string, number>();
  const parents = new Map<string, QualifiedTable>();
  let startCounts = new Map<string, number | null>();
  // Scan 7 over the disposed archive documents and over the rebuilt rows.
  const archiveCensus = new CensusSide(runKey, options.contracts);
  const targetCensus = new CensusSide(runKey, options.contracts);
  // The census money rules over the same disposed archive documents.
  const anomalyCheck = new AnomalyCheck(runKey, options.contracts);
  // The stored-media kinds on the same two sides.
  const mediaCheck = new MediaCheck(options.expectDb);
  let money: MoneyCheck | null = null;
  let indexCheck: IndexCheck | null = null;
  const rowCounts: Record<string, number> = {};
  const states = new Map<string, NamespaceState>();
  let excluded = 0;
  let systemSkipped = 0;
  let documents = 0;
  let checked = 0;
  let equal = 0;
  let linkOwnersExpected = 0;
  let anomaliesExpected = 0;
  let plan: TargetPlan | null = null;
  const spoolRoot = await mkdtemp(join(options.spoolDir, "verify-"));

  try {
    // Pass 1: the archive, disposed and keyed exactly as the load keys it.
    for await (const event of readArchive(archiveSource(options.archive))) {
      if (event.kind === "prelude") {
        plan = planTarget({
          contracts: options.contracts,
          domains: options.domains,
          expectDb: options.expectDb,
          namespaces: event.prelude.namespaces,
          ...(options.scope === undefined ? {} : { scope: options.scope }),
        });
        try {
          indexCheck = new IndexCheck(plan, (entry) => i6.fail([entry]));
        } catch (error) {
          if (error instanceof IndexLayoutError) throw new VerifyError("unsupported-layout", error.step);
          throw error;
        }
        // The verify-start count, before the first document is read: the
        // parent of every namespace the load report or the prelude names.
        const named = new Set([
          ...options.loadReport.namespaces.map((entry) => entry.ns),
          ...event.prelude.namespaces.map((ns) => `${ns.db}.${ns.collection}`),
        ]);
        for (const target of plan.targets) {
          if (named.has(target.ns)) parents.set(target.ns, { schema: target.schema, table: target.table });
        }
        startCounts = await countParents(port, parents);
        continue;
      }
      if (event.kind !== "document") continue;
      if (plan === null) throw new VerifyError("no-prelude");
      const seenNs = `${event.db}.${event.collection}`;
      seen.set(seenNs, (seen.get(seenNs) ?? 0) + 1);
      const resolved = plan.resolve(event.db, event.collection);
      if (resolved.kind === "system") {
        systemSkipped += 1;
        continue;
      }
      if (resolved.kind === "excluded") {
        excluded += 1;
        continue;
      }
      const target = resolved as NamespaceTarget;
      let state = states.get(target.ns);
      if (state === undefined) {
        state = {
          target,
          declared: target.contract === null ? null : declaredNamesOf(target.contract),
          spool: await createSortedSpool(spoolRoot),
          documents: 0,
          expected: new Map(),
        };
        states.set(target.ns, state);
      }
      state.documents += 1;
      documents += 1;
      const ns = target.ns;
      let disposed: Uint8Array;
      let rows: PgRows;
      try {
        disposed = applyDisposition(event.bytes, register, {
          collection: event.collection,
          ...(hmacKey === undefined ? {} : { hmacKey }),
        });
        rows = toPg(target.model, disposed);
      } catch (error) {
        let id: string | null = null;
        try {
          id = idOf(event.bytes);
        } catch {
          id = null;
        }
        const path = pathOf(error);
        i2.fail([
          {
            ns,
            id,
            path: state.declared === null ? path : reportPath(state.declared, path),
            kind: `transform-error:${codeOf(error)}`,
          },
        ]);
        continue;
      }
      const bump = (table: string, by: number) =>
        state!.expected.set(table, (state!.expected.get(table) ?? 0) + by);
      bump(tableKey({ schema: target.schema, table: target.table }), 1);
      for (const child of rows.children) {
        bump(tableKey({ schema: target.schema, table: child.table }), 1);
      }
      indexCheck!.document(ns, disposed);
      archiveCensus.push(ns, disposed);
      anomalyCheck.push(target, disposed);
      mediaCheck.archive(ns, disposed);
      linkOwnersExpected += rows.linkOwners.length;
      anomaliesExpected += rows.anomalies.length;
      await state.spool.add(rowKey(target.model, rows), disposed);
    }
    if (plan === null) throw new VerifyError("no-prelude");

    // I1 against the load report: every loaded namespace, and only those.
    const reported = new Map(
      options.loadReport.namespaces
        .filter((entry) => entry.kind === "contract" || entry.kind === "raw-only")
        .map((entry) => [entry.ns, entry.archive_documents]),
    );
    for (const ns of [...new Set([...reported.keys(), ...states.keys()])].sort()) {
      const archived = states.get(ns)?.documents ?? 0;
      if (reported.get(ns) !== archived) {
        i1.fail([{ ns, id: null, path: ns, kind: "count-load-report" }]);
      }
    }

    // I3 reads the register per namespace; without the table every expected
    // row is missing (I1 reports the table).
    const anomalyTable = (await presentCatalog(port, [plan.anomalies])).has(tableKey(plan.anomalies))
      ? plan.anomalies
      : null;
    money = new MoneyCheck({
      port,
      anomalies: anomalyTable,
      keyId,
      fail: (entry) => i3.fail([entry]),
    });

    // Pass 2: per namespace, counts, then the merge join.
    for (const ns of [...states.keys()].sort()) {
      const state = states.get(ns)!;
      const { target } = state;
      const model = target.model;
      // The loader's table name (pgName for raw-only); the rows keep the
      // model's own name, which toMongo checks.
      const parent: QualifiedTable = { schema: target.schema, table: target.table };
      const childTables = model.slots.flatMap((slot) =>
        slot.shape.kind === "children"
          ? [{ schema: target.schema, table: slot.shape.child.table }]
          : [],
      );
      const catalog = await presentCatalog(port, [parent, ...childTables]);
      const parentCatalog = catalog.get(tableKey(parent));

      // I1: the parent against the archive, every child against toPg.
      for (const table of [parent, ...childTables]) {
        const name = tableKey(table);
        const expected =
          table === parent ? state.documents : (state.expected.get(name) ?? 0);
        if (!catalog.has(name)) {
          if (expected > 0 || table === parent) {
            i1.fail([{ ns, id: null, path: name, kind: "table-missing" }]);
          }
          continue;
        }
        const count = await countRows(port, table);
        rowCounts[name] = count;
        if (count !== expected) {
          i1.fail([
            {
              ns,
              id: null,
              path: name,
              kind: table === parent ? "count-archive" : "count-toPg",
            },
          ]);
        }
      }

      let nsMoney: NamespaceMoney | null;
      try {
        nsMoney = await money.namespace(ns, model, (path) =>
          state.declared === null ? path : reportPath(state.declared, path),
        );
      } catch (error) {
        if (error instanceof MoneyLayoutError) throw new VerifyError("unsupported-layout", ns);
        throw error;
      }
      await mergeNamespace({
        state,
        port,
        parent,
        parentCatalog,
        childTables: childTables.filter((table) => catalog.has(tableKey(table))),
        catalog,
        idOf,
        keyId,
        i2,
        i7,
        money: nsMoney,
        onRebuilt: (rebuilt) => {
          targetCensus.push(ns, rebuilt);
          mediaCheck.target(ns, rebuilt);
        },
        onChecked: (same) => {
          checked += 1;
          if (same) equal += 1;
        },
      });
      nsMoney?.end();
    }
    await money.finish();
    await indexCheck!.finish(port, options.loadReport);
    orphanTotals = compareOrphans(archiveCensus.finish(), targetCensus.finish(), (entries) => orphans.fail(entries));
    anomalyTotals = await anomalyCheck.finish(port, anomalyTable, (entries) => anomalies.fail(entries));
    mediaReport = mediaCheck.finish(options.previousMedia ?? null, (entries) => media.fail(entries));

    // I1: the link-owner table and the anomaly register against toPg.
    for (const [table, expected] of [
      [plan.linkOwner, linkOwnersExpected],
      [plan.anomalies, anomaliesExpected],
    ] as const) {
      const name = tableKey(table);
      const catalog = await presentCatalog(port, [table]);
      if (!catalog.has(name)) {
        if (expected > 0) {
          i1.fail([{ ns: "*", id: null, path: name, kind: "table-missing" }]);
        }
        continue;
      }
      const count = await countRows(port, table);
      rowCounts[name] = count;
      if (count !== expected) {
        i1.fail([{ ns: "*", id: null, path: name, kind: "count-toPg" }]);
      }
    }

    // Frozen counts, last: the parent count(*) read again after every other
    // check, so a row written while the verify ran is a failure here.
    frozenTotals = compareFrozen(
      {
        loadReport: options.loadReport,
        archive: new Map([...states].map(([ns, state]) => [ns, state.documents])),
        seen,
        parents,
        start: startCounts,
        end: await countParents(port, parents),
        file: options.frozenCounts ?? null,
      },
      (entries) => frozen.fail(entries),
    );
  } finally {
    await Promise.allSettled([...states.values()].map((state) => state.spool.dispose()));
    await rm(spoolRoot, { recursive: true, force: true });
  }

  const checkOf = (id: CheckId, tally: Tally, extra: Partial<VerifyCheck> = {}): VerifyCheck => ({
    id,
    result: tally.failures === 0 ? "PASS" : "FAIL",
    reason: null,
    failures: tally.failures,
    ...extra,
    sample: tally.sample,
  });
  const sortedRows = Object.fromEntries(
    Object.entries(rowCounts).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
  );
  const checks: VerifyCheck[] = [
    checkOf("I1", i1, { rows: sortedRows }),
    checkOf("I2", i2),
    checkOf("I3", i3, { values: money?.values ?? 0 }),
    checkOf("I6", i6, { indexes: indexCheck?.indexes ?? 0, oracle: "archive-evaluator" }),
    checkOf("I7", i7),
    checkOf("orphans", orphans, {
      oracle: "census-evaluator",
      ...(orphanTotals === null ? {} : { totals: orphanTotals }),
    }),
    checkOf("anomalies", anomalies, {
      oracle: "census-evaluator",
      ...(anomalyTotals === null ? {} : { reconciliation: anomalyTotals }),
    }),
    checkOf("frozen-counts", frozen, frozenTotals === null ? {} : { frozen: frozenTotals }),
    checkOf("media", media, { gating: false, ...(mediaReport === null ? {} : { media: mediaReport }) }),
  ];
  return {
    version: 1,
    relation: RELATION_V1,
    result: checks.some((check) => check.result === "FAIL" && check.gating !== false) ? "FAIL" : "PASS",
    documents,
    checked,
    equal,
    excluded,
    system_skipped: systemSkipped,
    checks,
  };
}

interface MergeInput {
  readonly state: NamespaceState;
  readonly port: LoaderPort;
  readonly parent: QualifiedTable;
  readonly parentCatalog: CatalogTable | undefined;
  readonly childTables: readonly QualifiedTable[];
  readonly catalog: ReadonlyMap<string, CatalogTable>;
  readonly idOf: (raw: Uint8Array) => string | null;
  readonly keyId: (key: string) => string;
  readonly i2: Tally;
  readonly i7: Tally;
  /** I3 for this namespace; null when its model has no money cell. */
  readonly money: NamespaceMoney | null;
  /** Each document rebuilt from a parent row, matched to the archive or not. */
  readonly onRebuilt: (rebuilt: Uint8Array) => void;
  readonly onChecked: (equal: boolean) => void;
}

/**
 * The merge join of one namespace: the spooled archive in key order against
 * the parent rows in the same byte order, with each child table's rows
 * gathered by parent_id as the parents pass.
 */
async function mergeNamespace(input: MergeInput): Promise<void> {
  const { state, port, parent, parentCatalog, idOf, keyId, i2, i7, money } = input;
  const { target, declared } = state;
  const model = target.model;
  const ns = target.ns;
  const archive = new Peek(state.spool.sorted());

  const missing = (key: string, payload: Uint8Array) => {
    money?.archiveOnly(key, payload);
    let id: string | null;
    try {
      id = idOf(payload);
    } catch {
      id = null;
    }
    i7.fail([{ ns, id, path: "_id", kind: "missing" }]);
  };

  if (parentCatalog === undefined) {
    // No table: every archive document is missing (I1 already failed).
    for (let entry = await archive.take(); entry !== undefined; entry = await archive.take()) {
      missing(entry.key, entry.payload);
    }
    return;
  }

  const idShape = model.slots[0]?.shape;
  const idColumn = idShape?.kind === "id" ? idShape.column : null;
  if (input.childTables.length > 0 && (idShape?.kind !== "id" || idShape.tag !== null)) {
    // Children join on the id text alone, so a tagged key would need its own
    // order; no contract has both today, and a guess here could hide rows.
    throw new VerifyError("unsupported-layout", ns);
  }
  const parentRows = new Peek(
    scanTable(
      port,
      parent,
      parentCatalog.columns,
      parentCatalog.primaryKey,
      SCAN_BATCH,
    ),
  );
  const children = input.childTables.map((table) => ({
    table,
    rows: new Peek(
      scanTable(
        port,
        table,
        input.catalog.get(tableKey(table))!.columns,
        [PARENT_ID, ORDINAL],
        SCAN_BATCH,
      ),
    ),
  }));

  const orphan = (table: QualifiedTable, parentId: PgCell, cells: Readonly<Record<string, PgCell>>) => {
    money?.orphanChild(table.table, cells);
    i7.fail([
      {
        ns,
        id: keyId(`${tableKey(table)}\u0000${String(parentId)}`),
        path: tableKey(table),
        kind: "extra-child",
      },
    ]);
  };

  /** The child rows of one parent id, in ordinal order; orphans before it are reported. */
  const childrenOf = async (parentId: string | null): Promise<PgRow[]> => {
    const out: PgRow[] = [];
    for (const child of children) {
      for (;;) {
        const head = await child.rows.peek();
        if (head === undefined) break;
        const headId = head[PARENT_ID];
        const order =
          parentId === null || typeof headId !== "string"
            ? -1
            : compareKeys(headId, parentId);
        if (order > 0) break;
        await child.rows.take();
        if (order < 0) orphan(child.table, headId ?? null, head);
        else out.push({ table: child.table.table, cells: head });
      }
    }
    return out;
  };

  let previous: string | null = null;
  try {
    for (;;) {
      const a = await archive.peek();
      const row = await parentRows.peek();
      if (a === undefined && row === undefined) break;
      let rowKeyText: string | null = null;
      if (row !== undefined) {
        rowKeyText = rowKey(model, rowsOf({ table: model.table, cells: row }, []));
        if (previous !== null && compareKeys(previous, rowKeyText) > 0) {
          throw new VerifyError("order-mismatch", tableKey(parent));
        }
      }
      const order =
        a === undefined ? 1 : rowKeyText === null ? -1 : compareKeys(a.key, rowKeyText);
      if (order < 0) {
        await archive.take();
        missing(a!.key, a!.payload);
        continue;
      }
      await parentRows.take();
      previous = rowKeyText;
      const parentId = idColumn === null ? null : row![idColumn];
      const rowChildren = await childrenOf(typeof parentId === "string" ? parentId : null);
      if (order > 0) {
        money?.targetOnly(rowKeyText!, row!, rowChildren);
        i7.fail([{ ns, id: keyId(rowKeyText!), path: "_id", kind: "extra" }]);
        try {
          input.onRebuilt(toMongo(model, rowsOf({ table: model.table, cells: row! }, rowChildren)));
        } catch {
          // I7 already fails the row; one toMongo cannot rebuild is not counted.
        }
        continue;
      }
      await archive.take();
      const id = (() => {
        try {
          return idOf(a!.payload);
        } catch {
          return null;
        }
      })();
      money?.pair({
        key: a!.key,
        payload: a!.payload,
        idText: typeof parentId === "string" ? parentId : null,
        id,
        parent: row!,
        children: rowChildren,
      });
      let rebuilt: Uint8Array;
      try {
        rebuilt = toMongo(
          model,
          rowsOf({ table: model.table, cells: row! }, rowChildren),
        );
      } catch (error) {
        const path = pathOf(error);
        i2.fail([
          {
            ns,
            id,
            path: declared === null ? path : reportPath(declared, path),
            kind: `transform-error:${codeOf(error)}`,
          },
        ]);
        input.onChecked(false);
        continue;
      }
      input.onRebuilt(rebuilt);
      const result = equivalentV1(a!.payload, rebuilt);
      input.onChecked(result.equal);
      if (!result.equal) {
        i2.fail(
          result.diffs.slice(0, DIFF_CAP).map((diff) => ({
            ns,
            id,
            path: declared === null ? diff.path : reportPath(declared, diff.path),
            kind: diff.kind,
          })),
        );
      }
    }
    // Child rows after the last parent belong to no parent.
    await childrenOf(null);
  } finally {
    await archive.close();
    for (const child of children) await child.rows.close();
    await parentRows.close();
  }
}
