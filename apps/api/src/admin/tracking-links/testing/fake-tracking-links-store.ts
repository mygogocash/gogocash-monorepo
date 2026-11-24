import { Types } from 'mongoose';

import { mongoFilterMatches } from 'src/test-support/mongo-filter-match';

/**
 * In-memory stand-ins for the two models `MongoTrackingLinksAdapter` holds
 * (Deeplink and Offer), with the members a populate reads, so the REAL
 * adapter runs the port's contract in CI, where the real-MongoDB spec skips
 * (#6402 Part 31).
 *
 * Each answers the calls the adapter sends the way Mongoose 9 answers them
 * on lean reads, and refuses any other method, any step out of its order and
 * any argument it does not read:
 * - links: `find(filter)` then `populate(path, select)`, `sort(spec)`,
 *   `skip(n)`, `limit(n)`, `lean()` and `exec()`; `countDocuments(filter)`
 *   then `exec()`;
 * - offers: `find(filter)` then `select(fields)`, `lean()` and `exec()`.
 *
 * A filter is compared as MongoDB compares it (`mongoFilterMatches`: an id
 * matches only an equal id, a text only an equal text). A sort orders by
 * MongoDB's order of types (a missing or null value first, then numbers,
 * texts, ids, dates), stably on stored order. A populate replaces the path's
 * id with the member's row cut to `_id` and the selected fields (a field the
 * member lacks stays absent), or with null when no member has that id, and
 * leaves a missing path missing. A `select` of names keeps `_id` and those
 * fields. Rows come back as copies; a broken store fails every call when it
 * runs.
 */
type Row = Record<string, unknown>;

const STORE_DOWN = 'tracking links unavailable';

/** Whether `error` is the failure a broken store raises. */
export function isFakeTrackingLinksDown(error: unknown): boolean {
  return error instanceof Error && error.message === STORE_DOWN;
}

function refuse(what: string): never {
  throw new Error(`the fake tracking-links model does not take ${what}`);
}

function copy<T>(value: T): T {
  if (value instanceof Date) return new Date(value.getTime()) as T;
  if (value instanceof Types.ObjectId) return value;
  if (Array.isArray(value)) return value.map((item) => copy(item)) as T;
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value).map(([key, inner]) => [key, copy(inner)]),
    ) as T;
  }
  return value;
}

/** MongoDB's order of types, for the values the stand-ins sort. */
function typeRank(value: unknown): number {
  if (value === undefined || value === null) return 1;
  if (typeof value === 'number') return 2;
  if (typeof value === 'string') return 3;
  if (value instanceof Types.ObjectId) return 7;
  if (typeof value === 'boolean') return 8;
  if (value instanceof Date) return 9;
  return refuse(`a sort over ${typeof value}`);
}

function compare(a: unknown, b: unknown): number {
  const ranks = typeRank(a) - typeRank(b);
  if (ranks !== 0) return ranks;
  if (a === undefined || a === null) return 0;
  if (a instanceof Date) return a.getTime() - (b as Date).getTime();
  if (a instanceof Types.ObjectId) {
    return a.toHexString().localeCompare((b as Types.ObjectId).toHexString());
  }
  const left = a as number | string | boolean;
  const right = b as number | string | boolean;
  return left < right ? -1 : left > right ? 1 : 0;
}

/** `row` cut to `_id` and the space-separated `fields` it has. */
function picked(row: Row, fields: string): Row {
  const out: Row = { _id: row._id };
  for (const field of fields.split(' ').filter(Boolean)) {
    if (field.startsWith('-') || field.includes('.'))
      refuse(`the field ${field}`);
    if (field in row) out[field] = row[field];
  }
  return out;
}

/** A query whose steps run in the given order, then `exec`. */
function query(
  steps: Record<string, (...args: unknown[]) => void>,
  order: readonly string[],
  run: () => unknown,
): unknown {
  let at = 0;
  const chain: Record<string, unknown> = {};
  for (const step of order) {
    chain[step] = (...args: unknown[]) => {
      if (order[at] !== step) refuse(`${step} out of its place`);
      steps[step](...args);
      at += 1;
      return chain;
    };
  }
  chain.exec = async () => {
    if (at !== order.length) refuse(`exec before ${order[at]}`);
    return run();
  };
  return chain;
}

export function fakeTrackingLinksStores() {
  const stores = {
    links: [] as Row[],
    members: [] as Row[],
    offers: [] as Row[],
  };
  const calls: Array<{ model: string; method: string; args: unknown[] }> = [];

  const linkModel = {
    find: (...args: unknown[]) => {
      if (args.length !== 1) refuse(`${args.length} arguments to find`);
      calls.push({ model: 'Deeplink', method: 'find', args });
      const [filter] = args as [Row];
      let populate: { path: string; select: string } | undefined;
      let sort: [string, 1 | -1] | undefined;
      let skip = 0;
      let limit = 0;
      return query(
        {
          populate: (path, select, ...rest) => {
            if (
              rest.length ||
              typeof path !== 'string' ||
              typeof select !== 'string'
            ) {
              refuse('a populate other than (path, select)');
            }
            populate = { path, select };
          },
          sort: (spec, ...rest) => {
            const entries = Object.entries(spec as Row);
            if (rest.length || entries.length !== 1)
              refuse('a sort other than one key');
            const [key, direction] = entries[0];
            if (direction !== 1 && direction !== -1)
              refuse(`the direction ${String(direction)}`);
            sort = [key, direction];
          },
          skip: (n, ...rest) => {
            if (rest.length || typeof n !== 'number')
              refuse('a skip other than a number');
            skip = n;
          },
          limit: (n, ...rest) => {
            if (rest.length || typeof n !== 'number')
              refuse('a limit other than a number');
            limit = n;
          },
          lean: (...rest) => {
            if (rest.length) refuse('arguments to lean');
          },
        },
        ['populate', 'sort', 'skip', 'limit', 'lean'],
        () => {
          let rows = stores.links
            .filter((row) => mongoFilterMatches(row, filter))
            .map((row) => copy(row));
          if (sort) {
            const [key, direction] = sort;
            rows = rows
              .map((row, index) => ({ row, index }))
              .sort(
                (a, b) =>
                  direction * compare(a.row[key], b.row[key]) ||
                  a.index - b.index,
              )
              .map(({ row }) => row);
          }
          rows = rows.slice(skip, limit > 0 ? skip + limit : undefined);
          if (populate) {
            const { path, select } = populate;
            for (const row of rows) {
              if (!(path in row)) continue;
              const value = row[path];
              if (value === null) continue;
              const found = stores.members.find((m) =>
                mongoFilterMatches(m, { _id: value }),
              );
              row[path] = found ? picked(copy(found), select) : null;
            }
          }
          return rows;
        },
      );
    },
    countDocuments: (...args: unknown[]) => {
      if (args.length !== 1)
        refuse(`${args.length} arguments to countDocuments`);
      calls.push({ model: 'Deeplink', method: 'countDocuments', args });
      const [filter] = args as [Row];
      return query(
        {},
        [],
        () =>
          stores.links.filter((row) => mongoFilterMatches(row, filter)).length,
      );
    },
  };

  const offerModel = {
    find: (...args: unknown[]) => {
      if (args.length !== 1) refuse(`${args.length} arguments to find`);
      calls.push({ model: 'Offer', method: 'find', args });
      const [filter] = args as [Row];
      let fields: string | undefined;
      return query(
        {
          select: (spec, ...rest) => {
            if (rest.length || typeof spec !== 'string')
              refuse('a select other than names');
            fields = spec;
          },
          lean: (...rest) => {
            if (rest.length) refuse('arguments to lean');
          },
        },
        ['select', 'lean'],
        () =>
          stores.offers
            .filter((row) => mongoFilterMatches(row, filter))
            .map((row) => picked(copy(row), fields ?? '')),
      );
    },
  };

  const broken = () => {
    const fail = () => {
      throw new Error(STORE_DOWN);
    };
    const anyChain = (): unknown =>
      new Proxy(
        {},
        {
          get: (_target, key) =>
            key === 'exec'
              ? async () => fail()
              : key === 'then'
                ? undefined
                : () => anyChain(),
        },
      );
    return {
      find: () => anyChain(),
      countDocuments: () => anyChain(),
    };
  };

  return {
    linkModel,
    offerModel,
    brokenModel: broken,
    calls,
    clear(): void {
      stores.links = [];
      stores.members = [];
      stores.offers = [];
      calls.length = 0;
    },
    insert(rows: { links?: Row[]; members?: Row[]; offers?: Row[] }): void {
      for (const row of rows.links ?? []) stores.links.push(copy(row));
      for (const row of rows.members ?? []) stores.members.push(copy(row));
      for (const row of rows.offers ?? []) stores.offers.push(copy(row));
    },
  };
}
