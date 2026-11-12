import { parseSync } from '@swc/core';

/**
 * #6198: finds the places in the API's source where a query operator could
 * reach a connection with `sanitizeFilter` on without `mongoose.trusted()`.
 * Such a filter throws `Cast to ... failed` or matches nothing, so the guard
 * spec fails on every site this returns that is not on its reviewed list.
 *
 * Read by mongoose's own rule (lib/helpers/query/sanitizeFilter.js): only a
 * top-level filter value, or one inside `$and` / `$or` / `$nor`, is wrapped,
 * and `$expr` / `$text` / `$where` / `$jsonSchema` are refused unless their
 * value is trusted. An operator object under an aggregation, update or index
 * key, or under any other `$` expression, is never touched.
 */

export type UntrustedOperatorSite = {
  /** Relative to `apps/api/src`. */
  readonly file: string;
  readonly line: number;
  readonly kind:
    'operator-object' | 'refused-operator' | 'dynamic-operator-key';
  /** The object or write, whitespace collapsed, at most 100 characters. */
  readonly snippet: string;
};

type SourceText = { readonly file: string; readonly text: string };
type AstNode = Record<string, unknown> & { type?: string };
type Step = { readonly node: AstNode; readonly via: string };

/** Operators whose object sanitizeFilter wraps when it is a field's value. */
const QUERY_OPERATORS = new Set([
  '$in',
  '$nin',
  '$ne',
  '$eq',
  '$gt',
  '$gte',
  '$lt',
  '$lte',
  '$exists',
  '$regex',
  '$options',
  '$elemMatch',
  '$all',
  '$size',
  '$type',
  '$not',
  '$mod',
  '$near',
  '$nearSphere',
  '$geoWithin',
  '$geoIntersects',
  '$maxDistance',
  '$minDistance',
  '$geometry',
  '$box',
  '$center',
  '$centerSphere',
  '$polygon',
  '$bitsAllSet',
  '$bitsAnySet',
  '$bitsAllClear',
  '$bitsAnyClear',
  '$comment',
]);
const REFUSED_OPERATORS = new Set(['$expr', '$text', '$where', '$jsonSchema']);
const LOGICAL_OPERATORS = new Set(['$and', '$or', '$nor']);
/**
 * Operator names that are written as string values to build a key at run
 * time (`range[op] = value`). `$type` and `$size` are left out: as strings
 * they are usually aggregation field paths.
 */
const DYNAMIC_KEY_OPERATORS = new Set([
  '$in',
  '$nin',
  '$ne',
  '$eq',
  '$gt',
  '$gte',
  '$lt',
  '$lte',
  '$exists',
  '$regex',
  '$elemMatch',
  '$all',
  '$not',
  '$mod',
]);
const TRUST_CALLS = new Set(['trusted', 'trustMongoOperators']);
const AGGREGATE_CALLS = new Set(['aggregate', 'watch']);
const INDEX_CALLS = new Set(['index', 'createIndex']);
const TRANSPARENT = new Set([
  'ParenthesisExpression',
  'TsAsExpression',
  'TsSatisfiesExpression',
  'TsNonNullExpression',
  'TsConstAssertion',
  'TsTypeAssertion',
]);
/** Subtrees that are types and never run. */
const TYPE_KEYS = new Set([
  'typeAnnotation',
  'typeParams',
  'typeParameters',
  'typeArguments',
  'returnType',
  'superTypeParams',
  'implements',
]);
const FUNCTION_TYPES = new Set([
  'FunctionDeclaration',
  'FunctionExpression',
  'ArrowFunctionExpression',
  'ClassMethod',
  'PrivateMethod',
  'MethodProperty',
  'Constructor',
]);

function isNode(value: unknown): value is AstNode {
  return typeof value === 'object' && value !== null;
}

function keyName(key: unknown): string | null {
  if (!isNode(key)) return null;
  if (key.type === 'Identifier' || key.type === 'StringLiteral') {
    return typeof key.value === 'string' ? key.value : null;
  }
  if (key.type === 'Computed') return keyName(key.expression);
  return null;
}

function calleeName(call: AstNode): string | null {
  const callee = call.callee as AstNode | undefined;
  if (!isNode(callee)) return null;
  if (callee.type === 'Identifier') return callee.value as string;
  if (callee.type === 'MemberExpression') return keyName(callee.property);
  return null;
}

function unwrap(node: unknown): unknown {
  let current = node;
  while (isNode(current) && TRANSPARENT.has(current.type ?? '')) {
    current = current.expression;
  }
  return current;
}

function isTrustCall(node: unknown): boolean {
  const n = unwrap(node);
  return (
    isNode(n) &&
    n.type === 'CallExpression' &&
    TRUST_CALLS.has(calleeName(n) ?? '')
  );
}

/** Children in source order, skipping spans and type-only subtrees. */
function children(node: AstNode): Array<[string, AstNode]> {
  const out: Array<[string, AstNode]> = [];
  for (const [key, value] of Object.entries(node)) {
    if (key === 'span' || key === 'ctxt' || TYPE_KEYS.has(key)) continue;
    if (Array.isArray(value)) {
      for (const item of value) if (isNode(item)) out.push([key, item]);
    } else if (isNode(value)) {
      out.push([key, value]);
    }
  }
  return out;
}

function walk(
  root: AstNode,
  visit: (node: AstNode, path: readonly Step[]) => void,
): void {
  const path: Step[] = [];
  const go = (node: AstNode, via: string): void => {
    path.push({ node, via });
    visit(node, path);
    for (const [key, child] of children(node)) go(child, key);
    path.pop();
  };
  go(root, 'root');
}

function identifiersIn(node: AstNode, name: string): boolean {
  let found = false;
  walk(node, (n) => {
    if (!found && n.type === 'Identifier' && n.value === name) found = true;
  });
  return found;
}

type FunctionFacts = { trustedParams: Set<number>; returnsTrusted: boolean };

function functionName(node: AstNode, parent: Step | undefined): string | null {
  if (
    node.type === 'FunctionDeclaration' ||
    node.type === 'FunctionExpression'
  ) {
    const id = node.identifier as AstNode | undefined;
    if (isNode(id) && typeof id.value === 'string') return id.value;
  }
  if (
    node.type === 'ClassMethod' ||
    node.type === 'PrivateMethod' ||
    node.type === 'MethodProperty'
  ) {
    return keyName(node.key);
  }
  if (parent?.node.type === 'VariableDeclarator' && parent.via !== 'id') {
    return keyName(parent.node.id);
  }
  return null;
}

function functionParts(node: AstNode): {
  params: string[];
  body: AstNode | null;
} {
  // Class methods wrap their function; constructors and object methods do not.
  const fn = (isNode(node.function) ? node.function : node) as AstNode;
  const rawParams = Array.isArray(fn.params) ? (fn.params as unknown[]) : [];
  const params = rawParams.map((p) => {
    const pat = isNode(p) && p.type === 'Parameter' ? p.pat : p;
    return isNode(pat) && pat.type === 'Identifier'
      ? (pat.value as string)
      : '';
  });
  return { params, body: isNode(fn.body) ? fn.body : null };
}

/** Per function name: which parameters it trusts, and whether it returns a trusted value. */
function collectFunctionFacts(
  asts: readonly AstNode[],
): Map<string, FunctionFacts> {
  const facts = new Map<string, FunctionFacts>();
  for (const ast of asts) {
    walk(ast, (node, path) => {
      if (!FUNCTION_TYPES.has(node.type ?? '')) return;
      const name = functionName(node, path[path.length - 2]);
      if (!name) return;
      const { params, body } = functionParts(node);
      if (!body) return;
      const trustedParams = new Set<number>();
      const returns: unknown[] = [];
      walk(body, (n, inner) => {
        // A closure that trusts a parameter still trusts it for the caller.
        if (
          n.type === 'CallExpression' &&
          TRUST_CALLS.has(calleeName(n) ?? '')
        ) {
          params.forEach((param, index) => {
            if (param && identifiersIn(n, param)) trustedParams.add(index);
          });
        }
        const nested = inner.some(
          (step, i) => i > 0 && FUNCTION_TYPES.has(step.node.type ?? ''),
        );
        if (!nested && n.type === 'ReturnStatement') returns.push(n.argument);
      });
      // A concise arrow body is the returned value itself.
      if (!Array.isArray(body.stmts)) returns.push(body);
      const returnsTrusted =
        returns.length > 0 && returns.every((r) => isTrustCall(r));
      const previous = facts.get(name);
      if (!previous) {
        facts.set(name, { trustedParams, returnsTrusted });
      } else {
        // Same name in two places: keep only what both promise.
        // Deleting the current entry while iterating a Set is safe.
        for (const index of previous.trustedParams) {
          if (!trustedParams.has(index)) previous.trustedParams.delete(index);
        }
        previous.returnsTrusted = previous.returnsTrusted && returnsTrusted;
      }
    });
  }
  return facts;
}

type Verdict = 'safe' | 'unresolved';

class FileScan {
  readonly sites: UntrustedOperatorSite[] = [];
  private readonly bytes: Buffer;
  private readonly base: number;

  constructor(
    private readonly file: string,
    text: string,
    private readonly ast: AstNode,
    private readonly facts: Map<string, FunctionFacts>,
  ) {
    this.bytes = Buffer.from(text, 'utf8');
    // swc spans count bytes in one source map shared by every parse, so
    // find this file's start from the first token's position.
    const leading =
      /^(?:\s|\/\/[^\n]*\n|\/\*[\s\S]*?\*\/)*/.exec(text)?.[0] ?? '';
    const span = ast.span as { start: number };
    this.base = span.start - Buffer.byteLength(leading, 'utf8');
  }

  run(): void {
    walk(this.ast, (node, path) => {
      if (node.type === 'ObjectExpression') this.checkObject(node, path);
      if (FUNCTION_TYPES.has(node.type ?? '')) this.checkDynamicKeys(node);
    });
  }

  private report(node: AstNode, kind: UntrustedOperatorSite['kind']): void {
    // A key-value property has no span of its own: run from key to value.
    const span = (node.span ?? {
      start: ((node.key as AstNode).span as { start: number }).start,
      end: ((unwrap(node.value) as AstNode).span as { end: number }).end,
    }) as { start: number; end: number };
    const start = span.start - this.base;
    const end = span.end - this.base;
    const line = this.bytes
      .subarray(0, start)
      .toString('utf8')
      .split('\n').length;
    const snippet = this.bytes
      .subarray(start, end)
      .toString('utf8')
      .replace(/\s+/g, ' ')
      .slice(0, 100);
    this.sites.push({ file: this.file, line, kind, snippet });
  }

  private checkObject(node: AstNode, path: readonly Step[]): void {
    const props = (node.properties as AstNode[]) ?? [];
    const keys = props.map((p) =>
      p.type === 'KeyValueProperty' ? keyName(p.key) : null,
    );
    if (keys.some((k) => k !== null && QUERY_OPERATORS.has(k))) {
      if (this.objectVerdict(node, path) === 'unresolved')
        this.report(node, 'operator-object');
    }
    props.forEach((p, i) => {
      const k = keys[i];
      if (k === null || !REFUSED_OPERATORS.has(k)) return;
      if (isTrustCall(p.value)) return;
      if (this.filterVerdict(path) === 'unresolved')
        this.report(p, 'refused-operator');
    });
  }

  /** Index of the nearest step above `index` that is not a transparent wrapper or arg slot. */
  private climb(path: readonly Step[], index: number): number {
    let i = index - 1;
    while (i >= 0) {
      const n = path[i].node;
      if (TRANSPARENT.has(n.type ?? '')) {
        i -= 1;
        continue;
      }
      if (n.type === undefined && 'expression' in n) {
        i -= 1;
        continue;
      } // { spread, expression } slot
      if (n.type === 'ConditionalExpression' && path[i + 1]?.via !== 'test') {
        i -= 1;
        continue;
      }
      return i;
    }
    return -1;
  }

  /** Safe when a key or call above makes sanitizeFilter leave the value alone. */
  private ancestorMakesSafe(path: readonly Step[], from: number): boolean {
    for (let i = from; i >= 0; i -= 1) {
      const n = path[i].node;
      if (n.type === 'KeyValueProperty' && path[i + 1]?.via === 'value') {
        const k = keyName(n.key);
        if (k === 'partialFilterExpression') return true;
        if (
          k?.startsWith('$') &&
          !QUERY_OPERATORS.has(k) &&
          !LOGICAL_OPERATORS.has(k) &&
          !REFUSED_OPERATORS.has(k)
        ) {
          return true;
        }
      }
      if (n.type === 'CallExpression' && path[i + 1]?.via === 'arguments') {
        const name = calleeName(n) ?? '';
        if (
          TRUST_CALLS.has(name) ||
          AGGREGATE_CALLS.has(name) ||
          INDEX_CALLS.has(name)
        )
          return true;
        const facts = this.facts.get(name);
        if (facts) {
          const args = (n.arguments as AstNode[]) ?? [];
          const slot = path[i + 1].node;
          if (facts.trustedParams.has(args.indexOf(slot))) return true;
        }
      }
      if (FUNCTION_TYPES.has(n.type ?? '')) return false;
    }
    return false;
  }

  private underRefusedOperator(path: readonly Step[], from: number): boolean {
    for (let i = from; i >= 0; i -= 1) {
      const n = path[i].node;
      if (
        n.type === 'KeyValueProperty' &&
        path[i + 1]?.via === 'value' &&
        REFUSED_OPERATORS.has(keyName(n.key) ?? '')
      ) {
        return true;
      }
      if (FUNCTION_TYPES.has(n.type ?? '')) return false;
    }
    return false;
  }

  private objectVerdict(node: AstNode, path: readonly Step[]): Verdict {
    // A spread of a trusted value copies the mark onto this object.
    for (const p of (node.properties as AstNode[]) ?? []) {
      if (p.type !== 'SpreadElement') continue;
      const arg = unwrap(p.arguments);
      if (isTrustCall(arg)) return 'safe';
      if (
        isNode(arg) &&
        arg.type === 'CallExpression' &&
        this.facts.get(calleeName(arg) ?? '')?.returnsTrusted
      ) {
        return 'safe';
      }
    }
    const index = path.length - 1;
    const up = this.climb(path, index);
    if (up < 0) return 'unresolved';
    const parent = path[up].node;
    const via = path[up + 1].via;
    // An operator object as an array element is an aggregation expression.
    if (parent.type === 'ArrayExpression') return 'safe';
    if (parent.type === 'SpreadElement') {
      const outer = this.climb(path, up);
      if (outer >= 0 && path[outer].node.type === 'ObjectExpression') {
        return this.objectVerdict(path[outer].node, path.slice(0, outer + 1));
      }
      return 'unresolved';
    }
    if (this.ancestorMakesSafe(path, up)) return 'safe';
    // Under an untrusted `$expr` the refused-operator report already fires.
    if (this.underRefusedOperator(path, up)) return 'safe';
    if (parent.type === 'VariableDeclarator' && via === 'init')
      return this.variableVerdict(parent);
    // A field value: safe only if the filter it belongs to is used where
    // sanitizeFilter does not reach, or is trusted as a whole value.
    if (parent.type === 'KeyValueProperty')
      return this.filterVerdict(path.slice(0, up));
    return 'unresolved';
  }

  /** The filter object that holds `path`'s last node, climbing out of `$and` / `$or` / `$nor`. */
  private filterVerdict(path: readonly Step[]): Verdict {
    let i = path.length - 1;
    while (i >= 0 && path[i].node.type !== 'ObjectExpression') i -= 1;
    while (i >= 0) {
      const up = this.climb(path, i);
      if (up < 0) return 'unresolved';
      const parent = path[up].node;
      if (parent.type === 'ArrayExpression') {
        const kv = this.climb(path, up);
        if (
          kv >= 0 &&
          path[kv].node.type === 'KeyValueProperty' &&
          LOGICAL_OPERATORS.has(keyName(path[kv].node.key) ?? '')
        ) {
          i = kv - 1;
          while (i >= 0 && path[i].node.type !== 'ObjectExpression') i -= 1;
          continue;
        }
        return this.ancestorMakesSafe(path, up) ? 'safe' : 'unresolved';
      }
      if (this.ancestorMakesSafe(path, up)) return 'safe';
      if (parent.type === 'VariableDeclarator' && path[up + 1].via === 'init')
        return this.variableVerdict(parent);
      return 'unresolved';
    }
    return 'unresolved';
  }

  /** A variable holding a filter or operator object is safe when every use is. */
  private variableVerdict(declarator: AstNode): Verdict {
    const name = keyName(declarator.id);
    if (!name) return 'unresolved';
    let scope: AstNode = this.ast;
    walk(this.ast, (node, path) => {
      if (node === declarator) {
        for (let i = path.length - 2; i >= 0; i -= 1) {
          if (FUNCTION_TYPES.has(path[i].node.type ?? '')) {
            scope = path[i].node;
            break;
          }
        }
      }
    });
    let uses = 0;
    let unsafe = 0;
    walk(scope, (node, path) => {
      if (node.type !== 'Identifier' || node.value !== name) return;
      const parent = path[path.length - 2];
      if (!parent) return;
      if (parent.node === declarator) return;
      if (parent.node.type === 'MemberExpression' && parent.via === 'property')
        return;
      if (parent.node.type === 'KeyValueProperty' && parent.via === 'key')
        return;
      const up = this.climb(path, path.length - 1);
      const holder = up >= 0 ? path[up].node : null;
      // `v.key = x` or `v.key` reads or fills the object; it does not send it anywhere.
      if (holder?.type === 'MemberExpression' && path[up + 1]?.via === 'object')
        return;
      uses += 1;
      if (!this.ancestorMakesSafe(path, up)) unsafe += 1;
    });
    return uses > 0 && unsafe === 0 ? 'safe' : 'unresolved';
  }

  /**
   * `range.$gte = value`, or `range[op] = value` with `op` drawn from operator
   * strings, builds an operator object at run time. It must reach a trust
   * call, or a holder variable that is only used where sanitizeFilter does
   * not reach (such as `{ $match: holder }`).
   */
  private checkDynamicKeys(fn: AstNode): void {
    const { body } = functionParts(fn);
    if (!body) return;
    let operatorStrings = false;
    const writes: Array<{ node: AstNode; target: string; computed: boolean }> =
      [];
    const trustedNames = new Set<string>();
    walk(body, (node, path) => {
      if (path.some((s, i) => i > 0 && FUNCTION_TYPES.has(s.node.type ?? '')))
        return;
      if (
        node.type === 'StringLiteral' &&
        DYNAMIC_KEY_OPERATORS.has(node.value as string)
      ) {
        const parent = path[path.length - 2];
        if (!(parent?.node.type === 'KeyValueProperty' && parent.via === 'key'))
          operatorStrings = true;
      }
      if (node.type === 'AssignmentExpression') {
        const left = node.left as AstNode;
        if (isNode(left) && left.type === 'MemberExpression') {
          const prop = left.property as AstNode;
          const obj = unwrap(left.object) as AstNode;
          if (isNode(prop) && isNode(obj) && obj.type === 'Identifier') {
            if (prop.type === 'Computed') {
              const inner = unwrap(prop.expression) as AstNode;
              if (!(
                isNode(inner) &&
                (inner.type === 'StringLiteral' ||
                  inner.type === 'NumericLiteral')
              )) {
                writes.push({
                  node,
                  target: obj.value as string,
                  computed: true,
                });
              }
            } else if (
              prop.type === 'Identifier' &&
              QUERY_OPERATORS.has(prop.value as string)
            ) {
              writes.push({
                node,
                target: obj.value as string,
                computed: false,
              });
            }
          }
        }
      }
      if (
        node.type === 'CallExpression' &&
        TRUST_CALLS.has(calleeName(node) ?? '')
      ) {
        walk(node, (n) => {
          if (n.type === 'Identifier') trustedNames.add(n.value as string);
        });
      }
    });
    for (const write of writes) {
      if (write.computed && !operatorStrings) continue;
      if (trustedNames.has(write.target)) continue;
      if (this.flowsToSafeHolder(body, write.target)) continue;
      this.report(write.node, 'dynamic-operator-key');
    }
  }

  /** `holder.key = target`, where every use of `holder` is safe. */
  private flowsToSafeHolder(body: AstNode, target: string): boolean {
    let safe = false;
    walk(body, (node) => {
      if (safe || node.type !== 'AssignmentExpression') return;
      const right = unwrap(node.right) as AstNode;
      if (!(
        isNode(right) &&
        right.type === 'Identifier' &&
        right.value === target
      ))
        return;
      const left = node.left as AstNode;
      if (!(isNode(left) && left.type === 'MemberExpression')) return;
      const holder = unwrap(left.object) as AstNode;
      if (!(isNode(holder) && holder.type === 'Identifier')) return;
      walk(body, (n) => {
        if (
          !safe &&
          n.type === 'VariableDeclarator' &&
          keyName(n.id) === holder.value &&
          this.variableVerdict(n) === 'safe'
        ) {
          safe = true;
        }
      });
    });
    return safe;
  }
}

/** Every site in `sources` where an operator may reach a sanitized filter untrusted. */
export function scanUntrustedOperators(
  sources: readonly SourceText[],
): UntrustedOperatorSite[] {
  const parsed = sources.map((s) => ({
    ...s,
    ast: parseSync(s.text, {
      syntax: 'typescript',
      tsx: s.file.endsWith('.tsx'),
      decorators: true,
    }) as unknown as AstNode,
  }));
  const facts = collectFunctionFacts(parsed.map((p) => p.ast));
  const sites: UntrustedOperatorSite[] = [];
  for (const p of parsed) {
    const scan = new FileScan(p.file, p.text, p.ast, facts);
    scan.run();
    sites.push(...scan.sites);
  }
  return sites;
}
