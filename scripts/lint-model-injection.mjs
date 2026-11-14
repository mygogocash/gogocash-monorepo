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
 * Files are parsed with the TypeScript compiler (the root `typescript`
 * package, as apps/api/src/audit/transaction-inventory.ts does), so comments,
 * strings, template literals and regular expressions cannot hide or fake a
 * call. A call is any call expression whose callee is one of the four names,
 * a namespace member of that name (`nm.InjectModel(`), or a local alias from
 * an import (`InjectModel as IM`). Not covered: a string token
 * (`@Inject('XModel')`). The list starts empty in Part 1; each module is added in
 * the Part that moves it, so the check only ever holds what has moved.
 *
 * Usage:
 *   node scripts/lint-model-injection.mjs              # apps/api/src, the list below
 *   node scripts/lint-model-injection.mjs --root <dir> --module <name> ...  # tests
 * Exit 0 when clean, 1 with one line per finding.
 */
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ts = createRequire(import.meta.url)('typescript');

/** Modules (folders under apps/api/src) that are behind the layer. */
export const MODULES_BEHIND_THE_LAYER = Object.freeze([]);

/**
 * Calls allowed outside an adapter until a named ticket moves them:
 * { file: path under apps/api/src, call: the call's text up to its closing
 * parenthesis, such as '@InjectModel(Point.name)', ticket: '#N', why }.
 */
export const EXCEPTIONS = Object.freeze([]);

const NAMES = ['InjectModel', 'InjectConnection', 'getModelToken', 'getConnectionToken'];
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

function scriptKind(file) {
  if (file.endsWith('.tsx')) return ts.ScriptKind.TSX;
  if (/\.(js|mjs|cjs)$/.test(file)) return ts.ScriptKind.JS;
  return ts.ScriptKind.TS;
}

/**
 * Every call of one of the four names in a source file:
 * { line, token, call } where token is `@InjectModel(` for a decorator and
 * `getModelToken(` for a plain call, and call is the call's text without
 * whitespace (what an exception names).
 */
export function findCalls(file, source) {
  const sf = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, scriptKind(file));
  const aliases = new Map(NAMES.map((n) => [n, n]));
  for (const statement of sf.statements) {
    if (!ts.isImportDeclaration(statement) || !statement.importClause?.namedBindings) continue;
    const bindings = statement.importClause.namedBindings;
    if (!ts.isNamedImports(bindings)) continue;
    for (const element of bindings.elements) {
      const imported = (element.propertyName ?? element.name).text;
      if (NAMES.includes(imported)) aliases.set(element.name.text, imported);
    }
  }
  const calls = [];
  const visit = (node) => {
    if (ts.isCallExpression(node)) {
      const callee = node.expression;
      const name = ts.isIdentifier(callee)
        ? aliases.get(callee.text)
        : ts.isPropertyAccessExpression(callee) && NAMES.includes(callee.name.text)
          ? callee.name.text
          : undefined;
      if (name) {
        const decorator = ts.isDecorator(node.parent);
        const start = (decorator ? node.parent : node).getStart(sf);
        calls.push({
          line: sf.getLineAndCharacterOfPosition(start).line + 1,
          token: `${decorator ? '@' : ''}${name}(`,
          call: (decorator ? node.parent : node).getText(sf).replace(/\s+/g, ''),
        });
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return calls;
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
      for (const { line, token, call } of findCalls(rel, fs.readFileSync(full, 'utf8'))) {
        // Each exception excuses exactly one call.
        const exception = exceptions.find((e) => !used.has(e) && e.file === rel && e.call === call);
        if (exception) used.add(exception);
        else findings.push({ file: rel, line, token });
      }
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
