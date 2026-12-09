import path from 'node:path';

import { HttpException } from '@nestjs/common';
import { Types } from 'mongoose';
import type { Pool } from 'pg';

import { pgSql } from 'src/data-access/postgres/pg-sql';
import {
  postgresExecutorOf,
  PostgresTransactionAdapter,
} from 'src/data-access/postgres/transaction.postgres.adapter';
import type { TransactionToken } from 'src/data-access/transaction.port';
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
  pgPolicyRecordedServiceCalls,
} from './testing/postgres-policy-recording-kit';

const RECORDINGS_DIR = path.join(
  __dirname,
  '../test-support/recorded/policy-media-write/commit',
);

const RECORDED_AT = new Date('2026-11-15T05:00:00.000Z');

function oid(serial: number): Types.ObjectId {
  return new Types.ObjectId(
    `6462600000000000000${String(serial).padStart(5, '0')}`,
  );
}

const STATE_ID = oid(1);
const OFFER_ID = oid(3);
const EXISTING_OFFER_ID = oid(9);

const REQUEST_KEY = `offer-update:${OFFER_ID.toHexString()}:media-r1`;
const PAYLOAD_HASH = '5'.repeat(64);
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
  '02-confirm-refused',
  '04-committing-mark-refused',
  '06-commit-registry-touch-refused',
  '08-commit-owner-write-raw-duplicate',
  '10-commit-claim-refused',
]);

function normalizeCommitOutput(value: unknown, name: string): unknown {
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
          media: normalizeCommitOutput(top.media, name),
          owner: normalizeCommitOutput(top.owner, name),
        };
      }
    }
  }
  if (typeof value === 'string') {
    return UUID_RE.test(value) ? '<random uuid>' : value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => normalizeCommitOutput(item, name));
  }
  if (value === null || typeof value !== 'object') return value;
  const obj = value as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj)) {
    out[k] = normalizeCommitOutput(v, name);
  }
  return out;
}

describePgPolicyRecorded(
  'policy media write commit, PG19 recorded parity (#6462 Part 7)',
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
      normalizeOutput: (output, name) => normalizeCommitOutput(output, name),
    });

    function makeFence(): PolicyIntegrityFenceService {
      const adapter = new PostgresPolicyIntegrityFenceAdapter(pool);
      return new PolicyIntegrityFenceService(adapter, adapter as never, tx);
    }

    type MediaOptions = {
      duringPut?: { nth: number; run: () => Promise<void> };
    };

    function mediaStandIn(options: MediaOptions) {
      let put = 0;
      return {
        prepareCommandOwned: async (
          upload: Express.Multer.File,
          folder: MediaFolder,
          ownerKey: string,
          attemptToken: string,
        ): Promise<PreparedCommandOwnedUpload> => {
          mediaCalls.push({
            call: 'prepareCommandOwned',
            file: upload.originalname,
            folder,
            ownerKey,
            attemptToken,
          });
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
          if (options.duringPut && put === options.duringPut.nth) {
            await options.duringPut.run();
          }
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

    function makeService(options: MediaOptions = {}): PolicyMediaWriteService {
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
        warmFence,
        cleanupAdapter,
        cleanupAdapter as never,
      );
      return new PolicyMediaWriteService(
        media as never,
        registry,
        cleanup,
        warmFence,
        new PostgresPolicyMediaWriteAdapter(pool),
        tx,
      );
    }

    function writeInput(
      overrides: Partial<PolicyMediaWriteTxInput<RecordedOwner>> & {
        duringCommit?: (token: TransactionToken, nth: number) => Promise<void>;
      } = {},
    ): PolicyMediaWriteTxInput<RecordedOwner> {
      const { duringCommit, ...input } = overrides;
      let commits = 0;
      return {
        requestKey: REQUEST_KEY,
        payloadHash: PAYLOAD_HASH,
        ownerType: 'offer',
        ownerId: OFFER_ID,
        operation: 'offer-update',
        uploads: [LOGO_UPLOAD],
        commit: async (assets, token) => {
          commits += 1;
          ownerCalls.push({
            call: 'commit',
            assets: Object.keys(assets)
              .sort()
              .map((role) => ({ role, object_key: assets[role].object_key })),
          });
          if (duringCommit) await duringCommit(token, commits);
          return OWNER;
        },
        readCommittedOwner: async () => {
          ownerCalls.push({ call: 'readCommittedOwner' });
          return OWNER;
        },
        ...input,
      };
    }

    async function setTriggerRefusal(
      table: 'policy_media_write_commands' | 'policy_media_asset_registry',
      conditionSql: string,
    ): Promise<void> {
      const fnName = `${table}_mwc_refuse_fn`;
      const trigName = `${table}_mwc_refuse_trg`;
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
          `DROP TRIGGER IF EXISTS "${table}_mwc_refuse_trg" ON "${schema}"."${table}"`,
        );
      }
    }

    async function seed(
      options: { withExistingOffer?: boolean } = {},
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
        status: 'ready',
        migration_version: 2,
        write_epoch: 0,
        createdAt: RECORDED_AT,
        updatedAt: RECORDED_AT,
      });
      if (options.withExistingOffer) {
        await pool.query(
          `
          INSERT INTO "${schema}".offers (
            id, offer_id, merchant_id, provider_offer_id, provider_merchant_id,
            offer_name, source, created_at, updated_at
          ) VALUES (
            $1, $2, $3, $4, $5, $6, 'recorded', $7::timestamptz, $7::timestamptz
          )
          `,
          [
            EXISTING_OFFER_ID.toHexString(),
            990,
            990,
            '990',
            '990',
            'Existing offer',
            RECORDED_AT.toISOString(),
          ],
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
      await seed();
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
          'policy-media-write/commit',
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

    const execute = {
      service: 'PolicyMediaWriteService',
      method: 'execute',
    };

    async function takenByAnotherWorker(): Promise<void> {
      await pool.query(
        `UPDATE "${schema}".policy_media_write_commands SET status = 'compensating', compensation_token = 'compensation-other' WHERE request_key = $1`,
        [REQUEST_KEY],
      );
    }

    it('records the upload confirm matching nothing, and its write refused', async () => {
      await replay(
        '01-confirm-matches-nothing-after-another-worker-took-the-command',
        { ...execute, put: 'another worker starts compensating during it' },
        () =>
          withCalls(() =>
            makeService({
              duringPut: { nth: 1, run: takenByAnotherWorker },
            }).executeWithTx(writeInput()),
          ),
        () => seed(),
      );
      await replay(
        '02-confirm-refused',
        { ...execute, store: 'a validator refuses a confirmed object' },
        () =>
          withCalls(() =>
            makeService({
              duringPut: {
                nth: 1,
                run: () =>
                  setTriggerRefusal(
                    'policy_media_write_commands',
                    'NEW.planned_assets::text LIKE \'%"confirmed"%\'',
                  ),
              },
            }).executeWithTx(writeInput()),
          ),
        () => seed(),
      );
    });

    it('records the committing mark matching nothing, and its write refused', async () => {
      await replay(
        '03-committing-mark-matches-nothing-after-an-object-is-planned-again',
        {
          ...execute,
          uploads: ['logo', 'banner'],
          put: 'the logo is planned again during the second',
        },
        () =>
          withCalls(() =>
            makeService({
              duringPut: {
                nth: 2,
                run: async () => {
                  await pool.query(
                    `
                    UPDATE "${schema}".policy_media_write_commands
                    SET planned_assets = jsonb_set(planned_assets, '{0,upload_state}', '"planned"'::jsonb)
                    WHERE request_key = $1
                    `,
                    [REQUEST_KEY],
                  );
                },
              },
            }).executeWithTx(
              writeInput({ uploads: [LOGO_UPLOAD, BANNER_UPLOAD] }),
            ),
          ),
        () => seed(),
      );
      await replay(
        '04-committing-mark-refused',
        { ...execute, store: 'a validator refuses the committing mark' },
        () =>
          withCalls(() =>
            makeService({
              duringPut: {
                nth: 1,
                run: () =>
                  setTriggerRefusal(
                    'policy_media_write_commands',
                    "NEW.status = 'committing'",
                  ),
              },
            }).executeWithTx(writeInput()),
          ),
        () => seed(),
      );
    });

    it('records the commit failing at each of its steps', async () => {
      await replay(
        '05-commit-owned-read-finds-nothing',
        {
          ...execute,
          commit: 'another worker takes the command before it starts',
        },
        () =>
          withCalls(async () => {
            const orig =
              PostgresPolicyMediaWriteAdapter.prototype.committingCommand;
            let taken = false;
            const spy = jest
              .spyOn(
                PostgresPolicyMediaWriteAdapter.prototype,
                'committingCommand',
              )
              .mockImplementation(async function (
                this: PostgresPolicyMediaWriteAdapter,
                ...args
              ) {
                if (!taken) {
                  taken = true;
                  await takenByAnotherWorker();
                  return null;
                }
                return orig.apply(this, args);
              });
            try {
              return await makeService().executeWithTx(writeInput());
            } finally {
              spy.mockRestore();
            }
          }),
        () => seed(),
      );
      await replay(
        '06-commit-registry-touch-refused',
        { ...execute, store: 'a validator refuses the registry touch' },
        () =>
          withCalls(() =>
            makeService({
              duringPut: {
                nth: 1,
                run: () =>
                  setTriggerRefusal(
                    'policy_media_asset_registry',
                    "NEW.state = 'active' AND NEW.revision >= 2",
                  ),
              },
            }).executeWithTx(writeInput()),
          ),
        () => seed(),
      );
      await replay(
        '07-commit-registry-conflict-at-the-touch',
        { ...execute, registry: 'the logo starts deleting during the Put' },
        () =>
          withCalls(() =>
            makeService({
              duringPut: {
                nth: 1,
                run: async () => {
                  await pool.query(
                    `UPDATE "${schema}".policy_media_asset_registry SET state = 'deleting' WHERE url = $1`,
                    [urlOf('logo')],
                  );
                },
              },
            }).executeWithTx(writeInput()),
          ),
        () => seed(),
      );
      await replay(
        '08-commit-owner-write-raw-duplicate',
        {
          ...execute,
          commit: 'the owner write inserts an offer id that is taken',
        },
        () =>
          withCalls(() =>
            makeService().executeWithTx(
              writeInput({
                duringCommit: async (token) => {
                  const exec = postgresExecutorOf(token);
                  await exec.query(
                    pgSql`
                      INSERT INTO public.offers (
                        id, offer_id, merchant_id, provider_offer_id, provider_merchant_id,
                        offer_name, source, created_at, updated_at
                      ) VALUES (
                        ${EXISTING_OFFER_ID.toHexString()}, 990, 990, '990', '990',
                        'Duplicate offer', 'recorded', ${RECORDED_AT.toISOString()}::timestamptz, ${RECORDED_AT.toISOString()}::timestamptz
                      )
                    `,
                  );
                },
              }),
            ),
          ),
        () => seed({ withExistingOffer: true }),
      );
      await replay(
        '09-commit-claim-matches-nothing-after-the-owner-write-changed-the-command',
        {
          ...execute,
          commit:
            'the owner write marks the command compensating with its session',
        },
        () =>
          withCalls(() =>
            makeService().executeWithTx(
              writeInput({
                duringCommit: async (token) => {
                  const exec = postgresExecutorOf(token);
                  await exec.query(
                    pgSql`UPDATE public.policy_media_write_commands SET status = 'compensating' WHERE request_key = ${REQUEST_KEY}`,
                  );
                },
              }),
            ),
          ),
        () => seed(),
      );
      await replay(
        '10-commit-claim-refused',
        { ...execute, store: 'a validator refuses the committed mark' },
        () =>
          withCalls(() =>
            makeService({
              duringPut: {
                nth: 1,
                run: () =>
                  setTriggerRefusal(
                    'policy_media_write_commands',
                    "NEW.status = 'committed'",
                  ),
              },
            }).executeWithTx(writeInput()),
          ),
        () => seed(),
      );
    });

    it('records a write conflict that runs the commit again, owner write included', async () => {
      await replay(
        '11-commit-write-conflict-runs-the-owner-write-again',
        {
          ...execute,
          commit:
            'another writer changes the command during the first owner write',
        },
        () =>
          withCalls(() =>
            makeService().executeWithTx(
              writeInput({
                duringCommit: async (_token, nth) => {
                  if (nth !== 1) return;
                  await pool.query(
                    `UPDATE "${schema}".policy_media_write_commands SET last_error = 'another writer touched it' WHERE request_key = $1`,
                    [REQUEST_KEY],
                  );
                  throw Object.assign(
                    new Error(
                      'could not serialize access due to concurrent update',
                    ),
                    { code: '40001' },
                  );
                },
              }),
            ),
          ),
        () => seed(),
      );
    });
  },
);
