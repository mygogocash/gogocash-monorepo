import { HttpException, Logger } from '@nestjs/common';
import axios from 'axios';
import { createHash } from 'node:crypto';
import mongoose, { Types, type Connection, type Model } from 'mongoose';

import { Deeplink, DeeplinkSchema } from 'src/involve/schemas/deeplink.schema';
import { Offer, OfferSchema } from 'src/offer/schemas/offer.schema';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import type { EffectSource } from 'src/test-support/recorded-response';
import {
  recordedServiceCalls,
  summarizeMongoCommand,
} from 'src/test-support/recorded-service-call';
import { FeeRate, FeeRateSchema } from 'src/withdraw/schemas/feeRate.schema';

import { MongoAccesstradeAdapter } from './accesstrade.mongo.adapter';
import { AccesstradeService } from './accesstrade.service';
import { MongoAffiliateCatalogueAdapter } from 'src/affiliate/affiliate-catalogue.mongo.adapter';

/**
 * #6398 Part 4. The commands the AccessTrade service sends, recorded on the
 * code before its Deeplink calls move behind the data-access layer. The
 * service has no route of its own (the provider and the affiliate tracking
 * service call it), so each public method that reaches the database is
 * replayed on a real MongoDB (`npm run test:mongo`; skipped unless
 * QA_LOCAL_MONGO_URI is a loopback URI) and compared with a file under
 * `src/test-support/recorded/accesstrade/`: the call, what it answered, the
 * Nest log lines, the calls the partner stand-in received, the calls the
 * activity and ops-alert stand-ins received, the driver commands on `offers`,
 * `feerates` and `deeplinks`, and the rows left behind.
 *
 * The partner is never called. The one stand-in is `axios.get` and
 * `axios.post` (the HTTP library the service imports), so the real service
 * code for the provisioning call, the JWT headers, the campaign paging, the
 * single-campaign read and the custom-creative post all run; only the network
 * does not. The credentials are the word "synthetic" and the host is on
 * `example.test`. A step's clock is 12:00 on 15 Nov 2026 in Bangkok plus its
 * own number in minutes (the two-digit prefix of its name), so it does not
 * depend on which steps ran before it. A failing store is a one-shot
 * rejection on the real model, which stops that command being sent. A failed
 * step does not stop the later steps of its test: every failure is listed when
 * the test ends. What a recording can see is what `summarizeMongoCommand`
 * keeps: the filter, the update, `sort`, `limit`, the projection, a non-zero
 * `skip`, `upsert` and `multi`. It drops `maxTimeMS`, `hint`, `collation`,
 * `arrayFilters`, `writeConcern`, `readConcern`, `session`,
 * `$readPreference` and the `_id` generated for an insert. `.lean()` is a
 * Mongoose option that never reaches the driver, so it is not visible either.
 *
 * The tap append of a reused link is not awaited by the service. `tapAppends`
 * wraps `Deeplink.updateOne`, keeps each promise the service gets back and,
 * at the end of the step, waits for all of them, so the driver command, the
 * log line of a failed write and the row it left are all in the recording.
 */
const RECORDED_NOW = new Date('2026-11-15T05:00:00.000Z');
const USER = '64b000000000000000000001';
const OTHER = '64b000000000000000000002';
const BRAND = '65b000000000000000000001';
const BASE = 'https://partner.example.test';
const SITE = '555';
const PAGE = 'https://shop.example.test/item?a=1';
const PAGE_B = 'https://shop.example.test/item?a=2';

const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

const WATCHED = ['offers', 'feerates', 'deeplinks'];

type Item = Record<string, unknown>;
type Row = Record<string, unknown>;

/** A partner campaign as the stand-in lists it. */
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

/** A stored AccessTrade programme. */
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

/** A stored receipt, as a first issue leaves it. */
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
  /** Status the list call rejects with, per kind. */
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
  /** What the partner answers: a link, or null for an answer without one. */
  link: string | null;
  /** HTTP status the post rejects with. */
  failStatus?: number;
  /** Runs while the partner call is open (a second request lands). */
  during?: () => Promise<void>;
};

describeLocalMongo(
  'accesstrade service, recorded before the layer list (#6398 Part 4)',
  () => {
    jest.setTimeout(120_000);
    let connection: Connection;
    let offers: Model<unknown>;
    let deeplinks: Model<unknown>;
    let feeRates: Model<unknown>;
    let feed: Feed = emptyFeed();
    let creative: Creative = { link: null };
    let tapFault: 'reject' | 'throw' | null = null;
    let activityFails = false;
    let alertAnswer: unknown = { status: 'sent' };
    const partnerCalls: unknown[] = [];
    const activityCalls: unknown[] = [];
    const alertCalls: unknown[] = [];
    const OLD_ENV = { ...process.env };
    const failures: string[] = [];

    const replayRaw = recordedServiceCalls(
      `${__dirname}/../test-support/recorded/accesstrade`,
      {
        effects: {
          // First: it waits for the appends the service did not wait for, so
          // the sources after it see their commands, lines and rows.
          tapAppends: tapAppends(
            () => deeplinks,
            () => tapFault,
          ),
          logs: loggerLines(),
          partnerCalls: collected(partnerCalls),
          activityCalls: collected(activityCalls),
          alertCalls: collected(alertCalls),
          commands: commandLog(() => connection, WATCHED),
          offerRows: {
            async begin() {
              return undefined;
            },
            async end() {
              return rowsOf(offers, { offer_id: 1, source: 1 }, '65c');
            },
          },
          deeplinkRows: {
            async begin() {
              return undefined;
            },
            async end() {
              return rowsOf(
                deeplinks,
                {
                  offer_id: 1,
                  merchant_id: 1,
                  user_id: 1,
                  destination_hash: 1,
                },
                '65d',
              );
            },
          },
        },
      },
    );

    /**
     * One step. The clock is set from the step's own number (its name prefix),
     * then the shared replay runs. A failure is kept, not thrown, so the later
     * steps of the test still run; `afterEach` fails the test with all of them.
     */
    const replay = async (
      name: string,
      call: unknown,
      run: () => Promise<unknown>,
      prepare?: () => Promise<void>,
    ) => {
      jest.setSystemTime(
        new Date(RECORDED_NOW.getTime() + parseInt(name, 10) * 60_000),
      );
      try {
        await replayRaw(name, call, run, prepare);
      } catch (error) {
        failures.push(
          `${name}: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    };

    const build = (
      input: { feeModel?: unknown; wired?: boolean } = {},
    ): AccesstradeService => {
      const wired = input.wired ?? true;
      const feeModel = 'feeModel' in input ? input.feeModel : feeRates;
      return new AccesstradeService(
        new MongoAccesstradeAdapter(
          offers as never,
          deeplinks as never,
          new MongoAffiliateCatalogueAdapter(offers as never, {} as never),
          feeModel as never,
        ),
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
    };

    /** Runs a step with the named variables set (a null value deletes one). */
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
      await offers.collection.deleteMany({});
      if (rows.length > 0) await offers.collection.insertMany(rows as never);
    }
    async function reseedLinks(rows: Row[]) {
      await deeplinks.collection.deleteMany({});
      if (rows.length > 0) await deeplinks.collection.insertMany(rows as never);
    }

    /** The partner stand-in: answers by path and records what it was asked. */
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
            data:
              creative.link === null ? {} : { affiliateLink: creative.link },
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
      const database = `recorded_accesstrade_${process.pid}_${Date.now()}`;
      connection = await mongoose
        .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
          autoIndex: false,
          autoCreate: false,
          monitorCommands: true,
        })
        .asPromise();
      offers = model(connection, Offer.name, OfferSchema);
      deeplinks = model(connection, Deeplink.name, DeeplinkSchema);
      feeRates = model(connection, FeeRate.name, FeeRateSchema);
      await offers.createCollection();
      await deeplinks.createCollection();
      await feeRates.createCollection();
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
      tapFault = null;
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
      await connection?.dropDatabase().catch(() => undefined);
      await connection?.close();
      jest.useRealTimers();
      const orphans = replayRaw.unreplayed();
      if (orphans.length > 0) {
        throw new Error(`No step replayed ${orphans.join(', ')}`);
      }
    });

    /** Fee Structure: the one row the Manual fee flag reads. */
    async function seedFee() {
      await feeRates.collection.deleteMany({});
      await feeRates.collection.insertOne({ system: 30 } as never);
    }

    const sync = (
      vars: Record<string, string | null>,
      options: Record<string, unknown> = {},
      service: AccesstradeService = build(),
    ) => caught(() => withEnv(vars, () => service.syncOffers(options)));

    // ---------------------------------------------------------------- sync

    it('records the catalogue sync: lists, intake rules, market and payout cap', async () => {
      feed = {
        ...emptyFeed(),
        affiliated: [
          campaign(5101),
          campaign(5102, { status: 'PAUSED' }),
          { id: 0, name: 'no id' },
        ],
        unaffiliated: [
          campaign(5103),
          campaign(5101, { name: 'listed twice' }),
        ],
      };
      const rows = () => [
        stored(5101, { max_cap: 100, currency: 'THB' }),
        { ...stored(5101), _id: offerOid(5199), source: 'involve' },
        stored(5106),
      ];
      const fresh = () => reseedOffers(rows());

      await replay(
        '01-sync-default-writes-every-campaign-of-both-lists',
        { method: 'syncOffers', note: 'intake rules unset' },
        () => sync({}),
        fresh,
      );
      await replay(
        '02-sync-keeps-the-stored-payout-cap',
        { method: 'syncOffers', options: { keepPayoutCap: true } },
        () => sync({}, { keepPayoutCap: true }),
        () => reseedOffers([stored(5101, { max_cap: 100, currency: 'THB' })]),
      );
      await replay(
        '03-sync-intake-rules-skip-an-unaffiliated-campaign-not-stored',
        { method: 'syncOffers', intake: '1' },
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
        { method: 'syncOffers', intake: '1', note: '5104 stored' },
        () => sync({ PROGRAMME_INTAKE_RULES_ENABLED: '1' }),
        () => reseedOffers([stored(5104, { status: 'pending_review' })]),
      );
      await replay(
        '05-sync-market-from-the-environment',
        { method: 'syncOffers', market: 'TH' },
        () => sync({ ACCESSTRADE_MARKET: 'TH' }),
        () => reseedOffers([stored(5101)]),
      );
      feed = emptyFeed();
      await replay(
        '06-sync-empty-feed-writes-nothing',
        { method: 'syncOffers', feed: 'empty' },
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
        { method: 'syncOffers', partner: 'affiliated list 503' },
        () => sync({}),
        () => reseedOffers([stored(5101)]),
      );
      feed = { ...two(), listFails: { unaffiliated: 500 } };
      await replay(
        '08-sync-unaffiliated-list-read-fails',
        { method: 'syncOffers', partner: 'unaffiliated list 500' },
        () => sync({}),
        () => reseedOffers([stored(5101)]),
      );
      feed = { ...two(), auth: 'rejected' };
      await replay(
        '09-sync-provisioning-is-refused',
        { method: 'syncOffers', partner: 'auth 401' },
        () => sync({}),
        () => reseedOffers([stored(5101)]),
      );
      feed = { ...two(), auth: 'no-uid' };
      await replay(
        '10-sync-provisioning-answers-without-a-uid',
        { method: 'syncOffers', partner: 'auth without uid' },
        () => sync({}),
        () => reseedOffers([stored(5101)]),
      );
      feed = two();
      await replay(
        '11-sync-second-write-fails-after-the-first-landed',
        { method: 'syncOffers', note: 'second updateOne rejects' },
        async () => {
          const real = offers.updateOne.bind(offers);
          let calls = 0;
          const spy = jest.spyOn(offers, 'updateOne').mockImplementation(((
            ...args: unknown[]
          ) => {
            calls += 1;
            if (calls === 2) return Promise.reject(new Error('mongo down'));
            return (real as (...a: unknown[]) => unknown)(...args);
          }) as never);
          try {
            return await sync({});
          } finally {
            spy.mockRestore();
          }
        },
        () => reseedOffers([stored(5101)]),
      );
      feed = { ...emptyFeed(), unaffiliated: [campaign(5103)] };
      await replay(
        '12-sync-write-that-matches-nothing',
        { method: 'syncOffers', intake: '1', note: 'upsert false, no row' },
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
        { method: 'syncOffers', feeSwitch: '1' },
        () => sync({ PROGRAM_MANUAL_FEE_ENABLED: '1' }),
        () => reseedOffers([flagged(), stored(5102)]),
      );
      await replay(
        '14-sync-fee-flag-on-leaves-an-auto-programme-alone',
        { method: 'syncOffers', feeSwitch: '1', note: 'both auto' },
        () => sync({ PROGRAM_MANUAL_FEE_ENABLED: '1' }),
        () =>
          reseedOffers([
            { ...flagged(), fee_mode: 'auto' },
            stored(5102, { fee_mode: 'auto' }),
          ]),
      );
      await replay(
        '15-sync-fee-flag-on-the-fee-read-fails',
        { method: 'syncOffers', feeSwitch: '1', feeRead: 'down' },
        () =>
          sync(
            { PROGRAM_MANUAL_FEE_ENABLED: '1' },
            {},
            build({
              feeModel: {
                findOne: () => ({
                  lean: () => Promise.reject(new Error('mongo down')),
                }),
              },
            }),
          ),
        () => reseedOffers([flagged()]),
      );
      await replay(
        '16-sync-fee-flag-on-without-a-fee-model',
        { method: 'syncOffers', feeSwitch: '1', feeModel: 'not wired' },
        () =>
          sync(
            { PROGRAM_MANUAL_FEE_ENABLED: '1' },
            {},
            build({ feeModel: undefined }),
          ),
        () => reseedOffers([flagged()]),
      );
      activityFails = true;
      await replay(
        '17-sync-fee-flag-on-the-activity-write-fails',
        { method: 'syncOffers', feeSwitch: '1', note: 'activity rejects' },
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
        { method: 'syncOffers', guard: '1', stored: 'THB, max_cap 500' },
        () => sync({ [GUARD]: '1' }),
        () => reseedOffers([capped()]),
      );
      await replay(
        '19-guard-on-the-same-change-again-is-not-reported-twice',
        { method: 'syncOffers', guard: '1', note: 'rows kept from step 18' },
        () => sync({ [GUARD]: '1' }),
      );
      await replay(
        '20-guard-on-writes-the-partner-currency-to-a-programme-with-no-cap',
        { method: 'syncOffers', guard: '1', stored: 'THB, no cap' },
        () => sync({ [GUARD]: '1' }),
        () => reseedOffers([capped({ max_cap: null })]),
      );
      await replay(
        '21-guard-on-partner-sends-the-same-class-and-clears-a-held-record',
        { method: 'syncOffers', guard: '1', partner: 'THB', held: true },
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
        {
          method: 'syncOffers',
          guard: '1',
          note: 'row deleted after the read',
        },
        async () => {
          const real = offers.updateOne.bind(offers);
          let first = true;
          const spy = jest.spyOn(offers, 'updateOne').mockImplementation(((
            ...args: unknown[]
          ) => {
            if (first) {
              first = false;
              return offers.collection
                .deleteMany({})
                .then(() => (real as (...a: unknown[]) => unknown)(...args));
            }
            return (real as (...a: unknown[]) => unknown)(...args);
          }) as never);
          try {
            return await sync({ [GUARD]: '1' });
          } finally {
            spy.mockRestore();
          }
        },
        () => reseedOffers([capped()]),
      );
      await replay(
        '23-guard-on-a-campaign-not-stored-is-inserted-with-its-currency',
        { method: 'syncOffers', guard: '1', stored: 'none' },
        () => sync({ [GUARD]: '1' }),
        () => reseedOffers([]),
      );
      await replay(
        '24-guard-dry-run-writes-the-partner-currency-and-records-the-caps-currency',
        { method: 'syncOffers', guard: 'dry-run' },
        () => sync({ [GUARD]: 'dry-run' }),
        () => reseedOffers([capped()]),
      );
      await replay(
        '25-guard-off-clears-a-held-record-when-it-writes-a-currency',
        { method: 'syncOffers', guard: null, held: true },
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
        {
          method: 'syncOffers',
          guard: '1',
          note: 'activity rejects, ops alert answers failed',
        },
        () => sync({ [GUARD]: '1' }),
        () => reseedOffers([capped()]),
      );
      alertAnswer = new Error('alert down');
      await replay(
        '27-guard-on-a-throwing-ops-alert-is-logged-and-released',
        { method: 'syncOffers', guard: '1', note: 'ops alert rejects' },
        () => sync({ [GUARD]: '1' }),
        () => reseedOffers([capped()]),
      );
      await replay(
        '28-guard-on-without-activity-or-ops-alert-wired',
        { method: 'syncOffers', guard: '1', wired: false },
        () => sync({ [GUARD]: '1' }, {}, build({ wired: false })),
        () => reseedOffers([capped()]),
      );
    });

    it('records the sync with both flags on', async () => {
      // The order of the two reads before the upsert: the Manual fee read
      // first, the currency guard read second.
      await seedFee();
      feed = {
        ...emptyFeed(),
        affiliated: [campaign(5401, { currency: 'JPY' })],
      };
      await replay(
        '28b-both-flags-on-read-the-manual-fee-programme-before-the-guard-read',
        { method: 'syncOffers', feeSwitch: '1', guard: '1' },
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
        { method: 'syncOffers', hide: '1' },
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
        { method: 'syncOffers', hide: '1', note: 'no 404' },
        () => sync({ [HIDE]: '1' }),
        () => reseedOffers(seeded()),
      );
      feed = emptyFeed();
      await replay(
        '31-ended-check-skips-an-empty-feed',
        { method: 'syncOffers', hide: '1', feed: 'empty' },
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
        { method: 'syncOffers', hide: '1', note: 'find rejects' },
        async () => {
          const spy = jest.spyOn(offers, 'find').mockImplementationOnce((() => {
            throw new Error('mongo down');
          }) as never);
          try {
            return await sync({ [HIDE]: '1' });
          } finally {
            spy.mockRestore();
          }
        },
        () => reseedOffers(seeded()),
      );
      await replay(
        '33-ended-check-off-by-default',
        { method: 'syncOffers', hide: null, note: 'same feed as step 32' },
        () => sync({}),
        () => reseedOffers(seeded()),
      );
    });

    // ------------------------------------------------------------ the link

    const mint = (
      req: {
        userId: string;
        offerId: number;
        merchantId: number;
        targetUrl: string;
      },
      vars: Record<string, string | null> = {},
    ) => caught(() => withEnv(vars, () => build().createTrackingLink(req)));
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
        { method: 'createTrackingLink', ...base, targetUrl: '' },
        () => mint({ ...base, targetUrl: '' }),
        async () => {
          // The link steps read and write `deeplinks` only. `offers` starts
          // empty here, so a link recording holds no sync leftovers.
          await reseedOffers([]);
          await reseedLinks([]);
        },
      );
      await replay(
        '35-link-refused-for-an-unsafe-landing-page',
        {
          method: 'createTrackingLink',
          ...base,
          targetUrl: 'javascript:alert(1)',
        },
        () => mint({ ...base, targetUrl: 'javascript:alert(1)' }),
      );
      await replay(
        '36-link-refused-for-a-member-id-that-is-not-an-object-id',
        { method: 'createTrackingLink', ...base, userId: 'not-an-object-id' },
        () => mint({ ...base, userId: 'not-an-object-id' }),
      );
    });

    it('records the first issue, reuse and the identity checks', async () => {
      creative = { link: answerWith(6001, USER) };
      await replay(
        '37-link-first-issue-reads-then-creates-the-receipt',
        { method: 'createTrackingLink', ...base },
        () => mint(base),
        () => reseedLinks([]),
      );
      await replay(
        '38-link-reuse-of-the-same-page-appends-a-tap',
        { method: 'createTrackingLink', ...base, note: 'receipt 1 stored' },
        () => mint(base),
        () => reseedLinks([receipt(1)]),
      );
      await replay(
        '39-link-same-identity-with-a-different-stored-page-refuses',
        {
          method: 'createTrackingLink',
          ...base,
          note: 'stored page is the other one',
        },
        () => mint(base),
        () => reseedLinks([receipt(2, { page: PAGE_B })]),
      );
      await replay(
        '40-link-same-identity-with-no-stored-page-refuses',
        { method: 'createTrackingLink', ...base, note: 'stored page absent' },
        () => mint(base),
        () => reseedLinks([receipt(3, { page: null })]),
      );
      await replay(
        '41-link-another-member-gets-a-receipt-of-their-own',
        { method: 'createTrackingLink', ...base, userId: OTHER },
        () => {
          creative = { link: answerWith(6001, OTHER) };
          return mint({ ...base, userId: OTHER });
        },
        () => reseedLinks([receipt(4)]),
      );
      await replay(
        '42-link-another-shop-gets-a-receipt-of-its-own',
        {
          method: 'createTrackingLink',
          ...base,
          offerId: 6002,
          merchantId: 6003,
        },
        () => {
          creative = { link: answerWith(6002, USER) };
          return mint({ ...base, offerId: 6002, merchantId: 6003 });
        },
        () => reseedLinks([receipt(5)]),
      );
      await replay(
        '43-link-another-page-of-the-same-shop-gets-a-receipt-of-its-own',
        { method: 'createTrackingLink', ...base, targetUrl: PAGE_B },
        () => {
          creative = { link: answerWith(6001, USER) };
          return mint({ ...base, targetUrl: PAGE_B });
        },
        () => reseedLinks([receipt(6)]),
      );
      await replay(
        '44-link-receipt-of-another-network-is-not-reused',
        {
          method: 'createTrackingLink',
          ...base,
          note: 'stored source involve',
        },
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
        { method: 'createTrackingLink', ...base, partner: 'no affiliateLink' },
        () => {
          creative = { link: null };
          return mint(base);
        },
        () => reseedLinks([]),
      );
      await replay(
        '46-link-partner-creative-call-fails',
        { method: 'createTrackingLink', ...base, partner: 'post 500' },
        () => {
          creative = { link: null, failStatus: 500 };
          return mint(base);
        },
      );
      await replay(
        '47-link-provisioning-is-refused',
        { method: 'createTrackingLink', ...base, partner: 'auth 401' },
        async () => {
          feed = { ...emptyFeed(), auth: 'rejected' };
          creative = { link: answerWith(6001, USER) };
          try {
            return await mint(base);
          } finally {
            feed = emptyFeed();
          }
        },
      );
      await replay(
        '48-link-create-fails',
        { method: 'createTrackingLink', ...base, note: 'create rejects' },
        async () => {
          creative = { link: answerWith(6001, USER) };
          const spy = jest
            .spyOn(deeplinks, 'create')
            .mockImplementationOnce((() =>
              Promise.reject(new Error('mongo down'))) as never);
          try {
            return await mint(base);
          } finally {
            spy.mockRestore();
          }
        },
      );
      await replay(
        '49-link-create-meets-the-unique-index-after-a-second-request-won',
        {
          method: 'createTrackingLink',
          ...base,
          note: 'a competing insert (test) lands while the partner call is open; the identity index exists',
        },
        async () => {
          const rival = receipt(8, {
            deeplink: 'https://go.example.test/rival',
          });
          creative = {
            link: answerWith(6001, USER),
            during: async () => {
              await deeplinks.collection.insertOne(rival as never);
            },
          };
          try {
            return await mint(base);
          } finally {
            creative = { link: null };
            await deeplinks.collection.dropIndex('identity_race_probe');
          }
        },
        async () => {
          await reseedLinks([]);
          await deeplinks.collection.createIndex(
            {
              source: 1,
              user_id: 1,
              offer_id: 1,
              merchant_id: 1,
              destination_hash: 1,
            },
            {
              name: 'identity_race_probe',
              unique: true,
              partialFilterExpression: {
                destination_hash: { $type: 'string' },
                source: { $type: 'string' },
              },
            },
          );
        },
      );
      await replay(
        '50-link-tap-append-rejects-and-the-click-out-still-answers',
        { method: 'createTrackingLink', ...base, note: 'tap write rejects' },
        () => {
          tapFault = 'reject';
          return mint(base);
        },
        () => reseedLinks([receipt(9)]),
      );
      await replay(
        '51-link-tap-append-throws-at-once-and-the-click-out-still-answers',
        { method: 'createTrackingLink', ...base, note: 'tap write throws' },
        () => {
          tapFault = 'throw';
          return mint(base);
        },
        () => reseedLinks([receipt(10)]),
      );
    });

    // ------------------------------------------------------- the cached link

    const cached = async (
      req: {
        userId: string;
        offerId: number;
        merchantId: number;
        targetUrl?: string;
      },
      tap: boolean,
    ) =>
      caught(async () => {
        const found = await build().readCachedDestinationLink(req);
        if (found?.recordTap && tap) found.recordTap();
        return found
          ? { deeplink: found.deeplink, hasRecordTap: Boolean(found.recordTap) }
          : null;
      });

    it('keeps the tap-append wrapper transparent: await and exec each run one update', async () => {
      const wrapper = tapAppends(
        () => deeplinks,
        () => null,
      );
      const log = commandLog(() => connection, ['deeplinks']);
      await reseedLinks([receipt(20)]);
      const push = () =>
        (deeplinks as unknown as Model<Row>).updateOne(
          { _id: linkOid(20) },
          { $push: { click_date: new Date() } },
        ) as unknown as PromiseLike<unknown> & { exec: () => Promise<unknown> };
      await wrapper.begin();
      await log.begin();
      await push();
      const viaExec = push();
      await viaExec.exec();
      await viaExec.exec();
      const counted = await wrapper.end();
      const updates = (await log.end()) as unknown[];
      expect(counted).toBe(2);
      expect(updates).toHaveLength(2);
      const row = (await deeplinks.collection.findOne({
        _id: linkOid(20),
      })) as unknown as Row;
      expect(row.click_date).toHaveLength(3);
    });

    it('records the cached link read and its tap', async () => {
      const ask = { userId: USER, offerId: 6001, merchantId: 6001 };
      await replay(
        '52-cached-without-a-page-answers-nothing-and-reads-nothing',
        { method: 'readCachedDestinationLink', ...ask },
        () => cached(ask, true),
        () => reseedLinks([receipt(11)]),
      );
      await replay(
        '53-cached-for-a-member-id-that-is-not-an-object-id',
        {
          method: 'readCachedDestinationLink',
          ...ask,
          userId: 'nope',
          targetUrl: PAGE,
        },
        () => cached({ ...ask, userId: 'nope', targetUrl: PAGE }, true),
      );
      await replay(
        '54-cached-hit-is-read-only-until-the-tap-is-recorded',
        {
          method: 'readCachedDestinationLink',
          ...ask,
          targetUrl: PAGE,
          tap: false,
        },
        () => cached({ ...ask, targetUrl: PAGE }, false),
      );
      await replay(
        '55-cached-hit-then-recordTap-appends-a-tap',
        {
          method: 'readCachedDestinationLink',
          ...ask,
          targetUrl: PAGE,
          tap: true,
        },
        () => cached({ ...ask, targetUrl: PAGE }, true),
      );
      await replay(
        '56-cached-miss-for-another-page',
        {
          method: 'readCachedDestinationLink',
          ...ask,
          targetUrl: PAGE_B,
          tap: true,
        },
        () => cached({ ...ask, targetUrl: PAGE_B }, true),
      );
      await replay(
        '57-cached-different-stored-page-answers-nothing',
        {
          method: 'readCachedDestinationLink',
          ...ask,
          targetUrl: PAGE,
          tap: true,
          note: 'stored page is the other one',
        },
        () => cached({ ...ask, targetUrl: PAGE }, true),
        () => reseedLinks([receipt(12, { page: PAGE_B })]),
      );
      await replay(
        '58-cached-tap-append-rejects',
        {
          method: 'readCachedDestinationLink',
          ...ask,
          targetUrl: PAGE,
          tap: true,
          note: 'tap write rejects',
        },
        () => {
          tapFault = 'reject';
          return cached({ ...ask, targetUrl: PAGE }, true);
        },
        () => reseedLinks([receipt(13)]),
      );
      await replay(
        '59-cached-read-fails',
        {
          method: 'readCachedDestinationLink',
          ...ask,
          targetUrl: PAGE,
          note: 'findOne rejects',
        },
        async () => {
          const spy = jest
            .spyOn(deeplinks, 'findOne')
            .mockImplementationOnce((() => {
              throw new Error('mongo down');
            }) as never);
          try {
            return await cached({ ...ask, targetUrl: PAGE }, true);
          } finally {
            spy.mockRestore();
          }
        },
      );
    });
  },
);

/** Collects what a stand-in received during one step. */
function collected(into: unknown[]): EffectSource {
  return {
    begin() {
      into.length = 0;
    },
    end() {
      return JSON.parse(JSON.stringify(into.splice(0)));
    },
  };
}

/**
 * Wraps `Deeplink.updateOne` for one step. Each promise the service gets back
 * is kept; `end` waits for all of them and then lets the service's own catch
 * run, so a write the service did not wait for is complete before the other
 * effects are read. The fault makes the write reject, or throw at once, in
 * place of the driver call.
 */
function tapAppends(
  target: () => Model<unknown>,
  fault: () => 'reject' | 'throw' | null,
): EffectSource {
  const pending: Array<Promise<unknown>> = [];
  let spy: jest.SpyInstance | undefined;
  return {
    begin() {
      pending.length = 0;
      spy?.mockRestore();
      const model = target();
      const original = model.updateOne.bind(model) as (
        ...args: unknown[]
      ) => unknown;
      spy = jest.spyOn(model, 'updateOne').mockImplementation(((
        ...args: unknown[]
      ) => {
        const mode = fault();
        if (mode === 'throw') throw new Error('mongo down');
        // ONE promise per call. A Mongoose query runs when it is awaited and
        // throws if it runs twice, so `then` and `exec` both read this one.
        const promise =
          mode === 'reject'
            ? Promise.reject(new Error('mongo down'))
            : Promise.resolve(original(...args));
        pending.push(promise);
        return {
          then: promise.then.bind(promise),
          catch: promise.catch.bind(promise),
          finally: promise.finally.bind(promise),
          exec: () => promise,
        };
      }) as never);
    },
    async end() {
      await Promise.allSettled(pending);
      // The service's catch handler was attached before ours: one more turn
      // of the microtask queue lets its log line land.
      await Promise.resolve();
      await Promise.resolve();
      spy?.mockRestore();
      spy = undefined;
      return pending.splice(0).length;
    },
  };
}

async function rowsOf(
  target: Model<unknown>,
  sort: Record<string, 1 | -1>,
  fixedPrefix: string,
): Promise<unknown[]> {
  const rows = (await target
    .find()
    .sort(sort)
    .lean()
    .exec()) as unknown as Array<Record<string, unknown>>;
  return rows.map((row) => {
    const copy = { ...row };
    const id = String(row._id);
    if (id.startsWith(fixedPrefix)) copy._id = `fixed:${id}`;
    else delete copy._id;
    return copy;
  });
}

function model(
  connection: Connection,
  name: string,
  schema: mongoose.Schema,
): Model<unknown> {
  // connection.model() is typed wider than Model<unknown>.
  return connection.model(name, schema) as never;
}

async function caught(run: () => Promise<unknown>): Promise<unknown> {
  try {
    const value = await run();
    return { ok: true, value: value === undefined ? null : value };
  } catch (error) {
    const code = (error as { code?: unknown })?.code;
    return {
      ok: false,
      name: error instanceof Error ? error.name : 'unknown',
      // A driver message carries the database name, which changes per run.
      message:
        typeof code === 'number'
          ? '(driver message left out)'
          : error instanceof Error
            ? error.message
            : String(error),
      ...(typeof code === 'number' ? { code } : {}),
      ...(error instanceof HttpException
        ? { status: error.getStatus(), response: error.getResponse() }
        : {}),
    };
  }
}

function loggerLines(): EffectSource {
  const lines: unknown[] = [];
  const spies: jest.SpyInstance[] = [];
  return {
    begin() {
      lines.length = 0;
      for (const spy of spies.splice(0)) spy.mockRestore();
      for (const level of ['log', 'warn', 'error'] as const) {
        spies.push(
          jest
            .spyOn(Logger.prototype, level)
            .mockImplementation((message: unknown) => {
              lines.push({ level, message: String(message) });
            }),
        );
      }
    },
    end() {
      for (const spy of spies.splice(0)) spy.mockRestore();
      return lines.splice(0);
    },
  };
}

/**
 * A command as the driver sends it, with each array Mongoose cast to a
 * document array copied into a plain array. `summarizeMongoCommand` maps
 * arrays with `Array.prototype.map`, which a document array replaces.
 */
function plainCommand(value: unknown): unknown {
  if (Array.isArray(value)) return Array.from(value as unknown[], plainCommand);
  if (value instanceof Date) return value;
  if (value && typeof value === 'object') {
    if ((value as { _bsontype?: string })._bsontype) return value;
    const owned = value as { toObject?: () => unknown };
    if (typeof owned.toObject === 'function') {
      return plainCommand(owned.toObject());
    }
    const out: Record<string, unknown> = {};
    for (const [key, inner] of Object.entries(value)) {
      out[key] = plainCommand(inner);
    }
    return out;
  }
  return value;
}

/** Driver commands on `collections` during one step, summarized as the shared log does. */
function commandLog(
  connection: () => Connection,
  collections: readonly string[],
): EffectSource {
  const seen: unknown[] = [];
  const names = new Set(collections);
  type Started = { commandName: string; command: Record<string, unknown> };
  let listener: ((event: Started) => void) | undefined;
  const client = () => connection().getClient();
  return {
    begin() {
      seen.length = 0;
      if (listener) client().off('commandStarted', listener);
      listener = (event) => {
        for (const row of summarizeMongoCommand(
          event.commandName,
          plainCommand(event.command) as Record<string, unknown>,
        )) {
          const collection = (row as { collection?: unknown }).collection;
          if (typeof collection === 'string' && names.has(collection)) {
            seen.push(row);
          }
        }
      };
      client().on('commandStarted', listener);
    },
    end() {
      if (listener) client().off('commandStarted', listener);
      listener = undefined;
      return seen.splice(0);
    },
  };
}
