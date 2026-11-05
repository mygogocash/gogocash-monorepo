#!/usr/bin/env node
/**
 * check-conflict-markers — refuse merge conflict markers in the lines a change adds.
 *
 * WHY. After a conflicted `git merge origin/main`, `git add` marks a file
 * resolved whether or not its markers are gone, and the commit then carries
 * them (#5307). The pre-commit hook runs this before the commit is made.
 *
 * WHAT. Only lines this change adds, so a file that already showed a marker
 * can still be edited. Only text: git prints no lines for a binary file. A line
 * that is `<<<<<<<`, `|||||||` (diff3 and zdiff3 add it) or `>>>>>>>`, alone or
 * followed by a space and a label, is refused. A line that is exactly
 * `=======` is refused only in a file that also adds one of those three,
 * because Markdown underlines a heading with it.
 *
 * MODES.
 *   (no argument)     the staged lines, `git diff --cached`: the pre-commit hook.
 *   --range <a>..<b>  the lines `git diff <a>..<b>` adds. A rebase pick,
 *                     `--no-verify` or a checkout without the hooks never runs
 *                     pre-commit, so CI runs `--range HEAD^1..HEAD` on the
 *                     change it tests.
 *
 * Exit 0 clean, 1 markers found, 2 usage or git error.
 */
import { execFileSync } from "node:child_process";
import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";

const MARKER = /^(?:<{7}|\|{7}|>{7})(?: |$)/;
const SEPARATOR = "=======";
const HUNK = /^@@ -\d+(?:,\d+)? \+(\d+)/;

// The escapes git's C-style quoting uses for a path (quote.c).
const ESCAPES = { a: 7, b: 8, t: 9, n: 10, v: 11, f: 12, r: 13, '"': 34, "\\": 92 };

/**
 * The path on a `+++ ` header. Git ends it with a tab when the path holds a
 * space, and quotes it, octal bytes and all, when it holds a non-ASCII byte,
 * a control character, `"` or `\`.
 */
function headerPath(header) {
  const name = header.slice(4).replace(/\t$/, "");
  if (name.length < 2 || !name.startsWith('"') || !name.endsWith('"')) return name;
  const bytes = [];
  for (const [, escaped, plain] of name.slice(1, -1).matchAll(/\\([0-7]{3}|.)|([^\\]+)/gsu)) {
    if (plain !== undefined) bytes.push(...Buffer.from(plain, "utf8"));
    else if (escaped.length === 3) bytes.push(Number.parseInt(escaped, 8));
    else bytes.push(ESCAPES[escaped] ?? escaped.charCodeAt(0));
  }
  return Buffer.from(bytes).toString("utf8");
}

/**
 * Marker lines among the added lines of a unified diff, as
 * [{ file, line, text }] where `line` is the line number in the new file.
 */
export function findConflictMarkers(diff) {
  const byFile = new Map();
  let file = null;
  let inHunk = false;
  let next = 0;

  for (const raw of diff.split("\n")) {
    // Inside a hunk every line starts with "+", "-", " " or "\", so this is
    // always the next file's header.
    if (raw.startsWith("diff --git ")) {
      file = null;
      inHunk = false;
      continue;
    }
    const hunk = HUNK.exec(raw);
    if (hunk) {
      inHunk = true;
      next = Number(hunk[1]);
      continue;
    }
    if (!inHunk) {
      if (raw.startsWith("+++ ")) file = headerPath(raw);
      continue;
    }
    if (raw.startsWith(" ")) {
      next += 1;
      continue;
    }
    if (!raw.startsWith("+") || file === null) continue;

    const text = raw.slice(1).replace(/\r$/, "");
    const line = next;
    next += 1;
    const marker = MARKER.test(text);
    if (!marker && text !== SEPARATOR) continue;

    const entry = byFile.get(file) ?? { paired: false, lines: [] };
    entry.paired ||= marker;
    entry.lines.push({ file, line, text });
    byFile.set(file, entry);
  }

  return [...byFile.values()].filter((e) => e.paired).flatMap((e) => e.lines);
}

function readDiff(range) {
  // Fixed flags, whatever the user's git config says: no colour codes, no
  // external diff tool or textconv rewriting the lines, no a/ b/ prefixes.
  // The range comes after the flags and before `--`, so git reads it as a
  // revision range and nothing else.
  return execFileSync(
    "git",
    [
      "diff",
      "--no-color",
      "--no-ext-diff",
      "--no-textconv",
      "--no-prefix",
      "--unified=0",
      ...(range === null ? ["--cached"] : [range, "--"]),
    ],
    { encoding: "utf8", maxBuffer: 1024 * 1024 * 1024, stdio: ["ignore", "pipe", "pipe"] },
  );
}

/** `{ range }` for valid arguments, or an error message. */
function parseArgs(args) {
  if (args.length === 0) return { range: null };
  if (args[0] !== "--range") return `unknown argument: ${args[0]}`;
  const [, range, ...extra] = args;
  if (!range || range.startsWith("-")) {
    return "--range needs a revision range, such as origin/main...HEAD";
  }
  if (extra.length > 0) return `unknown argument: ${extra[0]}`;
  return { range };
}

function main() {
  const options = parseArgs(process.argv.slice(2));
  if (typeof options === "string") {
    console.error(`check-conflict-markers: ${options}`);
    return 2;
  }
  const label = options.range ?? "index";
  let findings;
  try {
    findings = findConflictMarkers(readDiff(options.range));
  } catch (error) {
    const detail = error.stderr?.toString().trim() || error.message;
    console.error(`check-conflict-markers: ${detail}`);
    return 2;
  }
  if (findings.length === 0) {
    console.log(`check-conflict-markers: ${label}: clean.`);
    return 0;
  }
  console.log(`check-conflict-markers: ${label}: FAILED\n`);
  for (const { file, line, text } of findings) {
    console.log(`  ${file}:${line}  ${text.slice(0, 60)}`);
  }
  console.log(
    `\n${findings.length} merge conflict marker line(s) ` +
      (options.range === null
        ? "staged. Finish the merge in each file, delete the marker lines, and `git add` it again."
        : `added in ${options.range}. Finish the merge in each file, delete the marker lines, and commit the fix.`),
  );
  return 1;
}

/** True when node runs this file, by whatever path, symlinks included. */
function isEntryPoint() {
  try {
    return realpathSync(process.argv[1] ?? "") === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isEntryPoint()) {
  process.exitCode = main();
}
