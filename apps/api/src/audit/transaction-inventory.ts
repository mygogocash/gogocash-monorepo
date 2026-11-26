import {
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

import { listShardSourceFiles } from './inventory-rows';

/**
 * Inventory of every place the API opens a database transaction (#6347, Stage
 * 0 of the Neon move, plan on #2137).
 *
 * The move puts a data-access layer under the API. Every transaction has to
 * cross that layer, and the counts of them disagreed between sources, because
 * a text search for `withTransaction(` misses three other forms. This scan
 * reads the syntax tree instead and writes one shard file per source file.
 * A command rebuilds them: `npm run audit:transaction-inventory -w gogocash-api`.
 * The whole-API page is written only with `--totals`.
 *
 * It finds three kinds of site:
 *
 * - `opening`: a call that opens a transaction itself, including `.run(` on a
 *   receiver typed `TransactionPort` (#6551).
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
    'A call that opens a transaction itself, outside a wrapper: `.withTransaction(`, `.transaction(` on a store, `runInTransaction(`, or `.run(` on a receiver that the file types as `TransactionPort` (#6551): the callback gets a token, and the models are read from the model calls in it and from the same method of the MongoDB adapter of each port it calls with the token.',
  wrapper:
    "A call inside a function that runs the work of its callers in a transaction. The function contains an opening call, or a call to another wrapper, and inside it the caller's work is run: one of its own parameters is called, a member of a parameter is called with the session (a hook such as `input.beforeWrite(session)`), or a parameter is handed on (a function, or the object that carries the hooks). The function can be a method, a function, a `const` arrow, an arrow on an object property, or an arrow that a method returns.",
  'wrapper-caller':
    'A call to a wrapper from outside a wrapper. A private method is matched as `this.name(` in its own file; a public method also on another object whose declared type in that file names the class of the wrapper or the class it extends (a data-access port such as `TransactionPort`), or to which the call passes work that takes a `session`; a plain function by its name, under any import alias or namespace, in its own file or in a file that imports it. A call that hands work taking a `session` to something the scan cannot name (`input.commitFence(...)`) is listed too, with `(session work)` before the callee.',
  unresolved:
    "A site where no model and no raw collection is visible in the transaction's work (the callback, a hook, or a function of the same file passed by name), nor, one step on, in a method or function of the same file that the work hands the session to. `sessionPassedTo` names real destinations only: a call that is given the session; a function passed as the work; `name (work passed in)` for work the enclosing function received as a parameter; and `callee (no session)` for a call the work makes when it never uses the session itself. In a `TransactionPort.run` callback a call on a port with the token is read through the same method of the port's MongoDB adapter (the one `*.mongo.adapter.ts` class that extends the port and imports it from the same file as the service); `Port.method (no adapter found)`, `Port.method (more than one adapter)` and `Port.method (no adapter method found)` say why one is not, and list no models. A receiver is read from its own class or function; one with no declaration there (a call result, an alias, a subclass type) is not followed.",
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

/**
 * The node that is really called: `fn.call(x)`, `fn.bind(x)` and `fn.apply(x)`
 * call `fn`.
 */
function calledNode(scan: Scan, call: TsNode): TsNode | null {
  const callee = call.expression;
  if (!isNode(callee)) return null;
  if (
    callee.kind === scan.kinds.PropertyAccessExpression &&
    ['call', 'bind', 'apply'].includes(textOf(callee.name)) &&
    isNode(callee.expression) &&
    (callee.expression.kind === scan.kinds.PropertyAccessExpression ||
      callee.expression.kind === scan.kinds.Identifier)
  ) {
    return callee.expression;
  }
  return callee;
}

/** The last name of a callee: `a.b.c(` gives `c`, `c(` gives `c`, `a['c'](` gives `c`. */
function calleeName(scan: Scan, call: TsNode): string {
  const callee = calledNode(scan, call);
  if (!callee) return '';
  if (callee.kind === scan.kinds.Identifier) return textOf(callee);
  if (callee.kind === scan.kinds.PropertyAccessExpression) {
    return textOf(callee.name);
  }
  if (
    callee.kind === scan.kinds.ElementAccessExpression &&
    isNode(callee.argumentExpression) &&
    callee.argumentExpression.kind === scan.kinds.StringLiteral
  ) {
    return textOf(callee.argumentExpression);
  }
  return '';
}

function calleeReceiver(scan: Scan, call: TsNode): string {
  const callee = call.expression;
  if (!isNode(callee)) return '';
  if (callee.kind !== scan.kinds.PropertyAccessExpression) return '';
  return isNode(callee.expression) ? callee.expression.getText() : '';
}

/** The type text of member `member` in a written type: a literal, or an interface or alias of the file. */
function memberType(
  scan: Scan,
  file: ParsedFile,
  type: TsNode | undefined,
  member: string,
): string {
  const k = scan.kinds;
  if (!isNode(type)) return '';
  const members = (node: TsNode): TsNode[] =>
    (Array.isArray(node.members) ? node.members : []).filter(isNode);
  const fromMembers = (list: TsNode[]): string => {
    const found = list.find(
      (m) => m.kind === k.PropertySignature && textOf(m.name) === member,
    );
    return found && isNode(found.type) ? found.type.getText() : '';
  };
  if (type.kind === k.TypeLiteral) return fromMembers(members(type));
  if (type.kind !== k.TypeReference) return '';
  const name = textOf((type.typeName as TsNode | undefined) ?? type);
  let found = '';
  walk(scan, file.source, (n) => {
    if (found || textOf(n.name) !== name) return;
    if (n.kind === k.InterfaceDeclaration) found = fromMembers(members(n));
    if (n.kind === k.TypeAliasDeclaration && isNode(n.type)) {
      found = n.type.kind === k.TypeLiteral ? fromMembers(members(n.type)) : '';
    }
  });
  return found;
}

/**
 * The declared type of a call's receiver, read where the receiver is
 * declared and not by name across the file: `this.x` in the enclosing class
 * (a constructor parameter property or a property declaration); `x` in the
 * parameters and typed locals of the enclosing functions and blocks, or a
 * member of a destructured parameter; `deps.x` through the type of `deps`.
 * Empty when no declaration is found (a call result, an alias).
 */
function receiverType(scan: Scan, call: TsNode, file: ParsedFile): string {
  const k = scan.kinds;
  const callee = call.expression;
  if (!isNode(callee) || callee.kind !== k.PropertyAccessExpression) return '';
  const receiver = isNode(callee.expression)
    ? unwrap(scan, callee.expression)
    : null;
  if (!receiver) return '';
  /** The type of a plain name, from its nearest declaration around `from`. */
  const nameType = (from: TsNode, name: string): TsNode | '' | undefined => {
    for (let cur = from.parent; cur; cur = cur.parent) {
      if (isFunctionLike(scan, cur)) {
        for (const p of (Array.isArray(cur.parameters)
          ? cur.parameters
          : []
        ).filter(isNode)) {
          // An untyped parameter has no declared type: '' stops the search.
          if (textOf(p.name) === name) return isNode(p.type) ? p.type : '';
          const elements =
            isNode(p.name) && Array.isArray(p.name.elements)
              ? p.name.elements.filter(isNode)
              : [];
          if (elements.some((e) => textOf(e.name) === name)) {
            return { destructured: p.type, member: name } as unknown as TsNode;
          }
        }
      }
      const statements = Array.isArray(cur.statements)
        ? cur.statements.filter(isNode)
        : [];
      for (const st of statements) {
        const list = isNode(st.declarationList) ? st.declarationList : null;
        for (const d of (Array.isArray(list?.declarations)
          ? list.declarations
          : []
        ).filter(isNode)) {
          // An untyped local has no declared type, and it hides an outer
          // name: '' stops the search.
          if (textOf(d.name) === name) return isNode(d.type) ? d.type : '';
        }
      }
    }
    return undefined;
  };
  const resolve = (from: TsNode, name: string): string => {
    const found = nameType(from, name);
    if (!found) return '';
    const destructured = found as unknown as {
      destructured?: TsNode;
      member?: string;
    };
    if ('member' in destructured && destructured.member) {
      return memberType(scan, file, destructured.destructured, name);
    }
    return isNode(found) ? found.getText() : '';
  };
  if (receiver.kind === k.Identifier) return resolve(call, textOf(receiver));
  if (receiver.kind !== k.PropertyAccessExpression) return '';
  const base = isNode(receiver.expression)
    ? unwrap(scan, receiver.expression)
    : null;
  const member = textOf(receiver.name);
  if (base?.kind === k.ThisKeyword) {
    for (let cur = call.parent; cur; cur = cur.parent) {
      if (cur.kind !== k.ClassDeclaration && cur.kind !== k.ClassExpression) {
        continue;
      }
      for (const m of (Array.isArray(cur.members) ? cur.members : []).filter(
        isNode,
      )) {
        if (m.kind === k.PropertyDeclaration && textOf(m.name) === member) {
          return isNode(m.type) ? m.type.getText() : '';
        }
        if (m.kind !== k.Constructor) continue;
        for (const p of (Array.isArray(m.parameters)
          ? m.parameters
          : []
        ).filter(isNode)) {
          if (
            textOf(p.name) === member &&
            Array.isArray(p.modifiers) &&
            p.modifiers.length > 0
          ) {
            return isNode(p.type) ? p.type.getText() : '';
          }
        }
      }
      return '';
    }
    return '';
  }
  if (base?.kind === k.Identifier) {
    const holder = nameType(call, textOf(base));
    return holder && isNode(holder)
      ? memberType(scan, file, holder, member)
      : '';
  }
  return '';
}

/**
 * Whether a written type is `TransactionPort` itself, alone or with `null` or
 * `undefined`. A type that only contains the name (`Mock<TransactionPort>`,
 * `TransactionPort[]`) is not the port.
 */
function isTransactionPortType(type: string): boolean {
  // A leading bar leaves an empty part, and a type may sit in parentheses.
  const parts = type
    .split('|')
    .map((part) =>
      part
        .trim()
        .replace(/^\((.*)\)$/s, '$1')
        .trim(),
    )
    .filter((part) => part !== '' && part !== 'null' && part !== 'undefined');
  return parts.length === 1 && parts[0] === 'TransactionPort';
}

/**
 * Whether a call is `<port>.run(...)` on a receiver declared as
 * `TransactionPort` (#6551): a constructor parameter, a property, a parameter,
 * or a member of a deps object, read in the receiver's own class or function.
 * A receiver with no such declaration (a call result, `h.port()`, an alias, a
 * subclass type) is not followed.
 */
function isTransactionPortRun(
  scan: Scan,
  node: TsNode,
  file: ParsedFile | undefined,
): boolean {
  return (
    !!file &&
    calleeName(scan, node) === 'run' &&
    isTransactionPortType(receiverType(scan, node, file))
  );
}

function isOpeningCall(
  scan: Scan,
  node: TsNode,
  file?: ParsedFile,
): string | null {
  if (node.kind !== scan.kinds.CallExpression) return null;
  const name = calleeName(scan, node);
  if (OPENER_NAMES.has(name)) return name;
  if (isTransactionPortRun(scan, node, file)) return 'TransactionPort.run';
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
  let inner = '';
  let className = '';
  for (let cur = node.parent; cur; cur = cur.parent) {
    if (!name) {
      if (
        !inner &&
        (cur.kind === k.ArrowFunction || cur.kind === k.FunctionExpression) &&
        cur.parent &&
        cur.parent.kind === k.PropertyAssignment
      ) {
        // An arrow on an object property (`enforced: async () => ...`) is not
        // where a reader looks: keep the method around it, then the property.
        inner = textOf(cur.parent.name);
      } else if (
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
  if (!name && !inner) return '(module)';
  const full = !name ? inner : inner ? `${name} > ${inner}` : name;
  return className ? `${className}.${full}` : full;
}

/**
 * The functions around a node that could be a wrapper, nearest first: an
 * arrow on an object property (`transaction: async (fn) => ...`), an arrow a
 * method returns (`return (commit) => ...`), then the method, function or
 * `const` arrow itself, where the list stops.
 */
function enclosingDeclarations(scan: Scan, node: TsNode): TsNode[] {
  const k = scan.kinds;
  const found: TsNode[] = [];
  for (let cur = node.parent; cur; cur = cur.parent) {
    if (
      cur.kind === k.MethodDeclaration ||
      cur.kind === k.FunctionDeclaration
    ) {
      found.push(cur);
      return found;
    }
    if (
      (cur.kind === k.ArrowFunction || cur.kind === k.FunctionExpression) &&
      cur.parent
    ) {
      if (
        cur.parent.kind === k.VariableDeclaration ||
        cur.parent.kind === k.PropertyDeclaration
      ) {
        found.push(cur);
        return found;
      }
      if (
        cur.parent.kind === k.PropertyAssignment ||
        cur.parent.kind === k.ReturnStatement
      ) {
        found.push(cur);
      }
    }
  }
  return found;
}

/** The method or function a returned arrow belongs to. */
function owningDeclaration(scan: Scan, node: TsNode): TsNode | null {
  const k = scan.kinds;
  for (let cur = node.parent; cur; cur = cur.parent) {
    if (
      cur.kind === k.MethodDeclaration ||
      cur.kind === k.FunctionDeclaration
    ) {
      return cur;
    }
  }
  return null;
}

/**
 * The name of a wrapper: taken from the declaration itself, never from an
 * inner arrow function. `runInOneUnitWithTx` passes an object whose `enforced`
 * property holds the transaction call; the wrapper is `runInOneUnitWithTx`.
 */
function declarationName(scan: Scan, declaration: TsNode): string {
  const k = scan.kinds;
  if (
    declaration.kind === k.MethodDeclaration ||
    declaration.kind === k.FunctionDeclaration
  ) {
    return textOf(declaration.name);
  }
  if (declaration.parent?.kind === k.ReturnStatement) {
    // `return (commit) => ...`: callers know it by the method that returns it.
    const owner = owningDeclaration(scan, declaration);
    return owner ? textOf(owner.name) : '';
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

/**
 * The class a node's class extends (`extends TransactionPort` gives
 * `TransactionPort`): the port a service holds instead of the adapter. A port
 * is an abstract class, so `implements` does not count: a receiver typed as
 * an interface the class implements (`OnModuleInit`) is not its port.
 */
function baseClassNamesOf(scan: Scan, node: TsNode): string[] {
  const k = scan.kinds;
  for (let cur = node.parent; cur; cur = cur.parent) {
    if (cur.kind !== k.ClassDeclaration && cur.kind !== k.ClassExpression) {
      continue;
    }
    const clauses = Array.isArray(cur.heritageClauses)
      ? cur.heritageClauses
      : [];
    return clauses.flatMap((clause) =>
      isNode(clause) &&
      clause.token === k.ExtendsKeyword &&
      Array.isArray(clause.types)
        ? clause.types
            .map((type) => (isNode(type) ? textOf(type.expression) : ''))
            .filter(Boolean)
        : [],
    );
  }
  return [];
}

/**
 * The names a function's parameters bind, by position. A destructured
 * parameter (`({ beforeWrite, id })`) gives every name it binds.
 */
function parameterNameLists(node: TsNode): string[][] {
  const parameters = Array.isArray(node.parameters) ? node.parameters : [];
  return parameters.filter(isNode).map((p) => {
    const direct = textOf(p.name);
    if (direct) return [direct];
    const elements =
      isNode(p.name) && Array.isArray(p.name.elements) ? p.name.elements : [];
    return elements
      .filter(isNode)
      .map((element) => textOf(element.name))
      .filter(Boolean);
  });
}

/**
 * Parameters that are a store, not a carrier of hooks: named as a model or a
 * repository, or typed as one. `walletModel.updateOne(..., { session })` is a
 * write, not the caller's work.
 */
function storeParameters(node: TsNode): Set<string> {
  const parameters = Array.isArray(node.parameters) ? node.parameters : [];
  const stores = new Set<string>();
  for (const p of parameters.filter(isNode)) {
    const name = textOf(p.name);
    const type = isNode(p.type) ? p.type.getText() : '';
    if (
      /(Model|Repository|Repo)$/.test(name) ||
      /^(Model|Collection)\b|Repository\b/.test(type)
    ) {
      stores.add(name);
    }
  }
  return stores;
}

function parameterNames(node: TsNode): string[] {
  return parameterNameLists(node).flat();
}

/** The position of the parameter that binds a name, or -1. */
function parameterPosition(node: TsNode, name: string): number {
  return parameterNameLists(node).findIndex((names) => names.includes(name));
}

function walk(scan: Scan, node: TsNode, visit: (n: TsNode) => void): void {
  visit(node);
  scan.ts.forEachChild(node, (child) => walk(scan, child, visit));
}

/**
 * The names a hook's argument is read as the run's session by: `session`, and
 * the run's token as this scan names one elsewhere (`tx`, `trx`), so a hook
 * handed the token (`input.commit(assets, tx)`, #6402 Part 43) is the
 * caller's work, as one handed the session is.
 */
const HOOK_SESSION_NAMES = new Set(['session', 'tx', 'trx']);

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
): false | 'direct' | Map<string, Set<string>> {
  const names = new Set(parameterNames(fn));
  if (names.size === 0) return false;
  const stores = storeParameters(fn);
  let found: false | 'direct' | Map<string, Set<string>> = false;
  const args = Array.isArray(call.arguments) ? call.arguments : [];
  for (const arg of args) {
    if (!isNode(arg)) continue;
    walk(scan, arg, (n) => {
      if (found === 'direct' || n.kind !== scan.kinds.CallExpression) return;
      const callee = n.expression;
      if (
        isNode(callee) &&
        callee.kind === scan.kinds.Identifier &&
        names.has(textOf(callee))
      ) {
        found = 'direct';
        return;
      }
      // A hook on a parameter object, handed the session:
      // `input.beforeWrite?.(session)`, `options.afterApply(session, outcome)`.
      // The session is what tells a hook from an ordinary method call.
      if (
        isNode(callee) &&
        callee.kind === scan.kinds.PropertyAccessExpression &&
        isNode(callee.expression) &&
        callee.expression.kind === scan.kinds.Identifier &&
        names.has(textOf(callee.expression)) &&
        !stores.has(textOf(callee.expression)) &&
        (Array.isArray(n.arguments) ? n.arguments : []).some(
          (a) => isNode(a) && mentionsSession(scan, a, HOOK_SESSION_NAMES),
        )
      ) {
        if (found === false) found = new Map<string, Set<string>>();
        const parameter = textOf(callee.expression);
        const members = found.get(parameter) ?? new Set<string>();
        members.add(textOf(callee.name));
        found.set(parameter, members);
      }
    });
  }
  return found;
}

/**
 * What a `TransactionPort.run` site needs to follow its token (#6551): the
 * file's declared types, to tell a port from another receiver, and the classes
 * that extend each port in a `*.mongo.adapter.ts` file, to read the models of
 * the method a port call reaches.
 */
type AdapterClass = { cls: TsNode; portPath: string };

type PortContext = {
  file: ParsedFile;
  adapters: Map<string, AdapterClass[]>;
};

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

const STORE_METHODS = new Set([
  'aggregate',
  'bulkWrite',
  'countDocuments',
  'create',
  'deleteMany',
  'deleteOne',
  'distinct',
  'exists',
  'find',
  'findById',
  'findByIdAndDelete',
  'findByIdAndUpdate',
  'findOne',
  'findOneAndDelete',
  'findOneAndReplace',
  'findOneAndUpdate',
  'insertMany',
  'replaceOne',
  'updateMany',
  'updateOne',
]);

/**
 * `this.baselines.updateOne(` names a store even though the field is not
 * called `...Model`: a database method called on a member of `this`.
 */
function storeCalled(scan: Scan, call: TsNode): string {
  const callee = call.expression;
  if (!isNode(callee) || callee.kind !== scan.kinds.PropertyAccessExpression) {
    return '';
  }
  if (!STORE_METHODS.has(textOf(callee.name))) return '';
  const receiver = isNode(callee.expression)
    ? unwrap(scan, callee.expression)
    : null;
  if (
    receiver?.kind === scan.kinds.PropertyAccessExpression &&
    isNode(receiver.expression) &&
    receiver.expression.kind === scan.kinds.ThisKeyword
  ) {
    return textOf(receiver.name);
  }
  return '';
}

/** The models and raw collections named anywhere inside a function. */
function storesIn(
  scan: Scan,
  fn: TsNode,
  models: Set<string>,
  collections: Set<string>,
): void {
  const k = scan.kinds;
  walk(scan, fn, (n) => {
    if (n.kind === k.Identifier || n.kind === k.PropertyAccessExpression) {
      const name = n.kind === k.Identifier ? textOf(n) : textOf(n.name);
      if (name.endsWith('Model')) models.add(name);
    }
    if (n.kind !== k.CallExpression) return;
    const store = storeCalled(scan, n);
    if (store) models.add(store);
    if (calleeName(scan, n) !== 'collection') return;
    const first = (Array.isArray(n.arguments) ? n.arguments : []).find(isNode);
    const literal =
      first &&
      (first.kind === k.StringLiteral ||
        first.kind === k.NoSubstitutionTemplateLiteral);
    collections.add(literal ? textOf(first) : '(dynamic)');
  });
}

/** The expression inside parentheses, `await`, `as` and `!`. */
function unwrapValue(scan: Scan, node: TsNode): TsNode {
  const k = scan.kinds;
  let cur = node;
  while (
    (cur.kind === k.NonNullExpression ||
      cur.kind === k.AsExpression ||
      cur.kind === k.ParenthesizedExpression ||
      cur.kind === k.AwaitExpression) &&
    isNode(cur.expression)
  ) {
    cur = cur.expression;
  }
  return cur;
}

/**
 * Names in a callback that are set from `mongoSessionOf(...)` itself (after
 * parentheses, `await`, `as` and `!`): sessions under another name. A name set
 * from a call that only contains one (`appendRequired(row, mongoSessionOf(tx))`)
 * is not a session. The scope is the callback.
 */
function sessionVariablesIn(scan: Scan, fn: TsNode): string[] {
  const names: string[] = [];
  walk(scan, fn, (n) => {
    if (n.kind !== scan.kinds.VariableDeclaration || !isNode(n.initializer)) {
      return;
    }
    const value = unwrapValue(scan, n.initializer);
    if (
      value.kind === scan.kinds.CallExpression &&
      calleeName(scan, value) === 'mongoSessionOf'
    ) {
      names.push(textOf(n.name));
    }
  });
  return names.filter(Boolean);
}

/**
 * A call to a method of a data-access port (`this.rows.save(id, tx)`): the
 * receiver is typed as a class whose name ends in `Port`, other than the
 * transaction port. With `tokenNames`, the call must also be given the token
 * or the session; with `null`, any such call counts (a helper that was handed
 * the token).
 */
function portMethodCalled(
  scan: Scan,
  call: TsNode,
  file: ParsedFile,
  tokenNames: Set<string> | null,
): { port: string; method: string } | null {
  if (call.kind !== scan.kinds.CallExpression) return null;
  const type = receiverType(scan, call, file);
  const port = (type.match(/[A-Za-z_]\w*/g) ?? []).find(
    (name) => name.endsWith('Port') && name !== 'TransactionPort',
  );
  if (!port) return null;
  const args = (Array.isArray(call.arguments) ? call.arguments : []).filter(
    isNode,
  );
  if (tokenNames && !args.some((a) => mentionsSession(scan, a, tokenNames))) {
    return null;
  }
  return { port, method: calleeName(scan, call) };
}

/**
 * Records a port method the work reaches, and the models of the same method of
 * the port's MongoDB adapter when one is in the repo: a class in a
 * `*.mongo.adapter.ts` file that extends the port. A port with no such class,
 * or an adapter without the method, is said so in the destination.
 */
function followPortMethod(
  scan: Scan,
  reached: { port: string; method: string },
  context: PortContext,
  models: Set<string>,
  collections: Set<string>,
  passedTo: Set<string>,
): void {
  const name = context.file.imports.get(reached.port) ?? reached.port;
  const label = `${name}.${reached.method}`;
  // The adapter must extend the port that this file imports: the same name
  // from the same file. A same-named port elsewhere is another port.
  const servicePath = context.file.importPaths.get(reached.port) ?? '';
  const classes = (context.adapters.get(name) ?? []).filter(
    (a) => servicePath !== '' && a.portPath === servicePath,
  );
  if (classes.length === 0) {
    passedTo.add(`${label} (no adapter found)`);
    return;
  }
  if (classes.length > 1) {
    passedTo.add(`${label} (more than one adapter)`);
    return;
  }
  const methods: TsNode[] = [];
  walk(scan, classes[0].cls, (n) => {
    if (
      n.kind === scan.kinds.MethodDeclaration &&
      textOf(n.name) === reached.method
    ) {
      methods.push(n);
    }
  });
  passedTo.add(
    methods.length === 0 ? `${label} (no adapter method found)` : label,
  );
  for (const method of methods) storesIn(scan, method, models, collections);
}

/**
 * What the work inside a transaction touches, as far as this file shows: the
 * callback itself, and one step on, a method or function of the same file
 * that the callback hands the session to.
 */
function describeWork(
  scan: Scan,
  call: TsNode,
  localFunctions: Map<string, TsNode[]>,
  port?: PortContext,
): Work {
  const k = scan.kinds;
  const models = new Set<string>();
  const collections = new Set<string>();
  const passedTo = new Set<string>();
  const direct = (Array.isArray(call.arguments) ? call.arguments : []).filter(
    isNode,
  );
  // `fence(id, quest)(persist)`: the work is handed to what this call
  // returns, so the arguments of the call around it are the work too.
  const outer = call.parent;
  if (
    outer?.kind === k.CallExpression &&
    outer.expression === call &&
    Array.isArray(outer.arguments)
  ) {
    direct.push(...outer.arguments.filter(isNode));
  }
  // `const fence = cond ? makeFence(...) : other; ... fence(persist)`: the
  // work is handed to the variable later, in the same function.
  direct.push(...argumentsGivenToVariableOf(scan, call));

  /**
   * The functions an expression stands for: itself, either arm of
   * `a ? f : g`, or a function of this file passed by name.
   */
  const functionsOf = (node: TsNode): TsNode[] => {
    const value = unwrap(scan, node);
    if (isFunctionLike(scan, value)) return [value];
    if (value.kind === k.ConditionalExpression) {
      return [value.whenTrue, value.whenFalse]
        .filter(isNode)
        .flatMap(functionsOf);
    }
    const name =
      value.kind === k.Identifier
        ? textOf(value)
        : value.kind === k.PropertyAccessExpression &&
            isNode(value.expression) &&
            value.expression.kind === k.ThisKeyword
          ? textOf(value.name)
          : '';
    return (name && localFunctions.get(name)) || [];
  };

  const work: TsNode[] = [];
  for (const arg of direct) {
    if (arg.kind === k.ObjectLiteralExpression) {
      // Hooks arrive as the members of an object argument:
      // `{ beforeWrite: async (session) => ... }`. They are the work too.
      for (const property of (Array.isArray(arg.properties)
        ? arg.properties
        : []
      ).filter(isNode)) {
        if (property.kind === k.MethodDeclaration) work.push(property);
        else if (
          property.kind === k.ShorthandPropertyAssignment &&
          isNode(property.name)
        ) {
          work.push(...functionsOf(property.name));
        } else if (isNode(property.initializer)) {
          work.push(...functionsOf(property.initializer));
        }
      }
      continue;
    }
    const found = functionsOf(arg);
    work.push(...found);
    if (found.length > 0 && !isFunctionLike(scan, unwrap(scan, arg))) {
      // Work passed by name: say which function of this file it is.
      passedTo.add(arg.getText().replace(/\s+/g, '').slice(0, 80));
    } else if (found.length === 0 && arg.kind === k.Identifier) {
      // A name that is no function of this file. It is the caller's work
      // only when a function around this call takes it as a function.
      if (takenAsFunctionParameter(scan, call, textOf(arg))) {
        passedTo.add(`${textOf(arg)} (work passed in)`);
      }
    }
  }

  for (const fn of new Set(work)) {
    // Only a parameter that is named as a session is one: `(state, session)`,
    // `(tx)`. A callback's other parameters are data.
    const sessionNames = new Set([
      'session',
      ...parameterNames(fn).filter((name) => /session|^tx$|^trx$/i.test(name)),
      // The callback of `TransactionPort.run` gets the token, named as the
      // author likes. A name set from `mongoSessionOf(...)` is a session too.
      ...(port ? parameterNames(fn).slice(0, 1) : []),
      ...sessionVariablesIn(scan, fn),
    ]);
    let usesSession = false;
    const calls: string[] = [];
    walk(scan, fn, (n) => {
      if (n.kind === k.Identifier || n.kind === k.PropertyAccessExpression) {
        const name = n.kind === k.Identifier ? textOf(n) : textOf(n.name);
        if (name.endsWith('Model')) models.add(name);
        if (n.kind === k.Identifier && sessionNames.has(name)) {
          usesSession = true;
        }
      }
      if (n.kind !== k.CallExpression && n.kind !== k.NewExpression) return;
      const store = storeCalled(scan, n);
      if (store) models.add(store);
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
      const reached =
        port && portMethodCalled(scan, n, port.file, sessionNames);
      if (port && reached) {
        followPortMethod(scan, reached, port, models, collections, passedTo);
        return;
      }
      const callee = isNode(n.expression)
        ? n.expression.getText().replace(/\s+/g, '').slice(0, 80)
        : '';
      // A call on a model is a collection use, already recorded above. A
      // built-in (`Boolean(session)`, `Promise.all`) is not a destination.
      if (
        /Model\b/.test(callee) ||
        callee === 'session' ||
        // `mongoSessionOf(tx)` turns a token into a session: a conversion, not
        // a place the session goes.
        callee === 'mongoSessionOf' ||
        !callee ||
        store ||
        BUILT_INS.has(callee.split('.')[0]) ||
        // `query.session(session)` binds a query, and a call chained on
        // `.collection(...)` is that collection's use: neither is a hand-on.
        callee.endsWith('.session') ||
        /\.collection[<(]/.test(callee)
      ) {
        return;
      }
      if (callArgs.some((a) => mentionsSession(scan, a, sessionNames))) {
        passedTo.add(callee);
      } else if (
        /^this\.\w+\.\w+$/.test(callee) ||
        localFunctions.has(callee)
      ) {
        // A call on another service, or to a function of this file, made
        // inside the work without the session.
        calls.push(callee);
      }
    });
    if (!usesSession) {
      // Work that never touches the session still runs inside the
      // transaction. Say what it calls, so a reader can follow it.
      for (const callee of calls) passedTo.add(`${callee} (no session)`);
    }
  }
  // A copy: following a helper adds port methods to `passedTo`.
  const handedOn = [...passedTo];
  for (const callee of handedOn) {
    const local = /^(?:this\.)?([A-Za-z_$][\w$]*)(?: \(no session\))?$/.exec(
      callee,
    )?.[1];
    for (const fn of (local && localFunctions.get(local)) || []) {
      storesIn(scan, fn, models, collections);
      if (!port) continue;
      // A helper that was given the token calls port methods with it.
      walk(scan, fn, (n) => {
        const reached = portMethodCalled(scan, n, port.file, null);
        if (reached) {
          followPortMethod(scan, reached, port, models, collections, passedTo);
        }
      });
    }
  }
  if (models.size === 0 && collections.size === 0 && passedTo.size === 0) {
    // Nothing the call passes touches a store or hands the session on: what
    // runs in the transaction is the wrapper's own work, in its file.
    passedTo.add(
      port
        ? '(no model or port method reached in the callback)'
        : "(the wrapper's own work)",
    );
  }
  return {
    models: [...models].sort(),
    collections: [...collections].sort(),
    sessionPassedTo: [...passedTo].sort(),
  };
}

const BUILT_INS = new Set([
  'Array',
  'Boolean',
  'Date',
  'JSON',
  'Number',
  'Object',
  'Promise',
  'String',
]);

/**
 * When a call is the value a variable is declared with (directly, or as an
 * arm of `a ? x : y`), the arguments later given to that variable in the same
 * function: `const fence = makeFence(); await fence(persist);` gives `persist`.
 */
function argumentsGivenToVariableOf(scan: Scan, call: TsNode): TsNode[] {
  const k = scan.kinds;
  let cur: TsNode | undefined = call.parent;
  while (
    cur &&
    (cur.kind === k.ConditionalExpression ||
      cur.kind === k.ParenthesizedExpression ||
      cur.kind === k.AwaitExpression)
  ) {
    cur = cur.parent;
  }
  if (cur?.kind !== k.VariableDeclaration) return [];
  const name = textOf(cur.name);
  let scope: TsNode | undefined = cur.parent;
  while (scope && !isFunctionLike(scan, scope)) scope = scope.parent;
  if (!name || !scope) return [];
  const given: TsNode[] = [];
  walk(scan, scope, (n) => {
    if (
      n.kind === k.CallExpression &&
      isNode(n.expression) &&
      n.expression.kind === k.Identifier &&
      textOf(n.expression) === name &&
      Array.isArray(n.arguments)
    ) {
      given.push(...n.arguments.filter(isNode));
    }
  });
  return given;
}

/** True when a function around a node takes `name` as a parameter typed as a function. */
function takenAsFunctionParameter(
  scan: Scan,
  node: TsNode,
  name: string,
): boolean {
  for (let cur = node.parent; cur; cur = cur.parent) {
    if (
      isFunctionLike(scan, cur) &&
      functionTypedParameters(scan, cur).has(name)
    ) {
      return true;
    }
  }
  return false;
}

type ParsedFile = {
  relative: string;
  source: TsSourceFile;
  /** Imported names: the local name, and the name it has where it is declared. */
  imports: Map<string, string>;
  /** `import * as name` names. */
  namespaces: Set<string>;
  /** Imported name to the repo path (under `apps/api/src`, no extension) it comes from; empty for a package. */
  importPaths: Map<string, string>;
  /** The methods, functions and `const` arrows declared in the file, by name. */
  localFunctions: Map<string, TsNode[]>;
  /** Every `name: Type` written in the file, by name. */
  declaredTypes: Map<string, string>;
};

type WrapperFound = TransactionWrapper & {
  node: TsNode;
  className: string;
  /** The class that class extends: the port it stands behind. */
  baseClassNames: string[];
  /**
   * The positions of the parameters that carry the caller's work as a member
   * (`input.beforeWrite`). Empty for a wrapper that takes the work itself.
   */
  hookAt: number[];
  /** The names of those members: `beforeWrite`, `commit`. */
  hookNames: string[];
  /** An arrow on an object property, called as a member of that object. */
  onProperty: boolean;
};

function importedNames(
  scan: Scan,
  source: TsSourceFile,
): { names: Map<string, string>; namespaces: Set<string> } {
  const names = new Map<string, string>();
  const namespaces = new Set<string>();
  scan.ts.forEachChild(source, (statement) => {
    if (statement.kind !== scan.kinds.ImportDeclaration) return;
    walk(scan, statement, (n) => {
      if (n.kind === scan.kinds.ImportSpecifier) {
        // `import { a as b }`: `name` is b, `propertyName` is a.
        names.set(textOf(n.name), textOf(n.propertyName) || textOf(n.name));
      }
      if (n.kind === scan.kinds.NamespaceImport) namespaces.add(textOf(n.name));
    });
  });
  return { names, namespaces };
}

/** Each imported name and the file it is imported from, as a path under `apps/api/src` without extension. */
function importPathsOf(
  scan: Scan,
  source: TsSourceFile,
  relative: string,
): Map<string, string> {
  const paths = new Map<string, string>();
  scan.ts.forEachChild(source, (statement) => {
    if (statement.kind !== scan.kinds.ImportDeclaration) return;
    const spec = textOf(statement.moduleSpecifier);
    const target = spec.startsWith('.')
      ? path.posix.join(path.posix.dirname(relative), spec)
      : spec.startsWith('src/')
        ? spec.slice(4)
        : '';
    walk(scan, statement, (n) => {
      if (n.kind === scan.kinds.ImportSpecifier) {
        paths.set(textOf(n.name), target.replace(/\.ts$/, ''));
      }
    });
  });
  return paths;
}

function localFunctionsOf(
  scan: Scan,
  source: TsSourceFile,
): Map<string, TsNode[]> {
  const k = scan.kinds;
  const found = new Map<string, TsNode[]>();
  walk(scan, source, (n) => {
    let name = '';
    if (n.kind === k.MethodDeclaration || n.kind === k.FunctionDeclaration) {
      name = textOf(n.name);
    } else if (
      (n.kind === k.ArrowFunction || n.kind === k.FunctionExpression) &&
      n.parent?.kind === k.VariableDeclaration
    ) {
      name = textOf(n.parent.name);
    }
    if (name) found.set(name, [...(found.get(name) ?? []), n]);
  });
  return found;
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
    const imported = importedNames(scan, source);
    return {
      relative: path.relative(apiSrc, full).split(path.sep).join('/'),
      source,
      imports: imported.names,
      namespaces: imported.namespaces,
      importPaths: importPathsOf(
        scan,
        source,
        path.relative(apiSrc, full).split(path.sep).join('/'),
      ),
      localFunctions: localFunctionsOf(scan, source),
      declaredTypes: declaredTypes(scan, source),
    };
  });

  // The MongoDB adapter classes by the port they extend (#6551): a class that
  // extends `<Name>Port` in a `*.mongo.adapter.ts` file, with the file the
  // port is imported from (or the adapter's own file when it declares it).
  const adapters = new Map<string, AdapterClass[]>();
  for (const file of files) {
    if (!file.relative.endsWith('.mongo.adapter.ts')) continue;
    walk(scan, file.source, (n) => {
      if (n.kind !== scan.kinds.ClassDeclaration) return;
      const clauses = Array.isArray(n.heritageClauses) ? n.heritageClauses : [];
      for (const clause of clauses.filter(isNode)) {
        if (clause.token !== scan.kinds.ExtendsKeyword) continue;
        for (const type of Array.isArray(clause.types) ? clause.types : []) {
          const local = isNode(type) ? textOf(type.expression) : '';
          if (!local) continue;
          const name = file.imports.get(local) ?? local;
          const portPath = file.importPaths.get(local) ?? '';
          adapters.set(name, [
            ...(adapters.get(name) ?? []),
            { cls: n, portPath },
          ]);
        }
      }
    });
  }

  const wrappers = new Map<TsNode, WrapperFound>();

  /** The wrapper this call reaches, by the rules in the definitions, or null. */
  const wrapperFor = (file: ParsedFile, call: TsNode): WrapperFound | null => {
    const written = calleeName(scan, call);
    if (!written) return null;
    const callee = calledNode(scan, call);
    if (!callee) return null;
    const viaProperty = callee.kind === scan.kinds.PropertyAccessExpression;
    // `import { runInOneUnitWithTx as oneUnit }`: the wrapper is
    // `runInOneUnitWithTx`.
    const name = viaProperty ? written : (file.imports.get(written) ?? written);
    const viaNamespace =
      viaProperty &&
      isNode(callee.expression) &&
      callee.expression.kind === scan.kinds.Identifier &&
      file.namespaces.has(textOf(callee.expression));
    const viaThis =
      viaProperty &&
      isNode(callee.expression) &&
      callee.expression.kind === scan.kinds.ThisKeyword;
    for (const w of wrappers.values()) {
      if (w.name !== name) continue;
      if (w.onProperty) {
        // An arrow kept on an object (`{ run: async (work) => ... }`): it is
        // called as a member, and the work passed in takes a `session`.
        if (viaProperty && passesSessionWork(scan, call)) return w;
        continue;
      }
      if (w.reach === 'function') {
        if (viaNamespace) return w;
        if (viaProperty) continue;
        if (w.file === file.relative || file.imports.has(written)) return w;
      } else if (viaThis) {
        if (w.file === file.relative) return w;
      } else if (viaProperty && w.reach === 'public') {
        // Another object. Its declared type in this file must name the
        // wrapper's class, the class it extends (the port, such as
        // `TransactionPort` for `MongoTransactionAdapter`), or an
        // interface the class name starts with (`QuestTaskStateInspector`
        // for `QuestTaskStateInspectorService`).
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
        const type =
          receiverType(scan, call, file) ||
          file.declaredTypes.get(receiverName);
        if (type === undefined) {
          if (passesSessionWork(scan, call)) return w;
          continue;
        }
        const typeNames = type.match(/[A-Za-z_][A-Za-z0-9_]*/g) ?? [];
        if (
          w.className &&
          typeNames.some(
            (n) =>
              n === w.className ||
              w.baseClassNames.includes(n) ||
              (n.length >= 8 && w.className.startsWith(n)),
          )
        ) {
          return w;
        }
        // A type that names neither (an interface such as `MutationFence`):
        // the work passed in still tells. It takes a `session`.
        if (passesSessionWork(scan, call)) return w;
      }
    }
    return null;
  };
  const wrapperCalled = (file: ParsedFile, call: TsNode): string | null =>
    wrapperFor(file, call)?.name ?? null;

  /**
   * What a function passes on to a hook wrapper, in the place where that
   * wrapper expects its hooks: the positions of its own parameters that carry
   * them, and the names of the hooks.
   *
   * Three forms count: the hook object itself (`inner(input)`), a member of a
   * parameter (`inner(input.hooks)`), and a new object in which a member that
   * the wrapper calls is taken from a parameter
   * (`inner({ afterApply: release.afterApply })`). Other members of such an
   * object are plain data and do not count.
   */
  const handsParameterToHook = (
    file: ParsedFile,
    fn: TsNode,
    call: TsNode,
  ): { positions: number[]; names: string[] } => {
    const callee = wrapperFor(file, call);
    const none = { positions: [], names: [] };
    if (!callee || callee.hookAt.length === 0) return none;
    const args = Array.isArray(call.arguments) ? call.arguments : [];
    const k = scan.kinds;
    const positions = new Set<number>();
    const names = new Set<string>();
    /** `x` or `x.member`, where `x` is one of fn's own parameters. */
    const own = (node: TsNode): { position: number; member: string } => {
      const value = unwrap(scan, node);
      if (value.kind === k.Identifier) {
        return { position: parameterPosition(fn, textOf(value)), member: '' };
      }
      if (
        value.kind === k.PropertyAccessExpression &&
        isNode(value.expression) &&
        value.expression.kind === k.Identifier
      ) {
        return {
          position: parameterPosition(fn, textOf(value.expression)),
          member: textOf(value.name),
        };
      }
      return { position: -1, member: '' };
    };
    for (const hookPosition of callee.hookAt) {
      const arg = args[hookPosition];
      if (!isNode(arg)) continue;
      if (arg.kind !== k.ObjectLiteralExpression) {
        const { position } = own(arg);
        if (position >= 0) {
          positions.add(position);
          callee.hookNames.forEach((name) => names.add(name));
        }
        continue;
      }
      for (const property of (Array.isArray(arg.properties)
        ? arg.properties
        : []
      ).filter(isNode)) {
        if (property.kind === k.SpreadAssignment) {
          const { position } = isNode(property.expression)
            ? own(property.expression)
            : { position: -1 };
          if (position >= 0) {
            positions.add(position);
            callee.hookNames.forEach((name) => names.add(name));
          }
          continue;
        }
        if (!callee.hookNames.includes(textOf(property.name))) continue;
        const value =
          property.kind === k.ShorthandPropertyAssignment
            ? property.name
            : property.initializer;
        if (!isNode(value)) continue;
        const { position, member } = own(value);
        if (position < 0) continue;
        positions.add(position);
        // `release.afterApply`: callers pass `afterApply` on that parameter.
        if (member) names.add(member);
      }
    }
    return {
      positions: [...positions].sort((a, b) => a - b),
      names: [...names].sort(),
    };
  };
  const insideWrapper = (node: TsNode): boolean => {
    for (let cur = node.parent; cur; cur = cur.parent) {
      if (wrappers.has(cur)) return true;
    }
    return false;
  };

  // Find the wrappers. A wrapper can hand its work to another wrapper, so
  // repeat until a pass adds none.
  for (let added = true; added;) {
    added = false;
    for (const file of files) {
      walk(scan, file.source, (node) => {
        if (node.kind !== scan.kinds.CallExpression) return;
        if (!isOpeningCall(scan, node, file) && !wrapperCalled(file, node)) {
          return;
        }
        for (const declaration of enclosingDeclarations(scan, node)) {
          if (wrappers.has(declaration)) return;
          const calls = callsOwnParameterWithin(scan, declaration, node);
          const handsOn = handsParameterToHook(file, declaration, node);
          if (
            !calls &&
            !handsOwnWork(scan, declaration, node) &&
            handsOn.positions.length === 0
          ) {
            continue;
          }
          // An arrow a method returns is reached through that method.
          const reached =
            declaration.parent?.kind === scan.kinds.ReturnStatement
              ? (owningDeclaration(scan, declaration) ?? declaration)
              : declaration;
          // A class property that holds an arrow is called like a method.
          const classProperty =
            reached.parent?.kind === scan.kinds.PropertyDeclaration
              ? reached.parent
              : null;
          const isMethod =
            reached.kind === scan.kinds.MethodDeclaration || !!classProperty;
          wrappers.set(declaration, {
            name: declarationName(scan, declaration),
            className: classNameOf(scan, declaration),
            baseClassNames: baseClassNamesOf(scan, declaration),
            file: file.relative,
            reach: !isMethod
              ? 'function'
              : isPrivateMethod(scan, classProperty ?? reached)
                ? 'private'
                : 'public',
            node: declaration,
            onProperty:
              declaration.parent?.kind === scan.kinds.PropertyAssignment,
            hookAt:
              calls instanceof Map
                ? [...calls.keys()].map((name) =>
                    parameterPosition(declaration, name),
                  )
                : calls === 'direct'
                  ? []
                  : handsOn.positions,
            hookNames:
              calls instanceof Map
                ? [
                    ...new Set([...calls.values()].flatMap((m) => [...m])),
                  ].sort()
                : calls === 'direct'
                  ? []
                  : handsOn.names,
          });
          added = true;
          return;
        }
      });
    }
  }

  // Record the sites, in source order.
  const sites: TransactionSite[] = [];
  const seen = new Map<string, number>();
  for (const file of files) {
    walk(scan, file.source, (node) => {
      if (node.kind !== scan.kinds.CallExpression) return;
      const opener = isOpeningCall(scan, node, file);
      const wrapper = opener ? null : wrapperCalled(file, node);
      // Work that takes a `session`, handed to something this scan cannot
      // name as a wrapper (a fence passed in as `input.commitFence`): the
      // work still runs in a transaction, so the call is listed.
      // `this.fence(id)(work)`: the inner call is the row, and it reads the
      // work from the outer call. A second row here would count it twice.
      const innerIsWrapper =
        isNode(node.expression) &&
        node.expression.kind === scan.kinds.CallExpression &&
        !!wrapperCalled(file, node.expression);
      const handedOn =
        !opener && !wrapper && !innerIsWrapper && passesSessionWork(scan, node)
          ? `(session work) ${(isNode(node.expression) ? node.expression.getText() : '').replace(/\s+/g, ' ').slice(0, 60)}`
          : null;
      const via = opener ?? wrapper ?? handedOn;
      if (!via) return;
      const kind: TransactionSiteKind = insideWrapper(node)
        ? 'wrapper'
        : opener
          ? 'opening'
          : 'wrapper-caller';
      const enclosing = enclosingName(scan, node);
      const key = `${file.relative}\0${enclosing}\0${via}`;
      const ordinal = (seen.get(key) ?? 0) + 1;
      seen.set(key, ordinal);
      const work = describeWork(
        scan,
        node,
        file.localFunctions,
        opener === 'TransactionPort.run' ? { file, adapters } : undefined,
      );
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

/** The readable table built from the scan. Written only with `--totals`. */
function renderTransactionInventoryMarkdown(
  inventory: TransactionInventory,
): string {
  const { counts, definitions, wrappers, sites } = inventory;
  const lines = [
    '# Transaction sites in the API',
    '',
    'Generated by `npm run audit:transaction-inventory -w gogocash-api -- --totals` (#6347). Do not edit by hand. This page is refreshed with `--totals` by whoever ends a merge batch, and may be behind the shard files under `docs/migration/tx-sites/`, which every Part regenerates and a test checks. For current numbers at any commit, run `--totals` locally. The same totals are in `tx-sites.json`.',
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
/** One JSON file per source file that has a wrapper or a site. */
export const TRANSACTION_INVENTORY_SHARDS_DIR = path.join(
  REPO_ROOT,
  'docs/migration/tx-sites',
);

export type TransactionInventoryShard = {
  file: string;
  wrappers: TransactionWrapper[];
  sites: TransactionSite[];
};

/**
 * One shard per source file that has a wrapper or a site. Wrappers stay in
 * the scan's order (file, then name). Sites stay in source order. The file
 * list is sorted by code unit, so a second run writes the same bytes.
 */
export function transactionInventoryShards(
  inventory: TransactionInventory,
): TransactionInventoryShard[] {
  const files = new Set<string>();
  for (const wrapper of inventory.wrappers) files.add(wrapper.file);
  for (const site of inventory.sites) files.add(site.file);
  return [...files]
    .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
    .map((file) => ({
      file,
      wrappers: inventory.wrappers.filter((wrapper) => wrapper.file === file),
      sites: inventory.sites.filter((site) => site.file === file),
    }));
}

export function serializeTransactionInventoryShard(
  shard: TransactionInventoryShard,
): string {
  return `${JSON.stringify(
    { file: shard.file, wrappers: shard.wrappers, sites: shard.sites },
    null,
    2,
  )}\n`;
}

/** The shard path for one source file. Refuses a path that leaves the shard directory. */
export function transactionInventoryShardPath(
  file: string,
  dir: string = TRANSACTION_INVENTORY_SHARDS_DIR,
): string {
  if (
    file.length === 0 ||
    file.startsWith('/') ||
    file.split('/').includes('..') ||
    file.includes('\\')
  ) {
    throw new Error(
      `transaction inventory shard path is not a source file: ${file}`,
    );
  }
  return path.join(dir, `${file}.json`);
}

/** The whole-API snapshot (`definitions`, `counts`, wrappers and sites). Written only with `--totals`. */
function serializeTransactionInventory(
  inventory: TransactionInventory,
): string {
  return `${JSON.stringify(inventory, null, 2)}\n`;
}

/**
 * The two whole-API files a `--totals` run writes besides the shards (#6979):
 * `tx-sites.json`, then `tx-sites.md`. The generator script writes exactly
 * this list, so which files a `--totals` run writes, and with which text, is
 * decided here, in code the spec runs, and not in the script.
 */
export function transactionInventoryTotalsFiles(
  inventory: TransactionInventory,
): { path: string; text: string }[] {
  return [
    {
      path: TRANSACTION_INVENTORY_JSON_PATH,
      text: serializeTransactionInventory(inventory),
    },
    {
      path: TRANSACTION_INVENTORY_MARKDOWN_PATH,
      text: renderTransactionInventoryMarkdown(inventory),
    },
  ];
}

/**
 * The files a run of `npm run audit:transaction-inventory -w gogocash-api`
 * writes (#6979). The plain command writes one shard per source file. `totals`
 * adds `tx-sites.json` and `tx-sites.md`, which hold whole-API numbers.
 * The shards go under `dir`; the two whole-API files keep their paths.
 */
export function transactionInventoryFilesToWrite(
  inventory: TransactionInventory,
  totals: boolean,
  dir: string = TRANSACTION_INVENTORY_SHARDS_DIR,
): { path: string; text: string }[] {
  const files = transactionInventoryShards(inventory).map((shard) => ({
    path: transactionInventoryShardPath(shard.file, dir),
    text: serializeTransactionInventoryShard(shard),
  }));
  if (!totals) return files;
  return [...files, ...transactionInventoryTotalsFiles(inventory)];
}

/** Shard files on disk whose source file no longer has a wrapper or a site. */
export function transactionInventoryShardsToDelete(
  onDisk: readonly string[],
  inventory: TransactionInventory,
): string[] {
  const keep = new Set(
    transactionInventoryShards(inventory).map((shard) => shard.file),
  );
  return onDisk.filter((file) => !keep.has(file));
}

/**
 * The shard half of a plain run (#6979): writes one shard per source file
 * under `dir`, then deletes the shard of a source file that has no wrapper
 * and no site any more. Returns the number of shard files written.
 *
 * Nothing is written before the whole folder is listed. `mkdirSync` and
 * `writeFileSync` follow a symbolic link, so a symbolic link at `dir` or
 * anywhere under it throws first, and no write follows a link out of the
 * folder. A missing `dir` is an empty folder: the writes create it. The link
 * check before each delete runs after the listing has refused every link it
 * met, so it only stops a link made while the run writes.
 */
export function writeTransactionInventoryShards(
  inventory: TransactionInventory,
  dir: string = TRANSACTION_INVENTORY_SHARDS_DIR,
): number {
  if (lstatSync(dir, { throwIfNoEntry: false })?.isSymbolicLink()) {
    throw new Error(`refusing a symbolic link: ${dir}`);
  }
  const onDisk = listShardSourceFiles(dir);
  const files = transactionInventoryFilesToWrite(inventory, false, dir);
  for (const file of files) {
    mkdirSync(path.dirname(file.path), { recursive: true });
    writeFileSync(file.path, file.text);
  }
  for (const file of transactionInventoryShardsToDelete(onDisk, inventory)) {
    const full = transactionInventoryShardPath(file, dir);
    if (lstatSync(full).isSymbolicLink()) {
      throw new Error(`refusing a symbolic link: ${full}`);
    }
    unlinkSync(full);
  }
  return files.length;
}
