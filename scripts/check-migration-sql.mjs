#!/usr/bin/env node
/**
 * check-migration-sql — refuse float8::numeric in migration SQL (#3047).
 *
 * WHY. PG's float8 -> numeric cast (float8_numeric) keeps 15 significant
 * digits, so 0.30000000000000004 becomes 0.3 and the stored double changes.
 * Plan I3 stores every money double as its shortest round-trip decimal and
 * bans the cast. The allowed path goes through float8 text output, which is
 * shortest round-trip: ((x::float8 + $1::float8)::text)::numeric.
 *
 * WHAT IT SCANS. Tracked *.sql files anywhere, plus JS/TS sources under the
 * migration workspaces (their sql`` templates). Comments are skipped. A finding
 * is a cast to numeric or decimal whose operand is float-typed on its face:
 *   x::float8::numeric, x::double precision::numeric, (x::float8)::numeric,
 *   (x::float8 + 1)::numeric, CAST(x AS float8)::numeric,
 *   CAST(x::float8 AS numeric), and the same for float4, float and real.
 *
 * LIMITS. The check is syntactic. It cannot see an implicit assignment cast (a
 * float8 parameter inserted into a numeric column goes through float8_numeric
 * too) or a function that returns float8 (round(x::float8)::numeric). Loaders
 * must send money as shortest-decimal text, never as float8 parameters.
 *
 * Exit 0 clean, 1 findings, 2 git error.
 */
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

const SQL_FILE = /\.sql$/i;
const CODE_FILE = /\.[cm]?[jt]s$/;
const MIGRATION_CODE_DIRS = [
  "packages/db/",
  "packages/data-model/",
  "apps/sync-bridge/",
  "scripts/migration/",
];

const FLOAT_TYPE =
  /^(?:pg_catalog\.)?(?:float[48]?|double\s+precision|real)\b/i;
const NUMERIC_TYPE = /^(?:pg_catalog\.)?(?:numeric|decimal)\b/i;
const NUMERIC_CAST = /::\s*(?:pg_catalog\.)?(?:numeric|decimal)\b/gi;
const CAST_CALL = /\bcast\s*\(/gi;
// The last `::type` of an operand, with an optional typmod.
const TRAILING_CAST =
  /::\s*((?:pg_catalog\.)?(?:double\s+precision|[a-z_][a-z0-9_]*))\s*(?:\([^()]*\))?\s*$/i;
const TRAILING_WORD = /[a-z0-9_$.]$/i;
const OPEN = "([{";
const CLOSE = ")]}";
const OPERATORS = "+-*/%^";

export function isMigrationSqlTarget(path) {
  if (SQL_FILE.test(path)) return true;
  return (
    CODE_FILE.test(path) &&
    MIGRATION_CODE_DIRS.some((dir) => path.startsWith(dir))
  );
}

/** Blank out comments, keeping every offset and line number. */
function stripComments(text) {
  const blank = (match) => match.replace(/[^\n]/g, " ");
  return text
    .replace(/\/\*[\s\S]*?\*\//g, blank)
    .replace(/--[^\n]*/g, blank)
    .replace(
      /(^|[^:])\/\/[^\n]*/g,
      (match, lead) => lead + blank(match.slice(lead.length)),
    );
}

function matchingOpen(text, close) {
  let depth = 0;
  for (let i = close; i >= 0; i -= 1) {
    if (CLOSE.includes(text[i])) depth += 1;
    else if (OPEN.includes(text[i]) && (depth -= 1) === 0) return i;
  }
  return -1;
}

function matchingClose(text, open) {
  let depth = 0;
  for (let i = open; i < text.length; i += 1) {
    if (OPEN.includes(text[i])) depth += 1;
    else if (CLOSE.includes(text[i]) && (depth -= 1) === 0) return i;
  }
  return -1;
}

/** Split at top-level binary operators; `::` binds tighter than all of them. */
function operands(expr) {
  const parts = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < expr.length; i += 1) {
    const ch = expr[i];
    if (OPEN.includes(ch)) depth += 1;
    else if (CLOSE.includes(ch)) depth -= 1;
    else if (depth === 0 && OPERATORS.includes(ch)) {
      parts.push(expr.slice(start, i));
      start = i + 1;
    }
  }
  parts.push(expr.slice(start));
  return parts.map((part) => part.trim()).filter(Boolean);
}

function depthOf(text) {
  let depth = 0;
  for (const ch of text) {
    if (OPEN.includes(ch)) depth += 1;
    else if (CLOSE.includes(ch)) depth -= 1;
  }
  return depth;
}

/** The inside of CAST( ... ), split at its top-level AS. */
function splitCast(inner) {
  let split = null;
  for (const match of inner.matchAll(/\bas\b/gi)) {
    if (depthOf(inner.slice(0, match.index)) === 0) split = match;
  }
  if (split === null) return null;
  return {
    expr: inner.slice(0, split.index),
    target: inner.slice(split.index + split[0].length).trim(),
  };
}

function operandIsFloat(operand) {
  const text = operand.trim();
  const cast = TRAILING_CAST.exec(text);
  if (cast !== null) return FLOAT_TYPE.test(cast[1]);
  if (!text.endsWith(")")) return false;
  const open = matchingOpen(text, text.length - 1);
  if (open === -1) return false;
  const before = text.slice(0, open);
  const inner = text.slice(open + 1, -1);
  if (/\bcast\s*$/i.test(before)) {
    const cast = splitCast(inner);
    return cast !== null && FLOAT_TYPE.test(cast.target);
  }
  // A function call returns a type this scan cannot know.
  if (TRAILING_WORD.test(before)) return false;
  return expressionIsFloat(inner);
}

function expressionIsFloat(expr) {
  return operands(expr).some(operandIsFloat);
}

/** The operand a `::numeric` at `end` applies to, read backwards. */
function operandBefore(text, end) {
  const head = text.slice(0, end).trimEnd();
  if (head.endsWith(")")) {
    const open = matchingOpen(head, head.length - 1);
    if (open === -1) return head;
    // Keep a CAST keyword or an adjacent function name with its parentheses;
    // a keyword such as SELECT or SET before a space is not part of it.
    const word = /(?:\bcast\s*|[a-z0-9_$.]+)$/i.exec(head.slice(0, open));
    return head.slice(word === null ? open : word.index);
  }
  return head;
}

function lineAt(text, index) {
  let line = 1;
  for (let i = 0; i < index; i += 1) if (text[i] === "\n") line += 1;
  return line;
}

/** Findings as { line, excerpt }, in source order. */
export function findLossyCasts(source) {
  const text = stripComments(source);
  const hits = new Set();
  for (const match of text.matchAll(NUMERIC_CAST)) {
    if (operandIsFloat(operandBefore(text, match.index))) hits.add(match.index);
  }
  for (const match of text.matchAll(CAST_CALL)) {
    const open = match.index + match[0].length - 1;
    const close = matchingClose(text, open);
    if (close === -1) continue;
    const cast = splitCast(text.slice(open + 1, close));
    if (
      cast !== null &&
      NUMERIC_TYPE.test(cast.target) &&
      expressionIsFloat(cast.expr)
    ) {
      hits.add(match.index);
    }
  }
  const sourceLines = source.split("\n");
  return [...hits]
    .sort((a, b) => a - b)
    .map((index) => lineAt(text, index))
    .filter((line, i, all) => all.indexOf(line) === i)
    .map((line) => ({
      line,
      excerpt: sourceLines[line - 1].trim().slice(0, 160),
    }));
}

function main() {
  try {
    const files = execFileSync("git", ["ls-files", "-z"], {
      stdio: ["ignore", "pipe", "pipe"],
    })
      .toString()
      .split("\0")
      .filter((path) => path && isMigrationSqlTarget(path));
    const findings = files.flatMap((path) =>
      findLossyCasts(readFileSync(path, "utf8")).map((finding) => ({
        path,
        ...finding,
      })),
    );
    for (const { path, line, excerpt } of findings) {
      console.log(`${path}:${line}  float8::numeric is lossy  ${excerpt}`);
    }
    const noun = findings.length === 1 ? "finding" : "findings";
    console.log(
      `check-migration-sql: scanned ${files.length} files, ${findings.length} ${noun}`,
    );
    return findings.length > 0 ? 1 : 0;
  } catch (error) {
    const detail = error.stderr?.toString().trim() || error.message;
    console.error(`check-migration-sql: ${detail}`);
    return 2;
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  process.exitCode = main();
}
