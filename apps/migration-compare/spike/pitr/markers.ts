// K15 (#3017): the writer of the S4 point-in-time restore spike, and the
// markers file it prints.
//
// Each marker is one transaction that mimics a bridge group the way
// src/point/select.ts relies on: one marker per transaction, in order, on
// one session, so marker k commits before marker k+1 starts. Like a row of
// sync.checkpoint_history, a marker records its seq, the WAL insert position
// before its write (lsn_before) and committed_at = now(), the transaction's
// START time. Unlike the bridge, it also records the clock_timestamp() of its
// last statement before COMMIT (commit_clock), and the writer reads
// clock_timestamp() again once COMMIT has returned (acked). The commit
// therefore lies in [commit_clock, acked], all on the server's clock, which
// is what the reader (./reader.ts) judges a restore target against.
//
// It runs against a scratch database only: it creates spike_pitr.markers and
// refuses a table that already holds rows. Output is value-free: seq numbers,
// LSNs and server times of synthetic rows.

import { setTimeout as delay } from "node:timers/promises";

import type { SqlQueryable } from "../../src/sql/session.ts";

export interface Marker {
  readonly seq: bigint;
  /** pg_lsn as Postgres prints it, read before the marker's write. */
  readonly lsnBefore: string;
  /** committed_at, the transaction's start, in epoch microseconds. */
  readonly startUs: bigint;
  /** clock_timestamp() at the last statement before COMMIT. */
  readonly commitClockUs: bigint;
  /** clock_timestamp() once COMMIT returned. */
  readonly ackedUs: bigint;
}

export type SpikeErrorCode =
  | "markers-not-empty"
  | "markers-invalid"
  | "markers-file-mismatch"
  | "seq-not-increasing"
  | "unexpected-selection"
  | "prompt-cancelled";

/** A value-free spike failure: the message is the code alone. */
export class SpikeError extends Error {
  // A plain field, not a parameter property, so Node's type stripping can run
  // this file directly.
  readonly code: SpikeErrorCode;

  constructor(code: SpikeErrorCode) {
    super(code);
    this.name = "SpikeError";
    this.code = code;
  }
}

export const MARKERS_SCHEMA = "spike-pitr-markers/v1";
/** The most markers one writer run commits. */
export const MAX_MARKERS = 100_000;

const SCHEMA_DDL = [
  "CREATE SCHEMA IF NOT EXISTS spike_pitr",
  `CREATE TABLE IF NOT EXISTS spike_pitr.markers (
     seq bigserial PRIMARY KEY,
     lsn_before pg_lsn NOT NULL,
     committed_at timestamptz NOT NULL DEFAULT now(),
     commit_clock timestamptz
   )`,
];

const US = (column: string) => `(extract(epoch FROM ${column}) * 1000000)::bigint`;

const INSERT = `INSERT INTO spike_pitr.markers (lsn_before) VALUES (pg_current_wal_insert_lsn())
  RETURNING seq, lsn_before::text AS lsn_before, ${US("committed_at")} AS start_us`;
const STAMP = `UPDATE spike_pitr.markers SET commit_clock = clock_timestamp() WHERE seq = $1
  RETURNING ${US("commit_clock")} AS commit_clock_us`;
const ACKED = `SELECT ${US("clock_timestamp()")} AS acked_us`;

function bigintOf(value: unknown, column: string): bigint {
  // The adapter contract makes every int8 a bigint.
  if (typeof value !== "bigint") throw new TypeError(`${column} is not an int8 bigint`);
  return value;
}

async function writeOne(session: SqlQueryable): Promise<Marker> {
  await session.query("BEGIN");
  let inserted: Record<string, unknown>;
  let stamped: Record<string, unknown>;
  try {
    inserted = (await session.query(INSERT)).rows[0] ?? {};
    const seq = bigintOf(inserted.seq, "seq");
    stamped = (await session.query(STAMP, [seq])).rows[0] ?? {};
    await session.query("COMMIT");
  } catch (error) {
    await session.query("ROLLBACK").catch(() => {});
    throw error;
  }
  const acked = (await session.query(ACKED)).rows[0] ?? {};
  if (typeof inserted.lsn_before !== "string") throw new TypeError("lsn_before is not text");
  return {
    seq: bigintOf(inserted.seq, "seq"),
    lsnBefore: inserted.lsn_before,
    startUs: bigintOf(inserted.start_us, "start_us"),
    commitClockUs: bigintOf(stamped.commit_clock_us, "commit_clock_us"),
    ackedUs: bigintOf(acked.acked_us, "acked_us"),
  };
}

export interface WriterOptions {
  readonly count: number;
  /** The pause after one marker's acknowledgement and before the next marker; 0 runs them back to back. */
  readonly gapMs: number;
  readonly sleep?: (ms: number) => Promise<void>;
  /** Called after each marker is acknowledged, before the gap. */
  readonly onMarker?: (marker: Marker) => Promise<void> | void;
}

/**
 * Creates spike_pitr.markers when missing and commits `count` markers on
 * `session`, which must be writable and used by nothing else. Refuses
 * (markers-not-empty) a table that already holds rows, so a markers file
 * always describes the whole table.
 */
export async function writeMarkers(session: SqlQueryable, options: WriterOptions): Promise<Marker[]> {
  const { count, gapMs } = options;
  if (!Number.isSafeInteger(count) || count < 1 || count > MAX_MARKERS) throw new RangeError("count out of range");
  if (!Number.isSafeInteger(gapMs) || gapMs < 0) throw new RangeError("gapMs out of range");
  const sleep = options.sleep ?? ((ms: number) => delay(ms).then(() => undefined));

  for (const statement of SCHEMA_DDL) await session.query(statement);
  const { rows } = await session.query<{ n: unknown }>("SELECT count(*) AS n FROM spike_pitr.markers");
  if (bigintOf(rows[0]?.n, "count") !== 0n) throw new SpikeError("markers-not-empty");

  const markers: Marker[] = [];
  for (let n = 0; n < count; n += 1) {
    if (n > 0 && gapMs > 0) await sleep(gapMs);
    const marker = await writeOne(session);
    const previous = markers.at(-1);
    if (previous !== undefined && marker.seq <= previous.seq) throw new SpikeError("seq-not-increasing");
    markers.push(marker);
    await options.onMarker?.(marker);
  }
  return markers;
}

/** The microseconds as an ISO 8601 UTC time with six fractional digits. */
export function isoOfMicros(us: bigint): string {
  const ms = us / 1000n;
  const micros = String(us % 1000n).padStart(3, "0");
  return new Date(Number(ms)).toISOString().replace(/Z$/, `${micros}Z`);
}

/**
 * The writer's output: one JSON line. `start` and `commit_clock` repeat the
 * microsecond fields as ISO times for the founder to type into the console;
 * parseMarkers does not read them.
 */
export function markersText(
  markers: readonly Marker[],
  fields: { readonly gapMs: number; readonly serverVersionNum: string },
): string {
  return JSON.stringify({
    schema: MARKERS_SCHEMA,
    server_version_num: fields.serverVersionNum,
    gap_ms: fields.gapMs,
    markers: markers.map((m) => ({
      seq: String(m.seq),
      lsn_before: m.lsnBefore,
      start: isoOfMicros(m.startUs),
      start_us: String(m.startUs),
      commit_clock: isoOfMicros(m.commitClockUs),
      commit_clock_us: String(m.commitClockUs),
      acked_us: String(m.ackedUs),
    })),
  });
}

const SEQ = /^[1-9][0-9]{0,18}$/;
const MICROS = /^[0-9]{1,19}$/;
const LSN = /^[0-9A-F]{1,8}\/[0-9A-F]{1,8}$/;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

function field(item: Record<string, unknown>, name: string, pattern: RegExp): string {
  const value = item[name];
  if (typeof value !== "string" || !pattern.test(value)) throw new SpikeError("markers-invalid");
  return value;
}

/**
 * The markers of a writer's output, or markers-invalid (naming nothing)
 * unless every marker is well formed and they are in commit order: seq
 * strictly increasing, start <= commit_clock <= acked, and each start at or
 * after the previous acknowledgement.
 */
export function parseMarkers(text: string): Marker[] {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new SpikeError("markers-invalid");
  }
  if (!isRecord(value) || value.schema !== MARKERS_SCHEMA) throw new SpikeError("markers-invalid");
  const items = value.markers;
  if (!Array.isArray(items) || items.length === 0 || items.length > MAX_MARKERS) {
    throw new SpikeError("markers-invalid");
  }
  const markers: Marker[] = [];
  for (const item of items) {
    if (!isRecord(item)) throw new SpikeError("markers-invalid");
    const marker: Marker = {
      seq: BigInt(field(item, "seq", SEQ)),
      lsnBefore: field(item, "lsn_before", LSN),
      startUs: BigInt(field(item, "start_us", MICROS)),
      commitClockUs: BigInt(field(item, "commit_clock_us", MICROS)),
      ackedUs: BigInt(field(item, "acked_us", MICROS)),
    };
    const previous = markers.at(-1);
    const ordered =
      marker.startUs <= marker.commitClockUs &&
      marker.commitClockUs <= marker.ackedUs &&
      (previous === undefined || (marker.seq > previous.seq && marker.startUs >= previous.ackedUs));
    if (!ordered) throw new SpikeError("markers-invalid");
    markers.push(marker);
  }
  return markers;
}
