import { createHash } from 'node:crypto';
import path from 'node:path';

import { HttpException } from '@nestjs/common';
import { Types } from 'mongoose';
import type { Pool } from 'pg';

import { PostgresTransactionAdapter } from 'src/data-access/postgres/transaction.postgres.adapter';
import type { CommandOwnedStoredMediaAsset } from 'src/media/stored-media.service';

import { PostgresPolicyIntegrityFenceAdapter } from './policy-integrity-fence.postgres.adapter';
import { PolicyIntegrityFenceService } from './policy-integrity-fence.service';
import { PostgresPolicyMediaAssetRegistryAdapter } from './policy-media-asset-registry.postgres.adapter';
import { PolicyMediaAssetRegistryService } from './policy-media-asset-registry.service';
import { PostgresPolicyMediaCleanupAdapter } from './policy-media-cleanup.postgres.adapter';
import { PolicyMediaCleanupService } from './policy-media-cleanup.service';
import {
  POLICY_RECORDED_AT,
  assertAllPolicyStepsReplayed,
  bootPgPolicySchema,
  describePgPolicyRecorded,
  insertPgCategory,
  insertPgPolicyIntegrityState,
  insertPgPolicyMediaAssetRegistry,
  pgPolicyRecordedServiceCalls,
  withBrokenPgTable,
  type PolicyRow,
} from './testing/postgres-policy-recording-kit';

const RECORDINGS_DIR = path.join(
  __dirname,
  '../test-support/recorded/policy-media-cleanup',
);

// Steps 16 and 17 seed `payload_hash: 6462` as a BSON number; in PostgreSQL
// `policy_media_cleanup.payload_hash` is `text NOT NULL`, so non-string values
// cannot be stored.
const NOT_POSTGRES: readonly string[] = [
  '16-process-request-quarantine-fence-lost.json',
  '17-process-request-release-fence-lost.json',
];

function oid(serial: number): Types.ObjectId {
  return new Types.ObjectId(
    `6462400000000000000${String(serial).padStart(5, '0')}`,
  );
}

const STATE_ID = oid(1);
const CATEGORY_ID = oid(2);
const OFFER_ID = oid(3);
const BRAND_ID = oid(4);
const FIXED_IDS = new Set<string>(
  [STATE_ID, CATEGORY_ID, OFFER_ID, BRAND_ID].map((id) => id.toHexString()),
);

function fixed(serial: number): Types.ObjectId {
  const id = oid(serial);
  FIXED_IDS.add(id.toHexString());
  return id;
}

function ownedAsset(
  ownerKey: string,
  attempt: string,
  name: string,
  sha: string,
  folder = 'categories',
): CommandOwnedStoredMediaAsset {
  return {
    provider: 'r2',
    ownership: 'command-owned',
    owner_key: ownerKey,
    owner_attempt_token: attempt,
    url: `https://media.example/${folder}/${name}`,
    bucket: 'media',
    object_key: `${folder}/${ownerKey}/${attempt}/${sha}.png`,
    sha256: sha,
    original_name: name,
    content_type: 'image/png',
  };
}

const ASSET_A = ownedAsset('aggregate-a', 'attempt-a', 'a.png', 'a'.repeat(64));
const ASSET_B = ownedAsset('aggregate-a', 'attempt-a', 'b.png', 'b'.repeat(64));
const ASSET_OFFER = ownedAsset(
  'offer-write-1',
  'attempt-o',
  'offer.png',
  'e'.repeat(64),
  'brand-banners',
);
const LEGACY_URL = 'https://legacy.example/logo.png';

function legacyAssetFor(url: string) {
  const hash = createHash('sha256').update(url).digest('hex');
  return {
    provider: 'legacy-unverified',
    ownership: 'legacy-unverified',
    url,
    object_key: `legacy-reference/${hash}`,
    sha256: hash,
    original_name: `legacy-reference-${hash.slice(0, 16)}`,
  };
}

function cleanupRow(id: Types.ObjectId, overrides: PolicyRow = {}): PolicyRow {
  return {
    _id: id,
    owner_type: 'category',
    owner_id: CATEGORY_ID,
    category_id: CATEGORY_ID,
    request_key: 'cleanup-request-r',
    payload_hash: 'c'.repeat(64),
    attempt_token: 'cleanup-attempt-r',
    reason: 'replaced-after-commit',
    asset: ASSET_A,
    status: 'pending',
    attempts: 0,
    reconciliation_required: false,
    createdAt: POLICY_RECORDED_AT,
    updatedAt: POLICY_RECORDED_AT,
    ...overrides,
  };
}

function lifecycleCommand(
  id: Types.ObjectId,
  asset: CommandOwnedStoredMediaAsset,
  status: string,
): PolicyRow {
  return {
    _id: id,
    request_key: asset.owner_key,
    payload_hash: 'd'.repeat(64),
    category_id: CATEGORY_ID,
    operation: 'aggregate-save',
    status,
    attempt_token: asset.owner_attempt_token,
    attempts: 1,
    upload_state: 'confirmed',
    planned_asset: asset,
    createdAt: POLICY_RECORDED_AT,
    updatedAt: POLICY_RECORDED_AT,
  };
}

function mediaWriteCommand(
  id: Types.ObjectId,
  asset: CommandOwnedStoredMediaAsset,
  status: string,
): PolicyRow {
  return {
    _id: id,
    request_key: asset.owner_key,
    payload_hash: 'f'.repeat(64),
    owner_type: 'offer',
    owner_id: OFFER_ID,
    operation: 'offer-update',
    status,
    attempt_token: asset.owner_attempt_token,
    attempts: 1,
    planned_assets: [
      {
        role: 'logo',
        folder: 'brands',
        asset: { ...asset, object_key: `${asset.object_key}.decoy` },
        upload_state: 'confirmed',
      },
      {
        role: 'banner',
        folder: 'brand-banners',
        asset,
        upload_state: 'planned',
      },
    ],
    createdAt: POLICY_RECORDED_AT,
    updatedAt: POLICY_RECORDED_AT,
  };
}

function registryRow(
  id: Types.ObjectId,
  asset: CommandOwnedStoredMediaAsset,
): PolicyRow {
  return {
    _id: id,
    url_hash: createHash('sha256').update(asset.url).digest('hex'),
    url: asset.url,
    state: 'active',
    revision: 1,
    provider: 'r2',
    ownership: 'command-owned',
    owner_key: asset.owner_key,
    owner_attempt_token: asset.owner_attempt_token,
    bucket: asset.bucket,
    object_key: asset.object_key,
    content_sha256: asset.sha256,
    original_name: asset.original_name,
    content_type: asset.content_type,
    createdAt: POLICY_RECORDED_AT,
    updatedAt: POLICY_RECORDED_AT,
  };
}

const ASSET_W = ownedAsset(
  'offer-write-w',
  'attempt-w',
  'w.png',
  '1'.repeat(64),
  'brand-banners',
);
const ASSET_L = ownedAsset(
  'aggregate-save-l',
  'attempt-l',
  'l.png',
  '2'.repeat(64),
);

function compensatingMediaWrite(
  id: Types.ObjectId,
  assets: Array<PolicyRow>,
  overrides: PolicyRow = {},
): PolicyRow {
  return {
    _id: id,
    request_key: ASSET_W.owner_key,
    payload_hash: '3'.repeat(64),
    owner_type: 'offer',
    owner_id: OFFER_ID,
    operation: 'offer-update',
    status: 'compensating',
    attempt_token: ASSET_W.owner_attempt_token,
    compensation_token: 'compensation-w',
    lease_expires_at: new Date('2026-11-15T05:02:00.000Z'),
    attempts: 1,
    planned_assets: assets.map((asset, index) => ({
      role: index === 0 ? 'banner' : `banner-${index}`,
      folder: 'brand-banners',
      asset,
      upload_state: 'planned',
    })),
    last_error: 'The media write failed before its commit',
    createdAt: POLICY_RECORDED_AT,
    updatedAt: POLICY_RECORDED_AT,
    ...overrides,
  };
}

function compensatingLifecycle(
  id: Types.ObjectId,
  overrides: PolicyRow = {},
): PolicyRow {
  return {
    _id: id,
    request_key: ASSET_L.owner_key,
    payload_hash: '4'.repeat(64),
    category_id: CATEGORY_ID,
    operation: 'aggregate-save',
    status: 'compensating',
    attempt_token: ASSET_L.owner_attempt_token,
    compensation_token: 'compensation-l',
    compensation_claimed_at: POLICY_RECORDED_AT,
    lease_expires_at: new Date('2026-11-15T05:02:00.000Z'),
    attempts: 1,
    upload_state: 'confirmed',
    planned_asset: ASSET_L,
    last_error: 'The aggregate save failed before its commit',
    createdAt: POLICY_RECORDED_AT,
    updatedAt: POLICY_RECORDED_AT,
    ...overrides,
  };
}

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

const STORE_FAILURE_STEPS = new Set([
  '07-journal-store-failure',
  '20-process-request-store-failure',
  '25-retry-pending-store-failure',
  '36-compensate-media-write-store-failure',
  '46-compensate-lifecycle-store-failure',
]);

function normalizeCleanupOutput(value: unknown, name: string): unknown {
  if (STORE_FAILURE_STEPS.has(name)) {
    if (
      value &&
      typeof value === 'object' &&
      !Array.isArray(value) &&
      'result' in value
    ) {
      const top = value as { result?: { ok?: unknown }; media?: unknown };
      if (top.result?.ok === false) {
        return { result: { ok: false, storeError: true }, media: top.media };
      }
    }
    if (
      value &&
      typeof value === 'object' &&
      !Array.isArray(value) &&
      (value as { ok?: unknown }).ok === false
    ) {
      return { ok: false, storeError: true };
    }
  }
  if (typeof value === 'string') {
    return UUID_RE.test(value) ? '<random uuid>' : value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => normalizeCleanupOutput(item, name));
  }
  if (value === null || typeof value !== 'object') return value;
  const obj = value as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj)) {
    if (k === '__v') continue;
    if (
      k === '_id' &&
      typeof v === 'string' &&
      ((/^[0-9a-f]{24}$/.test(v) && !FIXED_IDS.has(v)) ||
        /^generated-\d+$/.test(v))
    ) {
      out[k] = 'generated';
      continue;
    }
    out[k] = normalizeCleanupOutput(v, name);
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

describePgPolicyRecorded(
  'policy media cleanup, PG19 recorded parity (#6462 Parts 4 & 5)',
  () => {
    jest.setTimeout(120_000);
    const schema = 'public';
    let pool: Pool;
    let closeDb: () => Promise<void>;
    let tx: PostgresTransactionAdapter;
    const mediaCalls: unknown[] = [];

    const replay = pgPolicyRecordedServiceCalls(RECORDINGS_DIR, {
      normalizeOutput: (output, name) => normalizeCleanupOutput(output, name),
    });

    function makeFence(): PolicyIntegrityFenceService {
      const adapter = new PostgresPolicyIntegrityFenceAdapter(pool);
      return new PolicyIntegrityFenceService(adapter, adapter as never, tx);
    }

    function makeService(
      options: {
        fence?: PolicyIntegrityFenceService;
        duringMediaDelete?: () => Promise<void>;
        afterOwnerProof?: () => Promise<void>;
        mediaFailure?: Error;
      } = {},
    ): PolicyMediaCleanupService {
      const registryAdapter = new PostgresPolicyMediaAssetRegistryAdapter(pool);
      const registry = new PolicyMediaAssetRegistryService(
        registryAdapter,
        registryAdapter as never,
      );
      const cleanupAdapter = new PostgresPolicyMediaCleanupAdapter(pool);
      const media = {
        deleteCommandOwnedStrict: async (asset: unknown, folder: unknown) => {
          mediaCalls.push({ asset, folder });
          if (options.duringMediaDelete) await options.duringMediaDelete();
          if (options.mediaFailure) throw options.mediaFailure;
        },
      };
      const service = new PolicyMediaCleanupService(
        media as never,
        registry,
        options.fence ?? makeFence(),
        cleanupAdapter,
        cleanupAdapter as never,
      );
      if (options.afterOwnerProof) {
        const orig = PostgresPolicyMediaCleanupAdapter.prototype.claimWorker;
        jest
          .spyOn(PostgresPolicyMediaCleanupAdapter.prototype, 'claimWorker')
          .mockImplementationOnce(async function (
            this: PostgresPolicyMediaCleanupAdapter,
            ...args
          ) {
            await options.afterOwnerProof!();
            return orig.apply(this, args);
          });
      }
      return service;
    }

    async function seed(rows: {
      cleanups?: PolicyRow[];
      lifecycles?: PolicyRow[];
      writeCommands?: PolicyRow[];
      registries?: PolicyRow[];
      referencing?: {
        categories?: PolicyRow[];
        offers?: PolicyRow[];
        brands?: PolicyRow[];
      };
    }): Promise<void> {
      mediaCalls.length = 0;
      for (const table of [
        'policy_media_cleanup',
        'policy_media_asset_registry',
        'policy_lifecycle_commands',
        'policy_media_write_commands',
        'brands',
        'offers',
        'categories',
        'policy_integrity_states',
      ]) {
        await pool.query(`DELETE FROM "${schema}"."${table}"`);
      }
      await insertPgPolicyIntegrityState(pool, schema, {
        _id: STATE_ID,
        key: 'category-integrity',
        status: 'ready',
        migration_version: 2,
        write_epoch: 0,
        createdAt: POLICY_RECORDED_AT,
        updatedAt: POLICY_RECORDED_AT,
      });

      for (const row of rows.cleanups ?? []) {
        await pool.query(
          `
          INSERT INTO "${schema}".policy_media_cleanup (
            id, owner_type, owner_id, category_id, request_key, payload_hash,
            attempt_token, reason, asset, status, attempts, worker_token,
            reconciliation_required, created_at, updated_at
          ) VALUES (
            $1, $2, $3, $4, $5, $6,
            $7, $8, $9::jsonb, $10, $11, $12,
            $13, $14::timestamptz, $15::timestamptz
          )
          `,
          [
            (row._id as Types.ObjectId).toHexString(),
            row.owner_type,
            (row.owner_id as Types.ObjectId).toHexString(),
            row.category_id
              ? (row.category_id as Types.ObjectId).toHexString()
              : null,
            row.request_key,
            row.payload_hash,
            row.attempt_token,
            row.reason,
            JSON.stringify(row.asset),
            row.status,
            row.attempts ?? 0,
            row.worker_token ?? null,
            row.reconciliation_required ?? false,
            POLICY_RECORDED_AT.toISOString(),
            POLICY_RECORDED_AT.toISOString(),
          ],
        );
      }

      for (const row of rows.lifecycles ?? []) {
        await pool.query(
          `
          INSERT INTO "${schema}".policy_lifecycle_commands (
            id, request_key, payload_hash, category_id, operation, status,
            attempt_token, compensation_token, compensation_claimed_at,
            lease_expires_at, attempts, upload_state, planned_asset,
            last_error, created_at, updated_at
          ) VALUES (
            $1, $2, $3, $4, $5, $6,
            $7, $8, $9::timestamptz,
            $10::timestamptz, $11, $12, $13::jsonb,
            $14, $15::timestamptz, $16::timestamptz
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
            row.compensation_token ?? null,
            row.compensation_claimed_at instanceof Date
              ? row.compensation_claimed_at.toISOString()
              : null,
            row.lease_expires_at instanceof Date
              ? row.lease_expires_at.toISOString()
              : null,
            row.attempts ?? 1,
            row.upload_state ?? null,
            row.planned_asset ? JSON.stringify(row.planned_asset) : null,
            row.last_error ?? null,
            POLICY_RECORDED_AT.toISOString(),
            POLICY_RECORDED_AT.toISOString(),
          ],
        );
      }

      for (const row of rows.writeCommands ?? []) {
        await pool.query(
          `
          INSERT INTO "${schema}".policy_media_write_commands (
            id, request_key, payload_hash, owner_type, owner_id, operation,
            status, attempt_token, compensation_token, lease_expires_at,
            attempts, planned_assets, last_error, created_at, updated_at
          ) VALUES (
            $1, $2, $3, $4, $5, $6,
            $7, $8, $9, $10::timestamptz,
            $11, $12::jsonb, $13, $14::timestamptz, $15::timestamptz
          )
          `,
          [
            (row._id as Types.ObjectId).toHexString(),
            row.request_key,
            row.payload_hash,
            row.owner_type,
            (row.owner_id as Types.ObjectId).toHexString(),
            row.operation,
            row.status,
            row.attempt_token,
            row.compensation_token ?? null,
            row.lease_expires_at instanceof Date
              ? row.lease_expires_at.toISOString()
              : null,
            row.attempts ?? 1,
            JSON.stringify(row.planned_assets ?? []),
            row.last_error ?? null,
            POLICY_RECORDED_AT.toISOString(),
            POLICY_RECORDED_AT.toISOString(),
          ],
        );
      }

      for (const row of rows.registries ?? []) {
        await insertPgPolicyMediaAssetRegistry(pool, schema, row);
      }

      for (const [idx, row] of (rows.referencing?.categories ?? []).entries()) {
        await insertPgCategory(pool, schema, {
          name: `RefCat ${idx + 1}`,
          lifecycle_status: 'active',
          revision: 1,
          ...row,
        });
      }

      for (const [idx, row] of (rows.referencing?.offers ?? []).entries()) {
        await pool.query(
          `
          INSERT INTO "${schema}".offers (
            id, offer_id, merchant_id, provider_offer_id, provider_merchant_id,
            logo, banner_mobile, source, created_at, updated_at
          ) VALUES (
            $1, $2, $3, $4, $5,
            $6, $7, 'recorded', $8::timestamptz, $8::timestamptz
          )
          `,
          [
            (row._id as Types.ObjectId).toHexString(),
            900 + idx,
            900 + idx,
            String(900 + idx),
            String(900 + idx),
            row.logo ?? null,
            row.banner_mobile ?? null,
            POLICY_RECORDED_AT.toISOString(),
          ],
        );
      }

      for (const [idx, row] of (rows.referencing?.brands ?? []).entries()) {
        await pool.query(
          `
          INSERT INTO "${schema}".brands (
            id, brand_name, logo_circle, logo_asset, created_at, updated_at
          ) VALUES (
            $1, $2, $3, $4::jsonb, $5::timestamptz, $5::timestamptz
          )
          `,
          [
            (row._id as Types.ObjectId).toHexString(),
            `RefBrand ${idx + 1}`,
            row.logo_circle ?? null,
            row.logo_asset ? JSON.stringify(row.logo_asset) : null,
            POLICY_RECORDED_AT.toISOString(),
          ],
        );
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
      await seed({});
    });

    afterEach(() => {
      jest.restoreAllMocks();
    });

    afterAll(async () => {
      jest.useRealTimers();
      try {
        assertAllPolicyStepsReplayed(
          replay.unreplayed,
          'policy-media-cleanup',
          NOT_POSTGRES,
        );
      } finally {
        if (closeDb) await closeDb();
      }
    });

    const journal = (method: string, extra: Record<string, unknown> = {}) => ({
      service: 'PolicyMediaCleanupService',
      method,
      ...extra,
    });

    const ownedInput = {
      owner_type: 'category' as const,
      owner_id: CATEGORY_ID,
      request_key: '  aggregate-cleanup-a  ',
      payload_hash: 'b'.repeat(64),
      attempt_token: 'aggregate-cleanup-attempt-a',
      reason: 'replaced-after-commit' as const,
      assets: [ASSET_B, ASSET_A],
    };

    it('records the command-owned journal in a caller session, and its replay', async () => {
      await replay(
        '01-journal-command-owned-in-caller-session',
        journal('journalCommandOwnedAssets', {
          session: 'caller transaction',
          assets: 2,
        }),
        () =>
          settled(() =>
            tx.run((token) =>
              makeService().journalCommandOwnedAssets(ownedInput, token),
            ),
          ),
        () => seed({}),
      );
      await replay(
        '02-journal-command-owned-replay-returns-stored-rows',
        journal('journalCommandOwnedAssets', {
          session: 'caller transaction',
          replay: true,
        }),
        () =>
          settled(() =>
            tx.run((token) =>
              makeService().journalCommandOwnedAssets(
                {
                  ...ownedInput,
                  owner_type: 'offer',
                  owner_id: OFFER_ID,
                },
                token,
              ),
            ),
          ),
      );
    });

    it('records the legacy replacement journal and the uncertain-upload journal', async () => {
      await replay(
        '03-journal-legacy-replacements-in-caller-session',
        journal('journalLegacyReplacements', { session: 'caller transaction' }),
        () =>
          settled(() =>
            tx.run((token) =>
              makeService().journalLegacyReplacements(
                {
                  owner_type: 'offer',
                  owner_id: OFFER_ID,
                  request_key: 'offer-cleanup-o',
                  attempt_token: 'offer-cleanup-attempt-o',
                  reason: 'offer-replaced',
                  references: [
                    `  ${LEGACY_URL}  `,
                    ASSET_OFFER,
                    LEGACY_URL,
                    '',
                    42,
                    null,
                    { url: 'https://legacy.example/not-owned.png' },
                    'https://legacy.example/another.png',
                  ],
                },
                token,
              ),
            ),
          ),
        () => seed({}),
      );
      await replay(
        '04-journal-uncertain-uploads-without-a-session',
        journal('journalUncertainUploads'),
        () =>
          settled(() =>
            makeService().journalUncertainUploads({
              owner_type: 'brand',
              owner_id: BRAND_ID,
              request_key: 'brand-upload-u',
              attempt_token: 'brand-upload-attempt-u',
              references: ['https://media.example/brands/uncertain.png'],
            }),
          ),
        () => seed({}),
      );
    });

    it('records refused journals: an invalid asset, an object key, and a broken store', async () => {
      await replay(
        '05-journal-invalid-command-owned-asset-aborts-the-caller',
        journal('journalCommandOwnedAssets', { asset: 'invalid sha256' }),
        () =>
          settled(() =>
            tx.run((token) =>
              makeService().journalCommandOwnedAssets(
                {
                  ...ownedInput,
                  assets: [ASSET_A, { ...ASSET_B, sha256: 'not-a-hash' }],
                },
                token,
              ),
            ),
          ),
        () => seed({}),
      );
      await replay(
        '06-journal-object-request-key-is-refused',
        journal('journalCommandOwnedAssets', { request_key: 'object' }),
        () =>
          settled(() =>
            tx.run((token) =>
              makeService().journalCommandOwnedAssets(
                {
                  ...ownedInput,
                  request_key: { $ne: null } as unknown as string,
                },
                token,
              ),
            ),
          ),
        () => seed({}),
      );
      await replay(
        '07-journal-store-failure',
        journal('journalUncertainUploads', { store: 'failing view' }),
        () =>
          withBrokenPgTable(
            pool,
            schema,
            'policy_media_cleanup',
            'id, owner_type, owner_id, category_id, request_key, payload_hash, attempt_token, reason, asset, status, attempts, worker_token, reconciliation_required, created_at, updated_at',
            () =>
              settled(() =>
                makeService().journalUncertainUploads({
                  owner_type: 'offer',
                  owner_id: OFFER_ID,
                  request_key: 'offer-upload-f',
                  attempt_token: 'offer-upload-attempt-f',
                  references: ['https://media.example/brands/failing.png'],
                }),
              ),
          ),
        () => seed({}),
      );
    });

    it('records one request: quarantines, a release, and the rows it must not read', async () => {
      const legacy = legacyAssetFor(LEGACY_URL);
      await replay(
        '10-process-request-quarantines-and-releases',
        journal('processRequest', { request_key: 'cleanup-request-r' }),
        () =>
          settled(() => makeService().processRequest(' cleanup-request-r ')),
        () =>
          seed({
            cleanups: [
              cleanupRow(fixed(101), {
                reason: 'offer-replaced',
                owner_type: 'offer',
                owner_id: OFFER_ID,
                category_id: undefined,
                asset: legacy,
              }),
              cleanupRow(fixed(102), {
                reason: 'content-delete',
                asset: {
                  provider: 'r2',
                  ownership: 'command-owned',
                  object_key: 'categories/invalid/object.png',
                },
              }),
              cleanupRow(fixed(103), { attempts: 2, worker_token: 'stale' }),
              cleanupRow(fixed(104), {
                status: 'deleted',
                attempt_token: 'cleanup-attempt-deleted',
              }),
              cleanupRow(fixed(105), {
                reconciliation_required: true,
                attempt_token: 'cleanup-attempt-held',
              }),
              cleanupRow(fixed(106), {
                reason: 'ambiguous-upload',
                asset: legacy,
              }),
              cleanupRow(fixed(107), {
                request_key: 'cleanup-request-other',
                asset: legacy,
              }),
            ],
          }),
      );
    });

    it('records the owner proofs: a lifecycle command, an abandoned one, a media write command, and none', async () => {
      await replay(
        '11-process-request-owner-proven-by-committed-lifecycle',
        journal('processRequest', { owner: 'committed lifecycle command' }),
        () => settled(() => makeService().processRequest('cleanup-request-r')),
        () =>
          seed({
            cleanups: [cleanupRow(fixed(111))],
            lifecycles: [lifecycleCommand(fixed(112), ASSET_A, 'committed')],
          }),
      );
      await replay(
        '12-process-request-precommit-owner-proven-by-compensating-lifecycle',
        journal('processRequest', { owner: 'compensating lifecycle command' }),
        () => settled(() => makeService().processRequest('cleanup-request-r')),
        () =>
          seed({
            cleanups: [cleanupRow(fixed(121), { reason: 'precommit-failure' })],
            lifecycles: [lifecycleCommand(fixed(122), ASSET_A, 'compensating')],
          }),
      );
      await replay(
        '13-process-request-precommit-owner-proven-by-failed-media-write',
        journal('processRequest', { owner: 'failed media write command' }),
        () => settled(() => makeService().processRequest('cleanup-request-r')),
        () =>
          seed({
            cleanups: [
              cleanupRow(fixed(131), {
                reason: 'precommit-failure',
                owner_type: 'offer',
                owner_id: OFFER_ID,
                category_id: undefined,
                asset: ASSET_OFFER,
              }),
            ],
            lifecycles: [
              lifecycleCommand(fixed(132), ASSET_OFFER, 'processing'),
            ],
            writeCommands: [
              mediaWriteCommand(fixed(133), ASSET_OFFER, 'failed'),
            ],
          }),
      );
      await replay(
        '14-process-request-precommit-not-proven-by-a-committed-owner',
        journal('processRequest', { owner: 'committed commands only' }),
        () => settled(() => makeService().processRequest('cleanup-request-r')),
        () =>
          seed({
            cleanups: [cleanupRow(fixed(141), { reason: 'precommit-failure' })],
            lifecycles: [lifecycleCommand(fixed(142), ASSET_A, 'committed')],
            writeCommands: [
              mediaWriteCommand(fixed(143), ASSET_A, 'committed'),
            ],
          }),
      );
    });

    it('records a full delete after the owner proof', async () => {
      await replay(
        '15-process-request-deletes-a-proven-tracked-asset',
        journal('processRequest', { registry: 'active, unreferenced' }),
        async () => {
          const result = await settled(() =>
            makeService().processRequest('cleanup-request-r'),
          );
          return { result, media: mediaCalls.splice(0) };
        },
        () =>
          seed({
            cleanups: [cleanupRow(fixed(151))],
            lifecycles: [lifecycleCommand(fixed(152), ASSET_A, 'committed')],
            registries: [registryRow(fixed(153), ASSET_A)],
          }),
      );
    });

    it('records refused reads: a blank key, a missing marker, and a broken store', async () => {
      await replay(
        '18-process-request-blank-key',
        journal('processRequest', { request_key: 'blank' }),
        () => settled(() => makeService().processRequest('   ')),
        () => seed({ cleanups: [cleanupRow(fixed(181))] }),
      );
      await replay(
        '19-process-request-marker-absent',
        journal('processRequest', { marker: 'absent' }),
        () =>
          settled(() =>
            makeService({ fence: makeFence() }).processRequest(
              'cleanup-request-r',
            ),
          ),
        async () => {
          await seed({ cleanups: [cleanupRow(fixed(191))] });
          await pool.query(`DELETE FROM "${schema}".policy_integrity_states`);
        },
      );
      await replay(
        '20-process-request-store-failure',
        journal('processRequest', { store: 'failing view' }),
        () =>
          withBrokenPgTable(
            pool,
            schema,
            'policy_media_cleanup',
            'id, owner_type, owner_id, category_id, request_key, payload_hash, attempt_token, reason, asset, status, attempts, worker_token, reconciliation_required, created_at, updated_at',
            () =>
              settled(() => makeService().processRequest('cleanup-request-r')),
          ),
        () => seed({ cleanups: [cleanupRow(fixed(201))] }),
      );
    });

    it('records the retry batch: its limit, the clamps, and a broken store', async () => {
      const legacy = legacyAssetFor(LEGACY_URL);
      const batch = () => [
        cleanupRow(fixed(211), { asset: legacy, reason: 'offer-replaced' }),
        cleanupRow(fixed(212), { status: 'deleted', asset: legacy }),
        cleanupRow(fixed(213), {
          asset: legacy,
          request_key: 'cleanup-request-s',
          reason: 'legacy-category-replaced',
        }),
        cleanupRow(fixed(214), {
          reconciliation_required: true,
          asset: legacy,
          attempt_token: 'cleanup-attempt-held',
        }),
        cleanupRow(fixed(215), { reason: 'ambiguous-upload', asset: legacy }),
        cleanupRow(fixed(216), {
          asset: legacy,
          request_key: 'cleanup-request-t',
          reason: 'category-purge',
        }),
      ];
      await replay(
        '21-retry-pending-limit-two-of-three',
        journal('retryPendingLegacyReplacements', { limit: 2 }),
        () => settled(() => makeService().retryPendingLegacyReplacements(2)),
        () => seed({ cleanups: batch() }),
      );
      await replay(
        '22-retry-pending-limit-zero-reads-one',
        journal('retryPendingLegacyReplacements', { limit: 0 }),
        () => settled(() => makeService().retryPendingLegacyReplacements(0)),
        () => seed({ cleanups: batch() }),
      );
      await replay(
        '23-retry-pending-limit-over-the-cap-reads-one-hundred',
        journal('retryPendingLegacyReplacements', { limit: 500 }),
        () => settled(() => makeService().retryPendingLegacyReplacements(500)),
        () => seed({ cleanups: batch() }),
      );
      await replay(
        '24-retry-pending-default-limit',
        journal('retryPendingLegacyReplacements', { limit: 'default' }),
        () => settled(() => makeService().retryPendingLegacyReplacements()),
        () => seed({ cleanups: batch() }),
      );
      await replay(
        '25-retry-pending-store-failure',
        journal('retryPendingLegacyReplacements', { store: 'failing view' }),
        () =>
          withBrokenPgTable(
            pool,
            schema,
            'policy_media_cleanup',
            'id, owner_type, owner_id, category_id, request_key, payload_hash, attempt_token, reason, asset, status, attempts, worker_token, reconciliation_required, created_at, updated_at',
            () =>
              settled(() => makeService().retryPendingLegacyReplacements(2)),
          ),
        () => seed({ cleanups: batch() }),
      );
    });

    async function withMedia(run: () => Promise<unknown>): Promise<unknown> {
      const result = await settled(run);
      return { result, media: mediaCalls.splice(0) };
    }

    it('records the compensation of a media write command', async () => {
      const compensate = journal('compensateMediaWriteCommand');
      await replay(
        '30-compensate-media-write-deletes-and-fails-the-command',
        { ...compensate, registry: 'active, unreferenced' },
        () =>
          withMedia(() =>
            makeService().compensateMediaWriteCommand(
              ASSET_W.owner_key,
              'compensation-w',
            ),
          ),
        () =>
          seed({
            writeCommands: [compensatingMediaWrite(fixed(301), [ASSET_W])],
            registries: [registryRow(fixed(302), ASSET_W)],
          }),
      );
      await replay(
        '31-compensate-media-write-ownership-lost',
        { ...compensate, compensation_token: 'held by another worker' },
        () =>
          withMedia(() =>
            makeService().compensateMediaWriteCommand(
              ASSET_W.owner_key,
              'compensation-w',
            ),
          ),
        () =>
          seed({
            writeCommands: [
              compensatingMediaWrite(fixed(311), [ASSET_W], {
                compensation_token: 'compensation-other',
              }),
            ],
            registries: [registryRow(fixed(312), ASSET_W)],
          }),
      );
      await replay(
        '32-compensate-media-write-untracked-cleanup-keeps-the-command',
        { ...compensate, registry: 'none' },
        () =>
          withMedia(() =>
            makeService().compensateMediaWriteCommand(
              ASSET_W.owner_key,
              'compensation-w',
            ),
          ),
        () =>
          seed({
            writeCommands: [compensatingMediaWrite(fixed(321), [ASSET_W])],
          }),
      );
      await replay(
        '33-compensate-media-write-fail-mark-fence-lost',
        {
          ...compensate,
          hook: 'another worker takes the compensation during the delete',
        },
        () =>
          withMedia(() =>
            makeService({
              duringMediaDelete: async () => {
                await pool.query(
                  `UPDATE "${schema}".policy_media_write_commands SET compensation_token = 'compensation-taken' WHERE id = $1`,
                  [oid(331).toHexString()],
                );
              },
            }).compensateMediaWriteCommand(ASSET_W.owner_key, 'compensation-w'),
          ),
        () =>
          seed({
            writeCommands: [compensatingMediaWrite(fixed(331), [ASSET_W])],
            registries: [registryRow(fixed(332), ASSET_W)],
          }),
      );
      await replay(
        '34-compensate-media-write-invalid-planned-asset-is-refused',
        { ...compensate, planned_asset: 'invalid sha256' },
        () =>
          withMedia(() =>
            makeService().compensateMediaWriteCommand(
              ASSET_W.owner_key,
              'compensation-w',
            ),
          ),
        () =>
          seed({
            writeCommands: [
              compensatingMediaWrite(fixed(341), [
                ASSET_W,
                { ...ASSET_W, object_key: 'brand-banners/x.png', sha256: 'x' },
              ]),
            ],
            registries: [registryRow(fixed(342), ASSET_W)],
          }),
      );
      await replay(
        '35-compensate-media-write-without-planned-assets',
        { ...compensate, planned_assets: 0 },
        () =>
          withMedia(() =>
            makeService().compensateMediaWriteCommand(
              ASSET_W.owner_key,
              'compensation-w',
            ),
          ),
        () =>
          seed({
            writeCommands: [compensatingMediaWrite(fixed(351), [])],
          }),
      );
      await replay(
        '36-compensate-media-write-store-failure',
        { ...compensate, store: 'failing view' },
        () =>
          withBrokenPgTable(
            pool,
            schema,
            'policy_media_write_commands',
            'id, request_key, payload_hash, owner_type, owner_id, operation, status, attempt_token, compensation_token, lease_expires_at, attempts, planned_assets, last_error, created_at, updated_at',
            () =>
              withMedia(() =>
                makeService().compensateMediaWriteCommand(
                  ASSET_W.owner_key,
                  'compensation-w',
                ),
              ),
          ),
        () =>
          seed({
            writeCommands: [compensatingMediaWrite(fixed(361), [ASSET_W])],
          }),
      );
    });

    it('records the compensation of a policy lifecycle command', async () => {
      const compensate = journal('compensateLifecycleCommand');
      await replay(
        '40-compensate-lifecycle-deletes-and-fails-the-command',
        { ...compensate, registry: 'active, unreferenced' },
        () =>
          withMedia(() =>
            makeService().compensateLifecycleCommand(
              ASSET_L.owner_key,
              'compensation-l',
            ),
          ),
        () =>
          seed({
            lifecycles: [compensatingLifecycle(fixed(401))],
            registries: [registryRow(fixed(402), ASSET_L)],
          }),
      );
      await replay(
        '41-compensate-lifecycle-ownership-lost',
        { ...compensate, status: 'failed' },
        () =>
          withMedia(() =>
            makeService().compensateLifecycleCommand(
              ASSET_L.owner_key,
              'compensation-l',
            ),
          ),
        () =>
          seed({
            lifecycles: [
              compensatingLifecycle(fixed(411), { status: 'failed' }),
            ],
            registries: [registryRow(fixed(412), ASSET_L)],
          }),
      );
      await replay(
        '42-compensate-lifecycle-without-a-planned-asset',
        { ...compensate, planned_asset: 'none', upload_state: 'none' },
        () =>
          withMedia(() =>
            makeService().compensateLifecycleCommand(
              ASSET_L.owner_key,
              'compensation-l',
            ),
          ),
        () =>
          seed({
            lifecycles: [
              compensatingLifecycle(fixed(421), {
                planned_asset: undefined,
                upload_state: undefined,
              }),
            ],
          }),
      );
      await replay(
        '43-compensate-lifecycle-invalid-planned-asset-is-refused',
        {
          ...compensate,
          planned_asset: 'invalid sha256',
          upload_state: 'none',
        },
        () =>
          withMedia(() =>
            makeService().compensateLifecycleCommand(
              ASSET_L.owner_key,
              'compensation-l',
            ),
          ),
        () =>
          seed({
            lifecycles: [
              compensatingLifecycle(fixed(431), {
                upload_state: undefined,
                planned_asset: { ...ASSET_L, sha256: 'not-a-hash' },
              }),
            ],
          }),
      );
      await replay(
        '44-compensate-lifecycle-upload-state-without-an-asset-is-refused',
        { ...compensate, planned_asset: 'none', upload_state: 'planned' },
        () =>
          withMedia(() =>
            makeService().compensateLifecycleCommand(
              ASSET_L.owner_key,
              'compensation-l',
            ),
          ),
        () =>
          seed({
            lifecycles: [
              compensatingLifecycle(fixed(441), {
                planned_asset: undefined,
                upload_state: 'planned',
              }),
            ],
          }),
      );
      await replay(
        '45-compensate-lifecycle-referenced-cleanup-keeps-the-command',
        { ...compensate, registry: 'active, referenced 3 times' },
        () =>
          withMedia(() =>
            makeService().compensateLifecycleCommand(
              ASSET_L.owner_key,
              'compensation-l',
            ),
          ),
        () =>
          seed({
            lifecycles: [compensatingLifecycle(fixed(451))],
            registries: [registryRow(fixed(452), ASSET_L)],
            referencing: {
              categories: [{ _id: fixed(453), image: ASSET_L.url }],
              offers: [{ _id: fixed(454), banner_mobile: ASSET_L.url }],
              brands: [{ _id: fixed(455), logo_asset: { url: ASSET_L.url } }],
            },
          }),
      );
      await replay(
        '46-compensate-lifecycle-store-failure',
        { ...compensate, store: 'failing view' },
        () =>
          withBrokenPgTable(
            pool,
            schema,
            'policy_lifecycle_commands',
            'id, request_key, payload_hash, category_id, operation, status, attempt_token, compensation_token, compensation_claimed_at, lease_expires_at, attempts, upload_state, planned_asset, last_error, created_at, updated_at',
            () =>
              withMedia(() =>
                makeService().compensateLifecycleCommand(
                  ASSET_L.owner_key,
                  'compensation-l',
                ),
              ),
          ),
        () => seed({ lifecycles: [compensatingLifecycle(fixed(461))] }),
      );
    });

    it("records the worker's claim when the registry refuses it, or the row is gone", async () => {
      const claim = journal('processRequest', {
        request_key: 'cleanup-request-r',
      });
      await replay(
        '50-process-request-untracked-media-holds-the-row',
        { ...claim, registry: 'none' },
        () =>
          withMedia(() => makeService().processRequest('cleanup-request-r')),
        () =>
          seed({
            cleanups: [cleanupRow(fixed(501), { worker_token: 'stale' })],
            lifecycles: [lifecycleCommand(fixed(502), ASSET_A, 'committed')],
          }),
      );
      await replay(
        '51-process-request-referenced-media-counts-the-references',
        { ...claim, registry: 'active, referenced 3 times' },
        () =>
          withMedia(() => makeService().processRequest('cleanup-request-r')),
        () =>
          seed({
            cleanups: [cleanupRow(fixed(511))],
            lifecycles: [lifecycleCommand(fixed(512), ASSET_A, 'committed')],
            registries: [registryRow(fixed(513), ASSET_A)],
            referencing: {
              categories: [
                { _id: fixed(514), banner_asset: { url: ASSET_A.url } },
              ],
              offers: [{ _id: fixed(515), logo: ASSET_A.url }],
              brands: [{ _id: fixed(516), logo_circle: ASSET_A.url }],
            },
          }),
      );
      await replay(
        '52-process-request-busy-registry-changes-no-row',
        { ...claim, registry: 'deleting, lease held' },
        () =>
          withMedia(() => makeService().processRequest('cleanup-request-r')),
        () =>
          seed({
            cleanups: [cleanupRow(fixed(521))],
            lifecycles: [lifecycleCommand(fixed(522), ASSET_A, 'committed')],
            registries: [
              {
                ...registryRow(fixed(523), ASSET_A),
                state: 'deleting',
                delete_token: 'another-worker',
                delete_lease_expires_at: new Date('2026-11-15T05:00:30.000Z'),
                deleting_at: POLICY_RECORDED_AT,
              },
            ],
          }),
      );
      await replay(
        '53-process-request-row-no-longer-pending-at-the-claim',
        { ...claim, hook: 'the row is deleted after the owner proof' },
        () =>
          withMedia(() =>
            makeService({
              afterOwnerProof: async () => {
                await pool.query(
                  `UPDATE "${schema}".policy_media_cleanup SET status = 'deleted' WHERE id = $1`,
                  [oid(531).toHexString()],
                );
              },
            }).processRequest('cleanup-request-r'),
          ),
        () =>
          seed({
            cleanups: [cleanupRow(fixed(531))],
            lifecycles: [lifecycleCommand(fixed(532), ASSET_A, 'committed')],
            registries: [registryRow(fixed(533), ASSET_A)],
          }),
      );
    });

    it('records a failed delete and the lost finish and failure fences', async () => {
      const finish = journal('processRequest', {
        request_key: 'cleanup-request-r',
        registry: 'active, unreferenced',
      });
      await replay(
        '54-process-request-delete-fails-and-releases-both-fences',
        { ...finish, media: 'the strict delete throws' },
        () =>
          withMedia(() =>
            makeService({
              mediaFailure: new Error('R2 refused the delete'),
            }).processRequest('cleanup-request-r'),
          ),
        () =>
          seed({
            cleanups: [cleanupRow(fixed(541))],
            lifecycles: [lifecycleCommand(fixed(542), ASSET_A, 'committed')],
            registries: [registryRow(fixed(543), ASSET_A)],
          }),
      );
      await replay(
        '55-process-request-registry-finish-and-failure-fences-lost',
        {
          ...finish,
          hook: 'another worker takes the registry row during the delete',
        },
        () =>
          withMedia(() =>
            makeService({
              duringMediaDelete: async () => {
                await pool.query(
                  `UPDATE "${schema}".policy_media_asset_registry SET delete_token = 'another-worker' WHERE id = $1`,
                  [oid(553).toHexString()],
                );
              },
            }).processRequest('cleanup-request-r'),
          ),
        () =>
          seed({
            cleanups: [cleanupRow(fixed(551))],
            lifecycles: [lifecycleCommand(fixed(552), ASSET_A, 'committed')],
            registries: [registryRow(fixed(553), ASSET_A)],
          }),
      );
      await replay(
        '56-process-request-cleanup-finish-and-failure-fences-lost',
        {
          ...finish,
          hook: 'another worker takes the cleanup row during the delete',
        },
        () =>
          withMedia(() =>
            makeService({
              duringMediaDelete: async () => {
                await pool.query(
                  `UPDATE "${schema}".policy_media_cleanup SET worker_token = 'another-worker' WHERE id = $1`,
                  [oid(561).toHexString()],
                );
              },
            }).processRequest('cleanup-request-r'),
          ),
        () =>
          seed({
            cleanups: [cleanupRow(fixed(561))],
            lifecycles: [lifecycleCommand(fixed(562), ASSET_A, 'committed')],
            registries: [registryRow(fixed(563), ASSET_A)],
          }),
      );
      await replay(
        '57-process-request-marker-leaves-ready-before-the-finish',
        {
          ...finish,
          hook: 'the integrity marker leaves ready during the delete',
        },
        () =>
          withMedia(() =>
            makeService({
              duringMediaDelete: async () => {
                await pool.query(
                  `UPDATE "${schema}".policy_integrity_states SET status = 'applying' WHERE id = $1`,
                  [STATE_ID.toHexString()],
                );
              },
            }).processRequest('cleanup-request-r'),
          ),
        () =>
          seed({
            cleanups: [cleanupRow(fixed(571))],
            lifecycles: [lifecycleCommand(fixed(572), ASSET_A, 'committed')],
            registries: [registryRow(fixed(573), ASSET_A)],
          }),
      );
    });
  },
);
