import 'reflect-metadata';
import { gzipSync } from 'node:zlib';
import {
  Body,
  Controller,
  Delete,
  Get,
  Logger,
  Patch,
  Post,
  Put,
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
} from '@gogocash/contracts';
import request from 'supertest';

import { registerApiBodyParsers } from './register-api-body-parsers';
import { SanitisedExceptionFilter } from './sanitised-exception.filter';

@Controller()
class EchoController {
  @Post('echo')
  echo() {
    return { ok: true };
  }
}

/**
 * Stands in for the #4336 write, which is not built yet. It answers with what
 * the parser handed over, so a 201 proves the body was parsed, not skipped.
 * No guard runs here: this spec pins the parser, not who may merge.
 */
@Controller('admin/member-merges')
class MemberMergeStubController {
  @Post()
  merge(@Body() body: { pictures?: Array<{ dataBase64?: unknown }> }) {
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

const FORWARDER_ENV_KEYS = [
  'ADMIN_FORWARDER_SECRET',
  'RAILWAY_ENVIRONMENT',
  'RAILWAY_ENVIRONMENT_NAME',
  'RAILWAY_SERVICE_NAME',
  'RAILWAY_PROJECT_ID',
] as const;

/**
 * Real Nest wiring, not a bare Express app: the body parsers come from
 * registerApiBodyParsers and the filter is installed the way apps/api/src/main.ts
 * installs it (rawBody on the app, then the parsers, then the filter). A test
 * that skips the filter cannot see the 500 that clients got for a 413 or 415.
 */
describe('body-parser refusals through the real Nest wiring', () => {
  let app: NestExpressApplication;
  let warnSpy: jest.SpyInstance;
  let errorSpy: jest.SpyInstance;

  beforeAll(async () => {
    warnSpy = jest
      .spyOn(Logger.prototype, 'warn')
      .mockImplementation(() => undefined);
    errorSpy = jest
      .spyOn(Logger.prototype, 'error')
      .mockImplementation(() => undefined);

    const moduleRef = await Test.createTestingModule({
      controllers: [EchoController, MemberMergeStubController],
    }).compile();

    app = moduleRef.createNestApplication<NestExpressApplication>({
      rawBody: true,
    });
    registerApiBodyParsers(app);
    app.useGlobalFilters(new SanitisedExceptionFilter());
    await app.init();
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

  it('given valid JSON > then the route still answers 201', async () => {
    await request(app.getHttpServer())
      .post('/echo')
      .set('content-type', 'application/json')
      .send({ value: 1 })
      .expect(201);
  });

  describe('POST /admin/member-merges carries pictures (#5129)', () => {
    const savedEnv: Partial<
      Record<(typeof FORWARDER_ENV_KEYS)[number], string>
    > = {};

    beforeEach(() => {
      // Local development and unit tests: no forwarder secret, not on Railway.
      for (const key of FORWARDER_ENV_KEYS) {
        savedEnv[key] = process.env[key];
        delete process.env[key];
      }
    });

    afterEach(() => {
      for (const key of FORWARDER_ENV_KEYS) {
        if (savedEnv[key] === undefined) delete process.env[key];
        else process.env[key] = savedEnv[key];
      }
    });

    const postJson = (path: string, body: string) =>
      request(app.getHttpServer())
        .post(path)
        .set('content-type', 'application/json')
        .send(body);

    it("given the contract's largest write (4 pictures of 1 MB) > then the route gets the parsed body", async () => {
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
      });
      expect(errorSpy).not.toHaveBeenCalled();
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
          .expect({ pictures: 0, base64Chars: 0 });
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
