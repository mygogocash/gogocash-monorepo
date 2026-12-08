import path from 'node:path';

import { ConflictException, HttpException } from '@nestjs/common';
import { Types } from 'mongoose';
import type { Pool } from 'pg';

import { pgSql, toPgExecutor } from 'src/data-access/postgres/pg-sql';
import {
  postgresExecutorOf,
  PostgresTransactionAdapter,
} from 'src/data-access/postgres/transaction.postgres.adapter';
import type { TransactionToken } from 'src/data-access/transaction.port';

import { PostgresCategoryIntegrityAdapter } from './category-integrity.postgres.adapter';
import {
  CategoryIntegrityService,
  type CategoryAssignment,
} from './category-integrity.service';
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
  '../test-support/recorded/category-integrity/assignment',
);

// Legacy Mongo ClientSession bridge steps (no TransactionToken variant exists):
// - 01..14: reserveLegacyCategoryRenameInSession
// - 15..34: policyCategoryAssignmentInSession
// - 74..94: withInvolveCategoryAssignment (still calls mongoSessionOf(tx))
const NOT_POSTGRES: readonly string[] = [
  '01-rename-invalid-category-id.json',
  '02-rename-blank-name.json',
  '03-rename-reserves-a-new-alias.json',
  '04-rename-own-legacy-alias-held.json',
  '05-rename-own-alias-from-another-source.json',
  '06-rename-name-another-category-holds.json',
  '07-rename-tombstoned-alias.json',
  '08-rename-inactive-alias.json',
  '09-rename-alias-another-category-holds.json',
  '10-rename-own-tombstoned-alias.json',
  '11-rename-own-inactive-alias.json',
  '12-rename-caller-aborts-after-the-reservation.json',
  '13-rename-alias-write-refused.json',
  '14-rename-session-with-no-transaction.json',
  '15-in-session-invalid-policy-category-id.json',
  '16-in-session-custom-with-no-raw-category.json',
  '17-in-session-no-id-and-no-raw-category.json',
  '18-in-session-mapped-and-its-own-name.json',
  '19-in-session-mapped-and-a-retained-alias-of-it.json',
  '20-in-session-mapped-and-another-active-category-name.json',
  '21-in-session-mapped-and-a-retained-alias-of-another-category.json',
  '22-in-session-mapped-and-a-tombstoned-raw-category.json',
  '23-in-session-mapped-and-an-unknown-raw-category.json',
  '24-in-session-mapped-category-retired.json',
  '25-in-session-mapped-category-missing.json',
  '26-in-session-custom-and-an-active-category-name.json',
  '27-in-session-blank-and-a-retired-category-name.json',
  '28-in-session-blank-and-an-alias-of-a-retired-category.json',
  '29-in-session-mapped-with-no-raw-category.json',
  '30-in-session-blank-and-an-inactive-alias-name.json',
  '31-in-session-mapped-legacy-row-with-a-display-name-only.json',
  '32-in-session-mapped-category-with-no-revision.json',
  '33-in-session-session-with-no-transaction.json',
  '34-in-session-touch-refused.json',
  '74-involve-blank-delegates-to-the-integrity-mutation.json',
  '75-involve-blank-not-ready.json',
  '76-involve-not-ready.json',
  '77-involve-global-tombstone.json',
  '78-involve-retained-alias-of-an-active-category.json',
  '79-involve-retained-alias-of-a-retired-category.json',
  '80-involve-existing-retired-category-with-no-alias.json',
  '81-involve-existing-active-category-with-no-alias.json',
  '82-involve-existing-category-with-no-revision.json',
  '83-involve-new-category.json',
  '84-involve-legacy-row-holds-the-display-name.json',
  '85-involve-retired-category-whose-involve-alias-is-held.json',
  '86-involve-active-category-whose-legacy-alias-is-inactive.json',
  '87-involve-writer-refuses.json',
  '88-involve-writer-raw-duplicate.json',
  '89-involve-blank-writer-raw-duplicate.json',
  '90-involve-write-conflict-runs-again.json',
  '91-involve-alias-tombstones-refused.json',
  '92-involve-category-create-refused.json',
  '93-involve-alias-reservation-refused.json',
  '94-involve-tombstone-reservation-refused.json',
];

const RECORDED_AT = new Date('2026-11-20T05:00:00.000Z');

function fixed(serial: number): Types.ObjectId {
  return new Types.ObjectId(
    `6462900000000000000${String(serial).padStart(5, '0')}`,
  );
}

const STATE_ID = fixed(1);
const TRAVEL_ID = fixed(11);
const FOOD_ID = fixed(12);
const RETIRED_ID = fixed(13);
const UNREVISED_ID = fixed(14);
const TEXT_REVISION_ID = fixed(15);
const ZERO_REVISION_ID = fixed(16);
const NO_LIFECYCLE_ID = fixed(17);
const FRACTION_REVISION_ID = fixed(19);
const ELECTRONICS_ID = fixed(20);
const VINTAGE_ID = fixed(33);
const GONE_ID = fixed(31);
const GONE_TWO_ID = fixed(32);
const MISSING_ID = fixed(99);
const WRITER_OFFER_ID = fixed(90);

function withoutField(row: PolicyRow, field: string): PolicyRow {
  return Object.fromEntries(
    Object.entries(row).filter(([key]) => key !== field),
  );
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

const TRAVEL = category(TRAVEL_ID, {
  name: 'Travel Deals',
  name_normalized: 'travel deals',
  revision: 3,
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
});
const ELECTRONICS = category(ELECTRONICS_ID, {
  name: 'Electronics',
  name_normalized: 'electronics',
  revision: 6,
});
const VINTAGE = category(VINTAGE_ID, { name: 'Vintage' });

const WRITER_OFFER: PolicyRow = {
  _id: WRITER_OFFER_ID,
  source: 'recorded',
  offer_id: 90,
  merchant_id: 90,
  offer_name: 'Recorded offer 90',
  categories: 'Old Travel',
  createdAt: RECORDED_AT,
  updatedAt: RECORDED_AT,
};

function assignmentRows(): {
  categories: PolicyRow[];
  sources: PolicyRow[];
  offers: PolicyRow[];
} {
  return {
    categories: [TRAVEL, FOOD, RETIRED, ELECTRONICS, VINTAGE],
    sources: [
      source(21, TRAVEL_ID, 'legacy', 'travel deals'),
      source(22, FOOD_ID, 'legacy', 'food'),
      source(23, TRAVEL_ID, 'policy-admin', 'old travel'),
      source(24, FOOD_ID, 'involve', 'snacks'),
      source(25, GONE_ID, 'legacy', 'old deals', {
        active: false,
        tombstoned: true,
      }),
      source(26, GONE_TWO_ID, 'policy-admin', 'paused', { active: false }),
      source(27, RETIRED_ID, 'involve', 'retired picks'),
    ],
    offers: [WRITER_OFFER],
  };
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

const STORE_ERROR_STEPS = new Set([
  '55-assign-writer-raw-duplicate',
  '56-assign-writer-write-refused',
  '58-assign-touch-refused',
  '71-content-writer-raw-duplicate',
  '73-content-compare-and-set-refused',
]);

function normalizeAssignmentOutput(value: unknown, name: string): unknown {
  if (
    value &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    'result' in value &&
    STORE_ERROR_STEPS.has(name)
  ) {
    const top = value as { result?: { ok?: unknown }; caller?: unknown };
    if (top.result?.ok === false) {
      return { result: { ok: false, storeError: true }, caller: top.caller };
    }
  }
  return value;
}

describePgPolicyRecorded(
  'category integrity assignment, PG19 recorded parity (#6462 Part 9)',
  () => {
    jest.setTimeout(120_000);
    const schema = 'public';
    let pool: Pool;
    let closeDb: () => Promise<void>;
    let tx: PostgresTransactionAdapter;
    let warmFence: PolicyIntegrityFenceService;
    const callerCalls: unknown[] = [];

    const replay = pgPolicyRecordedServiceCalls(RECORDINGS_DIR, {
      normalizeOutput: (output, name) =>
        normalizeAssignmentOutput(output, name),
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

    async function setOfferTriggerRefusal(): Promise<void> {
      await pool.query(
        `DROP TRIGGER IF EXISTS "offers_recorded_refuse_trg" ON "${schema}".offers`,
      );
      await pool.query(`
        CREATE OR REPLACE FUNCTION "${schema}"."offers_recorded_refuse_fn"()
        RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN
          RAISE EXCEPTION 'validator refused offer write';
        END;
        $$;
      `);
      await pool.query(`
        CREATE TRIGGER "offers_recorded_refuse_trg"
        BEFORE INSERT OR UPDATE ON "${schema}".offers
        FOR EACH ROW EXECUTE FUNCTION "${schema}"."offers_recorded_refuse_fn"();
      `);
    }

    async function setCategoryRevisionRefusal(revision: number): Promise<void> {
      await pool.query(
        `DROP TRIGGER IF EXISTS "categories_recorded_rev_refuse_trg" ON "${schema}".categories`,
      );
      await pool.query(`
        CREATE OR REPLACE FUNCTION "${schema}"."categories_recorded_rev_refuse_fn"()
        RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN
          IF NEW.revision = ${revision} THEN
            RAISE EXCEPTION 'validator refused revision %', NEW.revision;
          END IF;
          RETURN NEW;
        END;
        $$;
      `);
      await pool.query(`
        CREATE TRIGGER "categories_recorded_rev_refuse_trg"
        BEFORE INSERT OR UPDATE ON "${schema}".categories
        FOR EACH ROW EXECUTE FUNCTION "${schema}"."categories_recorded_rev_refuse_fn"();
      `);
    }

    async function clearTriggers(): Promise<void> {
      await pool.query(
        `DROP TRIGGER IF EXISTS "offers_recorded_refuse_trg" ON "${schema}".offers`,
      );
      await pool.query(
        `DROP TRIGGER IF EXISTS "categories_recorded_rev_refuse_trg" ON "${schema}".categories`,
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
        offers?: PolicyRow[];
        policies?: PolicyRow[];
      } = {},
    ): Promise<void> {
      callerCalls.length = 0;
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
      for (const row of rows.offers ?? []) {
        await pool.query(
          `
          INSERT INTO "${schema}".offers (
            id, offer_id, merchant_id, provider_offer_id, provider_merchant_id,
            offer_name, categories, source, created_at, updated_at
          ) VALUES (
            $1, $2, $3, $4, $5, $6, $7, $8, $9::timestamptz, $10::timestamptz
          )
          `,
          [
            (row._id as Types.ObjectId).toHexString(),
            row.offer_id,
            row.merchant_id,
            String(row.offer_id),
            String(row.merchant_id),
            row.offer_name ?? null,
            row.categories ?? null,
            row.source ?? 'recorded',
            RECORDED_AT.toISOString(),
            RECORDED_AT.toISOString(),
          ],
        );
      }
      for (const row of rows.policies ?? []) {
        await insertPgPolicy(pool, schema, row);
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
          'category-integrity/assignment',
          NOT_POSTGRES,
        );
      } finally {
        if (closeDb) await closeDb();
      }
    });

    async function observed(run: () => Promise<unknown>): Promise<unknown> {
      const result = await settled(run);
      return { result, caller: callerCalls.splice(0) };
    }

    function sessionShape(token: TransactionToken | undefined): string {
      return token ? 'a session in a transaction' : 'no session';
    }

    type WriterPlan = {
      refuses?: boolean;
      duplicate?: boolean;
    };

    function assignmentWriter(plan: WriterPlan = {}) {
      return async (
        assignment: CategoryAssignment,
        token?: TransactionToken,
      ): Promise<unknown> => {
        callerCalls.push({
          call: 'writer',
          assignment,
          session: sessionShape(token),
        });
        const exec = token ? postgresExecutorOf(token) : toPgExecutor(pool);
        await exec.query(
          pgSql`UPDATE public.offers SET policy_category_id = ${assignment.policy_category_id ?? null}, categories_normalized = ${assignment.categories_normalized ?? null} WHERE id = ${WRITER_OFFER_ID.toHexString()}`,
        );
        if (plan.duplicate) {
          await exec.query(
            pgSql`
            INSERT INTO public.policy_category_sources (
              id, category_id, source, source_key, request_key,
              active, tombstoned, revision, created_at, updated_at
            ) VALUES (
              ${new Types.ObjectId().toHexString()}, ${TRAVEL_ID.toHexString()}, 'legacy', 'travel deals', 'the writer collides',
              true, false, 1, ${RECORDED_AT.toISOString()}::timestamptz, ${RECORDED_AT.toISOString()}::timestamptz
            )
            `,
          );
        }
        if (plan.refuses) {
          throw new ConflictException('the writer refuses');
        }
        return { written: assignment };
      };
    }

    function rawCategoryLoader(options: { fails?: boolean } = {}) {
      return async (token: TransactionToken): Promise<unknown> => {
        callerCalls.push({ call: 'loader', session: sessionShape(token) });
        const exec = postgresExecutorOf(token);
        const rows = await exec.query<{ categories: string | null }>(
          pgSql`SELECT categories FROM public.offers WHERE id = ${WRITER_OFFER_ID.toHexString()}`,
        );
        if (options.fails) throw new Error('the loader fails');
        return rows[0]?.categories;
      };
    }

    function policyWriter(plan: WriterPlan = {}) {
      return async (token: TransactionToken): Promise<unknown> => {
        callerCalls.push({ call: 'writer', session: sessionShape(token) });
        const exec = postgresExecutorOf(token);
        await exec.query(
          pgSql`
          INSERT INTO public.policies (id, category_id, terms, created_at, updated_at)
          VALUES (${new Types.ObjectId().toHexString()}, ${TRAVEL_ID.toHexString()}, ${JSON.stringify({ primary_locale: 'th', translations: { th: 'recorded policy' } })}::jsonb, ${RECORDED_AT.toISOString()}::timestamptz, ${RECORDED_AT.toISOString()}::timestamptz)
          ON CONFLICT (category_id) DO UPDATE SET terms = EXCLUDED.terms, updated_at = EXCLUDED.updated_at
          `,
        );
        if (plan.duplicate) {
          await exec.query(
            pgSql`
            INSERT INTO public.policies (id, category_id, terms, created_at, updated_at)
            VALUES (${new Types.ObjectId().toHexString()}, ${FOOD_ID.toHexString()}, ${JSON.stringify({ primary_locale: 'th', translations: { th: 'dup' } })}::jsonb, ${RECORDED_AT.toISOString()}::timestamptz, ${RECORDED_AT.toISOString()}::timestamptz)
            `,
          );
        }
        if (plan.refuses) {
          throw new ConflictException('the writer refuses');
        }
        return { saved: 'policy' };
      };
    }

    const withAssignment = {
      service: 'CategoryIntegrityService',
      method: 'withPolicyCategoryAssignment',
    };

    function assign(
      policyCategoryId: unknown,
      rawCategory: unknown,
      plan: WriterPlan = {},
      fence?: PolicyIntegrityFenceService,
    ) {
      return observed(() =>
        makeService(fence).withPolicyCategoryAssignmentWithTx(
          policyCategoryId,
          rawCategory,
          assignmentWriter(plan),
        ),
      );
    }

    it.each([
      ['35-assign-custom-bypass-with-no-raw-category', 'custom', '   '],
      ['36-assign-blank-bypass-with-no-raw-category', undefined, null],
    ])('records %s', async (name, policyCategoryId, rawCategory) => {
      await replay(
        name,
        { ...withAssignment, args: [policyCategoryId, rawCategory, 'writer'] },
        () => assign(policyCategoryId, rawCategory),
        () => seed(assignmentRows()),
      );
    });

    it('records an invalid policy category id', async () => {
      await replay(
        '37-assign-invalid-policy-category-id',
        { ...withAssignment, args: ['not-an-id', 'Food', 'writer'] },
        () => assign('not-an-id', 'Food'),
        () => seed(assignmentRows()),
      );
    });

    it('records an assignment before the integrity migration is ready', async () => {
      await replay(
        '38-assign-not-ready',
        {
          ...withAssignment,
          args: [TRAVEL_ID.toHexString(), 'Food', 'writer'],
          fence: 'cold, with no migration marker',
        },
        () => assign(String(TRAVEL_ID), 'Food', {}, makeFence()),
        () => seed({ ...assignmentRows(), latch: false }),
      );
    });

    it.each([
      ['39-assign-mapped-and-its-own-name', TRAVEL_ID, 'Travel Deals'],
      ['40-assign-mapped-and-a-retained-alias-of-it', TRAVEL_ID, 'Old  Travel'],
      [
        '41-assign-mapped-and-another-active-category-name',
        TRAVEL_ID,
        'electronics',
      ],
      [
        '42-assign-mapped-and-a-retained-alias-of-another-category',
        TRAVEL_ID,
        'Snacks',
      ],
      [
        '43-assign-mapped-and-a-tombstoned-raw-category',
        TRAVEL_ID,
        'Old Deals',
      ],
      ['44-assign-mapped-category-retired', RETIRED_ID, 'Food'],
      ['45-assign-custom-and-an-aliased-category-name', 'custom', 'Food'],
      ['46-assign-custom-and-an-unknown-raw-category', 'custom', 'Gizmos'],
      ['47-assign-mapped-with-no-raw-category', FOOD_ID, undefined],
      [
        '48-assign-blank-and-an-alias-of-a-retired-category',
        '',
        'Retired Picks',
      ],
      [
        '49-assign-mapped-legacy-row-with-a-display-name-only',
        VINTAGE_ID,
        'Vintage',
      ],
    ])('records %s', async (name, policyCategoryId, rawCategory) => {
      const mapped =
        policyCategoryId instanceof Types.ObjectId
          ? String(policyCategoryId)
          : policyCategoryId;
      await replay(
        name,
        { ...withAssignment, args: [mapped, rawCategory, 'writer'] },
        () => assign(mapped, rawCategory),
        () => seed(assignmentRows()),
      );
    });

    it('records the raw-category loader reading in the transaction, the direct id cleared', async () => {
      await replay(
        '50-assign-loader-reads-in-the-transaction',
        { ...withAssignment, args: ['', 'loader', 'writer'] },
        () =>
          observed(() =>
            makeService().withPolicyCategoryAssignmentWithTx(
              '',
              rawCategoryLoader(),
              assignmentWriter(),
            ),
          ),
        () => seed(assignmentRows()),
      );
    });

    it('records a loader that finds a blank category', async () => {
      await replay(
        '51-assign-loader-blank-raw-category',
        { ...withAssignment, args: ['', 'loader', 'writer'] },
        () =>
          observed(() =>
            makeService().withPolicyCategoryAssignmentWithTx(
              '',
              rawCategoryLoader(),
              assignmentWriter(),
            ),
          ),
        () =>
          seed({
            ...assignmentRows(),
            offers: [{ ...WRITER_OFFER, categories: '   ' }],
          }),
      );
    });

    it('records the loader beside a mapped category', async () => {
      await replay(
        '52-assign-loader-with-a-mapped-category',
        {
          ...withAssignment,
          args: [FOOD_ID.toHexString(), 'loader', 'writer'],
        },
        () =>
          observed(() =>
            makeService().withPolicyCategoryAssignmentWithTx(
              String(FOOD_ID),
              rawCategoryLoader(),
              assignmentWriter(),
            ),
          ),
        () => seed(assignmentRows()),
      );
    });

    it('records a loader that throws', async () => {
      await replay(
        '53-assign-loader-throws',
        {
          ...withAssignment,
          args: [TRAVEL_ID.toHexString(), 'loader', 'writer'],
        },
        () =>
          observed(() =>
            makeService().withPolicyCategoryAssignmentWithTx(
              String(TRAVEL_ID),
              rawCategoryLoader({ fails: true }),
              assignmentWriter(),
            ),
          ),
        () => seed(assignmentRows()),
      );
    });

    it('records a writer that refuses after its write: nothing stays', async () => {
      await replay(
        '54-assign-writer-refuses',
        {
          ...withAssignment,
          args: [TRAVEL_ID.toHexString(), 'Food', 'writer'],
          writer: 'throws its own 409 after its write',
        },
        () => assign(String(TRAVEL_ID), 'Food', { refuses: true }),
        () => seed(assignmentRows()),
      );
    });

    it("records the writer's own raw duplicate", async () => {
      await replay(
        '55-assign-writer-raw-duplicate',
        {
          ...withAssignment,
          args: [TRAVEL_ID.toHexString(), 'Food', 'writer'],
          writer: 'inserts an alias whose key is taken',
        },
        () => assign(String(TRAVEL_ID), 'Food', { duplicate: true }),
        () => seed(assignmentRows()),
      );
    });

    it("records the writer's write refused by the store", async () => {
      await replay(
        '56-assign-writer-write-refused',
        {
          ...withAssignment,
          args: [TRAVEL_ID.toHexString(), 'Food', 'writer'],
        },
        () => assign(String(TRAVEL_ID), 'Food'),
        async () => {
          await seed(assignmentRows());
          await setOfferTriggerRefusal();
        },
      );
    });

    it('records a write conflict on the mapped touch: the assignment runs again', async () => {
      await replay(
        '57-assign-write-conflict-runs-again',
        {
          ...withAssignment,
          args: [TRAVEL_ID.toHexString(), 'Food', 'writer'],
          interleaved:
            'another writer sets the icon after the epoch write, before the touch',
        },
        () => {
          const orig =
            PostgresCategoryIntegrityAdapter.prototype.touchActiveCategory;
          let failedOnce = false;
          jest
            .spyOn(
              PostgresCategoryIntegrityAdapter.prototype,
              'touchActiveCategory',
            )
            .mockImplementation(async function (
              this: PostgresCategoryIntegrityAdapter,
              ...args
            ) {
              if (!failedOnce) {
                failedOnce = true;
                await pool.query(
                  `UPDATE "${schema}".categories SET icon_key = 'travel', icon_key_kind = 'enum' WHERE id = $1`,
                  [TRAVEL_ID.toHexString()],
                );
                throw Object.assign(
                  new Error(
                    'could not serialize access due to concurrent update',
                  ),
                  { code: '40001' },
                );
              }
              return orig.apply(this, args);
            });
          return assign(String(TRAVEL_ID), 'Food');
        },
        () => seed(assignmentRows()),
      );
    });

    it('records the mapped touch refused by the store', async () => {
      await replay(
        '58-assign-touch-refused',
        {
          ...withAssignment,
          args: [TRAVEL_ID.toHexString(), 'Food', 'writer'],
        },
        () => assign(String(TRAVEL_ID), 'Food'),
        async () => {
          await seed(assignmentRows());
          await setCategoryRevisionRefusal(4);
        },
      );
    });

    const contentMutation = {
      service: 'CategoryIntegrityService',
      method: 'withPolicyContentMutation',
    };

    function content(
      id: Types.ObjectId | string,
      plan: WriterPlan = {},
      fence?: PolicyIntegrityFenceService,
    ) {
      return observed(() =>
        makeService(fence).withPolicyContentMutationWithTx(
          String(id),
          policyWriter(plan),
        ),
      );
    }

    function awkwardRevisionRows(): PolicyRow[] {
      return [
        withoutField(
          category(UNREVISED_ID, {
            name: 'Unrevised',
            name_normalized: 'unrevised',
          }),
          'revision',
        ),
        category(TEXT_REVISION_ID, {
          name: 'Text Revision',
          name_normalized: 'text revision',
          revision: '3',
        }),
        category(ZERO_REVISION_ID, {
          name: 'Zero',
          name_normalized: 'zero',
          revision: 0,
        }),
        category(FRACTION_REVISION_ID, {
          name: 'Fraction',
          name_normalized: 'fraction',
          revision: 2.5,
        }),
        withoutField(
          category(NO_LIFECYCLE_ID, {
            name: 'No Lifecycle',
            name_normalized: 'no lifecycle',
          }),
          'lifecycle_status',
        ),
      ];
    }

    function contentRows() {
      return {
        categories: [...assignmentRows().categories, ...awkwardRevisionRows()],
        policies: [
          {
            _id: fixed(81),
            category_id: FOOD_ID,
            terms: {
              primary_locale: 'th',
              translations: { th: 'food policy' },
            },
            createdAt: RECORDED_AT,
            updatedAt: RECORDED_AT,
          },
        ],
      };
    }

    it('records an invalid category id', async () => {
      await replay(
        '59-content-invalid-category-id',
        { ...contentMutation, args: ['not-an-id', 'writer'] },
        () => content('not-an-id'),
        () => seed(contentRows()),
      );
    });

    it('records a content mutation before the integrity migration is ready', async () => {
      await replay(
        '60-content-not-ready',
        {
          ...contentMutation,
          args: [TRAVEL_ID.toHexString(), 'writer'],
          fence: 'cold, with no migration marker',
        },
        () => content(TRAVEL_ID, {}, makeFence()),
        () => seed({ ...contentRows(), latch: false }),
      );
    });

    it.each([
      ['61-content-missing-category', MISSING_ID],
      ['62-content-retired-category', RETIRED_ID],
      ['63-content-row-with-no-lifecycle-status', NO_LIFECYCLE_ID],
      ['64-content-row-with-no-revision', UNREVISED_ID],
      ['65-content-revision-zero', ZERO_REVISION_ID],
      ['66-content-fractional-revision', FRACTION_REVISION_ID],
      ['67-content-revision-stored-as-text', TEXT_REVISION_ID],
      ['68-content-fences-and-writes', TRAVEL_ID],
    ])('records %s', async (name, id) => {
      await replay(
        name,
        { ...contentMutation, args: [id.toHexString(), 'writer'] },
        () => content(id),
        () => seed(contentRows()),
      );
    });

    it('records the revision changed after the read: the compare-and-set misses', async () => {
      await replay(
        '69-content-revision-changed-after-the-read',
        {
          ...contentMutation,
          args: [TRAVEL_ID.toHexString(), 'writer'],
          interleaved: 'another writer bumps the revision after the read',
        },
        () => {
          const orig =
            PostgresCategoryIntegrityAdapter.prototype.activeCategory;
          let bumped = false;
          jest
            .spyOn(PostgresCategoryIntegrityAdapter.prototype, 'activeCategory')
            .mockImplementation(async function (
              this: PostgresCategoryIntegrityAdapter,
              ...args
            ) {
              const res = await orig.apply(this, args);
              if (!bumped) {
                bumped = true;
                await pool.query(
                  `UPDATE "${schema}".categories SET revision = revision + 1 WHERE id = $1`,
                  [TRAVEL_ID.toHexString()],
                );
              }
              return res;
            });
          return content(TRAVEL_ID);
        },
        () => seed(contentRows()),
      );
    });

    it('records a writer that refuses after its write: nothing stays', async () => {
      await replay(
        '70-content-writer-refuses',
        {
          ...contentMutation,
          args: [TRAVEL_ID.toHexString(), 'writer'],
          writer: 'throws its own 409 after its write',
        },
        () => content(TRAVEL_ID, { refuses: true }),
        () => seed(contentRows()),
      );
    });

    it("records the writer's own raw duplicate", async () => {
      await replay(
        '71-content-writer-raw-duplicate',
        {
          ...contentMutation,
          args: [TRAVEL_ID.toHexString(), 'writer'],
          writer: 'inserts a policy for a category that has one',
        },
        () => content(TRAVEL_ID, { duplicate: true }),
        () => seed(contentRows()),
      );
    });

    it('records a write conflict on the compare-and-set: it runs again at the revision read before', async () => {
      await replay(
        '72-content-write-conflict-runs-again',
        {
          ...contentMutation,
          args: [TRAVEL_ID.toHexString(), 'writer'],
          interleaved:
            'another writer sets the icon after the epoch write, before the compare-and-set',
        },
        () => {
          const orig =
            PostgresCategoryIntegrityAdapter.prototype.bumpCategoryRevision;
          let failedOnce = false;
          jest
            .spyOn(
              PostgresCategoryIntegrityAdapter.prototype,
              'bumpCategoryRevision',
            )
            .mockImplementation(async function (
              this: PostgresCategoryIntegrityAdapter,
              ...args
            ) {
              if (!failedOnce) {
                failedOnce = true;
                await pool.query(
                  `UPDATE "${schema}".categories SET icon_key = 'travel', icon_key_kind = 'enum' WHERE id = $1`,
                  [TRAVEL_ID.toHexString()],
                );
                throw Object.assign(
                  new Error(
                    'could not serialize access due to concurrent update',
                  ),
                  { code: '40001' },
                );
              }
              return orig.apply(this, args);
            });
          return content(TRAVEL_ID);
        },
        () => seed(contentRows()),
      );
    });

    it('records the compare-and-set refused by the store', async () => {
      await replay(
        '73-content-compare-and-set-refused',
        { ...contentMutation, args: [TRAVEL_ID.toHexString(), 'writer'] },
        () => content(TRAVEL_ID),
        async () => {
          await seed(contentRows());
          await setCategoryRevisionRefusal(4);
        },
      );
    });
  },
);
