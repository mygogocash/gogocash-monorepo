import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

// docs/migration/script-disposition.md gives every file of
// docs/migration/script-inventory.json one verdict (Stage 5, task 3, #6423).
// This test counts the rows of that table against the inventory and fails when
// they differ, so a script that is added to or dropped from the inventory
// cannot go without a verdict. It also checks the tables built on those rows:
// the production audit and count tools, the quest operator lines and the
// #6423 proof table. Tasks 11a and 11b remove the inventory and its tooling,
// and this test goes with them.
const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const DOC = "docs/migration/script-disposition.md";
const INVENTORY = "docs/migration/script-inventory.json";

const KEEP = "keep (has a Postgres path)";
const RETIRE = "retire with Mongo";
const PORT = "keep and port";
const VERDICTS = [KEEP, RETIRE, PORT];
const PROOF_VERDICTS = [
  "prove against the throwaway restore (P5)",
  "waive",
  "re-scope to a Postgres-only check",
];
const AWAITING = "awaiting the founder's confirmation";
const RUNS_ON_POSTGRES = "Runs on Postgres (";
const NO_DIFFERENCE = { missing: [], extra: [], repeated: [] };

const read = (file) => readFileSync(path.join(REPO_ROOT, file), "utf8");

/** The lines under each numbered heading ("## 1. ...") and under "## Counts", by key. */
function sectionsOf(markdown) {
  const sections = new Map();
  let lines = null;
  for (const line of markdown.split("\n")) {
    if (line.startsWith("## ")) {
      lines = null;
      const heading = /^## (?:(\d+)\. |(Counts)$)/.exec(line);
      if (heading) {
        const key = heading[1] ?? heading[2];
        assert.ok(!sections.has(key), `the heading of section ${key} appears twice`);
        lines = [];
        sections.set(key, lines);
      }
    } else if (lines) {
      lines.push(line);
    }
  }
  return sections;
}

function required(sections, key) {
  const lines = sections.get(key);
  assert.ok(lines, `${DOC} has no section "${key}"`);
  return lines;
}

const cellsOf = (line) =>
  line
    .replace(/^\|/, "")
    .replace(/\|$/, "")
    .split("|")
    .map((cell) => cell.trim());

/** The first pipe table under a heading, as rows keyed by the header's column names. */
function tableOf(lines, what) {
  const start = lines.findIndex((line) => line.startsWith("|"));
  assert.ok(start >= 0, `${what}: no table found`);
  const raw = [];
  for (let i = start; i < lines.length && lines[i].startsWith("|"); i += 1) raw.push(cellsOf(lines[i]));
  const [header, divider, ...body] = raw;
  assert.ok(
    divider && divider.every((cell) => /^-+$/.test(cell)),
    `${what}: the table has no divider line under its header`,
  );
  return body.map((cells, i) => {
    assert.equal(
      cells.length,
      header.length,
      `${what}: row ${i + 1} has ${cells.length} cells, the header has ${header.length} (a stray "|" in a cell?)`,
    );
    return Object.fromEntries(header.map((name, c) => [name, cells[c]]));
  });
}

/** One path in backticks, optionally followed by " (locked)". */
function pathOf(cell, what) {
  const match = /^`([^`]+)`(?: \(locked\))?$/.exec(cell);
  assert.ok(match, `${what}: expected one path in backticks, got: ${cell}`);
  return match[1];
}

/** A verdict cell holds exactly one of the three verdict labels and nothing else. */
function verdictOf(cell, what) {
  const label = cell.replace(/^`(.*)`$/, "$1");
  assert.ok(
    VERDICTS.includes(label),
    `${what}: "${cell}" is not exactly one verdict (${VERDICTS.join(" | ")})`,
  );
  return label;
}

/** What differs between the files of a table and the files of the inventory. */
function compareFiles(tableFiles, inventoryFiles) {
  const inTable = new Set(tableFiles);
  const inInventory = new Set(inventoryFiles);
  return {
    missing: inventoryFiles.filter((file) => !inTable.has(file)),
    extra: tableFiles.filter((file) => !inInventory.has(file)),
    repeated: [...new Set(tableFiles.filter((file, i) => tableFiles.indexOf(file) !== i))],
  };
}

function describeDifference(difference, tableCount, inventoryCount, what) {
  const part = (label, list) =>
    list.length ? `\n  ${label} (${list.length}): ${list.slice(0, 10).join(", ")}${list.length > 10 ? ", ..." : ""}` : "";
  return (
    `${what}: the table has ${tableCount} rows and the inventory side has ${inventoryCount}.` +
    part("no row for", difference.missing) +
    part("row for a file that does not belong", difference.extra) +
    part("rows repeated", difference.repeated) +
    `\nFix the rows in ${DOC}.`
  );
}

const founderLineIsFilled = (line) => line.includes(AWAITING) || VERDICTS.some((verdict) => line.includes(verdict));

function load() {
  const sections = sectionsOf(read(DOC));
  const inventory = JSON.parse(read(INVENTORY));
  const files = tableOf(required(sections, "1"), "section 1").map((row) => ({
    file: pathOf(row.File, "section 1, File cell"),
    verdict: row.Verdict,
    basis: row.Basis,
  }));
  return { sections, inventory, inventoryFiles: inventory.rows.map((row) => row.file), files };
}

test("section 1 has one row for each file of script-inventory.json", () => {
  const { inventoryFiles, files } = load();
  const difference = compareFiles(files.map((row) => row.file), inventoryFiles);
  assert.deepEqual(
    difference,
    NO_DIFFERENCE,
    describeDifference(difference, files.length, inventoryFiles.length, "section 1"),
  );
  assert.equal(files.length, inventoryFiles.length);
});

test("every row of section 1 has exactly one verdict", () => {
  for (const row of load().files) verdictOf(row.verdict, row.file);
});

test("the Counts table equals the rows of section 1 and the inventory", () => {
  const { sections, inventoryFiles, files } = load();
  const verdicts = files.map((row) => verdictOf(row.verdict, row.file));
  const rows = tableOf(required(sections, "Counts"), "Counts").map((row) => [row.Verdict.replace(/`/g, ""), Number(row.Rows)]);
  const labels = rows.map(([label]) => label);
  assert.deepEqual(
    labels.filter((label, at) => labels.indexOf(label) !== at),
    [],
    "Counts: a label has more than one row, and a Map would keep only one of its numbers",
  );
  assert.equal(rows.length, VERDICTS.length + 1, "Counts: one row for each verdict and the Total, no more");
  const stated = new Map(rows);
  for (const label of VERDICTS) {
    assert.equal(stated.get(label), verdicts.filter((verdict) => verdict === label).length, `Counts: rows with "${label}"`);
  }
  const totals = [...stated].filter(([label]) => label.startsWith("Total"));
  assert.equal(totals.length, 1, "Counts: one Total row");
  assert.equal(totals[0][1], inventoryFiles.length, "Counts: Total against script-inventory.json");
});

test("the rows by folder and the number of tests match the inventory", () => {
  const { sections, inventoryFiles } = load();
  const text = required(sections, "Counts").join("\n");
  const match = /(\d+) rows: (\d+) under `apps\/api\/scripts` and (\d+) under `scripts`\. (\d+) of them are tests/.exec(text);
  assert.ok(match, "Counts: the line '<n> rows: <n> under `apps/api/scripts` and <n> under `scripts`. <n> of them are tests' is missing");
  assert.deepEqual(match.slice(1).map(Number), [
    inventoryFiles.length,
    inventoryFiles.filter((file) => file.startsWith("apps/api/scripts/")).length,
    inventoryFiles.filter((file) => file.startsWith("scripts/")).length,
    inventoryFiles.filter((file) => /\.(test|spec)\.[a-z]+$/.test(file)).length,
  ]);
});

test("section 2 lists each production audit and count tool once, with a line for the founder", () => {
  const { sections, files } = load();
  const verdicts = new Map(files.map((row) => [row.file, verdictOf(row.verdict, row.file)]));
  const refusers = new Set(
    tableOf(required(sections, "3"), "section 3")
      .map((row) => /^`(apps\/[^`]+\.ts)`$/.exec(row.Item)?.[1])
      .filter(Boolean),
  );
  const expected = files
    .map((row) => row.file)
    .filter(
      (file) => /^apps\/api\/scripts\/(audit|count)-[^/]+\.[cm]?[jt]s$/.test(file) && !/\.(test|spec)\./.test(file) && !refusers.has(file),
    );
  const tools = tableOf(required(sections, "2"), "section 2");
  const listed = tools.map((row) => pathOf(row.Tool, "section 2, Tool cell"));
  const difference = compareFiles(listed, expected);
  assert.deepEqual(difference, NO_DIFFERENCE, describeDifference(difference, listed.length, expected.length, "section 2"));
  for (const row of tools) {
    const file = pathOf(row.Tool, "section 2, Tool cell");
    assert.equal(verdictOf(row.Default, file), RETIRE, `${file}: the default under decision 1 = A is retire`);
    assert.notEqual(verdicts.get(file), KEEP, `${file}: a tool with no Postgres path is not a keep row`);
    assert.ok(founderLineIsFilled(row["Founder's line"]), `${file}: the founder's line is empty`);
  }
});

test("section 3 has a keep-or-retire line for operate-quest-conversion-score and for QuestProvisionalScoreOperatorRuntime", () => {
  const { sections, files } = load();
  const inSection1 = new Set(files.map((row) => row.file));
  const rows = tableOf(required(sections, "3"), "section 3");
  for (const needle of ["apps/api/scripts/operate-quest-conversion-score.ts", "QuestProvisionalScoreOperatorRuntime"]) {
    const row = rows.find((candidate) => candidate.Item.includes(needle));
    assert.ok(row, `section 3 has no row for ${needle}`);
    assert.equal(verdictOf(row.Default, needle), RETIRE, `${needle}: the default under decision 1 = A is retire`);
    assert.ok(founderLineIsFilled(row["Founder's line"]), `${needle}: the founder's line is empty`);
  }
  for (const row of rows) {
    const bare = /^`(apps\/[^`]+\.ts)`$/.exec(row.Item)?.[1];
    if (bare) assert.ok(inSection1.has(bare), `section 3 names ${bare}, which is not a row of section 1`);
  }
});

test("the proof table covers exactly the scripts that run on Postgres", () => {
  const { sections, files } = load();
  const runOnPostgres = files.filter((row) => row.basis.startsWith(RUNS_ON_POSTGRES));
  for (const row of runOnPostgres) {
    assert.equal(verdictOf(row.verdict, row.file), KEEP, `${row.file} runs on Postgres, so it is a keep row`);
  }
  const proof = tableOf(required(sections, "4"), "section 4");
  const listed = proof.map((row) => pathOf(row.Script, "section 4, Script cell"));
  const difference = compareFiles(listed, runOnPostgres.map((row) => row.file));
  assert.deepEqual(difference, NO_DIFFERENCE, describeDifference(difference, listed.length, runOnPostgres.length, "section 4"));
  for (const row of proof) {
    const file = pathOf(row.Script, "section 4, Script cell");
    assert.ok(PROOF_VERDICTS.includes(row.Verdict), `${file}: "${row.Verdict}" is not one of ${PROOF_VERDICTS.join(" | ")}`);
    assert.match(row.Command, /^`[^`]+`$/, `${file}: the command is not one command in backticks`);
    assert.ok(row['What "same counts" means'].length > 0, `${file}: no meaning of "same counts"`);
  }
});

test("section 4 names the commit the dry runs run from", () => {
  const text = required(load().sections, "4").join("\n");
  assert.match(text, /\*\*Pinned commit\.\*\* The dry runs run from `[0-9a-f]{40}`/);
});

test("the file holds no local path and no email address", () => {
  const markdown = read(DOC);
  assert.doesNotMatch(markdown, /\/Users\/|\/home\/|~\//);
  assert.doesNotMatch(markdown, /[\w.+-]+@[\w-]+\.[\w.]+/);
});

// The checks above are only as good as the helpers under them, so these feed
// the helpers rows that are wrong.
test("compareFiles reports a missing, an extra and a repeated file", () => {
  assert.deepEqual(compareFiles(["a", "b", "b", "x"], ["a", "b", "c"]), { missing: ["c"], extra: ["x"], repeated: ["b"] });
  assert.deepEqual(compareFiles(["b", "a"], ["a", "b"]), NO_DIFFERENCE);
});

test("verdictOf takes one verdict and refuses none, two or an unknown label", () => {
  assert.equal(verdictOf(RETIRE, "x"), RETIRE);
  assert.equal(verdictOf("`" + KEEP + "`", "x"), KEEP);
  for (const bad of ["", "retire", "keep", "delete", `${KEEP} / ${RETIRE}`, `${RETIRE} ${PORT}`]) {
    assert.throws(() => verdictOf(bad, "x"), /is not exactly one verdict/, JSON.stringify(bad));
  }
});

test("tableOf refuses a row with a stray cell, a table with no divider and a section with no table", () => {
  assert.deepEqual(tableOf(["", "| A | B |", "| --- | --- |", "| 1 | 2 |", "", "text"], "t"), [{ A: "1", B: "2" }]);
  assert.throws(() => tableOf(["| A | B |", "| --- | --- |", "| 1 | 2 | 3 |"], "t"), /row 1 has 3 cells/);
  assert.throws(() => tableOf(["| A | B |", "| 1 | 2 |"], "t"), /no divider line/);
  assert.throws(() => tableOf(["no table here"], "t"), /no table found/);
});

test("sectionsOf splits on the numbered headings and refuses a repeated one", () => {
  const sections = sectionsOf("# T\n\n## Counts\nc\n\n## How it was measured\nm\n\n## 1. One\na\nb\n\n## 2. Two\nz");
  assert.deepEqual([...sections.keys()], ["Counts", "1", "2"]);
  assert.deepEqual(sections.get("1"), ["a", "b", ""]);
  assert.throws(() => sectionsOf("## 1. One\n## 1. Again"), /appears twice/);
  assert.throws(() => required(sections, "9"), /has no section "9"/);
});

test("pathOf takes one path in backticks with an optional locked marker", () => {
  assert.equal(pathOf("`apps/api/scripts/a.ts`", "x"), "apps/api/scripts/a.ts");
  assert.equal(pathOf("`apps/api/scripts/a.ts` (locked)", "x"), "apps/api/scripts/a.ts");
  for (const bad of ["apps/api/scripts/a.ts", "`a.ts` and `b.ts`", ""]) {
    assert.throws(() => pathOf(bad, "x"), /expected one path in backticks/, JSON.stringify(bad));
  }
});
