import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';

import { mongo } from 'mongoose';

import {
  FLOAT_DRIFT_MAX_RESIDUE_MINOR,
  MONEY_FIELD_INVENTORY,
  RESIDUE_ABS_TOLERANCE_MINOR,
  RESIDUE_REL_TOLERANCE,
  assertReadOnlyPipeline,
  bsonTypeOf,
  buildBatchPipeline,
  classifyMoneyRow,
  describeMongoTarget,
  exceedsDeclaredScale,
  flagKeysFor,
  formatMoneyPrecisionReport,
  fractionDigitsBucket,
  moneyAuditExitCode,
  numberDecimalPlacesBucket,
  parseMoneyPrecisionArgs,
  parseNumericString,
  planAuditBatches,
  pow10,
  readOnlyAuditDb,
  redactSecrets,
  residueBucket,
  runMoneyPrecisionAudit,
  scaledResidue,
  splitArrayPath,
  validateInventory,
  type AssetScale,
  type MoneyFieldEntry,
  type ReadOnlyAuditDb,
} from '../../scripts/audit-money-precision';

const API_ROOT = path.resolve(__dirname, '../..');
const SCRIPT = 'scripts/audit-money-precision.ts';

const THB_USD: AssetScale = {
  kind: 'by-field',
  currencyField: 'currency',
  scales: { THB: 2, USD: 6, USDT: 6, cUSD: 6 },
};
const FIXED_2: AssetScale = { kind: 'fixed', decimals: 2 };
const FIXED_6: AssetScale = { kind: 'fixed', decimals: 6 };
const POINTS_0: AssetScale = { kind: 'points', decimals: 0 };
const ONCHAIN: AssetScale = { kind: 'onchain-base-units' };

const UINT256_MAX =
  '115792089237316195423570985008687907853269984665640564039457584007913129639935';

/** Deterministic PRNG (integer math only, so no precision loss in doubles). */
function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ---------------------------------------------------------------------------
// Minimal, deliberately strict evaluator for the aggregation subset the audit
// emits. No Mongo is available on this machine or in CI, so this is how the
// server-side pipeline is proven to compute the same classification as the
// exported pure functions. It throws wherever the real server would raise a
// type error, so a missing guard in the pipeline fails the spec.
// ---------------------------------------------------------------------------

type Doc = Record<string, unknown>;
const MISSING = Symbol('missing');

function bsonKind(value: unknown): string | undefined {
  if (value && typeof value === 'object') {
    const tag = (value as { _bsontype?: unknown })._bsontype;
    return typeof tag === 'string' ? tag : undefined;
  }
  return undefined;
}

function evalType(value: unknown): string {
  if (value === MISSING || value === undefined) return 'missing';
  if (value === null) return 'null';
  if (typeof value === 'number') {
    return Number.isInteger(value) &&
      !Object.is(value, -0) &&
      Math.abs(value) <= 2147483647
      ? 'int'
      : 'double';
  }
  if (typeof value === 'string') return 'string';
  if (typeof value === 'boolean') return 'bool';
  if (value instanceof Date) return 'date';
  if (Array.isArray(value)) return 'array';
  const kind = bsonKind(value);
  if (kind === 'Decimal128') return 'decimal';
  if (kind === 'Long') return 'long';
  if (kind === 'ObjectId') return 'objectId';
  return 'object';
}

function numeric(value: unknown): number {
  if (typeof value === 'number') return value;
  if (bsonKind(value) === 'Long') return (value as mongo.Long).toNumber();
  throw new Error(`evaluator: not a number (${evalType(value)})`);
}

function isNullish(value: unknown): boolean {
  return value === MISSING || value === undefined || value === null;
}

function typeRank(value: unknown): number {
  const type = evalType(value);
  if (type === 'missing') return 1;
  if (type === 'null') return 2;
  if (type === 'int' || type === 'long' || type === 'double') return 3;
  if (type === 'string') return 4;
  if (type === 'object') return 5;
  if (type === 'array') return 6;
  if (type === 'objectId') return 7;
  if (type === 'bool') return 8;
  if (type === 'date') return 9;
  return 10;
}

/** BSON comparison order; NaN equals NaN and sorts below every number. */
function cmp(a: unknown, b: unknown): number {
  const ra = typeRank(a);
  const rb = typeRank(b);
  if (ra !== rb) return ra < rb ? -1 : 1;
  if (ra === 3) {
    const x = numeric(a);
    const y = numeric(b);
    if (Number.isNaN(x) || Number.isNaN(y)) {
      if (Number.isNaN(x) && Number.isNaN(y)) return 0;
      return Number.isNaN(x) ? -1 : 1;
    }
    return x === y ? 0 : x < y ? -1 : 1;
  }
  if (ra === 4 || ra === 8) {
    return a === b ? 0 : (a as string) < (b as string) ? -1 : 1;
  }
  if (ra <= 2) return 0;
  throw new Error(`evaluator: comparison of ${evalType(a)} unsupported`);
}

function truthy(value: unknown): boolean {
  return !(isNullish(value) || value === false || value === 0);
}

function getPath(doc: unknown, fieldPath: string): unknown {
  let current: unknown = doc;
  const segments = fieldPath.split('.');
  for (let i = 0; i < segments.length; i += 1) {
    if (Array.isArray(current)) {
      const rest = segments.slice(i).join('.');
      return current
        .map((element) => getPath(element, rest))
        .filter((value) => value !== MISSING);
    }
    if (
      current === null ||
      typeof current !== 'object' ||
      bsonKind(current) !== undefined ||
      current instanceof Date ||
      !(segments[i] in (current as Doc))
    ) {
      return MISSING;
    }
    current = (current as Doc)[segments[i]];
    if (current === undefined) return MISSING;
  }
  return current;
}

function setPath(doc: Doc, fieldPath: string, value: unknown): Doc {
  const [head, ...rest] = fieldPath.split('.');
  const clone: Doc = { ...doc };
  if (rest.length === 0) {
    clone[head] = value;
    return clone;
  }
  const child = clone[head];
  clone[head] = setPath(
    child && typeof child === 'object' && !Array.isArray(child)
      ? (child as Doc)
      : {},
    rest.join('.'),
    value,
  );
  return clone;
}

function roundHalfEven(value: number): number {
  if (!Number.isFinite(value)) return value;
  const floor = Math.floor(value);
  const diff = value - floor;
  if (diff > 0.5) return floor + 1;
  if (diff < 0.5) return floor;
  return floor % 2 === 0 ? floor : floor + 1;
}

function requireString(op: string, value: unknown): string {
  if (typeof value !== 'string') {
    throw new Error(
      `evaluator: ${op} requires a string, got ${evalType(value)}`,
    );
  }
  return value;
}

function trimChars(
  value: string,
  chars: string,
  left: boolean,
  right: boolean,
) {
  const set = new Set(Array.from(chars));
  const cps = Array.from(value);
  let start = 0;
  let end = cps.length;
  if (left) while (start < end && set.has(cps[start])) start += 1;
  if (right) while (end > start && set.has(cps[end - 1])) end -= 1;
  return cps.slice(start, end).join('');
}

type Vars = Record<string, unknown>;

function evalExpr(expr: unknown, doc: Doc, vars: Vars): unknown {
  if (typeof expr === 'string') {
    if (expr.startsWith('$$')) {
      const [name, ...rest] = expr.slice(2).split('.');
      if (!(name in vars)) throw new Error(`evaluator: undefined $$${name}`);
      const bound = vars[name];
      return rest.length ? getPath(bound, rest.join('.')) : bound;
    }
    if (expr.startsWith('$')) return getPath(doc, expr.slice(1));
    return expr;
  }
  if (Array.isArray(expr)) return expr.map((item) => evalExpr(item, doc, vars));
  if (
    expr === null ||
    typeof expr !== 'object' ||
    bsonKind(expr) !== undefined ||
    expr instanceof Date
  ) {
    return expr;
  }
  const keys = Object.keys(expr);
  if (keys.length === 1 && keys[0].startsWith('$')) {
    return evalOperator(keys[0], (expr as Doc)[keys[0]], doc, vars);
  }
  const out: Doc = {};
  for (const key of keys) {
    if (key.startsWith('$')) throw new Error(`evaluator: stray ${key}`);
    const value = evalExpr((expr as Doc)[key], doc, vars);
    if (value !== MISSING) out[key] = value;
  }
  return out;
}

function args(arg: unknown, doc: Doc, vars: Vars): unknown[] {
  const list = Array.isArray(arg) ? arg : [arg];
  return list.map((item) => evalExpr(item, doc, vars));
}

function arithmetic(
  op: string,
  arg: unknown,
  doc: Doc,
  vars: Vars,
  fn: (a: number, b: number) => number,
): unknown {
  const values = args(arg, doc, vars);
  if (values.some(isNullish)) return null;
  const nums = values.map(numeric);
  if (op === '$divide' && nums[1] === 0) {
    throw new Error("evaluator: can't $divide by zero");
  }
  return nums.slice(1).reduce(fn, nums[0]);
}

function evalOperator(op: string, arg: unknown, doc: Doc, vars: Vars): unknown {
  switch (op) {
    case '$literal':
      return arg;
    case '$type':
      return evalType(args(arg, doc, vars)[0]);
    case '$isArray': {
      if (!Array.isArray(arg) || arg.length !== 1) {
        throw new Error('evaluator: $isArray takes a one-element list');
      }
      return Array.isArray(evalExpr(arg[0], doc, vars));
    }
    case '$let': {
      const spec = arg as { vars: Doc; in: unknown };
      const scope: Vars = { ...vars };
      for (const [name, value] of Object.entries(spec.vars)) {
        if (!/^[a-z][A-Za-z0-9_]*$/.test(name)) {
          throw new Error(`evaluator: invalid variable name ${name}`);
        }
        scope[name] = evalExpr(value, doc, vars);
      }
      return evalExpr(spec.in, doc, scope);
    }
    case '$cond': {
      const [ifExpr, thenExpr, elseExpr] = Array.isArray(arg)
        ? arg
        : [(arg as Doc).if, (arg as Doc).then, (arg as Doc).else];
      return truthy(evalExpr(ifExpr, doc, vars))
        ? evalExpr(thenExpr, doc, vars)
        : evalExpr(elseExpr, doc, vars);
    }
    case '$switch': {
      const spec = arg as {
        branches: Array<{ case: unknown; then: unknown }>;
        default?: unknown;
      };
      for (const branch of spec.branches) {
        if (truthy(evalExpr(branch.case, doc, vars))) {
          return evalExpr(branch.then, doc, vars);
        }
      }
      if (!('default' in spec))
        throw new Error('evaluator: $switch fell through');
      return evalExpr(spec.default, doc, vars);
    }
    case '$and':
      for (const item of arg as unknown[]) {
        if (!truthy(evalExpr(item, doc, vars))) return false;
      }
      return true;
    case '$or':
      for (const item of arg as unknown[]) {
        if (truthy(evalExpr(item, doc, vars))) return true;
      }
      return false;
    case '$not':
      return !truthy(args(arg, doc, vars)[0]);
    case '$eq':
    case '$ne':
    case '$lt':
    case '$lte':
    case '$gt':
    case '$gte': {
      const [a, b] = args(arg, doc, vars);
      const c = cmp(a, b);
      return {
        $eq: c === 0,
        $ne: c !== 0,
        $lt: c < 0,
        $lte: c <= 0,
        $gt: c > 0,
        $gte: c >= 0,
      }[op];
    }
    case '$in': {
      const [needle, haystack] = args(arg, doc, vars);
      if (!Array.isArray(haystack))
        throw new Error('evaluator: $in needs array');
      return haystack.some((item) => cmp(needle, item) === 0);
    }
    case '$abs': {
      const [value] = args(arg, doc, vars);
      return isNullish(value) ? null : Math.abs(numeric(value));
    }
    case '$add':
      return arithmetic(op, arg, doc, vars, (a, b) => a + b);
    case '$subtract':
      return arithmetic(op, arg, doc, vars, (a, b) => a - b);
    case '$multiply':
      return arithmetic(op, arg, doc, vars, (a, b) => a * b);
    case '$divide':
      return arithmetic(op, arg, doc, vars, (a, b) => a / b);
    case '$max': {
      const values = args(arg, doc, vars).filter((value) => !isNullish(value));
      if (values.length === 0) return null;
      return values.map(numeric).reduce((a, b) => (cmp(a, b) >= 0 ? a : b));
    }
    case '$round': {
      const [value, place] = args(arg, doc, vars);
      if (place !== 0) throw new Error('evaluator: only $round place 0');
      return isNullish(value) ? null : roundHalfEven(numeric(value));
    }
    case '$toDouble': {
      const [value] = args(arg, doc, vars);
      if (isNullish(value)) return null;
      return numeric(value);
    }
    case '$toUpper': {
      const [value] = args(arg, doc, vars);
      if (isNullish(value)) return '';
      return requireString(op, value).toUpperCase();
    }
    case '$trim':
    case '$ltrim':
    case '$rtrim': {
      const spec = arg as { input: unknown; chars?: unknown };
      const input = evalExpr(spec.input, doc, vars);
      if (isNullish(input)) return null;
      const chars =
        spec.chars === undefined
          ? ' \t\n\r '
          : requireString(op, evalExpr(spec.chars, doc, vars));
      return trimChars(
        requireString(op, input),
        chars,
        op !== '$rtrim',
        op !== '$ltrim',
      );
    }
    case '$regexMatch': {
      const spec = arg as { input: unknown; regex: unknown };
      const input = evalExpr(spec.input, doc, vars);
      if (isNullish(input)) return false;
      const regex = requireString(op, evalExpr(spec.regex, doc, vars));
      return new RegExp(regex).test(requireString(op, input));
    }
    case '$indexOfCP': {
      const [haystack, needle] = args(arg, doc, vars);
      if (isNullish(haystack)) return null;
      const cps = Array.from(requireString(op, haystack));
      const target = requireString(op, needle);
      return cps.findIndex((cp) => cp === target);
    }
    case '$substrCP': {
      const [value, start, count] = args(arg, doc, vars);
      const cps = Array.from(requireString(op, value));
      const s = numeric(start);
      const n = numeric(count);
      if (!Number.isInteger(s) || !Number.isInteger(n) || s < 0 || n < 0) {
        throw new Error('evaluator: $substrCP needs non-negative integers');
      }
      return cps.slice(s, s + n).join('');
    }
    case '$strLenCP':
      return Array.from(requireString(op, args(arg, doc, vars)[0])).length;
    default:
      throw new Error(`evaluator: unsupported operator ${op}`);
  }
}

function runPipeline(docs: Doc[], pipeline: Doc[]): Doc[] {
  let rows = docs;
  for (const stage of pipeline) {
    const [name] = Object.keys(stage);
    const spec = stage[name] as Doc;
    if (name === '$unwind') {
      const fieldPath = (spec.path as string).slice(1);
      const indexField = spec.includeArrayIndex as string;
      const next: Doc[] = [];
      for (const row of rows) {
        const value = getPath(row, fieldPath);
        if (Array.isArray(value) && value.length > 0) {
          value.forEach((element, index) => {
            next.push({
              ...setPath(row, fieldPath, element),
              [indexField]: index,
            });
          });
        } else if (
          !Array.isArray(value) &&
          value !== MISSING &&
          value !== null
        ) {
          next.push({ ...row, [indexField]: null });
        } else if (spec.preserveNullAndEmptyArrays === true) {
          next.push({ ...row, [indexField]: null });
        }
      }
      rows = next;
    } else if (name === '$project') {
      rows = rows.map((row) => {
        const out: Doc = {};
        for (const [key, expr] of Object.entries(spec)) {
          if (expr === 0 || expr === false) {
            if (key !== '_id') throw new Error('evaluator: only _id exclusion');
            continue;
          }
          if (expr === 1 || expr === true) {
            // Inclusion keeps the stored value as is; top-level paths only.
            if (key.includes('.')) {
              throw new Error('evaluator: only top-level inclusion');
            }
            if (key in row && row[key] !== undefined) out[key] = row[key];
            continue;
          }
          const value = evalExpr(expr, row, {});
          if (value !== MISSING) out[key] = value;
        }
        return out;
      });
    } else if (name === '$group') {
      if (spec._id !== null) throw new Error('evaluator: only _id null groups');
      if (rows.length === 0) return [];
      const out: Doc = { _id: null };
      for (const [key, acc] of Object.entries(spec)) {
        if (key === '_id') continue;
        const sumExpr = (acc as Doc).$sum;
        out[key] = rows.reduce((total, row) => {
          const value = evalExpr(sumExpr, row, {});
          return typeof value === 'number' ? total + value : total;
        }, 0);
      }
      rows = [out];
    } else {
      throw new Error(`evaluator: unsupported stage ${name}`);
    }
  }
  return rows;
}

// ---------------------------------------------------------------------------
// In-memory fake of the read-only DB facade.
// ---------------------------------------------------------------------------

type AggregateCall = { collection: string; pipeline: Doc[]; options: Doc };

function fakeDb(
  collections: Record<string, Doc[]>,
  failures: Record<string, Error> = {},
): ReadOnlyAuditDb & { calls: AggregateCall[]; counts: string[] } {
  const calls: AggregateCall[] = [];
  const counts: string[] = [];
  return {
    calls,
    counts,
    listCollectionNames: async () => Object.keys(collections),
    collection: (name: string) => ({
      countDocuments: async () => {
        counts.push(name);
        return (collections[name] ?? []).length;
      },
      aggregate: (pipeline: Doc[], options: Doc) => {
        calls.push({ collection: name, pipeline, options });
        return {
          toArray: async () => {
            if (failures[name]) throw failures[name];
            return runPipeline(collections[name] ?? [], pipeline);
          },
        };
      },
    }),
  };
}

function entry(
  field: string,
  assetScale: AssetScale,
  collection = 'things',
): MoneyFieldEntry {
  return {
    collection,
    field,
    assetScale,
    source: 'src/withdraw/schemas/withdraw.schema.ts:38',
    note: 'spec entry',
  };
}

type Row = {
  value?: unknown;
  currency?: unknown;
  containerPresent?: boolean;
  containerNotArray?: boolean;
};

function sumJs(rows: Row[], scale: AssetScale): Record<string, number> {
  const total: Record<string, number> = {};
  for (const key of flagKeysFor(scale)) total[key] = 0;
  for (const row of rows) {
    const flags = classifyMoneyRow(row, scale);
    for (const [key, value] of Object.entries(flags)) total[key] += value;
  }
  return total;
}

function sumPipeline(
  docs: Doc[],
  field: string,
  scale: AssetScale,
): Record<string, number> {
  const [batch] = planAuditBatches([entry(field, scale)]);
  const pipeline = buildBatchPipeline(batch);
  assertReadOnlyPipeline(pipeline);
  const [grouped] = runPipeline(docs, pipeline);
  const total: Record<string, number> = {};
  for (const key of flagKeysFor(scale)) {
    total[key] = grouped ? (grouped[`e0__${key}`] as number) : 0;
  }
  return total;
}

function docFor(row: Row): Doc {
  const doc: Doc = {};
  if (row.value !== undefined) doc.amount = row.value;
  if (row.currency !== undefined) doc.currency = row.currency;
  return doc;
}

const BOUNDARY_VALUES: unknown[] = [
  undefined,
  null,
  0,
  -0,
  1,
  -1,
  0.1 + 0.2,
  0.07 * 3,
  19.999999999,
  19.99999999,
  1e-7,
  0.000001,
  1.005,
  12.345,
  -12.34,
  1234.5678,
  5e7 * 0.07,
  0.01 * 123456789,
  123456789.12,
  1e14,
  1e20,
  1e80,
  9007199254740991,
  9007199254740992,
  Number.NaN,
  Number.POSITIVE_INFINITY,
  Number.NEGATIVE_INFINITY,
  '12.50',
  '+12.50',
  '12.345',
  '-0.00',
  '-3.1',
  '.5',
  '7.',
  '1000000000000000000',
  '1.000000000000000001',
  UINT256_MAX,
  `+${UINT256_MAX}`,
  `-000${UINT256_MAX}`,
  `1${UINT256_MAX}`,
  '1e-7',
  ' 12',
  'abc',
  '',
  true,
  new Date('2026-01-01T00:00:00Z'),
  [1, 2],
  { nested: 1 },
  mongo.Decimal128.fromString('12.345'),
  mongo.Long.fromString('9007199254740993'),
  mongo.Long.fromNumber(42),
];

// ---------------------------------------------------------------------------
// Classification math
// ---------------------------------------------------------------------------

describe('money precision math', () => {
  it('uses exact powers of ten', () => {
    expect(pow10(0)).toBe(1);
    expect(pow10(2)).toBe(100);
    expect(pow10(6)).toBe(1_000_000);
    expect(pow10(18)).toBe(1e18);
    expect(() => pow10(-1)).toThrow(RangeError);
    expect(() => pow10(1.5)).toThrow(RangeError);
  });

  it('pins the documented tolerance constants', () => {
    expect(RESIDUE_ABS_TOLERANCE_MINOR).toBe(1e-7);
    expect(RESIDUE_REL_TOLERANCE).toBe(16 * Number.EPSILON);
  });

  it('treats IEEE-754 artefacts of in-scale values as in scale', () => {
    expect(0.1 + 0.2).not.toBe(0.3);
    expect(exceedsDeclaredScale(0.1 + 0.2, 2)).toBe(false);
    expect(exceedsDeclaredScale(0.1 + 0.2, 1)).toBe(false);
    expect(exceedsDeclaredScale(0.07 * 3, 2)).toBe(false);
    expect(numberDecimalPlacesBucket(0.1 + 0.2, 2)).toBe('1');
  });

  it('flags 19.999999999 at 2dp: its residue is just over 1e-7 minor units', () => {
    const residue = scaledResidue(19.999999999, 2, 2);
    expect(residue.residue).toBeGreaterThan(1e-7);
    expect(residue.residue).toBeLessThan(1.1e-7);
    expect(residue.tolerance).toBe(1e-7);
    expect(exceedsDeclaredScale(19.999999999, 2)).toBe(true);
    expect(residueBucket(residue.residue)).toBe('le_1e_6');
  });

  it('flags sub-scale values and reports how far below the minor unit they are', () => {
    expect(exceedsDeclaredScale(1e-7, 6)).toBe(true);
    expect(exceedsDeclaredScale(1e-7, 2)).toBe(true);
    expect(exceedsDeclaredScale(0.000001, 6)).toBe(false);
    expect(exceedsDeclaredScale(1.005, 2)).toBe(true);
    expect(exceedsDeclaredScale(12.345, 2)).toBe(true);
    expect(exceedsDeclaredScale(1234.5678, 2)).toBe(true);
    expect(residueBucket(scaledResidue(1e-7, 6, 6).residue)).toBe('gt_1e_3');
    expect(residueBucket(scaledResidue(19.99999999, 2, 2).residue)).toBe(
      'le_1e_3',
    );
  });

  it('does not flag float noise on large 6dp products (the relative term)', () => {
    // 5e7 * 0.07 = 3500000.0000000005: 4.9e-4 micro-units off an integer,
    // which a pure 1e-7 absolute tolerance would wrongly call extra precision.
    const product = 5e7 * 0.07;
    const residue = scaledResidue(product, 6, 6);
    expect(residue.residue).toBeGreaterThan(1e-7);
    expect(residue.integral).toBe(true);
    expect(exceedsDeclaredScale(product, 6)).toBe(false);
    expect(exceedsDeclaredScale(0.01 * 123456789, 6)).toBe(false);
    expect(exceedsDeclaredScale(123456789.12, 2)).toBe(false);
  });

  it('keeps accumulated drift visible (it is real, just tiny)', () => {
    let total = 0;
    for (let i = 0; i < 1_000_000; i += 1) total += 0.01;
    expect(exceedsDeclaredScale(total, 2)).toBe(true);
    expect(residueBucket(scaledResidue(total, 2, 2).residue)).toBe('le_1e_3');
  });

  it('handles sign, negative zero and very large magnitudes', () => {
    expect(exceedsDeclaredScale(-12.34, 2)).toBe(false);
    expect(exceedsDeclaredScale(-0, 2)).toBe(false);
    expect(numberDecimalPlacesBucket(-0, 2)).toBe('0');
    expect(exceedsDeclaredScale(1e20, 2)).toBe(false);
    expect(numberDecimalPlacesBucket(1e20, 2)).toBe('0');
    expect(exceedsDeclaredScale(Number.NaN, 2)).toBe(false);
    expect(exceedsDeclaredScale(Number.POSITIVE_INFINITY, 2)).toBe(false);
  });

  it('buckets observed decimal places', () => {
    expect(numberDecimalPlacesBucket(12, 2)).toBe('0');
    expect(numberDecimalPlacesBucket(12.5, 2)).toBe('1');
    expect(numberDecimalPlacesBucket(12.25, 2)).toBe('2');
    expect(numberDecimalPlacesBucket(12.345, 2)).toBe('3-6');
    expect(numberDecimalPlacesBucket(0.000001, 6)).toBe('3-6');
    expect(numberDecimalPlacesBucket(1e-7, 6)).toBe('>6');
    expect(numberDecimalPlacesBucket(19.999999999, 6)).toBe('>6');
    expect(fractionDigitsBucket(0)).toBe('0');
    expect(fractionDigitsBucket(1)).toBe('1');
    expect(fractionDigitsBucket(2)).toBe('2');
    expect(fractionDigitsBucket(3)).toBe('3-6');
    expect(fractionDigitsBucket(6)).toBe('3-6');
    expect(fractionDigitsBucket(7)).toBe('>6');
    expect(fractionDigitsBucket(18)).toBe('>6');
  });

  it('keeps the bucket consistent with the declared-scale check (property)', () => {
    const random = mulberry32(0x5eed);
    const order = ['0', '1', '2', '3-6', '>6'];
    const declaredBucket: Record<number, string> = {
      0: '0',
      1: '1',
      2: '2',
      6: '3-6',
    };
    for (let i = 0; i < 4000; i += 1) {
      const k = Math.floor(random() * 8);
      const n = Math.floor(random() * 1e9) * (random() < 0.2 ? -1 : 1);
      const value = n / pow10(k);
      let significant = k;
      let m = Math.abs(n);
      while (significant > 0 && m % 10 === 0 && m !== 0) {
        significant -= 1;
        m /= 10;
      }
      if (n === 0) significant = 0;
      const expected =
        significant <= 2
          ? String(significant)
          : significant <= 6
            ? '3-6'
            : '>6';
      expect(numberDecimalPlacesBucket(value, 6)).toBe(expected);
      // exceeds(d) <=> the observed bucket lies beyond the declared one, for
      // every declared scale the buckets can express.
      for (const d of [0, 1, 2, 6]) {
        const bucket = numberDecimalPlacesBucket(value, d);
        expect(exceedsDeclaredScale(value, d)).toBe(
          order.indexOf(bucket) > order.indexOf(declaredBucket[d]),
        );
      }
    }
  });
});

describe('parseNumericString', () => {
  it('reads exact textual precision, trimming trailing zeros', () => {
    expect(parseNumericString('12.50')).toEqual({
      negative: false,
      zero: false,
      fractionDigits: 1,
      integerDigits: 2,
    });
    expect(parseNumericString('1.000000000000000001')).toMatchObject({
      fractionDigits: 18,
      integerDigits: 1,
    });
    expect(parseNumericString('1000000000000000000')).toMatchObject({
      fractionDigits: 0,
      integerDigits: 19,
    });
    expect(parseNumericString(UINT256_MAX)).toMatchObject({
      integerDigits: 78,
    });
    expect(parseNumericString('-0.00')).toMatchObject({
      negative: false,
      zero: true,
    });
    expect(parseNumericString('-3.1')).toMatchObject({ negative: true });
    expect(parseNumericString('+007')).toMatchObject({ integerDigits: 1 });
    expect(parseNumericString('.5')).toMatchObject({ fractionDigits: 1 });
    expect(parseNumericString('5.')).toMatchObject({ fractionDigits: 0 });
  });

  it('rejects anything that is not a plain decimal', () => {
    for (const text of [
      '',
      '.',
      '-',
      '1e-7',
      ' 12',
      '12 ',
      '1,000',
      'abc',
      'NaN',
      '0x10',
    ]) {
      expect(parseNumericString(text)).toBeNull();
    }
  });
});

describe('bsonTypeOf', () => {
  it('mirrors how the driver stores JS values', () => {
    expect(bsonTypeOf(undefined)).toBe('missing');
    expect(bsonTypeOf(null)).toBe('null');
    expect(bsonTypeOf(12)).toBe('int');
    expect(bsonTypeOf(2 ** 31)).toBe('double');
    expect(bsonTypeOf(12.5)).toBe('double');
    expect(bsonTypeOf(-0)).toBe('double');
    expect(bsonTypeOf(Number.NaN)).toBe('double');
    expect(bsonTypeOf('1')).toBe('string');
    expect(bsonTypeOf(mongo.Decimal128.fromString('1.5'))).toBe('decimal');
    expect(bsonTypeOf(mongo.Long.fromNumber(5))).toBe('long');
    expect(bsonTypeOf(true)).toBe('bool');
    expect(bsonTypeOf([1])).toBe('array');
    expect(bsonTypeOf({})).toBe('object');
  });
});

describe('classifyMoneyRow', () => {
  it('classifies a clean THB amount', () => {
    const flags = classifyMoneyRow({ value: 12.5, currency: 'THB' }, THB_USD);
    expect(flags).toMatchObject({
      rows: 1,
      number: 1,
      exceeds_scale: 0,
      dp_1: 1,
      cur0_rows: 1,
      cur0_exceeds: 0,
    });
  });

  it('applies the per-currency scale, case-insensitively', () => {
    expect(
      classifyMoneyRow({ value: 1.234567, currency: 'usd' }, THB_USD),
    ).toMatchObject({ exceeds_scale: 0, cur1_rows: 1 });
    expect(
      classifyMoneyRow({ value: 1.234567, currency: ' thb ' }, THB_USD),
    ).toMatchObject({ exceeds_scale: 1, cur0_exceeds: 1, residue_gt_1e_3: 1 });
    expect(
      classifyMoneyRow({ value: 1.5, currency: 'CUSD' }, THB_USD),
    ).toMatchObject({ cur3_rows: 1 });
  });

  it('never asserts a scale for an unknown or missing currency', () => {
    expect(
      classifyMoneyRow({ value: 1.2345678, currency: 'XYZ' }, THB_USD),
    ).toMatchObject({ currency_unrecognized: 1, exceeds_scale: 0, dp_gt_6: 1 });
    expect(classifyMoneyRow({ value: 1.23 }, THB_USD)).toMatchObject({
      currency_missing: 1,
      exceeds_scale: 0,
    });
    expect(
      classifyMoneyRow({ value: 1.23, currency: 42 }, THB_USD),
    ).toMatchObject({ currency_unrecognized: 1 });
  });

  it('separates missing, null and non-number types', () => {
    expect(classifyMoneyRow({}, FIXED_2)).toMatchObject({ missing: 1 });
    expect(classifyMoneyRow({ value: null }, FIXED_2)).toMatchObject({
      null: 1,
    });
    expect(classifyMoneyRow({ value: 'abc' }, FIXED_2)).toMatchObject({
      string: 1,
      numeric_string: 0,
    });
    expect(
      classifyMoneyRow({ value: mongo.Decimal128.fromString('1') }, FIXED_2),
    ).toMatchObject({ decimal: 1 });
    expect(classifyMoneyRow({ value: true }, FIXED_2)).toMatchObject({
      other: 1,
    });
  });

  it('counts NaN and Infinity without measuring them', () => {
    expect(classifyMoneyRow({ value: Number.NaN }, FIXED_2)).toMatchObject({
      number: 1,
      nan: 1,
      negative: 0,
      exceeds_scale: 0,
    });
    expect(
      classifyMoneyRow({ value: Number.NEGATIVE_INFINITY }, FIXED_2),
    ).toMatchObject({ infinity: 1, negative: 0 });
  });

  it('counts -0 as zero, not negative', () => {
    expect(classifyMoneyRow({ value: -0 }, FIXED_2)).toMatchObject({
      zero: 1,
      negative: 0,
      dp_0: 1,
    });
  });

  it('flags magnitudes that cannot round-trip through a JS integer', () => {
    expect(classifyMoneyRow({ value: 1e14 }, FIXED_2)).toMatchObject({
      beyond_safe_integer: 1,
      exceeds_scale: 0,
    });
    expect(
      classifyMoneyRow({ value: 9007199254740991 }, POINTS_0),
    ).toMatchObject({ beyond_safe_integer: 0 });
    expect(
      classifyMoneyRow({ value: 9007199254740992 }, POINTS_0),
    ).toMatchObject({ beyond_safe_integer: 1 });
  });

  it('measures numeric strings exactly and still counts them as strings', () => {
    expect(classifyMoneyRow({ value: '12.345' }, FIXED_2)).toMatchObject({
      string: 1,
      numeric_string: 1,
      exceeds_scale: 1,
      dp_3_6: 1,
      residue_le_1e_6: 0,
      residue_le_1e_3: 0,
      residue_gt_1e_3: 0,
    });
    expect(classifyMoneyRow({ value: '-0.00' }, FIXED_2)).toMatchObject({
      zero: 1,
      negative: 0,
    });
  });

  it('treats 18-decimal token amounts as base-unit strings', () => {
    expect(
      classifyMoneyRow({ value: '1000000000000000000' }, ONCHAIN),
    ).toMatchObject({
      string: 1,
      numeric_string: 1,
      exceeds_scale: 0,
      exceeds_numeric_78: 0,
      dp_0: 1,
    });
    expect(classifyMoneyRow({ value: UINT256_MAX }, ONCHAIN)).toMatchObject({
      exceeds_numeric_78: 0,
    });
    expect(
      classifyMoneyRow({ value: `1${UINT256_MAX}` }, ONCHAIN),
    ).toMatchObject({ exceeds_numeric_78: 1 });
    expect(
      classifyMoneyRow({ value: '1.000000000000000001' }, ONCHAIN),
    ).toMatchObject({ exceeds_scale: 1, dp_gt_6: 1 });
    expect(
      classifyMoneyRow({ value: '1.000000000000000001' }, FIXED_6),
    ).toMatchObject({ exceeds_scale: 1 });
    expect(classifyMoneyRow({ value: 1e80 }, ONCHAIN)).toMatchObject({
      exceeds_numeric_78: 1,
      beyond_safe_integer: 1,
    });
  });

  it('keeps an empty container out of every value counter', () => {
    const flags = classifyMoneyRow({ containerPresent: false }, FIXED_2);
    expect(flags.rows).toBe(1);
    expect(flags.container_empty).toBe(1);
    const others = Object.entries(flags).filter(
      ([key]) => key !== 'rows' && key !== 'container_empty',
    );
    expect(others.every(([, value]) => value === 0)).toBe(true);
  });

  it('counts a non-array container apart from an empty one, and measures nothing in it', () => {
    const flags = classifyMoneyRow(
      { containerPresent: false, containerNotArray: true, value: 12.345 },
      FIXED_2,
    );
    expect(flags).toMatchObject({
      rows: 1,
      container_not_array: 1,
      container_empty: 0,
    });
    const others = Object.entries(flags).filter(
      ([key]) => key !== 'rows' && key !== 'container_not_array',
    );
    expect(others.every(([, value]) => value === 0)).toBe(true);
    expect(
      classifyMoneyRow({ containerPresent: false }, FIXED_2),
    ).toMatchObject({ container_empty: 1, container_not_array: 0 });
  });

  it('reports a residue up to 1e-6 minor units as float drift, not as exceeding scale', () => {
    expect(FLOAT_DRIFT_MAX_RESIDUE_MINOR).toBe(1e-6);
    // 19.999999999 at 2dp is 1.00000008e-7 satang off: over the noise floor,
    // under the drift ceiling.
    expect(
      classifyMoneyRow({ value: 19.999999999, currency: 'THB' }, THB_USD),
    ).toMatchObject({
      exceeds_scale: 0,
      float_drift: 1,
      residue_le_1e_6: 1,
      cur0_rows: 1,
      cur0_exceeds: 0,
    });
    // 19.99999999 at 2dp is just over 1e-6 satang off: real extra precision.
    expect(classifyMoneyRow({ value: 19.99999999 }, FIXED_2)).toMatchObject({
      exceeds_scale: 1,
      float_drift: 0,
      residue_le_1e_3: 1,
    });
    expect(classifyMoneyRow({ value: 12.345 }, FIXED_2)).toMatchObject({
      exceeds_scale: 1,
      float_drift: 0,
      residue_gt_1e_3: 1,
    });
    // In-tolerance IEEE noise is neither.
    expect(classifyMoneyRow({ value: 0.1 + 0.2 }, FIXED_2)).toMatchObject({
      exceeds_scale: 0,
      float_drift: 0,
      residue_le_1e_6: 0,
    });
    // No scale is asserted for an unknown currency, so no drift either.
    expect(
      classifyMoneyRow({ value: 19.999999999, currency: 'XYZ' }, THB_USD),
    ).toMatchObject({ exceeds_scale: 0, float_drift: 0 });
    // A string's precision is exact text, never drift.
    expect(classifyMoneyRow({ value: '19.999999999' }, FIXED_2)).toMatchObject({
      exceeds_scale: 1,
      float_drift: 0,
    });
    // The server-side pipeline draws the same line.
    const rows: Row[] = [
      { value: 19.999999999, currency: 'THB' },
      { value: 19.99999999, currency: 'THB' },
      { value: 1.2345675, currency: 'USD' },
    ];
    const expected = sumJs(rows, THB_USD);
    expect(expected).toMatchObject({
      float_drift: 1,
      exceeds_scale: 2,
      residue_le_1e_6: 1,
      residue_le_1e_3: 1,
      residue_gt_1e_3: 1,
      cur0_exceeds: 1,
      cur1_exceeds: 1,
    });
    expect(sumPipeline(rows.map(docFor), 'amount', THB_USD)).toEqual(expected);
  });

  it('assigns every measurable row exactly one decimal-places bucket', () => {
    for (const value of BOUNDARY_VALUES) {
      for (const scale of [FIXED_2, FIXED_6, POINTS_0, ONCHAIN, THB_USD]) {
        const flags = classifyMoneyRow({ value, currency: 'THB' }, scale);
        const buckets =
          flags.dp_0 + flags.dp_1 + flags.dp_2 + flags.dp_3_6 + flags.dp_gt_6;
        const measurable =
          flags.numeric_string + flags.number - flags.nan - flags.infinity;
        expect(buckets).toBe(measurable);
        const types =
          flags.missing +
          flags.null +
          flags.number +
          flags.string +
          flags.decimal +
          flags.other;
        expect(types).toBe(1);
      }
    }
  });
});

// ---------------------------------------------------------------------------
// Inventory
// ---------------------------------------------------------------------------

describe('MONEY_FIELD_INVENTORY', () => {
  it('passes structural validation', () => {
    expect(validateInventory(MONEY_FIELD_INVENTORY)).toEqual([]);
  });

  it('cites a schema line that declares each field', () => {
    for (const item of MONEY_FIELD_INVENTORY) {
      const [file, line] = item.source.split(':');
      const absolute = path.join(API_ROOT, file);
      expect(existsSync(absolute)).toBe(true);
      const text = readFileSync(absolute, 'utf8').split('\n')[Number(line) - 1];
      const leaf = item.field.split('.').pop();
      expect({ source: item.source, text }).toEqual({
        source: item.source,
        text: expect.stringMatching(new RegExp(`^\\s+${leaf}[?!]?:`)),
      });
    }
  });

  it('declares each currency field in the same schema file as its amount', () => {
    for (const item of MONEY_FIELD_INVENTORY) {
      if (item.assetScale.kind !== 'by-field') continue;
      const [file] = item.source.split(':');
      const leaf = item.assetScale.currencyField.split('.').pop();
      const declared = readFileSync(path.join(API_ROOT, file), 'utf8')
        .split('\n')
        .some((text) => new RegExp(`^\\s+${leaf}[?!]?:`).test(text));
      expect({ entry: `${item.collection}.${item.field}`, declared }).toEqual({
        entry: `${item.collection}.${item.field}`,
        declared: true,
      });
    }
  });

  it('inventories the remaining caps, minor-unit totals and task points', () => {
    const find = (collection: string, field: string) =>
      MONEY_FIELD_INVENTORY.find(
        (e) => e.collection === collection && e.field === field,
      );
    const finest = { kind: 'fixed', decimals: 6 };
    expect(find('referralprogrammes', 'inviter_max_cap')?.assetScale).toEqual(
      finest,
    );
    expect(
      find('referralprogrammes', 'bonus_period_max_cap')?.assetScale,
    ).toEqual(finest);
    for (const [collection, field] of [
      ['quest_task_conversion_state', 'active_thb_minor'],
      ['attribution_events', 'gmv_satang'],
      ['spend_import_jobs', 'parsed_sum_minor'],
      ['spend_import_jobs', 'file_sum_minor'],
    ]) {
      expect({
        entry: `${collection}.${field}`,
        scale: find(collection, field)?.assetScale,
      }).toEqual({
        entry: `${collection}.${field}`,
        scale: { kind: 'fixed', decimals: 0 },
      });
    }
    expect(
      find('gogosense_activation_events', 'catalog_max_cap')?.assetScale,
    ).toEqual({
      kind: 'by-field',
      currencyField: 'catalog_currency',
      scales: expect.objectContaining({ THB: 2, USD: 6, VND: 0, PHP: 2 }),
    });
    const extraPoint = find('quests', 'tasks.$[].extra_point');
    expect(extraPoint?.assetScale).toEqual({ kind: 'points', decimals: 0 });
    expect(extraPoint?.note).toMatch(/multiplier/i);
    expect(extraPoint?.note).toMatch(/confirm/i);
  });

  it('scales each Max cap by the currency stored beside it', () => {
    const find = (collection: string, field: string) =>
      MONEY_FIELD_INVENTORY.find(
        (e) => e.collection === collection && e.field === field,
      )?.assetScale;
    const market = expect.objectContaining({ THB: 2, USD: 6, VND: 0, PHP: 2 });
    expect(find('conversions', 'catalog_max_cap')).toEqual({
      kind: 'by-field',
      currencyField: 'catalog_currency',
      scales: market,
    });
    for (const field of ['max_cap', 'upsize_max_cap']) {
      expect({ field, scale: find('offers', field) }).toEqual({
        field,
        scale: { kind: 'by-field', currencyField: 'currency', scales: market },
      });
    }
    // The ledger amounts on a conversion keep the ledger currency.
    expect(find('conversions', 'payout')).toEqual({
      kind: 'by-field',
      currencyField: 'currency',
      scales: { THB: 2, USD: 6 },
    });
  });

  it('covers the money collections the migration waves depend on', () => {
    const collections = new Set(MONEY_FIELD_INVENTORY.map((e) => e.collection));
    for (const name of [
      'withdraws',
      'conversions',
      'points',
      'usermycashbacks',
      'walletadjustments',
      'coupons',
      'withdraw_fee_coupons',
      'withdraw_fee_coupon_redemptions',
      'gogopass_benefit_redemptions',
      'quests',
      'commerce_orders',
      'commerce_carts',
      'commerce_payment_attempts',
      'catalog_products',
      'membershiptiers',
      'feerates',
    ]) {
      expect(collections.has(name)).toBe(true);
    }
  });

  it('declares the plan scales for ledger and stablecoin amounts', () => {
    const find = (collection: string, field: string) =>
      MONEY_FIELD_INVENTORY.find(
        (e) => e.collection === collection && e.field === field,
      );
    expect(find('withdraws', 'amount_total')?.assetScale).toEqual({
      kind: 'by-field',
      currencyField: 'currency',
      scales: expect.objectContaining({ THB: 2, USD: 6, USDT: 6, cUSD: 6 }),
    });
    expect(
      find('withdraws', 'authorization_amount_atomic')?.assetScale,
    ).toEqual({
      kind: 'onchain-base-units',
    });
    expect(find('points', 'point')?.assetScale).toEqual({
      kind: 'points',
      decimals: 0,
    });
    expect(find('usermycashbacks', 'balance.$[].amount')?.assetScale).toEqual(
      expect.objectContaining({ currencyField: 'balance.$[].currency' }),
    );
  });

  // #2986 — the Solana rail's ledger row (contract v0 §6.7): the USDC amount
  // is on-chain base units like authorization_amount_atomic, and the THB side
  // is integer satang. All are decimal strings. FX fields are ratios and stay
  // out.
  it('inventories the Solana payout amounts and leaves the FX ratios out', () => {
    const find = (field: string) =>
      MONEY_FIELD_INVENTORY.find(
        (e) => e.collection === 'withdraws' && e.field === field,
      )?.assetScale;
    expect(find('solana_amount_atomic')).toEqual({
      kind: 'onchain-base-units',
    });
    for (const field of [
      'solana_requested_minor',
      'solana_fee_minor',
      'solana_fee_policy_minor',
      'solana_fee_floor_minor',
      'solana_net_minor',
      'solana_value_minor',
      'solana_deducted_minor',
      'solana_remainder_minor',
    ]) {
      expect({ field, scale: find(field) }).toEqual({
        field,
        scale: { kind: 'fixed', decimals: 0 },
      });
    }
    expect(
      MONEY_FIELD_INVENTORY.filter((e) => e.field.startsWith('solana_fx_')),
    ).toEqual([]);
  });

  it('rejects malformed entries', () => {
    const bad: MoneyFieldEntry[] = [
      entry('', FIXED_2),
      entry('a.$b', FIXED_2),
      entry('a..b', FIXED_2),
      entry('ok', { kind: 'fixed', decimals: 1.5 }),
      entry('ok2', { kind: 'points', decimals: 19 }),
      entry('arr.$[].x', {
        kind: 'by-field',
        currencyField: 'other.$[].currency',
        scales: { THB: 2 },
      }),
      entry('y', { kind: 'by-field', currencyField: 'currency', scales: {} }),
      entry('z', {
        kind: 'by-field',
        currencyField: 'currency',
        scales: { usd: 6, USD: 6 },
      }),
      { ...entry('w', FIXED_2), source: 'somewhere.ts' },
      entry('dup', FIXED_2),
      entry('dup', FIXED_2),
    ];
    const errors = validateInventory(bad);
    expect(errors.length).toBeGreaterThanOrEqual(10);
    expect(errors.join('\n')).toMatch(/duplicate/i);
  });
});

describe('splitArrayPath', () => {
  it('maps $[] segments to unwind prefixes and a post-unwind path', () => {
    expect(splitArrayPath('amount_total')).toEqual({
      unwindPrefixes: [],
      path: 'amount_total',
    });
    expect(splitArrayPath('withdraw_regions.$[].feeWithdraw')).toEqual({
      unwindPrefixes: ['withdraw_regions'],
      path: 'withdraw_regions.feeWithdraw',
    });
    expect(splitArrayPath('a.$[].b.$[].c')).toEqual({
      unwindPrefixes: ['a', 'a.b'],
      path: 'a.b.c',
    });
  });
});

// ---------------------------------------------------------------------------
// Pipeline: read-only by construction and equivalent to the pure functions.
// ---------------------------------------------------------------------------

describe('aggregation pipeline', () => {
  it('only ever contains $unwind, $project and $group stages', () => {
    for (const batch of planAuditBatches(MONEY_FIELD_INVENTORY)) {
      const pipeline = buildBatchPipeline(batch);
      expect(() => assertReadOnlyPipeline(pipeline)).not.toThrow();
      for (const stage of pipeline) {
        expect(['$unwind', '$project', '$group']).toContain(
          Object.keys(stage)[0],
        );
      }
      expect(JSON.stringify(pipeline)).not.toMatch(/"\$(out|merge)"/);
    }
  });

  it('refuses any stage outside the allowlist', () => {
    const outStage = { ['$' + 'out']: 'copy' };
    const mergeStage = { ['$' + 'merge']: { into: 'copy' } };
    expect(() => assertReadOnlyPipeline([outStage])).toThrow(/read-only/);
    expect(() => assertReadOnlyPipeline([mergeStage])).toThrow(/read-only/);
    expect(() =>
      assertReadOnlyPipeline([{ $lookup: { from: 'x', pipeline: [] } }]),
    ).toThrow(/read-only/);
    expect(() =>
      assertReadOnlyPipeline([{ $project: {}, $group: { _id: null } }]),
    ).toThrow(/one operator/);
    expect(() => assertReadOnlyPipeline([])).toThrow(/empty/);
  });

  it('scans each collection once per array shape', () => {
    const batches = planAuditBatches(MONEY_FIELD_INVENTORY);
    const conversions = batches.filter((b) => b.collection === 'conversions');
    expect(conversions).toHaveLength(1);
    expect(conversions[0].entries.length).toBeGreaterThan(5);
    const feerates = batches.filter((b) => b.collection === 'feerates');
    expect(feerates.map((b) => b.unwindPrefixes)).toEqual(
      expect.arrayContaining([[], ['withdraw_regions']]),
    );
  });

  it.each([
    ['fixed(2)', FIXED_2],
    ['fixed(6)', FIXED_6],
    ['points(0)', POINTS_0],
    ['onchain', ONCHAIN],
    ['by-field', THB_USD],
  ])('computes the same counts as the pure classifier: %s', (_label, scale) => {
    const currencies: unknown[] = [
      undefined,
      null,
      'THB',
      'thb',
      ' usd ',
      'cUSD',
      'XYZ',
      '',
      7,
    ];
    const rows: Row[] = [];
    BOUNDARY_VALUES.forEach((value, index) => {
      rows.push({
        value,
        currency: currencies[index % currencies.length],
        containerPresent: true,
      });
    });
    expect(sumPipeline(rows.map(docFor), 'amount', scale)).toEqual(
      sumJs(rows, scale),
    );
  });

  it('agrees with the pure classifier on random rows', () => {
    const random = mulberry32(42);
    const pick = <T>(items: T[]) => items[Math.floor(random() * items.length)];
    const rows: Row[] = [];
    for (let i = 0; i < 600; i += 1) {
      const k = Math.floor(random() * 9);
      const n = Math.floor(random() * 1e12) - 1e11;
      const value = pick<unknown>([
        n / pow10(k),
        (n / pow10(k)) * 1.1,
        String(n),
        `${n}.${Math.floor(random() * 1e8)}`,
        pick(BOUNDARY_VALUES),
      ]);
      rows.push({
        value,
        currency: pick<unknown>([
          'THB',
          'USD',
          'usdt',
          'cusd',
          'EUR',
          undefined,
        ]),
        containerPresent: true,
      });
    }
    for (const scale of [FIXED_2, FIXED_6, POINTS_0, ONCHAIN, THB_USD]) {
      expect(sumPipeline(rows.map(docFor), 'amount', scale)).toEqual(
        sumJs(rows, scale),
      );
    }
  });

  it('unwinds arrays and counts empty containers separately', () => {
    const scale: AssetScale = {
      kind: 'by-field',
      currencyField: 'items.$[].currency',
      scales: { THB: 2, USD: 6 },
    };
    const docs: Doc[] = [
      {
        items: [
          { amount: 1.5, currency: 'THB' },
          { amount: 1.234, currency: 'THB' },
        ],
      },
      { items: [] },
      {},
      { items: null },
      { items: [{ currency: 'USD' }, { amount: '2.5', currency: 'usd' }] },
    ];
    const [batch] = planAuditBatches([entry('items.$[].amount', scale)]);
    expect(batch.unwindPrefixes).toEqual(['items']);
    const [grouped] = runPipeline(docs, buildBatchPipeline(batch));
    const expected = sumJs(
      [
        { value: 1.5, currency: 'THB' },
        { value: 1.234, currency: 'THB' },
        { containerPresent: false },
        { containerPresent: false },
        { containerPresent: false },
        { value: undefined, currency: 'USD' },
        { value: '2.5', currency: 'usd' },
      ],
      scale,
    );
    for (const key of flagKeysFor(scale)) {
      expect({ key, value: grouped[`e0__${key}`] }).toEqual({
        key,
        value: expected[key],
      });
    }
    expect(expected.container_empty).toBe(3);
    expect(expected.exceeds_scale).toBe(1);
  });

  it('checks a container is an array in a $project before unwinding it', () => {
    const [batch] = planAuditBatches([entry('items.$[].amount', FIXED_2)]);
    const pipeline = buildBatchPipeline(batch);
    expect(pipeline.map((stage) => Object.keys(stage)[0])).toEqual([
      '$project',
      '$unwind',
      '$project',
      '$group',
    ]);
    expect(JSON.stringify(pipeline[0])).toContain('"$isArray"');
    // Scalar batches need no container check.
    const [flat] = planAuditBatches([entry('amount', FIXED_2)]);
    expect(
      buildBatchPipeline(flat).map((stage) => Object.keys(stage)[0]),
    ).toEqual(['$project', '$group']);
  });

  it('reports non-array, non-null containers as container_not_array', () => {
    const scale: AssetScale = {
      kind: 'by-field',
      currencyField: 'items.$[].currency',
      scales: { THB: 2, USD: 6 },
    };
    const docs: Doc[] = [
      { items: [{ amount: 1.5, currency: 'THB' }], note: 'kept out' },
      { items: 5 },
      { items: 'not-a-list' },
      { items: { amount: 12.345, currency: 'THB' } },
      { items: null },
      {},
      { items: [] },
    ];
    const [batch] = planAuditBatches([entry('items.$[].amount', scale)]);
    const [grouped] = runPipeline(docs, buildBatchPipeline(batch));
    const notArray: Row = { containerPresent: false, containerNotArray: true };
    const empty: Row = { containerPresent: false };
    const expected = sumJs(
      [
        { value: 1.5, currency: 'THB' },
        notArray,
        notArray,
        notArray,
        empty,
        empty,
        empty,
      ],
      scale,
    );
    for (const key of flagKeysFor(scale)) {
      expect({ key, value: grouped[`e0__${key}`] }).toEqual({
        key,
        value: expected[key],
      });
    }
    expect(expected.container_not_array).toBe(3);
    expect(expected.container_empty).toBe(3);
    // The object container's amount is not an array element, so never measured.
    expect(expected.exceeds_scale).toBe(0);
    expect(expected.number).toBe(1);
  });

  it('checks every nested container before unwinding it', () => {
    const docs: Doc[] = [
      { a: [{ b: 5 }, { b: [{ c: 1 }] }, { b: [] }] },
      { a: 7 },
      { a: [] },
    ];
    const [batch] = planAuditBatches([entry('a.$[].b.$[].c', FIXED_2)]);
    const pipeline = buildBatchPipeline(batch);
    expect(pipeline.map((stage) => Object.keys(stage)[0])).toEqual([
      '$project',
      '$unwind',
      '$project',
      '$unwind',
      '$project',
      '$group',
    ]);
    const [grouped] = runPipeline(docs, pipeline);
    expect(grouped.e0__rows).toBe(5);
    expect(grouped.e0__container_not_array).toBe(2);
    expect(grouped.e0__container_empty).toBe(2);
    expect(grouped.e0__dp_0).toBe(1);
  });

  it('unwinds nested arrays', () => {
    const docs: Doc[] = [
      { a: [{ b: [{ c: 1.25 }, { c: 1.255 }] }, { b: [] }] },
      { a: [] },
    ];
    const [batch] = planAuditBatches([entry('a.$[].b.$[].c', FIXED_2)]);
    const [grouped] = runPipeline(docs, buildBatchPipeline(batch));
    expect(grouped.e0__rows).toBe(4);
    expect(grouped.e0__container_empty).toBe(2);
    expect(grouped.e0__exceeds_scale).toBe(1);
    expect(grouped.e0__dp_2).toBe(1);
  });
});

// ---------------------------------------------------------------------------
// Audit runner over the fake DB
// ---------------------------------------------------------------------------

const PII_SENTINEL = 'member-9f3c@example.com';
const VALUE_SENTINEL = 98765.4321987;

function seededCollections(): Record<string, Doc[]> {
  return {
    withdraws: [
      { amount_total: 100.25, amount_net: 95.25, currency: 'THB' },
      { amount_total: VALUE_SENTINEL, amount_net: 1.5, currency: 'THB' },
      { amount_total: 12.345678, amount_net: 12, currency: 'USDT' },
      { amount_total: PII_SENTINEL, amount_net: null, currency: 'THB' },
      {
        amount_total: 5,
        amount_net: 5,
        currency: 'cUSD',
        authorization_amount_atomic: '5000000000000000000',
      },
    ],
    points: [{ point: 10 }, { point: 10.5 }, { point: -3 }],
  };
}

describe('runMoneyPrecisionAudit', () => {
  it('reports counts only, never document values', async () => {
    const db = fakeDb(seededCollections());
    const report = await runMoneyPrecisionAudit(db, {
      collections: ['withdraws', 'points'],
      now: () => new Date('2026-09-27T00:00:00Z'),
      target: {
        hosts: ['db.internal:27017'],
        database: 'test',
        databaseSource: 'uri',
      },
    });

    const total = report.entries.find(
      (e) => e.collection === 'withdraws' && e.field === 'amount_total',
    );
    expect(total.status).toBe('ok');
    expect(total.counts.rows).toBe(5);
    expect(total.counts.docs_in_collection).toBe(5);
    expect(total.counts.types).toMatchObject({
      number: 4,
      string: 1,
      numeric_string: 0,
    });
    expect(total.counts.exceeds_scale).toBe(1);
    expect(total.counts.currency.by_code.THB).toEqual({
      rows: 2,
      exceeds_scale: 1,
    });
    expect(total.counts.currency.by_code.USDT).toEqual({
      rows: 1,
      exceeds_scale: 0,
    });
    expect(total.counts.currency.by_code.cUSD).toEqual({
      rows: 1,
      exceeds_scale: 0,
    });
    expect(total.findings).toEqual(
      expect.arrayContaining(['exceeds_scale', 'string']),
    );

    const net = report.entries.find(
      (e) => e.collection === 'withdraws' && e.field === 'amount_net',
    );
    expect(net.counts.null).toBe(1);
    expect(net.observations).toContain('null');

    const atomic = report.entries.find(
      (e) => e.field === 'authorization_amount_atomic',
    );
    expect(atomic.counts.types.numeric_string).toBe(1);
    expect(atomic.counts.missing).toBe(4);
    expect(atomic.findings).toEqual([]);

    const point = report.entries.find((e) => e.collection === 'points');
    expect(point.counts.exceeds_scale).toBe(1);
    expect(point.counts.negative).toBe(1);

    expect(report.mode).toBe('read-only');
    expect(report.target).toEqual({
      hosts: ['db.internal:27017'],
      database: 'test',
      database_source: 'uri',
    });
    expect(report.summary.entries_with_findings).toBeGreaterThan(0);

    const serialized =
      JSON.stringify(report) + formatMoneyPrecisionReport(report);
    expect(serialized).not.toContain(PII_SENTINEL);
    expect(serialized).not.toContain('98765');
    expect(serialized).not.toContain('12.345678');
    expect(serialized).not.toContain('5000000000000000000');
  });

  it('runs one aggregation per batch with a bounded, labelled, read-only call', async () => {
    const db = fakeDb(seededCollections());
    await runMoneyPrecisionAudit(db, {
      collections: ['withdraws'],
      maxTimeMS: 5000,
    });
    expect(db.calls).toHaveLength(1);
    expect(db.calls[0].options).toMatchObject({
      maxTimeMS: 5000,
      comment: 'audit-money-precision',
    });
    expect(db.counts).toEqual(['withdraws']);
  });

  it('marks collections that do not exist instead of scanning them', async () => {
    const db = fakeDb({ points: [{ point: 1 }] });
    const report = await runMoneyPrecisionAudit(db, {
      collections: ['points', 'withdraws'],
    });
    const withdraws = report.entries.filter(
      (e) => e.collection === 'withdraws',
    );
    expect(withdraws.length).toBeGreaterThan(0);
    expect(withdraws.every((e) => e.status === 'collection-missing')).toBe(
      true,
    );
    expect(db.calls.map((c) => c.collection)).toEqual(['points']);
    expect(report.summary.entries_collection_missing).toBe(withdraws.length);
  });

  it('reports a failed batch by error code only (server messages can quote values)', async () => {
    const failure = Object.assign(
      new Error(`Failed to parse number '${PII_SENTINEL}' in $convert`),
      { name: 'MongoServerError', code: 241, codeName: 'ConversionFailure' },
    );
    const db = fakeDb(seededCollections(), { points: failure });
    const report = await runMoneyPrecisionAudit(db, {
      collections: ['points', 'withdraws'],
    });
    const point = report.entries.find((e) => e.collection === 'points');
    expect(point.status).toBe('error');
    expect(point.error).toEqual({
      name: 'MongoServerError',
      code: 241,
      code_name: 'ConversionFailure',
    });
    expect(report.summary.entries_error).toBe(1);
    expect(JSON.stringify(report)).not.toContain(PII_SENTINEL);
    expect(
      report.entries
        .filter((e) => e.collection === 'withdraws')
        .every((e) => e.status === 'ok'),
    ).toBe(true);
  });

  it('reports a non-array container as a finding, counts only', async () => {
    const db = fakeDb({
      usermycashbacks: [
        { balance: [{ amount: 10.5, currency: 'THB' }] },
        { balance: { amount: VALUE_SENTINEL, currency: 'THB' } },
        { balance: [] },
      ],
    });
    const report = await runMoneyPrecisionAudit(db, {
      collections: ['usermycashbacks'],
    });
    const balance = report.entries.find(
      (e) => e.field === 'balance.$[].amount',
    );
    expect(balance.counts).toMatchObject({
      rows: 3,
      containers_without_elements: 1,
      containers_not_array: 1,
      present: 1,
      exceeds_scale: 0,
    });
    expect(balance.findings).toEqual(['container_not_array']);
    expect(balance.observations).toContain('containers_without_elements');
    expect(report.summary.finding_totals).toEqual({
      container_not_array: { entries: 1, rows: 1 },
    });
    expect(moneyAuditExitCode(report, true)).toBe(3);
    const text = formatMoneyPrecisionReport(report);
    expect(text).toContain('non-array containers 1');
    expect(JSON.stringify(report) + text).not.toContain('98765');
  });

  it('keeps float drift an observation that never trips --fail-on-findings', async () => {
    const drift = await runMoneyPrecisionAudit(
      fakeDb({
        walletadjustments: [
          { amount: 19.999999999, currency: 'THB' },
          { amount: 5, currency: 'USD' },
        ],
      }),
      { collections: ['walletadjustments'] },
    );
    const [adjustment] = drift.entries;
    expect(adjustment.counts.exceeds_scale).toBe(0);
    expect(adjustment.counts.float_drift).toBe(1);
    expect(adjustment.counts.exceeds_scale_residue_minor_units.le_1e_6).toBe(1);
    expect(adjustment.counts.currency.by_code.THB).toEqual({
      rows: 1,
      exceeds_scale: 0,
    });
    expect(adjustment.findings).toEqual([]);
    expect(adjustment.observations).toContain('float_drift');
    expect(drift.summary.entries_with_findings).toBe(0);
    expect(drift.summary.finding_totals).toEqual({});
    expect(moneyAuditExitCode(drift, true)).toBe(0);
    expect(formatMoneyPrecisionReport(drift)).toContain('float_drift 1');

    const real = await runMoneyPrecisionAudit(
      fakeDb({ walletadjustments: [{ amount: 19.995, currency: 'THB' }] }),
      { collections: ['walletadjustments'] },
    );
    expect(real.entries[0].findings).toEqual(['exceeds_scale']);
    expect(moneyAuditExitCode(real, true)).toBe(3);
    expect(moneyAuditExitCode(real, false)).toBe(0);
  });

  it('exits 1 on a failed batch regardless of findings', async () => {
    const failure = Object.assign(new Error('boom'), { code: 50 });
    const report = await runMoneyPrecisionAudit(
      fakeDb({ points: [{ point: 1 }] }, { points: failure }),
      { collections: ['points'] },
    );
    expect(moneyAuditExitCode(report, true)).toBe(1);
    expect(moneyAuditExitCode(report, false)).toBe(1);
  });

  it('rejects an unknown --collection', async () => {
    await expect(
      runMoneyPrecisionAudit(fakeDb({}), { collections: ['nope'] }),
    ).rejects.toThrow(/Unknown collection: nope/);
  });
});

describe('readOnlyAuditDb', () => {
  it('exposes no write surface and guards every aggregation', async () => {
    const aggregate = jest.fn().mockReturnValue({ toArray: async () => [] });
    const countDocuments = jest.fn().mockResolvedValue(0);
    const insertOne = jest.fn();
    const raw = {
      listCollections: jest.fn().mockReturnValue({
        toArray: async () => [{ name: 'points' }],
      }),
      collection: jest
        .fn()
        .mockReturnValue({ aggregate, countDocuments, insertOne }),
      dropDatabase: jest.fn(),
    };
    const facade = readOnlyAuditDb(raw as unknown as mongo.Db);
    expect(Object.keys(facade).sort()).toEqual([
      'collection',
      'listCollectionNames',
    ]);
    expect(Object.keys(facade.collection('points')).sort()).toEqual([
      'aggregate',
      'countDocuments',
    ]);
    expect(await facade.listCollectionNames()).toEqual(['points']);
    expect(raw.listCollections).toHaveBeenCalledWith({}, { nameOnly: true });
    expect(() =>
      facade.collection('points').aggregate([{ ['$' + 'out']: 'x' }], {}),
    ).toThrow(/read-only/);
    expect(aggregate).not.toHaveBeenCalled();
    facade.collection('points').aggregate([{ $group: { _id: null } }], {});
    expect(aggregate).toHaveBeenCalledTimes(1);
    expect(insertOne).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// Target description and secret hygiene
// ---------------------------------------------------------------------------

describe('describeMongoTarget', () => {
  it('reports host and database only', () => {
    expect(
      describeMongoTarget(
        'mongodb://user:p%40ss@DB.example.com:27017/test?authSource=admin',
      ),
    ).toEqual({ hosts: ['db.example.com:27017'], database: 'test' });
    expect(
      describeMongoTarget(
        'mongodb+srv://u:pw@cluster0.abc.mongodb.net/gogocash',
      ),
    ).toEqual({ hosts: ['cluster0.abc.mongodb.net'], database: 'gogocash' });
    expect(
      describeMongoTarget(
        'mongodb://a.internal:1,b.internal:2/?replicaSet=rs0',
      ),
    ).toEqual({ hosts: ['a.internal:1', 'b.internal:2'], database: null });
    expect(describeMongoTarget('mongodb://localhost')).toEqual({
      hosts: ['localhost'],
      database: null,
    });
    expect(describeMongoTarget('mongodb://[::1]:27017/my%20db')).toEqual({
      hosts: ['[::1]:27017'],
      database: 'my db',
    });
  });

  it('refuses URIs it cannot split safely instead of guessing', () => {
    // An unescaped '/' in the password would otherwise make "user:12" the host.
    expect(describeMongoTarget('mongodb://user:12/34@host/db')).toBeNull();
    expect(describeMongoTarget('mongodb://user:pa?ss@host/db')).toBeNull();
    expect(describeMongoTarget('postgres://user:pw@host/db')).toBeNull();
    expect(describeMongoTarget('')).toBeNull();
    expect(describeMongoTarget('mongodb://')).toBeNull();
    expect(describeMongoTarget('mongodb://host/%E0%A4%A')).toBeNull();
  });
});

describe('redactSecrets', () => {
  it('removes the URI and its credentials from free text', () => {
    const uri = 'mongodb://leakuser:leakpass@db.internal:27017/test';
    const text = `failed ${uri} as leakuser with leakpass; also mongodb://x:y@other/db`;
    const redacted = redactSecrets(text, uri);
    expect(redacted).not.toMatch(/leakuser|leakpass|x:y@/);
    expect(redacted).toContain('<redacted>');
  });

  it('handles percent-encoded credentials', () => {
    const uri = 'mongodb://svc:s%3Acr%2Fet@db/test';
    const redacted = redactSecrets(
      'auth failed for s:cr/et and s%3Acr%2Fet',
      uri,
    );
    expect(redacted).not.toMatch(/s:cr\/et|s%3Acr%2Fet/);
  });
});

describe('parseMoneyPrecisionArgs', () => {
  it('parses the supported flags', () => {
    expect(parseMoneyPrecisionArgs([])).toEqual({
      json: false,
      collections: [],
      maxTimeMS: 120_000,
      failOnFindings: false,
      inventoryOnly: false,
      help: false,
    });
    expect(
      parseMoneyPrecisionArgs([
        '--json',
        '--collection=withdraws,points',
        '--collection',
        'conversions',
        '--max-time-ms=5000',
        '--fail-on-findings',
      ]),
    ).toMatchObject({
      json: true,
      collections: ['withdraws', 'points', 'conversions'],
      maxTimeMS: 5000,
      failOnFindings: true,
    });
    expect(parseMoneyPrecisionArgs(['--inventory']).inventoryOnly).toBe(true);
    expect(parseMoneyPrecisionArgs(['-h']).help).toBe(true);
  });

  it('rejects write-looking and unknown flags', () => {
    expect(() => parseMoneyPrecisionArgs(['--apply'])).toThrow(/read-only/);
    expect(() => parseMoneyPrecisionArgs(['--write'])).toThrow(/read-only/);
    expect(() => parseMoneyPrecisionArgs(['--bogus'])).toThrow(
      /Unknown argument: --bogus/,
    );
    expect(() => parseMoneyPrecisionArgs(['--collection'])).toThrow(/requires/);
    expect(() => parseMoneyPrecisionArgs(['--max-time-ms=0'])).toThrow(
      /positive integer/,
    );
  });
});

// ---------------------------------------------------------------------------
// Static read-only guarantee and the CLI contract
// ---------------------------------------------------------------------------

describe('audit-money-precision source', () => {
  it('contains no write, DDL or pipeline-output operation', () => {
    const source = readFileSync(path.join(API_ROOT, SCRIPT), 'utf8')
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/^\s*\/\/.*$/gm, '');
    expect(source).not.toMatch(
      /\b(insert\w*|update\w*|delete\w*|drop\w*|createIndex\w*|createCollection|bulkWrite|replaceOne|findOneAnd\w*|rename\w*|runCommand|command)\s*\(/,
    );
    expect(source).not.toMatch(/\$out|\$merge/);
  });
});

describe('audit:money-precision CLI', () => {
  const run = (cliArgs: string[], env: NodeJS.ProcessEnv) =>
    spawnSync(
      process.execPath,
      ['-r', './scripts/register-swc-runtime.cjs', SCRIPT, ...cliArgs],
      { cwd: API_ROOT, env, encoding: 'utf8', timeout: 60_000 },
    );

  it('refuses to start without MONGO_URI', () => {
    const env = { ...process.env };
    delete env.MONGO_URI;
    const result = run(['--json'], env);
    expect(result.status).toBe(2);
    expect(result.stderr).toContain('MONGO_URI is required.');
    expect(result.stdout).toBe('');
  });

  it('rejects an apply flag and an unknown collection before connecting', () => {
    const env = { ...process.env, MONGO_URI: 'mongodb://127.0.0.1:1/test' };
    const apply = run(['--apply'], env);
    expect(apply.status).toBe(2);
    expect(apply.stderr).toMatch(/read-only/);
    const unknown = run(['--collection=nope'], env);
    expect(unknown.status).toBe(2);
    expect(unknown.stderr).toContain('Unknown collection: nope');
  });

  it('prints the inventory without touching the database', () => {
    const env = { ...process.env };
    delete env.MONGO_URI;
    const result = run(['--inventory'], env);
    expect(result.status).toBe(0);
    const parsed = JSON.parse(result.stdout) as { entries: unknown[] };
    expect(parsed.entries).toHaveLength(MONEY_FIELD_INVENTORY.length);
  });

  it('never prints credentials when the connection fails', () => {
    const result = run(['--json'], {
      ...process.env,
      MONGO_URI:
        'mongodb://leakuser:leakpass@127.0.0.1:1/test?serverSelectionTimeoutMS=300&connectTimeoutMS=300',
    });
    expect(result.status).toBe(1);
    const output = `${result.stdout}${result.stderr}`;
    expect(output).not.toMatch(/leakuser|leakpass/);
    expect(result.stderr).toContain('127.0.0.1:1/test');
  });
});
