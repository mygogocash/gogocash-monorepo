import path from 'node:path';

import { type INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { Types } from 'mongoose';

import { AdminForwarderGuard } from 'src/auth/admin-forwarder.guard';
import { RateLimitGuard } from 'src/auth/rate-limit.guard';
import { WebMcpBudgetGuard } from 'src/auth/webmcp-budget.guard';
import { CountriesPort } from 'src/countries/countries.port';
import { PostgresCountriesAdapter } from 'src/countries/countries.postgres.adapter';
import { CountriesService } from 'src/countries/countries.service';
import { pgSql, pgTable } from 'src/data-access/postgres/pg-sql';
import { TransactionPort } from 'src/data-access/transaction.port';
import { StoredMediaService } from 'src/media/stored-media.service';
import { CategoryIntegrityPort } from 'src/policy/category-integrity.port';
import { PostgresCategoryIntegrityAdapter } from 'src/policy/category-integrity.postgres.adapter';
import { CategoryIntegrityService } from 'src/policy/category-integrity.service';
import { CategoryIntegrityCallerSession } from 'src/policy/category-integrity.session';
import { PolicyIntegrityFencePort } from 'src/policy/policy-integrity-fence.port';
import { PostgresPolicyIntegrityFenceAdapter } from 'src/policy/policy-integrity-fence.postgres.adapter';
import { PolicyIntegrityFenceService } from 'src/policy/policy-integrity-fence.service';
import { PolicyFenceCallerSession } from 'src/policy/policy-integrity-fence.session';
import { PolicyMediaAssetRegistryPort } from 'src/policy/policy-media-asset-registry.port';
import { PostgresPolicyMediaAssetRegistryAdapter } from 'src/policy/policy-media-asset-registry.postgres.adapter';
import { PolicyMediaAssetRegistryService } from 'src/policy/policy-media-asset-registry.service';
import { PolicyMediaRegistryCallerSession } from 'src/policy/policy-media-asset-registry.session';
import { PolicyMediaCleanupPort } from 'src/policy/policy-media-cleanup.port';
import { PostgresPolicyMediaCleanupAdapter } from 'src/policy/policy-media-cleanup.postgres.adapter';
import { PolicyMediaCleanupService } from 'src/policy/policy-media-cleanup.service';
import { PolicyMediaCleanupCallerSession } from 'src/policy/policy-media-cleanup.session';
import { PolicyMediaWritePort } from 'src/policy/policy-media-write.port';
import { PostgresPolicyMediaWriteAdapter } from 'src/policy/policy-media-write.postgres.adapter';
import { PolicyMediaWriteService } from 'src/policy/policy-media-write.service';
import type { RecordedRequest } from 'src/test-support/recorded-response';

import { AdminActivityPort } from './activity/admin-activity.port';
import { PostgresAdminActivityAdapter } from './activity/admin-activity.postgres.adapter';
import { AdminActivityService } from './activity/admin-activity.service';
import { insertAdminF7OfferRow } from './admin-f7-offers.kit';
import {
  checkEveryStepReplayed,
  hexOf,
  installAdminF7AppGlobals,
  replayAdminF7Http,
  startAdminF7Pg,
  truncateAdminF7Tables,
  type AdminF7PgContext,
} from './admin-f7-pg.kit';
import { BrandGroupingController } from './brand-grouping/brand-grouping.controller';
import { BrandGroupingPort } from './brand-grouping/brand-grouping.port';
import { PostgresBrandGroupingAdapter } from './brand-grouping/brand-grouping.postgres.adapter';
import { BrandGroupingService } from './brand-grouping/brand-grouping.service';
import { BrandJoinController } from './brand-grouping/brand-join.controller';
import { BrandJoinPort } from './brand-grouping/brand-join.port';
import { PostgresBrandJoinAdapter } from './brand-grouping/brand-join.postgres.adapter';
import { BrandJoinService } from './brand-grouping/brand-join.service';
import {
  READY_STATE,
  SEEDED_AT,
} from './brand-grouping/testing/brand-recording-rows';
import {
  pinObjectIds,
  type Row,
} from './brand-grouping/testing/recorded-effects';
import { setStepClock } from './brand-grouping/testing/recording-kit';
import { AuthAdminGuard } from './jwt-auth-admin.guard';
import { AdminRoleService } from './roles/admin-role.service';
import { AdminRolesPort } from './roles/admin-roles.port';
import { PostgresAdminRolesAdapter } from './roles/admin-roles.postgres.adapter';
import { RolesGuard } from './roles.guard';
import { AdminScopePort } from './scope/admin-scope.port';
import { PostgresAdminScopeAdapter } from './scope/admin-scope.postgres.adapter';
import { AdminScopeService } from './scope/admin-scope.service';
import { AdminAccountsPort } from './user-admin/admin-accounts.port';
import { PostgresAdminAccountsAdapter } from './user-admin/admin-accounts.postgres.adapter';

const STEP_BASE = new Date('2026-11-15T05:00:00.000Z');

export type BrandGroupingWorld = {
  offers?: Row[];
  brands?: Row[];
  routes?: Row[];
  groupings?: Row[];
  joins?: Row[];
  states?: Row[];
  registry?: Row[];
};

export type BgPortBucket =
  | 'brandGrouping'
  | 'brandJoin'
  | 'adminActivity'
  | 'policyMediaRegistry'
  | 'categoryIntegrity';

type NthAction =
  | { kind: 'reject'; reason: () => unknown }
  | { kind: 'resolve'; value: unknown };

type NthHook = {
  when: 'before' | 'after';
  fn: (ctx: AdminF7PgContext) => Promise<void>;
};

function wrapPort<T extends object>(
  target: T,
  bucket: BgPortBucket,
  failing: Map<string, Map<number, NthAction>>,
  hooks: Map<string, Map<number, NthHook>>,
  calls: Map<string, number>,
  getCtx: () => AdminF7PgContext,
): T {
  return new Proxy(target, {
    get(t, prop, receiver) {
      const value = Reflect.get(t, prop, receiver);
      if (typeof value !== 'function' || typeof prop !== 'string') return value;
      if (prop === 'newBrandId' || prop === 'newJoinId') return value;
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
        // Mongoose Brand.create allocates one subdoc ObjectId after newBrandId().
        if (key === 'brandGrouping:createBrand') {
          new Types.ObjectId();
        }
        if (hook?.when === 'after') {
          await hook.fn(getCtx());
        }
        return result;
      };
    },
  });
}

function toDateOrNull(v: unknown): Date | null {
  if (v === undefined || v === null) return null;
  return v instanceof Date ? v : new Date(String(v));
}

export function useAdminF7BrandGroupingApp(
  name: string,
  caller: Row,
  opts: { notPostgres?: readonly string[] } = {},
) {
  const dir = path.join(__dirname, `../test-support/recorded/${name}`);
  let ctx: AdminF7PgContext;
  let app: INestApplication;
  let prevR2BaseUrl: string | undefined;
  let prevJwtSecret: string | undefined;
  const replayed = new Set<string>();
  const portFailing = new Map<string, Map<number, NthAction>>();
  const portHooks = new Map<string, Map<number, NthHook>>();
  const portCalls = new Map<string, number>();

  beforeAll(async () => {
    prevR2BaseUrl = process.env.R2_PUBLIC_BASE_URL;
    prevJwtSecret = process.env.JWT_ADMIN_SECRET;
    process.env.R2_PUBLIC_BASE_URL = 'https://media.example.invalid';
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

    const passGuard = { canActivate: () => true };
    const getCtx = () => ctx;

    const testing = await Test.createTestingModule({
      controllers: [BrandGroupingController, BrandJoinController],
      providers: [
        BrandGroupingService,
        BrandJoinService,
        {
          provide: BrandGroupingPort,
          useValue: wrapPort(
            new PostgresBrandGroupingAdapter(ctx.pool, ctx.schema),
            'brandGrouping',
            portFailing,
            portHooks,
            portCalls,
            getCtx,
          ),
        },
        {
          provide: BrandJoinPort,
          useValue: wrapPort(
            new PostgresBrandJoinAdapter(ctx.pool, ctx.schema),
            'brandJoin',
            portFailing,
            portHooks,
            portCalls,
            getCtx,
          ),
        },
        { provide: TransactionPort, useValue: ctx.tx },
        { provide: StoredMediaService, useValue: {} },
        AdminActivityService,
        {
          provide: AdminActivityPort,
          useValue: wrapPort(
            new PostgresAdminActivityAdapter(ctx.pool, ctx.schema),
            'adminActivity',
            portFailing,
            portHooks,
            portCalls,
            getCtx,
          ),
        },
        AdminRoleService,
        {
          provide: AdminRolesPort,
          useValue: new PostgresAdminRolesAdapter(ctx.pool, ctx.schema),
        },
        AdminScopeService,
        {
          provide: AdminScopePort,
          useValue: new PostgresAdminScopeAdapter(ctx.pool, ctx.schema),
        },
        {
          provide: AdminAccountsPort,
          useValue: new PostgresAdminAccountsAdapter(ctx.pool, ctx.schema),
        },
        CountriesService,
        {
          provide: CountriesPort,
          useValue: new PostgresCountriesAdapter(ctx.pool, ctx.schema),
        },
        CategoryIntegrityService,
        {
          provide: CategoryIntegrityPort,
          useValue: wrapPort(
            new PostgresCategoryIntegrityAdapter(ctx.pool, ctx.schema),
            'categoryIntegrity',
            portFailing,
            portHooks,
            portCalls,
            getCtx,
          ),
        },
        PolicyIntegrityFenceService,
        {
          provide: PolicyIntegrityFencePort,
          useValue: new PostgresPolicyIntegrityFenceAdapter(
            ctx.pool,
            ctx.schema,
          ),
        },
        PolicyMediaAssetRegistryService,
        {
          provide: PolicyMediaAssetRegistryPort,
          useValue: wrapPort(
            new PostgresPolicyMediaAssetRegistryAdapter(ctx.pool, ctx.schema),
            'policyMediaRegistry',
            portFailing,
            portHooks,
            portCalls,
            getCtx,
          ),
        },
        PolicyMediaCleanupService,
        {
          provide: PolicyMediaCleanupPort,
          useValue: new PostgresPolicyMediaCleanupAdapter(ctx.pool, ctx.schema),
        },
        PolicyMediaWriteService,
        {
          provide: PolicyMediaWritePort,
          useValue: new PostgresPolicyMediaWriteAdapter(ctx.pool, ctx.schema),
        },
        { provide: CategoryIntegrityCallerSession, useValue: {} },
        { provide: PolicyFenceCallerSession, useValue: {} },
        { provide: PolicyMediaRegistryCallerSession, useValue: {} },
        { provide: PolicyMediaCleanupCallerSession, useValue: {} },
      ],
    })
      .overrideGuard(AuthAdminGuard)
      .useValue({
        canActivate: (context: {
          switchToHttp: () => { getRequest: () => Record<string, unknown> };
        }) => {
          context.switchToHttp().getRequest().user = caller;
          return true;
        },
      })
      .overrideGuard(AdminForwarderGuard)
      .useValue(passGuard)
      .overrideGuard(RateLimitGuard)
      .useValue(passGuard)
      .overrideGuard(WebMcpBudgetGuard)
      .useValue(passGuard)
      .overrideGuard(RolesGuard)
      .useClass(RolesGuard)
      .compile();

    app = testing.createNestApplication();
    installAdminF7AppGlobals(app);
    await app.init();
  });

  afterAll(async () => {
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
    more: BrandGroupingWorld,
    stepName: string,
  ): Promise<void> {
    portFailing.clear();
    portHooks.clear();
    portCalls.clear();
    await truncateAdminF7Tables(ctx, [
      'admin_activity_events',
      'offers',
      'brands',
      'brand_routes',
      'brand_groupings',
      'brand_joins',
      'policy_integrity_states',
      'policy_media_asset_registry',
    ]);

    if (more.offers?.length) {
      for (let i = 0; i < more.offers.length; i++) {
        await insertAdminF7OfferRow(ctx, more.offers[i], i + 1);
      }
    }

    if (more.brands?.length) {
      const tbl = pgTable('brands', ctx.schema);
      for (const r of more.brands) {
        await ctx.db.execute(
          pgSql`INSERT INTO ${tbl} (
            id, brand_name, brand_slug, default_country, is_global, countries,
            logo, logo_circle, banner, logo_asset, logo_circle_asset, banner_asset,
            description, categories, switched_off, main_links, program_orders,
            disabled, created_at, updated_at
          ) VALUES (
            ${hexOf(r._id as Types.ObjectId | string)},
            ${(r.brand_name as string | undefined) ?? null},
            ${(r.brand_slug as string | undefined) ?? null},
            ${(r.default_country as string | undefined) ?? null},
            ${(r.is_global as boolean | undefined) ?? null},
            ${(r.countries as string[] | undefined) ?? null}::text[],
            ${(r.logo as string | undefined) ?? null},
            ${(r.logo_circle as string | undefined) ?? null},
            ${(r.banner as string | undefined) ?? null},
            ${r.logo_asset ? JSON.stringify(r.logo_asset) : null}::jsonb,
            ${r.logo_circle_asset ? JSON.stringify(r.logo_circle_asset) : null}::jsonb,
            ${r.banner_asset ? JSON.stringify(r.banner_asset) : null}::jsonb,
            ${(r.description as string | undefined) ?? null},
            ${(r.categories as string[] | undefined) ?? null}::text[],
            ${r.switched_off !== undefined ? JSON.stringify(r.switched_off) : null}::jsonb,
            ${r.main_links ? JSON.stringify(r.main_links) : null}::jsonb,
            ${r.program_orders ? JSON.stringify(r.program_orders) : null}::jsonb,
            ${(r.disabled as boolean | undefined) ?? null},
            ${toDateOrNull(r.createdAt) ?? SEEDED_AT},
            ${toDateOrNull(r.updatedAt) ?? SEEDED_AT}
          )`,
        );
      }
    }

    if (more.routes?.length) {
      const tbl = pgTable('brand_routes', ctx.schema);
      for (const r of more.routes) {
        await ctx.db.execute(
          pgSql`INSERT INTO ${tbl} (
            id, brand_id, integration_id, country, priority, enabled,
            created_at, updated_at
          ) VALUES (
            ${hexOf(r._id as Types.ObjectId | string)},
            ${hexOf(r.brand_id as Types.ObjectId | string)},
            ${hexOf(r.integration_id as Types.ObjectId | string)},
            ${String(r.country)},
            ${typeof r.priority === 'number' ? r.priority : 100},
            ${typeof r.enabled === 'boolean' ? r.enabled : true},
            ${toDateOrNull(r.createdAt) ?? SEEDED_AT},
            ${toDateOrNull(r.updatedAt) ?? SEEDED_AT}
          )`,
        );
      }
    }

    if (more.groupings?.length) {
      const tbl = pgTable('brand_groupings', ctx.schema);
      for (const r of more.groupings) {
        await ctx.db.execute(
          pgSql`INSERT INTO ${tbl} (
            id, request_id, payload_hash, country, brand_id, brand_created,
            links, brand_before, brand_after, status, applied_by, applied_at,
            undone_by, undone_at, undo_result, created_at, updated_at
          ) VALUES (
            ${hexOf(r._id as Types.ObjectId | string)},
            ${String(r.request_id)},
            ${String(r.payload_hash)},
            ${String(r.country)},
            ${hexOf(r.brand_id as Types.ObjectId | string)},
            ${Boolean(r.brand_created)},
            ${JSON.stringify(r.links ?? [])}::jsonb,
            ${r.brand_before ? JSON.stringify(r.brand_before) : null}::jsonb,
            ${JSON.stringify(r.brand_after ?? {})}::jsonb,
            ${String(r.status)},
            ${JSON.stringify(r.applied_by ?? {})}::jsonb,
            ${toDateOrNull(r.applied_at) ?? SEEDED_AT},
            ${r.undone_by ? JSON.stringify(r.undone_by) : null}::jsonb,
            ${toDateOrNull(r.undone_at)},
            ${r.undo_result ? JSON.stringify(r.undo_result) : null}::jsonb,
            ${toDateOrNull(r.createdAt) ?? SEEDED_AT},
            ${toDateOrNull(r.updatedAt) ?? SEEDED_AT}
          )`,
        );
      }
    }

    if (more.joins?.length) {
      const tbl = pgTable('brand_joins', ctx.schema);
      for (const r of more.joins) {
        await ctx.db.execute(
          pgSql`INSERT INTO ${tbl} (
            id, request_id, payload_hash, partner, campaign_id, program_id,
            brand_id, brand_name, countries, program_before, status,
            joined_by, joined_at, undone_by, undone_at, created_at, updated_at
          ) VALUES (
            ${hexOf(r._id as Types.ObjectId | string)},
            ${String(r.request_id)},
            ${String(r.payload_hash)},
            ${String(r.partner)},
            ${String(r.campaign_id)},
            ${hexOf(r.program_id as Types.ObjectId | string)},
            ${hexOf(r.brand_id as Types.ObjectId | string)},
            ${String(r.brand_name)},
            ${(r.countries as string[]) ?? []}::text[],
            ${JSON.stringify(r.program_before ?? {})}::jsonb,
            ${String(r.status)},
            ${JSON.stringify(r.joined_by ?? {})}::jsonb,
            ${toDateOrNull(r.joined_at) ?? SEEDED_AT},
            ${r.undone_by ? JSON.stringify(r.undone_by) : null}::jsonb,
            ${toDateOrNull(r.undone_at)},
            ${toDateOrNull(r.createdAt) ?? SEEDED_AT},
            ${toDateOrNull(r.updatedAt) ?? SEEDED_AT}
          )`,
        );
      }
    }

    if (more.states?.length) {
      const tbl = pgTable('policy_integrity_states', ctx.schema);
      for (const r of more.states) {
        await ctx.db.execute(
          pgSql`INSERT INTO ${tbl} (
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
    }

    if (more.registry?.length) {
      const tbl = pgTable('policy_media_asset_registry', ctx.schema);
      for (const r of more.registry) {
        await ctx.db.execute(
          pgSql`INSERT INTO ${tbl} (
            id, url_hash, url, state, revision, provider, ownership,
            owner_key, owner_attempt_token, bucket, object_key,
            content_sha256, original_name, content_type, created_at, updated_at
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
            ${toDateOrNull(r.createdAt) ?? SEEDED_AT},
            ${toDateOrNull(r.updatedAt) ?? SEEDED_AT}
          )`,
        );
      }
    }

    pinObjectIds();
    setStepClock(stepName, STEP_BASE);
  }

  async function replay(stepName: string, req: RecordedRequest): Promise<void> {
    await replayAdminF7Http(app, dir, stepName, req, replayed, {
      ignoreEtag: true,
      ignoreVersionKey: true,
    });
  }

  const failOnPort = (
    bucket: BgPortBucket,
    portMethod: string,
    nth = 1,
    reason?: () => unknown,
  ) => {
    const key = `${bucket}:${portMethod}`;
    const map = portFailing.get(key) ?? new Map<number, NthAction>();
    map.set(nth, {
      kind: 'reject',
      reason: reason ?? (() => new Error('mongo down')),
    });
    portFailing.set(key, map);
    return () => map.delete(nth);
  };

  const hookPort = (
    bucket: BgPortBucket,
    portMethod: string,
    when: 'before' | 'after',
    fn: (pgCtx: AdminF7PgContext) => Promise<void>,
    nth = 1,
  ) => {
    const key = `${bucket}:${portMethod}`;
    const map = portHooks.get(key) ?? new Map<number, NthHook>();
    map.set(nth, { when, fn });
    portHooks.set(key, map);
    return () => map.delete(nth);
  };

  return {
    server: () => app.getHttpServer(),
    seedWorld,
    replay,
    failOnPort,
    hookPort,
    getCtx: () => ctx,
    READY_STATE,
  };
}
