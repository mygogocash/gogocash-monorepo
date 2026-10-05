// The raw-zone spike's report (#3019; zero-loss plan §7.2, decision 10).
//
// One value-free JSON document, raw-zone-spike/v1: how many groups the bridge
// applied while a recorded day was replayed, the apply latency percentiles of
// those groups, the Postgres growth (pg_database_size, the raw.docs relation
// and the WAL bytes between two pg_current_wal_insert_lsn() reads) and the
// oracle's counts. Backup growth is not measurable from inside the run: it
// is read from the PlanetScale console (A1.4 S8), so the report names that
// source and leaves the number null.
//
// The status is the harness's own: PASS only when the bridge applied the
// whole replay, is still STREAMING, and raw.docs equals the source at the
// last committed group. Whether the zone is adopted is decision 10, the
// founder's: the report states whether apply p99 is under 1 s as a fact, and
// never fails a run for it.
//
// Value safety. Every field is a number, a boolean, null or a string of a
// fixed shape (the schema, a status, an ISO time, a bridge state, a code).
// assertSpikeReportValueFree checks the exact key set and every leaf before
// the report is written, and its refusals name the key path only.

export const SPIKE_SCHEMA = "raw-zone-spike/v1";

/** Decision 10's latency criterion (plan §7.2): apply p99 < 1 s. */
export const APPLY_P99_LIMIT_MS = 1000;

/** The bridge's code shape (src/main.ts CODE): no spaces, quotes or @. */
const CODE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const STATES = new Set(["STREAMING", "HALTED", "RESEED_REQUIRED"]);

export class SpikeReportError extends Error {
  /** The key path of the refused field, for example `oracle.missing`. */
  readonly path: string;

  constructor(path: string, rule: string) {
    super(`raw-zone-spike report: ${path === "" ? "the report" : path} ${rule} (value not echoed)`);
    this.name = "SpikeReportError";
    this.path = path;
  }
}

function sample(value: number): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
    throw new RangeError("a latency sample must be a finite, non-negative number of ms");
  }
  return value;
}

/**
 * The nearest-rank percentile: the smallest sample with at least p% of the
 * samples at or below it, `sorted[ceil(p / 100 * n) - 1]`. Always one of the
 * samples, never interpolated. Null for no samples; a RangeError for p
 * outside (0, 100] or a sample that is not a finite, non-negative number.
 */
export function percentile(samples: readonly number[], p: number): number | null {
  if (!Number.isFinite(p) || p <= 0 || p > 100) throw new RangeError("p must be in (0, 100]");
  const sorted = samples.map(sample).sort((a, b) => a - b);
  if (sorted.length === 0) return null;
  return sorted[Math.ceil((p / 100) * sorted.length) - 1]!;
}

export interface LatencySummary {
  readonly p50: number | null;
  readonly p95: number | null;
  readonly p99: number | null;
  readonly max: number | null;
  readonly mean: number | null;
}

/** Milliseconds kept to the microsecond: finer digits are timer noise. */
const ms = (value: number) => Math.round(value * 1000) / 1000;

export function latencySummary(samples: readonly number[]): LatencySummary {
  if (samples.length === 0) return { p50: null, p95: null, p99: null, max: null, mean: null };
  const at = (p: number) => ms(percentile(samples, p)!);
  return {
    p50: at(50),
    p95: at(95),
    p99: at(99),
    max: at(100),
    mean: ms(samples.reduce((sum, value) => sum + value, 0) / samples.length),
  };
}

/** One Postgres reading: pg_database_size and pg_total_relation_size('raw.docs'), in bytes. */
export interface PgSample {
  readonly databaseSize: number;
  readonly rawDocsBytes: number;
}

/** What one run measured; null where the run stopped before measuring it. */
export interface SpikeMeasurements {
  readonly input: {
    readonly seedArchiveBytes: number;
    readonly oplogBytes: number;
    /** BSON documents in the oplog slice. */
    readonly oplogEntries: number;
    /** Contracts in the registry's directory: their namespaces get typed rows too. */
    readonly contracts: number;
  };
  /** The documents seeded into raw.docs at T0. */
  readonly seed: { readonly collections: number; readonly documents: number } | null;
  /** One apply duration per replayed group, in ms. */
  readonly applyMs: readonly number[];
  /** Before: after the seed, before the replay. After: once the bridge stopped. */
  readonly pg: { readonly before: PgSample; readonly after: PgSample; readonly walBytes: number } | null;
  readonly bridge: {
    readonly initExit: number | null;
    readonly runExit: number | null;
    /** sync.checkpoint.state once the bridge stopped. */
    readonly state: string | null;
    readonly reason: string | null;
    /** The group of the harness's end marker was committed. */
    readonly endReached: boolean;
  };
  readonly oracle: {
    readonly collections: number;
    readonly compared: number;
    readonly diffs: number;
    readonly missing: number;
    readonly extra: number;
  } | null;
  readonly elapsedMs: { readonly replay: number | null; readonly total: number };
  /** The code of a step that failed before the end, when one did. */
  readonly failure?: string | null;
}

export interface RawZoneSpikeReport {
  readonly schema: typeof SPIKE_SCHEMA;
  readonly status: "PASS" | "FAIL";
  readonly failure: string | null;
  readonly generated_at: string;
  readonly input: {
    readonly seed_archive_bytes: number;
    readonly oplog_bytes: number;
    readonly oplog_entries: number;
    readonly contracts: number;
  };
  readonly seed: { readonly collections: number; readonly documents: number } | null;
  readonly groups: number;
  readonly apply_ms: LatencySummary;
  readonly apply_p99_under_1s: boolean | null;
  readonly pg: {
    readonly database_size_before: number;
    readonly database_size_after: number;
    readonly database_size_delta: number;
    readonly raw_docs_bytes_before: number;
    readonly raw_docs_bytes_after: number;
    readonly raw_docs_bytes_delta: number;
    readonly wal_bytes: number;
    readonly wal_bytes_per_group: number | null;
  } | null;
  readonly backup_growth: { readonly source: "planetscale-console-s8"; readonly bytes: null };
  readonly bridge: {
    readonly init_exit: number | null;
    readonly run_exit: number | null;
    readonly state: string | null;
    readonly reason: string | null;
    readonly end_reached: boolean;
  };
  readonly oracle: {
    readonly collections: number;
    readonly compared: number;
    readonly diffs: number;
    readonly missing: number;
    readonly extra: number;
  } | null;
  readonly elapsed_ms: { readonly replay: number | null; readonly total: number };
}

function code(value: string | null | undefined, path: string): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value !== "string" || !CODE.test(value)) throw new SpikeReportError(path, "is not a code");
  return value;
}

/** The first broken invariant, or null for a complete, exact replay. */
function failureOf(m: SpikeMeasurements, failure: string | null): string | null {
  if (failure !== null) return failure;
  if (m.bridge.initExit !== 0 || m.bridge.runExit !== 0 || m.bridge.state !== "STREAMING") return "bridge-halted";
  if (!m.bridge.endReached) return "end-not-reached";
  if (m.oracle === null) return "oracle-not-run";
  if (m.oracle.diffs > 0 || m.oracle.missing > 0 || m.oracle.extra > 0) return "oracle-mismatch";
  if (m.applyMs.length === 0) return "no-groups";
  return null;
}

/** Builds and checks the report; throws SpikeReportError for a code that is not a code. */
export function buildSpikeReport(m: SpikeMeasurements, now: Date): RawZoneSpikeReport {
  const failure = failureOf(m, code(m.failure, "failure"));
  const apply = latencySummary(m.applyMs);
  const groups = m.applyMs.length;
  const report: RawZoneSpikeReport = {
    schema: SPIKE_SCHEMA,
    status: failure === null ? "PASS" : "FAIL",
    failure,
    generated_at: now.toISOString(),
    input: {
      seed_archive_bytes: m.input.seedArchiveBytes,
      oplog_bytes: m.input.oplogBytes,
      oplog_entries: m.input.oplogEntries,
      contracts: m.input.contracts,
    },
    seed: m.seed === null ? null : { collections: m.seed.collections, documents: m.seed.documents },
    groups,
    apply_ms: apply,
    apply_p99_under_1s: apply.p99 === null ? null : apply.p99 < APPLY_P99_LIMIT_MS,
    pg:
      m.pg === null
        ? null
        : {
            database_size_before: m.pg.before.databaseSize,
            database_size_after: m.pg.after.databaseSize,
            database_size_delta: m.pg.after.databaseSize - m.pg.before.databaseSize,
            raw_docs_bytes_before: m.pg.before.rawDocsBytes,
            raw_docs_bytes_after: m.pg.after.rawDocsBytes,
            raw_docs_bytes_delta: m.pg.after.rawDocsBytes - m.pg.before.rawDocsBytes,
            wal_bytes: m.pg.walBytes,
            wal_bytes_per_group: groups === 0 ? null : Math.round(m.pg.walBytes / groups),
          },
    backup_growth: { source: "planetscale-console-s8", bytes: null },
    bridge: {
      init_exit: m.bridge.initExit,
      run_exit: m.bridge.runExit,
      state: m.bridge.state,
      reason: code(m.bridge.reason, "bridge.reason"),
      end_reached: m.bridge.endReached,
    },
    oracle: m.oracle === null ? null : { ...m.oracle },
    elapsed_ms: { replay: m.elapsedMs.replay === null ? null : Math.round(m.elapsedMs.replay), total: Math.round(m.elapsedMs.total) },
  };
  assertSpikeReportValueFree(report);
  return report;
}

// ------------------------------------------------------------------ value-free check

type Leaf =
  | "schema"
  | "status"
  | "iso"
  | "code?"
  | "state?"
  | "source"
  | "null"
  | "bool"
  | "bool?"
  | "count"
  | "count?"
  | "ms?"
  | "signed"
  | "exit?";
interface Spec {
  readonly [key: string]: Leaf | Spec | { readonly nullable: Spec };
}

const COUNTS = (...keys: string[]): Spec => Object.fromEntries(keys.map((key) => [key, "count"]));

const SPEC: Spec = {
  schema: "schema",
  status: "status",
  failure: "code?",
  generated_at: "iso",
  input: COUNTS("seed_archive_bytes", "oplog_bytes", "oplog_entries", "contracts"),
  seed: { nullable: COUNTS("collections", "documents") },
  groups: "count",
  apply_ms: { p50: "ms?", p95: "ms?", p99: "ms?", max: "ms?", mean: "ms?" },
  apply_p99_under_1s: "bool?",
  pg: {
    nullable: {
      database_size_before: "count",
      database_size_after: "count",
      database_size_delta: "signed",
      raw_docs_bytes_before: "count",
      raw_docs_bytes_after: "count",
      raw_docs_bytes_delta: "signed",
      wal_bytes: "count",
      wal_bytes_per_group: "count?",
    },
  },
  backup_growth: { source: "source", bytes: "null" },
  bridge: { init_exit: "exit?", run_exit: "exit?", state: "state?", reason: "code?", end_reached: "bool" },
  oracle: { nullable: COUNTS("collections", "compared", "diffs", "missing", "extra") },
  elapsed_ms: { replay: "ms?", total: "count" },
};

const isCount = (value: unknown) => typeof value === "number" && Number.isSafeInteger(value) && value >= 0;

function leafOk(leaf: Leaf, value: unknown): boolean {
  const optional = leaf.endsWith("?");
  if (optional && value === null) return true;
  switch (leaf) {
    case "schema":
      return value === SPIKE_SCHEMA;
    case "status":
      return value === "PASS" || value === "FAIL";
    case "iso":
      return typeof value === "string" && ISO.test(value);
    case "code?":
      return typeof value === "string" && CODE.test(value);
    case "state?":
      return typeof value === "string" && STATES.has(value);
    case "source":
      return value === "planetscale-console-s8";
    case "null":
      return value === null;
    case "bool":
    case "bool?":
      return typeof value === "boolean";
    case "count":
    case "count?":
      return isCount(value);
    case "ms?":
      return typeof value === "number" && Number.isFinite(value) && value >= 0;
    case "signed":
      return typeof value === "number" && Number.isSafeInteger(value);
    case "exit?":
      return typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= 255;
  }
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

function check(spec: Spec, value: unknown, path: string): void {
  if (!isRecord(value)) throw new SpikeReportError(path, "is not an object");
  const expected = Object.keys(spec);
  for (const key of Object.keys(value)) {
    if (!Object.hasOwn(spec, key)) throw new SpikeReportError(path === "" ? key : `${path}.${key}`, "is not a report key");
  }
  for (const key of expected) {
    const at = path === "" ? key : `${path}.${key}`;
    if (!Object.hasOwn(value, key)) throw new SpikeReportError(at, "is missing");
    const rule = spec[key]!;
    const inner = value[key];
    if (typeof rule === "string") {
      if (!leafOk(rule, inner)) throw new SpikeReportError(at, `is not a valid ${rule.replace("?", "")}`);
    } else if ("nullable" in rule && isRecord(rule.nullable) && Object.keys(rule).length === 1) {
      if (inner !== null) check(rule.nullable as Spec, inner, at);
    } else {
      check(rule as Spec, inner, at);
    }
  }
}

/**
 * Refuses anything but a raw-zone-spike/v1 report: the exact key set, and
 * every leaf of its fixed shape. A SpikeReportError names the key path only.
 */
export function assertSpikeReportValueFree(report: unknown): asserts report is RawZoneSpikeReport {
  check(SPEC, report, "");
}
