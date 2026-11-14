import { readFileSync, readdirSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

/**
 * Inventory of every place the API opens a database transaction (#6347, Stage
 * 0 of the Neon move, plan on #2137).
 *
 * The move puts a data-access layer under the API. Every transaction has to
 * cross that layer, and the counts of them disagreed between sources, because
 * a text search for `withTransaction(` misses three other forms. This scan
 * reads the syntax tree instead and writes one list that a command rebuilds:
 * `npm run audit:transaction-inventory -w gogocash-api`.
 *
 * It finds three kinds of site:
 *
 * - `opening`: a call that opens a transaction itself.
 * - `wrapper`: a function that opens one for its callers. It takes the work as
 *   a function argument and calls it inside the transaction.
 * - `wrapper-caller`: a call to such a wrapper. The caller's work runs in the
 *   transaction, so it is a transaction site too.
 *
 * For each site it records the collections it can see in that file: the
 * injected models, any raw collection name, and the other code it hands the
 * session to. It does not follow a session across files. A site whose
 * collections cannot be read from its own file is marked `unresolved`, with
 * where the session goes.
 *
 * `apps/api` resolves TypeScript 7, which has no JS API. The repo root keeps
 * TypeScript 6 for tools, so the parser is loaded from there (the same way as
 * `apps/app/src/test-support/guideTouchTargets.ts`). No type check is run.
 */

const API_SRC = path.resolve(__dirname, '..');
const REPO_ROOT = path.resolve(API_SRC, '../../..');

/** The slice of the TypeScript 6 API this scan uses. */
type TsNode = {
  kind: number;
  parent?: TsNode;
  getStart(): number;
  getText(): string;
  [key: string]: unknown;
};
type TsSourceFile = TsNode & {
  getLineAndCharacterOfPosition(position: number): { line: number };
};
type TsApi = {
  SyntaxKind: Record<string, number>;
  ScriptTarget: { Latest: number };
  createSourceFile(
    fileName: string,
    text: string,
    target: number,
    setParentNodes: boolean,
  ): TsSourceFile;
  forEachChild(node: TsNode, visit: (child: TsNode) => void): void;
};

function loadTypeScript(): TsApi {
  const ts = createRequire(path.join(REPO_ROOT, 'package.json'))(
    'typescript',
  ) as Partial<TsApi>;
  if (typeof ts.createSourceFile !== 'function') {
    throw new Error(
      'transaction-inventory needs the TypeScript 6 JS API at the repo root: the `typescript` alias that scripts/dependency-hygiene.test.mjs pins',
    );
  }
  return ts as TsApi;
}

export type TransactionSiteKind = 'opening' | 'wrapper' | 'wrapper-caller';

export type TransactionSite = {
  kind: TransactionSiteKind;
  file: string;
  line: number;
  /** The enclosing method or function, `Class.method` where there is a class. */
  enclosing: string;
  /** What opens the transaction here: the opener's name, or the wrapper called. */
  via: string;
  /** Injected models used inside the work, by their property name. */
  models: string[];
  /** Raw collection names used inside the work. */
  collections: string[];
  /** Other code the session is handed to inside the work. */
  sessionPassedTo: string[];
  /** True when no model and no raw collection is visible in this file. */
  unresolved: boolean;
};

export type TransactionWrapper = { name: string; file: string; line: number };

export type TransactionInventory = {
  definitions: Record<TransactionSiteKind | 'unresolved', string>;
  counts: Record<TransactionSiteKind | 'unresolved', number>;
  wrappers: TransactionWrapper[];
  sites: TransactionSite[];
};

export const TRANSACTION_SITE_DEFINITIONS: TransactionInventory['definitions'] =
  {
    opening:
      'A call that opens a transaction itself: `.withTransaction(`, `.transaction(` on a store, or `runInTransaction(`. Calls inside a wrapper are counted under wrapper.',
    wrapper:
      'A function that opens a transaction for its callers: it contains an opening call and calls one of its own parameters.',
    'wrapper-caller':
      'A call to a wrapper. A private method is matched as `this.name(` in its own file; a plain function is matched by name in any file.',
    unresolved:
      'A site where no model and no raw collection is visible in its own file. `sessionPassedTo` says where the session goes.',
  };

/** Names that open a transaction when called. */
const OPENER_NAMES = new Set(['withTransaction', 'runInTransaction']);

function productionFiles(dir: string): string[] {
  return readdirSync(dir)
    .sort()
    .flatMap((entry) => {
      const full = path.join(dir, entry);
      if (statSync(full).isDirectory()) return productionFiles(full);
      if (!full.endsWith('.ts') || full.endsWith('.d.ts')) return [];
      if (full.endsWith('.spec.ts') || full.endsWith('.e2e-spec.ts')) return [];
      if (full.includes(`${path.sep}test-support${path.sep}`)) return [];
      if (full.includes(`${path.sep}testing${path.sep}`)) return [];
      return [full];
    });
}

function isNode(value: unknown): value is TsNode {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as { kind?: unknown }).kind === 'number'
  );
}

function textOf(value: unknown): string {
  return isNode(value) && typeof value.text === 'string' ? value.text : '';
}

type Scan = {
  ts: TsApi;
  kinds: Record<string, number>;
};

function isFunctionLike(scan: Scan, node: TsNode): boolean {
  const k = scan.kinds;
  return (
    node.kind === k.ArrowFunction ||
    node.kind === k.FunctionExpression ||
    node.kind === k.FunctionDeclaration ||
    node.kind === k.MethodDeclaration ||
    node.kind === k.Constructor ||
    node.kind === k.GetAccessor ||
    node.kind === k.SetAccessor
  );
}

/** The last name of a callee: `a.b.c(` gives `c`, `c(` gives `c`. */
function calleeName(scan: Scan, call: TsNode): string {
  const callee = call.expression;
  if (!isNode(callee)) return '';
  if (callee.kind === scan.kinds.Identifier) return textOf(callee);
  if (callee.kind === scan.kinds.PropertyAccessExpression) {
    return textOf(callee.name);
  }
  return '';
}

function calleeReceiver(scan: Scan, call: TsNode): string {
  const callee = call.expression;
  if (!isNode(callee)) return '';
  if (callee.kind !== scan.kinds.PropertyAccessExpression) return '';
  return isNode(callee.expression) ? callee.expression.getText() : '';
}

function isOpeningCall(scan: Scan, node: TsNode): string | null {
  if (node.kind !== scan.kinds.CallExpression) return null;
  const name = calleeName(scan, node);
  if (OPENER_NAMES.has(name)) return name;
  // `ctx.store.transaction(async (session) => ...)`: a store's own opener.
  if (name === 'transaction') {
    const receiver = calleeReceiver(scan, node);
    if (receiver === 'store' || receiver.endsWith('.store')) {
      return 'store.transaction';
    }
  }
  return null;
}

/** The nearest named function around a node, with its class when it has one. */
function enclosingName(scan: Scan, node: TsNode): string {
  const k = scan.kinds;
  let name = '';
  let className = '';
  for (let cur = node.parent; cur; cur = cur.parent) {
    if (!name) {
      if (
        cur.kind === k.MethodDeclaration ||
        cur.kind === k.FunctionDeclaration ||
        cur.kind === k.GetAccessor ||
        cur.kind === k.SetAccessor
      ) {
        name = textOf(cur.name);
      } else if (cur.kind === k.Constructor) {
        name = 'constructor';
      } else if (
        (cur.kind === k.ArrowFunction || cur.kind === k.FunctionExpression) &&
        cur.parent &&
        (cur.parent.kind === k.VariableDeclaration ||
          cur.parent.kind === k.PropertyAssignment ||
          cur.parent.kind === k.PropertyDeclaration)
      ) {
        name = textOf(cur.parent.name);
      }
    }
    if (cur.kind === k.ClassDeclaration || cur.kind === k.ClassExpression) {
      className = textOf(cur.name);
      break;
    }
  }
  if (!name) return '(module)';
  return className ? `${className}.${name}` : name;
}

/** The nearest function declaration or method around a node, if any. */
function enclosingDeclaration(scan: Scan, node: TsNode): TsNode | null {
  const k = scan.kinds;
  for (let cur = node.parent; cur; cur = cur.parent) {
    if (cur.kind === k.MethodDeclaration || cur.kind === k.FunctionDeclaration)
      return cur;
    if (
      (cur.kind === k.ArrowFunction || cur.kind === k.FunctionExpression) &&
      cur.parent &&
      cur.parent.kind === k.VariableDeclaration
    ) {
      return cur;
    }
  }
  return null;
}

function parameterNames(node: TsNode): string[] {
  const parameters = Array.isArray(node.parameters) ? node.parameters : [];
  return parameters
    .map((p) => (isNode(p) ? textOf(p.name) : ''))
    .filter(Boolean);
}

function walk(scan: Scan, node: TsNode, visit: (n: TsNode) => void): void {
  visit(node);
  scan.ts.forEachChild(node, (child) => walk(scan, child, visit));
}

/** True when a function calls one of its own parameters: it runs a caller's work. */
function callsOwnParameter(scan: Scan, fn: TsNode): boolean {
  const names = new Set(parameterNames(fn));
  if (names.size === 0) return false;
  let found = false;
  walk(scan, fn, (n) => {
    if (found || n.kind !== scan.kinds.CallExpression) return;
    const callee = n.expression;
    if (
      isNode(callee) &&
      callee.kind === scan.kinds.Identifier &&
      names.has(textOf(callee))
    ) {
      found = true;
    }
  });
  return found;
}

type Work = {
  models: string[];
  collections: string[];
  sessionPassedTo: string[];
};

/** What the work inside a transaction touches, as far as this file shows. */
function describeWork(scan: Scan, call: TsNode): Work {
  const k = scan.kinds;
  const models = new Set<string>();
  const collections = new Set<string>();
  const passedTo = new Set<string>();
  const args = Array.isArray(call.arguments) ? call.arguments : [];

  for (const arg of args) {
    if (!isNode(arg)) continue;
    if (arg.kind === k.Identifier) {
      // The work is a function passed by name: its body is somewhere else.
      passedTo.add(textOf(arg));
      continue;
    }
    if (!isFunctionLike(scan, arg)) continue;
    const sessionNames = new Set(['session', ...parameterNames(arg)]);
    walk(scan, arg, (n) => {
      if (n.kind === k.Identifier || n.kind === k.PropertyAccessExpression) {
        const name = n.kind === k.Identifier ? textOf(n) : textOf(n.name);
        if (name.endsWith('Model')) models.add(name);
      }
      if (n.kind !== k.CallExpression) return;
      const name = calleeName(scan, n);
      const callArgs = Array.isArray(n.arguments) ? n.arguments : [];
      if (name === 'collection') {
        const first = callArgs[0];
        if (isNode(first) && typeof first.text === 'string') {
          collections.add(first.text);
        }
        return;
      }
      const handsSession = callArgs.some((raw) => {
        // `session!` and `session as X` are still the session.
        let a = raw;
        while (
          isNode(a) &&
          (a.kind === k.NonNullExpression ||
            a.kind === k.AsExpression ||
            a.kind === k.ParenthesizedExpression) &&
          isNode(a.expression)
        ) {
          a = a.expression;
        }
        if (!isNode(a)) return false;
        if (a.kind === k.Identifier) return sessionNames.has(textOf(a));
        if (a.kind !== k.ObjectLiteralExpression) return false;
        const properties = Array.isArray(a.properties) ? a.properties : [];
        return properties.some(
          (p) => isNode(p) && textOf(p.name) === 'session',
        );
      });
      if (!handsSession) return;
      const callee = isNode(n.expression) ? n.expression.getText() : '';
      // A call on a model is a collection use, already recorded above.
      if (/Model\b/.test(callee) || callee === 'session' || !callee) return;
      passedTo.add(callee.replace(/\s+/g, ' ').slice(0, 80));
    });
  }
  return {
    models: [...models].sort(),
    collections: [...collections].sort(),
    sessionPassedTo: [...passedTo].sort(),
  };
}

function site(
  kind: TransactionSiteKind,
  file: string,
  line: number,
  enclosing: string,
  via: string,
  work: Work,
): TransactionSite {
  return {
    kind,
    file,
    line,
    enclosing,
    via,
    ...work,
    unresolved: work.models.length === 0 && work.collections.length === 0,
  };
}

type ParsedFile = { relative: string; source: TsSourceFile };

type WrapperFound = TransactionWrapper & { isMethod: boolean; node: TsNode };

/** Scan every production file under `apps/api/src`. */
export function scanTransactionSites(
  apiSrc: string = API_SRC,
): TransactionInventory {
  const ts = loadTypeScript();
  const scan: Scan = { ts, kinds: ts.SyntaxKind };
  const lineOf = (file: TsSourceFile, node: TsNode) =>
    file.getLineAndCharacterOfPosition(node.getStart()).line + 1;

  const files: ParsedFile[] = productionFiles(apiSrc).map((full) => ({
    relative: path.relative(apiSrc, full).split(path.sep).join('/'),
    source: ts.createSourceFile(
      full,
      readFileSync(full, 'utf8'),
      ts.ScriptTarget.Latest,
      true,
    ),
  }));

  const sites: TransactionSite[] = [];
  const wrappers: WrapperFound[] = [];

  // Pass 1: every opening call. One inside a function that runs a caller's
  // work makes that function a wrapper.
  for (const { relative, source } of files) {
    walk(scan, source, (node) => {
      const opener = isOpeningCall(scan, node);
      if (!opener) return;
      const declaration = enclosingDeclaration(scan, node);
      const isWrapper =
        declaration !== null && callsOwnParameter(scan, declaration);
      const enclosing = enclosingName(scan, node);
      sites.push(
        site(
          isWrapper ? 'wrapper' : 'opening',
          relative,
          lineOf(source, node),
          enclosing,
          opener,
          describeWork(scan, node),
        ),
      );
      if (!isWrapper || !declaration) return;
      const name = enclosing.split('.').pop() ?? enclosing;
      if (wrappers.some((w) => w.node === declaration)) return;
      wrappers.push({
        name,
        file: relative,
        line: lineOf(source, declaration),
        isMethod: declaration.kind === scan.kinds.MethodDeclaration,
        node: declaration,
      });
    });
  }

  // Pass 2: every call to a wrapper.
  const functionWrappers = new Map<string, WrapperFound>();
  for (const w of wrappers) if (!w.isMethod) functionWrappers.set(w.name, w);
  for (const { relative, source } of files) {
    const methodWrappers = new Set(
      wrappers
        .filter((w) => w.isMethod && w.file === relative)
        .map((w) => w.name),
    );
    walk(scan, source, (node) => {
      if (node.kind !== scan.kinds.CallExpression) return;
      const name = calleeName(scan, node);
      const callee = node.expression;
      const viaThis =
        isNode(callee) &&
        callee.kind === scan.kinds.PropertyAccessExpression &&
        isNode(callee.expression) &&
        callee.expression.kind === scan.kinds.ThisKeyword;
      const viaName = isNode(callee) && callee.kind === scan.kinds.Identifier;
      const isCaller =
        (viaThis && methodWrappers.has(name)) ||
        (viaName && functionWrappers.has(name));
      if (!isCaller) return;
      sites.push(
        site(
          'wrapper-caller',
          relative,
          lineOf(source, node),
          enclosingName(scan, node),
          name,
          describeWork(scan, node),
        ),
      );
    });
  }

  sites.sort((a, b) =>
    a.file === b.file ? a.line - b.line : a.file < b.file ? -1 : 1,
  );
  const count = (kind: TransactionSiteKind) =>
    sites.filter((s) => s.kind === kind).length;
  return {
    definitions: TRANSACTION_SITE_DEFINITIONS,
    counts: {
      opening: count('opening'),
      wrapper: count('wrapper'),
      'wrapper-caller': count('wrapper-caller'),
      unresolved: sites.filter((s) => s.unresolved).length,
    },
    wrappers: wrappers
      .map(({ name, file, line }) => ({ name, file, line }))
      .sort((a, b) =>
        a.file === b.file ? a.line - b.line : a.file < b.file ? -1 : 1,
      ),
    sites,
  };
}

const cell = (values: string[]) =>
  values.length === 0 ? '' : values.map((v) => `\`${v}\``).join(', ');

/** The readable table built from the JSON. */
export function renderTransactionInventoryMarkdown(
  inventory: TransactionInventory,
): string {
  const { counts, definitions, wrappers, sites } = inventory;
  const lines = [
    '# Transaction sites in the API',
    '',
    'Generated by `npm run audit:transaction-inventory -w gogocash-api` from',
    '`apps/api/src/audit/transaction-inventory.ts`. Do not edit by hand: the',
    'spec beside the scan fails when this file or `tx-sites.json` is stale.',
    '',
    '## Counts',
    '',
    '| Kind | Count | Definition |',
    '| --- | --- | --- |',
    `| Opening sites | ${counts.opening} | ${definitions.opening} |`,
    `| Wrappers | ${counts.wrapper} | ${definitions.wrapper} |`,
    `| Wrapper callers | ${counts['wrapper-caller']} | ${definitions['wrapper-caller']} |`,
    `| Unresolved | ${counts.unresolved} | ${definitions.unresolved} |`,
    '',
    '## Wrappers',
    '',
    '| Wrapper | File | Line |',
    '| --- | --- | --- |',
    ...wrappers.map((w) => `| \`${w.name}\` | \`${w.file}\` | ${w.line} |`),
    '',
    '## Sites',
    '',
    '| Kind | File | Line | In | Via | Models | Raw collections | Session passed to |',
    '| --- | --- | --- | --- | --- | --- | --- | --- |',
    ...sites.map(
      (s) =>
        `| ${s.kind}${s.unresolved ? ' (unresolved)' : ''} | \`${s.file}\` | ${s.line} | \`${s.enclosing}\` | \`${s.via}\` | ${cell(s.models)} | ${cell(s.collections)} | ${cell(s.sessionPassedTo)} |`,
    ),
    '',
  ];
  return lines.join('\n');
}

export const TRANSACTION_INVENTORY_JSON_PATH = path.join(
  REPO_ROOT,
  'docs/migration/tx-sites.json',
);
export const TRANSACTION_INVENTORY_MARKDOWN_PATH = path.join(
  REPO_ROOT,
  'docs/migration/tx-sites.md',
);

export function serializeTransactionInventory(
  inventory: TransactionInventory,
): string {
  return `${JSON.stringify(inventory, null, 2)}\n`;
}
