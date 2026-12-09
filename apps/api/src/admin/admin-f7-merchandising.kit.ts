import path from 'node:path';

import { type INestApplication } from '@nestjs/common';
import type { Types } from 'mongoose';

import { CountriesPort } from 'src/countries/countries.port';
import { PostgresCountriesAdapter } from 'src/countries/countries.postgres.adapter';
import { pgSql, pgTable } from 'src/data-access/postgres/pg-sql';
import {
  ALL_BRAND_BANNER_MODEL,
  Banner,
} from 'src/offer/schemas/banner.schema';
import { LandingRailConfig } from 'src/offer/schemas/landing-rail-config.schema';
import { SPECIFIC_PAGE_BANNER_MODEL } from 'src/offer/schemas/specific-page-banner.schema';
import { TopBrandConfig } from 'src/offer/schemas/top-brand-config.schema';
import type { RecordedRequest } from 'src/test-support/recorded-response';

import { AdminActivityPort } from './activity/admin-activity.port';
import { PostgresAdminActivityAdapter } from './activity/admin-activity.postgres.adapter';
import { AdminBannersPort } from './admin-banners.port';
import { PostgresAdminBannersAdapter } from './admin-banners.postgres.adapter';
import { AdminCuratedListsPort } from './admin-curated-lists.port';
import { PostgresAdminCuratedListsAdapter } from './admin-curated-lists.postgres.adapter';
import { createAdminF7OfferRoutesApp } from './admin-f7-offer-routes.kit';
import {
  checkEveryStepReplayed,
  hexOf,
  replayAdminF7Http,
  startAdminF7Pg,
  truncateAdminF7Tables,
  type AdminF7PgContext,
} from './admin-f7-pg.kit';
import { AdminTopBrandsPort } from './admin-top-brands.port';
import { PostgresAdminTopBrandsAdapter } from './admin-top-brands.postgres.adapter';
import type { Row } from './brand-grouping/testing/recorded-effects';
import {
  asCaller,
  rejectCalls,
  setStepClock,
} from './brand-grouping/testing/recording-kit';
import { SEEDED_AT } from './testing/merchandising-routes-app';

const STEP_BASE = new Date('2026-11-15T05:00:00.000Z');

export type MerchandisingWorld = {
  banners?: Row[];
  allBrandBanners?: Row[];
  pageBanners?: Row[];
  topBrands?: Row[];
  rails?: Row[];
  offers?: Row[];
  brands?: Row[];
};

export type Install = () => () => void;

export const withInstalled =
  (...installs: Install[]) =>
  async (go: () => Promise<void>): Promise<void> => {
    const restores = installs.map((install) => install());
    try {
      await go();
    } finally {
      for (const restore of restores.reverse()) restore();
    }
  };

export type StepOptions = {
  world?: MerchandisingWorld;
  as?: Row;
  around?: (go: () => Promise<void>) => Promise<void>;
  ignoreEtag?: boolean;
};

type MediaMethod = 'upload' | 'replace' | 'deleteStored';

type NthOutcome =
  { kind: 'reject'; error: Error } | { kind: 'resolve'; value: unknown };

function wrapWithNthFailures<T extends object>(
  target: T,
  failing: Map<string, Map<number, NthOutcome>>,
  calls: Map<string, number>,
  bucket: string,
): T {
  return new Proxy(target, {
    get(t, prop, receiver) {
      const value = Reflect.get(t, prop, receiver);
      if (typeof value !== 'function' || typeof prop !== 'string') return value;
      return (...args: unknown[]) => {
        const key = `${bucket}:${prop}`;
        const nth = (calls.get(key) ?? 0) + 1;
        calls.set(key, nth);
        const outcome = failing.get(key)?.get(nth);
        if (outcome) {
          return outcome.kind === 'resolve'
            ? Promise.resolve(outcome.value)
            : Promise.reject(outcome.error);
        }
        return (value as (...a: unknown[]) => unknown).apply(t, args);
      };
    },
  });
}

function marketKindCols(row: Row): {
  market: string | null;
  marketKind: string | null;
} {
  if (!('market' in row)) return { market: null, marketKind: null };
  if (row.market === null) return { market: null, marketKind: 'null' };
  return { market: String(row.market), marketKind: 'string' };
}

async function seedBannerTable(
  ctx: AdminF7PgContext,
  tableName: 'banners' | 'all_brand_banners' | 'specific_page_banners',
  rows: readonly Row[],
): Promise<void> {
  const tbl = pgTable(tableName, ctx.schema);
  for (const r of rows) {
    const { market, marketKind } = marketKindCols(r);
    const id = hexOf(r._id as Types.ObjectId | string);
    if (tableName === 'specific_page_banners') {
      await ctx.db.execute(
        pgSql`INSERT INTO ${tbl} (
          id, target, market, market_kind, start_date, end_date,
          image_1, image_2, image_3, image_4, image_5,
          link_1, link_2, link_3, link_4, link_5,
          link_kind_1, link_kind_2, link_kind_3, link_kind_4, link_kind_5,
          enabled_1, enabled_2, enabled_3, enabled_4, enabled_5,
          start_date_1, end_date_1, created_at, updated_at
        ) VALUES (
          ${id}, ${(r.target as string) ?? 'home'}, ${market}, ${marketKind},
          ${(r.start_date as string | undefined) ?? null}, ${(r.end_date as string | undefined) ?? null},
          ${(r.image_1 as string | undefined) ?? null}, ${(r.image_2 as string | undefined) ?? null},
          ${(r.image_3 as string | undefined) ?? null}, ${(r.image_4 as string | undefined) ?? null},
          ${(r.image_5 as string | undefined) ?? null},
          ${(r.link_1 as string | undefined) ?? null}, ${(r.link_2 as string | undefined) ?? null},
          ${(r.link_3 as string | undefined) ?? null}, ${(r.link_4 as string | undefined) ?? null},
          ${(r.link_5 as string | undefined) ?? null},
          ${(r.link_kind_1 as string | undefined) ?? null}, ${(r.link_kind_2 as string | undefined) ?? null},
          ${(r.link_kind_3 as string | undefined) ?? null}, ${(r.link_kind_4 as string | undefined) ?? null},
          ${(r.link_kind_5 as string | undefined) ?? null},
          ${(r.enabled_1 as boolean | undefined) ?? null}, ${(r.enabled_2 as boolean | undefined) ?? null},
          ${(r.enabled_3 as boolean | undefined) ?? null}, ${(r.enabled_4 as boolean | undefined) ?? null},
          ${(r.enabled_5 as boolean | undefined) ?? null},
          ${(r.start_date_1 as string | undefined) ?? null}, ${(r.end_date_1 as string | undefined) ?? null},
          ${(r.createdAt as Date | undefined) ?? SEEDED_AT}, ${(r.updatedAt as Date | undefined) ?? SEEDED_AT}
        )`,
      );
    } else {
      await ctx.db.execute(
        pgSql`INSERT INTO ${tbl} (
          id, market, market_kind, start_date, end_date,
          image_1, image_2, image_3, image_4, image_5,
          link_1, link_2, link_3, link_4, link_5,
          link_kind_1, link_kind_2, link_kind_3, link_kind_4, link_kind_5,
          enabled_1, enabled_2, enabled_3, enabled_4, enabled_5,
          start_date_1, end_date_1, created_at, updated_at
        ) VALUES (
          ${id}, ${market}, ${marketKind},
          ${(r.start_date as string | undefined) ?? null}, ${(r.end_date as string | undefined) ?? null},
          ${(r.image_1 as string | undefined) ?? null}, ${(r.image_2 as string | undefined) ?? null},
          ${(r.image_3 as string | undefined) ?? null}, ${(r.image_4 as string | undefined) ?? null},
          ${(r.image_5 as string | undefined) ?? null},
          ${(r.link_1 as string | undefined) ?? null}, ${(r.link_2 as string | undefined) ?? null},
          ${(r.link_3 as string | undefined) ?? null}, ${(r.link_4 as string | undefined) ?? null},
          ${(r.link_5 as string | undefined) ?? null},
          ${(r.link_kind_1 as string | undefined) ?? null}, ${(r.link_kind_2 as string | undefined) ?? null},
          ${(r.link_kind_3 as string | undefined) ?? null}, ${(r.link_kind_4 as string | undefined) ?? null},
          ${(r.link_kind_5 as string | undefined) ?? null},
          ${(r.enabled_1 as boolean | undefined) ?? null}, ${(r.enabled_2 as boolean | undefined) ?? null},
          ${(r.enabled_3 as boolean | undefined) ?? null}, ${(r.enabled_4 as boolean | undefined) ?? null},
          ${(r.enabled_5 as boolean | undefined) ?? null},
          ${(r.start_date_1 as string | undefined) ?? null}, ${(r.end_date_1 as string | undefined) ?? null},
          ${(r.createdAt as Date | undefined) ?? SEEDED_AT}, ${(r.updatedAt as Date | undefined) ?? SEEDED_AT}
        )`,
      );
    }
  }
}

export function useAdminF7MerchandisingApp(
  name: string,
  caller: Row,
  seeds: () => MerchandisingWorld,
  opts: { ignoreEtag?: boolean; notPostgres?: readonly string[] } = {},
) {
  const dir = path.join(__dirname, `../test-support/recorded/${name}`);
  let ctx: AdminF7PgContext;
  let app: INestApplication;
  let prevR2BaseUrl: string | undefined;
  const replayed = new Set<string>();
  const portFailing = new Map<string, Map<number, NthOutcome>>();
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
    process.env.R2_PUBLIC_BASE_URL = 'https://media.example.invalid';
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

    const banners = wrapWithNthFailures(
      new PostgresAdminBannersAdapter(ctx.pool, ctx.schema),
      portFailing,
      portCalls,
      'banners',
    ) as AdminBannersPort;
    const curatedLists = wrapWithNthFailures(
      new PostgresAdminCuratedListsAdapter(ctx.pool, ctx.schema),
      portFailing,
      portCalls,
      'curatedLists',
    ) as AdminCuratedListsPort;
    const topBrands = wrapWithNthFailures(
      new PostgresAdminTopBrandsAdapter(ctx.pool, ctx.schema),
      portFailing,
      portCalls,
      'topBrands',
    ) as AdminTopBrandsPort;
    const adminActivity = wrapWithNthFailures(
      new PostgresAdminActivityAdapter(ctx.pool, ctx.schema),
      portFailing,
      portCalls,
      'adminActivity',
    ) as AdminActivityPort;
    const countries = wrapWithNthFailures(
      new PostgresCountriesAdapter(ctx.pool, ctx.schema),
      portFailing,
      portCalls,
      'countries',
    ) as CountriesPort;

    app = await createAdminF7OfferRoutesApp(ctx, {
      banners,
      curatedLists,
      topBrands,
      adminActivity,
      countries,
      getCaller: () => caller,
      storedMediaService: {
        upload: async (file: { originalname?: string }, folder: string) => {
          mediaCall('upload');
          return `https://media.example.invalid/${folder}/${file.originalname ?? 'image'}`;
        },
        replace: async (file: { originalname?: string }, folder: string) => {
          mediaCall('replace');
          return `https://media.example.invalid/${folder}/${file.originalname ?? 'image'}`;
        },
        deleteStored: async () => {
          mediaCall('deleteStored');
        },
      },
    });
  });

  afterAll(async () => {
    jest.useRealTimers();
    if (prevR2BaseUrl === undefined) delete process.env.R2_PUBLIC_BASE_URL;
    else process.env.R2_PUBLIC_BASE_URL = prevR2BaseUrl;
    await app?.close();
    await ctx?.close();
    for (const f of opts.notPostgres ?? []) replayed.add(f);
    checkEveryStepReplayed(replayed, dir);
  });

  async function seedWorld(world: MerchandisingWorld): Promise<void> {
    await truncateAdminF7Tables(ctx, [
      'admin_activity_events',
      'banners',
      'all_brand_banners',
      'specific_page_banners',
      'landing_rail_configs',
      'top_brand_configs',
      'offers',
      'brands',
    ]);
    await seedBannerTable(ctx, 'banners', world.banners ?? []);
    await seedBannerTable(
      ctx,
      'all_brand_banners',
      world.allBrandBanners ?? [],
    );
    await seedBannerTable(
      ctx,
      'specific_page_banners',
      world.pageBanners ?? [],
    );

    if (world.rails?.length) {
      const railsTbl = pgTable('landing_rail_configs', ctx.schema);
      for (const r of world.rails) {
        const { market, marketKind } = marketKindCols(r);
        const posNum = typeof r.position === 'number' ? r.position : null;
        const posText = typeof r.position === 'string' ? r.position : null;
        const posKind =
          typeof r.position === 'number'
            ? 'number'
            : typeof r.position === 'string'
              ? 'string'
              : r.position === null
                ? 'null'
                : null;
        const enBool = typeof r.enabled === 'boolean' ? r.enabled : null;
        const enText = typeof r.enabled === 'string' ? r.enabled : null;
        const enKind =
          typeof r.enabled === 'boolean'
            ? 'boolean'
            : typeof r.enabled === 'string'
              ? 'string'
              : r.enabled === null
                ? 'null'
                : null;
        await ctx.db.execute(
          pgSql`INSERT INTO ${railsTbl} (
            id, rail_id, market, market_kind, title, emoji, link, card_variant,
            position, position_kind, position_text,
            enabled, enabled_kind, enabled_text,
            brands, brands_desktop, brands_mobile, created_at, updated_at
          ) VALUES (
            ${hexOf(r._id as Types.ObjectId | string)},
            ${((r.railId ?? r.rail_id) as string) ?? 'trending'},
            ${market},
            ${marketKind},
            ${(r.title as string | undefined) ?? null},
            ${(r.emoji as string | undefined) ?? null},
            ${(r.link as string | undefined) ?? null},
            ${((r.cardVariant ?? r.card_variant) as string | undefined) ?? null},
            ${posNum},
            ${posKind},
            ${posText},
            ${enBool},
            ${enKind},
            ${enText},
            ${r.brands ? JSON.stringify(r.brands) : null}::jsonb,
            ${(r.brandsDesktop ?? r.brands_desktop) ? JSON.stringify(r.brandsDesktop ?? r.brands_desktop) : null}::jsonb,
            ${(r.brandsMobile ?? r.brands_mobile) ? JSON.stringify(r.brandsMobile ?? r.brands_mobile) : null}::jsonb,
            ${(r.createdAt as Date | undefined) ?? SEEDED_AT},
            ${(r.updatedAt as Date | undefined) ?? SEEDED_AT}
          )`,
        );
      }
    }

    if (world.topBrands?.length) {
      const tbTbl = pgTable('top_brand_configs', ctx.schema);
      for (const r of world.topBrands) {
        const hasMarket = 'market' in r;
        const mNull = hasMarket && r.market === null;
        const desktop =
          r.brandsDesktop !== undefined ? r.brandsDesktop : r.brands_desktop;
        const mobile =
          r.brandsMobile !== undefined ? r.brandsMobile : r.brands_mobile;
        await ctx.db.execute(
          pgSql`INSERT INTO ${tbTbl} (
            id, market, market_is_null, brands, brands_desktop, brands_mobile,
            created_at, updated_at
          ) VALUES (
            ${hexOf(r._id as Types.ObjectId | string)},
            ${hasMarket && r.market !== null ? String(r.market) : null},
            ${mNull ? true : hasMarket ? false : null},
            ${r.brands ? JSON.stringify(r.brands) : null}::jsonb,
            ${desktop ? JSON.stringify(desktop) : null}::jsonb,
            ${mobile ? JSON.stringify(mobile) : null}::jsonb,
            ${(r.createdAt as Date | undefined) ?? SEEDED_AT},
            ${(r.updatedAt as Date | undefined) ?? SEEDED_AT}
          )`,
        );
      }
    }

    if (world.offers?.length) {
      const offersTbl = pgTable('offers', ctx.schema);
      for (const r of world.offers) {
        const brandIdVal = r.brand_id
          ? hexOf(r.brand_id as Types.ObjectId | string)
          : null;
        await ctx.db.execute(
          pgSql`INSERT INTO ${offersTbl} (
            id, offer_id, merchant_id, offer_name, source, status,
            is_global, countries_iso, countries, currency, cashback_allowed,
            extra_store, commission_store, disabled, brand_id,
            commissions, merchant_domains, product_type, special_commissions,
            logo, preview_url, description,
            created_at, updated_at
          ) VALUES (
            ${hexOf(r._id as Types.ObjectId | string)},
            ${(r.offer_id as number | undefined) ?? null},
            ${(r.merchant_id as number | undefined) ?? null},
            ${(r.offer_name as string | undefined) ?? null},
            ${(r.source as string | undefined) ?? null},
            ${(r.status as string | undefined) ?? null},
            ${(r.is_global as boolean | undefined) ?? null},
            ${r.countries_iso ? JSON.stringify(r.countries_iso) : null}::jsonb,
            ${(r.countries as string | undefined) ?? null},
            ${(r.currency as string | undefined) ?? null},
            ${(r.cashback_allowed as boolean | undefined) ?? null},
            ${(r.extra_store as boolean | undefined) ?? null},
            ${r.commission_store !== undefined ? String(r.commission_store) : null}::numeric,
            ${(r.disabled as boolean | undefined) ?? null},
            ${brandIdVal},
            ${r.commissions ? JSON.stringify(r.commissions) : null}::jsonb,
            ${(r.merchant_domains as string[] | undefined) ?? null}::text[],
            ${r.product_type ? JSON.stringify(r.product_type) : null}::jsonb,
            ${r.special_commissions ? JSON.stringify(r.special_commissions) : null}::jsonb,
            ${(r.logo as string | undefined) ?? null},
            ${(r.preview_url as string | undefined) ?? null},
            ${(r.description as string | undefined) ?? null},
            ${(r.createdAt as Date | undefined) ?? SEEDED_AT},
            ${(r.updatedAt as Date | undefined) ?? SEEDED_AT}
          )`,
        );
      }
    }

    if (world.brands?.length) {
      const brandsTbl = pgTable('brands', ctx.schema);
      for (const r of world.brands) {
        await ctx.db.execute(
          pgSql`INSERT INTO ${brandsTbl} (
            id, brand_name, brand_slug, default_country, is_global, countries,
            logo, logo_circle, banner, logo_asset, logo_circle_asset, banner_asset,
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
            ${(r.disabled as boolean | undefined) ?? null},
            ${(r.createdAt as Date | undefined) ?? SEEDED_AT},
            ${(r.updatedAt as Date | undefined) ?? SEEDED_AT}
          )`,
        );
      }
    }
  }

  const run = async (
    stepName: string,
    request: RecordedRequest,
    stepOpts: StepOptions = {},
  ): Promise<void> => {
    portFailing.clear();
    portCalls.clear();
    mediaFailing.clear();
    mediaCalls.clear();
    await seedWorld({ ...seeds(), ...stepOpts.world });
    setStepClock(stepName, STEP_BASE);
    await asCaller(caller, stepOpts.as ?? {}, async () => {
      const go = () =>
        replayAdminF7Http(app, dir, stepName, request, replayed, {
          ignoreEtag: stepOpts.ignoreEtag ?? opts.ignoreEtag,
        });
      await (stepOpts.around ? stepOpts.around(go) : go());
    });
  };

  const step = (
    stepName: string,
    request: RecordedRequest,
    stepOpts: StepOptions = {},
  ) => it(stepName, () => run(stepName, request, stepOpts));

  const MODEL_TO_BUCKET: Record<string, string> = {
    [Banner.name]: 'banners-home',
    [ALL_BRAND_BANNER_MODEL]: 'banners-legacy',
    [SPECIFIC_PAGE_BANNER_MODEL]: 'banners-page',
    [LandingRailConfig.name]: 'curatedLists',
    [TopBrandConfig.name]: 'topBrands',
    Offer: 'curatedLists',
    Brand: 'topBrands',
  };

  const MONGO_METHOD_TO_PORT: Record<string, Record<string, string>> = {
    'banners-home': {
      findOne: 'homeBanner',
      findOneAndUpdate: 'writeHomeBanner',
    },
    'banners-page': {
      findOne: 'pageBanner',
      findOneAndUpdate: 'writePageBanner',
    },
    'banners-legacy': {
      findOne: 'legacyAllBrandBanner',
      findOneAndUpdate: 'writeLegacyAllBrandBanner',
    },
    curatedLists: {
      find: 'landingRails',
      deleteMany: 'removeLandingRailsExcept',
      updateOne: 'writeLandingRail',
      findOne: 'landingRails',
      findOneAndUpdate: 'writeLandingRail',
      bulkWrite: 'writeLandingRail',
    },
    topBrands: {
      findOne: 'topBrandConfig',
      findOneAndUpdate: 'writeTopBrandLists',
      updateMany: 'syncOfferTopBrandMembership',
      find: 'listedOffers',
    },
  };

  const BUCKET_PREFIX = (bucket: string) =>
    bucket.startsWith('banners-') ? 'banners' : bucket;

  const failOn =
    (
      model: { name: string },
      method: string,
      nth = 1,
      extra?: {
        bucket?: string;
        portMethod?: string;
        reason?: Error;
        returnValue?: unknown;
      },
    ): Install =>
    () => {
      const bucket =
        extra?.bucket ?? MODEL_TO_BUCKET[model.name] ?? 'banners-home';
      const portMethod =
        extra?.portMethod ??
        (model.name === 'Offer' && bucket === 'curatedLists'
          ? 'curatableOffers'
          : model.name === 'Brand' && bucket === 'topBrands'
            ? 'activityBrands'
            : (MONGO_METHOD_TO_PORT[bucket]?.[method] ?? method));
      const key = `${BUCKET_PREFIX(bucket)}:${portMethod}`;
      const map = portFailing.get(key) ?? new Map<number, NthOutcome>();
      map.set(
        nth,
        extra && 'returnValue' in extra
          ? { kind: 'resolve', value: extra.returnValue }
          : {
              kind: 'reject',
              error: extra?.reason ?? new Error('synthetic store failure'),
            },
      );
      portFailing.set(key, map);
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

  const inRegion =
    (slug: string, countryCodes: readonly string[]) =>
    async (go: () => Promise<void>): Promise<void> => {
      const id = hexOf(
        '6402' +
          slug
            .padEnd(20, '0')
            .slice(0, 20)
            .replace(/[^0-9a-f]/g, 'a'),
      );
      const regionsTbl = pgTable('admin_regions', ctx.schema);
      await ctx.db.execute(
        pgSql`INSERT INTO ${regionsTbl} (id, slug, label, country_codes)
              VALUES (${id}, ${slug}, ${`Synthetic ${slug}`}, ${[...countryCodes]}::text[])
              ON CONFLICT (slug) DO UPDATE SET country_codes = EXCLUDED.country_codes`,
      );
      try {
        await go();
      } finally {
        await ctx.db.execute(
          pgSql`DELETE FROM ${regionsTbl} WHERE slug = ${slug}`,
        );
      }
    };

  return {
    step,
    run,
    failOn,
    failMedia,
    failService,
    inRegion,
    getCtx: () => ctx,
  };
}
