import { createHash } from 'node:crypto';
import { inspect } from 'node:util';

import { CACHE_MANAGER } from '@nestjs/cache-manager';
import {
  Global,
  HttpException,
  Logger,
  Module,
  type Type,
} from '@nestjs/common';
import axios, { AxiosError, type InternalAxiosRequestConfig } from 'axios';
import mongoose, { Types, type Connection } from 'mongoose';

import { AnalyticsService } from 'src/analytics/analytics.service';
import { FirebaseAuthGuard } from 'src/auth/firebase-auth.guard';
import { RateLimitGuard } from 'src/auth/rate-limit.guard';
import { ApiKeyGuard } from 'src/common/api-key.guard';
import { TermsAcceptanceGuard } from 'src/legal-documents/terms-acceptance.guard';
import { OpsAlertService } from 'src/ops-alert/ops-alert.service';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import type {
  EffectSource,
  RecordedRequest,
} from 'src/test-support/recorded-response';
import { useRecordedApp } from 'src/test-support/recorded-response';
import { changedRowsIn } from 'src/test-support/recorded-rows';
import { summarizeMongoCommand } from 'src/test-support/recorded-service-call';
import {
  GOTOTRACK_ACTIVATION_EVENT_COLLECTION,
  MANUAL_OFFER_ACTIVATION_TTL_INDEX,
} from 'src/gototrack/schemas/gototrack-activation-event.schema';
import { TrackingTapService } from 'src/tracking-tap/tracking-tap.service';

import { involveGeneralDestinationHash } from './involve-general-destination';
import { InvolveModule } from './involve.module';
import { InvolveService } from './involve.service';
import { AdminGuardAccountsModule } from 'src/admin/user-admin/admin-guard-accounts.module';
import { MemberGuardAccountsModule } from 'src/auth/member-guard-accounts.module';

/**
 * randomUUID names the mint reservation's owner and attempt (two draws per
 * mint attempt). A step numbers them from 1, so the rows and the commands
 * read the same on every run. The factory is hoisted above the imports, so it
 * keeps its counter on globalThis. Both specifiers are replaced; every other
 * export is the real one (createHash stays real).
 */
(globalThis as unknown as Record<string, number>).__involveMintUuid = 0;
jest.mock('node:crypto', () => ({
  ...jest.requireActual<typeof import('node:crypto')>('node:crypto'),
  randomUUID: () => {
    const slot = globalThis as unknown as Record<string, number>;
    slot.__involveMintUuid = (slot.__involveMintUuid ?? 0) + 1;
    return `00000000-0000-4000-8000-${String(slot.__involveMintUuid).padStart(12, '0')}`;
  },
}));
jest.mock('crypto', () => ({
  ...jest.requireActual<typeof import('crypto')>('crypto'),
  randomUUID: () => {
    const slot = globalThis as unknown as Record<string, number>;
    slot.__involveMintUuid = (slot.__involveMintUuid ?? 0) + 1;
    return `00000000-0000-4000-8000-${String(slot.__involveMintUuid).padStart(12, '0')}`;
  },
}));

/**
 * #6465 Part 2: what members and the AI integration see from the four Involve
 * routes that mint or record a click, recorded on the code before any of the
 * module's database calls move behind the data-access layer:
 *
 *   POST /involve/create-affiliate            (member, the legacy mint)
 *   POST /involve/xtra-click                  (member, Xtra shop click row)
 *   POST /involve/manual-click                (member, manual offer receipt)
 *   POST /involve/create-affiliate-ai/:email  (API key, the same mint by email)
 *
 * The real InvolveModule on a real MongoDB replica set (`npm run test:mongo`;
 * skipped unless QA_LOCAL_MONGO_URI is a loopback URI). No port, no adapter,
 * no service edit: recordings only.
 *
 * KEPT, per step: the request; the answer (status, headers, body bytes); the
 * calls that left the process, as axios built them (method, path, the
 * Authorization header, the JSON body, the timeout); the cache calls; what the
 * stand-ins were asked; every Nest and console line; every driver command on
 * the step's database, in order (a sort as ordered key pairs, `distinct` and
 * `maxTimeMS` kept, which the shared summary drops); and the rows each step
 * inserted, changed or deleted.
 *
 * REAL: the controller with its DTOs, the global pipe and filter, the service,
 * the mint quota service, the brand circuit, the admin activity writer, and
 * the shared helpers under `offer/` and `affiliate/`. STUBBED, with every call
 * recorded: the guards (sign-in, terms, rate limit, API key), the Involve
 * HTTP transport (axios's adapter: `/authenticate`, `/deeplink/generate` and
 * `/offers/all`), the token cache, analytics, the tracking tap and the ops
 * alert mail. The tap stand-in records what the controller tells it (the flow,
 * the member, the offer, the shop, the app client) and how the work ended, and
 * hands back the work's own settlement, so the route's answer is the real one.
 * The tap's own row writes and its `aff_sub3` stamp belong to tracking-tap and
 * its recordings.
 *
 * The affiliate-AI route calls no AI provider: it names a member by email and
 * runs the same Involve mint as the member route, so its only outbound calls
 * are the Involve ones above.
 *
 * Isolation: a step starts with the tables it writes emptied, the token cache
 * empty (unless it says it is warm), its own clock (12:00 on 15 Nov 2026 in
 * Bangkok plus 10 minutes per step, so the 5-minute offer index cache of the
 * service has always expired), the ObjectId generator and the UUID counter
 * reset, and the Involve replies it names queued. An Involve call nobody
 * queued is answered with a network failure and shows as `unscripted` in the
 * recording, so an extra call can never pass unseen. A step that says `chain`
 * keeps the rows and the token cache the previous step left.
 *
 * Not recorded, with the reason: the loser's wait for another process's mint
 * (it polls every 25 ms for up to 25 s, so the number of reads is timing, not
 * behaviour; the concurrency contracts of Parts 7 and 8 own it), a duplicate
 * cache insert that finds its winner (needs a second writer between two
 * reads), a mint lease lost between two writes, and a refusal by a guard (a
 * request without sign-in, terms or an API key answers before any command or
 * call). Every id is synthetic and every host ends in `example.test` or is an
 * Involve tracking host.
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

type Row = Record<string, unknown>;

/** The harness freezes Date at 12:00 on 15 Nov 2026 in Bangkok. */
const BASE_NOW = new Date('2026-11-15T05:00:00.000Z');
const STEP_MS = 10 * 60_000;

const idAt = (seconds: number) => Types.ObjectId.createFromTime(seconds);
const MEMBER = idAt(1_700_200_001);
const OTHER_MEMBER = idAt(1_700_200_002);
const AI_MEMBER = idAt(1_700_200_003);
const MISSING_MEMBER = idAt(1_700_200_099);
const LIVE_OFFER = idAt(1_700_200_100);
const XTRA_SHOP = idAt(1_700_200_110);
const MANUAL_OFFER = idAt(1_700_200_120);
const FEE_RATE = idAt(1_700_200_130);
const CACHE_ROW = idAt(1_700_200_200);

const OFFER_ID = 1001;
const MERCHANT_ID = 2001;
const SHOP_ID = 3001;
const MANUAL_OFFER_ID = 9001;
const GENERAL_HASH = involveGeneralDestinationHash();
const sha256 = (text: string) =>
  createHash('sha256').update(text, 'utf8').digest('hex');
const reservationIdOf = (
  user: Types.ObjectId,
  offer: number,
  merchant: number,
  destinationHash: string,
) =>
  sha256(
    ['involve', user.toHexString(), offer, merchant, destinationHash].join(':'),
  );

// ---------------------------------------------------------------------------
// The Involve HTTP boundary: axios's own adapter, so axios builds the request
// (URL, JSON body, headers) exactly as it would send it.
// ---------------------------------------------------------------------------
const INVOLVE_ENDPOINT = 'https://api.involve.asia/api';

type Reply =
  | { kind: 'response'; status: number; data: unknown }
  | { kind: 'network'; code: string; message: string };

const replyOk = (data: unknown): Reply => ({
  kind: 'response',
  status: 200,
  data,
});
const replyHttp = (status: number, data: unknown): Reply => ({
  kind: 'response',
  status,
  data,
});
const replyDrop = (message: string, code: string): Reply => ({
  kind: 'network',
  code,
  message,
});

type Wire = {
  method: string;
  path: string;
  authorization?: string;
  body: unknown;
  timeout?: number;
  unscripted?: true;
};

const outbound: Wire[] = [];
/** Calls nobody queued, kept apart: the effect list is emptied by the replay. */
const unscripted: Wire[] = [];
const scripts: Record<string, Reply[]> = {};

const authenticateOk = (n: number): Reply =>
  replyOk({ status: 'success', data: { token: `recorded-token-${n}` } });
const generateOk = (
  link: string,
  offer = OFFER_ID,
  merchant = MERCHANT_ID,
): Reply =>
  replyOk({
    status: 'success',
    message: 'ok',
    data: {
      offer_name: 'Recorded Shop',
      offer_id: offer,
      merchant_id: merchant,
      tracking_link: link,
    },
  });
const generateRefused = (status: number, message: string): Reply =>
  replyHttp(status, { status: 'error', message, data: [] });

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
  const path = url.startsWith(INVOLVE_ENDPOINT)
    ? url.slice(INVOLVE_ENDPOINT.length)
    : url;
  const authorization = config.headers?.get?.('Authorization');
  const wire: Wire = {
    method: String(config.method).toUpperCase(),
    path,
    ...(authorization ? { authorization: String(authorization) } : {}),
    body: parseBody(config.data),
    timeout: config.timeout,
  };
  const next = scripts[path]?.shift();
  if (!next) {
    outbound.push({ ...wire, unscripted: true });
    unscripted.push({ ...wire, unscripted: true });
    throw new AxiosError('unscripted call', AxiosError.ERR_NETWORK, config);
  }
  outbound.push(wire);
  if (next.kind === 'network') {
    throw new AxiosError(next.message, next.code, config);
  }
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
// Stand-ins. Every call is logged in one ordered list.
// ---------------------------------------------------------------------------
type Call = { service: string; method: string; [key: string]: unknown };
const collaboratorCalls: Call[] = [];
const cacheCalls: unknown[] = [];
const cacheStore = new Map<string, unknown>();
let analyticsDown = false;

const cacheStandIn = {
  get: async (key: string) => {
    cacheCalls.push({ op: 'get', key });
    return cacheStore.get(key);
  },
  set: async (key: string, value: unknown, ttl?: number) => {
    cacheCalls.push({ op: 'set', key, ttl });
    cacheStore.set(key, value);
    return value;
  },
  del: async (key: string) => {
    cacheCalls.push({ op: 'del', key });
    cacheStore.delete(key);
    return true;
  },
};

const describeFailure = (error: unknown) =>
  error instanceof HttpException
    ? { status: error.getStatus(), response: error.getResponse() }
    : {
        name: error instanceof Error ? error.name : 'unknown',
        message: error instanceof Error ? error.message : String(error),
      };

const trackingTapStandIn = {
  observe: <T>(context: Record<string, unknown>, work: PromiseLike<T> | T) => {
    const { tapId, ...rest } = context;
    const seen = { ...rest, hasTapId: tapId instanceof Types.ObjectId };
    return Promise.resolve(work).then(
      (value) => {
        collaboratorCalls.push({
          service: 'tracking-tap',
          method: 'observe',
          context: seen,
          result: 'success',
        });
        return value;
      },
      (error: unknown) => {
        collaboratorCalls.push({
          service: 'tracking-tap',
          method: 'observe',
          context: seen,
          result: 'failure',
          error: describeFailure(error),
        });
        throw error;
      },
    );
  },
  stampResult: <T>(_context: unknown, value: T) => value,
};

const analyticsStandIn = {
  capture: async (...args: unknown[]) => {
    collaboratorCalls.push({ service: 'analytics', method: 'capture', args });
    if (analyticsDown) throw new Error('analytics is down');
  },
};

const opsAlertStandIn = {
  dispatch: async (input: unknown) => {
    collaboratorCalls.push({ service: 'ops-alert', method: 'dispatch', input });
    return { status: 'skipped' };
  },
};

@Global()
@Module({
  providers: [{ provide: AnalyticsService, useValue: analyticsStandIn }],
  exports: [AnalyticsService],
})
class AnalyticsStandInModule {}

// ---------------------------------------------------------------------------
// Effect sources.
// ---------------------------------------------------------------------------
/** A stack trace names the machine's paths, so a line is cut before its first frame. */
const withoutStack = (text: string): string => text.split('\n    at ')[0];

/**
 * A recording is plain ASCII. The exception filter's line holds an arrow, so
 * any other character is kept as its code point (`U+2192`).
 */
const asAscii = (text: string): string =>
  Array.from(text, (character) => {
    const code = character.codePointAt(0) as number;
    return (code >= 0x20 && code <= 0x7e) || character === '\n'
      ? character
      : `U+${code.toString(16).toUpperCase().padStart(4, '0')}`;
  }).join('');

/** Every string inside `value` as ASCII; dates, ids and other class values stay. */
function deepAscii(value: unknown): unknown {
  if (typeof value === 'string') return asAscii(value);
  if (Array.isArray(value)) return value.map(deepAscii);
  if (value && typeof value === 'object') {
    const proto = Object.getPrototypeOf(value);
    if (proto !== Object.prototype && proto !== null) return value;
    return Object.fromEntries(
      Object.entries(value).map(([key, inside]) => [key, deepAscii(inside)]),
    );
  }
  return value;
}

const textOf = (value: unknown): string =>
  asAscii(
    withoutStack(
      typeof value === 'string'
        ? value
        : value instanceof Error
          ? `${value.name}: ${value.message}`
          : inspect(value, { depth: 6, breakLength: Infinity }),
    ),
  );

/** Every Nest level (instance and static) and console line of one step. */
function logLines(): EffectSource {
  const lines: Array<{ via: string; text: string }> = [];
  const spies: jest.SpyInstance[] = [];
  const hear =
    (via: string) =>
    (...args: unknown[]): void => {
      lines.push({ via, text: args.map(textOf).join(' ') });
    };
  const stop = () => {
    for (const spy of spies.splice(0)) spy.mockRestore();
  };
  return {
    begin() {
      lines.length = 0;
      stop();
      for (const level of [
        'log',
        'warn',
        'error',
        'debug',
        'verbose',
        'fatal',
      ] as const) {
        spies.push(
          jest
            .spyOn(Logger.prototype, level)
            .mockImplementation(hear(`Logger.prototype.${level}`)),
          jest.spyOn(Logger, level).mockImplementation(hear(`Logger.${level}`)),
        );
      }
      for (const method of ['log', 'info', 'warn', 'error', 'debug'] as const) {
        spies.push(
          jest
            .spyOn(console, method)
            .mockImplementation(hear(`console.${method}`)),
        );
      }
    },
    end() {
      stop();
      return lines.splice(0);
    },
  };
}

/** A command with each Mongoose array and map copied into plain values. */
function plainCommand(value: unknown): unknown {
  if (Array.isArray(value)) return Array.from(value as unknown[], plainCommand);
  if (value instanceof Date) return value;
  // The driver keeps a sort as a Map: kept as ordered [key, direction] pairs.
  if (value instanceof Map) {
    return Array.from(value.entries(), ([key, inner]) => [
      key,
      plainCommand(inner),
    ]);
  }
  if (value && typeof value === 'object') {
    if ((value as { _bsontype?: string })._bsontype) return value;
    const owned = value as { toObject?: () => unknown };
    if (typeof owned.toObject === 'function') {
      return plainCommand(owned.toObject());
    }
    const out: Record<string, unknown> = {};
    for (const [key, inner] of Object.entries(value))
      out[key] = plainCommand(inner);
    return out;
  }
  return value;
}

/** Extended JSON, so a Date, an ObjectId, a pattern and a string stay distinct. */
function typed(value: unknown): unknown {
  if (value instanceof Date) return { $date: value.toISOString() };
  if (value instanceof RegExp) {
    return { $regex: value.source, $options: value.flags };
  }
  if (value instanceof Map) {
    return Array.from(value.entries(), ([key, inner]) => [key, typed(inner)]);
  }
  if (Array.isArray(value)) return value.map(typed);
  if (value && typeof value === 'object') {
    const bson = value as { _bsontype?: string; toHexString?: () => string };
    if (bson._bsontype === 'ObjectId' && bson.toHexString) {
      return { $oid: bson.toHexString() };
    }
    if (bson._bsontype) return String(value);
    const out: Record<string, unknown> = {};
    for (const [key, inner] of Object.entries(value)) out[key] = typed(inner);
    return out;
  }
  return value;
}

/** Commands that carry no collection data of their own. */
const NO_COLLECTION_COMMANDS = new Set([
  'hello',
  'isMaster',
  'ismaster',
  'ping',
  'endSessions',
  'saslStart',
  'saslContinue',
  'buildInfo',
  'buildinfo',
  'connectionStatus',
  'getParameter',
  'listDatabases',
]);

/** Options the shared summary drops and a moved call must keep. */
const KEPT_OPTIONS = ['maxTimeMS', 'hint', 'collation', 'arrayFilters', 'let'];

/**
 * Driver commands on every collection of the step's database. The shared
 * summary is used as it is; a `distinct` (which it does not know) keeps its
 * key and query; a `findAndModify` keeps its sort and field list; and every
 * row keeps the options the summary drops (`maxTimeMS`, `hint`, ...).
 */
function commandLog(connection: () => Connection): EffectSource {
  const seen: unknown[] = [];
  type Started = { commandName: string; command: Record<string, unknown> };
  let listener: ((event: Started) => void) | undefined;
  const client = () => connection().getClient();
  return {
    begin() {
      seen.length = 0;
      if (listener) client().off('commandStarted', listener);
      listener = (event) => {
        if (NO_COLLECTION_COMMANDS.has(event.commandName)) return;
        const command = plainCommand(event.command) as Record<string, unknown>;
        if (command.$db !== connection().db?.databaseName) return;
        let rows = summarizeMongoCommand(event.commandName, command) as Row[];
        if (rows.length === 0) {
          if (event.commandName === 'distinct') {
            rows = [
              {
                op: 'distinct',
                collection: command.distinct,
                key: command.key,
                query: typed(command.query ?? null),
              },
            ];
          } else {
            const named =
              event.commandName === 'getMore'
                ? command.collection
                : command[event.commandName];
            if (typeof named === 'string') {
              rows = [{ op: event.commandName, collection: named }];
            }
          }
        }
        const extras: Row = {};
        for (const key of KEPT_OPTIONS) {
          if (command[key] !== undefined) extras[key] = typed(command[key]);
        }
        if (event.commandName === 'findAndModify') {
          if (command.sort !== undefined) extras.sort = typed(command.sort);
          if (command.fields !== undefined)
            extras.fields = typed(command.fields);
        }
        for (const row of rows) seen.push({ ...row, ...extras });
      };
      client().on('commandStarted', listener);
    },
    end() {
      if (listener) client().off('commandStarted', listener);
      listener = undefined;
      return deepAscii(seen.splice(0));
    },
  };
}

/**
 * The rows a step changed, as plain ASCII (the audit row's summary holds a
 * middle dot). With `sortKeys`, also with every key in order: MongoDB lays out
 * the fields of a row an upsert creates in an order of its own, which changes
 * from run to run. The replay compares objects without regard to key order, but
 * a second recording would differ in its bytes.
 */
function tidyRows(inner: EffectSource, sortKeys = false): EffectSource {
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
    end: async () => {
      const rows = deepAscii(await inner.end());
      return sortKeys ? sorted(rows) : rows;
    },
  };
}

const listEffect = (list: unknown[]): EffectSource => ({
  begin: () => {
    list.length = 0;
  },
  end: () => deepAscii(list.splice(0)),
});

// ---------------------------------------------------------------------------
// Seeds.
// ---------------------------------------------------------------------------
const WRITTEN = [
  'users',
  'offers',
  'deeplinks',
  'affiliate_mint_reservations',
  GOTOTRACK_ACTIVATION_EVENT_COLLECTION,
  'involve_shops',
  'feerates',
  'admin_activity_events',
] as const;

const userRow = (id: Types.ObjectId, name: string, email?: string): Row => ({
  _id: id,
  id_firebase: `recorded-${name.toLowerCase()}`,
  username: name.toLowerCase(),
  name,
  email: email ?? `${name.toLowerCase()}@example.test`,
});

const involveOffer = (over: Row = {}): Row => ({
  _id: LIVE_OFFER,
  offer_id: OFFER_ID,
  merchant_id: MERCHANT_ID,
  offer_name: 'Recorded Shop',
  offer_name_display: 'Recorded Shop',
  source: 'involve',
  status: 'approved',
  disabled: false,
  partner_availability: 'available',
  cashback_allowed: true,
  preview_url: 'https://shop.example.test/',
  tracking_link: 'https://invol.co/rec-1001',
  merchant_domains: ['shop.example.test'],
  countries: ['Thailand'],
  countries_iso: ['TH'],
  ...over,
});

const xtraShop = (over: Row = {}): Row => ({
  _id: XTRA_SHOP,
  source: 'involve_shopeextra',
  shopId: SHOP_ID,
  marketplace: 'shopee',
  shopName: 'Recorded Xtra Shop',
  shopLink: 'https://shop.example.test/xtra',
  country: 'TH',
  cashbackRate: 0.015,
  offerId: LIVE_OFFER,
  trackingLink: 'https://invol.co/xtra-3001',
  active: true,
  ...over,
});

const manualOffer = (over: Row = {}): Row => ({
  _id: MANUAL_OFFER,
  offer_id: MANUAL_OFFER_ID,
  merchant_id: 9101,
  offer_name: 'Recorded Manual Shop',
  source: 'manual',
  status: 'approved',
  disabled: false,
  cashback_allowed: true,
  provider_offer_id: OFFER_ID,
  provider_merchant_id: MERCHANT_ID,
  tracking_link: 'https://invol.co/manual-9001',
  tracking_days: 30,
  confirm_days: 60,
  max_cap: 500,
  currency: 'THB',
  updatedAt: new Date('2026-11-01T05:00:00.000Z'),
  ...over,
});

const post = (
  path: string,
  body: unknown,
  headers: Record<string, string> = {},
): RecordedRequest => ({ method: 'POST', path, body, headers });

type Seeds = {
  now: Date;
  insert: (collection: string, ...rows: Row[]) => Promise<void>;
  db: NonNullable<Connection['db']>;
};

type Scenario = {
  name: string;
  request: RecordedRequest;
  /** Who calls; the member by default. */
  caller?: Types.ObjectId | string;
  seed?: (seeds: Seeds) => Promise<void>;
  /** Puts back what `seed` changed outside the rows (a validator, an index). */
  after?: (seeds: Seeds) => Promise<void>;
  involve?: { authenticate?: Reply[]; generate?: Reply[]; offers?: Reply[] };
  /** The Involve token is already cached. */
  warm?: boolean;
  env?: Record<string, string | undefined>;
  /** Keep the rows and the token cache the previous step left. */
  chain?: boolean;
  analyticsDown?: boolean;
};

/**
 * A step's own clock: 10 minutes per step number, so the 5-minute offer index
 * cache of the service has always expired, and a step added between two others
 * (`066a`) takes a time of its own without moving any later step.
 */
const clockOf = (name: string): Date => {
  const [, number, letter] = /^(\d+)([a-z]?)/.exec(name) ?? [];
  const extra = letter ? (letter.charCodeAt(0) - 96) * 2 : 0;
  return new Date(
    BASE_NOW.getTime() + Number(number) * STEP_MS + extra * 60_000,
  );
};
const minutes = (from: Date, n: number) =>
  new Date(from.getTime() + n * 60_000);
const AI_EMAIL = 'ai.member@example.test';
const CLIENT = { 'x-gogocash-client': 'android/1.0.10' };
const DESTINATION_INDEX = 'affiliate_destination_identity_unique_v1';

const createAffiliate = (
  body: Row = {},
  headers: Record<string, string> = {},
) =>
  post(
    '/involve/create-affiliate',
    { offer_id: OFFER_ID, merchant_id: MERCHANT_ID, deeplink: '', ...body },
    headers,
  );
const createAffiliateAi = (body: Row = {}, email = AI_EMAIL) =>
  post(
    `/involve/create-affiliate-ai/${encodeURIComponent(email)}`,
    { email, offer_id: OFFER_ID, merchant_id: MERCHANT_ID, ...body },
    CLIENT,
  );
const xtraClick = (body: Row = {}) =>
  post(
    '/involve/xtra-click',
    { offer_id: OFFER_ID, shop_id: SHOP_ID, ...body },
    CLIENT,
  );
const manualClick = (body: Row = {}) =>
  post('/involve/manual-click', { offer_id: MANUAL_OFFER_ID, ...body }, CLIENT);

const cacheRowFor = (over: Row = {}, user = MEMBER): Row => ({
  _id: CACHE_ROW,
  offer_id: OFFER_ID,
  merchant_id: MERCHANT_ID,
  user_id: user,
  deeplink: 'https://invol.co/cached-1001',
  source: 'involve',
  destination_url: '',
  destination_hash: GENERAL_HASH,
  click_date: [new Date('2026-11-14T05:00:00.000Z')],
  createdAt: new Date('2026-11-14T05:00:00.000Z'),
  updatedAt: new Date('2026-11-14T05:00:00.000Z'),
  ...over,
});

/** A mint reservation for the general destination, as the service stores it. */
const reservationRow = (
  status: string,
  now: Date,
  over: Row = {},
  user = MEMBER,
): Row => ({
  _id: reservationIdOf(user, OFFER_ID, MERCHANT_ID, GENERAL_HASH),
  source: 'involve',
  user_id: user,
  offer_id: OFFER_ID,
  merchant_id: MERCHANT_ID,
  destination_hash: GENERAL_HASH,
  destination_url: '',
  status,
  owner_token: 'seeded-owner',
  attempt_token: 'seeded-attempt',
  lease_expires_at: minutes(now, 2),
  created_at: minutes(now, -60),
  updated_at: minutes(now, -60),
  ...over,
});

/** A feed row the relink may pick: same preview host and name as the card. */
const feedRow = (over: Row = {}): Row => ({
  offer_id: 1501,
  merchant_id: 2501,
  offer_name: 'Recorded Shop',
  preview_url: 'https://shop.example.test/',
  tracking_link: 'https://invol.co/relinked-1501',
  ...over,
});
const catalogue = (rows: Row[]): Reply =>
  replyOk({
    status: 'success',
    message: 'ok',
    data: {
      page: 1,
      limit: 100,
      count: rows.length,
      nextPage: null,
      data: rows,
    },
  });

type Seed = (seeds: Seeds) => Promise<void>;
/** Seeds run in order. */
const seedAll =
  (...parts: Seed[]): Seed =>
  async (seeds) => {
    for (const part of parts) await part(seeds);
  };
const withMember: Seed = ({ insert }) =>
  insert('users', userRow(MEMBER, 'Member'));
const withAiMember: Seed = ({ insert }) =>
  insert('users', userRow(AI_MEMBER, 'AiMember', AI_EMAIL));
const withOffer =
  (over: Row = {}): Seed =>
  ({ insert }) =>
    insert('offers', involveOffer(over));
const withRows =
  (collection: string, build: (now: Date) => Row[]): Seed =>
  ({ insert, now }) =>
    insert(collection, ...build(now));
const memberAndOffer = (over: Row = {}) => seedAll(withMember, withOffer(over));
const aiMemberAndOffer = (over: Row = {}) =>
  seedAll(withAiMember, withOffer(over));

/** A write MongoDB itself refuses (code 121), standing in for a store failure. */
const refuseWrites =
  (collection: string, validator: Row): Seed =>
  async ({ db }) => {
    await db.command({
      collMod: collection,
      validator,
      validationLevel: 'strict',
      validationAction: 'error',
    });
  };
const allowWrites =
  (collection: string): Seed =>
  async ({ db }) => {
    await db.command({
      collMod: collection,
      validator: {},
      validationLevel: 'off',
    });
  };

const destinationIndex = {
  key: {
    source: 1,
    user_id: 1,
    offer_id: 1,
    merchant_id: 1,
    destination_hash: 1,
  },
  options: {
    name: DESTINATION_INDEX,
    unique: true,
    partialFilterExpression: {
      destination_hash: { $type: 'string' },
      source: { $type: 'string' },
    },
  },
} as const;
const dropDestinationIndex: Seed = async ({ db }) => {
  await db.collection('deeplinks').dropIndex(DESTINATION_INDEX);
};
const restoreDestinationIndex: Seed = async ({ db }) => {
  await db.collection('deeplinks').deleteMany({});
  await db
    .collection('deeplinks')
    .createIndex({ ...destinationIndex.key }, { ...destinationIndex.options });
};

const refusedBy = (status: number, message: string) =>
  generateRefused(status, message);

const SCENARIOS: Scenario[] = [
  // --- create-affiliate: what is refused before anything is minted ----------
  {
    name: '001-create-affiliate-offer-not-live',
    request: createAffiliate(),
    seed: memberAndOffer({ disabled: true }),
  },
  {
    name: '002-create-affiliate-offer-pending-review',
    request: createAffiliate(),
    seed: memberAndOffer({ status: 'pending_review' }),
  },
  {
    name: '003-create-affiliate-offer-rejected',
    request: createAffiliate(),
    seed: memberAndOffer({ status: 'rejected' }),
  },
  {
    name: '004-create-affiliate-offer-partner-unavailable',
    request: createAffiliate(),
    seed: memberAndOffer({ partner_availability: 'unavailable' }),
  },
  {
    name: '005-create-affiliate-offer-cashback-forbidden',
    request: createAffiliate(),
    seed: memberAndOffer({ cashback_allowed: false }),
  },
  {
    name: '006-create-affiliate-merchant-id-does-not-match-the-offer',
    request: createAffiliate({ merchant_id: 2002 }),
    seed: memberAndOffer(),
  },
  {
    name: '007-create-affiliate-unsafe-deeplink',
    request: createAffiliate({ deeplink: 'javascript:alert(1)' }),
    seed: memberAndOffer(),
  },
  {
    name: '008-create-affiliate-host-is-not-the-merchants',
    request: createAffiliate({ deeplink: 'https://other.example.test/p/1' }),
    seed: memberAndOffer(),
  },
  {
    name: '009-create-affiliate-unverified-product-deeplink',
    request: createAffiliate({
      offer_id: 5031,
      merchant_id: 103877,
      deeplink: 'https://shopee.co.th/product/123/456',
    }),
    seed: seedAll(
      withMember,
      withOffer({
        offer_id: 5031,
        merchant_id: 103877,
        preview_url: 'https://shopee.co.th/',
        merchant_domains: ['shopee.co.th'],
      }),
    ),
  },
  {
    name: '010-create-affiliate-invalid-member-id',
    request: createAffiliate(),
    caller: 'not-an-objectid',
    seed: withOffer(),
  },
  {
    name: '011-create-affiliate-user-missing',
    request: createAffiliate(),
    caller: MISSING_MEMBER,
    seed: withOffer(),
  },
  {
    name: '012-create-affiliate-wrapped-programme-forbids-cashback',
    request: createAffiliate(),
    seed: seedAll(
      withMember,
      withOffer({ provider_offer_id: 7001, provider_merchant_id: 8001 }),
      ({ insert }) =>
        insert(
          'offers',
          involveOffer({
            _id: idAt(1_700_200_101),
            offer_id: 7001,
            merchant_id: 8001,
            offer_name: 'Wrapped Programme',
            cashback_allowed: false,
          }),
        ),
    ),
  },

  // --- create-affiliate: a link that is already stored ----------------------
  {
    name: '013-create-affiliate-cache-hit',
    request: createAffiliate(),
    seed: seedAll(
      memberAndOffer(),
      withRows('deeplinks', () => [cacheRowFor()]),
    ),
  },
  {
    name: '014-create-affiliate-cache-hit-exact-destination',
    request: createAffiliate({ deeplink: 'https://shop.example.test/p/1' }),
    seed: seedAll(
      memberAndOffer(),
      withRows('deeplinks', () => [
        cacheRowFor({
          deeplink: 'https://invol.co/cached-exact',
          destination_url: 'https://shop.example.test/p/1',
          destination_hash: sha256('https://shop.example.test/p/1'),
        }),
      ]),
    ),
  },
  {
    name: '015-create-affiliate-cache-hit-completes-a-provider-succeeded-reservation',
    request: createAffiliate(),
    seed: seedAll(
      memberAndOffer(),
      withRows('deeplinks', () => [cacheRowFor()]),
      withRows('affiliate_mint_reservations', (now) => [
        reservationRow('provider_succeeded', now, {
          provider_started_at: minutes(now, -5),
          provider_succeeded_at: minutes(now, -4),
          tracked_deeplink: 'https://invol.co/cached-1001',
        }),
      ]),
    ),
  },
  {
    name: '016-create-affiliate-cache-hit-identity-collision',
    request: createAffiliate(),
    seed: seedAll(
      memberAndOffer(),
      withRows('deeplinks', () => [
        cacheRowFor({ destination_url: 'https://shop.example.test/elsewhere' }),
      ]),
    ),
  },
  {
    name: '017-create-affiliate-cache-hit-untrusted-stored-link',
    request: createAffiliate(),
    seed: seedAll(
      memberAndOffer(),
      withRows('deeplinks', () => [
        cacheRowFor({ deeplink: 'https://evil.example.test/stored' }),
      ]),
    ),
  },
  {
    name: '018-create-affiliate-legacy-general-row-reused',
    request: createAffiliate(),
    seed: seedAll(
      memberAndOffer(),
      withRows('deeplinks', () => [
        cacheRowFor({
          deeplink: 'https://invol.co/legacy-1001',
          destination_url: undefined,
          destination_hash: undefined,
        }),
      ]),
    ),
  },
  {
    name: '019-create-affiliate-legacy-row-without-source-reused',
    request: createAffiliate(),
    seed: seedAll(
      memberAndOffer(),
      withRows('deeplinks', () => [
        cacheRowFor({
          deeplink: 'https://invol.co/legacy-1001',
          source: undefined,
          destination_url: undefined,
          destination_hash: undefined,
        }),
      ]),
    ),
  },
  {
    name: '020-create-affiliate-cache-lookalikes-are-not-reused',
    request: createAffiliate(),
    warm: true,
    seed: seedAll(
      memberAndOffer(),
      withRows('deeplinks', () => [
        cacheRowFor({ _id: idAt(1_700_200_201), source: 'optimise' }),
        cacheRowFor({ _id: idAt(1_700_200_202) }, OTHER_MEMBER),
        cacheRowFor({ _id: idAt(1_700_200_203), offer_id: 1002 }),
        cacheRowFor({ _id: idAt(1_700_200_204), merchant_id: 2002 }),
        cacheRowFor({
          _id: idAt(1_700_200_205),
          destination_url: 'https://shop.example.test/another',
          destination_hash: sha256('https://shop.example.test/another'),
        }),
      ]),
    ),
    involve: { generate: [generateOk('https://invol.co/mint-lookalikes')] },
  },
  {
    name: '021-create-affiliate-legacy-lookalikes-are-not-reused',
    request: createAffiliate(),
    warm: true,
    seed: seedAll(
      memberAndOffer(),
      withRows('deeplinks', () => {
        const legacy = (over: Row, user = MEMBER) =>
          cacheRowFor(
            {
              destination_url: undefined,
              destination_hash: undefined,
              ...over,
            },
            user,
          );
        return [
          legacy({ _id: idAt(1_700_200_211), source: 'optimise' }),
          legacy({ _id: idAt(1_700_200_212) }, OTHER_MEMBER),
          legacy({ _id: idAt(1_700_200_213), offer_id: 1002 }),
          legacy({ _id: idAt(1_700_200_214), merchant_id: 2002 }),
          legacy({
            _id: idAt(1_700_200_215),
            destination_url: 'https://shop.example.test/landing',
          }),
        ];
      }),
    ),
    involve: {
      generate: [generateOk('https://invol.co/mint-legacy-lookalikes')],
    },
  },
  {
    name: '022-create-affiliate-cache-hit-destination-index-missing',
    request: createAffiliate(),
    seed: seedAll(
      memberAndOffer(),
      dropDestinationIndex,
      withRows('deeplinks', () => [cacheRowFor()]),
    ),
    after: restoreDestinationIndex,
  },

  // --- create-affiliate: a new mint -----------------------------------------
  {
    name: '023-create-affiliate-new-mint-cold-token',
    request: createAffiliate({}, CLIENT),
    seed: memberAndOffer(),
    involve: {
      authenticate: [authenticateOk(1)],
      generate: [generateOk('https://invol.co/mint-023')],
    },
  },
  {
    name: '024-create-affiliate-new-mint-warm-token',
    request: createAffiliate(),
    warm: true,
    seed: memberAndOffer(),
    involve: { generate: [generateOk('https://invol.co/mint-024')] },
  },
  {
    name: '025-create-affiliate-new-mint-on-an-offer-without-source',
    request: createAffiliate(),
    warm: true,
    seed: memberAndOffer({ source: undefined }),
    involve: { generate: [generateOk('https://invol.co/mint-no-source')] },
  },
  {
    name: '026-create-affiliate-new-mint-on-a-relinked-card',
    request: createAffiliate(),
    warm: true,
    seed: memberAndOffer({
      provider_offer_id: 1501,
      provider_merchant_id: 2501,
    }),
    involve: {
      generate: [generateOk('https://invol.co/mint-relinked', 1501, 2501)],
    },
  },
  {
    name: '027-create-affiliate-new-mint-exact-destination',
    request: createAffiliate({ deeplink: 'https://shop.example.test/p/2' }),
    warm: true,
    seed: memberAndOffer(),
    involve: { generate: [generateOk('https://invol.co/mint-027')] },
  },
  {
    name: '028-create-affiliate-untrusted-legacy-row-minted-fresh',
    request: createAffiliate(),
    warm: true,
    seed: seedAll(
      memberAndOffer(),
      withRows('deeplinks', () => [
        cacheRowFor({
          deeplink: 'https://evil.example.test/legacy',
          destination_url: undefined,
          destination_hash: undefined,
        }),
      ]),
    ),
    involve: { generate: [generateOk('https://invol.co/mint-028')] },
  },
  {
    name: '029-create-affiliate-ai-new-mint-without-a-stored-offer',
    request: createAffiliateAi(),
    warm: true,
    seed: withAiMember,
    involve: { generate: [generateOk('https://invol.co/mint-029')] },
  },
  {
    name: '030-create-affiliate-ai-offer-switched-off-is-refused',
    request: createAffiliateAi(),
    warm: true,
    seed: aiMemberAndOffer({ disabled: true }),
  },
  {
    name: '031-create-affiliate-ai-offer-pending-review-is-refused',
    request: createAffiliateAi(),
    warm: true,
    seed: aiMemberAndOffer({ status: 'pending_review' }),
  },
  {
    name: '032-create-affiliate-ai-offer-rejected-is-refused',
    request: createAffiliateAi(),
    warm: true,
    seed: aiMemberAndOffer({ status: 'rejected' }),
  },
  {
    name: '033-create-affiliate-ai-offer-partner-unavailable-is-refused',
    request: createAffiliateAi(),
    warm: true,
    seed: aiMemberAndOffer({ partner_availability: 'unavailable' }),
  },
  {
    name: '034-create-affiliate-ai-offer-hidden-below-the-circuit-threshold-is-refused',
    request: createAffiliateAi(),
    warm: true,
    seed: aiMemberAndOffer({
      partner_availability: 'unavailable',
      partner_hidden_reason: 'mint_failures',
      consecutive_mint_failures: 3,
    }),
  },
  {
    name: '035-create-affiliate-circuit-open-is-refused',
    request: createAffiliate(),
    warm: true,
    seed: memberAndOffer({
      consecutive_mint_failures: 10,
      mint_circuit_last_failure_at: new Date('2026-11-15T05:00:00.000Z'),
    }),
  },
  {
    name: '036-create-affiliate-ai-circuit-half-open-trial-closes-it',
    request: createAffiliateAi(),
    warm: true,
    seed: aiMemberAndOffer({
      consecutive_mint_failures: 10,
      mint_circuit_last_failure_at: new Date('2026-11-14T05:00:00.000Z'),
      partner_availability: 'unavailable',
      partner_hidden_reason: 'mint_failures',
    }),
    involve: { generate: [generateOk('https://invol.co/mint-036')] },
  },
  {
    name: '037-create-affiliate-authentication-refused',
    request: createAffiliate(),
    seed: memberAndOffer(),
    involve: {
      authenticate: [
        replyHttp(401, {
          status: 'error',
          message: 'Invalid credentials',
          status_code: 401,
        }),
      ],
    },
  },
  {
    name: '038-create-affiliate-retry-reclaims-the-pre-mint-failure',
    request: createAffiliate(),
    chain: true,
    involve: {
      authenticate: [authenticateOk(1)],
      generate: [generateOk('https://invol.co/mint-038')],
    },
  },
  {
    name: '039-create-affiliate-authentication-answer-has-no-token',
    request: createAffiliate(),
    seed: memberAndOffer(),
    involve: { authenticate: [replyOk({ status: 'success', data: {} })] },
  },
  {
    name: '040-create-affiliate-provider-422-no-replacement',
    request: createAffiliate(),
    warm: true,
    seed: memberAndOffer(),
    involve: {
      generate: [refusedBy(422, 'Program is not available in Involve Asia')],
      offers: [
        catalogue([
          feedRow({
            offer_id: 1900,
            merchant_id: 2900,
            offer_name: 'Other Shop',
            preview_url: 'https://other.example.test/',
          }),
        ]),
      ],
    },
  },
  {
    name: '041-create-affiliate-rejection-cooldown-refuses-a-retry',
    request: createAffiliate(),
    warm: true,
    seed: seedAll(
      memberAndOffer(),
      withRows('affiliate_mint_reservations', (now) => [
        reservationRow('provider_rejected', now, {
          provider_started_at: minutes(now, -1),
          provider_rejected_at: minutes(now, -0.5),
          provider_status_code: 422,
          failure_code: 'provider_program_unavailable',
          lease_expires_at: new Date(now.getTime() + 20_000),
          expires_at: minutes(now, 60 * 24 * 90),
        }),
      ]),
    ),
  },
  {
    name: '042-create-affiliate-rejected-reservation-reclaimed-after-cooldown',
    request: createAffiliate(),
    warm: true,
    seed: seedAll(
      memberAndOffer(),
      withRows('affiliate_mint_reservations', (now) => [
        reservationRow('provider_rejected', now, {
          provider_started_at: minutes(now, -2),
          provider_rejected_at: minutes(now, -1),
          provider_status_code: 422,
          failure_code: 'provider_program_unavailable',
          lease_expires_at: new Date(now.getTime() - 1000),
          expires_at: minutes(now, 60 * 24 * 90),
        }),
      ]),
    ),
    involve: { generate: [generateOk('https://invol.co/mint-042')] },
  },
  {
    name: '043-create-affiliate-provider-404',
    request: createAffiliate(),
    warm: true,
    seed: memberAndOffer(),
    involve: { generate: [refusedBy(404, 'Offer not found')] },
  },
  {
    name: '044-create-affiliate-provider-429',
    request: createAffiliate(),
    warm: true,
    seed: memberAndOffer(),
    involve: { generate: [refusedBy(429, 'Too many requests')] },
  },
  {
    name: '045-create-affiliate-provider-400',
    request: createAffiliate(),
    warm: true,
    seed: memberAndOffer(),
    involve: { generate: [refusedBy(400, 'Invalid parameters')] },
  },
  {
    name: '046-create-affiliate-provider-500-something-went-wrong',
    request: createAffiliate(),
    warm: true,
    seed: memberAndOffer(),
    involve: {
      generate: [refusedBy(500, 'Something went wrong')],
      offers: [catalogue([])],
    },
  },
  {
    name: '047-create-affiliate-provider-422-relinks-the-card-and-mints',
    request: createAffiliate(),
    warm: true,
    seed: memberAndOffer(),
    involve: {
      generate: [
        refusedBy(422, 'Program is not available in Involve Asia'),
        generateOk('https://invol.co/mint-047', 1501, 2501),
      ],
      offers: [catalogue([feedRow()])],
    },
  },
  {
    name: '048-create-affiliate-provider-422-catalogue-unreadable',
    request: createAffiliate(),
    warm: true,
    seed: memberAndOffer(),
    involve: {
      generate: [refusedBy(422, 'Program is not available in Involve Asia')],
      offers: [
        replyHttp(503, { status: 'error', message: 'Service unavailable' }),
      ],
    },
  },
  {
    name: '049-create-affiliate-provider-422-replacement-forbids-cashback',
    request: createAffiliate(),
    warm: true,
    seed: seedAll(memberAndOffer(), ({ insert }) =>
      insert(
        'offers',
        involveOffer({
          _id: idAt(1_700_200_102),
          offer_id: 1501,
          merchant_id: 2501,
          offer_name: 'Replacement Programme',
          cashback_allowed: false,
        }),
      ),
    ),
    involve: {
      generate: [refusedBy(422, 'Program is not available in Involve Asia')],
      offers: [catalogue([feedRow()])],
    },
  },
  {
    name: '050-create-affiliate-provider-timeout',
    request: createAffiliate(),
    warm: true,
    seed: memberAndOffer(),
    involve: {
      generate: [replyDrop('timeout of 20000ms exceeded', 'ECONNABORTED')],
    },
  },
  {
    name: '051-create-affiliate-provider-401-authenticates-again',
    request: createAffiliate(),
    warm: true,
    seed: memberAndOffer(),
    involve: {
      authenticate: [authenticateOk(2)],
      generate: [
        refusedBy(401, 'Token expired'),
        generateOk('https://invol.co/mint-051'),
      ],
    },
  },
  {
    name: '052-create-affiliate-provider-401-incorrect-arguments',
    request: createAffiliate(),
    warm: true,
    seed: memberAndOffer(),
    involve: { generate: [refusedBy(401, 'Incorrect arguments supplied')] },
  },
  {
    name: '053-create-affiliate-provider-answers-an-untrusted-host',
    request: createAffiliate(),
    warm: true,
    seed: memberAndOffer(),
    involve: { generate: [generateOk('https://evil.example.test/mint-40')] },
  },
  {
    name: '054-create-affiliate-provider-answers-no-url',
    request: createAffiliate(),
    warm: true,
    seed: memberAndOffer(),
    involve: { generate: [generateOk('not a url')] },
  },
  {
    name: '055-create-affiliate-tenth-refusal-hides-the-brand',
    request: createAffiliate(),
    warm: true,
    seed: memberAndOffer({
      consecutive_mint_failures: 9,
      mint_circuit_last_failure_at: new Date('2026-11-15T05:00:00.000Z'),
    }),
    involve: { generate: [refusedBy(404, 'Offer not found')] },
  },

  // --- create-affiliate: a reservation already exists -----------------------
  {
    name: '056-create-affiliate-committed-reservation-without-a-cache-row',
    request: createAffiliate(),
    seed: seedAll(
      memberAndOffer(),
      withRows('affiliate_mint_reservations', (now) => [
        reservationRow('committed', now, {
          provider_started_at: minutes(now, -5),
          provider_succeeded_at: minutes(now, -4),
          committed_at: minutes(now, -3),
          tracked_deeplink: 'https://invol.co/committed-1001',
          expires_at: minutes(now, 60 * 24 * 90),
        }),
      ]),
    ),
  },
  {
    name: '057-create-affiliate-provider-succeeded-reservation-is-completed',
    request: createAffiliate(),
    seed: seedAll(
      memberAndOffer(),
      withRows('affiliate_mint_reservations', (now) => [
        reservationRow('provider_succeeded', now, {
          provider_started_at: minutes(now, -5),
          provider_succeeded_at: minutes(now, -4),
          tracked_deeplink: 'https://invol.co/succeeded-1001',
        }),
      ]),
    ),
  },
  {
    name: '058-create-affiliate-expired-unstarted-reservation-reclaimed',
    request: createAffiliate(),
    warm: true,
    seed: seedAll(
      memberAndOffer(),
      withRows('affiliate_mint_reservations', (now) => [
        reservationRow('reserved', now, {
          lease_expires_at: minutes(now, -1),
          expires_at: minutes(now, 60 * 24 * 90),
        }),
      ]),
    ),
    involve: { generate: [generateOk('https://invol.co/mint-058')] },
  },
  {
    name: '059-create-affiliate-uncertain-attempt-within-grace-is-refused',
    request: createAffiliate(),
    warm: true,
    seed: seedAll(
      memberAndOffer(),
      withRows('affiliate_mint_reservations', (now) => [
        reservationRow('provider_started', now, {
          provider_started_at: minutes(now, -5),
          lease_expires_at: minutes(now, -1),
        }),
      ]),
    ),
  },
  {
    name: '060-create-affiliate-uncertain-attempt-past-grace-is-minted-again',
    request: createAffiliate(),
    warm: true,
    seed: seedAll(
      memberAndOffer(),
      withRows('affiliate_mint_reservations', (now) => [
        reservationRow('provider_started', now, {
          provider_started_at: minutes(now, -30),
          lease_expires_at: minutes(now, -20),
        }),
      ]),
    ),
    involve: { generate: [generateOk('https://invol.co/mint-060')] },
  },
  {
    name: '061-create-affiliate-reservation-identity-collision',
    request: createAffiliate(),
    warm: true,
    seed: seedAll(
      memberAndOffer(),
      withRows('affiliate_mint_reservations', (now) => [
        reservationRow('reserved', now, { offer_id: 1002 }),
      ]),
    ),
  },
  {
    name: '062-create-affiliate-quota-warns-and-rations',
    request: createAffiliate(),
    warm: true,
    env: {
      INVOLVE_MINT_QUOTA_CAP: '10',
      INVOLVE_MINT_QUOTA_HIGH_WATER_PCT: '50',
    },
    seed: seedAll(
      memberAndOffer(),
      withRows('deeplinks', (now) =>
        Array.from({ length: 7 }, (_, i) => ({
          _id: idAt(1_700_300_000 + i),
          offer_id: 5000 + i,
          merchant_id: 6000 + i,
          user_id: idAt(1_700_300_100 + i),
          deeplink: `https://invol.co/quota-${i}`,
          source: 'involve',
          destination_url: '',
          destination_hash: sha256(`quota-${i}`),
          click_date: [minutes(now, -60)],
          createdAt: minutes(now, -60),
          updatedAt: minutes(now, -60),
        })),
      ),
    ),
  },

  // --- create-affiliate: the store refuses a write --------------------------
  {
    name: '063-create-affiliate-reservation-insert-refused',
    request: createAffiliate(),
    warm: true,
    seed: seedAll(
      memberAndOffer(),
      refuseWrites('affiliate_mint_reservations', {
        source: { $ne: 'involve' },
      }),
    ),
    after: allowWrites('affiliate_mint_reservations'),
  },
  {
    name: '064-create-affiliate-provider-result-write-refused',
    request: createAffiliate(),
    warm: true,
    seed: seedAll(
      memberAndOffer(),
      refuseWrites('affiliate_mint_reservations', {
        status: { $ne: 'provider_succeeded' },
      }),
    ),
    after: allowWrites('affiliate_mint_reservations'),
    involve: { generate: [generateOk('https://invol.co/mint-064')] },
  },
  {
    name: '065-create-affiliate-cache-insert-refused',
    request: createAffiliate(),
    warm: true,
    seed: seedAll(
      memberAndOffer(),
      refuseWrites('deeplinks', { source: { $ne: 'involve' } }),
    ),
    after: allowWrites('deeplinks'),
    involve: { generate: [generateOk('https://invol.co/mint-065')] },
  },
  {
    name: '066-create-affiliate-commit-mark-refused-still-answers',
    request: createAffiliate(),
    warm: true,
    seed: seedAll(
      memberAndOffer(),
      refuseWrites('affiliate_mint_reservations', {
        status: { $ne: 'committed' },
      }),
    ),
    after: allowWrites('affiliate_mint_reservations'),
    involve: { generate: [generateOk('https://invol.co/mint-066')] },
  },
  {
    name: '066a-create-affiliate-cache-insert-collides-with-another-row',
    request: createAffiliate(),
    warm: true,
    seed: seedAll(
      memberAndOffer(),
      // The insert draws the second ObjectId of the step (the tap took the
      // first), so another member's row is stored under exactly that _id.
      // The insert then fails on _id, a duplicate key whose row is not the
      // caller's, so there is no winner to hand back.
      ({ insert, now }) =>
        insert(
          'deeplinks',
          cacheRowFor(
            {
              _id: Types.ObjectId.createFromHexString(
                `${Math.floor(now.getTime() / 1000)
                  .toString(16)
                  .padStart(8, '0')}0102030405000002`,
              ),
            },
            OTHER_MEMBER,
          ),
        ),
    ),
    involve: { generate: [generateOk('https://invol.co/mint-066a')] },
  },
  {
    name: '067-create-affiliate-cache-hit-touch-refused',
    request: createAffiliate(),
    seed: seedAll(
      memberAndOffer(),
      withRows('deeplinks', () => [cacheRowFor()]),
      refuseWrites('deeplinks', {
        $expr: { $lte: [{ $size: { $ifNull: ['$click_date', []] } }, 1] },
      }),
    ),
    after: allowWrites('deeplinks'),
  },

  // --- xtra-click ------------------------------------------------------------
  {
    name: '068-xtra-click-first-click',
    request: xtraClick(),
    seed: seedAll(withOffer(), ({ insert }) =>
      insert('involve_shops', xtraShop()),
    ),
  },
  {
    name: '069-xtra-click-repeat-click-appends',
    request: xtraClick(),
    seed: seedAll(
      withOffer(),
      ({ insert }) => insert('involve_shops', xtraShop()),
      withRows('deeplinks', () => [
        cacheRowFor({
          deeplink: 'https://invol.co/xtra-3001',
          source: 'involve_xtra_click',
          destination_url: undefined,
          destination_hash: undefined,
        }),
      ]),
    ),
  },
  {
    name: '070-xtra-click-shop-period-ends-in-the-future',
    request: xtraClick(),
    seed: seedAll(withOffer(), ({ insert, now }) =>
      insert('involve_shops', xtraShop({ periodEnd: minutes(now, 24 * 60) })),
    ),
  },
  {
    name: '071-xtra-click-shop-period-is-null',
    request: xtraClick(),
    seed: seedAll(withOffer(), ({ insert }) =>
      insert('involve_shops', xtraShop({ periodEnd: null })),
    ),
  },
  {
    name: '072-xtra-click-offer-missing',
    request: xtraClick(),
    seed: ({ insert }) => insert('involve_shops', xtraShop()),
  },
  {
    name: '073-xtra-click-offer-switched-off',
    request: xtraClick(),
    seed: seedAll(withOffer({ disabled: true }), ({ insert }) =>
      insert('involve_shops', xtraShop()),
    ),
  },
  {
    name: '074-xtra-click-offer-pending-review',
    request: xtraClick(),
    seed: seedAll(withOffer({ status: 'pending_review' }), ({ insert }) =>
      insert('involve_shops', xtraShop()),
    ),
  },
  {
    name: '075-xtra-click-offer-partner-unavailable',
    request: xtraClick(),
    seed: seedAll(
      withOffer({ partner_availability: 'unavailable' }),
      ({ insert }) => insert('involve_shops', xtraShop()),
    ),
  },
  {
    name: '076-xtra-click-offer-cashback-forbidden',
    request: xtraClick(),
    seed: seedAll(withOffer({ cashback_allowed: false }), ({ insert }) =>
      insert('involve_shops', xtraShop()),
    ),
  },
  {
    name: '077-xtra-click-offer-rejected',
    request: xtraClick(),
    seed: seedAll(withOffer({ status: 'rejected' }), ({ insert }) =>
      insert('involve_shops', xtraShop()),
    ),
  },
  {
    name: '078-xtra-click-offer-of-another-network',
    request: xtraClick(),
    seed: seedAll(withOffer({ source: 'accesstrade' }), ({ insert }) =>
      insert('involve_shops', xtraShop()),
    ),
  },
  {
    name: '079-xtra-click-offer-without-merchant-id',
    request: xtraClick(),
    seed: seedAll(
      ({ insert }) => {
        const { merchant_id: _omitted, ...row } = involveOffer();
        return insert('offers', row);
      },
      ({ insert }) => insert('involve_shops', xtraShop()),
    ),
  },
  {
    name: '080-xtra-click-lookalike-rows-are-not-appended',
    request: xtraClick(),
    seed: seedAll(
      withOffer(),
      ({ insert }) => insert('involve_shops', xtraShop()),
      withRows('deeplinks', () => {
        const click = (over: Row, user = MEMBER) =>
          cacheRowFor(
            {
              deeplink: 'https://invol.co/xtra-3001',
              source: 'involve_xtra_click',
              destination_url: undefined,
              destination_hash: undefined,
              ...over,
            },
            user,
          );
        return [
          click({ _id: idAt(1_700_200_221) }, OTHER_MEMBER),
          click({ _id: idAt(1_700_200_222), offer_id: 1002 }),
          click({ _id: idAt(1_700_200_223), merchant_id: 2002 }),
          click({ _id: idAt(1_700_200_224), source: 'involve' }),
        ];
      }),
    ),
  },
  {
    name: '081-xtra-click-shop-missing',
    request: xtraClick(),
    seed: seedAll(withOffer(), ({ insert }) =>
      insert('involve_shops', xtraShop({ shopId: 3999 })),
    ),
  },
  {
    name: '082-xtra-click-shop-inactive',
    request: xtraClick(),
    seed: seedAll(withOffer(), ({ insert }) =>
      insert('involve_shops', xtraShop({ active: false })),
    ),
  },
  {
    name: '083-xtra-click-shop-period-has-ended',
    request: xtraClick(),
    seed: seedAll(withOffer(), ({ insert, now }) =>
      insert('involve_shops', xtraShop({ periodEnd: minutes(now, -24 * 60) })),
    ),
  },
  {
    name: '084-xtra-click-shop-of-another-offer',
    request: xtraClick(),
    seed: seedAll(withOffer(), ({ insert }) =>
      insert('involve_shops', xtraShop({ offerId: idAt(1_700_200_999) })),
    ),
  },
  {
    name: '085-xtra-click-untrusted-shop-link',
    request: xtraClick(),
    seed: seedAll(withOffer(), ({ insert }) =>
      insert(
        'involve_shops',
        xtraShop({ trackingLink: 'https://evil.example.test/xtra' }),
      ),
    ),
  },
  {
    name: '086-xtra-click-analytics-down-still-answers',
    request: xtraClick(),
    analyticsDown: true,
    seed: seedAll(withOffer(), ({ insert }) =>
      insert('involve_shops', xtraShop()),
    ),
  },
  {
    name: '087-xtra-click-store-refused',
    request: xtraClick(),
    seed: seedAll(
      withOffer(),
      ({ insert }) => insert('involve_shops', xtraShop()),
      refuseWrites('deeplinks', { source: { $ne: 'involve_xtra_click' } }),
    ),
    after: allowWrites('deeplinks'),
  },

  // --- manual-click ----------------------------------------------------------
  {
    name: '088-manual-click-receipt-written',
    request: manualClick(),
    seed: ({ insert }) => insert('offers', manualOffer()),
  },
  {
    name: '089-manual-click-two-step-flow-keeps-the-receipt-for-the-confirm-window',
    request: manualClick(),
    seed: ({ insert }) =>
      insert('offers', manualOffer({ flow_type: 'two_step' })),
  },
  {
    name: '090-manual-click-cap-comes-from-the-fee-rate',
    request: manualClick(),
    seed: seedAll(
      ({ insert }) => {
        const { max_cap: _omitted, ...row } = manualOffer();
        return insert('offers', row);
      },
      ({ insert }) => insert('feerates', { _id: FEE_RATE, max_cap: 800 }),
    ),
  },
  {
    name: '091-manual-click-offer-missing',
    request: manualClick(),
  },
  {
    name: '092-manual-click-offer-of-another-source',
    request: manualClick(),
    seed: ({ insert }) =>
      insert(
        'offers',
        manualOffer({ source: 'involve', offer_id: MANUAL_OFFER_ID }),
      ),
  },
  {
    name: '093-manual-click-offer-pending',
    request: manualClick(),
    seed: ({ insert }) =>
      insert('offers', manualOffer({ status: 'pending_review' })),
  },
  {
    name: '094-manual-click-offer-switched-off',
    request: manualClick(),
    seed: ({ insert }) => insert('offers', manualOffer({ disabled: true })),
  },
  {
    name: '095-manual-click-offer-cashback-forbidden',
    request: manualClick(),
    seed: ({ insert }) =>
      insert('offers', manualOffer({ cashback_allowed: false })),
  },
  {
    name: '096-manual-click-without-provider-ids',
    request: manualClick(),
    seed: ({ insert }) =>
      insert(
        'offers',
        manualOffer({
          provider_offer_id: undefined,
          provider_merchant_id: undefined,
        }),
      ),
  },
  {
    name: '097-manual-click-accesstrade-link',
    request: manualClick(),
    seed: ({ insert }) =>
      insert(
        'offers',
        manualOffer({ tracking_link: 'https://atth.me/aff-9001' }),
      ),
  },
  {
    name: '098-manual-click-wrapped-programme-forbids-cashback',
    request: manualClick(),
    seed: seedAll(
      ({ insert }) => insert('offers', manualOffer()),
      withOffer({ cashback_allowed: false }),
    ),
  },
  {
    name: '099-manual-click-policy-incomplete-no-cap',
    request: manualClick(),
    seed: ({ insert }) => {
      const { max_cap: _omitted, ...row } = manualOffer();
      return insert('offers', row);
    },
  },
  {
    name: '100-manual-click-policy-incomplete-bad-currency',
    request: manualClick(),
    seed: ({ insert }) => insert('offers', manualOffer({ currency: 'X' })),
  },
  {
    name: '101-manual-click-policy-incomplete-no-version',
    request: manualClick(),
    seed: ({ insert }) => {
      const { updatedAt: _omitted, ...row } = manualOffer();
      return insert('offers', row);
    },
  },
  {
    name: '102-manual-click-receipt-refused',
    request: manualClick(),
    seed: seedAll(
      ({ insert }) => insert('offers', manualOffer()),
      refuseWrites(GOTOTRACK_ACTIVATION_EVENT_COLLECTION, {
        source: { $ne: 'shop_detail_manual' },
      }),
    ),
    after: allowWrites(GOTOTRACK_ACTIVATION_EVENT_COLLECTION),
  },
  {
    name: '103-manual-click-retention-index-unavailable',
    request: manualClick(),
    seed: seedAll(
      ({ insert }) => insert('offers', manualOffer()),
      async ({ db }) => {
        const events = db.collection(GOTOTRACK_ACTIVATION_EVENT_COLLECTION);
        await events.dropIndex(MANUAL_OFFER_ACTIVATION_TTL_INDEX);
        await events.createIndex(
          { conflicting_field: 1 },
          { name: MANUAL_OFFER_ACTIVATION_TTL_INDEX },
        );
      },
    ),
    after: async ({ db }) => {
      await db
        .collection(GOTOTRACK_ACTIVATION_EVENT_COLLECTION)
        .dropIndex(MANUAL_OFFER_ACTIVATION_TTL_INDEX);
    },
  },

  // --- create-affiliate-ai ---------------------------------------------------
  {
    name: '104-create-affiliate-ai-new-mint',
    request: createAffiliateAi(),
    seed: aiMemberAndOffer(),
    involve: {
      authenticate: [authenticateOk(1)],
      generate: [generateOk('https://invol.co/mint-104')],
    },
  },
  {
    name: '105-create-affiliate-ai-user-missing',
    request: createAffiliateAi({}, 'nobody@example.test'),
    seed: withOffer(),
  },
  {
    name: '106-create-affiliate-ai-cache-hit',
    request: createAffiliateAi(),
    seed: seedAll(
      aiMemberAndOffer(),
      withRows('deeplinks', () => [cacheRowFor({}, AI_MEMBER)]),
    ),
  },
  {
    name: '107-create-affiliate-ai-flagged-card-is-refused',
    request: createAffiliateAi(),
    seed: aiMemberAndOffer({ cashback_allowed: false }),
  },

  // --- last: a step that leaves the mint's index check unready ---------------
  {
    name: '108-create-affiliate-destination-index-unavailable',
    request: createAffiliate(),
    warm: true,
    seed: seedAll(
      memberAndOffer(),
      dropDestinationIndex,
      withRows('deeplinks', () =>
        [1, 2].map((n) =>
          cacheRowFor({
            _id: idAt(1_700_200_300 + n),
            user_id: OTHER_MEMBER,
            deeplink: `https://invol.co/duplicate-${n}`,
          }),
        ),
      ),
    ),
    after: restoreDestinationIndex,
  },
];

// ---------------------------------------------------------------------------
describeLocalMongo(
  'involve mint, xtra-click, manual-click and affiliate-AI routes, recorded (#6465 Part 2)',
  () => {
    jest.setTimeout(180_000);

    // Nothing may leave the process, whatever boots first.
    const savedAdapter = axios.defaults.adapter;
    axios.defaults.adapter = involveTransport;
    afterAll(() => {
      axios.defaults.adapter = savedAdapter;
    });

    let connection: () => Connection = () => {
      throw new Error('recorded app is not started');
    };
    let reader: Connection | undefined;
    const readRows = () => reader as Connection;

    const caller: Record<string, unknown> = { sub: MEMBER.toHexString() };
    const started = useRecordedApp('involve-mint', baseMongoUri!, {
      modules: [
        AdminGuardAccountsModule,
        MemberGuardAccountsModule,
        InvolveModule,
        AnalyticsStandInModule,
      ],
      guards: [
        FirebaseAuthGuard,
        TermsAcceptanceGuard,
        RateLimitGuard,
        ApiKeyGuard,
      ],
      user: caller,
      mongo: { monitorCommands: true },
      providers: [
        [AnalyticsService, analyticsStandIn],
        [CACHE_MANAGER as unknown as Type, cacheStandIn],
        [TrackingTapService, trackingTapStandIn],
        [OpsAlertService, opsAlertStandIn],
      ],
      bootstrapWork: [
        [InvolveService.prototype, 'ensureDestinationIdentityIndex'],
        [InvolveService.prototype, 'ensureMintReservationRetentionIndex'],
        [InvolveService.prototype, 'ensureStuckReservationSweepIndex'],
        [InvolveService.prototype, 'ensureManualActivationRetentionIndex'],
        [InvolveService.prototype, 'ensureManualProviderIdentityIndex'],
      ],
      env: { INVOLVE_SECRET: undefined, INVOLVE_TRACKING_HOSTS: undefined },
      effects: {
        outbound: listEffect(outbound),
        cache: listEffect(cacheCalls),
        collaborators: listEffect(collaboratorCalls),
        logs: logLines(),
        commands: commandLog(() => connection()),
        // The Xtra click is an upsert: MongoDB draws its `_id` on its own
        // clock, which no replay can repeat. A mint's `_id` is the client's,
        // pinned, and stays in the answer's body.
        'rows:deeplinks': tidyRows(
          changedRowsIn(readRows, 'deeplinks', { omitInsertedId: true }),
          true,
        ),
        'rows:affiliate_mint_reservations': tidyRows(
          changedRowsIn(readRows, 'affiliate_mint_reservations'),
        ),
        'rows:offers': tidyRows(changedRowsIn(readRows, 'offers')),
        [`rows:${GOTOTRACK_ACTIVATION_EVENT_COLLECTION}`]: tidyRows(
          changedRowsIn(readRows, GOTOTRACK_ACTIVATION_EVENT_COLLECTION),
        ),
        'rows:admin_activity_events': tidyRows(
          changedRowsIn(readRows, 'admin_activity_events'),
        ),
      },
    });
    connection = started.connection;
    const { replay } = started;

    let stepNow = BASE_NOW;

    beforeAll(async () => {
      const databaseName = connection().db!.databaseName;
      reader = await mongoose
        .createConnection(localMongoDatabaseUri(baseMongoUri!, databaseName))
        .asPromise();
      await connection().models.Offer.createIndexes();
      await connection().models.InvolveShop.createIndexes();
    });

    afterAll(async () => {
      await reader?.close();
    });

    function resetGenerators(): void {
      const objectId = Types.ObjectId as unknown as {
        PROCESS_UNIQUE: Uint8Array;
        index: number;
      };
      objectId.PROCESS_UNIQUE = new Uint8Array([1, 2, 3, 4, 5]);
      objectId.index = 0;
      (globalThis as unknown as Record<string, number>).__involveMintUuid = 0;
    }

    async function clearTables(): Promise<void> {
      for (const name of WRITTEN) {
        await connection().collection(name).deleteMany({});
      }
    }

    function applyEnv(env: Record<string, string | undefined>): () => void {
      const saved = new Map<string, string | undefined>();
      for (const [key, value] of Object.entries(env)) {
        saved.set(key, process.env[key]);
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
      return () => {
        for (const [key, value] of saved) {
          if (value === undefined) delete process.env[key];
          else process.env[key] = value;
        }
      };
    }

    async function step(scenario: Scenario): Promise<void> {
      stepNow = clockOf(scenario.name);
      jest.setSystemTime(stepNow);
      resetGenerators();
      if (!scenario.chain) {
        await clearTables();
        cacheStore.clear();
      }
      unscripted.length = 0;
      for (const key of Object.keys(scripts)) delete scripts[key];
      scripts['/authenticate'] = [...(scenario.involve?.authenticate ?? [])];
      scripts['/deeplink/generate'] = [...(scenario.involve?.generate ?? [])];
      scripts['/offers/all'] = [...(scenario.involve?.offers ?? [])];
      if (scenario.warm)
        cacheStore.set('access_token_involve', 'recorded-token-0');
      const who = scenario.caller ?? MEMBER;
      caller.sub = typeof who === 'string' ? who : who.toHexString();
      analyticsDown = scenario.analyticsDown === true;
      const restoreEnv = applyEnv({
        INVOLVE_SECRET: 'recorded-involve-secret',
        ...scenario.env,
      });
      const seeds: Seeds = {
        now: stepNow,
        db: connection().db!,
        // An undefined key is a field the stored row does not have. BSON would
        // write it as null, which is not the same row.
        insert: async (collection, ...rows) => {
          await connection()
            .collection(collection)
            .insertMany(
              rows.map((row) =>
                Object.fromEntries(
                  Object.entries(row).filter(
                    ([, value]) => value !== undefined,
                  ),
                ),
              ),
            );
        },
      };
      try {
        await scenario.seed?.(seeds);
        await replay(scenario.name, scenario.request);
        expect(unscripted).toEqual([]);
      } finally {
        restoreEnv();
        await scenario.after?.(seeds);
      }
    }

    it.each(SCENARIOS.map((scenario) => [scenario.name, scenario] as const))(
      '%s',
      (_name, scenario) => step(scenario),
    );
  },
);
