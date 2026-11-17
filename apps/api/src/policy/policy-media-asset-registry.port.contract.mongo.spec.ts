import { ConflictException } from '@nestjs/common';
import mongoose, { type Connection, type Model } from 'mongoose';

import { Brand, BrandSchema } from 'src/brand/schemas/brand.schema';
import { DuplicateKeyError } from 'src/data-access/duplicate-key.error';
import {
  MongoTransactionAdapter,
  mongoSessionOf,
} from 'src/data-access/transaction.mongo.adapter';
import type { TransactionToken } from 'src/data-access/transaction.port';
import type { CommandOwnedStoredMediaAsset } from 'src/media/stored-media.service';
import { Category, CategorySchema } from 'src/offer/schemas/category.schema';
import { Offer, OfferSchema } from 'src/offer/schemas/offer.schema';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { createFailingView } from 'src/test-support/mongo-port-contract';

import { MongoPolicyMediaAssetRegistryAdapter } from './policy-media-asset-registry.mongo.adapter';
import { describePolicyMediaAssetRegistryPortContract } from './policy-media-asset-registry.port.contract';
import {
  policyMediaUrlHash,
  PolicyMediaAssetRegistryService,
} from './policy-media-asset-registry.service';
import {
  PolicyMediaAssetRegistry,
  PolicyMediaAssetRegistrySchema,
} from './schemas/policy-media-asset-registry.schema';

/**
 * #6462 Part 3. The registry port on a real replica set. A failing view is
 * the store failure: this server has no fail points.
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;
const REGISTRY_VIEW = 'policy_media_asset_registry_failing';
const CATEGORY_VIEW = 'policy_media_categories_failing';
const OFFER_VIEW = 'policy_media_offers_failing';
const BRAND_VIEW = 'policy_media_brands_failing';
const TARGET = 'https://media.example/registry/target.png';
const DECOY = 'https://media.example/registry/decoy.png';

const CATEGORY_FIELDS: Array<
  [string, (url: string) => Record<string, unknown>]
> = [
  ['image', (url) => ({ image: url })],
  ['banner', (url) => ({ banner: url })],
  ['image_asset.url', (url) => ({ image_asset: { url } })],
  ['banner_asset.url', (url) => ({ banner_asset: { url } })],
];
const OFFER_FIELDS: Array<[string, (url: string) => Record<string, unknown>]> =
  [
    ['logo', (url) => ({ logo: url })],
    ['logo_desktop', (url) => ({ logo_desktop: url })],
    ['logo_mobile', (url) => ({ logo_mobile: url })],
    ['logo_circle', (url) => ({ logo_circle: url })],
    ['banner', (url) => ({ banner: url })],
    ['banner_mobile', (url) => ({ banner_mobile: url })],
    ['logo_asset.url', (url) => ({ logo_asset: { url } })],
    ['banner_asset.url', (url) => ({ banner_asset: { url } })],
  ];
const BRAND_FIELDS: Array<[string, (url: string) => Record<string, unknown>]> =
  [
    ['logo', (url) => ({ logo: url })],
    ['logo_circle', (url) => ({ logo_circle: url })],
    ['banner', (url) => ({ banner: url })],
    ['logo_asset.url', (url) => ({ logo_asset: { url } })],
    ['logo_circle_asset.url', (url) => ({ logo_circle_asset: { url } })],
    ['banner_asset.url', (url) => ({ banner_asset: { url } })],
  ];

function asset(
  url: string,
  ownerKey = 'owner-a',
): CommandOwnedStoredMediaAsset {
  return {
    provider: 'r2',
    ownership: 'command-owned',
    owner_key: ownerKey,
    owner_attempt_token: 'attempt-1',
    url,
    bucket: 'media',
    object_key: `categories/${ownerKey}/attempt-1/${'ab'.repeat(32)}.png`,
    sha256: 'ab'.repeat(32),
    original_name: 'icon.png',
  };
}

let seedSerial = 0;

function registryRow(
  url: string,
  ownerKey: string,
  extra: Record<string, unknown> = {},
) {
  return {
    url_hash: policyMediaUrlHash(url),
    url,
    state: 'active',
    revision: 1,
    provider: 'r2',
    ownership: 'command-owned',
    owner_key: ownerKey,
    owner_attempt_token: 'attempt-1',
    bucket: 'media',
    object_key: `categories/${ownerKey}/attempt-1/object.png`,
    content_sha256: 'ab'.repeat(32),
    original_name: 'icon.png',
    ...extra,
  };
}

describeLocalMongo(
  'MongoPolicyMediaAssetRegistryAdapter on a real MongoDB (#6462)',
  () => {
    jest.setTimeout(120_000);
    const database = `data_access_policy_registry_${process.pid}_${Date.now()}`;
    let connection: Connection;
    let registries: Model<PolicyMediaAssetRegistry>;
    let categories: Model<Category>;
    let offers: Model<Offer>;
    let brands: Model<Brand>;
    let brokenRegistries: Model<PolicyMediaAssetRegistry>;
    let brokenCategories: Model<Category>;
    let brokenOffers: Model<Offer>;
    let brokenBrands: Model<Brand>;

    const serviceFor = (
      registryModel: Model<PolicyMediaAssetRegistry>,
      categoryModel: Model<Category>,
      offerModel: Model<Offer>,
      brandModel: Model<Brand>,
    ) => {
      const adapter = new MongoPolicyMediaAssetRegistryAdapter(
        registryModel,
        categoryModel,
        offerModel,
        brandModel,
      );
      return new PolicyMediaAssetRegistryService(adapter, adapter);
    };

    const service = () => serviceFor(registries, categories, offers, brands);

    async function reset(): Promise<void> {
      await Promise.all([
        registries.collection.deleteMany({}),
        categories.collection.deleteMany({}),
        offers.collection.deleteMany({}),
        brands.collection.deleteMany({}),
      ]);
    }

    async function insertRegistry(
      url: string,
      ownerKey: string,
      extra?: Record<string, unknown>,
    ) {
      await registries.collection.insertOne(registryRow(url, ownerKey, extra));
    }

    async function row(url: string): Promise<Record<string, unknown> | null> {
      return registries.collection.findOne({ url });
    }

    async function decoyUntouched(
      before: Record<string, unknown> | null,
    ): Promise<void> {
      const after = await row(DECOY);
      expect(after).toMatchObject({
        url: before?.url,
        state: before?.state,
        revision: before?.revision,
        owner_key: before?.owner_key,
      });
    }

    async function seedDecoy(): Promise<void> {
      await insertRegistry(DECOY, 'decoy-owner');
    }

    async function seedActiveAndDecoy(): Promise<void> {
      await insertRegistry(TARGET, 'owner-a');
      await seedDecoy();
      seedSerial += 1;
      await categories.collection.insertOne({
        name: `dummy-category-${seedSerial}`,
      });
      seedSerial += 1;
      await offers.collection.insertOne({
        source: 'manual',
        offer_id: seedSerial,
        offer_name: 'dummy-offer',
      });
      await brands.collection.insertOne({ brand_name: 'dummy-brand' });
    }

    async function seedReferences() {
      for (const [, build] of CATEGORY_FIELDS) {
        seedSerial += 1;
        await categories.collection.insertOne({
          name: `counted-category-${seedSerial}`,
          ...build(TARGET),
        });
      }
      await categories.collection.insertOne({ name: TARGET });
      seedSerial += 1;
      await categories.collection.insertOne({
        name: `other-category-${seedSerial}`,
        image: DECOY,
      });
      for (const [, build] of OFFER_FIELDS) {
        seedSerial += 1;
        await offers.collection.insertOne({
          source: 'manual',
          offer_id: seedSerial,
          ...build(TARGET),
        });
      }
      seedSerial += 1;
      await offers.collection.insertOne({
        source: 'manual',
        offer_id: seedSerial,
        offer_name: TARGET,
      });
      seedSerial += 1;
      await offers.collection.insertOne({
        source: 'manual',
        offer_id: seedSerial,
        logo: DECOY,
      });
      for (const [, build] of BRAND_FIELDS) {
        await brands.collection.insertOne(build(TARGET));
      }
      await brands.collection.insertOne({ brand_name: TARGET });
      await brands.collection.insertOne({ banner: DECOY });
      return {
        categories: CATEGORY_FIELDS.length,
        offers: OFFER_FIELDS.length,
        brands: BRAND_FIELDS.length,
      };
    }

    async function referenceSnapshot(): Promise<string> {
      const project = { projection: { _id: 0 } };
      const [categoryRows, offerRows, brandRows] = await Promise.all([
        categories.collection.find({}, project).toArray(),
        offers.collection.find({}, project).toArray(),
        brands.collection.find({}, project).toArray(),
      ]);
      const stable = (rows: Array<Record<string, unknown>>) =>
        rows.map((item) => JSON.stringify(item)).sort();
      return JSON.stringify({
        categories: stable(categoryRows),
        offers: stable(offerRows),
        brands: stable(brandRows),
      });
    }

    beforeAll(async () => {
      connection = await mongoose
        .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
          autoIndex: false,
          autoCreate: false,
          serverSelectionTimeoutMS: 10_000,
        })
        .asPromise();
      registries = connection.model(
        PolicyMediaAssetRegistry.name,
        PolicyMediaAssetRegistrySchema,
      );
      categories = connection.model(Category.name, CategorySchema);
      offers = connection.model(Offer.name, OfferSchema);
      brands = connection.model(Brand.name, BrandSchema);
      await Promise.all(
        [registries, categories, offers, brands].map(async (model) => {
          await model.createCollection();
          await model.createIndexes();
        }),
      );
      await createFailingView(
        connection,
        registries.collection.name,
        REGISTRY_VIEW,
      );
      await createFailingView(
        connection,
        categories.collection.name,
        CATEGORY_VIEW,
      );
      await createFailingView(connection, offers.collection.name, OFFER_VIEW);
      await createFailingView(connection, brands.collection.name, BRAND_VIEW);
      brokenRegistries = connection.model(
        'PolicyMediaAssetRegistryFailing',
        PolicyMediaAssetRegistrySchema,
        REGISTRY_VIEW,
      );
      brokenCategories = connection.model(
        'CategoryFailing',
        CategorySchema,
        CATEGORY_VIEW,
      );
      brokenOffers = connection.model('OfferFailing', OfferSchema, OFFER_VIEW);
      brokenBrands = connection.model('BrandFailing', BrandSchema, BRAND_VIEW);
    });

    afterAll(async () => {
      await connection?.dropDatabase().catch(() => undefined);
      await connection?.close();
    });

    describePolicyMediaAssetRegistryPortContract('MongoDB', () => ({
      service,
      transactions: () => new MongoTransactionAdapter(connection),
      registryDown: () =>
        serviceFor(brokenRegistries, categories, offers, brands),
      categoryDown: () =>
        serviceFor(registries, brokenCategories, offers, brands),
      offerDown: () => serviceFor(registries, categories, brokenOffers, brands),
      brandDown: () => serviceFor(registries, categories, offers, brokenBrands),
      reset,
      targetUrl: () => TARGET,
      decoyUrl: () => DECOY,
      asset: (ownerKey?: string) => asset(TARGET, ownerKey ?? 'owner-a'),
      seedActiveAndDecoy,
      seedDecoy,
      seedConflicting: async () => {
        await insertRegistry(TARGET, 'owner-a');
        await seedDecoy();
      },
      seedReferences,
      row,
      decoyUntouched,
      referenceSnapshot,
      failInside: async (tx: TransactionToken) => {
        await connection
          .collection(REGISTRY_VIEW)
          .insertOne({ n: 1 }, { session: mongoSessionOf(tx) });
      },
      sessionOf: (tx: TransactionToken) => mongoSessionOf(tx),
    }));

    describe('the registry collection', () => {
      it('pins the collection name and the two registry indexes', async () => {
        expect(registries.collection.name).toBe('policy_media_asset_registry');
        const indexes = await registries.collection.indexes();
        expect(indexes).toEqual(
          expect.arrayContaining([
            expect.objectContaining({
              name: 'policy_media_asset_registry_url_hash_v1',
              unique: true,
              key: { url_hash: 1 },
            }),
            expect.objectContaining({
              name: 'policy_media_asset_registry_state_lease_v1',
              key: { state: 1, delete_lease_expires_at: 1 },
            }),
          ]),
        );
      });
    });

    describe('the caller session bridge', () => {
      beforeEach(() => reset());

      it('a caller passing a session gets the store error the write threw, not DuplicateKeyError', async () => {
        await seedActiveAndDecoy();
        const session = await connection.startSession();
        let caught: unknown;
        try {
          await session.withTransaction(async () => {
            await serviceFor(
              brokenRegistries,
              categories,
              offers,
              brands,
            ).touchAttachInSession(TARGET, session);
          });
        } catch (error) {
          caught = error;
        } finally {
          await session.endSession();
        }
        expect(caught).not.toBeInstanceOf(DuplicateKeyError);
        expect(caught).not.toBeInstanceOf(ConflictException);
        expect(typeof (caught as { code?: unknown }).code).toBe('number');
        expect(await row(TARGET)).toMatchObject({
          state: 'active',
          revision: 1,
        });
      });

      it('a caller session duplicate stays the registry conflict', async () => {
        await insertRegistry(TARGET, 'owner-a');
        await seedDecoy();
        const before = await row(DECOY);
        const session = await connection.startSession();
        let caught: unknown;
        try {
          await session.withTransaction(async () => {
            await service().registerCommandOwnedInSession(
              asset(TARGET, 'owner-b'),
              session,
            );
          });
        } catch (error) {
          caught = error;
        } finally {
          await session.endSession();
        }
        expect(caught).toBeInstanceOf(ConflictException);
        expect(caught).not.toBeInstanceOf(DuplicateKeyError);
        expect((caught as { cause?: unknown }).cause).not.toBe(caught);
        expect(await row(TARGET)).toMatchObject({
          owner_key: 'owner-a',
          revision: 1,
        });
        await decoyUntouched(before);
      });
    });

    describe('finalize and fail', () => {
      beforeEach(() => reset());

      it('finalizes only the matching token and leaves the decoy and references', async () => {
        await seedReferences();
        await insertRegistry(TARGET, 'owner-a', {
          state: 'deleting',
          revision: 3,
          delete_token: 'worker-a',
        });
        await seedDecoy();
        const beforeRefs = await referenceSnapshot();
        const beforeDecoy = await row(DECOY);
        const done = await service().finalizeDeleted(TARGET, 'worker-a');
        expect(done).toBe(true);
        expect(await row(TARGET)).toMatchObject({
          state: 'deleted',
          revision: 4,
        });
        expect(await service().finalizeDeleted(TARGET, 'worker-a')).toBe(false);
        expect(await referenceSnapshot()).toBe(beforeRefs);
        await decoyUntouched(beforeDecoy);
      });

      it('fail keeps the row deleting, drops the token, and leaves the decoy', async () => {
        await insertRegistry(TARGET, 'owner-a', {
          state: 'deleting',
          revision: 3,
          delete_token: 'worker-b',
        });
        await seedDecoy();
        const beforeDecoy = await row(DECOY);
        await expect(
          service().failDelete(TARGET, 'worker-b', new Error('R2 unavailable')),
        ).resolves.toBe(true);
        expect(await row(TARGET)).toMatchObject({
          state: 'deleting',
          revision: 4,
          last_error: 'R2 unavailable',
        });
        expect((await row(TARGET))?.delete_token).toBeUndefined();
        await decoyUntouched(beforeDecoy);
      });
    });
  },
);
