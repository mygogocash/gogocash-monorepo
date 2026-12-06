import { inspect } from 'node:util';
import { MongoBrandReadAdapter } from 'src/brand/brand-read.mongo.adapter';

import { Logger } from '@nestjs/common';
import { Types } from 'mongoose';

import { MongoBrandNameLookupAdapter } from './brand-name-lookup.mongo.adapter';
import { describeBrandNameLookupPortContract } from './brand-name-lookup.port.contract';
import { loadLinkedBrandNames } from './customer-offer-names';

/**
 * The brand-name port contract on an in-memory fake (#6463 Part 5). CI runs
 * this file. `brand-name-lookup.port.contract.mongo.spec.ts` runs the same
 * suite on a real MongoDB and skips in CI.
 *
 * The real adapter runs over a model that has one read:
 * `find({ _id: { $in }, disabled: { $ne: true } }).select('brand_name').lean()`.
 * Any other filter, projection or extra argument throws, so a changed query
 * fails loudly instead of matching by chance. Mongoose casts the hex ids in
 * the filter to ObjectIds, as it does for the real Brand schema, and the fake
 * store then compares ObjectIds only: a string `_id` never matches. `$ne:
 * true` matches a missing, null or false `disabled`, as MongoDB does. The
 * select keeps `_id` and `brand_name` and leaves out any other field.
 */

type Row = Record<string, unknown>;

const STORE_DOWN = 'database unavailable';

function castObjectId(value: unknown): Types.ObjectId {
  if (value instanceof Types.ObjectId) return value;
  if (typeof value === 'string' && /^[0-9a-f]{24}$/i.test(value)) {
    return new Types.ObjectId(value);
  }
  throw new Error(`CastError: ${inspect(value)} is not an ObjectId`);
}

function sameKeys(value: unknown, keys: string[]): boolean {
  return (
    value !== null &&
    typeof value === 'object' &&
    Object.keys(value).sort().join() === keys.join()
  );
}

function brandModel(rows: Row[]): unknown {
  return {
    find: (...args: unknown[]) => {
      if (args.length !== 1) {
        throw new Error(`find takes the filter only, got ${args.length}`);
      }
      const filter = args[0] as Row;
      if (!sameKeys(filter, ['_id', 'disabled'])) {
        throw new Error(`unsupported filter ${inspect(filter)}`);
      }
      const id = filter._id as { $in?: unknown };
      const disabled = filter.disabled as { $ne?: unknown };
      if (!sameKeys(id, ['$in']) || !Array.isArray(id.$in)) {
        throw new Error(`unsupported _id clause ${inspect(id)}`);
      }
      if (!sameKeys(disabled, ['$ne']) || disabled.$ne !== true) {
        throw new Error(`unsupported disabled clause ${inspect(disabled)}`);
      }
      const wanted = id.$in.map((value) => castObjectId(value).toHexString());
      let projection: unknown;
      const run = async (): Promise<Row[]> => {
        if (projection !== 'brand_name') {
          throw new Error(`unsupported select ${inspect(projection)}`);
        }
        return rows
          .filter(
            (row) =>
              row._id instanceof Types.ObjectId &&
              wanted.includes(row._id.toHexString()) &&
              row.disabled !== true,
          )
          .map((row) => {
            const picked: Row = { _id: row._id };
            if ('brand_name' in row) picked.brand_name = row.brand_name;
            return picked;
          });
      };
      const query = {
        select: (fields: unknown) => {
          projection = fields;
          return query;
        },
        lean: () => query,
        then: (
          onFulfilled?: (value: unknown) => unknown,
          onRejected?: (reason: unknown) => unknown,
        ) => run().then(onFulfilled, onRejected),
      };
      return query;
    },
  };
}

/** A model whose read fails, as a database that is down. */
function brokenBrandModel(): unknown {
  const query = {
    select: () => query,
    lean: () => query,
    then: (
      onFulfilled?: (value: unknown) => unknown,
      onRejected?: (reason: unknown) => unknown,
    ) => Promise.reject(new Error(STORE_DOWN)).then(onFulfilled, onRejected),
  };
  return { find: () => query };
}

describe('MongoBrandNameLookupAdapter on the fake store (CI)', () => {
  const rows: Row[] = [];

  describeBrandNameLookupPortContract('fake store', () => ({
    port: () =>
      new MongoBrandNameLookupAdapter(
        MongoBrandReadAdapter.forPublicReads(brandModel(rows) as never),
      ),
    reset: async () => {
      rows.length = 0;
    },
    insertBrand: async (doc) => {
      const stored = { ...doc };
      if (typeof stored._id === 'string') {
        stored._id = new Types.ObjectId(stored._id);
      }
      rows.push(stored);
    },
    storedBrands: async () => rows.map((row) => ({ ...row })),
    brokenPort: () =>
      new MongoBrandNameLookupAdapter(
        MongoBrandReadAdapter.forPublicReads(brokenBrandModel() as never),
      ),
  }));
});

describe('the brand-name helper logs nothing (#6463 Part 5)', () => {
  const LEVELS = ['log', 'error', 'warn', 'debug', 'verbose', 'fatal'] as const;
  const CONSOLE = ['log', 'info', 'warn', 'error', 'debug', 'trace'] as const;
  let spies: jest.SpyInstance[] = [];

  beforeEach(() => {
    spies = [];
    for (const level of LEVELS) {
      spies.push(
        jest.spyOn(Logger.prototype, level).mockImplementation(() => undefined),
        jest.spyOn(Logger, level).mockImplementation(() => undefined),
      );
    }
    for (const level of CONSOLE) {
      spies.push(
        jest.spyOn(console, level).mockImplementation(() => undefined),
      );
    }
  });

  afterEach(() => {
    for (const spy of spies) spy.mockRestore();
  });

  function logged(): string {
    return inspect(
      spies.flatMap((spy) => spy.mock.calls),
      { depth: 10 },
    );
  }

  const SHOWN = '64b0a0000000000000000001';

  it('for a hit, a miss and an offer with no brand', async () => {
    const rows: Row[] = [
      { _id: new Types.ObjectId(SHOWN), brand_name: 'Shopee' },
    ];
    const model = brandModel(rows) as never;

    const hit = await loadLinkedBrandNames(model, [{ brand_id: SHOWN }]);
    const miss = await loadLinkedBrandNames(model, [
      { brand_id: '64b0a0000000000000000099' },
    ]);
    const none = await loadLinkedBrandNames(model, [{}]);

    expect([...hit]).toEqual([[SHOWN, 'Shopee']]);
    expect(miss.size).toBe(0);
    expect(none.size).toBe(0);
    expect(logged()).toBe('[]');
  });

  it('when the store fails, the failure reaches the caller and nothing is logged', async () => {
    await expect(
      loadLinkedBrandNames(brokenBrandModel() as never, [{ brand_id: SHOWN }]),
    ).rejects.toThrow(STORE_DOWN);

    expect(logged()).toBe('[]');
  });
});
