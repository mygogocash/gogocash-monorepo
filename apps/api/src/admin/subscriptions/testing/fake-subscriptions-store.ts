import { Types } from 'mongoose';

import { mongoFilterMatches } from 'src/test-support/mongo-filter-match';

/**
 * An in-memory stand-in for the `Subscription` model that
 * `MongoSubscriptionsAdapter` holds (#6402 Part 22b), over three stores: the
 * subscriptions, the members (`users`) and the plans (`subscriptionplans`).
 * The subscriptions port's contract runs on it in CI; the real MongoDB specs
 * skip there.
 *
 * The model answers exactly the calls the adapter sends, and a stage, an
 * accumulator, a filter operator or a chain step outside that list throws, so
 * an adapter that adds one fails instead of being ignored:
 *
 * - `aggregate(pipeline)`, then `exec`, with the stages `$match`, `$group`
 *   (by `null` or one field, with `$sum: 1` or `$sum: '$plan.price'`),
 *   `$lookup` (the plans, by `plan_id`) and `$unwind`;
 * - `find(filter)`, then `populate`, `sort` (one field, either way), `skip`,
 *   `limit`, `lean` and `exec`;
 * - `countDocuments(filter)`, then `exec`;
 * - `findById(id)`, then `populate`, `lean` and `exec`.
 *
 * Within those calls it answers what MongoDB would, so a changed argument is
 * a wrong answer, not a refusal: any one-field sort, a `$sum` of a number,
 * a lookup on any field of the plans, the members or the subscriptions (or of
 * a collection that does not exist, which holds nothing), a populate with no
 * field list (the whole row). A read that never called `lean()` answers
 * documents (not plain rows) whose fields are set by assignment and stored
 * by `save()`.
 *
 * Values compare as MongoDB compares them: an ObjectId equals only an equal
 * ObjectId, and its 24-hex text is another value, so a member or a plan kept
 * as text groups apart, and a lookup by the plan's id does not find a plan
 * kept as text. A populate reads a reference as Mongoose does on these Mixed
 * paths: it finds the row whose id's text equals the stored value (so text in
 * lower case finds it and text in upper case reads as null), a missing row
 * reads as null, and a stored value that is no id fails the whole read.
 *
 * A document's `toObject()` is the stored row with the schema's defaults for
 * `status`, `paused_at` and `cancelled_at`. Its `save()` writes the fields
 * whose value changed, in the order they were first assigned, and stamps
 * `updatedAt`; a save that changes nothing writes nothing. Either way a row
 * that is gone by then rejects. The fake does not run the schema's checks of
 * the whole row, nor write a default a stored row lacks: the MongoDB spec
 * pins both. Every call is kept in `calls`.
 */

type Row = Record<string, unknown>;

export const BROKEN_SUBSCRIPTIONS_STORE_MESSAGE =
  'the subscription store is down';

export type FakeSubscriptionsCall = {
  method: string;
  /** The pipeline, filter or id the call was given, as given. */
  target: unknown;
  /** `target` as JSON text at the moment of the call, in its key order. */
  text: string;
  /** The chain the adapter built, in order, each step with its arguments. */
  chain: Array<[string, ...unknown[]]>;
};

export type FakeSubscriptionsStores = {
  subscriptionModel: unknown;
  calls: FakeSubscriptionsCall[];
  /** Each save, as the `$set` it wrote (key order kept), or null for none. */
  saves: Array<Row | null>;
  clear(): void;
  insert(rows: { subscriptions?: Row[]; members?: Row[]; plans?: Row[] }): void;
  /** A subscription as stored, by the 24 hex characters of its ObjectId. */
  stored(hex: string): Row | null;
  writeOutside(hex: string, fields: Row): void;
  deleteOutside(hex: string): void;
};

const HEX_ID = /^[a-f0-9]{24}$/i;
const DEFAULTS: Row = { status: 'active', paused_at: null, cancelled_at: null };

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

/** A value's identity as MongoDB compares it: its type and its value. */
function keyOf(value: unknown): string {
  if (value === null || value === undefined) return 'null';
  if (value instanceof Types.ObjectId) return `oid:${value.toHexString()}`;
  if (value instanceof Date) return `date:${value.getTime()}`;
  if (typeof value === 'string') return `text:${value}`;
  if (typeof value === 'number') return `number:${value}`;
  return `other:${JSON.stringify(value)}`;
}

/** The same value, as a save compares a field before writing it. */
function sameValue(a: unknown, b: unknown): boolean {
  return keyOf(a) === keyOf(b);
}

function castError(value: unknown): Error {
  const error = new Error(
    `Cast to ObjectId failed for value "${String(value)}" (type ${typeof value}) at path "_id" for model "User"`,
  );
  error.name = 'CastError';
  return error;
}

function notFound(id: unknown): Error {
  const error = new Error(
    `No document found for query "{ _id: ${keyOf(id)} }" on model "Subscription"`,
  );
  error.name = 'DocumentNotFoundError';
  return error;
}

function refuse(what: string): never {
  throw new Error(`the fake subscription store reads no ${what}`);
}

/** A stage's field reference (`'$status'`) as the field's name. */
function fieldOf(reference: unknown): string {
  if (typeof reference !== 'string' || !reference.startsWith('$')) {
    refuse(`group key ${JSON.stringify(reference)}`);
  }
  return reference.slice(1);
}

/** The prototype of the fake's documents, which a plain row does not have. */
class FakeSubscriptionDocument {}

/**
 * Two values in MongoDB's sort order for the types these rows hold: no
 * value first, then numbers, text, ObjectIds and dates.
 */
function compareValues(a: unknown, b: unknown): number {
  const rank = (value: unknown) =>
    value === null || value === undefined
      ? 0
      : typeof value === 'number'
        ? 1
        : typeof value === 'string'
          ? 2
          : value instanceof Types.ObjectId
            ? 3
            : value instanceof Date
              ? 4
              : refuse(`sort over ${JSON.stringify(value)}`);
  const [ra, rb] = [rank(a), rank(b)];
  if (ra !== rb) return ra - rb;
  if (typeof a === 'number') return a - (b as number);
  if (typeof a === 'string')
    return a < (b as string) ? -1 : a > (b as string) ? 1 : 0;
  if (a instanceof Types.ObjectId) {
    return a.toHexString().localeCompare((b as Types.ObjectId).toHexString());
  }
  if (a instanceof Date) return a.getTime() - (b as Date).getTime();
  return 0;
}

function valueAt(row: Row, path: string): unknown {
  return path
    .split('.')
    .reduce<unknown>(
      (value, key) =>
        value !== null && typeof value === 'object'
          ? (value as Row)[key]
          : undefined,
      row,
    );
}

export function fakeSubscriptionsStores(): FakeSubscriptionsStores {
  let subscriptions: Row[] = [];
  let members: Row[] = [];
  let plans: Row[] = [];
  const calls: FakeSubscriptionsCall[] = [];
  const saves: Array<Row | null> = [];

  const indexOf = (id: unknown) =>
    subscriptions.findIndex((row) => sameValue(row._id, id));

  function group(rows: Row[], stage: Row): Row[] {
    const { _id: by, ...accumulators } = stage;
    const field = by === null ? null : fieldOf(by);
    for (const spec of Object.values(accumulators)) {
      const sum = (spec as Row | null)?.$sum;
      const known =
        Object.keys(spec as Row).length === 1 &&
        ((typeof sum === 'number' && Number.isFinite(sum)) ||
          (typeof sum === 'string' && sum.startsWith('$')));
      if (!known) refuse(`accumulator ${JSON.stringify(spec)}`);
    }
    const groups = new Map<string, Row>();
    for (const row of rows) {
      const value = field === null ? null : (row[field] ?? null);
      const key = keyOf(value);
      const out = groups.get(key) ?? { _id: clonePlain(value) };
      for (const [name, spec] of Object.entries(accumulators)) {
        const sum = (spec as Row | null)?.$sum;
        if (typeof sum === 'number') {
          out[name] = ((out[name] as number | undefined) ?? 0) + sum;
        } else if (typeof sum === 'string' && sum.startsWith('$')) {
          const add = valueAt(row, sum.slice(1));
          out[name] =
            ((out[name] as number | undefined) ?? 0) +
            (typeof add === 'number' ? add : 0);
        } else {
          refuse(`accumulator ${JSON.stringify(spec)}`);
        }
      }
      groups.set(key, out);
    }
    return [...groups.values()];
  }

  function runPipeline(pipeline: Row[]): Row[] {
    let rows = subscriptions.map((row) => clonePlain(row) as Row);
    for (const stage of pipeline) {
      const [name, ...more] = Object.keys(stage);
      if (more.length > 0) refuse(`stage with two operators`);
      const spec = stage[name] as Row;
      switch (name) {
        case '$match':
          rows = rows.filter((row) => mongoFilterMatches(row, spec));
          break;
        case '$group':
          rows = group(rows, spec);
          break;
        case '$lookup': {
          const { from, localField, foreignField, as, ...more } = spec;
          if (
            Object.keys(more).length > 0 ||
            typeof from !== 'string' ||
            typeof localField !== 'string' ||
            typeof foreignField !== 'string' ||
            typeof as !== 'string'
          ) {
            refuse(`lookup ${JSON.stringify(spec)}`);
          }
          const other = collectionNamed(from);
          rows = rows.map((row) => ({
            ...row,
            [as]: other
              .filter((found) =>
                sameValue(
                  valueAt(found, foreignField),
                  valueAt(row, localField),
                ),
              )
              .map((found) => clonePlain(found)),
          }));
          break;
        }
        case '$unwind': {
          const path = fieldOf(spec.path);
          const keep = spec.preserveNullAndEmptyArrays === true;
          const known = Object.entries(spec).every(
            ([key, value]) =>
              key === 'path' ||
              (key === 'preserveNullAndEmptyArrays' &&
                typeof value === 'boolean'),
          );
          if (!known) refuse(`unwind ${JSON.stringify(spec)}`);
          rows = rows.flatMap((row) => {
            const list = row[path];
            if (Array.isArray(list) && list.length > 0) {
              return list.map((item) => ({ ...row, [path]: item }));
            }
            if (!keep) return [];
            const rest = { ...row };
            delete rest[path];
            return [rest];
          });
          break;
        }
        default:
          refuse(`stage ${name}`);
      }
    }
    return rows;
  }

  /** A collection by its name; one that does not exist holds nothing. */
  function collectionNamed(name: string): Row[] {
    if (name === 'subscriptionplans') return plans;
    if (name === 'users') return members;
    if (name === 'subscriptions') return subscriptions;
    return [];
  }

  /**
   * A reference as Mongoose's populate fills it in on a Mixed path: the row
   * with `fields` (and its id), or the whole row when no field is named.
   */
  function populated(
    stored: unknown,
    fields: string | null,
    from: Row[],
  ): unknown {
    if (stored === null || stored === undefined) return stored;
    if (typeof stored === 'string' && !HEX_ID.test(stored)) {
      throw castError(stored);
    }
    const found = from.find((row) => String(row._id) === String(stored));
    if (!found) return null;
    if (fields === null) return clonePlain(found);
    return Object.fromEntries(
      ['_id', ...fields.split(' ')]
        .filter((field) => field in found)
        .map((field) => [field, clonePlain(found[field])]),
    );
  }

  function fillIn(row: Row, joins: Array<[string, string | null]>): Row {
    for (const [path, fields] of joins) {
      if (path !== 'user_id' && path !== 'plan_id') refuse(`populate ${path}`);
      if (!(path in row)) continue;
      row[path] = populated(
        row[path],
        fields,
        path === 'user_id' ? members : plans,
      );
    }
    return row;
  }

  /** A document as `findById` hydrates it: fields to assign, `save()`, `toObject()`. */
  function hydrate(row: Row): Row {
    const read = { ...DEFAULTS, ...(clonePlain(row) as Row) };
    // Not a plain row: a read that skips lean() shows in a plain-row check.
    const fields: Row = Object.assign(
      Object.create(FakeSubscriptionDocument.prototype) as Row,
      clonePlain(read),
    );
    const assigned: string[] = [];
    const methods: Row = {
      toObject: () => clonePlain(fields),
      save: async () => {
        const changed = assigned.filter(
          (key, at) =>
            assigned.indexOf(key) === at && !sameValue(fields[key], read[key]),
        );
        const at = indexOf(read._id);
        if (changed.length === 0) {
          saves.push(null);
          if (at < 0) throw notFound(read._id);
          return undefined;
        }
        const set: Row = {};
        for (const key of changed) set[key] = clonePlain(fields[key]);
        set.updatedAt = new Date();
        saves.push(set);
        if (at < 0) throw notFound(read._id);
        subscriptions[at] = {
          ...subscriptions[at],
          ...(clonePlain(set) as Row),
        };
        fields.updatedAt = set.updatedAt;
        return undefined;
      },
    };
    return new Proxy(fields, {
      get: (target, key) =>
        typeof key === 'string' && key in methods
          ? methods[key]
          : target[key as string],
      set: (target, key, value) => {
        if (typeof key !== 'string') return false;
        if (key in methods) refuse(`assignment to ${key}`);
        assigned.push(key);
        target[key] = value;
        return true;
      },
    });
  }

  function chainFor(
    method: string,
    target: unknown,
    allowed: readonly string[],
    answer: (steps: FakeSubscriptionsCall['chain']) => Promise<unknown>,
  ): Row {
    const call: FakeSubscriptionsCall = {
      method,
      target,
      text: JSON.stringify(target),
      chain: [],
    };
    calls.push(call);
    const query: Row = {};
    for (const step of allowed) {
      query[step] = (...args: unknown[]) => {
        call.chain.push([step, ...args]);
        if (step === 'exec') return answer(call.chain);
        return query;
      };
    }
    return query;
  }

  /** The steps a read chained, checked against the ones it may take. */
  function readSteps(steps: FakeSubscriptionsCall['chain']) {
    const joins: Array<[string, string | null]> = [];
    let lean = false;
    let sort: [string, number] | null = null;
    let skip = 0;
    let limit = 0;
    for (const [step, ...args] of steps) {
      if (step === 'populate') {
        if (args.length < 1 || args.length > 2) {
          refuse(`populate with ${args.length} arguments`);
        }
        joins.push([
          args[0] as string,
          args.length === 2 ? (args[1] as string) : null,
        ]);
      } else if (step === 'lean') {
        if (args.length > 0) refuse('lean options');
        lean = true;
      } else if (step === 'sort') {
        const entries = Object.entries(args[0] as Row);
        if (
          entries.length !== 1 ||
          ![1, -1].includes(entries[0][1] as number)
        ) {
          refuse(`sort ${JSON.stringify(args[0])}`);
        }
        sort = entries[0] as [string, number];
      } else if (step === 'skip') skip = args[0] as number;
      else if (step === 'limit') limit = args[0] as number;
    }
    return { joins, lean, sort, skip, limit };
  }

  const subscriptionModel = {
    aggregate: (pipeline: Row[]) =>
      chainFor('aggregate', pipeline, ['exec'], async () =>
        runPipeline(pipeline),
      ),
    find: (filter: Row) =>
      chainFor(
        'find',
        filter,
        ['populate', 'sort', 'skip', 'limit', 'lean', 'exec'],
        async (steps) => {
          const { joins, lean, sort, skip, limit } = readSteps(steps);
          let rows = subscriptions
            .filter((row) => mongoFilterMatches(row, filter))
            .map((row) => clonePlain(row) as Row);
          if (sort) {
            const [field, way] = sort;
            rows = rows.sort(
              (a, b) =>
                way * compareValues(valueAt(a, field), valueAt(b, field)),
            );
          }
          rows = rows.slice(skip, limit > 0 ? skip + limit : undefined);
          const filled = rows.map((row) => fillIn(row, joins));
          return lean ? filled : filled.map((row) => hydrate(row));
        },
      ),
    countDocuments: (filter: Row) =>
      chainFor(
        'countDocuments',
        filter,
        ['exec'],
        async () =>
          subscriptions.filter((row) => mongoFilterMatches(row, filter)).length,
      ),
    findById: (id: unknown) => {
      if (!(id instanceof Types.ObjectId)) refuse('id that is not an ObjectId');
      return chainFor(
        'findById',
        id,
        ['populate', 'lean', 'exec'],
        async (steps) => {
          const { joins, lean } = readSteps(steps);
          const at = indexOf(id);
          if (at < 0) return null;
          const row = fillIn(clonePlain(subscriptions[at]) as Row, joins);
          return lean ? row : hydrate(row);
        },
      );
    },
  };

  return {
    subscriptionModel,
    calls,
    saves,
    clear() {
      subscriptions = [];
      members = [];
      plans = [];
      calls.length = 0;
      saves.length = 0;
    },
    insert(rows) {
      subscriptions.push(
        ...(rows.subscriptions ?? []).map((row) => clonePlain(row) as Row),
      );
      members.push(
        ...(rows.members ?? []).map((row) => clonePlain(row) as Row),
      );
      plans.push(...(rows.plans ?? []).map((row) => clonePlain(row) as Row));
    },
    stored(hex) {
      const at = indexOf(new Types.ObjectId(hex));
      return at < 0 ? null : (clonePlain(subscriptions[at]) as Row);
    },
    writeOutside(hex, fields) {
      const at = indexOf(new Types.ObjectId(hex));
      subscriptions[at] = {
        ...subscriptions[at],
        ...(clonePlain(fields) as Row),
      };
    },
    deleteOutside(hex) {
      const at = indexOf(new Types.ObjectId(hex));
      if (at >= 0) subscriptions.splice(at, 1);
    },
  };
}

/** A `Subscription` model whose every read fails when it runs. */
export function brokenSubscriptionModel(): unknown {
  const down = () =>
    Promise.reject(new Error(BROKEN_SUBSCRIPTIONS_STORE_MESSAGE));
  const query = (): Row => {
    const chain: Row = {
      populate: () => chain,
      sort: () => chain,
      skip: () => chain,
      limit: () => chain,
      lean: () => chain,
      exec: down,
    };
    return chain;
  };
  return {
    aggregate: query,
    find: query,
    countDocuments: query,
    findById: query,
  };
}
