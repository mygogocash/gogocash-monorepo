import { Types } from 'mongoose';

import { mongoFilterMatches } from 'src/test-support/mongo-filter-match';

/**
 * In-memory stand-ins for the four models `MongoTransactionsAdapter` holds
 * (#6405 Part 2): `Conversion`, `Withdraw`, `UserMyCashback` and
 * `AdminActivityEvent`. The transactions port's contract runs the real
 * adapter on them in CI, where the real-MongoDB specs skip.
 *
 * Each model answers exactly the calls the adapter sends; any other call,
 * option, chain step or update operator throws, so an adapter that adds one
 * fails instead of being ignored:
 * - conversions and withdrawals: `find(filter, projection?)` then `sort`,
 *   `limit`, `lean`, `exec`; `countDocuments(filter)` then `exec`;
 *   `findById(id, projection?)` then `lean`, `exec`;
 *   `findOneAndUpdate(filter, { $set, $unset }, { returnDocument })` then
 *   `lean`, `exec`;
 * - MyCashback accounts: `find(filter, projection)` then `lean`, `exec`;
 * - activity events: `find(filter, projection)` then `lean`, `cursor` (no
 *   `exec`: the backfill streams); `updateOne(filter, { $set })`, awaited as
 *   it is.
 *
 * Within those calls it answers what MongoDB answers, so a changed argument
 * is a wrong answer, not a refusal:
 * - a filter is read by `mongoFilterMatches`, with values compared within one
 *   type (an ObjectId equals only an equal ObjectId; a null matches a missing
 *   field); nothing is cast except where Mongoose casts (an id given to
 *   `findById` as 24 hexadecimal characters);
 * - a `$regex`, a regex value and a regex in `$in` read `\s` and `\S` as the
 *   server does: the six ASCII white-space characters only. JavaScript's `\s`
 *   and `trim()` also take nineteen other characters (U+00A0, U+2028,
 *   U+3000 and U+FEFF among them), so a flag reason made only of those is
 *   blank to JavaScript and not to the server's `systemFlagMongoMatch()`
 *   (#6846 round 4: 25 characters against 6, over every Unicode scalar on
 *   mongod 8.3.7). The real-MongoDB contract runs the same cases;
 * - a sort over numbers, strings, ObjectIds, booleans and dates in MongoDB's
 *   type order, an inclusion projection (the id kept) and a limit;
 * - a write acts on the first matching row in the order rows were stored, and
 *   a conversion or withdrawal write stamps `updatedAt` (the schemas'
 *   timestamps); an activity event has none;
 * - a read that never called `lean()` answers documents (with a `save`
 *   method), not plain rows, so a dropped `lean()` fails `expectPlainRow`.
 *
 * Every call is kept in `calls`, with its arguments and each chain step.
 */

type Row = Record<string, unknown>;

export type FakeTransactionsCollection =
  'conversions' | 'withdrawals' | 'accounts' | 'events';

export type FakeTransactionsModelName =
  'Conversion' | 'Withdraw' | 'UserMyCashback' | 'AdminActivityEvent';

const COLLECTION_OF: Record<
  FakeTransactionsModelName,
  FakeTransactionsCollection
> = {
  Conversion: 'conversions',
  Withdraw: 'withdrawals',
  UserMyCashback: 'accounts',
  AdminActivityEvent: 'events',
};

/** The message of every failure of a store that is down. */
export const TRANSACTIONS_STORE_DOWN = 'the transactions store is down';

export type FakeTransactionsCall = {
  model: FakeTransactionsModelName;
  method: string;
  args: unknown[];
  /** The chain the adapter built, in order, each step with its arguments. */
  chain: Array<[string, ...unknown[]]>;
};

export type FakeTransactionsRows = Partial<
  Record<FakeTransactionsCollection, Row[]>
>;

export type FakeTransactionsStore = {
  conversionModel: unknown;
  withdrawModel: unknown;
  myCashbackModel: unknown;
  activityModel: unknown;
  calls: FakeTransactionsCall[];
  /** Empties every collection, the call log and any pending hook. */
  clear(): void;
  /** Stores rows outside the models, as given, in the order given. */
  insert(rows: FakeTransactionsRows): void;
  /** One collection's rows as stored, every field, in the order stored. */
  stored(collection: FakeTransactionsCollection): Row[];
  /** Another writer's `$set` on one row by its id, outside the models. */
  set(collection: FakeTransactionsCollection, id: unknown, fields: Row): void;
  /**
   * Runs `hook` once, just before the next `findOneAndUpdate` of a
   * conversion or withdrawal reaches the store: another writer between the
   * route's read and its write.
   */
  beforeNextWrite(hook: () => void | Promise<void>): void;
  /**
   * Makes the next call of `method` on `model` fail as a store that is down,
   * once (at its `exec`, its `cursor` iteration, or its await).
   */
  failNext(model: FakeTransactionsModelName, method: string): void;
};

function refuse(what: string): never {
  throw new Error(`the fake transactions store takes no ${what}`);
}

function clonePlain(value: unknown): unknown {
  if (value instanceof Types.ObjectId) return new Types.ObjectId(value);
  if (value instanceof Date) return new Date(value.getTime());
  if (value instanceof RegExp) return new RegExp(value.source, value.flags);
  if (Array.isArray(value)) return value.map(clonePlain);
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value).map(([key, inner]) => [key, clonePlain(inner)]),
    );
  }
  return value;
}

/** The server's `\s`: tab, line feed, vertical tab, form feed, CR, space. */
const SERVER_WHITESPACE = '\\t\\n\\x0b\\f\\r ';

/**
 * A pattern's source with `\s` and `\S` spelled as the server reads them
 * (ASCII only). Every other escape is kept as written.
 */
export function serverRegexSource(source: string): string {
  let out = '';
  let inClass = false;
  for (let index = 0; index < source.length; index += 1) {
    const char = source[index];
    if (char === '\\') {
      const next = source[index + 1] ?? '';
      index += 1;
      if (next === 's') {
        out += inClass ? SERVER_WHITESPACE : `[${SERVER_WHITESPACE}]`;
      } else if (next === 'S') {
        if (inClass) refuse('\\S inside a character class');
        out += `[^${SERVER_WHITESPACE}]`;
      } else {
        out += `${char}${next}`;
      }
      continue;
    }
    if (char === '[' && !inClass) inClass = true;
    else if (char === ']' && inClass) inClass = false;
    out += char;
  }
  return out;
}

/** A filter with every pattern in it read as the server reads it. */
function asTheServerReads(value: unknown): unknown {
  if (value instanceof RegExp) {
    return new RegExp(serverRegexSource(value.source), value.flags);
  }
  if (
    value instanceof Types.ObjectId ||
    value instanceof Date ||
    value === null ||
    typeof value !== 'object'
  ) {
    return value;
  }
  if (Array.isArray(value)) return value.map(asTheServerReads);
  return Object.fromEntries(
    Object.entries(value).map(([key, inner]) => [
      key,
      key === '$regex' && typeof inner === 'string'
        ? serverRegexSource(inner)
        : asTheServerReads(inner),
    ]),
  );
}

/** Whether a stored row matches a filter, as the server reads the filter. */
export function storeMatches(row: Row, filter: unknown): boolean {
  return mongoFilterMatches(
    row,
    asTheServerReads(filter ?? {}) as Record<string, unknown>,
  );
}

/** MongoDB's order of BSON types, for the values these sorts meet. */
function typeRank(value: unknown): number {
  if (value === undefined || value === null) return 0;
  if (typeof value === 'number') return 1;
  if (typeof value === 'string') return 2;
  if (value instanceof Types.ObjectId) return 7;
  if (typeof value === 'boolean') return 8;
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
        : typeof value === 'boolean'
          ? Number(value)
          : (value as number | string);
  const left = key(a);
  const right = key(b);
  if (left < right) return -1;
  if (left > right) return 1;
  return 0;
}

function sortRows(rows: Row[], spec: unknown): Row[] {
  if (spec === null || typeof spec !== 'object') refuse(`sort ${String(spec)}`);
  const keys = Object.entries(spec as Row).map(([path, direction]) => {
    if (direction !== 1 && direction !== -1) {
      refuse(`sort direction ${String(direction)}`);
    }
    return [path, direction] as const;
  });
  return rows
    .map((row, index) => ({ row, index }))
    .sort((a, b) => {
      for (const [path, direction] of keys) {
        const order = compareValues(a.row[path], b.row[path]);
        if (order !== 0) return order * direction;
      }
      return a.index - b.index;
    })
    .map(({ row }) => row);
}

/** An inclusion projection: the id and the named fields the row has. */
function project(row: Row, projection: unknown): Row {
  if (projection === undefined) return row;
  if (projection === null || typeof projection !== 'object') {
    refuse(`projection ${String(projection)}`);
  }
  const fields = Object.entries(projection as Row);
  for (const [field, include] of fields) {
    if (include !== 1) refuse(`projection ${field}: ${String(include)}`);
    if (field.includes('.')) refuse(`projection of a dotted path ${field}`);
  }
  const kept: Row = {};
  if ('_id' in row) kept._id = row._id;
  for (const [field] of fields) {
    if (field in row) kept[field] = row[field];
  }
  return kept;
}

/** What a read that never called `lean()` answers: a document, not a row. */
export class FakeTransactionDocument {
  constructor(fields: Row) {
    Object.assign(this, clonePlain(fields));
  }

  save(): never {
    return refuse('document save');
  }
}

/** An id as `findById` reads it: 24 hexadecimal characters cast, as Mongoose does. */
function idOf(value: unknown): unknown {
  return typeof value === 'string' && /^[0-9a-f]{24}$/i.test(value)
    ? new Types.ObjectId(value)
    : value;
}

function setPath(row: Row, path: string, value: unknown): void {
  const keys = path.split('.');
  let target = row;
  for (const key of keys.slice(0, -1)) {
    const inner = target[key];
    if (inner === null || typeof inner !== 'object' || Array.isArray(inner)) {
      target[key] = {};
    }
    target = target[key] as Row;
  }
  target[keys[keys.length - 1]] = value;
}

function applyUpdate(row: Row, update: unknown): void {
  if (update === null || typeof update !== 'object') refuse('update');
  for (const [operator, fields] of Object.entries(update as Row)) {
    if (operator === '$set') {
      for (const [path, value] of Object.entries(fields as Row)) {
        setPath(row, path, clonePlain(value));
      }
    } else if (operator === '$unset') {
      for (const path of Object.keys(fields as Row)) {
        if (path.includes('.')) refuse(`$unset of a dotted path ${path}`);
        delete row[path];
      }
    } else {
      refuse(`update operator ${operator}`);
    }
  }
}

/**
 * Four collections and the four models over them. `broken` makes every read
 * fail and every write refuse (the store is down), for the contract's broken
 * port.
 */
export function fakeTransactionsStore(
  options: { broken?: boolean } = {},
): FakeTransactionsStore {
  const rows: Record<FakeTransactionsCollection, Row[]> = {
    conversions: [],
    withdrawals: [],
    accounts: [],
    events: [],
  };
  const calls: FakeTransactionsCall[] = [];
  let pendingWriteHook: (() => void | Promise<void>) | null = null;
  const failures: Array<{ model: FakeTransactionsModelName; method: string }> =
    [];
  const down = () => new Error(TRANSACTIONS_STORE_DOWN);

  /** Whether this call fails: the store is down, or it was told to, once. */
  const failsNow = (model: FakeTransactionsModelName, method: string) => {
    if (options.broken) return true;
    const index = failures.findIndex(
      (each) => each.model === model && each.method === method,
    );
    if (index === -1) return false;
    failures.splice(index, 1);
    return true;
  };

  const record = (
    model: FakeTransactionsModelName,
    method: string,
    args: unknown[],
  ): FakeTransactionsCall => {
    const call: FakeTransactionsCall = {
      model,
      method,
      args: clonePlain(args) as unknown[],
      chain: [],
    };
    calls.push(call);
    return call;
  };

  type ReadState = { lean: boolean; sort?: unknown; limit?: number };

  /** A read's chain: the allowed steps, each logged, ending at `exec` or `cursor`. */
  const readChain = (
    call: FakeTransactionsCall,
    allowed: readonly string[],
    fails: boolean,
    answer: (state: ReadState) => unknown | Promise<unknown>,
  ) => {
    const state: ReadState = { lean: false };
    const chain: Record<string, unknown> = {};
    for (const step of allowed) {
      chain[step] = (...stepArgs: unknown[]) => {
        call.chain.push([step, ...stepArgs]);
        if (step === 'exec') {
          if (stepArgs.length > 0) refuse('exec arguments');
          if (fails) return Promise.reject(down());
          return Promise.resolve().then(() => answer(state));
        }
        if (step === 'cursor') {
          if (stepArgs.length > 0) refuse('cursor options');
          return answer(state);
        }
        if (step === 'lean') {
          if (stepArgs.length > 0) refuse('lean options');
          state.lean = true;
        }
        if (step === 'sort') {
          if (stepArgs.length !== 1) refuse('sort arguments');
          state.sort = stepArgs[0];
        }
        if (step === 'limit') {
          if (stepArgs.length !== 1 || typeof stepArgs[0] !== 'number') {
            refuse('limit of no number');
          }
          state.limit = stepArgs[0] as number;
        }
        return chain;
      };
    }
    return chain;
  };

  const plainOrDocument = (found: Row[], lean: boolean): unknown[] =>
    found.map((row) =>
      lean ? clonePlain(row) : new FakeTransactionDocument(row),
    );

  const rowModel = (name: 'Conversion' | 'Withdraw') => {
    const store = () => rows[COLLECTION_OF[name]];
    return {
      find: (filter: unknown, projection?: unknown, ...more: unknown[]) => {
        if (more.length > 0) refuse('find options');
        const call = record(name, 'find', [filter, projection]);
        return readChain(
          call,
          ['sort', 'limit', 'lean', 'exec'],
          failsNow(name, 'find'),
          ({ lean, sort, limit }) => {
            let found = store().filter((row) => storeMatches(row, filter));
            if (sort !== undefined) found = sortRows(found, sort);
            if (limit !== undefined && limit > 0) found = found.slice(0, limit);
            return plainOrDocument(
              found.map((row) => project(row, projection)),
              lean,
            );
          },
        );
      },
      countDocuments: (filter: unknown, ...more: unknown[]) => {
        if (more.length > 0) refuse('countDocuments options');
        const call = record(name, 'countDocuments', [filter]);
        return readChain(
          call,
          ['exec'],
          failsNow(name, 'countDocuments'),
          () => store().filter((row) => storeMatches(row, filter)).length,
        );
      },
      findById: (id: unknown, projection?: unknown, ...more: unknown[]) => {
        if (more.length > 0) refuse('findById options');
        const call = record(name, 'findById', [id, projection]);
        return readChain(
          call,
          ['lean', 'exec'],
          failsNow(name, 'findById'),
          ({ lean }) => {
            const row = store().find((each) =>
              storeMatches(each, { _id: idOf(id) }),
            );
            return row
              ? plainOrDocument([project(row, projection)], lean)[0]
              : null;
          },
        );
      },
      findOneAndUpdate: (
        filter: unknown,
        update: unknown,
        updateOptions: unknown,
        ...more: unknown[]
      ) => {
        if (more.length > 0) refuse('findOneAndUpdate arguments');
        for (const key of Object.keys((updateOptions as Row) ?? {})) {
          if (key !== 'returnDocument')
            refuse(`findOneAndUpdate option ${key}`);
        }
        const returnDocument = (updateOptions as Row | undefined)
          ?.returnDocument;
        const call = record(name, 'findOneAndUpdate', [
          filter,
          update,
          updateOptions,
        ]);
        return readChain(
          call,
          ['lean', 'exec'],
          failsNow(name, 'findOneAndUpdate'),
          async ({ lean }) => {
            const hook = pendingWriteHook;
            pendingWriteHook = null;
            if (hook) await hook();
            const row = store().find((each) => storeMatches(each, filter));
            if (!row) return null;
            const before = clonePlain(row) as Row;
            applyUpdate(row, update);
            row.updatedAt = new Date();
            return plainOrDocument(
              [returnDocument === 'after' ? row : before],
              lean,
            )[0];
          },
        );
      },
    };
  };

  const myCashbackModel = {
    find: (filter: unknown, projection?: unknown, ...more: unknown[]) => {
      if (more.length > 0) refuse('find options');
      const call = record('UserMyCashback', 'find', [filter, projection]);
      return readChain(
        call,
        ['lean', 'exec'],
        failsNow('UserMyCashback', 'find'),
        ({ lean }) =>
          plainOrDocument(
            rows.accounts
              .filter((row) => storeMatches(row, filter))
              .map((row) => project(row, projection)),
            lean,
          ),
      );
    },
  };

  const activityModel = {
    find: (filter: unknown, projection?: unknown, ...more: unknown[]) => {
      if (more.length > 0) refuse('find options');
      const call = record('AdminActivityEvent', 'find', [filter, projection]);
      const fails = failsNow('AdminActivityEvent', 'find');
      return readChain(call, ['lean', 'cursor'], fails, ({ lean }) => ({
        [Symbol.asyncIterator]: async function* () {
          if (fails) throw down();
          // Read when first iterated, as a cursor's first batch is.
          const found = rows.events
            .filter((row) => storeMatches(row, filter))
            .map((row) => project(row, projection));
          for (const event of plainOrDocument(found, lean)) yield event;
        },
      }));
    },
    updateOne: (filter: unknown, update: unknown, ...more: unknown[]) => {
      if (more.length > 0) refuse('updateOne options');
      record('AdminActivityEvent', 'updateOne', [filter, update]);
      if (failsNow('AdminActivityEvent', 'updateOne')) {
        return Promise.reject(down());
      }
      return Promise.resolve().then(() => {
        const row = rows.events.find((each) => storeMatches(each, filter));
        if (!row) {
          return { acknowledged: true, matchedCount: 0, modifiedCount: 0 };
        }
        const before = JSON.stringify(row);
        applyUpdate(row, update);
        return {
          acknowledged: true,
          matchedCount: 1,
          modifiedCount: JSON.stringify(row) === before ? 0 : 1,
        };
      });
    },
  };

  return {
    conversionModel: rowModel('Conversion'),
    withdrawModel: rowModel('Withdraw'),
    myCashbackModel,
    activityModel,
    calls,
    clear: () => {
      for (const name of Object.keys(rows) as FakeTransactionsCollection[]) {
        rows[name].splice(0);
      }
      calls.splice(0);
      failures.splice(0);
      pendingWriteHook = null;
    },
    insert: (given) => {
      for (const [name, list] of Object.entries(given) as Array<
        [FakeTransactionsCollection, Row[] | undefined]
      >) {
        for (const row of list ?? []) rows[name].push(clonePlain(row) as Row);
      }
    },
    stored: (collection) =>
      rows[collection].map((row) => clonePlain(row) as Row),
    set: (collection, id, fields) => {
      const row = rows[collection].find((each) =>
        storeMatches(each, { _id: id }),
      );
      if (row) applyUpdate(row, { $set: fields });
    },
    beforeNextWrite: (hook) => {
      pendingWriteHook = hook;
    },
    failNext: (model, method) => {
      failures.push({ model, method });
    },
  };
}
