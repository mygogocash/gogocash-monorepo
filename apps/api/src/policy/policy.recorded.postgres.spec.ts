import path from 'node:path';

import { Types } from 'mongoose';
import type { Pool } from 'pg';

import { type RecordedRequest } from 'src/test-support/recorded-response';

import {
  POLICY_RECORDED_AT,
  assertAllPolicyStepsReplayed,
  bootPgPolicyApp,
  describePgPolicyRecorded,
  insertPgCategory,
  insertPgPolicy,
  insertPgPolicyCategorySource,
  insertPgPolicyIntegrityState,
  insertPgPolicyOffer,
  pgPolicyRecordedHttp,
} from './testing/postgres-policy-recording-kit';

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

const RECORDINGS_DIR = path.join(__dirname, '../test-support/recorded/policy');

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

const get = (urlPath: string): RecordedRequest => ({
  method: 'GET',
  path: urlPath,
});
const put = (urlPath: string, body: unknown): RecordedRequest => ({
  method: 'PUT',
  path: urlPath,
  body,
});
const post = (urlPath: string, body: unknown): RecordedRequest => ({
  method: 'POST',
  path: urlPath,
  body,
});
const del = (urlPath: string): RecordedRequest => ({
  method: 'DELETE',
  path: urlPath,
});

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

function stripMongoIdsAndVersion(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stripMongoIdsAndVersion);
  if (value === null || typeof value !== 'object') return value;
  const obj = value as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj)) {
    if (k === '__v') continue;
    if (
      k === '_id' &&
      typeof v === 'string' &&
      /^[0-9a-f]{24}$/.test(v) &&
      !v.startsWith('6462000000000000000000')
    ) {
      out[k] = '<generated-id>';
      continue;
    }
    out[k] = stripMongoIdsAndVersion(v);
  }
  return out;
}

describePgPolicyRecorded(
  'policy routes and effects, PG19 recorded parity (#6462 Part 1)',
  () => {
    jest.setTimeout(120_000);
    const schema = 'public';
    let pool: Pool;
    let closeApp: () => Promise<void>;
    let replay: ReturnType<typeof pgPolicyRecordedHttp>;
    let clockStep = 0;

    beforeAll(async () => {
      const booted = await bootPgPolicyApp();
      pool = booted.pool;
      closeApp = booted.close;

      jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate'] });
      jest.setSystemTime(POLICY_RECORDED_AT);

      const objectId = Types.ObjectId as unknown as {
        PROCESS_UNIQUE: Uint8Array;
        index: number;
      };
      objectId.PROCESS_UNIQUE = new Uint8Array([1, 2, 3, 4, 5]);
      objectId.index = 0;

      await insertPgCategory(pool, schema, {
        _id: SHOPPING_ID,
        name: 'Shopping',
        name_normalized: 'shopping',
        icon_key: 'shopping',
        lifecycle_status: 'active',
        revision: 1,
        createdAt: POLICY_RECORDED_AT,
        updatedAt: POLICY_RECORDED_AT,
      });
      await insertPgCategory(pool, schema, {
        _id: FOOD_ID,
        name: 'Food',
        name_normalized: 'food',
        icon_key: 'food',
        lifecycle_status: 'active',
        revision: 1,
        createdAt: POLICY_RECORDED_AT,
        updatedAt: POLICY_RECORDED_AT,
      });
      await insertPgCategory(pool, schema, {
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
      });

      await insertPgPolicy(pool, schema, {
        _id: RETIRED_POLICY_ID,
        category_id: RETIRED_SEED_ID,
        terms: {
          primary_locale: 'en',
          translations: { en: 'Retired policy terms that stay hidden.' },
        },
        createdAt: PAST_RETENTION,
        updatedAt: PAST_RETENTION,
      });

      await insertPgPolicyCategorySource(pool, schema, {
        _id: SHOPPING_SOURCE_ID,
        category_id: SHOPPING_ID,
        source: 'policy-admin',
        source_key: 'shopping',
        request_key: 'seed-shopping',
        active: true,
        tombstoned: false,
        revision: 1,
        createdAt: POLICY_RECORDED_AT,
        updatedAt: POLICY_RECORDED_AT,
      });
      await insertPgPolicyCategorySource(pool, schema, {
        _id: FOOD_SOURCE_ID,
        category_id: FOOD_ID,
        source: 'policy-admin',
        source_key: 'food',
        request_key: 'seed-food',
        active: true,
        tombstoned: false,
        revision: 1,
        createdAt: POLICY_RECORDED_AT,
        updatedAt: POLICY_RECORDED_AT,
      });
      await insertPgPolicyCategorySource(pool, schema, {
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
      });

      await insertPgPolicyOffer(pool, schema, {
        _id: REFERENCING_OFFER_ID,
        offer_id: 9001,
        merchant_id: 5001,
        offer_name: 'Food Partner Offer',
        policy_category_id: FOOD_ID.toHexString(),
        categories_normalized: ['food'],
        source: 'manual',
        createdAt: POLICY_RECORDED_AT,
        updatedAt: POLICY_RECORDED_AT,
      });

      replay = pgPolicyRecordedHttp(
        () => booted.app.getHttpServer(),
        RECORDINGS_DIR,
        {
          normalizeBody: (body) => stripMongoIdsAndVersion(body),
        },
      );
    });

    afterAll(async () => {
      jest.useRealTimers();
      try {
        if (replay) {
          assertAllPolicyStepsReplayed(replay.unreplayed, 'policy');
        }
      } finally {
        if (closeApp) await closeApp();
      }
    });

    beforeEach(() => {
      clockStep += 1;
      jest.setSystemTime(
        new Date(POLICY_RECORDED_AT.getTime() + clockStep * 60_000),
      );
      const objectId = Types.ObjectId as unknown as { index: number };
      objectId.index = clockStep * 100;
    });

    it.each<[string, RecordedRequest]>([
      ['01-get-category-invalid-id', get('/policy/category/not-an-id')],
      [
        '02-get-category-missing',
        get(`/policy/category/${MISSING_CATEGORY_ID}`),
      ],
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
      await insertPgPolicyIntegrityState(pool, schema, {
        _id: STATE_ID,
        key: 'category-integrity',
        migration_version: 2,
        status: 'ready',
        write_epoch: 0,
        applied_at: POLICY_RECORDED_AT,
        createdAt: POLICY_RECORDED_AT,
        updatedAt: POLICY_RECORDED_AT,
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
              translations: {
                en: 'Travel cashback is confirmed after stay.',
              },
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
              translations: {
                en: 'Travel cashback is confirmed after stay.',
              },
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
              translations: {
                en: 'Updated food and dining cashback terms.',
              },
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
  },
);
