#!/usr/bin/env node
/**
 * sweep-hidden-payload — READ-ONLY per-branch inventory for incident #2785.
 *
 * For every branch tip under a ref prefix (default refs/remotes/origin/) it
 * reads trees and blobs straight from the git object store and prints one row
 * per branch and file:
 *
 *   - the four known carrier paths, ALWAYS (absent / clean / infected), so the
 *     cleanup owner sees each branch's state even when it is clean;
 *   - any other JS/MJS/CJS/TS config file (`*.config.*`, `.*rc.*`) that trips a
 *     rule of `scripts/check-hidden-code.mjs` (concealed code after a long
 *     whitespace run, over-long config line, #2785 loader signature, ...).
 *     `--all-files` widens this to every JS/TS file on the branch.
 *
 * Detection is `scanText` from check-hidden-code.mjs, so the two tools cannot
 * disagree about what counts as infected. Unlike that tool, this one prints
 * NO file content at all: only branch, path, byte size, longest line, rule
 * names and line numbers. The payload is never shown, copied or executed.
 *
 * READ-ONLY: it runs only `git for-each-ref`, `git ls-tree` and
 * `git cat-file --batch`. It never fetches, checks out, deletes or pushes, and
 * refuses any write-looking flag. Fetch first yourself so the refs are current:
 *
 *   git fetch --prune origin
 *   node scripts/security/sweep-hidden-payload.mjs                 # table
 *   node scripts/security/sweep-hidden-payload.mjs --infected-only
 *   node scripts/security/sweep-hidden-payload.mjs --json > sweep.json
 *
 * Exit 0 every branch clean, 1 at least one infected branch, 2 usage/git error.
 */
import { execFileSync } from "node:child_process";
import { pathToFileURL } from "node:url";

import { scanText } from "../check-hidden-code.mjs";

/** Where the payload has been found (#2785), with the known clean sizes. */
export const KNOWN_CARRIERS = [
  { path: "apps/admin/postcss.config.js", cleanSizes: [72] },
  { path: "apps/app/babel.config.js", cleanSizes: [123] },
  { path: "apps/api/eslint.config.mjs", cleanSizes: [1160, 1365] },
  { path: "apps/cms/eslint.config.mjs", cleanSizes: [] },
];

const CONFIG_FILE = /(^|\/)([^/]*\.config|\.[^/]*rc)\.(js|cjs|mjs|ts|mts|cts)$/;
const JS_TS_FILE = /\.(js|cjs|mjs|jsx|ts|mts|cts|tsx)$/;
const MAX_BLOB = 8 * 1024 * 1024;
const WRITE_FLAG = /^--(fix|delete|push|write|apply|clean|restore|reset|force)\b/;

function git(args, input) {
  return execFileSync("git", args, {
    input,
    maxBuffer: 1024 * 1024 * 1024,
    stdio: ["pipe", "pipe", "pipe"],
  });
}

function branchRefs(prefix) {
  return git(["for-each-ref", "--format=%(refname)", prefix])
    .toString()
    .split("\n")
    .filter((ref) => ref && !ref.endsWith("/HEAD"));
}

function treeBlobs(ref) {
  return git(["ls-tree", "-r", "-l", "-z", "--full-tree", ref])
    .toString()
    .split("\0")
    .filter(Boolean)
    .map((entry) => {
      const tab = entry.indexOf("\t");
      const [, type, sha, size] = entry.slice(0, tab).split(/\s+/);
      return { path: entry.slice(tab + 1), type, sha, size: Number(size) };
    })
    .filter((entry) => entry.type === "blob");
}

function readBlobs(shas) {
  const contents = new Map();
  const unique = [...new Set(shas)];
  for (let start = 0; start < unique.length; start += 500) {
    const out = git(["cat-file", "--batch"], `${unique.slice(start, start + 500).join("\n")}\n`);
    let offset = 0;
    while (offset < out.length) {
      const headerEnd = out.indexOf(0x0a, offset);
      const [sha, type, size] = out.subarray(offset, headerEnd).toString().split(" ");
      if (type === "missing") {
        offset = headerEnd + 1;
        continue;
      }
      const bodyStart = headerEnd + 1;
      contents.set(sha, out.subarray(bodyStart, bodyStart + Number(size)));
      offset = bodyStart + Number(size) + 1;
    }
  }
  return contents;
}

/**
 * Rule names and line numbers only. `scanText` findings look like
 * `<file>:<line>  <RULE>  <detail with a short preview>`; the detail is dropped
 * here so no file content can reach the output.
 */
export function ruleHits(file, text) {
  return scanText(file, text).map((finding) => {
    const rest = finding.slice(file.length + 1);
    const match = /^(\d+) {2}([A-Z][A-Z ]*?) {2}/.exec(rest);
    return match
      ? { line: Number(match[1]), rule: match[2] }
      : { line: null, rule: "UNKNOWN" };
  });
}

function longestLine(text) {
  let max = 0;
  for (const line of text.split("\n")) max = Math.max(max, line.length);
  return max;
}

/** Verdict for one blob; memoised by sha + path across branches. */
function makeInspector() {
  const cache = new Map();
  return (entry, blob) => {
    const key = `${entry.sha}:${entry.path}`;
    if (!cache.has(key)) {
      if (!blob || blob.length > MAX_BLOB || blob.includes(0)) {
        cache.set(key, { rules: [], lines: [], max_line: null });
      } else {
        const text = blob.toString("utf8");
        const hits = ruleHits(entry.path, text);
        cache.set(key, {
          rules: [...new Set(hits.map((hit) => hit.rule))],
          lines: [...new Set(hits.map((hit) => hit.line).filter(Boolean))].slice(0, 10),
          max_line: longestLine(text),
        });
      }
    }
    return cache.get(key);
  };
}

export function sweep({ prefix = "refs/remotes/origin/", allFiles = false } = {}) {
  const refs = branchRefs(prefix);
  const inspect = makeInspector();
  const rows = [];
  const branches = [];
  for (const ref of refs) {
    const branch = ref.replace(/^refs\/remotes\//, "");
    const blobs = treeBlobs(ref);
    const byPath = new Map(blobs.map((entry) => [entry.path, entry]));
    const knownPaths = new Set(KNOWN_CARRIERS.map((carrier) => carrier.path));
    const candidates = blobs.filter(
      (entry) =>
        knownPaths.has(entry.path) ||
        CONFIG_FILE.test(entry.path) ||
        (allFiles && JS_TS_FILE.test(entry.path)),
    );
    const contents = readBlobs(
      candidates.filter((entry) => entry.size <= MAX_BLOB).map((entry) => entry.sha),
    );
    let infected = false;

    for (const carrier of KNOWN_CARRIERS) {
      const entry = byPath.get(carrier.path);
      if (!entry) {
        rows.push({ branch, file: carrier.path, size: null, max_line: null, state: "absent", rules: [], lines: [] });
        continue;
      }
      const verdict = inspect(entry, contents.get(entry.sha));
      const state =
        verdict.rules.length > 0
          ? "infected"
          : carrier.cleanSizes.length && !carrier.cleanSizes.includes(entry.size)
            ? "review"
            : "clean";
      infected ||= state === "infected";
      rows.push({ branch, file: carrier.path, size: entry.size, ...verdict, state });
    }

    for (const entry of candidates) {
      if (knownPaths.has(entry.path)) continue;
      const verdict = inspect(entry, contents.get(entry.sha));
      if (verdict.rules.length === 0) continue;
      infected = true;
      rows.push({ branch, file: entry.path, size: entry.size, ...verdict, state: "infected" });
    }
    branches.push({ branch, state: infected ? "infected" : "clean" });
  }
  return {
    prefix,
    branches_scanned: refs.length,
    infected_branches: branches.filter((b) => b.state === "infected").length,
    branches,
    rows,
  };
}

export function formatTable(report, { infectedOnly = false } = {}) {
  const rows = infectedOnly
    ? report.rows.filter((row) => row.state === "infected" || row.state === "review")
    : report.rows;
  const header = ["branch", "file", "size", "state", "max line", "rules (line)"];
  const cells = rows.map((row) => [
    row.branch,
    row.file,
    row.size === null ? "-" : String(row.size),
    row.state,
    row.max_line === null || row.max_line === undefined ? "-" : String(row.max_line),
    row.rules.length ? `${row.rules.join(",")} (${row.lines.join(",")})` : "-",
  ]);
  const widths = header.map((h, i) => Math.max(h.length, ...cells.map((c) => c[i].length)));
  const line = (values) => values.map((v, i) => v.padEnd(widths[i])).join(" | ").trimEnd();
  const out = [line(header), widths.map((w) => "-".repeat(w)).join("-|-")];
  for (const c of cells) out.push(line(c));
  out.push(
    "",
    `${report.branches_scanned} branch(es) scanned, ${report.infected_branches} infected (prefix ${report.prefix}).`,
    "States: infected = a check-hidden-code rule fired; review = known path, no rule fired, but not a known clean size;",
    "clean; absent = path not on that branch. No file content is printed. Nothing was fetched, checked out or changed.",
  );
  return out.join("\n");
}

export function parseArgs(argv) {
  const options = { json: false, infectedOnly: false, allFiles: false, prefix: "refs/remotes/origin/" };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (WRITE_FLAG.test(arg)) throw new Error(`refusing ${arg}: this sweep is read-only`);
    if (arg === "--json") options.json = true;
    else if (arg === "--infected-only") options.infectedOnly = true;
    else if (arg === "--all-files") options.allFiles = true;
    else if (arg === "--prefix") {
      const next = argv[i + 1];
      if (!next || next.startsWith("--")) throw new Error("--prefix needs a value");
      options.prefix = next;
      i += 1;
    } else throw new Error(`unknown argument: ${arg}`);
  }
  return options;
}

function main() {
  let options;
  try {
    options = parseArgs(process.argv.slice(2));
  } catch (error) {
    console.error(`sweep-hidden-payload: ${error.message}`);
    return 2;
  }
  try {
    const report = sweep(options);
    console.log(
      options.json
        ? JSON.stringify({ sweep: "hidden-payload", issue: 2785, ...report }, null, 2)
        : formatTable(report, options),
    );
    return report.infected_branches > 0 ? 1 : 0;
  } catch (error) {
    const detail = error.stderr?.toString().trim() || error.message;
    console.error(`sweep-hidden-payload: ${detail}`);
    return 2;
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  process.exitCode = main();
}
