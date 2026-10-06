// census.mjs, the D0 CLI (#3029). It reads a mongodump archive (or the
// built-in synthetic one), writes census.json, census.md and one live contract
// per namespace to a directory outside the repository, and prints counts only.
// Every output, stdout and stderr included, is scanned for the fixture's
// canary values.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

import { validateContract } from "../../../packages/db/src/validate-contract.ts";

import { SCANS, main } from "../census.mjs";
import {
  CANARIES,
  FIXTURE_DB,
  fixtureArchive,
} from "./fixtures/synthetic-archive-writer.mjs";

const script = fileURLToPath(new URL("../census.mjs", import.meta.url));
const repoRoot = resolve(dirname(script), "../..");
const HMAC_IDS = /hmac:[0-9a-f]{64}/g;
const FIXTURE = ["--fixture", "--source", "preview"];

/**
 * A final backup key stamped 2026-10-01T04:40:29Z. Every --archive run below
 * gets its own ledger through deps.ledgerEntriesDir, never this repository's,
 * so a ledger entry merged later cannot break these tests (lib/archive-age.mjs
 * has the one test that reads the real ledger).
 */
const ARCHIVE_KEY = "mongo/railway-2026-10-01T044029Z.archive.gz";

/** The same key, before the purge of purgeLedger(t, <a later time>). */
const STALE_KEY = ARCHIVE_KEY;

/** Every scan of plan §3 this slice implements: 1-8 and 10. */
const SECTION_IDS = [
  "dates",
  "edges",
  "ids",
  "indexes",
  "keys",
  "money",
  "namespaces",
  "references",
  "uniqueness",
  "writer_map",
];

/** The data namespaces of the fixture: no system database, no view. */
const CONTRACT_FILES = [
  `${FIXTURE_DB}.census_edges.json`,
  `${FIXTURE_DB}.rate_limit_hits.json`,
  `${FIXTURE_DB}.usermycashbacks.json`,
  `${FIXTURE_DB}.users.json`,
  `${FIXTURE_DB}.withdraws.json`,
  "scratch.tmp.json",
];

function run(args) {
  const child = spawnSync(process.execPath, [script, ...args], {
    encoding: "utf8",
    timeout: 120_000,
  });
  return { status: child.status, stdout: child.stdout, stderr: child.stderr };
}

/** main() in this process, so a test can act between the checks and a write. */
async function runInProcess(args, deps = {}) {
  let stdout = "";
  let stderr = "";
  const status = await main(args, {
    ...deps,
    stdout: (text) => {
      stdout += text;
    },
    stderr: (text) => {
      stderr += text;
    },
  });
  return { status, stdout, stderr };
}

function scratch(t) {
  const dir = mkdtempSync(join(tmpdir(), "census-test-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

/** An empty ledger entries directory: no apply, so any archive key passes. */
function emptyLedger(t) {
  const dir = join(scratch(t), "entries");
  mkdirSync(dir);
  return dir;
}

/** Every file under `dir`, relative and sorted. */
function filesUnder(dir) {
  return readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((entry) => !entry.isDirectory())
    .map((entry) => relative(dir, join(entry.parentPath, entry.name)))
    .sort();
}

/** Every output is free of canaries and of any 24-hex run outside an HMAC id. */
function assertClean(label, text) {
  for (const canary of CANARIES) {
    assert.ok(!text.includes(canary), `${label} leaked canary ${canary}`);
  }
  assert.doesNotMatch(
    text.replace(HMAC_IDS, "hmac"),
    /[0-9a-f]{24}/i,
    `${label} holds a 24-hex run outside an HMAC id`,
  );
}

test("--fixture --source preview writes the census and valid contracts with no fixture value anywhere", (t) => {
  const out = join(scratch(t), "run");
  const child = run([...FIXTURE, "--out", out]);
  // The fixture deliberately trips both blockers: a malformed document and an
  // unexpected non-empty database.
  assert.equal(child.status, 3, child.stderr);
  assert.deepEqual(filesUnder(out), [
    "census.json",
    "census.md",
    ...CONTRACT_FILES.map((file) => join("contracts", file)),
  ]);
  for (const file of filesUnder(out)) {
    assertClean(file, readFileSync(join(out, file), "utf8"));
    assert.equal(statSync(join(out, file)).mode & 0o777, 0o600, file);
  }
  assertClean("stdout", child.stdout);
  assertClean("stderr", child.stderr);
  assert.equal(statSync(out).mode & 0o777, 0o700);
  assert.equal(statSync(join(out, "contracts")).mode & 0o777, 0o700);

  const result = JSON.parse(readFileSync(join(out, "census.json"), "utf8"));
  assert.equal(result.schema, "migration-census/v1");
  assert.deepEqual(SCANS.map((s) => s.id).sort(), SECTION_IDS);
  assert.deepEqual(Object.keys(result.sections).sort(), SECTION_IDS);
  assert.deepEqual(result.blockers, {
    malformed_documents: 1,
    namespaces_without_metadata: 0,
    type_index_checks_not_evaluated: 0,
    unexpected_nonempty_databases: 1,
    unique_checks_not_evaluated: 0,
    unique_checks_with_parallel_arrays: 0,
    unknown_namespace_types: 0,
  });

  for (const file of CONTRACT_FILES) {
    const contract = JSON.parse(readFileSync(join(out, "contracts", file), "utf8"));
    const checked = validateContract(contract);
    assert.ok(checked.ok, `${file}: ${JSON.stringify(checked.errors)}`);
    assert.equal(contract.source, "preview", file);
    assert.equal(`${contract.namespace.db}.${contract.namespace.collection}.json`, file);
  }
  assert.match(child.stdout, /census: wrote /);
  assert.match(child.stdout, /28 documents/);
  assert.match(child.stdout, /6 contracts/);
  assert.match(child.stdout, /2 blockers/);
});

test("--archive reads a gzipped mongodump archive and matches the fixture run", async (t) => {
  const dir = scratch(t);
  const archive = join(dir, "fixture.archive.gz");
  writeFileSync(archive, fixtureArchive({ gzip: true }));
  const fromArchive = await runInProcess(
    [
      "--archive",
      archive,
      "--archive-key",
      ARCHIVE_KEY,
      "--expect-db",
      FIXTURE_DB,
      "--source",
      "preview",
      "--out",
      join(dir, "a"),
    ],
    { ledgerEntriesDir: emptyLedger(t) },
  );
  const fromFixture = run([...FIXTURE, "--out", join(dir, "b")]);
  assert.equal(fromArchive.status, 3, fromArchive.stderr);
  assert.equal(fromFixture.status, 3, fromFixture.stderr);
  const read = (name, file) => readFileSync(join(dir, name, file), "utf8");
  // The archive run records the key shape; the fixture run has no key.
  // Everything else, including the prelude server_version, matches.
  const comparable = (text) => {
    const json = JSON.parse(text);
    delete json.archive;
    return JSON.stringify(json).replace(HMAC_IDS, "hmac");
  };
  assert.equal(comparable(read("a", "census.json")), comparable(read("b", "census.json")));
  for (const file of CONTRACT_FILES) {
    const path = join("contracts", file);
    assert.equal(read("a", path), read("b", path), path);
  }
  // Two runs, two keys: no HMAC id of one run appears in the other.
  const ids = (name) => new Set(read(name, "census.json").match(HMAC_IDS));
  assert.ok(ids("a").size >= 1);
  for (const id of ids("a")) assert.ok(!ids("b").has(id), "an HMAC id repeated across runs");
});

test("--source is required and only preview or live is accepted", (t) => {
  const dir = scratch(t);
  const out = join(dir, "out");
  for (const args of [
    ["--fixture", "--out", out],
    ["--fixture", "--source", "code", "--out", out],
    ["--fixture", "--source", "LIVE", "--out", out],
    ["--fixture", "--source", "", "--out", out],
    ["--fixture", "--source", "preview", "--source", "live", "--out", out],
    ["--fixture", "--out", out, "--source"],
  ]) {
    const child = run(args);
    assert.equal(child.status, 2, args.join(" "));
    assert.match(child.stderr, /usage: node scripts\/migration\/census\.mjs/);
    assert.equal(existsSync(out), false, "a usage error creates nothing");
  }
});

test("--out inside this checkout is refused before anything is read or created", (t) => {
  t.after(() => rmSync(join(repoRoot, "census-out"), { recursive: true, force: true }));
  for (const out of [
    join(repoRoot, "census-out"),
    join(repoRoot, "scripts", "migration", "census-out"),
    repoRoot,
  ]) {
    const child = run([...FIXTURE, "--out", out]);
    assert.equal(child.status, 2, out);
    assert.match(child.stderr, /OUT_INSIDE_REPOSITORY/);
    assert.equal(existsSync(join(out, "census.json")), false);
  }
  assert.equal(existsSync(join(repoRoot, "census-out")), false);
  assert.equal(existsSync(join(repoRoot, "scripts", "migration", "census-out")), false);
});

test("--out is refused before the census runs when it is not a fresh private directory", (t) => {
  const dir = scratch(t);

  const full = join(dir, "full");
  mkdirSync(full);
  writeFileSync(join(full, "census.json"), "{}\n");
  let child = run([...FIXTURE, "--out", full]);
  assert.equal(child.status, 2, child.stderr);
  assert.match(child.stderr, /OUT_NOT_EMPTY/);
  assert.deepEqual(filesUnder(full), ["census.json"]);
  assert.equal(readFileSync(join(full, "census.json"), "utf8"), "{}\n");

  const target = join(dir, "target");
  mkdirSync(target);
  const link = join(dir, "link");
  symlinkSync(target, link);
  child = run([...FIXTURE, "--out", link]);
  assert.equal(child.status, 2, child.stderr);
  assert.match(child.stderr, /OUT_SYMLINK/);
  assert.deepEqual(readdirSync(target), []);

  const file = join(dir, "file");
  writeFileSync(file, "");
  child = run([...FIXTURE, "--out", file]);
  assert.equal(child.status, 2, child.stderr);
  assert.match(child.stderr, /OUT_NOT_DIRECTORY/);

  child = run([...FIXTURE, "--out", join(dir, "missing", "out")]);
  assert.equal(child.status, 2, child.stderr);
  assert.match(child.stderr, /OUT_PARENT_MISSING/);
  assert.equal(existsSync(join(dir, "missing")), false);

  // An existing empty directory is accepted and made private.
  const empty = join(dir, "empty");
  mkdirSync(empty);
  chmodSync(empty, 0o755);
  child = run([...FIXTURE, "--out", empty]);
  assert.equal(child.status, 3, child.stderr);
  assert.equal(statSync(empty).mode & 0o777, 0o700);
  assert.ok(existsSync(join(empty, "census.json")));
});

test("--out swapped for a symlink during the run is refused before the first write", async (t) => {
  const dir = scratch(t);
  const out = join(dir, "out");
  const elsewhere = join(dir, "elsewhere");
  mkdirSync(elsewhere);
  const child = await runInProcess([...FIXTURE, "--out", out], {
    beforeWrite(path) {
      if (basename(path) !== "census.json") return;
      renameSync(out, join(dir, "moved"));
      symlinkSync(elsewhere, out);
    },
  });
  assert.equal(child.status, 2, child.stderr);
  assert.match(child.stderr, /OUT_CHANGED/);
  assert.deepEqual(readdirSync(elsewhere), []);
  assert.deepEqual(readdirSync(join(dir, "moved")), []);
  assertClean("stderr", child.stderr);
});

test("--out replaced by another directory before the contracts are written is refused", async (t) => {
  const dir = scratch(t);
  const out = join(dir, "out");
  let swapped = false;
  const child = await runInProcess([...FIXTURE, "--out", out], {
    beforeWrite(path) {
      if (swapped || basename(dirname(path)) !== "contracts") return;
      swapped = true;
      renameSync(out, join(dir, "moved"));
      mkdirSync(join(out, "contracts"), { recursive: true, mode: 0o700 });
    },
  });
  assert.equal(child.status, 2, child.stderr);
  assert.match(child.stderr, /OUT_CHANGED/);
  assert.deepEqual(filesUnder(out), []);
  assert.deepEqual(filesUnder(join(dir, "moved")), ["census.json", "census.md"]);
});

test("--out moved into the repository during the run is refused by the containment re-check", async (t) => {
  // A stand-in repository outside the real one, so a failing check could not
  // write into this checkout.
  const dir = scratch(t);
  const fakeRepo = join(dir, "repo");
  mkdirSync(fakeRepo);
  const parent = join(dir, "outside");
  mkdirSync(parent);
  const out = join(parent, "out");
  const child = await runInProcess([...FIXTURE, "--out", out], {
    repoRoot: fakeRepo,
    beforeWrite(path) {
      if (basename(path) !== "census.json") return;
      renameSync(parent, join(fakeRepo, "outside"));
      symlinkSync(join(fakeRepo, "outside"), parent);
    },
  });
  assert.equal(child.status, 2, child.stderr);
  assert.match(child.stderr, /OUT_INSIDE_REPOSITORY/);
  assert.deepEqual(filesUnder(fakeRepo), []);
});

test("a contract file that appears before its write is never overwritten", async (t) => {
  const dir = scratch(t);
  const out = join(dir, "out");
  const planted = join(out, "contracts", `${FIXTURE_DB}.users.json`);
  const child = await runInProcess([...FIXTURE, "--out", out], {
    beforeWrite(path) {
      if (path.endsWith(`${FIXTURE_DB}.users.json`)) writeFileSync(planted, "{}\n");
    },
  });
  assert.equal(child.status, 1, child.stderr);
  assert.match(child.stderr, /census: cannot read or write \(EEXIST\)/);
  assert.equal(readFileSync(planted, "utf8"), "{}\n");
  assert.ok(!filesUnder(out).some((file) => file.includes(".census-")), "a scratch file was left");
});

test("--check-args validates the arguments and --out without reading or creating anything", async (t) => {
  const dir = scratch(t);
  const out = join(dir, "out");
  const archive = join(dir, "not-fetched-yet.archive.gz");
  const deps = { ledgerEntriesDir: emptyLedger(t) };
  const valid = [
    "--archive",
    archive,
    "--archive-key",
    ARCHIVE_KEY,
    "--expect-db",
    FIXTURE_DB,
    "--source",
    "live",
    "--out",
    out,
  ];
  let child = await runInProcess(["--check-args", ...valid], deps);
  assert.equal(child.status, 0, child.stderr);
  assert.equal(child.stdout, "census: arguments ok\n");
  assert.equal(existsSync(out), false);
  assert.equal(existsSync(archive), false);

  child = await runInProcess(["--check-args", ...valid.slice(0, 6), "--source", "production", "--out", out], deps);
  assert.equal(child.status, 2);
  assert.match(child.stderr, /usage: /);

  child = await runInProcess(["--check-args", ...valid.slice(0, 8), "--out", join(repoRoot, "census-out")], deps);
  assert.equal(child.status, 2);
  assert.match(child.stderr, /OUT_INSIDE_REPOSITORY/);
  assert.equal(existsSync(join(repoRoot, "census-out")), false);

  mkdirSync(out);
  writeFileSync(join(out, "census.json"), "{}\n");
  child = await runInProcess(["--check-args", ...valid], deps);
  assert.equal(child.status, 2);
  assert.match(child.stderr, /OUT_NOT_EMPTY/);
});

test("usage errors exit 2 and name no value", (t) => {
  const out = join(scratch(t), "out");
  for (const args of [
    [],
    ["--fixture"],
    [...FIXTURE],
    ["--archive", "x", "--source", "live", "--out", out],
    ["--archive", "x", "--archive-key", STALE_KEY, "--source", "live", "--out", out],
    ["--fixture", "--archive", "x", "--source", "live", "--out", out],
    ["--archive", "x", "--expect-db", FIXTURE_DB, "--source", "live", "--out", out],
    ["--check-args", "--archive", "x", "--expect-db", FIXTURE_DB, "--source", "live", "--out", out],
    ["--archive", "-", "--expect-db", FIXTURE_DB, "--source", "live", "--out", out],
    [...FIXTURE, "--archive-key", STALE_KEY, "--out", out],
    ["--check-args", ...FIXTURE, "--archive-key", STALE_KEY, "--out", out],
    [
      "--archive",
      "x",
      "--archive-key",
      STALE_KEY,
      "--archive-key",
      STALE_KEY,
      "--expect-db",
      FIXTURE_DB,
      "--source",
      "live",
      "--out",
      out,
    ],
    ["--archive", "x", "--expect-db", FIXTURE_DB, "--source", "live", "--out", out, "--archive-key"],
    ["--archive", "x", "--archive-key", "--expect-db", FIXTURE_DB, "--source", "live", "--out", out],
    [...FIXTURE, "--out", out, "--bogus"],
    ["--archive", "--out", out],
    [...FIXTURE, "--check-args", "--check-args", "--out", out],
  ]) {
    const child = run(args);
    assert.equal(child.status, 2, args.join(" "));
    assert.match(child.stderr, /usage: node scripts\/migration\/census\.mjs/);
    assert.equal(existsSync(out), false);
  }
});

test("a truncated archive fails with a code and an offset only, and writes nothing", async (t) => {
  const dir = scratch(t);
  const archive = join(dir, "truncated.archive");
  const bytes = fixtureArchive();
  writeFileSync(archive, bytes.subarray(0, Math.floor(bytes.length / 3)));
  const child = await runInProcess(
    [
      "--archive",
      archive,
      "--archive-key",
      ARCHIVE_KEY,
      "--expect-db",
      FIXTURE_DB,
      "--source",
      "live",
      "--out",
      join(dir, "out"),
    ],
    { ledgerEntriesDir: emptyLedger(t) },
  );
  assert.equal(child.status, 1);
  assert.match(child.stderr, /census: invalid archive \([a-z-]+ at \d+/);
  assertClean("stderr", child.stderr);
  assert.deepEqual(filesUnder(join(dir, "out")), []);
});

/** A purge entry applied at `appliedAt` (omitted when undefined). */
function purgeEntry(appliedAt) {
  return [
      "---",
      "step_id: purge-identity-documents",
      "environment: production",
      "plan_digest: 0123456789abcdef",
      "operator: founder",
      "approver: founder",
      'approval_quote: "approved"',
      "approved_at: 2026-10-01T00:00:00Z",
      ...(appliedAt === undefined ? [] : [`applied_at: ${appliedAt}`]),
      "pre_counts: none",
      "post_counts: none",
      "run_id: dashboard",
      "result: PASS",
      "---",
      "",
      `Pre-apply dump checked by ${CANARIES[0]}.`,
      "",
    ].join("\n");
}

/** A temporary ledger holding one purge, applied at `appliedAt` (omitted when undefined). */
function purgeLedger(t, appliedAt) {
  const dir = join(scratch(t), "entries");
  mkdirSync(dir);
  writeFileSync(join(dir, "2026-10-05-purge-identity-documents.md"), purgeEntry(appliedAt));
  return dir;
}

test("an archive not newer than the last ledgered apply is refused before --out or the archive is touched", async (t) => {
  const dir = scratch(t);
  const out = join(dir, "out");
  const archive = join(dir, "never-opened.archive.gz");
  const ledgerEntriesDir = purgeLedger(t, "2026-10-05T10:00:00Z");
  const args = ["--archive", archive, "--archive-key", STALE_KEY, "--expect-db", FIXTURE_DB, "--source", "live"];
  for (const argv of [
    ["--check-args", ...args, "--out", out],
    [...args, "--out", out],
    // The archive rule is checked before --out, so it wins over a refused one.
    ["--check-args", ...args, "--out", join(repoRoot, "census-out")],
  ]) {
    const child = await runInProcess(argv, { ledgerEntriesDir });
    assert.equal(child.status, 2, child.stderr);
    assert.match(child.stderr, /^census: ARCHIVE_NOT_NEWER_THAN_LAST_APPLY /);
    assert.match(child.stderr, /2026-10-01T04:40:29Z/);
    assert.match(child.stderr, /purge-identity-documents applied at 2026-10-05T10:00:00Z/);
    assert.equal(child.stdout, "");
    // Run mode creates --out before it opens the archive, and opening this
    // missing path would fail with exit 1: neither happened.
    assert.equal(existsSync(out), false);
    assert.equal(existsSync(archive), false);
    for (const value of [archive, STALE_KEY, dir, ledgerEntriesDir]) {
      assert.ok(!child.stderr.includes(value), "a path or key was printed");
    }
    assertClean("stderr", child.stderr);
  }
  assert.equal(existsSync(join(repoRoot, "census-out")), false);
});

test("an archive stamped after the last ledgered apply passes the archive rule", async (t) => {
  const dir = scratch(t);
  const out = join(dir, "out");
  const archive = join(dir, "fixture.archive.gz");
  writeFileSync(archive, fixtureArchive({ gzip: true }));
  const ledgerEntriesDir = purgeLedger(t, "2026-10-01T04:40:28Z");
  const args = ["--archive", archive, "--archive-key", STALE_KEY, "--expect-db", FIXTURE_DB, "--source", "live"];

  let child = await runInProcess(["--check-args", ...args, "--out", out], { ledgerEntriesDir });
  assert.equal(child.status, 0, child.stderr);
  assert.equal(child.stdout, "census: arguments ok\n");
  assert.equal(existsSync(out), false);

  child = await runInProcess([...args, "--out", out], { ledgerEntriesDir });
  assert.equal(child.status, 3, child.stderr);
  assert.ok(existsSync(join(out, "census.json")));
});

test("a ledger the archive rule cannot read, or a malformed key, stops the census before anything is created", async (t) => {
  const dir = scratch(t);
  const out = join(dir, "out");
  const archive = join(dir, "never-opened.archive.gz");
  const args = ["--archive", archive, "--expect-db", FIXTURE_DB, "--source", "live", "--out", out];
  const noAppliedAt = purgeLedger(t, undefined);
  for (const [argv, ledgerEntriesDir, code] of [
    [["--archive-key", STALE_KEY, ...args], noAppliedAt, "LEDGER_APPLY_TIME_MISSING"],
    [["--check-args", "--archive-key", STALE_KEY, ...args], noAppliedAt, "LEDGER_APPLY_TIME_MISSING"],
    [["--archive-key", STALE_KEY.replace("mongo/", "mongo/.incoming/"), ...args], purgeLedger(t, "2026-10-05T10:00:00Z"), "ARCHIVE_KEY_INVALID"],
    [["--check-args", "--archive-key", "mongo/railway-2026-10-01T04:40:29Z.archive.gz", ...args], undefined, "ARCHIVE_KEY_INVALID"],
  ]) {
    const child = await runInProcess(argv, { ledgerEntriesDir });
    assert.equal(child.status, 2, child.stderr);
    assert.match(child.stderr, new RegExp(`^census: ${code} `));
    assert.equal(existsSync(out), false);
    assert.ok(!child.stderr.includes(argv[argv.indexOf("--archive-key") + 1]), "the key was printed");
    assert.ok(!child.stderr.includes(dir), "a path was printed");
    assertClean("stderr", child.stderr);
  }
});

test("without deps the archive rule reads the ledger under the repository root, and fails closed without one", async (t) => {
  // No flag names the ledger: main() reads <repository root>/docs/migration/
  // ledger/entries. A temporary root stands in for the checkout here.
  const root = scratch(t);
  const out = join(scratch(t), "out");
  const archive = join(root, "never-opened.archive.gz");
  const args = [
    "--check-args",
    "--archive",
    archive,
    "--archive-key",
    STALE_KEY,
    "--expect-db",
    FIXTURE_DB,
    "--source",
    "live",
    "--out",
    out,
  ];
  let child = await runInProcess(args, { repoRoot: root });
  assert.equal(child.status, 2, child.stderr);
  assert.match(child.stderr, /^census: LEDGER_UNREADABLE /);

  const entries = join(root, "docs/migration/ledger/entries");
  mkdirSync(entries, { recursive: true });
  child = await runInProcess(args, { repoRoot: root });
  assert.equal(child.status, 0, child.stderr);
  assert.equal(child.stdout, "census: arguments ok\n");

  writeFileSync(join(entries, "2026-10-05-purge-identity-documents.md"), purgeEntry("2026-10-05T10:00:00Z"));
  child = await runInProcess(args, { repoRoot: root });
  assert.equal(child.status, 2, child.stderr);
  assert.match(child.stderr, /^census: ARCHIVE_NOT_NEWER_THAN_LAST_APPLY /);
  for (const value of [root, out, archive, STALE_KEY]) {
    assert.ok(!child.stderr.includes(value), "a path or key was printed");
  }
  assertClean("stderr", child.stderr);
  assert.equal(existsSync(out), false);
});
