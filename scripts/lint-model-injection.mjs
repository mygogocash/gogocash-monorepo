#!/usr/bin/env node
/**
 * The data-access layer rule (Neon move, S1.5, #6395): in a module that has
 * moved behind the layer, only its MongoDB adapter files may reach MongoDB.
 *
 * A file of a listed module may not use `@InjectModel(`, `@InjectConnection(`,
 * `getModelToken(`, `getConnectionToken(` or `mongoSessionOf(` (the MongoDB
 * session inside a transaction token, `apps/api/src/data-access`) unless its
 * name ends in `.mongo.adapter.ts` (the adapter) or it is a test file. A
 * named exception lets one file keep one call (matched on its text, such as
 * `@InjectModel(Point.name)`) until the ticket that moves it; each exception
 * names that ticket, and an exception that no longer matches is a finding.
 * Files are parsed with the TypeScript compiler (the root `typescript`
 * package, as apps/api/src/audit/transaction-inventory.ts does), so comments,
 * strings, template literals and regular expressions cannot hide or fake a
 * call. A call is any call expression whose callee is one of the five names,
 * a namespace member of that name (`nm.InjectModel(`, `nm['InjectModel'](`),
 * or another name for it in the same file: an import alias
 * (`InjectModel as IM`), a `const` (`const IM = InjectModel`), a
 * destructuring rename (`const { InjectModel: IM } = nm`, also of
 * `require(...)`), a plain assignment (`IM = InjectModel`), a bound copy
 * (`InjectModel.bind(null)`), or a property that holds it (`{ f: IM }` or
 * `this.f = IM`, after which `o.f(` and `o['f'](` on any object are calls).
 * Any of these is also a call when wrapped as `(0, IM)(`, `(IM)(`,
 * `IM.call(` / `IM.apply(` or `IM.bind(...)(`. A file that does not parse is
 * a finding: a syntax error could hide a call. An
 * exception's text is the call with its whitespace and a trailing comma
 * removed, so Prettier's line breaks do not change it. Not covered: a string
 * token (`@Inject('XModel')`), a barrel file elsewhere that re-exports one of
 * the names under another name (only the imported name is seen), a name
 * built at run time (`nm['Inject' + 'Model']`), and one passed as a value to
 * another function that calls it (`run(IM)`). The
 * list started empty in Part 1; each module is added in the Part that moves
 * it, so the check only ever holds what has moved.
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
export const MODULES_BEHIND_THE_LAYER = Object.freeze([
  // #6395 Part 3
  'countries',
  'app-chrome',
  'home-layout',
  // #6395 Part 4
  'app-open-popup',
  'floating-widget',
  // #6395 Part 5: the permit collection only (the Point ledger is an exception below)
  'ads',
]);

/**
 * Calls allowed outside an adapter until a named ticket moves them:
 * { file: path under apps/api/src, call: the call's text up to its closing
 * parenthesis, such as '@InjectModel(Point.name)', ticket: '#N', why }.
 */
export const EXCEPTIONS = Object.freeze([
  {
    file: 'countries/countries.service.ts',
    call: '@InjectModel(AdminRegion.name)',
    ticket: '#6402',
    why: 'A new country joins the Southeast Asia admin region. AdminRegion belongs to the admin scope module, which moves behind the layer in #6402.',
  },
  {
    file: 'floating-widget/floating-widget.service.ts',
    call: 'mongoSessionOf(tx)',
    ticket: '#6402',
    why: 'The replace writes its audit row with AdminActivityService.appendRequired, which still takes a MongoDB session, so the row commits in the transaction of the set write. The admin activity module moves behind the layer in #6402.',
  },
  {
    file: 'ads/rewarded-ads-double.service.ts',
    call: '@InjectModel(Point.name)',
    ticket: '#6403',
    why: 'The rewarded-ad double reads the Point ledger (the grant it doubles, an earlier double, a reversal) and hands the model to ad-double-reversal.ts. The Point ledger and apps/api/src/point/** move behind the layer in #6403 (#6395 decision 1: Part 5 moves only the permit collection).',
  },
]);

const NAMES = ['InjectModel', 'InjectConnection', 'getModelToken', 'getConnectionToken', 'mongoSessionOf'];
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
 * Every call of one of the five names in a source file:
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
  // Property names that hold one of the names in this file (`{ f: IM }`,
  // `this.f = IM`): `o.f(` and `o['f'](` are calls of it, on any object.
  const members = new Map(NAMES.map((n) => [n, n]));
  // `(0, IM)` and `(IM)` are IM.
  const unwrap = (node) => {
    let at = node;
    for (;;) {
      if (ts.isParenthesizedExpression(at)) at = at.expression;
      else if (ts.isBinaryExpression(at) && at.operatorToken.kind === ts.SyntaxKind.CommaToken) at = at.right;
      else return at;
    }
  };
  // A key written as text: `f`, `'f'`, `` `f` `` or `['f']`.
  const keyText = (node) => {
    if (!node) return undefined;
    if (ts.isIdentifier(node) || ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return node.text;
    if (ts.isComputedPropertyName(node)) return keyText(node.expression);
    return undefined;
  };
  const nameOf = (node) => {
    const callee = unwrap(node);
    if (ts.isIdentifier(callee)) return aliases.get(callee.text);
    if (ts.isPropertyAccessExpression(callee)) return members.get(callee.name.text);
    // `nm['InjectModel']`, `o['f']`.
    if (ts.isElementAccessExpression(callee)) {
      const key = keyText(callee.argumentExpression);
      return key === undefined ? undefined : members.get(key);
    }
    // `IM.bind(null)` is IM.
    if (
      ts.isCallExpression(callee) &&
      ts.isPropertyAccessExpression(callee.expression) &&
      callee.expression.name.text === 'bind'
    ) {
      return nameOf(callee.expression.expression);
    }
    return undefined;
  };
  // Other names for one of the names: `const IM = InjectModel` (or
  // `= nm.InjectModel`, `= InjectModel.bind(null)`), a destructuring rename
  // (`const { InjectModel: IM } = nm`, also of `require(...)`), a plain
  // assignment (`IM = InjectModel`), and an object property or a property
  // assigned on an object (`{ f: IM }`, `this.f = IM`). Repeated until nothing
  // new is found, so the order they are written in does not matter. The first
  // name learnt for a key stays, so the maps only grow and the loop ends.
  const learn = (map, key, name) => {
    if (key === undefined || !name || map.has(key)) return false;
    map.set(key, name);
    return true;
  };
  const collectAliases = (node) => {
    let found = false;
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer) {
      found = learn(aliases, node.name.text, nameOf(node.initializer)) || found;
    } else if (ts.isBindingElement(node) && ts.isIdentifier(node.name) && ts.isObjectBindingPattern(node.parent)) {
      const key = keyText(node.propertyName ?? node.name);
      if (key !== undefined && members.has(key)) found = learn(aliases, node.name.text, members.get(key)) || found;
    } else if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.EqualsToken) {
      const name = nameOf(node.right);
      const target = unwrap(node.left);
      if (ts.isIdentifier(target)) found = learn(aliases, target.text, name) || found;
      else if (ts.isPropertyAccessExpression(target)) found = learn(members, target.name.text, name) || found;
      else if (ts.isElementAccessExpression(target)) {
        found = learn(members, keyText(target.argumentExpression), name) || found;
      }
    } else if ((ts.isPropertyAssignment(node) || ts.isPropertyDeclaration(node)) && node.initializer) {
      found = learn(members, keyText(node.name), nameOf(node.initializer)) || found;
    }
    ts.forEachChild(node, (child) => {
      found = collectAliases(child) || found;
    });
    return found;
  };
  while (collectAliases(sf));
  const calls = [];
  const visit = (node) => {
    if (ts.isCallExpression(node)) {
      let name = nameOf(node.expression);
      let args = node.arguments;
      const callee = unwrap(node.expression);
      if (
        !name &&
        ts.isPropertyAccessExpression(callee) &&
        (callee.name.text === 'call' || callee.name.text === 'apply')
      ) {
        name = nameOf(callee.expression);
        args = node.arguments.slice(1);
      }
      if (name) {
        const decorator = ts.isDecorator(node.parent);
        const start = (decorator ? node.parent : node).getStart(sf);
        const text = (n) => n.getText(sf).replace(/\s+/g, '');
        calls.push({
          line: sf.getLineAndCharacterOfPosition(start).line + 1,
          token: `${decorator ? '@' : ''}${name}(`,
          // What an exception names: no whitespace, no trailing comma.
          call: `${decorator ? '@' : ''}${text(node.expression)}(${args.map(text).join(',')})`,
        });
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return calls;
}

/** The first syntax error in a source file, as { line, message }, or null. */
export function parseError(file, source) {
  const sf = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, scriptKind(file));
  const [first] = sf.parseDiagnostics ?? [];
  if (!first) return null;
  return {
    line: sf.getLineAndCharacterOfPosition(first.start ?? 0).line + 1,
    message: ts.flattenDiagnosticMessageText(first.messageText, ' '),
  };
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
      const source = fs.readFileSync(full, 'utf8');
      const broken = parseError(rel, source);
      if (broken) {
        findings.push({
          file: rel,
          line: broken.line,
          token: 'syntax error',
          message: `does not parse (${broken.message}), so a call could hide in it`,
        });
      }
      for (const { line, token, call } of findCalls(rel, source)) {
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
    console.error(
      f.message
        ? `lint-model-injection: ${f.file}:${f.line} ${f.message}`
        : `lint-model-injection: ${f.file}:${f.line} uses ${f.token} outside a .mongo.adapter.ts file`,
    );
  }
  if (findings.length === 0) {
    console.log(`lint-model-injection: ok (${listed.length} module(s) behind the layer)`);
  }
  return findings.length === 0 ? 0 : 1;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = main(process.argv.slice(2));
}
