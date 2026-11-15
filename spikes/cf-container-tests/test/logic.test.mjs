/**
 * Tests for src/logic.js (#6354): the schedule, the probe targets, and how the
 * beats and the probe runs are counted. No Cloudflare runtime is needed.
 */
import assert from "node:assert/strict";
import { test } from "node:test";

import {
  BEAT_CRON,
  endAt,
  PROBE_CRON,
  MINUTE_MS,
  minuteOf,
  parseWindow,
  probeTargets,
  route,
  summarizeBeats,
  summarizeProbes,
} from "../src/logic.js";

const T0 = Date.UTC(2026, 10, 20, 0, 0, 0);
const at = (minutes) => T0 + minutes * MINUTE_MS;
const ok = (minutes, boot, extra = {}) => ({
  minute: at(minutes),
  ok: 1,
  started_now: 0,
  boot_id: boot,
  started_at: `start-${boot}`,
  location: "sin01",
  ...extra,
});

test("the two schedules: a beat every minute, a probe every six hours", () => {
  assert.equal(BEAT_CRON, "* * * * *");
  assert.equal(PROBE_CRON, "0 */6 * * *");
  assert.equal(MINUTE_MS, 60_000);
});

test("minuteOf floors to the minute and refuses a non-number", () => {
  assert.equal(minuteOf(T0 + 59_999), T0);
  assert.equal(minuteOf(T0 + 60_000), T0 + 60_000);
  assert.throws(() => minuteOf(Number.NaN), RangeError);
  assert.throws(() => minuteOf("1"), RangeError);
});

test("probe targets are the two host names on port 5432, labelled", () => {
  const env = {
    PROBE_POOLED_HOST: "ep-one-pooler.ap-southeast-1.aws.neon.tech",
    PROBE_DIRECT_HOST: "ep-one.ap-southeast-1.aws.neon.tech",
  };
  assert.deepEqual(probeTargets(env), [
    { label: "pooled", target: "ep-one-pooler.ap-southeast-1.aws.neon.tech:5432" },
    { label: "direct", target: "ep-one.ap-southeast-1.aws.neon.tech:5432" },
  ]);
});

test("a missing host is named, never guessed", () => {
  assert.throws(
    () => probeTargets({ PROBE_POOLED_HOST: "a.example" }),
    /missing: PROBE_DIRECT_HOST/,
  );
});

test("anything but a bare host name is refused, and the value is not repeated", () => {
  const planted = "PLANTEDpw9q7";
  for (const bad of [
    `postgresql://user:${planted}@ep-one.example/db`,
    `user:${planted}@ep-one.example`,
    "ep-one.example:5432",
    "ep-one.example/db",
    " ep-one.example",
    "-ep.example",
    "",
  ]) {
    let message = "";
    try {
      probeTargets({ PROBE_POOLED_HOST: bad, PROBE_DIRECT_HOST: "b.example" });
    } catch (error) {
      message = error.message;
    }
    assert.match(message, /refused: PROBE_POOLED_HOST/, `accepted ${JSON.stringify(bad)}`);
    assert.ok(!message.includes(planted), "the refusal repeated the value");
    assert.ok(!message.includes("ep-one"), "the refusal repeated the value");
  }
});

test("routes: three read-only paths, nothing else", () => {
  assert.deepEqual(route("GET", "/results"), { kind: "results" });
  assert.deepEqual(route("GET", "/results/beats"), { kind: "beats" });
  assert.deepEqual(route("GET", "/results/probes"), { kind: "probes" });
  assert.deepEqual(route("GET", "/"), { status: 404 });
  assert.deepEqual(route("GET", "/probe"), { status: 404 });
  assert.deepEqual(route("POST", "/results"), { status: 405 });
});

test("an unbroken run: every minute answered by one boot", () => {
  const rows = [0, 1, 2, 3, 4].map((m) => ok(m, "a"));
  rows[0].started_now = 1;
  const s = summarizeBeats(rows, { from: at(0), to: at(4) });
  assert.equal(s.expected, 5);
  assert.equal(s.ok, 5);
  assert.equal(s.missed, 0);
  assert.equal(s.no_row, 0);
  assert.equal(s.failed, 0);
  assert.equal(s.restarts, 0);
  assert.equal(s.started_by_beat, 1);
  assert.deepEqual(s.missed_minutes, []);
  assert.equal(s.boots.length, 1);
  assert.deepEqual(s.boots[0], {
    boot_id: "a",
    started_at: "start-a",
    location: "sin01",
    first_minute: new Date(at(0)).toISOString(),
    last_minute: new Date(at(4)).toISOString(),
    beats: 5,
  });
});

test("a restart is a change of boot between two answered beats", () => {
  const rows = [
    ok(0, "a"),
    ok(1, "a"),
    ok(2, "b", { started_now: 1, location: "hkg02" }),
    ok(3, "b"),
    ok(4, "c"),
  ];
  const s = summarizeBeats(rows, { from: at(0), to: at(4) });
  assert.equal(s.restarts, 2);
  assert.equal(s.started_by_beat, 1);
  assert.deepEqual(
    s.boots.map((b) => [b.boot_id, b.location, b.beats]),
    [
      ["a", "sin01", 2],
      ["b", "hkg02", 2],
      ["c", "sin01", 1],
    ],
  );
});

test("missed minutes: no row (the beat never ran) and a failed beat are told apart", () => {
  const rows = [
    ok(0, "a"),
    { minute: at(1), ok: 0, started_now: 0, error: "Error" },
    ok(3, "a"),
  ];
  const s = summarizeBeats(rows, { from: at(0), to: at(3) });
  assert.equal(s.expected, 4);
  assert.equal(s.ok, 2);
  assert.equal(s.failed, 1);
  assert.equal(s.no_row, 1);
  assert.equal(s.missed, 2);
  assert.equal(s.restarts, 0, "a failed beat between two beats of one boot is not a restart");
  assert.deepEqual(s.missed_minutes, [
    new Date(at(1)).toISOString(),
    new Date(at(2)).toISOString(),
  ]);
});

test("rows outside the window are ignored, and the window must run forwards", () => {
  const rows = [ok(-1, "z"), ok(0, "a"), ok(1, "a"), ok(2, "y")];
  const s = summarizeBeats(rows, { from: at(0), to: at(1) });
  assert.equal(s.expected, 2);
  assert.equal(s.ok, 2);
  assert.equal(s.restarts, 0);
  assert.throws(() => summarizeBeats(rows, { from: at(1), to: at(0) }), RangeError);
});

test("rows are counted in minute order whatever order they arrive in", () => {
  const rows = [ok(2, "b"), ok(0, "a"), ok(1, "a")];
  const s = summarizeBeats(rows, { from: at(0), to: at(2) });
  assert.equal(s.restarts, 1);
  assert.deepEqual(
    s.boots.map((b) => b.boot_id),
    ["a", "b"],
  );
});

test("the list of missed minutes is capped, the count is not", () => {
  const s = summarizeBeats([ok(0, "a")], { from: at(0), to: at(999) });
  assert.equal(s.missed, 999);
  assert.equal(s.missed_minutes.length, 200);
  assert.equal(s.missed_minutes_truncated, true);
});

test("probe runs are summarised per label: the p50 spread, the worst p95 and maximum", () => {
  const run = (location, pooled, direct) => ({
    at: "x",
    location,
    error: null,
    results: [
      { label: "pooled", samples: 280, failures: 0, ...pooled },
      { label: "direct", samples: 280, failures: 1, ...direct },
    ],
  });
  const runs = [
    run("sin01", { p50_ms: 3, p95_ms: 4, max_ms: 9 }, { p50_ms: 3.5, p95_ms: 5, max_ms: 7 }),
    run("sin01", { p50_ms: 2, p95_ms: 6, max_ms: 8 }, { p50_ms: 4, p95_ms: 4, max_ms: 30 }),
    run("hkg02", { p50_ms: 40, p95_ms: 41, max_ms: 50 }, { p50_ms: 41, p95_ms: 42, max_ms: 60 }),
    { at: "y", location: null, error: "TimeoutError", results: [] },
  ];
  const s = summarizeProbes(runs);
  assert.equal(s.runs, 4);
  assert.equal(s.failed_runs, 1);
  assert.deepEqual(s.locations, ["sin01", "hkg02"]);
  assert.deepEqual(s.by_label.pooled, {
    runs: 3,
    errors: 0,
    samples: 840,
    failures: 0,
    p50_min_ms: 2,
    p50_median_ms: 3,
    p50_max_ms: 40,
    p95_max_ms: 41,
    max_ms: 50,
  });
  assert.equal(s.by_label.direct.failures, 3);
  assert.equal(s.by_label.direct.p50_median_ms, 4);
  assert.equal(s.by_label.direct.max_ms, 60);
});

test("no probe run yet gives empty numbers, not an error", () => {
  assert.deepEqual(summarizeProbes([]), {
    runs: 0,
    failed_runs: 0,
    locations: [],
    by_label: {},
  });
});

test("the results window: the first beat to the last whole minute, or the times asked for", () => {
  const now = at(10) + 30_000;
  assert.deepEqual(parseWindow(null, null, { first: at(2), now }), { from: at(2), to: at(9) });
  assert.deepEqual(parseWindow(null, null, { first: null, now }), { from: at(9), to: at(9) });
  assert.deepEqual(
    parseWindow(new Date(at(3) + 5).toISOString(), String(at(7)), { first: at(0), now }),
    { from: at(3), to: at(7) },
  );
  assert.throws(() => parseWindow("yesterday", null, { first: at(0), now }), RangeError);
  assert.throws(() => parseWindow(String(at(5)), String(at(4)), { first: at(0), now }), RangeError);
});

test("a target that errored (DNS) is counted as an error, not as empty numbers", () => {
  const good = (p50) => ({
    at: "x",
    location: "sin01",
    error: null,
    results: [
      { label: "pooled", port: 5432, family: "IPv4", samples: 280, failures: 0, p50_ms: p50, p95_ms: p50 + 1, max_ms: p50 + 5 },
      { label: "direct", port: 5432, family: "IPv4", samples: 280, failures: 2, p50_ms: p50, p95_ms: p50 + 2, max_ms: p50 + 9 },
    ],
  });
  const dnsFailed = {
    at: "z",
    location: "sin01",
    error: null,
    results: [
      { label: "pooled", port: 5432, error: "EAI_AGAIN" },
      { label: "direct", port: 5432, family: "IPv4", samples: 280, failures: 0, p50_ms: 4, p95_ms: 5, max_ms: 6 },
    ],
  };
  const s = summarizeProbes([good(3), good(5), dnsFailed]);
  assert.equal(s.runs, 3);
  assert.equal(s.failed_runs, 1, "a run with an errored target is a failed run");
  assert.deepEqual(s.by_label.pooled, {
    runs: 2,
    errors: 1,
    samples: 560,
    failures: 0,
    p50_min_ms: 3,
    p50_median_ms: 3,
    p50_max_ms: 5,
    p95_max_ms: 6,
    max_ms: 10,
  });
  assert.equal(s.by_label.direct.runs, 3);
  assert.equal(s.by_label.direct.errors, 0);
  assert.equal(s.by_label.direct.samples, 840);
  assert.equal(s.by_label.direct.failures, 4);
});

test("a checkpoint before the window ends counts only the minutes that have passed", () => {
  const now = at(10) + 30_000;
  assert.deepEqual(parseWindow(String(at(0)), String(at(4319)), { first: at(0), now }), {
    from: at(0),
    to: at(9),
  });
  const s = summarizeBeats(
    Array.from({ length: 10 }, (_, m) => ok(m, "a")),
    parseWindow(String(at(0)), String(at(4319)), { first: at(0), now }),
  );
  assert.equal(s.missed, 0, "a perfect run so far showed missed minutes");
});

test("END_AT: an ISO time at most seven days ahead, required", () => {
  const now = Date.UTC(2026, 10, 20);
  const end = "2026-11-23T04:00:00Z";
  assert.equal(endAt({ END_AT: end }, now), Date.parse(end));
  assert.equal(endAt({ END_AT: "2026-11-19T00:00:00Z" }, now), Date.UTC(2026, 10, 19), "a past end is valid: it means stop");
  assert.throws(() => endAt({}, now), /missing: END_AT/);
  assert.throws(() => endAt({ END_AT: "" }, now), /missing: END_AT/);
  assert.throws(() => endAt({ END_AT: "next friday" }, now), /refused: END_AT must be an ISO time/);
  assert.throws(() => endAt({ END_AT: "1732000000000" }, now), /refused: END_AT must be an ISO time/);
  assert.throws(() => endAt({ END_AT: "2026-11-28T00:00:01Z" }, now), /more than 7 days ahead/);
});

test("END_AT must name its time zone: Z or an offset, never local time", () => {
  const now = Date.UTC(2026, 10, 20);
  assert.equal(endAt({ END_AT: "2026-11-23T11:00:00+07:00" }, now), Date.UTC(2026, 10, 23, 4));
  assert.equal(endAt({ END_AT: "2026-11-23T04:00:00.123Z" }, now), Date.UTC(2026, 10, 23, 4, 0, 0, 123));
  for (const bad of ["2026-11-23T04:00:00", "2026-11-23T04:00", "2026-11-23T04:00:00+0700", "2026-11-23T04:00:00 Z"]) {
    assert.throws(() => endAt({ END_AT: bad }, now), /refused: END_AT must be an ISO time/, bad);
  }
});
