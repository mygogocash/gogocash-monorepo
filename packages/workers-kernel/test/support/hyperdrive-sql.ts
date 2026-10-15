// Hyperdrive-safe SQL lint (program §4, A1.9). Test-only: nothing here ships in a
// Worker bundle. The kernel README, "Hyperdrive-safe SQL", covers the rules and how
// the scope is walked.

import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, statSync } from "node:fs";
import { join, posix } from "node:path";
import { fileURLToPath } from "node:url";

import { parseAst } from "vite";

/** A construct that a Hyperdrive-pooled Worker may not send. */
export type HyperdriveSqlRule =
  | "session-set"
  | "reset"
  | "set-config"
  | "advisory-lock"
  | "listen"
  | "unlisten"
  | "notify"
  | "pg-notify"
  | "prepare"
  | "execute"
  | "deallocate"
  | "discard";

/** One line per rule, quoted in the failure message. */
export const HYPERDRIVE_SQL_RULES: Record<HyperdriveSqlRule, string> = {
  "session-set": "SET changes the pooled session, which the next request may reuse; use SET LOCAL inside BEGIN...COMMIT",
  reset: "RESET changes the pooled session; use SET LOCAL inside a transaction",
  "set-config": "set_config(..., false) changes the pooled session; pass true as the third argument",
  "advisory-lock": "advisory locks are session state that a pooled connection can leak; use a row lock or a conditional UPDATE",
  listen: "LISTEN keeps notification state on a pooled session; use Queues",
  unlisten: "UNLISTEN touches a pooled session's notification state; use Queues",
  notify: "NOTIFY is bound to a pooled session; use Queues",
  "pg-notify": "pg_notify is bound to a pooled session; use Queues",
  prepare: "PREPARE names a statement on a pooled session; use driver parameters",
  execute: "EXECUTE runs a named statement on a pooled session, or SQL this lint cannot read; use driver parameters",
  deallocate: "DEALLOCATE drops a statement on a pooled session",
  discard: "DISCARD resets a pooled session's state",
};

type Token =
  | { kind: "word"; value: string; start: number; depth: number }
  | { kind: "quoted"; value: string; start: number }
  | { kind: "string"; start: number }
  | { kind: "param"; start: number }
  | { kind: "number"; start: number }
  | { kind: "punct"; value: string; start: number }
  | { kind: "dollar"; closing: boolean; start: number };

type WordToken = Extract<Token, { kind: "word" }>;

const WORD = /[A-Za-z_][A-Za-z0-9_$]*/y;
const NUMBER = /[0-9]+(?:\.[0-9]+)?/y;
const PARAM = /\$[0-9]+/y;
const DOLLAR = /\$([A-Za-z_][A-Za-z0-9_]*)?\$/y;

function matchAt(pattern: RegExp, sql: string, at: number): RegExpExecArray | null {
  pattern.lastIndex = at;
  return pattern.exec(sql);
}

// The index after a /* */ comment that opens at `at`. Block comments nest.
function endOfBlockComment(sql: string, at: number): number {
  let depth = 0;
  let i = at;
  while (i < sql.length) {
    if (sql[i] === "/" && sql[i + 1] === "*") {
      depth++;
      i += 2;
    } else if (sql[i] === "*" && sql[i + 1] === "/") {
      depth--;
      i += 2;
      if (depth === 0) return i;
    } else {
      i++;
    }
  }
  return sql.length;
}

// The index after a quoted token that opens at `at`. A doubled quote is an escape.
function endOfQuoted(sql: string, at: number, quote: string): number {
  let i = at + 1;
  while (i < sql.length) {
    if (sql[i] === quote) {
      if (sql[i + 1] === quote) {
        i += 2;
        continue;
      }
      return i + 1;
    }
    i++;
  }
  return sql.length;
}

// Splits SQL into tokens. Comments and whitespace are dropped. String contents
// are never scanned. Dollar quotes are scanned: a boundary whose tag matches the
// innermost open tag closes it, and any other boundary opens a new level.
function tokenize(sql: string): Token[] {
  const tokens: Token[] = [];
  const openTags: string[] = [];
  let i = 0;
  while (i < sql.length) {
    const c = sql[i] as string;
    if (/\s/.test(c)) {
      i++;
      continue;
    }
    if (c === "-" && sql[i + 1] === "-") {
      const newline = sql.indexOf("\n", i);
      i = newline === -1 ? sql.length : newline + 1;
      continue;
    }
    if (c === "/" && sql[i + 1] === "*") {
      i = endOfBlockComment(sql, i);
      continue;
    }
    if (c === "'") {
      tokens.push({ kind: "string", start: i });
      i = endOfQuoted(sql, i, "'");
      continue;
    }
    if (c === '"') {
      const end = endOfQuoted(sql, i, '"');
      // The identifier as written, with doubled quotes undone; case is kept, as PostgreSQL keeps it.
      tokens.push({ kind: "quoted", value: sql.slice(i + 1, end - 1).replaceAll('""', '"'), start: i });
      i = end;
      continue;
    }
    if (c === "$") {
      const param = matchAt(PARAM, sql, i);
      if (param) {
        tokens.push({ kind: "param", start: i });
        i += param[0].length;
        continue;
      }
      const dollar = matchAt(DOLLAR, sql, i);
      if (dollar) {
        const tag = dollar[1] ?? "";
        const closing = openTags.length > 0 && openTags[openTags.length - 1] === tag;
        if (closing) openTags.pop();
        else openTags.push(tag);
        tokens.push({ kind: "dollar", closing, start: i });
        i += dollar[0].length;
        continue;
      }
    }
    const word = matchAt(WORD, sql, i);
    if (word) {
      tokens.push({ kind: "word", value: word[0].toLowerCase(), start: i, depth: openTags.length });
      i += word[0].length;
      continue;
    }
    const number = matchAt(NUMBER, sql, i);
    if (number) {
      tokens.push({ kind: "number", start: i });
      i += number[0].length;
      continue;
    }
    tokens.push({ kind: "punct", value: c, start: i });
    i++;
  }
  return tokens;
}

const isPunct = (token: Token | undefined, value?: string): boolean =>
  token?.kind === "punct" && (value === undefined || token.value === value);
const isWord = (token: Token | undefined, value?: string): boolean =>
  token?.kind === "word" && (value === undefined || token.value === value);
const isName = (token: Token | undefined): boolean => token?.kind === "word" || token?.kind === "quoted";
// A word or a quoted identifier spelling exactly `value` (words are already lower-cased).
const isNamed = (token: Token | undefined, value: string): boolean =>
  (token?.kind === "word" || token?.kind === "quoted") && token.value === value;

// Words after which a new statement begins, as in a PL/pgSQL block.
const STATEMENT_WORDS = new Set(["begin", "then", "else", "loop"]);

// A word starts a statement at the start of the text, after ';', after an
// opening dollar quote, or after begin, then, else or loop. A closing dollar
// quote continues the outer statement, so a clause after a function body is not a start.
function startsStatement(tokens: Token[], i: number): boolean {
  const prev = tokens[i - 1];
  if (prev === undefined) return true;
  if (isPunct(prev, ";")) return true;
  if (prev.kind === "dollar") return !prev.closing;
  return prev.kind === "word" && STATEMENT_WORDS.has(prev.value);
}

// The index of the first token of the statement that holds token i. Index 0
// always starts one, so the walk stops.
function statementStart(tokens: Token[], i: number): number {
  let j = i;
  while (!startsStatement(tokens, j)) j--;
  return j;
}

// The index after the name that starts at i: a word or quoted identifier, with
// .word or ."quoted" parts.
function nameEnd(tokens: Token[], i: number): number {
  let j = i + 1;
  while (isPunct(tokens[j], ".") && isName(tokens[j + 1])) j += 2;
  return j;
}

// The end of a statement: the end of the text, ';', or a closing dollar quote.
function endsStatement(tokens: Token[], j: number): boolean {
  const token = tokens[j];
  return token === undefined || isPunct(token, ";") || (token.kind === "dollar" && token.closing);
}

// The index after the parenthesised group that opens at `open`.
function afterGroup(tokens: Token[], open: number): number {
  let depth = 0;
  for (let j = open; j < tokens.length; j++) {
    if (isPunct(tokens[j], "(")) {
      depth++;
    } else if (isPunct(tokens[j], ")")) {
      depth--;
      if (depth === 0) return j + 1;
    }
  }
  return tokens.length;
}

// Whether the set_config call whose "(" is at `open` passes the word true as its
// third top-level argument. A missing argument, a parameter or any other
// expression fails.
function passesTrueThird(tokens: Token[], open: number): boolean {
  const args: Token[][] = [[]];
  let depth = 0;
  for (let j = open + 1; j < tokens.length; j++) {
    const token = tokens[j];
    if (token === undefined) break;
    if (depth === 0 && isPunct(token, ")")) {
      const third = args[2];
      return third?.length === 1 && isWord(third[0], "true");
    }
    if (depth === 0 && isPunct(token, ",")) {
      args.push([]);
      continue;
    }
    if (isPunct(token, "(")) depth++;
    else if (isPunct(token, ")")) depth--;
    args[args.length - 1]?.push(token);
  }
  return false;
}

// The rules whose trigger is the statement keyword at i. A statement keyword
// only counts at the start of a statement (startsStatement).
function statementRule(tokens: Token[], i: number): HyperdriveSqlRule | undefined {
  const word = (tokens[i] as WordToken).value;
  const next = tokens[i + 1];
  const nameAt = (j: number) => isName(tokens[j]) && endsStatement(tokens, nameEnd(tokens, j));
  switch (word) {
    case "set": {
      // SET LOCAL, SET TRANSACTION and SET CONSTRAINTS are keywords only when no ".part" follows:
      // SET local.user_id = 1 sets a custom GUC for the session.
      const keyword = isWord(next, "local") || isWord(next, "transaction") || isWord(next, "constraints");
      if (keyword && !isPunct(tokens[i + 2], ".")) return undefined;
      if (isWord(next, "session") || isWord(next, "role")) return "session-set";
      if (isWord(next, "time") && isWord(tokens[i + 2], "zone")) return "session-set";
      // SET SCHEMA is SET search_path, SET NAMES is SET client_encoding, and SET XML OPTION sets xmloption.
      if ((isWord(next, "schema") || isWord(next, "names")) && (tokens[i + 2]?.kind === "string" || nameAt(i + 2))) {
        return "session-set";
      }
      if (isWord(next, "xml") && isWord(tokens[i + 2], "option")) return "session-set";
      if (isName(next)) {
        const end = nameEnd(tokens, i + 1);
        const after = tokens[end];
        if (isPunct(after, "=") || isWord(after, "to")) return "session-set";
        // SET name FROM CURRENT copies a transaction-local value to session scope, where it outlives COMMIT.
        // The statement must end after CURRENT, so prose such as "Set location from current position" passes.
        if (isWord(after, "from") && isWord(tokens[end + 1], "current") && endsStatement(tokens, end + 2)) {
          return "session-set";
        }
      }
      return undefined;
    }
    case "reset": {
      // RESET TIME ZONE changes the session's TimeZone.
      if (isWord(next, "time") && isWord(tokens[i + 2], "zone") && endsStatement(tokens, i + 3)) return "reset";
      return isWord(next, "all") || isWord(next, "role") || isWord(next, "session") || nameAt(i + 1)
        ? "reset"
        : undefined;
    }
    case "update": {
      // pg_settings' update rule calls set_config(name, setting, false), a session SET.
      let j = i + 1;
      if (isWord(tokens[j], "only")) j++;
      if (!isName(tokens[j])) return undefined;
      const end = nameEnd(tokens, j);
      const parts = end - j;
      const target = isNamed(tokens[end - 1], "pg_settings") && (parts === 1 || (parts === 3 && isNamed(tokens[j], "pg_catalog")));
      if (!target) return undefined;
      let k = end;
      if (isWord(tokens[k], "as")) k += 2;
      else if (isName(tokens[k]) && !isWord(tokens[k], "set")) k += 1;
      return isWord(tokens[k], "set") ? "session-set" : undefined;
    }
    case "listen":
      return nameAt(i + 1) ? "listen" : undefined;
    case "unlisten":
      return (isPunct(next, "*") && endsStatement(tokens, i + 2)) || nameAt(i + 1) ? "unlisten" : undefined;
    case "notify": {
      if (!isName(next)) return undefined;
      const after = nameEnd(tokens, i + 1);
      return endsStatement(tokens, after) || isPunct(tokens[after], ",") ? "notify" : undefined;
    }
    case "prepare": {
      if (isWord(next, "transaction")) return "prepare";
      if (!isName(next)) return undefined;
      let after = nameEnd(tokens, i + 1);
      if (isPunct(tokens[after], "(")) after = afterGroup(tokens, after);
      return isWord(tokens[after], "as") ? "prepare" : undefined;
    }
    case "execute": {
      // Dynamic SQL (a string or a dollar-quoted body) is refused too: the lint cannot read it.
      if (next?.kind === "string" || (next?.kind === "dollar" && !next.closing)) return "execute";
      if (!isName(next)) return undefined;
      const after = nameEnd(tokens, i + 1);
      return endsStatement(tokens, after) || isPunct(tokens[after], "(") ? "execute" : undefined;
    }
    case "deallocate":
      return nameAt(i + 1) || (isWord(next, "prepare") && nameAt(i + 2)) ? "deallocate" : undefined;
    case "discard": {
      const target = ["all", "plans", "sequences", "temp", "temporary"].some((name) => isWord(next, name));
      return target && endsStatement(tokens, i + 2) ? "discard" : undefined;
    }
    default:
      return undefined;
  }
}

/** The rules a statement breaks, in order of occurrence. */
export function hyperdriveSqlProblems(sql: string): HyperdriveSqlRule[] {
  const tokens = tokenize(sql);
  const found: HyperdriveSqlRule[] = [];
  tokens.forEach((token, i) => {
    if (token.kind !== "word") return;
    // Anywhere in a statement: a call to set_config, pg_notify or an advisory lock.
    if (isPunct(tokens[i + 1], "(")) {
      if (token.value === "set_config" && !passesTrueThird(tokens, i + 1)) found.push("set-config");
      if (token.value === "pg_notify") found.push("pg-notify");
      if (/^pg_(?:try_)?advisory_/.test(token.value)) found.push("advisory-lock");
    }
    // Inside a dollar-quoted body, EXECUTE is plpgsql dynamic SQL wherever it stands:
    // EXECUTE q INTO r, EXECUTE q USING ..., RETURN QUERY EXECUTE, FOR r IN EXECUTE.
    // A GRANT or REVOKE statement names EXECUTE as a privilege, which is not a call.
    if (token.value === "execute" && token.depth > 0) {
      const head = tokens[statementStart(tokens, i)];
      if (!isWord(head, "grant") && !isWord(head, "revoke")) found.push("execute");
      return;
    }
    if (startsStatement(tokens, i)) {
      const rule = statementRule(tokens, i);
      if (rule !== undefined) found.push(rule);
    }
  });
  return found;
}

type AstNode = {
  type: string;
  start: number;
  value?: unknown;
  quasis?: { value: { raw: string; cooked?: string | null } }[];
};

// Visits every node object (one with a string type) in the parsed tree.
function walk(node: unknown, visit: (node: AstNode) => void): void {
  if (Array.isArray(node)) {
    for (const child of node) walk(child, visit);
    return;
  }
  if (typeof node !== "object" || node === null) return;
  if (typeof (node as { type?: unknown }).type === "string") visit(node as AstNode);
  for (const [key, child] of Object.entries(node)) {
    if (key !== "parent") walk(child, visit);
  }
}

// The 1-based line that holds the character at `offset`.
function lineOf(lineStarts: number[], offset: number): number {
  let low = 0;
  let high = lineStarts.length - 1;
  while (low < high) {
    const mid = (low + high + 1) >> 1;
    if ((lineStarts[mid] as number) <= offset) low = mid;
    else high = mid - 1;
  }
  return low + 1;
}

/**
 * Every string literal and template literal in a TypeScript module, in source
 * order. A template is its quasis joined with " __interp__", so an interpolated
 * value is a non-literal token to the rules. A syntax error throws (fail closed).
 */
export function sqlLiterals(source: string): { line: number; text: string }[] {
  const found: { start: number; text: string }[] = [];
  walk(parseAst(source, { lang: "ts" }), (node) => {
    if (node.type === "Literal" && typeof node.value === "string") {
      found.push({ start: node.start, text: node.value });
    } else if (node.type === "TemplateLiteral" && node.quasis) {
      const text = node.quasis.map((quasi) => quasi.value.cooked ?? quasi.value.raw).join(" __interp__ ");
      found.push({ start: node.start, text });
    }
  });
  const lineStarts = [0];
  for (let i = 0; i < source.length; i++) {
    if (source[i] === "\n") lineStarts.push(i + 1);
  }
  return found
    .sort((a, b) => a.start - b.start)
    .map(({ start, text }) => ({ line: lineOf(lineStarts, start), text }));
}

// A literal whose first line ends with this marker is reviewed and skipped.
const NOT_SQL_MARKER = /\/\/ hyperdrive-sql: not-sql\s*$/;

/**
 * Lints one module's literals. A problem reads `path:line: rule`. An exempt
 * literal reads `path:line`. A literal whose first line ends with the not-sql
 * marker is exempt; the spec pins the closure's exemptions to none.
 */
export function lintSource(path: string, source: string): { problems: string[]; exempt: string[] } {
  const lines = source.split("\n");
  const problems: string[] = [];
  const exempt: string[] = [];
  for (const { line, text } of sqlLiterals(source)) {
    if (NOT_SQL_MARKER.test(lines[line - 1] ?? "")) {
      exempt.push(`${path}:${line}`);
      continue;
    }
    for (const rule of hyperdriveSqlProblems(text)) problems.push(`${path}:${line}: ${rule}`);
  }
  return { problems, exempt };
}

const REPO_ROOT = fileURLToPath(new URL("../../../../", import.meta.url));
const ROOTS: readonly string[] = (
  JSON.parse(readFileSync(new URL("../hyperdrive-sql-roots.json", import.meta.url), "utf8")) as { roots: string[] }
).roots;

const SOURCE_FILE = /\.(?:ts|mts|js|mjs)$/;
const TEST_FILE = /\.(?:spec|test)\.[cm]?[jt]s$/;
const isSource = (path: string): boolean => SOURCE_FILE.test(path) && !TEST_FILE.test(path);

// The specifiers of one module's import, export-from and literal dynamic import statements.
function importSpecifiers(source: string): string[] {
  const specifiers: string[] = [];
  walk(parseAst(source, { lang: "ts" }), (node) => {
    if (!["ImportDeclaration", "ExportNamedDeclaration", "ExportAllDeclaration", "ImportExpression"].includes(node.type)) {
      return;
    }
    const value = (node as { source?: { value?: unknown } | null }).source?.value;
    if (typeof value === "string") specifiers.push(value);
  });
  return specifiers;
}

function isFile(repoPath: string): boolean {
  try {
    return statSync(join(REPO_ROOT, repoPath)).isFile();
  } catch {
    return false;
  }
}

// The file a module path names, tried with the extensions and index files a bundler tries.
function firstFile(base: string): string | undefined {
  return ["", ".ts", ".mts", ".js", ".mjs", "/index.ts", "/index.js"].map((suffix) => `${base}${suffix}`).find(isFile);
}

// One package.json export: a string, or the default condition of an object.
function exportTarget(value: unknown): string | undefined {
  if (typeof value === "string") return value;
  const target = typeof value === "object" && value !== null ? (value as { default?: unknown }).default : undefined;
  return typeof target === "string" ? target : undefined;
}

// The repository-relative source file a specifier imports, or undefined for an
// external package. A relative or workspace specifier that resolves to nothing throws.
function resolveImport(from: string, specifier: string): string | undefined {
  if (specifier.startsWith("./") || specifier.startsWith("../")) {
    const found = firstFile(posix.normalize(posix.join(posix.dirname(from), specifier)));
    if (found === undefined) throw new Error(`${from}: cannot resolve ${specifier}`);
    return found;
  }
  if (specifier.startsWith("@gogocash/")) {
    const [name, ...subpath] = specifier.slice("@gogocash/".length).split("/");
    const dir = `packages/${name}`;
    const manifestPath = join(REPO_ROOT, dir, "package.json");
    if (!existsSync(manifestPath)) throw new Error(`${from}: cannot resolve ${specifier}: no workspace at ${dir}`);
    const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as { main?: string; exports?: Record<string, unknown> };
    const key = subpath.length === 0 ? "." : `./${subpath.join("/")}`;
    const target = exportTarget(manifest.exports?.[key]) ?? (subpath.length === 0 ? manifest.main : subpath.join("/"));
    const found = target === undefined ? undefined : firstFile(posix.normalize(posix.join(dir, target)));
    if (found === undefined) throw new Error(`${from}: cannot resolve ${specifier}`);
    return found;
  }
  return undefined;
}

let cachedClosure: string[] | undefined;

// Wrangler bundles these imports as Text modules (its DEFAULT_MODULE_RULES), so a
// Worker can send SQL from one. Each is linted whole, as one literal.
const TEXT_MODULE = /\.(?:sql|txt|html)$/;

/**
 * The closure of the given seed files: each seed, every source file it imports,
 * transitively, and the Text modules among those imports. Repository-relative and
 * sorted. JSON is not walked. External packages (hono, pg, node:*, cloudflare:workers)
 * are not walked either. Any other import throws: wrangler would bundle a module
 * that this lint cannot read.
 */
export function closureOf(seeds: readonly string[]): string[] {
  const pending = [...seeds];
  const found = new Set<string>();
  while (pending.length > 0) {
    const file = pending.pop() as string;
    if (found.has(file)) continue;
    found.add(file);
    for (const specifier of importSpecifiers(readFileSync(join(REPO_ROOT, file), "utf8"))) {
      const target = resolveImport(file, specifier);
      if (target === undefined || target.endsWith(".json")) continue;
      if (isSource(target)) pending.push(target);
      else if (TEXT_MODULE.test(target)) found.add(target);
      else throw new Error(`${file}: cannot lint ${specifier}`);
    }
  }
  return [...found].sort();
}

/** The Workers' module closure: closureOf() over every tracked source file under the roots. */
export function workerSqlFiles(): string[] {
  if (cachedClosure === undefined) {
    cachedClosure = closureOf(
      execFileSync("git", ["ls-files", "--", ...ROOTS], { cwd: REPO_ROOT, encoding: "utf8" })
        .split("\n")
        .filter(isSource),
    );
  }
  return cachedClosure;
}

/**
 * Lints each file. A source file is linted literal by literal, with the exemptions.
 * Any other file is a Text module, linted as one literal: a problem reads `path:1: rule`.
 */
export function lintFiles(files: readonly string[]): { problems: string[]; exempt: string[] } {
  const problems: string[] = [];
  const exempt: string[] = [];
  for (const file of files) {
    const text = readFileSync(join(REPO_ROOT, file), "utf8");
    if (isSource(file)) {
      const result = lintSource(file, text);
      problems.push(...result.problems);
      exempt.push(...result.exempt);
    } else {
      for (const rule of hyperdriveSqlProblems(text)) problems.push(`${file}:1: ${rule}`);
    }
  }
  return { problems, exempt };
}

/** Lints every file in workerSqlFiles(). */
export function lintWorkerSql(): { problems: string[]; exempt: string[] } {
  return lintFiles(workerSqlFiles());
}
