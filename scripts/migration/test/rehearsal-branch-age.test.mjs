// The rehearsal-branch age check (#3022 L9, Amendment A1): the evaluator over
// an injected branch list, its value-free report and the CLI, which refuses
// the PlanetScale lister until G3 and decision 11 confirm the real API.
// Synthetic branch lists only; nothing here makes a network call.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  MAX_AGE_MS,
  evaluateBranchAges,
  formatReport,
  main,
  parseCreatedAt,
} from "../rehearsal-branch-age.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const CLI = resolve(HERE, "../rehearsal-branch-age.mjs");
const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const NOW = Date.UTC(2026, 9, 5, 12, 0, 0);
/** A strict UTC ISO 8601 time `ms` before NOW. */
const ago = (ms) => new Date(NOW - ms).toISOString();

test("a rehearsal branch 6d 23h old passes and one 7d 1h old fails", () => {
  const young = evaluateBranchAges([{ name: "rehearsal-2026-09-28", created_at: ago(6 * DAY + 23 * HOUR) }], { now: NOW });
  assert.equal(young.result, "PASS");
  assert.deepEqual(young.branches, [{ name: "rehearsal-2026-09-28", age_ms: 6 * DAY + 23 * HOUR, status: "ok" }]);

  const old = evaluateBranchAges([{ name: "rehearsal-2026-09-28", created_at: ago(7 * DAY + HOUR) }], { now: NOW });
  assert.equal(old.result, "FAIL");
  assert.deepEqual(old.branches, [{ name: "rehearsal-2026-09-28", age_ms: 7 * DAY + HOUR, status: "over-age" }]);
});

test("older than 7 days fails: exactly 7 days passes, one millisecond more fails", () => {
  assert.equal(MAX_AGE_MS, 7 * DAY);
  const at = (ms) => evaluateBranchAges([{ name: "rehearsal-a", created_at: ago(ms) }], { now: NOW }).result;
  assert.equal(at(7 * DAY), "PASS");
  assert.equal(at(7 * DAY + 1), "FAIL");
  assert.equal(at(0), "PASS", "a branch created this instant is 0 ms old");
});

test("branches that are not rehearsal-* are ignored, whatever their age or timestamp", () => {
  const report = evaluateBranchAges(
    [
      { name: "main", created_at: ago(400 * DAY) },
      { name: "dev-feature", created_at: "not a time" },
      { name: "pre-rehearsal-x", created_at: ago(30 * DAY) },
      { name: "Rehearsal-upper", created_at: ago(30 * DAY) },
      { name: "rehearsal-2026-10-04", created_at: ago(DAY) },
    ],
    { now: NOW },
  );
  assert.equal(report.result, "PASS");
  assert.equal(report.listed, 5);
  assert.equal(report.rehearsal, 1);
  assert.equal(report.ignored, 4);
  assert.deepEqual(
    report.branches.map((branch) => branch.name),
    ["rehearsal-2026-10-04"],
    "only rehearsal-* branches are evaluated and reported",
  );
});

test("a malformed or impossible created_at on a rehearsal branch fails closed", () => {
  for (const created_at of [
    "2026-10-01",
    "2026-10-01T00:00:00",
    "2026-10-01T00:00:00+07:00",
    "2026-10-01 00:00:00Z",
    "2026-02-30T00:00:00Z",
    "2026-10-01T24:00:00Z",
    "0099-10-01T00:00:00Z",
    "yesterday",
    "",
    1759276800000,
    null,
    undefined,
  ]) {
    const report = evaluateBranchAges([{ name: "rehearsal-x", created_at }], { now: NOW });
    assert.equal(report.result, "FAIL", JSON.stringify(created_at));
    assert.deepEqual(report.branches, [{ name: "rehearsal-x", age_ms: null, status: "created-at-invalid" }]);
  }
});

test("created_at is a strict UTC ISO 8601 time, with up to 9 fraction digits", () => {
  assert.equal(parseCreatedAt("2026-10-05T12:00:00Z"), NOW);
  assert.equal(parseCreatedAt("2026-10-05T12:00:00.5Z"), NOW + 500);
  assert.equal(parseCreatedAt("2026-10-05T12:00:00.123456789Z"), NOW + 123);
  assert.equal(parseCreatedAt("2026-10-05T12:00:00.1234567890Z"), null);
  assert.equal(parseCreatedAt("2024-02-29T00:00:00Z"), Date.UTC(2024, 1, 29));
  assert.equal(parseCreatedAt("2026-02-29T00:00:00Z"), null);
});

test("a rehearsal branch created after now fails closed", () => {
  const report = evaluateBranchAges([{ name: "rehearsal-x", created_at: new Date(NOW + 1000).toISOString() }], { now: NOW });
  assert.equal(report.result, "FAIL");
  assert.deepEqual(report.branches, [{ name: "rehearsal-x", age_ms: null, status: "created-at-future" }]);
});

test("a listing that is empty, not a list, or holds an entry without a string name fails closed", () => {
  // A database always has its default branch, so an empty listing means the
  // lister read the wrong thing, not that no branch is too old.
  assert.deepEqual(evaluateBranchAges([], { now: NOW }).failure, "listing-empty");
  assert.equal(evaluateBranchAges([], { now: NOW }).result, "FAIL");
  for (const listing of [null, {}, "main", [null], [{ created_at: ago(DAY) }], [{ name: 7, created_at: ago(DAY) }]]) {
    const report = evaluateBranchAges(listing, { now: NOW });
    assert.equal(report.result, "FAIL", JSON.stringify(listing));
    assert.equal(report.failure, "listing-invalid", JSON.stringify(listing));
  }
  assert.throws(() => evaluateBranchAges([], { now: Number.NaN }), /now-invalid/);
  assert.throws(() => evaluateBranchAges([], {}), /now-invalid/);
});

test("the report prints rehearsal branch names and ages only, and withholds a name it cannot print safely", () => {
  const report = evaluateBranchAges(
    [
      { name: "main", created_at: ago(400 * DAY), id: "secret-branch-id-1" },
      { name: "rehearsal-2026-09-20", created_at: ago(7 * DAY + HOUR + 30 * 60 * 1000) },
      { name: "rehearsal-2026-10-04", created_at: ago(DAY + 2 * HOUR) },
      { name: "rehearsal-x\n::error::injected", created_at: ago(8 * DAY) },
      { name: "rehearsal-bad-time", created_at: "2026-13-01T00:00:00Z" },
    ],
    { now: NOW },
  );
  const lines = formatReport(report);
  assert.deepEqual(lines, [
    "rehearsal-branch-age: FAIL (5 branches listed: 4 rehearsal-*, 1 ignored; 2 over 7 days, 1 created_at unreadable or in the future)",
    "rehearsal-branch-age: rehearsal-2026-09-20 7d 1h 30m old: over 7 days",
    "rehearsal-branch-age: rehearsal-2026-10-04 1d 2h 0m old: ok",
    "rehearsal-branch-age: (name withheld) 8d 0h 0m old: over 7 days",
    "rehearsal-branch-age: rehearsal-bad-time created_at unreadable: fails closed",
  ]);
  const text = lines.join("\n");
  for (const value of ["main", "secret-branch-id-1", "::error::", "2026-13-01", ago(DAY + 2 * HOUR)]) {
    assert.ok(!text.includes(value), `the report must not print ${JSON.stringify(value)}`);
  }
  assert.deepEqual(formatReport(evaluateBranchAges([], { now: NOW })), [
    "rehearsal-branch-age: FAIL (the listing is empty: a database always has its default branch)",
  ]);
  assert.deepEqual(formatReport(evaluateBranchAges([null], { now: NOW })), [
    "rehearsal-branch-age: FAIL (the listing is not a list of { name, created_at } entries)",
  ]);
});

/** Runs main() with captured output and an injected lister table. */
async function run(argv, deps = {}) {
  const out = [];
  const err = [];
  const code = await main(argv, { io: { out: (line) => out.push(line), err: (line) => err.push(line) }, now: () => NOW, ...deps });
  return { code, out: out.join("\n"), err: err.join("\n") };
}

test("the CLI refuses the PlanetScale lister until G3 and decision 11 confirm the API, and never calls it", async () => {
  let called = false;
  const refused = await run(["--lister", "planetscale"], {
    listers: {
      planetscale: async () => {
        called = true;
        return [];
      },
    },
  });
  assert.equal(refused.code, 2);
  assert.equal(called, false, "no lister is invoked, even an injected one");
  assert.match(refused.err, /lister-unverified/);
  assert.match(refused.err, /G3/);
  assert.match(refused.err, /decision 11/);
  assert.equal(refused.out, "", "a refusal prints no PASS or FAIL");
});

test("an injected lister supplies the listing; one that throws is exit 2 with nothing echoed", async () => {
  const listed = await run(["--lister", "synthetic"], {
    listers: { synthetic: async () => [{ name: "main", created_at: ago(9 * DAY) }, { name: "rehearsal-b", created_at: ago(8 * DAY) }] },
  });
  assert.equal(listed.code, 1);
  assert.match(listed.out, /rehearsal-b 8d 0h 0m old: over 7 days/);
  const broken = await run(["--lister", "synthetic"], {
    listers: {
      synthetic: async () => {
        throw new Error("token secret-token-value rejected");
      },
    },
  });
  assert.equal(broken.code, 2);
  assert.match(broken.err, /listing-unreadable/);
  assert.ok(!broken.err.includes("secret-token-value"), "a lister error is not echoed");
  assert.equal(broken.out, "");
});

test("the CLI reads an injected listing file: exit 0 on PASS, 1 on FAIL, 2 on a usage error", async () => {
  const dir = mkdtempSync(join(tmpdir(), "rehearsal-branch-age-"));
  try {
    const file = (name, value) => {
      const path = join(dir, name);
      writeFileSync(path, typeof value === "string" ? value : JSON.stringify(value));
      return path;
    };
    const young = file("young.json", [
      { name: "main", created_at: ago(90 * DAY) },
      { name: "rehearsal-a", created_at: ago(6 * DAY + 23 * HOUR) },
    ]);
    const old = file("old.json", [
      { name: "main", created_at: ago(90 * DAY) },
      { name: "rehearsal-a", created_at: ago(7 * DAY + HOUR) },
    ]);
    const passed = await run(["--branches-file", young]);
    assert.equal(passed.code, 0, passed.err);
    assert.match(passed.out, /^rehearsal-branch-age: PASS \(2 branches listed: 1 rehearsal-\*, 1 ignored; 0 over 7 days/);
    const failed = await run(["--branches-file", old]);
    assert.equal(failed.code, 1);
    assert.match(failed.out, /rehearsal-a 7d 1h 0m old: over 7 days/);

    // --now replaces the clock (a strict UTC time), so a listing can be replayed.
    const replayed = await run(["--branches-file", old, "--now", ago(2 * DAY)], { now: () => Number.NaN });
    assert.equal(replayed.code, 0, replayed.err);

    for (const argv of [
      [],
      ["--branches-file"],
      ["--branches-file", young, "--lister", "planetscale"],
      ["--branches-file", young, "--branches-file", young],
      ["--lister", "neon"],
      ["--branches-file", young, "--now", "2026-10-05"],
      ["--branches-file", young, "--verbose"],
      ["--branches-file", join(dir, "missing.json")],
      ["--branches-file", file("broken.json", "{not json")],
    ]) {
      const refused = await run(argv);
      assert.equal(refused.code, 2, JSON.stringify(argv));
      assert.equal(refused.out, "", JSON.stringify(argv));
    }
    const unreadable = await run(["--branches-file", file("secret.json", "secret-token-value {")]);
    assert.ok(!unreadable.err.includes("secret-token-value"), "an unreadable listing is not echoed");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("run as a script, it refuses the PlanetScale lister with exit 2 and makes no network call", () => {
  const result = spawnSync(process.execPath, [CLI, "--lister", "planetscale"], { encoding: "utf8" });
  assert.equal(result.status, 2, result.stderr);
  assert.match(result.stderr, /lister-unverified/);
  // Zero dependencies and nothing that could reach a network.
  const source = readFileSync(CLI, "utf8");
  const imports = [...source.matchAll(/^import\s[^;]*?from\s+"([^"]+)";/gms)].map((match) => match[1]);
  assert.ok(imports.length > 0);
  for (const specifier of imports) assert.match(specifier, /^node:(?:fs|path|process|url)$/, specifier);
  assert.doesNotMatch(source, /\bfetch\s*\(|node:(?:https?|net|tls|dns|child_process)/);
});
