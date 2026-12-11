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
import { ProgrammeRulesPort } from 'src/programme-rules/programme-rules.port';
import { PostgresProgrammeRulesAdapter } from 'src/programme-rules/programme-rules.postgres.adapter';
import type { RecordedRequest } from 'src/test-support/recorded-response';

import { AdminActivityPort } from './activity/admin-activity.port';
import { PostgresAdminActivityAdapter } from './activity/admin-activity.postgres.adapter';
import { createAdminF7OfferRoutesApp } from './admin-f7-offer-routes.kit';
import {
  checkEveryStepReplayed,
  hexOf,
  replayAdminF7Http,
  startAdminF7Pg,
  truncateAdminF7Tables,
  type AdminF7PgContext,
} from './admin-f7-pg.kit';
import { AdminOfferReviewPort } from './admin-offer-review.port';
import { PostgresAdminOfferReviewAdapter } from './admin-offer-review.postgres.adapter';
import { AdminOfferSavePort } from './admin-offer-save.port';
import { PostgresAdminOfferSaveAdapter } from './admin-offer-save.postgres.adapter';
import { AdminTopBrandsPort } from './admin-top-brands.port';
import { PostgresAdminTopBrandsAdapter } from './admin-top-brands.postgres.adapter';
import {
  pinObjectIds,
  type Row,
} from './brand-grouping/testing/recorded-effects';
import { asCaller, setStepClock } from './brand-grouping/testing/recording-kit';
import {
  SEEDED_AT,
  brandId,
  fixedId,
  offerId,
  offerRow,
  type OfferWorld,
  type SwitchState,
  type Switches,
} from './testing/offer-routes-app';

export {
  SEEDED_AT,
  brandId,
  fixedId,
  offerId,
  offerRow,
  type OfferWorld,
  type SwitchState,
  type Switches,
};

const STEP_BASE = new Date('2026-11-15T05:00:00.000Z');

const SWITCHES = [
  'PROGRAM_MANUAL_FEE_ENABLED',
  'MEMBER_RATE_CEILING_REFUSE_ENABLED',
  'PROGRAM_CAP_CURRENCY_GUARD_ENABLED',
] as const;

export type OfferStepOptions = {
  more?: OfferWorld;
  as?: Row;
  state?: SwitchState;
  switches?: Switches;
  around?: (go: () => Promise<void>) => Promise<void>;
};

export type OfferPortBucket =
  | 'offerReview'
  | 'offerSave'
  | 'topBrands'
  | 'adminActivity'
  | 'categoryIntegrity'
  | 'policyIntegrityFence'
  | 'policyMediaWrite'
  | 'policyMediaCleanup'
  | 'policyMediaRegistry'
  | 'programmeRules';

type NthAction =
  | { kind: 'reject'; reason: () => unknown }
  | { kind: 'resolve'; value: unknown };

type NthHook = {
  when: 'before' | 'after';
  fn: (ctx: AdminF7PgContext) => Promise<void>;
};

function wrapPort<T extends object>(
  target: T,
  bucket: OfferPortBucket,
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

const STATE_ROW: Row = {
  _id: fixedId(9, 1),
  key: CATEGORY_INTEGRITY_STATE_KEY,
  migration_version: CATEGORY_INTEGRITY_MIGRATION_VERSION,
  status: 'ready',
  write_epoch: 0,
  applied_at: SEEDED_AT,
  createdAt: SEEDED_AT,
  updatedAt: SEEDED_AT,
};

// Direct column mapping for `offers` (0033_offers.sql + 0043).
const OFFER_TEXT_COLS = new Set([
  'source',
  'offer_name',
  'offer_name_display',
  'description',
  'preview_url',
  'shop_now_url',
  'tracking_link',
  'tracking_type',
  'logo',
  'logo_desktop',
  'logo_mobile',
  'logo_circle',
  'banner',
  'banner_mobile',
  'brand_color',
  'currency',
  'cap_currency',
  'lookup_value',
  'fee_mode',
  'status',
  'countries',
  'categories',
  'categories_normalized',
  'default_country',
  'policy_category_id',
  'custom_terms',
  'note_to_user',
  'app_deeplink',
  'admin_note',
  'rejection_reason',
  'tracking_period_mode',
  'tracking_mode',
  'confirm_mode',
  'tracking_subtitle',
  'confirm_subtitle',
  'flow_type',
  'commission_tracking',
  'directory_page',
  'type',
  'sync_mode',
  'partner_display_name',
  'partner_description',
  'partner_availability',
  'partner_last_sync_state',
  'upsize_start_date',
  'upsize_end_date',
  'upsize_start_time',
  'upsize_end_time',
  'brand_id',
  'affiliate_network_id',
  'deeplink_store_id',
]);
const OFFER_BOOL_COLS = new Set([
  'disabled',
  'cashback_allowed',
  'extra_store',
  'is_global',
  'is_platform',
  'marketplace_store_offer',
  'allows_deep_linking',
  'all_product_types',
  'upsize_all_product_types',
]);
const OFFER_INT_COLS = new Set([
  'offer_id',
  'merchant_id',
  'is_require_approval',
]);
const OFFER_DEC_COLS = new Set([
  'validation_terms',
  'payment_terms',
  'tracking_days',
  'confirm_days',
  'commission_store',
  'max_cap',
  'extra_store_sort',
  'extra_point',
  'upsize_special_commission',
  'upsize_max_cap',
]);
const OFFER_JSONB_COLS = new Set([
  'logo_asset',
  'banner_asset',
  'countries_iso',
  'commissions',
  'special_commissions',
  'competitor_rates',
  'product_type',
  'partner_currency_held',
  'upsize_product_types',
  'offer_display_tags',
  'terms_override',
  'cashback_note',
]);
const OFFER_TEXT_ARR_COLS = new Set(['merchant_domains']);
const OFFER_SKIP_COLS = new Set(['_id', '__v', 'createdAt', 'updatedAt']);

export async function insertAdminF7OfferRow(
  ctx: AdminF7PgContext,
  r: Row,
  seq: number,
): Promise<void> {
  const cols: string[] = ['id', 'seq'];
  const placeholders: string[] = ['$1', '$2'];
  const params: unknown[] = [hexOf(r._id as Types.ObjectId | string), seq];
  const extra: Record<string, unknown> = {};

  for (const [k, v] of Object.entries(r)) {
    if (OFFER_SKIP_COLS.has(k)) continue;
    if (v === undefined) continue;
    if (OFFER_TEXT_COLS.has(k)) {
      if (v === null) {
        extra[`_pg_${k}_is_null`] = true;
      } else {
        cols.push(k);
        params.push(String(v));
        placeholders.push(`$${params.length}`);
      }
    } else if (OFFER_BOOL_COLS.has(k)) {
      if (v === null) {
        extra[`_pg_${k}_is_null`] = true;
      } else if (typeof v === 'boolean') {
        cols.push(k);
        params.push(v);
        placeholders.push(`$${params.length}`);
      } else {
        extra[k] = v;
      }
    } else if (OFFER_INT_COLS.has(k)) {
      if (v === null) {
        extra[`_pg_${k}_is_null`] = true;
      } else if (typeof v === 'number' && Number.isSafeInteger(v)) {
        cols.push(k);
        params.push(v);
        placeholders.push(`$${params.length}`);
      } else {
        extra[k] = v;
      }
    } else if (OFFER_DEC_COLS.has(k)) {
      if (v === null) {
        extra[`_pg_${k}_is_null`] = true;
      } else if (typeof v === 'number' && Number.isFinite(v)) {
        cols.push(k);
        params.push(String(v));
        placeholders.push(`$${params.length}::numeric`);
      } else {
        extra[k] = v;
      }
    } else if (OFFER_JSONB_COLS.has(k)) {
      if (v === null) {
        extra[`_pg_${k}_is_null`] = true;
      } else {
        cols.push(k);
        params.push(JSON.stringify(v));
        placeholders.push(`$${params.length}::jsonb`);
      }
    } else if (OFFER_TEXT_ARR_COLS.has(k)) {
      if (Array.isArray(v)) {
        cols.push(k);
        params.push(v.map(String));
        placeholders.push(`$${params.length}::text[]`);
      } else {
        extra[k] = v;
      }
    } else {
      extra[k] = v;
    }
  }

  if ('createdAt' in r) {
    cols.push('created_at');
    params.push(toDateOrNull(r.createdAt));
    placeholders.push(`$${params.length}`);
  }
  if ('updatedAt' in r) {
    cols.push('updated_at');
    params.push(toDateOrNull(r.updatedAt));
    placeholders.push(`$${params.length}`);
  }
  if (Object.keys(extra).length > 0) {
    cols.push('extra');
    params.push(JSON.stringify(extra));
    placeholders.push(`$${params.length}::jsonb`);
  }

  await ctx.pool.query(
    `INSERT INTO ${ctx.schema}.offers (${cols.join(', ')}) VALUES (${placeholders.join(', ')})`,
    params,
  );
}

export function useAdminF7OfferRoutesApp(
  name: string,
  caller: Row,
  seeds: () => Required<Pick<OfferWorld, 'offers'>> & OfferWorld,
  opts: { notPostgres?: readonly string[] } = {},
) {
  const dir = path.join(__dirname, `../test-support/recorded/${name}`);
  let ctx: AdminF7PgContext;
  let app: INestApplication;
  let prevR2BaseUrl: string | undefined;
  let prevJwtSecret: string | undefined;
  let prevAccessTrade: string | undefined;
  let uuids = 0;
  let uuidSpy: jest.SpyInstance | undefined;
  const replayed = new Set<string>();
  const portFailing = new Map<string, Map<number, NthAction>>();
  const portHooks = new Map<string, Map<number, NthHook>>();
  const portCalls = new Map<string, number>();

  beforeAll(async () => {
    prevR2BaseUrl = process.env.R2_PUBLIC_BASE_URL;
    prevJwtSecret = process.env.JWT_ADMIN_SECRET;
    prevAccessTrade = process.env.ACCESSTRADE_TRACKING_HOSTS;
    process.env.R2_PUBLIC_BASE_URL = 'https://media.example.invalid';
    process.env.JWT_ADMIN_SECRET = 'recorded-secret';
    process.env.ACCESSTRADE_TRACKING_HOSTS = 'atrack.example.invalid';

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
        () =>
          `00000000-0000-4000-8000-${(++uuids).toString().padStart(12, '0')}` as `${string}-${string}-${string}-${string}-${string}`,
      );

    const getCtx = () => ctx;
    app = await createAdminF7OfferRoutesApp(ctx, {
      offerReviewOptions: { withXtraShops: true, withTerms: true },
      offerSaveOptions: { withTerms: true },
      offerReview: wrapPort(
        new PostgresAdminOfferReviewAdapter(ctx.pool, ctx.schema, {
          withXtraShops: true,
          withTerms: true,
        }),
        'offerReview',
        portFailing,
        portHooks,
        portCalls,
        getCtx,
      ) as AdminOfferReviewPort,
      offerSave: wrapPort(
        new PostgresAdminOfferSaveAdapter(ctx.pool, ctx.schema, {
          withTerms: true,
        }),
        'offerSave',
        portFailing,
        portHooks,
        portCalls,
        getCtx,
      ) as AdminOfferSavePort,
      topBrands: wrapPort(
        new PostgresAdminTopBrandsAdapter(ctx.pool, ctx.schema),
        'topBrands',
        portFailing,
        portHooks,
        portCalls,
        getCtx,
      ) as AdminTopBrandsPort,
      adminActivity: wrapPort(
        new PostgresAdminActivityAdapter(ctx.pool, ctx.schema),
        'adminActivity',
        portFailing,
        portHooks,
        portCalls,
        getCtx,
      ) as AdminActivityPort,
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
      programmeRules: wrapPort(
        new PostgresProgrammeRulesAdapter(ctx.pool, ctx.schema),
        'programmeRules',
        portFailing,
        portHooks,
        portCalls,
        getCtx,
      ) as ProgrammeRulesPort,
      countries: new PostgresCountriesAdapter(ctx.pool, ctx.schema),
      getCaller: () => caller,
      storedMediaService: {
        replace: async (file: { originalname?: string }, folder: string) =>
          `https://media.example.invalid/${folder}/${file.originalname ?? 'image'}`,
        prepareCommandOwned: async (
          file: { originalname?: string; mimetype?: string; buffer?: Buffer },
          folder: string,
          ownerKey: string,
          ownerAttemptToken: string,
          keyPath?: string,
        ) => {
          const bytes = file.buffer ?? Buffer.alloc(0);
          const objectKey = `${folder}/${keyPath ?? 'object'}/${ownerAttemptToken}`;
          return {
            asset: {
              provider: 'r2',
              ownership: 'command-owned',
              owner_key: ownerKey,
              owner_attempt_token: ownerAttemptToken,
              url: `https://media.example.invalid/${objectKey}`,
              bucket: 'synthetic-bucket',
              object_key: objectKey,
              sha256: '36'.repeat(32),
              original_name: file.originalname ?? 'image',
              content_type: file.mimetype ?? 'image/png',
              uploaded_at: new Date(),
              size_bytes: bytes.length,
            },
            file,
            access: 'public',
          };
        },
        putCommandOwned: async (prepared: { asset: unknown }) => prepared.asset,
        deleteCommandOwnedStrict: async () => undefined,
        deleteStored: async () => undefined,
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
    if (prevAccessTrade === undefined)
      delete process.env.ACCESSTRADE_TRACKING_HOSTS;
    else process.env.ACCESSTRADE_TRACKING_HOSTS = prevAccessTrade;
    await app?.close();
    await ctx?.close();
    for (const f of opts.notPostgres ?? []) replayed.add(f);
    checkEveryStepReplayed(replayed, dir);
  });

  async function seedWorld(
    more: OfferWorld,
    state: SwitchState,
  ): Promise<void> {
    await truncateAdminF7Tables(ctx, [
      'admin_activity_events',
      'offers',
      'top_brand_configs',
      'fee_rates',
      'involve_shops',
      'brand_terms_versions',
      'programme_rules',
      'categories',
      'policy_media_write_commands',
      'policy_media_cleanup',
      'policy_media_asset_registry',
      'policy_integrity_states',
    ]);

    const base = seeds();
    const byId = (rows: Row[] = [], extra: Row[] = []) => {
      const ids = new Set(extra.map((row) => String(row._id)));
      return [...rows.filter((row) => !ids.has(String(row._id))), ...extra];
    };

    const offerRows = byId(base.offers, more.offers);
    for (let i = 0; i < offerRows.length; i++) {
      await insertAdminF7OfferRow(ctx, offerRows[i], i + 1);
    }

    const tbRows = more.topBrands ?? base.topBrands ?? [];
    if (tbRows.length) {
      const tbl = pgTable('top_brand_configs', ctx.schema);
      for (const r of tbRows) {
        const hasMarket = 'market' in r;
        const mNull = hasMarket && r.market === null;
        await ctx.db.execute(
          pgSql`INSERT INTO ${tbl} (
            id, market, market_is_null, brands, brands_desktop, brands_mobile,
            created_at, updated_at
          ) VALUES (
            ${hexOf(r._id as Types.ObjectId | string)},
            ${hasMarket && r.market !== null ? String(r.market) : null},
            ${mNull ? true : hasMarket ? false : null},
            ${r.brands ? JSON.stringify(r.brands) : null}::jsonb,
            ${r.brandsDesktop ? JSON.stringify(r.brandsDesktop) : null}::jsonb,
            ${r.brandsMobile ? JSON.stringify(r.brandsMobile) : null}::jsonb,
            ${toDateOrNull(r.createdAt) ?? SEEDED_AT},
            ${toDateOrNull(r.updatedAt) ?? SEEDED_AT}
          )`,
        );
      }
    }

    const feeRows = more.fee ?? base.fee ?? [];
    if (feeRows.length) {
      const tbl = pgTable('fee_rates', ctx.schema);
      for (const r of feeRows) {
        const sys = r.system;
        const sysNum =
          typeof sys === 'number' && Number.isFinite(sys) ? String(sys) : null;
        await ctx.db.execute(
          pgSql`INSERT INTO ${tbl} (
            id, system, system_stored, system_kind, system_raw,
            created_at, updated_at
          ) VALUES (
            ${hexOf(r._id as Types.ObjectId | string)},
            ${sysNum}::numeric,
            ${'system' in r ? true : null},
            ${'system' in r ? (sys === null ? 'null' : typeof sys === 'number' ? 'number' : 'string') : null},
            ${typeof sys === 'string' ? sys : null},
            ${toDateOrNull(r.createdAt) ?? SEEDED_AT},
            ${toDateOrNull(r.updatedAt) ?? SEEDED_AT}
          )`,
        );
      }
    }

    const shopRows = byId(base.shops, more.shops);
    if (shopRows.length) {
      const tbl = pgTable('involve_shops', ctx.schema);
      for (const r of shopRows) {
        const shopIdVal = r.shopId ?? r.shop_id;
        const offerIdVal = r.offerId ?? r.offer_id;
        const rateVal = r.cashbackRate ?? r.cashback_rate;
        await ctx.db.execute(
          pgSql`INSERT INTO ${tbl} (
            id, source, shop_id, shop_id_kind, marketplace, shop_name, shop_link,
            tracking_link, country, offer_id, offer_id_kind,
            cashback_rate, cashback_rate_kind, commission_rate_raw,
            active, active_kind, created_at, updated_at
          ) VALUES (
            ${hexOf(r._id as Types.ObjectId | string)},
            ${(r.source as string | undefined) ?? null},
            ${shopIdVal !== undefined ? String(shopIdVal) : null},
            ${typeof shopIdVal === 'number' ? 'number' : typeof shopIdVal === 'string' ? 'string' : null},
            ${(r.marketplace as string | undefined) ?? null},
            ${((r.shopName ?? r.shop_name) as string | undefined) ?? null},
            ${((r.shopLink ?? r.shop_link) as string | undefined) ?? null},
            ${((r.trackingLink ?? r.tracking_link) as string | undefined) ?? null},
            ${(r.country as string | undefined) ?? null},
            ${offerIdVal !== undefined ? hexOf(offerIdVal as Types.ObjectId | string) : null},
            ${offerIdVal !== undefined ? 'objectid' : null},
            ${typeof rateVal === 'number' ? String(rateVal) : null}::numeric,
            ${typeof rateVal === 'number' ? 'number' : null},
            ${((r.commissionRateRaw ?? r.commission_rate_raw) as string | undefined) ?? null},
            ${typeof r.active === 'boolean' ? r.active : null},
            ${typeof r.active === 'boolean' ? 'bool' : null},
            ${toDateOrNull(r.createdAt) ?? SEEDED_AT},
            ${toDateOrNull(r.updatedAt) ?? SEEDED_AT}
          )`,
        );
      }
    }

    const termRows = byId(base.terms, more.terms);
    if (termRows.length) {
      const tbl = pgTable('brand_terms_versions', ctx.schema);
      for (const r of termRows) {
        const ef = r.effective_from;
        const efKind = !('effective_from' in r)
          ? null
          : ef === null
            ? 'null'
            : ef instanceof Date
              ? 'date'
              : typeof ef === 'number'
                ? 'number'
                : 'string';
        const oid = r.offer_id;
        const oidKind = !('offer_id' in r)
          ? null
          : oid === null
            ? 'null'
            : typeof oid === 'number'
              ? 'number'
              : 'string';
        await ctx.db.execute(
          pgSql`INSERT INTO ${tbl} (
            id, scope, effective_from, effective_from_kind, effective_from_raw,
            before, after, actor_id, actor_id_is_null, actor_label, actor_role,
            offer_ref, offer_source, offer_id, offer_id_kind, offer_id_text,
            recorded_at
          ) VALUES (
            ${hexOf(r._id as Types.ObjectId | string)},
            ${(r.scope as string | undefined) ?? null},
            ${ef instanceof Date ? ef : null},
            ${efKind},
            ${efKind === 'string' || efKind === 'number' ? JSON.stringify(ef) : null}::jsonb,
            ${r.before ? JSON.stringify(r.before) : null}::jsonb,
            ${r.after ? JSON.stringify(r.after) : null}::jsonb,
            ${typeof r.actor_id === 'string' ? r.actor_id : null},
            ${r.actor_id === null ? true : null},
            ${r.actor_label !== undefined ? JSON.stringify(r.actor_label) : null}::jsonb,
            ${r.actor_role !== undefined ? JSON.stringify(r.actor_role) : null}::jsonb,
            ${r.offer_ref ? hexOf(r.offer_ref as Types.ObjectId | string) : null},
            ${(r.offer_source as string | undefined) ?? null},
            ${typeof oid === 'number' ? String(oid) : null}::numeric,
            ${oidKind},
            ${typeof oid === 'string' ? oid : null},
            ${toDateOrNull(r.recorded_at ?? r.createdAt)}
          )`,
        );
      }
    }

    const ruleRows = byId(base.rules, more.rules);
    if (ruleRows.length) {
      const tbl = pgTable('programme_rules', ctx.schema);
      for (const r of ruleRows) {
        await ctx.db.execute(
          pgSql`INSERT INTO ${tbl} (
            id, source, programme_id, kind, sequence,
            allowed_methods, prohibited_methods, status, recorded_at,
            programme_name, terms_hash, terms_text, parse_status, offer_ref,
            source_url, checked_on
          ) VALUES (
            ${hexOf(r._id as Types.ObjectId | string)},
            ${String(r.source)},
            ${String(r.programme_id)},
            ${String(r.kind)},
            ${Number(r.sequence)},
            ${(r.allowed_methods as string[]) ?? []}::text[],
            ${(r.prohibited_methods as string[]) ?? []}::text[],
            ${String(r.status ?? r.cashback)},
            ${toDateOrNull(r.recorded_at) ?? SEEDED_AT},
            ${(r.programme_name as string | undefined) ?? null},
            ${(r.terms_hash as string | undefined) ?? null},
            ${(r.terms_text as string | undefined) ?? null},
            ${(r.parse_status as string | undefined) ?? null},
            ${r.offer_ref ? hexOf(r.offer_ref as Types.ObjectId | string) : null},
            ${(r.source_url as string | undefined) ?? null},
            ${toDateOrNull(r.checked_on)}
          )`,
        );
      }
    }

    const catRows = more.categories ?? base.categories ?? [];
    if (catRows.length) {
      const tbl = pgTable('categories', ctx.schema);
      for (const r of catRows) {
        const normKind = !('name_normalized' in r)
          ? null
          : r.name_normalized === null
            ? 'null'
            : 'string';
        await ctx.db.execute(
          pgSql`INSERT INTO ${tbl} (
            id, name, name_normalized, name_normalized_kind,
            lifecycle_status, lifecycle_status_kind,
            revision, revision_kind, created_at, updated_at
          ) VALUES (
            ${hexOf(r._id as Types.ObjectId | string)},
            ${(r.name as string | undefined) ?? null},
            ${typeof r.name_normalized === 'string' ? r.name_normalized : null},
            ${normKind},
            ${typeof r.lifecycle_status === 'string' ? r.lifecycle_status : 'active'},
            ${'enum'},
            ${typeof r.revision === 'number' ? r.revision : 1},
            ${'number'},
            ${toDateOrNull(r.createdAt) ?? SEEDED_AT},
            ${toDateOrNull(r.updatedAt) ?? SEEDED_AT}
          )`,
        );
      }
    }

    if (state !== 'none') {
      const tbl = pgTable('policy_integrity_states', ctx.schema);
      const r = state === 'ready' ? STATE_ROW : { ...STATE_ROW, status: state };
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

  const run = async (
    stepName: string,
    request: RecordedRequest,
    stepOpts: OfferStepOptions = {},
  ): Promise<void> => {
    portFailing.clear();
    portHooks.clear();
    portCalls.clear();
    await seedWorld(stepOpts.more ?? {}, stepOpts.state ?? 'none');
    pinObjectIds();
    setStepClock(stepName, STEP_BASE);
    uuids = 0;

    const saved = new Map(SWITCHES.map((key) => [key, process.env[key]]));
    for (const key of SWITCHES) {
      const value = stepOpts.switches?.[key];
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    try {
      await asCaller(caller, stepOpts.as ?? {}, async () => {
        const go = () =>
          replayAdminF7Http(app, dir, stepName, request, replayed, {
            ignoreEtag: true,
            ignoreVersionKey: true,
          });
        await (stepOpts.around ? stepOpts.around(go) : go());
      });
    } finally {
      for (const [key, value] of saved) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    }
  };

  const step = (
    stepName: string,
    request: RecordedRequest,
    stepOpts: OfferStepOptions = {},
  ): void => {
    it(stepName, () => run(stepName, request, stepOpts));
  };

  const failOnPort = (
    bucket: OfferPortBucket,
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
    bucket: OfferPortBucket,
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
    step,
    run,
    failOnPort,
    hookPort,
    getCtx: () => ctx,
  };
}
