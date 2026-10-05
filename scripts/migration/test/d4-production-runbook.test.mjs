// The production D4 runbook (#3012, docs/migration/d4-production-runbook.md)
// is the founder's script for seeding production and opening the stream. The
// exit tracker (scripts/migration/d4-exit-status.mjs) counts ledger steps,
// exit criteria and evidence files by id. If the tracker renames or adds an id
// and the runbook does not, the founder ledgers a step the tracker never
// counts, or emits evidence it never reads. These tests tie the two together,
// and hold the runbook to Amendment A1: PlanetScale Postgres is the target and
// Neon appears only as the fallback.

import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import {
  CRITERIA,
  EVIDENCE_SCHEMAS,
  PROFILES,
  STEP_IDS,
} from "../d4-exit-status.mjs";

const RUNBOOK_URL = new URL(
  "../../../docs/migration/d4-production-runbook.md",
  import.meta.url,
);
const INDEX_URL = new URL("../../../docs/migration/README.md", import.meta.url);
const REPO_ROOT = fileURLToPath(new URL("../../../", import.meta.url));

/** The runbook text, or "" when it does not exist yet. */
function readRunbook() {
  try {
    return readFileSync(fileURLToPath(RUNBOOK_URL), "utf8");
  } catch (error) {
    if (error.code === "ENOENT") return "";
    throw error;
  }
}

/**
 * The ids an export lists: the items of a list, or the values of a map from
 * a code name to its id (`STEP_IDS.seedLoad` is `d4-seed-load`). An item may
 * also be a record carrying its id as `id`, `schema` or `name`.
 */
function idsOf(name, value) {
  const items = Array.isArray(value) ? value : Object.values(value ?? {});
  const ids = items.map((item) =>
    typeof item === "string" ? item : (item?.id ?? item?.schema ?? item?.name),
  );
  assert.ok(ids.length > 0, `${name} lists no ids`);
  for (const id of ids) {
    assert.equal(typeof id, "string", `${name} has an entry without an id`);
  }
  return ids;
}

/** The ids the runbook does not show in backticks. */
function missingFrom(text, ids) {
  return ids.filter((id) => !text.includes(`\`${id}\``));
}

test("the runbook names every ledger step id the exit tracker reads", () => {
  const missing = missingFrom(readRunbook(), idsOf("STEP_IDS", STEP_IDS));
  assert.deepEqual(missing, [], `step ids missing from the runbook`);
});

test("the runbook names every exit criterion id", () => {
  const missing = missingFrom(readRunbook(), idsOf("CRITERIA", CRITERIA));
  assert.deepEqual(missing, [], `criterion ids missing from the runbook`);
});

test("the runbook names every evidence schema the tracker accepts", () => {
  const missing = missingFrom(
    readRunbook(),
    idsOf("EVIDENCE_SCHEMAS", EVIDENCE_SCHEMAS),
  );
  assert.deepEqual(missing, [], `evidence schemas missing from the runbook`);
});

/**
 * The criteria table's rows, by criterion id: the cells after "Met when",
 * which say whether the criterion gates production and preview.
 */
function criteriaTableRows(text) {
  const rows = new Map();
  for (const line of text.split("\n")) {
    const cells = line.split("|").map((cell) => cell.trim());
    const id = /^`([a-z0-9-]+)`$/.exec(cells[1] ?? "")?.[1];
    if (id !== undefined && CRITERIA.includes(id) && cells.length === 6) {
      rows.set(id, { production: cells[3], preview: cells[4] });
    }
  }
  return rows;
}

test("the criteria table marks gating exactly as the tracker's profiles do", () => {
  const rows = criteriaTableRows(readRunbook());
  assert.deepEqual([...rows.keys()], [...CRITERIA], "criteria table rows");
  const wrong = [];
  for (const [id, cells] of rows) {
    for (const environment of ["production", "preview"]) {
      const gates = PROFILES[environment].gating.includes(id);
      const says = cells[environment].startsWith("`gating`")
        ? true
        : cells[environment] === "`info`"
          ? false
          : null;
      if (says !== gates) wrong.push(`${id}/${environment}`);
    }
  }
  assert.deepEqual(
    wrong,
    [],
    "criteria whose gating cell disagrees with PROFILES",
  );
});

test("the runbook runs the images-coverage check", () => {
  assert.ok(
    readRunbook().includes("`images-coverage`"),
    "the runbook does not name `images-coverage`",
  );
});

test("the runbook targets PlanetScale and names Neon only as the fallback", () => {
  const text = readRunbook();
  assert.match(
    text,
    /PlanetScale Postgres 17/,
    "the runbook does not name PlanetScale Postgres 17",
  );
  const offending = text
    .split("\n")
    .map((line, index) => ({ line, number: index + 1 }))
    .filter(({ line }) => /neon/i.test(line) && !/fallback/i.test(line))
    .map(({ number }) => number);
  assert.deepEqual(
    offending,
    [],
    "lines that name Neon without calling it the fallback",
  );
});

test("docs/migration/README.md links the runbook", () => {
  const index = readFileSync(fileURLToPath(INDEX_URL), "utf8");
  assert.ok(
    /\]\(\.\/d4-production-runbook\.md(?:#[^)]*)?\)/.test(index),
    "README.md does not link ./d4-production-runbook.md",
  );
});

test("the runbook puts G7 before G5, since G5 runs through the production ops-run service that G7 precedes", () => {
  const text = readRunbook();
  const listG7 = text.search(/^\d+\. \*\*G7\*\*/m);
  const listG5 = text.search(/^\d+\. \*\*G5\*\*/m);
  assert.ok(listG7 >= 0 && listG5 >= 0, "section 1 does not list G5 and G7");
  assert.ok(listG7 < listG5, "section 1 lists G5 before G7");
  const sectionG7 = text.search(/^## \d+\. G7:/m);
  const sectionG5 = text.search(/^## \d+\. G5:/m);
  assert.ok(
    sectionG7 >= 0 && sectionG5 >= 0,
    "the runbook has no G5 or G7 section",
  );
  assert.ok(
    sectionG7 < sectionG5,
    "the G5 section comes before the G7 section",
  );
});

/** The text of the `## <n>. <title>` section whose title starts with `title`. */
function section(text, title) {
  const lines = text.split("\n");
  const start = lines.findIndex((line) =>
    new RegExp(`^## \\d+\\. ${title}`).test(line),
  );
  if (start < 0) return "";
  const end = lines.findIndex((line, index) => index > start && /^## /.test(line));
  return lines.slice(start, end < 0 ? undefined : end).join("\n");
}

/** Every `.ts` file under a repository directory, recursively. */
function sourcesUnder(directory) {
  const root = join(REPO_ROOT, directory);
  return readdirSync(root, { recursive: true })
    .map(String)
    .filter((file) => file.endsWith(".ts"))
    .map((file) => readFileSync(join(root, file), "utf8"));
}

/**
 * Every SYNC_BRIDGE_* variable the bridge's source names, except the test
 * tiers' own (`SYNC_BRIDGE_TEST_*`, `SYNC_BRIDGE_REQUIRE_*`).
 */
function bridgeVariables() {
  const names = new Set();
  for (const text of sourcesUnder("apps/sync-bridge/src")) {
    for (const [name] of text.matchAll(/\bSYNC_BRIDGE_[A-Z][A-Z0-9_]*\b/g)) {
      if (!/^SYNC_BRIDGE_(?:TEST|REQUIRE)_/.test(name)) names.add(name);
    }
  }
  return [...names].sort();
}

/**
 * The compare's credential files and its dead-man: the register's HMAC key
 * (the key the loader takes as --hmac-key-file and the bridge will share),
 * the canary signing key, and the compare's own dead-man URL.
 */
const COMPARE_CREDENTIALS = [
  "COMPARE_HMAC_KEY_FILE",
  "COMPARE_CANARY_SIGNING_KEY_FILE",
  "COMPARE_DEADMAN_URL",
];

/** The first cell of every table row in `text`. */
function firstCells(text) {
  return text
    .split("\n")
    .filter((line) => line.startsWith("|"))
    .map((line) => line.split("|")[1] ?? "");
}

test("section 9 has a credential row for every variable the bridge reads and for the compare's key files", () => {
  const variables = bridgeVariables();
  assert.ok(
    variables.includes("SYNC_BRIDGE_PAGE_URL"),
    "the bridge source names no SYNC_BRIDGE_PAGE_URL",
  );
  const compareSource = [
    ...sourcesUnder("apps/migration-compare/src"),
    ...sourcesUnder("apps/migration-compare/bin"),
  ].join("\n");
  for (const name of COMPARE_CREDENTIALS) {
    assert.ok(compareSource.includes(name), `the compare no longer reads ${name}`);
  }
  const cells = firstCells(section(readRunbook(), "Credentials"));
  const missing = [...variables, ...COMPARE_CREDENTIALS].filter(
    (name) => !cells.some((cell) => cell.includes(`\`${name}\``)),
  );
  assert.deepEqual(missing, [], "variables without a row in section 9");
  assert.ok(
    cells.some((cell) => cell.includes("`--hmac-key-file`")),
    "section 9 has no row for the loader's --hmac-key-file",
  );
});

/**
 * Repository paths the runbook cites in code (inline or fenced): tokens that
 * start at a top-level directory, cut at the first placeholder or shell
 * character, with trailing punctuation dropped.
 */
function citedPaths(text) {
  const code = [
    ...[...text.matchAll(/^```[^\n]*\n([\s\S]*?)^```/gm)].map((match) => match[1]),
    ...[...text.matchAll(/`([^`\n]+)`/g)].map((match) => match[1]),
  ].join("\n");
  const paths = new Set();
  for (const [, path] of code.matchAll(
    /(?:^|[\s'"(=])((?:apps|packages|scripts|docs|\.depot)\/[A-Za-z0-9_./-]+)/gm,
  )) {
    paths.add(path.replace(/[.,;:]+$/, ""));
  }
  return [...paths].sort();
}

test("the runbook verifies the load with migration-loader verify, and every repository path it cites exists", () => {
  const text = readRunbook();
  const load = section(text, "The load through migration-loader");
  assert.match(
    load,
    /`migration-loader verify`/,
    "section 6 does not name `migration-loader verify` as the verify entry point",
  );
  assert.ok(
    existsSync(join(REPO_ROOT, "apps/migration-loader/src/verify-command.ts")),
    "apps/migration-loader/src/verify-command.ts is gone",
  );
  const paths = citedPaths(text);
  assert.ok(paths.length > 0, "the runbook cites no repository path");
  const missing = paths.filter((path) => !existsSync(join(REPO_ROOT, path)));
  assert.deepEqual(missing, [], "cited paths that do not exist on this commit");
});

test("section 8 initialises the bridge before the first run and waits for lag 0 with status", () => {
  const open = section(readRunbook(), "Stream open");
  const init = open.indexOf("init --archive-meta");
  const run = open.search(/sync-bridge\.ts run\b|`run`/);
  assert.ok(init >= 0, "section 8 does not run `init --archive-meta`");
  assert.ok(run > init, "section 8 does not run the bridge after init");
  assert.match(open, /status --wait-lag-zero/, "section 8 has no lag-0 wait");
  for (const exit of ["4", "5", "6"]) {
    assert.match(
      open,
      new RegExp(`\\bexit(?:s)? (?:[0-9, ]+(?:and|or) )?${exit}\\b|\\| ${exit} +\\|`),
      `section 8 does not explain exit ${exit}`,
    );
  }
});
