import * as crypto from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import * as path from 'node:path';

import { HttpException, Logger } from '@nestjs/common';

function toEjson(value: unknown): unknown {
  if (value instanceof Date) return { $date: value.toISOString() };
  if (Array.isArray(value)) return value.map(toEjson);
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      if (v !== undefined) out[k] = toEjson(v);
    }
    return out;
  }
  return value;
}

import { applyAllMigrations } from 'src/data-access/postgres/money-core.testing';
import { type PgConnection } from 'src/data-access/postgres/pg-sql';
import {
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';
import { type EffectSource } from 'src/test-support/recorded-response';

import { SponsorAttributionService } from './sponsor-attribution.service';
import { PostgresSponsorAttributionAdapter } from './sponsor-attribution.postgres.adapter';
import {
  SPONSOR_MVP_S_ENABLED_ENV,
  SPONSOR_PARTNER_EVENTS_API_ENV,
} from './sponsor-flags';
import { SponsorGoController } from './sponsor-go.controller';
import { PostgresSponsorGoAdapter } from './sponsor-go.postgres.adapter';
import { SponsorGoService } from './sponsor-go.service';
import { SponsorPartnerEventsController } from './sponsor-partner-events.controller';
import { PostgresSponsorPartnerEventsAdapter } from './sponsor-partner-events.postgres.adapter';
import { SponsorPartnerEventsService } from './sponsor-partner-events.service';

const DIR = path.resolve(__dirname, '../test-support/recorded/sponsor-a');

const LINK_SAAS = '6397b1000000000000000001';
const LINK_SHOP = '6397b1000000000000000002';
const LINK_PAUSED = '6397b1000000000000000012';
const MISSION = '6397b1000000000000000003';
const MISSION_PAUSED = '6397b1000000000000000004';
const CAMPAIGN = '6397b1000000000000000005';
const ACCOUNT = '6397b1000000000000000099';

const USER = 'user-6397-a';
const OTHER = 'user-6397-b';

const BEARER_LIVE = 'sp-live-token';
const HMAC_LIVE = 'sp-live-secret';
const BEARER_SANDBOX = 'sp-sandbox-token';
const HMAC_SANDBOX = 'sp-sandbox-secret';

const T0 = new Date('2026-11-17T00:00:00.000Z');
const CLICK_NEW = new Date('2026-11-17T03:00:00.000Z');
const CLICK_OLD = new Date('2026-11-01T00:00:00.000Z');
const STEP_TIME = new Date('2026-11-17T05:00:00.000Z');

const ENV_KEYS = [
  'SPONSOR_KILL_ALL',
  SPONSOR_MVP_S_ENABLED_ENV,
  SPONSOR_PARTNER_EVENTS_API_ENV,
  'SPONSOR_PARTNER_BEARER_TOKEN',
  'SPONSOR_PARTNER_HMAC_SECRET',
  'SPONSOR_PARTNER_BEARER_TOKEN_SANDBOX',
  'SPONSOR_PARTNER_HMAC_SECRET_SANDBOX',
  'CUSTOMER_FRONTEND_URL',
] as const;

type PgAttributionRow = {
  id: string;
  type: string;
  conversion_id: string | null;
  quest_id: string | null;
  mission_id: string | null;
  sponsor_campaign_id: string | null;
  link_id: string | null;
  click_id: string | null;
  user_id_internal: string | null;
  user_ref: string | null;
  signature_valid: boolean | null;
  billable: boolean;
  billable_reason: string | null;
  idempotency_key: string | null;
  occurred_at: Date;
  received_at: Date;
  sandbox: boolean;
  gmv_satang: string | number | null;
  gmv_satang_kind: string | null;
  meta_json: Record<string, unknown> | null;
  created_at: Date;
  updated_at: Date;
};

type RecordedStep = {
  call: Record<string, unknown>;
  output: unknown;
  effects: {
    events: unknown[];
    logs: unknown[];
  };
};

function readRecorded(name: string): RecordedStep {
  return JSON.parse(
    readFileSync(path.join(DIR, `${name}.json`), 'utf8'),
  ) as RecordedStep;
}

function normalizeAttributionRow(
  row: PgAttributionRow,
): Record<string, unknown> {
  const out: Record<string, unknown> = {
    _id: { $oid: row.id },
    type: row.type,
    billable: row.billable,
    occurred_at: { $date: row.occurred_at.toISOString() },
    received_at: { $date: row.received_at.toISOString() },
    sandbox: row.sandbox,
    createdAt: { $date: row.created_at.toISOString() },
    updatedAt: { $date: row.updated_at.toISOString() },
  };
  if (row.conversion_id !== null) out.conversion_id = row.conversion_id;
  if (row.quest_id !== null) out.quest_id = row.quest_id;
  if (row.mission_id !== null) out.mission_id = { $oid: row.mission_id };
  if (row.sponsor_campaign_id !== null) {
    out.sponsor_campaign_id = { $oid: row.sponsor_campaign_id };
  }
  if (row.link_id !== null) out.link_id = { $oid: row.link_id };
  if (row.click_id !== null) out.click_id = row.click_id;
  if (row.user_id_internal !== null)
    out.user_id_internal = row.user_id_internal;
  if (row.user_ref !== null) out.user_ref = row.user_ref;
  if (row.signature_valid !== null) out.signature_valid = row.signature_valid;
  if (row.billable_reason !== null) out.billable_reason = row.billable_reason;
  if (row.idempotency_key !== null) out.idempotency_key = row.idempotency_key;
  if (row.gmv_satang_kind === 'number' && row.gmv_satang !== null) {
    out.gmv_satang = Number(row.gmv_satang);
  }
  if (row.meta_json !== null) out.meta_json = row.meta_json;
  return out;
}

function logEffect(mask: (text: string) => string): EffectSource {
  let errorSpy: jest.SpyInstance | undefined;
  let debugSpy: jest.SpyInstance | undefined;
  let warnSpy: jest.SpyInstance | undefined;
  const lines = (spy: jest.SpyInstance | undefined, level: string) =>
    (spy?.mock.calls ?? []).map((call) => [
      level,
      ...call.map((part) => mask(String(part))),
    ]);
  return {
    begin() {
      errorSpy?.mockRestore();
      debugSpy?.mockRestore();
      warnSpy?.mockRestore();
      errorSpy = jest
        .spyOn(Logger.prototype, 'error')
        .mockImplementation(() => undefined);
      debugSpy = jest
        .spyOn(Logger.prototype, 'debug')
        .mockImplementation(() => undefined);
      warnSpy = jest
        .spyOn(Logger.prototype, 'warn')
        .mockImplementation(() => undefined);
    },
    end() {
      const found = [
        ...lines(errorSpy, 'error'),
        ...lines(debugSpy, 'debug'),
        ...lines(warnSpy, 'warn'),
      ];
      errorSpy?.mockRestore();
      debugSpy?.mockRestore();
      warnSpy?.mockRestore();
      errorSpy = undefined;
      debugSpy = undefined;
      warnSpy = undefined;
      return found;
    },
  };
}

function normalizeError(err: unknown): Record<string, unknown> {
  if (err instanceof HttpException) {
    return {
      ok: false,
      name: err.constructor.name,
      status: err.getStatus(),
      response: err.getResponse(),
    };
  }
  const message = err instanceof Error ? err.message : String(err);
  if (message.includes('division by zero')) {
    return { ok: false, name: 'StoreDownError', message: 'store down' };
  }
  return {
    ok: false,
    name: err instanceof Error ? err.constructor.name : 'Error',
    message,
  };
}

function maskClickIds(value: unknown): unknown {
  const json = JSON.stringify(value);
  if (!json) return value;
  return JSON.parse(json.replace(/clk_[A-Za-z0-9_-]{8,}/g, 'clk_generated'));
}

function maskEvents(value: unknown): unknown {
  if (!Array.isArray(value)) return value;
  return value.map((entry) => {
    if (!entry || typeof entry !== 'object') return entry;
    const copy = { ...(entry as Record<string, unknown>) };
    if (copy.row && typeof copy.row === 'object') {
      const row = { ...(copy.row as Record<string, unknown>) };
      if (
        typeof row.click_id === 'string' &&
        /^clk_[A-Za-z0-9_-]{8,}$/.test(row.click_id)
      ) {
        row.click_id = 'clk_generated';
      }
      if (
        typeof row.user_ref === 'string' &&
        /^u:[a-f0-9]+$/.test(row.user_ref)
      ) {
        row.user_ref = 'u:masked';
      }
      if (row.meta_json && typeof row.meta_json === 'object') {
        const meta = { ...(row.meta_json as Record<string, unknown>) };
        if (typeof meta.body_sha256 === 'string') {
          meta.body_sha256 = 'sha256';
        }
        row.meta_json = meta;
      }
      if (copy.op === 'inserted') delete row._id;
      copy.row = row;
    }
    return copy;
  });
}

function maskLogs(value: unknown): unknown {
  if (!Array.isArray(value)) return value;
  return value.map((entry) => {
    if (!Array.isArray(entry)) return entry;
    return entry.map((part) => {
      if (typeof part !== 'string') return part;
      if (
        part.includes('sponsor observeConversion failed:') ||
        part.includes('division by zero')
      ) {
        return 'sponsor observeConversion failed: store down';
      }
      return part;
    });
  });
}

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}

(skipReason ? describe.skip : describe)(
  'Sponsor A — Go, Partner Events, Attribution (recorded parity, Postgres)',
  () => {
    const replayed = new Set<string>();
    let pg: TestPostgres;
    let schema: string;
    let brokenSchema: string;
    let pool: ReturnType<TestPostgres['newPool']>;
    let goController: SponsorGoController;
    let goDownController: SponsorGoController;
    let partnerController: SponsorPartnerEventsController;
    let partnerDownController: SponsorPartnerEventsController;
    let attribution: SponsorAttributionService;
    let attributionDown: SponsorAttributionService;

    const savedEnv: Partial<Record<(typeof ENV_KEYS)[number], string>> = {};
    let mintBehavior: 'ok' | 'reject' = 'ok';

    const fakeTracking = {
      mintForUser: async (_offer: { offer_id: number }, userId: string) => {
        if (mintBehavior === 'reject') {
          throw new Error('partner down');
        }
        return {
          deeplink: `https://track.example/c?aff_sub1=${encodeURIComponent(`user_id:${userId}`)}`,
        };
      },
    };

    let beforeEvents = new Map<string, Record<string, unknown>>();
    const readEventsSnapshot = async () => {
      const res = await pool.query<PgAttributionRow>(
        `SELECT * FROM "${schema}".attribution_events ORDER BY id`,
      );
      return new Map(
        res.rows.map((row) => [row.id, normalizeAttributionRow(row)]),
      );
    };
    const eventsEffect = {
      async begin() {
        beforeEvents = await readEventsSnapshot();
      },
      async end() {
        const afterEvents = await readEventsSnapshot();
        const changes: Array<{ op: string; row: Record<string, unknown> }> = [];
        for (const [id, row] of afterEvents) {
          const prev = beforeEvents.get(id);
          if (!prev) {
            changes.push({ op: 'inserted', row });
          } else if (JSON.stringify(prev) !== JSON.stringify(row)) {
            changes.push({ op: 'updated', row });
          }
        }
        for (const [id, row] of beforeEvents) {
          if (!afterEvents.has(id)) {
            changes.push({ op: 'deleted', row });
          }
        }
        return changes;
      },
    };

    const logs = logEffect((text) => text);

    async function reset() {
      mintBehavior = 'ok';
      for (const k of ENV_KEYS) delete process.env[k];
      process.env[SPONSOR_MVP_S_ENABLED_ENV] = '1';
      process.env[SPONSOR_PARTNER_EVENTS_API_ENV] = '1';
      process.env.SPONSOR_PARTNER_BEARER_TOKEN = BEARER_LIVE;
      process.env.SPONSOR_PARTNER_HMAC_SECRET = HMAC_LIVE;
      process.env.SPONSOR_PARTNER_BEARER_TOKEN_SANDBOX = BEARER_SANDBOX;
      process.env.SPONSOR_PARTNER_HMAC_SECRET_SANDBOX = HMAC_SANDBOX;
      process.env.CUSTOMER_FRONTEND_URL = 'https://app.example.test';
      await pool.query(`
        TRUNCATE TABLE
          "${schema}".attribution_events,
          "${schema}".sponsor_links,
          "${schema}".sponsored_missions,
          "${schema}".sponsor_campaigns
        RESTART IDENTITY CASCADE
      `);
    }

    async function seedGraph() {
      await pool.query(
        `INSERT INTO "${schema}".sponsor_campaigns (
          id, account_id, quest_id, month, sku, slot_fee_satang,
          cpa_type, attr_window_days, multiplier_cap, margin_worksheet_url,
          status, slot_exception_unpaid_live, source, offer_id, merchant_id,
          deeplink, version, created_at, updated_at
        ) VALUES
          ($1, $2, 'quest-a', '2026-11', 'spark', 0::numeric,
           'fixed_thb', 7::numeric, 1::numeric, 'https://example.test/margin',
           'live', false, 'involve', 42::numeric, 42::numeric, NULL, 0, $3::timestamptz, $3::timestamptz)`,
        [CAMPAIGN, ACCOUNT, T0.toISOString()],
      );

      await pool.query(
        `INSERT INTO "${schema}".sponsored_missions (
          id, campaign_id, title_th, cta_label_th, creative_url,
          destination_url, multiplier, sponsored_badge_required, placement,
          status, version, created_at, updated_at
        ) VALUES
          ($1, $2, 'Mission A', 'Go', 'https://cdn.example/c.webp',
           'https://saas.example/open', 1::numeric, true, 'quest_board',
           'live', 0, $3::timestamptz, $3::timestamptz),
          ($4, $2, 'Mission Paused', 'Go', 'https://cdn.example/p.webp',
           'https://saas.example/paused', 1::numeric, true, 'quest_board',
           'paused', 0, $3::timestamptz, $3::timestamptz)`,
        [MISSION, CAMPAIGN, T0.toISOString(), MISSION_PAUSED],
      );

      await pool.query(
        `INSERT INTO "${schema}".sponsor_links (
          id, mission_id, code, destination_kind, affiliate_network,
          subid_map_json, is_active, version, created_at, updated_at
        ) VALUES
          ($1, $2, 'go-live', 'saas_redirect', NULL, NULL, true, 0, $3::timestamptz, $3::timestamptz),
          ($4, $2, 'go-shop', 'affiliate_wrap', 'involve', '{"involve":"aff_sub2"}'::jsonb, true, 0, $3::timestamptz, $3::timestamptz),
          ($5, $6, 'go-paused', 'saas_redirect', NULL, NULL, true, 0, $3::timestamptz, $3::timestamptz)`,
        [
          LINK_SAAS,
          MISSION,
          T0.toISOString(),
          LINK_SHOP,
          LINK_PAUSED,
          MISSION_PAUSED,
        ],
      );

      await pool.query(
        `INSERT INTO "${schema}".attribution_events (
          id, type, quest_id, mission_id, sponsor_campaign_id, link_id,
          click_id, user_id_internal, billable, billable_reason,
          occurred_at, received_at, sandbox, created_at, updated_at
        ) VALUES (
          $1, 'click', 'quest-a', $2, $3, $4,
          'clk_new', $5, false, 'click',
          $6::timestamptz, $6::timestamptz, false, $6::timestamptz, $6::timestamptz
        )`,
        [
          '6397b1000000000000000010',
          MISSION,
          CAMPAIGN,
          LINK_SAAS,
          USER,
          CLICK_NEW.toISOString(),
        ],
      );
    }

    async function seedClick(
      id: string,
      userId: string,
      occurredAt: Date,
      clickId: string,
    ) {
      await pool.query(
        `INSERT INTO "${schema}".attribution_events (
          id, type, quest_id, mission_id, sponsor_campaign_id, link_id,
          click_id, user_id_internal, billable, billable_reason,
          occurred_at, received_at, sandbox, created_at, updated_at
        ) VALUES (
          $1, 'click', 'quest-a', $2, $3, $4,
          $5, $6, false, 'click',
          $7::timestamptz, $7::timestamptz, false, $7::timestamptz, $7::timestamptz
        )`,
        [
          id,
          MISSION,
          CAMPAIGN,
          LINK_SAAS,
          clickId,
          userId,
          occurredAt.toISOString(),
        ],
      );
    }

    async function replay(
      name: string,
      fn: () => Promise<unknown>,
      setup?: () => Promise<void>,
      opts?: { normalizeOutput?: (v: unknown) => unknown },
    ) {
      replayed.add(`${name}.json`);
      if (setup) await setup();
      jest.setSystemTime(STEP_TIME);
      const rbSpy = jest
        .spyOn(crypto, 'randomBytes')
        .mockImplementation(((size: number) =>
          Buffer.alloc(size, 'a')) as typeof crypto.randomBytes);
      await eventsEffect.begin();
      logs.begin();
      try {
        const rawOutput = await fn();
        const observedEvents = maskEvents(await eventsEffect.end());
        const observedLogs = maskLogs(logs.end());
        const normalizedOut = opts?.normalizeOutput
          ? opts.normalizeOutput(rawOutput)
          : rawOutput === undefined
            ? { $undefined: true }
            : toEjson(rawOutput);
        const recorded = readRecorded(name);
        expect(normalizedOut).toEqual(
          opts?.normalizeOutput
            ? opts.normalizeOutput(recorded.output)
            : recorded.output,
        );
        expect(observedEvents).toEqual(maskEvents(recorded.effects.events));
        expect(observedLogs).toEqual(maskLogs(recorded.effects.logs));
      } finally {
        rbSpy.mockRestore();
      }
    }

    async function goAnswer(opts: {
      code: string;
      user?: string;
      accept?: 'json' | 'html';
      down?: boolean;
    }): Promise<Record<string, unknown>> {
      const req = {
        headers: {
          accept: opts.accept === 'html' ? 'text/html' : 'application/json',
        },
        user: opts.user ? { sub: opts.user } : undefined,
      } as never;
      let outcome: Record<string, unknown> | undefined;
      const res = {
        redirect(status: number, url: string) {
          outcome = { ok: true, redirect: { status, url } };
        },
        status(status: number) {
          return {
            json(body: unknown) {
              outcome = { ok: true, status, body };
            },
          };
        },
      } as never;
      try {
        const ctrl = opts.down ? goDownController : goController;
        await ctrl.redirect(opts.code, req, res);
        return outcome ?? { ok: true };
      } catch (err) {
        return normalizeError(err);
      }
    }

    async function callPartner(opts: {
      payload?: Record<string, unknown>;
      rawBody?: Buffer | null;
      authorization?: string;
      signature?: string;
      timestamp?: string;
      down?: boolean;
    }): Promise<unknown> {
      const payload = opts.payload ?? {
        event: 'activated',
        click_id: 'clk_new',
        quest_id: 'quest-a',
        mission_id: MISSION,
        sponsor_campaign_id: CAMPAIGN,
        occurred_at: '2026-11-17T05:00:00.000Z',
        idempotency_key: 'idem-6397-activated',
        meta: { key_action: 'pay', plan: 'pro', source: 'web' },
      };
      const rawBody =
        opts.rawBody === null
          ? undefined
          : (opts.rawBody ?? Buffer.from(JSON.stringify(payload), 'utf8'));
      const secret =
        opts.authorization === `Bearer ${BEARER_SANDBOX}`
          ? HMAC_SANDBOX
          : HMAC_LIVE;
      const sig =
        opts.signature ??
        (rawBody
          ? `sha256=${crypto
              .createHmac('sha256', secret)
              .update(rawBody)
              .digest('hex')}`
          : undefined);
      try {
        const ctrl = opts.down ? partnerDownController : partnerController;
        const result = await ctrl.handle(
          { rawBody },
          opts.authorization ?? `Bearer ${BEARER_LIVE}`,
          sig,
          payload,
        );
        return result;
      } catch (err) {
        return normalizeError(err);
      }
    }

    function priced(over?: Record<string, unknown>): Record<string, unknown> {
      return {
        conversion_id: 'conv-1',
        conversion_status: 'approved',
        user_id: USER,
        merchant_id: 42,
        offer_id: 42,
        datetime_conversion: '2026-11-17T05:00:00.000Z',
        sale_amount: 1.0,
        ...over,
      };
    }

    beforeAll(async () => {
      for (const k of ENV_KEYS) savedEnv[k] = process.env[k];
      jest.useFakeTimers({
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
      pg = await startTestPostgres();
      schema = await pg.createSchema('sponsora');
      brokenSchema = await pg.createSchema('sponsorabroken');
      pool = pg.newPool(4);
      await applyAllMigrations(pool, schema);
      await applyAllMigrations(pool, brokenSchema);

      await pool.query(`DROP TABLE "${brokenSchema}".sponsor_links CASCADE`);
      await pool.query(
        `DROP TABLE "${brokenSchema}".attribution_events CASCADE`,
      );
      await pool.query(`
        CREATE VIEW "${brokenSchema}".sponsor_links AS
        SELECT 'x'::text AS id, 'x'::text AS mission_id, 'x'::text AS code,
               'saas_redirect'::text AS destination_kind, NULL::text AS affiliate_network,
               NULL::jsonb AS subid_map_json, true AS is_active, 0::integer AS version,
               now() AS created_at, now() AS updated_at
        WHERE (1 / 0) = 0;
      `);
      await pool.query(`
        CREATE VIEW "${brokenSchema}".attribution_events AS
        SELECT 'x'::text AS id, 'click'::text AS type, NULL::text AS conversion_id,
               NULL::text AS quest_id, NULL::text AS mission_id, NULL::text AS sponsor_campaign_id,
               NULL::text AS link_id, NULL::text AS click_id, NULL::text AS user_id_internal,
               NULL::text AS user_ref, NULL::boolean AS signature_valid,
               false AS billable, NULL::text AS billable_reason, NULL::text AS idempotency_key,
               now() AS occurred_at, now() AS received_at, false AS sandbox,
               NULL::numeric AS gmv_satang, NULL::text AS gmv_satang_text,
               NULL::text AS gmv_satang_kind, NULL::jsonb AS meta_json,
               now() AS created_at, now() AS updated_at
        WHERE (1 / 0) = 0;
      `);

      const conn = pool as unknown as PgConnection;
      goController = new SponsorGoController(
        new SponsorGoService(
          new PostgresSponsorGoAdapter(conn, schema),
          fakeTracking as never,
        ),
      );
      goDownController = new SponsorGoController(
        new SponsorGoService(
          new PostgresSponsorGoAdapter(conn, brokenSchema),
          fakeTracking as never,
        ),
      );
      partnerController = new SponsorPartnerEventsController(
        new SponsorPartnerEventsService(
          new PostgresSponsorPartnerEventsAdapter(conn, schema),
        ),
      );
      partnerDownController = new SponsorPartnerEventsController(
        new SponsorPartnerEventsService(
          new PostgresSponsorPartnerEventsAdapter(conn, brokenSchema),
        ),
      );
      attribution = new SponsorAttributionService(
        new PostgresSponsorAttributionAdapter(conn, schema),
      );
      attributionDown = new SponsorAttributionService(
        new PostgresSponsorAttributionAdapter(conn, brokenSchema),
      );
    });

    afterAll(async () => {
      jest.useRealTimers();
      for (const k of ENV_KEYS) {
        if (savedEnv[k] === undefined) delete process.env[k];
        else process.env[k] = savedEnv[k];
      }
      try {
        const expected = readdirSync(DIR)
          .filter((f) => f.endsWith('.json'))
          .sort();
        const missing = expected.filter((f) => !replayed.has(f));
        expect(missing).toEqual([]);
      } finally {
        await pool?.end().catch(() => undefined);
        await pg?.stop().catch(() => undefined);
      }
    });

    it('replays SponsorGoController calls (10 recordings)', async () => {
      await replay(
        'go-guest-html',
        () => goAnswer({ code: 'go-live', accept: 'html' }),
        async () => {
          await reset();
          await seedGraph();
        },
      );
      await replay(
        'go-guest-json',
        () => goAnswer({ code: 'go-live', accept: 'json' }),
        async () => {
          await reset();
          await seedGraph();
        },
      );
      await replay(
        'go-kill-switch',
        () => goAnswer({ code: 'go-live', user: USER }),
        async () => {
          await reset();
          await seedGraph();
          process.env.SPONSOR_KILL_ALL = '1';
        },
      );
      await replay(
        'go-missing-link',
        () => goAnswer({ code: 'missing', user: USER }),
        async () => {
          await reset();
          await seedGraph();
        },
      );
      await replay(
        'go-mission-not-live',
        () => goAnswer({ code: 'go-paused', user: USER }),
        async () => {
          await reset();
          await seedGraph();
        },
      );
      await replay(
        'go-saas-json',
        () => goAnswer({ code: 'go-live', user: USER, accept: 'json' }),
        async () => {
          await reset();
          await seedGraph();
        },
        { normalizeOutput: maskClickIds },
      );
      await replay(
        'go-saas-html',
        () => goAnswer({ code: 'go-live', user: USER, accept: 'html' }),
        async () => {
          await reset();
          await seedGraph();
        },
        { normalizeOutput: maskClickIds },
      );
      await replay(
        'go-affiliate-mint',
        () => goAnswer({ code: 'go-shop', user: USER, accept: 'json' }),
        async () => {
          await reset();
          await seedGraph();
        },
        { normalizeOutput: maskClickIds },
      );
      await replay(
        'go-mint-failed',
        () => goAnswer({ code: 'go-shop', user: USER, accept: 'json' }),
        async () => {
          await reset();
          await seedGraph();
          mintBehavior = 'reject';
        },
      );
      await replay(
        'go-links-down',
        () => goAnswer({ code: 'go-live', user: USER, down: true }),
        async () => {
          await reset();
        },
        {
          normalizeOutput: (v) =>
            v && typeof v === 'object' && (v as { ok?: boolean }).ok === false
              ? { ok: false, storeDown: true }
              : v,
        },
      );
    });

    it('replays SponsorPartnerEventsController calls (13 recordings)', async () => {
      const maskPartnerEventId = (v: unknown) => {
        if (v && typeof v === 'object' && 'event_id' in v) {
          const obj = { ...(v as Record<string, unknown>) };
          if (
            typeof obj.event_id === 'string' &&
            obj.event_id !== '6397b1000000000000000081'
          ) {
            obj.event_id = 'generated';
          }
          return obj;
        }
        return v;
      };

      await replay(
        'partner-flags-off',
        () => callPartner({}),
        async () => {
          await reset();
          process.env[SPONSOR_PARTNER_EVENTS_API_ENV] = '0';
        },
      );
      await replay(
        'partner-raw-body-missing',
        () => callPartner({ rawBody: null }),
        async () => {
          await reset();
        },
      );
      await replay(
        'partner-unauthorized',
        () => callPartner({ authorization: 'Bearer wrong' }),
        async () => {
          await reset();
        },
      );
      await replay(
        'partner-bad-signature',
        () => callPartner({ signature: 't=1700000000,v1=' + '0'.repeat(64) }),
        async () => {
          await reset();
        },
      );
      await replay(
        'partner-invalid-payload',
        () => callPartner({ payload: { event: 'bogus' } }),
        async () => {
          await reset();
        },
      );
      await replay(
        'partner-unexpected-field',
        () =>
          callPartner({
            payload: {
              event: 'signup',
              click_id: 'clk_new',
              quest_id: 'quest-a',
              mission_id: MISSION,
              sponsor_campaign_id: CAMPAIGN,
              occurred_at: '2026-11-17T04:00:00.000Z',
              idempotency_key: 'idem-unexpected',
              surplus: 'nope',
            },
          }),
        async () => {
          await reset();
        },
      );
      await replay(
        'partner-trial',
        () =>
          callPartner({
            payload: {
              event: 'trial_started',
              quest_id: 'quest-a',
              mission_id: MISSION,
              sponsor_campaign_id: CAMPAIGN,
              occurred_at: '2026-11-17T05:00:00.000Z',
              idempotency_key: 'idem-6397-trial',
              meta: { key_action: 'pay', plan: 'pro', source: 'web' },
            },
          }),
        async () => {
          await reset();
          await seedGraph();
        },
        { normalizeOutput: maskPartnerEventId },
      );
      await replay(
        'partner-activated-no-click',
        () =>
          callPartner({
            payload: {
              event: 'activated',
              click_id: 'clk_missing',
              quest_id: 'quest-a',
              mission_id: MISSION,
              sponsor_campaign_id: CAMPAIGN,
              occurred_at: '2026-11-17T05:00:00.000Z',
              idempotency_key: 'idem-no-click',
            },
          }),
        async () => {
          await reset();
          await seedGraph();
        },
      );
      await replay(
        'partner-activated',
        () => callPartner({}),
        async () => {
          await reset();
          await seedGraph();
        },
        { normalizeOutput: maskPartnerEventId },
      );
      await replay(
        'partner-sandbox',
        () =>
          callPartner({
            authorization: `Bearer ${BEARER_SANDBOX}`,
            payload: {
              event: 'trial_started',
              quest_id: 'quest-a',
              mission_id: MISSION,
              sponsor_campaign_id: CAMPAIGN,
              occurred_at: '2026-11-17T05:00:00.000Z',
              idempotency_key: 'idem-6397-sandbox',
              meta: { key_action: 'pay', plan: 'pro', source: 'web' },
            },
          }),
        async () => {
          await reset();
          await seedGraph();
        },
        { normalizeOutput: maskPartnerEventId },
      );
      await replay(
        'partner-replay',
        () => callPartner({}),
        async () => {
          await reset();
          await seedGraph();
          await pool.query(
            `INSERT INTO "${schema}".attribution_events (
              id, type, quest_id, mission_id, sponsor_campaign_id, link_id,
              click_id, user_id_internal, billable, billable_reason,
              idempotency_key, occurred_at, received_at, sandbox,
              meta_json, created_at, updated_at
            ) VALUES (
              $1, 'activated', 'quest-a', $2, $3, $4,
              'clk_new', $5, true, 'activated',
              'idem-6397-activated', $6::timestamptz, $6::timestamptz, false,
              $7::jsonb, $6::timestamptz, $6::timestamptz
            )`,
            [
              '6397b1000000000000000081',
              MISSION,
              CAMPAIGN,
              LINK_SAAS,
              USER,
              STEP_TIME.toISOString(),
              JSON.stringify({
                body_sha256: crypto
                  .createHash('sha256')
                  .update(
                    JSON.stringify({
                      event: 'activated',
                      click_id: 'clk_new',
                      quest_id: 'quest-a',
                      mission_id: MISSION,
                      sponsor_campaign_id: CAMPAIGN,
                      occurred_at: '2026-11-17T05:00:00.000Z',
                      idempotency_key: 'idem-6397-activated',
                      meta: { key_action: 'pay', plan: 'pro', source: 'web' },
                    }),
                  )
                  .digest('hex'),
              }),
            ],
          );
        },
      );
      await replay(
        'partner-conflict',
        () =>
          callPartner({
            payload: {
              event: 'activated',
              click_id: 'clk_new',
              quest_id: 'quest-a',
              mission_id: MISSION,
              sponsor_campaign_id: CAMPAIGN,
              occurred_at: '2026-11-17T04:00:00.000Z',
              idempotency_key: 'idem-6397-activated',
              user_ref: 'different-user',
            },
          }),
        async () => {
          await reset();
          await seedGraph();
          await callPartner({});
        },
      );
      await replay(
        'partner-events-down',
        () => callPartner({ down: true }),
        async () => {
          await reset();
        },
        {
          normalizeOutput: (v) =>
            v && typeof v === 'object' && (v as { ok?: boolean }).ok === false
              ? { ok: false, storeDown: true }
              : v,
        },
      );
    });

    it('replays SponsorAttributionService calls (11 recordings)', async () => {
      await replay(
        'attr-skip-synthetic',
        () =>
          attribution.observeConversion(
            priced({ quest_synthetic_reward: true }),
          ),
        async () => {
          await reset();
        },
      );
      await replay(
        'attr-skip-no-conversion',
        () => attribution.observeConversion(priced({ conversion_id: '' })),
        async () => {
          await reset();
        },
      );
      await replay(
        'attr-skip-no-user',
        () => attribution.observeConversion(priced({ user_id: undefined })),
        async () => {
          await reset();
        },
      );
      await replay(
        'attr-confirm-no-click',
        () =>
          attribution.observeConversion(
            priced({ conversion_id: 'conv-noclick', user_id: 'user-nobody' }),
          ),
        async () => {
          await reset();
          await seedGraph();
        },
      );
      await replay(
        'attr-confirm-outside-window',
        () =>
          attribution.observeConversion(
            priced({
              conversion_id: 'conv-old',
              datetime_conversion: '2026-11-17T05:00:00.000Z',
              user_id: OTHER,
            }),
          ),
        async () => {
          await reset();
          await seedGraph();
          await seedClick(
            '6397b1000000000000000014',
            OTHER,
            CLICK_OLD,
            'clk_other_old',
          );
        },
      );
      await replay(
        'attr-confirm-wrong-merchant',
        () =>
          attribution.observeConversion(
            priced({
              conversion_id: 'conv-merchant',
              merchant_id: 999,
              offer_id: 999,
            }),
          ),
        async () => {
          await reset();
          await seedGraph();
        },
      );
      await replay(
        'attr-confirm-billable',
        () =>
          attribution.observeConversion(
            priced({ conversion_id: 'conv-billable', sale_amount: 1.15 }),
          ),
        async () => {
          await reset();
          await seedGraph();
        },
      );
      await replay(
        'attr-confirm-again',
        () =>
          attribution.observeConversion(
            priced({
              conversion_id: 'conv-again',
              datetime_conversion: '2026-11-17T04:00:00.000Z',
            }),
          ),
        async () => {
          await reset();
          await seedGraph();
          await pool.query(
            `INSERT INTO "${schema}".attribution_events (
              id, type, conversion_id, quest_id, mission_id, sponsor_campaign_id,
              link_id, click_id, user_id_internal, billable, billable_reason,
              occurred_at, received_at, sandbox, gmv_satang, gmv_satang_kind,
              created_at, updated_at
            ) VALUES (
              $1, 'confirm', 'conv-again', 'quest-a', $2, $3,
              $4, 'clk_new', $5, true, 'confirmed',
              $6::timestamptz, $6::timestamptz, false, 100::numeric, 'number',
              $6::timestamptz, $6::timestamptz
            )`,
            [
              '6397b1000000000000000071',
              MISSION,
              CAMPAIGN,
              LINK_SAAS,
              USER,
              '2026-11-16T05:00:00.000Z',
            ],
          );
          await pool.query(
            `UPDATE "${schema}".attribution_events SET occurred_at = $2::timestamptz, received_at = $2::timestamptz WHERE id = $1`,
            ['6397b1000000000000000071', '2026-11-17T04:00:00.000Z'],
          );
        },
      );
      await replay(
        'attr-track-pending',
        () =>
          attribution.observeConversion(
            priced({
              conversion_id: 'conv-pending',
              conversion_status: 'pending',
              sale_amount: undefined,
            }),
          ),
        async () => {
          await reset();
          await seedGraph();
        },
      );
      await replay(
        'attr-reject',
        () =>
          attribution.observeConversion(
            priced({
              conversion_id: 'conv-reject',
              conversion_status: 'rejected',
              sale_amount: undefined,
            }),
          ),
        async () => {
          await reset();
          await seedGraph();
        },
      );
      await replay('attr-events-down', () =>
        attributionDown.observeConversion(
          priced({ conversion_id: 'conv-down' }),
        ),
      );
    });
  },
);
