import 'reflect-metadata';
import { readFileSync } from 'node:fs';
import { request as httpRequest } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import {
  Body,
  Controller,
  ForbiddenException,
  Get,
  Logger,
  Post,
} from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import { REQUEST_ID_HEADER, normalizeRequestId } from '@gogocash/contracts';
import cookieParser from 'cookie-parser';
import type { NextFunction, Request, Response } from 'express';
import request from 'supertest';

import { registerApiBodyParsers } from './register-api-body-parsers';
import { assignRequestId, currentRequestId, requestIdOf } from './request-id';
import { SanitisedExceptionFilter } from './sanitised-exception.filter';

/** What `randomUUID()` makes: a version 4 UUID, lowercase. */
const UUID_V4 =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

const SENT_ID = '3f2b8c1e-9d4a-4e6b-8a7c-1d2e3f4a5b6c';

/**
 * #5862 A-1: the forwarder credential the admin proxy sends on every call
 * (`x-admin-forwarder`, ADMIN_FORWARDER_SECRET). Only a request that carries
 * it may choose its id. A test value, built at run time.
 */
const FORWARDER_SECRET = ['request', 'id', 'forwarder', 'test'].join('-');
const FROM_ADMIN = { 'x-admin-forwarder': FORWARDER_SECRET } as const;
const savedForwarderSecret = process.env.ADMIN_FORWARDER_SECRET;
beforeEach(() => {
  process.env.ADMIN_FORWARDER_SECRET = FORWARDER_SECRET;
});
afterAll(() => {
  if (savedForwarderSecret === undefined) {
    delete process.env.ADMIN_FORWARDER_SECRET;
  } else {
    process.env.ADMIN_FORWARDER_SECRET = savedForwarderSecret;
  }
});

/**
 * Values a caller may send that must never be reused: free text, markup, an
 * email address, a phone number, a UUID with one character too many or too
 * few, braces, an underscore, a space inside, two ids joined, and an id far
 * over the length.
 */
const REFUSED_IDS: ReadonlyArray<[string, string]> = [
  ['free text', 'hello-world'],
  ['markup', '<script>alert(1)</script>'],
  ['an email address', 'somchai.jaidee@example.com'],
  ['a phone number', '+66812345678'],
  ['one character too many', `${SENT_ID}0`],
  ['one character too few', SENT_ID.slice(1)],
  ['braces', `{${SENT_ID.slice(1, -1)}}`],
  ['an underscore', SENT_ID.replace('-', '_')],
  ['a space inside', SENT_ID.replace('-', ' ')],
  ['a log line', 'level=error msg=forged user=admin'],
  ['two ids joined', `${SENT_ID}, ${SENT_ID}`],
  ['a long value', 'a'.repeat(4096)],
];

describe('normalizeRequestId (@gogocash/contracts)', () => {
  it('keeps a UUID and returns it lowercase', () => {
    expect(normalizeRequestId(SENT_ID)).toBe(SENT_ID);
    expect(normalizeRequestId(SENT_ID.toUpperCase())).toBe(SENT_ID);
  });

  it.each(REFUSED_IDS)('refuses %s', (_name, value) => {
    expect(normalizeRequestId(value)).toBeNull();
  });

  it('refuses anything that is not a string', () => {
    for (const value of [undefined, null, 42, [SENT_ID], { id: SENT_ID }]) {
      expect(normalizeRequestId(value)).toBeNull();
    }
  });

  it('names the header in lowercase, as Node hands it over', () => {
    expect(REQUEST_ID_HEADER).toBe('x-request-id');
  });
});

@Controller()
class ProbeController {
  @Get('ok')
  ok() {
    return { id: currentRequestId() ?? null };
  }

  /**
   * After the JSON body parser read the body and after a timer: the id the
   * work of this request sees, which the log lines for it carry.
   */
  @Post('echo')
  async echo(@Body() body: { wait?: number }) {
    const rawWait = body?.wait;
    const ms =
      typeof rawWait === 'number' && Number.isFinite(rawWait)
        ? Math.min(Math.max(rawWait, 0), 500)
        : 0;
    await new Promise((resolve) => setTimeout(resolve, ms));
    return { id: currentRequestId() ?? null };
  }

  @Get('boom')
  boom() {
    throw new Error('kaboom');
  }

  @Get('refused')
  refused() {
    throw new ForbiddenException('Not for this role');
  }
}

/**
 * The wiring apps/api/src/main.ts uses, in its order: the id first, so every
 * answer carries it (a body-parser refusal and an unknown route included),
 * then the body parsers and cookies, then the filter.
 */
async function createApp(): Promise<NestExpressApplication> {
  const moduleRef = await Test.createTestingModule({
    controllers: [ProbeController],
  }).compile();
  const app = moduleRef.createNestApplication<NestExpressApplication>({
    rawBody: true,
    logger: false,
  });
  app.use(assignRequestId);
  registerApiBodyParsers(app);
  app.use(cookieParser());
  app.useGlobalFilters(new SanitisedExceptionFilter());
  await app.init();
  return app;
}

describe('x-request-id on every API answer (#5710 E2)', () => {
  let app: NestExpressApplication;
  let errorSpy: jest.SpyInstance;
  let warnSpy: jest.SpyInstance;

  beforeAll(async () => {
    app = await createApp();
  });

  beforeEach(() => {
    errorSpy = jest
      .spyOn(Logger.prototype, 'error')
      .mockImplementation(() => undefined);
    warnSpy = jest
      .spyOn(Logger.prototype, 'warn')
      .mockImplementation(() => undefined);
  });

  afterEach(() => {
    errorSpy.mockRestore();
    warnSpy.mockRestore();
  });

  afterAll(async () => {
    if (app) await app.close();
  });

  it('makes a new UUID when the caller sends none, a different one each time', async () => {
    const first = await request(app.getHttpServer()).get('/ok').expect(200);
    const second = await request(app.getHttpServer()).get('/ok').expect(200);

    const one = first.headers[REQUEST_ID_HEADER];
    const two = second.headers[REQUEST_ID_HEADER];
    expect(one).toMatch(UUID_V4);
    expect(two).toMatch(UUID_V4);
    expect(one).not.toBe(two);
    // The work of the request sees the id it answers with.
    expect(first.body).toEqual({ id: one });
  });

  it('reuses a UUID the admin proxy sent with the forwarder credential, in lowercase', async () => {
    const res = await request(app.getHttpServer())
      .get('/ok')
      .set(FROM_ADMIN)
      .set('X-Request-Id', SENT_ID.toUpperCase())
      .expect(200);

    expect(res.headers[REQUEST_ID_HEADER]).toBe(SENT_ID);
    expect(res.body).toEqual({ id: SENT_ID });
  });

  // #5862 A-1: anyone else could collide with, or plant, a Ref a member or
  // an admin reported, and mix their own log lines into its search.
  it.each([
    ['no forwarder credential', {}],
    ['a wrong forwarder credential', { 'x-admin-forwarder': 'not-the-secret' }],
    ['an empty forwarder credential', { 'x-admin-forwarder': '' }],
  ] as const)(
    'never reuses a UUID from a caller with %s: a new UUID instead (#5862 A-1)',
    async (_name, headers) => {
      const res = await request(app.getHttpServer())
        .get('/ok')
        .set(headers)
        .set('X-Request-Id', SENT_ID)
        .expect(200);

      const id = res.headers[REQUEST_ID_HEADER];
      expect(id).toMatch(UUID_V4);
      expect(id).not.toBe(SENT_ID);
      expect(res.body).toEqual({ id });
    },
  );

  it('never reuses a UUID while the API has no forwarder secret, whatever the caller sends (#5862 A-1)', async () => {
    delete process.env.ADMIN_FORWARDER_SECRET;

    const res = await request(app.getHttpServer())
      .get('/ok')
      .set(FROM_ADMIN)
      .set('X-Request-Id', SENT_ID)
      .expect(200);

    expect(res.headers[REQUEST_ID_HEADER]).toMatch(UUID_V4);
    expect(res.headers[REQUEST_ID_HEADER]).not.toBe(SENT_ID);
  });

  it.each(REFUSED_IDS)(
    'never reuses %s, even from the admin proxy: a new UUID instead',
    async (_name, value) => {
      const res = await request(app.getHttpServer())
        .get('/ok')
        .set(FROM_ADMIN)
        .set('X-Request-Id', value)
        .expect(200);

      const id = res.headers[REQUEST_ID_HEADER];
      expect(id).toMatch(UUID_V4);
      expect(id).not.toBe(value.toLowerCase());
      expect(res.body).toEqual({ id });
    },
  );

  it('keeps the id for the handler after the JSON body is read, and never mixes two requests', async () => {
    const other = '0a1b2c3d-4e5f-4a6b-9c8d-7e6f5a4b3c2d';
    const [slow, fast] = await Promise.all([
      request(app.getHttpServer())
        .post('/echo')
        .set(FROM_ADMIN)
        .set('X-Request-Id', SENT_ID)
        .send({ wait: 40 }),
      request(app.getHttpServer())
        .post('/echo')
        .set(FROM_ADMIN)
        .set('X-Request-Id', other)
        .send({ wait: 0 }),
    ]);

    expect(slow.status).toBe(201);
    expect(fast.status).toBe(201);
    expect(slow.body).toEqual({ id: SENT_ID });
    expect(fast.body).toEqual({ id: other });
  });

  it('keeps the id for the handler when the body arrives in two parts, after the request began', async () => {
    // The JSON parser then finishes from a later socket read: the context
    // assignRequestId opened must still reach the handler.
    const server = app.getHttpServer();
    if (!server.listening) {
      await new Promise<void>((r) => server.listen(0, () => r()));
    }
    const { port } = server.address() as AddressInfo;
    const body = JSON.stringify({ wait: 0, pad: 'x'.repeat(64) });
    const answer = await new Promise<{ status?: number; text: string }>(
      (resolve, reject) => {
        const req = httpRequest(
          {
            host: '127.0.0.1',
            port,
            method: 'POST',
            path: '/echo',
            headers: {
              'content-type': 'application/json',
              'content-length': Buffer.byteLength(body),
              'x-request-id': SENT_ID,
              ...FROM_ADMIN,
            },
          },
          (res) => {
            let text = '';
            res.setEncoding('utf8');
            res.on('data', (chunk: string) => (text += chunk));
            res.on('end', () => resolve({ status: res.statusCode, text }));
          },
        );
        req.on('error', reject);
        req.flushHeaders();
        req.write(body.slice(0, 10));
        setTimeout(() => req.end(body.slice(10)), 60);
      },
    );

    expect(answer.status).toBe(201);
    expect(JSON.parse(answer.text)).toEqual({ id: SENT_ID });
  });

  it('carries the id on a 500 and writes it on the error log line', async () => {
    const res = await request(app.getHttpServer())
      .get('/boom')
      .set(FROM_ADMIN)
      .set('X-Request-Id', SENT_ID)
      .expect(500);

    expect(res.headers[REQUEST_ID_HEADER]).toBe(SENT_ID);
    // The body is unchanged: the id rides on the header only.
    expect(Object.keys(res.body).sort()).toEqual(
      ['message', 'path', 'statusCode', 'timestamp'].sort(),
    );
    expect(errorSpy).toHaveBeenCalledTimes(1);
    expect(errorSpy.mock.calls[0][0]).toBe(
      `GET /boom → 500 request_id=${SENT_ID}: kaboom`,
    );
  });

  it('carries the id on a refusal and an unknown route', async () => {
    const refused = await request(app.getHttpServer())
      .get('/refused')
      .expect(403);
    expect(refused.headers[REQUEST_ID_HEADER]).toMatch(UUID_V4);
    expect(errorSpy.mock.calls[0][0]).toBe(
      `GET /refused → 403 request_id=${refused.headers[REQUEST_ID_HEADER]}: Not for this role`,
    );

    const missing = await request(app.getHttpServer())
      .get('/no-such-route')
      .expect(404);
    expect(missing.headers[REQUEST_ID_HEADER]).toMatch(UUID_V4);
  });

  it('carries the id on a body-parser refusal and writes it on the warn line', async () => {
    const res = await request(app.getHttpServer())
      .post('/echo')
      .set(FROM_ADMIN)
      .set('X-Request-Id', SENT_ID)
      .set('Content-Type', 'application/json')
      .send(JSON.stringify({ pad: 'x'.repeat(300 * 1024) }))
      .expect(413);

    expect(res.headers[REQUEST_ID_HEADER]).toBe(SENT_ID);
    expect(warnSpy).toHaveBeenCalledWith(
      `POST /echo → 413 entity.too.large request_id=${SENT_ID}`,
    );
  });

  it('has no id outside a request', () => {
    expect(currentRequestId()).toBeUndefined();
  });
});

describe('assignRequestId on its own', () => {
  function fakeExchange(headers: Record<string, string | string[]>) {
    const req = { headers } as unknown as Request;
    const set: Record<string, string> = {};
    const res = {
      setHeader: (name: string, value: string) => {
        set[name.toLowerCase()] = value;
      },
    } as unknown as Response;
    return { req, res, set };
  }

  it('puts the id on the request, the response and the work it runs', () => {
    const { req, res, set } = fakeExchange({
      'x-request-id': SENT_ID,
      ...FROM_ADMIN,
    });
    let seen: string | undefined;
    const next: NextFunction = () => {
      seen = currentRequestId();
    };

    assignRequestId(req, res, next);

    expect(requestIdOf(req)).toBe(SENT_ID);
    expect(set[REQUEST_ID_HEADER]).toBe(SENT_ID);
    expect(seen).toBe(SENT_ID);
    expect(currentRequestId()).toBeUndefined();
  });

  it('never reuses a header sent twice', () => {
    const { req, res, set } = fakeExchange({
      'x-request-id': [SENT_ID, SENT_ID],
      ...FROM_ADMIN,
    });

    assignRequestId(req, res, () => undefined);

    expect(set[REQUEST_ID_HEADER]).toMatch(UUID_V4);
    expect(set[REQUEST_ID_HEADER]).not.toBe(SENT_ID);
  });

  it('mints its own id for a UUID sent without the forwarder credential (#5862 A-1)', () => {
    const { req, res, set } = fakeExchange({ 'x-request-id': SENT_ID });

    assignRequestId(req, res, () => undefined);

    expect(set[REQUEST_ID_HEADER]).toMatch(UUID_V4);
    expect(set[REQUEST_ID_HEADER]).not.toBe(SENT_ID);
    expect(requestIdOf(req)).toBe(set[REQUEST_ID_HEADER]);
  });

  it('reads no id from a request it never saw', () => {
    expect(requestIdOf({ headers: {} })).toBeUndefined();
    expect(requestIdOf(undefined)).toBeUndefined();
  });
});

describe('main.ts wiring', () => {
  const main = readFileSync(join(__dirname, '..', 'main.ts'), 'utf8');
  const at = (needle: string) => {
    const index = main.indexOf(needle);
    expect(index).toBeGreaterThan(-1);
    return index;
  };

  it('assigns the id before any other middleware, so every answer carries it', () => {
    const assigned = at('app.use(assignRequestId);');
    expect(assigned).toBeLessThan(at('app.use((req: Request, res: Response'));
    expect(assigned).toBeLessThan(at('registerApiBodyParsers(app);'));
    expect(assigned).toBeLessThan(at('getDeploymentProofIfAvailable();'));
  });
});
