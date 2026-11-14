import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

import {
  OUTBOUND_PRIMITIVES,
  TRANSACTION_OPENER_NAMES,
  listProductionFiles,
  withoutComments,
} from './outbound-call-inventory';

/**
 * Which outbound calls can run while a database transaction is open (#6345).
 *
 * The first version of the inventory looked for an outbound call written
 * between the brackets of a transaction call. The real ones are several calls
 * away: the withdrawal signature reaches a chain read through two methods,
 * and the quest outbox reaches an FX fetch through three. This pass follows
 * calls by name from each transaction's work until it meets a function that
 * makes an outbound call itself.
 *
 * It reads the syntax tree and runs no type check, so a call is matched by
 * name, with three rules that keep the matches honest:
 *
 * - `this.x(`: a function named `x` in the same file.
 * - `x(`: a function named `x` in the same file, or one the file imports.
 * - `other.x(` and `this.other.x(`: a method named `x` of a class that the
 *   type written for `other` in that file names, or that implements an
 *   interface it names. A receiver with no written type is not followed, so
 *   `rows.find(` never becomes a call to some service's `find`.
 *
 * So it can report a path that cannot happen (two methods share a name), and
 * it can miss one (a call through a common name, a callback stored in a
 * variable). The hand-kept table decides: the spec requires every path found
 * here to be marked in the table or dismissed there with a reason.
 */

const API_SRC = path.resolve(__dirname, '..');
const REPO_ROOT = path.resolve(API_SRC, '../../..');
const MAX_DEPTH = 8;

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
      'outbound-call-reach needs the TypeScript 6 JS API at the repo root: the `typescript` alias that scripts/dependency-hygiene.test.mjs pins',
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

type CallSeen = {
  name: string;
  via: 'this' | 'bare' | 'member';
  /** For a member call: the name the method is called on. */
  receiver: string;
};
type FunctionSeen = {
  file: string;
  name: string;
  isMethod: boolean;
  /** For a method: its class and what the class extends or implements. */
  typeNames: string[];
  /** The outbound primitive the function's own text holds, or ''. */
  primitive: string;
  calls: CallSeen[];
};

export type OutboundReach = {
  /** The file that opens the transaction. */
  transactionFile: string;
  /** The function that opens it. */
  enclosing: string;
  /** The file whose function makes the outbound call. */
  outboundFile: string;
  /** The names followed, from the transaction's work to that function. */
  chain: string[];
  primitive: string;
};

function primitiveIn(text: string): string {
  const source = withoutComments(text);
  for (const [name, pattern] of Object.entries(OUTBOUND_PRIMITIVES)) {
    if (name === 'sdkImport') continue;
    if (new RegExp(pattern.source).test(source)) return name;
  }
  return '';
}

/**
 * Follows calls from the work of every transaction to the functions that make
 * an outbound call. `apiSrc` lets a test scan its own small tree.
 */
export function scanOutboundReachInTransactions(
  apiSrc: string = API_SRC,
): OutboundReach[] {
  const ts = loadTypeScript();
  const k = ts.SyntaxKind;
  const openers = new Set<string>(TRANSACTION_OPENER_NAMES);

  const isFunctionLike = (node: TsNode) =>
    node.kind === k.ArrowFunction ||
    node.kind === k.FunctionExpression ||
    node.kind === k.FunctionDeclaration ||
    node.kind === k.MethodDeclaration;

  const callsIn = (body: TsNode): CallSeen[] => {
    const calls: CallSeen[] = [];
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
            // `this.progress.apply(` and `progress.apply(` are both called on
            // `progress`; a longer chain has no single name to look up.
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
    if (
      parent &&
      (parent.kind === k.VariableDeclaration ||
        parent.kind === k.PropertyDeclaration ||
        parent.kind === k.PropertyAssignment)
    ) {
      return textOf(parent.name);
    }
    return '';
  };

  type Parsed = {
    file: string;
    source: TsNode;
    imports: Map<string, string>;
    /** The type written beside each name in the file. */
    types: Map<string, string>;
  };
  const parsed: Parsed[] = [];
  const functions: FunctionSeen[] = [];

  for (const full of listProductionFiles(apiSrc)) {
    const file = path.relative(apiSrc, full).split(path.sep).join('/');
    const source = ts.createSourceFile(
      full,
      readFileSync(full, 'utf8'),
      ts.ScriptTarget.Latest,
      true,
    );
    const imports = new Map<string, string>();
    const types = new Map<string, string>();
    const typeNamesOf = (node: TsNode): string[] => {
      for (let cur = node.parent; cur; cur = cur.parent) {
        if (cur.kind !== k.ClassDeclaration && cur.kind !== k.ClassExpression) {
          continue;
        }
        const clauses = Array.isArray(cur.heritageClauses)
          ? cur.heritageClauses
          : [];
        return [
          textOf(cur.name),
          ...clauses
            .filter(isNode)
            .flatMap((clause) =>
              Array.isArray(clause.types) ? clause.types : [],
            )
            .filter(isNode)
            .map((type) =>
              isNode(type.expression) ? type.expression.getText() : '',
            ),
        ].filter(Boolean);
      }
      return [];
    };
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
          functions.push({
            file,
            name,
            isMethod: node.kind === k.MethodDeclaration,
            typeNames:
              node.kind === k.MethodDeclaration ? typeNamesOf(node) : [],
            primitive: primitiveIn(node.getText()),
            calls: callsIn(node),
          });
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
    parsed.push({ file, source, imports, types });
  }

  const byName = new Map<string, FunctionSeen[]>();
  for (const fn of functions) {
    byName.set(fn.name, [...(byName.get(fn.name) ?? []), fn]);
  }
  const importsOf = new Map(parsed.map((p) => [p.file, p.imports]));
  const typesOf = new Map(parsed.map((p) => [p.file, p.types]));

  const resolve = (file: string, call: CallSeen): FunctionSeen[] => {
    const candidates = byName.get(call.name) ?? [];
    if (call.via === 'this') {
      return candidates.filter((fn) => fn.file === file);
    }
    if (call.via === 'bare') {
      const local = candidates.filter((fn) => fn.file === file);
      if (local.length > 0) return local;
      const original = importsOf.get(file)?.get(call.name);
      return original
        ? (byName.get(original) ?? []).filter((fn) => !fn.isMethod)
        : [];
    }
    const written = call.receiver && typesOf.get(file)?.get(call.receiver);
    if (!written) return [];
    const named = new Set(written.match(/[A-Za-z_][A-Za-z0-9_]*/g) ?? []);
    return candidates.filter(
      (fn) => fn.isMethod && fn.typeNames.some((name) => named.has(name)),
    );
  };

  /** The shortest chain from a function to one that makes an outbound call. */
  const memo = new Map<FunctionSeen, FunctionSeen[] | null>();
  const reach = (
    fn: FunctionSeen,
    depth: number,
    path: Set<FunctionSeen>,
  ): FunctionSeen[] | null => {
    if (fn.primitive) return [fn];
    if (memo.has(fn)) return memo.get(fn) ?? null;
    if (depth >= MAX_DEPTH || path.has(fn)) return null;
    path.add(fn);
    let best: FunctionSeen[] | null = null;
    for (const call of fn.calls) {
      for (const callee of resolve(fn.file, call)) {
        const tail = reach(callee, depth + 1, path);
        if (tail && (!best || tail.length + 1 < best.length)) {
          best = [fn, ...tail];
        }
      }
    }
    path.delete(fn);
    // A null found under a depth or cycle cut is not final: do not keep it.
    if (best || depth === 0) memo.set(fn, best);
    return best;
  };

  const enclosingName = (node: TsNode): string => {
    for (let cur = node.parent; cur; cur = cur.parent) {
      if (isFunctionLike(cur)) {
        const name = functionName(cur);
        if (name) return name;
      }
    }
    return '(module)';
  };

  const found = new Map<string, OutboundReach>();
  for (const { file, source } of parsed) {
    const visit = (node: TsNode) => {
      if (node.kind === k.CallExpression && isNode(node.expression)) {
        const callee = node.expression;
        const name =
          callee.kind === k.Identifier
            ? textOf(callee)
            : callee.kind === k.PropertyAccessExpression
              ? textOf(callee.name)
              : '';
        const onStore =
          name === 'transaction' &&
          callee.kind === k.PropertyAccessExpression &&
          isNode(callee.expression) &&
          /(^|\.)store$/.test(callee.expression.getText());
        if (openers.has(name) || onStore) {
          const enclosing = enclosingName(node);
          const args = Array.isArray(node.arguments) ? node.arguments : [];
          for (const work of args.filter(isNode).filter(isFunctionLike)) {
            const add = (chain: FunctionSeen[], primitive: string) => {
              const last = chain[chain.length - 1];
              const outboundFile = last ? last.file : file;
              const key = `${file}|${enclosing}|${outboundFile}`;
              const names = chain.map((fn) => fn.name);
              const known = found.get(key);
              if (!known || names.length < known.chain.length) {
                found.set(key, {
                  transactionFile: file,
                  enclosing,
                  outboundFile,
                  chain: names,
                  primitive,
                });
              }
            };
            const direct = primitiveIn(work.getText());
            if (direct) add([], direct);
            for (const call of callsIn(work)) {
              for (const target of resolve(file, call)) {
                const chain = reach(target, 0, new Set());
                if (chain) add(chain, chain[chain.length - 1].primitive);
              }
            }
          }
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
  }

  return [...found.values()].sort((a, b) =>
    `${a.transactionFile}|${a.enclosing}|${a.outboundFile}` <
    `${b.transactionFile}|${b.enclosing}|${b.outboundFile}`
      ? -1
      : 1,
  );
}
