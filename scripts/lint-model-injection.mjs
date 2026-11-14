#!/usr/bin/env node
/**
 * The data-access layer rule (Neon move, S1.5, #6395): in a module that has
 * moved behind the layer, only its MongoDB adapter files may reach MongoDB.
 *
 * A file of a listed module may not use `@InjectModel(`, `@InjectConnection(`,
 * `getModelToken(` or `getConnectionToken(` unless its name ends in
 * `.mongo.adapter.ts` (the adapter) or it is a test file. A named exception
 * lets one file keep one call (matched on its text, such as
 * `@InjectModel(Point.name)`) until the ticket that moves it; each exception
 * names that ticket, and an exception that no longer matches is a finding.
 * Comments and the contents of strings are blanked first, by a small lexer
 * that knows strings, template literals and comments. Not covered: an
 * aliased import (`InjectModel as IM`) or a string token (`@Inject('XModel')`). The list starts empty in Part 1; each module is added in
 * the Part that moves it, so the check only ever holds what has moved.
 *
 * Usage:
 *   node scripts/lint-model-injection.mjs              # apps/api/src, the list below
 *   node scripts/lint-model-injection.mjs --root <dir> --module <name> ...  # tests
 * Exit 0 when clean, 1 with one line per finding.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** Modules (folders under apps/api/src) that are behind the layer. */
export const MODULES_BEHIND_THE_LAYER = Object.freeze([]);

/**
 * Calls allowed outside an adapter until a named ticket moves them:
 * { file: path under apps/api/src, call: the call's text up to its closing
 * parenthesis, such as '@InjectModel(Point.name)', ticket: '#N', why }.
 */
export const EXCEPTIONS = Object.freeze([]);

const TOKENS = ['@InjectModel(', '@InjectConnection(', 'getModelToken(', 'getConnectionToken('];
const SOURCE = /\.(ts|tsx|mts|cts|js|mjs|cjs)$/;
const ADAPTER = /\.mongo\.adapter\.(ts|tsx|mts|cts|js|mjs|cjs)$/;
const TEST_FILE = /\.(spec|test|e2e-spec)\.(ts|tsx|mts|cts|js|mjs|cjs)$/;

function listFiles(dir) {
  const out = [];
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...listFiles(full));
    else if (entry.isFile() && SOURCE.test(entry.name) && !entry.name.endsWith('.d.ts')) out.push(full);
  }
  return out;
}

/**
 * Blank comments and the contents of strings and template literals, keeping
 * every newline, so a token in a comment or a string is not a finding and a
 * `/*` or `//` inside a string does not hide the code after it.
 */
export function blankCommentsAndStrings(source) {
  let out = '';
  let i = 0;
  const blank = (text) => text.replace(/[^\n]/g, ' ');
  while (i < source.length) {
    const ch = source[i];
    const next = source[i + 1];
    if (ch === '/' && next === '/') {
      const end = source.indexOf('\n', i);
      const stop = end < 0 ? source.length : end;
      out += blank(source.slice(i, stop));
      i = stop;
      continue;
    }
    if (ch === '/' && next === '*') {
      const end = source.indexOf('*/', i + 2);
      const stop = end < 0 ? source.length : end + 2;
      out += blank(source.slice(i, stop));
      i = stop;
      continue;
    }
    if (ch === "'" || ch === '"' || ch === '`') {
      let j = i + 1;
      while (j < source.length && source[j] !== ch) {
        if (source[j] === '\\') j += 1;
        else if (ch !== '`' && source[j] === '\n') break;
        j += 1;
      }
      out += ch + blank(source.slice(i + 1, j)) + (source[j] === ch ? ch : '');
      i = source[j] === ch ? j + 1 : j;
      continue;
    }
    out += ch;
    i += 1;
  }
  return out;
}

/** The text of a call from `at` to its closing parenthesis, on one line. */
function callText(line, at) {
  let depth = 0;
  for (let k = line.indexOf('(', at); k >= 0 && k < line.length; k += 1) {
    if (line[k] === '(') depth += 1;
    else if (line[k] === ')') {
      depth -= 1;
      if (depth === 0) return line.slice(at, k + 1).replace(/\s+/g, '');
    }
  }
  return line.slice(at).replace(/\s+/g, '');
}

/**
 * Findings for the listed modules under `srcRoot`, as
 * { file, line, token } with `file` relative to `srcRoot`.
 */
export function findViolations({ srcRoot, modules, exceptions = [] }) {
  const findings = [];
  const used = new Set();
  for (const mod of modules) {
    const dir = path.join(srcRoot, mod);
    if (!fs.existsSync(dir)) {
      findings.push({ file: mod, line: 0, token: 'missing module folder' });
      continue;
    }
    for (const full of listFiles(dir)) {
      const rel = path.relative(srcRoot, full).split(path.sep).join('/');
      if (ADAPTER.test(rel) || TEST_FILE.test(rel)) continue;
      const original = fs.readFileSync(full, 'utf8').split('\n');
      const lines = blankCommentsAndStrings(original.join('\n')).split('\n');
      lines.forEach((text, i) => {
        for (const token of TOKENS) {
          let at = text.indexOf(token);
          while (at >= 0) {
            const call = callText(original[i], at);
            const exception = exceptions.find((e) => e.file === rel && e.call === call);
            if (exception) used.add(exception);
            else findings.push({ file: rel, line: i + 1, token });
            at = text.indexOf(token, at + token.length);
          }
        }
      });
    }
  }
  for (const e of exceptions) {
    if (!used.has(e)) findings.push({ file: e.file, line: 0, token: `unused exception ${e.call}` });
  }
  return findings;
}

function main(argv) {
  let srcRoot = path.join(REPO_ROOT, 'apps/api/src');
  const modules = [];
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--root') srcRoot = path.resolve(argv[++i]);
    else if (argv[i] === '--module') modules.push(argv[++i]);
  }
  const listed = modules.length > 0 ? modules : MODULES_BEHIND_THE_LAYER;
  const findings = findViolations({
    srcRoot,
    modules: listed,
    exceptions: modules.length > 0 ? [] : EXCEPTIONS,
  });
  for (const f of findings) {
    console.error(`lint-model-injection: ${f.file}:${f.line} uses ${f.token} outside a .mongo.adapter.ts file`);
  }
  if (findings.length === 0) {
    console.log(`lint-model-injection: ok (${listed.length} module(s) behind the layer)`);
  }
  return findings.length === 0 ? 0 : 1;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = main(process.argv.slice(2));
}
