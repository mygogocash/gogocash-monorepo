import { createHash } from 'node:crypto';
import path from 'node:path';

import { HttpException } from '@nestjs/common';
import { Types } from 'mongoose';
import type { Pool } from 'pg';

import { PostgresTransactionAdapter } from 'src/data-access/postgres/transaction.postgres.adapter';

import { PostgresCategoryIntegrityAdapter } from './category-integrity.postgres.adapter';
import { CategoryIntegrityService } from './category-integrity.service';
import { PostgresPolicyIntegrityFenceAdapter } from './policy-integrity-fence.postgres.adapter';
import {
  CATEGORY_INTEGRITY_MIGRATION_VERSION,
  PolicyIntegrityFenceService,
} from './policy-integrity-fence.service';
import { PostgresPolicyMediaAssetRegistryAdapter } from './policy-media-asset-registry.postgres.adapter';
import { PolicyMediaAssetRegistryService } from './policy-media-asset-registry.service';
import { PostgresPolicyMediaCleanupAdapter } from './policy-media-cleanup.postgres.adapter';
import { PolicyMediaCleanupService } from './policy-media-cleanup.service';
import {
  assertAllPolicyStepsReplayed,
  bootPgPolicySchema,
  describePgPolicyRecorded,
  insertPgCategory,
  insertPgPolicy,
  insertPgPolicyCategorySource,
  insertPgPolicyIntegrityState,
  pgPolicyRecordedServiceCalls,
  type PolicyRow,
} from './testing/postgres-policy-recording-kit';

const RECORDINGS_DIR = path.join(
  __dirname,
  '../test-support/recorded/category-integrity/lifecycle',
);

const RECORDED_AT = new Date('2026-11-21T05:00:00.000Z');
const DAY_MS = 24 * 60 * 60 * 1_000;
const RETIRED_AT = new Date(RECORDED_AT.getTime() - 31 * DAY_MS);

function fixed(serial: number): Types.ObjectId {
  return new Types.ObjectId(
    `6462100000000000000${String(serial).padStart(5, '0')}`,
  );
}

const STATE_ID = fixed(1);
const TRAVEL_ID = fixed(11);
const FOOD_ID = fixed(12);
const RETIRED_ID = fixed(13);
const YOUNG_RETIRED_ID = fixed(14);
const UNSCHEDULED_ID = fixed(15);
const TEXT_REVISION_ID = fixed(16);
const NO_REVISION_ID = fixed(17);
const LEGACY_NAME_ID = fixed(18);
const NAMELESS_ID = fixed(19);
const SHARED_ASSET_ID = fixed(20);
const EDGE_ID = fixed(21);
const ELECTRONICS_ID = fixed(22);
const LEGACY_BANNER_ID = fixed(23);
const MISSING_ID = fixed(99);

function payloadHashOf(
  operation: 'delete-content' | 'retire' | 'purge',
  categoryId: Types.ObjectId,
  expectedRevision: number,
): string {
  return createHash('sha256')
    .update(
      JSON.stringify({
        operation,
        category_id: String(categoryId),
        expected_revision: expectedRevision,
      }),
    )
    .digest('hex');
}

function ownedAsset(slot: 'icon' | 'banner', name: string): PolicyRow {
  const sha = (slot === 'icon' ? 'c' : 'd').repeat(64);
  return {
    provider: 'r2',
    ownership: 'command-owned',
    owner_key: `category-aggregate:recorded:${slot}`,
    owner_attempt_token: 'recorded-attempt',
    url: `https://media.example/categories/${name}`,
    bucket: 'media',
    object_key: `categories/recorded/${slot}/${sha}.png`,
    sha256: sha,
    original_name: name,
    content_type: 'image/png',
  };
}

function category(id: Types.ObjectId, fields: PolicyRow): PolicyRow {
  return {
    _id: id,
    lifecycle_status: 'active',
    revision: 1,
    createdAt: RECORDED_AT,
    updatedAt: RECORDED_AT,
    ...fields,
  };
}

function source(
  serial: number,
  categoryId: Types.ObjectId,
  sourceName: 'policy-admin' | 'involve' | 'legacy',
  sourceKey: string,
  fields: PolicyRow = {},
): PolicyRow {
  return {
    _id: fixed(serial),
    category_id: categoryId,
    source: sourceName,
    source_key: sourceKey,
    request_key: `seeded-source-${serial}`,
    active: true,
    tombstoned: false,
    revision: 1,
    createdAt: RECORDED_AT,
    updatedAt: RECORDED_AT,
    ...fields,
  };
}

function policy(serial: number, categoryId: Types.ObjectId): PolicyRow {
  return {
    _id: fixed(serial),
    category_id: categoryId,
    terms: {
      primary_locale: 'th',
      translations: { th: `recorded policy ${serial}` },
    },
    createdAt: RECORDED_AT,
    updatedAt: RECORDED_AT,
  };
}

function offer(serial: number, fields: PolicyRow): PolicyRow {
  return {
    _id: fixed(serial),
    source: 'recorded',
    offer_id: serial,
    merchant_id: serial,
    offer_name: `Recorded offer ${serial}`,
    createdAt: RECORDED_AT,
    updatedAt: RECORDED_AT,
    ...fields,
  };
}

function lifecycleCommand(serial: number, fields: PolicyRow): PolicyRow {
  return {
    _id: fixed(serial),
    attempt_token: `seeded-attempt-${serial}`,
    attempts: 1,
    createdAt: RECORDED_AT,
    updatedAt: RECORDED_AT,
    ...fields,
  };
}

const TRAVEL = category(TRAVEL_ID, {
  name: 'Travel Deals',
  name_normalized: 'travel deals',
  revision: 3,
  icon_key: 'travel',
  image: 'https://media.example/categories/travel-icon.png',
  image_asset: ownedAsset('icon', 'travel-icon.png'),
  banner: 'https://media.example/categories/travel-banner.png',
  banner_asset: ownedAsset('banner', 'travel-banner.png'),
});
const FOOD = category(FOOD_ID, {
  name: 'Food',
  name_normalized: 'food',
  revision: 2,
});
const RETIRED = category(RETIRED_ID, {
  name: 'Retired',
  name_normalized: 'retired',
  lifecycle_status: 'retired',
  revision: 4,
  retired_at: RETIRED_AT,
  purge_after: new Date(RECORDED_AT.getTime() - DAY_MS),
  image_asset: ownedAsset('icon', 'retired-icon.png'),
  banner_asset: ownedAsset('banner', 'retired-banner.png'),
});
const YOUNG_RETIRED = category(YOUNG_RETIRED_ID, {
  name: 'Young Retired',
  name_normalized: 'young retired',
  lifecycle_status: 'retired',
  revision: 4,
  retired_at: RECORDED_AT,
  purge_after: new Date(RECORDED_AT.getTime() + DAY_MS),
});
const UNSCHEDULED = category(UNSCHEDULED_ID, {
  name: 'Unscheduled',
  name_normalized: 'unscheduled',
  lifecycle_status: 'retired',
  revision: 2,
  retired_at: RETIRED_AT,
});
const TEXT_REVISION = category(TEXT_REVISION_ID, {
  name: 'Text Revision',
  name_normalized: 'text revision',
  revision: '3',
});
const NO_REVISION = Object.fromEntries(
  Object.entries(
    category(NO_REVISION_ID, {
      name: 'No Revision',
      name_normalized: 'no revision',
    }),
  ).filter(([key]) => key !== 'revision'),
);
const LEGACY_NAME = category(LEGACY_NAME_ID, { name: 'Vintage', revision: 2 });
const NAMELESS = category(NAMELESS_ID, { revision: 2 });
const SHARED_ASSET = category(SHARED_ASSET_ID, {
  name: 'Shared Asset',
  name_normalized: 'shared asset',
  lifecycle_status: 'retired',
  revision: 3,
  retired_at: RETIRED_AT,
  purge_after: new Date(RECORDED_AT.getTime() - DAY_MS),
  image_asset: ownedAsset('icon', 'shared.png'),
  banner_asset: ownedAsset('icon', 'shared.png'),
});
const EDGE = category(EDGE_ID, {
  name: 'Edge',
  name_normalized: 'edge',
  lifecycle_status: 'retired',
  revision: 5,
  retired_at: RETIRED_AT,
  purge_after: RECORDED_AT,
});
const ELECTRONICS = category(ELECTRONICS_ID, {
  name: 'Electronics',
  name_normalized: 'electronics',
  revision: 6,
});
const LEGACY_BANNER = category(LEGACY_BANNER_ID, {
  name: 'Legacy Banner',
  name_normalized: 'legacy banner',
  revision: 2,
  banner: 'https://media.example/categories/legacy-banner.png',
  banner_asset: {
    provider: 'legacy-unverified',
    ownership: 'legacy-unverified',
    url: 'https://media.example/categories/legacy-banner.png',
  },
});

function lifecycleRows(): {
  categories: PolicyRow[];
  sources: PolicyRow[];
  policies: PolicyRow[];
  offers: PolicyRow[];
  commands: PolicyRow[];
} {
  return {
    categories: [
      TRAVEL,
      FOOD,
      RETIRED,
      YOUNG_RETIRED,
      UNSCHEDULED,
      TEXT_REVISION,
      NO_REVISION,
      LEGACY_NAME,
      NAMELESS,
      SHARED_ASSET,
      EDGE,
      ELECTRONICS,
      LEGACY_BANNER,
    ],
    sources: [
      source(31, TRAVEL_ID, 'legacy', 'travel deals'),
      source(32, TRAVEL_ID, 'involve', 'trips', { revision: 2 }),
      source(33, FOOD_ID, 'legacy', 'food'),
      source(34, RETIRED_ID, 'legacy', 'retired', {
        active: false,
        tombstoned: true,
        retired_at: RETIRED_AT,
        revision: 2,
      }),
      source(35, RETIRED_ID, 'policy-admin', 'old retired'),
      source(36, LEGACY_NAME_ID, 'legacy', 'vintage'),
      source(37, SHARED_ASSET_ID, 'legacy', 'shared asset', {
        active: false,
        tombstoned: true,
        retired_at: RETIRED_AT,
        revision: 2,
      }),
    ],
    policies: [policy(41, TRAVEL_ID), policy(42, RETIRED_ID)],
    offers: [],
    commands: [],
  };
}

function rowsWith(
  overrides: Partial<ReturnType<typeof lifecycleRows>>,
): ReturnType<typeof lifecycleRows> {
  return { ...lifecycleRows(), ...overrides };
}

type LifecycleDto = { request_key: unknown; expected_revision: unknown };

async function settled(run: () => Promise<unknown>): Promise<unknown> {
  try {
    const value = await run();
    return { ok: true, value };
  } catch (error) {
    if (error instanceof HttpException) {
      return {
        ok: false,
        name: error.constructor.name,
        status: error.getStatus(),
        response: error.getResponse(),
      };
    }
    return {
      ok: false,
      name: error instanceof Error ? error.name : 'unknown',
      message: error instanceof Error ? error.message : String(error),
    };
  }
}

const STORE_REFUSAL_STEPS = new Set([
  '22-delete-content-category-update-refused',
  '23-delete-content-command-insert-refused',
  '24-delete-content-cleanup-journal-refused',
  '25-delete-content-command-commit-refused',
  '44-retire-category-update-refused',
  '45-retire-alias-update-refused',
  '46-retire-command-commit-refused',
  '60-purge-cleanup-journal-refused',
  '61-purge-alias-update-refused',
  '62-purge-command-commit-refused',
]);

function normalizeLifecycleOutput(value: unknown, name: string): unknown {
  if (
    value &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    'ok' in value &&
    STORE_REFUSAL_STEPS.has(name)
  ) {
    const top = value as { ok?: unknown };
    if (top.ok === false) {
      return { ok: false, storeError: true };
    }
  }
  if (Array.isArray(value)) {
    return value.map((item) => normalizeLifecycleOutput(item, name));
  }
  if (value === null || typeof value !== 'object') return value;
  const obj = value as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj)) {
    if (k === '__v') continue;
    if (
      k === 'request_key' &&
      name === '69-legacy-delete-clears-the-banner-with-a-fresh-request-key' &&
      typeof v === 'string'
    ) {
      out[k] = '<random uuid>';
      continue;
    }
    out[k] = normalizeLifecycleOutput(v, name);
  }
  return out;
}

describePgPolicyRecorded(
  'category integrity lifecycle, PG19 recorded parity (#6462 Part 10)',
  () => {
    jest.setTimeout(120_000);
    const schema = 'public';
    let pool: Pool;
    let closeDb: () => Promise<void>;
    let tx: PostgresTransactionAdapter;
    let warmFence: PolicyIntegrityFenceService;

    const replay = pgPolicyRecordedServiceCalls(RECORDINGS_DIR, {
      normalizeOutput: (output, name) => normalizeLifecycleOutput(output, name),
    });

    function makeFence(): PolicyIntegrityFenceService {
      const adapter = new PostgresPolicyIntegrityFenceAdapter(pool);
      return new PolicyIntegrityFenceService(adapter, adapter as never, tx);
    }

    function makeService(
      fence: PolicyIntegrityFenceService = warmFence,
    ): CategoryIntegrityService {
      const registryAdapter = new PostgresPolicyMediaAssetRegistryAdapter(pool);
      const registry = new PolicyMediaAssetRegistryService(
        registryAdapter,
        registryAdapter as never,
      );
      const cleanupAdapter = new PostgresPolicyMediaCleanupAdapter(pool);
      const cleanup = new PolicyMediaCleanupService(
        {} as never,
        registry,
        fence,
        cleanupAdapter,
        cleanupAdapter as never,
      );
      const integrityStore = new PostgresCategoryIntegrityAdapter(pool);
      return new CategoryIntegrityService(
        cleanup,
        registry,
        fence,
        integrityStore,
        integrityStore as never,
        tx,
      );
    }

    async function setTriggerRefusal(
      table:
        | 'categories'
        | 'policy_lifecycle_commands'
        | 'policy_media_cleanup'
        | 'policy_category_sources',
      conditionSql: string,
    ): Promise<void> {
      const fnName = `${table}_lc_refuse_fn`;
      const trigName = `${table}_lc_refuse_trg`;
      await pool.query(
        `DROP TRIGGER IF EXISTS "${trigName}" ON "${schema}"."${table}"`,
      );
      await pool.query(`
        CREATE OR REPLACE FUNCTION "${schema}"."${fnName}"()
        RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN
          IF ${conditionSql} THEN
            RAISE EXCEPTION 'validator refused';
          END IF;
          RETURN NEW;
        END;
        $$;
      `);
      await pool.query(`
        CREATE TRIGGER "${trigName}"
        BEFORE INSERT OR UPDATE ON "${schema}"."${table}"
        FOR EACH ROW EXECUTE FUNCTION "${schema}"."${fnName}"();
      `);
    }

    async function clearTriggers(): Promise<void> {
      for (const table of [
        'categories',
        'policy_lifecycle_commands',
        'policy_media_cleanup',
        'policy_category_sources',
      ]) {
        await pool.query(
          `DROP TRIGGER IF EXISTS "${table}_lc_refuse_trg" ON "${schema}"."${table}"`,
        );
      }
    }

    async function insertCommand(row: PolicyRow): Promise<void> {
      await pool.query(
        `
        INSERT INTO "${schema}".policy_lifecycle_commands (
          id, request_key, payload_hash, category_id, operation, status,
          attempt_token, attempts, response, created_at, updated_at
        ) VALUES (
          $1, $2, $3, $4, $5, $6,
          $7, $8, $9::jsonb, $10::timestamptz, $11::timestamptz
        )
        `,
        [
          (row._id as Types.ObjectId).toHexString(),
          row.request_key,
          row.payload_hash,
          (row.category_id as Types.ObjectId).toHexString(),
          row.operation ?? null,
          row.status,
          row.attempt_token,
          row.attempts ?? 1,
          row.response ? JSON.stringify(row.response) : null,
          RECORDED_AT.toISOString(),
          RECORDED_AT.toISOString(),
        ],
      );
    }

    async function resetLatch(present: boolean): Promise<void> {
      await pool.query(`DELETE FROM "${schema}".policy_integrity_states`);
      if (!present) return;
      await insertPgPolicyIntegrityState(pool, schema, {
        _id: STATE_ID,
        key: 'category-integrity',
        status: 'ready',
        migration_version: CATEGORY_INTEGRITY_MIGRATION_VERSION,
        write_epoch: 0,
        createdAt: RECORDED_AT,
        updatedAt: RECORDED_AT,
      });
    }

    async function seed(
      rows: {
        latch?: boolean;
        categories?: PolicyRow[];
        sources?: PolicyRow[];
        policies?: PolicyRow[];
        offers?: PolicyRow[];
        commands?: PolicyRow[];
      } = {},
    ): Promise<void> {
      await clearTriggers();
      for (const table of [
        'policy_media_cleanup',
        'policy_media_asset_registry',
        'policy_lifecycle_commands',
        'policy_media_write_commands',
        'policy_category_sources',
        'policies',
        'offers',
        'categories',
      ]) {
        await pool.query(`DELETE FROM "${schema}"."${table}"`);
      }
      await resetLatch(rows.latch ?? true);
      for (const row of rows.categories ?? []) {
        await insertPgCategory(pool, schema, row);
      }
      for (const row of rows.sources ?? []) {
        await insertPgPolicyCategorySource(pool, schema, row);
      }
      for (const row of rows.policies ?? []) {
        await insertPgPolicy(pool, schema, row);
      }
      for (const row of rows.offers ?? []) {
        const norm = Array.isArray(row.categories_normalized)
          ? row.categories_normalized[0]
          : row.categories_normalized;
        await pool.query(
          `
          INSERT INTO "${schema}".offers (
            id, offer_id, merchant_id, provider_offer_id, provider_merchant_id,
            offer_name, policy_category_id, categories_normalized, source,
            created_at, updated_at
          ) VALUES (
            $1, $2, $3, $4, $5, $6, $7, $8, $9, $10::timestamptz, $11::timestamptz
          )
          `,
          [
            (row._id as Types.ObjectId).toHexString(),
            row.offer_id,
            row.merchant_id,
            String(row.offer_id),
            String(row.merchant_id),
            row.offer_name ?? null,
            row.policy_category_id ?? null,
            norm ?? null,
            row.source ?? 'recorded',
            RECORDED_AT.toISOString(),
            RECORDED_AT.toISOString(),
          ],
        );
      }
      for (const row of rows.commands ?? []) {
        await insertCommand(row);
      }
    }

    beforeAll(async () => {
      jest.useFakeTimers({
        now: RECORDED_AT,
        doNotFake: [
          'hrtime',
          'nextTick',
          'performance',
          'queueMicrotask',
          'setImmediate',
          'clearImmediate',
          'setInterval',
          'clearInterval',
          'setTimeout',
          'clearTimeout',
        ],
      });
      const booted = await bootPgPolicySchema();
      pool = booted.pool;
      closeDb = booted.close;
      tx = new PostgresTransactionAdapter(pool);
      await resetLatch(true);
      warmFence = makeFence();
      await warmFence.assertReady();
    });

    afterEach(() => {
      jest.restoreAllMocks();
    });

    afterAll(async () => {
      jest.useRealTimers();
      try {
        assertAllPolicyStepsReplayed(
          replay.unreplayed,
          'category-integrity/lifecycle',
        );
      } finally {
        if (closeDb) await closeDb();
      }
    });

    function duplicateOnCommandInsert(winner: PolicyRow): void {
      const orig =
        PostgresCategoryIntegrityAdapter.prototype.insertLifecycleCommand;
      let seeded = false;
      jest
        .spyOn(
          PostgresCategoryIntegrityAdapter.prototype,
          'insertLifecycleCommand',
        )
        .mockImplementation(async function (
          this: PostgresCategoryIntegrityAdapter,
          ...args
        ) {
          if (!seeded) {
            seeded = true;
            await insertCommand(winner);
          }
          return orig.apply(this, args);
        });
    }

    function conflictOn(
      method:
        'clearCategoryContent' | 'retireCategory' | 'purgeRetiredCategory',
      categoryId: Types.ObjectId,
    ): void {
      const orig = PostgresCategoryIntegrityAdapter.prototype[method] as (
        ...args: unknown[]
      ) => Promise<unknown>;
      let failedOnce = false;
      jest
        .spyOn(PostgresCategoryIntegrityAdapter.prototype, method as never)
        .mockImplementation(async function (
          this: PostgresCategoryIntegrityAdapter,
          ...args: unknown[]
        ) {
          if (!failedOnce) {
            failedOnce = true;
            await pool.query(
              `UPDATE "${schema}".categories SET icon_key = 'changed-by-another-writer', icon_key_kind = 'raw' WHERE id = $1`,
              [categoryId.toHexString()],
            );
            throw Object.assign(
              new Error('could not serialize access due to concurrent update'),
              { code: '40001' },
            );
          }
          return orig.apply(this, args);
        } as never);
    }

    const deleteContentCall = {
      service: 'CategoryIntegrityService',
      method: 'deleteContent',
    };
    const retireCall = {
      service: 'CategoryIntegrityService',
      method: 'retire',
    };
    const purgeCall = { service: 'CategoryIntegrityService', method: 'purge' };
    const legacyDeleteCall = {
      service: 'CategoryIntegrityService',
      method: 'deleteContentLegacy',
    };

    const deleteContent = (
      id: Types.ObjectId | string,
      dto: LifecycleDto,
      fence?: PolicyIntegrityFenceService,
    ) =>
      settled(() => makeService(fence).deleteContent(String(id), dto as never));
    const retire = (
      id: Types.ObjectId | string,
      dto: LifecycleDto,
      fence?: PolicyIntegrityFenceService,
    ) => settled(() => makeService(fence).retire(String(id), dto as never));
    const purge = (
      id: Types.ObjectId | string,
      dto: LifecycleDto,
      fence?: PolicyIntegrityFenceService,
    ) => settled(() => makeService(fence).purge(String(id), dto as never));
    const legacyDelete = (
      id: Types.ObjectId | string,
      fence?: PolicyIntegrityFenceService,
    ) => settled(() => makeService(fence).deleteContentLegacy(String(id)));

    it.each([
      [
        '01-delete-content-invalid-category-id',
        'not-an-id',
        { request_key: 'dc-invalid-id', expected_revision: 3 },
      ],
      [
        '02-delete-content-request-key-not-text',
        TRAVEL_ID,
        { request_key: { $ne: null }, expected_revision: 3 },
      ],
      [
        '03-delete-content-request-key-blank',
        TRAVEL_ID,
        { request_key: '   ', expected_revision: 3 },
      ],
      [
        '04-delete-content-request-key-too-long',
        TRAVEL_ID,
        { request_key: 'k'.repeat(161), expected_revision: 3 },
      ],
      [
        '05-delete-content-revision-not-a-number',
        TRAVEL_ID,
        { request_key: 'dc-revision-nan', expected_revision: 'three' },
      ],
      [
        '06-delete-content-revision-zero',
        TRAVEL_ID,
        { request_key: 'dc-revision-zero', expected_revision: 0 },
      ],
      [
        '07-delete-content-revision-fraction',
        TRAVEL_ID,
        { request_key: 'dc-revision-fraction', expected_revision: 2.5 },
      ],
      [
        '08-delete-content-revision-as-text',
        TRAVEL_ID,
        { request_key: 'dc-revision-text', expected_revision: '3' },
      ],
    ] as const)('records the refused input %s', async (name, id, dto) => {
      await replay(
        name,
        {
          ...deleteContentCall,
          args: [id instanceof Types.ObjectId ? id.toHexString() : id, dto],
        },
        () => deleteContent(id, dto),
        () => seed(lifecycleRows()),
      );
    });

    it('records a delete-content before the integrity migration is ready', async () => {
      const dto = { request_key: 'dc-not-ready', expected_revision: 3 };
      await replay(
        '09-delete-content-not-ready',
        {
          ...deleteContentCall,
          args: [TRAVEL_ID.toHexString(), dto],
          fence: 'cold, with no migration marker',
        },
        () => deleteContent(TRAVEL_ID, dto, makeFence()),
        () => seed({ ...lifecycleRows(), latch: false }),
      );
    });

    it('records a committed command replayed before any transaction', async () => {
      const dto = { request_key: 'dc-replayed', expected_revision: 3 };
      await replay(
        '10-delete-content-replays-a-committed-command',
        { ...deleteContentCall, args: [TRAVEL_ID.toHexString(), dto] },
        () => deleteContent(TRAVEL_ID, dto),
        () =>
          seed(
            rowsWith({
              commands: [
                lifecycleCommand(51, {
                  request_key: 'dc-replayed',
                  payload_hash: payloadHashOf('delete-content', TRAVEL_ID, 3),
                  category_id: TRAVEL_ID,
                  operation: 'delete-content',
                  status: 'committed',
                  response: {
                    request_key: 'dc-replayed',
                    operation: 'delete-content',
                    category: { _id: TRAVEL_ID.toHexString(), revision: 4 },
                    policy_deleted: true,
                    cleanup_scheduled: 1,
                  },
                }),
              ],
            }),
          ),
      );
    });

    it('records a key used for another category before any transaction', async () => {
      const dto = { request_key: 'dc-taken', expected_revision: 3 };
      await replay(
        '11-delete-content-key-used-for-another-category',
        { ...deleteContentCall, args: [TRAVEL_ID.toHexString(), dto] },
        () => deleteContent(TRAVEL_ID, dto),
        () =>
          seed(
            rowsWith({
              commands: [
                lifecycleCommand(52, {
                  request_key: 'dc-taken',
                  payload_hash: payloadHashOf('delete-content', FOOD_ID, 2),
                  category_id: FOOD_ID,
                  operation: 'delete-content',
                  status: 'committed',
                  response: { request_key: 'dc-taken' },
                }),
              ],
            }),
          ),
      );
    });

    it('records a key whose hash matches under another operation', async () => {
      const dto = { request_key: 'dc-other-operation', expected_revision: 3 };
      await replay(
        '12-delete-content-same-hash-under-another-operation',
        { ...deleteContentCall, args: [TRAVEL_ID.toHexString(), dto] },
        () => deleteContent(TRAVEL_ID, dto),
        () =>
          seed(
            rowsWith({
              commands: [
                lifecycleCommand(53, {
                  request_key: 'dc-other-operation',
                  payload_hash: payloadHashOf('delete-content', TRAVEL_ID, 3),
                  category_id: TRAVEL_ID,
                  operation: 'retire',
                  status: 'committed',
                  response: { request_key: 'dc-other-operation' },
                }),
              ],
            }),
          ),
      );
    });

    it.each([
      ['13-delete-content-command-still-processing', { status: 'processing' }],
      [
        '14-delete-content-committed-command-without-response',
        { status: 'committed' },
      ],
    ] as const)('records %s', async (name, fields) => {
      const dto = { request_key: 'dc-in-flight', expected_revision: 3 };
      await replay(
        name,
        { ...deleteContentCall, args: [TRAVEL_ID.toHexString(), dto] },
        () => deleteContent(TRAVEL_ID, dto),
        () =>
          seed(
            rowsWith({
              commands: [
                lifecycleCommand(54, {
                  request_key: 'dc-in-flight',
                  payload_hash: payloadHashOf('delete-content', TRAVEL_ID, 3),
                  category_id: TRAVEL_ID,
                  operation: 'delete-content',
                  ...fields,
                }),
              ],
            }),
          ),
      );
    });

    it.each([
      ['15-delete-content-missing-category', MISSING_ID, 3],
      ['16-delete-content-revision-changed', TRAVEL_ID, 2],
      ['17-delete-content-retired-category', RETIRED_ID, 4],
      ['18-delete-content-revision-stored-as-text', TEXT_REVISION_ID, 3],
    ] as const)('records %s', async (name, id, revision) => {
      const dto = { request_key: `dc-${name}`, expected_revision: revision };
      await replay(
        name,
        { ...deleteContentCall, args: [id.toHexString(), dto] },
        () => deleteContent(id, dto),
        () => seed(lifecycleRows()),
      );
    });

    it('records the content delete: banner cleared, policy deleted, the command-owned banner journaled', async () => {
      const dto = { request_key: 'dc-travel', expected_revision: 3 };
      await replay(
        '19-delete-content-clears-the-banner-deletes-the-policy-journals-the-asset',
        { ...deleteContentCall, args: [TRAVEL_ID.toHexString(), dto] },
        () => deleteContent(TRAVEL_ID, dto),
        () => seed(lifecycleRows()),
      );
    });

    it('records a content delete with no policy and no banner', async () => {
      const dto = { request_key: 'dc-food', expected_revision: 2 };
      await replay(
        '20-delete-content-no-policy-and-no-banner',
        { ...deleteContentCall, args: [FOOD_ID.toHexString(), dto] },
        () => deleteContent(FOOD_ID, dto),
        () => seed(lifecycleRows()),
      );
    });

    it('records a content delete whose banner predates command-owned media', async () => {
      const dto = { request_key: 'dc-legacy-banner', expected_revision: 2 };
      await replay(
        '21-delete-content-legacy-banner-is-not-journaled',
        { ...deleteContentCall, args: [LEGACY_BANNER_ID.toHexString(), dto] },
        () => deleteContent(LEGACY_BANNER_ID, dto),
        () => seed(lifecycleRows()),
      );
    });

    it.each([
      [
        '22-delete-content-category-update-refused',
        'categories' as const,
        'NEW.revision = 4',
        'categories {"revision":{"$ne":4}}',
      ],
      [
        '23-delete-content-command-insert-refused',
        'policy_lifecycle_commands' as const,
        "NEW.status = 'processing'",
        'policy_lifecycle_commands {"status":{"$ne":"processing"}}',
      ],
      [
        '24-delete-content-cleanup-journal-refused',
        'policy_media_cleanup' as const,
        "NEW.reason = 'content-delete'",
        'policy_media_cleanup {"reason":{"$ne":"content-delete"}}',
      ],
      [
        '25-delete-content-command-commit-refused',
        'policy_lifecycle_commands' as const,
        "NEW.status = 'committed'",
        'policy_lifecycle_commands {"status":{"$ne":"committed"}}',
      ],
    ] as const)('records %s', async (name, table, cond, refusedLabel) => {
      const dto = { request_key: 'dc-refused', expected_revision: 3 };
      await replay(
        name,
        {
          ...deleteContentCall,
          args: [TRAVEL_ID.toHexString(), dto],
          refused: refusedLabel,
        },
        () => deleteContent(TRAVEL_ID, dto),
        async () => {
          await seed(lifecycleRows());
          await setTriggerRefusal(table, cond);
        },
      );
    });

    it('records a write conflict on the banner clear: the delete runs again', async () => {
      const dto = { request_key: 'dc-conflict', expected_revision: 3 };
      await replay(
        '26-delete-content-write-conflict-runs-again',
        {
          ...deleteContentCall,
          args: [TRAVEL_ID.toHexString(), dto],
          interleaved:
            'another writer sets the icon after the epoch write, before the first category write',
        },
        () => {
          conflictOn('clearCategoryContent', TRAVEL_ID);
          return deleteContent(TRAVEL_ID, dto);
        },
        () => seed(lifecycleRows()),
      );
    });

    const duplicateWinner = (
      serial: number,
      requestKey: string,
      fields: PolicyRow,
    ): PolicyRow =>
      lifecycleCommand(serial, {
        request_key: requestKey,
        category_id: TRAVEL_ID,
        operation: 'delete-content',
        payload_hash: payloadHashOf('delete-content', TRAVEL_ID, 3),
        ...fields,
      });

    it.each([
      [
        '27-delete-content-duplicate-key-answers-the-committed-winner',
        {
          status: 'committed',
          response: {
            request_key: 'dc-duplicate',
            operation: 'delete-content',
            category: { _id: TRAVEL_ID.toHexString(), revision: 4 },
            policy_deleted: true,
            cleanup_scheduled: 1,
          },
        },
      ],
      [
        '28-delete-content-duplicate-key-winner-still-processing',
        { status: 'processing' },
      ],
      [
        '29-delete-content-duplicate-key-winner-is-another-command',
        {
          status: 'committed',
          payload_hash: payloadHashOf('delete-content', TRAVEL_ID, 2),
          response: { request_key: 'dc-duplicate' },
        },
      ],
    ] as const)('records %s', async (name, fields) => {
      const dto = { request_key: 'dc-duplicate', expected_revision: 3 };
      await replay(
        name,
        {
          ...deleteContentCall,
          args: [TRAVEL_ID.toHexString(), dto],
          interleaved:
            "the winner's command lands, then the command insert meets the store's duplicate",
        },
        () => {
          duplicateOnCommandInsert(duplicateWinner(55, 'dc-duplicate', fields));
          return deleteContent(TRAVEL_ID, dto);
        },
        () => seed(lifecycleRows()),
      );
    });

    it('records a winner that commits after the run began: the run goes again and answers it', async () => {
      const dto = { request_key: 'dc-late-winner', expected_revision: 3 };
      const winner = duplicateWinner(56, 'dc-late-winner', {
        status: 'committed',
        response: {
          request_key: 'dc-late-winner',
          operation: 'delete-content',
          category: { _id: TRAVEL_ID.toHexString(), revision: 4 },
          policy_deleted: true,
          cleanup_scheduled: 1,
        },
      });
      await replay(
        '30-delete-content-a-winner-commits-after-the-run-began',
        {
          ...deleteContentCall,
          args: [TRAVEL_ID.toHexString(), dto],
          interleaved:
            "the winner's committed command lands after the epoch write, before the command read",
        },
        () => {
          const orig =
            PostgresCategoryIntegrityAdapter.prototype.lifecycleCommand;
          let inserted = false;
          jest
            .spyOn(
              PostgresCategoryIntegrityAdapter.prototype,
              'lifecycleCommand',
            )
            .mockImplementation(async function (
              this: PostgresCategoryIntegrityAdapter,
              ...args
            ) {
              const res = await orig.apply(this, args);
              if (!inserted && args[1] !== undefined) {
                inserted = true;
                await insertCommand(winner);
              }
              return res;
            });
          return deleteContent(TRAVEL_ID, dto);
        },
        () => seed(lifecycleRows()),
      );
    });

    it('records a retire with a negative revision', async () => {
      const dto = { request_key: 'rt-negative', expected_revision: -1 };
      await replay(
        '31-retire-revision-negative',
        { ...retireCall, args: [FOOD_ID.toHexString(), dto] },
        () => retire(FOOD_ID, dto),
        () => seed(lifecycleRows()),
      );
    });

    it('records a retire before the integrity migration is ready', async () => {
      const dto = { request_key: 'rt-not-ready', expected_revision: 6 };
      await replay(
        '32-retire-not-ready',
        {
          ...retireCall,
          args: [ELECTRONICS_ID.toHexString(), dto],
          fence: 'cold, with no migration marker',
        },
        () => retire(ELECTRONICS_ID, dto, makeFence()),
        () => seed({ ...lifecycleRows(), latch: false }),
      );
    });

    it('records a committed retire replayed before any transaction', async () => {
      const dto = { request_key: 'rt-replayed', expected_revision: 6 };
      await replay(
        '33-retire-replays-a-committed-command',
        { ...retireCall, args: [ELECTRONICS_ID.toHexString(), dto] },
        () => retire(ELECTRONICS_ID, dto),
        () =>
          seed(
            rowsWith({
              commands: [
                lifecycleCommand(57, {
                  request_key: 'rt-replayed',
                  payload_hash: payloadHashOf('retire', ELECTRONICS_ID, 6),
                  category_id: ELECTRONICS_ID,
                  operation: 'retire',
                  status: 'committed',
                  response: {
                    request_key: 'rt-replayed',
                    operation: 'retire',
                    category: {
                      _id: ELECTRONICS_ID.toHexString(),
                      revision: 7,
                    },
                  },
                }),
              ],
            }),
          ),
      );
    });

    it.each([
      ['34-retire-missing-category', MISSING_ID, 6],
      ['35-retire-revision-changed', ELECTRONICS_ID, 5],
      ['36-retire-already-retired', RETIRED_ID, 4],
    ] as const)('records %s', async (name, id, revision) => {
      const dto = { request_key: `rt-${name}`, expected_revision: revision };
      await replay(
        name,
        { ...retireCall, args: [id.toHexString(), dto] },
        () => retire(id, dto),
        () => seed(lifecycleRows()),
      );
    });

    it.each([
      [
        '37-retire-referenced-by-a-direct-offer',
        FOOD_ID,
        2,
        offer(81, { policy_category_id: FOOD_ID.toHexString() }),
      ],
      [
        '38-retire-referenced-through-an-alias-key',
        TRAVEL_ID,
        3,
        offer(82, { categories_normalized: ['trips'] }),
      ],
      [
        '39-retire-referenced-through-its-normalized-name',
        FOOD_ID,
        2,
        offer(83, { categories_normalized: 'food' }),
      ],
    ] as const)('records %s', async (name, id, revision, reference) => {
      const dto = { request_key: `rt-${name}`, expected_revision: revision };
      await replay(
        name,
        { ...retireCall, args: [id.toHexString(), dto] },
        () => retire(id, dto),
        () => seed(rowsWith({ offers: [reference] })),
      );
    });

    it.each([
      [
        '40-retire-retires-the-category-and-tombstones-its-aliases',
        TRAVEL_ID,
        3,
      ],
      ['41-retire-a-category-with-no-alias', ELECTRONICS_ID, 6],
      ['42-retire-legacy-row-with-a-display-name-only', LEGACY_NAME_ID, 2],
      ['43-retire-row-with-no-name-reads-its-names-in-the-run', NAMELESS_ID, 2],
    ] as const)('records %s', async (name, id, revision) => {
      const dto = { request_key: `rt-${name}`, expected_revision: revision };
      await replay(
        name,
        { ...retireCall, args: [id.toHexString(), dto] },
        () => retire(id, dto),
        () =>
          seed(
            rowsWith({
              offers: [offer(84, { categories_normalized: ['electronic'] })],
            }),
          ),
      );
    });

    it.each([
      [
        '44-retire-category-update-refused',
        'categories' as const,
        "NEW.lifecycle_status = 'retired'",
        'categories {"lifecycle_status":{"$ne":"retired"}}',
      ],
      [
        '45-retire-alias-update-refused',
        'policy_category_sources' as const,
        'NEW.tombstoned = true',
        'policy_category_sources {"tombstoned":{"$ne":true}}',
      ],
      [
        '46-retire-command-commit-refused',
        'policy_lifecycle_commands' as const,
        "NEW.status = 'committed'",
        'policy_lifecycle_commands {"status":{"$ne":"committed"}}',
      ],
    ] as const)('records %s', async (name, table, cond, refusedLabel) => {
      const dto = { request_key: 'rt-refused', expected_revision: 3 };
      await replay(
        name,
        {
          ...retireCall,
          args: [TRAVEL_ID.toHexString(), dto],
          refused: refusedLabel,
        },
        () => retire(TRAVEL_ID, dto),
        async () => {
          await seed(lifecycleRows());
          await setTriggerRefusal(table, cond);
        },
      );
    });

    it('records a write conflict on the retire: it runs again', async () => {
      const dto = { request_key: 'rt-conflict', expected_revision: 3 };
      await replay(
        '47-retire-write-conflict-runs-again',
        {
          ...retireCall,
          args: [TRAVEL_ID.toHexString(), dto],
          interleaved:
            'another writer sets the icon after the epoch write, before the first category write',
        },
        () => {
          conflictOn('retireCategory', TRAVEL_ID);
          return retire(TRAVEL_ID, dto);
        },
        () => seed(lifecycleRows()),
      );
    });

    it("records the store's duplicate on the retire's command insert", async () => {
      const dto = { request_key: 'rt-duplicate', expected_revision: 3 };
      await replay(
        '48-retire-duplicate-key-answers-the-committed-winner',
        {
          ...retireCall,
          args: [TRAVEL_ID.toHexString(), dto],
          interleaved:
            "the winner's command lands, then the command insert meets the store's duplicate",
        },
        () => {
          duplicateOnCommandInsert(
            lifecycleCommand(58, {
              request_key: 'rt-duplicate',
              category_id: TRAVEL_ID,
              operation: 'retire',
              payload_hash: payloadHashOf('retire', TRAVEL_ID, 3),
              status: 'committed',
              response: {
                request_key: 'rt-duplicate',
                operation: 'retire',
                category: { _id: TRAVEL_ID.toHexString(), revision: 4 },
              },
            }),
          );
          return retire(TRAVEL_ID, dto);
        },
        () => seed(lifecycleRows()),
      );
    });

    it('records a purge before the integrity migration is ready', async () => {
      const dto = { request_key: 'pg-not-ready', expected_revision: 4 };
      await replay(
        '49-purge-not-ready',
        {
          ...purgeCall,
          args: [RETIRED_ID.toHexString(), dto],
          fence: 'cold, with no migration marker',
        },
        () => purge(RETIRED_ID, dto, makeFence()),
        () => seed({ ...lifecycleRows(), latch: false }),
      );
    });

    it.each([
      ['50-purge-retention-still-running', YOUNG_RETIRED_ID, 4],
      ['51-purge-retention-never-set', UNSCHEDULED_ID, 2],
      ['52-purge-active-category', TRAVEL_ID, 3],
      ['53-purge-revision-changed', RETIRED_ID, 3],
      ['54-purge-missing-category', MISSING_ID, 4],
    ] as const)('records %s', async (name, id, revision) => {
      const dto = { request_key: `pg-${name}`, expected_revision: revision };
      await replay(
        name,
        { ...purgeCall, args: [id.toHexString(), dto] },
        () => purge(id, dto),
        () => seed(lifecycleRows()),
      );
    });

    it('records a committed purge replayed before any transaction', async () => {
      const dto = { request_key: 'pg-replayed', expected_revision: 4 };
      await replay(
        '55-purge-replays-a-committed-command',
        { ...purgeCall, args: [RETIRED_ID.toHexString(), dto] },
        () => purge(RETIRED_ID, dto),
        () =>
          seed(
            rowsWith({
              commands: [
                lifecycleCommand(59, {
                  request_key: 'pg-replayed',
                  payload_hash: payloadHashOf('purge', RETIRED_ID, 4),
                  category_id: RETIRED_ID,
                  operation: 'purge',
                  status: 'committed',
                  response: {
                    request_key: 'pg-replayed',
                    operation: 'purge',
                    category_id: RETIRED_ID.toHexString(),
                    purged: true,
                  },
                }),
              ],
            }),
          ),
      );
    });

    it('records a purge an offer still references', async () => {
      const dto = { request_key: 'pg-referenced', expected_revision: 4 };
      await replay(
        '56-purge-referenced-by-an-offer',
        { ...purgeCall, args: [RETIRED_ID.toHexString(), dto] },
        () => purge(RETIRED_ID, dto),
        () =>
          seed(
            rowsWith({
              offers: [offer(85, { categories_normalized: ['old retired'] })],
            }),
          ),
      );
    });

    it.each([
      [
        '57-purge-deletes-the-category-its-policy-and-journals-both-objects',
        RETIRED_ID,
        4,
      ],
      ['58-purge-one-object-held-twice-is-journaled-once', SHARED_ASSET_ID, 3],
      ['59-purge-at-the-instant-the-retention-ends', EDGE_ID, 5],
    ] as const)('records %s', async (name, id, revision) => {
      const dto = { request_key: `pg-${name}`, expected_revision: revision };
      await replay(
        name,
        { ...purgeCall, args: [id.toHexString(), dto] },
        () => purge(id, dto),
        () => seed(lifecycleRows()),
      );
    });

    it.each([
      [
        '60-purge-cleanup-journal-refused',
        'policy_media_cleanup' as const,
        "NEW.reason = 'category-purge'",
        'policy_media_cleanup {"reason":{"$ne":"category-purge"}}',
      ],
      [
        '61-purge-alias-update-refused',
        'policy_category_sources' as const,
        'NEW.purged_at IS NOT NULL',
        'policy_category_sources {"purged_at":{"$exists":false}}',
      ],
      [
        '62-purge-command-commit-refused',
        'policy_lifecycle_commands' as const,
        "NEW.status = 'committed'",
        'policy_lifecycle_commands {"status":{"$ne":"committed"}}',
      ],
    ] as const)('records %s', async (name, table, cond, refusedLabel) => {
      const dto = { request_key: 'pg-refused', expected_revision: 4 };
      await replay(
        name,
        {
          ...purgeCall,
          args: [RETIRED_ID.toHexString(), dto],
          refused: refusedLabel,
        },
        () => purge(RETIRED_ID, dto),
        async () => {
          await seed(lifecycleRows());
          await setTriggerRefusal(table, cond);
        },
      );
    });

    it('records a write conflict on the purge: it runs again', async () => {
      const dto = { request_key: 'pg-conflict', expected_revision: 4 };
      await replay(
        '63-purge-write-conflict-runs-again',
        {
          ...purgeCall,
          args: [RETIRED_ID.toHexString(), dto],
          interleaved:
            'another writer sets the icon after the epoch write, before the first category write',
        },
        () => {
          conflictOn('purgeRetiredCategory', RETIRED_ID);
          return purge(RETIRED_ID, dto);
        },
        () => seed(lifecycleRows()),
      );
    });

    it("records the store's duplicate on the purge's command insert, the winner still processing", async () => {
      const dto = { request_key: 'pg-duplicate', expected_revision: 4 };
      await replay(
        '64-purge-duplicate-key-winner-still-processing',
        {
          ...purgeCall,
          args: [RETIRED_ID.toHexString(), dto],
          interleaved:
            "the winner's command lands, then the command insert meets the store's duplicate",
        },
        () => {
          duplicateOnCommandInsert(
            lifecycleCommand(60, {
              request_key: 'pg-duplicate',
              category_id: RETIRED_ID,
              operation: 'purge',
              payload_hash: payloadHashOf('purge', RETIRED_ID, 4),
              status: 'processing',
            }),
          );
          return purge(RETIRED_ID, dto);
        },
        () => seed(lifecycleRows()),
      );
    });

    it('records a legacy delete with an invalid id', async () => {
      await replay(
        '65-legacy-delete-invalid-id',
        { ...legacyDeleteCall, args: ['not-an-id'] },
        () => legacyDelete('not-an-id'),
        () => seed(lifecycleRows()),
      );
    });

    it('records a legacy delete before the integrity migration is ready', async () => {
      await replay(
        '66-legacy-delete-not-ready',
        {
          ...legacyDeleteCall,
          args: [TRAVEL_ID.toHexString()],
          fence: 'cold, with no migration marker',
        },
        () => legacyDelete(TRAVEL_ID, makeFence()),
        () => seed({ ...lifecycleRows(), latch: false }),
      );
    });

    it.each([
      ['67-legacy-delete-missing-category', MISSING_ID],
      ['68-legacy-delete-retired-category', RETIRED_ID],
      [
        '69-legacy-delete-clears-the-banner-with-a-fresh-request-key',
        TRAVEL_ID,
      ],
      ['70-legacy-delete-row-with-no-revision', NO_REVISION_ID],
      ['71-legacy-delete-revision-stored-as-text', TEXT_REVISION_ID],
    ] as const)('records %s', async (name, id) => {
      await replay(
        name,
        { ...legacyDeleteCall, args: [id.toHexString()] },
        () => legacyDelete(id),
        () => seed(lifecycleRows()),
      );
    });
  },
);
