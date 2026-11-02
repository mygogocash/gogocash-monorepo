import 'reflect-metadata';
import { once } from 'node:events';
import {
  OutgoingMessage,
  request as httpRequest,
  type ClientRequest,
  type IncomingHttpHeaders,
} from 'node:http';
import { connect, type AddressInfo, type Socket } from 'node:net';
import { gzipSync } from 'node:zlib';
import {
  Body,
  type CanActivate,
  Controller,
  Delete,
  Get,
  Injectable,
  Logger,
  Patch,
  Post,
  Put,
  Req,
  UseGuards,
} from '@nestjs/common';
import { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import {
  ADMIN_V2_MEMBER_MERGE_FILE_NAME_MAX_LENGTH,
  ADMIN_V2_MEMBER_MERGE_ID_MAX_LENGTH,
  ADMIN_V2_MEMBER_MERGE_MAX_PICTURE_BYTES,
  ADMIN_V2_MEMBER_MERGE_MAX_PICTURES,
  ADMIN_V2_MEMBER_MERGE_PATH,
  ADMIN_V2_MEMBER_MERGE_REASON_MAX_LENGTH,
  ADMIN_V2_MEMBER_MERGE_SWITCH,
} from '@gogocash/contracts';
import request from 'supertest';

import {
  memberMergeParseSlots,
  registerApiBodyParsers,
  type MemberMergeParseSlots,
} from './register-api-body-parsers';
import { SanitisedExceptionFilter } from './sanitised-exception.filter';

type RawBodyRequest = { rawBody?: unknown };

@Controller()
class EchoController {
  @Post('echo')
  echo(@Req() req: RawBodyRequest) {
    return { ok: true, rawBody: Buffer.isBuffer(req.rawBody) };
  }
}

/**
 * Stands in for the #4336 write, which is not built yet. It answers with what
 * the parser handed over, so a 201 proves the body was parsed, not skipped,
 * and `rawBody` shows which parser read it. No guard runs here: this spec
 * pins the parser, not who may merge.
 */
@Controller('admin/member-merges')
class MemberMergeStubController {
  @Post()
  merge(
    @Body() body: { pictures?: Array<{ dataBase64?: unknown }> },
    @Req() req: RawBodyRequest,
  ) {
    const pictures = Array.isArray(body?.pictures) ? body.pictures : [];
    return {
      pictures: pictures.length,
      base64Chars: pictures.reduce(
        (sum, picture) =>
          sum +
          (typeof picture?.dataBase64 === 'string'
            ? picture.dataBase64.length
            : 0),
        0,
      ),
      rawBody: Buffer.isBuffer(req.rawBody),
    };
  }

  @Post('preview')
  previewWrite() {
    return { ok: true };
  }

  @Get()
  read() {
    return { ok: true };
  }

  @Put()
  replace() {
    return { ok: true };
  }

  @Patch()
  change() {
    return { ok: true };
  }

  @Delete()
  remove() {
    return { ok: true };
  }
}

/** #5129: pinned here on purpose, not imported, so a change shows in review. */
const MEMBER_MERGE_JSON_LIMIT_BYTES = 6 * 1024 * 1024;
const GLOBAL_JSON_LIMIT_BYTES = 256 * 1024;
const MEMBER_MERGE_MAX_CONCURRENT_PARSES = 2;
const MEMBER_MERGE_BUSY_MESSAGE =
  'The server is busy receiving another account merge. Try again in a few seconds.';

/**
 * The contract's largest write: every field at its maximum length. With
 * `pictureBytes` above the contract's maximum it is a write the route must
 * refuse with the contract's 400, which it can only do if the parser lets it
 * through.
 */
function largestMemberMergeWrite(
  pictureBytes: number = ADMIN_V2_MEMBER_MERGE_MAX_PICTURE_BYTES,
): string {
  const picture = (index: number) => ({
    fileName: `${'p'.repeat(ADMIN_V2_MEMBER_MERGE_FILE_NAME_MAX_LENGTH - 6)}-${index}.jpg`,
    contentType: 'image/jpeg',
    dataBase64: Buffer.alloc(pictureBytes, index + 1).toString('base64'),
  });
  return JSON.stringify({
    keptUserId: 'a'.repeat(24),
    closedUserId: 'b'.repeat(24),
    reason: 'r'.repeat(ADMIN_V2_MEMBER_MERGE_REASON_MAX_LENGTH),
    mergeId: 'm'.repeat(ADMIN_V2_MEMBER_MERGE_ID_MAX_LENGTH),
    confirmed: true,
    pictures: Array.from(
      { length: ADMIN_V2_MEMBER_MERGE_MAX_PICTURES },
      (_, index) => picture(index),
    ),
  });
}

/** A JSON object of exactly `bytes` bytes. */
function jsonOfBytes(bytes: number): string {
  const wrapper = '{"v":""}'.length;
  return `{"v":"${'x'.repeat(bytes - wrapper)}"}`;
}

const MERGE_ENV_KEYS = [
  'MEMBER_MERGE_ENABLED',
  'ADMIN_FORWARDER_SECRET',
  'RAILWAY_ENVIRONMENT',
  'RAILWAY_ENVIRONMENT_NAME',
  'RAILWAY_SERVICE_NAME',
  'RAILWAY_PROJECT_ID',
] as const;

/**
 * Each test starts as local development with merging switched on: the switch
 * is `1`, no forwarder secret, not on Railway. The real values come back after.
 */
function useMergeOnLocalEnv(): void {
  const saved: Partial<Record<(typeof MERGE_ENV_KEYS)[number], string>> = {};
  beforeEach(() => {
    for (const key of MERGE_ENV_KEYS) {
      saved[key] = process.env[key];
      delete process.env[key];
    }
    process.env.MEMBER_MERGE_ENABLED = '1';
  });
  afterEach(() => {
    for (const key of MERGE_ENV_KEYS) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    }
  });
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

/**
 * Real Nest wiring, not a bare Express app: the body parsers come from
 * registerApiBodyParsers and the filter is installed the way apps/api/src/main.ts
 * installs it (rawBody on the app, then the parsers, then the filter). A test
 * that skips the filter cannot see the 500 that clients got for a 413 or 415.
 */
async function createBodyParserApp(
  slots: MemberMergeParseSlots,
): Promise<NestExpressApplication> {
  const moduleRef = await Test.createTestingModule({
    controllers: [EchoController, MemberMergeStubController],
  }).compile();
  const app = moduleRef.createNestApplication<NestExpressApplication>({
    rawBody: true,
  });
  registerApiBodyParsers(app, slots);
  app.useGlobalFilters(new SanitisedExceptionFilter());
  await app.init();
  return app;
}

describe('body-parser refusals through the real Nest wiring', () => {
  let app: NestExpressApplication;
  let slots: MemberMergeParseSlots;
  let warnSpy: jest.SpyInstance;
  let errorSpy: jest.SpyInstance;

  beforeAll(async () => {
    warnSpy = jest
      .spyOn(Logger.prototype, 'warn')
      .mockImplementation(() => undefined);
    errorSpy = jest
      .spyOn(Logger.prototype, 'error')
      .mockImplementation(() => undefined);

    slots = memberMergeParseSlots();
    app = await createBodyParserApp(slots);
  });

  afterAll(async () => {
    if (app) await app.close();
    jest.restoreAllMocks();
  });

  beforeEach(() => {
    warnSpy.mockClear();
    errorSpy.mockClear();
  });

  it('given a gzip-encoded body > then answers 415 with the sanitised envelope and logs at warn', async () => {
    const res = await request(app.getHttpServer())
      .post('/echo')
      .set('content-type', 'application/json')
      .set('content-encoding', 'gzip')
      .send(gzipSync(JSON.stringify({ value: 1 })))
      .expect(415);

    expect(res.body).toEqual({
      statusCode: 415,
      message: 'Unsupported request body encoding',
      timestamp: expect.any(String),
      path: '/echo',
    });
    expect(errorSpy).not.toHaveBeenCalled();
    expect(warnSpy).toHaveBeenCalledTimes(1);
  });

  it('given a body over the 256kb JSON limit > then answers 413 with the sanitised envelope and logs at warn', async () => {
    const res = await request(app.getHttpServer())
      .post('/echo')
      .set('content-type', 'application/json')
      .send(JSON.stringify({ value: 'x'.repeat(300 * 1024) }))
      .expect(413);

    expect(res.body).toEqual({
      statusCode: 413,
      message: 'Request body is too large',
      timestamp: expect.any(String),
      path: '/echo',
    });
    expect(errorSpy).not.toHaveBeenCalled();
    expect(warnSpy).toHaveBeenCalledTimes(1);
  });

  it('given malformed JSON > then still answers 400', async () => {
    const res = await request(app.getHttpServer())
      .post('/echo')
      .set('content-type', 'application/json')
      .send('{"value":')
      .expect(400);

    expect(res.body.statusCode).toBe(400);
  });

  it('given valid JSON > then the route still answers 201 and keeps rawBody for signature checks', async () => {
    await request(app.getHttpServer())
      .post('/echo')
      .set('content-type', 'application/json')
      .send({ value: 1 })
      .expect(201)
      .expect({ ok: true, rawBody: true });
  });

  describe('POST /admin/member-merges carries pictures (#5129)', () => {
    useMergeOnLocalEnv();

    afterEach(async () => {
      // Success, 413, 415 and 400 alike: no request leaves a slot taken.
      await eventually(
        'merge parse slots after the request',
        () => slots.inFlight,
        0,
      );
    });

    const postJson = (path: string, body: string) =>
      request(app.getHttpServer())
        .post(path)
        .set('content-type', 'application/json')
        .send(body);

    it("given the contract's largest write (4 pictures of 1 MB) > then the route gets the parsed body, with no rawBody copy", async () => {
      const body = largestMemberMergeWrite();
      // About 5.6 MB on the wire: base64 adds a third to each picture.
      expect(Buffer.byteLength(body)).toBeGreaterThan(5_500_000);
      expect(Buffer.byteLength(body)).toBeLessThan(
        MEMBER_MERGE_JSON_LIMIT_BYTES,
      );

      const res = await postJson(ADMIN_V2_MEMBER_MERGE_PATH, body).expect(201);

      expect(res.body).toEqual({
        pictures: ADMIN_V2_MEMBER_MERGE_MAX_PICTURES,
        base64Chars:
          ADMIN_V2_MEMBER_MERGE_MAX_PICTURES *
          Math.ceil(ADMIN_V2_MEMBER_MERGE_MAX_PICTURE_BYTES / 3) *
          4,
        rawBody: false,
      });
      expect(errorSpy).not.toHaveBeenCalled();
    });

    it('given a small merge write > then the widened parser still keeps no rawBody', async () => {
      await postJson(ADMIN_V2_MEMBER_MERGE_PATH, '{"pictures":[]}')
        .expect(201)
        .expect({ pictures: 0, base64Chars: 0, rawBody: false });
    });

    it("given four pictures of 1.1 MB > then the route still gets them, so it can answer the contract's 400 and not a 413", async () => {
      const overPictureBytes = Math.ceil(
        ADMIN_V2_MEMBER_MERGE_MAX_PICTURE_BYTES * 1.1,
      );
      const body = largestMemberMergeWrite(overPictureBytes);
      expect(Buffer.byteLength(body)).toBeLessThan(
        MEMBER_MERGE_JSON_LIMIT_BYTES,
      );

      const res = await postJson(ADMIN_V2_MEMBER_MERGE_PATH, body).expect(201);

      expect(res.body.pictures).toBe(ADMIN_V2_MEMBER_MERGE_MAX_PICTURES);
    });

    it('given a body of exactly 6 MB > then it is still parsed', async () => {
      await postJson(
        ADMIN_V2_MEMBER_MERGE_PATH,
        jsonOfBytes(MEMBER_MERGE_JSON_LIMIT_BYTES),
      ).expect(201);
    });

    it('given a body one byte over 6 MB > then answers 413 with the sanitised envelope and logs at warn', async () => {
      const res = await postJson(
        ADMIN_V2_MEMBER_MERGE_PATH,
        jsonOfBytes(MEMBER_MERGE_JSON_LIMIT_BYTES + 1),
      ).expect(413);

      expect(res.body).toEqual({
        statusCode: 413,
        message: 'Request body is too large',
        timestamp: expect.any(String),
        path: ADMIN_V2_MEMBER_MERGE_PATH,
      });
      expect(errorSpy).not.toHaveBeenCalled();
      expect(warnSpy).toHaveBeenCalledTimes(1);
    });

    it('given malformed JSON > then answers 400 and frees its slot', async () => {
      await postJson(ADMIN_V2_MEMBER_MERGE_PATH, '{"pictures":').expect(400);
    });

    it('given a gzip-encoded body > then still answers 415 (never inflated)', async () => {
      const res = await request(app.getHttpServer())
        .post(ADMIN_V2_MEMBER_MERGE_PATH)
        .set('content-type', 'application/json')
        .set('content-encoding', 'gzip')
        .send(gzipSync(JSON.stringify({ value: 1 })))
        .expect(415);

      expect(res.body.message).toBe('Unsupported request body encoding');
      expect(errorSpy).not.toHaveBeenCalled();
    });

    it('given a 300 KB urlencoded body > then answers 413: only JSON is widened', async () => {
      await request(app.getHttpServer())
        .post(ADMIN_V2_MEMBER_MERGE_PATH)
        .set('content-type', 'application/x-www-form-urlencoded')
        .send(`value=${'x'.repeat(300 * 1024)}`)
        .expect(413);
    });

    it('given a query string > then the path still matches and the 6 MB limit applies', async () => {
      const res = await postJson(
        `${ADMIN_V2_MEMBER_MERGE_PATH}?retry=1`,
        largestMemberMergeWrite(),
      ).expect(201);

      expect(res.body.pictures).toBe(ADMIN_V2_MEMBER_MERGE_MAX_PICTURES);
      expect(res.body.rawBody).toBe(false);
    });

    it('given the path in another case > then Express reaches the same route, but through the 256 KB parser', async () => {
      const otherCase = '/Admin/Member-Merges';
      expect(otherCase.toLowerCase()).toBe(ADMIN_V2_MEMBER_MERGE_PATH);

      await postJson(otherCase, jsonOfBytes(300 * 1024)).expect(413);
      // Same handler, read by the global parser (it keeps rawBody).
      await postJson(otherCase, '{"pictures":[]}')
        .expect(201)
        .expect({ pictures: 0, base64Chars: 0, rawBody: true });
    });

    it.each([
      ['another route', '/echo'],
      ['the preview path', `${ADMIN_V2_MEMBER_MERGE_PATH}/preview`],
      ['a trailing slash', `${ADMIN_V2_MEMBER_MERGE_PATH}/`],
    ])(
      'given a 300 KB JSON body to %s > then the 256 KB limit still answers 413',
      async (_label, path) => {
        const body = jsonOfBytes(300 * 1024);
        expect(Buffer.byteLength(body)).toBeGreaterThan(
          GLOBAL_JSON_LIMIT_BYTES,
        );

        await postJson(path, body).expect(413);
      },
    );

    it.each(['get', 'put', 'patch', 'delete'] as const)(
      'given %s on the merge path with a 300 KB JSON body > then the 256 KB limit still answers 413',
      async (method) => {
        await request(app.getHttpServer())
          [method](ADMIN_V2_MEMBER_MERGE_PATH)
          .set('content-type', 'application/json')
          .send(jsonOfBytes(300 * 1024))
          .expect(413);
      },
    );

    it('given GET on the merge path with no body > then the route answers as before', async () => {
      await request(app.getHttpServer())
        .get(ADMIN_V2_MEMBER_MERGE_PATH)
        .expect(200)
        .expect({ ok: true });
    });

    describe('while merging is switched off (MEMBER_MERGE_ENABLED is not 1)', () => {
      it('names the same switch as the contract', () => {
        expect(ADMIN_V2_MEMBER_MERGE_SWITCH).toBe('MEMBER_MERGE_ENABLED');
      });

      it.each([
        ['unset', undefined],
        ['0', '0'],
        ['true', 'true'],
        ['padded', ' 1 '],
        ['empty', ''],
      ])(
        'given the switch %s > then a 300 KB merge write gets the 256 KB limit (413)',
        async (_label, value) => {
          if (value === undefined) delete process.env.MEMBER_MERGE_ENABLED;
          else process.env.MEMBER_MERGE_ENABLED = value;

          await postJson(
            ADMIN_V2_MEMBER_MERGE_PATH,
            jsonOfBytes(300 * 1024),
          ).expect(413);
        },
      );

      it('given the switch unset > then a small write is read by the global parser, as before this change', async () => {
        delete process.env.MEMBER_MERGE_ENABLED;

        await postJson(ADMIN_V2_MEMBER_MERGE_PATH, '{"pictures":[]}')
          .expect(201)
          .expect({ pictures: 0, base64Chars: 0, rawBody: true });
      });

      it('reads the switch on every request: turning it off stops the 6 MB parse at once', async () => {
        await postJson(
          ADMIN_V2_MEMBER_MERGE_PATH,
          jsonOfBytes(300 * 1024),
        ).expect(201);

        process.env.MEMBER_MERGE_ENABLED = '0';

        await postJson(
          ADMIN_V2_MEMBER_MERGE_PATH,
          jsonOfBytes(300 * 1024),
        ).expect(413);
      });
    });

    describe('when the API has a forwarder secret (every deployed API)', () => {
      const secret = 'forwarder-secret-for-tests';

      beforeEach(() => {
        process.env.ADMIN_FORWARDER_SECRET = secret;
      });

      it('given the admin server forwards the write > then the pictures are parsed', async () => {
        const res = await request(app.getHttpServer())
          .post(ADMIN_V2_MEMBER_MERGE_PATH)
          .set('content-type', 'application/json')
          .set('x-admin-forwarder', secret)
          .send(largestMemberMergeWrite())
          .expect(201);

        expect(res.body.pictures).toBe(ADMIN_V2_MEMBER_MERGE_MAX_PICTURES);
      });

      it('given the admin server forwards the write while merging is off > then the 256 KB limit answers 413', async () => {
        delete process.env.MEMBER_MERGE_ENABLED;

        await request(app.getHttpServer())
          .post(ADMIN_V2_MEMBER_MERGE_PATH)
          .set('content-type', 'application/json')
          .set('x-admin-forwarder', secret)
          .send(jsonOfBytes(300 * 1024))
          .expect(413);
      });

      it('given a caller without the forwarder header > then the 256 KB limit answers 413', async () => {
        await postJson(
          ADMIN_V2_MEMBER_MERGE_PATH,
          jsonOfBytes(300 * 1024),
        ).expect(413);
      });

      it('given a wrong forwarder header > then the 256 KB limit answers 413', async () => {
        await request(app.getHttpServer())
          .post(ADMIN_V2_MEMBER_MERGE_PATH)
          .set('content-type', 'application/json')
          .set('x-admin-forwarder', 'not-the-secret')
          .send(jsonOfBytes(300 * 1024))
          .expect(413);
      });

      it('given the forwarder header > then a small write is still parsed as before', async () => {
        await request(app.getHttpServer())
          .post(ADMIN_V2_MEMBER_MERGE_PATH)
          .set('content-type', 'application/json')
          .set('x-admin-forwarder', secret)
          .send({ pictures: [] })
          .expect(201)
          .expect({ pictures: 0, base64Chars: 0, rawBody: false });
      });
    });

    it('given a deployed API with no forwarder secret > then it fails closed to the 256 KB limit', async () => {
      process.env.RAILWAY_ENVIRONMENT = 'production';

      await postJson(
        ADMIN_V2_MEMBER_MERGE_PATH,
        jsonOfBytes(300 * 1024),
      ).expect(413);
    });
  });
});

/** A merge write that sends its headers and the first bytes, then waits. */
function holdLargeWrite(port: number): ClientRequest {
  const req = httpRequest({
    host: '127.0.0.1',
    port,
    method: 'POST',
    path: ADMIN_V2_MEMBER_MERGE_PATH,
    agent: false,
    headers: {
      'content-type': 'application/json',
      'content-length': String(5 * 1024 * 1024),
    },
  });
  // Destroyed on purpose at the end of each test.
  req.on('error', () => undefined);
  req.write('{"pictures":[');
  return req;
}

/**
 * A merge write that announces 5 MB and never sends a byte of it. An answer
 * can only come from a decision made before the body is read.
 */
function headersOnlyWrite(
  port: number,
  timeoutMs = 5000,
): Promise<{ status: number; headers: IncomingHttpHeaders; body: string }> {
  return new Promise((resolve, reject) => {
    const req = httpRequest({
      host: '127.0.0.1',
      port,
      method: 'POST',
      path: ADMIN_V2_MEMBER_MERGE_PATH,
      agent: false,
      headers: {
        'content-type': 'application/json',
        'content-length': String(5 * 1024 * 1024),
      },
    });
    const timer = setTimeout(() => {
      req.destroy();
      reject(
        new Error(
          `no answer within ${timeoutMs} ms: the server waited for the body`,
        ),
      );
    }, timeoutMs);
    req.on('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
    req.on('response', (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (chunk: string) => {
        body += chunk;
      });
      res.on('end', () => {
        clearTimeout(timer);
        req.destroy();
        resolve({ status: res.statusCode ?? 0, headers: res.headers, body });
      });
    });
    req.flushHeaders();
  });
}

describe('at most two 6 MB merge parses at once (#5129)', () => {
  let app: NestExpressApplication;
  let slots: MemberMergeParseSlots;
  let port: number;
  const held: ClientRequest[] = [];

  useMergeOnLocalEnv();

  beforeAll(async () => {
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    slots = memberMergeParseSlots();
    app = await createBodyParserApp(slots);
    await app.listen(0, '127.0.0.1');
    port = (app.getHttpServer().address() as AddressInfo).port;
  });

  afterEach(async () => {
    for (const req of held.splice(0)) req.destroy();
    await eventually(
      'merge parse slots after the test',
      () => slots.inFlight,
      0,
    );
  });

  afterAll(async () => {
    if (app) await app.close();
    jest.restoreAllMocks();
  });

  it('holds two writes in flight and answers the third 503 before reading its body', async () => {
    held.push(holdLargeWrite(port));
    await eventually('first write holds a slot', () => slots.inFlight, 1);
    held.push(holdLargeWrite(port));
    await eventually(
      'second write holds a slot',
      () => slots.inFlight,
      MEMBER_MERGE_MAX_CONCURRENT_PARSES,
    );

    const third = await headersOnlyWrite(port);

    expect(third.status).toBe(503);
    expect(third.headers['retry-after']).toBe('5');
    expect(JSON.parse(third.body)).toEqual({
      statusCode: 503,
      message: MEMBER_MERGE_BUSY_MESSAGE,
      timestamp: expect.any(String),
      path: ADMIN_V2_MEMBER_MERGE_PATH,
    });
    expect(slots.inFlight).toBe(MEMBER_MERGE_MAX_CONCURRENT_PARSES);
  }, 20_000);

  it('frees the slot of an aborted write, so the next write is parsed', async () => {
    held.push(holdLargeWrite(port), holdLargeWrite(port));
    await eventually(
      'two writes hold both slots',
      () => slots.inFlight,
      MEMBER_MERGE_MAX_CONCURRENT_PARSES,
    );

    held[0].destroy();
    await eventually(
      'the aborted write frees its slot',
      () => slots.inFlight,
      1,
    );

    const res = await request(`http://127.0.0.1:${port}`)
      .post(ADMIN_V2_MEMBER_MERGE_PATH)
      .set('content-type', 'application/json')
      .send(largestMemberMergeWrite())
      .expect(201);
    expect(res.body.pictures).toBe(ADMIN_V2_MEMBER_MERGE_MAX_PICTURES);
    await eventually(
      'the finished write frees its slot',
      () => slots.inFlight,
      1,
    );
  }, 20_000);

  it('does not count requests that the 256 KB parser reads', async () => {
    held.push(holdLargeWrite(port), holdLargeWrite(port));
    await eventually(
      'two writes hold both slots',
      () => slots.inFlight,
      MEMBER_MERGE_MAX_CONCURRENT_PARSES,
    );

    await request(`http://127.0.0.1:${port}`)
      .post('/echo')
      .set('content-type', 'application/json')
      .send({ value: 1 })
      .expect(201);
    process.env.MEMBER_MERGE_ENABLED = '0';
    await request(`http://127.0.0.1:${port}`)
      .post(ADMIN_V2_MEMBER_MERGE_PATH)
      .set('content-type', 'application/json')
      .send({ pictures: [] })
      .expect(201);
  }, 20_000);
});

/**
 * Stands in for AuthAdminGuard's awaited admin lookup, the window #5139's
 * review measured: the guard waits until the test opens the gate.
 */
const slowGuardGate = {
  entered: 0,
  open: () => undefined as void,
  wait(): Promise<void> {
    this.entered += 1;
    return new Promise<void>((resolve) => {
      this.open = resolve;
    });
  },
};

@Injectable()
class SlowAdminLookupGuard implements CanActivate {
  async canActivate(): Promise<boolean> {
    await slowGuardGate.wait();
    return true;
  }
}

const handlerSaw: unknown[] = [];

@Controller('admin/member-merges')
@UseGuards(SlowAdminLookupGuard)
class GuardedMemberMergeStubController {
  @Post()
  merge(@Body() body: unknown) {
    handlerSaw.push(body);
    return { ok: true };
  }
}

describe('a merge write whose client leaves before its guards finish (#4336 slice B1, #5139 L1)', () => {
  let app: NestExpressApplication;
  let slots: MemberMergeParseSlots;
  let port: number;

  useMergeOnLocalEnv();

  beforeAll(async () => {
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    slots = memberMergeParseSlots();
    const moduleRef = await Test.createTestingModule({
      controllers: [GuardedMemberMergeStubController],
      providers: [SlowAdminLookupGuard],
    }).compile();
    app = moduleRef.createNestApplication<NestExpressApplication>({
      rawBody: true,
    });
    registerApiBodyParsers(app, slots);
    app.useGlobalFilters(new SanitisedExceptionFilter());
    await app.init();
    await app.listen(0, '127.0.0.1');
    port = (app.getHttpServer().address() as AddressInfo).port;
  });

  afterAll(async () => {
    if (app) await app.close();
    jest.restoreAllMocks();
  });

  it('frees the slot and drops the parsed body, so the handler never holds it', async () => {
    slowGuardGate.entered = 0;
    handlerSaw.length = 0;
    const body = largestMemberMergeWrite();
    const req = httpRequest({
      host: '127.0.0.1',
      port,
      method: 'POST',
      path: ADMIN_V2_MEMBER_MERGE_PATH,
      agent: false,
      headers: {
        'content-type': 'application/json',
        'content-length': String(Buffer.byteLength(body)),
      },
    });
    req.on('error', () => undefined);
    req.end(body);

    await eventually('the guard is reached', () => slowGuardGate.entered, 1);
    expect(slots.inFlight).toBe(1);

    req.destroy();
    await eventually(
      'the slot is freed once the client is gone',
      () => slots.inFlight,
      0,
    );

    slowGuardGate.open();
    await eventually('the handler ran', () => handlerSaw.length, 1);
    expect(handlerSaw[0]).toBeUndefined();
  }, 20_000);

  it('a client that stays keeps its slot through the guard until the answer is sent', async () => {
    slowGuardGate.entered = 0;
    handlerSaw.length = 0;
    const answer = request(`http://127.0.0.1:${port}`)
      .post(ADMIN_V2_MEMBER_MERGE_PATH)
      .set('content-type', 'application/json')
      .send({ pictures: [] })
      .then((res) => res);

    await eventually('the guard is reached', () => slowGuardGate.entered, 1);
    expect(slots.inFlight).toBe(1);
    slowGuardGate.open();
    expect((await answer).status).toBe(201);
    expect(handlerSaw).toEqual([{ pictures: [] }]);
    await eventually(
      'the answered write frees its slot',
      () => slots.inFlight,
      0,
    );
  }, 20_000);
});

/** An answer the test holds open, so a write pipelined behind it waits. */
const slowAnswerGate = {
  open: () => undefined as void,
  wait(): Promise<void> {
    return new Promise<void>((resolve) => {
      this.open = resolve;
    });
  },
};

const pipelinedSaw: unknown[] = [];

@Controller()
class PipelinedMemberMergeStubController {
  @Get('slow-answer')
  async slow() {
    await slowAnswerGate.wait();
    return { slow: true };
  }

  @Post('admin/member-merges')
  merge(@Body() body: unknown) {
    pipelinedSaw.push(body);
    return { ok: true };
  }
}

/**
 * Node 24 and 26.0's `OutgoingMessage.destroy()`: a response that has no
 * socket yet (a pipelined answer queued behind another) only destroys the
 * socket once it is assigned, and emits no 'close'. Node 26.1 and later also
 * emit 'close' on the next tick. Returns the restore.
 */
function useNode24ResponseDestroy(): () => void {
  const original = OutgoingMessage.prototype.destroy;
  OutgoingMessage.prototype.destroy = function destroy(
    this: OutgoingMessage,
    error?: Error,
  ) {
    const self = this as OutgoingMessage & { destroyed: boolean };
    if (self.destroyed) return this;
    self.destroyed = true;
    if (this.socket) this.socket.destroy(error);
    else this.once('socket', (late: Socket) => late.destroy(error));
    return this;
  } as typeof original;
  return () => {
    OutgoingMessage.prototype.destroy = original;
  };
}

/**
 * #5199 security review S1: a merge write pipelined behind a slow answer
 * holds a slot while its body trickles in. At the slot limit the connection
 * is closed and the write is ended, so the rest of its body, arriving later,
 * never reaches a guard or the handler and never parses without a slot. Run
 * under this runtime's `destroy()` and under Node 24's, which emits no
 * 'close' for a response that has no socket yet.
 */
describe('a merge write pipelined behind a slow answer, its body finished after the slot limit (#5199 S1)', () => {
  const HOLD_LIMIT_MS = 300;
  let app: NestExpressApplication;
  let slots: MemberMergeParseSlots;
  let port: number;

  useMergeOnLocalEnv();

  beforeAll(async () => {
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    slots = memberMergeParseSlots(2, HOLD_LIMIT_MS);
    const moduleRef = await Test.createTestingModule({
      controllers: [PipelinedMemberMergeStubController],
    }).compile();
    app = moduleRef.createNestApplication<NestExpressApplication>({
      rawBody: true,
    });
    registerApiBodyParsers(app, slots);
    app.useGlobalFilters(new SanitisedExceptionFilter());
    await app.init();
    await app.listen(0, '127.0.0.1');
    port = (app.getHttpServer().address() as AddressInfo).port;
  });

  afterAll(async () => {
    slowAnswerGate.open();
    if (app) await app.close();
    jest.restoreAllMocks();
  });

  it.each(['this runtime', 'Node 24'])(
    '%s destroy(): no handler runs, the slot is free and the connection closed',
    async (runtime) => {
      const restore =
        runtime === 'Node 24' ? useNode24ResponseDestroy() : () => undefined;
      const socket = connect(port, '127.0.0.1');
      try {
        pipelinedSaw.length = 0;
        socket.on('error', () => undefined);
        let closed = 0;
        socket.on('close', () => (closed = 1));
        await once(socket, 'connect');
        const body = JSON.stringify({
          pictures: [{ dataBase64: 'x'.repeat(200_000) }],
        });
        socket.write(
          'GET /slow-answer HTTP/1.1\r\nHost: x\r\n\r\n' +
            `POST ${ADMIN_V2_MEMBER_MERGE_PATH} HTTP/1.1\r\nHost: x\r\n` +
            'Content-Type: application/json\r\n' +
            `Content-Length: ${Buffer.byteLength(body)}\r\n\r\n` +
            body.slice(0, 10),
        );
        await eventually(
          'the pipelined write holds a slot',
          () => slots.inFlight,
          1,
        );

        // Past the limit, the rest of the body arrives (if it still can).
        await new Promise((resolve) => setTimeout(resolve, HOLD_LIMIT_MS * 2));
        if (!socket.destroyed) socket.write(body.slice(10));
        await new Promise((resolve) => setTimeout(resolve, 300));

        expect(pipelinedSaw).toEqual([]);
        expect(slots.inFlight).toBe(0);
        await eventually('the connection is closed', () => closed, 1, 1000);
      } finally {
        socket.destroy();
        slowAnswerGate.open();
        restore();
      }
    },
    20_000,
  );
});
