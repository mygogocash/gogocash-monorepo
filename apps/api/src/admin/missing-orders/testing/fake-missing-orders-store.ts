import { Types } from 'mongoose';

import { mongoFilterMatches } from 'src/test-support/mongo-filter-match';
import {
  TRACKING_TAP_MEMBER_OFFER_TIME_INDEX,
  TRACKING_TAP_RESULT_TIME_INDEX,
} from 'src/tracking-tap/schemas/tracking-tap.schema';

/**
 * In-memory stand-ins for what `MongoMissingOrdersAdapter` and
 * `MongoTransactionAdapter` hold (#6402 Parts 33 and 34): the `MissionOrder`,
 * `Offer`, `User`, `Conversion`, `FeeRate`, `Deeplink`,
 * `GototrackActivationEvent` and `TrackingTap` models over eight stores, and a
 * connection whose sessions run transactions across them. The missing-orders
 * port's contract runs on them in CI; the real MongoDB specs skip there.
 *
 * Each model answers exactly the calls the adapter sends, and a call, an
 * option, a chain step, an update operator or a pipeline stage outside that
 * list throws, so an adapter that adds one fails instead of being ignored:
 *
 * - claims: `findById(id)`, then `lean`, `exec`; `countDocuments(filter)`,
 *   then `exec`; `find(filter)`, then `select`, `sort`, `skip`, `limit`,
 *   `lean`, `exec`; `aggregate(pipeline)` of `$match`, `$project` and
 *   `$group` stages (awaited as it is); `findOneAndUpdate(filter, { $set },
 *   { returnDocument, session })` and `findByIdAndUpdate(id, { $push },
 *   { returnDocument, session })`, then `lean`, `exec`; `updateOne(filter,
 *   { $set })`, then `exec`;
 * - members: `findById(id)`, `findOne(filter)` and `find(filter)`, then
 *   `select`, `lean`, `exec`;
 * - programmes: `findById(id)` and `find(filter)`, then `select`, `lean`,
 *   `exec`;
 * - conversions: `find(filter)`, then `select`, `sort`, `limit`, `lean`,
 *   `exec`;
 * - fee rates: `findOne()`, then `select`, `lean`, `exec`;
 * - tracking links: `find(filter)`, then `select`, `lean`, `exec`; the filter
 *   may hold an `$elemMatch` over an array of dates, which this file reads
 *   itself (the shared filter reader does not know it);
 * - activation receipts: `find(filter)`, then `select`, `lean`, `exec`;
 * - taps: `find(filter)` and `findOne(filter)`, then `select`, `sort`,
 *   `limit`, `maxTimeMS`, `hint`, `lean`, `exec`. A `hint` is checked by name
 *   only: it must be one of the two tap indexes this store still has
 *   (`dropTapIndex` removes one), or the read rejects as MongoDB's does for a
 *   hint that names no index. `maxTimeMS` is recorded in `calls` and not
 *   enforced.
 *
 * Within those calls it answers what MongoDB would, so a changed argument is
 * a wrong answer, not a refusal: any filter `mongoFilterMatches` reads, any
 * sort over dates, numbers, strings and ids, any inclusion projection (dotted
 * paths too, with `_id` kept), `skip` and `limit`. Values compare as MongoDB
 * compares them: an ObjectId equals only an equal ObjectId, a null in a
 * filter matches a missing field, and nothing is cast, except where Mongoose
 * casts: an id given to `findById` as 24 hexadecimal characters is read as
 * that ObjectId. A write acts on the first matching row in the order rows
 * were stored, and stamps `updatedAt`, as the schema's timestamps do. An
 * aggregation's groups come in the order their first row was stored.
 *
 * A session's transaction keeps its writes apart until it commits: a read in
 * the session sees them, a read outside it does not, and a callback that
 * throws leaves the stores as they were. Two runs at once are not modelled
 * (no write conflict); the real-MongoDB spec races them. Every call is kept
 * in `calls`, with its arguments and each chain step.
 */

type Row = Record<string, unknown>;
type StoreName =
  | 'claims'
  | 'members'
  | 'offers'
  | 'conversions'
  | 'feeRates'
  | 'deeplinks'
  | 'activations'
  | 'taps';
type Stores = Record<StoreName, Row[]>;

export const BROKEN_MISSING_ORDERS_STORE_MESSAGE =
  'the missing-orders store is down';

export type FakeMissingOrdersModelName =
  | 'MissionOrder'
  | 'Offer'
  | 'User'
  | 'Conversion'
  | 'FeeRate'
  | 'Deeplink'
  | 'GototrackActivationEvent'
  | 'TrackingTap';

export type FakeMissingOrdersCall = {
  model: FakeMissingOrdersModelName;
  method: string;
  args: unknown[];
  /** The chain the adapter built, in order, each step with its arguments. */
  chain: Array<[string, ...unknown[]]>;
};

export type FakeMissingOrdersRows = Partial<Record<StoreName, Row[]>>;

export type FakeMissingOrdersStores = {
  claimModel: unknown;
  offerModel: unknown;
  userModel: unknown;
  conversionModel: unknown;
  feeRateModel: unknown;
  deeplinkModel: unknown;
  activationModel: unknown;
  trackingTapModel: unknown;
  /** What `MongoTransactionAdapter` holds in place of a connection. */
  connection: unknown;
  calls: FakeMissingOrdersCall[];
  clear(): void;
  /** Stores rows outside the models, as given, in order. */
  insert(rows: FakeMissingOrdersRows): void;
  /** The committed claims as stored, every field, in the order stored. */
  storedClaims(): Row[];
  /** Removes one tap index, so a read hinted to it rejects. `clear` puts both back. */
  dropTapIndex(name: string): void;
};

function refuse(what: string): never {
  throw new Error(`the fake missing-orders store takes no ${what}`);
}

function clonePlain(value: unknown): unknown {
  if (value instanceof Types.ObjectId) return new Types.ObjectId(value);
  if (value instanceof Date) return new Date(value.getTime());
  if (Array.isArray(value)) return value.map(clonePlain);
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value).map(([key, inner]) => [key, clonePlain(inner)]),
    );
  }
  return value;
}

function copyStores(from: Stores): Stores {
  return Object.fromEntries(
    (Object.keys(from) as StoreName[]).map((name) => [
      name,
      from[name].map((row) => clonePlain(row) as Row),
    ]),
  ) as Stores;
}

/** A session; `pending` holds a transaction's writes until it commits. */
export class FakeMissingOrdersSession {
  pending: Stores | null = null;
  constructor(private readonly committed: Stores) {}

  async withTransaction(fn: () => Promise<unknown>): Promise<unknown> {
    this.pending = copyStores(this.committed);
    try {
      const result = await fn();
      for (const name of Object.keys(this.committed) as StoreName[]) {
        this.committed[name].splice(
          0,
          this.committed[name].length,
          ...this.pending[name],
        );
      }
      return result;
    } finally {
      this.pending = null;
    }
  }

  async endSession(): Promise<void> {
    this.pending = null;
  }
}

/** MongoDB's order of BSON types, for the values these sorts meet. */
function typeRank(value: unknown): number {
  if (value === undefined || value === null) return 0;
  if (typeof value === 'number') return 1;
  if (typeof value === 'string') return 2;
  if (value instanceof Types.ObjectId) return 7;
  if (value instanceof Date) return 9;
  return refuse(`sort over a value of type ${typeof value}`);
}

function compareValues(a: unknown, b: unknown): number {
  const rank = typeRank(a) - typeRank(b);
  if (rank !== 0) return rank;
  if (a === undefined || a === null) return 0;
  const key = (value: unknown) =>
    value instanceof Date
      ? value.getTime()
      : value instanceof Types.ObjectId
        ? value.toHexString()
        : (value as number | string);
  const left = key(a);
  const right = key(b);
  if (left < right) return -1;
  if (left > right) return 1;
  return 0;
}

function valueAtPath(row: Row, path: string): unknown {
  return path
    .split('.')
    .reduce<unknown>(
      (value, key) =>
        value !== null && typeof value === 'object' && !Array.isArray(value)
          ? (value as Row)[key]
          : undefined,
      row,
    );
}

function sortRows(rows: Row[], spec: Record<string, unknown>): Row[] {
  const keys = Object.entries(spec).map(([path, direction]) => {
    if (direction !== 1 && direction !== -1)
      refuse(`sort direction ${direction}`);
    return [path, direction] as const;
  });
  return rows
    .map((row, index) => ({ row, index }))
    .sort((a, b) => {
      for (const [path, direction] of keys) {
        const order = compareValues(
          valueAtPath(a.row, path),
          valueAtPath(b.row, path),
        );
        if (order !== 0) return order * direction;
      }
      return a.index - b.index;
    })
    .map(({ row }) => row);
}

/**
 * An inclusion projection (`select('a b c.d')`): `_id` and the named paths,
 * each field where the stored row has it, in the stored row's order.
 */
function project(row: Row, fields: string): Row {
  const paths = fields.split(/\s+/).filter(Boolean);
  for (const path of paths) {
    if (path.startsWith('-') || path.startsWith('+')) {
      refuse(`projection ${path}`);
    }
  }
  const pick = (source: Row, wanted: string[]): Row => {
    const out: Row = {};
    for (const [key, value] of Object.entries(source)) {
      if (wanted.includes(key)) {
        out[key] = clonePlain(value);
        continue;
      }
      const inner = wanted
        .filter((path) => path.startsWith(`${key}.`))
        .map((path) => path.slice(key.length + 1));
      if (
        inner.length > 0 &&
        value !== null &&
        typeof value === 'object' &&
        !Array.isArray(value) &&
        !(value instanceof Date) &&
        !(value instanceof Types.ObjectId)
      ) {
        out[key] = pick(value as Row, inner);
      }
    }
    return out;
  };
  return pick(row, ['_id', ...paths]);
}

/** The ObjectId Mongoose casts an id to, as `findById` reads it. */
function castId(id: unknown): Types.ObjectId {
  if (id instanceof Types.ObjectId) return id;
  if (typeof id === 'string' && /^[0-9a-f]{24}$/i.test(id)) {
    return new Types.ObjectId(id);
  }
  throw new Error(`Cast to ObjectId failed for value "${String(id)}"`);
}

/** An aggregation expression over one row: field paths, literals, `$subtract`, `$divide`. */
function evaluate(expression: unknown, row: Row): unknown {
  if (typeof expression === 'string' && expression.startsWith('$')) {
    return valueAtPath(row, expression.slice(1));
  }
  if (
    expression === null ||
    typeof expression !== 'object' ||
    expression instanceof Date ||
    expression instanceof Types.ObjectId
  ) {
    return expression;
  }
  const keys = Object.keys(expression);
  if (keys.length !== 1) refuse('an expression of more than one operator');
  const [operator] = keys;
  const operands = ((expression as Row)[operator] as unknown[]).map((each) =>
    evaluate(each, row),
  );
  const [a, b] = operands;
  if (a === undefined || a === null || b === undefined || b === null) {
    return null;
  }
  switch (operator) {
    case '$subtract':
      if (a instanceof Date && b instanceof Date) {
        return a.getTime() - b.getTime();
      }
      return refuse('$subtract over values other than two dates');
    case '$divide':
      if (typeof a === 'number' && typeof b === 'number') return a / b;
      return refuse('$divide over values other than two numbers');
    default:
      return refuse(`expression ${operator}`);
  }
}

function groupRows(rows: Row[], spec: Row): Row[] {
  const { _id: groupBy, ...accumulators } = spec;
  const groups: Array<{ key: unknown; rows: Row[] }> = [];
  for (const row of rows) {
    const key = evaluate(groupBy, row) ?? null;
    const group = groups.find(
      (each) =>
        compareValues(each.key, key) === 0 &&
        typeRank(each.key) === typeRank(key),
    );
    if (group) group.rows.push(row);
    else groups.push({ key, rows: [row] });
  }
  return groups.map(({ key, rows: members }) => {
    const out: Row = { _id: key };
    for (const [field, accumulator] of Object.entries(accumulators)) {
      const [operator, operand] = Object.entries(accumulator as Row)[0];
      const values = members.map((member) => evaluate(operand, member));
      switch (operator) {
        case '$sum':
          if (operand !== 1) refuse('$sum of anything but 1');
          out[field] = members.length;
          break;
        case '$min': {
          const present = values.filter(
            (value) => value !== undefined && value !== null,
          );
          out[field] =
            present.length === 0
              ? null
              : present.reduce((min, value) =>
                  compareValues(value, min) < 0 ? value : min,
                );
          break;
        }
        case '$avg': {
          const numbers = values.filter(
            (value): value is number => typeof value === 'number',
          );
          out[field] =
            numbers.length === 0
              ? null
              : numbers.reduce((sum, value) => sum + value, 0) / numbers.length;
          break;
        }
        default:
          refuse(`accumulator ${operator}`);
      }
    }
    return out;
  });
}

function runPipeline(rows: Row[], pipeline: Row[]): Row[] {
  let current = rows.map((row) => clonePlain(row) as Row);
  for (const stage of pipeline) {
    const keys = Object.keys(stage);
    if (keys.length !== 1) refuse('a stage of more than one operator');
    const [operator] = keys;
    const spec = stage[operator] as Row;
    switch (operator) {
      case '$match':
        current = current.filter((row) => mongoFilterMatches(row, spec));
        break;
      case '$project':
        current = current.map((row) => {
          const out: Row = { _id: row._id };
          for (const [field, expression] of Object.entries(spec)) {
            out[field] = evaluate(expression, row);
          }
          return out;
        });
        break;
      case '$group':
        current = groupRows(current, spec);
        break;
      default:
        refuse(`stage ${operator}`);
    }
  }
  return current;
}

/**
 * `mongoFilterMatches` plus the one `$elemMatch` the adapter sends: over an
 * array of scalars, where ONE element must meet every bound together (an
 * array with one element below the range and another above it is no match).
 * The shared reader does not know `$elemMatch`, so this file reads it, and
 * hands every other clause to the shared reader.
 */
function matchesWithElemMatch(doc: Row, filter: Row): boolean {
  return Object.entries(filter).every(([key, condition]) => {
    if (key === '$or') {
      return (condition as Row[]).some((branch) =>
        matchesWithElemMatch(doc, branch),
      );
    }
    if (
      condition !== null &&
      typeof condition === 'object' &&
      Object.keys(condition).length === 1 &&
      '$elemMatch' in condition
    ) {
      const list = valueAtPath(doc, key);
      if (!Array.isArray(list)) return false;
      const bounds = (condition as { $elemMatch: Row }).$elemMatch;
      return list.some((element) =>
        mongoFilterMatches({ element }, { element: bounds }),
      );
    }
    return mongoFilterMatches(doc, { [key]: condition });
  });
}

function only(options: Row | undefined, allowed: readonly string[]): void {
  for (const key of Object.keys(options ?? {})) {
    if (!allowed.includes(key)) refuse(`option "${key}"`);
  }
}

/** A query the adapter chains: each step is logged, `exec` and `then` run it. */
function chained(
  call: FakeMissingOrdersCall,
  steps: readonly string[],
  run: (chain: Map<string, unknown[]>) => Promise<unknown>,
): unknown {
  const seen = new Map<string, unknown[]>();
  const query: Record<string, unknown> = {
    exec: () => {
      call.chain.push(['exec']);
      return run(seen);
    },
    then: (
      onFulfilled?: (value: unknown) => unknown,
      onRejected?: (reason: unknown) => unknown,
    ) => {
      call.chain.push(['then']);
      return run(seen).then(onFulfilled, onRejected);
    },
  };
  for (const step of steps) {
    query[step] = (...args: unknown[]) => {
      if (seen.has(step)) refuse(`a second ${step}`);
      call.chain.push([step, ...args]);
      seen.set(step, args);
      return query;
    };
  }
  return query;
}

/** A read's answer: sorted, skipped, limited, projected, each row a copy. */
function shaped(rows: Row[], chain: Map<string, unknown[]>): Row[] {
  let out = rows;
  const sort = chain.get('sort');
  if (sort) out = sortRows(out, sort[0] as Record<string, unknown>);
  const skip = chain.get('skip');
  if (skip) out = out.slice(skip[0] as number);
  const limit = chain.get('limit');
  if (limit && (limit[0] as number) > 0) out = out.slice(0, limit[0] as number);
  const select = chain.get('select');
  return out.map((row) =>
    select ? project(row, select[0] as string) : (clonePlain(row) as Row),
  );
}

function requireLean(chain: Map<string, unknown[]>): void {
  if (!chain.has('lean')) refuse('hydrated read');
}

export function fakeMissingOrdersStores(): FakeMissingOrdersStores {
  const calls: FakeMissingOrdersCall[] = [];
  const committed: Stores = {
    claims: [],
    members: [],
    offers: [],
    conversions: [],
    feeRates: [],
    deeplinks: [],
    activations: [],
    taps: [],
  };
  const tapIndexes = new Set<string>([
    TRACKING_TAP_MEMBER_OFFER_TIME_INDEX,
    TRACKING_TAP_RESULT_TIME_INDEX,
  ]);
  const view = (session: unknown): Stores => {
    if (session === undefined) return committed;
    if (!(session instanceof FakeMissingOrdersSession)) {
      return refuse('session that is not one of its own');
    }
    if (!session.pending) return refuse('session outside its transaction');
    return session.pending;
  };
  const record = (
    model: FakeMissingOrdersModelName,
    method: string,
    args: unknown[],
  ): FakeMissingOrdersCall => {
    const call: FakeMissingOrdersCall = { model, method, args, chain: [] };
    calls.push(call);
    return call;
  };
  const matching = (rows: Row[], filter: unknown): Row[] =>
    rows.filter((row) => mongoFilterMatches(row, (filter ?? {}) as Row));

  const claimModel = {
    findById(id: unknown) {
      const call = record('MissionOrder', 'findById', [id]);
      return chained(call, ['lean'], async (chain) => {
        requireLean(chain);
        const wanted = castId(id);
        const row = committed.claims.find((each) =>
          mongoFilterMatches(each, { _id: wanted }),
        );
        return row ? (clonePlain(row) as Row) : null;
      });
    },
    countDocuments(filter: unknown) {
      const call = record('MissionOrder', 'countDocuments', [filter]);
      return chained(
        call,
        [],
        async () => matching(committed.claims, filter).length,
      );
    },
    find(filter: unknown) {
      const call = record('MissionOrder', 'find', [filter]);
      return chained(
        call,
        ['select', 'sort', 'skip', 'limit', 'lean'],
        async (chain) => {
          requireLean(chain);
          return shaped(matching(committed.claims, filter), chain);
        },
      );
    },
    aggregate(pipeline: Row[]) {
      const call = record('MissionOrder', 'aggregate', [pipeline]);
      return chained(call, [], async () =>
        runPipeline(committed.claims, pipeline),
      );
    },
    findOneAndUpdate(filter: unknown, update: Row, options?: Row) {
      const call = record('MissionOrder', 'findOneAndUpdate', [
        filter,
        update,
        options,
      ]);
      return chained(call, ['lean'], async (chain) => {
        requireLean(chain);
        return writeOne(view(options?.session), filter as Row, update, options);
      });
    },
    findByIdAndUpdate(id: unknown, update: Row, options?: Row) {
      const call = record('MissionOrder', 'findByIdAndUpdate', [
        id,
        update,
        options,
      ]);
      return chained(call, ['lean'], async (chain) => {
        requireLean(chain);
        return writeOne(
          view(options?.session),
          { _id: castId(id) },
          update,
          options,
        );
      });
    },
    /**
     * The sync's compare-and-set: `$set` on the first claim the filter
     * matches, outside any run, then `updatedAt`, as the schema's timestamps
     * stamp it. Answers what the driver does: how many rows matched.
     */
    updateOne(filter: unknown, update: Row, options?: Row) {
      const call = record('MissionOrder', 'updateOne', [
        filter,
        update,
        options,
      ]);
      return chained(call, [], async () => {
        only(options, []);
        for (const operator of Object.keys(update)) {
          if (operator !== '$set') refuse(`update operator ${operator}`);
        }
        const row = committed.claims.find((each) =>
          mongoFilterMatches(each, filter as Row),
        );
        const answer = (matched: number) => ({
          acknowledged: true,
          matchedCount: matched,
          modifiedCount: matched,
          upsertedCount: 0,
          upsertedId: null,
        });
        if (!row) return answer(0);
        for (const [field, value] of Object.entries(
          (update.$set ?? {}) as Row,
        )) {
          if (field.includes('.')) refuse(`$set of a dotted path ${field}`);
          row[field] = clonePlain(value);
        }
        row.updatedAt = new Date();
        return answer(1);
      });
    },
  };

  /** One claim write: `$set` or a `$push` of one value, then `updatedAt`. */
  function writeOne(
    stores: Stores,
    filter: Row,
    update: Row,
    options: Row | undefined,
  ): Row | null {
    only(options, ['returnDocument', 'session']);
    if (options?.returnDocument !== 'after') {
      refuse('write that answers the row as it was');
    }
    const operators = Object.keys(update);
    for (const operator of operators) {
      if (operator !== '$set' && operator !== '$push') {
        refuse(`update operator ${operator}`);
      }
    }
    const row = stores.claims.find((each) => mongoFilterMatches(each, filter));
    if (!row) return null;
    for (const [field, value] of Object.entries((update.$set ?? {}) as Row)) {
      if (field.includes('.')) refuse(`$set of a dotted path ${field}`);
      row[field] = clonePlain(value);
    }
    for (const [field, value] of Object.entries((update.$push ?? {}) as Row)) {
      const list = row[field];
      if (list !== undefined && !Array.isArray(list)) {
        throw new Error(`The field '${field}' must be an array`);
      }
      row[field] = [...((list as unknown[]) ?? []), clonePlain(value)];
    }
    row.updatedAt = new Date();
    return clonePlain(row) as Row;
  }

  const userModel = {
    findById(id: unknown) {
      const call = record('User', 'findById', [id]);
      return chained(call, ['select', 'lean'], async (chain) => {
        requireLean(chain);
        const wanted = castId(id);
        return (
          shaped(matching(committed.members, { _id: wanted }), chain)[0] ?? null
        );
      });
    },
    findOne(filter: unknown) {
      const call = record('User', 'findOne', [filter]);
      return chained(call, ['select', 'lean'], async (chain) => {
        requireLean(chain);
        return shaped(matching(committed.members, filter), chain)[0] ?? null;
      });
    },
    find(filter: unknown) {
      const call = record('User', 'find', [filter]);
      return chained(call, ['select', 'lean'], async (chain) => {
        requireLean(chain);
        return shaped(matching(committed.members, filter), chain);
      });
    },
  };

  const offerModel = {
    findById(id: unknown) {
      const call = record('Offer', 'findById', [id]);
      return chained(call, ['select', 'lean'], async (chain) => {
        requireLean(chain);
        const wanted = castId(id);
        return (
          shaped(matching(committed.offers, { _id: wanted }), chain)[0] ?? null
        );
      });
    },
    find(filter: unknown) {
      const call = record('Offer', 'find', [filter]);
      return chained(call, ['select', 'lean'], async (chain) => {
        requireLean(chain);
        return shaped(matching(committed.offers, filter), chain);
      });
    },
  };

  const conversionModel = {
    find(filter: unknown) {
      const call = record('Conversion', 'find', [filter]);
      return chained(
        call,
        ['select', 'sort', 'limit', 'lean'],
        async (chain) => {
          requireLean(chain);
          return shaped(matching(committed.conversions, filter), chain);
        },
      );
    },
  };

  const feeRateModel = {
    findOne(...args: unknown[]) {
      if (args.length > 0) refuse('fee rate filter');
      const call = record('FeeRate', 'findOne', args);
      return chained(call, ['select', 'lean'], async (chain) => {
        requireLean(chain);
        return shaped(committed.feeRates, chain)[0] ?? null;
      });
    },
  };

  const deeplinkModel = {
    find(filter: unknown) {
      const call = record('Deeplink', 'find', [filter]);
      return chained(call, ['select', 'lean'], async (chain) => {
        requireLean(chain);
        return shaped(
          committed.deeplinks.filter((row) =>
            matchesWithElemMatch(row, (filter ?? {}) as Row),
          ),
          chain,
        );
      });
    },
  };

  const activationModel = {
    find(filter: unknown) {
      const call = record('GototrackActivationEvent', 'find', [filter]);
      return chained(call, ['select', 'lean'], async (chain) => {
        requireLean(chain);
        return shaped(matching(committed.activations, filter), chain);
      });
    },
  };

  /** A hint names an index this store has, or the read rejects as MongoDB does. */
  const requireHintedIndex = (chain: Map<string, unknown[]>): void => {
    const hint = chain.get('hint');
    if (hint && !tapIndexes.has(hint[0] as string)) {
      throw new Error('hint provided does not correspond to an existing index');
    }
  };
  const tapSteps = [
    'select',
    'sort',
    'limit',
    'maxTimeMS',
    'hint',
    'lean',
  ] as const;
  const trackingTapModel = {
    find(filter: unknown) {
      const call = record('TrackingTap', 'find', [filter]);
      return chained(call, tapSteps, async (chain) => {
        requireLean(chain);
        requireHintedIndex(chain);
        return shaped(matching(committed.taps, filter), chain);
      });
    },
    findOne(filter: unknown) {
      const call = record('TrackingTap', 'findOne', [filter]);
      return chained(call, tapSteps, async (chain) => {
        requireLean(chain);
        requireHintedIndex(chain);
        return shaped(matching(committed.taps, filter), chain)[0] ?? null;
      });
    },
  };

  const connection = {
    startSession: async () => new FakeMissingOrdersSession(committed),
  };

  return {
    claimModel,
    offerModel,
    userModel,
    conversionModel,
    feeRateModel,
    deeplinkModel,
    activationModel,
    trackingTapModel,
    connection,
    calls,
    clear() {
      for (const name of Object.keys(committed) as StoreName[]) {
        committed[name].length = 0;
      }
      calls.length = 0;
      tapIndexes.add(TRACKING_TAP_MEMBER_OFFER_TIME_INDEX);
      tapIndexes.add(TRACKING_TAP_RESULT_TIME_INDEX);
    },
    dropTapIndex(name) {
      tapIndexes.delete(name);
    },
    insert(rows) {
      for (const name of Object.keys(rows) as StoreName[]) {
        for (const row of rows[name] ?? []) {
          committed[name].push(clonePlain(row) as Row);
        }
      }
    },
    storedClaims: () => committed.claims.map((row) => clonePlain(row) as Row),
  };
}

/** A model whose every call fails as a store that is down fails. */
export function brokenMissingOrdersModel(): unknown {
  const fail = () =>
    Promise.reject(new Error(BROKEN_MISSING_ORDERS_STORE_MESSAGE));
  const query: Record<string, unknown> = {
    exec: fail,
    then: (
      onFulfilled?: (value: unknown) => unknown,
      onRejected?: (reason: unknown) => unknown,
    ) => fail().then(onFulfilled, onRejected),
  };
  for (const step of [
    'select',
    'sort',
    'skip',
    'limit',
    'maxTimeMS',
    'hint',
    'lean',
  ]) {
    query[step] = () => query;
  }
  const method = () => query;
  return {
    findById: method,
    findOne: method,
    find: method,
    countDocuments: method,
    aggregate: method,
    findOneAndUpdate: method,
    findByIdAndUpdate: method,
    updateOne: method,
  };
}
