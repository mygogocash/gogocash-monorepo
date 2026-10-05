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
 * migration workspaces (their sql`` templates). Comments are skipped by a small
 * lexer that knows SQL strings, identifiers, nested block comments and dollar
 * quotes, and JS strings, regex literals and templates (whose text is lexed
 * as SQL), so a comment marker inside a literal hides nothing. A finding
 * is a cast to numeric or decimal whose operand is float-typed on its face:
 *   x::float8::numeric, x::double precision::numeric, (x::float8)::numeric,
 *   (x::float8 + 1)::numeric, CAST(x AS float8)::numeric,
 *   CAST(x::float8 AS numeric), x::float(53)::numeric, x::float8[]::numeric[],
 *   numeric(x::float8), and the same for float4, float and real.
 *
 * LIMITS. The check is syntactic. It cannot see an implicit assignment cast (a
 * float8 parameter inserted into a numeric column goes through float8_numeric
 * too), a function that returns float8 (round(x::float8)::numeric), a CASE
 * expression whose branches are float8, or a typed literal (float8 '1.1').
 * Loaders must send money as shortest-decimal text, never as float8 parameters.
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
  "apps/migration-compare/",
  "apps/migration-loader/",
  "scripts/migration/",
];

const FLOAT_TYPE =
  /^(?:pg_catalog\.)?(?:float[48]?|double\s+precision|real)\b/i;
const NUMERIC_TYPE = /^(?:pg_catalog\.)?(?:numeric|decimal)\b/i;
const NUMERIC_CAST = /::\s*(?:pg_catalog\.)?(?:numeric|decimal)\b/gi;
const CAST_CALL = /\bcast\s*\(/gi;
// numeric(x) is a function-style cast; numeric(20, 6) after :: or AS, or in a
// column definition, is a type modifier whose arguments are never float.
const NUMERIC_CALL = /\b(?:pg_catalog\.)?(?:numeric|decimal)\s*\(/gi;
// The last `::type` of an operand, with an optional typmod.
const TRAILING_CAST =
  /::\s*((?:pg_catalog\.)?(?:double\s+precision|[a-z_][a-z0-9_]*))\s*(?:\([^()]*\))?\s*(?:\[\s*\d*\s*\]\s*)*$/i;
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

const IDENT_CHAR = /[A-Za-z0-9_$\u0080-\uffff]/;
const DOLLAR_TAG = /\$(?:[A-Za-z_\u0080-\uffff][A-Za-z0-9_\u0080-\uffff]*)?\$/y;
// A `/` after one of these, or after a keyword below, starts a regex literal.
const REGEX_PRECEDER = "(,=:[!&|?{};+-*%<>~^";
const REGEX_KEYWORDS = new Set([
  "await",
  "case",
  "delete",
  "do",
  "else",
  "in",
  "instanceof",
  "new",
  "of",
  "return",
  "throw",
  "typeof",
  "void",
  "yield",
]);
// Joins the text segments of a template so no SQL token spans a `${}`.
const SEGMENT_BREAK = "\0";

const isIdentChar = (ch) => ch !== undefined && IDENT_CHAR.test(ch);

/** End of a SQL '...' or "..." token; E'...' also takes backslash escapes. */
function sqlQuotedEnd(sql, start, backslash) {
  const quote = sql[start];
  let i = start + 1;
  while (i < sql.length) {
    if (backslash && sql[i] === "\\") i += 2;
    else if (sql[i] !== quote) i += 1;
    else if (sql[i + 1] === quote) i += 2;
    else return i + 1;
  }
  return sql.length;
}

/**
 * Calls blank(i) for every offset inside a SQL comment. '...', E'...' and
 * "identifiers" are opaque, so a comment marker inside one is not a comment.
 * Block comments nest, as in PG. A dollar-quoted body is lexed as SQL of its
 * own, bounded by its closing tag, because function bodies hold casts too.
 */
function sqlComments(sql, blank) {
  const range = (from, to) => {
    for (let i = from; i < to; i += 1) blank(i);
  };
  let i = 0;
  while (i < sql.length) {
    const ch = sql[i];
    const next = sql[i + 1];
    if (ch === "-" && next === "-") {
      const end = sql.indexOf("\n", i);
      const stop = end === -1 ? sql.length : end;
      range(i, stop);
      i = stop;
    } else if (ch === "/" && next === "*") {
      let depth = 0;
      let j = i;
      while (j < sql.length) {
        if (sql[j] === "/" && sql[j + 1] === "*") {
          depth += 1;
          j += 2;
        } else if (sql[j] === "*" && sql[j + 1] === "/") {
          j += 2;
          if ((depth -= 1) === 0) break;
        } else {
          j += 1;
        }
      }
      range(i, j);
      i = j;
    } else if (ch === "'" || ch === '"') {
      const escape =
        ch === "'" && /[eE]/.test(sql[i - 1] ?? "") && !isIdentChar(sql[i - 2]);
      i = sqlQuotedEnd(sql, i, escape);
    } else if (ch === "$" && !isIdentChar(sql[i - 1])) {
      DOLLAR_TAG.lastIndex = i;
      const tag = DOLLAR_TAG.exec(sql);
      if (tag === null) {
        i += 1;
        continue;
      }
      const start = i + tag[0].length;
      const close = sql.indexOf(tag[0], start);
      const end = close === -1 ? sql.length : close;
      sqlComments(sql.slice(start, end), (k) => blank(start + k));
      i = close === -1 ? sql.length : close + tag[0].length;
    } else {
      i += 1;
    }
  }
}

function jsStringEnd(text, start) {
  const quote = text[start];
  let i = start + 1;
  while (i < text.length && text[i] !== quote && text[i] !== "\n") {
    i += text[i] === "\\" ? 2 : 1;
  }
  return text[i] === quote ? i + 1 : i;
}

function regexAllowed(text, slash) {
  let j = slash - 1;
  while (j >= 0 && /\s/.test(text[j])) j -= 1;
  if (j < 0 || REGEX_PRECEDER.includes(text[j])) return true;
  const word = /[A-Za-z_$][\w$]*$/.exec(text.slice(Math.max(0, j - 15), j + 1));
  return word !== null && REGEX_KEYWORDS.has(word[0]);
}

function regexEnd(text, start) {
  let inClass = false;
  for (let i = start + 1; i < text.length; i += 1) {
    const ch = text[i];
    if (ch === "\\") i += 1;
    else if (ch === "\n") return i;
    else if (inClass) inClass = ch !== "]";
    else if (ch === "[") inClass = true;
    else if (ch === "/") return i + 1;
  }
  return text.length;
}

/**
 * Calls blank(i) for every offset inside a JS/TS comment, or inside a SQL
 * comment in a template literal's text. Strings and regex literals are
 * opaque. Template text is SQL; the code in its `${}` is JS again.
 */
function codeComments(text, blank) {
  const code = (start, substitution) => {
    let depth = 0;
    let i = start;
    while (i < text.length) {
      const ch = text[i];
      const next = text[i + 1];
      if (ch === "/" && (next === "/" || next === "*")) {
        const close = next === "/" ? "\n" : "*/";
        const end = text.indexOf(close, i + 2);
        const stop = end === -1 ? text.length : end + (next === "*" ? 2 : 0);
        for (let k = i; k < stop; k += 1) blank(k);
        i = stop;
      } else if (ch === "'" || ch === '"') {
        i = jsStringEnd(text, i);
      } else if (ch === "`") {
        i = template(i + 1);
      } else if (ch === "/" && regexAllowed(text, i)) {
        i = regexEnd(text, i);
      } else if (ch === "}" && substitution && depth === 0) {
        return i + 1;
      } else {
        if (ch === "{") depth += 1;
        else if (ch === "}") depth -= 1;
        i += 1;
      }
    }
    return i;
  };
  const template = (start) => {
    let stream = "";
    const offsets = [];
    const take = (from, to) => {
      stream += text.slice(from, to) + SEGMENT_BREAK;
      for (let k = from; k < to; k += 1) offsets.push(k);
      offsets.push(-1);
    };
    let segment = start;
    let i = start;
    while (i < text.length && text[i] !== "`") {
      if (text[i] === "\\") {
        i += 2;
      } else if (text[i] === "$" && text[i + 1] === "{") {
        take(segment, i);
        i = code(i + 2, true);
        segment = i;
      } else {
        i += 1;
      }
    }
    const end = Math.min(i, text.length);
    take(segment, end);
    sqlComments(stream, (k) => {
      if (offsets[k] !== -1) blank(offsets[k]);
    });
    return end + 1;
  };
  code(0, false);
}

/**
 * Blank out comments, keeping every offset and line number. A comment marker
 * inside a string, identifier or regex literal is not a comment.
 */
function stripComments(text, language) {
  const out = text.split("");
  const blank = (index) => {
    if (out[index] !== "\n") out[index] = " ";
  };
  if (language === "code") codeComments(text, blank);
  else sqlComments(text, blank);
  return out.join("");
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
    // `x::float(53)`: the parentheses are a type modifier, so the operand is
    // the whole cast, not a call to `float`.
    if (word !== null && /::\s*$/.test(head.slice(0, word.index))) return head;
    return head.slice(word === null ? open : word.index);
  }
  return head;
}

function lineAt(text, index) {
  let line = 1;
  for (let i = 0; i < index; i += 1) if (text[i] === "\n") line += 1;
  return line;
}

/**
 * Findings as { line, excerpt }, in source order. The path picks the lexer:
 * JS/TS for a code file, SQL otherwise (and when no path is given).
 */
export function findLossyCasts(source, path) {
  const language = path !== undefined && CODE_FILE.test(path) ? "code" : "sql";
  const text = stripComments(source, language);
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
  for (const match of text.matchAll(NUMERIC_CALL)) {
    const open = match.index + match[0].length - 1;
    const close = matchingClose(text, open);
    if (close === -1) continue;
    if (expressionIsFloat(text.slice(open + 1, close))) hits.add(match.index);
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
      findLossyCasts(readFileSync(path, "utf8"), path).map((finding) => ({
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
