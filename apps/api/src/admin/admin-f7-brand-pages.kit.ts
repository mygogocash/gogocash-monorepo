import path from 'node:path';

import { type INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import type { Types } from 'mongoose';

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
import {
  callLog,
  type RecordedRequest,
} from 'src/test-support/recorded-response';

import { AdminActivityPort } from './activity/admin-activity.port';
import { PostgresAdminActivityAdapter } from './activity/admin-activity.postgres.adapter';
import { AdminActivityService } from './activity/admin-activity.service';
import { AdminService } from './admin.service';
import {
  checkEveryStepReplayed,
  hexOf,
  installAdminF7AppGlobals,
  replayAdminF7Http,
  startAdminF7Pg,
  truncateAdminF7Tables,
  type AdminF7PgContext,
} from './admin-f7-pg.kit';
import { insertAdminF7OfferRow } from './admin-f7-offers.kit';
import {
  READY_STATE,
  RECORDED_ENV,
  SEEDED_AT,
} from './brand-grouping/testing/brand-recording-rows';
import {
  pinObjectIds,
  type Row,
} from './brand-grouping/testing/recorded-effects';
import { setStepClock } from './brand-grouping/testing/recording-kit';
import { BrandPagesController } from './brand-pages/brand-pages.controller';
import { BrandPagesPort } from './brand-pages/brand-pages.port';
import { PostgresBrandPagesAdapter } from './brand-pages/brand-pages.postgres.adapter';
import { BrandPagesService } from './brand-pages/brand-pages.service';
import { MainLinkAutoPickCron } from './brand-pages/main-link-auto-pick.cron';
import { ProgramTakeoverService } from './brand-pages/program-takeover';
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

export type BrandPagesWorld = {
  offers?: Row[];
  brands?: Row[];
  coupons?: Row[];
  fee?: Row[];
  states?: Row[];
  activity?: Row[];
};

export type BpPortBucket = 'brandPages' | 'adminActivity' | 'categoryIntegrity';

type NthAction =
  | { kind: 'reject'; reason: () => unknown }
  | { kind: 'resolve'; value: unknown };

type NthHook = {
  when: 'before' | 'after';
  fn: (ctx: AdminF7PgContext) => Promise<void>;
};

function wrapPort<T extends object>(
  target: T,
  bucket: BpPortBucket,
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

function toDateOrNull(v: unknown): Date | null {
  if (v === undefined || v === null) return null;
  return v instanceof Date ? v : new Date(String(v));
}

export function useAdminF7BrandPagesApp(
  recordedDirName: string,
  caller: Row,
  opts: {
    checkAllReplayed?: boolean;
    recordTopBrandsWithCallNumber?: boolean;
  } = {},
) {
  const dir = path.join(__dirname, '../test-support/recorded', recordedDirName);
  const replayed = new Set<string>();
  const portFailing = new Map<string, Map<number, NthAction>>();
  const portHooks = new Map<string, Map<number, NthHook>>();
  const portCalls = new Map<string, number>();

  const topBrandCalls = callLog();
  const standIn: {
    failOn: number[];
    putBackFailsOn: number[];
    calls: number;
  } = {
    failOn: [],
    putBackFailsOn: [],
    calls: 0,
  };

  const adminServiceStandIn = {
    updateOffer: async (
      id: string,
      patch: Record<string, unknown>,
      access: { scope?: { kind?: string }; countrySet?: unknown },
    ) => {
      standIn.calls += 1;
      const refusedPutBack = standIn.putBackFailsOn.includes(standIn.calls);
      topBrandCalls.record({
        ...(opts.recordTopBrandsWithCallNumber ? { call: standIn.calls } : {}),
        offer_id: id,
        patch,
        scope: access?.scope?.kind ?? null,
        country_set: access?.countrySet ?? null,
        ...(refusedPutBack ? { threw: 'A put-back is refused' } : {}),
      });
      if (standIn.failOn.includes(standIn.calls)) {
        throw new Error('Top Brands is full');
      }
      if (refusedPutBack) throw new Error('A put-back is refused');
      return undefined;
    },
  };

  let ctx: AdminF7PgContext;
  let app: INestApplication;
  let takeoverSvc: ProgramTakeoverService;
  let autoPickCron: MainLinkAutoPickCron;
  const savedEnv = new Map<string, string | undefined>();
  const getCtx = () => ctx;

  beforeAll(async () => {
    for (const [k, v] of Object.entries(RECORDED_ENV)) {
      savedEnv.set(k, process.env[k]);
      process.env[k] = v;
    }
    jest.useFakeTimers({
      now: STEP_BASE,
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
    ctx = await startAdminF7Pg(recordedDirName);

    const moduleRef = await Test.createTestingModule({
      controllers: [BrandPagesController],
      providers: [
        BrandPagesService,
        ProgramTakeoverService,
        MainLinkAutoPickCron,
        {
          provide: BrandPagesPort,
          useValue: wrapPort(
            new PostgresBrandPagesAdapter(ctx.pool, { schema: ctx.schema }),
            'brandPages',
            portFailing,
            portHooks,
            portCalls,
            getCtx,
          ),
        },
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
        AdminScopeService,
        {
          provide: AdminScopePort,
          useValue: new PostgresAdminScopeAdapter(ctx.pool, ctx.schema),
        },
        AdminRoleService,
        {
          provide: AdminRolesPort,
          useValue: new PostgresAdminRolesAdapter(ctx.pool, ctx.schema),
        },
        CountriesService,
        {
          provide: CountriesPort,
          useValue: new PostgresCountriesAdapter(ctx.pool, ctx.schema),
        },
        {
          provide: AdminAccountsPort,
          useValue: new PostgresAdminAccountsAdapter(ctx.pool, ctx.schema),
        },
        {
          provide: TransactionPort,
          useValue: ctx.tx,
        },
        PolicyIntegrityFenceService,
        {
          provide: PolicyIntegrityFencePort,
          useValue: new PostgresPolicyIntegrityFenceAdapter(
            ctx.pool,
            ctx.schema,
          ),
        },
        {
          provide: PolicyFenceCallerSession,
          useValue: {
            fromSession: () => {
              throw new Error('unused');
            },
          },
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
        {
          provide: CategoryIntegrityCallerSession,
          useValue: {
            fromSession: () => {
              throw new Error('unused');
            },
          },
        },
        PolicyMediaAssetRegistryService,
        {
          provide: PolicyMediaAssetRegistryPort,
          useValue: new PostgresPolicyMediaAssetRegistryAdapter(
            ctx.pool,
            ctx.schema,
          ),
        },
        {
          provide: PolicyMediaRegistryCallerSession,
          useValue: {
            fromSession: () => {
              throw new Error('unused');
            },
          },
        },
        PolicyMediaCleanupService,
        {
          provide: PolicyMediaCleanupPort,
          useValue: new PostgresPolicyMediaCleanupAdapter(ctx.pool, ctx.schema),
        },
        {
          provide: PolicyMediaCleanupCallerSession,
          useValue: {
            fromSession: () => {
              throw new Error('unused');
            },
          },
        },
        PolicyMediaWriteService,
        {
          provide: PolicyMediaWritePort,
          useValue: new PostgresPolicyMediaWriteAdapter(ctx.pool, ctx.schema),
        },
        {
          provide: StoredMediaService,
          useValue: {
            isManagedUrl: () => false,
            deleteObjects: async () => undefined,
            isConfigured: () => false,
            buildPublicUrl: () => '',
          },
        },
        { provide: AdminService, useValue: adminServiceStandIn },
        RolesGuard,
      ],
    })
      .overrideGuard(AuthAdminGuard)
      .useValue({
        canActivate: (context: {
          switchToHttp: () => {
            getRequest: () => { user?: unknown };
          };
        }) => {
          context.switchToHttp().getRequest().user = caller;
          return true;
        },
      })
      .overrideGuard(AdminForwarderGuard)
      .useValue({ canActivate: () => true })
      .overrideGuard(RateLimitGuard)
      .useValue({ canActivate: () => true })
      .overrideGuard(WebMcpBudgetGuard)
      .useValue({ canActivate: () => true })
      .compile();

    app = moduleRef.createNestApplication();
    installAdminF7AppGlobals(app);
    await app.init();
    takeoverSvc = moduleRef.get(ProgramTakeoverService);
    autoPickCron = moduleRef.get(MainLinkAutoPickCron);
    pinObjectIds();
  });

  afterAll(async () => {
    jest.useRealTimers();
    for (const [k, v] of savedEnv.entries()) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    try {
      if (opts.checkAllReplayed !== false) {
        checkEveryStepReplayed(replayed, dir);
      }
    } finally {
      await app?.close();
      await ctx?.close();
    }
  });

  async function seedWorld(
    more: BrandPagesWorld,
    stepName: string,
  ): Promise<void> {
    portFailing.clear();
    portHooks.clear();
    portCalls.clear();
    standIn.failOn = [];
    standIn.putBackFailsOn = [];
    standIn.calls = 0;
    await truncateAdminF7Tables(ctx, [
      'offers',
      'brands',
      'coupons',
      'fee_rates',
      'policy_integrity_states',
      'admin_activity_events',
    ]);

    if (more.offers?.length) {
      let seq = 0;
      for (const r of more.offers) {
        seq += 1;
        await insertAdminF7OfferRow(ctx, r, seq);
      }
    }

    if (more.brands?.length) {
      const tbl = pgTable('brands', ctx.schema);
      let seq = 0;
      for (const r of more.brands) {
        seq += 1;
        await ctx.db.execute(
          pgSql`INSERT INTO ${tbl} (
            id, seq, brand_name, brand_slug, former_slugs, default_country, is_global, countries,
            logo, logo_circle, banner, logo_asset, logo_circle_asset, banner_asset,
            description, categories, switched_off, main_links, program_orders,
            disabled, created_at, updated_at
          ) VALUES (
            ${hexOf(r._id as Types.ObjectId | string)},
            ${seq},
            ${(r.brand_name as string | undefined) ?? null},
            ${(r.brand_slug as string | undefined) ?? null},
            ${(r.former_slugs as string[] | undefined) ?? null}::text[],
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

    if (more.coupons?.length) {
      const tbl = pgTable('coupons', ctx.schema);
      let seq = 0;
      for (const r of more.coupons) {
        seq += 1;
        await ctx.db.execute(
          pgSql`INSERT INTO ${tbl} (
            id, seq, name, code, offer_id, offer_id_present, offer_id_kind,
            start_date, end_date, discount, discount_type, quantity,
            quantity_used, disabled, archived_at, archived_at_present,
            created_at, updated_at
          ) VALUES (
            ${hexOf(r._id as Types.ObjectId | string)},
            ${seq},
            ${(r.name as string | undefined) ?? null},
            ${(r.code as string | undefined) ?? null},
            ${r.offer_id ? hexOf(r.offer_id as Types.ObjectId | string) : null},
            ${r.offer_id !== undefined && r.offer_id !== null},
            ${r.offer_id ? 'objectid' : null},
            ${(r.start_date as string | undefined) ?? null},
            ${(r.end_date as string | undefined) ?? null},
            ${r.discount !== undefined ? String(r.discount) : null}::numeric,
            ${(r.discount_type as string | undefined) ?? null},
            ${r.quantity !== undefined ? String(r.quantity) : null}::numeric,
            ${typeof r.quantity_used === 'number' ? r.quantity_used : 0},
            ${typeof r.disabled === 'boolean' ? r.disabled : false},
            ${toDateOrNull(r.archived_at)},
            ${r.archived_at !== undefined && r.archived_at !== null},
            ${toDateOrNull(r.createdAt) ?? SEEDED_AT},
            ${toDateOrNull(r.updatedAt) ?? SEEDED_AT}
          )`,
        );
      }
    }

    if (more.fee?.length) {
      const tbl = pgTable('fee_rates', ctx.schema);
      for (const r of more.fee) {
        await ctx.db.execute(
          pgSql`INSERT INTO ${tbl} (
            id, system, system_stored, store, created_at, updated_at
          ) VALUES (
            ${hexOf(r._id as Types.ObjectId | string)},
            ${r.system !== undefined ? String(r.system) : null}::numeric,
            ${r.system !== undefined && r.system !== null},
            ${r.store !== undefined ? String(r.store) : null}::numeric,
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

    if (more.activity?.length) {
      const tbl = pgTable('admin_activity_events', ctx.schema);
      for (const r of more.activity) {
        await ctx.db.execute(
          pgSql`INSERT INTO ${tbl} (
            id, action, target_type, target_id, target_label,
            actor_id, actor_email, actor_role, scope,
            details, source, created_at, updated_at
          ) VALUES (
            ${hexOf(r._id as Types.ObjectId | string)},
            ${String(r.action)},
            ${String(r.target_type)},
            ${String(r.target_id)},
            ${(r.target_label as string | undefined) ?? null},
            ${(r.actor_id as string | undefined) ?? null},
            ${(r.actor_email as string | undefined) ?? null},
            ${(r.actor_role as string | undefined) ?? null},
            ${(r.scope as string | undefined) ?? null},
            ${r.details ? JSON.stringify(r.details) : null}::jsonb,
            ${(r.source as string | undefined) ?? null},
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
    bucket: BpPortBucket,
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
    bucket: BpPortBucket,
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
    getCtx,
    takeover: () => takeoverSvc,
    cron: () => autoPickCron,
    standIn,
    topBrandCalls,
    READY_STATE,
  };
}
