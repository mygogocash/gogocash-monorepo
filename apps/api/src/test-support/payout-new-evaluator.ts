/**
 * #2848: a minimal evaluator for the `payoutNew` aggregation stages, so a unit
 * spec can check the AMOUNT a list shows for a conversion rather than only the
 * shape of the stages it sends. It covers exactly the operators those stages
 * use and throws on anything else, so a new operator cannot pass silently.
 *
 * Comparisons follow BSON order for the types the fixtures use (null and
 * missing < numbers < strings < objects < booleans < dates). The real-Mongo
 * proof is test/conversion-payout-parity.e2e-spec.ts; this is its offline
 * twin for the three services' own pipelines.
 */

type Doc = Record<string, unknown>;
type Vars = Record<string, unknown>;

function typeRank(value: unknown): number {
  if (value === null || value === undefined) return 1;
  if (typeof value === 'number') return 2;
  if (typeof value === 'string') return 3;
  if (value instanceof Date) return 9;
  if (typeof value === 'boolean') return 8;
  return 4;
}

function compare(a: unknown, b: unknown): number {
  const rankA = typeRank(a);
  const rankB = typeRank(b);
  if (rankA !== rankB) return rankA - rankB;
  if (rankA === 1) return 0;
  const left = a instanceof Date ? a.getTime() : (a as number | string);
  const right = b instanceof Date ? b.getTime() : (b as number | string);
  if (left === right) return 0;
  return left < right ? -1 : 1;
}

/**
 * `$type` for the values the fixtures use. A JS number has no int or double
 * of its own: a whole one reads as "int", any other as "double".
 */
function bsonTypeName(value: unknown): string {
  if (value === undefined) return 'missing';
  if (value === null) return 'null';
  if (typeof value === 'string') return 'string';
  if (typeof value === 'boolean') return 'bool';
  if (typeof value === 'number') {
    return Number.isInteger(value) ? 'int' : 'double';
  }
  if (value instanceof Date) return 'date';
  if (Array.isArray(value)) return 'array';
  if ((value as { _bsontype?: unknown })._bsontype === 'ObjectId') {
    return 'objectId';
  }
  return 'object';
}

function fieldPath(doc: Doc, path: string): unknown {
  return path.split('.').reduce<unknown>((value, key) => {
    if (value === null || typeof value !== 'object') return undefined;
    return (value as Doc)[key];
  }, doc);
}

function toDate(value: unknown, onError: unknown, onNull: unknown): unknown {
  if (value === null || value === undefined) return onNull;
  if (value instanceof Date) return value;
  if (typeof value === 'string' || typeof value === 'number') {
    const parsed = new Date(value);
    return Number.isFinite(parsed.getTime()) ? parsed : onError;
  }
  return onError;
}

/**
 * One aggregation expression over one document, with the operators listed
 * below and nothing else. Exported for in-memory stores that run a
 * pipeline's `$lookup` `let` and `$expr` and its `$addFields` stages (#6402
 * Part 7).
 */
export function evaluate(expr: unknown, doc: Doc, vars: Vars): unknown {
  if (typeof expr === 'string') {
    if (expr.startsWith('$$')) return vars[expr.slice(2)];
    if (expr.startsWith('$')) return fieldPath(doc, expr.slice(1));
    return expr;
  }
  if (Array.isArray(expr)) return expr.map((item) => evaluate(item, doc, vars));
  if (expr === null || typeof expr !== 'object' || expr instanceof Date) {
    return expr;
  }
  const entries = Object.entries(expr as Doc);
  if (entries.length !== 1 || !entries[0][0].startsWith('$')) {
    throw new Error(`Unsupported expression: ${JSON.stringify(expr)}`);
  }
  const [op, arg] = entries[0];
  const args = () => (arg as unknown[]).map((a) => evaluate(a, doc, vars));
  switch (op) {
    case '$cond': {
      const [test, then, otherwise] = arg as unknown[];
      return evaluate(test, doc, vars)
        ? evaluate(then, doc, vars)
        : evaluate(otherwise, doc, vars);
    }
    case '$or':
      return (arg as unknown[]).some((a) => Boolean(evaluate(a, doc, vars)));
    case '$and':
      return (arg as unknown[]).every((a) => Boolean(evaluate(a, doc, vars)));
    case '$in': {
      const [needle, haystack] = args();
      return (haystack as unknown[]).some(
        (item) => compare(item, needle) === 0,
      );
    }
    case '$eq': {
      const [a, b] = args();
      return compare(a, b) === 0;
    }
    case '$lt': {
      const [a, b] = args();
      return compare(a, b) < 0;
    }
    case '$gt': {
      const [a, b] = args();
      return compare(a, b) > 0;
    }
    case '$gte': {
      const [a, b] = args();
      return compare(a, b) >= 0;
    }
    case '$ifNull': {
      const [value, fallback] = arg as unknown[];
      const resolved = evaluate(value, doc, vars);
      return resolved === null || resolved === undefined
        ? evaluate(fallback, doc, vars)
        : resolved;
    }
    case '$subtract': {
      const [a, b] = args() as number[];
      return a - b;
    }
    case '$multiply': {
      const [a, b] = args() as number[];
      return a * b;
    }
    case '$divide': {
      const [a, b] = args() as number[];
      return a / b;
    }
    case '$isNumber':
      return typeof evaluate(arg, doc, vars) === 'number';
    // #4366: the dashboard share's wallet owner (`heldByAWallet`).
    case '$type':
      return bsonTypeName(evaluate(arg, doc, vars));
    case '$regexMatch': {
      const spec = arg as Doc;
      const input = evaluate(spec.input, doc, vars);
      // MongoDB refuses any input but text (null and missing match nothing).
      if (input === null || input === undefined) return false;
      if (typeof input !== 'string') {
        throw new Error('$regexMatch needs input to be of type string');
      }
      return new RegExp(String(spec.regex)).test(input);
    }
    // #3106: the cut (`cutMoney2Expression`).
    case '$round': {
      const [value, place] = args() as number[];
      return Number(value.toFixed(place));
    }
    case '$trunc':
      return Math.trunc(evaluate(arg, doc, vars) as number);
    case '$toUpper':
      return String(evaluate(arg, doc, vars) ?? '').toUpperCase();
    // #3106: the admin dashboard's money operands (`normalizedMongoString`,
    // `numericMongoField`).
    case '$toLower':
      return String(evaluate(arg, doc, vars) ?? '').toLowerCase();
    case '$trim': {
      const spec = arg as Doc;
      return String(evaluate(spec.input, doc, vars) ?? '').trim();
    }
    case '$let': {
      const spec = arg as { vars: Doc; in: unknown };
      const bound: Vars = { ...vars };
      for (const [name, value] of Object.entries(spec.vars)) {
        bound[name] = evaluate(value, doc, vars);
      }
      return evaluate(spec.in, doc, bound);
    }
    case '$convert': {
      const spec = arg as Doc;
      if (spec.to === 'string' || spec.to === 'double') {
        const input = evaluate(spec.input, doc, vars);
        if (input === null || input === undefined) {
          return evaluate(spec.onNull, doc, vars);
        }
        if (spec.to === 'string') {
          return typeof input === 'string' || typeof input === 'number'
            ? String(input)
            : evaluate(spec.onError, doc, vars);
        }
        const number =
          typeof input === 'number'
            ? input
            : typeof input === 'string' && input.trim()
              ? Number(input)
              : Number.NaN;
        return Number.isNaN(number)
          ? evaluate(spec.onError, doc, vars)
          : number;
      }
      if (spec.to !== 'date') {
        throw new Error('Only $convert to date, string or double');
      }
      return toDate(
        evaluate(spec.input, doc, vars),
        evaluate(spec.onError, doc, vars),
        evaluate(spec.onNull, doc, vars),
      );
    }
    default:
      throw new Error(`Unsupported operator ${op}`);
  }
}

/**
 * #3106: sum one `$group` accumulator over fixture rows the way MongoDB's
 * `$sum` does: the operand is evaluated per row with the same operator
 * coverage (and the same throw on anything else) as the stages above, and
 * anything that is not a number is skipped. Throws when the accumulator is
 * not a `$sum`.
 */
export function sumAccumulator(
  accumulator: unknown,
  rows: readonly Doc[],
): number {
  const operand = (accumulator as { $sum?: unknown } | null)?.$sum;
  if (operand === undefined) throw new Error('Only $sum accumulators');
  return rows.reduce<number>((total, row) => {
    const value = evaluate(operand, row, {});
    return typeof value === 'number' ? total + value : total;
  }, 0);
}

/**
 * Run a pipeline's `max_cap` and `payoutNew` `$addFields` stages on one
 * already-joined conversion (its `offer` set as the `$lookup` + `$unwind`
 * would) and return `payoutNew`.
 */
export function payoutNewOf(
  pipeline: readonly Record<string, unknown>[],
  joinedConversion: Doc,
  now: Date = new Date(),
): unknown {
  const start = pipeline.findIndex(
    (stage) =>
      stage.$addFields !== undefined && 'max_cap' in (stage.$addFields as Doc),
  );
  if (start === -1) throw new Error('No max_cap stage in the pipeline');
  let doc: Doc = { ...joinedConversion };
  for (const stage of pipeline.slice(start, start + 2)) {
    const fields = stage.$addFields as Doc;
    const next: Doc = { ...doc };
    for (const [name, expr] of Object.entries(fields)) {
      next[name] = evaluate(expr, doc, { NOW: now });
    }
    doc = next;
  }
  return doc.payoutNew;
}

/** The fee singleton every parity fixture is priced with. */
export const PAYOUT_PARITY_FEE = { system: 30, max_cap: 1000 } as const;

const POST = new Date('2026-09-01T00:00:00.000Z');
const PRE = new Date('2026-07-01T00:00:00.000Z');

/**
 * One table of conversions and what the WALLET pays for each, at
 * `PAYOUT_PARITY_FEE` and the default Max cap cutoff. The wallet, the admin
 * conversion list and the customer purchase list must all show these amounts.
 */
export const PAYOUT_PARITY_CASES: readonly {
  name: string;
  conversion: Doc;
  wallet: number;
}[] = [
  {
    // #2847's example: 2,000 raw, 30% fee -> 1,400, shop cap 50.
    name: 'partner purchase at a shop with a Max cap',
    conversion: {
      payout: 2000,
      datetime_conversion: POST,
      offer: { max_cap: 50 },
    },
    wallet: 50,
  },
  {
    name: 'partner purchase before the Max cap cutoff',
    conversion: {
      payout: 2000,
      datetime_conversion: PRE,
      offer: { max_cap: 50 },
    },
    wallet: 1400,
  },
  {
    name: 'partner purchase at a shop with no Max cap of its own',
    conversion: { payout: 2000, datetime_conversion: POST },
    wallet: PAYOUT_PARITY_FEE.max_cap,
  },
  {
    // #2837 / D1: a shop cap of 0 is Off, so the global limit applies.
    name: 'partner purchase at a shop with a Max cap of 0',
    conversion: {
      payout: 2000,
      datetime_conversion: POST,
      offer: { max_cap: 0 },
    },
    wallet: PAYOUT_PARITY_FEE.max_cap,
  },
  {
    // #2837 / D1: a negative shop cap is Off too.
    name: 'partner purchase at a shop with a negative Max cap',
    conversion: {
      payout: 2000,
      datetime_conversion: POST,
      offer: { max_cap: -5 },
    },
    wallet: PAYOUT_PARITY_FEE.max_cap,
  },
  {
    // #2837 / D1: a click-time snapshot of 0 or below is Off.
    name: 'manual-link purchase with a click-time Max cap of 0',
    conversion: {
      payout: 2000,
      datetime_conversion: POST,
      catalog_offer_source: 'manual',
      catalog_max_cap: 0,
      offer: { max_cap: 900 },
    },
    wallet: PAYOUT_PARITY_FEE.max_cap,
  },
  {
    name: 'manual-link purchase on its click-time snapshot',
    conversion: {
      payout: 2000,
      datetime_conversion: POST,
      catalog_offer_source: 'manual',
      catalog_max_cap: 70,
      offer: { max_cap: 900 },
    },
    wallet: 70,
  },
  {
    name: 'referral bonus GoGoCash minted',
    conversion: {
      offer_name: 'referral_bonus_conversion',
      payout: 7.5,
      datetime_conversion: POST,
    },
    wallet: 7.5,
  },
  {
    name: 'quest prize',
    conversion: {
      offer_name: 'reward_conversion_quest',
      payout: 100,
      datetime_conversion: POST,
    },
    wallet: 100,
  },
  {
    name: 'quest-synthetic reward on a capped shop',
    conversion: {
      quest_synthetic_reward: true,
      payout: 250,
      datetime_conversion: POST,
      offer: { max_cap: 50 },
    },
    wallet: 250,
  },
  {
    // SEC-9: judged by when it was first stored.
    name: 'undated purchase first stored before the cutoff',
    conversion: { payout: 2000, createdAt: PRE, offer: { max_cap: 50 } },
    wallet: 1400,
  },
  {
    // SEC-9: with neither time readable, the cap applies.
    name: 'undated purchase with no stored time',
    conversion: { payout: 2000, offer: { max_cap: 50 } },
    wallet: 50,
  },
  {
    // #3106: paid on the terms saved at purchase, not the live cap of 5;
    // 50.935 x 0.7 = 35.6545 is cut to 35.65.
    name: 'purchase with saved terms and no saved cap',
    conversion: {
      payout: 50.935,
      datetime_conversion: POST,
      terms_fee_percent: 30,
      offer: { max_cap: 5 },
    },
    wallet: 35.65,
  },
  {
    // #3106: the saved cap and fee win over the live ones.
    name: 'purchase with a saved fee and Max cap',
    conversion: {
      payout: 2000,
      datetime_conversion: POST,
      terms_fee_percent: 25,
      terms_max_cap: 80,
      offer: { max_cap: 50 },
    },
    wallet: 80,
  },
  {
    // #2837 / D1: a saved cap of 0 is Off: the global limit applies.
    name: 'purchase with a saved Max cap of 0',
    conversion: {
      payout: 2000,
      datetime_conversion: POST,
      terms_fee_percent: 30,
      terms_max_cap: 0,
      offer: { max_cap: 50 },
    },
    wallet: PAYOUT_PARITY_FEE.max_cap,
  },
  {
    // #2837 / D1: a saved cap below 0 is Off too.
    name: 'purchase with a saved Max cap below 0',
    conversion: {
      payout: 2000,
      datetime_conversion: POST,
      terms_fee_percent: 30,
      terms_max_cap: -5,
      offer: { max_cap: 50 },
    },
    wallet: PAYOUT_PARITY_FEE.max_cap,
  },
];
