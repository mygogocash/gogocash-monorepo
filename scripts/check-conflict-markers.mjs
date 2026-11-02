#!/usr/bin/env node
/**
 * check-conflict-markers — refuse a commit that stages merge conflict markers.
 *
 * WHY. After a conflicted `git merge origin/main`, `git add` marks a file
 * resolved whether or not its markers are gone, and the commit then carries
 * them (#5307). The pre-commit hook runs this before the commit is made.
 *
 * WHAT. Only lines this commit adds (`git diff --cached`), so a file that
 * already showed a marker can still be edited. Only text: git prints no lines
 * for a binary file. A line starting with `<<<<<<< ` or `>>>>>>> ` is refused.
 * A line that is exactly `=======` is refused only in a file that also adds one
 * of those two, because Markdown underlines a heading with it.
 *
 * Exit 0 clean, 1 markers found, 2 usage or git error.
 */
import { execFileSync } from "node:child_process";
import { pathToFileURL } from "node:url";

const OPENING = "<<<<<<< ";
const CLOSING = ">>>>>>> ";
const SEPARATOR = "=======";
const HUNK = /^@@ -\d+(?:,\d+)? \+(\d+)/;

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
      if (raw.startsWith("+++ ")) file = raw.slice(4);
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
    const opensOrCloses = text.startsWith(OPENING) || text.startsWith(CLOSING);
    if (!opensOrCloses && text !== SEPARATOR) continue;

    const entry = byFile.get(file) ?? { paired: false, lines: [] };
    entry.paired ||= opensOrCloses;
    entry.lines.push({ file, line, text });
    byFile.set(file, entry);
  }

  return [...byFile.values()].filter((e) => e.paired).flatMap((e) => e.lines);
}

function stagedDiff() {
  // Fixed flags, whatever the user's git config says: no colour codes, no
  // external diff tool or textconv rewriting the lines, no a/ b/ prefixes.
  return execFileSync(
    "git",
    [
      "diff",
      "--cached",
      "--no-color",
      "--no-ext-diff",
      "--no-textconv",
      "--no-prefix",
      "--unified=0",
    ],
    { encoding: "utf8", maxBuffer: 1024 * 1024 * 1024, stdio: ["ignore", "pipe", "pipe"] },
  );
}

function main() {
  if (process.argv.length > 2) {
    console.error(`check-conflict-markers: unknown argument: ${process.argv[2]}`);
    return 2;
  }
  let findings;
  try {
    findings = findConflictMarkers(stagedDiff());
  } catch (error) {
    const detail = error.stderr?.toString().trim() || error.message;
    console.error(`check-conflict-markers: ${detail}`);
    return 2;
  }
  if (findings.length === 0) {
    console.log("check-conflict-markers: index: clean.");
    return 0;
  }
  console.log("check-conflict-markers: index: FAILED\n");
  for (const { file, line, text } of findings) {
    console.log(`  ${file}:${line}  ${text.slice(0, 60)}`);
  }
  console.log(
    `\n${findings.length} merge conflict marker line(s) staged. Finish the ` +
      "merge in each file, delete the marker lines, and `git add` it again.",
  );
  return 1;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  process.exitCode = main();
}
