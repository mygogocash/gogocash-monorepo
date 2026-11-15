import 'reflect-metadata';
import {
  type CallHandler,
  type CanActivate,
  Controller,
  Delete,
  Get,
  Head,
  Injectable,
  Logger,
  type NestInterceptor,
  Options,
  Patch,
  Post,
  Put,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import request from 'supertest';

import {
  MAINTENANCE_RETRY_AFTER_SECONDS,
  MAINTENANCE_WRITES_FROZEN_ENV,
  MAINTENANCE_WRITES_PAUSED_CODE,
  MAINTENANCE_WRITES_PAUSED_MESSAGE,
  isFrozenWriteMethod,
  isMaintenanceWritesFrozen,
  maintenanceWritesState,
  registerMaintenanceWritesGate,
} from './maintenance-gate';
import { registerApiBodyParsers } from './register-api-body-parsers';
import { SanitisedExceptionFilter } from './sanitised-exception.filter';

/** Pinned here on purpose, not imported, so a change shows in review. */
const EXPECTED_BODY = {
  statusCode: 503,
  code: 'MAINTENANCE_WRITES_PAUSED',
  message:
    'GoGoCash is moving to a faster system. You can still browse. Saving changes and signing in are paused for a short time. Please try again soon.',
};

const reached: string[] = [];

/** Throws if it runs: a frozen write must never get this far. */
@Injectable()
class ExplodingGuard implements CanActivate {
  canActivate(): boolean {
    reached.push('guard');
    throw new Error('guard reached');
  }
}

class ExplodingInterceptor implements NestInterceptor {
  intercept(_context: unknown, _next: CallHandler): never {
    reached.push('interceptor');
    throw new Error('interceptor reached');
  }
}

@Controller('probe')
class ProbeController {
  @Post() create() {
    reached.push('POST');
    return { ok: true };
  }
  @Put() replace() {
    reached.push('PUT');
    return { ok: true };
  }
  @Patch() change() {
    reached.push('PATCH');
    return { ok: true };
  }
  @Delete() remove() {
    reached.push('DELETE');
    return { ok: true };
  }
  @Get() read() {
    reached.push('GET');
    return { ok: true };
  }
  @Head('head') readHead() {
    reached.push('HEAD');
  }
  @Options('options') options() {
    reached.push('OPTIONS');
    return { ok: true };
  }
}

@Controller('guarded')
@UseGuards(ExplodingGuard)
@UseInterceptors(ExplodingInterceptor)
class GuardedController {
  @Post() create() {
    reached.push('guarded POST');
    return { ok: true };
  }
  @Put() replace() {
    reached.push('guarded PUT');
    return { ok: true };
  }
  @Patch() change() {
    reached.push('guarded PATCH');
    return { ok: true };
  }
  @Delete() remove() {
    reached.push('guarded DELETE');
    return { ok: true };
  }
}

const ALLOWED_ORIGIN = 'https://app.example.test';

async function createApp(): Promise<NestExpressApplication> {
  const moduleRef = await Test.createTestingModule({
    controllers: [ProbeController, GuardedController],
  }).compile();
  const app = moduleRef.createNestApplication<NestExpressApplication>({
    rawBody: true,
  });
  // The order main.ts uses: the gate first, then the body parsers.
  registerMaintenanceWritesGate(app, new Set([ALLOWED_ORIGIN]));
  registerApiBodyParsers(app);
  app.useGlobalFilters(new SanitisedExceptionFilter());
  await app.init();
  return app;
}

describe('maintenance writes gate', () => {
  let app: NestExpressApplication;
  const saved = process.env[MAINTENANCE_WRITES_FROZEN_ENV];

  beforeAll(async () => {
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    app = await createApp();
  });

  afterAll(async () => {
    await app.close();
    jest.restoreAllMocks();
  });

  beforeEach(() => {
    reached.length = 0;
    delete process.env[MAINTENANCE_WRITES_FROZEN_ENV];
  });

  afterEach(() => {
    if (saved === undefined) delete process.env[MAINTENANCE_WRITES_FROZEN_ENV];
    else process.env[MAINTENANCE_WRITES_FROZEN_ENV] = saved;
  });

  describe('the switch', () => {
    it.each([
      [undefined, false],
      ['', false],
      ['0', false],
      ['true', false],
      ['TRUE', false],
      [' 1', false],
      ['1 ', false],
      ['yes', false],
      ['on', false],
      ['1', true],
    ])('given %p > then frozen is %p', (raw, expected) => {
      expect(isMaintenanceWritesFrozen(raw)).toBe(expected);
    });

    it('is off when the variable is not in the environment at all', () => {
      expect(isMaintenanceWritesFrozen()).toBe(false);
    });

    it.each([
      [undefined, 'off'],
      ['', 'off'],
      ['0', 'off'],
      ['1', 'on'],
      ['true', 'off(invalid)'],
      [' 1', 'off(invalid)'],
    ])('boot line word for %p is %s', (raw, expected) => {
      expect(maintenanceWritesState(raw)).toBe(expected);
    });

    it('treats every method but GET, HEAD and OPTIONS as a write', () => {
      for (const method of ['POST', 'PUT', 'PATCH', 'DELETE', 'post']) {
        expect(isFrozenWriteMethod(method)).toBe(true);
      }
      for (const method of ['GET', 'HEAD', 'OPTIONS', 'get']) {
        expect(isFrozenWriteMethod(method)).toBe(false);
      }
      expect(isFrozenWriteMethod('PROPPATCH')).toBe(true);
      expect(isFrozenWriteMethod(undefined)).toBe(true);
    });
  });

  describe('with the switch off, unset or invalid', () => {
    it.each([undefined, '0', 'true', ' 1', ''])(
      'given %p > then a write reaches its handler and the answer is unchanged',
      async (value) => {
        if (value !== undefined)
          process.env[MAINTENANCE_WRITES_FROZEN_ENV] = value;
        const res = await request(app.getHttpServer()).post('/probe').send({});
        expect(res.status).toBe(201);
        expect(res.body).toEqual({ ok: true });
        expect(res.headers['retry-after']).toBeUndefined();
        expect(reached).toEqual(['POST']);
      },
    );

    it('lets a write through its guard and interceptor as before', async () => {
      const res = await request(app.getHttpServer()).post('/guarded').send({});
      expect(res.status).toBe(500);
      expect(reached).toEqual(['guard']);
    });

    it('still lets a malformed JSON write reach the parser (400, not 503)', async () => {
      const res = await request(app.getHttpServer())
        .post('/probe')
        .set('Content-Type', 'application/json')
        .send('{"broken":');
      expect(res.status).toBe(400);
    });
  });

  describe('with the switch on', () => {
    beforeEach(() => {
      process.env[MAINTENANCE_WRITES_FROZEN_ENV] = '1';
    });

    it.each(['post', 'put', 'patch', 'delete'] as const)(
      '%s on a plain route > then 503, the fixed body, Retry-After and no handler',
      async (method) => {
        const res = await request(app.getHttpServer())
          [method]('/probe')
          .send({});
        expect(res.status).toBe(503);
        expect(res.body).toEqual(EXPECTED_BODY);
        expect(res.headers['retry-after']).toBe(
          String(MAINTENANCE_RETRY_AFTER_SECONDS),
        );
        expect(res.headers['cache-control']).toBe('no-store');
        expect(reached).toEqual([]);
      },
    );

    it.each(['post', 'put', 'patch', 'delete'] as const)(
      '%s on a route whose guard and interceptor throw > then 503 and neither runs',
      async (method) => {
        const res = await request(app.getHttpServer())
          [method]('/guarded')
          .send({});
        expect(res.status).toBe(503);
        expect(res.body).toEqual(EXPECTED_BODY);
        expect(reached).toEqual([]);
      },
    );

    it('answers a write to a route that does not exist with 503 too', async () => {
      const res = await request(app.getHttpServer()).post('/no/such/route');
      expect(res.status).toBe(503);
      expect(res.body.code).toBe(MAINTENANCE_WRITES_PAUSED_CODE);
    });

    it('lets GET, HEAD and OPTIONS through', async () => {
      const server = app.getHttpServer();
      expect((await request(server).get('/probe')).status).toBe(200);
      expect((await request(server).head('/probe/head')).status).toBe(200);
      expect((await request(server).options('/probe/options')).status).toBe(
        200,
      );
      expect(reached).toEqual(['GET', 'HEAD', 'OPTIONS']);
    });

    it('answers a CORS preflight as before, for the route it names', async () => {
      const res = await request(app.getHttpServer())
        .options('/probe')
        .set('Origin', ALLOWED_ORIGIN)
        .set('Access-Control-Request-Method', 'POST');
      expect(res.status).not.toBe(503);
    });

    it('does not parse the body of a frozen write: broken JSON is 503, not 400', async () => {
      const res = await request(app.getHttpServer())
        .post('/probe')
        .set('Content-Type', 'application/json')
        .send('{"broken":');
      expect(res.status).toBe(503);
      expect(res.body).toEqual(EXPECTED_BODY);
    });

    it('does not parse an over-limit body either: 503, not 413', async () => {
      const res = await request(app.getHttpServer())
        .post('/probe')
        .set('Content-Type', 'application/json')
        .send(JSON.stringify({ pad: 'x'.repeat(300 * 1024) }));
      expect(res.status).toBe(503);
    });

    it('ignores a method override header: a POST that asks to be a GET is still frozen', async () => {
      for (const header of [
        'X-HTTP-Method-Override',
        'X-HTTP-Method',
        'X-Method-Override',
      ]) {
        const res = await request(app.getHttpServer())
          .post('/probe')
          .set(header, 'GET')
          .send({});
        expect(res.status).toBe(503);
      }
      expect(reached).toEqual([]);
    });

    it('ignores a method override header the other way: a GET that asks to be a POST is a read', async () => {
      const res = await request(app.getHttpServer())
        .get('/probe')
        .set('X-HTTP-Method-Override', 'POST');
      expect(res.status).toBe(200);
      expect(reached).toEqual(['GET']);
    });

    it('lets a browser on an allowed origin read the answer, and no other origin', async () => {
      const allowed = await request(app.getHttpServer())
        .post('/probe')
        .set('Origin', ALLOWED_ORIGIN)
        .send({});
      expect(allowed.status).toBe(503);
      expect(allowed.headers['access-control-allow-origin']).toBe(
        ALLOWED_ORIGIN,
      );
      expect(allowed.headers['access-control-allow-credentials']).toBe('true');
      expect(allowed.headers['access-control-expose-headers']).toMatch(
        /Retry-After/i,
      );
      expect(allowed.headers.vary).toMatch(/Origin/i);

      const other = await request(app.getHttpServer())
        .post('/probe')
        .set('Origin', 'https://evil.example.test')
        .send({});
      expect(other.status).toBe(503);
      expect(other.headers['access-control-allow-origin']).toBeUndefined();
    });

    it('matches an origin whole: one that only starts or ends with an allowed origin gets no CORS header', async () => {
      for (const origin of [
        `${ALLOWED_ORIGIN}.evil.example.test`,
        `${ALLOWED_ORIGIN}/`,
        `${ALLOWED_ORIGIN}:8443`,
        `https://evil.example.test/${ALLOWED_ORIGIN}`,
        ALLOWED_ORIGIN.toUpperCase(),
        'null',
      ]) {
        const res = await request(app.getHttpServer())
          .post('/probe')
          .set('Origin', origin)
          .send({});
        expect(res.status).toBe(503);
        expect(res.headers['access-control-allow-origin']).toBeUndefined();
        expect(res.headers['access-control-allow-credentials']).toBeUndefined();
      }
    });

    it('logs the method, platform and version only', async () => {
      const warn = jest.spyOn(Logger.prototype, 'warn');
      warn.mockClear();
      await request(app.getHttpServer())
        .post('/probe?token=secret-query')
        .set('X-GoGoCash-Client', 'android/1.0.12')
        .set('Authorization', 'Bearer secret-token')
        .send({ email: 'someone@example.test' });
      const lines = warn.mock.calls.map((call) => String(call[0]));
      expect(lines).toHaveLength(1);
      expect(lines[0]).toContain('POST');
      expect(lines[0]).toContain('android/1.0.12');
      expect(lines[0]).not.toMatch(/secret|someone|\/probe/);
    });

    it('logs unknown for a client header that is missing or not platform/version', async () => {
      const warn = jest.spyOn(Logger.prototype, 'warn');
      warn.mockClear();
      await request(app.getHttpServer()).post('/probe').send({});
      await request(app.getHttpServer())
        .post('/probe')
        .set('X-GoGoCash-Client', 'a b\tc user@example.test')
        .send({});
      const lines = warn.mock.calls.map((call) => String(call[0]));
      expect(lines).toHaveLength(2);
      for (const line of lines) {
        expect(line).toContain('client=unknown');
        expect(line).not.toContain('user@');
      }
    });
  });

  it('pins the code and the approved English message', () => {
    expect(MAINTENANCE_WRITES_PAUSED_CODE).toBe(EXPECTED_BODY.code);
    expect(MAINTENANCE_WRITES_PAUSED_MESSAGE).toBe(EXPECTED_BODY.message);
  });
});
