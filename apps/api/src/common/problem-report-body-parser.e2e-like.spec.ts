import 'reflect-metadata';
import type { AddressInfo } from 'node:net';
import { gzipSync } from 'node:zlib';
import { Body, Controller, Get, Logger, Post, Put, Req } from '@nestjs/common';
import { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import {
  ADMIN_V2_PROBLEM_REPORT_SCREENSHOT_MAX_BYTES,
  ADMIN_V2_PROBLEM_REPORTS_PATH,
} from '@gogocash/contracts';
import request from 'supertest';

import {
  memberMergeParseSlots,
  problemReportParseSlots,
  registerApiBodyParsers,
} from './register-api-body-parsers';
import { SanitisedExceptionFilter } from './sanitised-exception.filter';

type RawBodyRequest = { rawBody?: unknown };

/**
 * Stands in for the send (#5710 E7), which this spec does not need: it answers
 * with what the parser handed over, so a 201 proves the body was parsed, not
 * skipped, and `rawBody` shows which parser read it. No guard runs here: this
 * spec pins the parser, not who may send.
 */
@Controller('admin/problem-reports')
class ProblemReportStubController {
  @Post()
  send(@Body() body: { screenshot?: unknown }, @Req() req: RawBodyRequest) {
    return {
      screenshotChars:
        typeof body?.screenshot === 'string' ? body.screenshot.length : 0,
      rawBody: Buffer.isBuffer(req.rawBody),
    };
  }

  @Get()
  read() {
    return { ok: true };
  }

  @Put('email')
  setEmail() {
    return { ok: true };
  }
}

/** #5710 E4: pinned here on purpose, not imported, so a change shows in review. */
const PROBLEM_REPORT_JSON_LIMIT_BYTES = 3 * 1024 * 1024;
const GLOBAL_JSON_LIMIT_BYTES = 256 * 1024;

/** A JSON object of exactly `bytes` bytes. */
function jsonOfBytes(bytes: number): string {
  const wrapper = '{"v":""}'.length;
  return `{"v":"${'x'.repeat(bytes - wrapper)}"}`;
}

/** The largest send the contract allows: a screenshot of 2 MiB in base64. */
function largestSend(): string {
  return JSON.stringify({
    report: 'r'.repeat(12_000),
    route: '/brands/:id',
    error_code: 'OFFER_CHANGED',
    request_id: '0b1f4d1e-6f0a-4a63-9a48-3f1d2c9a7b10',
    screenshot: `data:image/png;base64,${Buffer.alloc(
      ADMIN_V2_PROBLEM_REPORT_SCREENSHOT_MAX_BYTES,
      7,
    ).toString('base64')}`,
  });
}

const FORWARDER_ENV_KEYS = [
  'ADMIN_FORWARDER_SECRET',
  'RAILWAY_ENVIRONMENT',
  'RAILWAY_ENVIRONMENT_NAME',
  'RAILWAY_SERVICE_NAME',
  'RAILWAY_PROJECT_ID',
] as const;

/**
 * The 3 MiB parser is off unless PROBLEM_REPORT_LARGE_BODY is exactly '1'.
 * Specs that send a screenshot turn it on; the default-off spec deletes it.
 */
function useProblemReportLargeBody(on: boolean): void {
  const key = 'PROBLEM_REPORT_LARGE_BODY';
  let saved: string | undefined;
  beforeEach(() => {
    saved = process.env[key];
    if (on) process.env[key] = '1';
    else delete process.env[key];
  });
  afterEach(() => {
    if (saved === undefined) delete process.env[key];
    else process.env[key] = saved;
  });
}

/** Local development: no forwarder secret, not on Railway. The real values come back after. */
function useLocalEnv(): void {
  const saved: Partial<Record<(typeof FORWARDER_ENV_KEYS)[number], string>> =
    {};
  beforeEach(() => {
    for (const key of FORWARDER_ENV_KEYS) {
      saved[key] = process.env[key];
      delete process.env[key];
    }
  });
  afterEach(() => {
    for (const key of FORWARDER_ENV_KEYS) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    }
  });
}

/**
 * Real Nest wiring, as apps/api/src/main.ts installs it (see
 * body-parser-errors.e2e-like.spec.ts), listening on a port of its own: a
 * refusal that is decided before the body is read is only honest to test over
 * a socket the test controls.
 */
async function createApp(
  problemReportSlots = problemReportParseSlots(),
): Promise<{ app: NestExpressApplication; port: number }> {
  const moduleRef = await Test.createTestingModule({
    controllers: [ProblemReportStubController],
  }).compile();
  const app = moduleRef.createNestApplication<NestExpressApplication>({
    rawBody: true,
  });
  registerApiBodyParsers(app, memberMergeParseSlots(), problemReportSlots);
  app.useGlobalFilters(new SanitisedExceptionFilter());
  await app.init();
  await app.listen(0, '127.0.0.1');
  const port = (app.getHttpServer().address() as AddressInfo).port;
  return { app, port };
}

/** Polls in-process state; fails with what it last saw. */
async function eventually(
  what: string,
  read: () => number,
  want: number,
  timeoutMs = 5000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  let seen = read();
  while (seen !== want) {
    if (Date.now() > deadline) {
      throw new Error(
        `${what}: wanted ${want}, still ${seen} after ${timeoutMs} ms`,
      );
    }
    await new Promise((resolve) => setTimeout(resolve, 10));
    seen = read();
  }
}

describe('POST /admin/problem-reports carries a screenshot (#5710 E4)', () => {
  useLocalEnv();
  useProblemReportLargeBody(true);
  let app: NestExpressApplication;
  let port: number;
  let slots: ReturnType<typeof problemReportParseSlots>;
  let warnSpy: jest.SpyInstance;
  let errorSpy: jest.SpyInstance;

  beforeAll(async () => {
    warnSpy = jest
      .spyOn(Logger.prototype, 'warn')
      .mockImplementation(() => undefined);
    errorSpy = jest
      .spyOn(Logger.prototype, 'error')
      .mockImplementation(() => undefined);
    slots = problemReportParseSlots();
    ({ app, port } = await createApp(slots));
  });

  afterAll(async () => {
    if (app) await app.close();
    jest.restoreAllMocks();
  });

  beforeEach(() => {
    warnSpy.mockClear();
    errorSpy.mockClear();
  });

  afterEach(async () => {
    // Success, 413, 415 and 400 alike: no request leaves a slot taken.
    await eventually(
      'send parse slots after the request',
      () => slots.inFlight,
      0,
    );
  });

  const base = () => `http://127.0.0.1:${port}`;
  const postJson = (path: string, body: string) =>
    request(base())
      .post(path)
      .set('content-type', 'application/json')
      .send(body);

  it("given the contract's largest send (a PNG of 2 MiB) > then the route gets the parsed body, with no rawBody copy", async () => {
    const body = largestSend();
    // About 2.8 MB on the wire: base64 adds a third.
    expect(Buffer.byteLength(body)).toBeGreaterThan(2_800_000);
    expect(Buffer.byteLength(body)).toBeLessThan(
      PROBLEM_REPORT_JSON_LIMIT_BYTES,
    );

    const res = await postJson(ADMIN_V2_PROBLEM_REPORTS_PATH, body).expect(201);

    expect(res.body.screenshotChars).toBeGreaterThan(2_700_000);
    expect(res.body.rawBody).toBe(false);
    expect(errorSpy).not.toHaveBeenCalled();
  });

  it('given a small send > then the widened parser still keeps no rawBody', async () => {
    await postJson(ADMIN_V2_PROBLEM_REPORTS_PATH, '{"report":"a"}')
      .expect(201)
      .expect({ screenshotChars: 0, rawBody: false });
  });

  it('given a body of exactly 3 MiB > then it is still parsed', async () => {
    await postJson(
      ADMIN_V2_PROBLEM_REPORTS_PATH,
      jsonOfBytes(PROBLEM_REPORT_JSON_LIMIT_BYTES),
    ).expect(201);
  });

  it('given a body one byte over 3 MiB > then answers 413 with the sanitised envelope and logs at warn, never the body', async () => {
    // One byte over: the parser has read the limit when it answers, so there is
    // nothing left for the client to write into a socket the server is closing.
    const res = await postJson(
      ADMIN_V2_PROBLEM_REPORTS_PATH,
      jsonOfBytes(PROBLEM_REPORT_JSON_LIMIT_BYTES + 1),
    ).expect(413);

    expect(res.body).toEqual({
      statusCode: 413,
      message: 'Request body is too large',
      timestamp: expect.any(String),
      path: ADMIN_V2_PROBLEM_REPORTS_PATH,
    });
    expect(errorSpy).not.toHaveBeenCalled();
    expect(warnSpy).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(warnSpy.mock.calls)).not.toContain('xxxxxxxx');
  });

  it('given malformed JSON > then answers 400 and frees its slot', async () => {
    await postJson(ADMIN_V2_PROBLEM_REPORTS_PATH, '{"report":').expect(400);
  });

  it('given a gzip-encoded body > then still answers 415 (never inflated)', async () => {
    const res = await request(base())
      .post(ADMIN_V2_PROBLEM_REPORTS_PATH)
      .set('content-type', 'application/json')
      .set('content-encoding', 'gzip')
      .send(gzipSync(JSON.stringify({ report: 'a' })))
      .expect(415);

    expect(res.body.message).toBe('Unsupported request body encoding');
  });

  it('given a 300 KB urlencoded body > then answers 413: only JSON is widened', async () => {
    await request(base())
      .post(ADMIN_V2_PROBLEM_REPORTS_PATH)
      .set('content-type', 'application/x-www-form-urlencoded')
      .send(`value=${'x'.repeat(300 * 1024)}`)
      .expect(413);
  });

  it('given a query string > then the path still matches and the 3 MiB limit applies', async () => {
    const res = await postJson(
      `${ADMIN_V2_PROBLEM_REPORTS_PATH}?retry=1`,
      largestSend(),
    ).expect(201);

    expect(res.body.rawBody).toBe(false);
  });

  it('given the path in another case > then Express reaches the same route, but through the 256 KB parser', async () => {
    const otherCase = '/Admin/Problem-Reports';
    expect(otherCase.toLowerCase()).toBe(ADMIN_V2_PROBLEM_REPORTS_PATH);

    await postJson(otherCase, jsonOfBytes(300 * 1024)).expect(413);
    // Same handler, read by the global parser (it keeps rawBody).
    await postJson(otherCase, '{"report":"a"}')
      .expect(201)
      .expect({ screenshotChars: 0, rawBody: true });
  });

  it.each([
    ['another route', '/echo'],
    ['the email setting', `${ADMIN_V2_PROBLEM_REPORTS_PATH}/email`],
    ['a trailing slash', `${ADMIN_V2_PROBLEM_REPORTS_PATH}/`],
  ])(
    'given a 300 KB JSON body to %s > then the 256 KB limit still answers 413',
    async (_label, path) => {
      const body = jsonOfBytes(300 * 1024);
      expect(Buffer.byteLength(body)).toBeGreaterThan(GLOBAL_JSON_LIMIT_BYTES);

      await postJson(path, body).expect(413);
    },
  );

  it.each(['get', 'put', 'patch', 'delete'] as const)(
    'given %s on the send path with a 300 KB JSON body > then the 256 KB limit still answers 413',
    async (method) => {
      await request(base())
        [method](ADMIN_V2_PROBLEM_REPORTS_PATH)
        .set('content-type', 'application/json')
        .send(jsonOfBytes(300 * 1024))
        .expect(413);
    },
  );

  it('given GET on the send path with no body > then the route answers as before', async () => {
    await request(base())
      .get(ADMIN_V2_PROBLEM_REPORTS_PATH)
      .expect(200)
      .expect({ ok: true });
  });
});

describe('PROBLEM_REPORT_LARGE_BODY off keeps the 256 KB parser (#6098)', () => {
  useLocalEnv();
  useProblemReportLargeBody(false);
  let app: NestExpressApplication;
  let port: number;

  beforeAll(async () => {
    ({ app, port } = await createApp());
  });
  afterAll(async () => {
    if (app) await app.close();
  });

  const base = () => `http://127.0.0.1:${port}`;

  it('given a 300 KB JSON body on the exact send path > then the default limit answers 413 and the body is not accepted', async () => {
    const res = await request(base())
      .post(ADMIN_V2_PROBLEM_REPORTS_PATH)
      .set('content-type', 'application/json')
      .send(jsonOfBytes(300 * 1024));

    expect(res.status).toBe(413);
    expect(res.status).not.toBe(201);
  });

  it('given a small send > then the global parser still accepts it', async () => {
    await request(base())
      .post(ADMIN_V2_PROBLEM_REPORTS_PATH)
      .set('content-type', 'application/json')
      .send('{"report":"a"}')
      .expect(201)
      .expect({ screenshotChars: 0, rawBody: true });
  });
});
