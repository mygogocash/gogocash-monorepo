import mongoose, { type Connection, type Model } from 'mongoose';
import { MongoBrandReadAdapter } from 'src/brand/brand-read.mongo.adapter';

import { Brand, BrandSchema } from 'src/brand/schemas/brand.schema';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { createFailingView } from 'src/test-support/mongo-port-contract';

import { MongoBrandNameLookupAdapter } from './brand-name-lookup.mongo.adapter';
import { describeBrandNameLookupPortContract } from './brand-name-lookup.port.contract';

/**
 * #6463 Part 5: the brand-name port on a real MongoDB replica set. Skipped
 * unless QA_LOCAL_MONGO_URI is a loopback URI (`npm run test:mongo`).
 * Brand stays owned by #6464. This spec only reads it.
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

describeLocalMongo(
  'MongoBrandNameLookupAdapter on a real MongoDB (#6463)',
  () => {
    jest.setTimeout(120_000);
    const database = `data_access_brand_names_6463_${process.pid}_${Date.now()}`;
    let connection: Connection;
    let brands: Model<Brand>;
    let brokenBrands: Model<Brand>;

    beforeAll(async () => {
      connection = await mongoose
        .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
          autoIndex: false,
          autoCreate: false,
        })
        .asPromise();
      brands = connection.model(Brand.name, BrandSchema);
      await brands.createCollection();
      await brands.createIndexes();
      await createFailingView(
        connection,
        brands.collection.name,
        'brands_names_failing',
      );
      brokenBrands = connection.model(
        `${Brand.name}NamesFailing`,
        BrandSchema,
        'brands_names_failing',
      );
    });

    afterAll(async () => {
      await connection?.dropDatabase().catch(() => undefined);
      await connection?.close();
    });

    describeBrandNameLookupPortContract('MongoDB', () => ({
      port: () =>
        new MongoBrandNameLookupAdapter(
          MongoBrandReadAdapter.forPublicReads(brands),
        ),
      reset: async () => {
        await brands.deleteMany({});
      },
      insertBrand: async (doc) => {
        const stored = { ...doc };
        if (typeof stored._id === 'string') {
          stored._id = new mongoose.Types.ObjectId(stored._id);
        }
        await brands.collection.insertOne(stored);
      },
      storedBrands: () => brands.collection.find({}).toArray(),
      brokenPort: () =>
        new MongoBrandNameLookupAdapter(
          MongoBrandReadAdapter.forPublicReads(brokenBrands),
        ),
    }));

    it('keeps the brand collection and the slug index Brand already owns', async () => {
      expect(brands.collection.name).toBe('brands');
      const indexes = await brands.collection.indexes();
      expect(indexes).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            key: { brand_slug: 1 },
            unique: true,
            sparse: true,
          }),
        ]),
      );
    });
  },
);
