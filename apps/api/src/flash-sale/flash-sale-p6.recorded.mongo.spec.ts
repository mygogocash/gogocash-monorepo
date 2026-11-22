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
  RECORDED_HQ_ADMIN,
  useRecordedApp,
  type EffectSource,
  type RecordedRequest,
} from 'src/test-support/recorded-response';
import { loggerWarningLog } from 'src/test-support/recorded-service-call';

import { FlashSaleModule } from './flash-sale.module';

/**
 * #6396 Part 6, recordings only. What the flash-sale routes answer today,
 * on the code before the move, against a real replica set. There is no cron,
 * job handler or event consumer in this module: the entry points are
 * `GET /flash-sale/current` and the admin CRUD routes. The clock is frozen
 * at 12:00 on 15 Nov 2026 in Bangkok. ObjectIds minted during a step are
 * pinned per step (process unique + counter), never by mocking the
 * constructor. Driver commands drop `lsid`, `txnNumber`, `$db` and
 * `$clusterTime` only.
 *
 * `RECORD_RESPONSES=1` writes a missing file and never overwrites one.
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

const NOW = '2026-11-15T05:00:00.000Z';
const LIVE_START = new Date('2026-11-15T04:00:00.000Z');
const LIVE_END = new Date('2026-11-15T08:00:00.000Z');
const UPCOMING_START = new Date('2026-11-15T10:00:00.000Z');
const UPCOMING_END = new Date('2026-11-15T13:00:00.000Z');
const ENDED_START = new Date('2026-11-14T05:00:00.000Z');
const ENDED_END = new Date('2026-11-15T04:00:00.000Z');

const BRAND = '64d000000000000000000001';
const OFFER_SHOPEE = '64b000000000000000000001';
const OFFER_AGODA = '64b000000000000000000003';
const OFFER_MANUAL = '64b000000000000000000004';
const OFFER_VN = '64b000000000000000000005';
const OFFER_DISABLED = '64b000000000000000000006';
const COUPON = '64c000000000000000000001';
const COUPON_ARCHIVED = '64c000000000000000000003';
const COUPON_ORPHAN = '64c000000000000000000004';
const COUPON_VN_PARENT = '64c000000000000000000005';
const COUPON_MANUAL_PARENT = '64c000000000000000000006';
const MISSING = '64eeeeeeeeeeeeeeeeeeeeee';

const CAMPAIGN_TH = '65a000000000000000000001';
const CAMPAIGN_VN = '65a000000000000000000002';
const CAMPAIGN_PH = '65a000000000000000000003';
const CAMPAIGN_ID = '65a000000000000000000004';
const CAMPAIGN_MY = '65a000000000000000000005';
const CAMPAIGN_EMPTY = '65a000000000000000000006';

const WATCHED = [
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

const admin = {
  ...RECORDED_HQ_ADMIN,
  scope: { kind: 'hq' as const } as {
    kind: string;
    countryCodes?: string[];
    regionIds?: string[];
  },
};

function pinObjectIds(step: number): void {
  const objectId = Types.ObjectId as unknown as {
    PROCESS_UNIQUE: Uint8Array;
    index: number;
  };
  objectId.PROCESS_UNIQUE = Uint8Array.from([
    0x46, 0x53, 0x50, 0x36, step & 0xff,
  ]);
  objectId.index = 0;
}

function oid(hex: string): Types.ObjectId {
  return new Types.ObjectId(hex);
}

function offerRow(
  id: string,
  name: string,
  extra: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    _id: oid(id),
    offer_id: 1000 + id.charCodeAt(id.length - 1),
    merchant_id: 2000 + id.charCodeAt(id.length - 1),
    offer_name: name.toLowerCase(),
    offer_name_display: name,
    source: 'involve',
    status: 'approved',
    disabled: false,
    partner_availability: 'available',
    cashback_allowed: true,
    is_global: true,
    brand_id: oid(BRAND),
    logo_desktop: `https://media.gogocash.co/offers/${name.toLowerCase()}.webp`,
    ...extra,
  };
}

function couponRow(
  id: string,
  offerId: string | null,
  extra: Record<string, unknown> = {},
): Record<string, unknown> {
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
  items: { kind: 'coupon' | 'offer'; ref: string; position: number }[],
  extra: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    _id: oid(id),
    market,
    title,
    subtitle: `${title} subtitle`,
    starts_at: starts,
    ends_at: ends,
    enabled: true,
    items: items.map((item) => ({
      kind: item.kind,
      ref_id: oid(item.ref),
      position: item.position,
    })),
    created_by: 'seed-admin',
    updated_by: 'seed-admin',
    createdAt: new Date(NOW),
    updatedAt: new Date(NOW),
    __v: 0,
    ...extra,
  };
}

async function seed(connection: Connection): Promise<void> {
  await connection.collection('brands').insertOne({
    _id: oid(BRAND),
    brand_name: 'Shopee',
    disabled: false,
    logo: 'https://media.gogocash.co/brands/shopee.webp',
  });
  await connection.collection('offers').insertMany([
    offerRow(OFFER_SHOPEE, 'Shopee'),
    offerRow(OFFER_AGODA, 'Agoda'),
    offerRow(OFFER_MANUAL, 'Manual Brand', { source: 'manual' }),
    offerRow(OFFER_VN, 'Vietnam Only', {
      is_global: false,
      countries_iso: ['VN'],
    }),
    offerRow(OFFER_DISABLED, 'Disabled Brand', { disabled: true }),
  ]);
  await connection.collection('coupons').insertMany([
    couponRow(COUPON, OFFER_SHOPEE),
    couponRow(COUPON_ARCHIVED, OFFER_SHOPEE, {
      archived_at: new Date('2026-11-01T00:00:00.000Z'),
    }),
    couponRow(COUPON_ORPHAN, null),
    couponRow(COUPON_VN_PARENT, OFFER_VN),
    couponRow(COUPON_MANUAL_PARENT, OFFER_MANUAL),
  ]);
  const campaigns = connection.collection('flash_sale_campaigns');
  await campaigns.insertMany([
    campaignRow(CAMPAIGN_TH, 'TH', 'Live Thailand', LIVE_START, LIVE_END, [
      { kind: 'coupon', ref: COUPON, position: 0 },
      { kind: 'offer', ref: OFFER_AGODA, position: 1 },
    ]),
    campaignRow(
      CAMPAIGN_VN,
      'VN',
      'Upcoming Vietnam',
      UPCOMING_START,
      UPCOMING_END,
      [{ kind: 'offer', ref: OFFER_AGODA, position: 0 }],
    ),
    campaignRow(
      CAMPAIGN_PH,
      'PH',
      'Live Without Items',
      LIVE_START,
      LIVE_END,
      [{ kind: 'coupon', ref: COUPON_ARCHIVED, position: 0 }],
    ),
    campaignRow(CAMPAIGN_ID, 'ID', 'Already Ended', ENDED_START, ENDED_END, [
      { kind: 'offer', ref: OFFER_AGODA, position: 0 },
    ]),
  ]);
  const legacy = campaignRow(
    CAMPAIGN_MY,
    'MY',
    'Legacy Malaysia',
    LIVE_START,
    LIVE_END,
    [{ kind: 'coupon', ref: COUPON, position: 0 }],
  );
  delete legacy.__v;
  await campaigns.insertOne(legacy);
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
    const out: Record<string, unknown> = {};
    for (const [key, inner] of Object.entries(value)) {
      out[key] = plainExact(inner, stack);
    }
    return out;
  } finally {
    stack.delete(value);
  }
}

function commandLog(connection: () => Connection): EffectSource {
  const seen: string[] = [];
  const names = new Set(WATCHED);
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
    const campaignsName = names.has('flash_sale_campaigns_recorded_src')
      ? 'flash_sale_campaigns_recorded_src'
      : 'flash_sale_campaigns';
    const campaigns = await db
      .collection(campaignsName)
      .find({})
      .sort({ _id: 1 })
      .toArray();
    const locks = await db
      .collection('flash_sale_market_locks')
      .find({})
      .sort({ _id: 1 })
      .toArray();
    const activity = await db
      .collection('admin_activity_events')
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

/** A 3 hour window that ends after the frozen clock, so an enabled save is allowed. */
function campaignBody(
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    market: 'SG',
    title: 'Payday Flash',
    subtitle: 'Three hours only',
    startsAt: '2026-11-15T13:00:00+07:00',
    endsAt: '2026-11-15T16:00:00+07:00',
    enabled: true,
    items: [
      { kind: 'coupon', refId: COUPON },
      { kind: 'offer', refId: OFFER_AGODA },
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
    jest.setTimeout(120_000);
    let connection: () => Connection = () => {
      throw new Error('recorded app is not started');
    };
    let step = 0;
    const started = useRecordedApp('flash-sale-p6', baseMongoUri!, {
      modules: [FlashSaleModule],
      guards: [AuthAdminGuard, RolesGuard, RateLimitGuard],
      user: admin,
      mongo: { monitorCommands: true },
      bootstrapWork: [[CountriesService.prototype, 'seedCompiledCountries']],
      env: { FLASH_SALE_ENABLED: '1', R2_PUBLIC_BASE_URL: undefined },
      effects: {
        commands: commandLog(() => connection()),
        warnings: loggerWarningLog(),
        tables: tableSnapshot(() => connection()),
      },
    });
    connection = started.connection;
    const { replay } = started;

    beforeAll(() => seed(connection()));

    beforeEach(() => {
      step += 1;
      pinObjectIds(step);
      admin.scope = { kind: 'hq' };
      process.env.FLASH_SALE_ENABLED = '1';
    });

    afterAll(() => {
      if (!existsSync(EXTRA)) return;
      const missed = readdirSync(EXTRA).filter(
        (file) => file.endsWith('.json') && !replayedExtra.has(file),
      );
      if (missed.length > 0) {
        throw new Error(
          `flash-sale-p6 extra recordings not replayed: ${missed.join(', ')}`,
        );
      }
    });

    async function withFailingCollection(
      name: string,
      run: () => Promise<void>,
    ): Promise<void> {
      const db = connection().db;
      if (!db) throw new Error('no database');
      const src = `${name}_recorded_src`;
      const present = new Set(
        (await db.listCollections().toArray()).map((entry) => entry.name),
      );
      if (present.has(src)) await db.collection(src).drop();
      await db.collection(name).rename(src);
      await db.createCollection(name, {
        viewOn: src,
        pipeline: [{ $project: { failed: { $divide: [1, 0] } } }],
      });
      try {
        await run();
      } finally {
        await db.collection(name).drop();
        await db.collection(src).rename(name);
      }
    }

    it('01-public-flag-off', async () => {
      delete process.env.FLASH_SALE_ENABLED;
      await replay('01-public-flag-off', current('?country=TH'));
    });

    it('02-public-flag-true-is-off', async () => {
      process.env.FLASH_SALE_ENABLED = 'true';
      await replay('02-public-flag-true-is-off', current('?country=TH'));
    });

    it('03-public-invalid-country', () =>
      replay('03-public-invalid-country', current('?country=Thailand')));

    it('04-public-blank-country-is-thailand-live', () =>
      replay('04-public-blank-country-is-thailand-live', current('')));

    it('05-public-thailand-cache-hit', () =>
      replay('05-public-thailand-cache-hit', current('?country=th')));

    it('06-public-vietnam-upcoming', () =>
      replay('06-public-vietnam-upcoming', current('?country=VN')));

    it('07-public-philippines-live-without-items', () =>
      replay(
        '07-public-philippines-live-without-items',
        current('?country=PH'),
      ));

    it('08-public-indonesia-ended-is-none', () =>
      replay('08-public-indonesia-ended-is-none', current('?country=ID')));

    it('09-public-malaysia-legacy-row-without-version', () =>
      replay(
        '09-public-malaysia-legacy-row-without-version',
        current('?country=MY'),
      ));

    it('10-public-singapore-missing', () =>
      replay('10-public-singapore-missing', current('?country=SG')));

    it('11-public-store-failure', () =>
      withFailingCollection('flash_sale_campaigns', () =>
        replay('11-public-store-failure', current('?country=JP')),
      ));

    it('12-admin-list-found', () => replay('12-admin-list-found', list()));

    it('13-admin-list-one-market', () =>
      replay('13-admin-list-one-market', list('?market=TH')));

    it('14-admin-list-invalid-market', () =>
      replay('14-admin-list-invalid-market', list('?market=Thailand')));

    it('15-admin-list-country-scope', async () => {
      admin.scope = { kind: 'country', countryCodes: ['TH'] };
      await replay('15-admin-list-country-scope', list());
    });

    it('16-admin-list-empty-country-scope', async () => {
      admin.scope = { kind: 'country', countryCodes: [] };
      await replay('16-admin-list-empty-country-scope', list());
    });

    it('17-admin-list-region-scope', async () => {
      admin.scope = { kind: 'region', regionIds: ['sea'] };
      await replay('17-admin-list-region-scope', list('?market=VN'));
    });

    it('18-admin-list-store-failure', () =>
      withFailingCollection('flash_sale_campaigns', () =>
        replay('18-admin-list-store-failure', list('?market=TH')),
      ));

    it('19-admin-create-invalid-body', () =>
      replay(
        '19-admin-create-invalid-body',
        create({ market: 'SG', enabled: true }),
      ));

    it('20-admin-create-unregistered-market', () =>
      replay(
        '20-admin-create-unregistered-market',
        create(campaignBody({ market: 'ZZ' })),
      ));

    it('21-admin-create-missing-coupon', () =>
      replay(
        '21-admin-create-missing-coupon',
        create(
          campaignBody({
            items: [{ kind: 'coupon', refId: MISSING }],
          }),
        ),
      ));

    it('22-admin-create-archived-coupon', () =>
      replay(
        '22-admin-create-archived-coupon',
        create(
          campaignBody({
            items: [{ kind: 'coupon', refId: COUPON_ARCHIVED }],
          }),
        ),
      ));

    it('23-admin-create-orphan-coupon', () =>
      replay(
        '23-admin-create-orphan-coupon',
        create(
          campaignBody({
            items: [{ kind: 'coupon', refId: COUPON_ORPHAN }],
          }),
        ),
      ));

    it('24-admin-create-manual-brand-no-shop', () =>
      replay(
        '24-admin-create-manual-brand-no-shop',
        create(
          campaignBody({
            items: [{ kind: 'offer', refId: OFFER_MANUAL }],
          }),
        ),
      ));

    it('25-admin-create-brand-not-in-market', () =>
      replay(
        '25-admin-create-brand-not-in-market',
        create(
          campaignBody({
            market: 'TH',
            items: [{ kind: 'offer', refId: OFFER_VN }],
          }),
        ),
      ));

    it('26-admin-create-window-too-short', () =>
      replay(
        '26-admin-create-window-too-short',
        create(
          campaignBody({
            startsAt: '2026-11-15T13:00:00+07:00',
            endsAt: '2026-11-15T13:10:00+07:00',
          }),
        ),
      ));

    it('27-admin-create-enabled-already-ended', () =>
      replay(
        '27-admin-create-enabled-already-ended',
        create(
          campaignBody({
            startsAt: '2026-11-14T13:00:00+07:00',
            endsAt: '2026-11-14T16:00:00+07:00',
          }),
        ),
      ));

    it('28-admin-create-disabled-no-lock', () =>
      replay(
        '28-admin-create-disabled-no-lock',
        create(
          campaignBody({
            market: 'LA',
            title: 'Disabled Laos',
            enabled: false,
          }),
        ),
      ));

    it('29-admin-create-enabled-commits', () =>
      replay(
        '29-admin-create-enabled-commits',
        create(campaignBody({ market: 'SG', title: 'Payday Singapore' })),
      ));

    it('30-admin-create-overlap-aborts', () =>
      replay(
        '30-admin-create-overlap-aborts',
        create(
          campaignBody({
            market: 'SG',
            title: 'Overlap Singapore',
            startsAt: '2026-11-15T14:00:00+07:00',
            endsAt: '2026-11-15T17:00:00+07:00',
          }),
        ),
      ));

    it('31-admin-update-invalid-id', () =>
      replay(
        '31-admin-update-invalid-id',
        update('not-an-id', campaignBody({ title: 'Nope' })),
      ));

    it('32-admin-update-missing', () =>
      replay(
        '32-admin-update-missing',
        update(MISSING, campaignBody({ title: 'Missing' })),
      ));

    it('33-admin-update-found', async () => {
      const row = await connection()
        .collection('flash_sale_campaigns')
        .findOne({ market: 'SG', title: 'Payday Singapore' });
      if (!row) throw new Error('seeded Singapore campaign is missing');
      await replay(
        '33-admin-update-found',
        update(
          String(row._id),
          campaignBody({ market: 'SG', title: 'Payday Singapore renamed' }),
        ),
      );
    });

    it('34-admin-delete-missing', () =>
      replay('34-admin-delete-missing', remove(MISSING)));

    it('35-admin-delete-found', async () => {
      const row = await connection()
        .collection('flash_sale_campaigns')
        .findOne({ market: 'SG' });
      if (!row) throw new Error('Singapore campaign is missing');
      await replay('35-admin-delete-found', remove(String(row._id)));
    });

    it('36-admin-create-store-failure', () =>
      withFailingCollection('flash_sale_campaigns', () =>
        replay(
          '36-admin-create-store-failure',
          create(campaignBody({ market: 'KH', title: 'Store down' })),
        ),
      ));

    it('37-admin-update-store-failure', () =>
      withFailingCollection('flash_sale_campaigns', () =>
        replay(
          '37-admin-update-store-failure',
          update(CAMPAIGN_TH, campaignBody({ market: 'TH', title: 'Down' })),
        ),
      ));

    it('38-admin-delete-store-failure', () =>
      withFailingCollection('flash_sale_campaigns', () =>
        replay('38-admin-delete-store-failure', remove(CAMPAIGN_TH)),
      ));

    it('41-admin-list-country-scope-other-market', () => {
      admin.scope = { kind: 'country', countryCodes: ['TH'] };
      return replay(
        '41-admin-list-country-scope-other-market',
        list('?market=VN'),
      );
    });

    it('42-admin-create-country-scope-forbidden', () => {
      admin.scope = { kind: 'country', countryCodes: ['TH'] };
      return replay(
        '42-admin-create-country-scope-forbidden',
        create(campaignBody({ market: 'TH', title: 'Country team' })),
      );
    });

    it('43-admin-create-coupon-brand-not-in-market', () =>
      replay(
        '43-admin-create-coupon-brand-not-in-market',
        create(
          campaignBody({
            market: 'TH',
            title: 'Vietnam coupon',
            items: [{ kind: 'coupon', refId: COUPON_VN_PARENT }],
          }),
        ),
      ));

    it('44-admin-create-coupon-brand-no-shop', () =>
      replay(
        '44-admin-create-coupon-brand-no-shop',
        create(
          campaignBody({
            market: 'TH',
            title: 'Manual coupon',
            items: [{ kind: 'coupon', refId: COUPON_MANUAL_PARENT }],
          }),
        ),
      ));

    it('45-public-empty-items-is-none', async () => {
      await connection()
        .collection('flash_sale_campaigns')
        .insertOne(
          campaignRow(
            CAMPAIGN_EMPTY,
            'TW',
            'Empty Items',
            LIVE_START,
            LIVE_END,
            [],
          ),
        );
      await replay('45-public-empty-items-is-none', current('?country=TW'));
    });

    it('46-admin-create-invalid-appearance', () =>
      replay(
        '46-admin-create-invalid-appearance',
        create(campaignBody({ appearance: { preset: 'nope' } })),
      ));

    it('47-admin-create-region-scope-commits', () => {
      admin.scope = { kind: 'region', regionIds: ['sea'] };
      return replay(
        '47-admin-create-region-scope-commits',
        create(
          campaignBody({
            market: 'VN',
            title: 'Region Vietnam',
            enabled: false,
          }),
        ),
      );
    });

    it('39-indexes', async () => {
      const db = connection();
      const campaigns = await db.collection('flash_sale_campaigns').indexes();
      const locks = await db.collection('flash_sale_market_locks').indexes();
      expect(campaigns.map((index) => index.name)).toEqual(
        expect.arrayContaining(['_id_', 'flash_sale_market_window']),
      );
      expect(locks.map((index) => index.name)).toContain('_id_');
      replayExtra('39-indexes', exact({ campaigns, locks }));
    });

    it('40-two-saves-at-once-one-wins', async () => {
      const server = started.server();
      const left = campaignBody({
        market: 'MM',
        title: 'Race Left',
      });
      const right = campaignBody({
        market: 'MM',
        title: 'Race Right',
        startsAt: '2026-11-15T14:00:00+07:00',
        endsAt: '2026-11-15T17:00:00+07:00',
      });
      const [a, b] = await Promise.all([
        fetchJson(server, left),
        fetchJson(server, right),
      ]);
      const statuses = [a.status, b.status].sort((x, y) => x - y);
      const stored = await connection()
        .collection('flash_sale_campaigns')
        .find({ market: 'MM' })
        .sort({ _id: 1 })
        .toArray();
      const locks = await connection()
        .collection('flash_sale_market_locks')
        .find({ _id: 'MM' })
        .toArray();
      const activity = await connection()
        .collection('admin_activity_events')
        .find({ 'metadata.market': 'MM' })
        .toArray();
      const winner = stored.map((row) => row.title);
      const loser = [a, b].find((res) => res.status === 409);
      const loserNamesTheWinner =
        loser !== undefined &&
        winner.some(
          (title) =>
            typeof title === 'string' &&
            JSON.stringify(loser.body).includes(title),
        );
      expect(statuses).toEqual([201, 409]);
      expect(winner).toHaveLength(1);
      expect(['Race Left', 'Race Right']).toContain(winner[0]);
      expect(loserNamesTheWinner).toBe(true);
      expect(locks.map((row) => row.rev)).toEqual([1]);
      expect(activity.map((row) => row.action).sort()).toEqual([
        'flash_sale.created',
      ]);
      // Which request wins is the lock's race. The outcome is not.
      replayExtra('40-two-saves-at-once', {
        statuses: [201, 409],
        storedCount: 1,
        winnerIsOneOfTheTwoTitles: true,
        loserNamesTheWinner: true,
        lockRev: [1],
        activityActions: ['flash_sale.created'],
      });
    });
  },
);

async function fetchJson(
  server: unknown,
  body: unknown,
): Promise<{ status: number; body: unknown }> {
  const res = await request(server as never)
    .post('/admin/flash-sales')
    .send(body as object);
  return { status: res.status, body: res.body };
}
