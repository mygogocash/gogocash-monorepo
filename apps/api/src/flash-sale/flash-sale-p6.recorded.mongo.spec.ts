import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';

import { Types, type Connection } from 'mongoose';
import request from 'supertest';

import { AuthAdminGuard } from 'src/admin/jwt-auth-admin.guard';
import { RolesGuard } from 'src/admin/roles.guard';
import { RateLimitGuard } from 'src/auth/rate-limit.guard';
import { CountriesService } from 'src/countries/countries.service';
import { exact } from 'src/offer/testing/exact-command-log';
import { optionalLocalMongoUri } from 'src/test-support/local-mongo-uri';
import {
  checkEveryStepReplayed,
  jestRunFilter,
} from 'src/test-support/recorded-boot';
import {
  RECORDED_HQ_ADMIN,
  useRecordedApp,
  type EffectSource,
  type RecordedRequest,
} from 'src/test-support/recorded-response';
import { loggerWarningLog } from 'src/test-support/recorded-service-call';

import { FlashSaleModule } from './flash-sale.module';
import { AdminGuardAccountsModule } from 'src/admin/user-admin/admin-guard-accounts.module';

/**
 * #6396 Part 6, recordings only. What the flash-sale routes answer today,
 * on the code before the move, against a real replica set. There is no cron,
 * job handler or event consumer: the entry points are GET /flash-sale/current
 * and the admin CRUD routes.
 *
 * Each step sets the clock, then seeds its own rows, then calls one route.
 * Nothing a previous step wrote is still there, so `jest -t` on one name
 * runs that step alone. A step that changes process.env puts it back before
 * it returns. Driver commands drop lsid, txnNumber, $db and $clusterTime.
 * ObjectIds minted by a step are pinned from that step's own number.
 *
 * Lock `_id` is the market string the schema declares. Campaign, coupon,
 * offer and brand `_id` values are ObjectIds. A list seeds limit + 1 rows
 * and two rows whose starts_at match and whose `_id` does not.
 *
 * Steps 69–71 fail `admin_activity_events` after the campaign write inside
 * the transaction, so the recording shows that write and then
 * `abortTransaction`, and the campaign row is unchanged. Step 75 rejects
 * the in-transaction lock bump (a rev ceiling the provision update still
 * passes) and leaves the campaign unwritten. Steps 76–86 isolate every
 * remaining campaign/lock write and secondary read call site, and steps
 * 87–90 pin overlap-query decoys, market moves, delete scope, and cash/rate/
 * position ordering. Steps 91–92 pin the public window bounds and the
 * equal-start sort on a fresh market. Steps 93–94 pin the stored-market
 * binding on update and delete when the stored row has no market field.
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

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

const TABLES = [
  'flash_sale_campaigns',
  'flash_sale_market_locks',
  'coupons',
  'offers',
  'brands',
  'admin_activity_events',
];

const EXTRA = path.join(
  __dirname,
  '../test-support/recorded/flash-sale-p6/extra',
);
const RECORD_DIR = path.join(
  __dirname,
  '../test-support/recorded/flash-sale-p6',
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

/** The market lock's `_id` is the string the schema declares, not an ObjectId. */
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

const DROPPED_COMMAND_KEYS = new Set([
  'lsid',
  'txnNumber',
  '$db',
  '$clusterTime',
]);

/**
 * `exact` calls `Array.map`. A command that still holds a Mongoose document
 * array uses Mongoose's own `map`, which returns another document array and
 * recurses until the stack overflows, and that overflow becomes the
 * request's 500. Walk by index, and stop if a value contains itself.
 */
function plainExact(value: unknown, stack: Set<object> = new Set()): unknown {
  if (value === undefined) return { $undefined: true };
  if (value instanceof Date) return { $date: value.toISOString() };
  if (value instanceof RegExp) {
    return { $regex: value.source, $flags: value.flags };
  }
  if (typeof value !== 'object' || value === null) return value;
  if (stack.has(value)) return { $circular: true };
  stack.add(value);
  try {
    const bson = value as {
      _bsontype?: string;
      toHexString?: () => string;
      pattern?: string;
      options?: string;
    };
    if (
      bson._bsontype === 'ObjectId' &&
      typeof bson.toHexString === 'function'
    ) {
      return { $oid: bson.toHexString() };
    }
    if (bson._bsontype === 'BSONRegExp') {
      return { $regex: bson.pattern ?? '', $flags: bson.options ?? '' };
    }
    if (typeof bson._bsontype === 'string') {
      return { $bson: bson._bsontype, value: String(value) };
    }
    if (value instanceof Map) {
      const out: Record<string, unknown> = {};
      for (const [key, inner] of value) {
        out[String(key)] = plainExact(inner, stack);
      }
      return out;
    }
    if (Array.isArray(value)) {
      const out: unknown[] = [];
      for (let i = 0; i < value.length; i += 1) {
        out.push(plainExact(value[i], stack));
      }
      return out;
    }
    const doc = value as { $__?: unknown; toObject?: () => unknown };
    if (doc.$__ && typeof doc.toObject === 'function') {
      return plainExact(doc.toObject(), stack);
    }
    const out: Record<string, unknown> = {};
    for (const [key, inner] of Object.entries(value)) {
      out[key] = plainExact(inner, stack);
    }
    return out;
  } finally {
    stack.delete(value);
  }
}

function commandLog(
  connection: () => Connection,
  watched: string[],
): EffectSource {
  const seen: string[] = [];
  const names = new Set(watched);
  let listener:
    | ((event: {
        commandName: string;
        command: Record<string, unknown>;
      }) => void)
    | undefined;
  const client = () => connection().getClient();
  return {
    begin() {
      seen.length = 0;
      if (listener) client().off('commandStarted', listener);
      listener = (event) => {
        const txn =
          event.commandName === 'commitTransaction' ||
          event.commandName === 'abortTransaction';
        const target = event.command[event.commandName];
        if (!txn && (typeof target !== 'string' || !names.has(target))) return;
        const kept: Record<string, unknown> = {};
        for (const [key, value] of Object.entries(event.command)) {
          if (!DROPPED_COMMAND_KEYS.has(key)) kept[key] = value;
        }
        seen.push(
          JSON.stringify({ op: event.commandName, command: plainExact(kept) }),
        );
      };
      client().on('commandStarted', listener);
    },
    end() {
      if (listener) {
        client().off('commandStarted', listener);
        listener = undefined;
      }
      return seen.splice(0);
    },
  };
}

function tableSnapshot(connection: () => Connection): EffectSource {
  const read = async () => {
    const db = connection().db;
    if (!db) throw new Error('no database');
    const names = new Set(
      (await db.listCollections().toArray()).map((entry) => entry.name),
    );
    // A store-failure step hides the real collection behind a view that
    // errors. The snapshot reads the hidden collection, so the view's error
    // is the request's and not the harness's.
    const stored = (name: string) =>
      names.has(`${name}_recorded_src`) ? `${name}_recorded_src` : name;
    const campaigns = await db
      .collection(stored('flash_sale_campaigns'))
      .find({})
      .sort({ _id: 1 })
      .toArray();
    const locks = await db
      .collection(stored('flash_sale_market_locks'))
      .find({})
      .sort({ _id: 1 })
      .toArray();
    const activity = await db
      .collection(stored('admin_activity_events'))
      .find({})
      .sort({ _id: 1 })
      .toArray();
    return exact({ campaigns, locks, activity });
  };
  return {
    begin() {
      return undefined;
    },
    end: () => read(),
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

const replayedExtra = new Set<string>();

function replayExtra(name: string, live: unknown): void {
  replayedExtra.add(`${name}.json`);
  const file = path.join(EXTRA, `${name}.json`);
  const record = process.env.RECORD_RESPONSES === '1';
  if (!existsSync(file)) {
    if (!record) {
      throw new Error(
        `No recording at ${file}. Make it on the unchanged code: RECORD_RESPONSES=1 npm run test:mongo -w gogocash-api -- <this spec>`,
      );
    }
    mkdirSync(EXTRA, { recursive: true });
    writeFileSync(file, `${JSON.stringify(live, null, 2)}\n`, { flag: 'wx' });
    return;
  }
  expect(live).toEqual(JSON.parse(readFileSync(file, 'utf8')));
}

describeLocalMongo(
  'flash-sale routes, recorded before the data-access move (#6396 Part 6)',
  () => {
    jest.setTimeout(180_000);
    let connection: () => Connection = () => {
      throw new Error('recorded app is not started');
    };
    const started = useRecordedApp('flash-sale-p6', baseMongoUri!, {
      modules: [AdminGuardAccountsModule, FlashSaleModule],
      guards: [AuthAdminGuard, RolesGuard, RateLimitGuard],
      user: admin,
      env: { FLASH_SALE_ENABLED: '1', R2_PUBLIC_BASE_URL: undefined },
      mongo: { monitorCommands: true },
      bootstrapWork: [[CountriesService.prototype, 'seedCompiledCountries']],
      effects: {
        commands: commandLog(() => connection(), TABLES),
        warnings: loggerWarningLog(),
        tables: tableSnapshot(() => connection()),
      },
    });
    connection = started.connection;

    beforeEach(() => {
      admin.scope = { kind: 'hq' };
      jest.setSystemTime(NOW);
    });

    afterAll(() => {
      const left = readdirSync(EXTRA).filter(
        (file) => file.endsWith('.json') && !replayedExtra.has(file),
      );
      checkEveryStepReplayed(left, EXTRA, jestRunFilter());
    });

    function db() {
      const database = connection().db;
      if (!database) throw new Error('no database');
      return database;
    }

    function lockTable() {
      return db().collection<{ _id: string; rev: number }>(
        'flash_sale_market_locks',
      );
    }

    async function seed(parts: {
      brands?: Row[];
      offers?: Row[];
      coupons?: Row[];
      campaigns?: Row[];
      locks?: Row[];
    }): Promise<void> {
      jest.setSystemTime(NOW);
      const database = db();
      for (const name of TABLES) {
        await database.collection(name).deleteMany({});
      }
      const insert = async (name: string, rows: Row[] | undefined) => {
        if (rows && rows.length > 0) {
          await database.collection(name).insertMany(rows);
        }
      };
      await insert('brands', parts.brands);
      await insert('offers', parts.offers);
      await insert('coupons', parts.coupons);
      await insert('flash_sale_campaigns', parts.campaigns);
      await insert('flash_sale_market_locks', parts.locks);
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
      const parsed = JSON.parse(readFileSync(file, 'utf8')) as {
        response: { body: Row };
        effects: {
          tables: { campaigns: Row[]; locks: Row[]; activity: Row[] };
        };
      };
      return parsed as unknown as Row;
    }

    async function withFailingCollection(
      name: string,
      run: () => Promise<void>,
    ): Promise<void> {
      const database = db();
      const src = `${name}_recorded_src`;
      const present = new Set(
        (await database.listCollections().toArray()).map((entry) => entry.name),
      );
      if (present.has(src)) await database.collection(src).drop();
      if (!present.has(name)) await database.createCollection(name);
      await database.collection(name).rename(src);
      await database.createCollection(name, {
        viewOn: src,
        pipeline: [{ $project: { failed: { $divide: [1, 0] } } }],
      });
      try {
        await run();
      } finally {
        await database.collection(name).drop();
        await database.collection(src).rename(name);
      }
    }

    /**
     * The provision update leaves an existing lock's rev alone. A ceiling of
     * that rev lets provision commit and rejects the in-transaction `$inc`.
     */
    async function withLockRevCeiling(
      maxRev: number,
      run: () => Promise<void>,
    ): Promise<void> {
      const database = db();
      await database.command({
        collMod: 'flash_sale_market_locks',
        validator: {
          $jsonSchema: {
            bsonType: 'object',
            properties: { rev: { maximum: maxRev } },
          },
        },
        validationLevel: 'strict',
        validationAction: 'error',
      });
      try {
        await run();
      } finally {
        await database.command({
          collMod: 'flash_sale_market_locks',
          validator: {},
          validationLevel: 'off',
        });
      }
    }

    /**
     * Refuses writes to `collection` that match `refused` via a MongoDB
     * validation rule, so preceding reads and lock updates still run before
     * the targeted insert/update fails inside the transaction.
     */
    async function withRefusedWrites(
      collection: string,
      refused: Row,
      run: () => Promise<void>,
    ): Promise<void> {
      const database = db();
      await database.command({
        collMod: collection,
        validator: { $nor: [refused] },
        validationLevel: 'strict',
        validationAction: 'error',
      });
      try {
        await run();
      } finally {
        await database.command({
          collMod: collection,
          validator: {},
          validationLevel: 'off',
        });
      }
    }

    /**
     * Fails the `nth` call of `method` on `connection().collection(name)`
     * without affecting earlier reads on the same collection (e.g. `findById`
     * before `deleteOne`).
     */
    async function withFailingCollectionMethod(
      name: string,
      method: string,
      nth: number,
      run: () => Promise<void>,
    ): Promise<void> {
      const target = connection().collection(name) as unknown as Record<
        string,
        (...args: unknown[]) => unknown
      >;
      const original = target[method].bind(target);
      let calls = 0;
      const spy = jest
        .spyOn(target, method)
        .mockImplementation((...args: unknown[]) => {
          calls += 1;
          if (calls === nth) return Promise.reject(new Error('mongo down'));
          return original(...args);
        });
      try {
        await run();
      } finally {
        spy.mockRestore();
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

    it('01-public-flag-unset-is-off', async () => {
      await withEnv({ FLASH_SALE_ENABLED: null }, async () => {
        pinObjectIds(1);
        await seedLive('TH', GOOD_ITEMS);
        await started.replay('01-public-flag-unset-is-off', current(''));
      });
      expect(process.env.FLASH_SALE_ENABLED).toBe('1');
      (process.env as Record<string, unknown>).__FLASH_SALE_ENV_PROBE = 42;
      expect(process.env.__FLASH_SALE_ENV_PROBE).toBe('42');
      delete process.env.__FLASH_SALE_ENV_PROBE;
    });

    it('02-public-flag-true-is-off', () =>
      withEnv({ FLASH_SALE_ENABLED: 'true' }, async () => {
        pinObjectIds(2);
        await seedLive('TH', GOOD_ITEMS);
        await started.replay('02-public-flag-true-is-off', current(''));
      }));

    it('03-public-flag-blank-is-off', () =>
      withEnv({ FLASH_SALE_ENABLED: '' }, async () => {
        pinObjectIds(3);
        await seedLive('TH', GOOD_ITEMS);
        await started.replay('03-public-flag-blank-is-off', current(''));
      }));

    it('04-public-invalid-country-skips-the-query', async () => {
      pinObjectIds(4);
      await seedLive('TH', GOOD_ITEMS);
      await started.replay(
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
      await started.replay(
        '05-public-live-picks-the-earliest-and-drops-decoys',
        current('?country=PT'),
      );
      const saved = await savedBody(
        '05-public-live-picks-the-earliest-and-drops-decoys',
      );
      const body = (saved.response as { body: Row }).body;
      expect(body.status).toBe('live');
      expect((body.campaign as Row).title).toBe('Earliest');
    });

    it('06-public-cache-hit-sends-no-query', async () => {
      pinObjectIds(6);
      await seedLive('MY', GOOD_ITEMS);
      await request(started.server() as never).get(
        '/flash-sale/current?country=MY',
      );
      await started.replay(
        '06-public-cache-hit-sends-no-query',
        current('?country=MY'),
      );
    });

    it('07-public-blank-country-is-thailand', async () => {
      pinObjectIds(7);
      await seedLive('TH', GOOD_ITEMS);
      await started.replay('07-public-blank-country-is-thailand', current(''));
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
      await started.replay(
        '08-public-upcoming-skips-items',
        current('?country=VN'),
      );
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
      await started.replay('09-public-ended-is-none', current('?country=ID'));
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
            {
              enabled: false,
            },
          ),
        ],
      });
      await started.replay(
        '10-public-disabled-is-none',
        current('?country=KH'),
      );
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
      await started.replay('11-public-too-far-is-none', current('?country=MM'));
    });

    it('12-public-missing-market-is-none', async () => {
      pinObjectIds(12);
      await seedLive('TH', GOOD_ITEMS);
      await started.replay(
        '12-public-missing-market-is-none',
        current('?country=SG'),
      );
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
      await started.replay(
        '13-public-blank-title-is-none',
        current('?country=JP'),
      );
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
      await started.replay(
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
      await started.replay(
        '15-public-archived-coupon-warns',
        current('?country=PH'),
      );
    });

    it('16-public-empty-items-warns', async () => {
      pinObjectIds(16);
      const base = catalog();
      await seed({
        ...base,
        campaigns: [liveCampaign('TW', 'Empty', [])],
      });
      await started.replay(
        '16-public-empty-items-warns',
        current('?country=TW'),
      );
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
        await started.replay(gate.name, current(`?country=${gate.market}`));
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
        await started.replay(gate.name, current(`?country=${gate.market}`));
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
      await started.replay(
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
      await started.replay(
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
      await started.replay(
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
      await started.replay(
        '33-public-http-logo-is-dropped',
        current('?country=CH'),
      );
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
      await started.replay(
        '34-public-two-coupons-one-per-id',
        current('?country=IE'),
      );
    });

    it('35-public-store-failure', async () => {
      pinObjectIds(35);
      await seedLive('PL', GOOD_ITEMS);
      await withFailingCollection('flash_sale_campaigns', () =>
        started.replay('35-public-store-failure', current('?country=PL')),
      );
    });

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
      const later = campaigns.indexOf(
        `Row ${String(LIST_LIMIT + 1).padStart(3, '0')}`,
      );
      const earlier = campaigns.indexOf(
        `Row ${String(LIST_LIMIT).padStart(3, '0')}`,
      );
      expect(later).toBeGreaterThanOrEqual(0);
      expect(earlier).toBeGreaterThan(later);
    }

    it('36-admin-list-stops-at-the-limit', async () => {
      pinObjectIds(36);
      await seed({ campaigns: listCampaigns(LIST_LIMIT + 1, 'TH') });
      await started.replay('36-admin-list-stops-at-the-limit', list());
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
      await started.replay(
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
      await started.replay(
        '38-admin-list-invalid-market',
        list('?market=Thailand'),
      );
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
        await started.replay(
          '39-admin-list-country-scope-stops-at-the-limit',
          list(),
        );
        await assertList(
          '39-admin-list-country-scope-stops-at-the-limit',
          ['Row 201', 'Row 200'],
          ['Row 001', 'Outside'],
        );
      }));

    it('40-admin-list-country-scope-other-market', () =>
      withScope({ kind: 'country', countryCodes: ['TH'] }, async () => {
        pinObjectIds(40);
        await seed({
          campaigns: [
            campaignRow(CAMPAIGN, 'VN', 'Vietnam', LIVE_START, LIVE_END, []),
          ],
        });
        await started.replay(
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
        await started.replay('41-admin-list-empty-country-scope', list());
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
        await started.replay(
          '42-admin-list-region-scope-one-row-per-country',
          list(),
        );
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
        await started.replay('43-admin-list-while-the-flag-is-off', list());
      }));

    it('44-admin-list-store-failure', async () => {
      pinObjectIds(44);
      await seed({
        campaigns: [
          campaignRow(CAMPAIGN, 'TH', 'Listed', LIVE_START, LIVE_END, []),
        ],
      });
      await withFailingCollection('flash_sale_campaigns', () =>
        started.replay('44-admin-list-store-failure', list()),
      );
    });

    it('45-admin-create-invalid-body', async () => {
      pinObjectIds(45);
      await seed(catalog());
      await started.replay(
        '45-admin-create-invalid-body',
        create({ market: 'SG', title: 'bad\ntitle' }),
      );
    });

    it('46-admin-create-unregistered-market', async () => {
      pinObjectIds(46);
      await seed(catalog());
      await started.replay(
        '46-admin-create-unregistered-market',
        create(campaignBody({ market: 'ZZ' })),
      );
    });

    it('47-admin-create-missing-coupon', async () => {
      pinObjectIds(47);
      await seed(catalog());
      await started.replay(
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
      await started.replay(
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
      await started.replay(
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
      await started.replay(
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
      await started.replay(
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
      await started.replay(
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
      await started.replay(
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
      await started.replay(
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
      await started.replay(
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
      await started.replay(
        '56-admin-create-invalid-appearance',
        create(campaignBody({ appearance: { preset: 'nope' } })),
      );
    });

    it('57-admin-create-country-scope-forbidden', () =>
      withScope({ kind: 'country', countryCodes: ['TH'] }, async () => {
        pinObjectIds(57);
        await seed(catalog());
        await started.replay(
          '57-admin-create-country-scope-forbidden',
          create(campaignBody({ market: 'TH', title: 'Country team' })),
        );
      }));

    it('58-admin-create-region-outside-market', () =>
      withScope({ kind: 'region', regionIds: ['sea'] }, async () => {
        pinObjectIds(58);
        await seed(catalog());
        await started.replay(
          '58-admin-create-region-outside-market',
          create(
            campaignBody({ market: 'BN', title: 'Brunei', enabled: false }),
          ),
        );
      }));

    it('59-admin-create-disabled-does-not-touch-the-lock', async () => {
      pinObjectIds(59);
      await seed({
        ...catalog(),
        locks: [lockRow('ZZ', 7)],
      });
      await started.replay(
        '59-admin-create-disabled-does-not-touch-the-lock',
        create(
          campaignBody({
            market: 'LA',
            title: 'Disabled Laos',
            enabled: false,
          }),
        ),
      );
      expect(await lockTable().findOne({ _id: 'ZZ' })).toMatchObject({
        rev: 7,
      });
      expect(await lockTable().findOne({ _id: 'LA' })).toBeNull();
      expect(
        await db()
          .collection('flash_sale_campaigns')
          .findOne({ title: 'Disabled Laos' }),
      ).toBeTruthy();
    });

    it('60-admin-create-enabled-commits', async () => {
      pinObjectIds(60);
      await seed({ ...catalog(), locks: [lockRow('ZZ', 7)] });
      await started.replay(
        '60-admin-create-enabled-commits',
        create(campaignBody({ market: 'SG', title: 'Payday Singapore' })),
      );
      const saved = await db().collection('flash_sale_campaigns').findOne({
        title: 'Payday Singapore',
      });
      expect(saved).toBeTruthy();
      expect(await lockTable().findOne({ _id: 'SG' })).toMatchObject({
        rev: 1,
      });
      expect(await lockTable().findOne({ _id: 'ZZ' })).toMatchObject({
        rev: 7,
      });
      expect(
        await db().collection('admin_activity_events').countDocuments({
          action: 'flash_sale.created',
        }),
      ).toBe(1);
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
      await started.replay(
        '61-admin-create-overlap-aborts',
        create(campaignBody({ market: 'SG', title: 'Overlap Singapore' })),
      );
      expect(
        await db()
          .collection('flash_sale_campaigns')
          .findOne({ title: 'Overlap Singapore' }),
      ).toBeNull();
      expect(
        await db()
          .collection('flash_sale_campaigns')
          .findOne({ title: 'Already There' }),
      ).toBeTruthy();
      expect(await lockTable().findOne({ _id: 'SG' })).toMatchObject({
        rev: 1,
      });
      expect(
        await db().collection('admin_activity_events').countDocuments({}),
      ).toBe(0);
    });

    it('62-admin-update-invalid-id', async () => {
      pinObjectIds(62);
      await seed(catalog());
      await started.replay(
        '62-admin-update-invalid-id',
        update('not-an-id', campaignBody()),
      );
    });

    it('63-admin-update-missing', async () => {
      pinObjectIds(63);
      await seed({ ...catalog(), locks: [lockRow('ZZ', 7)] });
      await started.replay(
        '63-admin-update-missing',
        update(hex('64ee', 1), campaignBody({ title: 'Missing' })),
      );
      expect(await lockTable().findOne({ _id: 'ZZ' })).toMatchObject({
        rev: 7,
      });
      expect(
        await db().collection('admin_activity_events').countDocuments({}),
      ).toBe(0);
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
      await started.replay(
        '64-admin-update-found',
        update(
          CAMPAIGN,
          campaignBody({ market: 'SG', title: 'Payday Singapore renamed' }),
        ),
      );
      expect(
        await db()
          .collection('flash_sale_campaigns')
          .findOne({ _id: oid(CAMPAIGN) }),
      ).toMatchObject({ title: 'Payday Singapore renamed' });
      expect(
        await db().collection('admin_activity_events').countDocuments({
          action: 'flash_sale.updated',
        }),
      ).toBe(1);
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
      await started.replay(
        '65-admin-update-overlap-aborts',
        update(
          CAMPAIGN_B,
          campaignBody({ market: 'SG', title: 'Moved Onto Keep' }),
        ),
      );
      expect(
        await db()
          .collection('flash_sale_campaigns')
          .findOne({ _id: oid(CAMPAIGN_B) }),
      ).toMatchObject({ title: 'Other' });
      expect(
        await db().collection('admin_activity_events').countDocuments({}),
      ).toBe(0);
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
      await started.replay(
        '66-admin-update-disabled-does-not-bump-the-lock',
        update(
          CAMPAIGN,
          campaignBody({ market: 'SG', title: 'Now Disabled', enabled: false }),
        ),
      );
      expect(await lockTable().findOne({ _id: 'SG' })).toMatchObject({
        rev: 4,
      });
      expect(
        await db()
          .collection('flash_sale_campaigns')
          .findOne({ _id: oid(CAMPAIGN) }),
      ).toMatchObject({ title: 'Now Disabled', enabled: false });
    });

    it('67-admin-delete-missing', async () => {
      pinObjectIds(67);
      await seed(catalog());
      await started.replay('67-admin-delete-missing', remove(hex('64ee', 1)));
      expect(
        await db().collection('admin_activity_events').countDocuments({}),
      ).toBe(0);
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
      await started.replay('68-admin-delete-found', remove(CAMPAIGN));
      expect(
        await db()
          .collection('flash_sale_campaigns')
          .findOne({ _id: oid(CAMPAIGN) }),
      ).toBeNull();
      expect(
        await db().collection('admin_activity_events').countDocuments({
          action: 'flash_sale.deleted',
        }),
      ).toBe(1);
    });

    it('69-admin-create-store-failure', async () => {
      pinObjectIds(69);
      await seed({ ...catalog(), locks: [lockRow('KH', 7)] });
      await withFailingCollection('admin_activity_events', () =>
        started.replay(
          '69-admin-create-store-failure',
          create(campaignBody({ market: 'KH', title: 'Store down' })),
        ),
      );
      expect(
        await db()
          .collection('flash_sale_campaigns')
          .findOne({ title: 'Store down' }),
      ).toBeNull();
      expect(
        await db().collection('admin_activity_events').countDocuments({}),
      ).toBe(0);
      expect(await lockTable().findOne({ _id: 'KH' })).toMatchObject({
        rev: 7,
      });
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
      await withFailingCollection('admin_activity_events', () =>
        started.replay(
          '70-admin-update-store-failure',
          update(CAMPAIGN, campaignBody({ market: 'TH', title: 'Down' })),
        ),
      );
      expect(
        await db()
          .collection('flash_sale_campaigns')
          .findOne({ title: 'Stays' }),
      ).toBeTruthy();
      expect(
        await db().collection('admin_activity_events').countDocuments({}),
      ).toBe(0);
      expect(await lockTable().findOne({ _id: 'TH' })).toMatchObject({
        rev: 7,
      });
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
      await withFailingCollection('admin_activity_events', () =>
        started.replay('71-admin-delete-store-failure', remove(CAMPAIGN)),
      );
      expect(
        await db()
          .collection('flash_sale_campaigns')
          .findOne({ title: 'Stays' }),
      ).toBeTruthy();
      expect(
        await db().collection('admin_activity_events').countDocuments({}),
      ).toBe(0);
    });

    it('72-admin-create-region-scope-commits', () =>
      withScope({ kind: 'region', regionIds: ['sea'] }, async () => {
        pinObjectIds(72);
        await seed({ ...catalog(), locks: [lockRow('ZZ', 7)] });
        await started.replay(
          '72-admin-create-region-scope-commits',
          create(
            campaignBody({
              market: 'VN',
              title: 'Region Vietnam',
              enabled: false,
            }),
          ),
        );
        expect(
          await db()
            .collection('flash_sale_campaigns')
            .findOne({ title: 'Region Vietnam' }),
        ).toBeTruthy();
        expect(await lockTable().findOne({ _id: 'VN' })).toBeNull();
      }));

    it('73-indexes', async () => {
      const campaigns = await db().collection('flash_sale_campaigns').indexes();
      const locks = await lockTable().indexes();
      expect(campaigns.map((index) => index.name)).toEqual(
        expect.arrayContaining(['_id_', 'flash_sale_market_window']),
      );
      expect(locks.map((index) => index.name)).toContain('_id_');
      const lockId = locks.find((index) => index.name === '_id_');
      expect(lockId?.key).toEqual({ _id: 1 });
      replayExtra('73-indexes', exact({ campaigns, locks }));
    });

    it('74-two-saves-at-once-one-wins', async () => {
      pinObjectIds(74);
      await seed({ ...catalog(), locks: [lockRow('ZZ', 7)] });
      const server = started.server();
      const [a, b] = await Promise.all([
        request(server as never)
          .post('/admin/flash-sales')
          .send(campaignBody({ market: 'MM', title: 'Race Left' }) as object),
        request(server as never)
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
      const stored = await db()
        .collection('flash_sale_campaigns')
        .find({ market: 'MM' })
        .toArray();
      const locks = await lockTable()
        .find({ _id: { $in: ['MM', 'ZZ'] } })
        .sort({ _id: 1 })
        .toArray();
      const activity = await db()
        .collection('admin_activity_events')
        .find({ 'metadata.market': 'MM' })
        .toArray();
      const winner = stored.map((row) => row.title);
      const loser = [a, b].find((res) => res.status === 409);
      expect(statuses).toEqual([201, 409]);
      expect(winner).toHaveLength(1);
      expect(['Race Left', 'Race Right']).toContain(winner[0]);
      expect(
        loser !== undefined &&
          typeof winner[0] === 'string' &&
          JSON.stringify(loser.body).includes(winner[0]),
      ).toBe(true);
      expect(locks).toEqual([
        expect.objectContaining({ _id: 'MM', rev: 1 }),
        expect.objectContaining({ _id: 'ZZ', rev: 7 }),
      ]);
      expect(activity.map((row) => row.action)).toEqual(['flash_sale.created']);
      replayExtra('74-two-saves-at-once', {
        statuses: [201, 409],
        storedCount: 1,
        winnerIsOneOfTheTwoTitles: true,
        loserNamesTheWinner: true,
        locks: [
          { _id: 'MM', rev: 1 },
          { _id: 'ZZ', rev: 7 },
        ],
        activityActions: ['flash_sale.created'],
      });
    });

    it('75-admin-create-lock-bump-fails', async () => {
      pinObjectIds(75);
      await seed({ ...catalog(), locks: [lockRow('KH', 7)] });
      await withLockRevCeiling(7, () =>
        started.replay(
          '75-admin-create-lock-bump-fails',
          create(campaignBody({ market: 'KH', title: 'Bump refused' })),
        ),
      );
      expect(
        await db()
          .collection('flash_sale_campaigns')
          .findOne({ title: 'Bump refused' }),
      ).toBeNull();
      expect(
        await db().collection('admin_activity_events').countDocuments({}),
      ).toBe(0);
      expect(await lockTable().findOne({ _id: 'KH' })).toMatchObject({
        rev: 7,
      });
    });

    it('76-admin-create-campaign-write-fails', async () => {
      pinObjectIds(76);
      await seed({ ...catalog(), locks: [lockRow('KH', 7)] });
      await withRefusedWrites(
        'flash_sale_campaigns',
        { title: 'Create Refused' },
        () =>
          started.replay(
            '76-admin-create-campaign-write-fails',
            create(campaignBody({ market: 'KH', title: 'Create Refused' })),
          ),
      );
      expect(
        await db()
          .collection('flash_sale_campaigns')
          .findOne({ title: 'Create Refused' }),
      ).toBeNull();
      expect(
        await db().collection('admin_activity_events').countDocuments({}),
      ).toBe(0);
      expect(await lockTable().findOne({ _id: 'KH' })).toMatchObject({
        rev: 7,
      });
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
      await withRefusedWrites(
        'flash_sale_campaigns',
        { title: 'Update Refused' },
        () =>
          started.replay(
            '77-admin-update-campaign-write-fails',
            update(
              CAMPAIGN,
              campaignBody({ market: 'TH', title: 'Update Refused' }),
            ),
          ),
      );
      expect(
        await db()
          .collection('flash_sale_campaigns')
          .findOne({ _id: oid(CAMPAIGN) }),
      ).toMatchObject({ title: 'Stays' });
      expect(
        await db().collection('admin_activity_events').countDocuments({}),
      ).toBe(0);
      expect(await lockTable().findOne({ _id: 'TH' })).toMatchObject({
        rev: 7,
      });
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
      await withFailingCollectionMethod(
        'flash_sale_campaigns',
        'deleteOne',
        1,
        () =>
          started.replay(
            '78-admin-delete-campaign-write-fails',
            remove(CAMPAIGN),
          ),
      );
      expect(
        await db()
          .collection('flash_sale_campaigns')
          .findOne({ _id: oid(CAMPAIGN) }),
      ).toMatchObject({ title: 'Stays' });
      expect(
        await db().collection('admin_activity_events').countDocuments({}),
      ).toBe(0);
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
      await withFailingCollection('flash_sale_campaigns', () =>
        started.replay('79-admin-delete-find-fails', remove(CAMPAIGN)),
      );
      expect(
        await db()
          .collection('flash_sale_campaigns')
          .findOne({ _id: oid(CAMPAIGN) }),
      ).toMatchObject({ title: 'Stays' });
      expect(
        await db().collection('admin_activity_events').countDocuments({}),
      ).toBe(0);
    });

    it('80-admin-create-overlap-read-fails', async () => {
      pinObjectIds(80);
      await seed({ ...catalog(), locks: [lockRow('KH', 7)] });
      await withFailingCollection('flash_sale_campaigns', () =>
        started.replay(
          '80-admin-create-overlap-read-fails',
          create(campaignBody({ market: 'KH', title: 'Overlap read down' })),
        ),
      );
      expect(
        await db()
          .collection('flash_sale_campaigns')
          .findOne({ title: 'Overlap read down' }),
      ).toBeNull();
      expect(
        await db().collection('admin_activity_events').countDocuments({}),
      ).toBe(0);
      expect(await lockTable().findOne({ _id: 'KH' })).toMatchObject({
        rev: 7,
      });
    });

    it('81-admin-create-lock-provision-fails', async () => {
      pinObjectIds(81);
      await seed({ ...catalog(), locks: [lockRow('KH', 7)] });
      await withFailingCollection('flash_sale_market_locks', () =>
        started.replay(
          '81-admin-create-lock-provision-fails',
          create(campaignBody({ market: 'KH', title: 'Provision down' })),
        ),
      );
      expect(
        await db()
          .collection('flash_sale_campaigns')
          .findOne({ title: 'Provision down' }),
      ).toBeNull();
      expect(
        await db().collection('admin_activity_events').countDocuments({}),
      ).toBe(0);
      expect(await lockTable().findOne({ _id: 'KH' })).toMatchObject({
        rev: 7,
      });
    });

    it('82-admin-create-coupon-store-failure', async () => {
      pinObjectIds(82);
      await seed(catalog());
      await withFailingCollection('coupons', () =>
        started.replay(
          '82-admin-create-coupon-store-failure',
          create(campaignBody({ market: 'KH', title: 'Coupon down' })),
        ),
      );
    });

    it('83-admin-create-offer-store-failure', async () => {
      pinObjectIds(83);
      await seed(catalog());
      await withFailingCollection('offers', () =>
        started.replay(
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
      await withFailingCollection('coupons', () =>
        started.replay(
          '84-public-coupon-store-failure',
          current('?country=BG'),
        ),
      );
    });

    it('85-public-offer-store-failure', async () => {
      pinObjectIds(85);
      await seedLive('FI', [{ kind: 'offer', ref: OFFER }]);
      await withFailingCollection('offers', () =>
        started.replay('85-public-offer-store-failure', current('?country=FI')),
      );
    });

    it('86-public-brand-store-failure', async () => {
      pinObjectIds(86);
      await seedLive('NO', [{ kind: 'offer', ref: OFFER }]);
      await withFailingCollection('brands', () =>
        started.replay('86-public-brand-store-failure', current('?country=NO')),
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
      await started.replay(
        '87-admin-create-enabled-ignores-overlap-decoys',
        create(campaignBody({ market: 'SG', title: 'Fits Half Open' })),
      );
      expect(
        await db()
          .collection('flash_sale_campaigns')
          .findOne({ title: 'Fits Half Open' }),
      ).toBeTruthy();
      expect(await lockTable().findOne({ _id: 'SG' })).toMatchObject({
        rev: 2,
      });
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
      await started.replay(
        '88-admin-update-moves-market-and-invalidates',
        update(
          CAMPAIGN,
          campaignBody({ market: 'RO', title: 'Moved To Romania' }),
        ),
      );
      expect(
        await db()
          .collection('flash_sale_campaigns')
          .findOne({ _id: oid(CAMPAIGN) }),
      ).toMatchObject({ market: 'RO', title: 'Moved To Romania' });
      expect(await lockTable().findOne({ _id: 'CZ' })).toMatchObject({
        rev: 1,
      });
      expect(await lockTable().findOne({ _id: 'RO' })).toMatchObject({
        rev: 4,
      });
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
        await started.replay(
          '89-admin-delete-region-outside-market-forbidden',
          remove(CAMPAIGN),
        );
        expect(
          await db()
            .collection('flash_sale_campaigns')
            .findOne({ _id: oid(CAMPAIGN) }),
        ).toMatchObject({ title: 'Brunei Stays' });
      }));

    it('90-public-cash-coupon-rate-cover-and-position-order', async () => {
      pinObjectIds(90);
      await seed({
        brands: [
          brandRow(BRAND, 'Shopee', {
            banner: 'https://media.gogocash.co/brands/shopee-cover.webp',
          }),
        ],
        offers: [
          offerRow(OFFER, 'Shopee', {
            commission_store: 5,
          }),
        ],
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
      await started.replay(
        '90-public-cash-coupon-rate-cover-and-position-order',
        current('?country=HR'),
      );
      const saved = await savedBody(
        '90-public-cash-coupon-rate-cover-and-position-order',
      );
      const items =
        (saved.response as { body: { campaign: { items: Row[] } } }).body
          .campaign.items ?? [];
      expect(items.map((item) => item.kind)).toEqual(['coupon', 'brand']);
      expect(items[0].value).toEqual({
        type: 'cash',
        amountMinor: 5000,
        currency: 'THB',
      });
      expect(items[0].imageUrl).toBe(
        'https://media.gogocash.co/brands/shopee-cover.webp',
      );
      expect(items[1].cashbackRate).toBeTruthy();
    });

    it('91-public-window-bounds-and-sort-tie', async () => {
      pinObjectIds(91);
      const base = catalog();
      // Insert the tied later id before Earliest. Ends Exactly Now and a row
      // with no starts_at are excluded by the window clauses, so only a
      // widened end, a dropped start clause, or a dropped sort changes the
      // answer.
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
      await started.replay(
        '91-public-window-bounds-and-sort-tie',
        current('?country=LT'),
      );
      const saved = await savedBody('91-public-window-bounds-and-sort-tie');
      const body = (saved.response as { body: Row }).body;
      expect(body.status).toBe('live');
      expect((body.campaign as Row).title).toBe('Earliest');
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
      await started.replay(
        '92-public-starts-exactly-at-the-lead',
        current('?country=LV'),
      );
      const saved = await savedBody('92-public-starts-exactly-at-the-lead');
      const body = (saved.response as { body: Row }).body;
      expect(body.status).toBe('upcoming');
      expect((body.campaign as Row).title).toBe('At The Lead');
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
      await started.replay(
        '93-admin-update-unbound-when-market-missing',
        update(
          CAMPAIGN,
          campaignBody({ market: 'TH', title: 'Over No Market' }),
        ),
      );
      expect(
        await db()
          .collection('flash_sale_campaigns')
          .findOne({ _id: oid(CAMPAIGN) }),
      ).toMatchObject({ title: 'Stored Without Market' });
      expect(
        await db().collection('admin_activity_events').countDocuments({
          action: 'flash_sale.updated',
        }),
      ).toBe(0);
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
      await started.replay(
        '94-admin-delete-unbound-when-market-missing',
        remove(CAMPAIGN),
      );
      expect(
        await db()
          .collection('flash_sale_campaigns')
          .findOne({ _id: oid(CAMPAIGN) }),
      ).toMatchObject({ title: 'Stored Without Market' });
      expect(
        await db().collection('admin_activity_events').countDocuments({
          action: 'flash_sale.deleted',
        }),
      ).toBe(0);
    });
  },
);
