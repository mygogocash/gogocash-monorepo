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
  /** The enclosing method or function, `Class.method` where there is a class. */
  enclosing: string;
  /** What opens the transaction here: the opener's name, or the wrapper called. */
  via: string;
  /**
   * Which one this is among the sites with the same file, enclosing function
   * and `via`, in source order, from 1. Line numbers are left out on purpose:
   * an unrelated edit above a site would make the list stale.
   */
  ordinal: number;
  /** Injected models used inside the work, by their property name. */
  models: string[];
  /** Raw collection names used inside the work. */
  collections: string[];
  /** Other code the session is handed to inside the work. */
  sessionPassedTo: string[];
  /** True when no model and no raw collection is visible in this file. */
  unresolved: boolean;
};

export type TransactionWrapper = {
  name: string;
  file: string;
  /** `private`: called only as `this.name(` in its own file. */
  reach: 'private' | 'public' | 'function';
};

export type TransactionInventory = {
  definitions: Record<TransactionSiteKind | 'unresolved', string>;
  counts: Record<TransactionSiteKind | 'unresolved', number>;
  wrappers: TransactionWrapper[];
  sites: TransactionSite[];
};

const TRANSACTION_SITE_DEFINITIONS: TransactionInventory['definitions'] = {
  opening:
    'A call that opens a transaction itself, outside a wrapper: `.withTransaction(`, `.transaction(` on a store, or `runInTransaction(`.',
  wrapper:
    'A call inside a function that runs the work of its callers in a transaction: the function contains an opening call, or a call to another wrapper, and either calls one of its own parameters or hands one to that call.',
  'wrapper-caller':
    'A call to a wrapper from outside a wrapper. A private method is matched as `this.name(` in its own file; a public method also on another object whose declared type in that file names the class of the wrapper; a plain function by its name in its own file or in a file that imports it.',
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

/**
 * The name of a wrapper: taken from the declaration itself, never from an
 * inner arrow function. `runInOneUnit` returns an object whose `enforced`
 * property holds the transaction call; the wrapper is `runInOneUnit`.
 */
function declarationName(scan: Scan, declaration: TsNode): string {
  const k = scan.kinds;
  if (
    declaration.kind === k.MethodDeclaration ||
    declaration.kind === k.FunctionDeclaration
  ) {
    return textOf(declaration.name);
  }
  return declaration.parent ? textOf(declaration.parent.name) : '';
}

function classNameOf(scan: Scan, node: TsNode): string {
  const k = scan.kinds;
  for (let cur = node.parent; cur; cur = cur.parent) {
    if (cur.kind === k.ClassDeclaration || cur.kind === k.ClassExpression) {
      return textOf(cur.name);
    }
  }
  return '';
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

/**
 * True when a function runs its caller's work inside this call: somewhere in
 * the call's arguments, one of the function's own parameters is called. A
 * parameter called elsewhere in the function (a validator, a logger) is not
 * the transaction's work, so it does not count.
 */
function callsOwnParameterWithin(
  scan: Scan,
  fn: TsNode,
  call: TsNode,
): boolean {
  const names = new Set(parameterNames(fn));
  if (names.size === 0) return false;
  let found = false;
  const args = Array.isArray(call.arguments) ? call.arguments : [];
  for (const arg of args) {
    if (!isNode(arg)) continue;
    walk(scan, arg, (n) => {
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
  }
  return found;
}

type Work = {
  models: string[];
  collections: string[];
  sessionPassedTo: string[];
};

/** `x!`, `x as T` and `(x)` are still `x`. */
function unwrap(scan: Scan, node: TsNode): TsNode {
  const k = scan.kinds;
  let cur = node;
  while (
    (cur.kind === k.NonNullExpression ||
      cur.kind === k.AsExpression ||
      cur.kind === k.ParenthesizedExpression) &&
    isNode(cur.expression)
  ) {
    cur = cur.expression;
  }
  return cur;
}

/** True when an argument is the session, or an object that carries it at any depth. */
function mentionsSession(
  scan: Scan,
  arg: TsNode,
  sessionNames: Set<string>,
): boolean {
  let found = false;
  const visit = (n: TsNode) => {
    if (found || isFunctionLike(scan, n)) return;
    if (n.kind === scan.kinds.Identifier && sessionNames.has(textOf(n))) {
      found = true;
      return;
    }
    scan.ts.forEachChild(n, visit);
  };
  visit(unwrap(scan, arg));
  return found;
}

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
      if (n.kind !== k.CallExpression && n.kind !== k.NewExpression) return;
      const name = calleeName(scan, n);
      const callArgs = (Array.isArray(n.arguments) ? n.arguments : []).filter(
        isNode,
      );
      if (name === 'collection') {
        const first = callArgs[0];
        // A name built at run time cannot be read here: say so, do not drop it.
        const literal =
          first &&
          (first.kind === k.StringLiteral ||
            first.kind === k.NoSubstitutionTemplateLiteral);
        collections.add(literal ? textOf(first) : '(dynamic)');
        return;
      }
      if (!callArgs.some((a) => mentionsSession(scan, a, sessionNames))) return;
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

type ParsedFile = {
  relative: string;
  source: TsSourceFile;
  imports: Set<string>;
  /** Every `name: Type` written in the file, by name. */
  declaredTypes: Map<string, string>;
};

type WrapperFound = TransactionWrapper & { node: TsNode; className: string };

function importedNames(scan: Scan, source: TsSourceFile): Set<string> {
  const names = new Set<string>();
  scan.ts.forEachChild(source, (statement) => {
    if (statement.kind !== scan.kinds.ImportDeclaration) return;
    walk(scan, statement, (n) => {
      if (n.kind === scan.kinds.ImportSpecifier) names.add(textOf(n.name));
    });
  });
  return names;
}

/**
 * The type written beside each name in a file: constructor parameters, class
 * properties, interface members, function parameters and variables. It is what
 * tells `this.fence.withIntegrityMutation(` apart from an unrelated
 * `this.roleModel.create(` when a wrapper has a common name.
 */
function declaredTypes(scan: Scan, source: TsSourceFile): Map<string, string> {
  const k = scan.kinds;
  const types = new Map<string, string>();
  walk(scan, source, (n) => {
    if (
      n.kind !== k.Parameter &&
      n.kind !== k.PropertyDeclaration &&
      n.kind !== k.PropertySignature &&
      n.kind !== k.VariableDeclaration
    ) {
      return;
    }
    const name = textOf(n.name);
    if (!name || !isNode(n.type)) return;
    types.set(name, `${types.get(name) ?? ''} ${n.type.getText()}`);
  });
  return types;
}

function isPrivateMethod(scan: Scan, declaration: TsNode): boolean {
  const modifiers = Array.isArray(declaration.modifiers)
    ? declaration.modifiers
    : [];
  return modifiers.some(
    (m) => isNode(m) && m.kind === scan.kinds.PrivateKeyword,
  );
}

/** True when a call passes a function that takes a parameter named `session`. */
function passesSessionWork(scan: Scan, call: TsNode): boolean {
  const args = Array.isArray(call.arguments) ? call.arguments : [];
  return args.some(
    (a) =>
      isNode(a) &&
      isFunctionLike(scan, a) &&
      parameterNames(a).includes('session'),
  );
}

/** The parameters of a function that are themselves typed as functions. */
function functionTypedParameters(scan: Scan, fn: TsNode): Set<string> {
  const parameters = Array.isArray(fn.parameters) ? fn.parameters : [];
  return new Set(
    parameters
      .filter(
        (p) =>
          isNode(p) &&
          isNode(p.type) &&
          p.type.kind === scan.kinds.FunctionType,
      )
      .map((p) => (isNode(p) ? textOf(p.name) : ''))
      .filter(Boolean),
  );
}

/**
 * True when a function hands its caller's work on to this call: one of its
 * parameters that is typed as a function is an argument here. A plain value
 * passed on (a DTO, an id) does not count.
 */
function handsOwnWork(scan: Scan, fn: TsNode, call: TsNode): boolean {
  const names = functionTypedParameters(scan, fn);
  if (names.size === 0) return false;
  const args = Array.isArray(call.arguments) ? call.arguments : [];
  return args.some(
    (a) =>
      isNode(a) && a.kind === scan.kinds.Identifier && names.has(textOf(a)),
  );
}

/** Scan every production file under `apps/api/src`. */
export function scanTransactionSites(
  apiSrc: string = API_SRC,
): TransactionInventory {
  const ts = loadTypeScript();
  const scan: Scan = { ts, kinds: ts.SyntaxKind };

  const files: ParsedFile[] = productionFiles(apiSrc).map((full) => {
    const source = ts.createSourceFile(
      full,
      readFileSync(full, 'utf8'),
      ts.ScriptTarget.Latest,
      true,
    );
    return {
      relative: path.relative(apiSrc, full).split(path.sep).join('/'),
      source,
      imports: importedNames(scan, source),
      declaredTypes: declaredTypes(scan, source),
    };
  });

  const wrappers = new Map<TsNode, WrapperFound>();

  /** The wrapper this call reaches, by the rules in the definitions, or null. */
  const wrapperCalled = (file: ParsedFile, call: TsNode): string | null => {
    const name = calleeName(scan, call);
    if (!name) return null;
    const callee = call.expression;
    if (!isNode(callee)) return null;
    const viaProperty = callee.kind === scan.kinds.PropertyAccessExpression;
    const viaThis =
      viaProperty &&
      isNode(callee.expression) &&
      callee.expression.kind === scan.kinds.ThisKeyword;
    for (const w of wrappers.values()) {
      if (w.name !== name) continue;
      if (w.reach === 'function') {
        if (viaProperty) continue;
        if (w.file === file.relative || file.imports.has(name)) return name;
      } else if (viaThis) {
        if (w.file === file.relative) return name;
      } else if (viaProperty && w.reach === 'public') {
        // Another object. Its declared type in this file must name the
        // wrapper's class, or an interface the class name starts with
        // (`QuestTaskStateInspector` for `QuestTaskStateInspectorService`).
        // With no declared type at all (a local taken from a call), the
        // argument shape decides: the work passed in takes a `session`.
        const receiver = isNode(callee.expression)
          ? unwrap(scan, callee.expression)
          : null;
        const receiverName = !receiver
          ? ''
          : receiver.kind === scan.kinds.PropertyAccessExpression
            ? textOf(receiver.name)
            : textOf(receiver);
        const type = file.declaredTypes.get(receiverName);
        if (type === undefined) {
          if (passesSessionWork(scan, call)) return name;
          continue;
        }
        const typeNames = type.match(/[A-Za-z_][A-Za-z0-9_]*/g) ?? [];
        if (
          w.className &&
          typeNames.some(
            (n) =>
              n === w.className || (n.length >= 8 && w.className.startsWith(n)),
          )
        ) {
          return name;
        }
      }
    }
    return null;
  };

  // Find the wrappers. A wrapper can hand its work to another wrapper, so
  // repeat until a pass adds none.
  for (let added = true; added;) {
    added = false;
    for (const file of files) {
      walk(scan, file.source, (node) => {
        if (node.kind !== scan.kinds.CallExpression) return;
        if (!isOpeningCall(scan, node) && !wrapperCalled(file, node)) return;
        const declaration = enclosingDeclaration(scan, node);
        if (!declaration || wrappers.has(declaration)) return;
        if (
          !callsOwnParameterWithin(scan, declaration, node) &&
          !handsOwnWork(scan, declaration, node)
        ) {
          return;
        }
        const isMethod = declaration.kind === scan.kinds.MethodDeclaration;
        wrappers.set(declaration, {
          name: declarationName(scan, declaration),
          className: classNameOf(scan, declaration),
          file: file.relative,
          reach: !isMethod
            ? 'function'
            : isPrivateMethod(scan, declaration)
              ? 'private'
              : 'public',
          node: declaration,
        });
        added = true;
      });
    }
  }

  // Record the sites, in source order.
  const sites: TransactionSite[] = [];
  const seen = new Map<string, number>();
  for (const file of files) {
    walk(scan, file.source, (node) => {
      if (node.kind !== scan.kinds.CallExpression) return;
      const opener = isOpeningCall(scan, node);
      const wrapper = opener ? null : wrapperCalled(file, node);
      const via = opener ?? wrapper;
      if (!via) return;
      const declaration = enclosingDeclaration(scan, node);
      const kind: TransactionSiteKind =
        declaration && wrappers.has(declaration)
          ? 'wrapper'
          : opener
            ? 'opening'
            : 'wrapper-caller';
      const enclosing = enclosingName(scan, node);
      const key = `${file.relative}\0${enclosing}\0${via}`;
      const ordinal = (seen.get(key) ?? 0) + 1;
      seen.set(key, ordinal);
      const work = describeWork(scan, node);
      sites.push({
        kind,
        file: file.relative,
        enclosing,
        via,
        ordinal,
        ...work,
        unresolved: work.models.length === 0 && work.collections.length === 0,
      });
    });
  }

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
    wrappers: [...wrappers.values()]
      .map(({ name, file, reach }) => ({ name, file, reach }))
      .sort((a, b) =>
        a.file === b.file
          ? a.name < b.name
            ? -1
            : 1
          : a.file < b.file
            ? -1
            : 1,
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
    'Sites carry no line number, so an edit that only moves code does not make',
    'this list stale. `#` tells apart sites in the same function.',
    '',
    '## Counts',
    '',
    '| Kind | Count | Definition |',
    '| --- | --- | --- |',
    `| Opening sites | ${counts.opening} | ${definitions.opening} |`,
    `| Wrapper sites | ${counts.wrapper} | ${definitions.wrapper} |`,
    `| Wrapper callers | ${counts['wrapper-caller']} | ${definitions['wrapper-caller']} |`,
    `| Unresolved | ${counts.unresolved} | ${definitions.unresolved} |`,
    '',
    `## Wrappers (${wrappers.length})`,
    '',
    '| Wrapper | File | Reach |',
    '| --- | --- | --- |',
    ...wrappers.map((w) => `| \`${w.name}\` | \`${w.file}\` | ${w.reach} |`),
    '',
    '## Sites',
    '',
    '| Kind | File | In | Via | # | Models | Raw collections | Session passed to |',
    '| --- | --- | --- | --- | --- | --- | --- | --- |',
    ...sites.map(
      (s) =>
        `| ${s.kind}${s.unresolved ? ' (unresolved)' : ''} | \`${s.file}\` | \`${s.enclosing}\` | \`${s.via}\` | ${s.ordinal} | ${cell(s.models)} | ${cell(s.collections)} | ${cell(s.sessionPassedTo)} |`,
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
