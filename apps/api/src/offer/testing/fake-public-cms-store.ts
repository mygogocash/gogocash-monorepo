import mongoose, { Types, type Schema } from 'mongoose';

import { mongoFilterMatches } from 'src/test-support/mongo-filter-match';

import { BannerSchema } from '../schemas/banner.schema';
import { LandingRailConfigSchema } from '../schemas/landing-rail-config.schema';
import { OfferSchema } from '../schemas/offer.schema';
import { SpecificPageBannerSchema } from '../schemas/specific-page-banner.schema';
import { TopBrandConfigSchema } from '../schemas/top-brand-config.schema';

/**
 * In-memory stand-ins for the models `MongoOfferPublicCmsReadAdapter` holds
 * (#6463 Part 8), for the port's contract on a store CI can run. The real
 * MongoDB specs skip in CI.
 *
 * Each model answers exactly the calls the adapter sends: `findOne` and
 * `find` with `select`, `lean` and `exec`, and `aggregate`. Any other call or
 * option is a missing method, so an adapter that adds a `sort`, a `limit` or
 * a `hint` fails instead of being ignored. Filters run through
 * `mongoFilterMatches`, which reads values as MongoDB does and throws on an
 * operator it does not know.
 *
 * A read that never called `lean()` answers documents, as Mongoose does:
 * each row is hydrated through the real schema on an offline Mongoose
 * instance, so a field the schema declares with a default, and a list it
 * declares, read as MongoDB's own read does (`[]` for a missing list). With a
 * `select`, only `_id` and the named fields are read, and only those get
 * defaults. An `_id` the filter names as text is cast to an ObjectId, as the
 * model casts it; text that is not one fails the read, as Mongoose's cast
 * does.
 *
 * `aggregate` reads the stages the ranking sends (`$match`, `$group` with
 * `$sum`, `$sort` and `$limit`) and throws on any other. `$group` hands its
 * groups out in the order each key was first met, not sorted, so a pipeline
 * that lost its `$sort` answers in the wrong order. A number and its text are
 * two keys, as two BSON types are.
 */

type Row = Record<string, unknown>;

export type FakeCmsCollection =
  | 'banners'
  | 'all_brand_banners'
  | 'specific_page_banners'
  | 'topbrandconfigs'
  | 'landingrailconfigs'
  | 'offers'
  | 'brands'
  | 'conversions';

export type FakeCmsCall = {
  collection: FakeCmsCollection;
  method: 'findOne' | 'find' | 'aggregate';
  filter?: Row;
  select?: string;
  lean?: boolean;
  exec?: boolean;
  pipeline?: Row[];
};

type FakeQuery = {
  select(fields: string): FakeQuery;
  lean(): FakeQuery;
  exec(): Promise<unknown>;
  then(
    onFulfilled?: (value: unknown) => unknown,
    onRejected?: (reason: unknown) => unknown,
  ): Promise<unknown>;
};

export type FakePublicCmsStore = {
  /** What the adapter holds in place of each model. */
  models: Record<FakeCmsCollection, unknown>;
  /** Every call the adapter has sent since the last `clear`. */
  calls: FakeCmsCall[];
  clear(): void;
  insert(collection: FakeCmsCollection, docs: readonly Row[]): void;
};

const offline = new mongoose.Mongoose();
offline.set('autoIndex', false);
offline.set('autoCreate', false);

/** The schema each hydrated collection is read through. */
const SCHEMAS: Partial<Record<FakeCmsCollection, Schema>> = {
  banners: BannerSchema,
  all_brand_banners: BannerSchema,
  specific_page_banners: SpecificPageBannerSchema as unknown as Schema,
  topbrandconfigs: TopBrandConfigSchema,
  landingrailconfigs: LandingRailConfigSchema,
  offers: OfferSchema,
};

const hydrators = new Map<FakeCmsCollection, mongoose.Model<unknown>>();

function hydrator(collection: FakeCmsCollection): mongoose.Model<unknown> {
  const known = hydrators.get(collection);
  if (known) return known;
  const schema = SCHEMAS[collection];
  if (!schema) {
    throw new Error(`fake store does not hydrate ${collection}`);
  }
  const model = offline.model(
    `FakePublicCms_${collection}`,
    schema,
    collection,
  ) as unknown as mongoose.Model<unknown>;
  hydrators.set(collection, model);
  return model;
}

const HEX_ID = /^[a-f0-9]{24}$/i;

/** The ObjectId Mongoose casts an `_id` given as text to. */
function castId(value: unknown): unknown {
  if (typeof value !== 'string') return value;
  if (!HEX_ID.test(value)) {
    throw new Error(
      `Cast to ObjectId failed for value "${value}" (type string) at path "_id"`,
    );
  }
  return new Types.ObjectId(value);
}

function castIdCondition(condition: unknown): unknown {
  if (Array.isArray(condition)) return condition.map(castId);
  if (
    condition !== null &&
    typeof condition === 'object' &&
    !(condition instanceof Types.ObjectId)
  ) {
    return Object.fromEntries(
      Object.entries(condition).map(([operator, operand]) => [
        operator,
        castIdCondition(operand),
      ]),
    );
  }
  return castId(condition);
}

/** `_id` and the whole fields named, as an inclusion projection answers. */
function project(row: Row, select: string | undefined): Row {
  if (select === undefined) return { ...row };
  const keep = new Set(['_id', ...select.split(/\s+/).filter(Boolean)]);
  return Object.fromEntries(
    Object.entries(row).filter(([key]) => keep.has(key)),
  );
}

/** The key a `$group` compares: a number and its text are two keys. */
function groupKey(value: unknown): string {
  if (value === undefined || value === null) return 'null';
  if (value instanceof Types.ObjectId) return `oid:${value.toHexString()}`;
  if (value instanceof Date) return `date:${value.getTime()}`;
  return `${typeof value}:${String(value)}`;
}

function runPipeline(rows: Row[], pipeline: Row[]): Row[] {
  let out = rows.map((row) => ({ ...row }));
  for (const stage of pipeline) {
    const [name, spec] = Object.entries(stage)[0] ?? [];
    if (Object.keys(stage).length !== 1) {
      throw new Error('fake store reads one operator per stage');
    }
    if (name === '$match') {
      out = out.filter((row) => mongoFilterMatches(row, spec as Row));
    } else if (name === '$group') {
      const { _id: by, ...accumulators } = spec as Row;
      if (typeof by !== 'string' || !by.startsWith('$')) {
        throw new Error('fake store groups by one field path');
      }
      const groups = new Map<string, Row>();
      for (const row of out) {
        const value = row[by.slice(1)];
        const key = groupKey(value);
        const group = groups.get(key) ?? { _id: value ?? null };
        for (const [field, accumulator] of Object.entries(accumulators)) {
          const { $sum: sum, ...rest } = accumulator as Row;
          if (sum !== 1 || Object.keys(rest).length > 0) {
            throw new Error('fake store sums 1 per row only');
          }
          group[field] = ((group[field] as number | undefined) ?? 0) + 1;
        }
        groups.set(key, group);
      }
      out = [...groups.values()];
    } else if (name === '$sort') {
      const order = Object.entries(spec as Row) as Array<[string, 1 | -1]>;
      out = [...out].sort((left, right) => {
        for (const [field, direction] of order) {
          const a = left[field] as number;
          const b = right[field] as number;
          if (typeof a !== 'number' || typeof b !== 'number') {
            throw new Error('fake store sorts numbers only');
          }
          if (a !== b) return (a - b) * direction;
        }
        return 0;
      });
    } else if (name === '$limit') {
      out = out.slice(0, spec as number);
    } else {
      throw new Error(`fake store does not read ${String(name)}`);
    }
  }
  return out;
}

function deepCopy(value: unknown): unknown {
  if (value instanceof Types.ObjectId) return new Types.ObjectId(value);
  if (value instanceof Date) return new Date(value.getTime());
  if (Array.isArray(value)) return value.map(deepCopy);
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value).map(([key, inner]) => [key, deepCopy(inner)]),
    );
  }
  return value;
}

export function fakePublicCmsStore(): FakePublicCmsStore {
  const stored = new Map<FakeCmsCollection, Row[]>();
  const calls: FakeCmsCall[] = [];
  const rowsOf = (collection: FakeCmsCollection) =>
    (stored.get(collection) ?? []).map((row) => deepCopy(row) as Row);

  function query(
    call: FakeCmsCall,
    answer: (hydrated: boolean) => unknown,
  ): FakeQuery {
    calls.push(call);
    let lean = false;
    const run = () => Promise.resolve().then(() => answer(!lean));
    const q: FakeQuery = {
      select(fields) {
        call.select = fields;
        return q;
      },
      lean() {
        lean = true;
        call.lean = true;
        return q;
      },
      exec() {
        call.exec = true;
        return run();
      },
      then: (onFulfilled, onRejected) => run().then(onFulfilled, onRejected),
    };
    return q;
  }

  function matching(collection: FakeCmsCollection, filter: Row): Row[] {
    const cast: Row =
      '_id' in filter
        ? { ...filter, _id: castIdCondition(filter._id) }
        : filter;
    return rowsOf(collection).filter((row) => mongoFilterMatches(row, cast));
  }

  function shown(
    collection: FakeCmsCollection,
    row: Row,
    select: string | undefined,
    hydrated: boolean,
  ): unknown {
    const projected = project(row, select);
    if (!hydrated) return projected;
    const model = hydrator(collection);
    if (select === undefined) return model.hydrate(projected);
    // The read's own projection: every field named, stored or not.
    const named = ['_id', ...select.split(/\s+/).filter(Boolean)];
    return model.hydrate(
      projected,
      Object.fromEntries(named.map((field) => [field, 1])),
    );
  }

  function model(collection: FakeCmsCollection): Row {
    return {
      findOne: (filter: Row = {}) => {
        const call: FakeCmsCall = { collection, method: 'findOne', filter };
        return query(call, (hydrated) => {
          const [row] = matching(collection, filter);
          return row ? shown(collection, row, call.select, hydrated) : null;
        });
      },
      find: (filter: Row) => {
        const call: FakeCmsCall = { collection, method: 'find', filter };
        return query(call, (hydrated) =>
          matching(collection, filter).map((row) =>
            shown(collection, row, call.select, hydrated),
          ),
        );
      },
      aggregate: (pipeline: Row[]) => {
        calls.push({ collection, method: 'aggregate', pipeline });
        const run = () =>
          Promise.resolve().then(() =>
            runPipeline(rowsOf(collection), pipeline),
          );
        return {
          then: (
            onFulfilled?: (value: unknown) => unknown,
            onRejected?: (reason: unknown) => unknown,
          ) => run().then(onFulfilled, onRejected),
        };
      },
    };
  }

  const collections: FakeCmsCollection[] = [
    'banners',
    'all_brand_banners',
    'specific_page_banners',
    'topbrandconfigs',
    'landingrailconfigs',
    'offers',
    'brands',
    'conversions',
  ];

  return {
    calls,
    models: Object.fromEntries(
      collections.map((collection) => [collection, model(collection)]),
    ) as Record<FakeCmsCollection, unknown>,
    clear() {
      stored.clear();
      calls.length = 0;
    },
    insert(collection, docs) {
      const rows = stored.get(collection) ?? [];
      for (const doc of docs) rows.push(deepCopy(doc) as Row);
      stored.set(collection, rows);
    },
  };
}

/** A model whose every read fails, as a database that is down. */
export function brokenPublicCmsModel(): unknown {
  const failure = () => Promise.reject(new Error('database unavailable'));
  const query: Row = {
    exec: failure,
    then: (
      onFulfilled?: (value: unknown) => unknown,
      onRejected?: (reason: unknown) => unknown,
    ) => failure().then(onFulfilled, onRejected),
  };
  query.select = () => query;
  query.lean = () => query;
  return {
    findOne: () => query,
    find: () => query,
    aggregate: () => ({
      then: (
        onFulfilled?: (value: unknown) => unknown,
        onRejected?: (reason: unknown) => unknown,
      ) => failure().then(onFulfilled, onRejected),
    }),
  };
}
