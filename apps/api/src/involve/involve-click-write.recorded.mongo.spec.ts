import { createHash } from 'node:crypto';
import path from 'node:path';

import { CACHE_MANAGER } from '@nestjs/cache-manager';
import { HttpException } from '@nestjs/common';
import { getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import axios, { AxiosError, type InternalAxiosRequestConfig } from 'axios';
import mongoose, { type Connection, type Model, Types } from 'mongoose';

import { AdminActivityService } from 'src/admin/activity/admin-activity.service';
import {
  GOTOTRACK_ACTIVATION_EVENT_COLLECTION,
  GototrackActivationEvent,
  GototrackActivationEventSchema,
} from 'src/gototrack/schemas/gototrack-activation-event.schema';
import {
  InvolveShop,
  InvolveShopSchema,
} from 'src/involve-xtra/schemas/involve-shop.schema';
import { Category, CategorySchema } from 'src/offer/schemas/category.schema';
import { OpsAlertService } from 'src/ops-alert/ops-alert.service';
import { CategoryIntegrityService } from 'src/policy/category-integrity.service';
import {
  captureEveryLog,
  type EveryLogCapture,
} from 'src/test-support/capture-every-log';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import type { EffectSource } from 'src/test-support/recorded-response';
import { changedRowsIn } from 'src/test-support/recorded-rows';
import {
  mongoCommandLog,
  recordedServiceCalls,
} from 'src/test-support/recorded-service-call';
import {
  User,
  type UserDocument,
  UserSchema,
} from 'src/user/schemas/user.schema';
import { MongoUserReadAdapter } from 'src/user/user-read.mongo.adapter';
import { UserReadPort } from 'src/user/user-read.port';
import {
  Conversion,
  ConversionSchema,
} from 'src/withdraw/schemas/conversion.schema';
import { FeeRate, FeeRateSchema } from 'src/withdraw/schemas/feeRate.schema';

import { Offer, OfferSchema } from '../offer/schemas/offer.schema';
import { exactCommandLog } from '../offer/testing/exact-command-log';
import { INVOLVE_GENERAL_DESTINATION_SENTINEL } from './involve-general-destination';
import { MongoInvolveClickWriteAdapter } from './involve-click-write.mongo.adapter';
import { InvolveClickWritePort } from './involve-click-write.port';
import { InvolveMintQuotaService } from './involve-mint-quota.service';
import { MongoInvolveReadAdapter } from './involve-read.mongo.adapter';
import { InvolveReadPort } from './involve-read.port';
import { MongoInvolveStorageIndexAdapter } from './involve-storage-index.mongo.adapter';
import { InvolveStorageIndexPort } from './involve-storage-index.port';
import { InvolveService } from './involve.service';
import {
  AFFILIATE_MINT_RESERVATION_COLLECTION,
  AffiliateMintReservation,
  AffiliateMintReservationSchema,
} from './schemas/affiliate-mint-reservation.schema';
import { Deeplink, DeeplinkSchema } from './schemas/deeplink.schema';
import { AFFILIATE_CATALOGUE_PORT_PROVIDER } from 'src/affiliate/affiliate-catalogue.mongo.adapter';
import { INVOLVE_MINT_RESERVATION_PORT_PROVIDER } from './involve-mint-reservation.mongo.adapter';
import { INVOLVE_CATALOGUE_SYNC_PORT_PROVIDER } from './involve-catalogue-sync.mongo.adapter';
import { INVOLVE_TRACKING_LIVENESS_PORT_PROVIDER } from './involve-tracking-liveness.mongo.adapter';
import { InvolveTrackingLivenessRun } from './schemas/involve-tracking-liveness-run.schema';
import { PartnerFeedBaseline } from 'src/affiliate/schemas/partner-feed-baseline.schema';
import { Brand } from 'src/brand/schemas/brand.schema';

/**
 * randomUUID names a mint reservation's owner and attempt. A step numbers
 * them from 1, so the rows and the commands read the same on every run. The
 * factory is hoisted above the imports, so it keeps its counter on
 * globalThis. Every other export is the real one (createHash stays real).
 */
(globalThis as unknown as Record<string, number>).__involveClickWriteUuid = 0;
jest.mock('node:crypto', () => ({
  ...jest.requireActual<typeof import('node:crypto')>('node:crypto'),
  randomUUID: () => {
    const slot = globalThis as unknown as Record<string, number>;
    slot.__involveClickWriteUuid = (slot.__involveClickWriteUuid ?? 0) + 1;
    return `00000000-0000-4000-8000-${String(slot.__involveClickWriteUuid).padStart(12, '0')}`;
  },
}));
jest.mock('crypto', () => ({
  ...jest.requireActual<typeof import('crypto')>('crypto'),
  randomUUID: () => {
    const slot = globalThis as unknown as Record<string, number>;
    slot.__involveClickWriteUuid = (slot.__involveClickWriteUuid ?? 0) + 1;
    return `00000000-0000-4000-8000-${String(slot.__involveClickWriteUuid).padStart(12, '0')}`;
  },
}));

/**
 * #6465 Part 6. The writes a member's click makes in the Involve module that
 * no route recording of Part 2 reaches, each recorded as a service call on a
 * real replica set: its answer (and the answer as the JSON text a caller
 * would send), every log line on every channel, the rows it changed, the
 * calls that left the process, what the stand-ins were asked, and the driver
 * commands it sent, both summarised and whole with their key order.
 *
 * The files were recorded on the code before the move, when `InvolveService`
 * sent every one of these writes itself. They now go through
 * `InvolveClickWritePort`, and every step must replay byte for byte.
 *
 * What is here, and why a route recording cannot show it:
 *
 * - the tap time a Shop now page appends to a served link (`recordTap` of
 *   `readCachedDestinationForUser`), which no Involve route calls;
 * - a tap or a touch that finds its row changed or gone, and the two ends of
 *   a lost cache insert. Each needs a second writer between two calls of one
 *   request. Here that writer is real: it writes through a second connection
 *   while the call is in flight, at a point the step names, so the unique
 *   index raises its own duplicate-key error;
 * - the brand mint circuit's writes on a row that is not live when the hide
 *   lands, on a row hidden already, on a row the probe may not hide, and with
 *   each of its writes refused. A mint only ever runs on a live row, so these
 *   run through the service's own `recordBrandMintCircuitFailure` and
 *   `recordBrandMintCircuitSuccess`, as `involve.catalogue-sweep.spec.ts`
 *   calls them;
 * - a relink whose repair the store refuses, and a manual activation of an
 *   offer that has no `merchant_id`;
 * - the Xtra click's upsert and the affiliate-AI member lookup, which Part 2
 *   records through their routes with summarised commands. Here each is kept
 *   whole, in the order its keys were sent.
 *
 * A store refusal is the store's own: a `collMod` validator on the one
 * collection makes MongoDB refuse exactly that write (code 121), whatever
 * sends it. The database name is fixed, so a message that names a namespace
 * stays the same on replay.
 *
 * A step's clock is frozen (12:00 on 19 Nov 2026 in Bangkok plus 10 minutes
 * per step), and the ObjectId generator and the UUID counter restart, so a
 * generated id and a written date are the same on every run. The one id a
 * step cannot fix is the `_id` MongoDB draws for a row an upsert creates, so
 * a link row a step inserted is kept without its `_id`, and with its keys
 * sorted: the store lays out an upserted row's fields in an order of its own.
 * Every id is synthetic and every host ends in `example.test` or is an
 * Involve tracking host.
 */
const DATABASE = 'involve_click_write_6465';
const OFFERS = 'offers';
const DEEPLINKS = 'deeplinks';
const USERS = 'users';
const FEE_RATES = 'feerates';
const SHOPS = 'involve_shops';
const RESERVATIONS = AFFILIATE_MINT_RESERVATION_COLLECTION;
const RECEIPTS = GOTOTRACK_ACTIVATION_EVENT_COLLECTION;
const WRITTEN = [
  OFFERS,
  DEEPLINKS,
  USERS,
  FEE_RATES,
  SHOPS,
  RESERVATIONS,
  RECEIPTS,
];

const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

type Row = Record<string, unknown>;

/** A fixed id, so a recording never holds a generated one. */
const oid = (group: string, n: number): Types.ObjectId =>
  new Types.ObjectId(`0f${group}${n.toString(16).padStart(20, '0')}`);

const BASE_NOW = new Date('2026-11-19T05:00:00.000Z');
const STEP_MS = 10 * 60_000;
/** A step's own clock: 10 minutes per step number, a letter adding 2 more. */
const clockOf = (name: string): Date => {
  const [, number, letter] = /^(\d+)([a-z]?)/.exec(name) ?? [];
  const extra = letter ? (letter.charCodeAt(0) - 96) * 2 : 0;
  return new Date(
    BASE_NOW.getTime() + Number(number) * STEP_MS + extra * 60_000,
  );
};

const MEMBER = oid('a1', 1);
const OTHER_MEMBER = oid('a1', 2);
const AI_MEMBER = oid('a1', 3);
const AI_EMAIL = 'ai.member@example.test';
const CARD = oid('b1', 1);
const OTHER_CARD = oid('b1', 2);
const MANUAL_CARD = oid('b1', 9);
const MISSING_CARD = oid('b1', 99);
const OFFER = 7001;
const MERCHANT = 8001;
const MANUAL_OFFER = 9001;
const SHOP = 3001;
const XTRA_LINK = 'https://invol.co/xtra-3001';
const TARGET = 'https://shop.example.test/p/1';
const OTHER_TARGET = 'https://shop.example.test/p/2';
const STAMP = new Date('2026-11-18T05:00:00.000Z');
const TRACKED = 'https://invol.co/minted-7001';

const sha256 = (text: string): string =>
  createHash('sha256').update(text, 'utf8').digest('hex');
/** The stored hash of a destination: an empty one is the general sentinel. */
const hashOf = (destination: string): string =>
  sha256(destination ? destination : INVOLVE_GENERAL_DESTINATION_SENTINEL);
const reservationIdOf = (user: Types.ObjectId, destination: string): string =>
  sha256(
    ['involve', user.toHexString(), OFFER, MERCHANT, hashOf(destination)].join(
      ':',
    ),
  );

/** A row with no `undefined` value: a store keeps that as null. */
function stored(fields: Row): Row {
  return Object.fromEntries(
    Object.entries(fields).filter(([, value]) => value !== undefined),
  );
}

const member = (
  id: Types.ObjectId,
  name: string,
  email = `${name}@example.test`,
): Row => ({
  _id: id,
  id_firebase: `recorded-${name}`,
  username: name,
  name,
  email,
});

/** The card the member taps: a live Involve programme. */
const card = (fields: Row = {}): Row =>
  stored({
    _id: CARD,
    source: 'involve',
    offer_id: OFFER,
    merchant_id: MERCHANT,
    offer_name: 'Recorded Shop',
    offer_name_display: 'Recorded Shop',
    status: 'approved',
    disabled: false,
    partner_availability: 'available',
    cashback_allowed: true,
    preview_url: 'https://shop.example.test/',
    tracking_link: 'https://invol.co/rec-7001',
    ...fields,
  });

/** Another live programme, which no step may change. */
const otherCard = (fields: Row = {}): Row =>
  card({
    _id: OTHER_CARD,
    offer_id: OFFER + 1,
    merchant_id: MERCHANT + 1,
    offer_name: 'Another Shop',
    offer_name_display: 'Another Shop',
    preview_url: 'https://other.example.test/',
    tracking_link: 'https://invol.co/rec-7002',
    consecutive_mint_failures: 9,
    ...fields,
  });

/** A row of the exact destination cache for the member, the card and a target. */
const exactRow = (n: number, target: string, fields: Row = {}): Row =>
  stored({
    _id: oid('d1', n),
    offer_id: OFFER,
    merchant_id: MERCHANT,
    user_id: MEMBER,
    deeplink: `https://invol.co/cached-w${n}`,
    click_date: [STAMP],
    source: 'involve',
    destination_url: target,
    destination_hash: hashOf(target),
    createdAt: STAMP,
    updatedAt: STAMP,
    __v: 0,
    ...fields,
  });

/** A hashless legacy general row: Involve, no destination. */
const legacyRow = (n: number, fields: Row = {}): Row =>
  stored({
    _id: oid('d2', n),
    offer_id: OFFER,
    merchant_id: MERCHANT,
    user_id: MEMBER,
    deeplink: `https://invol.co/legacy-w${n}`,
    click_date: [STAMP],
    source: 'involve',
    destination_url: '',
    createdAt: STAMP,
    updatedAt: STAMP,
    ...fields,
  });

/** The Xtra shop of the card, with its own pre-minted link. */
const xtraShop = (): Row => ({
  _id: oid('e1', 1),
  source: 'involve_shopeextra',
  shopId: SHOP,
  marketplace: 'shopee',
  shopName: 'Recorded Xtra Shop',
  shopLink: 'https://shop.example.test/xtra',
  country: 'TH',
  cashbackRate: 0.015,
  offerId: CARD,
  trackingLink: XTRA_LINK,
  active: true,
});

/** A click row of the Xtra flow: no destination and no hash. */
const xtraClickRow = (n: number, fields: Row = {}): Row =>
  stored({
    _id: oid('d3', n),
    source: 'involve_xtra_click',
    user_id: MEMBER,
    offer_id: OFFER,
    merchant_id: MERCHANT,
    deeplink: `https://invol.co/xtra-earlier-${n}`,
    click_date: [STAMP],
    createdAt: STAMP,
    updatedAt: STAMP,
    __v: 0,
    ...fields,
  });

const minutesBefore = (from: Date, n: number): Date =>
  new Date(from.getTime() - n * 60_000);

/** A mint reservation for the member, the card and a destination. */
const reservation = (
  status: string,
  now: Date,
  destination: string,
  fields: Row = {},
): Row => ({
  _id: reservationIdOf(MEMBER, destination),
  source: 'involve',
  user_id: MEMBER,
  offer_id: OFFER,
  merchant_id: MERCHANT,
  destination_hash: hashOf(destination),
  destination_url: destination,
  status,
  owner_token: 'seeded-owner',
  attempt_token: 'seeded-attempt',
  lease_expires_at: minutesBefore(now, -2),
  created_at: minutesBefore(now, 60),
  updated_at: minutesBefore(now, 60),
  ...fields,
});

/** The request of a mint, a poll and a page: a programme and a target, or none. */
const request = (target = '') => ({
  offer_id: OFFER,
  merchant_id: MERCHANT,
  deeplink: target,
});

// ---------------------------------------------------------------------------
// The Involve HTTP boundary: axios's own adapter, so axios builds the request
// exactly as it would send it. A call nobody queued fails as a network error
// and is kept apart, so an extra call can never pass unseen.
// ---------------------------------------------------------------------------
const INVOLVE_ENDPOINT = 'https://api.involve.asia/api';

type Reply = { status: number; data: unknown };
type Wire = {
  method: string;
  path: string;
  authorization?: string;
  body: unknown;
  timeout?: number;
  unscripted?: true;
};

const outbound: Wire[] = [];
const unscripted: Wire[] = [];
const scripts: Record<string, Reply[]> = {};

function parseBody(data: unknown): unknown {
  if (typeof data !== 'string') return data ?? null;
  try {
    return JSON.parse(data);
  } catch {
    return data;
  }
}

async function involveTransport(config: InternalAxiosRequestConfig) {
  const url = String(config.url);
  const sentPath = url.startsWith(INVOLVE_ENDPOINT)
    ? url.slice(INVOLVE_ENDPOINT.length)
    : url;
  const authorization = config.headers?.get?.('Authorization');
  const wire: Wire = {
    method: String(config.method).toUpperCase(),
    path: sentPath,
    ...(authorization ? { authorization: String(authorization) } : {}),
    body: parseBody(config.data),
    timeout: config.timeout,
  };
  const next = scripts[sentPath]?.shift();
  if (!next) {
    outbound.push({ ...wire, unscripted: true });
    unscripted.push({ ...wire, unscripted: true });
    throw new AxiosError('unscripted call', AxiosError.ERR_NETWORK, config);
  }
  outbound.push(wire);
  const response = {
    data: next.data,
    status: next.status,
    statusText: String(next.status),
    headers: {},
    config,
    request: {},
  };
  if (next.status >= 200 && next.status < 300) return response;
  throw new AxiosError(
    `Request failed with status code ${next.status}`,
    next.status >= 500
      ? AxiosError.ERR_BAD_RESPONSE
      : AxiosError.ERR_BAD_REQUEST,
    config,
    {},
    response,
  );
}

// ---------------------------------------------------------------------------
// Stand-ins. Every call is kept in one ordered list.
// ---------------------------------------------------------------------------
type Call = { service: string; method: string; [key: string]: unknown };
const collaboratorCalls: Call[] = [];
const cacheStore = new Map<string, unknown>();

const cacheStandIn = {
  get: async (key: string) => {
    collaboratorCalls.push({ service: 'cache', method: 'get', key });
    return cacheStore.get(key);
  },
  set: async (key: string, value: unknown, ttl?: number) => {
    collaboratorCalls.push({ service: 'cache', method: 'set', key, ttl });
    cacheStore.set(key, value);
    return value;
  },
  del: async (key: string) => {
    collaboratorCalls.push({ service: 'cache', method: 'del', key });
    cacheStore.delete(key);
    return true;
  },
};

const activityStandIn = {
  append: async (input: unknown) => {
    collaboratorCalls.push({
      service: 'admin-activity',
      method: 'append',
      input,
    });
  },
};

const opsAlertStandIn = {
  dispatch: async (input: unknown) => {
    collaboratorCalls.push({ service: 'ops-alert', method: 'dispatch', input });
    return { status: 'skipped' };
  },
};

/**
 * Where a step's second writer writes: after the quota check, before the
 * index check of a cache hit, or after the n-th read of the exact link.
 */
type Hooks = {
  onQuota?: () => Promise<void>;
  beforeIndexCheck?: () => Promise<void>;
  afterExactRead?: (call: number) => Promise<void>;
};

/** A row effect with every key in order (see the header on upserted rows). */
function withSortedKeys(inner: EffectSource): EffectSource {
  const sorted = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(sorted);
    if (value && typeof value === 'object') {
      return Object.fromEntries(
        Object.entries(value as Row)
          .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
          .map(([key, inside]) => [key, sorted(inside)]),
      );
    }
    return value;
  };
  return {
    begin: () => inner.begin(),
    end: async () => sorted(await inner.end()),
  };
}

const listEffect = (list: unknown[]): EffectSource => ({
  begin: () => {
    list.length = 0;
  },
  end: () => list.splice(0),
});

/** Every Nest level and `console` call of a step, on every channel. */
function everyLog(): EffectSource {
  let capture: EveryLogCapture | undefined;
  return {
    begin() {
      capture?.restore();
      capture = captureEveryLog();
    },
    end() {
      const calls = (capture?.calls ?? []).map((call) => ({
        via: call.via,
        args: call.args.map(String),
      }));
      const writes = [...(capture?.writes ?? [])];
      capture?.restore();
      capture = undefined;
      return { calls, writes };
    },
  };
}

/**
 * What a call answered, or the part of its error a caller reads. `json` is
 * the answer as the text `JSON.stringify` makes of it, so the order of its
 * keys is recorded too.
 */
async function outcome(run: () => Promise<unknown>): Promise<Row> {
  try {
    const value = await run();
    return {
      ok: true,
      value: value === undefined ? null : value,
      json: JSON.stringify(value ?? null),
    };
  } catch (error) {
    if (error instanceof HttpException) {
      return {
        ok: false,
        name: error.constructor.name,
        status: error.getStatus(),
        response: error.getResponse(),
      };
    }
    const driver = error as {
      name?: string;
      code?: number;
      codeName?: string;
      message?: string;
    };
    return {
      ok: false,
      name: driver.name,
      code: driver.code,
      codeName: driver.codeName,
      message: driver.message,
    };
  }
}

/** The two circuit writes of the service, which a mint calls on its own card. */
type CircuitWrites = {
  recordBrandMintCircuitFailure(
    offerObjectId: Types.ObjectId | undefined,
    options?: { hideCatalog?: boolean },
  ): Promise<void>;
  recordBrandMintCircuitSuccess(
    offerObjectId: Types.ObjectId | undefined,
  ): Promise<void>;
};

/** The two tap writes, spied only to wait for a tap that is not awaited. */
type TapWrites = Record<
  'recordExactTap' | 'recordLegacyTap',
  (...args: unknown[]) => Promise<void>
>;

describeLocalMongo(
  'InvolveService click, tap and circuit writes, recorded service output (#6465 Part 6)',
  () => {
    jest.setTimeout(120_000);

    // Nothing may leave the process.
    const savedAdapter = axios.defaults.adapter;
    axios.defaults.adapter = involveTransport;

    let monitored: Connection;
    let plain: Connection;
    let offers: Model<Offer>;
    let deeplinks: Model<Deeplink>;
    let users: Model<UserDocument>;
    let categories: Model<Category>;
    let conversions: Model<Conversion>;
    let feeRates: Model<FeeRate>;
    let shops: Model<InvolveShop>;
    /** The step's service, built before its recording starts. */
    let on: InvolveService;
    const savedEnv = new Map<string, string | undefined>();
    const ENV: Record<string, string | undefined> = {
      // A host added through the ops setting would make an untrusted link
      // trusted, so the steps run with the built-in list only.
      INVOLVE_TRACKING_HOSTS: undefined,
      INVOLVE_SECRET: 'recorded-involve-secret',
      // On, so a step that hides a live row records its ops email and a step
      // that hides a row that was not live records that it sends none.
      CATALOGUE_VISIBILITY_EMAILS_ENABLED: '1',
    };

    const conn = () => plain;
    const replay = recordedServiceCalls(
      path.join(__dirname, '../test-support/recorded/involve-click-write'),
      {
        effects: {
          logs: everyLog(),
          outbound: listEffect(outbound),
          collaborators: listEffect(collaboratorCalls),
          commands: mongoCommandLog(() => monitored, WRITTEN),
          exact: exactCommandLog(() => monitored, WRITTEN),
          offerRows: changedRowsIn(conn, OFFERS),
          deeplinkRows: withSortedKeys(
            changedRowsIn(conn, DEEPLINKS, { omitInsertedId: true }),
          ),
          reservationRows: changedRowsIn(conn, RESERVATIONS),
          receiptRows: changedRowsIn(conn, RECEIPTS),
        },
      },
    );

    beforeAll(async () => {
      for (const [key, value] of Object.entries(ENV)) {
        savedEnv.set(key, process.env[key]);
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
      const uri = localMongoDatabaseUri(baseMongoUri!, DATABASE);
      monitored = await mongoose
        .createConnection(uri, {
          autoIndex: false,
          autoCreate: false,
          monitorCommands: true,
        })
        .asPromise();
      plain = await mongoose
        .createConnection(uri, { autoIndex: false, autoCreate: false })
        .asPromise();
      await plain.dropDatabase();
      offers = monitored.model(Offer.name, OfferSchema);
      deeplinks = monitored.model(Deeplink.name, DeeplinkSchema);
      users = monitored.model<UserDocument>(User.name, UserSchema);
      categories = monitored.model(Category.name, CategorySchema);
      conversions = monitored.model(Conversion.name, ConversionSchema);
      feeRates = monitored.model(FeeRate.name, FeeRateSchema);
      shops = monitored.model(InvolveShop.name, InvolveShopSchema);
      const reservations = monitored.model(
        AffiliateMintReservation.name,
        AffiliateMintReservationSchema,
      );
      const receipts = monitored.model(
        GototrackActivationEvent.name,
        GototrackActivationEventSchema,
      );
      // The real unique indexes: a seed the collections could not hold is
      // refused, and a lost insert meets the index's own duplicate-key error.
      for (const model of [
        offers,
        deeplinks,
        users,
        feeRates,
        shops,
        reservations,
        receipts,
      ] as Model<unknown>[]) {
        await model.createCollection();
      }
      await offers.createIndexes();
      await deeplinks.createIndexes();

      expect(offers.db.name).toBe(DATABASE);
      expect(offers.collection.name).toBe(OFFERS);
      expect(deeplinks.collection.name).toBe(DEEPLINKS);
      expect(users.collection.name).toBe(USERS);
      expect(feeRates.collection.name).toBe(FEE_RATES);
      expect(shops.collection.name).toBe(SHOPS);
      expect(reservations.collection.name).toBe(RESERVATIONS);
      expect(receipts.collection.name).toBe(RECEIPTS);

      jest.useFakeTimers({
        now: BASE_NOW,
        // Only Date is frozen: the driver's and Nest's timers run as usual.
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
    });

    afterAll(async () => {
      jest.useRealTimers();
      axios.defaults.adapter = savedAdapter;
      for (const [key, value] of savedEnv) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
      await plain?.dropDatabase().catch(() => undefined);
      await monitored?.close();
      await plain?.close();
      const orphans = replay.unreplayed();
      if (orphans.length > 0) {
        throw new Error(`No step replayed ${orphans.join(', ')}`);
      }
    });

    /** Makes MongoDB refuse the writes of one collection that fail `validator`. */
    async function refuseWrites(
      collection: string,
      validator: Row,
    ): Promise<void> {
      await plain.db!.command({
        collMod: collection,
        validator,
        validationLevel: 'strict',
        validationAction: 'error',
      });
    }

    async function allowWrites(): Promise<void> {
      for (const collection of WRITTEN) {
        await plain.db!.command({
          collMod: collection,
          validator: {},
          validationLevel: 'off',
        });
      }
    }

    type Seed = Partial<
      Record<
        | 'users'
        | 'offers'
        | 'deeplinks'
        | 'reservations'
        | 'feeRates'
        | 'shops',
        Row[]
      >
    >;

    /**
     * A step's start: its own clock, the generators at zero, the tables it
     * writes emptied and seeded, the token cache warm, the Involve replies it
     * names queued, and a new service. `hooks` names where a second writer
     * writes.
     */
    async function prepare(
      name: string,
      seed: Seed,
      options: { involve?: Record<string, Reply[]>; hooks?: Hooks } = {},
    ): Promise<void> {
      jest.setSystemTime(clockOf(name));
      const objectId = Types.ObjectId as unknown as {
        PROCESS_UNIQUE: Uint8Array;
        index: number;
      };
      objectId.PROCESS_UNIQUE = new Uint8Array([1, 2, 3, 4, 5]);
      objectId.index = 0;
      (
        globalThis as unknown as Record<string, number>
      ).__involveClickWriteUuid = 0;
      await allowWrites();
      for (const collection of WRITTEN) {
        await plain.db!.collection(collection).deleteMany({});
      }
      const insert = async (collection: string, rows: Row[] = []) => {
        if (rows.length > 0) {
          await plain.db!.collection(collection).insertMany(rows);
        }
      };
      await insert(USERS, seed.users);
      await insert(OFFERS, seed.offers);
      await insert(DEEPLINKS, seed.deeplinks);
      await insert(RESERVATIONS, seed.reservations);
      await insert(FEE_RATES, seed.feeRates);
      await insert(SHOPS, seed.shops);
      cacheStore.clear();
      cacheStore.set('access_token_involve', 'recorded-token-0');
      unscripted.length = 0;
      for (const key of Object.keys(scripts)) delete scripts[key];
      for (const [sentPath, replies] of Object.entries(options.involve ?? {})) {
        scripts[sentPath] = [...replies];
      }
      on = await service(options.hooks);
    }

    /**
     * A new service on the models of the step's database, resolved by Nest
     * from its tokens, so its state (the index readiness, the offer index)
     * starts empty in every step. The ports are the real adapters. It is
     * built before the recording starts, so Nest's own boot line is not in
     * a recording.
     */
    async function service(hooks: Hooks = {}): Promise<InvolveService> {
      const storageIndex = new MongoInvolveStorageIndexAdapter(
        offers,
        deeplinks,
      );
      if (hooks.beforeIndexCheck) {
        const has = storageIndex.hasDestinationIdentityIndex.bind(storageIndex);
        storageIndex.hasDestinationIdentityIndex = async () => {
          await hooks.beforeIndexCheck?.();
          return has();
        };
      }
      const reads = new MongoInvolveReadAdapter(
        offers,
        conversions,
        feeRates,
        shops,
        deeplinks,
      );
      if (hooks.afterExactRead) {
        const find = reads.findExactDestination.bind(reads);
        let call = 0;
        reads.findExactDestination = async (read) => {
          const found = await find(read);
          call += 1;
          await hooks.afterExactRead?.(call);
          return found;
        };
      }
      const quotaStandIn = {
        assertAllows: async (userId: string, merchantId: number) => {
          collaboratorCalls.push({
            service: 'mint-quota',
            method: 'assertAllows',
            userId,
            merchantId,
          });
          await hooks.onQuota?.();
        },
      };
      const moduleRef = await Test.createTestingModule({
        providers: [
          InvolveService,
          // #6398 Part 7a: InvolveService takes the catalogue port.
          AFFILIATE_CATALOGUE_PORT_PROVIDER,
          // #6465 Part 8: InvolveService takes the mint reservation port.
          INVOLVE_MINT_RESERVATION_PORT_PROVIDER,
          INVOLVE_CATALOGUE_SYNC_PORT_PROVIDER,
          // #6465 Part 11: and the tracking-hop writes.
          INVOLVE_TRACKING_LIVENESS_PORT_PROVIDER,
          {
            provide: getModelToken(InvolveTrackingLivenessRun.name),
            useValue: {},
          },
          { provide: CACHE_MANAGER, useValue: cacheStandIn },
          { provide: getModelToken(Offer.name), useValue: offers },
          { provide: getModelToken(PartnerFeedBaseline.name), useValue: {} },
          { provide: getModelToken(Brand.name), useValue: {} },
          { provide: getModelToken(Deeplink.name), useValue: deeplinks },
          { provide: getModelToken(User.name), useValue: users },
          { provide: getModelToken(Category.name), useValue: categories },
          { provide: getModelToken(Conversion.name), useValue: conversions },
          { provide: getModelToken(FeeRate.name), useValue: feeRates },
          { provide: getModelToken(InvolveShop.name), useValue: shops },
          { provide: CategoryIntegrityService, useValue: {} },
          { provide: InvolveStorageIndexPort, useValue: storageIndex },
          { provide: InvolveReadPort, useValue: reads },
          { provide: UserReadPort, useValue: new MongoUserReadAdapter(users) },
          // The one provider the move added: before it, the service sent
          // these writes itself, on the same three models.
          {
            provide: InvolveClickWritePort,
            useValue: new MongoInvolveClickWriteAdapter(
              offers,
              deeplinks,
              users,
            ),
          },
          { provide: OpsAlertService, useValue: opsAlertStandIn },
          { provide: InvolveMintQuotaService, useValue: quotaStandIn },
          { provide: AdminActivityService, useValue: activityStandIn },
        ],
      }).compile();
      return moduleRef.get(InvolveService);
    }

    /** Runs a step, and fails it if an Involve call was not queued. */
    async function step(
      name: string,
      call: string,
      run: () => Promise<unknown>,
      start: () => Promise<unknown>,
    ): Promise<void> {
      try {
        await replay(name, call, run, async () => {
          await start();
        });
        expect(unscripted).toEqual([]);
      } finally {
        await allowWrites();
      }
    }

    /**
     * The page's read, then its tap. The tap is not awaited by the service,
     * so the step waits for the write the tap started. `between` is a second
     * writer that writes after the read and before the tap.
     */
    const tapOf =
      (
        target: string,
        tap: 'recordExactTap' | 'recordLegacyTap',
        between?: () => Promise<void>,
      ) =>
      () =>
        outcome(async () => {
          const taps = jest.spyOn(on as unknown as TapWrites, tap);
          const served = await on.readCachedDestinationForUser(
            request(target),
            MEMBER.toHexString(),
          );
          if (!served) return null;
          await between?.();
          served.recordTap();
          await Promise.all(taps.mock.results.map((result) => result.value));
          return { deeplink: served.deeplink, taps: taps.mock.calls.length };
        });

    const mint = (target: string) => () =>
      outcome(() => on.createAffiliate(request(target), MEMBER.toHexString()));

    const circuitFailure =
      (id: Types.ObjectId | undefined, options?: { hideCatalog?: boolean }) =>
      () =>
        outcome(() =>
          (on as unknown as CircuitWrites).recordBrandMintCircuitFailure(
            id,
            options,
          ),
        );

    const circuitSuccess = (id: Types.ObjectId | undefined) => () =>
      outcome(() =>
        (on as unknown as CircuitWrites).recordBrandMintCircuitSuccess(id),
      );

    const deeplinkRows = () => plain.db!.collection(DEEPLINKS);

    // --- the tap time of a served link ------------------------------------
    it('01-exact-tap-appends-to-the-served-row-alone', async () => {
      // Each other row differs from the served one in one field alone.
      const name = '01-exact-tap-appends-to-the-served-row-alone';
      await step(
        name,
        'readCachedDestinationForUser:target, then recordTap',
        tapOf(TARGET, 'recordExactTap'),
        () =>
          prepare(name, {
            offers: [card()],
            deeplinks: [
              exactRow(1, TARGET),
              exactRow(11, TARGET, { user_id: OTHER_MEMBER }),
              exactRow(12, TARGET, { offer_id: OFFER + 1 }),
              exactRow(13, TARGET, { merchant_id: MERCHANT + 1 }),
              exactRow(14, OTHER_TARGET),
              exactRow(15, TARGET, { source: 'involve_xtra_click' }),
            ],
          }),
      );
    });

    it('02-exact-tap-refused-by-the-store-is-logged-not-thrown', async () => {
      const name = '02-exact-tap-refused-by-the-store-is-logged-not-thrown';
      await step(
        name,
        'readCachedDestinationForUser:target, then recordTap (store refuses)',
        tapOf(TARGET, 'recordExactTap'),
        async () => {
          await prepare(name, {
            offers: [card()],
            deeplinks: [exactRow(2, TARGET)],
          });
          await refuseWrites(DEEPLINKS, {
            'click_date.1': { $exists: false },
          });
        },
      );
    });

    it('03-exact-tap-on-a-row-deleted-since-the-read-changes-nothing', async () => {
      const name =
        '03-exact-tap-on-a-row-deleted-since-the-read-changes-nothing';
      await step(
        name,
        'readCachedDestinationForUser:target, row deleted, then recordTap',
        tapOf(TARGET, 'recordExactTap', async () => {
          await deeplinkRows().deleteOne({ _id: oid('d1', 3) });
        }),
        () =>
          prepare(name, {
            offers: [card()],
            deeplinks: [
              exactRow(3, TARGET),
              exactRow(31, TARGET, { user_id: OTHER_MEMBER }),
            ],
          }),
      );
    });

    it('04-legacy-tap-appends-to-the-served-row-alone', async () => {
      const name = '04-legacy-tap-appends-to-the-served-row-alone';
      await step(
        name,
        'readCachedDestinationForUser:general, then recordTap',
        tapOf('', 'recordLegacyTap'),
        () =>
          prepare(name, {
            offers: [card()],
            deeplinks: [
              legacyRow(4),
              legacyRow(41, { user_id: OTHER_MEMBER }),
              legacyRow(42, { offer_id: OFFER + 1 }),
            ],
          }),
      );
    });

    it('05-legacy-tap-skips-a-row-that-gained-a-hash-since-the-read', async () => {
      // Another replica made the row an exact one. The tap's filter still
      // asks for a row with no hash, so it appends nothing.
      const name =
        '05-legacy-tap-skips-a-row-that-gained-a-hash-since-the-read';
      await step(
        name,
        'readCachedDestinationForUser:general, row gains a hash, then recordTap',
        tapOf('', 'recordLegacyTap', async () => {
          await deeplinkRows().updateOne(
            { _id: oid('d2', 5) },
            { $set: { destination_hash: hashOf('') } },
          );
        }),
        () => prepare(name, { offers: [card()], deeplinks: [legacyRow(5)] }),
      );
    });

    it('06-legacy-tap-refused-by-the-store-is-logged-not-thrown', async () => {
      const name = '06-legacy-tap-refused-by-the-store-is-logged-not-thrown';
      await step(
        name,
        'readCachedDestinationForUser:general, then recordTap (store refuses)',
        tapOf('', 'recordLegacyTap'),
        async () => {
          await prepare(name, { offers: [card()], deeplinks: [legacyRow(6)] });
          await refuseWrites(DEEPLINKS, {
            'click_date.1': { $exists: false },
          });
        },
      );
    });

    // --- a cache hit whose row changes under the request -------------------
    it('07-cache-hit-touch-finds-the-row-gone-and-answers-the-row-it-read', async () => {
      const name =
        '07-cache-hit-touch-finds-the-row-gone-and-answers-the-row-it-read';
      await step(
        name,
        'createAffiliate:target, row deleted before the touch',
        mint(TARGET),
        () =>
          prepare(
            name,
            {
              users: [member(MEMBER, 'member')],
              offers: [card()],
              deeplinks: [
                exactRow(7, TARGET),
                exactRow(71, TARGET, { user_id: OTHER_MEMBER }),
              ],
            },
            {
              hooks: {
                beforeIndexCheck: async () => {
                  await deeplinkRows().deleteOne({ _id: oid('d1', 7) });
                },
              },
            },
          ),
      );
    });

    // --- the end of a mint whose cache row another writer made -------------
    it('08-finalize-touches-a-row-another-writer-cached-meanwhile', async () => {
      // The request found no cached link. Another replica finished the same
      // mint and cached its row before this one reached the reservation.
      const name = '08-finalize-touches-a-row-another-writer-cached-meanwhile';
      const now = clockOf(name);
      await step(
        name,
        'createAffiliate:general, winner caches the row after the cache miss',
        mint(''),
        () =>
          prepare(
            name,
            {
              users: [member(MEMBER, 'member')],
              offers: [card()],
              reservations: [
                reservation('committed', now, '', {
                  tracked_deeplink: TRACKED,
                  provider_started_at: minutesBefore(now, 5),
                  provider_succeeded_at: minutesBefore(now, 4),
                  committed_at: minutesBefore(now, 3),
                }),
              ],
            },
            {
              hooks: {
                onQuota: async () => {
                  await deeplinkRows().insertOne(
                    exactRow(8, '', { deeplink: TRACKED }),
                  );
                },
              },
            },
          ),
      );
    });

    it('09-cache-insert-loses-the-race-and-serves-the-winners-row', async () => {
      // The partner already minted (the reservation holds the link). Another
      // replica inserts the cache row between this request's last read and
      // its own insert, so the unique index refuses the insert.
      const name = '09-cache-insert-loses-the-race-and-serves-the-winners-row';
      const now = clockOf(name);
      await step(
        name,
        'createAffiliate:target, winner inserts the row before the cache insert',
        mint(TARGET),
        () =>
          prepare(
            name,
            {
              users: [member(MEMBER, 'member')],
              offers: [card()],
              reservations: [
                reservation('provider_succeeded', now, TARGET, {
                  tracked_deeplink: TRACKED,
                  provider_started_at: minutesBefore(now, 5),
                  provider_succeeded_at: minutesBefore(now, 4),
                }),
              ],
            },
            {
              hooks: {
                // Call 1 is the cache read of the request; call 2 is the
                // read that decides to insert.
                afterExactRead: async (call) => {
                  if (call === 2) {
                    await deeplinkRows().insertOne(
                      exactRow(9, TARGET, { deeplink: TRACKED }),
                    );
                  }
                },
              },
            },
          ),
      );
    });

    // --- the brand mint circuit: counting a failure ------------------------
    it('10-circuit-failure-below-the-threshold-counts-and-hides-nothing', async () => {
      const name =
        '10-circuit-failure-below-the-threshold-counts-and-hides-nothing';
      await step(
        name,
        'recordBrandMintCircuitFailure:below-threshold',
        circuitFailure(CARD),
        () =>
          prepare(name, {
            offers: [card({ consecutive_mint_failures: 3 }), otherCard()],
          }),
      );
    });

    it('11-circuit-tenth-failure-hides-a-live-row', async () => {
      const name = '11-circuit-tenth-failure-hides-a-live-row';
      await step(
        name,
        'recordBrandMintCircuitFailure:tenth-live',
        circuitFailure(CARD),
        () =>
          prepare(name, {
            offers: [card({ consecutive_mint_failures: 9 }), otherCard()],
          }),
      );
    });

    it.each([
      ['12a', 'switched-off', { disabled: true }],
      ['12b', 'pending-review', { status: 'pending_review' }],
      ['12c', 'rejected', { status: 'rejected' }],
      ['12d', 'cashback-forbidden', { cashback_allowed: false }],
    ] as const)(
      '%s-circuit-tenth-failure-hides-a-listed-row-that-is-%s-as-not-live',
      async (number, state, fields) => {
        // The row left the live set after the mint read it. The first hide
        // matches nothing, the second hides it and marks it not live.
        const name = `${number}-circuit-tenth-failure-hides-a-listed-row-that-is-${state}-as-not-live`;
        await step(
          name,
          `recordBrandMintCircuitFailure:tenth-${state}`,
          circuitFailure(CARD),
          () =>
            prepare(name, {
              offers: [
                card({ consecutive_mint_failures: 9, ...fields }),
                otherCard(),
              ],
            }),
        );
      },
    );

    it('13-circuit-tenth-failure-on-a-row-hidden-already-keeps-its-reason', async () => {
      const name =
        '13-circuit-tenth-failure-on-a-row-hidden-already-keeps-its-reason';
      await step(
        name,
        'recordBrandMintCircuitFailure:tenth-hidden-already',
        circuitFailure(CARD),
        () =>
          prepare(name, {
            offers: [
              card({
                consecutive_mint_failures: 9,
                partner_availability: 'unavailable',
                partner_hidden_reason: 'partner_dropped',
                partner_hidden_at: STAMP,
                partner_hidden_by_type: 'system',
                partner_hidden_by_id: 'partner-sync:involve',
                partner_hidden_by_label: 'Involve sync',
                partner_hidden_was_live: true,
                partner_last_synced_at: STAMP,
              }),
              otherCard(),
            ],
          }),
      );
    });

    it('14-circuit-tenth-failure-never-hides-a-row-the-team-pinned', async () => {
      const name = '14-circuit-tenth-failure-never-hides-a-row-the-team-pinned';
      await step(
        name,
        'recordBrandMintCircuitFailure:tenth-skip-auto-hide',
        circuitFailure(CARD),
        () =>
          prepare(name, {
            offers: [
              card({
                consecutive_mint_failures: 9,
                tracking_liveness_skip_auto_hide: true,
              }),
              otherCard(),
            ],
          }),
      );
    });

    it('15-circuit-tenth-failure-counted-without-a-hide-when-asked', async () => {
      const name = '15-circuit-tenth-failure-counted-without-a-hide-when-asked';
      await step(
        name,
        'recordBrandMintCircuitFailure:tenth-hideCatalog-false',
        circuitFailure(CARD, { hideCatalog: false }),
        () =>
          prepare(name, {
            offers: [card({ consecutive_mint_failures: 9 }), otherCard()],
          }),
      );
    });

    it('16-circuit-failure-for-a-row-that-is-gone-writes-nothing', async () => {
      const name = '16-circuit-failure-for-a-row-that-is-gone-writes-nothing';
      await step(
        name,
        'recordBrandMintCircuitFailure:no-such-row',
        circuitFailure(MISSING_CARD),
        () => prepare(name, { offers: [otherCard()] }),
      );
    });

    it('17-circuit-count-refused-by-the-store-is-swallowed', async () => {
      const name = '17-circuit-count-refused-by-the-store-is-swallowed';
      await step(
        name,
        'recordBrandMintCircuitFailure:count-refused',
        circuitFailure(CARD),
        async () => {
          await prepare(name, {
            offers: [card({ consecutive_mint_failures: 9 }), otherCard()],
          });
          await refuseWrites(OFFERS, {
            consecutive_mint_failures: { $not: { $gte: 10 } },
          });
        },
      );
    });

    it('18-circuit-live-hide-refused-falls-to-the-listed-hide', async () => {
      const name = '18-circuit-live-hide-refused-falls-to-the-listed-hide';
      await step(
        name,
        'recordBrandMintCircuitFailure:live-hide-refused',
        circuitFailure(CARD),
        async () => {
          await prepare(name, {
            offers: [card({ consecutive_mint_failures: 9 }), otherCard()],
          });
          await refuseWrites(OFFERS, {
            partner_hidden_was_live: { $ne: true },
          });
        },
      );
    });

    it('19-circuit-both-hides-refused-falls-to-the-plain-unavailable-write', async () => {
      const name =
        '19-circuit-both-hides-refused-falls-to-the-plain-unavailable-write';
      await step(
        name,
        'recordBrandMintCircuitFailure:both-hides-refused',
        circuitFailure(CARD),
        async () => {
          await prepare(name, {
            offers: [card({ consecutive_mint_failures: 9 }), otherCard()],
          });
          await refuseWrites(OFFERS, {
            partner_hidden_reason: { $ne: 'mint_failures' },
          });
        },
      );
    });

    it('20-circuit-every-hide-refused-is-swallowed', async () => {
      const name = '20-circuit-every-hide-refused-is-swallowed';
      await step(
        name,
        'recordBrandMintCircuitFailure:every-hide-refused',
        circuitFailure(CARD),
        async () => {
          await prepare(name, {
            offers: [card({ consecutive_mint_failures: 9 }), otherCard()],
          });
          await refuseWrites(OFFERS, {
            partner_availability: { $ne: 'unavailable' },
          });
        },
      );
    });

    // --- the brand mint circuit: a success ---------------------------------
    it('21-circuit-success-resets-the-count-and-leaves-a-hidden-row-hidden', async () => {
      const name =
        '21-circuit-success-resets-the-count-and-leaves-a-hidden-row-hidden';
      await step(
        name,
        'recordBrandMintCircuitSuccess:hidden-row',
        circuitSuccess(CARD),
        () =>
          prepare(name, {
            offers: [
              card({
                consecutive_mint_failures: 10,
                mint_circuit_last_failure_at: STAMP,
                mint_circuit_updated_at: STAMP,
                partner_availability: 'unavailable',
                partner_hidden_reason: 'mint_failures',
                partner_hidden_at: STAMP,
                partner_hidden_was_live: true,
              }),
              otherCard(),
            ],
          }),
      );
    });

    it('22-circuit-success-refused-by-the-store-is-swallowed', async () => {
      const name = '22-circuit-success-refused-by-the-store-is-swallowed';
      await step(
        name,
        'recordBrandMintCircuitSuccess:refused',
        circuitSuccess(CARD),
        async () => {
          await prepare(name, {
            offers: [card({ consecutive_mint_failures: 4 }), otherCard()],
          });
          await refuseWrites(OFFERS, {
            consecutive_mint_failures: { $ne: 0 },
          });
        },
      );
    });

    it('23-circuit-writes-without-a-stored-card-send-nothing', async () => {
      // A mint on an offer the catalogue does not hold has no row to count on.
      const name = '23-circuit-writes-without-a-stored-card-send-nothing';
      await step(
        name,
        'recordBrandMintCircuitFailure:no-id, then recordBrandMintCircuitSuccess:no-id',
        async () => [
          await circuitFailure(undefined)(),
          await circuitSuccess(undefined)(),
        ],
        () => prepare(name, { offers: [otherCard()] }),
      );
    });

    // --- a relink whose repair the store refuses ---------------------------
    it('24-relink-repair-refused-by-the-store-keeps-the-partner-refusal', async () => {
      // The partner refuses the card's programme (422) and lists one
      // replacement. The repair is refused, so the refusal stands, the
      // failure is counted and the card stays listed.
      const name =
        '24-relink-repair-refused-by-the-store-keeps-the-partner-refusal';
      await step(
        name,
        'createAffiliate:general, partner 422, relink repair refused',
        mint(''),
        async () => {
          await prepare(
            name,
            {
              users: [member(MEMBER, 'member')],
              offers: [card(), otherCard()],
            },
            {
              involve: {
                '/deeplink/generate': [
                  {
                    status: 422,
                    data: {
                      status: 'error',
                      message: 'Program is not available in Involve Asia',
                      data: [],
                    },
                  },
                ],
                '/offers/all': [
                  {
                    status: 200,
                    data: {
                      status: 'success',
                      message: 'ok',
                      data: {
                        page: 1,
                        limit: 100,
                        count: 1,
                        nextPage: null,
                        data: [
                          {
                            offer_id: 7501,
                            merchant_id: 8501,
                            offer_name: 'Recorded Shop',
                            preview_url: 'https://shop.example.test/',
                            tracking_link: 'https://invol.co/relinked-7501',
                          },
                        ],
                      },
                    },
                  },
                ],
              },
            },
          );
          await refuseWrites(OFFERS, { provider_offer_id: { $ne: 7501 } });
        },
      );
    });

    // --- a manual activation of an offer with no merchant id ---------------
    it('25-manual-activation-of-an-offer-with-no-merchant-id-stores-the-offer-id', async () => {
      const name =
        '25-manual-activation-of-an-offer-with-no-merchant-id-stores-the-offer-id';
      await step(
        name,
        'activateManualOffer:no-merchant-id',
        () =>
          outcome(() =>
            on.activateManualOffer(MEMBER.toHexString(), MANUAL_OFFER),
          ),
        () =>
          prepare(name, {
            offers: [
              {
                _id: MANUAL_CARD,
                offer_id: MANUAL_OFFER,
                offer_name: 'Recorded Manual Shop',
                source: 'manual',
                status: 'approved',
                disabled: false,
                cashback_allowed: true,
                provider_offer_id: OFFER,
                provider_merchant_id: MERCHANT,
                tracking_link: 'https://invol.co/manual-9001',
                tracking_days: 30,
                confirm_days: 60,
                currency: 'THB',
                updatedAt: new Date('2026-11-01T05:00:00.000Z'),
              },
            ],
            feeRates: [{ _id: oid('f1', 1), system: 30, max_cap: 1000 }],
          }),
      );
    });

    // --- the Xtra click's upsert, whole ------------------------------------
    it('26-xtra-first-click-inserts-the-members-click-row', async () => {
      // Each stored row differs from the member's click row in one field
      // alone, so none of them is the row the upsert appends to.
      const name = '26-xtra-first-click-inserts-the-members-click-row';
      await step(
        name,
        'registerXtraClick:first-click',
        () =>
          outcome(() =>
            on.registerXtraClick(MEMBER.toHexString(), OFFER, SHOP),
          ),
        () =>
          prepare(name, {
            offers: [card()],
            shops: [xtraShop()],
            deeplinks: [
              xtraClickRow(61, { user_id: OTHER_MEMBER }),
              xtraClickRow(62, { offer_id: OFFER + 1 }),
              xtraClickRow(63, { merchant_id: MERCHANT + 1 }),
              xtraClickRow(64, { source: 'involve' }),
            ],
          }),
      );
    });

    it('27-xtra-repeat-click-appends-and-keeps-the-stored-link', async () => {
      const name = '27-xtra-repeat-click-appends-and-keeps-the-stored-link';
      await step(
        name,
        'registerXtraClick:repeat-click',
        () =>
          outcome(() =>
            on.registerXtraClick(MEMBER.toHexString(), OFFER, SHOP),
          ),
        () =>
          prepare(name, {
            offers: [card()],
            shops: [xtraShop()],
            deeplinks: [
              xtraClickRow(7),
              xtraClickRow(71, { user_id: OTHER_MEMBER }),
            ],
          }),
      );
    });

    // --- the affiliate-AI member lookup, whole -----------------------------
    it('28-affiliate-ai-finds-the-member-by-email-and-touches-their-link', async () => {
      // Another member holds the same link identity under another email.
      const name =
        '28-affiliate-ai-finds-the-member-by-email-and-touches-their-link';
      await step(
        name,
        'createAffiliateAi:cache-hit',
        () =>
          outcome(() =>
            on.createAffiliateAi(
              { email: AI_EMAIL, offer_id: OFFER, merchant_id: MERCHANT },
              AI_EMAIL,
            ),
          ),
        () =>
          prepare(name, {
            users: [
              member(OTHER_MEMBER, 'other', 'other.member@example.test'),
              member(AI_MEMBER, 'ai', AI_EMAIL),
            ],
            offers: [card()],
            deeplinks: [
              exactRow(28, '', { user_id: AI_MEMBER }),
              exactRow(281, '', { user_id: OTHER_MEMBER }),
            ],
          }),
      );
    });

    it('29-affiliate-ai-email-of-no-member-is-refused-before-anything-else', async () => {
      // The stored emails differ from the one asked for in case, in a
      // trailing space, and by being another address.
      const name =
        '29-affiliate-ai-email-of-no-member-is-refused-before-anything-else';
      await step(
        name,
        'createAffiliateAi:no-such-email',
        () =>
          outcome(() =>
            on.createAffiliateAi(
              { email: AI_EMAIL, offer_id: OFFER, merchant_id: MERCHANT },
              AI_EMAIL,
            ),
          ),
        () =>
          prepare(name, {
            users: [
              member(MEMBER, 'upper', 'AI.Member@example.test'),
              member(OTHER_MEMBER, 'spaced', `${AI_EMAIL} `),
              member(AI_MEMBER, 'other', 'other.member@example.test'),
            ],
            offers: [card()],
            deeplinks: [exactRow(29, '', { user_id: MEMBER })],
          }),
      );
    });
  },
);
