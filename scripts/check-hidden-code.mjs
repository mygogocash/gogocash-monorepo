#!/usr/bin/env node
/**
 * check-hidden-code — refuse tracked files that hide executable code.
 *
 * WHY. In September 2026 `apps/admin/postcss.config.js` shipped twice with
 * ~8.4KB of obfuscated JavaScript appended to the end of its closing `};`
 * line, behind forty spaces. The file read as a four-line Tailwind config in
 * every diff, every review, and every editor that does not scroll right.
 * Node executes a PostCSS config on every admin build, so the payload ran on
 * developer machines, in Depot CI, and inside the Docker image.
 *
 * WHAT IT GUARDS. Two shapes, both kept narrow so the gate sits at zero
 * findings on a clean tree and a hit always means "look at this now":
 *
 *   1. CONCEALMENT — code to the right of a long run of spaces. Indentation is
 *      leading whitespace, so a gap that opens *after* visible characters and
 *      is followed by a substantial payload is not formatting.
 *   2. OVERSIZED CONFIG — any long line in a file node executes as
 *      configuration. Real configs are small; minified vendor bundles do not
 *      live at `*.config.js`.
 *
 * Ordinary source and data may hold long lines (legal copy, postal tables,
 * SVG paths), so rule 2 is scoped to configs and rule 1 requires the gap.
 *
 * SCOPE. Only files in git's index, because only tracked files can ship.
 */
import { execFileSync } from "node:child_process";
import { readFileSync, statSync } from "node:fs";

/** Longest line tolerated in a file node executes as configuration. */
const MAX_CONFIG_LINE = 500;
/** A gap this wide, opened mid-line, is concealment rather than alignment. */
const CONCEALING_GAP = 20;
/** Payload this long after such a gap is code, not a trailing comment. */
const MIN_CONCEALED_TAIL = 200;
/** Files larger than this are data dumps, not hand-written code. */
const MAX_BYTES_SCANNED = 8 * 1024 * 1024;

const CONFIG_FILE = /(^|\/)[^/]*\.config\.(js|cjs|mjs|ts|mts|cts)$/;
/**
 * Only files something executes or loads. Markdown is excluded on purpose:
 * padded table cells are a run of spaces followed by content, and prose
 * cannot run. Narrowing here is what keeps the gate at zero false positives.
 */
const SCANNED =
  /\.(js|cjs|mjs|jsx|ts|cts|mts|tsx|json|css|scss|html|ya?ml|sh|bash)$/;
const CONCEALED = new RegExp(`\\S {${CONCEALING_GAP},}(\\S.*)$`);

function trackedFiles() {
  const out = execFileSync("git", ["ls-files", "-z"], {
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
  return out.split("\0").filter(Boolean);
}

function readText(file) {
  try {
    if (statSync(file).size > MAX_BYTES_SCANNED) return null;
    const text = readFileSync(file, "utf8");
    return text.includes("\0") ? null : text;
  } catch {
    return null; // deleted from the worktree, or unreadable: nothing to ship.
  }
}

const findings = [];

for (const file of trackedFiles()) {
  if (!SCANNED.test(file)) continue;
  const text = readText(file);
  if (text === null) continue;

  const isConfig = CONFIG_FILE.test(file);
  const lines = text.split("\n");

  for (const [index, line] of lines.entries()) {
    const at = `${file}:${index + 1}`;

    const concealed = CONCEALED.exec(line);
    if (concealed && concealed[1].length >= MIN_CONCEALED_TAIL) {
      findings.push(
        `${at}  CONCEALED  ${concealed[1].length} characters hidden after ` +
          `a run of spaces: ${JSON.stringify(concealed[1].slice(0, 60))}…`,
      );
      continue;
    }

    if (isConfig && line.length > MAX_CONFIG_LINE) {
      findings.push(
        `${at}  OVERSIZED CONFIG  line is ${line.length} characters ` +
          `(limit ${MAX_CONFIG_LINE}); node executes this file at build time`,
      );
    }
  }
}

if (findings.length > 0) {
  console.log("check-hidden-code: FAILED\n");
  for (const finding of findings) console.log(`  ${finding}`);
  console.log(
    `\n${findings.length} finding(s). Executable code was found hidden in a ` +
      "tracked file.\nTreat this as a possible compromise, not a lint nit: " +
      "read the payload before deleting it,\nand check whether the machine " +
      "that produced the commit is writing it.",
  );
  process.exit(1);
}

console.log("check-hidden-code: clean.");
