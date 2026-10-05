// The rehearsal-branch age check (#3022, #3009, Amendment A1, errata 10):
// the evaluator over an injected branch list, its value-free report and the
// CLI. --live exits 4 and makes no request: the PlanetScale branch-list API
// is UNVERIFIED (G3 / spike S5). Synthetic branch lists only.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  EXIT,
  LIVE_REFUSAL,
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

const CONNECTION = "postgres://etl_loader:supersecret@aws.connect.psdb.cloud:5432/gogocash";
const ORG_ID = "org_01J9ABCDEFGHJKMNPQRSTVWXYZ";
const HOSTNAME = "aws-ap-southeast-1.psdb.cloud";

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

test("branches that are not rehearsal-* are ignored, and a list with none passes", () => {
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

  const none = evaluateBranchAges(
    [
      { name: "main", created_at: ago(400 * DAY) },
      { name: HOSTNAME, created_at: ago(400 * DAY) },
    ],
    { now: NOW },
  );
  assert.equal(none.result, "PASS");
  assert.equal(none.rehearsal, 0);
  assert.equal(evaluateBranchAges([], { now: NOW }).result, "PASS");
  assert.equal(evaluateBranchAges([], { now: NOW }).failure, null);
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

test("a listing that is not a list of { name, created_at } entries fails closed; an empty list passes", () => {
  assert.equal(evaluateBranchAges([], { now: NOW }).result, "PASS");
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
      {
        name: "main",
        created_at: ago(400 * DAY),
        id: "secret-branch-id-1",
        connection_string: CONNECTION,
        org_id: ORG_ID,
        hostname: HOSTNAME,
      },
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
  for (const value of [
    "main",
    "secret-branch-id-1",
    "::error::",
    "2026-13-01",
    ago(DAY + 2 * HOUR),
    CONNECTION,
    ORG_ID,
    HOSTNAME,
    "postgres://",
    "supersecret",
    "psdb.cloud",
  ]) {
    assert.ok(!text.includes(value), `the report must not print ${JSON.stringify(value)}`);
  }
  assert.deepEqual(formatReport(evaluateBranchAges([], { now: NOW })), [
    "rehearsal-branch-age: PASS (0 branches listed: 0 rehearsal-*, 0 ignored; 0 over 7 days, 0 created_at unreadable or in the future)",
  ]);
  assert.deepEqual(formatReport(evaluateBranchAges([null], { now: NOW })), [
    "rehearsal-branch-age: FAIL (the listing is not a list of { name, created_at } entries)",
  ]);
});

test("a rehearsal name that contains a hostname is withheld and still fails when it is over 7 days", () => {
  const name = `rehearsal-${HOSTNAME}`;
  const report = evaluateBranchAges(
    [{ name, created_at: ago(8 * DAY), connection_string: CONNECTION, org_id: ORG_ID }],
    { now: NOW },
  );
  assert.equal(report.result, "FAIL");
  assert.equal(report.branches[0].name, "(name withheld)");
  assert.equal(report.branches[0].status, "over-age");
  const text = formatReport(report).join("\n");
  for (const value of [name, HOSTNAME, CONNECTION, ORG_ID, "example", "psdb"]) {
    assert.ok(!text.includes(value), text);
  }
});

/** Runs main() with captured output. `readFile` replaces the listing read. */
async function run(argv, deps = {}) {
  const out = [];
  const err = [];
  const code = await main(argv, {
    io: { out: (line) => out.push(line), err: (line) => err.push(line) },
    now: () => NOW,
    ...deps,
  });
  return { code, out: out.join("\n"), err: err.join("\n") };
}

test("--live exits 4 with the fixed unverified message and reads nothing", async () => {
  let reads = 0;
  const refused = await run(["--live", "--branches-file", CONNECTION], {
    readFile: () => {
      reads += 1;
      return "[]";
    },
    now: () => {
      throw new Error("clock must not run");
    },
  });
  assert.equal(refused.code, EXIT.LIVE_UNVERIFIED);
  assert.equal(reads, 0);
  assert.equal(refused.err, `rehearsal-branch-age: ${LIVE_REFUSAL}`);
  assert.match(refused.err, /PlanetScale branch-list API is UNVERIFIED \(G3 \/ spike S5\)/);
  assert.match(refused.err, /no request was made/);
  assert.equal(refused.out, "");
  for (const value of [CONNECTION, "postgres://", "supersecret", "psdb.cloud"]) {
    assert.ok(!refused.err.includes(value), refused.err);
  }

  const assigned = await run(["--live=true"]);
  assert.equal(assigned.code, 4);
  assert.equal(assigned.err, `rehearsal-branch-age: ${LIVE_REFUSAL}`);
  assert.equal(assigned.out, "");
});

test("the CLI reads a listing file: exit 0 when every rehearsal branch is within 7 days or there are none, exit 1 when one is older", async () => {
  const dir = mkdtempSync(join(tmpdir(), "rehearsal-branch-age-"));
  try {
    const file = (name, value) => {
      const path = join(dir, name);
      writeFileSync(path, typeof value === "string" ? value : JSON.stringify(value));
      return path;
    };
    const young = file("young.json", [
      { name: "main", created_at: ago(90 * DAY), connection_string: CONNECTION, org_id: ORG_ID, hostname: HOSTNAME },
      { name: "rehearsal-a", created_at: ago(6 * DAY + 23 * HOUR) },
    ]);
    const old = file("old.json", [
      { name: "main", created_at: ago(90 * DAY) },
      { name: "rehearsal-a", created_at: ago(7 * DAY + HOUR) },
    ]);
    const passed = await run(["--branches-file", young]);
    assert.equal(passed.code, 0, passed.err);
    assert.match(passed.out, /^rehearsal-branch-age: PASS \(2 branches listed: 1 rehearsal-\*, 1 ignored; 0 over 7 days/);
    assert.match(passed.out, /rehearsal-a 6d 23h 0m old: ok/);
    for (const value of [CONNECTION, ORG_ID, HOSTNAME, "main", "postgres://", "supersecret"]) {
      assert.ok(!`${passed.out}\n${passed.err}`.includes(value), value);
    }
    const failed = await run(["--branches-file", old]);
    assert.equal(failed.code, 1);
    assert.match(failed.out, /rehearsal-a 7d 1h 0m old: over 7 days/);

    const none = await run([
      "--branches-file",
      file("none.json", [{ name: "main", created_at: ago(400 * DAY), hostname: HOSTNAME, org_id: ORG_ID }]),
    ]);
    assert.equal(none.code, 0, none.err);
    assert.match(none.out, /PASS \(1 branches listed: 0 rehearsal-\*/);
    assert.ok(!none.out.includes(HOSTNAME));
    assert.ok(!none.out.includes(ORG_ID));
    assert.ok(!none.out.includes("main"));

    const empty = await run(["--branches-file", file("empty.json", [])]);
    assert.equal(empty.code, 0, empty.err);
    assert.match(empty.out, /PASS \(0 branches listed: 0 rehearsal-\*/);

    // --now replaces the clock (a strict UTC time), so a listing can be replayed.
    const replayed = await run(["--branches-file", old, "--now", ago(2 * DAY)], { now: () => Number.NaN });
    assert.equal(replayed.code, 0, replayed.err);

    const liveWithFile = await run(["--branches-file", young, "--live"], {
      readFile: () => {
        throw new Error(`read ${CONNECTION}`);
      },
    });
    assert.equal(liveWithFile.code, 4);
    assert.equal(liveWithFile.out, "");
    assert.ok(!liveWithFile.err.includes(CONNECTION));
    assert.ok(!liveWithFile.err.includes("read postgres"));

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

test("run as a script, --live exits 4 and the source makes no network call", () => {
  const result = spawnSync(process.execPath, [CLI, "--live"], { encoding: "utf8" });
  assert.equal(result.status, 4, result.stderr);
  assert.equal(result.stderr, `rehearsal-branch-age: ${LIVE_REFUSAL}\n`);
  assert.equal(result.stdout, "");
  // Zero dependencies and nothing that could reach a network.
  const source = readFileSync(CLI, "utf8");
  const imports = [...source.matchAll(/^import\s[^;]*?from\s+"([^"]+)";/gms)].map((match) => match[1]);
  assert.ok(imports.length > 0);
  for (const specifier of imports) assert.match(specifier, /^node:(?:fs|path|process|url)$/, specifier);
  assert.doesNotMatch(source, /\bfetch\s*\(|node:(?:https?|net|tls|dns|child_process)/);
  assert.doesNotMatch(source, /api\.planetscale\.com|neon\.tech|railway\.app/);
});
