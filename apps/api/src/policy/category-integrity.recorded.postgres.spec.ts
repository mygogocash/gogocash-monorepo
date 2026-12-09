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
import {
  PolicyMediaAssetRegistryService,
  policyMediaUrlHash,
} from './policy-media-asset-registry.service';
import { PostgresPolicyMediaCleanupAdapter } from './policy-media-cleanup.postgres.adapter';
import { PolicyMediaCleanupService } from './policy-media-cleanup.service';
import {
  POLICY_RECORDED_AT,
  assertAllPolicyStepsReplayed,
  bootPgPolicySchema,
  describePgPolicyRecorded,
  insertPgCategory,
  insertPgPolicyCategorySource,
  insertPgPolicyIntegrityState,
  insertPgPolicyMediaAssetRegistry,
  insertPgPolicyOffer,
  pgPolicyRecordedServiceCalls,
  type PolicyRow,
} from './testing/postgres-policy-recording-kit';

const RECORDINGS_DIR = path.join(
  __dirname,
  '../test-support/recorded/category-integrity',
);

const NOT_POSTGRES: readonly string[] = [
  // Step 46 seeds an invalid legacy image_asset with no url/object_key/etc.
  // Mongo lets arbitrary unschemed subfields sit in `image_asset` and fail on
  // cleanup validation; check whether PG behaves identically or if it passes.
];

function fixed(serial: number): Types.ObjectId {
  return new Types.ObjectId(
    `6462800000000000000${String(serial).padStart(5, '0')}`,
  );
}

const STATE_ID = fixed(1);
const TRAVEL_ID = fixed(11);
const LEGACY_NAME_ID = fixed(12);
const OTHER_ID = fixed(17);
const FOOD_ID = fixed(31);
const RETIRED_ID = fixed(32);
const GONE_ID = fixed(34);
const GONE_TWO_ID = fixed(36);
const GADGETS_ID = fixed(41);
const NO_REVISION_ID = fixed(42);
const TEXT_REVISION_ID = fixed(43);
const NO_LIFECYCLE_ID = fixed(44);
const MISSING_ID = fixed(99);

const OLD_ICON = 'https://media.example/categories/old-icon.png';
const OLD_BANNER = 'https://media.example/categories/old-banner.png';
const NEW_ICON = 'https://media.example/categories/new-icon.png';
const NEW_BANNER = 'https://media.example/categories/new-banner.png';

const UUID_ANYWHERE =
  /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[89ab][0-9a-f]{3}-[0-9a-f]{12}/g;

function redactUuids(value: unknown): unknown {
  if (typeof value === 'string') {
    return value.replace(UUID_ANYWHERE, '<random uuid>');
  }
  if (Array.isArray(value)) return value.map(redactUuids);
  if (value instanceof Date) return value;
  if (value && typeof value === 'object') {
    const proto = Object.getPrototypeOf(value);
    if (proto !== Object.prototype && proto !== null) return value;
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      out[k] = redactUuids(v);
    }
    return out;
  }
  return value;
}

const STORE_REFUSAL_STEPS = new Set([
  '17-create-legacy-write-refused',
  '22-create-enforced-category-insert-refused',
  '23-create-enforced-alias-upsert-refused',
  '50-update-category-write-refused',
  '51-update-alias-upsert-refused',
  '52-update-journal-write-refused',
]);

const RAW_DUPLICATE_STEPS = new Set([
  '21-create-enforced-raw-duplicate-on-legacy-name',
  '53-update-raw-duplicate-on-legacy-name',
]);

function normalizeIntegrityOutput(value: unknown, name: string): unknown {
  if (
    value &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    'result' in value &&
    (STORE_REFUSAL_STEPS.has(name) || RAW_DUPLICATE_STEPS.has(name))
  ) {
    const top = value as { result?: { ok?: unknown }; media?: unknown };
    if (top.result?.ok === false) {
      return { result: { ok: false, storeError: true }, media: top.media };
    }
  }
  if (Array.isArray(value)) {
    return value.map((item) => normalizeIntegrityOutput(item, name));
  }
  if (value === null || typeof value !== 'object') return value;
  const obj = value as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj)) {
    if (k === '__v') continue;
    if (
      k === '_id' &&
      typeof v === 'string' &&
      /^[0-9a-f]{24}$/.test(v) &&
      !v.startsWith('6462800000000000000')
    ) {
      out[k] = 'generated-1';
      continue;
    }
    out[k] = normalizeIntegrityOutput(v, name);
  }
  return out;
}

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

function category(id: Types.ObjectId, fields: PolicyRow): PolicyRow {
  return {
    _id: id,
    lifecycle_status: 'active',
    revision: 1,
    createdAt: POLICY_RECORDED_AT,
    updatedAt: POLICY_RECORDED_AT,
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
    createdAt: POLICY_RECORDED_AT,
    updatedAt: POLICY_RECORDED_AT,
    ...fields,
  };
}

function offer(serial: number, fields: PolicyRow): PolicyRow {
  return {
    _id: fixed(serial),
    source: 'recorded',
    offer_id: serial,
    merchant_id: serial,
    offer_name: `Recorded offer ${serial}`,
    createdAt: POLICY_RECORDED_AT,
    updatedAt: POLICY_RECORDED_AT,
    ...fields,
  };
}

function ownedAsset(name: string): PolicyRow {
  const sha = 'a'.repeat(64);
  return {
    provider: 'r2',
    ownership: 'command-owned',
    owner_key: `category-update:${TRAVEL_ID.toHexString()}:recorded:image`,
    owner_attempt_token: 'recorded-attempt',
    url: `https://media.example/categories/${name}`,
    bucket: 'media',
    object_key: `categories/category-update/${sha}.png`,
    sha256: sha,
    original_name: name,
    content_type: 'image/png',
  };
}

function registryRow(
  serial: number,
  url: string,
  state: 'active' | 'deleting',
): PolicyRow {
  const sha = 'b'.repeat(64);
  return {
    _id: fixed(serial),
    url_hash: policyMediaUrlHash(url),
    url,
    state,
    revision: 1,
    provider: 'r2',
    ownership: 'command-owned',
    owner_key: `recorded-owner-${serial}`,
    owner_attempt_token: `recorded-attempt-${serial}`,
    bucket: 'media',
    object_key: `categories/recorded/${serial}/${sha}.png`,
    sha256: sha,
    original_name: `registry-${serial}.png`,
    ...(state === 'deleting'
      ? {
          delete_token: 'recorded-delete-token',
          delete_lease_expires_at: new Date(
            POLICY_RECORDED_AT.getTime() + 60_000,
          ),
          deleting_at: POLICY_RECORDED_AT,
        }
      : {}),
    createdAt: POLICY_RECORDED_AT,
    updatedAt: POLICY_RECORDED_AT,
  };
}

const TRAVEL = category(TRAVEL_ID, {
  name: 'Travel Deals',
  name_normalized: 'travel deals',
  revision: 3,
  image: OLD_ICON,
  banner: OLD_BANNER,
});

function renameGuardRows(): { categories: PolicyRow[]; sources: PolicyRow[] } {
  return {
    categories: [
      TRAVEL,
      category(FOOD_ID, { name: 'Food', name_normalized: 'food' }),
      category(RETIRED_ID, {
        name: 'Retired',
        name_normalized: 'retired',
        lifecycle_status: 'retired',
        revision: 2,
      }),
    ],
    sources: [
      source(13, TRAVEL_ID, 'legacy', 'travel deals'),
      source(33, GONE_ID, 'legacy', 'old deals', {
        active: false,
        tombstoned: true,
      }),
      source(35, GONE_TWO_ID, 'policy-admin', 'paused', { active: false }),
      source(37, FOOD_ID, 'involve', 'snacks'),
      source(38, TRAVEL_ID, 'legacy', 'holidays'),
    ],
  };
}

function referenceRows(): {
  categories: PolicyRow[];
  sources: PolicyRow[];
  offers: PolicyRow[];
} {
  return {
    categories: [
      TRAVEL,
      category(LEGACY_NAME_ID, { name: '  Old   Name ' }),
      category(OTHER_ID, { name: 'Groceries', name_normalized: 'groceries' }),
    ],
    sources: [
      source(13, TRAVEL_ID, 'legacy', 'travel deals'),
      source(14, TRAVEL_ID, 'policy-admin', 'Trips  Abroad'),
      source(15, TRAVEL_ID, 'involve', 'travel deals'),
      source(16, OTHER_ID, 'legacy', 'groceries'),
      source(18, MISSING_ID, 'legacy', 'Lost   Alias'),
    ],
    offers: [
      offer(21, { policy_category_id: TRAVEL_ID.toHexString() }),
      offer(22, { categories_normalized: ['travel deals'] }),
      offer(23, {
        policy_category_id: TRAVEL_ID.toHexString(),
        categories_normalized: ['trips abroad'],
      }),
      offer(24, { categories_normalized: ['trips abroad'] }),
      offer(26, { policy_category_id: OTHER_ID.toHexString() }),
      offer(27, { categories_normalized: ['groceries'] }),
      offer(28, { categories_normalized: 'travel deals' }),
      offer(29, { categories_normalized: ['old name'] }),
      offer(30, { categories_normalized: ['lost alias'] }),
    ],
  };
}

describePgPolicyRecorded(
  'category integrity, PG19 recorded parity (#6462 Part 8)',
  () => {
    jest.setTimeout(120_000);
    const schema = 'public';
    let pool: Pool;
    let closeDb: () => Promise<void>;
    let tx: PostgresTransactionAdapter;
    let warmFence: PolicyIntegrityFenceService;
    const mediaCalls: unknown[] = [];

    const replay = pgPolicyRecordedServiceCalls(RECORDINGS_DIR, {
      normalizeOutput: (output, name) => normalizeIntegrityOutput(output, name),
    });

    function makeFence(): PolicyIntegrityFenceService {
      const adapter = new PostgresPolicyIntegrityFenceAdapter(pool);
      return new PolicyIntegrityFenceService(adapter, adapter as never, tx);
    }

    const media = {
      deleteCommandOwnedStrict: async (asset: unknown, folder: unknown) => {
        const owned = asset as { object_key?: unknown };
        mediaCalls.push({
          call: 'deleteCommandOwnedStrict',
          object_key: owned.object_key,
          folder,
        });
      },
    };

    type ServiceOptions = {
      fence?: PolicyIntegrityFenceService;
      cleanupFails?: boolean;
    };

    function makeService(
      options: ServiceOptions = {},
    ): CategoryIntegrityService {
      const fence = options.fence ?? warmFence;
      const registryAdapter = new PostgresPolicyMediaAssetRegistryAdapter(pool);
      const registry = new PolicyMediaAssetRegistryService(
        registryAdapter,
        registryAdapter as never,
      );
      const cleanupAdapter = new PostgresPolicyMediaCleanupAdapter(pool);
      const cleanup = new PolicyMediaCleanupService(
        media as never,
        registry,
        fence,
        cleanupAdapter,
        cleanupAdapter as never,
      );
      if (options.cleanupFails) {
        jest
          .spyOn(cleanup, 'processRequest')
          .mockRejectedValueOnce(new Error('cleanup worker unavailable'));
      }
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
      table: 'categories' | 'policy_category_sources' | 'policy_media_cleanup',
      column: string,
      refusedValue: string,
    ): Promise<void> {
      const fnName = `${table}_recorded_refuse_fn`;
      const trigName = `${table}_recorded_refuse_trg`;
      await pool.query(
        `DROP TRIGGER IF EXISTS "${trigName}" ON "${schema}"."${table}"`,
      );
      await pool.query(`
        CREATE OR REPLACE FUNCTION "${schema}"."${fnName}"()
        RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN
          IF NEW.${column} = '${refusedValue}' THEN
            RAISE EXCEPTION 'validator refused %', NEW.${column};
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

    async function clearTriggerRefusals(): Promise<void> {
      for (const table of [
        'categories',
        'policy_category_sources',
        'policy_media_cleanup',
      ]) {
        await pool.query(
          `DROP TRIGGER IF EXISTS "${table}_recorded_refuse_trg" ON "${schema}"."${table}"`,
        );
      }
    }

    type Latch = 'ready' | 'absent' | PolicyRow;

    async function resetLatch(latch: Latch): Promise<void> {
      await pool.query(`DELETE FROM "${schema}".policy_integrity_states`);
      if (latch === 'absent') return;
      await insertPgPolicyIntegrityState(pool, schema, {
        _id: STATE_ID,
        key: 'category-integrity',
        status: 'ready',
        migration_version: CATEGORY_INTEGRITY_MIGRATION_VERSION,
        write_epoch: 0,
        createdAt: POLICY_RECORDED_AT,
        updatedAt: POLICY_RECORDED_AT,
        ...(latch === 'ready' ? {} : latch),
      });
    }

    async function seed(
      rows: {
        latch?: Latch;
        categories?: PolicyRow[];
        sources?: PolicyRow[];
        offers?: PolicyRow[];
        registry?: PolicyRow[];
      } = {},
    ): Promise<void> {
      mediaCalls.length = 0;
      await clearTriggerRefusals();
      for (const table of [
        'policy_media_cleanup',
        'policy_media_asset_registry',
        'policy_lifecycle_commands',
        'policy_media_write_commands',
        'policy_category_sources',
        'offers',
        'categories',
      ]) {
        await pool.query(`DELETE FROM "${schema}"."${table}"`);
      }
      await resetLatch(rows.latch ?? 'ready');
      for (const row of rows.categories ?? []) {
        await insertPgCategory(pool, schema, row);
      }
      for (const row of rows.sources ?? []) {
        await insertPgPolicyCategorySource(pool, schema, row);
      }
      for (const row of rows.offers ?? []) {
        await insertPgPolicyOffer(pool, schema, row);
      }
      for (const row of rows.registry ?? []) {
        await insertPgPolicyMediaAssetRegistry(pool, schema, row);
      }
    }

    beforeAll(async () => {
      jest.useFakeTimers({
        now: POLICY_RECORDED_AT,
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
      await resetLatch('ready');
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
          'category-integrity',
          NOT_POSTGRES,
        );
      } finally {
        if (closeDb) await closeDb();
      }
    });

    async function withMedia(run: () => Promise<unknown>): Promise<unknown> {
      const result = await settled(run);
      return redactUuids({ result, media: mediaCalls.splice(0) });
    }

    function afterFirstAdapterCall<
      M extends keyof PostgresCategoryIntegrityAdapter,
    >(method: M, side: () => Promise<void>): void {
      const proto = PostgresCategoryIntegrityAdapter.prototype;
      const original = proto[method] as (
        ...args: unknown[]
      ) => Promise<unknown>;
      let calls = 0;
      jest.spyOn(proto, method as never).mockImplementation(async function (
        this: PostgresCategoryIntegrityAdapter,
        ...args: unknown[]
      ) {
        const answer = await original.apply(this, args);
        calls += 1;
        if (calls === 1) {
          await side();
        }
        return answer;
      } as never);
    }

    async function normalWrite(service: CategoryIntegrityService) {
      const branches: string[] = [];
      const answer = await withMedia(() =>
        service.withNormalWrite({
          legacy: async () => {
            branches.push('legacy');
            return 'legacy branch answer';
          },
          enforced: async () => {
            branches.push('enforced');
            return 'enforced branch answer';
          },
        }),
      );
      return { answer, branches };
    }

    const withNormalWrite = {
      service: 'CategoryIntegrityService',
      method: 'withNormalWrite',
    };

    it('records the legacy branch while the activation latch is absent', async () => {
      await replay(
        '01-normal-write-legacy-without-latch',
        withNormalWrite,
        () => normalWrite(makeService()),
        () => seed({ latch: 'absent' }),
      );
    });

    it('records a latch that is not ready blocking both branches', async () => {
      await replay(
        '02-normal-write-latch-applying-blocks-both',
        withNormalWrite,
        () => normalWrite(makeService()),
        () => seed({ latch: { status: 'applying' } }),
      );
    });

    it('records a ready latch at an older version blocking both branches', async () => {
      await replay(
        '03-normal-write-latch-old-version-blocks-both',
        withNormalWrite,
        () => normalWrite(makeService()),
        () =>
          seed({
            latch: {
              migration_version: CATEGORY_INTEGRITY_MIGRATION_VERSION - 1,
            },
          }),
      );
    });

    it('records the enforced branch after a forced readiness check', async () => {
      await replay(
        '04-normal-write-enforced-after-forced-readiness',
        withNormalWrite,
        () => normalWrite(makeService()),
        () => seed(),
      );
    });

    it('records a ready row under another key as no latch', async () => {
      await replay(
        '05-normal-write-ready-row-under-another-key-is-not-the-latch',
        withNormalWrite,
        () => normalWrite(makeService()),
        () => seed({ latch: { key: 'another-integrity-latch' } }),
      );
    });

    const referenceCounts = {
      service: 'CategoryIntegrityService',
      method: 'referenceCounts',
    };

    it('records direct, normalized and alias references, each offer once', async () => {
      await replay(
        '06-reference-counts-direct-normalized-and-aliases',
        { ...referenceCounts, args: [TRAVEL_ID.toHexString()] },
        () => withMedia(() => makeService().referenceCounts(TRAVEL_ID)),
        () => seed(referenceRows()),
      );
    });

    it('records a legacy category with no normalized name', async () => {
      await replay(
        '07-reference-counts-legacy-name-without-normalized',
        { ...referenceCounts, args: [LEGACY_NAME_ID.toHexString()] },
        () => withMedia(() => makeService().referenceCounts(LEGACY_NAME_ID)),
        () => seed(referenceRows()),
      );
    });

    it('records a missing category with no alias', async () => {
      await replay(
        '08-reference-counts-missing-category-without-aliases',
        { ...referenceCounts, args: [GONE_ID.toHexString()] },
        () => withMedia(() => makeService().referenceCounts(GONE_ID)),
        () => seed(referenceRows()),
      );
    });

    it('records a missing category whose aliases remain', async () => {
      await replay(
        '09-reference-counts-missing-category-with-aliases',
        { ...referenceCounts, args: [MISSING_ID.toHexString()] },
        () => withMedia(() => makeService().referenceCounts(MISSING_ID)),
        () => seed(referenceRows()),
      );
    });

    it('records a normalized name the caller gives, with no category read', async () => {
      await replay(
        '10-reference-counts-normalized-override-skips-the-category-read',
        {
          ...referenceCounts,
          args: [TRAVEL_ID.toHexString(), null, 'old name'],
        },
        () =>
          withMedia(() =>
            makeService().referenceCounts(TRAVEL_ID, undefined, 'old name'),
          ),
        () => seed(referenceRows()),
      );
    });

    it('records the counts read inside the caller transaction', async () => {
      await replay(
        '11-reference-counts-inside-a-caller-transaction',
        {
          ...referenceCounts,
          args: [TRAVEL_ID.toHexString(), 'the caller session'],
        },
        () =>
          withMedia(() =>
            tx.run((token) => makeService().referenceCounts(TRAVEL_ID, token)),
          ),
        () => seed(referenceRows()),
      );
    });

    const createLegacyCategory = {
      service: 'CategoryIntegrityService',
      method: 'createLegacyCategory',
    };

    it('records a name that is not text', async () => {
      await replay(
        '12-create-name-not-text',
        { ...createLegacyCategory, args: [42] },
        () => withMedia(() => makeService().createLegacyCategory(42)),
        () => seed(),
      );
    });

    it('records a blank name', async () => {
      await replay(
        '13-create-blank-name',
        { ...createLegacyCategory, args: ['   '] },
        () => withMedia(() => makeService().createLegacyCategory('   ')),
        () => seed(),
      );
    });

    it('records the legacy create before activation', async () => {
      await replay(
        '14-create-legacy-before-activation',
        { ...createLegacyCategory, args: [' Travel Deals '] },
        () =>
          withMedia(() => makeService().createLegacyCategory(' Travel Deals ')),
        () => seed({ latch: 'absent' }),
      );
    });

    it('records the legacy create keeping the display spelling', async () => {
      await replay(
        '15-create-legacy-keeps-display-spelling',
        { ...createLegacyCategory, args: ['  Travel   DEALS  '] },
        () =>
          withMedia(() =>
            makeService().createLegacyCategory('  Travel   DEALS  '),
          ),
        () => seed({ latch: 'absent' }),
      );
    });

    it('records a legacy create of a taken name', async () => {
      await replay(
        '16-create-legacy-duplicate-name',
        { ...createLegacyCategory, args: ['Travel Deals'] },
        () =>
          withMedia(() => makeService().createLegacyCategory('Travel Deals')),
        () => seed({ latch: 'absent', categories: [TRAVEL] }),
      );
    });

    it('records a legacy create the store refuses', async () => {
      await replay(
        '17-create-legacy-write-refused',
        { ...createLegacyCategory, args: ['Refused Name'] },
        () =>
          withMedia(() => makeService().createLegacyCategory('Refused Name')),
        async () => {
          await seed({ latch: 'absent' });
          await setTriggerRefusal('categories', 'name', 'Refused Name');
        },
      );
    });

    it('records the enforced create', async () => {
      await replay(
        '18-create-enforced',
        { ...createLegacyCategory, args: ['  Fresh   Finds '] },
        () =>
          withMedia(() =>
            makeService().createLegacyCategory('  Fresh   Finds '),
          ),
        () => seed(renameGuardRows()),
      );
    });

    it('records an enforced create of a taken normalized name', async () => {
      await replay(
        '19-create-enforced-existing-normalized-name',
        { ...createLegacyCategory, args: ['FOOD'] },
        () => withMedia(() => makeService().createLegacyCategory('FOOD')),
        () => seed(renameGuardRows()),
      );
    });

    it('records an enforced create of a reserved alias', async () => {
      await replay(
        '20-create-enforced-reserved-alias',
        { ...createLegacyCategory, args: ['Old Deals'] },
        () => withMedia(() => makeService().createLegacyCategory('Old Deals')),
        () => seed(renameGuardRows()),
      );
    });

    it('records the raw duplicate when a legacy row holds the display name', async () => {
      await replay(
        '21-create-enforced-raw-duplicate-on-legacy-name',
        { ...createLegacyCategory, args: ['Gadgets'] },
        () => withMedia(() => makeService().createLegacyCategory('Gadgets')),
        () =>
          seed({
            categories: [category(GADGETS_ID, { name: 'Gadgets' })],
          }),
      );
    });

    it('records the enforced category insert refused', async () => {
      await replay(
        '22-create-enforced-category-insert-refused',
        { ...createLegacyCategory, args: ['Refused Name'] },
        () =>
          withMedia(() => makeService().createLegacyCategory('Refused Name')),
        async () => {
          await seed();
          await setTriggerRefusal('categories', 'name', 'Refused Name');
        },
      );
    });

    it('records the enforced alias reservation refused after the insert', async () => {
      await replay(
        '23-create-enforced-alias-upsert-refused',
        { ...createLegacyCategory, args: ['Refused Alias'] },
        () =>
          withMedia(() => makeService().createLegacyCategory('Refused Alias')),
        async () => {
          await seed();
          await setTriggerRefusal(
            'policy_category_sources',
            'source_key',
            'refused alias',
          );
        },
      );
    });

    it('records a write conflict on the create: it runs again and answers 409', async () => {
      await replay(
        '24-create-enforced-write-conflict-runs-again-and-answers-409',
        {
          ...createLegacyCategory,
          args: ['Fresh Finds'],
          interleaved:
            'another writer creates the same name after the create reads',
        },
        () => {
          afterFirstAdapterCall('aliasByKey', async () => {
            await insertPgCategory(
              pool,
              schema,
              category(fixed(45), {
                name: 'Fresh Finds',
                name_normalized: 'fresh finds',
              }),
            );
          });
          const insertOrig =
            PostgresCategoryIntegrityAdapter.prototype.insertCategory;
          let failedOnce = false;
          jest
            .spyOn(PostgresCategoryIntegrityAdapter.prototype, 'insertCategory')
            .mockImplementation(async function (
              this: PostgresCategoryIntegrityAdapter,
              ...args
            ) {
              if (!failedOnce) {
                failedOnce = true;
                throw Object.assign(
                  new Error(
                    'could not serialize access due to concurrent update',
                  ),
                  { code: '40001' },
                );
              }
              return insertOrig.apply(this, args);
            });
          return withMedia(() =>
            makeService().createLegacyCategory('Fresh Finds'),
          );
        },
        () => seed(),
      );
    });

    const updateLegacyCategoryMetadata = {
      service: 'CategoryIntegrityService',
      method: 'updateLegacyCategoryMetadata',
    };

    function update(
      id: Types.ObjectId | string,
      change: { name?: string; image?: string; banner?: string },
      options: ServiceOptions = {},
    ) {
      return withMedia(() =>
        makeService(options).updateLegacyCategoryMetadata(String(id), change),
      );
    }

    it('records an invalid category id', async () => {
      await replay(
        '25-update-invalid-id',
        { ...updateLegacyCategoryMetadata, args: ['not-an-id', {}] },
        () => update('not-an-id', {}),
        () => seed(renameGuardRows()),
      );
    });

    it('records a blank rename', async () => {
      await replay(
        '26-update-blank-name',
        {
          ...updateLegacyCategoryMetadata,
          args: [TRAVEL_ID.toHexString(), { name: ' ' }],
        },
        () => update(TRAVEL_ID, { name: ' ' }),
        () => seed(renameGuardRows()),
      );
    });

    it('records an update before the integrity migration is ready', async () => {
      await replay(
        '27-update-not-ready',
        {
          ...updateLegacyCategoryMetadata,
          args: [TRAVEL_ID.toHexString(), { name: 'Trips' }],
          fence: 'cold, with no migration marker',
        },
        () => update(TRAVEL_ID, { name: 'Trips' }, { fence: makeFence() }),
        () => seed({ ...renameGuardRows(), latch: 'absent' }),
      );
    });

    it('records a missing category', async () => {
      await replay(
        '28-update-missing-category',
        {
          ...updateLegacyCategoryMetadata,
          args: [MISSING_ID.toHexString(), { name: 'X' }],
        },
        () => update(MISSING_ID, { name: 'X' }),
        () => seed(renameGuardRows()),
      );
    });

    it('records a retired category', async () => {
      await replay(
        '29-update-retired-category',
        {
          ...updateLegacyCategoryMetadata,
          args: [RETIRED_ID.toHexString(), { name: 'Back Again' }],
        },
        () => update(RETIRED_ID, { name: 'Back Again' }),
        () => seed(renameGuardRows()),
      );
    });

    it('records a legacy row with no lifecycle status as not found', async () => {
      await replay(
        '30-update-legacy-row-without-lifecycle-status',
        {
          ...updateLegacyCategoryMetadata,
          args: [NO_LIFECYCLE_ID.toHexString(), { name: 'Lifecycle Less' }],
        },
        () => update(NO_LIFECYCLE_ID, { name: 'Lifecycle Less' }),
        () =>
          seed({
            categories: [
              {
                _id: NO_LIFECYCLE_ID,
                name: 'No Lifecycle',
                name_normalized: 'no lifecycle',
                revision: 1,
              },
            ],
          }),
      );
    });

    it('records a rename to a name another category holds', async () => {
      await replay(
        '31-update-rename-taken-by-another-category',
        {
          ...updateLegacyCategoryMetadata,
          args: [TRAVEL_ID.toHexString(), { name: 'food' }],
        },
        () => update(TRAVEL_ID, { name: 'food' }),
        () => seed(renameGuardRows()),
      );
    });

    it('records a rename to a tombstoned alias', async () => {
      await replay(
        '32-update-rename-tombstoned-alias',
        {
          ...updateLegacyCategoryMetadata,
          args: [TRAVEL_ID.toHexString(), { name: 'Old Deals' }],
        },
        () => update(TRAVEL_ID, { name: 'Old Deals' }),
        () => seed(renameGuardRows()),
      );
    });

    it('records a rename to an inactive alias', async () => {
      await replay(
        '33-update-rename-inactive-alias',
        {
          ...updateLegacyCategoryMetadata,
          args: [TRAVEL_ID.toHexString(), { name: 'Paused' }],
        },
        () => update(TRAVEL_ID, { name: 'Paused' }),
        () => seed(renameGuardRows()),
      );
    });

    it('records a rename to an alias another category holds', async () => {
      await replay(
        '34-update-rename-alias-of-another-category',
        {
          ...updateLegacyCategoryMetadata,
          args: [TRAVEL_ID.toHexString(), { name: 'Snacks' }],
        },
        () => update(TRAVEL_ID, { name: 'Snacks' }),
        () => seed(renameGuardRows()),
      );
    });

    it('records a rename', async () => {
      await replay(
        '35-update-rename',
        {
          ...updateLegacyCategoryMetadata,
          args: [TRAVEL_ID.toHexString(), { name: '  Trips   Abroad ' }],
        },
        () => update(TRAVEL_ID, { name: '  Trips   Abroad ' }),
        () => seed(renameGuardRows()),
      );
    });

    it('records a rename to an alias the category already holds', async () => {
      await replay(
        '36-update-rename-to-own-retained-alias',
        {
          ...updateLegacyCategoryMetadata,
          args: [TRAVEL_ID.toHexString(), { name: 'Holidays' }],
        },
        () => update(TRAVEL_ID, { name: 'Holidays' }),
        () => seed(renameGuardRows()),
      );
    });

    it('records an empty change, which bumps the revision only', async () => {
      await replay(
        '37-update-empty-change-bumps-revision',
        {
          ...updateLegacyCategoryMetadata,
          args: [TRAVEL_ID.toHexString(), {}],
        },
        () => update(TRAVEL_ID, {}),
        () => seed(renameGuardRows()),
      );
    });

    it('records an image replacing a legacy image, its cleanup left pending', async () => {
      await replay(
        '38-update-image-replaces-legacy-image-cleanup-pending',
        {
          ...updateLegacyCategoryMetadata,
          args: [TRAVEL_ID.toHexString(), { image: NEW_ICON }],
        },
        () => update(TRAVEL_ID, { image: NEW_ICON }),
        () => seed(renameGuardRows()),
      );
    });

    it('records a banner replacing a legacy banner', async () => {
      await replay(
        '39-update-banner-replaces-legacy-banner',
        {
          ...updateLegacyCategoryMetadata,
          args: [TRAVEL_ID.toHexString(), { banner: NEW_BANNER }],
        },
        () => update(TRAVEL_ID, { banner: NEW_BANNER }),
        () => seed(renameGuardRows()),
      );
    });

    it('records one url given as image and banner, touched once', async () => {
      await replay(
        '40-update-image-and-banner-one-url-touched-once',
        {
          ...updateLegacyCategoryMetadata,
          args: [
            TRAVEL_ID.toHexString(),
            { name: 'Trips', image: NEW_ICON, banner: NEW_ICON },
          ],
        },
        () =>
          update(TRAVEL_ID, {
            name: 'Trips',
            image: NEW_ICON,
            banner: NEW_ICON,
          }),
        () => seed(renameGuardRows()),
      );
    });

    it('records an image cleared to empty text', async () => {
      await replay(
        '41-update-image-cleared-to-empty',
        {
          ...updateLegacyCategoryMetadata,
          args: [TRAVEL_ID.toHexString(), { image: '' }],
        },
        () => update(TRAVEL_ID, { image: '' }),
        () => seed(renameGuardRows()),
      );
    });

    it('records the same image text replacing only its asset', async () => {
      const asset = ownedAsset('asset-only.png');
      await replay(
        '42-update-same-image-replaces-only-the-asset',
        {
          ...updateLegacyCategoryMetadata,
          args: [TRAVEL_ID.toHexString(), { image: OLD_ICON }],
        },
        () => update(TRAVEL_ID, { image: OLD_ICON }),
        () =>
          seed({
            ...renameGuardRows(),
            categories: [{ ...TRAVEL, image_asset: asset }],
          }),
      );
    });

    it('records an image replacing a command-owned asset', async () => {
      const asset = ownedAsset('owned-icon.png');
      await replay(
        '43-update-image-replaces-command-owned-asset',
        {
          ...updateLegacyCategoryMetadata,
          args: [TRAVEL_ID.toHexString(), { image: NEW_ICON }],
        },
        () => update(TRAVEL_ID, { image: NEW_ICON }),
        () =>
          seed({
            ...renameGuardRows(),
            categories: [
              { ...TRAVEL, image: asset.url as string, image_asset: asset },
            ],
          }),
      );
    });

    it('records a tracked media url touched in the update', async () => {
      await replay(
        '44-update-tracked-media-url-is-touched',
        {
          ...updateLegacyCategoryMetadata,
          args: [TRAVEL_ID.toHexString(), { banner: NEW_BANNER }],
        },
        () => update(TRAVEL_ID, { banner: NEW_BANNER }),
        () =>
          seed({
            ...renameGuardRows(),
            registry: [registryRow(51, NEW_BANNER, 'active')],
          }),
      );
    });

    it('records the registry refusing a url it is deleting', async () => {
      await replay(
        '45-update-registry-refuses-a-deleting-url',
        {
          ...updateLegacyCategoryMetadata,
          args: [
            TRAVEL_ID.toHexString(),
            { name: 'Trips', banner: NEW_BANNER },
          ],
        },
        () => update(TRAVEL_ID, { name: 'Trips', banner: NEW_BANNER }),
        () =>
          seed({
            ...renameGuardRows(),
            registry: [registryRow(52, NEW_BANNER, 'deleting')],
          }),
      );
    });

    it('records a replaced asset the cleanup journal cannot hold', async () => {
      await replay(
        '46-update-journal-not-persisted',
        {
          ...updateLegacyCategoryMetadata,
          args: [TRAVEL_ID.toHexString(), { image: NEW_ICON }],
        },
        () => update(TRAVEL_ID, { image: NEW_ICON }),
        () =>
          seed({
            ...renameGuardRows(),
            categories: [
              {
                ...Object.fromEntries(
                  Object.entries(TRAVEL).filter(([k]) => k !== 'image'),
                ),
                image_asset: {
                  provider: 'legacy-unverified',
                  url: 'https://media.example/categories/unverified.png',
                },
              },
            ],
          }),
      );
    });

    it('records the cleanup after commit failing', async () => {
      await replay(
        '47-update-postcommit-cleanup-fails',
        {
          ...updateLegacyCategoryMetadata,
          args: [TRAVEL_ID.toHexString(), { image: NEW_ICON }],
          cleanup: 'fails once after the commit',
        },
        () => update(TRAVEL_ID, { image: NEW_ICON }, { cleanupFails: true }),
        () => seed(renameGuardRows()),
      );
    });

    it('records a legacy row with no revision', async () => {
      await replay(
        '48-update-legacy-row-without-revision',
        {
          ...updateLegacyCategoryMetadata,
          args: [NO_REVISION_ID.toHexString(), { name: 'Revision Less' }],
        },
        () => update(NO_REVISION_ID, { name: 'Revision Less' }),
        () =>
          seed({
            categories: [
              {
                _id: NO_REVISION_ID,
                name: 'No Revision',
                name_normalized: 'no revision',
                lifecycle_status: 'active',
              },
            ],
          }),
      );
    });

    it('records a revision stored as text, which its compare-and-set misses', async () => {
      await replay(
        '49-update-revision-stored-as-text-conflicts',
        {
          ...updateLegacyCategoryMetadata,
          args: [
            TEXT_REVISION_ID.toHexString(),
            { name: 'Text Revision Renamed' },
          ],
        },
        () => update(TEXT_REVISION_ID, { name: 'Text Revision Renamed' }),
        () =>
          seed({
            categories: [
              category(TEXT_REVISION_ID, {
                name: 'Text Revision',
                name_normalized: 'text revision',
                revision: '3',
              }),
            ],
          }),
      );
    });

    it('records the category write refused', async () => {
      await replay(
        '50-update-category-write-refused',
        {
          ...updateLegacyCategoryMetadata,
          args: [
            TRAVEL_ID.toHexString(),
            { name: 'Blocked Rename', banner: NEW_BANNER },
          ],
        },
        () => update(TRAVEL_ID, { name: 'Blocked Rename', banner: NEW_BANNER }),
        async () => {
          await seed({
            ...renameGuardRows(),
            registry: [registryRow(53, NEW_BANNER, 'active')],
          });
          await setTriggerRefusal('categories', 'name', 'Blocked Rename');
        },
      );
    });

    it('records the rename alias reservation refused after the category write', async () => {
      await replay(
        '51-update-alias-upsert-refused',
        {
          ...updateLegacyCategoryMetadata,
          args: [
            TRAVEL_ID.toHexString(),
            { name: 'Blocked Alias', image: NEW_ICON },
          ],
        },
        () => update(TRAVEL_ID, { name: 'Blocked Alias', image: NEW_ICON }),
        async () => {
          await seed(renameGuardRows());
          await setTriggerRefusal(
            'policy_category_sources',
            'source_key',
            'blocked alias',
          );
        },
      );
    });

    it('records the cleanup journal write refused after the category write', async () => {
      await replay(
        '52-update-journal-write-refused',
        {
          ...updateLegacyCategoryMetadata,
          args: [TRAVEL_ID.toHexString(), { image: NEW_ICON }],
        },
        () => update(TRAVEL_ID, { image: NEW_ICON }),
        async () => {
          await seed(renameGuardRows());
          await setTriggerRefusal(
            'policy_media_cleanup',
            'reason',
            'legacy-category-replaced',
          );
        },
      );
    });

    it('records the raw duplicate when a legacy row holds the new display name', async () => {
      await replay(
        '53-update-raw-duplicate-on-legacy-name',
        {
          ...updateLegacyCategoryMetadata,
          args: [TRAVEL_ID.toHexString(), { name: 'Gadgets' }],
        },
        () => update(TRAVEL_ID, { name: 'Gadgets' }),
        () =>
          seed({
            ...renameGuardRows(),
            categories: [
              ...renameGuardRows().categories,
              category(GADGETS_ID, { name: 'Gadgets' }),
            ],
          }),
      );
    });

    it('records a write conflict on the category: the update runs again', async () => {
      await replay(
        '54-update-write-conflict-runs-again',
        {
          ...updateLegacyCategoryMetadata,
          args: [TRAVEL_ID.toHexString(), { name: 'Trips' }],
          interleaved:
            'another writer sets the icon after the update reads the category',
        },
        () => {
          afterFirstAdapterCall('activeCategory', async () => {
            await pool.query(
              `UPDATE "${schema}".categories SET icon_key = 'travel', icon_key_kind = 'enum' WHERE id = $1`,
              [TRAVEL_ID.toHexString()],
            );
          });
          const updateOrig =
            PostgresCategoryIntegrityAdapter.prototype.updateCategoryMetadata;
          let failedOnce = false;
          jest
            .spyOn(
              PostgresCategoryIntegrityAdapter.prototype,
              'updateCategoryMetadata',
            )
            .mockImplementation(async function (
              this: PostgresCategoryIntegrityAdapter,
              ...args
            ) {
              if (!failedOnce) {
                failedOnce = true;
                throw Object.assign(
                  new Error(
                    'could not serialize access due to concurrent update',
                  ),
                  { code: '40001' },
                );
              }
              return updateOrig.apply(this, args);
            });
          return update(TRAVEL_ID, { name: 'Trips' });
        },
        () => seed(renameGuardRows()),
      );
    });

    it('records a banner replacing a command-owned banner asset', async () => {
      const asset = ownedAsset('owned-banner.png');
      await replay(
        '55-update-banner-replaces-command-owned-banner-asset',
        {
          ...updateLegacyCategoryMetadata,
          args: [TRAVEL_ID.toHexString(), { banner: NEW_BANNER }],
        },
        () => update(TRAVEL_ID, { banner: NEW_BANNER }),
        () =>
          seed({
            ...renameGuardRows(),
            categories: [{ ...TRAVEL, banner_asset: asset }],
          }),
      );
    });

    it("records a rename to the category's own tombstoned alias, which only the tombstone guard refuses", async () => {
      await replay(
        '56-update-rename-own-tombstoned-alias',
        {
          ...updateLegacyCategoryMetadata,
          args: [TRAVEL_ID.toHexString(), { name: 'Buried' }],
        },
        () => update(TRAVEL_ID, { name: 'Buried' }),
        () =>
          seed({
            ...renameGuardRows(),
            sources: [
              ...renameGuardRows().sources,
              source(39, TRAVEL_ID, 'legacy', 'buried', { tombstoned: true }),
            ],
          }),
      );
    });

    it("records a rename to the category's own inactive alias, which only the inactive guard refuses", async () => {
      await replay(
        '57-update-rename-own-inactive-alias',
        {
          ...updateLegacyCategoryMetadata,
          args: [TRAVEL_ID.toHexString(), { name: 'Dormant' }],
        },
        () => update(TRAVEL_ID, { name: 'Dormant' }),
        () =>
          seed({
            ...renameGuardRows(),
            sources: [
              ...renameGuardRows().sources,
              source(40, TRAVEL_ID, 'policy-admin', 'dormant', {
                active: false,
              }),
            ],
          }),
      );
    });
  },
);
