import { createHash } from 'node:crypto';
import path from 'node:path';

import { HttpException } from '@nestjs/common';
import { Types } from 'mongoose';
import type { Pool } from 'pg';

import { PostgresTransactionAdapter } from 'src/data-access/postgres/transaction.postgres.adapter';
import { MEDIA_FOLDER, type MediaFolder } from 'src/media/media-folders.config';
import type {
  CommandOwnedStoredMediaAsset,
  PreparedCommandOwnedUpload,
} from 'src/media/stored-media.service';

import { PostgresPolicyIntegrityFenceAdapter } from './policy-integrity-fence.postgres.adapter';
import { PolicyIntegrityFenceService } from './policy-integrity-fence.service';
import { PostgresPolicyMediaAssetRegistryAdapter } from './policy-media-asset-registry.postgres.adapter';
import { PolicyMediaAssetRegistryService } from './policy-media-asset-registry.service';
import { PostgresPolicyMediaCleanupAdapter } from './policy-media-cleanup.postgres.adapter';
import { PolicyMediaCleanupService } from './policy-media-cleanup.service';
import { PostgresPolicyMediaWriteAdapter } from './policy-media-write.postgres.adapter';
import {
  PolicyMediaWriteService,
  type PolicyMediaWriteTxInput,
} from './policy-media-write.service';
import {
  assertAllPolicyStepsReplayed,
  bootPgPolicySchema,
  describePgPolicyRecorded,
  insertPgPolicyIntegrityState,
  insertPgPolicyMediaAssetRegistry,
  pgPolicyRecordedServiceCalls,
  withBrokenPgTable,
  type PolicyRow,
} from './testing/postgres-policy-recording-kit';

const RECORDINGS_DIR = path.join(
  __dirname,
  '../test-support/recorded/policy-media-write',
);

// Step 43 seeds a row without `attempt_token`; in PostgreSQL
// `policy_media_write_commands.attempt_token` is `NOT NULL` (0046_policy_tables.sql).
const NOT_POSTGRES: readonly string[] = [
  '43-recover-skips-a-row-without-an-attempt-token.json',
];

const RECORDED_AT = new Date('2026-11-15T05:00:00.000Z');
const MINUTE = 60_000;

function oid(serial: number): Types.ObjectId {
  return new Types.ObjectId(
    `6462600000000000000${String(serial).padStart(5, '0')}`,
  );
}

const STATE_ID = oid(1);
const OFFER_ID = oid(3);
const FIXED_IDS = new Set<string>([
  STATE_ID.toHexString(),
  OFFER_ID.toHexString(),
]);

function fixed(serial: number): Types.ObjectId {
  const id = oid(serial);
  FIXED_IDS.add(id.toHexString());
  return id;
}

const REQUEST_KEY = `offer-update:${OFFER_ID.toHexString()}:media-r1`;
const PAYLOAD_HASH = '5'.repeat(64);
const OTHER_PAYLOAD_HASH = '6'.repeat(64);
const SHA_BY_ROLE: Record<string, string> = {
  logo: 'a'.repeat(64),
  banner: 'b'.repeat(64),
};

type RecordedOwner = { owner_id: string; title: string };
const OWNER: RecordedOwner = {
  owner_id: OFFER_ID.toHexString(),
  title: 'Recorded offer',
};

function file(name: string): Express.Multer.File {
  return {
    fieldname: name,
    originalname: name,
    encoding: '7bit',
    mimetype: 'image/png',
    size: 4,
    buffer: Buffer.from(name),
  } as unknown as Express.Multer.File;
}

const LOGO_UPLOAD = {
  role: 'logo',
  file: file('logo.png'),
  folder: MEDIA_FOLDER.BRANDS,
};
const BANNER_UPLOAD = {
  role: 'banner',
  file: file('banner.png'),
  folder: MEDIA_FOLDER.BRAND_BANNERS,
};

function plannedAsset(
  ownerKey: string,
  attemptToken: string,
  folder: string,
  originalName: string,
): CommandOwnedStoredMediaAsset {
  const role = ownerKey.slice(ownerKey.lastIndexOf(':') + 1);
  const sha = SHA_BY_ROLE[role] ?? '9'.repeat(64);
  return {
    provider: 'r2',
    ownership: 'command-owned',
    owner_key: ownerKey,
    owner_attempt_token: attemptToken,
    url: `https://media.example/${folder}/${ownerKey}/${originalName}`,
    bucket: 'media',
    object_key: `${folder}/${ownerKey}/${sha}.png`,
    sha256: sha,
    original_name: originalName,
    content_type: 'image/png',
  };
}

function urlOf(role: 'logo' | 'banner'): string {
  const upload = role === 'logo' ? LOGO_UPLOAD : BANNER_UPLOAD;
  return plannedAsset(
    `${REQUEST_KEY}:${role}`,
    'any',
    upload.folder,
    upload.file.originalname,
  ).url;
}

function urlHash(url: string): string {
  return createHash('sha256').update(url).digest('hex');
}

function registryRowOfAnother(id: Types.ObjectId, url: string): PolicyRow {
  return {
    _id: id,
    url_hash: urlHash(url),
    url,
    state: 'active',
    revision: 1,
    provider: 'r2',
    ownership: 'command-owned',
    owner_key: 'offer-update:another-request:logo',
    owner_attempt_token: 'attempt-another',
    bucket: 'media',
    object_key: 'brands/offer-update:another-request:logo/another.png',
    content_sha256: 'f'.repeat(64),
    original_name: 'another.png',
    content_type: 'image/png',
    createdAt: RECORDED_AT,
    updatedAt: RECORDED_AT,
  };
}

function storedCommand(
  id: Types.ObjectId,
  serial: number,
  overrides: PolicyRow = {},
): PolicyRow {
  return {
    _id: id,
    request_key: `offer-update:recover-${serial}`,
    payload_hash: PAYLOAD_HASH,
    owner_type: 'offer',
    owner_id: OFFER_ID,
    operation: 'offer-update',
    status: 'uploading',
    attempt_token: `attempt-${serial}`,
    lease_expires_at: new Date(RECORDED_AT.getTime() - MINUTE),
    attempts: 1,
    planned_assets: [],
    createdAt: new Date(RECORDED_AT.getTime() - 10 * MINUTE),
    updatedAt: new Date(RECORDED_AT.getTime() - 10 * MINUTE),
    ...overrides,
  };
}

function replayCommand(
  id: Types.ObjectId,
  overrides: PolicyRow = {},
): PolicyRow {
  return storedCommand(id, 1, {
    request_key: REQUEST_KEY,
    attempt_token: 'attempt-seeded',
    lease_expires_at: new Date(RECORDED_AT.getTime() + MINUTE),
    ...overrides,
  });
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

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

const STORE_REFUSAL_STEPS = new Set([
  '05-execute-replay-read-store-failure',
  '20-journal-request-key-taken-after-the-replay-read',
  '24-journal-command-insert-refused',
  '25-journal-registry-write-refused',
  '39-execute-claim-refused',
  '45-recover-list-store-failure',
  '46-recover-claim-refused',
  '51-scheduled-recovery-logs-a-failure',
]);

function normalizeWriteOutput(value: unknown, name: string): unknown {
  if (STORE_REFUSAL_STEPS.has(name)) {
    if (
      value &&
      typeof value === 'object' &&
      !Array.isArray(value) &&
      'result' in value
    ) {
      const top = value as {
        result?: { ok?: unknown };
        media?: unknown;
        owner?: unknown;
      };
      if (top.result?.ok === false) {
        return {
          result: { ok: false, storeError: true },
          media: normalizeWriteOutput(top.media, name),
          owner: normalizeWriteOutput(top.owner, name),
        };
      }
    }
  }
  if (typeof value === 'string') {
    return UUID_RE.test(value) ? '<random uuid>' : value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => normalizeWriteOutput(item, name));
  }
  if (value === null || typeof value !== 'object') return value;
  const obj = value as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj)) {
    out[k] = normalizeWriteOutput(v, name);
  }
  return out;
}

describePgPolicyRecorded(
  'policy media write, PG19 recorded parity (#6462 Part 6)',
  () => {
    jest.setTimeout(120_000);
    const schema = 'public';
    let pool: Pool;
    let closeDb: () => Promise<void>;
    let tx: PostgresTransactionAdapter;
    let warmFence: PolicyIntegrityFenceService;
    const mediaCalls: unknown[] = [];
    const ownerCalls: unknown[] = [];

    const replay = pgPolicyRecordedServiceCalls(RECORDINGS_DIR, {
      normalizeOutput: (output, name) => normalizeWriteOutput(output, name),
    });

    function makeFence(): PolicyIntegrityFenceService {
      const adapter = new PostgresPolicyIntegrityFenceAdapter(pool);
      return new PolicyIntegrityFenceService(adapter, adapter as never, tx);
    }

    type MediaOptions = {
      duringPrepare?: () => Promise<void>;
      duringPut?: () => Promise<void>;
      putFailure?: Error;
    };

    function mediaStandIn(options: MediaOptions) {
      let prepared = 0;
      let put = 0;
      return {
        prepareCommandOwned: async (
          upload: Express.Multer.File,
          folder: MediaFolder,
          ownerKey: string,
          attemptToken: string,
          keyPath?: string,
        ): Promise<PreparedCommandOwnedUpload> => {
          mediaCalls.push({
            call: 'prepareCommandOwned',
            file: upload.originalname,
            folder,
            ownerKey,
            attemptToken,
            ...(keyPath === undefined ? {} : { keyPath }),
          });
          prepared += 1;
          if (prepared === 1 && options.duringPrepare) {
            await options.duringPrepare();
          }
          return {
            file: upload,
            access: 'public',
            asset: plannedAsset(
              ownerKey,
              attemptToken,
              folder,
              upload.originalname,
            ),
          };
        },
        putCommandOwned: async (
          upload: PreparedCommandOwnedUpload,
          timeoutMs: number,
        ): Promise<CommandOwnedStoredMediaAsset> => {
          mediaCalls.push({
            call: 'putCommandOwned',
            object_key: upload.asset.object_key,
            timeoutMs,
          });
          put += 1;
          if (put === 1 && options.duringPut) await options.duringPut();
          if (put === 1 && options.putFailure) throw options.putFailure;
          return upload.asset;
        },
        deleteCommandOwnedStrict: async (asset: unknown, folder: unknown) => {
          const owned = asset as { object_key?: unknown };
          mediaCalls.push({
            call: 'deleteCommandOwnedStrict',
            object_key: owned.object_key,
            folder,
          });
        },
      };
    }

    function makeService(
      options: MediaOptions & {
        fence?: PolicyIntegrityFenceService;
      } = {},
    ): PolicyMediaWriteService {
      const fence = options.fence ?? warmFence;
      const media = mediaStandIn(options);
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
      return new PolicyMediaWriteService(
        media as never,
        registry,
        cleanup,
        fence,
        new PostgresPolicyMediaWriteAdapter(pool),
        tx,
      );
    }

    function writeInput(
      overrides: Partial<PolicyMediaWriteTxInput<RecordedOwner>> & {
        commitAnswer?: 'owner' | 'nothing';
        commitFailure?: Error;
        ownerRead?: 'owner' | 'nothing' | Error;
      } = {},
    ): PolicyMediaWriteTxInput<RecordedOwner> {
      const {
        commitAnswer = 'owner',
        commitFailure,
        ownerRead = 'owner',
        ...input
      } = overrides;
      return {
        requestKey: REQUEST_KEY,
        payloadHash: PAYLOAD_HASH,
        ownerType: 'offer',
        ownerId: OFFER_ID,
        operation: 'offer-update',
        uploads: [LOGO_UPLOAD],
        commit: async (assets) => {
          ownerCalls.push({
            call: 'commit',
            assets: Object.keys(assets)
              .sort()
              .map((role) => ({ role, object_key: assets[role].object_key })),
          });
          if (commitFailure) throw commitFailure;
          return (commitAnswer === 'owner'
            ? OWNER
            : undefined) as unknown as RecordedOwner;
        },
        readCommittedOwner: async () => {
          ownerCalls.push({ call: 'readCommittedOwner' });
          if (ownerRead instanceof Error) throw ownerRead;
          return ownerRead === 'owner' ? OWNER : null;
        },
        ...input,
      };
    }

    async function setTriggerRefusal(
      table: 'policy_media_write_commands' | 'policy_media_asset_registry',
      conditionSql: string,
    ): Promise<void> {
      const fnName = `${table}_mw_refuse_fn`;
      const trigName = `${table}_mw_refuse_trg`;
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
        'policy_media_write_commands',
        'policy_media_asset_registry',
      ]) {
        await pool.query(
          `DROP TRIGGER IF EXISTS "${table}_mw_refuse_trg" ON "${schema}"."${table}"`,
        );
      }
    }

    async function insertWriteCommand(row: PolicyRow): Promise<void> {
      await pool.query(
        `
        INSERT INTO "${schema}".policy_media_write_commands (
          id, request_key, payload_hash, owner_type, owner_id, operation,
          status, attempt_token, compensation_token, lease_expires_at,
          attempts, planned_assets, created_at, updated_at
        ) VALUES (
          $1, $2, $3, $4, $5, $6,
          $7, $8, $9, $10::timestamptz,
          $11, $12::jsonb, $13::timestamptz, $14::timestamptz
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
          (row.createdAt instanceof Date
            ? row.createdAt
            : RECORDED_AT
          ).toISOString(),
          (row.updatedAt instanceof Date
            ? row.updatedAt
            : RECORDED_AT
          ).toISOString(),
        ],
      );
    }

    async function seed(
      rows: {
        marker?: 'ready' | 'applying';
        writeCommands?: PolicyRow[];
        registries?: PolicyRow[];
        offers?: PolicyRow[];
        commandRefusal?: string;
        registryRefusal?: string;
      } = {},
    ): Promise<void> {
      mediaCalls.length = 0;
      ownerCalls.length = 0;
      await clearTriggers();
      for (const table of [
        'policy_media_cleanup',
        'policy_media_asset_registry',
        'policy_lifecycle_commands',
        'policy_media_write_commands',
        'offers',
        'policy_integrity_states',
      ]) {
        await pool.query(`DELETE FROM "${schema}"."${table}"`);
      }
      await insertPgPolicyIntegrityState(pool, schema, {
        _id: STATE_ID,
        key: 'category-integrity',
        status: rows.marker ?? 'ready',
        migration_version: 2,
        write_epoch: 0,
        createdAt: RECORDED_AT,
        updatedAt: RECORDED_AT,
      });

      for (const row of rows.writeCommands ?? []) {
        await insertWriteCommand(row);
      }
      for (const row of rows.registries ?? []) {
        await insertPgPolicyMediaAssetRegistry(pool, schema, row);
      }
      for (const [idx, row] of (rows.offers ?? []).entries()) {
        await pool.query(
          `
          INSERT INTO "${schema}".offers (
            id, offer_id, merchant_id, provider_offer_id, provider_merchant_id,
            offer_name, logo, source, created_at, updated_at
          ) VALUES (
            $1, $2, $3, $4, $5,
            $6, $7, 'recorded', $8::timestamptz, $8::timestamptz
          )
          `,
          [
            (row._id as Types.ObjectId).toHexString(),
            950 + idx,
            950 + idx,
            String(950 + idx),
            String(950 + idx),
            row.name ?? 'Referencing offer',
            row.logo ?? null,
            RECORDED_AT.toISOString(),
          ],
        );
      }
      if (rows.commandRefusal) {
        await setTriggerRefusal(
          'policy_media_write_commands',
          rows.commandRefusal,
        );
      }
      if (rows.registryRefusal) {
        await setTriggerRefusal(
          'policy_media_asset_registry',
          rows.registryRefusal,
        );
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
      await seed({});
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
          'policy-media-write',
          NOT_POSTGRES,
        );
      } finally {
        if (closeDb) await closeDb();
      }
    });

    async function withCalls(run: () => Promise<unknown>): Promise<unknown> {
      const result = await settled(run);
      return {
        result,
        media: mediaCalls.splice(0),
        owner: ownerCalls.splice(0),
      };
    }

    const call = (method: string, extra: Record<string, unknown> = {}) => ({
      service: 'PolicyMediaWriteService',
      method,
      ...extra,
    });
    const execute = call('execute');

    it('records execute answering from the replay read', async () => {
      await replay(
        '01-execute-replay-committed-returns-the-owner',
        { ...execute, replay: 'committed, same payload' },
        () => withCalls(() => makeService().executeWithTx(writeInput())),
        () =>
          seed({
            writeCommands: [
              replayCommand(fixed(101), {
                status: 'committed',
                lease_expires_at: undefined,
              }),
            ],
          }),
      );
      await replay(
        '02-execute-replay-committed-owner-not-read-back',
        { ...execute, replay: 'committed, owner read answers nothing' },
        () =>
          withCalls(() =>
            makeService().executeWithTx(writeInput({ ownerRead: 'nothing' })),
          ),
        () =>
          seed({
            writeCommands: [
              replayCommand(fixed(102), {
                status: 'committed',
                lease_expires_at: undefined,
              }),
            ],
          }),
      );
      await replay(
        '03-execute-replay-still-running',
        { ...execute, replay: 'uploading, same payload' },
        () => withCalls(() => makeService().executeWithTx(writeInput())),
        () => seed({ writeCommands: [replayCommand(fixed(103))] }),
      );
      await replay(
        '04-execute-replay-another-payload',
        { ...execute, replay: 'committed, another payload' },
        () => withCalls(() => makeService().executeWithTx(writeInput())),
        () =>
          seed({
            writeCommands: [
              replayCommand(fixed(104), {
                status: 'committed',
                payload_hash: OTHER_PAYLOAD_HASH,
              }),
            ],
          }),
      );
      await replay(
        '05-execute-replay-read-store-failure',
        { ...execute, store: 'failing view' },
        () =>
          withBrokenPgTable(
            pool,
            schema,
            'policy_media_write_commands',
            'id, request_key, payload_hash, owner_type, owner_id, operation, status, attempt_token, compensation_token, lease_expires_at, attempts, planned_assets, response, last_error, created_at, updated_at',
            () => withCalls(() => makeService().executeWithTx(writeInput())),
          ),
        () => seed({}),
      );
    });

    it('records execute refusing an invalid input before any read', async () => {
      await replay(
        '06-execute-invalid-request-key',
        { ...execute, requestKey: 'short' },
        () =>
          withCalls(() =>
            makeService().executeWithTx(writeInput({ requestKey: 'short' })),
          ),
        () => seed({}),
      );
      await replay(
        '07-execute-invalid-payload-hash',
        { ...execute, payloadHash: 'not hex' },
        () =>
          withCalls(() =>
            makeService().executeWithTx(writeInput({ payloadHash: 'not hex' })),
          ),
        () => seed({}),
      );
      await replay(
        '08-execute-invalid-asset-role',
        { ...execute, role: 'Logo!' },
        () =>
          withCalls(() =>
            makeService().executeWithTx(
              writeInput({ uploads: [{ ...LOGO_UPLOAD, role: 'Logo!' }] }),
            ),
          ),
        () => seed({}),
      );
      await replay(
        '09-execute-duplicate-asset-role',
        { ...execute, roles: ['logo', 'logo'] },
        () =>
          withCalls(() =>
            makeService().executeWithTx(
              writeInput({ uploads: [LOGO_UPLOAD, LOGO_UPLOAD] }),
            ),
          ),
        () => seed({}),
      );
      await replay(
        '10-execute-update-without-uploads',
        { ...execute, operation: 'offer-update', uploads: 0 },
        () =>
          withCalls(() =>
            makeService().executeWithTx(writeInput({ uploads: [] })),
          ),
        () => seed({}),
      );
      await replay(
        '11-execute-marker-not-ready',
        { ...execute, marker: 'applying', fence: 'cold' },
        () =>
          withCalls(() =>
            makeService({ fence: makeFence() }).executeWithTx(writeInput()),
          ),
        () => seed({ marker: 'applying' }),
      );
    });

    it('records execute journaling, uploading and committing a new write', async () => {
      await replay(
        '12-execute-one-upload-commits',
        { ...execute, uploads: ['logo'] },
        () => withCalls(() => makeService().executeWithTx(writeInput())),
        () => seed({}),
      );
      await replay(
        '13-execute-two-uploads-commit',
        { ...execute, uploads: ['logo', 'banner'], keyPath: 'banner' },
        () =>
          withCalls(() =>
            makeService().executeWithTx(
              writeInput({
                uploads: [
                  LOGO_UPLOAD,
                  { ...BANNER_UPLOAD, keyPath: 'tiktok-shop/offer/banner' },
                ],
              }),
            ),
          ),
        () => seed({}),
      );
      await replay(
        '14-execute-offer-create-without-uploads-commits',
        { ...execute, operation: 'offer-create', uploads: 0 },
        () =>
          withCalls(() =>
            makeService().executeWithTx(
              writeInput({ operation: 'offer-create', uploads: [] }),
            ),
          ),
        () => seed({}),
      );
    });

    it('records the journal refusing a write before any upload', async () => {
      await replay(
        '20-journal-request-key-taken-after-the-replay-read',
        {
          ...execute,
          hook: 'another try journals the same request key during prepare',
        },
        () =>
          withCalls(() =>
            makeService({
              duringPrepare: async () => {
                await insertWriteCommand(
                  replayCommand(fixed(201), {
                    attempt_token: 'attempt-concurrent',
                    lease_expires_at: new Date(
                      RECORDED_AT.getTime() + 2 * MINUTE,
                    ),
                  }),
                );
              },
            }).executeWithTx(writeInput()),
          ),
        () => seed({}),
      );
      await replay(
        '21-journal-media-url-taken-by-another-identity',
        { ...execute, registry: 'the logo URL is registered to another write' },
        () => withCalls(() => makeService().executeWithTx(writeInput())),
        () =>
          seed({
            registries: [registryRowOfAnother(fixed(211), urlOf('logo'))],
          }),
      );
      await replay(
        '22-journal-second-media-url-taken',
        {
          ...execute,
          uploads: ['logo', 'banner'],
          registry: 'the banner URL is registered to another write',
        },
        () =>
          withCalls(() =>
            makeService().executeWithTx(
              writeInput({ uploads: [LOGO_UPLOAD, BANNER_UPLOAD] }),
            ),
          ),
        () =>
          seed({
            registries: [registryRowOfAnother(fixed(221), urlOf('banner'))],
          }),
      );
      await replay(
        '23-journal-marker-changed-before-the-journal',
        { ...execute, hook: 'the marker leaves ready during prepare' },
        () =>
          withCalls(() =>
            makeService({
              duringPrepare: async () => {
                await pool.query(
                  `UPDATE "${schema}".policy_integrity_states SET status = 'applying' WHERE id = $1`,
                  [STATE_ID.toHexString()],
                );
              },
            }).executeWithTx(writeInput()),
          ),
        () => seed({}),
      );
      await replay(
        '24-journal-command-insert-refused',
        { ...execute, store: 'a validator refuses the command insert' },
        () => withCalls(() => makeService().executeWithTx(writeInput())),
        () =>
          seed({
            commandRefusal: `NEW.request_key = '${REQUEST_KEY}'`,
          }),
      );
      await replay(
        '25-journal-registry-write-refused',
        { ...execute, store: 'a validator refuses the logo registry row' },
        () => withCalls(() => makeService().executeWithTx(writeInput())),
        () =>
          seed({
            registryRefusal: `NEW.url_hash = '${urlHash(urlOf('logo'))}'`,
          }),
      );
    });

    it('records a failed write resolved from the primary', async () => {
      const putFailure = () => new Error('Put response lost');
      await replay(
        '30-execute-put-failure-compensates',
        { ...execute, put: 'fails' },
        () =>
          withCalls(() =>
            makeService({ putFailure: putFailure() }).executeWithTx(
              writeInput(),
            ),
          ),
        () => seed({}),
      );
      await replay(
        '31-execute-put-failure-cleanup-stays-pending',
        { ...execute, put: 'fails', offer: 'still references the logo' },
        () =>
          withCalls(() =>
            makeService({ putFailure: putFailure() }).executeWithTx(
              writeInput(),
            ),
          ),
        () =>
          seed({
            offers: [
              {
                _id: fixed(311),
                name: 'Referencing offer',
                logo: urlOf('logo'),
              },
            ],
          }),
      );
      await replay(
        '32-execute-commit-failure-compensates',
        { ...execute, commit: 'the owner write fails' },
        () =>
          withCalls(() =>
            makeService().executeWithTx(
              writeInput({
                commitFailure: new Error('the owner write was refused'),
              }),
            ),
          ),
        () => seed({}),
      );
      await replay(
        '33-execute-commit-without-owner-reads-the-committed-owner',
        { ...execute, commit: 'answers no owner' },
        () =>
          withCalls(() =>
            makeService().executeWithTx(
              writeInput({ commitAnswer: 'nothing' }),
            ),
          ),
        () => seed({}),
      );
      await replay(
        '34-execute-committed-owner-missing',
        {
          ...execute,
          commit: 'answers no owner',
          ownerRead: 'answers nothing',
        },
        () =>
          withCalls(() =>
            makeService().executeWithTx(
              writeInput({ commitAnswer: 'nothing', ownerRead: 'nothing' }),
            ),
          ),
        () => seed({}),
      );
      await replay(
        '35-execute-committed-owner-read-fails',
        { ...execute, commit: 'answers no owner', ownerRead: 'throws' },
        () =>
          withCalls(() =>
            makeService().executeWithTx(
              writeInput({
                commitAnswer: 'nothing',
                ownerRead: new Error('the owner read failed'),
              }),
            ),
          ),
        () => seed({}),
      );
      await replay(
        '36-execute-command-gone-after-put-failure',
        { ...execute, put: 'fails', hook: 'the command is deleted during Put' },
        () =>
          withCalls(() =>
            makeService({
              putFailure: putFailure(),
              duringPut: async () => {
                await pool.query(
                  `DELETE FROM "${schema}".policy_media_write_commands WHERE request_key = $1`,
                  [REQUEST_KEY],
                );
              },
            }).executeWithTx(writeInput()),
          ),
        () => seed({}),
      );
      await replay(
        '37-execute-owned-read-fails',
        { ...execute, put: 'fails', store: 'the owned read fails' },
        () => {
          jest
            .spyOn(PostgresPolicyMediaWriteAdapter.prototype, 'attemptCommand')
            .mockRejectedValueOnce(new Error('the primary did not answer'));
          return withCalls(() =>
            makeService({ putFailure: putFailure() }).executeWithTx(
              writeInput(),
            ),
          );
        },
        () => seed({}),
      );
      await replay(
        '38-execute-claim-lost-to-another-worker',
        {
          ...execute,
          put: 'fails',
          hook: 'another worker starts compensating during Put',
        },
        () =>
          withCalls(() =>
            makeService({
              putFailure: putFailure(),
              duringPut: async () => {
                await pool.query(
                  `UPDATE "${schema}".policy_media_write_commands SET status = 'compensating', compensation_token = 'compensation-other' WHERE request_key = $1`,
                  [REQUEST_KEY],
                );
              },
            }).executeWithTx(writeInput()),
          ),
        () => seed({}),
      );
      await replay(
        '39-execute-claim-refused',
        {
          ...execute,
          put: 'fails',
          store: 'a validator refuses the compensating mark',
        },
        () =>
          withCalls(() =>
            makeService({
              putFailure: putFailure(),
              duringPut: async () => {
                await setTriggerRefusal(
                  'policy_media_write_commands',
                  "NEW.status = 'compensating'",
                );
              },
            }).executeWithTx(writeInput()),
          ),
        () => seed({}),
      );
    });

    const recover = call('recoverExpiredCommands');

    it('records the expired-command recovery', async () => {
      await replay(
        '40-recover-each-expired-status',
        {
          ...recover,
          limit: 'default',
          expired: [
            'uploading',
            'committing at now',
            'compensating with a token',
            'compensating without a token',
            'uploading without a lease',
          ],
          kept: ['uploading, lease ahead', 'committed', 'failed'],
        },
        () => withCalls(() => makeService().recoverExpiredCommands()),
        () =>
          seed({
            writeCommands: [
              storedCommand(fixed(401), 401),
              storedCommand(fixed(402), 402, {
                status: 'committing',
                lease_expires_at: RECORDED_AT,
              }),
              storedCommand(fixed(403), 403, {
                status: 'compensating',
                compensation_token: 'compensation-old',
              }),
              storedCommand(fixed(404), 404, { status: 'compensating' }),
              storedCommand(fixed(405), 405, { lease_expires_at: undefined }),
              storedCommand(fixed(406), 406, {
                lease_expires_at: new Date(RECORDED_AT.getTime() + MINUTE),
              }),
              storedCommand(fixed(407), 407, { status: 'committed' }),
              storedCommand(fixed(408), 408, { status: 'failed' }),
            ],
          }),
      );
      await replay(
        '41-recover-limit-zero-reads-one',
        { ...recover, limit: 0 },
        () => withCalls(() => makeService().recoverExpiredCommands(0)),
        () =>
          seed({
            writeCommands: [
              storedCommand(fixed(411), 411),
              storedCommand(fixed(412), 412),
            ],
          }),
      );
      await replay(
        '42-recover-limit-over-the-cap-reads-one-hundred',
        { ...recover, limit: 1000 },
        () => withCalls(() => makeService().recoverExpiredCommands(1000)),
        () =>
          seed({
            writeCommands: [
              storedCommand(fixed(421), 421),
              storedCommand(fixed(422), 422),
            ],
          }),
      );
      await replay(
        '44-recover-claim-lost-after-the-list',
        { ...recover, hook: 'another worker renews the lease after the list' },
        () => {
          const orig =
            PostgresPolicyMediaWriteAdapter.prototype.expiredCommands;
          jest
            .spyOn(PostgresPolicyMediaWriteAdapter.prototype, 'expiredCommands')
            .mockImplementationOnce(async function (
              this: PostgresPolicyMediaWriteAdapter,
              ...args
            ) {
              const rows = await orig.apply(this, args);
              await pool.query(
                `UPDATE "${schema}".policy_media_write_commands SET lease_expires_at = $2::timestamptz WHERE id = $1`,
                [
                  oid(441).toHexString(),
                  new Date(RECORDED_AT.getTime() + 2 * MINUTE).toISOString(),
                ],
              );
              return rows;
            });
          return withCalls(() => makeService().recoverExpiredCommands());
        },
        () => seed({ writeCommands: [storedCommand(fixed(441), 441)] }),
      );
      await replay(
        '45-recover-list-store-failure',
        { ...recover, store: 'failing view' },
        () =>
          withBrokenPgTable(
            pool,
            schema,
            'policy_media_write_commands',
            'id, request_key, payload_hash, owner_type, owner_id, operation, status, attempt_token, compensation_token, lease_expires_at, attempts, planned_assets, response, last_error, created_at, updated_at',
            () => withCalls(() => makeService().recoverExpiredCommands()),
          ),
        () => seed({ writeCommands: [storedCommand(fixed(451), 451)] }),
      );
      await replay(
        '46-recover-claim-refused',
        { ...recover, store: 'a validator refuses the compensating mark' },
        () => withCalls(() => makeService().recoverExpiredCommands()),
        () =>
          seed({
            writeCommands: [storedCommand(fixed(461), 461)],
            commandRefusal: "NEW.status = 'compensating'",
          }),
      );
      await replay(
        '47-recover-marker-changed',
        { ...recover, marker: 'applying', fence: 'warm' },
        () => withCalls(() => makeService().recoverExpiredCommands()),
        () =>
          seed({
            writeCommands: [storedCommand(fixed(471), 471)],
            marker: 'applying',
          }),
      );
      await replay(
        '48-recover-claims-a-compensation-with-a-planned-object',
        { ...recover, planned_assets: ['logo, confirmed'] },
        () => withCalls(() => makeService().recoverExpiredCommands()),
        () =>
          seed({
            writeCommands: [
              storedCommand(fixed(481), 481, {
                planned_assets: [
                  {
                    role: 'logo',
                    folder: MEDIA_FOLDER.BRANDS,
                    asset: plannedAsset(
                      'offer-update:recover-481:logo',
                      'attempt-481',
                      MEDIA_FOLDER.BRANDS,
                      'logo.png',
                    ),
                    upload_state: 'confirmed',
                  },
                ],
              }),
            ],
          }),
      );
    });

    it('records the scheduled recovery and its log lines', async () => {
      const scheduled = call('recoverExpiredCommandsOnSchedule');
      const saved = {
        cron: process.env.CRON_ENABLED,
        lock: process.env.SCHEDULER_LOCK_ENABLED,
      };
      const restore = () => {
        if (saved.cron === undefined) delete process.env.CRON_ENABLED;
        else process.env.CRON_ENABLED = saved.cron;
        if (saved.lock === undefined) delete process.env.SCHEDULER_LOCK_ENABLED;
        else process.env.SCHEDULER_LOCK_ENABLED = saved.lock;
      };
      try {
        process.env.CRON_ENABLED = 'true';
        delete process.env.SCHEDULER_LOCK_ENABLED;
        await replay(
          '50-scheduled-recovery-logs-the-count',
          { ...scheduled, expired: 1 },
          () =>
            withCalls(() => makeService().recoverExpiredCommandsOnSchedule()),
          () => seed({ writeCommands: [storedCommand(fixed(501), 501)] }),
        );
        await replay(
          '51-scheduled-recovery-logs-a-failure',
          { ...scheduled, store: 'a validator refuses the compensating mark' },
          () =>
            withCalls(() => makeService().recoverExpiredCommandsOnSchedule()),
          () =>
            seed({
              writeCommands: [storedCommand(fixed(511), 511)],
              commandRefusal: "NEW.status = 'compensating'",
            }),
        );
        await replay(
          '52-scheduled-recovery-quiet-when-nothing-expired',
          { ...scheduled, expired: 0 },
          () =>
            withCalls(() => makeService().recoverExpiredCommandsOnSchedule()),
          () =>
            seed({
              writeCommands: [
                storedCommand(fixed(521), 521, {
                  lease_expires_at: new Date(RECORDED_AT.getTime() + MINUTE),
                }),
              ],
            }),
        );
        process.env.CRON_ENABLED = 'false';
        await replay(
          '53-scheduled-recovery-off',
          { ...scheduled, CRON_ENABLED: 'false' },
          () =>
            withCalls(() => makeService().recoverExpiredCommandsOnSchedule()),
          () => seed({ writeCommands: [storedCommand(fixed(531), 531)] }),
        );
      } finally {
        restore();
      }
    });
  },
);
