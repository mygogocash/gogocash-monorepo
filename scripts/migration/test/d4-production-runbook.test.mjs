// The production D4 runbook (#3012, docs/migration/d4-production-runbook.md)
// is the founder's script for seeding production and opening the stream. The
// exit tracker (scripts/migration/d4-exit-status.mjs) counts ledger steps,
// exit criteria and evidence files by id. If the tracker renames or adds an id
// and the runbook does not, the founder ledgers a step the tracker never
// counts, or emits evidence it never reads. These tests tie the two together,
// and hold the runbook to Amendment A1: PlanetScale Postgres is the target and
// Neon appears only as the fallback.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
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
