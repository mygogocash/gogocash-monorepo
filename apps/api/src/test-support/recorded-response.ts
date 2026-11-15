import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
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
import type { Connection } from 'mongoose';
import request from 'supertest';

import { SanitisedExceptionFilter } from 'src/common/sanitised-exception.filter';
import { GLOBAL_VALIDATION_PIPE_OPTIONS } from 'src/common/validation-pipe.options';

import { localMongoDatabaseUri } from './local-mongo-uri';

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
 * spelling included). A missing file fails. `RECORD_RESPONSES=1` writes a
 * missing file and never overwrites one: to record again, delete it first.
 *
 * The app is the module itself with the global pipe and filter of main.ts;
 * main.ts's middleware (request id, helmet, CORS) is not part of a module and
 * is not recorded.
 */
const RECORDINGS_ROOT = path.join(__dirname, 'recorded');

/** Set per connection or per second, not by the code under record. */
const TRANSPORT_HEADERS = new Set(['connection', 'date', 'keep-alive']);

export type RecordedRequest = {
  method: 'GET' | 'POST' | 'PUT' | 'PATCH';
  path: string;
  headers?: Record<string, string>;
  body?: unknown;
};

type Recording = {
  request: RecordedRequest;
  response: { status: number; headers: Record<string, unknown>; body: unknown };
};

export function recordedResponses(
  server: () => Parameters<typeof request>[0],
  dir: string,
  options = { record: process.env.RECORD_RESPONSES === '1' },
) {
  return async (name: string, req: RecordedRequest): Promise<void> => {
    const call = request(server())[req.method.toLowerCase() as 'get'](req.path);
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
    const file = path.join(dir, `${name}.json`);
    if (!existsSync(file)) {
      if (!options.record) {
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
  /** The real module whose routes are recorded. */
  module: Type;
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
};

type StartedApp = { app: INestApplication; connection: Connection };

/**
 * Starts `options.module` for the file's tests, on a database of its own at
 * `mongoUri`, with every Date frozen at RECORDED_NOW, and replays into
 * `src/test-support/recorded/<name>/`. Drops the database after the tests.
 */
export function useRecordedApp(
  name: string,
  mongoUri: string,
  options: RecordedAppOptions,
) {
  let started: StartedApp | undefined;
  const savedEnv = new Map<string, string | undefined>();
  beforeAll(async () => {
    const database = `recorded_${name.replace(/\W/g, '_')}_${process.pid}_${Date.now()}`;
    for (const [key, value] of Object.entries(options.env ?? {})) {
      savedEnv.set(key, process.env[key]);
      setEnv(key, value);
    }
    freezeDate(RECORDED_NOW);
    started = await startRecordedApp(
      localMongoDatabaseUri(mongoUri, database),
      options,
    );
  }, 60_000);
  afterAll(async () => {
    await started?.connection.dropDatabase().catch(() => undefined);
    await started?.app.close();
    jest.restoreAllMocks();
    jest.useRealTimers();
    for (const [key, value] of savedEnv) setEnv(key, value);
  });
  return {
    replay: recordedResponses(
      () => started.app.getHttpServer(),
      path.join(RECORDINGS_ROOT, name),
    ),
    connection: () => started.connection,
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

async function startRecordedApp(
  uri: string,
  options: RecordedAppOptions,
): Promise<StartedApp> {
  const builder = Test.createTestingModule({
    imports: [MongooseModule.forRoot(uri), options.module],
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
  app.useGlobalPipes(new ValidationPipe(GLOBAL_VALIDATION_PIPE_OPTIONS));
  app.useGlobalFilters(new SanitisedExceptionFilter());
  await app.init();
  await Promise.all(
    started.flatMap((spy) => spy.mock.results.map((result) => result.value)),
  );
  const connection = app.get<Connection>(getConnectionToken());
  // Every collection and unique index exists before the first request.
  await Promise.all(
    Object.values(connection.models).map((model) => model.init()),
  );
  return { app, connection };
}
