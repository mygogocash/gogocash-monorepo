#!/usr/bin/env node
/**
 * rehearsal-branch-age — the rehearsal-branch age check (#3022, #3009).
 *
 * WHAT IT CHECKS. Amendment A1 (docs/migration/approved-program.md, the
 * Branches row) and plan errata 10 replace the zero-loss plan's check for a
 * missing `expires_at` with a check that fails on any branch whose name
 * matches ^rehearsal- and is older than 7 days. PlanetScale's native branch
 * expiry is UNVERIFIED. It is step 7 of rehearsal 3 in
 * docs/migration/d3-runbook.md.
 *
 * WHAT IT READS. A value-free JSON list of { name, created_at } entries,
 * where created_at is a strict UTC ISO 8601 time (YYYY-MM-DDTHH:MM:SS, up
 * to 9 fraction digits, then Z), plus a frozen now (`--now`, or the clock
 * the caller injects). Other fields are ignored and never printed. The list
 * comes from `--branches-file <file>` only.
 *
 * NO LIVE FETCH. `--live` exits 4 before any file is read. The PlanetScale
 * branch-list API is UNVERIFIED (G3 / spike S5) and no request is made.
 * Exit 4 means live-source-unverified. It is not ops-run's G4 refusal; this
 * CLI does not read G4 evidence and does not call PlanetScale, Neon,
 * Railway or the network. The scheduled live run waits until the founder
 * records the branch-list source at G3. This script is not a daily cron.
 *
 * THE RULES. Only a name matching ^rehearsal- is checked. Exactly 7 days
 * passes; one millisecond more fails. A listing with no such name passes,
 * including an empty list, because this checker does not fetch and the age
 * rule does not apply to other branches. A rehearsal branch whose
 * created_at is malformed, impossible or after now fails closed. A listing
 * that is not a list of entries with a string name fails closed.
 *
 * VALUE-FREE. Output holds counts, rehearsal branch names and their ages,
 * and fixed reason codes. A rehearsal name that is not plain (letters,
 * digits, `_`, `-`, at most 100 characters, no dot) is printed as
 * "(name withheld)", so a hostname is not printed. It never prints another
 * branch's name, a created_at value, a connection string, an org id, a
 * hostname, any other field, or the listing file's contents.
 *
 * Exit 0 PASS, 1 FAIL, 2 for a usage error or a listing that cannot be
 * read, 4 for --live (live-source-unverified).
 */
import { readFileSync, realpathSync } from "node:fs";
import process from "node:process";
import { fileURLToPath } from "node:url";

const REHEARSAL_PREFIX = "rehearsal-";
export const MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
export const EXIT = Object.freeze({ PASS: 0, FAIL: 1, USAGE: 2, LIVE_UNVERIFIED: 4 });
/** Fixed --live refusal. No request is made, and the line never changes. */
export const LIVE_REFUSAL =
  "PlanetScale branch-list API is UNVERIFIED (G3 / spike S5); no request was made";

const MINUTE_MS = 60 * 1000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;
const LABEL = "rehearsal-branch-age:";
const CREATED_AT = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,9}))?Z$/;
// No dot: a hostname must not be printable. `_` stays so a plain label can
// use it; `:` `/` `@` and whitespace are already excluded.
const PLAIN_NAME = /^[A-Za-z0-9][A-Za-z0-9_-]{0,99}$/;
const WITHHELD = "(name withheld)";
const FLAGS = ["--branches-file", "--now"];
const USAGE = "usage: rehearsal-branch-age --branches-file <file> [--now <UTC ISO 8601 time>]";

/**
 * Epoch ms of a strict UTC ISO 8601 time, or null. Each calendar part is
 * range-checked, because Date.UTC alone would roll 2026-02-30 into March
 * and read years below 100 as the 1900s. Fraction digits past the
 * millisecond are dropped.
 */
export function parseCreatedAt(text) {
  if (typeof text !== "string") return null;
  const match = CREATED_AT.exec(text);
  if (match === null) return null;
  const [year, month, day, hour, minute, second] = match.slice(1, 7).map(Number);
  if (year < 1970 || month < 1 || month > 12 || day < 1 || hour > 23 || minute > 59 || second > 59) return null;
  const millis = Number((match[7] ?? "").padEnd(3, "0").slice(0, 3));
  const value = Date.UTC(year, month - 1, day, hour, minute, second, millis);
  const back = new Date(value);
  if (back.getUTCFullYear() !== year || back.getUTCMonth() !== month - 1 || back.getUTCDate() !== day) return null;
  return value;
}

const isEntry = (entry) =>
  entry !== null && typeof entry === "object" && !Array.isArray(entry) && typeof entry.name === "string";

/**
 * The age check over one listing at `now` (epoch ms). Pure: it reads no
 * clock, file or network. Each checked branch is { name, age_ms, status }
 * with status ok, over-age, created-at-invalid or created-at-future; name is
 * the branch name or "(name withheld)".
 */
export function evaluateBranchAges(listing, { now } = {}) {
  if (!Number.isSafeInteger(now)) throw new RangeError("now-invalid");
  const refused = (failure, listed) => ({ result: "FAIL", failure, listed, rehearsal: 0, ignored: 0, branches: [] });
  if (!Array.isArray(listing) || !listing.every(isEntry)) {
    return refused("listing-invalid", Array.isArray(listing) ? listing.length : 0);
  }
  const branches = [];
  for (const { name, created_at: createdAt } of listing) {
    if (!name.startsWith(REHEARSAL_PREFIX)) continue;
    const printed = PLAIN_NAME.test(name) ? name : WITHHELD;
    const created = parseCreatedAt(createdAt);
    if (created === null) {
      branches.push({ name: printed, age_ms: null, status: "created-at-invalid" });
      continue;
    }
    const age = now - created;
    if (age < 0) {
      branches.push({ name: printed, age_ms: null, status: "created-at-future" });
      continue;
    }
    branches.push({ name: printed, age_ms: age, status: age > MAX_AGE_MS ? "over-age" : "ok" });
  }
  return {
    result: branches.every((branch) => branch.status === "ok") ? "PASS" : "FAIL",
    failure: null,
    listed: listing.length,
    rehearsal: branches.length,
    ignored: listing.length - branches.length,
    branches,
  };
}

const age = (ms) =>
  `${Math.floor(ms / DAY_MS)}d ${Math.floor((ms % DAY_MS) / HOUR_MS)}h ${Math.floor((ms % HOUR_MS) / MINUTE_MS)}m`;

const BRANCH_LINE = {
  ok: (branch) => `${branch.name} ${age(branch.age_ms)} old: ok`,
  "over-age": (branch) => `${branch.name} ${age(branch.age_ms)} old: over 7 days`,
  "created-at-invalid": (branch) => `${branch.name} created_at unreadable: fails closed`,
  "created-at-future": (branch) => `${branch.name} created_at in the future: fails closed`,
};

/** The report's value-free lines: a summary, then one line per rehearsal branch. */
export function formatReport(report) {
  if (report.failure === "listing-invalid") {
    return [`${LABEL} FAIL (the listing is not a list of { name, created_at } entries)`];
  }
  const over = report.branches.filter((branch) => branch.status === "over-age").length;
  const unreadable = report.branches.filter((branch) => branch.age_ms === null).length;
  return [
    `${LABEL} ${report.result} (${report.listed} branches listed: ${report.rehearsal} rehearsal-*, ${report.ignored} ignored; ` +
      `${over} over 7 days, ${unreadable} created_at unreadable or in the future)`,
    ...report.branches.map((branch) => `${LABEL} ${BRANCH_LINE[branch.status](branch)}`),
  ];
}

const asksForLive = (argv) => argv.some((arg) => arg === "--live" || arg.startsWith("--live="));

/**
 * The CLI. `deps.now` replaces the clock, `deps.readFile` the listing read
 * and `deps.io` the output. `--live` returns before any of them run.
 */
export async function main(argv, deps = {}) {
  const io = deps.io ?? {
    out: (line) => process.stdout.write(`${line}\n`),
    err: (line) => process.stderr.write(`${line}\n`),
  };
  if (asksForLive(argv)) {
    io.err(`${LABEL} ${LIVE_REFUSAL}`);
    return EXIT.LIVE_UNVERIFIED;
  }
  const usage = (code) => {
    io.err(`${LABEL} ${code}`);
    io.err(USAGE);
    return EXIT.USAGE;
  };
  const values = new Map();
  for (let i = 0; i < argv.length; i += 2) {
    const flag = argv[i];
    if (!FLAGS.includes(flag)) return usage("flag-unknown");
    const value = argv[i + 1];
    if (value === undefined || value.startsWith("--")) return usage(`flag-value-missing ${flag}`);
    if (values.has(flag)) return usage(`flag-repeated ${flag}`);
    values.set(flag, value);
  }
  const file = values.get("--branches-file");
  if (file === undefined) return usage("source-required: --branches-file");

  let now;
  if (values.has("--now")) {
    now = parseCreatedAt(values.get("--now"));
    if (now === null) return usage("now-invalid --now");
  } else {
    now = (deps.now ?? Date.now)();
  }

  const readFile = deps.readFile ?? readFileSync;
  let listing;
  try {
    listing = JSON.parse(readFile(file, "utf8"));
  } catch {
    // A parse error can quote the listing or a credential.
    return usage("listing-unreadable --branches-file");
  }
  const report = evaluateBranchAges(listing, { now });
  for (const line of formatReport(report)) io.out(line);
  return report.result === "PASS" ? EXIT.PASS : EXIT.FAIL;
}

// Real paths: Node resolves symlinks in import.meta.url but not in argv[1].
function startedAsScript() {
  try {
    return realpathSync(process.argv[1] ?? "") === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (startedAsScript()) {
  process.exitCode = await main(process.argv.slice(2));
}
