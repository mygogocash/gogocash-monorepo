import crypto, { createHash, createHmac } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  writeFileSync,
} from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import path from 'node:path';

import type { DynamicModule, INestApplication, Type } from '@nestjs/common';
import * as jwt from 'jsonwebtoken';
import mongoose, { Types, type Connection } from 'mongoose';
import request from 'supertest';

import { everyLogEffect } from 'src/offer/testing/every-log-effect';
import { localMongoDatabaseUri } from 'src/test-support/local-mongo-uri';
import {
  RECORDED_BOOT_BUDGET_MS,
  RECORDED_BOOT_HOOK_TIMEOUT_MS,
  RECORDED_TEARDOWN_HOOK_TIMEOUT_MS,
  bootProgress,
  tearDownRecordedApp,
  withBootBudget,
} from 'src/test-support/recorded-boot';
import {
  startRecordedApp,
  type BootHandles,
  type EffectSource,
  type RecordedRequest,
} from 'src/test-support/recorded-response';
import { recordedServiceCalls } from 'src/test-support/recorded-service-call';

import {
  commandLog,
  pinObjectIds,
  type Row,
} from '../brand-grouping/testing/recorded-effects';
import {
  asCaller,
  setStepClock,
} from '../brand-grouping/testing/recording-kit';
import {
  commandLog as wireTextLog,
  storeFailures,
} from '../member-activity/testing/recorded-effects';
import { rowChanges } from '../search/testing/search-recording-kit';

/**
 * #6402 Part 13a: the boot, the token marker and the effects the four
 * recorded specs of admin identity and access share (the admin session
 * routes, the rejection-reason routes, the admin auth guard and the sign-in
 * lockout). Test-only: no production file imports this.
 *
 * WHY NOT `useRecordedApp` AS IT IS. The session routes answer signed admin
 * tokens (a body's `token`, a `Set-Cookie` refresh token) and the steps
 * present them (a `Cookie`, an `Authorization` header). A raw token in a
 * recording is a credential to gitleaks' `jwt` rule, which blocks the commit,
 * and the shared harness writes the request and the answer as they are. So
 * the app is booted by the harness's own `startRecordedApp`, with its boot
 * budget and its teardown (`recorded-boot.ts`), and the answers go through
 * `tokenSafeResponses`, which is `recordedResponses` with one change: every
 * signed token in the request, the answer and the effects is written as a
 * marker that holds the token's header and claims as their exact JSON text,
 * and only after its HS256 signature was checked against a known synthetic
 * secret (lesson `2026-11-18-a-recorded-hash-under-a-key-field-trips-gitleaks-
 * so-record-a-verified-marker.md`, applied to tokens). The header, the claims
 * and the secret fix the token byte for byte, so the recording still pins it:
 * a claim in another order, another claim, another expiry or another secret
 * changes the marker, or leaves the raw token in place, and either fails the
 * replay. The status, every header but the transport's own and the body bytes
 * are compared as the harness compares them.
 *
 * KEPT, per step: the request, the status, the headers and the body; the
 * driver commands on the collections the spec names, twice (`commands` in the
 * order sent, each with its transaction, and `wire`, each whole command as
 * one text, sorted, so the key order of every filter and update is pinned:
 * the replay compares parsed JSON with `toStrictEqual`, which cannot see key
 * order); every row change in those collections, read through a second
 * connection that does not monitor commands; every log line at every level;
 * the store failures a step injected; and every outbound network call the
 * code tried, each refused (a loopback call is the test's own).
 *
 * THE CLOCK. A step's clock is 12:00 on 15 Nov 2099 in Bangkok plus its own
 * number in minutes. The refresh chains and the sign-in streaks sit in TTL
 * collections whose expiry the code sets from the clock; at the harness's
 * 2026 clock the server's TTL monitor would delete a row a step had just
 * written or seeded (lesson `2026-11-20-a-recorded-clock-past-the-real-date-
 * keeps-ttl-rows-alive.md`). Nothing compares a date with the real clock.
 *
 * THE IDS. Seeds use fixed ids (`13a`, a group, a counter). Every id the
 * process mints is pinned per step (`pinObjectIds`), and so is every UUID
 * (`crypto.randomUUID`, the session service's token and chain ids).
 */

/** The admin token secret every recorded app signs and checks with. */
const RECORDED_ADMIN_SECRET = 'recorded-secret';

/** A second synthetic secret: the steps' forged tokens are signed with it. */
export const FORGED_TOKEN_SECRET = 'not-the-recorded-secret';

const KNOWN_SECRETS: ReadonlyArray<[string, string]> = [
  ['recorded secret', RECORDED_ADMIN_SECRET],
  ['forged secret', FORGED_TOKEN_SECRET],
];

/** 12:00 on 15 Nov 2099 in Bangkok; a step's clock adds its number in minutes. */
const STEP_BASE = new Date('2099-11-15T05:00:00.000Z');

/** When a seeded row was stored: a fortnight before the recorded day. */
export const SEEDED_AT = new Date('2099-11-01T05:00:00.000Z');

/** The clock of the step named `name` (as `setStepClock` sets it). */
export function stepClock(name: string): Date {
  return new Date(STEP_BASE.getTime() + Number.parseInt(name, 10) * 60_000);
}

/**
 * A fixed, synthetic id: `13a` marks Part 13a, then a group number and a
 * counter. A recording names the same row on every run.
 */
export function fixedId(group: number, n: number): Types.ObjectId {
  return new Types.ObjectId(
    `13a${group.toString(16).padStart(3, '0')}${n.toString(16).padStart(18, '0')}`,
  );
}

/** An id below every fixed id: an unknown-id probe a `$gte` filter would widen to a row. */
export function lowId(n: number): Types.ObjectId {
  return new Types.ObjectId(
    `000000000000000000${n.toString(16).padStart(6, '0')}`,
  );
}

/** What every id the process mints starts from in each step. */
const PROCESS_UNIQUE = [1, 3, 10, 1, 3];

/** The UUID `crypto.randomUUID` answers for the nth call of a step. */
function pinnedUuid(n: number): string {
  return `13a00000-0000-4000-8000-${n.toString(16).padStart(12, '0')}`;
}

/**
 * Pins `crypto.randomUUID` for one step: the nth call answers `pinnedUuid(n)`.
 * The services import it by name, which compiles to a read of the module's
 * property at each call, so the spy on the module object is what they call.
 */
function pinUuids(): () => void {
  let n = 0;
  const spy = jest.spyOn(crypto, 'randomUUID').mockImplementation(() => {
    n += 1;
    return pinnedUuid(n) as ReturnType<typeof crypto.randomUUID>;
  });
  return () => spy.mockRestore();
}

/**
 * A token as an admin client would present it, signed at the step's clock
 * with `secret`, or else with `JWT_ADMIN_SECRET` as the file pinned it
 * (`BASE_ENV`: the recorded secret, the one the app under record checks
 * with). It signs only with a secret the marker recognises (`KNOWN_SECRETS`)
 * and throws otherwise, so a call that relies on the variable before the
 * file pins it, or while it holds any other value, fails here instead of
 * signing with whatever the shell holds. `expiresInSeconds` null signs one
 * with no `exp` claim.
 */
export function signedToken(
  claims: Row,
  options: { secret?: string; expiresInSeconds?: number | null } = {},
): string {
  const expires = options.expiresInSeconds;
  const secret = options.secret ?? process.env.JWT_ADMIN_SECRET;
  if (
    secret === undefined ||
    !KNOWN_SECRETS.some(([, known]) => known === secret)
  ) {
    throw new Error(
      'signedToken signs only with a known synthetic secret: call it inside a step, after the file pins JWT_ADMIN_SECRET',
    );
  }
  return jwt.sign(
    claims,
    secret,
    expires === null ? {} : { expiresIn: expires ?? 15 * 60 },
  );
}

/** A token with no signature at all (`alg` none). */
export function unsignedToken(claims: Row): string {
  const part = (value: unknown) =>
    Buffer.from(JSON.stringify(value), 'utf8').toString('base64url');
  return `${part({ alg: 'none', typ: 'JWT' })}.${part(claims)}.`;
}

/** Three base64url parts, the first two starting with `{"`: a compact token. */
const TOKEN_PATTERN = /eyJ[A-Za-z0-9_-]*\.eyJ[A-Za-z0-9_-]*\.[A-Za-z0-9_-]*/g;

/**
 * The marker a recording keeps for one compact token: its header and claims
 * as their exact JSON text, after its signature was checked. A token whose
 * parts are not in canonical base64url, or whose signature matches no known
 * secret, is kept as it is, so it fails both the secret scan and the replay.
 */
function tokenMarker(token: string): string {
  const [head, body, signature] = token.split('.');
  const headText = Buffer.from(head, 'base64url').toString('utf8');
  const bodyText = Buffer.from(body, 'base64url').toString('utf8');
  const canonical = (text: string, part: string) =>
    Buffer.from(text, 'utf8').toString('base64url') === part;
  if (!canonical(headText, head) || !canonical(bodyText, body)) return token;
  if (signature === '') return `<unsigned token ${headText}.${bodyText}>`;
  for (const [label, secret] of KNOWN_SECRETS) {
    const expected = createHmac('sha256', secret)
      .update(`${head}.${body}`)
      .digest('base64url');
    if (signature === expected) {
      return `<token signed with the ${label} ${headText}.${bodyText}>`;
    }
  }
  return token;
}

function markTokens(text: string): string {
  return text.replace(TOKEN_PATTERN, tokenMarker);
}

/** The same, inside JSON text: the marker is escaped as a JSON string's content. */
function markTokensInJson(text: string): string {
  return text.replace(TOKEN_PATTERN, (token) =>
    JSON.stringify(tokenMarker(token)).slice(1, -1),
  );
}

/** Every string inside `value`, with its tokens marked. */
function markDeep(
  value: unknown,
  redact: (text: string) => string = (text) => text,
): unknown {
  if (typeof value === 'string') return redact(markTokens(value));
  if (Array.isArray(value)) return value.map((item) => markDeep(item, redact));
  if (value && typeof value === 'object') {
    const out: Row = {};
    for (const [key, inner] of Object.entries(value as Row)) {
      out[key] = markDeep(inner, redact);
    }
    return out;
  }
  return value;
}

/**
 * The answer-only audit of the mutant pass: with this variable set, a run
 * reads each spec's recordings from `<root>/<name>/`, a copy with every
 * `commands` and `wire` effect taken out, and keeps neither effect. A mutant
 * such a run kills changed an answer, a row, a log line or a call, not only
 * the text of a command. Unset, the recordings are the committed ones. A run
 * with it set never records.
 */
const ANSWERS_ONLY_ROOT = process.env.RECORDED_ANSWERS_ONLY_ROOT;

/** Set per connection or per second, not by the code under record. */
const TRANSPORT_HEADERS = new Set(['connection', 'date', 'keep-alive']);

type Recording = {
  request: unknown;
  response: { status: number; headers: Record<string, unknown>; body: unknown };
  effects?: Record<string, unknown>;
};

/**
 * `recordedResponses` (`src/test-support/recorded-response.ts`) with every
 * signed token written as its verified marker (see the file comment). A
 * missing file fails unless `RECORD_RESPONSES=1`, which writes it and never
 * overwrites one.
 */
function tokenSafeResponses(
  server: () => Parameters<typeof request>[0],
  dir: string,
  effects: Record<string, EffectSource>,
  redactHttp: (text: string) => string = (text) => text,
) {
  const record = process.env.RECORD_RESPONSES === '1' && !ANSWERS_ONLY_ROOT;
  const sources = Object.entries(effects);
  const replayed = new Set<string>();
  const replay = async (name: string, req: RecordedRequest): Promise<void> => {
    replayed.add(`${name}.json`);
    for (const [, source] of sources) await source.begin();
    const method = req.method.toLowerCase() as
      'get' | 'post' | 'put' | 'patch' | 'delete';
    const call = request(server())[method](req.path);
    for (const [header, value] of Object.entries(req.headers ?? {})) {
      call.set(header, value);
    }
    const res = await (req.body === undefined
      ? call
      : call.send(req.body as object));
    const json = /\bjson\b/.test(String(res.headers['content-type']));
    const text = redactHttp(
      json ? markTokensInJson(res.text) : markTokens(res.text),
    );
    const live: Recording = {
      request: markDeep(req, redactHttp),
      response: {
        status: res.status,
        headers: markDeep(
          Object.fromEntries(
            Object.keys(res.headers)
              .filter((header) => !TRANSPORT_HEADERS.has(header))
              .sort()
              .map((header) => [header, res.headers[header]]),
          ),
          redactHttp,
        ) as Record<string, unknown>,
        body: json ? JSON.parse(text) : text,
      },
    };
    if (sources.length > 0) {
      const seen: Record<string, unknown> = {};
      for (const [key, source] of sources) seen[key] = await source.end();
      live.effects = markDeep(JSON.parse(JSON.stringify(seen))) as Record<
        string,
        unknown
      >;
    }
    const file = path.join(dir, `${name}.json`);
    if (!existsSync(file)) {
      if (!record) {
        throw new Error(
          `No recording at ${file}. Make it on the unchanged code: RECORD_RESPONSES=1 npm run test:mongo -w gogocash-api -- <this spec>`,
        );
      }
      mkdirSync(dir, { recursive: true });
      writeFileSync(file, `${JSON.stringify(live, null, 2)}\n`, { flag: 'wx' });
      return;
    }
    const recorded = JSON.parse(readFileSync(file, 'utf8')) as Recording;
    expect(live).toStrictEqual(recorded);
    const body = recorded.response.body;
    expect(text).toBe(json ? JSON.stringify(body) : body);
  };
  const unreplayed = (): string[] =>
    existsSync(dir)
      ? readdirSync(dir)
          .filter((file) => file.endsWith('.json') && !replayed.has(file))
          .sort()
      : [];
  return Object.assign(replay, { unreplayed });
}

/** Keep non-ASCII recording text visible as `<U+XXXX>`. */
export function asciiRecordingText(text: string): string {
  return text.replace(
    /[^\t\n\r -~]/g,
    (ch) =>
      `<U+${ch.codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0')}>`,
  );
}

/** Keep driver wire text printable without removing any characters. */
function asciiTexts(source: EffectSource): EffectSource {
  return {
    begin: () => source.begin(),
    async end() {
      const texts = (await source.end()) as string[];
      return texts.map(asciiRecordingText);
    },
  };
}

const LOOPBACK_HOSTS = new Set([
  '127.0.0.1',
  'localhost',
  '::1',
  '[::1]',
  '::ffff:127.0.0.1',
]);

/** The host an `http(s).request` or `.get` call names, from its first arguments. */
function hostOf(args: unknown[]): string {
  const first = args[0];
  if (typeof first === 'string' || first instanceof URL) {
    try {
      return new URL(String(first)).hostname;
    } catch {
      return String(first);
    }
  }
  const options = (first ?? {}) as { hostname?: unknown; host?: unknown };
  return String(options.hostname ?? options.host ?? 'localhost');
}

/**
 * Every outbound HTTP call a step's code tried, refused with an error. The
 * Cloudflare Access key fetch (`jwks-rsa`) goes through `https.request`. The
 * test's own calls to the app and the driver's to mongod are loopback and pass.
 */
function outboundLog(): EffectSource {
  const tried: unknown[] = [];
  let spies: jest.SpyInstance[] = [];
  return {
    begin() {
      tried.length = 0;
      for (const spy of spies) spy.mockRestore();
      spies = [];
      for (const [label, lib] of [
        ['http', http],
        ['https', https],
      ] as const) {
        for (const method of ['request', 'get'] as const) {
          const original = lib[method].bind(lib) as (
            ...args: unknown[]
          ) => unknown;
          spies.push(
            jest.spyOn(lib, method).mockImplementation(((
              ...args: unknown[]
            ) => {
              const host = hostOf(args);
              if (LOOPBACK_HOSTS.has(host)) return original(...args);
              tried.push({ via: `${label}.${method}`, host });
              throw new Error(`outbound call to ${host} refused`);
            }) as never),
          );
        }
      }
    },
    end() {
      for (const spy of spies) spy.mockRestore();
      spies = [];
      return tried.splice(0);
    },
  };
}

/**
 * Failures of raw collection calls (the auth guard's and the sign-in
 * lockout's): `failRaw(collection, method, nth)` makes the nth call of
 * `connection.collection(collection)[method]` answer a rejected promise
 * without sending anything, and keeps the call in `source`'s list.
 * `afterRaw(collection, method, nth, rival)` runs `rival` once the nth call
 * has answered and before the code reads the answer: the seam between a read
 * and the write that trusts it.
 */
function rawCollectionHooks(connection: () => Connection) {
  type Hook = {
    collection: string;
    method: string;
    calls: number;
    around: (
      call: () => Promise<unknown>,
      nth: number,
      args: unknown[],
    ) => Promise<unknown>;
  };
  const injected: unknown[] = [];
  const source: EffectSource = {
    begin: () => {
      injected.length = 0;
    },
    end: () => injected.splice(0),
  };
  const hooks = new Set<Hook>();
  let spy: jest.SpyInstance | undefined;
  // One spy for every hook of a step: a second `jest.spyOn` of the same
  // method returns the first mock, and a second implementation would replace
  // the first one's and call itself.
  const install = (hook: Hook): (() => void) => {
    hooks.add(hook);
    if (!spy) {
      const conn = connection();
      const original = conn.collection.bind(conn) as (
        ...args: unknown[]
      ) => object;
      spy = jest.spyOn(conn, 'collection').mockImplementation(((
        name: string,
        ...rest: unknown[]
      ) => {
        const target = original(name, ...rest);
        const mine = [...hooks].filter((entry) => entry.collection === name);
        if (mine.length === 0) return target;
        return new Proxy(target, {
          get(object, property, receiver) {
            const value = Reflect.get(object, property, receiver) as unknown;
            const entry = mine.find(
              (candidate) => candidate.method === property,
            );
            if (!entry || typeof value !== 'function') return value;
            return (...args: unknown[]) => {
              entry.calls += 1;
              return entry.around(
                () =>
                  Promise.resolve(
                    (value as (...a: unknown[]) => unknown).apply(object, args),
                  ),
                entry.calls,
                args,
              );
            };
          },
        });
      }) as never);
    }
    return () => {
      hooks.delete(hook);
      if (hooks.size === 0 && spy) {
        spy.mockRestore();
        spy = undefined;
      }
    };
  };
  const failRaw = (
    collection: string,
    method: string,
    nth = 1,
    reason: unknown = new Error('mongo down'),
  ) =>
    install({
      collection,
      method,
      calls: 0,
      around: (call, n, args) => {
        if (n !== nth) return call();
        injected.push({
          collection,
          method,
          nth,
          call: JSON.parse(JSON.stringify(args)),
        });
        return Promise.reject(reason);
      },
    });
  const afterRaw = (
    collection: string,
    method: string,
    nth: number | 'every',
    rival: () => Promise<unknown>,
  ) =>
    install({
      collection,
      method,
      calls: 0,
      around: async (call, n) => {
        const answer = await call();
        if (nth === 'every' || n === nth) await rival();
        return answer;
      },
    });
  return { source, failRaw, afterRaw };
}

/** Installs something for one step and answers how to take it away. */
export type Install = () => () => void;

/** Runs a step with each install in place, and takes them away after. */
export const withInstalled =
  (...installs: Install[]) =>
  async (go: () => Promise<void>): Promise<void> => {
    const restores = installs.map((install) => install());
    try {
      await go();
    } finally {
      for (const restore of restores.reverse()) restore();
    }
  };

function setEnv(key: string, value: string | undefined): void {
  if (value === undefined) delete process.env[key];
  else process.env[key] = value;
}

/** Sets `vars` and answers how to put the previous values back. */
function pinEnv(vars: Record<string, string | undefined>): () => void {
  const saved = Object.keys(vars).map(
    (key) => [key, process.env[key]] as const,
  );
  for (const [key, value] of Object.entries(vars)) setEnv(key, value);
  return () => {
    for (const [key, value] of saved.reverse()) setEnv(key, value);
  };
}

/**
 * Every variable the recorded code reads, pinned for the whole file (unset
 * unless named): the admin secret, the deployment names the origin check and
 * the cookie read, every admin MCP and session switch, and the rate-limit and
 * maintenance switches. A step changes some for itself with `env`.
 */
const BASE_ENV: Record<string, string | undefined> = {
  JWT_ADMIN_SECRET: RECORDED_ADMIN_SECRET,
  NODE_ENV: 'test',
  RAILWAY_ENVIRONMENT_NAME: undefined,
  ADMIN_MCP_SESSION_ENABLED: undefined,
  ADMIN_MCP_SESSION_GENERATION: undefined,
  ADMIN_MCP_WRITES_ENABLED: undefined,
  ADMIN_MCP_ACCESS_JWKS_URL: undefined,
  ADMIN_MCP_ACCESS_ISSUER: undefined,
  ADMIN_MCP_ACCESS_AUDIENCE: undefined,
  ADMIN_REFRESH_REUSE_DETECTION_ENABLED: undefined,
  WITHDRAW_APPROVAL_ACCOUNTANT_ONLY: undefined,
  E2E_DISABLE_RATE_LIMIT: undefined,
  MAINTENANCE_WRITES_FROZEN_ENABLED: undefined,
};

/** The rows each step starts from, by collection name. */
export type IdentityWorld = Record<string, Row[]>;

export type IdentityAppOptions = {
  /** The one recorded module. */
  module: Type;
  /** Guards replaced by one that puts a copy of `caller` on `req.user`. */
  guards: Type[];
  caller: Row;
  /** The collections whose commands and row changes each step keeps. */
  recorded: (collectionOf: (model: string) => string) => string[];
  /** Of those, the ones an upsert adds rows to (the server mints their `_id`). */
  upserted?: (collectionOf: (model: string) => string) => string[];
  /** The rows of every recorded collection a step starts from. */
  seeds: (collectionOf: (model: string) => string) => IdentityWorld;
  standIns?: Array<[Type, Type | DynamicModule]>;
  /** More effect sources, kept after the shared ones. */
  effects?: Record<string, EffectSource>;
  /**
   * Applied to what every effect source answers, before it is compared or
   * written (the sign-in lockout writes each streak id as a verified marker).
   */
  transform?: (value: unknown) => unknown;
  /** Redacts synthetic inputs in HTTP records after signed tokens are verified. */
  redactHttp?: (text: string) => string;
};

export type StepOptions = {
  /** Rows that replace the seeds of the collections it names, for this step. */
  world?: (collectionOf: (model: string) => string) => IdentityWorld;
  /** A change to the caller for this step. */
  as?: Row;
  /** Variables for this step only. */
  env?: Record<string, string | undefined>;
  /** Runs the step with hooks in place (store failures, a rival write). */
  around?: (go: () => Promise<void>) => Promise<void>;
};

/** Each steps request, or a function that builds it at the step's clock. */
type StepRequest = RecordedRequest | (() => RecordedRequest);

/**
 * Boots `options.module` for one spec file on a database of its own and
 * returns its step runners. Every step reseeds every recorded collection,
 * pins the ids, the UUIDs and its own clock, so it never starts from what an
 * earlier step left, and a run narrowed to one step replays it. Two steps may
 * not share a number: the number is the step's clock.
 */
export function useIdentityApp(
  name: string,
  mongoUri: string,
  options: IdentityAppOptions,
) {
  let started: { app: INestApplication; connection: Connection } | undefined;
  let booting: Promise<unknown> | undefined;
  const handles: BootHandles = {};
  let side: Connection | undefined;
  let restoreBaseEnv: () => void = () => undefined;
  const connection = () => started!.connection;
  const collectionOf = (model: string) =>
    connection().model(model).collection.collectionName;
  const recorded = () => options.recorded(collectionOf);
  const failures = storeFailures(connection);
  const raw = rawCollectionHooks(connection);
  const dir = ANSWERS_ONLY_ROOT
    ? path.join(ANSWERS_ONLY_ROOT, name)
    : path.join(__dirname, '../../test-support/recorded', name);
  const shared: Record<string, EffectSource> = {
    ...(ANSWERS_ONLY_ROOT
      ? {}
      : {
          commands: commandLog(connection, recorded),
          wire: asciiTexts(wireTextLog(connection, recorded)),
        }),
    rows: rowChanges(
      () => side!,
      recorded,
      () => new Set(options.upserted?.(collectionOf) ?? []),
    ),
    logs: everyLogEffect(),
    failures: failures.source,
    rawFailures: raw.source,
    outbound: outboundLog(),
    ...options.effects,
  };
  const transform = options.transform ?? ((value: unknown) => value);
  const effects: Record<string, EffectSource> = Object.fromEntries(
    Object.entries(shared).map(([key, source]) => [
      key,
      {
        begin: () => source.begin(),
        end: async () => transform(await source.end()),
      },
    ]),
  );
  const server = () => started!.app.getHttpServer() as http.Server;
  const routes = tokenSafeResponses(server, dir, effects, options.redactHttp);
  const calls = recordedServiceCalls(dir, {
    effects,
    record: process.env.RECORD_RESPONSES === '1' && !ANSWERS_ONLY_ROOT,
  });

  beforeAll(async () => {
    restoreBaseEnv = pinEnv(BASE_ENV);
    jest.useFakeTimers({
      now: STEP_BASE,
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
    const database = `recorded_${name.replace(/\W/g, '_')}_${process.pid}_${Date.now()}`;
    const progress = bootProgress();
    const boot = startRecordedApp(
      localMongoDatabaseUri(mongoUri, database),
      {
        modules: [options.module],
        guards: options.guards,
        user: options.caller,
        standIns: options.standIns,
        mongo: { monitorCommands: true },
      },
      handles,
      progress,
    );
    booting = boot;
    started = await withBootBudget(boot, RECORDED_BOOT_BUDGET_MS, progress);
    side = await mongoose
      .createConnection(localMongoDatabaseUri(mongoUri, database), {
        autoIndex: false,
        autoCreate: false,
        serverSelectionTimeoutMS: 10_000,
      })
      .asPromise();
    // Every unique and TTL index exists before the first step, whatever a
    // schema's `autoIndex` says.
    await Promise.all(
      Object.values(connection().models).map((model) => model.createIndexes()),
    );
  }, RECORDED_BOOT_HOOK_TIMEOUT_MS);

  afterAll(async () => {
    await side?.close();
    await tearDownRecordedApp({
      booting,
      handles,
      booted: started !== undefined,
      restore: () => {
        jest.restoreAllMocks();
        jest.useRealTimers();
        restoreBaseEnv();
      },
      // A file left behind is one that neither runner replayed.
      unreplayed: () => {
        const notCalls = new Set(calls.unreplayed());
        return routes.unreplayed().filter((file) => notCalls.has(file));
      },
      dir,
    });
  }, RECORDED_TEARDOWN_HOOK_TIMEOUT_MS);

  async function reseed(more: IdentityWorld): Promise<void> {
    const world = { ...options.seeds(collectionOf), ...more };
    for (const collection of recorded()) {
      const rows = world[collection] ?? [];
      await side!.collection(collection).deleteMany({});
      if (rows.length > 0) {
        await side!
          .collection(collection)
          .insertMany(rows.map((row) => ({ ...row })));
      }
    }
  }

  async function inStep(
    stepName: string,
    opts: StepOptions,
    go: () => Promise<void>,
  ): Promise<void> {
    await reseed(opts.world?.(collectionOf) ?? {});
    pinObjectIds(PROCESS_UNIQUE);
    setStepClock(stepName, STEP_BASE);
    const restoreEnv = pinEnv(opts.env ?? {});
    const restoreUuids = pinUuids();
    try {
      await asCaller(options.caller, opts.as ?? {}, async () => {
        await (opts.around ? opts.around(go) : go());
      });
    } finally {
      restoreUuids();
      restoreEnv();
    }
  }

  const numbers = new Set<number>();
  const claim = (stepName: string) => {
    const number = Number.parseInt(stepName, 10);
    if (Number.isNaN(number) || numbers.has(number)) {
      throw new Error(
        `Step "${stepName}" needs a number of its own: the number is its clock.`,
      );
    }
    numbers.add(number);
  };

  /** One recorded request. */
  const step = (stepName: string, req: StepRequest, opts: StepOptions = {}) => {
    claim(stepName);
    it(stepName, () =>
      inStep(stepName, opts, () =>
        routes(stepName, typeof req === 'function' ? req() : req),
      ),
    );
  };

  /** One recorded service call; `run` answers what the recording keeps. */
  const callStep = (
    stepName: string,
    call: unknown,
    run: () => Promise<unknown>,
    opts: StepOptions = {},
  ) => {
    claim(stepName);
    it(stepName, () =>
      inStep(stepName, opts, () => calls(stepName, call, run)),
    );
  };

  /** The nth call of `model[method]` fails when it runs (see `storeFailures`). */
  const failOn =
    (
      model: { name: string },
      method: string,
      nth = 1,
      reason?: unknown,
    ): Install =>
    () =>
      failures.failOn(model, method, nth, { reason });

  /**
   * The nth call of `model[method]` answers `answer` without sending a
   * command: a store result the code must judge (an unacknowledged write).
   */
  const answerOn =
    (
      model: { name: string },
      method: string,
      answer: unknown,
      nth = 1,
    ): Install =>
    () => {
      const target = connection().model(model.name) as unknown as Record<
        string,
        (...args: unknown[]) => { exec: () => Promise<unknown> }
      >;
      const original = target[method].bind(target);
      let seen = 0;
      const spy = jest.spyOn(target, method).mockImplementation(((
        ...args: unknown[]
      ) => {
        const query = original(...args);
        seen += 1;
        if (seen === nth) query.exec = () => Promise.resolve(answer);
        return query;
      }) as never);
      return () => spy.mockRestore();
    };

  const failRaw =
    (collection: string, method: string, nth = 1, reason?: unknown): Install =>
    () =>
      raw.failRaw(collection, method, nth, reason);

  const afterRaw =
    (
      collection: string,
      method: string,
      nth: number | 'every',
      rival: (side: Connection) => Promise<unknown>,
    ): Install =>
    () =>
      raw.afterRaw(collection, method, nth, () => rival(side!));

  return {
    step,
    callStep,
    connection,
    side: () => side!,
    app: () => started!.app,
    collectionOf,
    failOn,
    answerOn,
    failRaw,
    afterRaw,
  };
}

/** sha256 hex of a text, as a test writes it independently of the code. */
export function sha256Hex(text: string): string {
  return createHash('sha256').update(text).digest('hex');
}

/** A duplicate-key error as the driver raises it. */
export function duplicateKeyError(): Error {
  return Object.assign(
    new Error('E11000 duplicate key error collection: <recorded>'),
    { code: 11000 },
  );
}
