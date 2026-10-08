/**
 * Order-sensitive, lag-aware shadow diffs (plan §9.5). Output is value-free:
 * op name, path, kind, and BSON/JSON type names only. A lag window that has
 * not yet applied on the shadow side is reported as `lag`, not as a content
 * diff, so the 14-day exit does not fail on bridge lag alone.
 */

export type ShadowDiffKind =
  | 'missing'
  | 'extra'
  | 'changed'
  | 'order'
  | 'type'
  | 'lag';

export type ShadowDiff = {
  readonly op: string;
  readonly path: string;
  readonly kind: ShadowDiffKind;
  readonly aType: string;
  readonly bType: string;
};

export type ShadowCompareInput = {
  readonly op: string;
  /** Primary (Mongo) response, already reduced to a JSON-safe value-free shape. */
  readonly primary: unknown;
  /** Shadow (Postgres) response, same shape. */
  readonly shadow: unknown;
  /**
   * When the shadow side's applied barrier is older than this many ms behind
   * the primary read time, a mismatch is reported as `lag` instead of
   * `changed` / `missing`.
   */
  readonly lagMs: number;
  readonly maxLagMs: number;
  /** Paths signed as known-nondeterministic for this op; diffs there are dropped. */
  readonly waivedPaths?: ReadonlySet<string>;
};

export function compareShadowResponses(
  input: ShadowCompareInput,
): readonly ShadowDiff[] {
  if (input.lagMs > input.maxLagMs) {
    return [
      {
        op: input.op,
        path: '',
        kind: 'lag',
        aType: 'primary',
        bType: 'shadow',
      },
    ];
  }
  const waived = input.waivedPaths ?? new Set<string>();
  const diffs: ShadowDiff[] = [];
  walk(input.op, '', input.primary, input.shadow, waived, diffs);
  return diffs;
}

function walk(
  op: string,
  path: string,
  a: unknown,
  b: unknown,
  waived: ReadonlySet<string>,
  out: ShadowDiff[],
): void {
  if (waived.has(path)) return;
  const aType = typeName(a);
  const bType = typeName(b);
  if (aType !== bType) {
    out.push({ op, path, kind: 'type', aType, bType });
    return;
  }
  if (Array.isArray(a) && Array.isArray(b)) {
    const len = Math.max(a.length, b.length);
    for (let i = 0; i < len; i += 1) {
      const child = path === '' ? `[${i}]` : `${path}[${i}]`;
      if (i >= a.length) {
        if (!waived.has(child)) {
          out.push({
            op,
            path: child,
            kind: 'extra',
            aType: 'missing',
            bType: typeName(b[i]),
          });
        }
        continue;
      }
      if (i >= b.length) {
        if (!waived.has(child)) {
          out.push({
            op,
            path: child,
            kind: 'missing',
            aType: typeName(a[i]),
            bType: 'missing',
          });
        }
        continue;
      }
      walk(op, child, a[i], b[i], waived, out);
    }
    return;
  }
  if (isPlainObject(a) && isPlainObject(b)) {
    const keys = [...new Set([...Object.keys(a), ...Object.keys(b)])].sort();
    const aKeys = Object.keys(a);
    const bKeys = Object.keys(b);
    if (aKeys.length === bKeys.length) {
      for (let i = 0; i < aKeys.length; i += 1) {
        if (aKeys[i] !== bKeys[i]) {
          out.push({
            op,
            path,
            kind: 'order',
            aType: 'object',
            bType: 'object',
          });
          break;
        }
      }
    }
    for (const key of keys) {
      const child = path === '' ? key : `${path}.${key}`;
      if (!(key in a)) {
        if (!waived.has(child)) {
          out.push({
            op,
            path: child,
            kind: 'extra',
            aType: 'missing',
            bType: typeName(b[key]),
          });
        }
        continue;
      }
      if (!(key in b)) {
        if (!waived.has(child)) {
          out.push({
            op,
            path: child,
            kind: 'missing',
            aType: typeName(a[key]),
            bType: 'missing',
          });
        }
        continue;
      }
      walk(op, child, a[key], b[key], waived, out);
    }
    return;
  }
  if (!Object.is(a, b)) {
    out.push({ op, path, kind: 'changed', aType, bType });
  }
}

function typeName(value: unknown): string {
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'array';
  return typeof value;
}

function isPlainObject(
  value: unknown,
): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
