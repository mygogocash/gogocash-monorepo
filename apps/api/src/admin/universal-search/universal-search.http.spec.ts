import 'reflect-metadata';
import { ExecutionContext, Logger, ValidationPipe } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import type { Request } from 'express';
import request from 'supertest';

import { RateLimitGuard } from 'src/auth/rate-limit.guard';
import { SanitisedExceptionFilter } from 'src/common/sanitised-exception.filter';
import { GLOBAL_VALIDATION_PIPE_OPTIONS } from 'src/common/validation-pipe.options';
import { AdminActivityService } from '../activity/admin-activity.service';
import { AuthAdminGuard } from '../jwt-auth-admin.guard';
import { RolesGuard } from '../roles.guard';
import { AdminScopeService } from '../scope/admin-scope.service';
import { UniversalSearchController } from './universal-search.controller';
import { UniversalSearchService } from './universal-search.service';

/**
 * #5862 P-L4: POST /admin/universal-search on the wire, beside the GET that
 * older admin builds still send. The REAL controller, RolesGuard and
 * RateLimitGuard behind the REAL global ValidationPipe and
 * SanitisedExceptionFilter; the search service, the scope service and the
 * access log are stood in, and the sign-in puts `role` and `permissions` on
 * req.user as AuthAdminGuard does.
 */
const FORBIDDEN =
  "You don't have permission for this action. Ask an administrator if you need access.";
const ALL_FOUR = 'conversion:view,users:view,withdraw:view,brands:view';
const PATH = '/admin/universal-search';
const THAI_ACCESS = {
  scope: { kind: 'country', countryCodes: ['TH'] },
  countrySet: ['TH'],
};

function header(req: Request, name: string): string | undefined {
  const value = req.headers[name];
  return typeof value === 'string' && value ? value : undefined;
}

const signedIn = {
  canActivate(context: ExecutionContext) {
    const req = context.switchToHttp().getRequest<Request>();
    const permissions = header(req, 'x-test-permissions');
    req.user = {
      sub: header(req, 'x-test-sub') ?? 'admin-1',
      email: 'ops@gogocash.co',
      role: header(req, 'x-test-role') ?? 'support',
      ...(permissions ? { permissions: permissions.split(',') } : {}),
    };
    return true;
  },
};

async function makeApp() {
  const search = jest.fn().mockResolvedValue({
    query: 'x',
    searched_as: ['phone'],
    chains: [],
    truncated: false,
  });
  const appendRead = jest.fn().mockResolvedValue(undefined);
  const resolveFromRequest = jest.fn().mockResolvedValue(THAI_ACCESS);
  const moduleRef = await Test.createTestingModule({
    controllers: [UniversalSearchController],
    providers: [
      Reflector,
      RolesGuard,
      RateLimitGuard,
      { provide: UniversalSearchService, useValue: { search } },
      { provide: AdminActivityService, useValue: { appendRead } },
      { provide: AdminScopeService, useValue: { resolveFromRequest } },
    ],
  })
    .overrideGuard(AuthAdminGuard)
    .useValue(signedIn)
    .compile();
  const app = moduleRef.createNestApplication();
  app.useGlobalPipes(new ValidationPipe(GLOBAL_VALIDATION_PIPE_OPTIONS));
  app.useGlobalFilters(new SanitisedExceptionFilter());
  await app.init();
  return { app, search, appendRead, resolveFromRequest };
}

type Harness = Awaited<ReturnType<typeof makeApp>>;

const savedEnv = {
  E2E_DISABLE_RATE_LIMIT: process.env.E2E_DISABLE_RATE_LIMIT,
  CF_EDGE_SECRET: process.env.CF_EDGE_SECRET,
};
let logSpies: jest.SpyInstance[] = [];

beforeAll(() => {
  // A local shell may set either; the budgets below assume neither.
  delete process.env.E2E_DISABLE_RATE_LIMIT;
  delete process.env.CF_EDGE_SECRET;
  logSpies = (['error', 'warn', 'log'] as const).map((level) =>
    jest.spyOn(Logger.prototype, level).mockImplementation(() => undefined),
  );
});

afterAll(() => {
  for (const spy of logSpies) spy.mockRestore();
  for (const [key, value] of Object.entries(savedEnv)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

describe('POST /admin/universal-search on the wire (#5862 P-L4)', () => {
  let h: Harness;

  beforeEach(async () => {
    h = await makeApp();
  });

  afterEach(async () => {
    await h.app.close();
  });

  it('answers 200 with the body search, scoped to the admin, and logs the read without the text', async () => {
    const res = await request(h.app.getHttpServer())
      .post(PATH)
      .set('x-test-sub', 'admin-post-ok')
      .send({ q: '0812345678', limit: 5 });

    expect(res.status).toBe(200);
    expect(res.body).toEqual(expect.objectContaining({ chains: [] }));
    expect(h.search).toHaveBeenCalledWith(
      '0812345678',
      { limit: 5, includeCompensations: true },
      THAI_ACCESS,
    );
    expect(h.appendRead).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(h.appendRead.mock.calls)).not.toContain('0812345678');
  });

  it('keeps the GET for older admin builds, with the same answer', async () => {
    const res = await request(h.app.getHttpServer())
      .get(`${PATH}?q=LZD-555&limit=5`)
      .set('x-test-sub', 'admin-get-ok');

    expect(res.status).toBe(200);
    expect(h.search).toHaveBeenCalledWith(
      'LZD-555',
      { limit: '5', includeCompensations: true },
      THAI_ACCESS,
    );
  });

  it.each([
    ['a missing q', {}],
    ['an array q', { q: ['a', 'b'] }],
    ['a string limit', { q: 'LZD-555', limit: '5' }],
    ['an unknown key', { q: 'LZD-555', $where: '1' }],
  ])('answers 400 to %s and searches nothing', async (_label, body) => {
    const res = await request(h.app.getHttpServer())
      .post(PATH)
      .set('x-test-sub', 'admin-post-400')
      .send(body);

    expect(res.status).toBe(400);
    expect(h.search).not.toHaveBeenCalled();
    expect(h.appendRead).not.toHaveBeenCalled();
  });

  it('refuses a custom role missing one of the four read permissions, as the GET does', async () => {
    for (const send of [
      () => request(h.app.getHttpServer()).post(PATH).send({ q: 'LZD-555' }),
      () => request(h.app.getHttpServer()).get(`${PATH}?q=LZD-555`),
    ]) {
      const res = await send()
        .set('x-test-sub', 'custom-1')
        .set('x-test-role', 'ops_custom')
        .set('x-test-permissions', 'conversion:view,users:view,withdraw:view');
      expect(res.status).toBe(403);
      expect(res.body.message).toBe(FORBIDDEN);
    }
    expect(h.search).not.toHaveBeenCalled();
  });

  it('admits a custom role holding all four', async () => {
    const res = await request(h.app.getHttpServer())
      .post(PATH)
      .set('x-test-sub', 'custom-2')
      .set('x-test-role', 'ops_custom')
      .set('x-test-permissions', ALL_FOUR)
      .send({ q: 'LZD-555' });

    expect(res.status).toBe(200);
  });

  it('shares one budget of 60 a minute per admin with the GET, so switching method buys nothing', async () => {
    const server = h.app.getHttpServer();
    for (let n = 0; n < 30; n += 1) {
      const get = await request(server)
        .get(`${PATH}?q=LZD-555`)
        .set('x-test-sub', 'admin-budget');
      expect(get.status).toBe(200);
      const post = await request(server)
        .post(PATH)
        .set('x-test-sub', 'admin-budget')
        .send({ q: 'LZD-555' });
      expect(post.status).toBe(200);
    }
    const over = await request(server)
      .post(PATH)
      .set('x-test-sub', 'admin-budget')
      .send({ q: 'LZD-555' });
    expect(over.status).toBe(429);
    const overGet = await request(server)
      .get(`${PATH}?q=LZD-555`)
      .set('x-test-sub', 'admin-budget');
    expect(overGet.status).toBe(429);
    // Another admin keeps their own budget.
    const other = await request(server)
      .post(PATH)
      .set('x-test-sub', 'admin-other')
      .send({ q: 'LZD-555' });
    expect(other.status).toBe(200);
  });
});
