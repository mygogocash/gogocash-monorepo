import mongoose, { type Connection, type Model } from 'mongoose';

import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import {
  createFailingView,
  storedRows,
} from 'src/test-support/mongo-port-contract';
import {
  AdminRegion,
  AdminRegionSchema,
} from '../admin/scope/admin-region.schema';
import { MongoCountriesAdapter } from './countries.mongo.adapter';
import { describeCountriesPortContract } from './countries.port.contract';
import {
  CountryEntry,
  CountryEntrySchema,
  type CountryDocument,
} from './schemas/country.schema';

/**
 * #6395 Part 3: the country registry's port on a REAL MongoDB replica set.
 * Skipped unless QA_LOCAL_MONGO_URI is a loopback URI (`npm run test:mongo`).
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

describeLocalMongo('MongoCountriesAdapter on a real MongoDB (#6395)', () => {
  jest.setTimeout(60_000);
  const database = `data_access_countries_${process.pid}_${Date.now()}`;
  let connection: Connection;
  let entries: Model<CountryDocument>;
  let broken: Model<CountryDocument>;
  let regions: Model<AdminRegion>;
  let brokenRegions: Model<AdminRegion>;

  beforeAll(async () => {
    connection = await mongoose
      .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
        autoIndex: false,
        autoCreate: false,
      })
      .asPromise();
    entries = connection.model(CountryEntry.name, CountryEntrySchema) as never;
    await entries.createCollection();
    // The unique iso2 index the API builds at boot: it makes a duplicate.
    await entries.createIndexes();
    await createFailingView(
      connection,
      entries.collection.name,
      'countries_failing',
    );
    broken = connection.model(
      `${CountryEntry.name}Failing`,
      CountryEntrySchema,
      'countries_failing',
    ) as never;
    regions = connection.model(AdminRegion.name, AdminRegionSchema) as never;
    await regions.createCollection();
    await regions.createIndexes();
    await createFailingView(
      connection,
      regions.collection.name,
      'admin_regions_failing',
    );
    brokenRegions = connection.model(
      `${AdminRegion.name}Failing`,
      AdminRegionSchema,
      'admin_regions_failing',
    ) as never;
  });

  afterAll(async () => {
    await connection?.dropDatabase().catch(() => undefined);
    await connection?.close();
  });

  describeCountriesPortContract('MongoDB', () => ({
    port: () => new MongoCountriesAdapter(entries, regions),
    reset: async () => {
      await entries.deleteMany({});
    },
    stored: () => storedRows(connection, entries.collection.name),
    brokenPort: () => new MongoCountriesAdapter(broken, brokenRegions),
    resetRegions: async (rows) => {
      await regions.deleteMany({});
      await regions.insertMany(rows.map((row) => ({ ...row })));
    },
    storedRegions: async () =>
      (await storedRows(connection, regions.collection.name)).map((row) => ({
        slug: String(row.slug),
        label: String(row.label),
        countryCodes: row.countryCodes as string[],
      })),
  }));

  it('keeps the admin regions collection and its unique slug index', async () => {
    expect(regions.collection.name).toBe('admin_regions');
    const indexes = await regions.collection.indexes();
    expect(indexes).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ key: { slug: 1 }, unique: true }),
      ]),
    );
  });

  it('keeps the registry collection and its unique iso2 index', async () => {
    expect(entries.collection.name).toBe('countries');
    const indexes = await entries.collection.indexes();
    expect(indexes).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          name: 'uniq_country_iso2',
          key: { iso2: 1 },
          unique: true,
        }),
      ]),
    );
  });
});
