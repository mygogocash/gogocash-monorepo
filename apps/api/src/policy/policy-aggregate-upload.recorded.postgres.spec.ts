import { createHash, randomUUID } from 'node:crypto';
import path from 'node:path';

import { HttpException } from '@nestjs/common';
import { Types } from 'mongoose';
import type { Pool } from 'pg';

import type {
  CommandOwnedStoredMediaAsset,
  PreparedCommandOwnedUpload,
} from 'src/media/stored-media.service';

import { CategoryIntegrityService } from './category-integrity.service';
import type { AggregatePolicyCommandDto } from './dto/aggregate-policy.dto';
import { PostgresPolicyAggregateAdapter } from './policy-aggregate.postgres.adapter';
import { PolicyAggregateService } from './policy-aggregate.service';
import { CATEGORY_INTEGRITY_MIGRATION_VERSION } from './policy-integrity-fence.service';
import { PostgresPolicyMediaAssetRegistryAdapter } from './policy-media-asset-registry.postgres.adapter';
import { policyMediaUrlHash } from './policy-media-asset-registry.service';
import {
  assertAllPolicyStepsReplayed,
  bootPgPolicyApp,
  describePgPolicyRecorded,
  insertPgPolicyIntegrityState,
  pgPolicyRecordedServiceCalls,
} from './testing/postgres-policy-recording-kit';

jest.mock('node:crypto', () => ({
  ...jest.requireActual<typeof import('node:crypto')>('node:crypto'),
  randomUUID: jest.fn(),
}));

const RECORDINGS_DIR = path.join(
  __dirname,
  '../test-support/recorded/policy-aggregate-upload',
);
const REQUEST_KEY = 'recorded-category-upload';
const NOW = new Date('2026-11-15T05:00:00.000Z');

const media = {
  prepareCommandOwned: jest.fn(),
  putCommandOwned: jest.fn(),
  deleteCommandOwnedStrict: jest.fn(),
};

function banner(name = 'default.png'): Express.Multer.File {
  const buffer = Buffer.from(name);
  return {
    fieldname: 'default_banner',
    originalname: name,
    encoding: '7bit',
    mimetype: 'image/png',
    size: buffer.length,
    buffer,
  } as Express.Multer.File;
}

function makeRequest(
  requestKey = REQUEST_KEY,
  categoryId?: string,
): AggregatePolicyCommandDto {
  return {
    request_key: requestKey,
    category_id: categoryId,
    category_name: 'Recorded Travel',
    icon_key: 'travel',
    policy: JSON.stringify({
      category_id: categoryId ?? '__new__',
      terms: { primary_locale: 'en', translations: { en: 'Recorded terms' } },
      banner: { primary_locale: 'en', translations: { en: 'Recorded banner' } },
    }),
  };
}

async function refusal(run: Promise<unknown>, status: number) {
  try {
    await run;
    throw new Error('The aggregate unexpectedly succeeded');
  } catch (error) {
    if (!(error instanceof HttpException)) throw error;
    expect(error.getStatus()).toBe(status);
    return { status, body: error.getResponse() };
  }
}

function latch() {
  let release!: () => void;
  const ready = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { ready, release };
}

function normalizeAggregateOutput(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(normalizeAggregateOutput);
  if (value === null || typeof value !== 'object') return value;
  const obj = value as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj)) {
    if (k === '__v') continue;
    if (
      (k === '_id' || k === 'category_id') &&
      typeof v === 'string' &&
      /^[0-9a-f]{24}$/.test(v)
    ) {
      out[k] = '<object-id>';
      continue;
    }
    out[k] = normalizeAggregateOutput(v);
  }
  return out;
}

describePgPolicyRecorded(
  'policy aggregate uploads, PG19 recorded parity (#6462 Part 13)',
  () => {
    jest.setTimeout(60_000);
    const schema = 'public';
    let pool: Pool;
    let closeApp: () => Promise<void>;
    let service: PolicyAggregateService;
    let integrity: CategoryIntegrityService;

    const record = pgPolicyRecordedServiceCalls(RECORDINGS_DIR, {
      normalizeOutput: (output) => normalizeAggregateOutput(output),
    });

    beforeAll(async () => {
      jest.useFakeTimers({
        now: NOW,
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
      const booted = await bootPgPolicyApp({ mediaStandIn: media });
      pool = booted.pool;
      closeApp = booted.close;
      service = booted.app.get(PolicyAggregateService);
      integrity = booted.app.get(CategoryIntegrityService);
    });

    beforeEach(async () => {
      let issued = 0;
      jest
        .mocked(randomUUID)
        .mockImplementation(
          () => `00000000-0000-4000-8000-${String(++issued).padStart(12, '0')}`,
        );
      const ids = Types.ObjectId as unknown as {
        PROCESS_UNIQUE: Uint8Array;
        index: number;
      };
      ids.PROCESS_UNIQUE = new Uint8Array([6, 4, 6, 2, 13]);
      ids.index = 0;

      for (const table of [
        'policy_media_cleanup',
        'policy_media_asset_registry',
        'policy_lifecycle_commands',
        'policy_category_sources',
        'policies',
        'categories',
        'policy_integrity_states',
      ]) {
        await pool.query(`DELETE FROM "${schema}"."${table}"`);
      }

      await insertPgPolicyIntegrityState(pool, schema, {
        _id: new Types.ObjectId('646213000000000000000001'),
        key: 'category-integrity',
        status: 'ready',
        migration_version: CATEGORY_INTEGRITY_MIGRATION_VERSION,
        write_epoch: 0,
        createdAt: NOW,
        updatedAt: NOW,
      });

      await integrity.assertReady(true);
      await service.getTransactionCapability(true);

      media.prepareCommandOwned.mockImplementation(
        async (
          file: Express.Multer.File,
          _folder: string,
          ownerKey: string,
          attempt: string,
        ): Promise<PreparedCommandOwnedUpload> => {
          const objectKey = `categories/${ownerKey}/${attempt}/${file.originalname}`;
          return {
            file,
            access: 'public',
            asset: {
              provider: 'r2',
              ownership: 'command-owned',
              owner_key: ownerKey,
              owner_attempt_token: attempt,
              bucket: 'recorded-media',
              object_key: objectKey,
              url: `https://media.example/${objectKey}`,
              sha256: createHash('sha256').update(file.buffer).digest('hex'),
              original_name: file.originalname,
              content_type: file.mimetype,
              uploaded_at: NOW,
            },
          };
        },
      );
      media.putCommandOwned.mockImplementation(
        async (prepared: PreparedCommandOwnedUpload) => prepared.asset,
      );
      media.deleteCommandOwnedStrict.mockImplementation(
        async (_asset: CommandOwnedStoredMediaAsset) => undefined,
      );
    });

    afterEach(() => {
      jest.restoreAllMocks();
      jest.clearAllMocks();
    });

    afterAll(async () => {
      jest.useRealTimers();
      try {
        assertAllPolicyStepsReplayed(
          record.unreplayed,
          'policy-aggregate-upload',
        );
      } finally {
        if (closeApp) await closeApp();
      }
    });

    it('create-upload-concurrent-refusal-and-replay', async () => {
      const dto = makeRequest();
      const file = banner();
      const reachedPut = latch();
      const releasePut = latch();
      const put = media.putCommandOwned.getMockImplementation()!;
      media.putCommandOwned.mockImplementationOnce(
        async (...args: unknown[]) => {
          const result: unknown = await put(...args);
          reachedPut.release();
          await releasePut.ready;
          return result;
        },
      );

      await record(
        'create-upload-concurrent-refusal-and-replay',
        { dto, banner: file.originalname },
        async () => {
          const first = service.execute(dto, file);
          let rival: Awaited<ReturnType<typeof refusal>>;
          try {
            await Promise.race([
              reachedPut.ready,
              first.then(() => {
                throw new Error('The aggregate finished before Put');
              }),
            ]);
            rival = await refusal(service.execute(dto, file), 409);
          } finally {
            releasePut.release();
            await first;
          }
          const committed = await first;
          const replay = await service.execute(dto, file);
          expect(replay).toEqual(committed);
          expect(media.prepareCommandOwned).toHaveBeenCalledTimes(1);
          expect(media.putCommandOwned).toHaveBeenCalledTimes(1);
          expect(media.deleteCommandOwnedStrict).not.toHaveBeenCalled();
          return { committed, rival, replay };
        },
      );
    });

    it('replace-upload-and-delete-the-previous-object', async () => {
      const created = await service.execute(makeRequest(), banner());
      const categoryId = String(created.category._id);
      const dto = makeRequest('recorded-category-replacement', categoryId);
      const file = banner('replacement.png');

      await record(
        'replace-upload-and-delete-the-previous-object',
        { dto, banner: file.originalname },
        async () => {
          const replaced = await service.execute(dto, file);
          expect(replaced.category._id).toBe(categoryId);
          expect(replaced.category.revision).toBe(2);
          expect(media.deleteCommandOwnedStrict).toHaveBeenCalledTimes(1);
          return replaced;
        },
      );
    });

    it('lost-attempt-before-journal-refuses-without-put', async () => {
      const dto = makeRequest();
      const file = banner();
      const prepare = media.prepareCommandOwned.getMockImplementation()!;
      media.prepareCommandOwned.mockImplementationOnce(
        async (...args: unknown[]) => {
          const prepared: unknown = await prepare(...args);
          await pool.query(
            `UPDATE "${schema}".policy_lifecycle_commands SET attempt_token = $2 WHERE request_key = $1`,
            [dto.request_key, 'rival-attempt'],
          );
          return prepared;
        },
      );
      await record(
        'lost-attempt-before-journal-refuses-without-put',
        { dto, banner: file.originalname },
        async () => {
          const result = await refusal(service.execute(dto, file), 409);
          expect(media.putCommandOwned).not.toHaveBeenCalled();
          expect(media.deleteCommandOwnedStrict).not.toHaveBeenCalled();
          return result;
        },
      );
    });

    it('lost-attempt-during-put-refuses-without-commit', async () => {
      const dto = makeRequest();
      const file = banner();
      const put = media.putCommandOwned.getMockImplementation()!;
      media.putCommandOwned.mockImplementationOnce(
        async (...args: unknown[]) => {
          const result: unknown = await put(...args);
          await pool.query(
            `UPDATE "${schema}".policy_lifecycle_commands SET attempt_token = $2 WHERE request_key = $1`,
            [dto.request_key, 'rival-attempt'],
          );
          return result;
        },
      );
      await record(
        'lost-attempt-during-put-refuses-without-commit',
        { dto, banner: file.originalname },
        async () => {
          const result = await refusal(service.execute(dto, file), 409);
          const countRes = await pool.query<{ count: string }>(
            `SELECT count(*)::text AS count FROM "${schema}".categories`,
          );
          expect(Number(countRes.rows[0]?.count ?? 0)).toBe(0);
          expect(media.deleteCommandOwnedStrict).not.toHaveBeenCalled();
          return result;
        },
      );
    });

    it('duplicate-registry-url-refuses-and-rolls-back-the-journal', async () => {
      const dto = makeRequest();
      const file = banner();
      const prepare = media.prepareCommandOwned.getMockImplementation()!;
      media.prepareCommandOwned.mockImplementationOnce(
        async (...args: unknown[]) => {
          const prepared = (await prepare(
            ...args,
          )) as PreparedCommandOwnedUpload;
          await pool.query(
            `
            INSERT INTO "${schema}".policy_media_asset_registry (
              id, url_hash, url, state, revision, provider, ownership,
              owner_key, owner_attempt_token, bucket, object_key,
              content_sha256, original_name, created_at, updated_at
            ) VALUES (
              $1, $2, $3, 'active', 1, 'r2', 'command-owned',
              'another-command', 'another-attempt', 'recorded-media', 'categories/another/default.png',
              $4, 'default.png', $5::timestamptz, $5::timestamptz
            )
            `,
            [
              '646213000000000000000002',
              policyMediaUrlHash(prepared.asset.url),
              prepared.asset.url,
              prepared.asset.sha256,
              NOW.toISOString(),
            ],
          );
          return prepared;
        },
      );
      await record(
        'duplicate-registry-url-refuses-and-rolls-back-the-journal',
        { dto, banner: file.originalname },
        async () => {
          const result = await refusal(service.execute(dto, file), 409);
          expect(result.body).toMatchObject({
            code: 'POLICY_MEDIA_ASSET_REGISTRY_CONFLICT',
          });
          expect(media.putCommandOwned).not.toHaveBeenCalled();
          const cmdRes = await pool.query<{
            status: string;
            upload_state: string | null;
            planned_asset: unknown;
          }>(
            `SELECT status, upload_state, planned_asset FROM "${schema}".policy_lifecycle_commands WHERE request_key = $1`,
            [REQUEST_KEY],
          );
          expect(cmdRes.rows[0]?.status).toBe('failed');
          expect(cmdRes.rows[0]?.upload_state).toBeNull();
          expect(cmdRes.rows[0]?.planned_asset).toBeNull();
          return result;
        },
      );
    });

    it.each([
      {
        name: 'abort-after-journal-and-registry-write',
        step: 'registry' as const,
        epoch: 1,
        upload: null as string | null,
        registered: 0,
        puts: 0,
      },
      {
        name: 'abort-after-confirm-write',
        step: 'confirm' as const,
        epoch: 2,
        upload: 'planned' as string | null,
        registered: 1,
        puts: 1,
      },
      {
        name: 'abort-after-aggregate-commit-write',
        step: 'commit' as const,
        epoch: 3,
        upload: 'confirmed' as string | null,
        registered: 1,
        puts: 1,
      },
    ])('$name', async ({ name, step, epoch, upload, registered, puts }) => {
      const fault = new Error(name);
      let injected = false;
      let inspected = false;

      if (step === 'registry') {
        const orig =
          PostgresPolicyMediaAssetRegistryAdapter.prototype.registerActive;
        jest
          .spyOn(
            PostgresPolicyMediaAssetRegistryAdapter.prototype,
            'registerActive',
          )
          .mockImplementation(async function (
            this: PostgresPolicyMediaAssetRegistryAdapter,
            ...args
          ) {
            const res = await orig.apply(this, args);
            if (!injected) {
              injected = true;
              throw fault;
            }
            return res;
          });
      } else if (step === 'confirm') {
        const orig = PostgresPolicyAggregateAdapter.prototype.confirmUpload;
        jest
          .spyOn(PostgresPolicyAggregateAdapter.prototype, 'confirmUpload')
          .mockImplementation(async function (
            this: PostgresPolicyAggregateAdapter,
            ...args
          ) {
            const res = await orig.apply(this, args);
            if (!injected) {
              injected = true;
              throw fault;
            }
            return res;
          });
      } else {
        const orig = PostgresPolicyAggregateAdapter.prototype.commitCommand;
        jest
          .spyOn(PostgresPolicyAggregateAdapter.prototype, 'commitCommand')
          .mockImplementation(async function (
            this: PostgresPolicyAggregateAdapter,
            ...args
          ) {
            const res = await orig.apply(this, args);
            if (!injected) {
              injected = true;
              throw fault;
            }
            return res;
          });
      }

      const origComp =
        PostgresPolicyAggregateAdapter.prototype.beginCompensation;
      jest
        .spyOn(PostgresPolicyAggregateAdapter.prototype, 'beginCompensation')
        .mockImplementation(async function (
          this: PostgresPolicyAggregateAdapter,
          ...args
        ) {
          const cmdRes = await pool.query<{
            status: string;
            upload_state: string | null;
          }>(
            `SELECT status, upload_state FROM "${schema}".policy_lifecycle_commands WHERE request_key = $1`,
            [REQUEST_KEY],
          );
          const stateRes = await pool.query<{ write_epoch: number }>(
            `SELECT write_epoch FROM "${schema}".policy_integrity_states WHERE key = 'category-integrity'`,
          );
          const regRes = await pool.query<{ count: string }>(
            `SELECT count(*)::text AS count FROM "${schema}".policy_media_asset_registry`,
          );
          expect(cmdRes.rows[0]?.status).toBe('processing');
          expect(cmdRes.rows[0]?.upload_state).toBe(upload);
          expect(stateRes.rows[0]?.write_epoch).toBe(epoch);
          expect(Number(regRes.rows[0]?.count ?? 0)).toBe(registered);
          for (const table of [
            'categories',
            'policies',
            'policy_category_sources',
          ]) {
            const cRes = await pool.query<{ count: string }>(
              `SELECT count(*)::text AS count FROM "${schema}"."${table}"`,
            );
            expect(Number(cRes.rows[0]?.count ?? 0)).toBe(0);
          }
          inspected = true;
          return origComp.apply(this, args);
        });

      const dto = makeRequest();
      const file = banner();
      await record(
        name,
        { dto, banner: file.originalname, failureAfterWrite: name },
        async () => {
          await expect(service.execute(dto, file)).rejects.toBe(fault);
          expect(injected).toBe(true);
          expect(inspected).toBe(true);
          expect(media.putCommandOwned).toHaveBeenCalledTimes(puts);
          return { error: fault.message };
        },
      );
    });
  },
);
