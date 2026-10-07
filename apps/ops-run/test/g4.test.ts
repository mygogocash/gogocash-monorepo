import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { test } from "node:test";

import {
  G4_MAX_AGE_MS,
  describeG4,
  evaluateG4,
  unconfiguredDrillEvidenceSource,
  type DrillEvidenceSource,
  type DrillPass,
} from "../src/g4.ts";

const NOW = new Date("2026-10-02T12:00:00.000Z");
const DAY = 24 * 60 * 60 * 1000;

function source(result: DrillPass | null | (() => Promise<DrillPass | null>)): DrillEvidenceSource {
  return {
    newestScheduledPass: typeof result === "function" ? result : async () => result,
  };
}

function passAgo(ms: number, runId = "drill-run-41"): DrillPass {
  return { runId, finishedAt: new Date(NOW.getTime() - ms) };
}

test("a scheduled PASS two days old is a PASS and carries its run id", async () => {
  const state = await evaluateG4(source(passAgo(2 * DAY)), NOW);
  assert.equal(state.status, "PASS");
  assert.equal(state.runId, "drill-run-41");
});

test("a PASS exactly seven days old still counts; one millisecond more does not", async () => {
  assert.equal(G4_MAX_AGE_MS, 7 * DAY);
  assert.equal((await evaluateG4(source(passAgo(7 * DAY)), NOW)).status, "PASS");
  const stale = await evaluateG4(source(passAgo(7 * DAY + 1)), NOW);
  assert.equal(stale.status, "STALE");
  assert.equal(stale.runId, "drill-run-41", "a stale run id is still reported, and still bound into the digest");
});

test("a PASS eight days old is STALE", async () => {
  assert.equal((await evaluateG4(source(passAgo(8 * DAY)), NOW)).status, "STALE");
});

test("no scheduled PASS at all is MISSING", async () => {
  const state = await evaluateG4(source(null), NOW);
  assert.equal(state.status, "MISSING");
  assert.equal(state.runId, null);
});

test("a source that throws fails closed as UNREADABLE and reports only its code", async () => {
  const coded = Object.assign(new Error("https://user:pw@depot.example/runs"), { code: "DEPOT_HTTP_503" });
  const state = await evaluateG4(source(async () => Promise.reject(coded)), NOW);
  assert.equal(state.status, "UNREADABLE");
  assert.equal(state.runId, null);
  assert.equal(state.status === "UNREADABLE" && state.code, "DEPOT_HTTP_503");
  assert.doesNotMatch(describeG4(state), /depot\.example|pw/);

  const uncoded = await evaluateG4(source(async () => Promise.reject(new Error("boom"))), NOW);
  assert.equal(uncoded.status, "UNREADABLE");
  assert.equal(uncoded.status === "UNREADABLE" && uncoded.code, "G4_EVIDENCE_UNREADABLE");
});

test("a malformed answer fails closed as UNREADABLE", async () => {
  const malformed: unknown[] = [
    { runId: "", finishedAt: NOW },
    { runId: "has space", finishedAt: NOW },
    { runId: "mongodb://host/db", finishedAt: NOW },
    { runId: "x".repeat(129), finishedAt: NOW },
    { runId: "ok", finishedAt: new Date("not a date") },
    { runId: "ok", finishedAt: NOW.toISOString() },
    { runId: "ok" },
    "PASS",
  ];
  for (const answer of malformed) {
    const state = await evaluateG4(source(async () => answer as DrillPass), NOW);
    assert.equal(state.status, "UNREADABLE", JSON.stringify(answer));
  }
});

test("a run id the ledger checker would reject is UNREADABLE evidence, not a PASS", async () => {
  // Both pass RUN_ID_PATTERN, but the ledger draft would carry them into git.
  for (const runId in { "0123456789abcdef01234567": 1, "drill.railway.internal": 1, "drill.up.railway.app": 1 }) {
    const state = await evaluateG4(source({ runId, finishedAt: new Date(NOW.getTime() - DAY) }), NOW);
    assert.equal(state.status, "UNREADABLE", runId);
    assert.equal(state.status === "UNREADABLE" && state.code, "G4_RUN_ID_FAILS_LEDGER_RULES", runId);
    assert.doesNotMatch(describeG4(state), /railway|0123456789abcdef/, "the refusal never echoes the run id");
  }
});

test("a PASS that finished after now is not trusted", async () => {
  const state = await evaluateG4(source(passAgo(-60_000)), NOW);
  assert.equal(state.status, "UNREADABLE");
});

test("describeG4 is value-free and names the state", async () => {
  assert.match(describeG4(await evaluateG4(source(passAgo(2 * DAY)), NOW)), /^PASS run drill-run-41 finished 2026-09-30T12:00:00\.000Z \(48h old\)$/);
  assert.match(describeG4(await evaluateG4(source(passAgo(8 * DAY)), NOW)), /^STALE run drill-run-41 .*older than 7 days/);
  assert.match(describeG4(await evaluateG4(source(null), NOW)), /^MISSING/);
});

test("the real adapter fails closed until the founder picks an evidence source", async () => {
  await assert.rejects(unconfiguredDrillEvidenceSource.newestScheduledPass(), (error: unknown) => {
    return (error as { code?: unknown }).code === "G4_EVIDENCE_SOURCE_NOT_CONFIGURED";
  });
  const state = await evaluateG4(unconfiguredDrillEvidenceSource, NOW);
  assert.equal(state.status, "UNREADABLE");
  assert.equal(state.status === "UNREADABLE" && state.code, "G4_EVIDENCE_SOURCE_NOT_CONFIGURED");
});

test("the binary selects G4 from OPS_RUN_G4_SOURCE; no CLI flag selects a source", () => {
  // The fake sources above exist only in tests. The binary hands main() the
  // adapter createDrillEvidenceSource builds from the injected env; default
  // is unconfigured (fail-closed). No ops-run flag selects a source. A node
  // preload (NODE_OPTIONS, --import) is refused by bin itself; cli.test.ts
  // spawns it to prove that.
  const bin = readFileSync(new URL("../bin/ops-run.ts", import.meta.url), "utf8");
  assert.match(bin, /g4: createDrillEvidenceSource\(/);
  assert.match(bin, /parseG4SourceConfig\(process\.env\)/);
  assert.doesNotMatch(bin, /g4: unconfiguredDrillEvidenceSource/);
  assert.doesNotMatch(bin, /--g4\b/);
  // argv goes to main() whole, where parseArgs refuses unknown flags; env is
  // handed over whole and main() reads only OPS_RUN_MONGO_URI and
  // OPS_RUN_IMAGE_SHA from it. bin itself branches on neither CLI flag.
  assert.equal([...bin.matchAll(/process\.argv/g)].length, 1);
  assert.match(bin, /main\(process\.argv\.slice\(2\), \{/);
  // bin reads one variable itself, NODE_OPTIONS, and only to refuse to start
  // when it is set (a preload hook runs before bin and could swap the source).
  assert.deepEqual([...new Set([...bin.matchAll(/process\.env\.([A-Za-z0-9_]+)/g)].map((match) => match[1]))], ["NODE_OPTIONS"]);
  assert.doesNotMatch(bin, /process\.env\[/);
  assert.doesNotMatch(bin, /newestScheduledPass/, "bin must not define a source of its own");
});

test("main reads only the target URI and the image sha from the environment", () => {
  const main = readFileSync(new URL("../src/main.ts", import.meta.url), "utf8");
  const read = new Set([...main.matchAll(/deps\.env\.([A-Z0-9_]+)/g)].map((match) => match[1]));
  assert.deepEqual([...read].sort(), ["OPS_RUN_IMAGE_SHA", "OPS_RUN_MONGO_URI"]);
  assert.doesNotMatch(main, /deps\.env\[/);
  const src = new URL("../src/", import.meta.url);
  for (const entry of readdirSync(src, { recursive: true, encoding: "utf8" })) {
    if (!entry.endsWith(".ts")) continue;
    assert.doesNotMatch(readFileSync(new URL(entry, src), "utf8"), /process\.env/, `src/${entry} must not read process.env`);
  }
});
