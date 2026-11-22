// Call-site run check for a Part.
//
// The manifest is the per-site list from scanCallSites
// (apps/api/src/audit/call-site-inventory.ts), the same scan
// apps/api/scripts/generate-call-sites.ts runs. The committed
// docs/migration rows are one count per module, so they cannot say which
// line was not executed. This script asks the scanner for the files you
// name and does not edit the shared recorder.
//
// A site counts as run when Jest's coverage-final.json has a statement
// whose line range covers that site and whose hit count is above 0.
//
//   node scripts/check-call-sites-run.mjs --files <file> --coverage <coverage-final.json>
//
// Prints `calls run: X of Y in the manifest (<files>)`, then each site that
// did not run. Exits 1 when X is not Y.

import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = fileURLToPath(new URL("..", import.meta.url));
const hook = path.join(repoRoot, "apps/api/scripts/register-swc-runtime.cjs");
const inventory = path.join(
  repoRoot,
  "apps/api/src/audit/call-site-inventory.ts",
);

function fail(message) {
  process.stderr.write(`check-call-sites-run: ${message}\n`);
  process.exit(1);
}

function parseArgs(argv) {
  const files = [];
  let coverage = "";
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg.includes("\0")) fail("NUL in an argument");
    if (arg === "--files" || arg.startsWith("--files=")) {
      const value = arg === "--files" ? argv[(i += 1)] : arg.slice("--files=".length);
      if (!value) fail("--files needs a path");
      if (value.includes("\0")) fail("NUL in a path");
      for (const part of value.split(",")) {
        if (part) files.push(part);
      }
    } else if (arg === "--coverage" || arg.startsWith("--coverage=")) {
      coverage = arg === "--coverage" ? argv[(i += 1)] : arg.slice("--coverage=".length);
      if (!coverage) fail("--coverage needs a path");
      if (coverage.includes("\0")) fail("NUL in a path");
    } else if (arg === "--help" || arg === "-h") {
      process.stdout.write(
        "usage: node scripts/check-call-sites-run.mjs --files <file>[,<file>] --coverage <coverage-final.json>\n",
      );
      process.exit(0);
    } else {
      fail(`unknown argument ${arg}`);
    }
  }
  if (!coverage) fail("--coverage is required");
  return { files, coverage };
}

function manifestOf(files) {
  const child = `
    const { readFileSync } = require("node:fs");
    const { scanCallSites } = require(${JSON.stringify(inventory)});
    const files = JSON.parse(process.env.CALL_SITE_FILES);
    const sources = files.map((file) => ({
      file: file.shown,
      text: readFileSync(file.read, "utf8"),
    }));
    const sites = scanCallSites(sources).sites.map((site) => ({
      file: site.file,
      line: site.line,
      model: site.model,
      method: site.method,
    }));
    process.stdout.write(JSON.stringify(sites));
  `;
  const payload = files.map((shown) => ({
    shown,
    read: path.resolve(shown),
  }));
  const result = spawnSync(process.execPath, ["-r", hook, "-e", child], {
    cwd: repoRoot,
    env: { ...process.env, CALL_SITE_FILES: JSON.stringify(payload) },
    encoding: "utf8",
    maxBuffer: 32 * 1024 * 1024,
  });
  if (result.status !== 0) {
    fail(
      `the call-site scan failed (exit ${result.status ?? "signal"}).\n${result.stderr || result.stdout || ""}`.trim(),
    );
  }
  try {
    const sites = JSON.parse(result.stdout);
    if (!Array.isArray(sites)) fail("the call-site scan did not return a list");
    return sites;
  } catch (error) {
    fail(`the call-site scan returned unreadable output: ${error.message}`);
  }
}

function loadCoverage(file) {
  let parsed;
  try {
    parsed = JSON.parse(readFileSync(file, "utf8"));
  } catch (error) {
    fail(`could not read coverage ${file}: ${error.message}`);
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    fail(`coverage ${file} is not a Jest coverage-final.json object`);
  }
  return parsed;
}

function sameFile(key, shown) {
  if (!key) return false;
  const norm = (value) => value.split(path.sep).join("/");
  const keyNorm = norm(key);
  const shownNorm = norm(shown).replace(/^\.\//, "");
  const absNorm = norm(path.resolve(shown));
  return (
    keyNorm === shownNorm ||
    keyNorm === absNorm ||
    keyNorm.endsWith(`/${shownNorm}`)
  );
}

function coverageFor(coverage, shown) {
  const entries = [];
  for (const [key, value] of Object.entries(coverage)) {
    if (!value || typeof value !== "object") continue;
    const declared = typeof value.path === "string" ? value.path : "";
    if (sameFile(key, shown) || sameFile(declared, shown)) entries.push(value);
  }
  return entries;
}

function lineWasRun(entries, line) {
  for (const entry of entries) {
    const map = entry.statementMap ?? {};
    const hits = entry.s ?? {};
    for (const id of Object.keys(map)) {
      const span = map[id];
      if (!span?.start || !span?.end) continue;
      if (span.start.line <= line && line <= span.end.line && Number(hits[id]) > 0) {
        return true;
      }
    }
  }
  return false;
}

function main() {
  const { files, coverage: coveragePath } = parseArgs(process.argv.slice(2));
  const sites = manifestOf(files);
  const coverage = sites.length === 0 ? {} : loadCoverage(coveragePath);
  const missing = [];
  let run = 0;
  for (const site of sites) {
    if (lineWasRun(coverageFor(coverage, site.file), site.line)) run += 1;
    else missing.push(site);
  }
  missing.sort((a, b) =>
    a.file === b.file ? a.line - b.line || a.method.localeCompare(b.method) : a.file < b.file ? -1 : 1,
  );
  const shown = files.join(", ");
  process.stdout.write(`calls run: ${run} of ${sites.length} in the manifest (${shown})\n`);
  for (const site of missing) {
    process.stdout.write(`${site.file}:${site.line} ${site.model} ${site.method}\n`);
  }
  if (run !== sites.length) process.exit(1);
}

main();
