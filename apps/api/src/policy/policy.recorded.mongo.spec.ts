import { createHash } from 'node:crypto';
import { Module } from '@nestjs/common';
import { Types, type Connection, type Schema } from 'mongoose';

import { AuthAdminGuard } from 'src/admin/jwt-auth-admin.guard';
import { RateLimitGuard } from 'src/auth/rate-limit.guard';
import { MediaModule } from 'src/media/media.module';
import { StoredMediaService } from 'src/media/stored-media.service';
import { optionalLocalMongoUri } from 'src/test-support/local-mongo-uri';
import {
  RECORDED_HQ_ADMIN,
  useRecordedApp,
  type RecordedRequest,
} from 'src/test-support/recorded-response';
import { changedRowsIn } from 'src/test-support/recorded-rows';

import { PolicyModule } from './policy.module';
import { PolicyCategorySourceSchema } from './schemas/policy-category-source.schema';
import { PolicyMediaAssetRegistrySchema } from './schemas/policy-media-asset-registry.schema';
import { PolicyMediaCleanupSchema } from './schemas/policy-media-cleanup.schema';
import { PolicySchema } from './schemas/policy.schema';
import { AdminGuardAccountsModule } from 'src/admin/user-admin/admin-guard-accounts.module';

/** Fixed UUID sequence for command attempt and legacy-delete tokens. */
jest.mock('node:crypto', () => {
  const actual =
    jest.requireActual<typeof import('node:crypto')>('node:crypto');
  let issued = 0;
  return {
    ...actual,
    randomUUID: () => {
      issued += 1;
      return `00000000-0000-4000-8000-${String(issued).padStart(12, '0')}`;
    },
  };
});

/**
 * Deterministic `_id` on upsert-inserts so MongoDB does not mint a server-side
 * wall-clock ObjectId when `findOneAndUpdate(..., { upsert: true })` inserts a
 * new row. Existing rows ignore `$setOnInsert._id`.
 */
for (const [modelName, schema] of [
  ['Policy', PolicySchema],
  ['PolicyCategorySource', PolicyCategorySourceSchema],
  ['PolicyMediaAssetRegistry', PolicyMediaAssetRegistrySchema],
  ['PolicyMediaCleanup', PolicyMediaCleanupSchema],
] as Array<[string, Schema]>) {
  schema.pre('findOneAndUpdate', function () {
    if (!this.getOptions().upsert) return;
    const update = this.getUpdate() as
      { $setOnInsert?: Record<string, unknown> } | undefined;
    if (update && typeof update === 'object' && !Array.isArray(update)) {
      const hex = createHash('sha256')
        .update(`${modelName}:${JSON.stringify(this.getFilter())}`)
        .digest('hex')
        .slice(0, 24);
      update.$setOnInsert = {
        _id: new Types.ObjectId(hex),
        ...update.$setOnInsert,
      };
    }
  });
}

@Module({
  providers: [
    {
      provide: StoredMediaService,
      useValue: {
        prepareCommandOwned: async () => {
          throw new Error('Unexpected media upload in recorded spec');
        },
        putCommandOwned: async () => {
          throw new Error('Unexpected media upload in recorded spec');
        },
        deleteCommandOwnedStrict: async () => undefined,
        deleteStored: async () => undefined,
      },
    },
  ],
  exports: [StoredMediaService],
})
class StoredMediaStandInModule {}

const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

const RECORDED_AT = new Date('2026-11-15T05:00:00.000Z');
const PAST_RETENTION = new Date('2026-10-01T00:00:00.000Z');
const PAST_PURGE_AFTER = new Date('2026-10-31T00:00:00.000Z');

const SHOPPING_ID = new Types.ObjectId('646200000000000000000001');
const FOOD_ID = new Types.ObjectId('646200000000000000000002');
const RETIRED_SEED_ID = new Types.ObjectId('646200000000000000000003');
const MISSING_CATEGORY_ID = '646200000000000000000099';

const RETIRED_POLICY_ID = new Types.ObjectId('646200000000000000000013');
const SHOPPING_SOURCE_ID = new Types.ObjectId('646200000000000000000021');
const FOOD_SOURCE_ID = new Types.ObjectId('646200000000000000000022');
const RETIRED_SOURCE_ID = new Types.ObjectId('646200000000000000000023');
const REFERENCING_OFFER_ID = new Types.ObjectId('646200000000000000000031');
const STATE_ID = new Types.ObjectId('646200000000000000000041');

const caller: Record<string, unknown> = { ...RECORDED_HQ_ADMIN };

const get = (path: string): RecordedRequest => ({ method: 'GET', path });
const put = (path: string, body: unknown): RecordedRequest => ({
  method: 'PUT',
  path,
  body,
});
const post = (path: string, body: unknown): RecordedRequest => ({
  method: 'POST',
  path,
  body,
});
const del = (path: string): RecordedRequest => ({ method: 'DELETE', path });

const TERMS_BLOCK = {
  primary_locale: 'en',
  translations: {
    en: 'Cashback is tracked within 48 hours.',
    th: 'Cashback tracked in TH.',
  },
  content_source: 'custom' as const,
};

const BANNER_BLOCK = {
  primary_locale: 'en',
  translations: {
    en: 'Earn up to 8% cashback on every order.',
  },
  content_source: 'custom' as const,
};

describeLocalMongo('policy routes and effects, recorded (#6462 Part 1)', () => {
  const connRef = (): Connection => connection();
  const { replay, connection } = useRecordedApp('policy', baseMongoUri!, {
    modules: [AdminGuardAccountsModule, PolicyModule],
    guards: [AuthAdminGuard, RateLimitGuard],
    user: caller,
    standIns: [[MediaModule, StoredMediaStandInModule]],
    env: {
      JWT_ADMIN_SECRET: 'recorded-secret',
    },
    effects: {
      categories: changedRowsIn(connRef, 'categories'),
      policies: changedRowsIn(connRef, 'policies'),
      policy_category_sources: changedRowsIn(
        connRef,
        'policy_category_sources',
      ),
      policy_lifecycle_commands: changedRowsIn(
        connRef,
        'policy_lifecycle_commands',
      ),
      policy_integrity_states: changedRowsIn(
        connRef,
        'policy_integrity_states',
      ),
      policy_media_cleanup: changedRowsIn(connRef, 'policy_media_cleanup'),
    },
  });

  let clockStep = 0;

  beforeAll(async () => {
    const objectId = Types.ObjectId as unknown as {
      PROCESS_UNIQUE: Uint8Array;
      index: number;
    };
    objectId.PROCESS_UNIQUE = new Uint8Array([1, 2, 3, 4, 5]);
    objectId.index = 0;

    // Ensure schemas with `autoIndex: false` have their guarded v2 indexes in place.
    await Promise.all(
      Object.values(connection().models).map((model) => model.createIndexes()),
    );

    await connection()
      .collection('categories')
      .insertMany([
        {
          _id: SHOPPING_ID,
          name: 'Shopping',
          name_normalized: 'shopping',
          icon_key: 'shopping',
          lifecycle_status: 'active',
          revision: 1,
          createdAt: RECORDED_AT,
          updatedAt: RECORDED_AT,
        },
        {
          _id: FOOD_ID,
          name: 'Food',
          name_normalized: 'food',
          icon_key: 'food',
          lifecycle_status: 'active',
          revision: 1,
          createdAt: RECORDED_AT,
          updatedAt: RECORDED_AT,
        },
        {
          _id: RETIRED_SEED_ID,
          name: 'Old Archive',
          name_normalized: 'old archive',
          icon_key: 'default',
          lifecycle_status: 'retired',
          revision: 2,
          retired_at: PAST_RETENTION,
          purge_after: PAST_PURGE_AFTER,
          createdAt: PAST_RETENTION,
          updatedAt: PAST_RETENTION,
        },
      ]);

    await connection()
      .collection('policies')
      .insertOne({
        _id: RETIRED_POLICY_ID,
        category_id: RETIRED_SEED_ID,
        terms: {
          primary_locale: 'en',
          translations: { en: 'Retired policy terms that stay hidden.' },
        },
        createdAt: PAST_RETENTION,
        updatedAt: PAST_RETENTION,
      });

    await connection()
      .collection('policy_category_sources')
      .insertMany([
        {
          _id: SHOPPING_SOURCE_ID,
          category_id: SHOPPING_ID,
          source: 'policy-admin',
          source_key: 'shopping',
          request_key: 'seed-shopping',
          active: true,
          tombstoned: false,
          revision: 1,
          createdAt: RECORDED_AT,
          updatedAt: RECORDED_AT,
        },
        {
          _id: FOOD_SOURCE_ID,
          category_id: FOOD_ID,
          source: 'policy-admin',
          source_key: 'food',
          request_key: 'seed-food',
          active: true,
          tombstoned: false,
          revision: 1,
          createdAt: RECORDED_AT,
          updatedAt: RECORDED_AT,
        },
        {
          _id: RETIRED_SOURCE_ID,
          category_id: RETIRED_SEED_ID,
          source: 'policy-admin',
          source_key: 'old archive',
          request_key: 'seed-retired',
          active: false,
          tombstoned: true,
          revision: 2,
          retired_at: PAST_RETENTION,
          createdAt: PAST_RETENTION,
          updatedAt: PAST_RETENTION,
        },
      ]);

    await connection()
      .collection('offers')
      .insertOne({
        _id: REFERENCING_OFFER_ID,
        offer_id: 9001,
        merchant_id: 5001,
        offer_name: 'Food Partner Offer',
        policy_category_id: FOOD_ID.toHexString(),
        categories_normalized: ['food'],
        source: 'manual',
        createdAt: RECORDED_AT,
        updatedAt: RECORDED_AT,
      });
  });

  beforeEach(() => {
    clockStep += 1;
    jest.setSystemTime(new Date(RECORDED_AT.getTime() + clockStep * 60_000));
    const objectId = Types.ObjectId as unknown as { index: number };
    objectId.index = clockStep * 100;
  });

  it.each<[string, RecordedRequest]>([
    ['01-get-category-invalid-id', get('/policy/category/not-an-id')],
    ['02-get-category-missing', get(`/policy/category/${MISSING_CATEGORY_ID}`)],
    [
      '03-get-category-no-policy',
      get(`/policy/category/${SHOPPING_ID.toHexString()}`),
    ],
    ['04-get-category-list-empty', get('/policy/category-list')],
    ['05-get-aggregate-capability', get('/policy/aggregate-capability')],
    [
      '06-put-legacy-missing-category',
      put('/policy', {
        category_id: MISSING_CATEGORY_ID,
        terms: TERMS_BLOCK,
      }),
    ],
    [
      '07-put-legacy-new-missing-terms',
      put('/policy', {
        category_id: SHOPPING_ID.toHexString(),
        banner: BANNER_BLOCK,
      }),
    ],
    [
      '08-put-legacy-terms-and-clear-conflict',
      put('/policy', {
        category_id: SHOPPING_ID.toHexString(),
        terms: TERMS_BLOCK,
        clear_terms: true,
      }),
    ],
    [
      '09-put-legacy-unsupported-locale',
      put('/policy', {
        category_id: SHOPPING_ID.toHexString(),
        terms: {
          primary_locale: 'en',
          translations: { fr: 'Condition non supportee' },
        },
      }),
    ],
    [
      '10-put-legacy-empty-translations',
      put('/policy', {
        category_id: SHOPPING_ID.toHexString(),
        terms: {
          primary_locale: 'en',
          translations: { en: '   ' },
        },
      }),
    ],
    [
      '11-put-legacy-invalid-dto',
      put('/policy', {
        category_id: 'not-a-mongo-id',
        extra_field: true,
      }),
    ],
    [
      '12-put-legacy-create',
      put('/policy', {
        category_id: SHOPPING_ID.toHexString(),
        banner: BANNER_BLOCK,
        terms: TERMS_BLOCK,
      }),
    ],
    [
      '13-put-legacy-update-clear-banner',
      put('/policy', {
        category_id: SHOPPING_ID.toHexString(),
        clear_banner: true,
        terms: {
          primary_locale: 'en',
          translations: {
            en: 'Updated legacy terms after clearing banner.',
          },
          content_source: 'template',
          template_id: 'tpl-standard-v1',
        },
      }),
    ],
    [
      '14-get-category-found',
      get(`/policy/category/${SHOPPING_ID.toHexString()}`),
    ],
    [
      '15-get-category-retired-hidden',
      get(`/policy/category/${RETIRED_SEED_ID.toHexString()}`),
    ],
    ['16-delete-legacy-invalid-id', del('/policy/category/not-an-id')],
    [
      '17-delete-legacy-existing',
      del(`/policy/category/${SHOPPING_ID.toHexString()}`),
    ],
    [
      '18-delete-legacy-idempotent',
      del(`/policy/category/${SHOPPING_ID.toHexString()}`),
    ],
    [
      '19-put-aggregate-before-ready',
      put('/policy/aggregate', {
        request_key: 'agg-before-ready-01',
        category_name: 'Travel',
        icon_key: 'travel',
        policy: JSON.stringify({
          category_id: '__new__',
          banner: BANNER_BLOCK,
          terms: TERMS_BLOCK,
        }),
      }),
    ],
  ])('%s', (name, req) => replay(name, req));

  it('activate category-integrity state row for enforced mode', async () => {
    await connection().collection('policy_integrity_states').insertOne({
      _id: STATE_ID,
      key: 'category-integrity',
      migration_version: 2,
      status: 'ready',
      write_epoch: 0,
      applied_at: RECORDED_AT,
      createdAt: RECORDED_AT,
      updatedAt: RECORDED_AT,
    });
  });

  it.each<[string, RecordedRequest]>([
    [
      '20-put-enforced-create-shopping',
      put('/policy', {
        category_id: SHOPPING_ID.toHexString(),
        banner: BANNER_BLOCK,
        terms: TERMS_BLOCK,
      }),
    ],
    [
      '21-put-enforced-create-food',
      put('/policy', {
        category_id: FOOD_ID.toHexString(),
        terms: {
          primary_locale: 'en',
          translations: { en: 'Food delivery cashback terms.' },
        },
      }),
    ],
    [
      '22-put-enforced-missing-category',
      put('/policy', {
        category_id: MISSING_CATEGORY_ID,
        terms: TERMS_BLOCK,
      }),
    ],
    [
      '23-put-enforced-retired-category',
      put('/policy', {
        category_id: RETIRED_SEED_ID.toHexString(),
        terms: TERMS_BLOCK,
      }),
    ],
    ['24-get-category-list-populated', get('/policy/category-list')],
    [
      '25-put-aggregate-create',
      put('/policy/aggregate', {
        request_key: 'agg-create-travel-01',
        category_name: 'Travel',
        icon_key: 'travel',
        policy: JSON.stringify({
          category_id: '__new__',
          banner: {
            primary_locale: 'en',
            translations: { en: 'Book flights and hotels with cashback.' },
          },
          terms: {
            primary_locale: 'en',
            translations: { en: 'Travel cashback is confirmed after stay.' },
          },
        }),
      }),
    ],
    [
      '26-put-aggregate-replay',
      put('/policy/aggregate', {
        request_key: 'agg-create-travel-01',
        category_name: 'Travel',
        icon_key: 'travel',
        policy: JSON.stringify({
          category_id: '__new__',
          banner: {
            primary_locale: 'en',
            translations: { en: 'Book flights and hotels with cashback.' },
          },
          terms: {
            primary_locale: 'en',
            translations: { en: 'Travel cashback is confirmed after stay.' },
          },
        }),
      }),
    ],
    [
      '27-put-aggregate-request-key-conflict',
      put('/policy/aggregate', {
        request_key: 'agg-create-travel-01',
        category_name: 'Travel Changed',
        icon_key: 'travel',
        policy: JSON.stringify({
          category_id: '__new__',
          banner: BANNER_BLOCK,
          terms: TERMS_BLOCK,
        }),
      }),
    ],
    [
      '28-put-aggregate-duplicate-name',
      put('/policy/aggregate', {
        request_key: 'agg-dup-shopping-01',
        category_name: 'Shopping',
        icon_key: 'shopping',
        policy: JSON.stringify({
          category_id: '__new__',
          banner: BANNER_BLOCK,
          terms: TERMS_BLOCK,
        }),
      }),
    ],
    [
      '29-put-aggregate-update-existing',
      put('/policy/aggregate', {
        request_key: 'agg-update-food-01',
        category_id: FOOD_ID.toHexString(),
        category_name: 'Food & Dining',
        icon_key: 'food',
        policy: JSON.stringify({
          category_id: FOOD_ID.toHexString(),
          banner: {
            primary_locale: 'en',
            translations: { en: 'Dining rewards banner.' },
          },
          terms: {
            primary_locale: 'en',
            translations: { en: 'Updated food and dining cashback terms.' },
          },
        }),
      }),
    ],
    [
      '30-put-aggregate-missing-category',
      put('/policy/aggregate', {
        request_key: 'agg-missing-cat-01',
        category_id: MISSING_CATEGORY_ID,
        category_name: 'Ghost Category',
        icon_key: 'default',
        policy: JSON.stringify({
          category_id: MISSING_CATEGORY_ID,
          terms: TERMS_BLOCK,
        }),
      }),
    ],
    [
      '31-put-aggregate-invalid-json',
      put('/policy/aggregate', {
        request_key: 'agg-bad-json-01',
        category_name: 'Finance',
        icon_key: 'finance',
        policy: '{not-valid-json',
      }),
    ],
    [
      '32-put-aggregate-new-missing-banner',
      put('/policy/aggregate', {
        request_key: 'agg-no-banner-01',
        category_name: 'Finance',
        icon_key: 'finance',
        policy: JSON.stringify({
          category_id: '__new__',
          terms: TERMS_BLOCK,
        }),
      }),
    ],
    [
      '33-put-aggregate-invalid-dto',
      put('/policy/aggregate', {
        request_key: 'short',
        category_name: '',
        icon_key: 'not-an-icon',
        policy: '{}',
      }),
    ],
    [
      '34-post-delete-content-invalid-id',
      post('/policy/category/not-an-id/delete-content', {
        request_key: 'del-content-bad-id-01',
        expected_revision: 1,
      }),
    ],
    [
      '35-post-delete-content-invalid-dto',
      post(`/policy/category/${SHOPPING_ID.toHexString()}/delete-content`, {
        request_key: 'bad',
        expected_revision: 0,
      }),
    ],
    [
      '36-post-delete-content-missing-category',
      post(`/policy/category/${MISSING_CATEGORY_ID}/delete-content`, {
        request_key: 'del-content-missing-01',
        expected_revision: 1,
      }),
    ],
    [
      '37-post-delete-content-revision-conflict',
      post(`/policy/category/${SHOPPING_ID.toHexString()}/delete-content`, {
        request_key: 'del-content-rev-conflict-01',
        expected_revision: 1,
      }),
    ],
    [
      '38-post-delete-content-ok',
      post(`/policy/category/${SHOPPING_ID.toHexString()}/delete-content`, {
        request_key: 'del-content-shopping-01',
        expected_revision: 2,
      }),
    ],
    [
      '39-post-delete-content-replay',
      post(`/policy/category/${SHOPPING_ID.toHexString()}/delete-content`, {
        request_key: 'del-content-shopping-01',
        expected_revision: 2,
      }),
    ],
    [
      '40-post-delete-content-key-conflict',
      post(`/policy/category/${SHOPPING_ID.toHexString()}/delete-content`, {
        request_key: 'del-content-shopping-01',
        expected_revision: 3,
      }),
    ],
    [
      '41-delete-enforced-existing',
      del(`/policy/category/${FOOD_ID.toHexString()}`),
    ],
    [
      '42-delete-enforced-idempotent',
      del(`/policy/category/${FOOD_ID.toHexString()}`),
    ],
    [
      '43-delete-enforced-missing-category',
      del(`/policy/category/${MISSING_CATEGORY_ID}`),
    ],
    [
      '44-post-retire-invalid-id',
      post('/policy/category/not-an-id/retire', {
        request_key: 'retire-bad-id-01',
        expected_revision: 1,
      }),
    ],
    [
      '45-post-retire-missing-category',
      post(`/policy/category/${MISSING_CATEGORY_ID}/retire`, {
        request_key: 'retire-missing-01',
        expected_revision: 1,
      }),
    ],
    [
      '46-post-retire-revision-conflict',
      post(`/policy/category/${SHOPPING_ID.toHexString()}/retire`, {
        request_key: 'retire-rev-conflict-01',
        expected_revision: 1,
      }),
    ],
    [
      '47-post-retire-referenced-by-offer',
      post(`/policy/category/${FOOD_ID.toHexString()}/retire`, {
        request_key: 'retire-food-referenced-01',
        expected_revision: 5,
      }),
    ],
    [
      '48-post-retire-ok',
      post(`/policy/category/${SHOPPING_ID.toHexString()}/retire`, {
        request_key: 'retire-shopping-01',
        expected_revision: 3,
      }),
    ],
    [
      '49-post-retire-replay',
      post(`/policy/category/${SHOPPING_ID.toHexString()}/retire`, {
        request_key: 'retire-shopping-01',
        expected_revision: 3,
      }),
    ],
    [
      '50-put-aggregate-recreate-retired-tombstone',
      put('/policy/aggregate', {
        request_key: 'agg-recreate-shopping-01',
        category_name: 'Shopping',
        icon_key: 'shopping',
        policy: JSON.stringify({
          category_id: '__new__',
          banner: BANNER_BLOCK,
          terms: TERMS_BLOCK,
        }),
      }),
    ],
    [
      '51-post-purge-invalid-id',
      post('/policy/category/not-an-id/purge', {
        request_key: 'purge-bad-id-01',
        expected_revision: 1,
      }),
    ],
    [
      '52-post-purge-missing-category',
      post(`/policy/category/${MISSING_CATEGORY_ID}/purge`, {
        request_key: 'purge-missing-01',
        expected_revision: 1,
      }),
    ],
    [
      '53-post-purge-active-category-conflict',
      post(`/policy/category/${FOOD_ID.toHexString()}/purge`, {
        request_key: 'purge-active-conflict-01',
        expected_revision: 5,
      }),
    ],
    [
      '54-post-purge-retention-active',
      post(`/policy/category/${SHOPPING_ID.toHexString()}/purge`, {
        request_key: 'purge-retention-active-01',
        expected_revision: 4,
      }),
    ],
    [
      '55-post-purge-ok',
      post(`/policy/category/${RETIRED_SEED_ID.toHexString()}/purge`, {
        request_key: 'purge-retired-seed-01',
        expected_revision: 2,
      }),
    ],
    [
      '56-post-purge-replay',
      post(`/policy/category/${RETIRED_SEED_ID.toHexString()}/purge`, {
        request_key: 'purge-retired-seed-01',
        expected_revision: 2,
      }),
    ],
  ])('%s', (name, req) => replay(name, req));
});
