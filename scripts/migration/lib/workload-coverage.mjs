// The D4-P workload coverage report (#3014, P3): which planned
// (collection x op) cells a change stream observed, how often, and whether
// anything outside the plan appeared.
//
// Input. A workload plan (workload-plan.mjs) and a tally of change events
// already reduced to { coll, op }. The tally never sees a document, a
// documentKey or an id.
//
// Value-free. The report holds collection names from the committed code
// contracts, the four op names, counts, a run id, a server version and a
// target label. `assertCoverageValueFree` refuses anything else; its error
// names the path and the rule, never the value it refused.
//
// Tracker evidence. The D4 exit tracker (d4-exit-status.mjs) reads only its
// own `d4-coverage/v1` files, so `workloadEvidence` turns a PASS report into
// one: environment preview, source workload, and per collection the observed
// insert, update, replace and delete counts.

import { WORKLOAD_OPS } from "./workload-plan.mjs";

export const COVERAGE_SCHEMA = "d4p-workload-coverage/v1";
/** The tracker's coverage schema, `EVIDENCE_SCHEMAS.coverage` in d4-exit-status.mjs. */
export const EVIDENCE_SCHEMA = "d4-coverage/v1";
/**
 * The one name the workload's evidence file has: lower-case kebab, so the
 * tracker can print it, and fixed, so a directory holds one run's file.
 */
export const EVIDENCE_FILE = "coverage-workload-preview.json";

const PLAN_SCHEMA = "d4p-workload-plan/v1";
const BASIS = "reachable-from-code-refs";
const RESERVED_PREFIX = "_d4p_";
const SEPARATOR = "\u0000";
const RUN_ID = /^[A-Za-z0-9._-]{1,64}$/;
const SERVER_VERSION = /^\d+\.\d+\.\d+$/;
const TARGETS = ["existing-replica-set", "fresh-container"];
const CELL_STATUSES = ["covered", "missing"];
const REPORT_STATUSES = ["PASS", "FAIL"];
/** What a markdown cell may hold: no pipe, backtick, space or newline. */
const TABLE_TEXT = /^[A-Za-z0-9_.-]{1,120}$/;

/** A refusal whose message names a path and a rule, never a value. */
export class CoverageReportError extends Error {
  constructor(path, rule) {
    super(`${path}: refused (rule ${rule})`);
    this.name = "CoverageReportError";
  }
}

const keyOf = (collection, op) => `${collection}${SEPARATOR}${op}`;

/**
 * Count reduced events per (collection, op). Events on the workload's own
 * `_d4p_` collections (the start and end markers) are not counted.
 */
export function tallyEvents(events) {
  const tally = new Map();
  let index = 0;
  for (const event of events) {
    const at = `events[${index}]`;
    index += 1;
    if (typeof event?.coll !== "string") throw new CoverageReportError(`${at}.coll`, "not-a-string");
    if (typeof event.op !== "string") throw new CoverageReportError(`${at}.op`, "not-a-string");
    if (event.coll.startsWith(RESERVED_PREFIX)) continue;
    const key = keyOf(event.coll, event.op);
    tally.set(key, (tally.get(key) ?? 0) + 1);
  }
  return tally;
}

/**
 * Compare a tally with a plan. PASS only when every cell was observed at
 * least `expected` times and nothing outside the plan was observed.
 */
export function coverageReport(plan, tally, { runId, serverVersion, target }) {
  if (plan?.schema !== PLAN_SCHEMA) throw new CoverageReportError("plan.schema", "schema");
  const planned = new Set();
  const cells = plan.cells.map(({ collection, op, expected }) => {
    const key = keyOf(collection, op);
    planned.add(key);
    const observed = tally.get(key) ?? 0;
    return {
      collection,
      op,
      expected,
      observed,
      status: observed >= expected ? "covered" : "missing",
    };
  });
  const unexpected = [];
  for (const [key, observed] of tally) {
    if (planned.has(key) || observed === 0) continue;
    const at = key.indexOf(SEPARATOR);
    unexpected.push({ collection: key.slice(0, at), op: key.slice(at + 1), observed });
  }
  const byText = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
  unexpected.sort((a, b) => byText(a.collection, b.collection) || byText(a.op, b.op));
  const covered = cells.filter((cell) => cell.status === "covered").length;
  const missing = cells.length - covered;
  return {
    schema: COVERAGE_SCHEMA,
    run: { id: runId, server_version: serverVersion, target },
    basis: plan.basis,
    totals: { cells: cells.length, covered, missing, unexpected: unexpected.length },
    cells,
    unexpected,
    excluded: plan.excluded.map(({ collection, reason }) => ({ collection, reason })),
    status: missing === 0 && unexpected.length === 0 ? "PASS" : "FAIL",
  };
}

function assertObject(value, path) {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new CoverageReportError(path, "not-an-object");
  }
}

/** Exactly these keys: an extra key is refused without naming it. */
function assertKeys(value, path, keys) {
  assertObject(value, path);
  const actual = Object.keys(value);
  if (actual.length !== keys.length || !actual.every((key) => keys.includes(key))) {
    throw new CoverageReportError(path, "keys");
  }
}

function assertCount(value, path) {
  if (!Number.isSafeInteger(value) || value < 0) throw new CoverageReportError(path, "count");
}

function assertList(value, path) {
  if (!Array.isArray(value)) throw new CoverageReportError(path, "not-a-list");
}

/**
 * Throw unless `report` holds only the coverage schema's keys, collections
 * from `collections` (the committed contract set), the four ops,
 * non-negative integer counts, a run id, an x.y.z server version and a
 * target label.
 */
export function assertCoverageValueFree(report, { collections }) {
  const committed = new Set(collections);
  const assertCollection = (value, path) => {
    if (typeof value !== "string" || !committed.has(value)) {
      throw new CoverageReportError(path, "collection");
    }
  };
  const assertOp = (value, path) => {
    if (!WORKLOAD_OPS.includes(value)) throw new CoverageReportError(path, "op");
  };

  assertKeys(report, "report", [
    "schema",
    "run",
    "basis",
    "totals",
    "cells",
    "unexpected",
    "excluded",
    "status",
  ]);
  if (report.schema !== COVERAGE_SCHEMA) throw new CoverageReportError("report.schema", "schema");

  assertKeys(report.run, "report.run", ["id", "server_version", "target"]);
  if (typeof report.run.id !== "string" || !RUN_ID.test(report.run.id)) {
    throw new CoverageReportError("report.run.id", "run-id");
  }
  if (typeof report.run.server_version !== "string" || !SERVER_VERSION.test(report.run.server_version)) {
    throw new CoverageReportError("report.run.server_version", "server-version");
  }
  if (!TARGETS.includes(report.run.target)) throw new CoverageReportError("report.run.target", "target");

  if (report.basis !== BASIS) throw new CoverageReportError("report.basis", "basis");

  assertKeys(report.totals, "report.totals", ["cells", "covered", "missing", "unexpected"]);
  for (const key of ["cells", "covered", "missing", "unexpected"]) {
    assertCount(report.totals[key], `report.totals.${key}`);
  }

  assertList(report.cells, "report.cells");
  report.cells.forEach((cell, index) => {
    const at = `report.cells[${index}]`;
    assertKeys(cell, at, ["collection", "op", "expected", "observed", "status"]);
    assertCollection(cell.collection, `${at}.collection`);
    assertOp(cell.op, `${at}.op`);
    assertCount(cell.expected, `${at}.expected`);
    assertCount(cell.observed, `${at}.observed`);
    if (!CELL_STATUSES.includes(cell.status)) throw new CoverageReportError(`${at}.status`, "status");
  });

  assertList(report.unexpected, "report.unexpected");
  report.unexpected.forEach((entry, index) => {
    const at = `report.unexpected[${index}]`;
    assertKeys(entry, at, ["collection", "op", "observed"]);
    assertCollection(entry.collection, `${at}.collection`);
    assertOp(entry.op, `${at}.op`);
    assertCount(entry.observed, `${at}.observed`);
  });

  assertList(report.excluded, "report.excluded");
  report.excluded.forEach((entry, index) => {
    const at = `report.excluded[${index}]`;
    assertKeys(entry, at, ["collection", "reason"]);
    assertCollection(entry.collection, `${at}.collection`);
    if (entry.reason !== "no-code-refs") throw new CoverageReportError(`${at}.reason`, "reason");
  });

  if (
    report.totals.cells !== report.cells.length ||
    report.totals.unexpected !== report.unexpected.length ||
    report.totals.covered + report.totals.missing !== report.cells.length
  ) {
    throw new CoverageReportError("report.totals", "totals-mismatch");
  }
  if (!REPORT_STATUSES.includes(report.status)) throw new CoverageReportError("report.status", "status");
}

function tableCell(value, path) {
  const text = String(value);
  if (!TABLE_TEXT.test(text)) throw new CoverageReportError(path, "table-charset");
  return text;
}

/**
 * The coverage table in markdown: one row per planned cell, then one row per
 * unexpected (collection, op) with expected 0.
 */
export function renderCoverageTable(report) {
  const rows = [
    ...report.cells.map((cell, index) => ({ ...cell, at: `report.cells[${index}]` })),
    ...report.unexpected.map((entry, index) => ({
      ...entry,
      expected: 0,
      status: "unexpected",
      at: `report.unexpected[${index}]`,
    })),
  ];
  const lines = [
    "| Collection | Op | Expected | Observed | Status |",
    "| --- | --- | --- | --- | --- |",
    ...rows.map(
      (row) =>
        `| ${["collection", "op", "expected", "observed", "status"]
          .map((key) => tableCell(row[key], `${row.at}.${key}`))
          .join(" | ")} |`,
    ),
  ];
  return `${lines.join("\n")}\n`;
}

/**
 * The tracker's `d4-coverage/v1` record for a PASS report: environment
 * preview, source workload, and one row per planned collection with its
 * observed count of each op, in the plan's order. A FAIL report is refused
 * (rule not-pass), so a run with a missing cell or an unexpected event never
 * counts toward the tracker. Pass a report `assertCoverageValueFree`
 * accepted: the record copies its collection names and counts and nothing
 * else.
 */
export function workloadEvidence(report) {
  if (report?.status !== "PASS") throw new CoverageReportError("report.status", "not-pass");
  const rows = new Map();
  for (const { collection, op, observed } of report.cells) {
    if (!rows.has(collection)) {
      rows.set(collection, { collection, ...Object.fromEntries(WORKLOAD_OPS.map((name) => [name, 0])) });
    }
    rows.get(collection)[op] = observed;
  }
  return {
    schema: EVIDENCE_SCHEMA,
    environment: "preview",
    source: "workload",
    collections: [...rows.values()],
  };
}
