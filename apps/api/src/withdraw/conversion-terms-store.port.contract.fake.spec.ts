import { createConnection, mongo, type Collection, type Model } from 'mongoose';

import { Offer, OfferSchema } from 'src/offer/schemas/offer.schema';
import { mongoFilterMatches } from 'src/test-support/mongo-filter-match';
import { projectFields } from 'src/test-support/project-fields';

import { MongoConversionTermsStoreAdapter } from './conversion-terms-store.mongo.adapter';
import {
  describeConversionTermsStorePortContract,
  describeMongoConversionTermsStoreAdapter,
  type ConversionTermsStoreSeed,
  type SentCommand,
} from './conversion-terms-store.port.contract';
import { Conversion, ConversionSchema } from './schemas/conversion.schema';
import { FeeRate, FeeRateSchema } from './schemas/feeRate.schema';

/**
 * #6405 Part 34a, PR B: the conversion terms store's shared contract, run in
 * CI on the REAL MongoDB adapter over collection stand-ins. The models are
 * Mongoose's own, so their casts, timestamps and query options reach the
 * stand-in as they reach the server. A stand-in reads rows as stored (no
 * cast), compares values as MongoDB does (an ObjectId only with an ObjectId,
 * a number never with text, null as missing), applies an inclusion
 * projection, applies `$set` to the first matching row only and refuses any
 * other update operator, and refuses a seed that a unique index of the
 * schema would refuse. A broken stand-in refuses every read with code 2 and
 * every write with code 166, as a failing view does on MongoDB. The same
 * contract runs on a replica set in
 * `conversion-terms-store.port.contract.mongo.spec.ts`.
 */

type Row = Record<string, unknown>;

function bsonCopy<T extends Row>(row: T): T {
  return mongo.BSON.deserialize(mongo.BSON.serialize(row)) as T;
}

/** The name the stand-in's own errors carry, so a re-made error shows. */
const STAND_IN_ERROR = 'StandInStoreError';

function storeError(code: number, message: string): Error {
  const error = Object.assign(new Error(message), { code });
  error.name = STAND_IN_ERROR;
  return error;
}

const BROKEN_READ = 'the stand-in view cannot be read';
const BROKEN_WRITE = 'the stand-in view takes no writes';

/** The unique keys of each schema that the seeds can meet (`_id` aside). */
const UNIQUE_KEYS: Record<
  string,
  Array<{ fields: string[]; when?: (row: Row) => boolean }>
> = {
  conversions: [
    {
      fields: ['source', 'provider_account', 'provider_conversion_id'],
      // The partial filter of uniq_conversion_provider_identity: both are strings.
      when: (row) =>
        typeof row.provider_account === 'string' &&
        typeof row.provider_conversion_id === 'string',
    },
  ],
  offers: [{ fields: ['source', 'offer_id'] }],
  feerates: [],
};

function standIn(collection: Collection, sent: SentCommand[], broken: boolean) {
  const name = collection.collectionName;
  let rows: Row[] = [];

  const read = (filter: Row, projection: Row | undefined): Row[] =>
    rows
      .filter((row) => mongoFilterMatches(row, filter ?? {}))
      .map((row) =>
        bsonCopy(projection ? (projectFields(row, projection) as Row) : row),
      );

  jest.spyOn(collection, 'findOne').mockImplementation((async (
    filter: Row,
    options?: { projection?: Row; sort?: Row },
  ) => {
    sent.push({
      collection: name,
      op: 'findOne',
      filter,
      ...(options?.projection ? { projection: options.projection } : {}),
      options: { ...options },
    });
    if (broken) throw storeError(2, BROKEN_READ);
    if (options?.sort && Object.keys(options.sort).length > 0) {
      throw new Error('the stand-in serves unsorted reads only');
    }
    return read(filter, options?.projection)[0] ?? null;
  }) as never);

  jest.spyOn(collection, 'find').mockImplementation(((
    filter: Row,
    options?: { projection?: Row; sort?: Row },
  ) => {
    sent.push({
      collection: name,
      op: 'find',
      filter,
      ...(options?.projection ? { projection: options.projection } : {}),
      options: { ...options },
    });
    return {
      toArray: async () => {
        if (broken) throw storeError(2, BROKEN_READ);
        if (options?.sort && Object.keys(options.sort).length > 0) {
          throw new Error('the stand-in serves unsorted reads only');
        }
        return read(filter, options?.projection);
      },
    };
  }) as never);

  jest.spyOn(collection, 'updateOne').mockImplementation((async (
    filter: Row,
    update: Row,
    options?: { upsert?: boolean } & Row,
  ) => {
    sent.push({
      collection: name,
      op: 'updateOne',
      filter,
      update,
      options: { ...options },
    });
    if (broken) throw storeError(166, BROKEN_WRITE);
    const { $set, ...others } = update as { $set?: Row };
    if (Object.keys(others).length > 0 || options?.upsert) {
      throw new Error(
        `the stand-in applies a plain $set only, not ${Object.keys(others).join(', ') || 'an upsert'}`,
      );
    }
    const index = rows.findIndex((row) => mongoFilterMatches(row, filter));
    if (index === -1) {
      return { acknowledged: true, matchedCount: 0, modifiedCount: 0 };
    }
    const before = rows[index];
    const after = bsonCopy({ ...before, ...($set ?? {}) });
    const modified = !Buffer.from(mongo.BSON.serialize(before)).equals(
      Buffer.from(mongo.BSON.serialize(after)),
    );
    if (modified) rows = rows.map((row, i) => (i === index ? after : row));
    return {
      acknowledged: true,
      matchedCount: 1,
      modifiedCount: modified ? 1 : 0,
    };
  }) as never);

  return {
    reset() {
      rows = [];
    },
    seed(row: Row) {
      const taken = rows.some(
        (each) =>
          mongoFilterMatches(each, { _id: row._id }) ||
          (UNIQUE_KEYS[name] ?? []).some(
            (key) =>
              (key.when?.(row) ?? true) &&
              (key.when?.(each) ?? true) &&
              mongoFilterMatches(
                each,
                Object.fromEntries(
                  key.fields.map((field) => [field, row[field] ?? null]),
                ),
              ),
          ),
      );
      if (taken)
        throw storeError(11000, `E11000 duplicate key error in ${name}`);
      rows.push(bsonCopy(row));
    },
    stored(): Row[] {
      return rows.map((row) => bsonCopy(row));
    },
  };
}

/** The three models over in-memory collections, healthy or broken. */
function fakeStore(broken: boolean) {
  const connection = createConnection();
  const models = {
    conversion: connection.model(
      Conversion.name,
      ConversionSchema,
    ) as unknown as Model<Conversion>,
    feeRate: connection.model(
      FeeRate.name,
      FeeRateSchema,
    ) as unknown as Model<FeeRate>,
    offer: connection.model(Offer.name, OfferSchema) as unknown as Model<Offer>,
  };
  const sent: SentCommand[] = [];
  const collections = {
    conversions: standIn(models.conversion.collection, sent, broken),
    feerates: standIn(models.feeRate.collection, sent, broken),
    offers: standIn(models.offer.collection, sent, broken),
  };
  return {
    models,
    sent,
    close: () => connection.close(),
    reset() {
      sent.length = 0;
      for (const collection of Object.values(collections)) collection.reset();
    },
    seed(seed: ConversionTermsStoreSeed) {
      for (const key of Object.keys(collections) as Array<
        keyof typeof collections
      >) {
        for (const row of seed[key] ?? []) collections[key].seed(row);
      }
      sent.length = 0;
    },
    storedConversions: () => collections.conversions.stored(),
  };
}

describe('conversion terms store on in-memory collections', () => {
  const clean = fakeStore(false);
  const broken = fakeStore(true);

  afterAll(async () => {
    try {
      await clean.close();
    } finally {
      await broken.close();
    }
  });

  const adapter = (side: typeof clean, options: { feeRate?: boolean } = {}) =>
    new MongoConversionTermsStoreAdapter(
      side.models.conversion,
      side.models.offer,
      options.feeRate === false ? null : side.models.feeRate,
    );

  const harness = () => ({
    port: (options?: { feeRate?: boolean }) => adapter(clean, options),
    brokenPort: () => adapter(broken),
    storeError: (kind: 'read' | 'write') =>
      kind === 'read'
        ? { name: STAND_IN_ERROR, code: 2, message: BROKEN_READ }
        : { name: STAND_IN_ERROR, code: 166, message: BROKEN_WRITE },
    offerModel: () => clean.models.offer as never,
    reset: async () => {
      clean.reset();
      broken.reset();
    },
    seed: async (rows: ConversionTermsStoreSeed) => clean.seed(rows),
    storedConversions: async () => clean.storedConversions(),
    sent: () => [...clean.sent],
  });

  describeConversionTermsStorePortContract('fake', harness);
  describeMongoConversionTermsStoreAdapter('fake', harness);
});
