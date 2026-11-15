import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

import {
  TRANSACTION_OPENER_NAMES,
  listProductionFiles,
  withoutComments,
} from './outbound-call-inventory';

/**
 * Which GET and HEAD handlers can write (#6406, Part 2).
 *
 * The write freeze refuses every method that is not a read, so a GET that
 * writes slips past it. This scan reads the syntax tree of every production
 * file, finds each controller method decorated `@Get` or `@Head`, and follows
 * calls by name from it until it meets a function whose own text holds a
 * model write or opens a transaction. It reads the tree and runs no type
 * check, so a call is matched by name, with the rules of
 * `outbound-call-reach.ts`:
 *
 * - `this.x(`: a method named `x` in the same file.
 * - `x(`: a function named `x` in the same file, or one the file imports.
 * - `other.x(` and `this.other.x(`: a method `x` of a class that the type
 *   written for `other` in that file names. A receiver with no written type
 *   is not followed.
 *
 * Limits, stated plainly. It follows at most `GET_WRITER_MAX_DEPTH` (6) calls
 * deep. `scanRequestPathWriters` runs the same walk from every `canActivate`,
 * `intercept` and `use` method, to find writes that happen on a GET before the
 * handler runs; it does not know which routes a guard covers (the spec reads
 * that from the route inventory). It can report a path that cannot happen (two methods share a name, a
 * `.create(` on something that is not a model). It can miss a write that is
 * reached through a callback kept in a variable, an event emitter, a queue, a
 * call on a receiver with no written type, a dynamic `model[method](`, or a
 * raw driver call that is not one of the names below. The classification
 * table in the spec decides: every route found here must be in it.
 *
 * Named sinks. Two writes happen through objects the scan cannot follow, so
 * they are named instead of followed. A named sink is a function name (or a
 * method name) that the scan counts as a write wherever it is called, with a
 * fixed kind:
 *
 * - The FX seam (`FX_SEAM_SINKS`, kind `fx snapshot`): the exchange-rate
 *   functions of `utils/helper.ts`, which can save a rate snapshot, record rate
 *   source health and raise an ops alert through hooks registered at start-up
 *   (`configureFxRatePersistence`, `configureBotFxOutcomeSink`,
 *   `configureFallbackFxScreenSink`).
 * - The rate-limit counter (`.tryConsume(`): the one method of the counter
 *   store that writes. Every guard that calls it is found, not only
 *   `RateLimitGuard`.
 *
 * The spec pins both against the code: the exported functions of `helper.ts`
 * that reach a hook must equal the sink list, and the functions that invoke a
 * hook by its variable name are pinned, so a new one fails. Any other callback
 * registered at start-up and held in a module variable is still a gap.
 */

const API_SRC = path.resolve(__dirname, '..');
const REPO_ROOT = path.resolve(API_SRC, '../../..');
export const GET_WRITER_MAX_DEPTH = 6;

/** The model and driver methods that write. */
const MODEL_WRITE_METHODS = [
  'create',
  'insertMany',
  'insertOne',
  'save',
  'updateOne',
  'updateMany',
  'findOneAndUpdate',
  'findOneAndDelete',
  'findOneAndReplace',
  'findByIdAndUpdate',
  'findByIdAndDelete',
  'deleteOne',
  'deleteMany',
  'bulkWrite',
  'replaceOne',
] as const;

/**
 * The audit appenders. Each ends in a model write, but the admin read log is
 * reached through an interface type (`ReadAuditSink`) that no class names, so
 * a call by name does not reach the model. They are counted as writes.
 */
const AUDIT_APPEND_METHODS = ['appendRead', 'appendRequired'] as const;

const AUDIT_APPENDERS: ReadonlySet<string> = new Set(AUDIT_APPEND_METHODS);

/**
 * Named sinks: functions that end in a write through a callback the scan
 * cannot follow, because the callback is registered at start-up and held in a
 * module variable. A call to one of these names is counted as a write of the
 * kind in `SINK_KIND`. The spec pins each list against the code.
 *
 * FX seam. `configureFxRatePersistence`, `configureBotFxOutcomeSink` and
 * `configureFallbackFxScreenSink` register hooks that save an `fx_rate_snapshot`
 * row, record the health of the rate sources, and raise an ops alert (a ledger
 * row and an email). `utils/helper.ts` invokes them from `refreshExchangeRates`
 * (via `loadExchangeRates`), which every exported rate function below can
 * reach when its cached table is not fresh. `fetchExchangeTable` and
 * `refreshExchangeRates` are the two internal entry points.
 */
export const FX_SEAM_SINKS = [
  'convertToUSD',
  'convertToUSDWithSource',
  'convertToTHB',
  'rateCurrencyUSD',
  'fetchExchangeRates',
  'fetchExchangeTable',
  'refreshExchangeRates',
] as const;
export const FX_SNAPSHOT_KIND = 'fx snapshot';

const WRITE_PATTERN_ALL = new RegExp(
  `\\.(?:${[...MODEL_WRITE_METHODS, ...AUDIT_APPEND_METHODS, 'tryConsume'].join('|')})\\(|\\b(?:${TRANSACTION_OPENER_NAMES.join('|')})\\(|\\bstore\\.transaction\\(|\\$merge\\b|\\$out\\b|(?<![.\\w])(?:${FX_SEAM_SINKS.join('|')})\\(`,
  'g',
);

/**
 * The hook variables of the FX seam, by name, as `utils/helper.ts` and `fx/`
 * invoke them. The spec uses this to pin which functions call the hooks.
 */
export const FX_HOOK_PATTERN =
  /\bgetFxRatePersistence\(|\bfxRatePersistence\b|\boutcomeSink\b|\btellSink\(|\bscreenSink\b|\breportFallbackFxScreen\(/g;

const labelOf = (text: string): string =>
  (FX_SEAM_SINKS as readonly string[]).includes(text.replace(/\($/, ''))
    ? FX_SNAPSHOT_KIND
    : text;

type TsNode = {
  kind: number;
  parent?: TsNode;
  getText(): string;
  [key: string]: unknown;
};
type TsApi = {
  SyntaxKind: Record<string, number>;
  ScriptTarget: { Latest: number };
  createSourceFile(
    fileName: string,
    text: string,
    target: number,
    setParentNodes: boolean,
  ): TsNode;
  forEachChild(node: TsNode, visit: (child: TsNode) => void): void;
};

function loadTypeScript(): TsApi {
  const ts = createRequire(path.join(REPO_ROOT, 'package.json'))(
    'typescript',
  ) as Partial<TsApi>;
  if (typeof ts.createSourceFile !== 'function') {
    throw new Error(
      'get-writer-scan needs the TypeScript 6 JS API at the repo root: the `typescript` alias that scripts/dependency-hygiene.test.mjs pins',
    );
  }
  return ts as TsApi;
}

const isNode = (value: unknown): value is TsNode =>
  typeof value === 'object' &&
  value !== null &&
  typeof (value as TsNode).kind === 'number';
const textOf = (value: unknown): string =>
  isNode(value) && typeof value.text === 'string' ? value.text : '';

type Call = { name: string; via: 'this' | 'bare' | 'member'; receiver: string };
type Fn = {
  file: string;
  name: string;
  className: string;
  classDecorators: string[];
  decorators: string[];
  isMethod: boolean;
  typeNames: string[];
  /** The writes the function's own text holds. */
  writes: string[];
  calls: Call[];
};

export type PickInfo = {
  file: string;
  /** The class the function is a method of, or '' for a free function. */
  className: string;
  classDecorators: string[];
  decorators: string[];
  name: string;
  /** Exported by name from its file, by `export` or by `export { ... }`. */
  exported: boolean;
};

export type GetWriter = {
  file: string;
  controller: string;
  handler: string;
  /** The function names followed, from the handler to the one that writes. */
  chain: string[];
  /**
   * Every distinct write met anywhere in the reachable code, for example
   * `.updateOne(`, sorted. The route is classified by all of them, so a read
   * audit row cannot hide a model write that sits beside it.
   */
  writes: string[];
};

/** `apiSrc` lets a test scan its own small tree. */
export function scanGetWriters(apiSrc: string = API_SRC): GetWriter[] {
  return scanWriters(
    apiSrc,
    (i) =>
      i.classDecorators.includes('Controller') &&
      (i.decorators.includes('Get') || i.decorators.includes('Head')),
  );
}

/**
 * The same scan from the entry points that run on every request of a route
 * before its handler: a guard's `canActivate`, an interceptor's `intercept`
 * and a middleware's `use`. A write there happens on a GET as well.
 */
export function scanRequestPathWriters(apiSrc: string = API_SRC): GetWriter[] {
  return scanWriters(
    apiSrc,
    (i) =>
      i.className !== '' &&
      ['canActivate', 'intercept', 'use'].includes(i.name),
  );
}

/**
 * For the spec that pins the FX seam: every function (free or a method) of the
 * files picked, flagged when it reaches `pattern`.
 */
export function scanFunctionsReaching(
  pattern: RegExp,
  pick: (info: PickInfo) => boolean,
  apiSrc: string = API_SRC,
): GetWriter[] {
  return scanWriters(apiSrc, pick, pattern);
}

function scanWriters(
  apiSrc: string,
  pick: (info: PickInfo) => boolean,
  pattern: RegExp = WRITE_PATTERN_ALL,
): GetWriter[] {
  const ts = loadTypeScript();
  const k = ts.SyntaxKind;
  const isFunctionLike = (n: TsNode) =>
    n.kind === k.ArrowFunction ||
    n.kind === k.FunctionExpression ||
    n.kind === k.FunctionDeclaration ||
    n.kind === k.MethodDeclaration;

  const callsIn = (body: TsNode): Call[] => {
    const calls: Call[] = [];
    const visit = (node: TsNode) => {
      if (node.kind === k.CallExpression && isNode(node.expression)) {
        const callee = node.expression;
        if (callee.kind === k.Identifier) {
          calls.push({ name: textOf(callee), via: 'bare', receiver: '' });
        } else if (callee.kind === k.PropertyAccessExpression) {
          const on = isNode(callee.expression) ? callee.expression : null;
          if (on?.kind === k.ThisKeyword) {
            calls.push({
              name: textOf(callee.name),
              via: 'this',
              receiver: '',
            });
          } else if (on) {
            const receiver =
              on.kind === k.Identifier
                ? textOf(on)
                : on.kind === k.PropertyAccessExpression &&
                    isNode(on.expression) &&
                    on.expression.kind === k.ThisKeyword
                  ? textOf(on.name)
                  : '';
            calls.push({ name: textOf(callee.name), via: 'member', receiver });
          }
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(body);
    return calls;
  };

  const functionName = (node: TsNode): string => {
    if (
      node.kind === k.MethodDeclaration ||
      node.kind === k.FunctionDeclaration
    ) {
      return textOf(node.name);
    }
    const parent = node.parent;
    return parent &&
      (parent.kind === k.VariableDeclaration ||
        parent.kind === k.PropertyDeclaration ||
        parent.kind === k.PropertyAssignment)
      ? textOf(parent.name)
      : '';
  };

  const classOf = (node: TsNode): TsNode | undefined => {
    for (let cur = node.parent; cur; cur = cur.parent) {
      if (cur.kind === k.ClassDeclaration || cur.kind === k.ClassExpression) {
        return cur;
      }
    }
    return undefined;
  };

  const decoratorNames = (node: TsNode): string[] => {
    const list = Array.isArray(node.modifiers) ? node.modifiers : [];
    return list
      .filter(isNode)
      .filter((m) => m.kind === k.Decorator && isNode(m.expression))
      .map((m) => {
        const e = m.expression as TsNode;
        const callee = e.kind === k.CallExpression ? e.expression : e;
        return textOf(callee);
      });
  };

  type Handler = { file: string; controller: string; fn: Fn };
  /** Names exported from each file, by `export` or by `export { ... }`. */
  const exportsOf = new Map<string, Set<string>>();
  const functions: Fn[] = [];
  const handlers: Handler[] = [];
  const importsOf = new Map<string, Map<string, string>>();
  const typesOf = new Map<string, Map<string, string>>();

  for (const full of listProductionFiles(apiSrc)) {
    const file = path.relative(apiSrc, full).split(path.sep).join('/');
    const text = readFileSync(full, 'utf8');
    const source = ts.createSourceFile(
      full,
      text,
      ts.ScriptTarget.Latest,
      true,
    );
    const imports = new Map<string, string>();
    const types = new Map<string, string>();
    const exports = new Set<string>();
    exportsOf.set(file, exports);
    importsOf.set(file, imports);
    typesOf.set(file, types);
    const visit = (node: TsNode) => {
      if (
        (node.kind === k.Parameter ||
          node.kind === k.PropertyDeclaration ||
          node.kind === k.PropertySignature ||
          node.kind === k.VariableDeclaration) &&
        isNode(node.type)
      ) {
        const name = textOf(node.name);
        if (name) {
          types.set(name, `${types.get(name) ?? ''} ${node.type.getText()}`);
        }
      }
      if (node.kind === k.ImportSpecifier) {
        imports.set(
          textOf(node.name),
          textOf(node.propertyName) || textOf(node.name),
        );
      }
      if (isFunctionLike(node)) {
        const name = functionName(node);
        if (name) {
          const cls =
            node.kind === k.MethodDeclaration ? classOf(node) : undefined;
          const clauses =
            cls && Array.isArray(cls.heritageClauses)
              ? cls.heritageClauses
              : [];
          const typeNames = cls
            ? [
                textOf(cls.name),
                ...clauses
                  .filter(isNode)
                  .flatMap((c) => (Array.isArray(c.types) ? c.types : []))
                  .filter(isNode)
                  .map((t) =>
                    isNode(t.expression) ? t.expression.getText() : '',
                  ),
              ].filter(Boolean)
            : [];
          const found = withoutComments(node.getText()).match(pattern);
          const fn: Fn = {
            file,
            name,
            className: cls ? textOf(cls.name) : '',
            classDecorators: cls ? decoratorNames(cls) : [],
            decorators: decoratorNames(node),
            isMethod: node.kind === k.MethodDeclaration,
            typeNames,
            writes: found ? [...new Set(found.map(labelOf))] : [],
            calls: callsIn(node),
          };
          functions.push(fn);
        }
      }
      if (node.kind === k.ExportSpecifier) {
        exports.add(textOf(node.propertyName) || textOf(node.name));
      }
      if (
        node.kind === k.FunctionDeclaration &&
        Array.isArray(node.modifiers) &&
        node.modifiers.filter(isNode).some((m) => m.kind === k.ExportKeyword)
      ) {
        exports.add(textOf(node.name));
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
  }

  for (const fn of functions) {
    const info: PickInfo = {
      file: fn.file,
      className: fn.className,
      classDecorators: fn.classDecorators,
      decorators: fn.decorators,
      name: fn.name,
      exported: exportsOf.get(fn.file)?.has(fn.name) ?? false,
    };
    if (pick(info)) {
      handlers.push({ file: fn.file, controller: fn.className, fn });
    }
  }

  const byName = new Map<string, Fn[]>();
  for (const fn of functions) {
    byName.set(fn.name, [...(byName.get(fn.name) ?? []), fn]);
  }
  const resolve = (file: string, call: Call): Fn[] => {
    const candidates = byName.get(call.name) ?? [];
    if (call.via === 'this') return candidates.filter((f) => f.file === file);
    if (call.via === 'bare') {
      const local = candidates.filter((f) => f.file === file);
      if (local.length > 0) return local;
      const original = importsOf.get(file)?.get(call.name);
      return original
        ? (byName.get(original) ?? []).filter((f) => !f.isMethod)
        : [];
    }
    const written = call.receiver && typesOf.get(file)?.get(call.receiver);
    if (!written) return [];
    const named = new Set(written.match(/[A-Za-z_][A-Za-z0-9_]*/g) ?? []);
    return candidates.filter(
      (f) => f.isMethod && f.typeNames.some((n) => named.has(n)),
    );
  };

  /**
   * Breadth first from a function, up to the depth limit: the shortest chain
   * to a function that writes, and every distinct write met on the way.
   */
  const reach = (start: Fn): { chain: Fn[]; writes: string[] } | null => {
    let frontier: Fn[][] = [[start]];
    const seen = new Set<Fn>([start]);
    const writes = new Set<string>();
    let first: Fn[] | null = null;
    for (let depth = 0; depth <= GET_WRITER_MAX_DEPTH; depth += 1) {
      const next: Fn[][] = [];
      for (const chain of frontier) {
        const last = chain[chain.length - 1];
        // An audit appender is counted at its caller as `.appendRead(`; its
        // own model write is the audit row itself, not a second write.
        if (last !== start && AUDIT_APPENDERS.has(last.name)) continue;
        if (last.writes.length > 0) {
          first ??= chain;
          last.writes.forEach((w) => writes.add(w));
        }
        for (const call of last.calls) {
          for (const callee of resolve(last.file, call)) {
            if (seen.has(callee)) continue;
            seen.add(callee);
            next.push([...chain, callee]);
          }
        }
      }
      frontier = next;
    }
    return first ? { chain: first, writes: [...writes].sort() } : null;
  };

  const found: GetWriter[] = [];
  for (const h of handlers) {
    const hit = reach(h.fn);
    if (hit) {
      found.push({
        file: h.file,
        controller: h.controller,
        handler: h.fn.name,
        chain: hit.chain.map((f) => f.name),
        writes: hit.writes,
      });
    }
  }
  return found.sort((a, b) =>
    `${a.controller}.${a.handler}` < `${b.controller}.${b.handler}` ? -1 : 1,
  );
}
