import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { test } from "node:test";

import { canaryKey, MANIFEST_FORMAT, type CanaryManifest } from "../src/canary/manifest.ts";
import type { CompareDiff, CompareReport, CompareRun } from "../src/compare/run-compare.ts";
import { runNight, type NightDeps, type NightOutcome } from "../src/night.ts";
import type { CheckpointHistoryRow } from "../src/point/history.ts";
import type { ComparePointProvider } from "../src/point/provider.ts";
import type { ComparePoint } from "../src/point/select.ts";
import type { SqlQueryable } from "../src/sql/session.ts";

// 2026-10-03T00:00:00Z in microseconds, and an hour later as "now".
const BASE_US = 1_790_985_600_000_000n;
const NOW_US = BASE_US + 3_600_000_000n;
const SHA = "a".repeat(64);
const T0 = { t: 200, i: 1 };
const key = (t: number, i: number) => (BigInt(t) << 32n) | BigInt(i);
const row = (seq: bigint, t: number, startUs: bigint): CheckpointHistoryRow => ({
  seq,
  groupMaxClusterTime: key(t, 0),
  lsnBefore: `0/${seq}000`,
  committedAtUs: startUs,
});
const HISTORY = [row(1n, 199, BASE_US), row(2n, 201, BASE_US + 10_000_000n)];

const idOfKey = (k: Uint8Array) => `hmac:${createHmac("sha256", "night-test").update(k).digest("hex")}`;
const CANARY = { ns: "gogocash.sync_canary", id: `objectId:${"65".padEnd(24, "0")}`, target: "raw" as const, path: "v", kind: "value" };
const MANIFEST: CanaryManifest = {
  format: MANIFEST_FORMAT,
  night: "2026-10-02",
  archiveKey: "mongo/gogocash-production-2026-10-02T190000Z.archive.gz",
  createdAt: "2026-10-02T18:30:00.000Z",
  entries: [CANARY],
};
const CANARY_DIFF: CompareDiff = {
  ns: CANARY.ns,
  id: idOfKey(canaryKey(CANARY.id)),
  target: "raw",
  path: "v",
  kind: "value",
  window: "exact",
};
const UNPLANNED: CompareDiff = { ...CANARY_DIFF, path: "w" };

function runOf(diffs: readonly CompareDiff[]): CompareRun {
  const report = {
    complete: true,
    diffs_truncated: false,
    diff_count: diffs.length,
    window: { unresolved: 0 },
  } as unknown as CompareReport;
  return { report, diffs, idOfKey };
}

interface Harness {
  readonly deps: NightDeps;
  readonly log: string[];
  readonly recorded: NightOutcome[];
  readonly opened: ComparePoint[];
  readonly manifestCalls: number[];
}

function harness(over: {
  meta?: { sha256: string; t0: { t: number; i: number } | null };
  history?: readonly CheckpointHistoryRow[];
  restoredSeq?: bigint | null;
  manifest?: CanaryManifest | null;
  compare?: () => Promise<CompareRun>;
  record?: () => Promise<void>;
} = {}): Harness {
  const log: string[] = [];
  const recorded: NightOutcome[] = [];
  const opened: ComparePoint[] = [];
  const manifestCalls: number[] = [];
  const session: SqlQueryable = {
    async query<Row extends Record<string, unknown>>(text: string) {
      log.push(text.startsWith("SELECT max(seq)") ? "seq-guard" : "query");
      const restored = over.restoredSeq === undefined ? 1n : over.restoredSeq;
      return { rows: [{ seq: restored }] as unknown as Row[], rowCount: 1 };
    },
  };
  const provider: ComparePointProvider = {
    kind: "local-snapshot",
    async open(point) {
      log.push("open");
      opened.push(point);
      return {
        session,
        label: "fake",
        async close() {
          log.push("close");
        },
      };
    },
  };
  const deps: NightDeps = {
    archive: async function* () {
      log.push("archive");
    },
    archiveMeta: async () => {
      log.push("meta");
      return over.meta ?? { sha256: SHA, t0: T0 };
    },
    expectedSha256: async () => SHA,
    history: async (t0Key) => {
      log.push(`history:${t0Key === key(T0.t, T0.i)}`);
      return over.history ?? HISTORY;
    },
    provider,
    manifest: (ms) => {
      manifestCalls.push(ms);
      return over.manifest === undefined ? MANIFEST : over.manifest;
    },
    compare: async (_archive, s, t0) => {
      assert.equal(s, session);
      assert.deepEqual(t0, T0);
      log.push("compare");
      return over.compare === undefined ? runOf([CANARY_DIFF]) : over.compare();
    },
    record: async (outcome) => {
      log.push("record");
      recorded.push(outcome);
      if (over.record !== undefined) await over.record();
    },
    ping: async () => {
      log.push("ping");
      return "PASS";
    },
    nowUs: () => NOW_US,
  };
  return { deps, log, recorded, opened, manifestCalls };
}

test("a COUNTING night records, then pings, after the point is closed", async () => {
  const h = harness();
  const outcome = await runNight(h.deps);
  assert.equal(outcome.kind, "verdict");
  assert.equal(outcome.kind === "verdict" && outcome.verdict.kind, "COUNTING");
  assert.equal(outcome.kind === "verdict" && outcome.expectedSeq, "1");
  assert.equal(outcome.kind === "verdict" && outcome.targetUs, String(BASE_US + 10_000_000n));
  assert.deepEqual(h.log, ["meta", "history:true", "open", "seq-guard", "compare", "close", "record", "ping"]);
  assert.deepEqual(h.recorded, [outcome]);
  assert.deepEqual(h.manifestCalls, [Number(NOW_US / 1000n)]);
  assert.equal(h.opened[0]!.expectedSeq, 1n);
});

test("a FAIL night records before it pings", async () => {
  const h = harness({ compare: async () => runOf([CANARY_DIFF, UNPLANNED]) });
  const outcome = await runNight(h.deps);
  assert.equal(outcome.kind === "verdict" && outcome.verdict.kind, "FAIL");
  assert.deepEqual(h.log.slice(-2), ["record", "ping"]);

  // An invalid manifest does not stop the night: a real diff is still a FAIL.
  const blind = harness({ manifest: null });
  const failed = await runNight(blind.deps);
  assert.equal(failed.kind === "verdict" && failed.verdict.kind, "FAIL");
  assert.deepEqual(failed.kind === "verdict" && failed.verdict.reasons, ["unplanned-diff", "manifest-invalid"]);
  assert.deepEqual(blind.log.slice(-2), ["record", "ping"]);
});

test("a VOID night is recorded and never pinged", async () => {
  for (const h of [harness({ compare: async () => runOf([]) }), harness({ manifest: null, compare: async () => runOf([]) })]) {
    const outcome = await runNight(h.deps);
    assert.equal(outcome.kind === "verdict" && outcome.verdict.kind, "VOID");
    assert.equal(h.log.at(-1), "record");
    assert.ok(!h.log.includes("ping"));
  }
});

test("an archive whose sha256 differs is refused before history or the provider", async () => {
  const h = harness({ meta: { sha256: "b".repeat(64), t0: T0 } });
  assert.deepEqual(await runNight(h.deps), { kind: "refuse", reason: "archive-sha-mismatch" });
  assert.deepEqual(h.log, ["meta", "record"]);
});

test("no T0, a bridge behind T0 or a refused point is recorded, never opened and never pinged", async () => {
  const noT0 = harness({ meta: { sha256: SHA, t0: null } });
  assert.deepEqual(await runNight(noT0.deps), { kind: "refuse", reason: "NO_T0" });
  assert.deepEqual(noT0.log, ["meta", "record"]);

  const behind = harness({ history: [HISTORY[0]!] });
  assert.deepEqual(await runNight(behind.deps), { kind: "wait", reason: "BRIDGE_BEHIND", retryAfterMs: null });
  assert.deepEqual(behind.log, ["meta", "history:true", "record"]);

  // The next group started 1 s before now: 299 s short of the 5 min floor.
  const recent = harness({ history: [HISTORY[0]!, row(2n, 201, NOW_US - 1_000_000n)] });
  assert.deepEqual(await runNight(recent.deps), { kind: "wait", reason: "TOO_RECENT", retryAfterMs: 299_000 });
  assert.deepEqual(recent.log, ["meta", "history:true", "record"]);

  const before = harness({ history: [row(1n, 300, BASE_US), row(2n, 301, BASE_US + 1n)] });
  assert.deepEqual(await runNight(before.deps), { kind: "refuse", reason: "BEFORE_HISTORY" });
  assert.deepEqual(before.log, ["meta", "history:true", "record"]);
});

test("a restored seq that is not the expected one is refused, with the point closed and no ping", async () => {
  const mismatch = harness({ restoredSeq: 2n });
  assert.deepEqual(await runNight(mismatch.deps), { kind: "refuse", reason: "SEQ_MISMATCH" });
  assert.deepEqual(mismatch.log, ["meta", "history:true", "open", "seq-guard", "close", "record"]);

  const empty = harness({ restoredSeq: null });
  assert.deepEqual(await runNight(empty.deps), { kind: "refuse", reason: "HISTORY_EMPTY" });
  assert.ok(!empty.log.includes("ping"));
});

test("a compare that throws rejects with no record and no ping, and the point is closed", async () => {
  const h = harness({
    compare: async () => {
      throw new Error("boom");
    },
  });
  await assert.rejects(runNight(h.deps), /boom/);
  assert.ok(h.log.includes("close"));
  assert.ok(!h.log.includes("record"));
  assert.ok(!h.log.includes("ping"));
});

test("a record that fails rejects without a ping", async () => {
  const h = harness({
    record: async () => {
      throw new Error("disk full");
    },
  });
  await assert.rejects(runNight(h.deps), /disk full/);
  assert.equal(h.log.at(-1), "record");
  assert.ok(!h.log.includes("ping"));
});
