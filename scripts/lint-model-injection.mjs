#!/usr/bin/env node
/**
 * The data-access layer rule (Neon move, S1.5, #6395): in a module that has
 * moved behind the layer, only its MongoDB adapter files may reach MongoDB.
 *
 * A file of a listed module may not refer to `InjectModel`,
 * `InjectConnection`, `getModelToken`, `getConnectionToken` or
 * `mongoSessionOf` (the MongoDB session inside a transaction token,
 * `apps/api/src/data-access`) unless its name ends in `.mongo.adapter.ts`
 * (the adapter) or it is a test file. A named exception lets one file keep
 * one reference (matched on its text, such as `@InjectModel(Point.name)`)
 * until the ticket that moves it; each exception names that ticket, and an
 * exception that no longer matches is a finding. Files are parsed with the
 * TypeScript compiler (the root `typescript` package, as
 * apps/api/src/audit/transaction-inventory.ts does), so comments, strings,
 * template literals and regular expressions cannot hide or fake a reference.
 * A file that does not parse is a finding: a syntax error could hide one.
 *
 * Covered: any reference to one of the five names other than its own import
 * specifier (#6395 Part 4 review 2). That is the name, or a local name from
 * `import { InjectModel as IM }`, wherever it appears: a call, a decorator,
 * a bare value, a cast, `!`, `satisfies`, a default, an array element, a
 * return, `new`, `typeof`, a shorthand property or an export. A member of
 * that name is a reference too: `nm.InjectModel`, `nm['InjectModel']`,
 * `` nm[`InjectModel`] ``, `nm[K]` where `K` is a variable whose initializer
 * is that string, `import x = nm.InjectModel`, and
 * `const { InjectModel: x } = nm` with a plain, quoted or computed key (also
 * of `require(...)`). So an alias is refused where it takes the name, and its
 * own uses are not findings again. A reference that is called, also through
 * brackets, a comma, a cast, `!`, `satisfies`, `.bind(...)`, `.call(` or
 * `.apply(`, is reported as a call (`getModelToken(`, `@InjectModel(`); any
 * other as the bare name. A key that declares something (`{ InjectModel: 1 }`,
 * a class or interface member, a JSX attribute) and a local declaration's own
 * name are not references.
 *
 * Not covered: a string token (`@Inject('XModel')`); a key built at run time
 * (`nm['Inject' + 'Model']`) or held by a variable assigned the string after
 * its declaration; and a barrel file outside the listed modules that
 * re-exports one of the names under another name (only the imported name is
 * seen).
 *
 * An exception's text is the call with its whitespace and a trailing comma
 * removed (for a reference that is not called, the reference's own text, the
 * same way), so Prettier's line breaks do not change it. The list started
 * empty in Part 1; each module is added in the Part that moves it, so the
 * check only ever holds what has moved.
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
 * Every reference to one of the five names in a source file, as
 * { line, token, call }. A reference that is called (directly, or through
 * brackets, a comma, a cast, `!`, `satisfies`, `.bind(...)`, `.call(` or
 * `.apply(`) has the token `@InjectModel(` for a decorator or
 * `getModelToken(` for a plain call, and `call` is the call's text without
 * whitespace (what an exception names). Any other reference has the bare
 * name as its token (`mongoSessionOf`) and its own text as `call`.
 *
 * A reference is any use of a name other than its own import specifier: an
 * identifier bound to one of the names (the name itself, or a local name
 * from `import { InjectModel as IM }`), a member of that name
 * (`nm.InjectModel`, `nm['InjectModel']`, `nm[K]` where `K` is a variable
 * whose initializer is that string, `import x = nm.InjectModel`,
 * `const { InjectModel: x } = nm`), and a shorthand property or export.
 * Keys that declare something (`{ InjectModel: 1 }`, a class member, an
 * interface member, a JSX attribute) and a local declaration's own name are
 * not references.
 */
export function findCalls(file, source) {
  const sf = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, scriptKind(file));
  const isStringKey = (node) => ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node);
  // Local names bound to one of the five, and variables whose initializer is
  // a string (`const K = 'mongoSessionOf'`), for `nm[K]`.
  const bound = new Map(NAMES.map((n) => [n, n]));
  const strings = new Map();
  const learn = (node) => {
    if (ts.isImportSpecifier(node)) {
      const imported = (node.propertyName ?? node.name).text;
      if (NAMES.includes(imported)) bound.set(node.name.text, imported);
    } else if (
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      node.initializer &&
      isStringKey(node.initializer)
    ) {
      strings.set(node.name.text, node.initializer.text);
    }
    ts.forEachChild(node, learn);
  };
  learn(sf);
  // `nm['InjectModel']`, `` nm[`InjectModel`] ``, `nm[K]`, `{ ['InjectModel']: x }`.
  const keyOf = (node) => {
    if (!node) return undefined;
    if (isStringKey(node)) return node.text;
    if (ts.isIdentifier(node)) return strings.get(node.text);
    if (ts.isComputedPropertyName(node)) return keyOf(node.expression);
    return undefined;
  };
  const refused = (text) => (text !== undefined && NAMES.includes(text) ? text : undefined);
  // Positions where an identifier names something instead of using it.
  const declares = (id) => {
    const p = id.parent;
    if (!p || p.name !== id) {
      return (
        ts.isImportSpecifier(p) ||
        ((ts.isLabeledStatement(p) || ts.isBreakStatement(p) || ts.isContinueStatement(p)) && p.label === id)
      );
    }
    return (
      ts.isPropertyAssignment(p) ||
      ts.isPropertyDeclaration(p) ||
      ts.isMethodDeclaration(p) ||
      ts.isPropertySignature(p) ||
      ts.isMethodSignature(p) ||
      ts.isGetAccessorDeclaration(p) ||
      ts.isSetAccessorDeclaration(p) ||
      ts.isEnumMember(p) ||
      ts.isJsxAttribute(p) ||
      ts.isVariableDeclaration(p) ||
      ts.isFunctionDeclaration(p) ||
      ts.isFunctionExpression(p) ||
      ts.isClassDeclaration(p) ||
      ts.isClassExpression(p) ||
      ts.isInterfaceDeclaration(p) ||
      ts.isTypeAliasDeclaration(p) ||
      ts.isEnumDeclaration(p) ||
      ts.isTypeParameterDeclaration(p) ||
      ts.isParameter(p) ||
      ts.isImportSpecifier(p) ||
      ts.isImportClause(p) ||
      ts.isNamespaceImport(p) ||
      ts.isImportEqualsDeclaration(p) ||
      // `{ other: x }` and `[x]` bind a local; `{ x }` also reads x (below).
      (ts.isBindingElement(p) && (p.propertyName !== undefined || !ts.isObjectBindingPattern(p.parent)))
    );
  };
  // The reference an identifier makes, as [name, expression], or undefined.
  const referenceOf = (id) => {
    const p = id.parent;
    if (ts.isPropertyAccessExpression(p) && p.name === id) return [refused(id.text), p];
    if (ts.isQualifiedName(p) && p.right === id) return [refused(id.text), p];
    if (ts.isBindingElement(p) && p.propertyName === id) return [refused(id.text), id];
    if (ts.isBindingElement(p) && !p.propertyName && p.name === id && ts.isObjectBindingPattern(p.parent)) {
      return [refused(id.text), id];
    }
    if (declares(id)) return [undefined, id];
    return [bound.get(id.text), id];
  };
  // Climb what keeps a reference the same function: brackets, a comma's right
  // side, a cast, `!`, `satisfies`, `.bind(...)`.
  const climb = (node) => {
    let at = node;
    for (;;) {
      const p = at.parent;
      if (
        p &&
        (ts.isParenthesizedExpression(p) ||
          ts.isAsExpression(p) ||
          ts.isTypeAssertionExpression(p) ||
          ts.isNonNullExpression(p) ||
          ts.isSatisfiesExpression(p) ||
          (ts.isBinaryExpression(p) && p.operatorToken.kind === ts.SyntaxKind.CommaToken && p.right === at))
      ) {
        at = p;
      } else if (
        p &&
        ts.isPropertyAccessExpression(p) &&
        p.expression === at &&
        p.name.text === 'bind' &&
        ts.isCallExpression(p.parent) &&
        p.parent.expression === p
      ) {
        at = p.parent;
      } else {
        return at;
      }
    }
  };
  const text = (n) => n.getText(sf).replace(/\s+/g, '');
  const lineOf = (n) => sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1;
  const calls = [];
  const report = (name, expression) => {
    const top = climb(expression);
    const p = top.parent;
    let call;
    let args;
    if (p && ts.isCallExpression(p) && p.expression === top) {
      call = p;
      args = p.arguments;
    } else if (
      p &&
      ts.isPropertyAccessExpression(p) &&
      p.expression === top &&
      (p.name.text === 'call' || p.name.text === 'apply') &&
      ts.isCallExpression(p.parent) &&
      p.parent.expression === p
    ) {
      call = p.parent;
      args = p.parent.arguments.slice(1);
    }
    if (!call) {
      calls.push({ line: lineOf(expression), token: name, call: text(top) });
      return;
    }
    const decorator = ts.isDecorator(call.parent);
    calls.push({
      line: lineOf(decorator ? call.parent : call),
      token: `${decorator ? '@' : ''}${name}(`,
      // What an exception names: no whitespace, no trailing comma.
      call: `${decorator ? '@' : ''}${text(call.expression)}(${args.map(text).join(',')})`,
    });
  };
  const visit = (node) => {
    if (ts.isIdentifier(node)) {
      const [name, expression] = referenceOf(node);
      if (name) report(name, expression);
    } else if (ts.isElementAccessExpression(node)) {
      const name = refused(keyOf(node.argumentExpression));
      if (name) report(name, node);
    } else if (ts.isBindingElement(node) && node.propertyName && !ts.isIdentifier(node.propertyName)) {
      // `const { 'InjectModel': x } = nm`, `const { ['InjectModel']: x } = nm`.
      const name = refused(keyOf(node.propertyName));
      if (name) report(name, node.propertyName);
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
