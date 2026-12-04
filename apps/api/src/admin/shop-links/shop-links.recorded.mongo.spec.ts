import { inspect } from 'node:util';

import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import mongoose, { Types, type Connection, type Model } from 'mongoose';
import request from 'supertest';

import { ADMIN_ACTIVITY_PORT_PROVIDER } from 'src/admin/activity/admin-activity.mongo.adapter';
import { AdminActivityService } from 'src/admin/activity/admin-activity.service';
import {
  AdminActivityEvent,
  AdminActivityEventSchema,
} from 'src/admin/activity/schemas/admin-activity-event.schema';
import { AuthAdminGuard } from 'src/admin/jwt-auth-admin.guard';
import { RolesGuard } from 'src/admin/roles.guard';
import { AdminScopeModule } from 'src/admin/scope/admin-scope.module';
import { TRANSACTION_PORT_PROVIDER } from 'src/data-access/transaction.mongo.adapter';
import {
  INVOLVE_SHOP_MARKETPLACE,
  INVOLVE_SHOP_SOURCE,
  InvolveShop,
  InvolveShopSchema,
} from 'src/involve-xtra/schemas/involve-shop.schema';
import { Offer, OfferSchema } from 'src/offer/schemas/offer.schema';
import { captureEveryLog } from 'src/test-support/capture-every-log';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import {
  RECORDED_HQ_ADMIN,
  useRecordedApp,
  type EffectSource,
  type RecordedRequest,
} from 'src/test-support/recorded-response';
import { changedRowsIn } from 'src/test-support/recorded-rows';
import { summarizeMongoCommand } from 'src/test-support/recorded-service-call';
import {
  Conversion,
  ConversionSchema,
} from 'src/withdraw/schemas/conversion.schema';

import { ShopLink, ShopLinkSchema } from './schemas/shop-link.schema';
import { ShopLinksController } from './shop-links.controller';
import { ShopLinksXtraImportService } from './shop-links-xtra-import.service';
import { SHOP_LINKS_PORT_PROVIDER } from './shop-links.mongo.adapter';
import { ShopLinksService } from './shop-links.service';

/**
 * #6402 Part 29: what the seven admin shop-link routes answer, which rows
 * they change and which driver commands they send, recorded on the code
 * BEFORE the folder moves behind the data-access layer (Part 30).
 *
 * The folder has no module of its own (`admin.module.ts` lists its
 * controller and services), so `ShopLinksRecordedModule` below wires what
 * production wires. Only `AuthAdminGuard` is stubbed; the real `RolesGuard`
 * runs. Every row, link and name is synthetic, and every `plan_hash` is the
 * one the preview just computed, never typed.
 *
 * Order of the steps matters, and the spec says why where it does:
 *  - reads and previews first, with no write;
 *  - the three writes that refuse with 503 while the unique indexes do not
 *    exist (the schema has `autoIndex: false`; production builds them with
 *    `migrate:shop-link-indexes`). Then the indexes are built, and each
 *    service keeps its own latch once it has seen them;
 *  - creates and updates, then the Xtra import's apply, whose races are
 *    recorded before the apply that succeeds.
 * The file name of a step is its name, so names say what the answer shows.
 */
@Module({
  imports: [
    MongooseModule.forFeature([
      { name: ShopLink.name, schema: ShopLinkSchema },
      { name: Offer.name, schema: OfferSchema },
      { name: Conversion.name, schema: ConversionSchema },
      { name: InvolveShop.name, schema: InvolveShopSchema },
      { name: AdminActivityEvent.name, schema: AdminActivityEventSchema },
    ]),
    AdminScopeModule,
  ],
  controllers: [ShopLinksController],
  providers: [
    ShopLinksService,
    ShopLinksXtraImportService,
    // #6402 Part 30: the services read and write through these two ports,
    // as `admin.module.ts` wires them.
    SHOP_LINKS_PORT_PROVIDER,
    TRANSACTION_PORT_PROVIDER,
    AdminActivityService,
    ADMIN_ACTIVITY_PORT_PROVIDER,
    RolesGuard,
  ],
})
class ShopLinksRecordedModule {}

const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

const ROUTE = '/admin/shop-links';
const SHOP_LINKS = 'shop_links';
const ACTIVITY = 'admin_activity_events';
const RECORDED_AT = new Date('2026-11-15T05:00:00.000Z');
const DAY = 24 * 60 * 60 * 1000;
const at = (iso: string) => new Date(iso);
const STAMP = at('2026-11-01T00:00:00.000Z');

/** A fixed ObjectId: kind 1 programmes, 2 shops, 3 feed rows, 4 misc. */
const idOf = (kind: number, n: number) =>
  new Types.ObjectId(`66a4${kind}000000000000${String(n).padStart(7, '0')}`);
const offerId = (n: number) => idOf(1, n);
const shopId = (n: number) => idOf(2, n);

/** The programmes, by the case each one stands for. */
const O = {
  shopeeTh: offerId(1),
  shopeeSg: offerId(2),
  lazadaTh: offerId(3),
  otherDomain: offerId(4),
  noCashback: offerId(5),
  worldwide: offerId(6),
  paused: offerId(7),
  waiting: offerId(8),
  noDomains: offerId(9),
  gone: offerId(99),
};

const caller: Record<string, unknown> = structuredClone(RECORDED_HQ_ADMIN);
const resetCaller = () => {
  for (const key of Object.keys(caller)) delete caller[key];
  Object.assign(caller, structuredClone(RECORDED_HQ_ADMIN));
};
const thaiAdmin = { scope: { kind: 'country', countryCodes: ['TH'] } };
const viewer = { role: 'viewer' };

const get = (path: string): RecordedRequest => ({ method: 'GET', path });
const post = (path: string, body: unknown): RecordedRequest => ({
  method: 'POST',
  path,
  body,
});
const patch = (
  id: Types.ObjectId | string,
  body: unknown,
): RecordedRequest => ({
  method: 'PATCH',
  path: `${ROUTE}/${String(id)}`,
  body,
});
const create = (over: Record<string, unknown> = {}): RecordedRequest =>
  post(ROUTE, { ...NEW_SHOP, ...over });
const preview = (country = 'TH') =>
  post(`${ROUTE}/xtra-import/preview`, { country });
const apply = (hash: string, over: Record<string, unknown> = {}) =>
  post(`${ROUTE}/xtra-import`, {
    country: 'TH',
    plan_hash: hash,
    confirm: true,
    ...over,
  });

/** A valid new Thai Shopee shop; each step changes what it needs. */
const NEW_SHOP = {
  shop_name: ' Synthetic New Shop ',
  marketplace: 'shopee',
  country: 'th',
  shop_url: ' https://www.shopee.co.th/Synthetic-New-Shop/?utm_source=x ',
  cashback_rate: 2.5,
  offer_id: String(O.shopeeTh),
  logo_url: ' https://example.invalid/logo.png ',
  xtra_valid_from: '2026-11-01T00:00:00.000Z',
  xtra_valid_until: '2026-12-31T00:00:00.000Z',
  enabled: true,
};

const programme = (
  n: number,
  name: string | undefined,
  over: Record<string, unknown>,
) => ({
  _id: offerId(n),
  source: 'involve',
  offer_id: 6000 + n,
  ...(name === undefined ? {} : { offer_name: name }),
  countries: 'Thailand',
  countries_iso: ['TH'],
  merchant_domains: ['shopee.co.th'],
  disabled: false,
  createdAt: STAMP,
  updatedAt: STAMP,
  ...over,
});

const PROGRAMMES = [
  programme(1, 'Synthetic Shopee TH', {}),
  programme(2, 'Synthetic Shopee SG', {
    countries: 'Singapore',
    countries_iso: ['SG'],
    merchant_domains: ['shopee.sg'],
  }),
  programme(3, 'Synthetic Lazada TH', { merchant_domains: ['lazada.co.th'] }),
  // Covers Thailand, but its reviewed domains do not name the marketplace.
  programme(4, 'Synthetic Domainless TH', {
    merchant_domains: ['example.invalid'],
  }),
  programme(5, 'Synthetic No Cashback TH', { cashback_allowed: false }),
  programme(6, 'Synthetic Worldwide', {
    is_global: true,
    countries_iso: [],
    merchant_domains: ['shopee.co.th', 'shopee.sg'],
  }),
  programme(7, 'Synthetic Paused TH', { disabled: true }),
  programme(8, 'Synthetic Waiting TH', { status: 'pending_review' }),
  // Never listed: it names no domain at all.
  programme(9, 'Synthetic No Domains', { merchant_domains: [] }),
  // Legacy rows: no `source` (read as Involve) and no stored name, only a
  // display name; and one with neither name, so its id stands in.
  {
    ...programme(10, undefined, { offer_name_display: 'Synthetic Display TH' }),
    source: undefined,
  },
  programme(11, undefined, { source: 'optimise' }),
  // Reviewed for a subdomain of the marketplace only: it covers no shop link.
  programme(12, 'Synthetic Subdomain TH', {
    merchant_domains: ['seller.shopee.co.th'],
  }),
];

const shop = (n: number, over: Record<string, unknown>) => ({
  _id: shopId(n),
  marketplace: 'shopee',
  country: 'TH',
  offer_id: O.shopeeTh,
  cashback_rate: 2,
  logo_url: null,
  source: 'admin',
  xtra_valid_from: null,
  xtra_valid_until: null,
  enabled: true,
  admin_edited_at: null,
  imported_at: null,
  created_by: 'admin-seed',
  updated_by: 'admin-seed',
  createdAt: STAMP,
  updatedAt: STAMP,
  ...over,
});

/** A shop's stored link and the key built from it, as the rules write them. */
const link = (host: string, path: string, key: string) => ({
  shop_url: `https://${host}${path}`,
  shop_key: key,
});

const SHOPS = [
  shop(1, {
    shop_name: 'Synthetic Shop A',
    cashback_rate: 2.5,
    ...link(
      'shopee.co.th',
      '/synthetic-shop-a',
      'shopee.co.th/synthetic-shop-a',
    ),
  }),
  // A numbered shop with orders in the window.
  shop(2, {
    shop_name: 'Synthetic Shop B',
    cashback_rate: 3,
    // A legacy row that stored its Xtra start as text.
    xtra_valid_from: '2026-10-01T00:00:00.000Z',
    ...link('shopee.co.th', '/shop/1000001', 'shopee.co.th/shop/1000001'),
  }),
  // A numbered shop with none; its name holds a dot, and shop 4 is the decoy.
  shop(3, {
    shop_name: 'Synthetic Shop C.1',
    enabled: false,
    // A legacy row whose Xtra end is not a date at all.
    xtra_valid_until: 'not a date',
    ...link('shopee.co.th', '/shop/1000002', 'shopee.co.th/shop/1000002'),
  }),
  shop(4, {
    shop_name: 'Synthetic Shop C21',
    ...link(
      'shopee.co.th',
      '/synthetic-shop-c21',
      'shopee.co.th/synthetic-shop-c21',
    ),
  }),
  shop(5, {
    shop_name: 'Synthetic Shop D',
    country: 'SG',
    offer_id: O.shopeeSg,
    cashback_rate: 4,
    ...link('shopee.sg', '/synthetic-shop-d', 'shopee.sg/synthetic-shop-d'),
  }),
  shop(6, {
    shop_name: 'Synthetic Shop E',
    marketplace: 'lazada',
    offer_id: O.lazadaTh,
    ...link(
      'www.lazada.co.th',
      '/shop/synthetic-shop-e',
      'lazada.co.th/shop/synthetic-shop-e',
    ),
  }),
  // Its programme has no row.
  shop(7, {
    shop_name: 'Synthetic Shop F',
    offer_id: O.gone,
    enabled: false,
    ...link(
      'shopee.co.th',
      '/synthetic-shop-f',
      'shopee.co.th/synthetic-shop-f',
    ),
  }),
  // Imported from the Xtra feed: the import changes it (feed row 7001).
  shop(8, {
    shop_name: 'Synthetic Xtra One',
    source: 'involve_xtra',
    involve_shop_id: 7001,
    cashback_rate: 1.5,
    logo_url: 'https://example.invalid/xtra-old.png',
    enabled: false,
    imported_at: STAMP,
    ...link(
      'shopee.co.th',
      '/synthetic-xtra-1',
      'shopee.co.th/synthetic-xtra-1',
    ),
  }),
  // Imported and already as the feed has it (7002).
  shop(9, {
    shop_name: 'Synthetic Xtra Two',
    source: 'involve_xtra',
    involve_shop_id: 7002,
    cashback_rate: 1.5,
    enabled: false,
    imported_at: STAMP,
    ...link(
      'shopee.co.th',
      '/synthetic-xtra-2',
      'shopee.co.th/synthetic-xtra-2',
    ),
  }),
  // Imported, then edited by an admin (7003): the import leaves it alone.
  shop(10, {
    shop_name: 'Synthetic Xtra Three',
    source: 'involve_xtra',
    involve_shop_id: 7003,
    cashback_rate: 1.5,
    enabled: false,
    imported_at: STAMP,
    admin_edited_at: at('2026-11-05T00:00:00.000Z'),
    ...link(
      'shopee.co.th',
      '/synthetic-xtra-3',
      'shopee.co.th/synthetic-xtra-3',
    ),
  }),
  // Imported and not in the feed: the update steps edit it.
  shop(11, {
    shop_name: 'Synthetic Xtra Four',
    source: 'involve_xtra',
    involve_shop_id: 7004,
    cashback_rate: 1.5,
    enabled: false,
    imported_at: STAMP,
    ...link(
      'shopee.co.th',
      '/synthetic-xtra-4',
      'shopee.co.th/synthetic-xtra-4',
    ),
  }),
];

/**
 * Orders of the last 30 days for shop 1000001: two lines of one order (one of
 * them in the same shop), an order named only by its conversion id, an order
 * from 31 days ago, and another shop's. Shop 1000002 has none.
 */
function conversions(now: number) {
  const row = (
    n: number,
    over: Record<string, unknown>,
  ): Record<string, unknown> => ({
    _id: idOf(4, n),
    conversion_id: 9000 + n,
    provider_shop_id: '1000001',
    adv_sub1: `order-${n}`,
    provider_same_shop: false,
    datetime_conversion: new Date(now - 5 * DAY),
    ...over,
  });
  return [
    row(1, { adv_sub1: 'order-A', provider_same_shop: true }),
    row(2, { adv_sub1: 'order-A' }),
    row(3, { adv_sub1: '' }),
    row(4, { datetime_conversion: new Date(now - 31 * DAY) }),
    row(5, { provider_shop_id: '1999999' }),
  ];
}

const feed = (n: number, over: Record<string, unknown> = {}) => ({
  _id: idOf(3, n),
  source: INVOLVE_SHOP_SOURCE,
  marketplace: INVOLVE_SHOP_MARKETPLACE,
  shopId: n,
  shopName: `Synthetic Feed ${n}`,
  shopLink: `https://shopee.co.th/synthetic-feed-${n}`,
  country: 'TH',
  cashbackRate: 0.015,
  trackingLink: `https://example.invalid/xtra/${n}`,
  offerId: O.shopeeTh,
  active: true,
  createdAt: STAMP,
  updatedAt: STAMP,
  ...over,
});

/** Every way a feed row is created, changed or left alone (see the preview). */
const FEED = [
  feed(8001, {
    shopImage: ' https://example.invalid/logo-8001.png ',
    periodStart: at('2026-11-01T00:00:00.000Z'),
    periodEnd: at('2026-12-31T00:00:00.000Z'),
  }),
  // Its logo is over http, so it is dropped.
  feed(8002, {
    cashbackRate: 0.02,
    shopImage: 'http://example.invalid/logo-8002.png',
  }),
  // Changes the name, the rate, the logo (gone) and the window (now set).
  feed(7001, {
    shopName: 'Synthetic Xtra One Renamed',
    shopLink: 'https://shopee.co.th/synthetic-xtra-1',
    cashbackRate: 0.025,
    periodStart: at('2026-11-01T00:00:00.000Z'),
    periodEnd: at('2026-12-31T00:00:00.000Z'),
  }),
  feed(7002, {
    shopName: 'Synthetic Xtra Two',
    shopLink: 'https://shopee.co.th/synthetic-xtra-2',
  }),
  feed(7003, {
    shopName: 'Synthetic Xtra Three',
    shopLink: 'https://shopee.co.th/synthetic-xtra-3',
  }),
  feed(8006, { periodEnd: at('2026-11-01T00:00:00.000Z') }),
  feed(8007, { shopLink: 'not a link' }),
  feed(8008, { shopLink: 'https://user:pw@shopee.co.th/synthetic-feed-8008' }),
  feed(8009, { shopLink: 'http://shopee.co.th/synthetic-feed-8009' }),
  feed(8010, { shopLink: 'https://shopee.sg/synthetic-feed-8010' }),
  feed(8011, { shopLink: 'https://shopee.co.th/product/1/2' }),
  feed(8012, { shopLink: 'https://shopee.co.th/cart' }),
  feed(8013, { offerId: null }),
  feed(8014, { offerId: O.noCashback }),
  feed(8015, { offerId: O.paused }),
  feed(8016, { offerId: O.waiting }),
  feed(8017, { offerId: O.shopeeSg }),
  feed(8018, { cashbackRate: 1.5 }),
  feed(8019, { cashbackRate: 'x' }),
  feed(8020, {
    periodStart: at('2026-12-31T00:00:00.000Z'),
    periodEnd: at('2026-12-01T00:00:00.000Z'),
  }),
  feed(8021, { shopLink: 'https://shopee.co.th/synthetic-shop-a' }),
  feed(8022, { shopLink: 'https://shopee.co.th/synthetic-feed-dup' }),
  feed(8023, { shopLink: 'https://shopee.co.th/synthetic-feed-dup' }),
  feed(8024, { shopLink: 'https://shopee.co.th/synthetic-xtra-2' }),
  // No link at all.
  { ...feed(8025), shopLink: undefined },
  // Never read: each differs from the wanted rows in one clause.
  feed(8091, { source: 'involve_other' }),
  feed(8092, { marketplace: 'lazada' }),
  feed(8093, { active: false }),
  // The Singapore feed: one row, and no programme found for it.
  feed(8094, { country: 'SG', offerId: null }),
];

/** The command as the driver puts it on the wire (BSON round trip). */
function onTheWire(command: Record<string, unknown>): Record<string, unknown> {
  const { BSON } = mongoose.mongo;
  return BSON.deserialize(BSON.serialize(command, { ignoreUndefined: false }));
}

function sessionOf(command: Record<string, unknown>): string {
  if (command.autocommit === false) {
    return command.startTransaction === true
      ? 'starts a transaction'
      : 'in the transaction';
  }
  return 'no transaction';
}

/** Each command on `collections` with its session, plus every commit or abort. */
function commandLog(
  connection: () => Connection,
  collections: readonly string[],
): EffectSource {
  const seen: unknown[] = [];
  const names = new Set(collections);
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
        if (
          event.commandName === 'commitTransaction' ||
          event.commandName === 'abortTransaction'
        ) {
          seen.push({ op: event.commandName });
          return;
        }
        for (const entry of summarizeMongoCommand(
          event.commandName,
          onTheWire(event.command),
        )) {
          const collection = (entry as { collection?: unknown }).collection;
          if (typeof collection === 'string' && names.has(collection)) {
            seen.push({
              ...(entry as Record<string, unknown>),
              session: sessionOf(event.command),
            });
          }
        }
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

/** A stack trace names the machine's paths, so a line is cut before its first frame. */
const withoutStack = (text: string): string => text.split('\n    at ')[0];

/**
 * A recording's log lines are plain ASCII: the exception filter's line holds
 * an arrow, so any other character is kept as its code point (`U+2192`).
 */
const asAscii = (text: string): string =>
  Array.from(text, (character) => {
    const code = character.codePointAt(0) as number;
    return (code >= 0x20 && code <= 0x7e) || character === '\n'
      ? character
      : `U+${code.toString(16).toUpperCase().padStart(4, '0')}`;
  }).join('');

/** Every Nest level and console call in the step, in order, without stacks. */
function everyLogLine(): EffectSource {
  let capture: ReturnType<typeof captureEveryLog> | undefined;
  return {
    begin() {
      capture?.restore();
      capture = captureEveryLog();
    },
    end() {
      const lines = (capture?.calls ?? []).map((call) => ({
        via: call.via,
        args: call.args.map((arg) =>
          asAscii(
            withoutStack(
              arg instanceof Error
                ? `${arg.name}: ${arg.message}`
                : typeof arg === 'string'
                  ? arg
                  : inspect(arg, { depth: 10 }),
            ),
          ),
        ),
      }));
      capture?.restore();
      capture = undefined;
      return lines;
    },
  };
}

/**
 * Waits a moment, with a real timer, before the effects after it are read: a
 * read that a failed `Promise.all` left in flight still reaches the driver,
 * and the step's commands must hold it whichever way the race went. It
 * records nothing (an effect that answers `undefined` is left out of the file).
 */
function settled(ms = 60): EffectSource {
  return {
    begin: () => undefined,
    end: () =>
      new Promise<undefined>((resolve) => {
        setTimeout(() => resolve(undefined), ms);
      }),
  };
}

/** A query that rejects when awaited or executed, whatever is chained on it. */
function rejecting(reason: unknown): unknown {
  const query: Record<string, unknown> = {};
  for (const method of ['sort', 'skip', 'limit', 'lean', 'select', 'session']) {
    query[method] = () => query;
  }
  query.exec = () => Promise.reject(reason);
  query.then = (
    onFulfilled: (value: unknown) => unknown,
    onRejected: (reason: unknown) => unknown,
  ) => Promise.reject(reason).then(onFulfilled, onRejected);
  return query;
}

describeLocalMongo(
  'admin shop links, recorded responses (#6402 Part 29)',
  () => {
    jest.setTimeout(180_000);
    const connRef = (): Connection => connection();
    let side: Connection;
    const sideRef = (): Connection => side;
    const { replay, connection, server } = useRecordedApp(
      'admin-shop-links',
      baseMongoUri!,
      {
        modules: [ShopLinksRecordedModule],
        guards: [AuthAdminGuard],
        user: caller,
        mongo: { monitorCommands: true, maxPoolSize: 1 },
        newRowsIn: [],
        effects: {
          settle: settled(),
          shops: changedRowsIn(sideRef, SHOP_LINKS),
          activity: changedRowsIn(sideRef, ACTIVITY, { omitInsertedId: true }),
          commands: commandLog(connRef, [
            SHOP_LINKS,
            'offers',
            'conversions',
            'involve_shops',
            ACTIVITY,
          ]),
          logs: everyLogLine(),
        },
      },
    );

    let clockStep = 0;
    const model = (name: string) =>
      connection().model(name) as unknown as Model<never>;

    /** The first `nth` call of `target[method]` is answered by `answer`. */
    const answering = async (
      target: object,
      method: string,
      answer: () => unknown,
      run: () => Promise<void>,
      nth = 1,
    ) => {
      const holder = target as Record<string, (...args: unknown[]) => unknown>;
      const original = holder[method].bind(target);
      let calls = 0;
      const spy = jest.spyOn(holder, method).mockImplementation((...args) => {
        calls += 1;
        return calls === nth ? answer() : original(...args);
      });
      try {
        await run();
      } finally {
        spy.mockRestore();
      }
    };

    /** Runs `run` while `collection` refuses the writes the validator names. */
    const refusing = async (
      collection: string,
      validator: Record<string, unknown>,
      run: () => Promise<void>,
    ) => {
      await side.db!.command({
        collMod: collection,
        validator,
        validationLevel: 'strict',
        validationAction: 'error',
      });
      try {
        await run();
      } finally {
        await side.db!.command({
          collMod: collection,
          validator: {},
          validationLevel: 'off',
        });
      }
    };

    /** The plan hash a preview gives right now (not a step of the recording). */
    const hashNow = async (): Promise<string> =>
      (
        await request(server()).post(`${ROUTE}/xtra-import/preview`).send({
          country: 'TH',
        })
      ).body.plan_hash as string;

    beforeAll(async () => {
      side = await mongoose
        .createConnection(
          localMongoDatabaseUri(baseMongoUri!, connection().name),
        )
        .asPromise();
      await side.collection('offers').insertMany(PROGRAMMES);
      // The shop collection gets its unique indexes later, so the seeds must
      // obey them now: one key and one Xtra shop number each.
      await side.collection(SHOP_LINKS).insertMany(SHOPS);
      await side.collection('conversions').insertMany(conversions(Date.now()));
      await side.collection('involve_shops').insertMany(FEED);
    });

    afterAll(async () => {
      await side?.close();
    });

    beforeEach(() => {
      clockStep += 1;
      jest.setSystemTime(new Date(RECORDED_AT.getTime() + clockStep * 60_000));
      const objectId = Types.ObjectId as unknown as {
        PROCESS_UNIQUE: Uint8Array;
        index: number;
      };
      objectId.PROCESS_UNIQUE = new Uint8Array([6, 4, 0, 4, 9]);
      objectId.index = 0;
    });

    afterEach(() => {
      resetCaller();
    });

    /** One request, as `as` calls it. */
    const step = (
      name: string,
      req: RecordedRequest,
      as: Record<string, unknown> = {},
    ) =>
      it(name, async () => {
        Object.assign(caller, as);
        await replay(name, req);
      });

    // ---- reads, previews: nothing is written -------------------------------
    step('01-list-all-shops-with-counts', get(ROUTE));
    step('02-list-lazada-only', get(`${ROUTE}?marketplace=lazada`));
    step('03-list-singapore-only', get(`${ROUTE}?country=sg`));
    step('04-list-country-not-a-code', get(`${ROUTE}?country=THA`));
    step('05-list-search-name-with-dot', get(`${ROUTE}?search=c.1`));
    step('06-list-enabled-only', get(`${ROUTE}?enabled=true`));
    step('07-list-disabled-only', get(`${ROUTE}?enabled=false`));
    step('08-list-second-page-of-four', get(`${ROUTE}?page=2&limit=4`));
    step('09-list-limit-over-100', get(`${ROUTE}?limit=101`));
    step('10-list-page-zero', get(`${ROUTE}?page=0`));
    step('11-list-thai-admin', get(ROUTE), thaiAdmin);
    step('12-list-thai-admin-asks-sg', get(`${ROUTE}?country=SG`), thaiAdmin);
    step('13-list-admin-without-countries', get(ROUTE), {
      scope: { kind: 'country', countryCodes: [] },
    });

    it('14-list-counts-read-times-out', async () => {
      await answering(
        model(Conversion.name),
        'aggregate',
        () =>
          rejecting(
            Object.assign(new Error('operation exceeded time limit'), {
              codeName: 'MaxTimeMSExpired',
            }),
          ),
        () => replay('14-list-counts-read-times-out', get(ROUTE)),
      );
    });

    it('15-list-counts-read-fails-oddly', async () => {
      await answering(
        model(Conversion.name),
        'aggregate',
        () => rejecting('mongo down'),
        () => replay('15-list-counts-read-fails-oddly', get(ROUTE)),
      );
    });

    it('16-list-shop-read-fails', async () => {
      await answering(
        model(ShopLink.name),
        'find',
        () => rejecting(new Error('mongo down')),
        () => replay('16-list-shop-read-fails', get(ROUTE)),
      );
    });

    it('17-list-shop-count-fails', async () => {
      await answering(
        model(ShopLink.name),
        'countDocuments',
        () => rejecting(new Error('mongo down')),
        () => replay('17-list-shop-count-fails', get(ROUTE)),
      );
    });

    it('18-list-programme-read-fails', async () => {
      await answering(
        model(Offer.name),
        'find',
        () => rejecting(new Error('mongo down')),
        () => replay('18-list-programme-read-fails', get(ROUTE)),
      );
    });

    step(
      '19-programmes-for-thai-shopee',
      get(`${ROUTE}/programmes?marketplace=shopee&country=th`),
    );
    step(
      '20-programmes-lazada-singapore',
      get(`${ROUTE}/programmes?marketplace=lazada&country=SG`),
    );
    step(
      '21-programmes-country-without-site',
      get(`${ROUTE}/programmes?marketplace=lazada&country=XX`),
    );
    step('22-programmes-query-missing', get(`${ROUTE}/programmes`));
    step(
      '23-programmes-thai-admin-asks-sg',
      get(`${ROUTE}/programmes?marketplace=shopee&country=SG`),
      thaiAdmin,
    );

    it('24-programmes-read-fails', async () => {
      await answering(
        model(Offer.name),
        'find',
        () => rejecting(new Error('mongo down')),
        () =>
          replay(
            '24-programmes-read-fails',
            get(`${ROUTE}/programmes?marketplace=shopee&country=TH`),
          ),
      );
    });

    step('25-get-one-shop', get(`${ROUTE}/${shopId(2)}`));
    step('26-get-bad-id', get(`${ROUTE}/not-an-id`));
    step('27-get-unknown-id', get(`${ROUTE}/${idOf(2, 999)}`));
    step(
      '28-get-shop-of-another-market',
      get(`${ROUTE}/${shopId(5)}`),
      thaiAdmin,
    );

    step('29-preview-thai-feed', preview());
    step('30-preview-country-without-site', preview('XX'));
    step('31-preview-thai-admin-asks-sg', preview('SG'), thaiAdmin);
    step('32-preview-viewer-refused', preview(), viewer);

    it('33-preview-feed-read-fails', async () => {
      await answering(
        model(InvolveShop.name),
        'find',
        () => rejecting(new Error('mongo down')),
        () => replay('33-preview-feed-read-fails', preview()),
      );
    });

    it('34-preview-programme-read-fails', async () => {
      await answering(
        model(Offer.name),
        'find',
        () => rejecting(new Error('mongo down')),
        () => replay('34-preview-programme-read-fails', preview()),
      );
    });

    // ---- writes before the unique indexes exist: 503 -----------------------
    step('35-create-before-the-indexes', create());
    step('36-update-before-the-indexes', patch(shopId(1), { shop_name: 'X' }));
    step('37-apply-before-the-indexes', apply('0'.repeat(64)));

    it('builds the shop-link indexes, as the migration does', async () => {
      await model(ShopLink.name).createIndexes();
    });

    // ---- create -----------------------------------------------------------
    step('38-create-full', create());
    step(
      '39-create-lazada-minimal',
      post(ROUTE, {
        shop_name: 'Synthetic New Lazada',
        marketplace: 'lazada',
        country: 'TH',
        shop_url: 'https://www.lazada.co.th/shop/Synthetic-New-Lazada/',
        cashback_rate: 0,
        offer_id: String(O.lazadaTh),
      }),
    );
    step('40-create-link-unparseable', create({ shop_url: 'not a link' }));
    step(
      '41-create-lazada-product-link',
      create({
        marketplace: 'lazada',
        offer_id: String(O.lazadaTh),
        shop_url: 'https://www.lazada.co.th/products/synthetic-item.html',
      }),
    );
    step(
      '42-create-lazada-not-a-shop-link',
      create({
        marketplace: 'lazada',
        offer_id: String(O.lazadaTh),
        shop_url: 'https://www.lazada.co.th/synthetic',
      }),
    );
    step(
      '43-create-country-without-site',
      create({ marketplace: 'lazada', country: 'KH' }),
    );
    step('44-create-programme-missing', create({ offer_id: String(O.gone) }));
    step(
      '45-create-programme-no-cashback',
      create({ offer_id: String(O.noCashback) }),
    );
    step(
      '46-create-programme-other-country',
      create({ offer_id: String(O.shopeeSg) }),
    );
    step(
      '47-create-programme-lacks-domain',
      create({ offer_id: String(O.otherDomain) }),
    );
    step(
      '48-create-logo-over-http',
      create({ logo_url: 'http://example.invalid/l.png' }),
    );
    step('49-create-logo-not-a-link', create({ logo_url: 'not a link' }));
    step('50-create-xtra-week-date', create({ xtra_valid_from: '2026-W46-4' }));
    step(
      '51-create-xtra-window-reversed',
      create({
        xtra_valid_from: '2026-12-31T00:00:00.000Z',
        xtra_valid_until: '2026-12-01T00:00:00.000Z',
      }),
    );
    step(
      '52-create-shop-already-listed',
      create({ shop_url: 'https://shopee.co.th/Synthetic-Shop-A' }),
    );
    step('53-create-rate-over-100', create({ cashback_rate: 100.5 }));
    step('54-create-name-blank', create({ shop_name: '   ' }));
    step('55-create-thai-admin-asks-sg', create({ country: 'SG' }), thaiAdmin);
    step('56-create-viewer-refused', create(), viewer);

    it('57-create-write-refused', async () => {
      await refusing(
        SHOP_LINKS,
        { created_by: { $ne: 'recorder-admin' } },
        () =>
          replay(
            '57-create-write-refused',
            create({ shop_url: 'https://shopee.co.th/synthetic-refused' }),
          ),
      );
    });

    it('58-create-audit-refused-after-the-write', async () => {
      await refusing(ACTIVITY, { action: { $ne: 'shop_link.created' } }, () =>
        replay(
          '58-create-audit-refused-after-the-write',
          create({ shop_url: 'https://shopee.co.th/synthetic-audited' }),
        ),
      );
    });

    // ---- update -----------------------------------------------------------
    step(
      '59-update-name-rate-and-switch',
      patch(shopId(1), {
        shop_name: ' Synthetic Shop A2 ',
        cashback_rate: 3.25,
        enabled: false,
      }),
    );
    step(
      '60-update-programme-logo-and-window',
      patch(shopId(2), {
        offer_id: String(O.worldwide),
        logo_url: 'https://example.invalid/logo-b.png',
        xtra_valid_from: '2026-11-01T00:00:00.000Z',
        xtra_valid_until: '2026-12-31T00:00:00.000Z',
      }),
    );
    step(
      '61-update-link-only',
      patch(shopId(4), { shop_url: 'https://shopee.co.th/synthetic-c21-new' }),
    );
    step(
      '62-update-move-to-singapore',
      patch(shopId(3), {
        country: 'sg',
        shop_url: 'https://shopee.sg/synthetic-shop-c1',
        offer_id: String(O.shopeeSg),
        logo_url: null,
        xtra_valid_until: null,
      }),
    );
    step(
      '63-update-lazada-shop-to-shopee',
      patch(shopId(6), {
        marketplace: 'shopee',
        shop_url: 'https://shopee.co.th/synthetic-shop-e',
        offer_id: String(O.shopeeTh),
      }),
    );
    step(
      '64-update-imported-shop-name',
      patch(shopId(11), { shop_name: 'Synthetic Xtra Four B' }),
    );
    step('65-update-imported-shop-switch', patch(shopId(9), { enabled: true }));
    step('66-update-nothing-to-save', patch(shopId(1), {}));
    step(
      '67-update-link-of-another-shop',
      patch(shopId(2), { shop_url: 'https://shopee.co.th/synthetic-shop-a' }),
    );
    step('68-update-unknown-shop', patch(idOf(2, 999), { shop_name: 'X' }));
    step('69-update-bad-id', patch('not-an-id', { shop_name: 'X' }));
    step(
      '70-update-shop-of-another-market',
      patch(shopId(5), { shop_name: 'X' }),
      thaiAdmin,
    );
    step(
      '71-update-thai-admin-moves-shop-to-sg',
      patch(shopId(7), { country: 'SG' }),
      thaiAdmin,
    );
    step(
      '72-update-viewer-refused',
      patch(shopId(1), { shop_name: 'X' }),
      viewer,
    );

    it('73-update-shop-gone-before-the-write', async () => {
      const target = model(ShopLink.name) as unknown as {
        findById: (...args: unknown[]) => { lean: () => Promise<unknown> };
      };
      const original = target.findById.bind(target);
      const spy = jest
        .spyOn(target as { findById: () => unknown }, 'findById')
        .mockImplementation((...args: unknown[]) => {
          const query = original(...args);
          return {
            lean: async () => {
              const found = await query.lean();
              await side.collection(SHOP_LINKS).deleteOne({ _id: shopId(10) });
              return found;
            },
          } as never;
        });
      try {
        await replay(
          '73-update-shop-gone-before-the-write',
          patch(shopId(10), { shop_name: 'Synthetic Xtra Three B' }),
        );
      } finally {
        spy.mockRestore();
        // Put the shop back: the import's plan reads it.
        await side.collection(SHOP_LINKS).insertOne({ ...SHOPS[9] });
      }
    });

    it('74-update-write-refused', async () => {
      await refusing(
        SHOP_LINKS,
        { updated_by: { $ne: 'recorder-admin' } },
        () =>
          replay(
            '74-update-write-refused',
            patch(shopId(5), { shop_name: 'X' }),
          ),
      );
    });

    it('75-update-audit-refused-after-the-write', async () => {
      await refusing(ACTIVITY, { action: { $ne: 'shop_link.updated' } }, () =>
        replay(
          '75-update-audit-refused-after-the-write',
          patch(shopId(5), { shop_name: 'Synthetic Shop D2' }),
        ),
      );
    });

    // ---- the Xtra import's apply -----------------------------------------
    it('76-apply-plan-is-stale', async () => {
      await replay('76-apply-plan-is-stale', apply('0'.repeat(64)));
    });

    it('77-apply-shop-added-meanwhile', async () => {
      const target = model(ShopLink.name);
      const original = target.bulkWrite.bind(target);
      const competitor = shop(50, {
        shop_name: 'Synthetic Competitor',
        ...link(
          'shopee.co.th',
          '/synthetic-feed-8001',
          'shopee.co.th/synthetic-feed-8001',
        ),
      });
      const spy = jest
        .spyOn(target, 'bulkWrite')
        .mockImplementation(async (...args: unknown[]) => {
          await side.collection(SHOP_LINKS).insertOne({ ...competitor });
          return (original as (...a: unknown[]) => Promise<never>)(...args);
        });
      try {
        await replay('77-apply-shop-added-meanwhile', apply(await hashNow()));
      } finally {
        spy.mockRestore();
        await side.collection(SHOP_LINKS).deleteOne({ _id: competitor._id });
      }
    });

    it('78-apply-shop-edited-meanwhile', async () => {
      const target = model(ShopLink.name);
      const original = target.bulkWrite.bind(target);
      const spy = jest
        .spyOn(target, 'bulkWrite')
        .mockImplementation(async (...args: unknown[]) => {
          await side
            .collection(SHOP_LINKS)
            .updateOne(
              { _id: shopId(8) },
              { $set: { admin_edited_at: at('2026-11-14T00:00:00.000Z') } },
            );
          return (original as (...a: unknown[]) => Promise<never>)(...args);
        });
      try {
        await replay('78-apply-shop-edited-meanwhile', apply(await hashNow()));
      } finally {
        spy.mockRestore();
        await side
          .collection(SHOP_LINKS)
          .updateOne({ _id: shopId(8) }, { $set: { admin_edited_at: null } });
      }
    });

    it('79-apply-write-refused-rolls-back', async () => {
      await refusing(
        SHOP_LINKS,
        { imported_at: { $exists: false } },
        async () =>
          replay('79-apply-write-refused-rolls-back', apply(await hashNow())),
      );
    });

    it('80-apply-audit-refused-rolls-back', async () => {
      await refusing(
        ACTIVITY,
        { action: { $ne: 'shop_link.xtra_imported' } },
        async () =>
          replay('80-apply-audit-refused-rolls-back', apply(await hashNow())),
      );
    });

    step('81-apply-not-confirmed', apply('0'.repeat(64), { confirm: false }));
    step('82-apply-hash-not-a-hash', apply('abc'));
    step(
      '83-apply-thai-admin-asks-sg',
      apply('0'.repeat(64), { country: 'SG' }),
      thaiAdmin,
    );

    it('84-apply-creates-and-updates', async () => {
      await replay('84-apply-creates-and-updates', apply(await hashNow()));
    });

    it('85-apply-again-changes-nothing', async () => {
      await replay('85-apply-again-changes-nothing', apply(await hashNow()));
    });

    step('86-preview-singapore-feed', preview('SG'));

    step('87-create-marketplace-unknown', create({ marketplace: 'tiktok' }));
    step('88-create-rate-below-zero', create({ cashback_rate: -1 }));
    step('89-create-programme-id-malformed', create({ offer_id: 'abc' }));

    // ---- two shops with one name: the list breaks the tie by id -------------
    // A new step goes at the END of the file: the clock is a step's place in
    // it. The higher id goes in first, so the collection's own order is the
    // opposite of the list's.
    it('seeds two shops with one name', async () => {
      await side.collection(SHOP_LINKS).insertMany([
        shop(61, {
          shop_name: 'Synthetic Tie Shop',
          ...link(
            'shopee.co.th',
            '/synthetic-tie-b',
            'shopee.co.th/synthetic-tie-b',
          ),
        }),
        shop(60, {
          shop_name: 'Synthetic Tie Shop',
          ...link(
            'shopee.co.th',
            '/synthetic-tie-a',
            'shopee.co.th/synthetic-tie-a',
          ),
        }),
      ]);
    });
    step('90-list-two-shops-one-name', get(`${ROUTE}?search=Tie%20Shop`));
  },
);
