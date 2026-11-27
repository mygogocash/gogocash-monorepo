import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';

import {
  ValidationPipe,
  type CanActivate,
  type DynamicModule,
  type ExecutionContext,
  type INestApplication,
  type Type,
} from '@nestjs/common';
import { MongooseModule, getConnectionToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import type { Connection, ConnectOptions } from 'mongoose';
import request from 'supertest';

import { SanitisedExceptionFilter } from 'src/common/sanitised-exception.filter';
import { GLOBAL_VALIDATION_PIPE_OPTIONS } from 'src/common/validation-pipe.options';

import { localMongoDatabaseUri } from './local-mongo-uri';
import {
  RECORDED_BOOT_BUDGET_MS,
  RECORDED_BOOT_HOOK_TIMEOUT_MS,
  RECORDED_TEARDOWN_HOOK_TIMEOUT_MS,
  bootProgress,
  tearDownRecordedApp,
  withBootBudget,
  type BootProgress,
} from './recorded-boot';

/**
 * #6395 Part 2: recorded responses. A `*.recorded.mongo.spec.ts` replays
 * fixed requests against a module on a real MongoDB and compares each answer
 * with a file under `src/test-support/recorded/<module>/` (inside the jest
 * rootDir; jest only runs `*.spec.ts`, so it never reads a recording as a
 * spec, and the build compiles only `.ts`). The files were made on the code
 * before its move behind the data-access layer, so the move must not change
 * one byte a client sees.
 *
 * A replay compares the request, the status, every header but the
 * transport's own, the parsed body and the body's bytes (key order and number
 * spelling included), and the step's effects: what each effect source saw
 * during the request (new audit rows, calls to a ledger stand-in), so a write
 * a client never reads back is pinned too. A missing file fails, and so does
 * a file no step replayed (unless the run is narrowed to some tests, by `-t`
 * or, while `CI` is unset, a focused test: then the check says it was skipped
 * and why).
 * `RECORD_RESPONSES=1` writes a missing file and never overwrites one: to
 * record again, delete it first.
 *
 * The boot of the app has a 60 s budget and a timeout names its phase, so a
 * busy machine is told apart from a failing recording (`recorded-boot.ts`).
 *
 * The app is the module itself with the global pipe and filter of main.ts;
 * main.ts's middleware (request id, helmet, CORS) is not part of a module and
 * is not recorded.
 */
const RECORDINGS_ROOT = path.join(__dirname, 'recorded');

/** Set per connection or per second, not by the code under record. */
const TRANSPORT_HEADERS = new Set(['connection', 'date', 'keep-alive']);

export type RecordedRequest = {
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  path: string;
  headers?: Record<string, string>;
  body?: unknown;
};

type Recording = {
  request: RecordedRequest;
  response: { status: number; headers: Record<string, unknown>; body: unknown };
  effects?: Record<string, unknown>;
};

/** Something a step does besides answering, read around each request. */
export type EffectSource = {
  begin(): unknown;
  /** What happened since `begin`, as values JSON keeps exactly. */
  end(): unknown;
};

type ReplayOptions = {
  record?: boolean;
  effects?: Record<string, EffectSource>;
};

export function recordedResponses(
  server: () => Parameters<typeof request>[0],
  dir: string,
  options: ReplayOptions = {},
) {
  const record = options.record ?? process.env.RECORD_RESPONSES === '1';
  const sources = Object.entries(options.effects ?? {});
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
    const live: Recording = {
      request: req,
      response: {
        status: res.status,
        headers: Object.fromEntries(
          Object.keys(res.headers)
            .filter((header) => !TRANSPORT_HEADERS.has(header))
            .sort()
            .map((header) => [header, res.headers[header]]),
        ),
        body: json ? JSON.parse(res.text) : res.text,
      },
    };
    if (sources.length > 0) {
      const effects: Record<string, unknown> = {};
      for (const [key, source] of sources) effects[key] = await source.end();
      // Dates become ISO strings and ObjectIds hex, as in the file.
      live.effects = JSON.parse(JSON.stringify(effects));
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
    expect(res.text).toBe(json ? JSON.stringify(body) : body);
  };
  /** The recordings in `dir` that no call replayed. */
  const unreplayed = (): string[] =>
    existsSync(dir)
      ? readdirSync(dir)
          .filter((file) => file.endsWith('.json') && !replayed.has(file))
          .sort()
      : [];
  return Object.assign(replay, { unreplayed });
}

/** Calls to a stand-in, logged so each step records the ones it made. */
export function callLog(): {
  record: (...args: unknown[]) => void;
  source: EffectSource;
} {
  const calls: unknown[][] = [];
  return {
    record: (...args) => {
      calls.push(args);
    },
    source: {
      begin: () => {
        calls.length = 0;
      },
      end: () => calls.splice(0),
    },
  };
}

/** The rows a step added to `collection`, in insertion order, without `_id`. */
function newRowsIn(
  connection: () => Connection,
  collection: string,
): EffectSource {
  let before = new Set<string>();
  const rows = () =>
    connection()
      .collection(collection)
      .find({}, { sort: { $natural: 1 } })
      .toArray();
  return {
    begin: async () => {
      before = new Set((await rows()).map((row) => String(row._id)));
    },
    end: async () =>
      (await rows())
        .filter((row) => !before.has(String(row._id)))
        .map((row) => {
          const copy: Record<string, unknown> = { ...row };
          delete copy._id;
          delete copy.__v;
          return copy;
        }),
  };
}

/** 12:00 on 15/11/2026 in Bangkok: every Date in a recorded spec reads it. */
const RECORDED_NOW = new Date('2026-11-15T05:00:00.000Z');

/** What the stubbed admin guards put on the request: a head-office Super Admin. */
export const RECORDED_HQ_ADMIN = {
  sub: 'recorder-admin',
  username: 'recorder@gogocash.co',
  role: 'superadmin',
  scope: { kind: 'hq' },
};

type RecordedAppOptions = {
  /** The real modules whose routes are recorded. */
  modules: Type[];
  /** Each guard is replaced by one that lets the request in as `user`. */
  guards: Type[];
  /** Copied at each request, so a spec can change who calls between requests. */
  user: Record<string, unknown>;
  /** A stand-in for a module outside the move (storage, the Point ledger). */
  standIns?: Array<[Type, Type | DynamicModule]>;
  /** A provider replaced by a value (a check that calls out to the network). */
  providers?: Array<[Type, unknown]>;
  /** Methods `onApplicationBootstrap` starts without awaiting: awaited here. */
  bootstrapWork?: Array<[object, string]>;
  /** Variables the routes read, pinned (undefined unsets) and then restored. */
  env?: Record<string, string | undefined>;
  /**
   * Options for the test connection. Command monitoring has to be set here:
   * the driver emits `commandStarted` only when the client was constructed
   * with `monitorCommands`.
   */
  mongo?: ConnectOptions;
  /** Collections whose new rows each step records (the admin audit log). */
  newRowsIn?: string[];
  /** Other effect sources each step records (a ledger stand-in's calls). */
  effects?: Record<string, EffectSource>;
};

type StartedApp = { app: INestApplication; connection: Connection };

/** What a boot has made so far, so a boot that ran out of time can be closed. */
export type BootHandles = Partial<StartedApp>;

/**
 * Starts `options.modules` for the file's tests, on a database of its own at
 * `mongoUri`, with every Date frozen at RECORDED_NOW (a spec may move it with
 * `jest.setSystemTime`), and replays into `src/test-support/recorded/<name>/`.
 * After the tests it drops the database, then fails if a recording in the
 * folder was not replayed (a dropped step leaves its file behind), unless the
 * run was narrowed to some tests.
 */
export function useRecordedApp(
  name: string,
  mongoUri: string,
  options: RecordedAppOptions,
) {
  let started: StartedApp | undefined;
  let booting: Promise<StartedApp> | undefined;
  const handles: BootHandles = {};
  const savedEnv = new Map<string, string | undefined>();
  beforeAll(async () => {
    const database = `recorded_${name.replace(/\W/g, '_')}_${process.pid}_${Date.now()}`;
    for (const [key, value] of Object.entries(options.env ?? {})) {
      savedEnv.set(key, process.env[key]);
      setEnv(key, value);
    }
    freezeDate(RECORDED_NOW);
    const progress = bootProgress();
    booting = startRecordedApp(
      localMongoDatabaseUri(mongoUri, database),
      options,
      handles,
      progress,
    );
    started = await withBootBudget(booting, RECORDED_BOOT_BUDGET_MS, progress);
  }, RECORDED_BOOT_HOOK_TIMEOUT_MS);
  const connection = () => started.connection;
  const server = () => started.app.getHttpServer();
  const dir = path.join(RECORDINGS_ROOT, name);
  const replay = recordedResponses(server, dir, {
    effects: {
      ...Object.fromEntries(
        (options.newRowsIn ?? []).map((collection) => [
          collection,
          newRowsIn(connection, collection),
        ]),
      ),
      ...options.effects,
    },
  });
  afterAll(
    () =>
      tearDownRecordedApp({
        booting,
        handles,
        booted: started !== undefined,
        restore: () => {
          jest.restoreAllMocks();
          jest.useRealTimers();
          for (const [key, value] of savedEnv) setEnv(key, value);
        },
        unreplayed: replay.unreplayed,
        dir,
      }),
    RECORDED_TEARDOWN_HOOK_TIMEOUT_MS,
  );
  return {
    replay,
    connection,
    server,
    /** The Nest app, for service-call steps a route does not reach. */
    nestApp: () => started!.app,
  };
}

function setEnv(key: string, value: string | undefined): void {
  if (value === undefined) delete process.env[key];
  else process.env[key] = value;
}

/** Only Date is faked: the driver's and Nest's timers run as usual. */
function freezeDate(now: Date): void {
  jest.useFakeTimers({
    now,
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
}

/** The boot of the app itself, phase by phase (exported for its own spec). */
export async function startRecordedApp(
  uri: string,
  options: RecordedAppOptions,
  handles: BootHandles,
  progress: BootProgress,
): Promise<StartedApp> {
  const builder = Test.createTestingModule({
    imports: [
      MongooseModule.forRoot(uri, {
        // One connection attempt, not Nest's nine three seconds apart: the
        // runner starts mongod before Jest, so a refused or silent connection
        // is a fault, not a server that is still starting. A retry loop would
        // go on making connections nobody closes after a boot that gave up
        // (#6785 review, L1). A `retryAttempts` a spec passes still wins.
        retryAttempts: 0,
        ...options.mongo,
        // The two hooks only report where the boot is and keep the connection;
        // Nest takes them out of the options before it reaches Mongoose.
        onConnectionCreate: (created) => {
          handles.connection = created;
          progress.enter('connect');
        },
        connectionFactory: (connected) => {
          progress.enter('module');
          return connected;
        },
      }),
      ...options.modules,
    ],
  });
  const letIn: CanActivate = {
    canActivate: (context: ExecutionContext) => {
      context.switchToHttp().getRequest().user = { ...options.user };
      return true;
    },
  };
  for (const guard of options.guards) {
    builder.overrideGuard(guard).useValue(letIn);
  }
  for (const [real, standIn] of options.standIns ?? []) {
    builder.overrideModule(real).useModule(standIn);
  }
  for (const [token, value] of options.providers ?? []) {
    builder.overrideProvider(token).useValue(value);
  }
  const started = (options.bootstrapWork ?? []).map(([target, method]) =>
    jest.spyOn(target as Record<string, () => unknown>, method),
  );
  const app = (await builder.compile()).createNestApplication({
    logger: false,
  });
  handles.app = app;
  app.useGlobalPipes(new ValidationPipe(GLOBAL_VALIDATION_PIPE_OPTIONS));
  app.useGlobalFilters(new SanitisedExceptionFilter());
  progress.enter('init');
  await app.init();
  progress.enter('bootstrap');
  await Promise.all(
    started.flatMap((spy) => spy.mock.results.map((result) => result.value)),
  );
  const connection = app.get<Connection>(getConnectionToken());
  // Every collection and unique index exists before the first request.
  const models = Object.values(connection.models);
  let built = 0;
  progress.enter('indexes', () => `${built} of ${models.length} models built`);
  await Promise.all(
    models.map(async (model) => {
      await model.init();
      built += 1;
    }),
  );
  return { app, connection };
}
