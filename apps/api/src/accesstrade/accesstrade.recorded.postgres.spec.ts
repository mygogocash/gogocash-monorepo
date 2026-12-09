import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { HttpException, Logger } from '@nestjs/common';
import axios from 'axios';
import { Types } from 'mongoose';
import type { Pool } from 'pg';

import {
  pgSql,
  pgTable,
  toPgExecutor,
  type PgQueryExecutor,
} from 'src/data-access/postgres/pg-sql';
import {
  assertReplayedAll,
  bootPgTestServer,
  describeWhenPg,
  encodeJson,
  RECORDED_NOW,
} from 'src/affiliate/testing/networks-recorded.postgres';

import { PostgresAccesstradeAdapter } from './accesstrade.postgres.adapter';
import { AccesstradeService } from './accesstrade.service';

const DIR = join(__dirname, '../test-support/recorded/accesstrade');
const SCHEMA = 'public';
const USER = '64b000000000000000000001';
const OTHER = '64b000000000000000000002';
const BRAND = '65b000000000000000000001';
const BASE = 'https://partner.example.test';
const SITE = '555';
const PAGE = 'https://shop.example.test/item?a=1';
const PAGE_B = 'https://shop.example.test/item?a=2';

type Item = Record<string, unknown>;
type Row = Record<string, unknown>;

const campaign = (id: number, extra: Item = {}): Item => ({
  id,
  name: `Programme ${id}`,
  status: 'RUNNING',
  currency: 'THB',
  defaultRewards: [{ type: 'CPA_SALES', reward: '5%' }],
  url: `https://track.example.test/c/${id}`,
  ...extra,
});

const offerOid = (n: number) =>
  new Types.ObjectId(`65c${String(n).padStart(21, '0')}`);
const linkOid = (n: number) =>
  new Types.ObjectId(`65d${String(n).padStart(21, '0')}`);

const stored = (n: number, extra: Row = {}): Row => ({
  _id: offerOid(n),
  source: 'accesstrade',
  offer_id: n,
  merchant_id: n,
  offer_name: `Programme ${n}`,
  status: 'approved',
  ...extra,
});

const sha = (page: string) =>
  createHash('sha256').update(page, 'utf8').digest('hex');

const receipt = (
  n: number,
  input: {
    user?: string;
    offer?: number;
    merchant?: number;
    page?: string | null;
    hashOf?: string;
    deeplink?: string;
  } = {},
): Row => {
  const offer = input.offer ?? 6001;
  const page = input.page === undefined ? PAGE : input.page;
  const row: Row = {
    _id: linkOid(n),
    source: 'accesstrade',
    user_id: new Types.ObjectId(input.user ?? USER),
    offer_id: offer,
    merchant_id: input.merchant ?? offer,
    destination_hash: sha(input.hashOf ?? PAGE),
    deeplink: input.deeplink ?? `https://go.example.test/stored/${n}`,
    click_date: [new Date('2026-11-10T05:00:00.000Z')],
  };
  if (page !== null) row.destination_url = page;
  return row;
};

type Feed = {
  affiliated: Item[];
  unaffiliated: Item[];
  single: Record<number, Item | number>;
  listFails: { affiliated?: number; unaffiliated?: number };
  auth: 'ok' | 'rejected' | 'no-uid';
};
const emptyFeed = (): Feed => ({
  affiliated: [],
  unaffiliated: [],
  single: {},
  listFails: {},
  auth: 'ok',
});

type Creative = {
  link: string | null;
  failStatus?: number;
  during?: () => Promise<void>;
};

async function caught(run: () => Promise<unknown>): Promise<unknown> {
  try {
    const value = await run();
    return { ok: true, value: value === undefined ? null : value };
  } catch (error) {
    if (error instanceof HttpException) {
      return {
        ok: false,
        name: error.constructor.name,
        status: error.getStatus(),
        message: error.message,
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

describeWhenPg('accesstrade service recorded PG parity (#6398 Part 4)', () => {
  jest.setTimeout(120_000);
  const replayed = new Set<string>();
  const OLD_ENV = { ...process.env };
  let pool: Pool;
  let db: PgQueryExecutor;
  let stopPg: () => Promise<void>;
  let feed: Feed = emptyFeed();
  let creative: Creative = { link: null };
  let activityFails = false;
  let alertAnswer: unknown = { status: 'sent' };
  const partnerCalls: unknown[] = [];
  const activityCalls: unknown[] = [];
  const alertCalls: unknown[] = [];
  const failures: string[] = [];

  const build = (
    input: {
      feeRatePool?: Pool | null;
      wired?: boolean;
      adapter?: PostgresAccesstradeAdapter;
    } = {},
  ): { service: AccesstradeService; adapter: PostgresAccesstradeAdapter } => {
    const wired = input.wired ?? true;
    const adapter =
      input.adapter ??
      new PostgresAccesstradeAdapter(pool, {
        schema: SCHEMA,
        ...('feeRatePool' in input ? { feeRatePool: input.feeRatePool } : {}),
      });
    const service = new AccesstradeService(
      adapter,
      wired
        ? ({
            append: (entry: unknown) => {
              activityCalls.push(entry);
              return activityFails
                ? Promise.reject(new Error('activity down'))
                : Promise.resolve();
            },
          } as never)
        : undefined,
      wired
        ? ({
            dispatch: (input2: unknown) => {
              alertCalls.push(input2);
              return alertAnswer instanceof Error
                ? Promise.reject(alertAnswer)
                : Promise.resolve(alertAnswer);
            },
          } as never)
        : undefined,
    );
    return { service, adapter };
  };

  async function withEnv(
    vars: Record<string, string | null>,
    run: () => Promise<unknown>,
  ): Promise<unknown> {
    const before = { ...process.env };
    for (const [key, value] of Object.entries(vars)) {
      if (value === null) delete process.env[key];
      else process.env[key] = value;
    }
    try {
      return await run();
    } finally {
      process.env = before;
    }
  }

  async function reseedOffers(rows: Row[]) {
    await db.execute(pgSql`TRUNCATE ${pgTable('offers', SCHEMA)}`);
    for (const doc of rows) {
      const id =
        doc._id instanceof Types.ObjectId
          ? doc._id.toHexString()
          : new Types.ObjectId().toHexString();
      await pool.query(
        `INSERT INTO "${SCHEMA}".offers (
             id, source, offer_id, merchant_id, offer_name, status,
             brand_id, fee_mode, commission_store, commissions,
             countries_iso, max_cap, currency, cap_currency,
             partner_currency_held, tracking_liveness_skip_auto_hide,
             partner_availability
           ) VALUES (
             $1, $2, $3::bigint, $4::bigint, $5, $6,
             $7, $8, $9::numeric, $10::jsonb,
             $11::jsonb, $12::numeric, $13, $14,
             $15::jsonb, $16::boolean, $17
           )`,
        [
          id,
          doc.source ?? null,
          doc.offer_id ?? null,
          doc.merchant_id ?? null,
          doc.offer_name ?? null,
          doc.status ?? null,
          doc.brand_id ?? null,
          doc.fee_mode ?? null,
          doc.commission_store ?? null,
          doc.commissions === undefined
            ? null
            : JSON.stringify(doc.commissions),
          doc.countries_iso === undefined
            ? null
            : JSON.stringify(doc.countries_iso),
          doc.max_cap ?? null,
          doc.currency ?? null,
          doc.cap_currency ?? null,
          doc.partner_currency_held === undefined
            ? null
            : JSON.stringify(doc.partner_currency_held),
          doc.tracking_liveness_skip_auto_hide ?? null,
          doc.partner_availability ?? null,
        ],
      );
    }
  }

  async function reseedLinks(rows: Row[]) {
    await db.execute(pgSql`TRUNCATE ${pgTable('deeplinks', SCHEMA)}`);
    for (const doc of rows) {
      const id =
        doc._id instanceof Types.ObjectId
          ? doc._id.toHexString()
          : new Types.ObjectId().toHexString();
      const userId =
        doc.user_id instanceof Types.ObjectId
          ? doc.user_id.toHexString()
          : typeof doc.user_id === 'string'
            ? doc.user_id
            : null;
      const clickDates = Array.isArray(doc.click_date)
        ? (doc.click_date as Date[]).map((d) => d.toISOString())
        : null;
      const hasUrl =
        typeof doc.destination_url === 'string' && doc.destination_url !== null;
      await pool.query(
        `INSERT INTO "${SCHEMA}".deeplinks (
             id, source, source_kind, user_id, user_id_kind,
             offer_id, offer_id_kind, merchant_id,
             destination_hash, destination_hash_kind,
             deeplink, destination_url, destination_url_kind,
             click_date, click_date_kind
           ) VALUES (
             $1, $2, 'string', $3, 'objectid',
             $4::bigint, 'number', $5::bigint,
             $6, 'string', $7, $8, $9, $10::timestamptz[], 'array'
           )`,
        [
          id,
          doc.source ?? null,
          userId,
          doc.offer_id ?? null,
          doc.merchant_id ?? null,
          doc.destination_hash ?? null,
          doc.deeplink ?? null,
          hasUrl ? doc.destination_url : null,
          hasUrl ? 'string' : null,
          clickDates,
        ],
      );
    }
  }

  async function seedFee() {
    await db.execute(pgSql`TRUNCATE ${pgTable('fee_rates', SCHEMA)}`);
    await pool.query(
      `INSERT INTO "${SCHEMA}".fee_rates (id, system_stored, system, system_kind) VALUES ($1, true, 30, 'number')`,
      [new Types.ObjectId().toHexString()],
    );
  }

  function stubPartner() {
    const answer = async (
      method: 'get' | 'post',
      url: string,
      bodyOrConfig: unknown,
      config?: unknown,
    ) => {
      const path = url.slice(BASE.length);
      const cfg = (method === 'get' ? bodyOrConfig : config) as
        { params?: unknown } | undefined;
      const entry: Record<string, unknown> = { method, path };
      if (cfg?.params) entry.params = cfg.params;
      if (method === 'post') entry.body = bodyOrConfig;
      partnerCalls.push(entry);
      if (path.startsWith('/publishers/auth/')) {
        if (feed.auth === 'rejected') {
          throw Object.assign(new Error('partner'), {
            response: { status: 401 },
          });
        }
        return {
          data:
            feed.auth === 'no-uid'
              ? {}
              : { userUid: 'synthetic-uid', secretKey: 'synthetic-secret' },
        };
      }
      const list = /\/campaigns\/(affiliated|unaffiliated)$/.exec(path);
      if (method === 'get' && list) {
        const kind = list[1] as 'affiliated' | 'unaffiliated';
        const status = feed.listFails[kind];
        if (status) {
          throw Object.assign(new Error('partner'), {
            response: { status },
          });
        }
        const page = Number(
          (cfg?.params as { page?: number } | undefined)?.page ?? 1,
        );
        return { data: page === 1 ? feed[kind] : [] };
      }
      const one = /\/v1\/campaigns\/(\d+)$/.exec(path);
      if (method === 'get' && one) {
        const value = feed.single[Number(one[1])];
        if (typeof value === 'number') {
          throw Object.assign(new Error('partner'), {
            response: { status: value },
          });
        }
        return { data: value ?? undefined };
      }
      if (method === 'post' && path.endsWith('/creatives/custom')) {
        await creative.during?.();
        if (creative.failStatus) {
          throw Object.assign(new Error('partner'), {
            response: { status: creative.failStatus },
          });
        }
        return {
          data: creative.link === null ? {} : { affiliateLink: creative.link },
        };
      }
      throw new Error(`Unstubbed partner call ${method} ${path}`);
    };
    jest
      .spyOn(axios, 'get')
      .mockImplementation(((url: string, config: unknown) =>
        answer('get', url, config)) as never);
    jest
      .spyOn(axios, 'post')
      .mockImplementation(((url: string, body: unknown, config: unknown) =>
        answer('post', url, body, config)) as never);
  }

  async function replay(
    name: string,
    run: () => Promise<unknown>,
    prepare?: () => Promise<void>,
    opts?: { allowDriverFailure?: boolean },
  ) {
    replayed.add(`${name}.json`);
    jest.setSystemTime(
      new Date(RECORDED_NOW.getTime() + parseInt(name, 10) * 60_000),
    );
    try {
      if (prepare) await prepare();
      partnerCalls.length = 0;
      activityCalls.length = 0;
      alertCalls.length = 0;
      const lines: Array<{ level: string; message: string }> = [];
      const spies = (['log', 'warn', 'error'] as const).map((level) =>
        jest
          .spyOn(Logger.prototype, level)
          .mockImplementation((msg: unknown) => {
            lines.push({ level, message: String(msg) });
          }),
      );
      let out: unknown;
      try {
        out = await run();
        await new Promise((resolve) => setImmediate(resolve));
        await new Promise((resolve) => setTimeout(resolve, 25));
      } finally {
        for (const spy of spies) spy.mockRestore();
      }
      const rec = JSON.parse(
        readFileSync(join(DIR, `${name}.json`), 'utf8'),
      ) as {
        output: unknown;
        effects?: {
          logs?: Array<{ level: string; message: string }>;
          partnerCalls?: unknown[];
          activityCalls?: unknown[];
          alertCalls?: unknown[];
        };
      };
      if (opts?.allowDriverFailure) {
        expect((out as { ok: boolean }).ok).toBe(false);
      } else {
        expect(encodeJson(out)).toEqual(rec.output);
      }
      expect(lines).toEqual(rec.effects?.logs ?? []);
      expect(encodeJson(partnerCalls.splice(0))).toEqual(
        rec.effects?.partnerCalls ?? [],
      );
      expect(encodeJson(activityCalls.splice(0))).toEqual(
        rec.effects?.activityCalls ?? [],
      );
      expect(encodeJson(alertCalls.splice(0))).toEqual(
        rec.effects?.alertCalls ?? [],
      );
    } catch (error) {
      failures.push(
        `${name}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  beforeAll(async () => {
    jest.useFakeTimers({
      now: RECORDED_NOW,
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
    stubPartner();
    const pg = await bootPgTestServer(SCHEMA);
    pool = pg.pool;
    db = toPgExecutor(pool);
    stopPg = pg.stop;
  });

  beforeEach(() => {
    process.env.ACCESSTRADE_USERNAME = 'synthetic';
    process.env.ACCESSTRADE_PASSWORD = 'synthetic';
    process.env.ACCESSTRADE_SITE_ID = SITE;
    process.env.ACCESSTRADE_API_BASE = BASE;
    for (const key of [
      'PROGRAMME_INTAKE_RULES_ENABLED',
      'PROGRAM_MANUAL_FEE_ENABLED',
      'PROGRAM_CAP_CURRENCY_GUARD_ENABLED',
      'ACCESSTRADE_ENDED_PROGRAMME_HIDE_ENABLED',
      'ACCESSTRADE_MARKET',
    ]) {
      delete process.env[key];
    }
    feed = emptyFeed();
    creative = { link: null };
    activityFails = false;
    alertAnswer = { status: 'sent' };
  });

  afterEach(() => {
    const failed = failures.splice(0);
    if (failed.length > 0) {
      throw new Error(
        `${failed.length} recorded step(s) failed:\n\n${failed.join('\n\n')}`,
      );
    }
  });

  afterAll(async () => {
    process.env = { ...OLD_ENV };
    jest.restoreAllMocks();
    jest.useRealTimers();
    try {
      assertReplayedAll(DIR, replayed);
    } finally {
      await stopPg?.();
    }
  });

  const sync = (
    vars: Record<string, string | null>,
    options: Record<string, unknown> = {},
    service: AccesstradeService = build().service,
  ) => caught(() => withEnv(vars, () => service.syncOffers(options)));

  it('records the catalogue sync: lists, intake rules, market and payout cap', async () => {
    feed = {
      ...emptyFeed(),
      affiliated: [
        campaign(5101),
        campaign(5102, { status: 'PAUSED' }),
        { id: 0, name: 'no id' },
      ],
      unaffiliated: [campaign(5103), campaign(5101, { name: 'listed twice' })],
    };
    const rows = () => [
      stored(5101, { max_cap: 100, currency: 'THB' }),
      { ...stored(5101), _id: offerOid(5199), source: 'involve' },
      stored(5106),
    ];
    const fresh = () => reseedOffers(rows());

    await replay(
      '01-sync-default-writes-every-campaign-of-both-lists',
      () => sync({}),
      fresh,
    );
    await replay(
      '02-sync-keeps-the-stored-payout-cap',
      () => sync({}, { keepPayoutCap: true }),
      () => reseedOffers([stored(5101, { max_cap: 100, currency: 'THB' })]),
    );
    await replay(
      '03-sync-intake-rules-skip-an-unaffiliated-campaign-not-stored',
      () => sync({ PROGRAMME_INTAKE_RULES_ENABLED: '1' }),
      () => reseedOffers([stored(5101), stored(5104)]),
    );
    feed = {
      ...emptyFeed(),
      affiliated: [campaign(5101)],
      unaffiliated: [campaign(5103), campaign(5104)],
    };
    await replay(
      '04-sync-intake-rules-refresh-a-stored-unaffiliated-campaign',
      () => sync({ PROGRAMME_INTAKE_RULES_ENABLED: '1' }),
      () => reseedOffers([stored(5104, { status: 'pending_review' })]),
    );
    await replay(
      '05-sync-market-from-the-environment',
      () => sync({ ACCESSTRADE_MARKET: 'TH' }),
      () => reseedOffers([stored(5101)]),
    );
    feed = emptyFeed();
    await replay(
      '06-sync-empty-feed-writes-nothing',
      () => sync({}),
      () => reseedOffers([stored(5101)]),
    );
  });

  it('records the sync when the partner or a write fails', async () => {
    const two = () => ({
      ...emptyFeed(),
      affiliated: [campaign(5101), campaign(5102)],
    });
    feed = { ...two(), listFails: { affiliated: 503 } };
    await replay(
      '07-sync-affiliated-list-read-fails',
      () => sync({}),
      () => reseedOffers([stored(5101)]),
    );
    feed = { ...two(), listFails: { unaffiliated: 500 } };
    await replay(
      '08-sync-unaffiliated-list-read-fails',
      () => sync({}),
      () => reseedOffers([stored(5101)]),
    );
    feed = { ...two(), auth: 'rejected' };
    await replay(
      '09-sync-provisioning-is-refused',
      () => sync({}),
      () => reseedOffers([stored(5101)]),
    );
    feed = { ...two(), auth: 'no-uid' };
    await replay(
      '10-sync-provisioning-answers-without-a-uid',
      () => sync({}),
      () => reseedOffers([stored(5101)]),
    );
    feed = two();
    await replay(
      '11-sync-second-write-fails-after-the-first-landed',
      async () => {
        const built = build();
        const real = built.adapter.upsertProgramme.bind(built.adapter);
        let calls = 0;
        const spy = jest
          .spyOn(built.adapter, 'upsertProgramme')
          .mockImplementation(((...args: unknown[]) => {
            calls += 1;
            if (calls === 2) return Promise.reject(new Error('mongo down'));
            return (real as (...a: unknown[]) => unknown)(...args);
          }) as never);
        try {
          return await sync({}, {}, built.service);
        } finally {
          spy.mockRestore();
        }
      },
      () => reseedOffers([stored(5101)]),
    );
    feed = { ...emptyFeed(), unaffiliated: [campaign(5103)] };
    await replay(
      '12-sync-write-that-matches-nothing',
      () => sync({ PROGRAMME_INTAKE_RULES_ENABLED: '1' }),
      () => reseedOffers([stored(5101)]),
    );
  });

  it('records the sync with the Manual fee flag', async () => {
    await seedFee();
    const flagged = () =>
      stored(5101, {
        brand_id: BRAND,
        fee_mode: 'manual',
        commission_store: 90,
        commissions: [{ CPA_SALES: '2%' }],
        countries_iso: ['TH'],
      });
    feed = {
      ...emptyFeed(),
      affiliated: [
        campaign(5101, {
          defaultRewards: [{ type: 'CPA_SALES', reward: '10%' }],
        }),
        campaign(5102),
      ],
    };
    await replay(
      '13-sync-fee-flag-on-flags-a-manual-programme-above-the-limit',
      () => sync({ PROGRAM_MANUAL_FEE_ENABLED: '1' }),
      () => reseedOffers([flagged(), stored(5102)]),
    );
    await replay(
      '14-sync-fee-flag-on-leaves-an-auto-programme-alone',
      () => sync({ PROGRAM_MANUAL_FEE_ENABLED: '1' }),
      () =>
        reseedOffers([
          { ...flagged(), fee_mode: 'auto' },
          stored(5102, { fee_mode: 'auto' }),
        ]),
    );
    await replay(
      '15-sync-fee-flag-on-the-fee-read-fails',
      () =>
        sync(
          { PROGRAM_MANUAL_FEE_ENABLED: '1' },
          {},
          build({
            feeRatePool: {
              query: () => Promise.reject(new Error('mongo down')),
            } as never,
          }).service,
        ),
      () => reseedOffers([flagged()]),
    );
    await replay(
      '16-sync-fee-flag-on-without-a-fee-model',
      () =>
        sync(
          { PROGRAM_MANUAL_FEE_ENABLED: '1' },
          {},
          build({ feeRatePool: null }).service,
        ),
      () => reseedOffers([flagged()]),
    );
    activityFails = true;
    await replay(
      '17-sync-fee-flag-on-the-activity-write-fails',
      () => sync({ PROGRAM_MANUAL_FEE_ENABLED: '1' }),
      () => reseedOffers([flagged()]),
    );
  });

  it('records the sync with the cap currency guard', async () => {
    const GUARD = 'PROGRAM_CAP_CURRENCY_GUARD_ENABLED';
    const jpy = () => ({
      ...emptyFeed(),
      affiliated: [campaign(5401, { currency: 'JPY' })],
    });
    const capped = (extra: Row = {}) =>
      stored(5401, {
        brand_id: BRAND,
        currency: 'THB',
        max_cap: 500,
        ...extra,
      });
    feed = jpy();
    await replay(
      '18-guard-on-keeps-a-capped-programme-in-its-currency-and-reports-it',
      () => sync({ [GUARD]: '1' }),
      () => reseedOffers([capped()]),
    );
    await replay(
      '19-guard-on-the-same-change-again-is-not-reported-twice',
      () => sync({ [GUARD]: '1' }),
    );
    await replay(
      '20-guard-on-writes-the-partner-currency-to-a-programme-with-no-cap',
      () => sync({ [GUARD]: '1' }),
      () => reseedOffers([capped({ max_cap: null })]),
    );
    await replay(
      '21-guard-on-partner-sends-the-same-class-and-clears-a-held-record',
      () => {
        feed = {
          ...emptyFeed(),
          affiliated: [campaign(5401, { currency: 'THB' })],
        };
        return sync({ [GUARD]: '1' });
      },
      () =>
        reseedOffers([
          capped({
            cap_currency: 'THB',
            partner_currency_held: {
              currency: 'JPY',
              kept: 'THB',
              since: new Date('2026-11-10T05:00:00.000Z'),
            },
          }),
        ]),
    );
    feed = jpy();
    await replay(
      '22-guard-on-a-programme-the-upsert-inserted-again-settles-nothing',
      async () => {
        const built = build();
        const real = built.adapter.upsertProgramme.bind(built.adapter);
        let first = true;
        const spy = jest
          .spyOn(built.adapter, 'upsertProgramme')
          .mockImplementation(((...args: unknown[]) => {
            if (first) {
              first = false;
              return db
                .execute(pgSql`TRUNCATE ${pgTable('offers', SCHEMA)}`)
                .then(() => (real as (...a: unknown[]) => unknown)(...args));
            }
            return (real as (...a: unknown[]) => unknown)(...args);
          }) as never);
        try {
          return await sync({ [GUARD]: '1' }, {}, built.service);
        } finally {
          spy.mockRestore();
        }
      },
      () => reseedOffers([capped()]),
    );
    await replay(
      '23-guard-on-a-campaign-not-stored-is-inserted-with-its-currency',
      () => sync({ [GUARD]: '1' }),
      () => reseedOffers([]),
    );
    await replay(
      '24-guard-dry-run-writes-the-partner-currency-and-records-the-caps-currency',
      () => sync({ [GUARD]: 'dry-run' }),
      () => reseedOffers([capped()]),
    );
    await replay(
      '25-guard-off-clears-a-held-record-when-it-writes-a-currency',
      () => sync({ [GUARD]: null }),
      () =>
        reseedOffers([
          capped({
            partner_currency_held: {
              currency: 'JPY',
              kept: 'THB',
              since: new Date('2026-11-10T05:00:00.000Z'),
            },
          }),
        ]),
    );
    activityFails = true;
    alertAnswer = { status: 'failed' };
    await replay(
      '26-guard-on-a-failed-entry-and-a-failed-email-release-their-marks',
      () => sync({ [GUARD]: '1' }),
      () => reseedOffers([capped()]),
    );
    alertAnswer = new Error('alert down');
    await replay(
      '27-guard-on-a-throwing-ops-alert-is-logged-and-released',
      () => sync({ [GUARD]: '1' }),
      () => reseedOffers([capped()]),
    );
    await replay(
      '28-guard-on-without-activity-or-ops-alert-wired',
      () => sync({ [GUARD]: '1' }, {}, build({ wired: false }).service),
      () => reseedOffers([capped()]),
    );
  });

  it('records the sync with both flags on', async () => {
    await seedFee();
    feed = {
      ...emptyFeed(),
      affiliated: [campaign(5401, { currency: 'JPY' })],
    };
    await replay(
      '28b-both-flags-on-read-the-manual-fee-programme-before-the-guard-read',
      () =>
        sync({
          PROGRAM_MANUAL_FEE_ENABLED: '1',
          PROGRAM_CAP_CURRENCY_GUARD_ENABLED: '1',
        }),
      () =>
        reseedOffers([
          stored(5401, {
            brand_id: BRAND,
            currency: 'THB',
            max_cap: 500,
            fee_mode: 'manual',
            commission_store: 90,
            commissions: [{ CPA_SALES: '2%' }],
            countries_iso: ['TH'],
          }),
        ]),
    );
  });

  it('records the ended-programme check that hides programmes', async () => {
    const HIDE = 'ACCESSTRADE_ENDED_PROGRAMME_HIDE_ENABLED';
    const live = (n: number, extra: Row = {}) =>
      stored(n, { status: 'approved', brand_id: BRAND, ...extra });
    const seeded = () => [
      live(5301),
      live(5302),
      live(5303),
      live(5304, { tracking_liveness_skip_auto_hide: true }),
      live(5305, { status: 'pending_review' }),
      live(5306, { partner_availability: 'unavailable' }),
      { ...live(5307), source: 'involve' },
      live(5101),
    ];
    feed = {
      ...emptyFeed(),
      affiliated: [campaign(5101)],
      single: { 5301: 404, 5302: campaign(5302), 5303: 500 },
    };
    await replay(
      '29-ended-check-hides-only-a-programme-the-partner-answers-as-gone',
      () => sync({ [HIDE]: '1' }),
      () => reseedOffers(seeded()),
    );
    feed = {
      ...emptyFeed(),
      affiliated: [campaign(5101)],
      single: { 5301: campaign(5301), 5302: 500, 5303: campaign(5303) },
    };
    await replay(
      '30-ended-check-hides-nothing-when-none-is-gone',
      () => sync({ [HIDE]: '1' }),
      () => reseedOffers(seeded()),
    );
    feed = emptyFeed();
    await replay(
      '31-ended-check-skips-an-empty-feed',
      () => sync({ [HIDE]: '1' }),
      () => reseedOffers(seeded()),
    );
    feed = {
      ...emptyFeed(),
      affiliated: [campaign(5101)],
      single: { 5301: 404, 5302: 404, 5303: 404 },
    };
    await replay(
      '32-ended-check-candidate-read-fails',
      async () => {
        const built = build();
        const spy = jest
          .spyOn(built.adapter, 'readEndedCandidates')
          .mockRejectedValueOnce(new Error('mongo down'));
        try {
          return await sync({ [HIDE]: '1' }, {}, built.service);
        } finally {
          spy.mockRestore();
        }
      },
      () => reseedOffers(seeded()),
    );
    await replay(
      '33-ended-check-off-by-default',
      () => sync({}),
      () => reseedOffers(seeded()),
    );
  });

  const mint = (
    req: {
      userId: string;
      offerId: number;
      merchantId: number;
      targetUrl: string;
    },
    vars: Record<string, string | null> = {},
    service: AccesstradeService = build().service,
  ) => caught(() => withEnv(vars, () => service.createTrackingLink(req)));
  const base = {
    userId: USER,
    offerId: 6001,
    merchantId: 6001,
    targetUrl: PAGE,
  };
  const answerWith = (offerId: number, user: string) =>
    `https://go.example.test/c/${offerId}?uid=${user}`;

  it('records the tracking link refusals before any database call', async () => {
    await replay(
      '34-link-refused-without-a-landing-page',
      () => mint({ ...base, targetUrl: '' }),
      async () => {
        await reseedOffers([]);
        await reseedLinks([]);
      },
    );
    await replay('35-link-refused-for-an-unsafe-landing-page', () =>
      mint({ ...base, targetUrl: 'javascript:alert(1)' }),
    );
    await replay(
      '36-link-refused-for-a-member-id-that-is-not-an-object-id',
      () => mint({ ...base, userId: 'not-an-object-id' }),
      undefined,
      { allowDriverFailure: true },
    );
  });

  it('records the first issue, reuse and the identity checks', async () => {
    creative = { link: answerWith(6001, USER) };
    await replay(
      '37-link-first-issue-reads-then-creates-the-receipt',
      () => mint(base),
      () => reseedLinks([]),
    );
    await replay(
      '38-link-reuse-of-the-same-page-appends-a-tap',
      () => mint(base),
      () => reseedLinks([receipt(1)]),
    );
    await replay(
      '39-link-same-identity-with-a-different-stored-page-refuses',
      () => mint(base),
      () => reseedLinks([receipt(2, { page: PAGE_B })]),
    );
    await replay(
      '40-link-same-identity-with-no-stored-page-refuses',
      () => mint(base),
      () => reseedLinks([receipt(3, { page: null })]),
    );
    await replay(
      '41-link-another-member-gets-a-receipt-of-their-own',
      () => {
        creative = { link: answerWith(6001, OTHER) };
        return mint({ ...base, userId: OTHER });
      },
      () => reseedLinks([receipt(4)]),
    );
    await replay(
      '42-link-another-shop-gets-a-receipt-of-its-own',
      () => {
        creative = { link: answerWith(6002, USER) };
        return mint({ ...base, offerId: 6002, merchantId: 6003 });
      },
      () => reseedLinks([receipt(5)]),
    );
    await replay(
      '43-link-another-page-of-the-same-shop-gets-a-receipt-of-its-own',
      () => {
        creative = { link: answerWith(6001, USER) };
        return mint({ ...base, targetUrl: PAGE_B });
      },
      () => reseedLinks([receipt(6)]),
    );
    await replay(
      '44-link-receipt-of-another-network-is-not-reused',
      () => {
        creative = { link: answerWith(6001, USER) };
        return mint(base);
      },
      () => reseedLinks([{ ...receipt(7), source: 'involve' }]),
    );
  });

  it('records the tracking link when the partner or a write fails', async () => {
    await replay(
      '45-link-partner-returns-no-link',
      () => {
        creative = { link: null };
        return mint(base);
      },
      () => reseedLinks([]),
    );
    await replay('46-link-partner-creative-call-fails', () => {
      creative = { link: null, failStatus: 500 };
      return mint(base);
    });
    await replay('47-link-provisioning-is-refused', async () => {
      feed = { ...emptyFeed(), auth: 'rejected' };
      creative = { link: answerWith(6001, USER) };
      try {
        return await mint(base);
      } finally {
        feed = emptyFeed();
      }
    });
    await replay('48-link-create-fails', async () => {
      creative = { link: answerWith(6001, USER) };
      const built = build();
      const spy = jest
        .spyOn(built.adapter, 'insertDeeplink')
        .mockRejectedValueOnce(new Error('mongo down'));
      try {
        return await mint(base, {}, built.service);
      } finally {
        spy.mockRestore();
      }
    });
    await replay(
      '49-link-create-meets-the-unique-index-after-a-second-request-won',
      async () => {
        const rival = receipt(8, {
          deeplink: 'https://go.example.test/rival',
        });
        creative = {
          link: answerWith(6001, USER),
          during: async () => {
            await pool.query(
              `INSERT INTO "${SCHEMA}".deeplinks (
                   id, source, source_kind, user_id, user_id_kind,
                   offer_id, offer_id_kind, merchant_id,
                   destination_hash, destination_hash_kind,
                   deeplink, destination_url, destination_url_kind,
                   click_date, click_date_kind
                 ) VALUES (
                   $1, 'accesstrade', 'string', $2, 'objectid',
                   $3::bigint, 'number', $4::bigint,
                   $5, 'string', $6, $7, 'string', $8::timestamptz[], 'array'
                 )`,
              [
                (rival._id as Types.ObjectId).toHexString(),
                USER,
                rival.offer_id,
                rival.merchant_id,
                rival.destination_hash,
                rival.deeplink,
                rival.destination_url,
                (rival.click_date as Date[]).map((d) => d.toISOString()),
              ],
            );
          },
        };
        try {
          return await mint(base);
        } finally {
          creative = { link: null };
          await pool.query(
            `DROP INDEX IF EXISTS "${SCHEMA}".identity_race_probe`,
          );
        }
      },
      async () => {
        await reseedLinks([]);
        await pool.query(
          `CREATE UNIQUE INDEX IF NOT EXISTS identity_race_probe
             ON "${SCHEMA}".deeplinks (source, user_id, offer_id, merchant_id, destination_hash)
             WHERE destination_hash IS NOT NULL AND source IS NOT NULL`,
        );
      },
    );
    await replay(
      '50-link-tap-append-rejects-and-the-click-out-still-answers',
      () => {
        const built = build();
        const spy = jest
          .spyOn(built.adapter, 'appendTap')
          .mockRejectedValueOnce(new Error('mongo down'));
        return mint(base, {}, built.service).finally(() => spy.mockRestore());
      },
      () => reseedLinks([receipt(9)]),
    );
    await replay(
      '51-link-tap-append-throws-at-once-and-the-click-out-still-answers',
      () => {
        const built = build();
        const spy = jest
          .spyOn(built.adapter, 'appendTap')
          .mockImplementationOnce(() => {
            throw new Error('mongo down');
          });
        return mint(base, {}, built.service).finally(() => spy.mockRestore());
      },
      () => reseedLinks([receipt(10)]),
    );
  });

  const cached = async (
    req: {
      userId: string;
      offerId: number;
      merchantId: number;
      targetUrl?: string;
    },
    tap: boolean,
    service: AccesstradeService = build().service,
  ) =>
    caught(async () => {
      const found = await service.readCachedDestinationLink(req);
      if (found?.recordTap && tap) found.recordTap();
      return found
        ? { deeplink: found.deeplink, hasRecordTap: Boolean(found.recordTap) }
        : null;
    });

  it('records the cached link read and its tap', async () => {
    const ask = { userId: USER, offerId: 6001, merchantId: 6001 };
    await replay(
      '52-cached-without-a-page-answers-nothing-and-reads-nothing',
      () => cached(ask, true),
      () => reseedLinks([receipt(11)]),
    );
    await replay('53-cached-for-a-member-id-that-is-not-an-object-id', () =>
      cached({ ...ask, userId: 'nope', targetUrl: PAGE }, true),
    );
    await replay('54-cached-hit-is-read-only-until-the-tap-is-recorded', () =>
      cached({ ...ask, targetUrl: PAGE }, false),
    );
    await replay('55-cached-hit-then-recordTap-appends-a-tap', () =>
      cached({ ...ask, targetUrl: PAGE }, true),
    );
    await replay('56-cached-miss-for-another-page', () =>
      cached({ ...ask, targetUrl: PAGE_B }, true),
    );
    await replay(
      '57-cached-different-stored-page-answers-nothing',
      () => cached({ ...ask, targetUrl: PAGE }, true),
      () => reseedLinks([receipt(12, { page: PAGE_B })]),
    );
    await replay(
      '58-cached-tap-append-rejects',
      () => {
        const built = build();
        const spy = jest
          .spyOn(built.adapter, 'appendTap')
          .mockRejectedValueOnce(new Error('mongo down'));
        return cached({ ...ask, targetUrl: PAGE }, true, built.service).finally(
          () => spy.mockRestore(),
        );
      },
      () => reseedLinks([receipt(13)]),
    );
    await replay('59-cached-read-fails', async () => {
      const built = build();
      const spy = jest
        .spyOn(built.adapter, 'findDeeplink')
        .mockRejectedValueOnce(new Error('mongo down'));
      try {
        return await cached({ ...ask, targetUrl: PAGE }, true, built.service);
      } finally {
        spy.mockRestore();
      }
    });
  });
});
