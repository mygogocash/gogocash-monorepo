import { readFileSync } from 'node:fs';
import path from 'node:path';

import { Types } from 'mongoose';
import request from 'supertest';

import { AuthAdminGuard } from 'src/admin/jwt-auth-admin.guard';
import { RolesGuard } from 'src/admin/roles.guard';
import { AdminGuardAccountsModule } from 'src/admin/user-admin/admin-guard-accounts.module';
import { RateLimitGuard } from 'src/auth/rate-limit.guard';
import type { TestPostgres } from 'src/test-support/local-postgres';
import {
  RECORDED_HQ_ADMIN,
  type RecordedRequest,
} from 'src/test-support/recorded-response';

import { FlashSaleModule } from './flash-sale.module';
import { PostgresFlashSaleAdapter } from './flash-sale.postgres.adapter';
import {
  assertReplayedAll,
  bootPgTestServer,
  captureNestWarnings,
  createPgHttpApp,
  describeWhenPg,
  replayPgHttpRecording,
  saveEnv,
  withBrokenPgTable,
} from '../affiliate/testing/networks-recorded.postgres';

const NOW = new Date('2026-11-15T05:00:00.000Z');
const LIVE_START = new Date('2026-11-15T04:00:00.000Z');
const LIVE_END = new Date('2026-11-15T08:00:00.000Z');
const LATER_START = new Date('2026-11-15T04:30:00.000Z');
const EARLIER_START = new Date('2026-11-15T03:00:00.000Z');
const TOO_FAR_START = new Date('2026-11-15T18:00:00.000Z');
const TOO_FAR_END = new Date('2026-11-15T20:00:00.000Z');
const ENDED_END = new Date('2026-11-15T04:00:00.000Z');
const UPCOMING_START = new Date('2026-11-15T10:00:00.000Z');
const UPCOMING_END = new Date('2026-11-15T13:00:00.000Z');

const hex = (prefix: string, n: number): string =>
  `${prefix}${n.toString(16).padStart(24 - prefix.length, '0')}`;

const BRAND = hex('64d0', 1);
const BRAND_OFF = hex('64d0', 2);
const BRAND_HTTP = hex('64d0', 3);
const OFFER = hex('64b0', 1);
const OFFER_COUNTRY = hex('64b0', 2);
const COUPON = hex('64c0', 1);
const COUPON_B = hex('64c0', 2);
const CAMPAIGN = hex('65a0', 1);
const CAMPAIGN_B = hex('65a0', 2);
const CAMPAIGN_C = hex('65a0', 3);
const LIST_LIMIT = 200;

const RECORD_DIR = path.join(
  __dirname,
  '..',
  'test-support',
  'recorded',
  'flash-sale-p6',
);

const admin = {
  ...RECORDED_HQ_ADMIN,
  scope: { kind: 'hq' as const } as {
    kind: string;
    countryCodes?: string[];
    regionIds?: string[];
  },
};

type Row = Record<string, unknown>;
type Item = { kind: 'coupon' | 'offer'; ref: string };

function pinObjectIds(step: number): void {
  const objectId = Types.ObjectId as unknown as {
    PROCESS_UNIQUE: Uint8Array;
    index: number;
  };
  objectId.PROCESS_UNIQUE = Uint8Array.from([
    0x46,
    0x53,
    0x50,
    (step >> 8) & 0xff,
    step & 0xff,
  ]);
  objectId.index = 0;
}

function oid(id: string): Types.ObjectId {
  return new Types.ObjectId(id);
}

function brandRow(id: string, name: string, extra: Row = {}): Row {
  return {
    _id: oid(id),
    brand_name: name,
    disabled: false,
    logo: `https://media.gogocash.co/brands/${name.toLowerCase().replace(/ /g, '-')}.webp`,
    ...extra,
  };
}

function offerRow(id: string, name: string, extra: Row = {}): Row {
  return {
    _id: oid(id),
    offer_id: 1000 + Number.parseInt(id.slice(-2), 16),
    merchant_id: 2000 + Number.parseInt(id.slice(-2), 16),
    offer_name: name.toLowerCase(),
    offer_name_display: name,
    source: 'involve',
    status: 'approved',
    disabled: false,
    partner_availability: 'available',
    cashback_allowed: true,
    is_global: true,
    brand_id: oid(BRAND),
    logo_desktop: `https://media.gogocash.co/offers/${id.slice(-4)}.webp`,
    ...extra,
  };
}

function couponRow(id: string, offerId: string | null, extra: Row = {}): Row {
  return {
    _id: oid(id),
    name: `Coupon ${id.slice(-4)}`,
    ...(offerId ? { offer_id: oid(offerId) } : {}),
    discount: 10,
    discount_type: 'percent',
    start_date: '2026-11-01',
    end_date: '2026-12-31',
    quantity: 0,
    quantity_used: 0,
    disabled: false,
    code: 'LEAKME',
    ...extra,
  };
}

function campaignRow(
  id: string,
  market: string,
  title: string,
  starts: Date,
  ends: Date,
  items: Item[],
  extra: Row = {},
): Row {
  return {
    _id: oid(id),
    market,
    title,
    subtitle: `${title} subtitle`,
    starts_at: starts,
    ends_at: ends,
    enabled: true,
    items: items.map((item, position) => ({
      kind: item.kind,
      ref_id: oid(item.ref),
      position,
    })),
    created_by: 'seed-admin',
    updated_by: 'seed-admin',
    createdAt: new Date(NOW),
    updatedAt: new Date(NOW),
    __v: 0,
    ...extra,
  };
}

function lockRow(market: string, rev: number): Row {
  return { _id: market, rev };
}

const GOOD_ITEMS: Item[] = [
  { kind: 'coupon', ref: COUPON },
  { kind: 'offer', ref: OFFER },
];

function catalog(): { brands: Row[]; offers: Row[]; coupons: Row[] } {
  return {
    brands: [brandRow(BRAND, 'Shopee')],
    offers: [
      offerRow(OFFER, 'Shopee'),
      offerRow(OFFER_COUNTRY, 'Country Only', {
        is_global: false,
        countries_iso: ['PT'],
      }),
    ],
    coupons: [couponRow(COUPON, OFFER), couponRow(COUPON_B, OFFER)],
  };
}

function current(query: string): RecordedRequest {
  return { method: 'GET', path: `/flash-sale/current${query}` };
}

function list(query = ''): RecordedRequest {
  return { method: 'GET', path: `/admin/flash-sales${query}` };
}

function create(body: unknown): RecordedRequest {
  return { method: 'POST', path: '/admin/flash-sales', body };
}

function update(id: string, body: unknown): RecordedRequest {
  return { method: 'PUT', path: `/admin/flash-sales/${id}`, body };
}

function remove(id: string): RecordedRequest {
  return { method: 'DELETE', path: `/admin/flash-sales/${id}` };
}

function campaignBody(overrides: Row = {}): Row {
  return {
    market: 'SG',
    title: 'Payday Flash',
    subtitle: 'Three hours only',
    startsAt: '2026-11-15T13:00:00+07:00',
    endsAt: '2026-11-15T16:00:00+07:00',
    enabled: true,
    items: [
      { kind: 'coupon', refId: COUPON },
      { kind: 'offer', refId: OFFER },
    ],
    ...overrides,
  };
}

describeWhenPg(
  'flash-sale routes recorded parity against PostgreSQL (#6424)',
  () => {
    jest.setTimeout(180_000);

    let pool: ReturnType<TestPostgres['newPool']>;
    let stopPg: (() => Promise<void>) | undefined;
    let restoreEnv: (() => void) | undefined;
    let closeApp: (() => Promise<void>) | undefined;
    let nestApp: Parameters<typeof replayPgHttpRecording>[0]['app'];
    let server: () => unknown;

    const replayed = new Set<string>();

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
      restoreEnv = saveEnv([
        'DATA_STORE',
        'POSTGRES_URL',
        'FLASH_SALE_ENABLED',
        'R2_PUBLIC_BASE_URL',
      ]);
      const booted = await bootPgTestServer();
      pool = booted.pool;
      stopPg = booted.stop;
      process.env.DATA_STORE = 'postgres';
      process.env.POSTGRES_URL =
        'postgres://testuser:testpass@127.0.0.1:5432/test?sslmode=require';
      process.env.FLASH_SALE_ENABLED = '1';
      delete process.env.R2_PUBLIC_BASE_URL;

      const bootedApp = await createPgHttpApp({
        pool: booted.pool,
        modules: [AdminGuardAccountsModule, FlashSaleModule],
        guards: [AuthAdminGuard, RolesGuard, RateLimitGuard],
        user: admin,
      });
      nestApp = bootedApp.app;
      server = () => bootedApp.app.getHttpServer();
      closeApp = bootedApp.close;
    });

    beforeEach(() => {
      admin.scope = { kind: 'hq' };
      jest.setSystemTime(NOW);
    });

    afterAll(async () => {
      jest.useRealTimers();
      try {
        assertReplayedAll(RECORD_DIR, replayed);
      } finally {
        await closeApp?.().catch(() => undefined);
        await stopPg?.().catch(() => undefined);
        restoreEnv?.();
      }
    });

    async function seed(parts: {
      brands?: Row[];
      offers?: Row[];
      coupons?: Row[];
      campaigns?: Row[];
      locks?: Row[];
    }): Promise<void> {
      jest.setSystemTime(NOW);
      await pool.query(
        `TRUNCATE flash_sale_campaigns,
                  flash_sale_market_locks,
                  coupons,
                  offers,
                  brands,
                  admin_activity_events RESTART IDENTITY`,
      );
      for (const b of parts.brands ?? []) {
        await pool.query(
          `INSERT INTO brands (id, brand_name, disabled, logo, banner, created_at, updated_at)
           VALUES ($1, $2, $3, $4, $5, now(), now())`,
          [
            String(b._id).toLowerCase(),
            b.brand_name ?? null,
            b.disabled ?? false,
            b.logo ?? null,
            b.banner ?? null,
          ],
        );
      }
      for (const o of parts.offers ?? []) {
        await pool.query(
          `INSERT INTO offers (
             id, offer_id, merchant_id, offer_name, offer_name_display,
             source, status, disabled, partner_availability, cashback_allowed,
             is_global, countries_iso, brand_id, logo_desktop, commission_store,
             created_at, updated_at
           ) VALUES (
             $1, $2, $3, $4, $5,
             $6, $7, $8, $9, $10,
             $11, $12::jsonb, $13, $14, $15,
             now(), now()
           )`,
          [
            String(o._id).toLowerCase(),
            o.offer_id ?? null,
            o.merchant_id ?? null,
            o.offer_name ?? null,
            o.offer_name_display ?? null,
            o.source ?? null,
            o.status ?? null,
            o.disabled ?? false,
            o.partner_availability ?? null,
            o.cashback_allowed ?? true,
            o.is_global ?? false,
            JSON.stringify(o.countries_iso ?? []),
            o.brand_id ? String(o.brand_id).toLowerCase() : null,
            o.logo_desktop ?? null,
            o.commission_store ?? null,
          ],
        );
      }
      for (const c of parts.coupons ?? []) {
        const hasOfferId = Object.prototype.hasOwnProperty.call(c, 'offer_id');
        const hasArchivedAt = Object.prototype.hasOwnProperty.call(
          c,
          'archived_at',
        );
        await pool.query(
          `INSERT INTO coupons (
             id, name, offer_id, offer_id_present, discount, discount_type,
             discount_currency, start_date, end_date, quantity, quantity_used,
             unlimited_amount_enabled, disabled, code, archived_at,
             archived_at_present, created_at, updated_at
           ) VALUES (
             $1, $2, $3, $4, $5, $6,
             $7, $8, $9, $10, $11,
             $12, $13, $14, $15::timestamptz,
             $16, now(), now()
           )`,
          [
            String(c._id).toLowerCase(),
            c.name ?? null,
            c.offer_id ? String(c.offer_id).toLowerCase() : null,
            hasOfferId,
            c.discount ?? 0,
            c.discount_type ?? 'percent',
            c.discount_currency ?? null,
            c.start_date ?? null,
            c.end_date ?? null,
            c.quantity ?? 0,
            c.quantity_used ?? 0,
            c.unlimited_amount_enabled ?? null,
            c.disabled ?? false,
            c.code ?? null,
            c.archived_at instanceof Date ? c.archived_at.toISOString() : null,
            hasArchivedAt,
          ],
        );
      }
      for (const camp of parts.campaigns ?? []) {
        const items = Array.isArray(camp.items)
          ? (camp.items as Array<Record<string, unknown>>).map((it) => ({
              kind: it.kind,
              ref_id:
                it.ref_id instanceof Types.ObjectId
                  ? it.ref_id.toHexString()
                  : String(it.ref_id),
              position: it.position,
            }))
          : null;
        await pool.query(
          `INSERT INTO flash_sale_campaigns (
             id, market, title, subtitle, starts_at, ends_at, enabled,
             items, appearance, created_by, updated_by, created_at, updated_at, version
           ) VALUES (
             $1, $2, $3, $4, $5::timestamptz, $6::timestamptz, $7,
             $8::jsonb, $9::jsonb, $10, $11, $12::timestamptz, $13::timestamptz, $14
           )`,
          [
            String(camp._id).toLowerCase(),
            camp.market ?? null,
            camp.title,
            camp.subtitle ?? null,
            camp.starts_at instanceof Date
              ? camp.starts_at.toISOString()
              : (camp.starts_at ?? null),
            camp.ends_at instanceof Date
              ? camp.ends_at.toISOString()
              : camp.ends_at,
            camp.enabled,
            items === null ? null : JSON.stringify(items),
            camp.appearance ? JSON.stringify(camp.appearance) : null,
            camp.created_by,
            camp.updated_by,
            camp.createdAt instanceof Date
              ? camp.createdAt.toISOString()
              : null,
            camp.updatedAt instanceof Date
              ? camp.updatedAt.toISOString()
              : null,
            typeof camp.__v === 'number' ? camp.__v : null,
          ],
        );
      }
      for (const lock of parts.locks ?? []) {
        await pool.query(
          `INSERT INTO flash_sale_market_locks (id, rev) VALUES ($1, $2)`,
          [String(lock._id), Number(lock.rev)],
        );
      }
    }

    async function replay(
      name: string,
      req: RecordedRequest,
      opts?: { checkWarnings?: boolean },
    ) {
      replayed.add(`${name}.json`);
      const warnings = opts?.checkWarnings ? captureNestWarnings() : undefined;
      warnings?.begin();
      try {
        await replayPgHttpRecording({
          dir: RECORD_DIR,
          name,
          app: nestApp,
          req,
          replayed,
        });
        const drained = warnings?.end() ?? [];
        if (opts?.checkWarnings) {
          const rec = JSON.parse(
            readFileSync(path.join(RECORD_DIR, `${name}.json`), 'utf8'),
          ) as { effects?: { warnings?: unknown[] } };
          expect(drained.map((w) => [w])).toStrictEqual(
            rec.effects?.warnings ?? [],
          );
        }
      } finally {
        warnings?.end();
      }
    }

    async function withEnv(
      vars: Record<string, string | null>,
      run: () => Promise<void>,
    ): Promise<void> {
      const saved = new Map<string, string | undefined>();
      for (const [key, value] of Object.entries(vars)) {
        saved.set(key, process.env[key]);
        if (value === null) delete process.env[key];
        else process.env[key] = value;
      }
      try {
        await run();
      } finally {
        for (const [key, value] of saved) {
          if (value === undefined) delete process.env[key];
          else process.env[key] = value;
        }
      }
    }

    async function withScope(
      scope: (typeof admin)['scope'],
      run: () => Promise<void>,
    ): Promise<void> {
      const previous = admin.scope;
      admin.scope = scope;
      try {
        await run();
      } finally {
        admin.scope = previous;
      }
    }

    async function savedBody(name: string): Promise<Row> {
      const file = path.join(RECORD_DIR, `${name}.json`);
      return JSON.parse(readFileSync(file, 'utf8')) as Row;
    }

    async function withFailingTable(
      table: string,
      run: () => Promise<void>,
    ): Promise<void> {
      await withBrokenPgTable(pool, 'public', table, run);
    }

    async function withRefusedInserts(
      table: string,
      run: () => Promise<void>,
    ): Promise<void> {
      await pool.query(`
        CREATE OR REPLACE FUNCTION fn_refuse_insert()
        RETURNS trigger AS $$
        BEGIN
          RAISE EXCEPTION 'insert refused';
        END;
        $$ LANGUAGE plpgsql;

        CREATE TRIGGER trg_refuse_insert
        BEFORE INSERT ON "${table}"
        FOR EACH ROW
        EXECUTE FUNCTION fn_refuse_insert();
      `);
      try {
        await run();
      } finally {
        await pool.query(`
          DROP TRIGGER IF EXISTS trg_refuse_insert ON "${table}";
          DROP FUNCTION IF EXISTS fn_refuse_insert();
        `);
      }
    }

    async function withLockRevCeiling(
      maxRev: number,
      run: () => Promise<void>,
    ): Promise<void> {
      await pool.query(`
        CREATE OR REPLACE FUNCTION fn_lock_rev_ceiling()
        RETURNS trigger AS $$
        BEGIN
          IF NEW.rev > ${maxRev} THEN
            RAISE EXCEPTION 'Document failed validation';
          END IF;
          RETURN NEW;
        END;
        $$ LANGUAGE plpgsql;

        CREATE TRIGGER trg_lock_rev_ceiling
        BEFORE INSERT OR UPDATE ON flash_sale_market_locks
        FOR EACH ROW
        EXECUTE FUNCTION fn_lock_rev_ceiling();
      `);
      try {
        await run();
      } finally {
        await pool.query(`
          DROP TRIGGER IF EXISTS trg_lock_rev_ceiling ON flash_sale_market_locks;
          DROP FUNCTION IF EXISTS fn_lock_rev_ceiling();
        `);
      }
    }

    async function withRefusedCampaignTitle(
      refusedTitle: string,
      run: () => Promise<void>,
    ): Promise<void> {
      await pool.query(`
        CREATE OR REPLACE FUNCTION fn_refuse_campaign_title()
        RETURNS trigger AS $$
        BEGIN
          IF NEW.title = '${refusedTitle.replace(/'/g, "''")}' THEN
            RAISE EXCEPTION 'Document failed validation';
          END IF;
          RETURN NEW;
        END;
        $$ LANGUAGE plpgsql;

        CREATE TRIGGER trg_refuse_campaign_title
        BEFORE INSERT OR UPDATE ON flash_sale_campaigns
        FOR EACH ROW
        EXECUTE FUNCTION fn_refuse_campaign_title();
      `);
      try {
        await run();
      } finally {
        await pool.query(`
          DROP TRIGGER IF EXISTS trg_refuse_campaign_title ON flash_sale_campaigns;
          DROP FUNCTION IF EXISTS fn_refuse_campaign_title();
        `);
      }
    }

    function liveCampaign(
      market: string,
      title: string,
      items: Item[],
      extra: Row = {},
    ): Row {
      return campaignRow(
        CAMPAIGN,
        market,
        title,
        LIVE_START,
        LIVE_END,
        items,
        extra,
      );
    }

    async function seedLive(
      market: string,
      items: Item[],
      extra: {
        offers?: Row[];
        coupons?: Row[];
        brands?: Row[];
        campaigns?: Row[];
      } = {},
    ): Promise<void> {
      const base = catalog();
      await seed({
        brands: [...base.brands, ...(extra.brands ?? [])],
        offers: [...base.offers, ...(extra.offers ?? [])],
        coupons: [...base.coupons, ...(extra.coupons ?? [])],
        campaigns: [
          liveCampaign(market, 'Live', items),
          ...(extra.campaigns ?? []),
        ],
      });
    }

    async function findLock(market: string) {
      const { rows } = await pool.query<{ id: string; rev: number }>(
        `SELECT id, rev FROM flash_sale_market_locks WHERE id = $1`,
        [market],
      );
      return rows[0] ?? null;
    }

    async function countActivity(action?: string) {
      const { rows } = action
        ? await pool.query<{ c: string }>(
            `SELECT count(*)::text AS c FROM admin_activity_events WHERE action = $1`,
            [action],
          )
        : await pool.query<{ c: string }>(
            `SELECT count(*)::text AS c FROM admin_activity_events`,
          );
      return Number(rows[0]!.c);
    }

    async function findCampaignByTitle(title: string) {
      const { rows } = await pool.query<Row>(
        `SELECT * FROM flash_sale_campaigns WHERE title = $1`,
        [title],
      );
      return rows[0] ?? null;
    }

    async function findCampaignById(id: string) {
      const { rows } = await pool.query<Row>(
        `SELECT * FROM flash_sale_campaigns WHERE id = $1`,
        [id],
      );
      return rows[0] ?? null;
    }

    // --- public routes ----------------------------------------------------

    it('01-public-flag-unset-is-off', async () => {
      await withEnv({ FLASH_SALE_ENABLED: null }, async () => {
        pinObjectIds(1);
        await seedLive('TH', GOOD_ITEMS);
        await replay('01-public-flag-unset-is-off', current(''));
      });
    });

    it('02-public-flag-true-is-off', () =>
      withEnv({ FLASH_SALE_ENABLED: 'true' }, async () => {
        pinObjectIds(2);
        await seedLive('TH', GOOD_ITEMS);
        await replay('02-public-flag-true-is-off', current(''));
      }));

    it('03-public-flag-blank-is-off', () =>
      withEnv({ FLASH_SALE_ENABLED: '' }, async () => {
        pinObjectIds(3);
        await seedLive('TH', GOOD_ITEMS);
        await replay('03-public-flag-blank-is-off', current(''));
      }));

    it('04-public-invalid-country-skips-the-query', async () => {
      pinObjectIds(4);
      await seedLive('TH', GOOD_ITEMS);
      await replay(
        '04-public-invalid-country-skips-the-query',
        current('?country=Thailand'),
      );
    });

    it('05-public-live-picks-the-earliest-and-drops-decoys', async () => {
      pinObjectIds(5);
      const base = catalog();
      await seed({
        brands: [
          ...base.brands,
          brandRow(BRAND_OFF, 'Disabled Brand', { disabled: true }),
        ],
        offers: [
          ...base.offers,
          offerRow(hex('64b0', 10), 'Disabled', { disabled: true }),
          offerRow(hex('64b0', 11), 'Pending', { status: 'pending_review' }),
          offerRow(hex('64b0', 12), 'Rejected', { status: 'rejected' }),
          offerRow(hex('64b0', 13), 'Unavailable', {
            partner_availability: 'unavailable',
          }),
          offerRow(hex('64b0', 14), 'No Cashback', { cashback_allowed: false }),
          offerRow(hex('64b0', 15), 'Manual', { source: 'manual' }),
          offerRow(hex('64b0', 16), 'Bad Offer Id', { offer_id: 0 }),
          offerRow(hex('64b0', 17), 'Bad Merchant', { merchant_id: 0 }),
          offerRow(hex('64b0', 18), 'Vietnam Only', {
            is_global: false,
            countries_iso: ['VN'],
          }),
        ],
        coupons: [
          ...base.coupons,
          couponRow(hex('64c0', 9), OFFER, {
            archived_at: new Date('2026-11-01T00:00:00.000Z'),
          }),
          couponRow(hex('64c0', 8), null),
        ],
        campaigns: [
          campaignRow(CAMPAIGN, 'PT', 'Earliest', LIVE_START, LIVE_END, [
            ...GOOD_ITEMS,
            { kind: 'offer', ref: OFFER_COUNTRY },
            { kind: 'coupon', ref: hex('64c0', 9) },
            { kind: 'offer', ref: hex('64b0', 10) },
            { kind: 'offer', ref: hex('64b0', 15) },
            { kind: 'offer', ref: hex('64b0', 18) },
          ]),
          campaignRow(
            CAMPAIGN_B,
            'PT',
            'Same Start Later Id',
            LIVE_START,
            LIVE_END,
            GOOD_ITEMS,
          ),
          campaignRow(
            CAMPAIGN_C,
            'PT',
            'Later Start',
            LATER_START,
            LIVE_END,
            GOOD_ITEMS,
          ),
          campaignRow(
            hex('65a0', 4),
            'VN',
            'Other Market',
            EARLIER_START,
            LIVE_END,
            GOOD_ITEMS,
          ),
          campaignRow(
            hex('65a0', 5),
            'PT',
            'Disabled',
            EARLIER_START,
            LIVE_END,
            GOOD_ITEMS,
            { enabled: false },
          ),
          campaignRow(
            hex('65a0', 6),
            'PT',
            'Ended',
            EARLIER_START,
            ENDED_END,
            GOOD_ITEMS,
          ),
          campaignRow(
            hex('65a0', 7),
            'PT',
            'Too Far',
            TOO_FAR_START,
            TOO_FAR_END,
            GOOD_ITEMS,
          ),
        ],
      });
      await replay(
        '05-public-live-picks-the-earliest-and-drops-decoys',
        current('?country=PT'),
        { checkWarnings: true },
      );
    });

    it('06-public-cache-hit-sends-no-query', async () => {
      pinObjectIds(6);
      await seedLive('MY', GOOD_ITEMS);
      await request(server() as never).get('/flash-sale/current?country=MY');
      await replay(
        '06-public-cache-hit-sends-no-query',
        current('?country=MY'),
      );
    });

    it('07-public-blank-country-is-thailand', async () => {
      pinObjectIds(7);
      await seedLive('TH', GOOD_ITEMS);
      await replay('07-public-blank-country-is-thailand', current(''));
    });

    it('08-public-upcoming-skips-items', async () => {
      pinObjectIds(8);
      const base = catalog();
      await seed({
        ...base,
        campaigns: [
          campaignRow(
            CAMPAIGN,
            'VN',
            'Upcoming',
            UPCOMING_START,
            UPCOMING_END,
            GOOD_ITEMS,
          ),
        ],
      });
      await replay('08-public-upcoming-skips-items', current('?country=VN'));
    });

    it('09-public-ended-is-none', async () => {
      pinObjectIds(9);
      const base = catalog();
      await seed({
        ...base,
        campaigns: [
          campaignRow(
            CAMPAIGN,
            'ID',
            'Ended',
            EARLIER_START,
            ENDED_END,
            GOOD_ITEMS,
          ),
        ],
      });
      await replay('09-public-ended-is-none', current('?country=ID'));
    });

    it('10-public-disabled-is-none', async () => {
      pinObjectIds(10);
      const base = catalog();
      await seed({
        ...base,
        campaigns: [
          campaignRow(
            CAMPAIGN,
            'KH',
            'Disabled',
            LIVE_START,
            LIVE_END,
            GOOD_ITEMS,
            { enabled: false },
          ),
        ],
      });
      await replay('10-public-disabled-is-none', current('?country=KH'));
    });

    it('11-public-too-far-is-none', async () => {
      pinObjectIds(11);
      const base = catalog();
      await seed({
        ...base,
        campaigns: [
          campaignRow(
            CAMPAIGN,
            'MM',
            'Too Far',
            TOO_FAR_START,
            TOO_FAR_END,
            GOOD_ITEMS,
          ),
        ],
      });
      await replay('11-public-too-far-is-none', current('?country=MM'));
    });

    it('12-public-missing-market-is-none', async () => {
      pinObjectIds(12);
      await seedLive('TH', GOOD_ITEMS);
      await replay('12-public-missing-market-is-none', current('?country=SG'));
    });

    it('13-public-blank-title-is-none', async () => {
      pinObjectIds(13);
      const base = catalog();
      await seed({
        ...base,
        campaigns: [
          campaignRow(CAMPAIGN, 'JP', '   ', LIVE_START, LIVE_END, GOOD_ITEMS),
        ],
      });
      await replay('13-public-blank-title-is-none', current('?country=JP'));
    });

    it('14-public-legacy-row-without-version', async () => {
      pinObjectIds(14);
      const base = catalog();
      const legacy = campaignRow(
        CAMPAIGN,
        'AE',
        'Legacy',
        LIVE_START,
        LIVE_END,
        GOOD_ITEMS,
      );
      delete legacy.__v;
      await seed({ ...base, campaigns: [legacy] });
      await replay(
        '14-public-legacy-row-without-version',
        current('?country=AE'),
      );
    });

    it('15-public-archived-coupon-warns', async () => {
      pinObjectIds(15);
      const base = catalog();
      await seed({
        ...base,
        coupons: [
          couponRow(COUPON, OFFER, {
            archived_at: new Date('2026-11-01T00:00:00.000Z'),
          }),
          couponRow(hex('64c0', 9), OFFER),
        ],
        campaigns: [
          liveCampaign('PH', 'Archived', [{ kind: 'coupon', ref: COUPON }]),
        ],
      });
      await replay('15-public-archived-coupon-warns', current('?country=PH'), {
        checkWarnings: true,
      });
    });

    it('16-public-empty-items-warns', async () => {
      pinObjectIds(16);
      const base = catalog();
      await seed({
        ...base,
        campaigns: [liveCampaign('TW', 'Empty', [])],
      });
      await replay('16-public-empty-items-warns', current('?country=TW'), {
        checkWarnings: true,
      });
    });

    const couponGates: Array<{
      name: string;
      step: number;
      market: string;
      extra: Row;
    }> = [
      {
        name: '17-public-coupon-disabled',
        step: 17,
        market: 'KR',
        extra: { disabled: true },
      },
      {
        name: '18-public-coupon-not-started',
        step: 18,
        market: 'US',
        extra: { start_date: '2026-12-01' },
      },
      {
        name: '19-public-coupon-ended',
        step: 19,
        market: 'GB',
        extra: { end_date: '2026-11-01' },
      },
      {
        name: '20-public-coupon-sold-out',
        step: 20,
        market: 'HK',
        extra: {
          quantity: 1,
          quantity_used: 1,
          unlimited_amount_enabled: false,
        },
      },
    ];
    for (const gate of couponGates) {
      it(gate.name, async () => {
        pinObjectIds(gate.step);
        const base = catalog();
        await seed({
          ...base,
          coupons: [couponRow(COUPON, OFFER, gate.extra)],
          campaigns: [
            liveCampaign(gate.market, gate.name, [
              { kind: 'coupon', ref: COUPON },
            ]),
          ],
        });
        await replay(gate.name, current(`?country=${gate.market}`), {
          checkWarnings: true,
        });
      });
    }

    const offerGates: Array<{
      name: string;
      step: number;
      market: string;
      extra: Row;
    }> = [
      {
        name: '21-public-offer-disabled',
        step: 21,
        market: 'AU',
        extra: { disabled: true },
      },
      {
        name: '22-public-offer-pending-review',
        step: 22,
        market: 'NZ',
        extra: { status: 'pending_review' },
      },
      {
        name: '23-public-offer-rejected',
        step: 23,
        market: 'CA',
        extra: { status: 'rejected' },
      },
      {
        name: '24-public-offer-unavailable',
        step: 24,
        market: 'DE',
        extra: { partner_availability: 'unavailable' },
      },
      {
        name: '25-public-offer-cashback-refused',
        step: 25,
        market: 'FR',
        extra: { cashback_allowed: false },
      },
      {
        name: '26-public-offer-manual-source',
        step: 26,
        market: 'IT',
        extra: { source: 'manual' },
      },
      {
        name: '27-public-offer-id-not-a-number',
        step: 27,
        market: 'ES',
        extra: { offer_id: 0 },
      },
      {
        name: '28-public-merchant-id-not-positive',
        step: 28,
        market: 'NL',
        extra: { merchant_id: -1 },
      },
      {
        name: '29-public-offer-not-in-market',
        step: 29,
        market: 'SE',
        extra: { is_global: false, countries_iso: ['VN'] },
      },
    ];
    for (const gate of offerGates) {
      it(gate.name, async () => {
        pinObjectIds(gate.step);
        await seed({
          brands: [brandRow(BRAND, 'Shopee')],
          offers: [offerRow(OFFER, 'Dropped', gate.extra)],
          campaigns: [
            liveCampaign(gate.market, gate.name, [
              { kind: 'offer', ref: OFFER },
            ]),
          ],
        });
        await replay(gate.name, current(`?country=${gate.market}`), {
          checkWarnings: true,
        });
      });
    }

    it('30-public-offer-matches-only-through-country', async () => {
      pinObjectIds(30);
      await seed({
        brands: [brandRow(BRAND, 'Shopee')],
        offers: [
          offerRow(OFFER, 'Country Arm', {
            is_global: false,
            countries_iso: ['BE'],
          }),
          offerRow(OFFER_COUNTRY, 'Global Decoy', {
            is_global: false,
            countries_iso: ['TH'],
          }),
        ],
        campaigns: [
          liveCampaign('BE', 'Country Arm', [{ kind: 'offer', ref: OFFER }]),
        ],
      });
      await replay(
        '30-public-offer-matches-only-through-country',
        current('?country=BE'),
      );
    });

    it('31-public-offer-matches-only-through-global', async () => {
      pinObjectIds(31);
      await seed({
        brands: [brandRow(BRAND, 'Shopee')],
        offers: [
          offerRow(OFFER, 'Global Arm', {
            is_global: true,
            countries_iso: ['VN'],
          }),
        ],
        campaigns: [
          liveCampaign('DK', 'Global Arm', [{ kind: 'offer', ref: OFFER }]),
        ],
      });
      await replay(
        '31-public-offer-matches-only-through-global',
        current('?country=DK'),
      );
    });

    it('32-public-disabled-brand-keeps-the-offer-name', async () => {
      pinObjectIds(32);
      await seed({
        brands: [
          brandRow(BRAND_OFF, 'Hidden Brand', {
            disabled: true,
            logo: 'https://media.gogocash.co/brands/hidden.webp',
          }),
        ],
        offers: [offerRow(OFFER, 'Shown Offer', { brand_id: oid(BRAND_OFF) })],
        campaigns: [
          liveCampaign('AT', 'Brand Off', [{ kind: 'offer', ref: OFFER }]),
        ],
      });
      await replay(
        '32-public-disabled-brand-keeps-the-offer-name',
        current('?country=AT'),
      );
    });

    it('33-public-http-logo-is-dropped', async () => {
      pinObjectIds(33);
      await seed({
        brands: [
          brandRow(BRAND_HTTP, 'Http Brand', {
            logo: 'http://media.gogocash.co/brands/http.webp',
          }),
        ],
        offers: [
          offerRow(OFFER, 'Http Offer', {
            brand_id: oid(BRAND_HTTP),
            logo_desktop: 'http://media.gogocash.co/offers/http.webp',
          }),
        ],
        campaigns: [
          liveCampaign('CH', 'Http Logo', [{ kind: 'offer', ref: OFFER }]),
        ],
      });
      await replay('33-public-http-logo-is-dropped', current('?country=CH'));
    });

    it('34-public-two-coupons-one-per-id', async () => {
      pinObjectIds(34);
      const base = catalog();
      await seed({
        ...base,
        coupons: [...base.coupons, couponRow(hex('64c0', 9), OFFER)],
        campaigns: [
          liveCampaign('IE', 'Two Coupons', [
            { kind: 'coupon', ref: COUPON },
            { kind: 'coupon', ref: COUPON_B },
          ]),
        ],
      });
      await replay('34-public-two-coupons-one-per-id', current('?country=IE'));
    });

    it('35-public-store-failure', async () => {
      pinObjectIds(35);
      await seedLive('PL', GOOD_ITEMS);
      await withFailingTable('flash_sale_campaigns', () =>
        replay('35-public-store-failure', current('?country=PL')),
      );
    });

    // --- admin routes -----------------------------------------------------

    function listCampaigns(count: number, market: string): Row[] {
      const rows: Row[] = [];
      const shared = new Date('2026-11-20T00:00:00.000Z');
      for (let n = 1; n <= count; n += 1) {
        const starts =
          n === count || n === count - 1
            ? shared
            : new Date(shared.getTime() - (count - n) * 60_000);
        rows.push(
          campaignRow(
            hex('65c0', n),
            market,
            `Row ${String(n).padStart(3, '0')}`,
            starts,
            new Date(starts.getTime() + 3 * 60 * 60 * 1000),
            [],
          ),
        );
      }
      return rows;
    }

    async function assertList(
      name: string,
      present: string[],
      absent: string[],
    ): Promise<void> {
      const saved = await savedBody(name);
      const campaigns = (
        (saved.response as { body: { campaigns: { title: string }[] } }).body
          .campaigns ?? []
      ).map((row) => row.title);
      expect(campaigns).toHaveLength(LIST_LIMIT);
      for (const title of present) expect(campaigns).toContain(title);
      for (const title of absent) expect(campaigns).not.toContain(title);
    }

    it('36-admin-list-stops-at-the-limit', async () => {
      pinObjectIds(36);
      await seed({ campaigns: listCampaigns(LIST_LIMIT + 1, 'TH') });
      await replay('36-admin-list-stops-at-the-limit', list());
      await assertList(
        '36-admin-list-stops-at-the-limit',
        ['Row 201', 'Row 200'],
        ['Row 001'],
      );
    });

    it('37-admin-list-one-market-stops-at-the-limit', async () => {
      pinObjectIds(37);
      const rows = listCampaigns(LIST_LIMIT + 1, 'TH');
      rows.push(
        campaignRow(
          hex('65a0', 9),
          'VN',
          'Other Market',
          new Date('2026-11-21T00:00:00.000Z'),
          new Date('2026-11-21T03:00:00.000Z'),
          [],
        ),
      );
      await seed({ campaigns: rows });
      await replay(
        '37-admin-list-one-market-stops-at-the-limit',
        list('?market=TH'),
      );
      await assertList(
        '37-admin-list-one-market-stops-at-the-limit',
        ['Row 201'],
        ['Row 001', 'Other Market'],
      );
    });

    it('38-admin-list-invalid-market', async () => {
      pinObjectIds(38);
      await seed({ campaigns: [] });
      await replay('38-admin-list-invalid-market', list('?market=Thailand'));
    });

    it('39-admin-list-country-scope-stops-at-the-limit', () =>
      withScope({ kind: 'country', countryCodes: ['TH', 'VN'] }, async () => {
        pinObjectIds(39);
        const rows = listCampaigns(LIST_LIMIT, 'TH');
        rows.push(
          campaignRow(
            hex('65c0', LIST_LIMIT + 1),
            'VN',
            `Row ${String(LIST_LIMIT + 1).padStart(3, '0')}`,
            new Date('2026-11-20T00:00:00.000Z'),
            new Date('2026-11-20T03:00:00.000Z'),
            [],
          ),
        );
        rows.push(
          campaignRow(
            hex('65a0', 8),
            'PH',
            'Outside',
            new Date('2026-11-21T00:00:00.000Z'),
            new Date('2026-11-21T03:00:00.000Z'),
            [],
          ),
        );
        await seed({ campaigns: rows });
        await replay('39-admin-list-country-scope-stops-at-the-limit', list());
      }));

    it('40-admin-list-country-scope-other-market', () =>
      withScope({ kind: 'country', countryCodes: ['TH'] }, async () => {
        pinObjectIds(40);
        await seed({
          campaigns: [
            campaignRow(CAMPAIGN, 'VN', 'Vietnam', LIVE_START, LIVE_END, []),
          ],
        });
        await replay(
          '40-admin-list-country-scope-other-market',
          list('?market=VN'),
        );
      }));

    it('41-admin-list-empty-country-scope', () =>
      withScope({ kind: 'country', countryCodes: [] }, async () => {
        pinObjectIds(41);
        await seed({
          campaigns: [
            campaignRow(CAMPAIGN, 'TH', 'Thailand', LIVE_START, LIVE_END, []),
          ],
        });
        await replay('41-admin-list-empty-country-scope', list());
      }));

    it('42-admin-list-region-scope-one-row-per-country', () =>
      withScope({ kind: 'region', regionIds: ['sea'] }, async () => {
        pinObjectIds(42);
        await seed({
          campaigns: [
            campaignRow(
              hex('65a0', 1),
              'TH',
              'Thailand',
              LIVE_START,
              LIVE_END,
              [],
            ),
            campaignRow(
              hex('65a0', 2),
              'VN',
              'Vietnam',
              LIVE_START,
              LIVE_END,
              [],
            ),
            campaignRow(
              hex('65a0', 3),
              'PH',
              'Philippines',
              LIVE_START,
              LIVE_END,
              [],
            ),
            campaignRow(hex('65a0', 4), 'LA', 'Laos', LIVE_START, LIVE_END, []),
            campaignRow(
              hex('65a0', 5),
              'BN',
              'Outside',
              new Date('2026-11-21T00:00:00.000Z'),
              new Date('2026-11-21T03:00:00.000Z'),
              [],
            ),
          ],
        });
        await replay('42-admin-list-region-scope-one-row-per-country', list());
      }));

    it('43-admin-list-while-the-flag-is-off', () =>
      withEnv({ FLASH_SALE_ENABLED: null }, async () => {
        pinObjectIds(43);
        await seed({
          campaigns: [
            campaignRow(
              CAMPAIGN,
              'TH',
              'Still Listed',
              LIVE_START,
              LIVE_END,
              [],
            ),
          ],
        });
        await replay('43-admin-list-while-the-flag-is-off', list());
      }));

    it('44-admin-list-store-failure', async () => {
      pinObjectIds(44);
      await seed({
        campaigns: [
          campaignRow(CAMPAIGN, 'TH', 'Listed', LIVE_START, LIVE_END, []),
        ],
      });
      await withFailingTable('flash_sale_campaigns', () =>
        replay('44-admin-list-store-failure', list()),
      );
    });

    it('45-admin-create-invalid-body', async () => {
      pinObjectIds(45);
      await seed(catalog());
      await replay(
        '45-admin-create-invalid-body',
        create({ market: 'SG', title: 'bad\ntitle' }),
      );
    });

    it('46-admin-create-unregistered-market', async () => {
      pinObjectIds(46);
      await seed(catalog());
      await replay(
        '46-admin-create-unregistered-market',
        create(campaignBody({ market: 'ZZ' })),
      );
    });

    it('47-admin-create-missing-coupon', async () => {
      pinObjectIds(47);
      await seed(catalog());
      await replay(
        '47-admin-create-missing-coupon',
        create(
          campaignBody({
            items: [{ kind: 'coupon', refId: hex('64ee', 1) }],
          }),
        ),
      );
    });

    it('48-admin-create-archived-coupon', async () => {
      pinObjectIds(48);
      const base = catalog();
      await seed({
        ...base,
        coupons: [
          couponRow(COUPON, OFFER, {
            archived_at: new Date('2026-11-01T00:00:00.000Z'),
          }),
        ],
      });
      await replay(
        '48-admin-create-archived-coupon',
        create(campaignBody({ items: [{ kind: 'coupon', refId: COUPON }] })),
      );
    });

    it('49-admin-create-orphan-coupon', async () => {
      pinObjectIds(49);
      const base = catalog();
      await seed({
        ...base,
        coupons: [couponRow(COUPON, null)],
      });
      await replay(
        '49-admin-create-orphan-coupon',
        create(campaignBody({ items: [{ kind: 'coupon', refId: COUPON }] })),
      );
    });

    it('50-admin-create-coupon-brand-not-in-market', async () => {
      pinObjectIds(50);
      await seed({
        brands: [brandRow(BRAND, 'Shopee')],
        offers: [
          offerRow(OFFER, 'Vietnam', {
            is_global: false,
            countries_iso: ['VN'],
          }),
        ],
        coupons: [couponRow(COUPON, OFFER)],
      });
      await replay(
        '50-admin-create-coupon-brand-not-in-market',
        create(
          campaignBody({
            market: 'TH',
            items: [{ kind: 'coupon', refId: COUPON }],
          }),
        ),
      );
    });

    it('51-admin-create-coupon-brand-no-shop', async () => {
      pinObjectIds(51);
      await seed({
        brands: [brandRow(BRAND, 'Shopee')],
        offers: [offerRow(OFFER, 'Manual', { source: 'manual' })],
        coupons: [couponRow(COUPON, OFFER)],
      });
      await replay(
        '51-admin-create-coupon-brand-no-shop',
        create(
          campaignBody({
            market: 'TH',
            items: [{ kind: 'coupon', refId: COUPON }],
          }),
        ),
      );
    });

    it('52-admin-create-manual-brand', async () => {
      pinObjectIds(52);
      await seed({
        ...catalog(),
        offers: [offerRow(OFFER, 'Manual', { source: 'manual' })],
      });
      await replay(
        '52-admin-create-manual-brand',
        create(
          campaignBody({
            market: 'TH',
            items: [{ kind: 'offer', refId: OFFER }],
          }),
        ),
      );
    });

    it('53-admin-create-brand-not-in-market', async () => {
      pinObjectIds(53);
      await seed({
        ...catalog(),
        offers: [
          offerRow(OFFER, 'Vietnam', {
            is_global: false,
            countries_iso: ['VN'],
          }),
        ],
      });
      await replay(
        '53-admin-create-brand-not-in-market',
        create(
          campaignBody({
            market: 'TH',
            items: [{ kind: 'offer', refId: OFFER }],
          }),
        ),
      );
    });

    it('54-admin-create-window-too-short', async () => {
      pinObjectIds(54);
      await seed(catalog());
      await replay(
        '54-admin-create-window-too-short',
        create(
          campaignBody({
            startsAt: '2026-11-15T13:00:00+07:00',
            endsAt: '2026-11-15T13:10:00+07:00',
          }),
        ),
      );
    });

    it('55-admin-create-enabled-already-ended', async () => {
      pinObjectIds(55);
      await seed(catalog());
      await replay(
        '55-admin-create-enabled-already-ended',
        create(
          campaignBody({
            startsAt: '2026-11-14T13:00:00+07:00',
            endsAt: '2026-11-14T16:00:00+07:00',
          }),
        ),
      );
    });

    it('56-admin-create-invalid-appearance', async () => {
      pinObjectIds(56);
      await seed(catalog());
      await replay(
        '56-admin-create-invalid-appearance',
        create(campaignBody({ appearance: { preset: 'nope' } })),
      );
    });

    it('57-admin-create-country-scope-forbidden', () =>
      withScope({ kind: 'country', countryCodes: ['TH'] }, async () => {
        pinObjectIds(57);
        await seed(catalog());
        await replay(
          '57-admin-create-country-scope-forbidden',
          create(campaignBody({ market: 'TH', title: 'Country team' })),
        );
      }));

    it('58-admin-create-region-outside-market', () =>
      withScope({ kind: 'region', regionIds: ['sea'] }, async () => {
        pinObjectIds(58);
        await seed(catalog());
        await replay(
          '58-admin-create-region-outside-market',
          create(
            campaignBody({ market: 'BN', title: 'Brunei', enabled: false }),
          ),
        );
      }));

    it('59-admin-create-disabled-does-not-touch-the-lock', async () => {
      pinObjectIds(59);
      await seed({ ...catalog(), locks: [lockRow('ZZ', 7)] });
      await replay(
        '59-admin-create-disabled-does-not-touch-the-lock',
        create(
          campaignBody({
            market: 'LA',
            title: 'Disabled Laos',
            enabled: false,
          }),
        ),
      );
      expect(await findLock('ZZ')).toMatchObject({ rev: 7 });
      expect(await findLock('LA')).toBeNull();
      expect(await findCampaignByTitle('Disabled Laos')).toBeTruthy();
    });

    it('60-admin-create-enabled-commits', async () => {
      pinObjectIds(60);
      await seed({ ...catalog(), locks: [lockRow('ZZ', 7)] });
      await replay(
        '60-admin-create-enabled-commits',
        create(campaignBody({ market: 'SG', title: 'Payday Singapore' })),
      );
      expect(await findCampaignByTitle('Payday Singapore')).toBeTruthy();
      expect(await findLock('SG')).toMatchObject({ rev: 1 });
      expect(await findLock('ZZ')).toMatchObject({ rev: 7 });
      expect(await countActivity('flash_sale.created')).toBe(1);
    });

    it('61-admin-create-overlap-aborts', async () => {
      pinObjectIds(61);
      await seed({
        ...catalog(),
        locks: [lockRow('SG', 1), lockRow('ZZ', 7)],
        campaigns: [
          campaignRow(
            CAMPAIGN,
            'SG',
            'Already There',
            new Date('2026-11-15T06:00:00.000Z'),
            new Date('2026-11-15T09:00:00.000Z'),
            GOOD_ITEMS,
          ),
        ],
      });
      await replay(
        '61-admin-create-overlap-aborts',
        create(campaignBody({ market: 'SG', title: 'Overlap Singapore' })),
      );
      expect(await findCampaignByTitle('Overlap Singapore')).toBeNull();
      expect(await findCampaignByTitle('Already There')).toBeTruthy();
      expect(await findLock('SG')).toMatchObject({ rev: 1 });
      expect(await countActivity()).toBe(0);
    });

    it('62-admin-update-invalid-id', async () => {
      pinObjectIds(62);
      await seed(catalog());
      await replay(
        '62-admin-update-invalid-id',
        update('not-an-id', campaignBody()),
      );
    });

    it('63-admin-update-missing', async () => {
      pinObjectIds(63);
      await seed({ ...catalog(), locks: [lockRow('ZZ', 7)] });
      await replay(
        '63-admin-update-missing',
        update(hex('64ee', 1), campaignBody({ title: 'Missing' })),
      );
      expect(await findLock('ZZ')).toMatchObject({ rev: 7 });
      expect(await countActivity()).toBe(0);
    });

    it('64-admin-update-found', async () => {
      pinObjectIds(64);
      await seed({
        ...catalog(),
        locks: [lockRow('SG', 1), lockRow('ZZ', 7)],
        campaigns: [
          campaignRow(
            CAMPAIGN,
            'SG',
            'Payday Singapore',
            new Date('2026-11-15T06:00:00.000Z'),
            new Date('2026-11-15T09:00:00.000Z'),
            GOOD_ITEMS,
          ),
        ],
      });
      await replay(
        '64-admin-update-found',
        update(
          CAMPAIGN,
          campaignBody({ market: 'SG', title: 'Payday Singapore renamed' }),
        ),
      );
      expect(await findCampaignById(CAMPAIGN)).toMatchObject({
        title: 'Payday Singapore renamed',
      });
      expect(await countActivity('flash_sale.updated')).toBe(1);
    });

    it('65-admin-update-overlap-aborts', async () => {
      pinObjectIds(65);
      await seed({
        ...catalog(),
        locks: [lockRow('SG', 2), lockRow('ZZ', 7)],
        campaigns: [
          campaignRow(
            CAMPAIGN,
            'SG',
            'Keep',
            new Date('2026-11-15T06:00:00.000Z'),
            new Date('2026-11-15T09:00:00.000Z'),
            GOOD_ITEMS,
          ),
          campaignRow(
            CAMPAIGN_B,
            'SG',
            'Other',
            new Date('2026-11-15T12:00:00.000Z'),
            new Date('2026-11-15T15:00:00.000Z'),
            GOOD_ITEMS,
          ),
        ],
      });
      await replay(
        '65-admin-update-overlap-aborts',
        update(
          CAMPAIGN_B,
          campaignBody({ market: 'SG', title: 'Moved Onto Keep' }),
        ),
      );
      expect(await findCampaignById(CAMPAIGN_B)).toMatchObject({
        title: 'Other',
      });
      expect(await countActivity()).toBe(0);
    });

    it('66-admin-update-disabled-does-not-bump-the-lock', async () => {
      pinObjectIds(66);
      await seed({
        ...catalog(),
        locks: [lockRow('SG', 4), lockRow('ZZ', 7)],
        campaigns: [
          campaignRow(
            CAMPAIGN,
            'SG',
            'Will Disable',
            new Date('2026-11-15T06:00:00.000Z'),
            new Date('2026-11-15T09:00:00.000Z'),
            GOOD_ITEMS,
          ),
        ],
      });
      await replay(
        '66-admin-update-disabled-does-not-bump-the-lock',
        update(
          CAMPAIGN,
          campaignBody({ market: 'SG', title: 'Now Disabled', enabled: false }),
        ),
      );
      expect(await findLock('SG')).toMatchObject({ rev: 4 });
      expect(await findCampaignById(CAMPAIGN)).toMatchObject({
        title: 'Now Disabled',
        enabled: false,
      });
    });

    it('67-admin-delete-missing', async () => {
      pinObjectIds(67);
      await seed(catalog());
      await replay('67-admin-delete-missing', remove(hex('64ee', 1)));
      expect(await countActivity()).toBe(0);
    });

    it('68-admin-delete-found', async () => {
      pinObjectIds(68);
      await seed({
        ...catalog(),
        campaigns: [
          campaignRow(
            CAMPAIGN,
            'TH',
            'Going',
            LIVE_START,
            LIVE_END,
            GOOD_ITEMS,
          ),
        ],
      });
      await replay('68-admin-delete-found', remove(CAMPAIGN));
      expect(await findCampaignById(CAMPAIGN)).toBeNull();
      expect(await countActivity('flash_sale.deleted')).toBe(1);
    });

    it('69-admin-create-store-failure', async () => {
      pinObjectIds(69);
      await seed({ ...catalog(), locks: [lockRow('KH', 7)] });
      await withRefusedInserts('admin_activity_events', () =>
        replay(
          '69-admin-create-store-failure',
          create(campaignBody({ market: 'KH', title: 'Store down' })),
        ),
      );
      expect(await findCampaignByTitle('Store down')).toBeNull();
      expect(await countActivity()).toBe(0);
      expect(await findLock('KH')).toMatchObject({ rev: 7 });
    });

    it('70-admin-update-store-failure', async () => {
      pinObjectIds(70);
      await seed({
        ...catalog(),
        locks: [lockRow('TH', 7)],
        campaigns: [
          campaignRow(
            CAMPAIGN,
            'TH',
            'Stays',
            LIVE_START,
            LIVE_END,
            GOOD_ITEMS,
          ),
        ],
      });
      await withRefusedInserts('admin_activity_events', () =>
        replay(
          '70-admin-update-store-failure',
          update(CAMPAIGN, campaignBody({ market: 'TH', title: 'Down' })),
        ),
      );
      expect(await findCampaignByTitle('Stays')).toBeTruthy();
      expect(await countActivity()).toBe(0);
      expect(await findLock('TH')).toMatchObject({ rev: 7 });
    });

    it('71-admin-delete-store-failure', async () => {
      pinObjectIds(71);
      await seed({
        ...catalog(),
        campaigns: [
          campaignRow(
            CAMPAIGN,
            'TH',
            'Stays',
            LIVE_START,
            LIVE_END,
            GOOD_ITEMS,
          ),
        ],
      });
      await withRefusedInserts('admin_activity_events', () =>
        replay('71-admin-delete-store-failure', remove(CAMPAIGN)),
      );
      expect(await findCampaignByTitle('Stays')).toBeTruthy();
      expect(await countActivity()).toBe(0);
    });

    it('72-admin-create-region-scope-commits', () =>
      withScope({ kind: 'region', regionIds: ['sea'] }, async () => {
        pinObjectIds(72);
        await seed({ ...catalog(), locks: [lockRow('ZZ', 7)] });
        await replay(
          '72-admin-create-region-scope-commits',
          create(
            campaignBody({
              market: 'VN',
              title: 'Region Vietnam',
              enabled: false,
            }),
          ),
        );
        expect(await findCampaignByTitle('Region Vietnam')).toBeTruthy();
        expect(await findLock('VN')).toBeNull();
      }));

    it('74-two-saves-at-once-one-wins', async () => {
      pinObjectIds(74);
      await seed({ ...catalog(), locks: [lockRow('ZZ', 7)] });
      const srv = server();
      const [a, b] = await Promise.all([
        request(srv as never)
          .post('/admin/flash-sales')
          .send(campaignBody({ market: 'MM', title: 'Race Left' }) as object),
        request(srv as never)
          .post('/admin/flash-sales')
          .send(
            campaignBody({
              market: 'MM',
              title: 'Race Right',
              startsAt: '2026-11-15T14:00:00+07:00',
              endsAt: '2026-11-15T17:00:00+07:00',
            }) as object,
          ),
      ]);
      const statuses = [a.status, b.status].sort((x, y) => x - y);
      expect(statuses).toEqual([201, 409]);
      const { rows: stored } = await pool.query<{ title: string }>(
        `SELECT title FROM flash_sale_campaigns WHERE market = 'MM'`,
      );
      expect(stored).toHaveLength(1);
      expect(['Race Left', 'Race Right']).toContain(stored[0]!.title);
      expect(await findLock('MM')).toMatchObject({ rev: 1 });
      expect(await findLock('ZZ')).toMatchObject({ rev: 7 });
      expect(await countActivity('flash_sale.created')).toBe(1);
    });

    it('75-admin-create-lock-bump-fails', async () => {
      pinObjectIds(75);
      await seed({ ...catalog(), locks: [lockRow('KH', 7)] });
      await withLockRevCeiling(7, () =>
        replay(
          '75-admin-create-lock-bump-fails',
          create(campaignBody({ market: 'KH', title: 'Bump refused' })),
        ),
      );
      expect(await findCampaignByTitle('Bump refused')).toBeNull();
      expect(await countActivity()).toBe(0);
      expect(await findLock('KH')).toMatchObject({ rev: 7 });
    });

    it('76-admin-create-campaign-write-fails', async () => {
      pinObjectIds(76);
      await seed({ ...catalog(), locks: [lockRow('KH', 7)] });
      await withRefusedCampaignTitle('Create Refused', () =>
        replay(
          '76-admin-create-campaign-write-fails',
          create(campaignBody({ market: 'KH', title: 'Create Refused' })),
        ),
      );
      expect(await findCampaignByTitle('Create Refused')).toBeNull();
      expect(await countActivity()).toBe(0);
      expect(await findLock('KH')).toMatchObject({ rev: 7 });
    });

    it('77-admin-update-campaign-write-fails', async () => {
      pinObjectIds(77);
      await seed({
        ...catalog(),
        locks: [lockRow('TH', 7)],
        campaigns: [
          campaignRow(
            CAMPAIGN,
            'TH',
            'Stays',
            LIVE_START,
            LIVE_END,
            GOOD_ITEMS,
          ),
        ],
      });
      await withRefusedCampaignTitle('Update Refused', () =>
        replay(
          '77-admin-update-campaign-write-fails',
          update(
            CAMPAIGN,
            campaignBody({ market: 'TH', title: 'Update Refused' }),
          ),
        ),
      );
      expect(await findCampaignById(CAMPAIGN)).toMatchObject({
        title: 'Stays',
      });
      expect(await countActivity()).toBe(0);
      expect(await findLock('TH')).toMatchObject({ rev: 7 });
    });

    it('78-admin-delete-campaign-write-fails', async () => {
      pinObjectIds(78);
      await seed({
        ...catalog(),
        campaigns: [
          campaignRow(
            CAMPAIGN,
            'TH',
            'Stays',
            LIVE_START,
            LIVE_END,
            GOOD_ITEMS,
          ),
        ],
      });
      const spy = jest
        .spyOn(PostgresFlashSaleAdapter.prototype, 'deleteCampaign')
        .mockRejectedValueOnce(new Error('pg down'));
      try {
        await replay('78-admin-delete-campaign-write-fails', remove(CAMPAIGN));
      } finally {
        spy.mockRestore();
      }
      expect(await findCampaignById(CAMPAIGN)).toMatchObject({
        title: 'Stays',
      });
      expect(await countActivity()).toBe(0);
    });

    it('79-admin-delete-find-fails', async () => {
      pinObjectIds(79);
      await seed({
        ...catalog(),
        campaigns: [
          campaignRow(
            CAMPAIGN,
            'TH',
            'Stays',
            LIVE_START,
            LIVE_END,
            GOOD_ITEMS,
          ),
        ],
      });
      await withFailingTable('flash_sale_campaigns', () =>
        replay('79-admin-delete-find-fails', remove(CAMPAIGN)),
      );
      expect(await findCampaignById(CAMPAIGN)).toMatchObject({
        title: 'Stays',
      });
      expect(await countActivity()).toBe(0);
    });

    it('80-admin-create-overlap-read-fails', async () => {
      pinObjectIds(80);
      await seed({ ...catalog(), locks: [lockRow('KH', 7)] });
      await withFailingTable('flash_sale_campaigns', () =>
        replay(
          '80-admin-create-overlap-read-fails',
          create(campaignBody({ market: 'KH', title: 'Overlap read down' })),
        ),
      );
      expect(await findCampaignByTitle('Overlap read down')).toBeNull();
      expect(await countActivity()).toBe(0);
      expect(await findLock('KH')).toMatchObject({ rev: 7 });
    });

    it('81-admin-create-lock-provision-fails', async () => {
      pinObjectIds(81);
      await seed({ ...catalog(), locks: [lockRow('KH', 7)] });
      await withFailingTable('flash_sale_market_locks', () =>
        replay(
          '81-admin-create-lock-provision-fails',
          create(campaignBody({ market: 'KH', title: 'Provision down' })),
        ),
      );
      expect(await findCampaignByTitle('Provision down')).toBeNull();
      expect(await countActivity()).toBe(0);
      expect(await findLock('KH')).toMatchObject({ rev: 7 });
    });

    it('82-admin-create-coupon-store-failure', async () => {
      pinObjectIds(82);
      await seed(catalog());
      await withFailingTable('coupons', () =>
        replay(
          '82-admin-create-coupon-store-failure',
          create(campaignBody({ market: 'KH', title: 'Coupon down' })),
        ),
      );
    });

    it('83-admin-create-offer-store-failure', async () => {
      pinObjectIds(83);
      await seed(catalog());
      await withFailingTable('offers', () =>
        replay(
          '83-admin-create-offer-store-failure',
          create(
            campaignBody({
              market: 'KH',
              title: 'Offer down',
              items: [{ kind: 'offer', refId: OFFER }],
            }),
          ),
        ),
      );
    });

    it('84-public-coupon-store-failure', async () => {
      pinObjectIds(84);
      await seedLive('BG', GOOD_ITEMS);
      await withFailingTable('coupons', () =>
        replay('84-public-coupon-store-failure', current('?country=BG')),
      );
    });

    it('85-public-offer-store-failure', async () => {
      pinObjectIds(85);
      await seedLive('FI', [{ kind: 'offer', ref: OFFER }]);
      await withFailingTable('offers', () =>
        replay('85-public-offer-store-failure', current('?country=FI')),
      );
    });

    it('86-public-brand-store-failure', async () => {
      pinObjectIds(86);
      await seedLive('NO', [{ kind: 'offer', ref: OFFER }]);
      await withFailingTable('brands', () =>
        replay('86-public-brand-store-failure', current('?country=NO')),
      );
    });

    it('87-admin-create-enabled-ignores-overlap-decoys', async () => {
      pinObjectIds(87);
      await seed({
        ...catalog(),
        locks: [lockRow('SG', 1)],
        campaigns: [
          campaignRow(
            hex('65a0', 10),
            'TH',
            'Other Market Overlap',
            new Date('2026-11-15T06:00:00.000Z'),
            new Date('2026-11-15T09:00:00.000Z'),
            GOOD_ITEMS,
          ),
          campaignRow(
            hex('65a0', 11),
            'SG',
            'Disabled Overlap',
            new Date('2026-11-15T06:00:00.000Z'),
            new Date('2026-11-15T09:00:00.000Z'),
            GOOD_ITEMS,
            { enabled: false },
          ),
          campaignRow(
            hex('65a0', 12),
            'SG',
            'Ends At Start',
            new Date('2026-11-15T03:00:00.000Z'),
            new Date('2026-11-15T06:00:00.000Z'),
            GOOD_ITEMS,
          ),
          campaignRow(
            hex('65a0', 13),
            'SG',
            'Starts At End',
            new Date('2026-11-15T09:00:00.000Z'),
            new Date('2026-11-15T12:00:00.000Z'),
            GOOD_ITEMS,
          ),
        ],
      });
      await replay(
        '87-admin-create-enabled-ignores-overlap-decoys',
        create(campaignBody({ market: 'SG', title: 'Fits Half Open' })),
      );
      expect(await findCampaignByTitle('Fits Half Open')).toBeTruthy();
      expect(await findLock('SG')).toMatchObject({ rev: 2 });
    });

    it('88-admin-update-moves-market-and-invalidates', async () => {
      pinObjectIds(88);
      await seed({
        ...catalog(),
        locks: [lockRow('CZ', 1), lockRow('RO', 3)],
        campaigns: [
          campaignRow(
            CAMPAIGN,
            'CZ',
            'Before Move',
            new Date('2026-11-15T06:00:00.000Z'),
            new Date('2026-11-15T09:00:00.000Z'),
            GOOD_ITEMS,
          ),
        ],
      });
      await replay(
        '88-admin-update-moves-market-and-invalidates',
        update(
          CAMPAIGN,
          campaignBody({ market: 'RO', title: 'Moved To Romania' }),
        ),
      );
      expect(await findCampaignById(CAMPAIGN)).toMatchObject({
        market: 'RO',
        title: 'Moved To Romania',
      });
      expect(await findLock('CZ')).toMatchObject({ rev: 1 });
      expect(await findLock('RO')).toMatchObject({ rev: 4 });
    });

    it('89-admin-delete-region-outside-market-forbidden', () =>
      withScope({ kind: 'region', regionIds: ['sea'] }, async () => {
        pinObjectIds(89);
        await seed({
          ...catalog(),
          campaigns: [
            campaignRow(
              CAMPAIGN,
              'BN',
              'Brunei Stays',
              LIVE_START,
              LIVE_END,
              GOOD_ITEMS,
            ),
          ],
        });
        await replay(
          '89-admin-delete-region-outside-market-forbidden',
          remove(CAMPAIGN),
        );
        expect(await findCampaignById(CAMPAIGN)).toMatchObject({
          title: 'Brunei Stays',
        });
      }));

    it('90-public-cash-coupon-rate-cover-and-position-order', async () => {
      pinObjectIds(90);
      await seed({
        brands: [
          brandRow(BRAND, 'Shopee', {
            banner: 'https://media.gogocash.co/brands/shopee-cover.webp',
          }),
        ],
        offers: [offerRow(OFFER, 'Shopee', { commission_store: 5 })],
        coupons: [
          couponRow(COUPON, OFFER, {
            discount: 50,
            discount_type: 'cash',
            discount_currency: 'THB',
          }),
        ],
        campaigns: [
          {
            ...liveCampaign('HR', 'Cash And Rate', []),
            items: [
              { kind: 'offer', ref_id: oid(OFFER), position: 1 },
              { kind: 'coupon', ref_id: oid(COUPON), position: 0 },
            ],
          },
        ],
      });
      await replay(
        '90-public-cash-coupon-rate-cover-and-position-order',
        current('?country=HR'),
      );
    });

    it('91-public-window-bounds-and-sort-tie', async () => {
      pinObjectIds(91);
      const base = catalog();
      const tie = campaignRow(
        CAMPAIGN_B,
        'LT',
        'Same Start Later Id',
        LIVE_START,
        LIVE_END,
        GOOD_ITEMS,
      );
      const endsNow = campaignRow(
        hex('65a0', 8),
        'LT',
        'Ends Exactly Now',
        EARLIER_START,
        NOW,
        GOOD_ITEMS,
      );
      const noStart = campaignRow(
        hex('65a0', 9),
        'LT',
        'No Start',
        LIVE_START,
        LIVE_END,
        GOOD_ITEMS,
      );
      delete noStart.starts_at;
      const earliest = campaignRow(
        CAMPAIGN,
        'LT',
        'Earliest',
        LIVE_START,
        LIVE_END,
        GOOD_ITEMS,
      );
      await seed({
        ...base,
        campaigns: [tie, endsNow, noStart, earliest],
      });
      await replay(
        '91-public-window-bounds-and-sort-tie',
        current('?country=LT'),
      );
    });

    it('92-public-starts-exactly-at-the-lead', async () => {
      pinObjectIds(92);
      const base = catalog();
      await seed({
        ...base,
        campaigns: [
          campaignRow(
            CAMPAIGN,
            'LV',
            'At The Lead',
            new Date('2026-11-15T17:00:00.000Z'),
            new Date('2026-11-15T20:00:00.000Z'),
            GOOD_ITEMS,
          ),
        ],
      });
      await replay(
        '92-public-starts-exactly-at-the-lead',
        current('?country=LV'),
      );
    });

    it('93-admin-update-unbound-when-market-missing', async () => {
      pinObjectIds(93);
      const stored = campaignRow(
        CAMPAIGN,
        'TH',
        'Stored Without Market',
        LIVE_START,
        LIVE_END,
        GOOD_ITEMS,
      );
      delete stored.market;
      await seed({ ...catalog(), campaigns: [stored] });
      await replay(
        '93-admin-update-unbound-when-market-missing',
        update(
          CAMPAIGN,
          campaignBody({ market: 'TH', title: 'Over No Market' }),
        ),
      );
      expect(await findCampaignById(CAMPAIGN)).toMatchObject({
        title: 'Stored Without Market',
      });
      expect(await countActivity('flash_sale.updated')).toBe(0);
    });

    it('94-admin-delete-unbound-when-market-missing', async () => {
      pinObjectIds(94);
      const stored = campaignRow(
        CAMPAIGN,
        'TH',
        'Stored Without Market',
        LIVE_START,
        LIVE_END,
        GOOD_ITEMS,
      );
      delete stored.market;
      await seed({ ...catalog(), campaigns: [stored] });
      await replay(
        '94-admin-delete-unbound-when-market-missing',
        remove(CAMPAIGN),
      );
      expect(await findCampaignById(CAMPAIGN)).toMatchObject({
        title: 'Stored Without Market',
      });
      expect(await countActivity('flash_sale.deleted')).toBe(0);
    });
  },
);
