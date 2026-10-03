#!/usr/bin/env node

/**
 * Read-only export of the Solana withdraw code from the private monorepo into
 * a gogocash-public checkout, so hackathon judges can read it (#3001, epic
 * #2974). The monorepo itself cannot be shared.
 *
 * Usage (from the repo root):
 *   node scripts/export-solana-public.mjs --out <gogocash-public checkout> [--ref <rev>] [--since <YYYY-MM-DD>]
 *   npm run export:solana-public -- --out <dir> --ref origin/main
 *
 * What it does, in order. Nothing is written to <out> until every check
 * before step 6 has passed.
 *   1. Refuses an --out (exit 2) that is not the top of a clean gogocash-public
 *      git checkout: it must hold Anchor.toml, programs/, docs/CONTRACT.md, a
 *      tracked and unmodified .gitleaks.toml, and a package.json named
 *      PUBLIC_PACKAGE_NAME; it must not be, contain or sit inside the source
 *      repo, or share its git directory; its path must not match gitleaks'
 *      upstream path allowlist (UPSTREAM_GITLEAKS_SKIPPED_PATHS), which would
 *      skip every exported file; EXPORT.json, DISCLOSURE.md, mobile/
 *      and api/ must not be symlinks; and `git status --porcelain --ignored --
 *      mobile api` must be empty, so no uncommitted work there is deleted.
 *      git only reads <out> (--no-optional-locks): committing, tagging and
 *      publishing stay a founder step.
 *   2. Resolves --ref (default origin/main) to a commit and refuses (exit 2)
 *      one that is not an ancestor of refs/remotes/origin/main, so only
 *      merged code can leave. Fetch first if origin/main is stale.
 *   3. Reads every file from the git object store at that commit (git ls-tree
 *      + git cat-file), never the working tree, so uncommitted edits and
 *      untracked files cannot leak. Exactly the ALLOWLIST is copied, byte for
 *      byte, through its path map, minus the exact paths on the DENYLIST,
 *      which EXPORT.json lists under "withheld" without their content. There
 *      is no flag that adds a path. Any allowlisted entry that is not a
 *      100644 blob (a symlink, a submodule, an executable), whose path is
 *      unsafe, has a segment check-hidden-code --dir does not walk, is a
 *      gitleaks control file, has an extension outside EXPORTED_EXTENSIONS,
 *      is a path gitleaks' upstream allowlist skips, or collides with another
 *      target on a case-insensitive file system fails the export (exit 1).
 *   4. Builds DISCLOSURE.md from `git log <ref> --since=<since> --no-merges`.
 *      Solana-track commits are listed by date and subject, with every #123
 *      reference removed; every other commit is only counted by area, because
 *      its subject can name internal security work. No non-Solana subject is
 *      written anywhere, here or on stdout. A Solana-track subject that names
 *      security work (RISKY_SUBJECT) fails the export (exit 1) and prints its
 *      short sha only, for a human to review, unless REVIEWED_SUBJECTS holds
 *      a reviewed public subject for that exact commit sha.
 *   5. Renders DISCLOSURE.md, EXPORT.json and both READMEs into a temporary
 *      directory and scans them with check-hidden-code and both gitleaks
 *      passes (below). Any finding fails the export (exit 1).
 *   6. Deletes and recreates only <out>/mobile and <out>/api, writes the
 *      files, the READMEs, <out>/EXPORT.json and <out>/DISCLOSURE.md, then
 *      scans mobile/ and api/ with check-hidden-code and both gitleaks passes.
 *      A finding exits 1 and keeps the output for inspection.
 *
 * The gitleaks passes: pass 1 uses scripts/export-solana-public.gitleaks.toml
 * (upstream rules + the GoGoCash custom rules, no path allowlist, inline
 * gitleaks:allow comments ignored); pass 2 uses <out>/.gitleaks.toml, the
 * config the public repo's CI enforces. Both run with an empty
 * .gitleaksignore location, --redact, and fail closed: a finding, a scanner
 * that cannot run, or an unreadable report is a FAIL.
 *
 * The output is a pure function of the commit and --since. No wall-clock time
 * is written anywhere, so two runs at the same ref are byte-identical. --since
 * is read as 00:00 UTC: given a bare date, git fills in the current time of
 * day, which would move commits in and out of the window between runs.
 *
 * Exit 0 exported and clean; 1 a scan finding, a subject to review, or an
 * export error; 2 a usage error, an --out that is refused, or a ref that does
 * not resolve or is not on origin/main. Messages print rule names, files,
 * lines and short shas only, never a matched value or a commit subject.
 */

import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const TAG = "[export-solana-public]";
const TOOL_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

/** The only monorepo paths that may leave the private repo, and where they land. */
export const ALLOWLIST = Object.freeze([
  Object.freeze({
    source: "apps/app/src/solana/**",
    target: "mobile/src/solana/**",
  }),
  Object.freeze({
    source: "apps/app/src/withdraw/solana/**",
    target: "mobile/src/withdraw/solana/**",
  }),
  Object.freeze({
    source:
      "apps/app/src/screens/customerMoneyAction/SolanaWalletWithdrawPanel.tsx",
    target:
      "mobile/src/screens/customerMoneyAction/SolanaWalletWithdrawPanel.tsx",
  }),
  Object.freeze({
    source: "apps/api/src/withdraw/solana/**",
    target: "api/src/withdraw/solana/**",
  }),
]);

/**
 * Exact monorepo paths that are withheld even though the allowlist matches
 * them. Applied after the allowlist; each entry says why.
 */
export const DENYLIST = Object.freeze([
  Object.freeze({
    source: "apps/api/src/withdraw/solana/solana-admin.controller.spec.ts",
    reason:
      "its fixtures reveal the admin JWT claims and the admin-MCP session internals",
  }),
]);

/** The only directories of <out> this tool deletes and recreates. */
export const OUTPUT_ROOTS = Object.freeze(["mobile", "api"]);
export const DEFAULT_REF = "origin/main";
/** Every exported commit must be an ancestor of this ref. */
export const BASE_REF = "refs/remotes/origin/main";
/** The hackathon window start. */
export const DEFAULT_SINCE = "2026-09-14";
export const EXPORT_SOURCE = "GoGoCash monorepo (private)";
/** The "name" in gogocash-public's package.json. */
export const PUBLIC_PACKAGE_NAME = "gogocash-solana-payout";
/** Pass 1 of the gitleaks scan, relative to the repo root. */
export const STRICT_GITLEAKS_CONFIG = "scripts/export-solana-public.gitleaks.toml";
/**
 * Directory names `check-hidden-code.mjs --dir` never walks (its SKIPPED_DIRS;
 * a test pins the copy). A file under one would leave the export unscanned.
 */
export const SCANNER_SKIPPED_DIRS = Object.freeze([
  "node_modules",
  ".git",
  ".next",
  ".turbo",
  ".expo",
  "dist",
  "out",
  "build",
  "coverage",
  "web-build",
]);

/** Monorepo paths, beyond the allowlist, that make a commit Solana-track. */
const SOLANA_TRACK_EXTRA_PREFIXES = Object.freeze([
  "packages/solana-cashback/",
  "apps/app/store/dappstore/",
  "apps/app/evidence/dappstore/",
  "scripts/solana-",
]);
/** Letters and digits only bound a word, so SOLANA_RPC_URL names Solana. */
export const SOLANA_TRACK_SUBJECT =
  /(?<![A-Za-z0-9])(?:solana|dapp ?store|mobile wallet adapter|mwa|seeker|clock ?in)(?![A-Za-z0-9])/i;
/** A Solana-track subject that matches this needs a human before it is published. */
export const RISKY_SUBJECT =
  /2785|secur|incident|payload|hidden|vuln|cve|exploit|leak|secret|compromis|breach|rotat/i;

/**
 * Solana-track commits whose subject matched RISKY_SUBJECT and that a human
 * has reviewed. Keyed by the full 40-character commit sha and looked up by
 * exact match only: a short sha, a prefix or another spelling never matches,
 * and the export refuses such a key. DISCLOSURE.md lists a reviewed commit
 * with its publicSubject, PR and issue references removed, in place of the
 * commit subject. A publicSubject that itself matches RISKY_SUBJECT fails the
 * export. reviewer is who approved the wording, date (YYYY-MM-DD) when, and
 * reason why it is accurate and safe to publish.
 *
 *   "<40-character sha>": Object.freeze({
 *     publicSubject: "...",
 *     reviewer: "...",
 *     date: "YYYY-MM-DD",
 *     reason: "...",
 *   }),
 *
 * Pending founder review (short shas only; their subjects are deliberately
 * not copied here):
 *   c6cdd7b6bc19
 *   b559689a41e3
 */
export const REVIEWED_SUBJECTS = Object.freeze({});

const FULL_SHA = /^[0-9a-f]{40}$/;
const REVIEW_FIELDS = Object.freeze(["publicSubject", "reviewer", "date", "reason"]);

const isCalendarDate = (value) => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const time = Date.parse(`${value}T00:00:00Z`);
  return !Number.isNaN(time) && new Date(time).toISOString().slice(0, 10) === value;
};

/** A subject names security work, before or after its references are removed. */
const namesSecurityWork = (subject) =>
  RISKY_SUBJECT.test(String(subject ?? "")) || RISKY_SUBJECT.test(stripRefs(subject));

/**
 * What is wrong with a REVIEWED_SUBJECTS table, as short shas and field names
 * only: never a key that is not a sha (it could be a pasted subject) and never
 * a publicSubject.
 */
export function reviewedSubjectProblems(table) {
  const problems = [];
  for (const [sha, entry] of Object.entries(table ?? {})) {
    if (!FULL_SHA.test(sha)) {
      problems.push(
        `a key of ${sha.length} character(s) is not a full 40-character lowercase commit sha`,
      );
      continue;
    }
    const at = shortSha(sha);
    for (const field of REVIEW_FIELDS) {
      if (typeof entry?.[field] !== "string" || entry[field].trim() === "") {
        problems.push(`${at}: ${field} is missing`);
      }
    }
    if (typeof entry?.date === "string" && entry.date.trim() !== "" && !isCalendarDate(entry.date)) {
      problems.push(`${at}: date must be a calendar date, YYYY-MM-DD`);
    }
    if (typeof entry?.publicSubject === "string" && namesSecurityWork(entry.publicSubject)) {
      problems.push(`${at}: publicSubject itself names security work (RISKY_SUBJECT)`);
    }
  }
  return problems;
}

/**
 * The only file extensions that are exported. gitleaks' upstream global path
 * allowlist, which both configs pull in through [extend] useDefault = true,
 * skips images (.svg, .png), fonts, documents, .bin and more, so a file of any
 * other type could leave the private repo unscanned.
 */
export const EXPORTED_EXTENSIONS = Object.freeze([".ts", ".tsx", ".js", ".mjs", ".cjs", ".json", ".md"]);

/**
 * Paths that the same upstream allowlist skips even with an exported
 * extension: lockfiles, vendored and bundled library paths, and the unanchored
 * gitleaks.toml, verification-metadata.xml and Database.refactorlog patterns.
 * gitleaks 8.30.1 skipped a sample of each in a probe, and a real-gitleaks
 * test pins those samples. These are case-insensitive, so broader than
 * upstream. gitleaks matches them against the whole path it walks, so they
 * apply to <out> and the staging directory as well as to each target.
 */
export const UPSTREAM_GITLEAKS_SKIPPED_PATHS = Object.freeze([
  /gitleaks\.toml/i,
  /verification-metadata\.xml/i,
  /database.refactorlog/i,
  /(?:^|\/)(?:package-lock|npm-shrinkwrap|javascript)\.json$/i,
  /(?:^|\/)(?:angular|bootstrap|jquery(?:-?ui)?|plotly|swagger-?ui)[a-z0-9.-]*\.js$/i,
  /(?:^|\/)(?:node_modules|bower_components|vendor|site-packages)(?:\/|$)/i,
  /(?:^|\/)(?:v?env|virtualenv)\/lib(?:64)?(?:\/|$)/i,
  /(?:^|\/)[a-z0-9_.]+-[0-9.]+\.dist-info(?:\/|$)/i,
]);

/** gitleaks' upstream global path allowlist would skip this path. */
export const isUpstreamGitleaksSkipped = (file) => {
  const value = String(file ?? "").split(path.sep).join("/");
  return UPSTREAM_GITLEAKS_SKIPPED_PATHS.some((pattern) => pattern.test(value));
};

const README_TITLES = Object.freeze({
  mobile: "GoGoCash mobile app",
  api: "GoGoCash API",
});

const isDirRule = (rule) => rule.endsWith("/**");
const dirPrefix = (rule) => rule.slice(0, -2); // keeps the trailing slash
const compareText = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

/**
 * The public path for a monorepo path, or null when the path is not on the
 * allowlist. A directory rule matches files below it only:
 * apps/app/src/solanaHelpers.ts is not under apps/app/src/solana/.
 */
export function mapSourcePath(sourcePath) {
  const file = String(sourcePath ?? "");
  for (const { source, target } of ALLOWLIST) {
    if (isDirRule(source)) {
      const prefix = dirPrefix(source);
      if (file.startsWith(prefix) && file.length > prefix.length) {
        return dirPrefix(target) + file.slice(prefix.length);
      }
    } else if (file === source) {
      return target;
    }
  }
  return null;
}

/** A relative path with no empty, "." or ".." segment (git never stores one). */
export function isSafeRelativePath(file) {
  const value = String(file ?? "");
  if (!value || value.startsWith("/") || /[\\\0]/.test(value)) return false;
  return value
    .split("/")
    .every((segment) => segment !== "" && segment !== "." && segment !== "..");
}

const isGitleaksControlFile = (name) =>
  name === ".gitleaksignore" || /gitleaks\.toml$/i.test(name);

/** Why one allowlisted ls-tree entry cannot be exported, or null. */
function entryProblem({ mode, type, sourcePath, target }) {
  if (!isSafeRelativePath(sourcePath) || !isSafeRelativePath(target)) {
    return "unsafe path";
  }
  if (type !== "blob" || mode === "120000" || mode === "160000") {
    return `not a regular file (mode ${mode}); refusing to export it`;
  }
  if (mode !== "100644") {
    return `mode ${mode}; only 100644 regular files are exported`;
  }
  const segments = target.split("/");
  const skipped = segments
    .slice(0, -1)
    .find((segment) => SCANNER_SKIPPED_DIRS.includes(segment.toLowerCase()));
  if (skipped) {
    return `has a ${skipped}/ segment, which check-hidden-code --dir does not walk`;
  }
  if (isGitleaksControlFile(segments.at(-1))) {
    return "is a gitleaks control file, which would steer the scan of the export";
  }
  const extension = path.posix.extname(target);
  if (!EXPORTED_EXTENSIONS.includes(extension)) {
    return `extension ${extension || "(none)"} is not exported (only ${EXPORTED_EXTENSIONS.join(" ")}), because gitleaks' upstream allowlist can skip other file types`;
  }
  if (isUpstreamGitleaksSkipped(target)) {
    return "is a path gitleaks' upstream allowlist skips, so it would leave unscanned";
  }
  return null;
}

/** Fold a path the way a case-insensitive, normalization-insensitive file system does. */
const foldPath = (file) => file.normalize("NFKC").toUpperCase().toLowerCase();

/**
 * Targets (or their parent directories) that differ only by case or Unicode
 * normalization. On macOS and Windows they land on one file, so one export
 * would silently overwrite the other.
 */
export function caseFoldCollisions(targets) {
  const seen = new Map();
  const problems = new Set();
  const reserved = OUTPUT_ROOTS.map((root) => `${root}/README.md`);
  for (const target of [...reserved, ...targets]) {
    const segments = target.split("/");
    for (let i = 1; i <= segments.length; i += 1) {
      const prefix = segments.slice(0, i).join("/");
      const key = foldPath(prefix);
      const prior = seen.get(key);
      if (prior === undefined) seen.set(key, prefix);
      else if (prior !== prefix) {
        problems.add(`${prefix}: collides with ${prior} on a case-insensitive file system`);
      }
    }
  }
  return [...problems].sort(compareText);
}

/**
 * Parse `git ls-tree -r -l -z --full-tree`: "<mode> <type> <sha> <size>\t<path>\0".
 */
export function parseLsTree(stdout) {
  return String(stdout ?? "")
    .split("\0")
    .filter(Boolean)
    .map((raw) => {
      const tab = raw.indexOf("\t");
      const [mode, type, sha, size] = raw.slice(0, tab).split(/\s+/);
      return { mode, type, sha, size: Number(size), path: raw.slice(tab + 1) };
    });
}

/**
 * Apply the allowlist, then the denylist, then the safety checks to a commit's
 * tree. Returns the exportable entries, the withheld paths, and the problems
 * that must stop the export.
 */
export function selectEntries(treeEntries) {
  const entries = [];
  const withheld = [];
  const problems = [];
  const denied = new Set(DENYLIST.map(({ source }) => source));
  for (const { mode, type, sha, size, path: sourcePath } of treeEntries) {
    const target = mapSourcePath(sourcePath);
    if (target === null) continue;
    if (denied.has(sourcePath)) {
      withheld.push({ path: target, source_path: sourcePath });
      continue;
    }
    const problem = entryProblem({ mode, type, sourcePath, target });
    if (problem) problems.push(`${sourcePath}: ${problem}`);
    else entries.push({ sourcePath, target, sha, size });
  }
  problems.push(...caseFoldCollisions(entries.map((entry) => entry.target)));
  withheld.sort((a, b) => compareText(a.path, b.path));
  return { entries, withheld, problems };
}

/**
 * A commit is Solana-track when it changed a file on the allowlist, under the
 * Solana cashback package, the dApp Store listing and evidence, or a
 * scripts/solana-* tool, or when its subject names the Solana work.
 */
export function isSolanaTrack({ subject, paths }) {
  const touchesSolanaPath = (paths ?? []).some(
    (file) =>
      mapSourcePath(file) !== null ||
      SOLANA_TRACK_EXTRA_PREFIXES.some((prefix) => file.startsWith(prefix)),
  );
  return touchesSolanaPath || SOLANA_TRACK_SUBJECT.test(String(subject ?? ""));
}

/**
 * Removes every PR or issue reference from a subject: "(#12)", "(#1, #2)" and
 * a bare "#12" anywhere, then tidies the spacing they leave behind.
 */
export function stripRefs(subject) {
  return String(subject ?? "")
    .replace(/\s*\(\s*#\d+(?:\s*[,;&/]?\s*#\d+)*\s*\)/g, "")
    .replace(/#\d+/g, "")
    .replace(/\(\s*[,;&/\s]*\)/g, "")
    .replace(/\(\s+/g, "(")
    .replace(/\s+\)/g, ")")
    .replace(/\s+([,;:])/g, "$1")
    .replace(/([,;&/])(?:\s*[,;&/])+/g, "$1")
    .replace(/\s{2,}/g, " ")
    .replace(/[\s,;&/]+$/, "")
    .trim();
}

/** DISCLOSURE.md section 3 areas, in display order. */
export const AREAS = Object.freeze([
  "apps/app",
  "apps/api",
  "apps/admin",
  "packages",
  "tooling/CI",
  "docs",
  "other",
]);

/**
 * The area a monorepo path is counted under in DISCLOSURE.md section 3.
 * tooling/CI is scripts/, .depot/, .github/ and root-level config files; a
 * root-level Markdown file counts as docs.
 */
export function areaOf(file) {
  const segments = String(file ?? "").split("/");
  const [top, second] = segments;
  if (segments.length === 1) return /\.md$/i.test(top) ? "docs" : "tooling/CI";
  if (top === "apps" && segments.length >= 3 && ["app", "api", "admin"].includes(second)) {
    return `apps/${second}`;
  }
  if (top === "packages") return "packages";
  if (top === "scripts" || top === ".depot" || top === ".github") return "tooling/CI";
  if (top === "docs") return "docs";
  return "other";
}

/** The git log format DISCLOSURE.md is built from (with -z --name-only). */
export const GIT_LOG_FORMAT = "%x1e%H%x1f%cI%x1f%s";

/**
 * Parse `git log -z --name-only --no-renames --format=GIT_LOG_FORMAT`:
 * each record is \x1e sha \x1f committer-date \x1f subject \0 \n path \0 ...
 */
export function parseGitLog(stdout) {
  return String(stdout ?? "")
    .split("\x1e")
    .filter((record) => record.trim() !== "")
    .map((record) => {
      const headerEnd = record.indexOf("\0");
      const header = headerEnd === -1 ? record : record.slice(0, headerEnd);
      const [sha, date, ...subjectParts] = header.split("\x1f");
      const paths =
        headerEnd === -1
          ? []
          : record
              .slice(headerEnd + 1)
              .replace(/^\n/, "")
              .split("\0")
              .filter(Boolean);
      return {
        sha: sha.trim(),
        date: (date ?? "").trim(),
        subject: subjectParts.join("\x1f").trim(),
        paths,
      };
    });
}

const utcDay = (isoDate) => {
  const time = Date.parse(isoDate);
  return Number.isNaN(time) ? "unknown date" : new Date(time).toISOString().slice(0, 10);
};

/** The short sha printed when a subject needs review. */
export const shortSha = (sha) => String(sha ?? "").slice(0, 12);

/**
 * Split commits into the Solana-track list (oldest first, refs stripped), the
 * short shas of Solana-track commits whose subject needs review, and per-area
 * counts of everything else. A Solana-track commit whose full sha is a key of
 * `reviewed` is listed with its reviewed publicSubject instead of its subject;
 * one whose publicSubject names security work is flagged instead. The
 * returned object carries no subject of a non-Solana or flagged commit, so
 * nothing downstream can print one.
 */
export function classifyCommits(commits, reviewed = REVIEWED_SUBJECTS) {
  const solana = [];
  const flagged = [];
  const areaCounts = new Map();
  let otherCommits = 0;
  for (const commit of commits) {
    if (isSolanaTrack(commit)) {
      const review =
        typeof commit.sha === "string" && FULL_SHA.test(commit.sha) && Object.hasOwn(reviewed ?? {}, commit.sha)
          ? reviewed[commit.sha]
          : undefined;
      const subject = review === undefined ? commit.subject : review?.publicSubject;
      const unusableReview = review !== undefined && (typeof subject !== "string" || subject.trim() === "");
      if (unusableReview || namesSecurityWork(subject)) {
        flagged.push(shortSha(commit.sha));
      } else {
        solana.push({ date: utcDay(commit.date), subject: stripRefs(subject) });
      }
      continue;
    }
    otherCommits += 1;
    const areas = new Set(commit.paths.map(areaOf));
    if (areas.size === 0) areas.add("other");
    for (const area of areas) {
      areaCounts.set(area, (areaCounts.get(area) ?? 0) + 1);
    }
  }
  // git log lists newest first; the disclosure reads oldest first.
  solana.reverse();
  flagged.reverse();
  const areas = AREAS.filter((area) => areaCounts.has(area)).map((area) => ({
    area,
    commits: areaCounts.get(area),
  }));
  return { solana, flagged, otherCommits, areas };
}

function otherWorkParagraph(otherCommits) {
  if (otherCommits === 0) {
    return "No other commits landed in the private monorepo in the same window.";
  }
  if (otherCommits === 1) {
    return "1 other commit landed in the private monorepo in the same window. It is not part of this submission, and its subject is not listed.";
  }
  return `${otherCommits} other commits landed in the private monorepo in the same window. They are not part of this submission, and their subjects are not listed.`;
}

/** DISCLOSURE.md, from classifyCommits() output. Deterministic. */
export function renderDisclosure({ sourceCommit, since, classified }) {
  const { solana, otherCommits, areas } = classified;
  const lines = [
    "# Disclosure: what was built before and during the hackathon window",
    "",
    `Generated by \`scripts/export-solana-public.mjs\` in the private GoGoCash monorepo from \`git log --since=${since}T00:00:00Z --no-merges\` at source commit \`${sourceCommit}\`. The window opens on ${since} at 00:00 UTC. It is regenerated on every export and not edited by hand.`,
    "",
    "## 1. Built before the window",
    "",
    `The GoGoCash cashback app and the GoGoTrack MCP server existed before the window opened on ${since}. They live in the private GoGoCash monorepo and are not part of this submission, except for the read-only Solana files exported under \`mobile/\` and \`api/\` (see \`EXPORT.json\`).`,
    "",
    "The Solana program, the SDK and the devnet tooling live in this public repository.",
    "",
    "## 2. Solana work in the window",
    "",
    "Commits to the private monorepo in the window that changed the exported Solana files, the Solana cashback package, the Solana scripts or the Solana dApp Store listing and evidence, or whose subject names Solana, the dApp Store, the Mobile Wallet Adapter, Seeker or CLOCK IN. Dates are commit dates in UTC, oldest first. PR and issue numbers are removed because they point into the private repository.",
    "",
  ];
  if (solana.length === 0) {
    lines.push("- None.");
  } else {
    for (const { date, subject } of solana) lines.push(`- ${date} ${subject}`);
  }
  lines.push("", "## 3. Other in-window monorepo work (out of scope)", "", otherWorkParagraph(otherCommits));
  if (otherCommits > 0) {
    lines.push("", "By area (a commit that touches several areas counts once in each):", "");
    for (const { area, commits } of areas) lines.push(`- ${area}: ${commits}`);
  }
  lines.push("");
  return lines.join("\n");
}

/** mobile/README.md or api/README.md. Deterministic. */
export function renderReadme(root, sourceCommit) {
  const rules = ALLOWLIST.filter(({ target }) => target.startsWith(`${root}/`));
  const sample = rules[0] ? dirPrefix(rules[0].target).slice(root.length + 1) : "";
  return [
    `# ${README_TITLES[root] ?? root}: Solana code (read-only export)`,
    "",
    "This directory is a read-only export from the private GoGoCash monorepo, published so hackathon judges can read the Solana code. It is not buildable on its own: these files import modules from the rest of the monorepo, which stays private.",
    "",
    `- Source commit: \`${sourceCommit}\``,
    ...rules.map(
      ({ source, target }) =>
        `- \`${source}\` in the monorepo is \`${target}\` here`,
    ),
    `- Verify: \`../EXPORT.json\` lists the SHA-256 and size of every exported file. For example, \`shasum -a 256 ${sample}<file>\` must print the \`sha256\` recorded for \`${root}/${sample}<file>\`.`,
    "",
    "Changes are made in the monorepo and re-exported, so pull requests against this directory are not merged.",
    "",
  ].join("\n");
}

/** EXPORT.json. Files sorted by public path, by code point. Deterministic. */
export function renderExportManifest({ sourceCommit, sourceCommitDate, files, withheld = [] }) {
  const sorted = [...files]
    .map(({ path: file, source_path, sha256, bytes }) => ({
      path: file,
      source_path,
      sha256,
      bytes,
    }))
    .sort((a, b) => compareText(a.path, b.path));
  return `${JSON.stringify(
    {
      source: EXPORT_SOURCE,
      source_commit: sourceCommit,
      source_commit_date: sourceCommitDate,
      allowlist: ALLOWLIST.map(({ source, target }) => ({ source, target })),
      files: sorted,
      withheld: [...withheld]
        .map(({ path: file, source_path }) => ({ path: file, source_path }))
        .sort((a, b) => compareText(a.path, b.path)),
    },
    null,
    2,
  )}\n`;
}

const sha256Hex = (buffer) => createHash("sha256").update(buffer).digest("hex");

const ANSI_COLOR = new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*m`, "g");
const stripAnsi = (text) => String(text ?? "").replace(ANSI_COLOR, "");
const firstLine = (text) =>
  stripAnsi(text).trim().split(/\r?\n/)[0] ?? "";

const HIDDEN_CODE_RULES =
  "INVISIBLE|BIDI|PADDED|CONCEALED|INDENTED|OVERSIZED CONFIG|SIGNATURE";
const HIDDEN_CODE_FINDING = new RegExp(
  `^\\s+(\\S.*?:\\d+)\\s{2}(${HIDDEN_CODE_RULES})(?:\\s|$)`,
);

/**
 * Verdict over a `check-hidden-code.mjs --dir` run. Findings keep the location
 * and rule only: the scanner's own line quotes the start of the payload.
 */
export function evaluateHiddenCode(result, name = "check-hidden-code") {
  if (result.error || result.status === null || result.status === undefined) {
    return {
      name,
      ok: false,
      detail: `could not run: ${firstLine(result.error?.message ?? result.stderr) || "no exit status"}`,
      findings: [],
    };
  }
  const findings = String(result.stdout ?? "")
    .split(/\r?\n/)
    .map((line) => HIDDEN_CODE_FINDING.exec(line))
    .filter(Boolean)
    .map((match) => ({ location: match[1], rule: match[2] }));
  if (result.status === 0) {
    return /check-hidden-code: clean\./.test(result.stdout ?? "") &&
      findings.length === 0
      ? { name, ok: true, detail: "clean", findings }
      : { name, ok: false, detail: "exited 0 without a clean verdict", findings };
  }
  if (result.status === 1) {
    return {
      name,
      ok: false,
      detail:
        findings.length > 0
          ? `${findings.length} finding(s)`
          : `exited 1 without listing a finding: ${firstLine(result.stderr) || "no message"}`,
      findings,
    };
  }
  return {
    name,
    ok: false,
    detail: `exited ${result.status}: ${firstLine(result.stderr) || "no message"}`,
    findings,
  };
}

/**
 * Verdict over `gitleaks dir ... --report-format json --report-path -`. Only
 * RuleID, File and StartLine are read: Match can carry the secret even under
 * --redact, so it is never touched. `label` names the verdict as is.
 */
export function evaluateGitleaks(label, result, baseDir) {
  const name = `gitleaks ${label}`;
  if (result.error || result.status === null || result.status === undefined) {
    const reason =
      result.error?.code === "ENOENT"
        ? "gitleaks is not on PATH"
        : firstLine(result.error?.message ?? result.stderr) || "no exit status";
    return { name, ok: false, detail: `could not run: ${reason}`, findings: [] };
  }
  let report = null;
  try {
    report = JSON.parse(String(result.stdout ?? ""));
  } catch {
    report = null;
  }
  if (!Array.isArray(report)) {
    return {
      name,
      ok: false,
      detail: `exited ${result.status} without a readable report: ${firstLine(result.stderr) || "no message"}`,
      findings: [],
    };
  }
  const findings = report.map((finding) => {
    const file = typeof finding?.File === "string" ? finding.File : "?";
    const relative = path.isAbsolute(file) ? path.relative(baseDir, file) : file;
    const line = Number.isInteger(finding?.StartLine) ? finding.StartLine : "?";
    const rule = typeof finding?.RuleID === "string" ? finding.RuleID : "unknown-rule";
    return { location: `${relative.split(path.sep).join("/")}:${line}`, rule };
  });
  if (result.status === 0 && findings.length === 0) {
    return { name, ok: true, detail: "no leaks found", findings };
  }
  if (result.status === 1 && findings.length > 0) {
    return { name, ok: false, detail: `${findings.length} finding(s)`, findings };
  }
  return {
    name,
    ok: false,
    detail: `exited ${result.status} with ${findings.length} finding(s): ${firstLine(result.stderr) || "no message"}`,
    findings,
  };
}

/** The scan summary: verdicts, locations and rule names, never a value. */
export function formatScanSummary(verdicts) {
  const lines = [];
  for (const verdict of verdicts) {
    lines.push(`scan ${verdict.name}: ${verdict.ok ? "PASS" : "FAIL"} (${verdict.detail})`);
    for (const { location, rule } of verdict.findings) {
      lines.push(`  ${location}  ${rule}`);
    }
  }
  return `${lines.join("\n")}\n`;
}

/** Spawns a scanner; the injectable seam the tests replace. */
export function runCommand(command, args, { cwd } = {}) {
  const result = spawnSync(command, args, {
    cwd,
    encoding: "utf8",
    maxBuffer: 256 * 1024 * 1024,
  });
  return {
    status: result.status,
    stdout: result.stdout ?? "",
    stderr: result.stderr ?? "",
    error: result.error ?? null,
  };
}

/**
 * Environment for git with the variables that redirect it to another
 * repository removed, so `cwd` alone decides which repository is read (a git
 * hook, for one, exports GIT_DIR).
 */
function gitEnv() {
  const env = { ...process.env };
  for (const name of [
    "GIT_DIR",
    "GIT_WORK_TREE",
    "GIT_INDEX_FILE",
    "GIT_OBJECT_DIRECTORY",
    "GIT_ALTERNATE_OBJECT_DIRECTORIES",
    "GIT_COMMON_DIR",
    "GIT_NAMESPACE",
    "GIT_PREFIX",
  ]) {
    delete env[name];
  }
  return env;
}

function git(repo, args, { input } = {}) {
  return execFileSync(
    "git",
    [
      "--no-optional-locks",
      "-c",
      "core.quotePath=false",
      "-c",
      "log.showSignature=false",
      ...args,
    ],
    {
      cwd: repo,
      env: gitEnv(),
      input,
      maxBuffer: 1024 * 1024 * 1024,
      stdio: ["pipe", "pipe", "pipe"],
    },
  );
}

const gitText = (repo, args) => git(repo, args).toString().trim();

function resolveCommit(repo, ref) {
  try {
    return gitText(repo, [
      "rev-parse",
      "--verify",
      "--quiet",
      "--end-of-options",
      `${ref}^{commit}`,
    ]);
  } catch {
    return null;
  }
}

/** Blob contents by sha through one `git cat-file --batch`. */
function readBlobs(repo, shas) {
  const unique = [...new Set(shas)];
  const contents = new Map();
  if (unique.length === 0) return contents;
  const out = git(repo, ["cat-file", "--batch"], { input: `${unique.join("\n")}\n` });
  let offset = 0;
  while (offset < out.length) {
    const headerEnd = out.indexOf(0x0a, offset);
    const [sha, type, size] = out.subarray(offset, headerEnd).toString().split(" ");
    if (type !== "blob") {
      throw new Error(`git object ${sha} is ${type}, expected a blob`);
    }
    const bodyStart = headerEnd + 1;
    const bodyEnd = bodyStart + Number(size);
    contents.set(sha, out.subarray(bodyStart, bodyEnd));
    offset = bodyEnd + 1; // the LF after each object
  }
  return contents;
}

const USAGE = `usage: export-solana-public.mjs --out <gogocash-public checkout> [--ref <rev>] [--since <YYYY-MM-DD>]
  --out    the top of a clean gogocash-public git checkout; only <out>/mobile and
           <out>/api are deleted and recreated, plus EXPORT.json and DISCLOSURE.md
  --ref    the commit to export, read from the git object store; it must be an
           ancestor of origin/main (default ${DEFAULT_REF})
  --since  the hackathon window start for DISCLOSURE.md, 00:00 UTC (default ${DEFAULT_SINCE})
`;

const KNOWN_FLAGS = new Set(["--out", "--ref", "--since", "--help", "-h"]);

export function parseCliArgs(argv) {
  const parsed = { out: null, ref: DEFAULT_REF, since: DEFAULT_SINCE, help: false };
  const seen = new Set();
  for (let i = 0; i < argv.length; i += 1) {
    const flag = argv[i];
    if (!KNOWN_FLAGS.has(flag)) {
      throw new Error(
        String(flag).startsWith("-")
          ? `${String(flag).split("=")[0]} is not a recognised option`
          : `unexpected argument: ${flag}`,
      );
    }
    if (flag === "--help" || flag === "-h") {
      parsed.help = true;
      continue;
    }
    if (seen.has(flag)) throw new Error(`${flag} given twice`);
    seen.add(flag);
    const value = argv[i + 1];
    if (!value || value.startsWith("--")) throw new Error(`${flag} needs a value`);
    parsed[flag.slice(2)] = value;
    i += 1;
  }
  if (parsed.help) return parsed;
  if (!parsed.out) throw new Error("--out <dir> is required");
  if (!isCalendarDate(parsed.since)) {
    throw new Error("--since must be a calendar date, YYYY-MM-DD");
  }
  return parsed;
}

const lstatOrNull = (file) => {
  try {
    return fs.lstatSync(file);
  } catch {
    return null;
  }
};
const isDirectory = (dir) => lstatOrNull(dir)?.isDirectory() === true;
const isRegularFile = (file) => lstatOrNull(file)?.isFile() === true;
const isInside = (child, parent) =>
  child === parent || child.startsWith(parent.endsWith(path.sep) ? parent : `${parent}${path.sep}`);

/**
 * Why <out> is not a safe gogocash-public checkout to export into, or null.
 * Reads only: lstat, realpath, a package.json parse and read-only git.
 */
export function checkOutDir(out, repo) {
  if (!fs.existsSync(out)) return "it does not exist";
  let realOut;
  let realRepo;
  try {
    realOut = fs.realpathSync(out);
    realRepo = fs.realpathSync(gitText(repo, ["rev-parse", "--show-toplevel"]));
  } catch (error) {
    return `cannot resolve it: ${error.code ?? error.message}`;
  }
  if (!isDirectory(realOut)) return "it is not a directory";
  if (realOut === path.parse(realOut).root) return "it is the file system root";
  if (isInside(realOut, realRepo)) return "it is inside the source repo";
  if (isInside(realRepo, realOut)) return "it contains the source repo";
  if (OUTPUT_ROOTS.some((root) => isUpstreamGitleaksSkipped(path.join(realOut, root, "x.ts")))) {
    return "its path matches gitleaks' upstream path allowlist, which is matched against the whole path, so every exported file would go unscanned";
  }

  const missing = [
    ["Anchor.toml", isRegularFile],
    ["programs", isDirectory],
    ["docs/CONTRACT.md", isRegularFile],
    ["package.json", isRegularFile],
    [".gitleaks.toml", isRegularFile],
  ].filter(([file, check]) => !check(path.join(realOut, file)));
  if (missing.length > 0) {
    return `not a gogocash-public checkout (needs Anchor.toml, programs/, docs/CONTRACT.md, package.json and a regular .gitleaks.toml; missing ${missing.map(([file]) => file).join(", ")})`;
  }
  let packageName;
  try {
    packageName = JSON.parse(fs.readFileSync(path.join(realOut, "package.json"), "utf8")).name;
  } catch {
    packageName = undefined;
  }
  if (packageName !== PUBLIC_PACKAGE_NAME) {
    return `not a gogocash-public checkout (package.json "name" must be "${PUBLIC_PACKAGE_NAME}")`;
  }
  for (const name of ["EXPORT.json", "DISCLOSURE.md", ...OUTPUT_ROOTS]) {
    const stat = lstatOrNull(path.join(realOut, name));
    if (stat?.isSymbolicLink()) return `${name} is a symlink`;
    const wanted = OUTPUT_ROOTS.includes(name) ? "isDirectory" : "isFile";
    if (stat && !stat[wanted]()) {
      return `${name} is not a ${wanted === "isFile" ? "regular file" : "directory"}`;
    }
  }

  let toplevel;
  let outCommonDir;
  let repoCommonDir;
  try {
    toplevel = fs.realpathSync(gitText(realOut, ["rev-parse", "--show-toplevel"]));
    outCommonDir = fs.realpathSync(
      gitText(realOut, ["rev-parse", "--path-format=absolute", "--git-common-dir"]),
    );
    repoCommonDir = fs.realpathSync(
      gitText(repo, ["rev-parse", "--path-format=absolute", "--git-common-dir"]),
    );
  } catch {
    return "it is not a git checkout";
  }
  if (toplevel !== realOut) return "it is not the top of its own git checkout";
  if (outCommonDir === repoCommonDir) return "it is a worktree of the source repo";
  try {
    git(realOut, ["ls-files", "--error-unmatch", "--", ".gitleaks.toml"]);
  } catch {
    return ".gitleaks.toml is not tracked, so it is not the config the public CI enforces";
  }
  let dirty;
  let gitleaksConfigDirty;
  try {
    dirty = gitText(realOut, ["status", "--porcelain", "--ignored", "--", ...OUTPUT_ROOTS]);
    gitleaksConfigDirty = gitText(realOut, ["status", "--porcelain", "--", ".gitleaks.toml"]);
  } catch {
    return "git status failed there";
  }
  if (dirty) {
    return `${OUTPUT_ROOTS.map((root) => `${root}/`).join(" and ")} have uncommitted, untracked or ignored changes that the export would delete; commit or remove them first`;
  }
  if (gitleaksConfigDirty) {
    return ".gitleaks.toml has uncommitted changes, so it is not the config the public CI enforces";
  }
  return null;
}

/** Writes a file that must not exist (O_EXCL: never follows a symlink). */
function writeNew(file, content) {
  fs.writeFileSync(file, content, { flag: "wx", mode: 0o644 });
}

/** Replaces a regular file at the top of <out>, refusing a symlink. */
function replaceFile(file, content) {
  const stat = lstatOrNull(file);
  if (stat && !stat.isFile()) throw new Error(`${path.basename(file)} is not a regular file`);
  fs.rmSync(file, { force: true });
  writeNew(file, content);
}

/**
 * Runs check-hidden-code and both gitleaks passes over `dirs`. Locations are
 * reported relative to `baseDir`; `label` names the scanned set.
 */
function scanAll({ dirs, baseDir, label, run, nodeBinary, gitleaksBinary, toolRoot, publicConfig, emptyDir }) {
  const verdicts = [
    evaluateHiddenCode(
      run(
        nodeBinary,
        [path.join(toolRoot, "scripts", "check-hidden-code.mjs"), ...dirs.flatMap((dir) => ["--dir", dir])],
        { cwd: baseDir },
      ),
      `check-hidden-code ${label}`,
    ),
  ];
  const passes = [
    { name: "pass 1 (strict)", config: path.join(toolRoot, STRICT_GITLEAKS_CONFIG), strict: true },
    { name: "pass 2 (public config)", config: publicConfig, strict: false },
  ];
  for (const pass of passes) {
    for (const dir of dirs) {
      const where = path.relative(baseDir, dir).split(path.sep).join("/");
      verdicts.push(
        evaluateGitleaks(
          `${pass.name} ${where ? `${where}/` : label}`,
          run(
            gitleaksBinary,
            [
              "dir",
              dir,
              "--config",
              pass.config,
              "--gitleaks-ignore-path",
              emptyDir,
              ...(pass.strict ? ["--ignore-gitleaks-allow"] : []),
              "--redact",
              "--no-banner",
              "--no-color",
              "--report-format",
              "json",
              "--report-path",
              "-",
            ],
            { cwd: emptyDir },
          ),
          baseDir,
        ),
      );
    }
  }
  return verdicts;
}

export function main(
  argv,
  {
    repo = TOOL_ROOT,
    toolRoot = TOOL_ROOT,
    cwd = process.cwd(),
    run = runCommand,
    nodeBinary = process.execPath,
    gitleaksBinary = "gitleaks",
    reviewedSubjects = REVIEWED_SUBJECTS,
    stdout = (text) => process.stdout.write(text),
    stderr = (text) => process.stderr.write(text),
  } = {},
) {
  let args;
  try {
    args = parseCliArgs(argv);
  } catch (error) {
    stderr(`${TAG} ${error.message}\n${USAGE}`);
    return 2;
  }
  if (args.help) {
    stdout(USAGE);
    return 0;
  }

  const refusal = checkOutDir(path.resolve(cwd, args.out), repo);
  if (refusal) {
    stderr(`${TAG} refusing --out ${args.out}: ${refusal}\n`);
    return 2;
  }
  const out = fs.realpathSync(path.resolve(cwd, args.out));

  const commit = resolveCommit(repo, args.ref);
  if (!commit) {
    stderr(`${TAG} --ref ${args.ref} does not resolve to a commit\n`);
    return 2;
  }
  if (!resolveCommit(repo, BASE_REF)) {
    stderr(`${TAG} ${BASE_REF} does not resolve; fetch origin first\n`);
    return 2;
  }
  const ancestry = spawnSync(
    "git",
    ["merge-base", "--is-ancestor", commit, BASE_REF],
    { cwd: repo, env: gitEnv(), encoding: "utf8" },
  );
  if (ancestry.status !== 0) {
    stderr(
      ancestry.status === 1
        ? `${TAG} refusing --ref ${args.ref}: ${shortSha(commit)} is not on origin/main; only merged code is exported\n`
        : `${TAG} refusing --ref ${args.ref}: could not check it against origin/main: ${firstLine(ancestry.stderr) || "no message"}\n`,
    );
    return 2;
  }

  const strictConfig = path.join(toolRoot, STRICT_GITLEAKS_CONFIG);
  if (!isRegularFile(strictConfig)) {
    stderr(`${TAG} FAILED: ${STRICT_GITLEAKS_CONFIG} is missing; gitleaks would fall back to its default rules\n`);
    return 1;
  }
  const reviewProblems = reviewedSubjectProblems(reviewedSubjects);
  if (reviewProblems.length > 0) {
    stderr(`${TAG} FAILED: REVIEWED_SUBJECTS has ${reviewProblems.length} problem(s). Nothing was written:\n`);
    for (const problem of reviewProblems) stderr(`  ${problem}\n`);
    return 1;
  }

  // Everything is read, rendered and scanned before <out> is touched.
  let files;
  let withheld;
  let commitDate;
  let classified;
  const rendered = new Map();
  try {
    commitDate = gitText(repo, ["show", "-s", "--format=%cI", commit]);
    const tree = parseLsTree(git(repo, ["ls-tree", "-r", "-l", "-z", "--full-tree", commit]).toString());
    const selected = selectEntries(tree);
    withheld = selected.withheld;
    if (selected.problems.length > 0) {
      stderr(`${TAG} FAILED: the allowlist matched entries that cannot be exported:\n`);
      for (const problem of selected.problems) stderr(`  ${problem}\n`);
      return 1;
    }
    if (selected.entries.length === 0) {
      stderr(`${TAG} FAILED: no allowlisted files at ${commit}; is --ref right?\n`);
      return 1;
    }
    const blobs = readBlobs(repo, selected.entries.map((entry) => entry.sha));
    files = selected.entries.map((entry) => {
      const content = blobs.get(entry.sha);
      if (!content || content.length !== entry.size) {
        throw new Error(`could not read ${entry.sourcePath} from the object store`);
      }
      return {
        path: entry.target,
        source_path: entry.sourcePath,
        sha256: sha256Hex(content),
        bytes: content.length,
        content,
      };
    });
    const log = git(repo, [
      "log",
      commit,
      `--since=${args.since}T00:00:00Z`,
      "--no-merges",
      "--no-renames",
      "-z",
      "--name-only",
      `--format=${GIT_LOG_FORMAT}`,
    ]).toString();
    classified = classifyCommits(parseGitLog(log), reviewedSubjects);
    if (classified.flagged.length > 0) {
      stderr(
        `${TAG} FAILED: review commit subject: ${classified.flagged.length} Solana-track commit(s) in the window have a subject that names security work, and DISCLOSURE.md would publish it. Nothing was written. A reviewer can add a public subject for each full sha to REVIEWED_SUBJECTS in scripts/export-solana-public.mjs. Short shas:\n`,
      );
      for (const sha of classified.flagged) stderr(`  ${sha}\n`);
      return 1;
    }
    rendered.set("DISCLOSURE.md", renderDisclosure({ sourceCommit: commit, since: args.since, classified }));
    rendered.set(
      "EXPORT.json",
      renderExportManifest({ sourceCommit: commit, sourceCommitDate: commitDate, files, withheld }),
    );
    for (const root of OUTPUT_ROOTS) rendered.set(`${root}/README.md`, renderReadme(root, commit));
  } catch (error) {
    const detail = firstLine(error.stderr?.toString()) || error.message;
    stderr(`${TAG} FAILED: ${detail}\n`);
    return 1;
  }

  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "export-solana-public-"));
  try {
    const staged = path.join(scratch, "rendered");
    const emptyDir = path.join(scratch, "empty");
    if ([...rendered.keys()].some((file) => isUpstreamGitleaksSkipped(path.join(staged, file)))) {
      stderr(
        `${TAG} FAILED: the temporary directory ${scratch} matches gitleaks' upstream path allowlist, so the metadata scan would skip it; set TMPDIR elsewhere. Nothing was written.\n`,
      );
      return 1;
    }
    fs.mkdirSync(emptyDir);
    for (const [file, content] of rendered) {
      fs.mkdirSync(path.dirname(path.join(staged, file)), { recursive: true });
      writeNew(path.join(staged, file), content);
    }
    const scanDeps = {
      run,
      nodeBinary,
      gitleaksBinary,
      toolRoot,
      publicConfig: path.join(out, ".gitleaks.toml"),
      emptyDir,
    };

    const metadataVerdicts = scanAll({ dirs: [staged], baseDir: staged, label: "metadata", ...scanDeps });
    stdout(formatScanSummary(metadataVerdicts));
    if (!metadataVerdicts.every((verdict) => verdict.ok)) {
      stdout(
        `${TAG} FAILED: the rendered DISCLOSURE.md, EXPORT.json or README.md did not scan clean; nothing was written to ${out}.\n`,
      );
      return 1;
    }

    try {
      for (const root of OUTPUT_ROOTS) {
        fs.rmSync(path.join(out, root), { recursive: true, force: true });
        fs.mkdirSync(path.join(out, root));
      }
      for (const file of files) {
        const destination = path.resolve(out, file.path);
        const root = path.resolve(out, file.path.split("/")[0]);
        if (!destination.startsWith(`${root}${path.sep}`)) {
          throw new Error(`${file.path} would land outside ${path.basename(root)}/`);
        }
        fs.mkdirSync(path.dirname(destination), { recursive: true });
        writeNew(destination, file.content);
      }
      for (const root of OUTPUT_ROOTS) {
        writeNew(path.join(out, root, "README.md"), rendered.get(`${root}/README.md`));
      }
      replaceFile(path.join(out, "EXPORT.json"), rendered.get("EXPORT.json"));
      replaceFile(path.join(out, "DISCLOSURE.md"), rendered.get("DISCLOSURE.md"));
    } catch (error) {
      stderr(`${TAG} FAILED while writing ${out}: ${error.message}\n`);
      return 1;
    }

    const countUnder = (root) => files.filter((file) => file.path.startsWith(`${root}/`)).length;
    const totalBytes = files.reduce((sum, file) => sum + file.bytes, 0);
    stdout(
      `${TAG} source ${commit} (${commitDate}), --ref ${args.ref}\n` +
        `${TAG} exported ${files.length} files, ${totalBytes} bytes: ` +
        `mobile/ ${countUnder("mobile")}, api/ ${countUnder("api")} (plus a README.md in each); ` +
        `withheld ${withheld.length}: ${withheld.map((entry) => entry.path).join(", ") || "none"}\n` +
        `${TAG} DISCLOSURE.md: ${classified.solana.length} Solana-track commit(s) listed, ` +
        `${classified.otherCommits} other commit(s) counted by area only, since ${args.since}\n`,
    );

    const verdicts = scanAll({
      dirs: OUTPUT_ROOTS.map((root) => path.join(out, root)),
      baseDir: out,
      label: OUTPUT_ROOTS.map((root) => `${root}/`).join(" "),
      ...scanDeps,
    });
    stdout(formatScanSummary(verdicts));
    if (verdicts.every((verdict) => verdict.ok)) {
      stdout(`${TAG} OK: ${out} is ready for review; nothing was committed or pushed.\n`);
      return 0;
    }
    stdout(`${TAG} FAILED: scan findings above; the output is kept at ${out} for inspection.\n`);
    return 1;
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true });
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = main(process.argv.slice(2));
}
