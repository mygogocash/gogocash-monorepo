// The S4/S5 point-in-time restore spike harness (#3017 K15) on PGlite and
// recording fakes: the writer's marker transactions, the reader's verdict for
// restore targets at, before and after a commit, the branch-ready timer, the
// hidden prompt and the CLI's refusals.
//
// PGlite has one session, so the restored branch is stood in for by the
// local snapshot provider over a session that hides every marker after the
// restored one inside the point's transaction, undone by the provider's
// ROLLBACK (as test/main-pglite.test.ts does for the history). The real
// two-session snapshot import runs on postgres:17 in
// test/pg/spike-pitr.pg.test.ts. Synthetic data only; no test reaches a
// network service.

import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { after, before, test } from "node:test";

import { localSnapshotProvider } from "../src/point/local-snapshot.ts";
import type { ComparePoint } from "../src/point/select.ts";
import { SqlError, type PgConnection, type SqlParam } from "../src/sql/session.ts";
import { isoOfMicros, markersText, parseMarkers, SpikeError, writeMarkers, type Marker } from "../spike/pitr/markers.ts";
import { promptHidden, type PromptInput } from "../spike/pitr/prompt.ts";
import { judgeRestore, parseTarget, readRestored } from "../spike/pitr/reader.ts";
import { SPIKE_EXIT, spikeMain, type SpikeDeps } from "../spike/pitr/spike-pitr.ts";
import { timeUntilReady } from "../spike/pitr/timer.ts";
import { pgliteConnection } from "./support/pglite.ts";

type Conn = Awaited<ReturnType<typeof pgliteConnection>>;

const SNAPSHOT = "00000003-0000001B-1";
// The guard accepts it; no test connects to it (connect is PGlite or a fake).
const PG_URL = "postgres://u:SENTINEL_PW@SENTINELHOST.invalid:5432/db?sslmode=verify-full";

let dir: string;
before(() => {
  dir = mkdtempSync(join(tmpdir(), "spike-pitr-"));
});
after(() => rmSync(dir, { recursive: true, force: true }));

// --- Synthetic markers: exact microseconds, no clock ------------------------

// 2026-10-04T00:00:00Z in microseconds.
const BASE_US = 1_791_072_000_000_000n;

/** Marker n starts at n ms, reads its commit clock 100 us later and is acked 100 us after that. */
function marker(n: number): Marker {
  const startUs = BASE_US + BigInt(n) * 1_000n;
  return {
    seq: BigInt(n),
    lsnBefore: `0/${(n * 0x100).toString(16).toUpperCase()}`,
    startUs,
    commitClockUs: startUs + 100n,
    ackedUs: startUs + 200n,
  };
}
const M = [marker(1), marker(2), marker(3)] as const;
const restoredOf = (m: Marker | null) => (m === null ? null : { seq: m.seq, startUs: m.startUs });

test("isoOfMicros and parseTarget round-trip a UTC time to the microsecond and refuse anything looser", () => {
  assert.equal(isoOfMicros(BASE_US + 1_234_567n), "2026-10-04T00:00:01.234567Z");
  assert.equal(isoOfMicros(BASE_US), "2026-10-04T00:00:00.000000Z");
  for (const us of [BASE_US, BASE_US + 1n, BASE_US + 999_999n, M[2].ackedUs]) {
    assert.equal(parseTarget(isoOfMicros(us)), us);
  }
  assert.equal(parseTarget("2026-10-04T00:00:01Z"), BASE_US + 1_000_000n);
  assert.equal(parseTarget("2026-10-04T00:00:01.5Z"), BASE_US + 1_500_000n);
  for (const text of [
    "",
    "2026-10-04 00:00:01Z",
    "2026-10-04T00:00:01",
    "2026-10-04T00:00:01+07:00",
    "2026-10-04T00:00:01.1234567Z",
    "2026-02-30T00:00:00Z",
    "2026-10-04T24:00:00Z",
    "1791072000000000",
  ]) {
    assert.equal(parseTarget(text), null, text);
  }
});

test("the reader's verdict: a target after a commit, at the compare target and just before the next commit expects that group", () => {
  // After commit 2 and before marker 3 starts.
  const afterCommit = judgeRestore(M, M[1].ackedUs, restoredOf(M[1]));
  assert.deepEqual(afterCommit, {
    schema: "spike-pitr-reader/v1",
    target: isoOfMicros(M[1].ackedUs),
    target_us: String(M[1].ackedUs),
    restored_seq: "2",
    expected_seq: "2",
    verdict: "MATCH",
    included_at_target: true,
    nearest_commit_seq: "2",
    gap_to_nearest_commit_us: "100",
    nearest_commit_window_us: "100",
    compare_target: isoOfMicros(M[2].startUs),
    compare_target_us: String(M[2].startUs),
    target_minus_compare_target_us: "-800",
  });

  // The target the compare itself restores to for group 2: marker 3's start.
  const atCompareTarget = judgeRestore(M, M[2].startUs, restoredOf(M[1]));
  assert.equal(atCompareTarget.verdict, "MATCH");
  assert.equal(atCompareTarget.expected_seq, "2");
  assert.equal(atCompareTarget.target_minus_compare_target_us, "0");

  // One microsecond before commit 3: group 3 is not in, and is the nearest commit.
  const beforeNext = judgeRestore(M, M[2].commitClockUs - 1n, restoredOf(M[1]));
  assert.equal(beforeNext.verdict, "MATCH");
  assert.equal(beforeNext.expected_seq, "2");
  assert.equal(beforeNext.nearest_commit_seq, "3");
  assert.equal(beforeNext.gap_to_nearest_commit_us, "-1");
  assert.equal(beforeNext.included_at_target, false);
});

test("the reader's verdict: a restore holding a commit after the target, or missing one before it, is MISMATCH", () => {
  // One microsecond before commit 2, the restore holds group 2.
  const early = judgeRestore(M, M[1].commitClockUs - 1n, restoredOf(M[1]));
  assert.equal(early.expected_seq, "1");
  assert.equal(early.verdict, "MISMATCH");
  assert.equal(early.nearest_commit_seq, "2");
  assert.equal(early.gap_to_nearest_commit_us, "-1");
  assert.equal(early.included_at_target, true);

  // After commit 3 was acknowledged, the restore stops at group 2.
  const late = judgeRestore(M, M[2].ackedUs, restoredOf(M[1]));
  assert.equal(late.expected_seq, "3");
  assert.equal(late.verdict, "MISMATCH");
  assert.equal(late.included_at_target, false);
  // No marker after the last one, so the compare would wait: no compare target.
  assert.equal(late.compare_target, null);
  assert.equal(late.compare_target_us, null);
  assert.equal(late.target_minus_compare_target_us, null);
});

test("the reader's verdict: a target at a commit, inside its [commit_clock, acked) interval, is UNCERTAIN either way", () => {
  for (const restored of [M[1], M[0]]) {
    const report = judgeRestore(M, M[1].commitClockUs, restoredOf(restored));
    assert.equal(report.expected_seq, "2");
    assert.equal(report.verdict, "UNCERTAIN", `restored ${restored.seq}`);
    assert.equal(report.nearest_commit_seq, "2");
    assert.equal(report.gap_to_nearest_commit_us, "0");
    assert.equal(report.included_at_target, restored === M[1]);
  }
  // Group 3 committed after the target for certain, so holding it is wrong.
  assert.equal(judgeRestore(M, M[1].commitClockUs, restoredOf(M[2])).verdict, "MISMATCH");
  // At the acknowledgement the commit is certain.
  assert.equal(judgeRestore(M, M[1].ackedUs - 1n, restoredOf(M[0])).verdict, "UNCERTAIN");
  assert.equal(judgeRestore(M, M[1].ackedUs, restoredOf(M[0])).verdict, "MISMATCH");
});

test("the reader's verdict: a target before the first commit expects an empty table", () => {
  const empty = judgeRestore(M, M[0].commitClockUs - 1n, null);
  assert.equal(empty.expected_seq, null);
  assert.equal(empty.restored_seq, null);
  assert.equal(empty.verdict, "MATCH");
  assert.equal(empty.included_at_target, false);
  assert.equal(empty.compare_target, null);
  assert.equal(judgeRestore(M, M[0].commitClockUs - 1n, restoredOf(M[0])).verdict, "MISMATCH");
});

test("a restored row the markers file does not describe is refused as markers-file-mismatch", () => {
  for (const restored of [
    { seq: 4n, startUs: M[2].startUs + 1_000n },
    { seq: 2n, startUs: M[1].startUs + 1n },
  ]) {
    assert.throws(
      () => judgeRestore(M, M[1].ackedUs, restored),
      (error) => error instanceof SpikeError && error.code === "markers-file-mismatch",
    );
  }
});

test("the markers file round-trips, and an altered one is refused as markers-invalid", () => {
  const text = markersText(M, { gapMs: 0, serverVersionNum: "170005" });
  const parsed = JSON.parse(text);
  assert.equal(parsed.schema, "spike-pitr-markers/v1");
  assert.equal(parsed.server_version_num, "170005");
  assert.equal(parsed.gap_ms, 0);
  assert.equal(parsed.markers[1].start, isoOfMicros(M[1].startUs));
  assert.equal(parsed.markers[1].commit_clock, isoOfMicros(M[1].commitClockUs));
  assert.deepEqual(parseMarkers(text), [...M]);

  const altered = (edit: (value: { schema: string; markers: Record<string, unknown>[] }) => void) => {
    const value = JSON.parse(text);
    edit(value);
    return JSON.stringify(value);
  };
  for (const bad of [
    "not json",
    "[]",
    altered((v) => {
      v.schema = "spike-pitr-markers/v2";
    }),
    altered((v) => {
      v.markers = [];
    }),
    altered((v) => {
      v.markers[1]!.seq = "1";
    }),
    altered((v) => {
      v.markers[1]!.seq = "x";
    }),
    altered((v) => {
      v.markers[1]!.commit_clock_us = String(M[1].startUs - 1n);
    }),
    altered((v) => {
      v.markers[1]!.acked_us = String(M[1].commitClockUs - 1n);
    }),
    altered((v) => {
      v.markers[2]!.start_us = String(M[1].ackedUs - 1n);
    }),
    altered((v) => {
      v.markers[0]!.lsn_before = "0/zz";
    }),
    altered((v) => {
      delete v.markers[0]!.acked_us;
    }),
  ]) {
    assert.throws(
      () => parseMarkers(bad),
      (error) => error instanceof SpikeError && error.code === "markers-invalid",
    );
  }
});

// --- The writer on PGlite ---------------------------------------------------

function assertOrdered(markers: readonly Marker[]): void {
  for (const [n, m] of markers.entries()) {
    assert.ok(m.startUs <= m.commitClockUs, `marker ${n}: commit clock before its start`);
    assert.ok(m.commitClockUs <= m.ackedUs, `marker ${n}: acknowledged before its commit clock`);
    const next = markers[n + 1];
    if (next === undefined) continue;
    assert.ok(next.seq > m.seq, `marker ${n + 1}: seq not strictly increasing`);
    assert.ok(next.startUs >= m.ackedUs, `marker ${n + 1}: started before the previous commit was acknowledged`);
  }
}

test("the writer commits markers back to back with strictly increasing seq and recorded commit times", async () => {
  const conn = await pgliteConnection();
  try {
    const seen: bigint[] = [];
    const markers = await writeMarkers(conn, { count: 5, gapMs: 0, onMarker: (m) => void seen.push(m.seq) });
    assert.deepEqual(
      markers.map((m) => m.seq),
      [1n, 2n, 3n, 4n, 5n],
    );
    assert.deepEqual(seen, [1n, 2n, 3n, 4n, 5n]);
    assertOrdered(markers);
    assert.deepEqual(parseMarkers(markersText(markers, { gapMs: 0, serverVersionNum: "170005" })), markers);

    // The rows hold the same seq, start and commit clock; committed_at is the
    // transaction's start, as in sync.checkpoint_history.
    const { rows } = await conn.query<{ seq: bigint; start_us: bigint; commit_clock_us: bigint }>(
      `SELECT seq, (extract(epoch FROM committed_at) * 1000000)::bigint AS start_us,
              (extract(epoch FROM commit_clock) * 1000000)::bigint AS commit_clock_us
         FROM spike_pitr.markers ORDER BY seq`,
    );
    assert.deepEqual(
      rows.map((row) => [row.seq, row.start_us, row.commit_clock_us]),
      markers.map((m) => [m.seq, m.startUs, m.commitClockUs]),
    );

    // A scratch database already holding markers is refused.
    await assert.rejects(
      writeMarkers(conn, { count: 1, gapMs: 0 }),
      (error) => error instanceof SpikeError && error.code === "markers-not-empty",
    );
  } finally {
    await conn.end();
  }
});

test("the writer sleeps the configured gap between markers, never after the last", async () => {
  const conn = await pgliteConnection();
  try {
    const sleeps: number[] = [];
    const markers = await writeMarkers(conn, {
      count: 3,
      gapMs: 250,
      sleep: async (ms) => {
        sleeps.push(ms);
      },
    });
    assert.equal(markers.length, 3);
    assert.deepEqual(sleeps, [250, 250]);
  } finally {
    await conn.end();
  }
});

// --- The reader against the local snapshot stand-in, on PGlite --------------

/** The restored branch as of group `seq`: a local snapshot whose import hides every later marker. */
function restoredAt(conn: Conn, seq: bigint) {
  return localSnapshotProvider({
    snapshotId: SNAPSHOT,
    async connect(): Promise<PgConnection> {
      return {
        query<Row extends Record<string, unknown>>(text: string, params?: readonly SqlParam[]) {
          if (text === "BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY") return conn.query<Row>("BEGIN");
          if (text === `SET TRANSACTION SNAPSHOT '${SNAPSHOT}'`) {
            return conn.query<Row>("DELETE FROM spike_pitr.markers WHERE seq > $1", [seq]);
          }
          return conn.query<Row>(text, params);
        },
        // One shared database: the test ends it.
        end: async () => {},
      };
    },
  });
}

/** The local provider ignores the point; this one names the group restored. */
function pointOf(markers: readonly Marker[], index: number): ComparePoint {
  const at = markers[index]!;
  const next = markers[index + 1]!;
  return {
    t0Key: 0n,
    expectedSeq: at.seq,
    nextSeq: next.seq,
    nextLsnBefore: next.lsnBefore,
    notBeforeUs: at.startUs,
    beforeUs: next.startUs,
    targetUs: next.startUs,
  };
}

test("the reader's verdict is right for targets at, before and after a commit, against the local snapshot stand-in", async () => {
  const conn = await pgliteConnection();
  try {
    // A gap, because PGlite's clock has millisecond resolution.
    const markers = await writeMarkers(conn, { count: 5, gapMs: 3 });
    assertOrdered(markers);
    const [m2, m3, m4] = [markers[1]!, markers[2]!, markers[3]!];

    const opened = await restoredAt(conn, m3.seq).open(pointOf(markers, 2));
    let restored: Awaited<ReturnType<typeof readRestored>>;
    try {
      restored = await readRestored(opened.session);
    } finally {
      await opened.close();
    }
    assert.deepEqual(restored, { seq: m3.seq, startUs: m3.startUs });
    const verdictAt = (targetUs: bigint) => judgeRestore(markers, targetUs, restored).verdict;

    // After commit 3 (acknowledged) and at the compare's own target for group 3.
    assert.equal(verdictAt(m3.ackedUs), "MATCH");
    // PGlite's clock has millisecond resolution, so marker 4 can start and
    // commit in the same millisecond. Its commit clock then equals the target
    // and marker 4 counts as at or before it: UNCERTAIN while its
    // acknowledgement is later, MISMATCH when that ties too.
    const atOwnTarget =
      m4.commitClockUs > m4.startUs ? "MATCH" : m4.startUs < m4.ackedUs ? "UNCERTAIN" : "MISMATCH";
    assert.equal(verdictAt(m4.startUs), atOwnTarget);
    // Before commit 3: the stand-in holds a commit after the target.
    assert.equal(verdictAt(m2.ackedUs), "MISMATCH");
    // At commit 3: certain only when the commit clock and acknowledgement coincide.
    assert.equal(verdictAt(m3.commitClockUs), m3.commitClockUs < m3.ackedUs ? "UNCERTAIN" : "MATCH");
    // After commit 4: the stand-in is missing a commit before the target.
    assert.equal(verdictAt(m4.ackedUs), "MISMATCH");

    // close() rolled the hiding back.
    const { rows } = await conn.query<{ n: bigint }>("SELECT count(*) AS n FROM spike_pitr.markers");
    assert.equal(rows[0]!.n, 5n);
  } finally {
    await conn.end();
  }
});

// --- The S5 timer -----------------------------------------------------------

function fakeClock() {
  let now = 0;
  return {
    nowMs: () => now,
    sleep: async (ms: number) => {
      now += ms;
    },
  };
}

test("the timer polls connect until a session runs a statement, and reports the milliseconds", async () => {
  const clock = fakeClock();
  const log: string[] = [];
  let attempts = 0;
  const result = await timeUntilReady(
    {
      ...clock,
      async connect() {
        attempts += 1;
        if (attempts < 3) throw new SqlError("57P03");
        return {
          async query() {
            log.push("query");
            return { rows: [], rowCount: 0 };
          },
          async end() {
            log.push("end");
          },
        };
      },
    },
    { intervalMs: 1_000, timeoutMs: 60_000 },
  );
  assert.deepEqual(result, { ready: true, elapsed_ms: 2_000, attempts: 3, last_error: "sql-error 57P03" });
  assert.deepEqual(log, ["query", "end"]);
});

test("the timer gives up at its timeout, naming only the last error's SQLSTATE", async () => {
  const clock = fakeClock();
  const result = await timeUntilReady(
    {
      ...clock,
      async connect(): Promise<PgConnection> {
        throw new Error("SENTINEL connection refused at postgres://u:pw@host");
      },
    },
    { intervalMs: 1_000, timeoutMs: 2_500 },
  );
  assert.deepEqual(result, { ready: false, elapsed_ms: 2_000, attempts: 3, last_error: "connect-failed" });
});

// --- The hidden prompt ------------------------------------------------------

function tty(): PromptInput & PassThrough & { readonly modes: boolean[] } {
  const input = new PassThrough() as PassThrough & { isTTY: boolean; modes: boolean[]; setRawMode(mode: boolean): void };
  input.isTTY = true;
  input.modes = [];
  input.setRawMode = (mode: boolean) => {
    input.modes.push(mode);
  };
  return input;
}

function sink() {
  const output = new PassThrough();
  let text = "";
  output.on("data", (chunk: Buffer) => {
    text += chunk.toString("utf8");
  });
  return { output, text: () => text };
}

test("the hidden prompt reads a line from a terminal in raw mode and never echoes it", async () => {
  const input = tty();
  const out = sink();
  const pending = promptHidden("connection string (hidden)", input, out.output);
  input.write("postgres://u:SENTINEL_PW@h/d");
  input.write("b\u007f?sslmode=verify-full\r");
  assert.equal(await pending, "postgres://u:SENTINEL_PW@h/d?sslmode=verify-full");
  assert.deepEqual(input.modes, [true, false]);
  assert.equal(out.text(), "connection string (hidden): \n");

  const cancelled = tty();
  const pendingCancel = promptHidden("x", cancelled, sink().output);
  cancelled.write("SENTINEL\u0003");
  await assert.rejects(pendingCancel, (error) => error instanceof SpikeError && error.code === "prompt-cancelled");
  assert.deepEqual(cancelled.modes, [true, false]);
});

test("the hidden prompt reads the first line of a pipe, printing nothing", async () => {
  const input = new PassThrough();
  const out = sink();
  const pending = promptHidden("x", input, out.output);
  input.end("postgres://u:SENTINEL_PW@h/d?sslmode=verify-full\r\nsecond line\n");
  assert.equal(await pending, "postgres://u:SENTINEL_PW@h/d?sslmode=verify-full");
  assert.equal(out.text(), "");

  const unterminated = new PassThrough();
  const last = promptHidden("x", unterminated, sink().output);
  unterminated.end("only");
  assert.equal(await last, "only");
});

// --- The CLI ----------------------------------------------------------------

interface CliRun {
  readonly code: number;
  readonly stdout: string[];
  readonly stderr: string[];
  readonly prompts: number;
  readonly connects: { readonly url: string; readonly readOnly: boolean }[];
}

async function cli(
  argv: readonly string[],
  options: {
    readonly secret?: string;
    readonly env?: Record<string, string | undefined>;
    readonly connect?: (readOnly: boolean) => Promise<PgConnection>;
  } = {},
): Promise<CliRun> {
  const stdout: string[] = [];
  const stderr: string[] = [];
  const connects: { url: string; readOnly: boolean }[] = [];
  let prompts = 0;
  const clock = fakeClock();
  const deps: SpikeDeps = {
    env: options.env ?? {},
    stdout: (line) => stdout.push(line),
    stderr: (line) => stderr.push(line),
    async readSecret() {
      prompts += 1;
      return options.secret ?? PG_URL;
    },
    async connect(url, { readOnly }) {
      connects.push({ url, readOnly });
      if (options.connect === undefined) throw new SqlError(null);
      return options.connect(readOnly);
    },
    ...clock,
  };
  const code = await spikeMain(argv, deps);
  const text = [...stdout, ...stderr].join("\n");
  assert.ok(!text.includes("SENTINEL"), "the output echoed the connection string");
  assert.ok(!text.includes(dir), "the output named a path");
  return { code, stdout, stderr, prompts, connects };
}

/** A PGlite session that main may end: the test owns the database. */
const shared = (conn: Conn): PgConnection => ({ query: (text, params) => conn.query(text, params), end: async () => {} });

test("the CLI refuses a URL-shaped argument, an unknown mode or a bad flag before prompting", async () => {
  for (const argv of [
    ["writer", PG_URL],
    ["writer", "--url", "x"],
    ["reader", "--markers", "postgresql://SENTINEL@h/db", "--target", "2026-10-04T00:00:00Z"],
  ]) {
    const run = await cli(argv);
    assert.equal(run.code, SPIKE_EXIT.USAGE);
    assert.equal(run.prompts, 0);
    assert.match(run.stderr.join("\n"), /hidden prompt/);
  }
  for (const argv of [
    [],
    ["restore"],
    ["writer", "--count", "0"],
    ["writer", "--count", "1.5"],
    ["writer", "--count", "100001"],
    ["writer", "--gap-ms", "-1"],
    ["writer", "--count", "2", "--count", "3"],
    ["writer", "--target", "2026-10-04T00:00:00Z"],
    ["reader", "--target", "2026-10-04T00:00:00Z"],
    ["reader", "--markers", join(dir, "absent.json"), "--target", "2026-10-04T00:00:00Z"],
    ["timer", "--interval-ms", "10"],
    ["timer", "--timeout-ms", "0"],
  ]) {
    const run = await cli(argv);
    assert.equal(run.code, SPIKE_EXIT.USAGE, JSON.stringify(argv));
    assert.equal(run.prompts, 0, JSON.stringify(argv));
    assert.deepEqual(run.connects, []);
  }
});

test("the CLI refuses a prompted connection string the verify-full guard refuses, before any connection", async () => {
  for (const [secret, env, rule] of [
    ["", {}, /is not set/],
    ["postgres://u:SENTINEL_PW@SENTINELHOST.invalid:5432/db", {}, /sslmode=verify-full/],
    ["postgres://u:SENTINEL_PW@SENTINELHOST.invalid:5432/db?sslmode=require", {}, /sslmode=verify-full/],
    [PG_URL, { NODE_TLS_REJECT_UNAUTHORIZED: "0" }, /NODE_TLS_REJECT_UNAUTHORIZED/],
  ] as const) {
    const run = await cli(["timer"], { secret, env });
    assert.equal(run.code, SPIKE_EXIT.USAGE);
    assert.equal(run.prompts, 1);
    assert.match(run.stderr.join("\n"), rule);
    assert.deepEqual(run.connects, []);
  }
});

test("writer then reader through the CLI: value-free JSON, a writable writer session and a read-only reader session", async () => {
  const conn = await pgliteConnection();
  try {
    const written = await cli(["writer", "--count", "3", "--gap-ms", "2"], { connect: async () => shared(conn) });
    assert.equal(written.code, SPIKE_EXIT.OK, written.stderr.join("\n"));
    assert.deepEqual(written.connects, [{ url: PG_URL, readOnly: false }]);
    assert.equal(written.stdout.length, 1);
    const markers = parseMarkers(written.stdout[0]!);
    assert.equal(markers.length, 3);
    assert.match(JSON.parse(written.stdout[0]!).server_version_num, /^17\d{4}$/);

    const file = join(dir, "markers.json");
    writeFileSync(file, written.stdout[0]!);
    const target = isoOfMicros(markers[2]!.ackedUs);
    const read = await cli(["reader", "--markers", file, "--target", target], { connect: async () => shared(conn) });
    assert.equal(read.code, SPIKE_EXIT.OK, read.stderr.join("\n"));
    assert.deepEqual(read.connects, [{ url: PG_URL, readOnly: true }]);
    const report = JSON.parse(read.stdout[0]!);
    assert.equal(report.verdict, "MATCH");
    assert.equal(report.restored_seq, "3");
    assert.equal(report.target, target);

    // A target the parser refuses is a usage error before the prompt.
    const bad = await cli(["reader", "--markers", file, "--target", "yesterday"]);
    assert.equal(bad.code, SPIKE_EXIT.USAGE);
    assert.equal(bad.prompts, 0);
    // A markers file that is not one is refused before the prompt too.
    const notMarkers = join(dir, "not-markers.json");
    writeFileSync(notMarkers, "{}");
    const refused = await cli(["reader", "--markers", notMarkers, "--target", target]);
    assert.equal(refused.code, SPIKE_EXIT.USAGE);
    assert.match(refused.stderr.join("\n"), /markers-invalid/);
    assert.equal(refused.prompts, 0);
  } finally {
    await conn.end();
  }
});

test("the timer through the CLI: exit 0 when ready, exit 1 at the timeout, read-only sessions, value-free JSON", async () => {
  const ready = await cli(["timer"], {
    connect: async () => ({ query: async () => ({ rows: [], rowCount: 0 }), end: async () => {} }),
  });
  assert.equal(ready.code, SPIKE_EXIT.OK);
  assert.deepEqual(ready.connects, [{ url: PG_URL, readOnly: true }]);
  assert.deepEqual(JSON.parse(ready.stdout[0]!), {
    schema: "spike-pitr-timer/v1",
    ready: true,
    elapsed_ms: 0,
    attempts: 1,
    last_error: null,
    interval_ms: 1_000,
    timeout_ms: 3_600_000,
  });

  const late = await cli(["timer", "--interval-ms", "1000", "--timeout-ms", "2500"]);
  assert.equal(late.code, SPIKE_EXIT.FAILED);
  assert.equal(late.connects.length, 3);
  assert.equal(JSON.parse(late.stdout[0]!).ready, false);
});

test("a failed connection or statement exits 1 naming only the SQLSTATE", async () => {
  const run = await cli(["writer"], {
    connect: async () => {
      throw new SqlError("28P01");
    },
  });
  assert.equal(run.code, SPIKE_EXIT.FAILED);
  assert.deepEqual(run.stderr, ["spike-pitr: failed: sql-error 28P01"]);
  assert.deepEqual(run.stdout, []);
});
