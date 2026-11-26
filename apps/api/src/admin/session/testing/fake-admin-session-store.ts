import { Types } from 'mongoose';

/**
 * #6402 Part 16: in-memory stand-ins for the two models `MongoAdminSessionAdapter`
 * holds (`UserAdmin` and `AdminRefreshChain`), so the session port's contract
 * runs on the real adapter in CI, where the real-MongoDB spec skips.
 *
 * They answer the calls the adapter makes, the way the models and MongoDB do:
 * - values compare without casts: an ObjectId only to an equal ObjectId, a
 *   string only to an equal string, a Date only to an equal Date;
 * - a filter value of null matches a null field and a missing one, and so
 *   does an undefined value, which the driver sends as null;
 * - an admin read leaves out `password`, as the schema's `select: false` does;
 * - `chain_id` is unique: a write that would store a second row of one id
 *   fails with MongoDB's duplicate-key error (11000);
 * - an update given as an array is refused at the call unless
 *   `updatePipeline: true` is set, as Mongoose 9 refuses it (#5604); the
 *   pipeline's `$set` reads the row as it was before the stage, and a field
 *   whose value is missing is left out;
 * - `findOneAndUpdate` answers the row from before the write unless asked for
 *   the one after (`returnDocument: 'after'`, or `new: true`).
 * A filter or an update operator the adapter never sends is refused with an
 * error, so a mutant that sends one fails here for that reason; the
 * real-MongoDB spec is the judge of such a mutant.
 */
type Row = Record<string, unknown>;
type Call = { model: string; method: string; args: unknown[] };

export const BROKEN_ADMIN_SESSION_STORE_MESSAGE =
  'the in-memory admin session store is down';

/** The field a value at a field path is missing from. */
const MISSING = Symbol('missing');

function same(a: unknown, b: unknown): boolean {
  if (a instanceof Types.ObjectId || b instanceof Types.ObjectId) {
    return (
      a instanceof Types.ObjectId && b instanceof Types.ObjectId && a.equals(b)
    );
  }
  if (a instanceof Date || b instanceof Date) {
    return (
      a instanceof Date && b instanceof Date && a.getTime() === b.getTime()
    );
  }
  return a === b;
}

function copy(row: Row): Row {
  const out: Row = {};
  for (const [key, value] of Object.entries(row)) {
    out[key] = value instanceof Date ? new Date(value.getTime()) : value;
  }
  return out;
}

function isOperatorObject(value: unknown): value is Row {
  return (
    value !== null &&
    typeof value === 'object' &&
    !(value instanceof Types.ObjectId) &&
    !(value instanceof Date) &&
    !Array.isArray(value)
  );
}

function matches(row: Row, filter: Row): boolean {
  return Object.entries(filter).every(([key, wanted]) => {
    if (key === '$or') {
      return (wanted as Row[]).some((branch) => matches(row, branch));
    }
    if (key.startsWith('$')) {
      throw new Error(`the in-memory admin session store has no ${key}`);
    }
    const has = Object.prototype.hasOwnProperty.call(row, key);
    if (isOperatorObject(wanted)) {
      const operators = Object.keys(wanted);
      if (operators.length === 1 && operators[0] === '$exists') {
        return has === Boolean(wanted.$exists);
      }
      throw new Error(
        `the in-memory admin session store has no filter ${operators.join(',')} on ${key}`,
      );
    }
    if (wanted === null || wanted === undefined) {
      return !has || row[key] === null;
    }
    return has && same(row[key], wanted);
  });
}

function duplicateChainId(chainId: unknown): Error {
  return Object.assign(
    new Error(
      `E11000 duplicate key error collection: admin_refresh_chains index: chain_id_1 dup key: { chain_id: "${String(chainId)}" }`,
    ),
    { code: 11000 },
  );
}

/** One aggregation expression of the rotation's `$set`, on the row before it. */
function evaluate(expression: unknown, row: Row): unknown {
  if (typeof expression === 'string' && expression.startsWith('$')) {
    const field = expression.slice(1);
    return Object.prototype.hasOwnProperty.call(row, field)
      ? row[field]
      : MISSING;
  }
  if (isOperatorObject(expression)) {
    const [operator, ...rest] = Object.keys(expression);
    if (rest.length > 0) {
      throw new Error('the in-memory admin session store reads one operator');
    }
    const args = expression[operator] as unknown[];
    if (operator === '$cond') {
      const test = evaluate(args[0], row);
      const truthy =
        test !== MISSING && test !== null && test !== false && test !== 0;
      return evaluate(truthy ? args[1] : args[2], row);
    }
    if (operator === '$eq') {
      const [a, b] = args.map((arg) => evaluate(arg, row));
      if (a === MISSING || b === MISSING) return a === b;
      return same(a, b);
    }
    throw new Error(`the in-memory admin session store has no ${operator}`);
  }
  return expression;
}

const WRITE_RESULT = {
  acknowledged: true,
  matchedCount: 0,
  modifiedCount: 0,
  upsertedCount: 0,
  upsertedId: null,
};

/** A query that answers `run` when it runs (`exec`), lean or not. */
function queryOf(run: () => Promise<unknown>) {
  const query = {
    lean: () => query,
    exec: () => run(),
  };
  return query;
}

export function fakeAdminSessionStores() {
  const admins: Row[] = [];
  const chains: Row[] = [];
  const calls: Call[] = [];

  const log = (model: string, method: string, args: unknown[]) =>
    calls.push({ model, method, args });

  const adminModel = {
    findOne(filter: Row) {
      log('UserAdmin', 'findOne', [filter]);
      return queryOf(async () => {
        const row = admins.find((candidate) => matches(candidate, filter));
        if (!row) return null;
        const read = copy(row);
        delete read.password;
        return read;
      });
    },
    updateOne(filter: Row, update: Row) {
      log('UserAdmin', 'updateOne', [filter, update]);
      return queryOf(async () => {
        const operators = Object.keys(update);
        if (operators.length !== 1 || operators[0] !== '$inc') {
          throw new Error(
            `the in-memory admin session store has no ${operators.join(',')} on an admin`,
          );
        }
        const row = admins.find((candidate) => matches(candidate, filter));
        if (!row) return { ...WRITE_RESULT };
        for (const [field, by] of Object.entries(update.$inc as Row)) {
          const current = Object.prototype.hasOwnProperty.call(row, field)
            ? (row[field] as number)
            : 0;
          row[field] = current + (by as number);
        }
        return { ...WRITE_RESULT, matchedCount: 1, modifiedCount: 1 };
      });
    },
  };

  const chainModel = {
    async create(document: Row) {
      log('AdminRefreshChain', 'create', [document]);
      if (chains.some((row) => same(row.chain_id, document.chain_id))) {
        throw duplicateChainId(document.chain_id);
      }
      const stored = { _id: new Types.ObjectId(), ...copy(document) };
      chains.push(stored);
      return copy(stored);
    },
    updateOne(filter: Row, update: Row, options: Row = {}) {
      log('AdminRefreshChain', 'updateOne', [filter, update, options]);
      return queryOf(async () => {
        for (const operator of Object.keys(update)) {
          if (operator !== '$set' && operator !== '$setOnInsert') {
            throw new Error(
              `the in-memory admin session store has no ${operator} on a chain`,
            );
          }
        }
        const set = (update.$set ?? {}) as Row;
        const row = chains.find((candidate) => matches(candidate, filter));
        if (row) {
          const changed = Object.entries(set).some(
            ([field, value]) => !same(row[field], value),
          );
          Object.assign(row, copy(set));
          return {
            ...WRITE_RESULT,
            matchedCount: 1,
            modifiedCount: changed ? 1 : 0,
          };
        }
        if (options.upsert !== true) return { ...WRITE_RESULT };
        const seeded: Row = {};
        for (const [field, value] of Object.entries(filter)) {
          if (!field.startsWith('$') && !isOperatorObject(value)) {
            seeded[field] = value;
          }
        }
        const inserted: Row = {
          _id: new Types.ObjectId(),
          ...seeded,
          ...copy((update.$setOnInsert ?? {}) as Row),
          ...copy(set),
        };
        if (chains.some((other) => same(other.chain_id, inserted.chain_id))) {
          throw duplicateChainId(inserted.chain_id);
        }
        chains.push(inserted);
        return {
          ...WRITE_RESULT,
          upsertedCount: 1,
          upsertedId: inserted._id,
        };
      });
    },
    findOneAndUpdate(filter: Row, update: unknown, options: Row = {}) {
      log('AdminRefreshChain', 'findOneAndUpdate', [filter, update, options]);
      if (Array.isArray(update) && options.updatePipeline !== true) {
        // Mongoose 9 throws this at the call, before anything is sent.
        throw new Error(
          'Cannot pass an array to query updates unless the `updatePipeline` option is set.',
        );
      }
      return queryOf(async () => {
        if (!Array.isArray(update)) {
          throw new Error(
            'the in-memory admin session store rotates with a pipeline only',
          );
        }
        const row = chains.find((candidate) => matches(candidate, filter));
        if (!row) return null;
        const before = copy(row);
        for (const stage of update as Row[]) {
          const [operator, ...rest] = Object.keys(stage);
          if (operator !== '$set' || rest.length > 0) {
            throw new Error(
              `the in-memory admin session store has no stage ${Object.keys(stage).join(',')}`,
            );
          }
          const input = copy(row);
          for (const [field, expression] of Object.entries(stage.$set as Row)) {
            const value = evaluate(expression, input);
            if (value === MISSING) delete row[field];
            else row[field] = value instanceof Date ? new Date(value) : value;
          }
        }
        const after =
          options.returnDocument === 'after' || options.new === true;
        return after ? copy(row) : before;
      });
    },
  };

  return {
    adminModel,
    chainModel,
    calls,
    /** Stores rows outside the models, as given, in the order given. */
    insert(rows: { admins?: Row[]; chains?: Row[] }) {
      for (const row of rows.admins ?? []) admins.push(copy(row));
      for (const row of rows.chains ?? []) chains.push(copy(row));
    },
    storedAdmins: () => admins.map(copy),
    storedChains: () => chains.map(copy),
    clear() {
      admins.length = 0;
      chains.length = 0;
      calls.length = 0;
    },
  };
}

/** A model whose every call fails as a store that is down does. */
export function brokenAdminSessionModel() {
  const down = () =>
    Promise.reject(new Error(BROKEN_ADMIN_SESSION_STORE_MESSAGE));
  const failingQuery = () => queryOf(down);
  return {
    findOne: failingQuery,
    updateOne: failingQuery,
    findOneAndUpdate: failingQuery,
    create: down,
  };
}
