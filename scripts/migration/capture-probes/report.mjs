#!/usr/bin/env node
/**
 * report — render capture-probe results as value-free evidence (#3045, plan
 * §14.2-A).
 *
 * WHAT IT READS. One or more `capture-probes/v1` results files written by
 * harness.mjs (`--out`), one per target (an image pinned by digest, or a local
 * binary).
 *
 * WHAT IT WRITES. A markdown table, one row per probe × target: the assumption,
 * the target, the build (buildInfo target_os-target_arch), the server version,
 * PASS / FAIL / INCONCLUSIVE / SKIPPED, the observed variant enum, the
 * negative-control evidence and the run id. With `--out <doc>` it replaces only
 * the region between the BEGIN and END markers of that doc
 * (docs/migration/phase0-evidence.md) and keeps the prose; without it, it
 * prints the table for GITHUB_STEP_SUMMARY. `--json-details` appends each
 * validated input, projected onto the schema's fields only, as a collapsed
 * JSON block, so a step summary can be saved and fed back to `--in`.
 *
 * FAILS CLOSED. Every cell is checked against an allowlist charset and a
 * deny-list of value shapes (ObjectId, UUID, any 16+ hex run outside the
 * image digest, base64, `id=`-style assignments, oplog timestamps). One bad
 * cell refuses the whole render, writes nothing, and the error names the cell
 * and the rule, never the value.
 *
 * USAGE.
 *   node scripts/migration/capture-probes/report.mjs --in "${TMPDIR:-/tmp}/capture-probes.json" [more.json ...]
 *   node scripts/migration/capture-probes/report.mjs --in "${TMPDIR:-/tmp}/capture-probes.json" \
 *     "${TMPDIR:-/tmp}/capture-probes-linux.json" --out docs/migration/phase0-evidence.md
 *   node scripts/migration/capture-probes/report.mjs --in "$RUNNER_TEMP/capture-probes.json" --json-details >> "$GITHUB_STEP_SUMMARY"
 *
 * Exit 0 rendered, 1 an input is unreadable or not value-free (nothing
 * written), 2 a usage error.
 */
import { readFileSync, realpathSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

export const SCHEMA = "capture-probes/v1";
export const BEGIN = "<!-- capture-probes:results:begin -->";
export const END = "<!-- capture-probes:results:end -->";

const STATUSES = ["PASS", "FAIL", "INCONCLUSIVE", "SKIPPED"];

const IMAGE_REF = /^mongo:\d+\.\d+\.\d+@sha256:[0-9a-f]{64}$/;
const LOCAL_BINARY = /^local-binary-[a-z0-9_]+(?:-[a-z0-9_]+)*$/;
const EXISTING = "existing-replica-set";

/** Per-column allowlists. Free-text columns get the deny-list on top. */
const SHAPES = {
  name: /^[a-z0-9]+(?:-[a-z0-9]+)*$/,
  server: /^(?:\d+\.\d+\.\d+(?:-[a-z0-9.]+)?|unknown)$/,
  build: /^[a-z0-9_-]{1,40}$/,
  driver: /^\d+\.\d+\.\d+$/,
  runId: /^[A-Za-z0-9._-]{1,64}$/,
  // Letters, digits, `= , . : ; ( ) + _ -` and spaces: enough for
  // `first-entry=all, commit+1=none` and `BSONObjectTooLarge(10334)`, and no
  // quote, brace, bracket, slash, `@` or pipe.
  text: /^[A-Za-z0-9=,.:;()+_ -]{0,400}$/,
};

/**
 * A run of 16+ base64 characters that mixes digits with letters of both cases
 * (or a `+`), and is either 20+ long or `=`-padded. Long option names
 * (`operationDescription=`, `changeStreamPreAndPostImages`) carry no digit.
 */
function looksBase64(cell) {
  for (const match of cell.matchAll(/[A-Za-z0-9+]{16,}(={0,2})/g)) {
    const run = match[0].replace(/=+$/, "");
    const mixed = /[a-z]/.test(run) && /[A-Z]/.test(run);
    if (!/\d/.test(run) || !(mixed || run.includes("+"))) continue;
    if (run.length >= 20 || match[1].length > 0) return true;
  }
  return false;
}

/** Value shapes that must never appear in a free-text cell. */
const DENY = [
  ["object-id", /(?<![0-9a-f])[0-9a-f]{24}(?![0-9a-f])/i],
  ["uuid", /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i],
  ["hex-run", /[0-9a-f]{16,}/i],
  ["base64", looksBase64],
  ["id-assignment", /(?:^|[^a-z])(?:_id|id|lsid|uid|documentKey|txnNumber|key)\s*[=:]/i],
  ["timestamp", /\b\d{9,10}:\d+\b/],
];

/** A refusal whose message names a cell and a rule, never a value. */
export class ReportError extends Error {}

/** Throw unless `cell` is value-free for `column`. Never echoes the cell. */
export function assertValueFree(cell, column, path = column) {
  const refuse = (rule) => {
    throw new ReportError(`${path}: refused (rule ${rule})`);
  };
  if (typeof cell !== "string") refuse("not-a-string");
  if (column === "target") {
    if (IMAGE_REF.test(cell) || LOCAL_BINARY.test(cell) || cell === EXISTING) return;
    refuse("target-shape");
  }
  const shape = SHAPES[column] ?? SHAPES.text;
  if (!shape.test(cell)) refuse("charset");
  for (const [rule, deny] of DENY) {
    const hit = typeof deny === "function" ? deny(cell) : deny.test(cell);
    if (hit) refuse(rule);
  }
}

/**
 * The optional `observed` block: counts, sizes and flags for the evidence
 * doc's prose. Plain camelCase keys; finite numbers or booleans only.
 */
function validateObserved(observed, path) {
  if (observed === undefined) return;
  if (!observed || typeof observed !== "object" || Array.isArray(observed)) {
    throw new ReportError(`${path}: expected an object`);
  }
  for (const [key, value] of Object.entries(observed)) {
    if (!/^[a-zA-Z][a-zA-Z0-9]{0,40}$/.test(key)) {
      throw new ReportError(`${path}: refused key (rule key-shape)`);
    }
    const ok =
      typeof value === "boolean" || (typeof value === "number" && Number.isFinite(value));
    if (!ok) throw new ReportError(`${path}.${key}: refused (rule not-a-number-or-flag)`);
  }
}

/** Throw unless `doc` is a well-formed, value-free results document. */
export function validateResults(doc, label = "results") {
  if (!doc || typeof doc !== "object" || doc.schema !== SCHEMA) {
    throw new ReportError(`${label}.schema: expected ${SCHEMA}`);
  }
  const run = doc.run ?? {};
  assertValueFree(run.id, "runId", `${label}.run.id`);
  assertValueFree(run.target, "target", `${label}.run.target`);
  assertValueFree(run.serverVersion, "server", `${label}.run.serverVersion`);
  assertValueFree(run.build, "build", `${label}.run.build`);
  assertValueFree(run.driver, "driver", `${label}.run.driver`);
  if (!Array.isArray(doc.probes) || doc.probes.length === 0) {
    throw new ReportError(`${label}.probes: expected a non-empty list`);
  }
  doc.probes.forEach((probe, index) => {
    const at = `probes[${index}]`;
    if (!Number.isInteger(probe.probe) || probe.probe < 1 || probe.probe > 6) {
      throw new ReportError(`${at}.probe: expected 1-6`);
    }
    if (!STATUSES.includes(probe.status)) {
      throw new ReportError(`${at}.status: expected one of ${STATUSES.join(", ")}`);
    }
    assertValueFree(probe.name, "name", `${at}.name`);
    assertValueFree(probe.variant, "text", `${at}.variant`);
    assertValueFree(probe.control, "text", `${at}.control`);
    validateObserved(probe.observed, `${at}.observed`);
  });
}

/**
 * The schema's fields only, in schema order. validateResults checks these and
 * ignores anything else, so anything else must never be echoed.
 */
export function canonicalResults(doc) {
  validateResults(doc);
  const { id, target, serverVersion, build, driver } = doc.run;
  return {
    schema: doc.schema,
    run: { id, target, serverVersion, build, driver },
    probes: doc.probes.map(({ probe, name, status, variant, control, observed }) =>
      observed === undefined
        ? { probe, name, status, variant, control }
        : { probe, name, status, variant, control, observed: { ...observed } },
    ),
  };
}

/** Each input as a collapsed, value-free JSON block that `--in` reads back. */
export function renderJsonDetails(docs) {
  return docs
    .map((doc, index) => {
      const json = JSON.stringify(canonicalResults(doc), null, 2);
      return `<details>\n<summary>Results JSON ${index + 1} of ${docs.length} (value-free; save it and pass it to probes:report --in)</summary>\n\n\`\`\`json\n${json}\n\`\`\`\n\n</details>`;
    })
    .join("\n\n");
}

function rowsOf(docs) {
  const rows = [];
  docs.forEach((doc, index) => {
    validateResults(doc, `results[${index}]`);
    for (const probe of doc.probes) rows.push({ ...probe, run: doc.run });
  });
  return rows.sort(
    (a, b) => a.probe - b.probe || (a.run.target < b.run.target ? -1 : a.run.target > b.run.target ? 1 : 0),
  );
}

/** The evidence table, validated cell by cell. */
export function renderTable(docs) {
  const rows = rowsOf(docs);
  const lines = [
    "| Probe | Assumption | Target | Build | Server | Result | Observed variant | Negative control | Run |",
    "| ----- | ---------- | ------ | ----- | ------ | ------ | ---------------- | ---------------- | --- |",
  ];
  for (const row of rows) {
    lines.push(
      `| ${row.probe} | ${row.name} | \`${row.run.target}\` | ${row.run.build} | ${row.run.serverVersion} | ${row.status} | \`${row.variant}\` | ${row.control} | ${row.run.id} |`,
    );
  }
  return lines.join("\n");
}

/** `1 PASS, 0 FAIL` plus any INCONCLUSIVE or SKIPPED counts. */
export function renderTotals(docs) {
  const rows = rowsOf(docs);
  const count = (status) => rows.filter((row) => row.status === status).length;
  const parts = [`${count("PASS")} PASS`, `${count("FAIL")} FAIL`];
  for (const status of ["INCONCLUSIVE", "SKIPPED"]) {
    if (count(status) > 0) parts.push(`${count(status)} ${status}`);
  }
  return parts.join(", ");
}

/** Replace the BEGIN..END region of `doc`, keeping everything around it. */
export function replaceRegion(doc, body) {
  const begin = doc.indexOf(BEGIN);
  const end = doc.indexOf(END);
  const once = (marker) => doc.indexOf(marker) === doc.lastIndexOf(marker);
  if (begin === -1 || end === -1 || end < begin || !once(BEGIN) || !once(END)) {
    throw new ReportError("evidence doc markers: need exactly one BEGIN followed by one END");
  }
  return `${doc.slice(0, begin + BEGIN.length)}\n${body}\n${doc.slice(end)}`;
}

/** `--in a.json [b.json ...]` (repeatable), `--out <doc>`, `--json-details`. */
function parseArgs(argv) {
  const inputs = [];
  let out = null;
  let jsonDetails = false;
  const isValue = (arg) => arg !== undefined && !arg.startsWith("--");
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--in" && isValue(argv[index + 1])) {
      while (isValue(argv[index + 1])) inputs.push(argv[++index]);
    } else if (arg === "--out" && isValue(argv[index + 1])) out = argv[++index];
    else if (arg === "--json-details") jsonDetails = true;
    else return null;
  }
  // --json-details is for the step summary on stdout; with --out it would be
  // dropped silently, so the combination is a usage error.
  if (jsonDetails && out !== null) return null;
  return inputs.length > 0 ? { inputs, out, jsonDetails } : null;
}

function main(argv) {
  const args = parseArgs(argv);
  if (!args) {
    console.error(
      "usage: report.mjs --in <results.json> [more.json ...] [--out <evidence.md>] [--json-details]",
    );
    return 2;
  }
  try {
    const docs = args.inputs.map((file, index) => {
      let text;
      try {
        text = readFileSync(file, "utf8");
      } catch {
        throw new ReportError(`results[${index}]: unreadable`);
      }
      try {
        return JSON.parse(text);
      } catch {
        throw new ReportError(`results[${index}]: not JSON`);
      }
    });
    const body = `${renderTable(docs)}\n\n${renderTotals(docs)}`;
    if (args.out) {
      const current = readFileSync(args.out, "utf8");
      writeFileSync(args.out, replaceRegion(current, body));
      console.log(`[capture-probes report] wrote ${renderTotals(docs)}`);
    } else {
      const details = args.jsonDetails ? `\n\n${renderJsonDetails(docs)}` : "";
      console.log(`### Capture probes (plan §14.2-A)\n\n${body}${details}`);
    }
    return 0;
  } catch (error) {
    if (error instanceof ReportError) {
      console.error(`[capture-probes report] ${error.message}`);
      return 1;
    }
    console.error("[capture-probes report] failed");
    return 1;
  }
}

const invoked = process.argv[1] && realpathSync(process.argv[1]);
if (invoked === realpathSync(fileURLToPath(import.meta.url))) {
  process.exitCode = main(process.argv.slice(2));
}
