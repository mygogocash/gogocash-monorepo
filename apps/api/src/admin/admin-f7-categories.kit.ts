import * as nodeCrypto from 'node:crypto';
import path from 'node:path';

import { type INestApplication } from '@nestjs/common';
import type { Types } from 'mongoose';

import { PostgresCountriesAdapter } from 'src/countries/countries.postgres.adapter';
import { pgSql, pgTable } from 'src/data-access/postgres/pg-sql';
import { CategoryIntegrityPort } from 'src/policy/category-integrity.port';
import { PostgresCategoryIntegrityAdapter } from 'src/policy/category-integrity.postgres.adapter';
import {
  CATEGORY_INTEGRITY_MIGRATION_VERSION,
  CATEGORY_INTEGRITY_STATE_KEY,
} from 'src/policy/policy-integrity-fence.service';
import { PolicyIntegrityFencePort } from 'src/policy/policy-integrity-fence.port';
import { PostgresPolicyIntegrityFenceAdapter } from 'src/policy/policy-integrity-fence.postgres.adapter';
import { PolicyMediaAssetRegistryPort } from 'src/policy/policy-media-asset-registry.port';
import { PostgresPolicyMediaAssetRegistryAdapter } from 'src/policy/policy-media-asset-registry.postgres.adapter';
import { PolicyMediaCleanupPort } from 'src/policy/policy-media-cleanup.port';
import { PostgresPolicyMediaCleanupAdapter } from 'src/policy/policy-media-cleanup.postgres.adapter';
import { PolicyMediaWritePort } from 'src/policy/policy-media-write.port';
import { PostgresPolicyMediaWriteAdapter } from 'src/policy/policy-media-write.postgres.adapter';
import type { RecordedRequest } from 'src/test-support/recorded-response';

import { AdminActivityPort } from './activity/admin-activity.port';
import { PostgresAdminActivityAdapter } from './activity/admin-activity.postgres.adapter';
import { AdminCategoryPort } from './admin-category.port';
import { PostgresAdminCategoryAdapter } from './admin-category.postgres.adapter';
import { createAdminF7OfferRoutesApp } from './admin-f7-offer-routes.kit';
import {
  checkEveryStepReplayed,
  hexOf,
  replayAdminF7Http,
  startAdminF7Pg,
  truncateAdminF7Tables,
  type AdminF7PgContext,
} from './admin-f7-pg.kit';
import {
  pinObjectIds,
  type Row,
} from './brand-grouping/testing/recorded-effects';
import {
  asCaller,
  rejectCalls,
  setStepClock,
} from './brand-grouping/testing/recording-kit';
import {
  CALLERS,
  MEDIA,
  SEEDED_AT,
  aliasRow,
  categoryId,
  categoryRow,
  cleanupId,
  commandId,
  createCategory,
  createCategoryText,
  offerId,
  registryId,
  updateCategory,
  updateCategoryForm,
  uuidOf,
  withInstalled,
  type CategoryWorld,
  type Install,
  type SwitchState,
} from './testing/category-routes-app';

export {
  CALLERS,
  MEDIA,
  SEEDED_AT,
  aliasRow,
  categoryId,
  categoryRow,
  cleanupId,
  commandId,
  createCategory,
  createCategoryText,
  offerId,
  registryId,
  updateCategory,
  updateCategoryForm,
  uuidOf,
  withInstalled,
  type CategoryWorld,
  type Install,
  type SwitchState,
};

const STEP_BASE = new Date('2026-11-15T05:00:00.000Z');

export type CategoryStepOptions = {
  world?: CategoryWorld;
  state?: SwitchState;
  as?: Row;
  around?: (go: () => Promise<void>) => Promise<void>;
};

type MediaMethod =
  | 'replace'
  | 'prepareCommandOwned'
  | 'putCommandOwned'
  | 'deleteCommandOwnedStrict';

type UploadFile = { originalname?: string; mimetype?: string; buffer?: Buffer };

export type CategoryPortBucket =
  | 'adminCategory'
  | 'categoryIntegrity'
  | 'policyIntegrityFence'
  | 'policyMediaWrite'
  | 'policyMediaCleanup'
  | 'policyMediaRegistry'
  | 'adminActivity';

type NthAction =
  | { kind: 'reject'; reason: () => unknown }
  | { kind: 'resolve'; value: unknown };

type NthHook = {
  when: 'before' | 'after';
  fn: (ctx: AdminF7PgContext) => Promise<void>;
};

function wrapPort<T extends object>(
  target: T,
  bucket: CategoryPortBucket,
  failing: Map<string, Map<number, NthAction>>,
  hooks: Map<string, Map<number, NthHook>>,
  calls: Map<string, number>,
  getCtx: () => AdminF7PgContext,
): T {
  return new Proxy(target, {
    get(t, prop, receiver) {
      const value = Reflect.get(t, prop, receiver);
      if (typeof value !== 'function' || typeof prop !== 'string') return value;
      return async (...args: unknown[]) => {
        const key = `${bucket}:${prop}`;
        const nth = (calls.get(key) ?? 0) + 1;
        calls.set(key, nth);
        const hook = hooks.get(key)?.get(nth);
        if (hook?.when === 'before') {
          await hook.fn(getCtx());
        }
        const action = failing.get(key)?.get(nth);
        if (action) {
          if (action.kind === 'resolve') return action.value;
          throw action.reason();
        }
        const result = await (
          value as (...a: unknown[]) => Promise<unknown>
        ).apply(t, args);
        if (hook?.when === 'after') {
          await hook.fn(getCtx());
        }
        return result;
      };
    },
  });
}

function stateId(n: number): string {
  return `24c006${n.toString(16).padStart(18, '0')}`;
}

function stateRow(row: Row = {}): Row {
  return {
    _id: stateId(1),
    key: CATEGORY_INTEGRITY_STATE_KEY,
    migration_version: CATEGORY_INTEGRITY_MIGRATION_VERSION,
    status: 'ready',
    write_epoch: 0,
    applied_at: SEEDED_AT,
    createdAt: SEEDED_AT,
    updatedAt: SEEDED_AT,
    ...row,
  };
}

const OTHER_MARKER: Row = {
  _id: stateId(0),
  key: 'synthetic-other-integrity',
  migration_version: CATEGORY_INTEGRITY_MIGRATION_VERSION,
  status: 'ready',
  write_epoch: 0,
  applied_at: SEEDED_AT,
  createdAt: SEEDED_AT,
  updatedAt: SEEDED_AT,
};

function toDateOrNull(v: unknown): Date | null {
  if (v === undefined || v === null) return null;
  return v instanceof Date ? v : new Date(String(v));
}

export function useAdminF7CategoryRoutesApp(
  name: string,
  caller: Row,
  seeds: () => CategoryWorld,
  opts: { notPostgres?: readonly string[] } = {},
) {
  const dir = path.join(__dirname, `../test-support/recorded/${name}`);
  let ctx: AdminF7PgContext;
  let app: INestApplication;
  let prevR2BaseUrl: string | undefined;
  let prevJwtSecret: string | undefined;
  let uuids = 0;
  let uuidSpy: jest.SpyInstance | undefined;
  const replayed = new Set<string>();
  const portFailing = new Map<string, Map<number, NthAction>>();
  const portHooks = new Map<string, Map<number, NthHook>>();
  const portCalls = new Map<string, number>();
  const mediaFailing = new Map<MediaMethod, Set<number>>();
  const mediaCalls = new Map<MediaMethod, number>();

  function mediaCall(method: MediaMethod): void {
    const nth = (mediaCalls.get(method) ?? 0) + 1;
    mediaCalls.set(method, nth);
    if (mediaFailing.get(method)?.has(nth)) {
      throw new Error('image store down');
    }
  }

  beforeAll(async () => {
    prevR2BaseUrl = process.env.R2_PUBLIC_BASE_URL;
    prevJwtSecret = process.env.JWT_ADMIN_SECRET;
    process.env.R2_PUBLIC_BASE_URL = MEDIA;
    process.env.JWT_ADMIN_SECRET = 'recorded-secret';
    ctx = await startAdminF7Pg(name.replace(/[^a-z0-9]/gi, '_'));
    jest.useFakeTimers({
      now: SEEDED_AT,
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
    uuidSpy = jest
      .spyOn(
        jest.requireActual<typeof import('node:crypto')>('node:crypto'),
        'randomUUID',
      )
      .mockImplementation(
        () => uuidOf(++uuids) as ReturnType<typeof nodeCrypto.randomUUID>,
      );

    const getCtx = () => ctx;
    app = await createAdminF7OfferRoutesApp(ctx, {
      adminCategory: wrapPort(
        new PostgresAdminCategoryAdapter(ctx.pool, ctx.schema),
        'adminCategory',
        portFailing,
        portHooks,
        portCalls,
        getCtx,
      ) as AdminCategoryPort,
      categoryIntegrity: wrapPort(
        new PostgresCategoryIntegrityAdapter(ctx.pool, ctx.schema),
        'categoryIntegrity',
        portFailing,
        portHooks,
        portCalls,
        getCtx,
      ) as CategoryIntegrityPort,
      policyIntegrityFence: wrapPort(
        new PostgresPolicyIntegrityFenceAdapter(ctx.pool, ctx.schema),
        'policyIntegrityFence',
        portFailing,
        portHooks,
        portCalls,
        getCtx,
      ) as PolicyIntegrityFencePort,
      policyMediaWrite: wrapPort(
        new PostgresPolicyMediaWriteAdapter(ctx.pool, ctx.schema),
        'policyMediaWrite',
        portFailing,
        portHooks,
        portCalls,
        getCtx,
      ) as PolicyMediaWritePort,
      policyMediaCleanup: wrapPort(
        new PostgresPolicyMediaCleanupAdapter(ctx.pool, ctx.schema),
        'policyMediaCleanup',
        portFailing,
        portHooks,
        portCalls,
        getCtx,
      ) as PolicyMediaCleanupPort,
      policyMediaRegistry: wrapPort(
        new PostgresPolicyMediaAssetRegistryAdapter(ctx.pool, ctx.schema),
        'policyMediaRegistry',
        portFailing,
        portHooks,
        portCalls,
        getCtx,
      ) as PolicyMediaAssetRegistryPort,
      adminActivity: wrapPort(
        new PostgresAdminActivityAdapter(ctx.pool, ctx.schema),
        'adminActivity',
        portFailing,
        portHooks,
        portCalls,
        getCtx,
      ) as AdminActivityPort,
      countries: new PostgresCountriesAdapter(ctx.pool, ctx.schema),
      getCaller: () => caller,
      storedMediaService: {
        replace: async (file: UploadFile, folder: string) => {
          mediaCall('replace');
          return `${MEDIA}/${folder}/${file.originalname ?? 'image'}`;
        },
        prepareCommandOwned: async (
          file: UploadFile,
          folder: string,
          ownerKey: string,
          ownerAttemptToken: string,
        ) => {
          mediaCall('prepareCommandOwned');
          const bytes = file.buffer ?? Buffer.alloc(0);
          const origName = file.originalname ?? 'image.png';
          const objectKey = `${folder}/${ownerKey.replace(/:/g, '/')}/${ownerAttemptToken}/${origName}`;
          return {
            asset: {
              provider: 'r2',
              ownership: 'command-owned',
              owner_key: ownerKey,
              owner_attempt_token: ownerAttemptToken,
              url: `${MEDIA}/${objectKey}`,
              bucket: 'synthetic-bucket',
              object_key: objectKey,
              sha256: nodeCrypto
                .createHash('sha256')
                .update(bytes)
                .digest('hex'),
              original_name: origName,
              content_type: file.mimetype ?? 'image/png',
              uploaded_at: new Date(),
              size_bytes: bytes.length,
            },
            file,
            access: 'public',
          };
        },
        putCommandOwned: async (prepared: { asset: unknown }) => {
          mediaCall('putCommandOwned');
          return prepared.asset;
        },
        deleteCommandOwnedStrict: async () => {
          mediaCall('deleteCommandOwnedStrict');
        },
      },
    });
  });

  afterAll(async () => {
    uuidSpy?.mockRestore();
    jest.useRealTimers();
    if (prevR2BaseUrl === undefined) delete process.env.R2_PUBLIC_BASE_URL;
    else process.env.R2_PUBLIC_BASE_URL = prevR2BaseUrl;
    if (prevJwtSecret === undefined) delete process.env.JWT_ADMIN_SECRET;
    else process.env.JWT_ADMIN_SECRET = prevJwtSecret;
    await app?.close();
    await ctx?.close();
    for (const f of opts.notPostgres ?? []) replayed.add(f);
    checkEveryStepReplayed(replayed, dir);
  });

  async function seedWorld(
    world: CategoryWorld,
    state: SwitchState,
  ): Promise<void> {
    await truncateAdminF7Tables(ctx, [
      'admin_activity_events',
      'categories',
      'policy_category_sources',
      'policy_integrity_states',
      'policy_media_write_commands',
      'policy_media_cleanup',
      'policy_media_asset_registry',
      'policy_lifecycle_commands',
      'offers',
      'brands',
      'policies',
    ]);

    if (world.categories?.length) {
      const tbl = pgTable('categories', ctx.schema);
      for (const r of world.categories) {
        const hasNorm = 'name_normalized' in r;
        const normKind = !hasNorm
          ? null
          : r.name_normalized === null
            ? 'null'
            : 'string';
        const hasStatus = 'lifecycle_status' in r;
        const statusKind = !hasStatus
          ? null
          : r.lifecycle_status === null
            ? 'null'
            : 'enum';
        const hasRev = 'revision' in r;
        const revNum = typeof r.revision === 'number' ? r.revision : null;
        const revText = typeof r.revision === 'string' ? r.revision : null;
        const revKind = !hasRev
          ? null
          : r.revision === null
            ? 'null'
            : typeof r.revision === 'number'
              ? 'number'
              : 'string';
        await ctx.db.execute(
          pgSql`INSERT INTO ${tbl} (
            id, name, name_normalized, name_normalized_kind,
            lifecycle_status, lifecycle_status_kind,
            revision, revision_text, revision_kind,
            image, banner, image_asset, banner_asset,
            created_at, updated_at
          ) VALUES (
            ${hexOf(r._id as Types.ObjectId | string)},
            ${(r.name as string | undefined) ?? null},
            ${typeof r.name_normalized === 'string' ? r.name_normalized : null},
            ${normKind},
            ${typeof r.lifecycle_status === 'string' ? r.lifecycle_status : null},
            ${statusKind},
            ${revNum},
            ${revText},
            ${revKind},
            ${'image' in r ? JSON.stringify(r.image) : null}::jsonb,
            ${'banner' in r ? JSON.stringify(r.banner) : null}::jsonb,
            ${r.image_asset ? JSON.stringify(r.image_asset) : null}::jsonb,
            ${r.banner_asset ? JSON.stringify(r.banner_asset) : null}::jsonb,
            ${toDateOrNull(r.createdAt) ?? SEEDED_AT},
            ${toDateOrNull(r.updatedAt) ?? SEEDED_AT}
          )`,
        );
      }
    }

    if (world.aliases?.length) {
      const tbl = pgTable('policy_category_sources', ctx.schema);
      for (const r of world.aliases) {
        await ctx.db.execute(
          pgSql`INSERT INTO ${tbl} (
            id, category_id, source, source_key, request_key,
            active, tombstoned, revision, created_at, updated_at
          ) VALUES (
            ${hexOf(r._id as Types.ObjectId | string)},
            ${hexOf(r.category_id as Types.ObjectId | string)},
            ${String(r.source)},
            ${String(r.source_key)},
            ${String(r.request_key)},
            ${Boolean(r.active)},
            ${Boolean(r.tombstoned)},
            ${Number(r.revision ?? 1)},
            ${toDateOrNull(r.createdAt) ?? SEEDED_AT},
            ${toDateOrNull(r.updatedAt) ?? SEEDED_AT}
          )`,
        );
      }
    }

    const marker =
      state === 'legacy'
        ? []
        : state === 'ready'
          ? [stateRow()]
          : state === 'version-1'
            ? [stateRow({ migration_version: 1 })]
            : [stateRow({ status: state })];
    const statesTbl = pgTable('policy_integrity_states', ctx.schema);
    for (const r of [OTHER_MARKER, ...marker]) {
      await ctx.db.execute(
        pgSql`INSERT INTO ${statesTbl} (
          id, key, migration_version, status, applied_at, write_epoch,
          created_at, updated_at
        ) VALUES (
          ${hexOf(r._id as Types.ObjectId | string)},
          ${String(r.key)},
          ${Number(r.migration_version)},
          ${String(r.status)},
          ${toDateOrNull(r.applied_at)},
          ${Number(r.write_epoch ?? 0)},
          ${toDateOrNull(r.createdAt) ?? SEEDED_AT},
          ${toDateOrNull(r.updatedAt) ?? SEEDED_AT}
        )`,
      );
    }

    if (world.commands?.length) {
      const tbl = pgTable('policy_media_write_commands', ctx.schema);
      for (const r of world.commands) {
        await ctx.db.execute(
          pgSql`INSERT INTO ${tbl} (
            id, request_key, payload_hash, owner_type, owner_id, operation,
            status, attempt_token, compensation_token, lease_expires_at,
            attempts, planned_assets, response, last_error, created_at, updated_at
          ) VALUES (
            ${hexOf(r._id as Types.ObjectId | string)},
            ${String(r.request_key)},
            ${String(r.payload_hash)},
            ${String(r.owner_type)},
            ${hexOf(r.owner_id as Types.ObjectId | string)},
            ${String(r.operation)},
            ${String(r.status)},
            ${String(r.attempt_token)},
            ${(r.compensation_token as string | undefined) ?? null},
            ${toDateOrNull(r.lease_expires_at)},
            ${Number(r.attempts ?? 1)},
            ${JSON.stringify(r.planned_assets ?? {})}::jsonb,
            ${r.response ? JSON.stringify(r.response) : null}::jsonb,
            ${(r.last_error as string | undefined) ?? null},
            ${toDateOrNull(r.createdAt) ?? SEEDED_AT},
            ${toDateOrNull(r.updatedAt) ?? SEEDED_AT}
          )`,
        );
      }
    }

    if (world.cleanups?.length) {
      const tbl = pgTable('policy_media_cleanup', ctx.schema);
      for (const r of world.cleanups) {
        await ctx.db.execute(
          pgSql`INSERT INTO ${tbl} (
            id, category_id, owner_type, owner_id, request_key, payload_hash,
            attempt_token, reason, asset, status, attempts,
            reconciliation_required, worker_token, lease_expires_at, last_error,
            deleted_at, created_at, updated_at
          ) VALUES (
            ${hexOf(r._id as Types.ObjectId | string)},
            ${r.category_id ? hexOf(r.category_id as Types.ObjectId | string) : null},
            ${(r.owner_type as string | undefined) ?? null},
            ${r.owner_id ? hexOf(r.owner_id as Types.ObjectId | string) : null},
            ${String(r.request_key)},
            ${String(r.payload_hash)},
            ${String(r.attempt_token)},
            ${String(r.reason)},
            ${JSON.stringify(r.asset)}::jsonb,
            ${String(r.status)},
            ${Number(r.attempts ?? 0)},
            ${Boolean(r.reconciliation_required ?? false)},
            ${(r.worker_token as string | undefined) ?? null},
            ${toDateOrNull(r.lease_expires_at)},
            ${(r.last_error as string | undefined) ?? null},
            ${toDateOrNull(r.deleted_at)},
            ${toDateOrNull(r.createdAt) ?? SEEDED_AT},
            ${toDateOrNull(r.updatedAt) ?? SEEDED_AT}
          )`,
        );
      }
    }

    if (world.registry?.length) {
      const tbl = pgTable('policy_media_asset_registry', ctx.schema);
      for (const r of world.registry) {
        await ctx.db.execute(
          pgSql`INSERT INTO ${tbl} (
            id, url_hash, url, state, revision, provider, ownership,
            owner_key, owner_attempt_token, bucket, object_key,
            content_sha256, original_name, content_type,
            delete_token, delete_lease_expires_at, deleting_at, deleted_at,
            last_failure_at, last_error, created_at, updated_at
          ) VALUES (
            ${hexOf(r._id as Types.ObjectId | string)},
            ${String(r.url_hash)},
            ${String(r.url)},
            ${String(r.state)},
            ${Number(r.revision ?? 1)},
            ${String(r.provider)},
            ${String(r.ownership)},
            ${String(r.owner_key)},
            ${String(r.owner_attempt_token)},
            ${String(r.bucket)},
            ${String(r.object_key)},
            ${String(r.content_sha256)},
            ${String(r.original_name)},
            ${(r.content_type as string | undefined) ?? null},
            ${(r.delete_token as string | undefined) ?? null},
            ${toDateOrNull(r.delete_lease_expires_at)},
            ${toDateOrNull(r.deleting_at)},
            ${toDateOrNull(r.deleted_at)},
            ${toDateOrNull(r.last_failure_at)},
            ${(r.last_error as string | undefined) ?? null},
            ${toDateOrNull(r.createdAt) ?? SEEDED_AT},
            ${toDateOrNull(r.updatedAt) ?? SEEDED_AT}
          )`,
        );
      }
    }

    if (world.offers?.length) {
      const tbl = pgTable('offers', ctx.schema);
      for (const r of world.offers) {
        await ctx.db.execute(
          pgSql`INSERT INTO ${tbl} (
            id, offer_name, logo, created_at, updated_at
          ) VALUES (
            ${hexOf(r._id as Types.ObjectId | string)},
            ${(r.offer_name as string | undefined) ?? null},
            ${(r.logo as string | undefined) ?? null},
            ${toDateOrNull(r.createdAt) ?? SEEDED_AT},
            ${toDateOrNull(r.updatedAt) ?? SEEDED_AT}
          )`,
        );
      }
    }
  }

  const run = async (
    stepName: string,
    request: RecordedRequest,
    stepOpts: CategoryStepOptions = {},
  ): Promise<void> => {
    portFailing.clear();
    portHooks.clear();
    portCalls.clear();
    mediaFailing.clear();
    mediaCalls.clear();
    const base = seeds();
    const more = stepOpts.world ?? {};
    const merged: CategoryWorld = {
      categories: more.categories ?? base.categories,
      aliases: more.aliases ?? base.aliases,
      commands: more.commands ?? base.commands,
      cleanups: more.cleanups ?? base.cleanups,
      registry: more.registry ?? base.registry,
      lifecycle: more.lifecycle ?? base.lifecycle,
      offers: more.offers ?? base.offers,
      brands: more.brands ?? base.brands,
    };
    await seedWorld(merged, stepOpts.state ?? 'legacy');
    pinObjectIds();
    setStepClock(stepName, STEP_BASE);
    uuids = 0;

    await asCaller(caller, stepOpts.as ?? {}, async () => {
      const go = () =>
        replayAdminF7Http(app, dir, stepName, request, replayed, {
          ignoreEtag: true,
          ignoreVersionKey: true,
        });
      await (stepOpts.around ? stepOpts.around(go) : go());
    });
  };

  let last = Number.NEGATIVE_INFINITY;
  const step = (
    stepName: string,
    request: RecordedRequest,
    stepOpts: CategoryStepOptions = {},
  ): void => {
    const num = Number(stepName.match(/^(\d+)/)?.[1] ?? Number.NaN);
    if (!Number.isFinite(num) || num <= last) {
      throw new Error(
        `Steps must run in rising number order: ${stepName} after ${last}`,
      );
    }
    last = num;
    it(stepName, () => run(stepName, request, stepOpts));
  };

  const failOnPort =
    (
      bucket: CategoryPortBucket,
      portMethod: string,
      nth = 1,
      extra?: { reason?: () => unknown; returnValue?: unknown },
    ): Install =>
    () => {
      const key = `${bucket}:${portMethod}`;
      const map = portFailing.get(key) ?? new Map<number, NthAction>();
      map.set(
        nth,
        extra && 'returnValue' in extra
          ? { kind: 'resolve', value: extra.returnValue }
          : {
              kind: 'reject',
              reason: extra?.reason ?? (() => new Error('mongo down')),
            },
      );
      portFailing.set(key, map);
      return () => map.delete(nth);
    };

  const hookPort =
    (
      bucket: CategoryPortBucket,
      portMethod: string,
      when: 'before' | 'after',
      fn: (pgCtx: AdminF7PgContext) => Promise<void>,
      nth = 1,
    ): Install =>
    () => {
      const key = `${bucket}:${portMethod}`;
      const map = portHooks.get(key) ?? new Map<number, NthHook>();
      map.set(nth, { when, fn });
      portHooks.set(key, map);
      return () => map.delete(nth);
    };

  const failMedia =
    (method: MediaMethod, nth = 1): Install =>
    () => {
      const set = mediaFailing.get(method) ?? new Set<number>();
      set.add(nth);
      mediaFailing.set(method, set);
      return () => set.delete(nth);
    };

  const failService =
    (target: object, method: string, nth = 1): Install =>
    () => {
      const spy = rejectCalls(target, method, [nth]);
      return () => spy.mockRestore();
    };

  return {
    step,
    run,
    failOnPort,
    hookPort,
    failMedia,
    failService,
    getCtx: () => ctx,
  };
}
