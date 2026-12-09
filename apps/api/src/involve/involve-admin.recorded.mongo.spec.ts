import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import { inspect } from 'node:util';

import { CACHE_MANAGER } from '@nestjs/cache-manager';
import { Logger, type Type } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import axios from 'axios';
import mongoose, { Types, type Connection } from 'mongoose';
import request from 'supertest';

import { AuthAdminGuard } from 'src/admin/jwt-auth-admin.guard';
import { RolesGuard } from 'src/admin/roles.guard';
import { HQ_ACCESS } from 'src/admin/scope/admin-geo-scope';
import { AdminScopeService } from 'src/admin/scope/admin-scope.service';
import { FirebaseAuthGuard } from 'src/auth/firebase-auth.guard';
import envConfig from 'src/config/env.config';
import { EmailService } from 'src/email/email.service';
import { TermsAcceptanceGuard } from 'src/legal-documents/terms-acceptance.guard';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { changedRowsIn } from 'src/test-support/recorded-rows';
import {
  useRecordedApp,
  type EffectSource,
  type RecordedRequest,
} from 'src/test-support/recorded-response';
import { summarizeMongoCommand } from 'src/test-support/recorded-service-call';

import { InvolveModule } from './involve.module';
import { InvolveService } from './involve.service';
import { InvolveTrackingLivenessService } from './involve-tracking-liveness.service';
import { AdminGuardAccountsModule } from 'src/admin/user-admin/admin-guard-accounts.module';
import { MemberGuardAccountsModule } from 'src/auth/member-guard-accounts.module';

/**
 * #6465 Part 1. What the admin catalogue, duplicate-check, and conversion
 * routes answer, recorded on today's InvolveModule before any store call
 * moves: `GET /involve`, `POST /involve/import-offer`,
 * `GET /involve/checkOfferDuplicate`, `PATCH /involve/:id`,
 * `DELETE /involve/:id`, `POST /involve/conversion/:offer_id` and
 * `POST /involve/conversion-all`. No port, no adapter, no service edit. Each
 * step runs on a real MongoDB replica set (`npm run test:mongo`; skipped
 * unless QA_LOCAL_MONGO_URI is a loopback URI) and is compared with a file
 * under `src/test-support/recorded/involve-admin/`.
 *
 * KEPT, per step: the request; the status, headers and body (byte for byte);
 * the Nest and console log lines; the calls each stand-in received, with their
 * arguments; the driver commands on every collection of the step's database
 * (none is left out); and the rows every collection gained, changed or lost.
 *
 * REAL: the Involve module, the category-integrity service and its fence, the
 * admin activity writer, the ops alert service and its delivery ledger, and the
 * sync helpers (relink, short-list guard, intake rules, cap-currency guard,
 * Manual fee flag, hop probe persistence). STUBBED, with every call recorded:
 * the Involve HTTP client (`axios.post` and `axios.get`; the credential is the
 * word "synthetic"), the exchange-rate helpers, the token cache and the email
 * transport. The guards let the request in as a head-office Super Admin or as
 * the member the step names.
 *
 * Commands: what a recording sees is what `summarizeMongoCommand` keeps
 * (filter, update, limit, projection, a non-zero skip, upsert, multi). It
 * drops `maxTimeMS`, `hint`, `collation`, `arrayFilters`, concerns, session
 * fields and a generated insert `_id`; none of those is set on a command these
 * routes send today. A sort is kept as ordered `[key, direction]` pairs: the
 * driver sends a Map, which the shared summary would turn into `{}`. A command
 * the summary does not know (a `distinct`, a `getMore`) is kept as
 * `{ op, collection }`. A command sent with `autocommit: false` keeps
 * `inTransaction: true`, and `commitTransaction` and `abortTransaction` are
 * rows with no collection. The handshake, ping and session clean-up carry no
 * collection and are not kept. The rows are read, and the seeds written,
 * through a second connection that does not monitor commands, so a harness
 * read is never recorded as a command of the step.
 *
 * Ids: a fixed id (hex starting `0f`) keeps its hex. A generated id is
 * numbered by its first appearance in the step (`generated-id-1`,
 * `generated-id-2`), so two ids that swap places change the recording. A new
 * import's offer id is minted by the server, so its two steps (20 and 21) are
 * kept in `involve-admin-created/` with the numbered id in the body, and the
 * same number in the stored row proves the answered id is the stored one.
 *
 * Time: a step's clock is 12:00 on 15 Nov 2026 in Bangkok plus its own number
 * in minutes, so a timestamp the sync writes never equals the time of a seeded
 * row or of another step. Seeds carry earlier stamps.
 *
 * Settings: a switch that changes the commands or calls a route sends is
 * recorded in both positions, and the steps that do not name one run in the
 * position production runs by default (see knowledge/delivery/kill-switches.md):
 * the hop probes (on unless TRACKING_LIVENESS_PROBES_ENABLED is `false`), the
 * intake rules, the cap-currency guard (on and dry-run), the Manual fee flag,
 * the hide email (CATALOGUE_VISIBILITY_EMAILS_ENABLED) and the paid-only
 * cut-over (PAID_ONLY_WITHDRAW_FROM). The ops mailbox is set, as in production,
 * and the email transport is a stand-in that records what it was asked to send.
 *
 * Text: a character outside ASCII in a log line, an email or a row is written
 * as `<U+XXXX>`, so a recording holds ASCII only.
 *
 * A store failure is a rejection of the named model call (it stops that
 * command being sent). A lost race inserts the winning row through the second
 * connection while the call is in flight.
 */
jest.mock('axios', () => {
  const post = jest.fn();
  const get = jest.fn();
  const isAxiosError = (error: unknown) =>
    Boolean(
      error &&
      typeof error === 'object' &&
      (error as { isAxiosError?: boolean }).isAxiosError === true,
    );
  const client = { post, get, isAxiosError };
  return { __esModule: true, default: client, post, get, isAxiosError };
});

// The exchange-rate lookup is the one other call that leaves the process. It is
// replaced by stand-ins whose calls are recorded; everything else in
// `utils/helper` is the real module.
const mockConvertToUsd = jest.fn();
const mockConvertToThb = jest.fn();
jest.mock('src/utils/helper', () => ({
  ...jest.requireActual<typeof import('src/utils/helper')>('src/utils/helper'),
  convertToUSD: (...args: unknown[]) => mockConvertToUsd(...args),
  convertToTHB: (...args: unknown[]) => mockConvertToThb(...args),
}));

const axiosPost = axios.post as unknown as jest.Mock;
const axiosGet = axios.get as unknown as jest.Mock;
/** The request options the service passes; each is recorded as the stand-in saw it. */
type CallConfig = {
  headers?: unknown;
  timeout?: number;
  maxRedirects?: number;
  maxContentLength?: number;
  responseType?: string;
};

const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

type Row = Record<string, unknown>;
type Env = Record<string, string | null>;

/** A fixed id: the hex starts with `0f`, which no generated id does. */
const oid = (group: string, n: number) =>
  new Types.ObjectId(`0f${group}${String(n).padStart(20, '0')}`);
const hex = (id: Types.ObjectId) => id.toHexString();

const MEMBER = oid('a1', 1);
const OTHER = oid('a1', 2);
const MISSING = oid('a1', 99);
const FEE_ID = oid('d1', 1);
const LATCH_ID = oid('e1', 1);

/** The 12:00 Bangkok start of a step's clock; the step number adds minutes. */
const STEP_BASE = new Date('2026-11-15T05:00:00.000Z');
const SEEDED_AT = new Date('2026-11-01T05:00:00.000Z');
const SYNCED_AT = new Date('2026-11-10T05:00:00.000Z');

const RECORDINGS = path.join(
  __dirname,
  '../test-support/recorded/involve-admin',
);
const CREATED_RECORDINGS = path.join(
  __dirname,
  '../test-support/recorded/involve-admin-created',
);

const RECORDED_ENV: Record<string, string | undefined> = {
  INVOLVE_SECRET: undefined,
  INVOLVE_MARKET: 'TH',
  TRACKING_LIVENESS_PROBES_ENABLED: undefined,
  PROGRAMME_INTAKE_RULES_ENABLED: undefined,
  PROGRAM_MANUAL_FEE_ENABLED: undefined,
  PROGRAM_CAP_CURRENCY_GUARD_ENABLED: undefined,
  MAX_CAP_ENFORCE_FROM: '2026-01-01T00:00:00.000Z',
  PAID_ONLY_WITHDRAW_FROM: undefined,
  CASHBACK_LOCK_ENABLED: undefined,
  CRON_ENABLED: 'false',
  MINT_LEDGER_RETENTION_ENABLED: undefined,
  OPS_ALERT_EMAIL: 'ops@example.test',
  POSTHOG_KEY: undefined,
  POSTHOG_HOST: undefined,
  DATA_STORE: 'mongo',
  POSTGRES_URL: undefined,
};

// ---------------------------------------------------------------------------
// Ids and text in an effect
// ---------------------------------------------------------------------------

/**
 * Generated ids met in the current step, in order of first appearance. The map
 * is cleared when a step starts, and the effects of a step are read in a fixed
 * order, so the same id gets the same number on every run.
 */
const generatedIds = new Map<string, number>();
const generatedId = (id: string) => {
  const key = id.toLowerCase();
  let n = generatedIds.get(key);
  if (n === undefined) {
    n = generatedIds.size + 1;
    generatedIds.set(key, n);
  }
  return `generated-id-${n}`;
};

/**
 * Text as a recording keeps it: the database a run made for itself (its name
 * holds the process id and the time) is written as `<database>`, and a
 * character outside printable ASCII as its code point.
 */
function asciiOnly(text: string): string {
  return text
    .replace(/recorded_[a-z0-9_]+_\d+_\d+/g, '<database>')
    .replace(
      /[^\t\n\r -~]/g,
      (ch) =>
        `<U+${ch.codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0')}>`,
    );
}

/**
 * A fixed id keeps its hex; a generated one is numbered by its first
 * appearance in the step, in an ObjectId, in a summarized `{ $oid }` and inside
 * a string such as a log line. Text outside ASCII is written as code points.
 */
function normalizeIds(value: unknown): unknown {
  if (typeof value === 'string') {
    // A run of exactly 24 hex digits is an id. A longer run is a hash (an
    // alert's occurrence digest) and keeps its digits.
    return asciiOnly(value).replace(
      /(?<![0-9a-f])[0-9a-f]{24}(?![0-9a-f])/g,
      (run) => (run.startsWith('0f') ? run : generatedId(run)),
    );
  }
  if (Array.isArray(value)) return Array.from(value as unknown[], normalizeIds);
  if (value instanceof Date) return value;
  if (value && typeof value === 'object') {
    const bson = value as { _bsontype?: string; toHexString?: () => string };
    if (bson._bsontype === 'ObjectId' && bson.toHexString) {
      const id = bson.toHexString();
      return { $oid: id.startsWith('0f') ? id : generatedId(id) };
    }
    if (bson._bsontype) return value;
    const out: Row = {};
    for (const [key, inner] of Object.entries(value)) {
      out[asciiOnly(key)] = normalizeIds(inner);
    }
    return out;
  }
  return value;
}

/** Keys in sorted order, so a stored document's field order never shows. */
function sortedKeys(value: unknown): unknown {
  if (Array.isArray(value)) return Array.from(value as unknown[], sortedKeys);
  if (value instanceof Date) return value;
  if (value && typeof value === 'object') {
    if ((value as { _bsontype?: string })._bsontype) return value;
    const out: Row = {};
    for (const key of Object.keys(value).sort()) {
      out[key] = sortedKeys((value as Row)[key]);
    }
    return out;
  }
  return value;
}

// ---------------------------------------------------------------------------
// Effect sources
// ---------------------------------------------------------------------------

const NEST_LEVELS = [
  'log',
  'error',
  'warn',
  'debug',
  'verbose',
  'fatal',
] as const;
const CONSOLE_LEVELS = ['log', 'info', 'warn', 'error', 'debug'] as const;

/** Nest and console log lines of a step, in call order, at every level. */
function logLines(): EffectSource {
  const lines: unknown[] = [];
  const spies: jest.SpyInstance[] = [];
  const text = (args: unknown[]) =>
    args
      .map((arg) =>
        typeof arg === 'string'
          ? arg
          : inspect(arg, { depth: 10, breakLength: Infinity }),
      )
      .join(' ');
  const stop = () => {
    for (const spy of spies.splice(0)) spy.mockRestore();
  };
  return {
    begin() {
      lines.length = 0;
      stop();
      for (const level of NEST_LEVELS) {
        spies.push(
          jest
            .spyOn(Logger.prototype, level)
            .mockImplementation((message: unknown) => {
              lines.push({
                channel: 'logger',
                level,
                message: text([message]),
              });
            }),
          jest.spyOn(Logger, level).mockImplementation((message: unknown) => {
            lines.push({
              channel: 'logger-static',
              level,
              message: text([message]),
            });
          }),
        );
      }
      for (const level of CONSOLE_LEVELS) {
        spies.push(
          jest
            .spyOn(console, level)
            .mockImplementation((...args: unknown[]) => {
              lines.push({ channel: 'console', level, message: text(args) });
            }),
        );
      }
    },
    end() {
      stop();
      return normalizeIds(lines.splice(0));
    },
  };
}

/** A list of the calls a stand-in received, cleared when a step starts. */
function callList(): {
  push: (call: Row) => void;
  count: () => number;
  source: EffectSource;
} {
  const calls: Row[] = [];
  return {
    push: (call) => {
      calls.push(call);
    },
    count: () => calls.length,
    source: {
      begin: () => {
        calls.length = 0;
      },
      end: () => normalizeIds(calls.splice(0)),
    },
  };
}

/** A command with each Mongoose document array copied into a plain array. */
function plainCommand(value: unknown): unknown {
  if (Array.isArray(value)) return Array.from(value as unknown[], plainCommand);
  if (value instanceof Date) return value;
  // The driver keeps a sort as a Map: kept as ordered [key, direction] pairs,
  // so a sort on two keys records which one comes first.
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
    const out: Row = {};
    for (const [key, inner] of Object.entries(value)) {
      out[key] = plainCommand(inner);
    }
    return out;
  }
  return value;
}

/**
 * Driver commands the connection sends that carry no collection data of their
 * own: the handshake, health checks, authentication and session clean-up. Every
 * other command on the step's database is recorded.
 */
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

/**
 * Driver commands on every collection of the step's database during one step,
 * summarized as the shared log does, plus what it drops: `inTransaction: true`
 * on a command sent with `autocommit: false`, and `commitTransaction` and
 * `abortTransaction` as rows with no collection. A command the shared summary
 * does not know is kept as `{ op, collection }`, so a move that starts to send
 * one shows up. No collection is left out: a command on a collection no step
 * seeds or reads is recorded all the same.
 */
function commandLog(connection: () => Connection): EffectSource {
  const seen: unknown[] = [];
  type Started = { commandName: string; command: Row };
  let listener: ((event: Started) => void) | undefined;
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
        if (NO_COLLECTION_COMMANDS.has(event.commandName)) return;
        const command = plainCommand(event.command) as Row;
        if (command.$db !== connection().db?.databaseName) return;
        let rows = summarizeMongoCommand(event.commandName, command);
        if (rows.length === 0) {
          const named =
            event.commandName === 'getMore'
              ? command.collection
              : command[event.commandName];
          if (typeof named === 'string') {
            rows = [{ op: event.commandName, collection: named }];
          }
        }
        for (const row of rows) {
          seen.push(
            command.autocommit === false
              ? { ...(row as object), inTransaction: true }
              : row,
          );
        }
      };
      client().on('commandStarted', listener);
    },
    end() {
      if (listener) client().off('commandStarted', listener);
      listener = undefined;
      return normalizeIds(seen.splice(0));
    },
  };
}

/**
 * The rows every collection of the database gained, changed or lost during a
 * step, read through `connection` (the one that does not monitor commands).
 * A collection with no change is left out of the answer, not out of the read.
 */
function rowChanges(connection: () => Connection): EffectSource {
  let sources: Array<[string, EffectSource]> = [];
  const names = async () =>
    (await connection().db!.listCollections({}, { nameOnly: true }).toArray())
      .map((entry) => entry.name)
      .filter((name) => !name.startsWith('system.'))
      .sort();
  return {
    async begin() {
      sources = (await names()).map((name) => [
        name,
        changedRowsIn(connection, name),
      ]);
      for (const [, source] of sources) await source.begin();
    },
    async end() {
      const known = new Set(sources.map(([name]) => name));
      for (const name of await names()) {
        // A collection the step created: every row in it is new.
        if (!known.has(name))
          sources.push([name, changedRowsIn(connection, name)]);
      }
      const out: Row = {};
      for (const [name, source] of sources.sort(([a], [b]) =>
        a < b ? -1 : 1,
      )) {
        const changes = (await source.end()) as unknown[];
        if (changes.length > 0) out[name] = changes;
      }
      return normalizeIds(sortedKeys(out));
    },
  };
}

// ---------------------------------------------------------------------------
// Stand-ins: the Involve HTTP client, the exchange rates, the cache, the email
// ---------------------------------------------------------------------------

type Failure = { suffix: string; page?: number; error: Error };

const script: {
  /** The pages `/offers/all` answers, in order; `cap` never ends. */
  pages: Row[][] | 'cap';
  conversions: Row[];
  authenticate: 'ok' | 'no-token';
  hop: 'merchant' | 'paused' | 'network';
  /** Each fails the first matching call once, then is dropped. */
  failures: Failure[];
  /** Each fails every matching call. */
  persistent: Failure[];
} = {
  pages: [],
  conversions: [],
  authenticate: 'ok',
  hop: 'merchant',
  failures: [],
  persistent: [],
};

function resetScript(): void {
  script.pages = [defaultCatalogue()];
  script.conversions = conversionItems();
  script.authenticate = 'ok';
  script.hop = 'merchant';
  script.failures = [];
  script.persistent = [];
}

const partner = callList();
const rates = callList();
const cache = callList();
const email = callList();

const tokenCache = new Map<string, unknown>();
const recordedTokenCache = {
  get: async (key: string) => {
    const value = tokenCache.get(key);
    cache.push({
      op: 'get',
      key,
      value: value === undefined ? null : 'recorded-token',
    });
    return value;
  },
  set: async (key: string, value: unknown, ttl?: number) => {
    cache.push({
      op: 'set',
      key,
      value: value === 'recorded-token' ? 'recorded-token' : 'other',
      ttl: ttl ?? null,
    });
    tokenCache.set(key, value);
  },
};

const recordedEmail = {
  sendEmail: async (input: {
    to: string | readonly string[];
    subject: string;
    text?: string;
    tags: unknown;
    idempotencyKey?: string;
  }) => {
    email.push({
      to: input.to,
      subject: input.subject,
      tags: input.tags as Row,
      idempotencyKey: input.idempotencyKey ?? null,
      text: input.text ?? null,
    });
    return { providerMessageId: `provider-message-${email.count()}` };
  },
};

function httpError(status: number, message?: string): Error {
  return Object.assign(new Error(message ?? `status ${status}`), {
    response: {
      status,
      data: { status_code: status, ...(message ? { message } : {}) },
    },
  });
}

function wordOfAuthorization(headers: unknown): string | null {
  const value =
    headers && typeof headers === 'object'
      ? ((headers as Row).Authorization ?? (headers as Row).authorization)
      : undefined;
  if (value === undefined || value === null) return null;
  return value === 'Bearer recorded-token' ? 'recorded-token' : 'other';
}

function takeFailure(suffix: string, page: number | undefined): Error | null {
  const queued = script.failures.findIndex(
    (failure) =>
      failure.suffix === suffix &&
      (failure.page === undefined || failure.page === page),
  );
  if (queued >= 0) return script.failures.splice(queued, 1)[0].error;
  const always = script.persistent.find(
    (failure) =>
      failure.suffix === suffix &&
      (failure.page === undefined || failure.page === page),
  );
  return always ? always.error : null;
}

axiosPost.mockImplementation(
  async (url: string, body?: unknown, config?: CallConfig) => {
    const target = String(url);
    const pathName = new URL(target).pathname;
    const sent = (body ?? {}) as Row;
    const suffix = ['/authenticate', '/offers/all', '/conversions/all'].find(
      (candidate) => pathName.endsWith(candidate),
    );
    if (pathName.endsWith('/authenticate')) {
      partner.push({
        method: 'POST',
        url: target,
        key: sent.key ?? null,
        secret: sent.secret === 'synthetic' ? 'synthetic' : 'other',
        authorization: wordOfAuthorization(config?.headers),
        timeout: config?.timeout ?? null,
      });
    } else {
      partner.push({
        method: 'POST',
        url: target,
        body: body ?? null,
        authorization: wordOfAuthorization(config?.headers),
        timeout: config?.timeout ?? null,
      });
    }
    if (!suffix) throw new Error(`unexpected involve url ${pathName}`);
    const failure = takeFailure(
      suffix,
      typeof sent.page === 'number' ? sent.page : undefined,
    );
    if (failure) throw failure;
    if (suffix === '/authenticate') {
      return {
        data: {
          data:
            script.authenticate === 'no-token'
              ? {}
              : { token: 'recorded-token' },
        },
      };
    }
    if (suffix === '/offers/all') {
      const page = typeof sent.page === 'number' ? sent.page : 1;
      if (script.pages === 'cap') {
        return {
          data: {
            data: {
              data: page === 1 ? [feedRow(5116)] : [],
              nextPage: page + 1,
            },
          },
        };
      }
      const rows = script.pages[page - 1] ?? [];
      return {
        data: {
          data: {
            data: rows,
            nextPage: page < script.pages.length ? page + 1 : null,
          },
        },
      };
    }
    return {
      data: {
        status: 'success',
        data: { count: script.conversions.length, data: script.conversions },
      },
    };
  },
);

axiosGet.mockImplementation(async (url: string, config?: CallConfig) => {
  partner.push({
    method: 'GET',
    url: String(url),
    timeout: config?.timeout ?? null,
    maxRedirects: config?.maxRedirects ?? null,
    maxContentLength: config?.maxContentLength ?? null,
    responseType: config?.responseType ?? null,
    headers: (config?.headers as Row) ?? null,
  });
  if (script.hop === 'network') throw new Error('connect ECONNREFUSED');
  if (script.hop === 'paused') {
    return {
      status: 200,
      headers: {},
      data: '<html><head><title>Hop Shop is not available - Special Offer for You!</title></head></html>',
    };
  }
  return {
    status: 302,
    headers: { location: 'https://shop.example.test/landed' },
    data: '',
  };
});

mockConvertToUsd.mockImplementation(
  async (currency: string, amount: number) => {
    rates.push({ fn: 'convertToUSD', currency, amount });
    return currency === 'USD'
      ? { usdAmount: amount, exchangeRate: 1 }
      : { usdAmount: amount * 0.03, exchangeRate: 0.03 };
  },
);
mockConvertToThb.mockImplementation(
  async (currency: string, amount: number) => {
    rates.push({ fn: 'convertToTHB', currency, amount });
    return currency === 'THB'
      ? { amount, exchangeRate: 1 }
      : { amount: amount * 30, exchangeRate: 30 };
  },
);

// ---------------------------------------------------------------------------
// The feed, the stored rows and the requests
// ---------------------------------------------------------------------------

function feedRow(offerId: number, over: Row = {}): Row {
  return {
    offer_id: offerId,
    merchant_id: offerId,
    offer_name: `Programme ${offerId}`,
    description: 'Recorded programme',
    currency: 'THB',
    commissions: [{ commission: '5%' }],
    tracking_link: `https://shop.example.test/track/${offerId}`,
    preview_url: `https://shop.example.test/preview/${offerId}`,
    validation_terms: 30,
    payment_terms: 60,
    countries: 'TH',
    ...over,
  };
}

/** The feed a plain sync reads: one stored programme and one new one. */
function defaultCatalogue(): Row[] {
  return [feedRow(5116), feedRow(5200)];
}

function conversionItems(): Row[] {
  return [
    {
      conversion_id: 1,
      offer_id: 7001,
      aff_sub1: `user_id:${hex(MEMBER)}`,
      sale_amount: '10.00',
    },
    {
      conversion_id: 2,
      offer_id: 7001,
      aff_sub1: `user_id:${hex(OTHER)}`,
      sale_amount: '4.00',
    },
    {
      conversion_id: 3,
      offer_id: 7001,
      aff_sub1: `campaign|user_id:${hex(MEMBER)}|extra`,
      sale_amount: '6.50',
    },
    { conversion_id: 4, offer_id: 7001, sale_amount: '2.00' },
  ];
}

const get = (urlPath: string): RecordedRequest => ({
  method: 'GET',
  path: urlPath,
});
const post = (urlPath: string, body?: unknown): RecordedRequest => ({
  method: 'POST',
  path: urlPath,
  body,
});
const patch = (urlPath: string, body?: unknown): RecordedRequest => ({
  method: 'PATCH',
  path: urlPath,
  body,
});
const del = (urlPath: string): RecordedRequest => ({
  method: 'DELETE',
  path: urlPath,
});

/**
 * A stored Involve programme, in step with what `feedRow` sends, so a sync of
 * it writes no commercial change unless the step changes a field.
 */
function storedOffer(id: Types.ObjectId, offerId: number, over: Row = {}): Row {
  const row: Row = {
    _id: id,
    source: 'involve',
    offer_id: offerId,
    merchant_id: offerId,
    offer_name: `Programme ${offerId}`,
    offer_name_display: `Stored ${offerId}`,
    status: 'approved',
    disabled: false,
    partner_availability: 'available',
    cashback_allowed: true,
    currency: 'THB',
    commissions: [{ commission: '5%' }],
    validation_terms: 30,
    payment_terms: 60,
    partner_last_synced_at: SYNCED_AT,
    createdAt: SEEDED_AT,
    updatedAt: SEEDED_AT,
    ...over,
  };
  // An override of `undefined` leaves the field out (a legacy row has no
  // `source`), rather than storing it as null.
  return Object.fromEntries(
    Object.entries(row).filter(([, value]) => value !== undefined),
  );
}

function storedConversion(
  id: Types.ObjectId,
  conversionId: number,
  userId: Types.ObjectId,
  over: Row,
): Row {
  return {
    _id: id,
    conversion_id: conversionId,
    source: 'involve',
    provider_account: 'default',
    provider_conversion_id: `prov-${conversionId}`,
    offer_id: 7001,
    merchant_id: 7001,
    offer_name: 'Recorded Shop',
    user_id: userId,
    aff_sub1: `user_id:${hex(userId)}`,
    currency: 'USD',
    sale_amount: 10,
    payout: 100,
    datetime_conversion: new Date('2026-11-10T05:00:00.000Z'),
    ...over,
  };
}

/** A rejection of a model call that never reaches the store. */
function failingQuery(error: Error = new Error('store down')): unknown {
  const rejected = () => Promise.reject(error);
  const query: object = new Proxy(
    {},
    {
      get(_target, prop) {
        if (prop === 'then') {
          return (
            onFulfilled?: (value: unknown) => unknown,
            onRejected?: (reason: unknown) => unknown,
          ) => rejected().then(onFulfilled, onRejected);
        }
        if (prop === 'exec') return rejected;
        if (typeof prop === 'symbol') return undefined;
        return () => query;
      },
    },
  );
  return query;
}

type Wrapped = (...args: unknown[]) => unknown;

describeLocalMongo(
  'involve admin catalogue, duplicate-check, and conversion routes, recorded (#6465 Part 1)',
  () => {
    jest.setTimeout(180_000);
    let connection: () => Connection = () => {
      throw new Error('recorded app is not started');
    };
    // The connection that reads rows and writes seeds. It does not monitor
    // commands, so none of its reads is recorded as a command of a step.
    let second: Connection | undefined;
    const db = (): Connection => {
      if (!second) throw new Error('the second connection is not open');
      return second;
    };
    const created = new Set<string>();

    /** What the stubbed guards put on the request; copied at each request. */
    const caller: Row = {
      sub: hex(MEMBER),
      username: 'recorder@gogocash.co',
      role: 'superadmin',
      scope: { kind: 'hq' },
    };

    const effects: Record<string, EffectSource> = {
      logs: logLines(),
      partner: partner.source,
      rates: rates.source,
      cache: cache.source,
      email: email.source,
      commands: commandLog(() => connection()),
      rows: rowChanges(() => db()),
    };

    const started = useRecordedApp('involve-admin', baseMongoUri!, {
      // The real AppModule loads the `env` config namespace; the ops alert
      // service reads its mailbox from it. `.env` is never read.
      modules: [
        AdminGuardAccountsModule,
        MemberGuardAccountsModule,
        ConfigModule.forRoot({
          load: [envConfig],
          ignoreEnvFile: true,
        }) as unknown as Type,
        InvolveModule,
      ],
      guards: [
        AuthAdminGuard,
        RolesGuard,
        FirebaseAuthGuard,
        TermsAcceptanceGuard,
      ],
      user: caller,
      providers: [
        [CACHE_MANAGER as unknown as Type, recordedTokenCache] as [
          Type,
          unknown,
        ],
        [EmailService as unknown as Type, recordedEmail] as [Type, unknown],
        [
          AdminScopeService as unknown as Type,
          { resolveFromRequest: async () => HQ_ACCESS },
        ] as [Type, unknown],
      ],
      mongo: { monitorCommands: true },
      bootstrapWork: [
        [InvolveService.prototype, 'ensureDestinationIdentityIndex'],
        [InvolveService.prototype, 'ensureMintReservationRetentionIndex'],
        [InvolveService.prototype, 'ensureStuckReservationSweepIndex'],
        [InvolveService.prototype, 'ensureManualActivationRetentionIndex'],
        [InvolveService.prototype, 'ensureManualProviderIdentityIndex'],
        [InvolveTrackingLivenessService.prototype, 'ensureIndexReady'],
      ],
      env: RECORDED_ENV,
      newRowsIn: [],
      effects,
    });
    connection = started.connection;
    const { replay } = started;

    /**
     * The reference data the app seeds when it boots. No step reads or writes
     * it (the rows effect would show a change), so it is never cleared.
     */
    const REFERENCE_COLLECTIONS = ['admin_regions', 'admin_roles', 'countries'];

    function clock(name: string): void {
      jest.setSystemTime(
        new Date(STEP_BASE.getTime() + parseInt(name, 10) * 60_000),
      );
      generatedIds.clear();
    }

    /** One step: the clock, the replay, and the status the name promises. */
    async function step(
      name: string,
      req: RecordedRequest,
      status: number,
    ): Promise<void> {
      clock(name);
      await replay(name, req);
      const saved = JSON.parse(
        readFileSync(path.join(RECORDINGS, `${name}.json`), 'utf8'),
      ) as { response: { status: number } };
      expect(saved.response.status).toBe(status);
    }

    /**
     * A step whose body holds an id the server minted. The recording keeps the
     * numbered id, and the stored row carries the same number.
     */
    async function stepCreated(
      name: string,
      req: RecordedRequest,
      status: number,
    ): Promise<void> {
      clock(name);
      created.add(`${name}.json`);
      for (const source of Object.values(effects)) await source.begin();
      const call = request(started.server())[
        req.method.toLowerCase() as 'get' | 'post' | 'patch' | 'delete'
      ](req.path);
      const res = await (req.body === undefined
        ? call
        : call.send(req.body as object));
      const body = normalizeIds(JSON.parse(res.text));
      const done: Row = {};
      for (const [key, source] of Object.entries(effects)) {
        done[key] = await source.end();
      }
      const live = {
        request: req,
        response: { status: res.status, body },
        effects: JSON.parse(JSON.stringify(done)) as Row,
      };
      expect(res.status).toBe(status);
      const file = path.join(CREATED_RECORDINGS, `${name}.json`);
      if (!existsSync(file)) {
        if (process.env.RECORD_RESPONSES !== '1') {
          throw new Error(
            `No recording at ${file}. Make it on the unchanged code: RECORD_RESPONSES=1 npm run test:mongo -w gogocash-api -- src/involve/involve-admin.recorded.mongo.spec.ts`,
          );
        }
        mkdirSync(CREATED_RECORDINGS, { recursive: true });
        writeFileSync(file, `${JSON.stringify(live, null, 2)}\n`, {
          flag: 'wx',
        });
        return;
      }
      expect(live).toStrictEqual(
        JSON.parse(readFileSync(file, 'utf8')) as typeof live,
      );
    }

    async function withEnv(vars: Env, run: () => Promise<void>): Promise<void> {
      const before = new Map(
        Object.keys(vars).map((key) => [key, process.env[key]]),
      );
      for (const [key, value] of Object.entries(vars)) {
        if (value === null) delete process.env[key];
        else process.env[key] = value;
      }
      try {
        await run();
      } finally {
        for (const [key, value] of before) {
          if (value === undefined) delete process.env[key];
          else process.env[key] = value;
        }
      }
    }

    const modelOf = (name: string) => {
      const found = connection().models[name] as unknown;
      if (!found) throw new Error(`no model ${name}`);
      return found as Record<string, Wrapped>;
    };

    type Around = {
      /** Which call: the first one this accepts. Default: the first call. */
      match?: (args: unknown[]) => boolean;
      /** Runs before the call, which then goes through (a second admin's write). */
      before?: () => Promise<void>;
      /** Runs after the call, whose answer is returned unchanged. */
      after?: () => Promise<void>;
      /** The call is rejected with this error and never reaches the store. */
      fail?: Error;
    };

    /**
     * Changes ONE call of `method` on the model during `run`: the first call
     * `around.match` accepts. Every other call goes through to the store.
     */
    async function aroundCall(
      modelName: string,
      method: string,
      around: Around,
      run: () => Promise<void>,
    ): Promise<void> {
      const target = modelOf(modelName);
      const real = target[method].bind(target);
      let used = false;
      const spy = jest
        .spyOn(target, method)
        .mockImplementation((...args: unknown[]) => {
          if (used || (around.match && !around.match(args))) {
            return real(...args);
          }
          used = true;
          if (around.fail) {
            const { before, fail } = around;
            return before
              ? before().then(() => Promise.reject(fail))
              : failingQuery(fail);
          }
          const { before, after } = around;
          if (!before && !after) return real(...args);
          return (async () => {
            if (before) await before();
            const answer = await real(...args);
            if (after) await after();
            return answer;
          })();
        });
      try {
        await run();
      } finally {
        spy.mockRestore();
      }
      expect(used).toBe(true);
    }

    /** The first call of `method` on the model is rejected with a plain error. */
    const failOnce = (
      modelName: string,
      method: string,
      run: () => Promise<void>,
      match?: (args: unknown[]) => boolean,
    ) =>
      aroundCall(
        modelName,
        method,
        { fail: new Error('store down'), match },
        run,
      );

    /** The real duplicate-key error the driver raises, caught from a double insert. */
    async function duplicateKeyError(): Promise<Error> {
      const probe = db().collection('offers');
      const row = { source: 'involve', offer_id: 987_654_321 };
      await probe.insertOne({ ...row });
      try {
        await probe.insertOne({ ...row });
      } catch (error) {
        await probe.deleteMany({ offer_id: 987_654_321 });
        return error as Error;
      }
      throw new Error('the unique index did not refuse a second row');
    }

    /** True for the filter of the import's single upsert for `offerId`. */
    const upsertFor =
      (offerId: number) =>
      ([filter]: unknown[]) =>
        (filter as Row)?.offer_id === offerId;

    // ---- seeds ------------------------------------------------------------

    const put = (collection: string, rows: Row[]) =>
      db().collection(collection).insertMany(rows);

    const seedMember = () =>
      put('users', [
        {
          _id: MEMBER,
          email: 'member@example.test',
          createdAt: SEEDED_AT,
          updatedAt: SEEDED_AT,
        },
      ]);
    const seedFee = (over: Row = {}) =>
      put('feerates', [
        {
          _id: FEE_ID,
          system: 30,
          max_cap: 1000,
          createdAt: SEEDED_AT,
          updatedAt: SEEDED_AT,
          ...over,
        },
      ]);
    const seedBaseline = (lastGood: number) =>
      put('partner_feed_baselines', [
        { _id: 'involve', last_good_count: lastGood, last_good_at: SYNCED_AT },
      ]);
    const latch = (status = 'ready') =>
      put('policy_integrity_states', [
        {
          _id: LATCH_ID,
          key: 'category-integrity',
          migration_version: 2,
          status,
          write_epoch: 0,
          applied_at: SEEDED_AT,
          createdAt: SEEDED_AT,
          updatedAt: SEEDED_AT,
        },
      ]);

    /** A stored programme the default feed lists, and a legacy one with no source. */
    const seedListedProgrammes = () =>
      put('offers', [
        storedOffer(oid('b1', 1), 5116),
        storedOffer(oid('b1', 2), 5120, { source: undefined }),
        // Another network's row under a feed id: it is never the Involve row.
        storedOffer(oid('b1', 3), 5200, {
          source: 'accesstrade',
          offer_name_display: 'Other network 5200',
        }),
      ]);
    const listedFeed = (): Row[] => [
      feedRow(5116),
      feedRow(5120),
      feedRow(5200),
    ];

    /**
     * The programmes a missing-from-feed sweep is shown on (the feed lists only
     * 5116). B and C are live and get hidden, C through the no-source branch;
     * D is switched off and gets the second write; E is already hidden; F is
     * another network; G is held by the live-link switch (`skip_auto_hide`).
     */
    const seedSweepProgrammes = () =>
      put('offers', [
        storedOffer(oid('b1', 1), 5116),
        storedOffer(oid('b1', 21), 6001),
        storedOffer(oid('b1', 22), 6002, { source: undefined }),
        storedOffer(oid('b1', 23), 6003, { disabled: true }),
        storedOffer(oid('b1', 24), 6004, {
          partner_availability: 'unavailable',
        }),
        storedOffer(oid('b1', 25), 6005, { source: 'accesstrade' }),
        storedOffer(oid('b1', 26), 6007, {
          tracking_liveness_skip_auto_hide: true,
        }),
      ]);

    /** Three new programmes, one per intake answer, and a stored one. */
    const intakeFeed = (): Row[] => [
      feedRow(5116),
      feedRow(5401, {
        description: 'Allowed Promotion Methods: Cashback, Social Media',
      }),
      feedRow(5402, { description: 'Prohibited Promotion Methods: Cashback' }),
      feedRow(5403, { description: 'Earn on every order.' }),
    ];

    /** A capped programme and an uncapped one, each switched to USD by the feed. */
    const capCurrencySeed = () =>
      put('offers', [
        storedOffer(oid('b1', 31), 5116, { max_cap: 500 }),
        storedOffer(oid('b1', 32), 5120),
      ]);
    const capCurrencyFeed = (): Row[] => [
      feedRow(5116, { currency: 'USD' }),
      feedRow(5120, { currency: 'USD' }),
    ];

    /** A Manual program the partner's new, lower rate puts the member rate above. */
    const manualFeeSeed = async () => {
      await seedFee();
      await put('offers', [
        storedOffer(oid('b1', 41), 5116, {
          fee_mode: 'manual',
          commissions: [{ commission: '10%' }],
          commission_store: 6,
        }),
      ]);
    };

    /**
     * Involve re-created a programme under a new id: the stored one (4000) is
     * not in the feed, and the feed's 5300 has its name and its preview host.
     */
    const seedRecreatedProgramme = () => {
      const recreated = {
        offer_name: 'Recreated Shop',
        preview_url: 'https://recreated.example.test/old',
        tracking_link: 'https://shop.example.test/track/4000',
        tracking_liveness_skip_auto_hide: true,
      };
      return put('offers', [
        storedOffer(oid('b1', 10), 4000, {
          ...recreated,
          offer_name_display: 'Recreated 4000',
        }),
        // Rows the relink never reads: switched off, still a draft, rejected,
        // and another network. Each would be a match if it were read.
        storedOffer(oid('b1', 11), 4001, { ...recreated, disabled: true }),
        storedOffer(oid('b1', 12), 4002, {
          ...recreated,
          status: 'pending_review',
        }),
        storedOffer(oid('b1', 13), 4003, { ...recreated, status: 'rejected' }),
        storedOffer(oid('b1', 14), 4004, {
          ...recreated,
          source: 'accesstrade',
        }),
      ]);
    };
    const recreatedFeed = (): Row[] => [
      feedRow(5300, {
        offer_name: 'Recreated Shop',
        preview_url: 'https://recreated.example.test/new',
      }),
    ];

    const HOP_LINK = 'https://invol.co/aff_m?offer_id=5116';
    const seedProbedProgramme = () =>
      put('offers', [
        storedOffer(oid('b1', 51), 5116, { tracking_link: HOP_LINK }),
      ]);

    /** The orders `conversion-all` answers from, one per rule the pipeline reads. */
    const seedOrders = async () => {
      await seedMember();
      await seedFee();
      await put('offers', [
        storedOffer(oid('b1', 61), 7001),
        // The same offer id on another network: the join keeps the order's own.
        storedOffer(oid('b1', 62), 7001, {
          source: 'optimise',
          offer_name_display: 'Optimise 7001',
        }),
      ]);
      await put('conversions', [
        // Approved before the paid-only cut-over, over the member cap (1000).
        storedConversion(oid('c1', 1), 101, MEMBER, {
          conversion_status: 'approved',
          payout: 5000,
          datetime_conversion: new Date('2026-11-12T05:00:00.000Z'),
          partner_approved_at: new Date('2026-10-20T05:00:00.000Z'),
        }),
        storedConversion(oid('c1', 2), 102, MEMBER, {
          conversion_status: 'pending',
          currency: 'THB',
          payout: 200,
          datetime_conversion: new Date('2026-11-11T05:00:00.000Z'),
        }),
        storedConversion(oid('c1', 3), 103, MEMBER, {
          conversion_status: 'rejected',
          payout: 50,
          datetime_conversion: new Date('2026-11-09T05:00:00.000Z'),
          rejection_reason_type: 'cancelled_or_returned',
          affiliate_remarks: 'Partner note must not be shown',
        }),
        // A legacy row: no source, a padded upper-case paid word, found by its tag only.
        storedConversion(oid('c1', 4), 104, MEMBER, {
          source: undefined,
          user_id: undefined,
          conversion_status: ' PAID ',
          payout: 40,
          datetime_conversion: new Date('2026-11-08T05:00:00.000Z'),
        }),
        // Another network's order for the same offer id: joins the Optimise offer.
        storedConversion(oid('c1', 5), 105, MEMBER, {
          source: 'optimise',
          conversion_status: 'approved',
          currency: 'THB',
          payout: 60,
          datetime_conversion: new Date('2026-11-07T05:00:00.000Z'),
        }),
        // Approved after the cut-over and unpaid by the partner.
        storedConversion(oid('c1', 6), 106, MEMBER, {
          conversion_status: 'approved',
          payout: 80,
          datetime_conversion: new Date('2026-11-13T05:00:00.000Z'),
          partner_approved_at: new Date('2026-11-13T06:00:00.000Z'),
        }),
        // Approved after the cut-over and paid by the partner.
        storedConversion(oid('c1', 7), 107, MEMBER, {
          conversion_status: 'approved',
          payout: 30,
          datetime_conversion: new Date('2026-11-14T05:00:00.000Z'),
          partner_approved_at: new Date('2026-11-14T06:00:00.000Z'),
          partner_paid_at: new Date('2026-11-14T07:00:00.000Z'),
        }),
        // No status, an offer nobody stores, found by the user id only.
        storedConversion(oid('c1', 8), 108, MEMBER, {
          conversion_status: undefined,
          aff_sub1: 'unrelated-tag',
          offer_id: 7999,
          payout: 10,
          datetime_conversion: new Date('2026-11-06T05:00:00.000Z'),
        }),
        // Bought before the Max cap cut-over: no cap on it.
        storedConversion(oid('c1', 9), 109, MEMBER, {
          conversion_status: 'approved',
          payout: 4000,
          datetime_conversion: new Date('2025-12-20T05:00:00.000Z'),
        }),
        // Another member's order is never listed.
        storedConversion(oid('c1', 10), 110, OTHER, {
          conversion_status: 'approved',
          payout: 999,
          datetime_conversion: new Date('2026-11-12T05:00:00.000Z'),
        }),
      ]);
    };

    beforeAll(async () => {
      process.env.INVOLVE_SECRET = 'synthetic';
      await Promise.all(
        Object.values(connection().models).map((entry) =>
          entry.createIndexes(),
        ),
      );
      second = await mongoose
        .createConnection(
          localMongoDatabaseUri(baseMongoUri!, connection().db!.databaseName),
        )
        .asPromise();
      // Every other collection starts empty. If the app ever seeds another one
      // at boot, this fails, and the clearing below needs a rule for it.
      const seeded: string[] = [];
      for (const entry of await second.db!.listCollections().toArray()) {
        if ((await second.collection(entry.name).countDocuments()) > 0) {
          seeded.push(entry.name);
        }
      }
      expect(seeded.sort()).toEqual(REFERENCE_COLLECTIONS);
    });

    beforeEach(async () => {
      resetScript();
      tokenCache.clear();
      caller.sub = hex(MEMBER);
      for (const entry of await db().db!.listCollections().toArray()) {
        if (
          entry.name.startsWith('system.') ||
          REFERENCE_COLLECTIONS.includes(entry.name)
        ) {
          continue;
        }
        await db().collection(entry.name).deleteMany({});
      }
    });

    afterAll(async () => {
      await second?.close();
      const orphans = (
        existsSync(CREATED_RECORDINGS) ? readdirSync(CREATED_RECORDINGS) : []
      ).filter((file) => file.endsWith('.json') && !created.has(file));
      if (orphans.length > 0) {
        throw new Error(
          `No step replayed ${orphans.join(', ')} in ${CREATED_RECORDINGS}. A step was dropped or renamed: restore it, or delete the file in the same change.`,
        );
      }
    });

    // ---- GET /involve/checkOfferDuplicate -----------------------------------

    it('01-duplicates-found', async () => {
      await put('offers', [
        storedOffer(oid('b1', 1), 5116),
        storedOffer(oid('b1', 2), 5116, { source: 'accesstrade' }),
        storedOffer(oid('b1', 3), 5116, { source: undefined }),
        storedOffer(oid('b1', 4), 6000),
        storedOffer(oid('b1', 5), 6000, { source: 'optimise' }),
        storedOffer(oid('b1', 6), 7000),
      ]);
      await step(
        '01-duplicates-found',
        get('/involve/checkOfferDuplicate'),
        200,
      );
    });

    it('02-duplicates-none', async () => {
      await put('offers', [storedOffer(oid('b1', 6), 7000)]);
      await step(
        '02-duplicates-none',
        get('/involve/checkOfferDuplicate'),
        200,
      );
    });

    it('03-duplicates-store-down', async () => {
      await put('offers', [
        storedOffer(oid('b1', 1), 5116),
        storedOffer(oid('b1', 2), 5116, { source: 'accesstrade' }),
      ]);
      await failOnce('Offer', 'aggregate', () =>
        step(
          '03-duplicates-store-down',
          get('/involve/checkOfferDuplicate'),
          500,
        ),
      );
    });

    // ---- PATCH and DELETE /involve/:id --------------------------------------

    it('04-patch', () =>
      step('04-patch', patch('/involve/7', { offer_name: 'Renamed' }), 200));

    it('05-patch-invalid-body', () =>
      step(
        '05-patch-invalid-body',
        patch('/involve/7', { offer_id: 'nope' }),
        400,
      ));

    it('06-delete', () => step('06-delete', del('/involve/7'), 200));

    it('07-delete-not-a-number', () =>
      step('07-delete-not-a-number', del('/involve/nope'), 200));

    // ---- POST /involve/import-offer -----------------------------------------

    it('10-import-invalid-id', () =>
      step(
        '10-import-invalid-id',
        post('/involve/import-offer', { offer_id: 0 }),
        400,
      ));

    it('11-import-missing-id', () =>
      step('11-import-missing-id', post('/involve/import-offer', {}), 400));

    it('12-import-already-in-admin', async () => {
      await put('offers', [
        storedOffer(oid('b1', 1), 5116),
        storedOffer(oid('b1', 2), 5116, {
          source: 'accesstrade',
          offer_name_display: 'Other network 5116',
        }),
      ]);
      await step(
        '12-import-already-in-admin',
        post('/involve/import-offer', { offer_id: 5116 }),
        201,
      );
    });

    it('13-import-already-in-admin-legacy-row', async () => {
      await put('offers', [
        storedOffer(oid('b1', 3), 5120, { source: undefined }),
        storedOffer(oid('b1', 4), 5120, {
          source: 'accesstrade',
          offer_name_display: 'Other network 5120',
        }),
      ]);
      await step(
        '13-import-already-in-admin-legacy-row',
        post('/involve/import-offer', { offer_id: 5120 }),
        201,
      );
    });

    it('14-import-already-in-admin-relinked-row', async () => {
      await put('offers', [
        storedOffer(oid('b1', 5), 4000, {
          provider_offer_id: 5130,
          provider_merchant_id: 5130,
          offer_name_display: 'Relinked 4000',
        }),
        storedOffer(oid('b1', 6), 4001, {
          source: 'accesstrade',
          provider_offer_id: 5130,
          offer_name_display: 'Other network 4001',
        }),
      ]);
      await step(
        '14-import-already-in-admin-relinked-row',
        post('/involve/import-offer', { offer_id: 5130 }),
        201,
      );
    });

    it('15-import-lookup-store-down', () =>
      failOnce('Offer', 'findOne', () =>
        step(
          '15-import-lookup-store-down',
          post('/involve/import-offer', { offer_id: 5200 }),
          500,
        ),
      ));

    it('16-import-not-in-catalogue', () =>
      step(
        '16-import-not-in-catalogue',
        post('/involve/import-offer', { offer_id: 5300 }),
        404,
      ));

    it('17-import-bad-merchant', async () => {
      script.pages = [
        [...defaultCatalogue(), feedRow(5400, { merchant_id: -1 })],
      ];
      await step(
        '17-import-bad-merchant',
        post('/involve/import-offer', { offer_id: 5400 }),
        422,
      );
    });

    it('18-import-upstream-down', async () => {
      script.persistent.push({
        suffix: '/offers/all',
        error: httpError(503, 'catalogue down'),
      });
      await step(
        '18-import-upstream-down',
        post('/involve/import-offer', { offer_id: 5200 }),
        503,
      );
    });

    it('19-import-sign-in-rejected', async () => {
      script.persistent.push({
        suffix: '/authenticate',
        error: httpError(401, 'rejected credential'),
      });
      await step(
        '19-import-sign-in-rejected',
        post('/involve/import-offer', { offer_id: 5200 }),
        503,
      );
    });

    const importSeed = () =>
      put('offers', [
        storedOffer(oid('b1', 1), 5116),
        // Another network's row under the imported id is not the Involve row.
        storedOffer(oid('b1', 2), 5200, {
          source: 'accesstrade',
          offer_name_display: 'Other network 5200',
        }),
      ]);

    it('20-import-created', async () => {
      await importSeed();
      await stepCreated(
        '20-import-created',
        post('/involve/import-offer', { offer_id: 5200 }),
        201,
      );
    });

    it('21-import-created-enforced', async () => {
      await importSeed();
      await latch();
      await stepCreated(
        '21-import-created-enforced',
        post('/involve/import-offer', { offer_id: 5200 }),
        201,
      );
    });

    const winner = () =>
      put('offers', [
        storedOffer(oid('b1', 9), 5200, { offer_name_display: 'Winner 5200' }),
      ]);

    it('22-import-row-appears-before-the-write', async () => {
      await importSeed();
      await aroundCall(
        'Offer',
        'updateOne',
        { match: upsertFor(5200), before: async () => void (await winner()) },
        () =>
          step(
            '22-import-row-appears-before-the-write',
            post('/involve/import-offer', { offer_id: 5200 }),
            201,
          ),
      );
    });

    it('23-import-lost-race', async () => {
      await importSeed();
      await aroundCall(
        'Offer',
        'updateOne',
        {
          match: upsertFor(5200),
          before: async () => void (await winner()),
          fail: await duplicateKeyError(),
        },
        () =>
          step(
            '23-import-lost-race',
            post('/involve/import-offer', { offer_id: 5200 }),
            201,
          ),
      );
    });

    it('24-import-lost-race-no-winner', async () => {
      await importSeed();
      await aroundCall(
        'Offer',
        'updateOne',
        { match: upsertFor(5200), fail: await duplicateKeyError() },
        () =>
          step(
            '24-import-lost-race-no-winner',
            post('/involve/import-offer', { offer_id: 5200 }),
            500,
          ),
      );
    });

    it('25-import-lost-race-enforced', async () => {
      await importSeed();
      await latch();
      await aroundCall(
        'Offer',
        'updateOne',
        {
          match: upsertFor(5200),
          before: async () => void (await winner()),
          fail: await duplicateKeyError(),
        },
        () =>
          step(
            '25-import-lost-race-enforced',
            post('/involve/import-offer', { offer_id: 5200 }),
            201,
          ),
      );
    });

    it('26-import-write-store-down', async () => {
      await importSeed();
      await failOnce(
        'Offer',
        'updateOne',
        () =>
          step(
            '26-import-write-store-down',
            post('/involve/import-offer', { offer_id: 5200 }),
            500,
          ),
        upsertFor(5200),
      );
    });

    it('27-import-write-store-down-enforced', async () => {
      await importSeed();
      await latch();
      await failOnce(
        'Offer',
        'updateOne',
        () =>
          step(
            '27-import-write-store-down-enforced',
            post('/involve/import-offer', { offer_id: 5200 }),
            500,
          ),
        upsertFor(5200),
      );
    });

    it('28-import-row-vanishes-before-read-back', async () => {
      await importSeed();
      await aroundCall(
        'Offer',
        'updateOne',
        {
          match: upsertFor(5200),
          after: async () => {
            await db()
              .collection('offers')
              .deleteMany({ source: 'involve', offer_id: 5200 });
          },
        },
        () =>
          step(
            '28-import-row-vanishes-before-read-back',
            post('/involve/import-offer', { offer_id: 5200 }),
            503,
          ),
      );
    });

    it('29-import-latch-not-ready', async () => {
      await importSeed();
      await latch('building');
      await step(
        '29-import-latch-not-ready',
        post('/involve/import-offer', { offer_id: 5200 }),
        503,
      );
    });

    // ---- GET /involve: the feed read ----------------------------------------

    it('30-catalogue-first-run', async () => {
      await seedListedProgrammes();
      script.pages = [listedFeed()];
      await step('30-catalogue-first-run', get('/involve'), 200);
    });

    it('31-catalogue-changed-rate-is-audited', async () => {
      await put('offers', [
        storedOffer(oid('b1', 1), 5116, {
          commissions: [{ commission: '4%' }],
          validation_terms: 45,
        }),
      ]);
      script.pages = [[feedRow(5116)]];
      await step('31-catalogue-changed-rate-is-audited', get('/involve'), 200);
    });

    it('32-catalogue-warm-token', async () => {
      await seedListedProgrammes();
      script.pages = [listedFeed()];
      tokenCache.set('access_token_involve', 'recorded-token');
      await step('32-catalogue-warm-token', get('/involve'), 200);
    });

    it('33-catalogue-two-pages', async () => {
      await put('offers', [storedOffer(oid('b1', 1), 5116)]);
      script.pages = [[feedRow(5116)], [feedRow(5200)]];
      await step('33-catalogue-two-pages', get('/involve'), 200);
    });

    it('34-catalogue-token-expired', async () => {
      await put('offers', [storedOffer(oid('b1', 1), 5116)]);
      script.pages = [[feedRow(5116)]];
      script.failures.push({
        suffix: '/offers/all',
        page: 1,
        error: httpError(401, 'Token expired'),
      });
      await step('34-catalogue-token-expired', get('/involve'), 200);
    });

    it('35-catalogue-token-expires-on-page-2', async () => {
      await put('offers', [storedOffer(oid('b1', 1), 5116)]);
      script.pages = [[feedRow(5116)], [feedRow(5200)]];
      script.failures.push({
        suffix: '/offers/all',
        page: 2,
        error: httpError(401, 'Token expired'),
      });
      await step('35-catalogue-token-expires-on-page-2', get('/involve'), 200);
    });

    it('36-catalogue-validation-401', async () => {
      await put('offers', [storedOffer(oid('b1', 1), 5116)]);
      script.persistent.push({
        suffix: '/offers/all',
        error: httpError(401, 'Incorrect arguments: filters'),
      });
      await step('36-catalogue-validation-401', get('/involve'), 500);
    });

    it('37-catalogue-sign-in-rejected', async () => {
      await put('offers', [storedOffer(oid('b1', 1), 5116)]);
      script.persistent.push({
        suffix: '/authenticate',
        error: httpError(401, 'rejected credential'),
      });
      await step('37-catalogue-sign-in-rejected', get('/involve'), 500);
    });

    it('38-catalogue-upstream-down', async () => {
      await put('offers', [storedOffer(oid('b1', 1), 5116)]);
      script.persistent.push({
        suffix: '/offers/all',
        error: httpError(503, 'catalogue down'),
      });
      await step('38-catalogue-upstream-down', get('/involve'), 500);
    });

    it('39-catalogue-paging-cap', async () => {
      await put('offers', [storedOffer(oid('b1', 1), 5116)]);
      script.pages = 'cap';
      await step('39-catalogue-paging-cap', get('/involve'), 200);
    });

    it('40-catalogue-empty-feed', async () => {
      await seedListedProgrammes();
      script.pages = [[]];
      await step('40-catalogue-empty-feed', get('/involve'), 200);
    });

    // ---- GET /involve: what the sync does to stored programmes --------------

    it('41-catalogue-sweep-hides-missing-emails-on', async () => {
      await seedSweepProgrammes();
      script.pages = [[feedRow(5116)]];
      await withEnv({ CATALOGUE_VISIBILITY_EMAILS_ENABLED: '1' }, () =>
        step(
          '41-catalogue-sweep-hides-missing-emails-on',
          get('/involve'),
          200,
        ),
      );
    });

    it('42-catalogue-sweep-hides-missing', async () => {
      await seedSweepProgrammes();
      script.pages = [[feedRow(5116)]];
      await step('42-catalogue-sweep-hides-missing', get('/involve'), 200);
    });

    it('43-catalogue-short-list-refused', async () => {
      await seedBaseline(100);
      await put('offers', [
        storedOffer(oid('b1', 1), 5116),
        storedOffer(oid('b1', 21), 6001),
      ]);
      script.pages = [[feedRow(5116), feedRow(5200)]];
      await step('43-catalogue-short-list-refused', get('/involve'), 200);
    });

    it('44-catalogue-baseline-unreadable', async () => {
      await put('offers', [
        storedOffer(oid('b1', 1), 5116),
        storedOffer(oid('b1', 21), 6001),
      ]);
      script.pages = [[feedRow(5116), feedRow(5200)]];
      await failOnce('PartnerFeedBaseline', 'findOne', () =>
        step('44-catalogue-baseline-unreadable', get('/involve'), 200),
      );
    });

    it('45-catalogue-relinks-recreated-programme', async () => {
      await seedRecreatedProgramme();
      script.pages = [recreatedFeed()];
      await step(
        '45-catalogue-relinks-recreated-programme',
        get('/involve'),
        200,
      );
    });

    it('46-catalogue-bound-programme-claimed', async () => {
      await put('offers', [
        storedOffer(oid('b1', 15), 4100, {
          provider_offer_id: 5116,
          provider_merchant_id: 5116,
          offer_name_display: 'Bound 4100',
        }),
        storedOffer(oid('b1', 16), 5116, {
          source: 'accesstrade',
          offer_name_display: 'Other network 5116',
        }),
      ]);
      script.pages = [[feedRow(5116)]];
      await step('46-catalogue-bound-programme-claimed', get('/involve'), 200);
    });

    it('47-catalogue-catalog-read-store-down', async () => {
      await seedListedProgrammes();
      script.pages = [listedFeed()];
      await failOnce('Offer', 'find', () =>
        step('47-catalogue-catalog-read-store-down', get('/involve'), 500),
      );
    });

    it('48-catalogue-store-down-after-first-write', async () => {
      await put('offers', [
        storedOffer(oid('b1', 1), 5116, {
          commissions: [{ commission: '4%' }],
        }),
      ]);
      script.pages = [[feedRow(5116), feedRow(5200)]];
      await failOnce(
        'Offer',
        'updateOne',
        () =>
          step(
            '48-catalogue-store-down-after-first-write',
            get('/involve'),
            500,
          ),
        upsertFor(5200),
      );
    });

    // ---- GET /involve: the settings -----------------------------------------

    it('49-catalogue-intake-rules-on', async () => {
      await put('offers', [storedOffer(oid('b1', 1), 5116)]);
      script.pages = [intakeFeed()];
      await withEnv({ PROGRAMME_INTAKE_RULES_ENABLED: '1' }, () =>
        step('49-catalogue-intake-rules-on', get('/involve'), 200),
      );
    });

    it('50-catalogue-cap-currency-guard-on', async () => {
      await capCurrencySeed();
      script.pages = [capCurrencyFeed()];
      await withEnv({ PROGRAM_CAP_CURRENCY_GUARD_ENABLED: '1' }, () =>
        step('50-catalogue-cap-currency-guard-on', get('/involve'), 200),
      );
    });

    it('51-catalogue-cap-currency-guard-dry-run', async () => {
      await capCurrencySeed();
      script.pages = [capCurrencyFeed()];
      await withEnv({ PROGRAM_CAP_CURRENCY_GUARD_ENABLED: 'dry-run' }, () =>
        step('51-catalogue-cap-currency-guard-dry-run', get('/involve'), 200),
      );
    });

    it('52-catalogue-manual-fee-flag-on', async () => {
      await manualFeeSeed();
      script.pages = [[feedRow(5116, { commissions: [{ commission: '5%' }] })]];
      await withEnv({ PROGRAM_MANUAL_FEE_ENABLED: '1' }, () =>
        step('52-catalogue-manual-fee-flag-on', get('/involve'), 200),
      );
    });

    it('53-catalogue-probes-switched-off', async () => {
      await seedListedProgrammes();
      script.pages = [listedFeed()];
      await withEnv({ TRACKING_LIVENESS_PROBES_ENABLED: 'false' }, () =>
        step('53-catalogue-probes-switched-off', get('/involve'), 200),
      );
    });

    // ---- GET /involve: the hop probe, which runs after the write ------------

    it('54-catalogue-probe-reaches-merchant', async () => {
      await seedProbedProgramme();
      script.pages = [[feedRow(5116)]];
      script.hop = 'merchant';
      await step('54-catalogue-probe-reaches-merchant', get('/involve'), 200);
    });

    it('55-catalogue-probe-paused-hides-and-alerts', async () => {
      await seedProbedProgramme();
      script.pages = [[feedRow(5116)]];
      script.hop = 'paused';
      await step(
        '55-catalogue-probe-paused-hides-and-alerts',
        get('/involve'),
        200,
      );
    });

    it('56-catalogue-probe-network-error', async () => {
      await seedProbedProgramme();
      script.pages = [[feedRow(5116)]];
      script.hop = 'network';
      await step('56-catalogue-probe-network-error', get('/involve'), 200);
    });

    // ---- GET /involve: the transactional path -------------------------------

    it('57-catalogue-enforced', async () => {
      await seedListedProgrammes();
      await latch();
      script.pages = [listedFeed()];
      await step('57-catalogue-enforced', get('/involve'), 200);
    });

    it('58-catalogue-enforced-sweep-hides-missing', async () => {
      await seedSweepProgrammes();
      await latch();
      script.pages = [[feedRow(5116)]];
      await step(
        '58-catalogue-enforced-sweep-hides-missing',
        get('/involve'),
        200,
      );
    });

    it('59-catalogue-enforced-intake-rules-on', async () => {
      await put('offers', [storedOffer(oid('b1', 1), 5116)]);
      await latch();
      script.pages = [intakeFeed()];
      await withEnv({ PROGRAMME_INTAKE_RULES_ENABLED: '1' }, () =>
        step('59-catalogue-enforced-intake-rules-on', get('/involve'), 200),
      );
    });

    it('60-catalogue-enforced-manual-fee-flag-on', async () => {
      await manualFeeSeed();
      await latch();
      script.pages = [[feedRow(5116, { commissions: [{ commission: '5%' }] })]];
      await withEnv({ PROGRAM_MANUAL_FEE_ENABLED: '1' }, () =>
        step('60-catalogue-enforced-manual-fee-flag-on', get('/involve'), 200),
      );
    });

    it('61-catalogue-enforced-store-down-aborts', async () => {
      await put('offers', [
        storedOffer(oid('b1', 1), 5116, {
          commissions: [{ commission: '4%' }],
        }),
      ]);
      await latch();
      script.pages = [[feedRow(5116), feedRow(5200)]];
      await failOnce(
        'Offer',
        'updateOne',
        () =>
          step('61-catalogue-enforced-store-down-aborts', get('/involve'), 500),
        upsertFor(5200),
      );
    });

    it('62-catalogue-latch-not-ready', async () => {
      await seedListedProgrammes();
      await latch('building');
      script.pages = [listedFeed()];
      await step('62-catalogue-latch-not-ready', get('/involve'), 503);
    });

    it('63-catalogue-enforced-relinks-recreated-programme', async () => {
      await seedRecreatedProgramme();
      await latch();
      script.pages = [recreatedFeed()];
      await step(
        '63-catalogue-enforced-relinks-recreated-programme',
        get('/involve'),
        200,
      );
    });

    it('64-catalogue-enforced-cap-currency-guard-on', async () => {
      await capCurrencySeed();
      await latch();
      script.pages = [capCurrencyFeed()];
      await withEnv({ PROGRAM_CAP_CURRENCY_GUARD_ENABLED: '1' }, () =>
        step(
          '64-catalogue-enforced-cap-currency-guard-on',
          get('/involve'),
          200,
        ),
      );
    });

    it('65-catalogue-skips-unusable-feed-rows', async () => {
      // A feed row with no usable id, or with no usable merchant id, writes
      // nothing and does not keep its stored programme listed: 5500 is hidden.
      await put('offers', [
        storedOffer(oid('b1', 1), 5116),
        storedOffer(oid('b1', 71), 5500),
      ]);
      script.pages = [
        [
          feedRow(5116),
          feedRow(0),
          feedRow(5116, { offer_id: 'abc' }),
          feedRow(5500, { merchant_id: -1 }),
        ],
      ];
      await step('65-catalogue-skips-unusable-feed-rows', get('/involve'), 200);
    });

    it('66-catalogue-listed-programme-is-not-relinked', async () => {
      // 5116 is in the feed, and 5200 is the one other feed row on its preview
      // host. A programme the feed lists is refreshed, never moved onto 5200.
      await put('offers', [
        storedOffer(oid('b1', 1), 5116, {
          preview_url: 'https://shop.example.test/preview/5116',
          tracking_link: 'https://shop.example.test/track/5116',
        }),
      ]);
      script.pages = [[feedRow(5116), feedRow(5200)]];
      await step(
        '66-catalogue-listed-programme-is-not-relinked',
        get('/involve'),
        200,
      );
    });

    // ---- POST /involve/conversion/:offer_id ---------------------------------

    const conversionBody = { page: 1, limit: 10 };

    it('70-conversion-invalid-body', async () => {
      await seedMember();
      await step(
        '70-conversion-invalid-body',
        post('/involve/conversion/7001', { page: 'nope', limit: 10 }),
        400,
      );
    });

    it('71-conversion-bad-subject', async () => {
      caller.sub = 'not-an-object-id';
      await step(
        '71-conversion-bad-subject',
        post('/involve/conversion/7001', conversionBody),
        404,
      );
    });

    it('72-conversion-missing-user', async () => {
      caller.sub = hex(MISSING);
      await seedMember();
      await step(
        '72-conversion-missing-user',
        post('/involve/conversion/7001', conversionBody),
        404,
      );
    });

    it('73-conversion-found', async () => {
      await seedMember();
      await step(
        '73-conversion-found',
        post('/involve/conversion/7001', conversionBody),
        201,
      );
    });

    it('74-conversion-warm-token', async () => {
      await seedMember();
      tokenCache.set('access_token_involve', 'recorded-token');
      await step(
        '74-conversion-warm-token',
        post('/involve/conversion/7001', conversionBody),
        201,
      );
    });

    it('75-conversion-defaults', async () => {
      await seedMember();
      await step(
        '75-conversion-defaults',
        post('/involve/conversion/abc', { page: 0, limit: 0 }),
        201,
      );
    });

    it('76-conversion-token-expired', async () => {
      await seedMember();
      script.failures.push({
        suffix: '/conversions/all',
        error: httpError(401, 'Token expired'),
      });
      await step(
        '76-conversion-token-expired',
        post('/involve/conversion/7001', conversionBody),
        201,
      );
    });

    it('77-conversion-token-rejected-twice', async () => {
      await seedMember();
      script.persistent.push({
        suffix: '/conversions/all',
        error: httpError(401, 'Token expired'),
      });
      await step(
        '77-conversion-token-rejected-twice',
        post('/involve/conversion/7001', conversionBody),
        500,
      );
    });

    it('78-conversion-upstream-down', async () => {
      await seedMember();
      script.persistent.push({
        suffix: '/conversions/all',
        error: httpError(500, 'conversions down'),
      });
      await step(
        '78-conversion-upstream-down',
        post('/involve/conversion/7001', conversionBody),
        500,
      );
    });

    it('79-conversion-sign-in-rejected', async () => {
      await seedMember();
      script.persistent.push({
        suffix: '/authenticate',
        error: httpError(401, 'rejected credential'),
      });
      await step(
        '79-conversion-sign-in-rejected',
        post('/involve/conversion/7001', conversionBody),
        502,
      );
    });

    it('80-conversion-sign-in-no-token', async () => {
      await seedMember();
      script.authenticate = 'no-token';
      await step(
        '80-conversion-sign-in-no-token',
        post('/involve/conversion/7001', conversionBody),
        502,
      );
    });

    it('81-conversion-user-store-down', async () => {
      await seedMember();
      await failOnce('User', 'exists', () =>
        step(
          '81-conversion-user-store-down',
          post('/involve/conversion/7001', conversionBody),
          500,
        ),
      );
    });

    // ---- POST /involve/conversion-all ---------------------------------------

    it('90-conversion-all-invalid-body', async () => {
      await seedMember();
      await seedFee();
      await step(
        '90-conversion-all-invalid-body',
        post('/involve/conversion-all', { page: 'nope', limit: 10 }),
        400,
      );
    });

    it('91-conversion-all-bad-subject', async () => {
      caller.sub = 'not-an-object-id';
      await seedFee();
      await step(
        '91-conversion-all-bad-subject',
        post('/involve/conversion-all', conversionBody),
        404,
      );
    });

    it('92-conversion-all-missing-user', async () => {
      caller.sub = hex(MISSING);
      await seedFee();
      await step(
        '92-conversion-all-missing-user',
        post('/involve/conversion-all', conversionBody),
        404,
      );
    });

    it('93-conversion-all-no-fee-rate', async () => {
      await seedMember();
      await step(
        '93-conversion-all-no-fee-rate',
        post('/involve/conversion-all', conversionBody),
        400,
      );
    });

    it('94-conversion-all-empty', async () => {
      await seedMember();
      await seedFee();
      await step(
        '94-conversion-all-empty',
        post('/involve/conversion-all', conversionBody),
        201,
      );
    });

    it('95-conversion-all-found', async () => {
      await seedOrders();
      await step(
        '95-conversion-all-found',
        post('/involve/conversion-all', conversionBody),
        201,
      );
    });

    it('96-conversion-all-paid-only-on', async () => {
      await seedOrders();
      await withEnv(
        { PAID_ONLY_WITHDRAW_FROM: '2026-11-01T00:00:00.000Z' },
        () =>
          step(
            '96-conversion-all-paid-only-on',
            post('/involve/conversion-all', conversionBody),
            201,
          ),
      );
    });

    it('97-conversion-all-user-store-down', async () => {
      await seedOrders();
      await failOnce('User', 'exists', () =>
        step(
          '97-conversion-all-user-store-down',
          post('/involve/conversion-all', conversionBody),
          500,
        ),
      );
    });

    it('98-conversion-all-fee-store-down', async () => {
      await seedOrders();
      await failOnce('FeeRate', 'findOne', () =>
        step(
          '98-conversion-all-fee-store-down',
          post('/involve/conversion-all', conversionBody),
          500,
        ),
      );
    });

    it('99-conversion-all-orders-store-down', async () => {
      await seedOrders();
      await failOnce('Conversion', 'aggregate', () =>
        step(
          '99-conversion-all-orders-store-down',
          post('/involve/conversion-all', conversionBody),
          500,
        ),
      );
    });
  },
);
