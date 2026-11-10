import 'reflect-metadata';
import { ExecutionContext, Logger, ValidationPipe } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import type { Request } from 'express';
import request from 'supertest';

import { AdminActivityService } from '../admin/activity/admin-activity.service';
import { AuthAdminGuard } from '../admin/jwt-auth-admin.guard';
import { RolesGuard } from '../admin/roles.guard';
import { HQ_ACCESS } from '../admin/scope/admin-geo-scope';
import { AdminScopeService } from '../admin/scope/admin-scope.service';
import { RateLimitGuard } from 'src/auth/rate-limit.guard';
import { SanitisedExceptionFilter } from 'src/common/sanitised-exception.filter';
import { GLOBAL_VALIDATION_PIPE_OPTIONS } from 'src/common/validation-pipe.options';

import { AdminSupportInboxController } from './admin-support-inbox.controller';
import { SupportInboxService } from './support-inbox.service';

/**
 * #4273: GET /admin/customer-inbox on the wire with the real RateLimitGuard
 * and SanitisedExceptionFilter. Auth and roles are stood in so they run
 * first and put `sub` on the request; the inbox service and the access log
 * are stood in. The 61st read in a minute is the guard's own 429.
 */
const PATH = '/admin/customer-inbox';

function header(req: Request, name: string): string | undefined {
  const value = req.headers[name];
  return typeof value === 'string' && value ? value : undefined;
}

const signedIn = {
  canActivate(context: ExecutionContext) {
    const req = context.switchToHttp().getRequest<Request>();
    req.user = {
      sub: header(req, 'x-test-sub') ?? 'admin-1',
      username: 'agent',
      role: 'viewer',
    };
    return true;
  },
};

async function makeApp() {
  const moduleRef = await Test.createTestingModule({
    controllers: [AdminSupportInboxController],
    providers: [
      Reflector,
      RateLimitGuard,
      {
        provide: SupportInboxService,
        useValue: {
          listThreads: jest.fn(async () => []),
          listThreadsPaged: jest.fn(async () => ({
            items: [],
            next_cursor: null,
          })),
        },
      },
      {
        provide: AdminActivityService,
        useValue: { appendRead: jest.fn(async () => undefined) },
      },
      {
        provide: AdminScopeService,
        useValue: { resolveFromRequest: jest.fn(async () => HQ_ACCESS) },
      },
    ],
  })
    .overrideGuard(AuthAdminGuard)
    .useValue(signedIn)
    .overrideGuard(RolesGuard)
    .useValue({ canActivate: () => true })
    .compile();
  const app = moduleRef.createNestApplication();
  app.useGlobalPipes(new ValidationPipe(GLOBAL_VALIDATION_PIPE_OPTIONS));
  app.useGlobalFilters(new SanitisedExceptionFilter());
  await app.init();
  return app;
}

const savedEnv = {
  E2E_DISABLE_RATE_LIMIT: process.env.E2E_DISABLE_RATE_LIMIT,
  CF_EDGE_SECRET: process.env.CF_EDGE_SECRET,
};

beforeAll(() => {
  delete process.env.E2E_DISABLE_RATE_LIMIT;
  delete process.env.CF_EDGE_SECRET;
  jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
  jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
});

afterAll(() => {
  jest.restoreAllMocks();
  for (const [key, value] of Object.entries(savedEnv)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

describe('GET /admin/customer-inbox rate limit (#4273)', () => {
  let app: Awaited<ReturnType<typeof makeApp>>;

  beforeAll(async () => {
    app = await makeApp();
  });

  afterAll(async () => {
    await app.close();
  });

  it('allows 60 reads a minute per admin; the 61st is 429 RATE_LIMITED, and another admin goes on', async () => {
    const server = app.getHttpServer();
    const as = (sub: string) =>
      request(server).get(PATH).set('x-test-sub', sub);
    for (let attempt = 1; attempt <= 60; attempt += 1) {
      const response = await as('rate-a');
      expect({ attempt, status: response.status }).toEqual({
        attempt,
        status: 200,
      });
    }
    const blocked = await as('rate-a');
    expect(blocked.status).toBe(429);
    expect(blocked.body).toMatchObject({
      statusCode: 429,
      message:
        "You're making requests too quickly. Please wait a moment and try again.",
      code: 'RATE_LIMITED',
      retry_after_seconds: expect.any(Number),
      bucket: 'principal',
    });
    expect(blocked.headers['retry-after']).toEqual(expect.any(String));
    expect((await as('rate-b')).status).toBe(200);
  });
});
