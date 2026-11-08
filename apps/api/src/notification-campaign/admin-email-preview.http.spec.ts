import 'reflect-metadata';
import { ExecutionContext, Logger, ValidationPipe } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import type { Request } from 'express';
import request from 'supertest';

import { AdminActivityService } from 'src/admin/activity/admin-activity.service';
import { AuthAdminGuard } from 'src/admin/jwt-auth-admin.guard';
import { RolesGuard } from 'src/admin/roles.guard';
import { AdminScopeService } from 'src/admin/scope/admin-scope.service';
import { RateLimitGuard } from 'src/auth/rate-limit.guard';
import { SanitisedExceptionFilter } from 'src/common/sanitised-exception.filter';
import { GLOBAL_VALIDATION_PIPE_OPTIONS } from 'src/common/validation-pipe.options';
import { BrandedEmailRenderer } from 'src/email/branded-email.renderer';

import { AdminEmailPreviewService } from './admin-email-preview.service';
import { AdminEmailsController } from './admin-emails.controller';
import { AdminEmailsService } from './admin-emails.service';

/**
 * #5723 (email slice 2.2): GET /admin/emails/templates/:key/preview on the
 * wire. The REAL controller, preview service, renderer, RolesGuard and
 * RateLimitGuard, behind the REAL global ValidationPipe and
 * SanitisedExceptionFilter, so a refusal's code is what the admin receives.
 * Only the sign-in is stood in: it puts `sub`, `role` and any custom-role
 * `permissions` on req.user as AuthAdminGuard does.
 */
const PATH = '/admin/emails/templates';
const FORBIDDEN =
  "You don't have permission for this action. Ask an administrator if you need access.";

function header(req: Request, name: string): string | undefined {
  const value = req.headers[name];
  return typeof value === 'string' && value ? value : undefined;
}

const signedIn = {
  canActivate(context: ExecutionContext) {
    const req = context.switchToHttp().getRequest<Request>();
    const permissions = header(req, 'x-test-permissions');
    req.user = {
      sub: header(req, 'x-test-sub') ?? 'viewer-1',
      email: 'ops@gogocash.co',
      role: header(req, 'x-test-role') ?? 'viewer',
      scope: { kind: 'hq' },
      ...(permissions === undefined
        ? {}
        : { permissions: permissions.split(',').filter(Boolean) }),
    };
    return true;
  },
};

async function makeApp() {
  const emails = { catalog: jest.fn(), listMembers: jest.fn() };
  const appendRead = jest.fn();
  const moduleRef = await Test.createTestingModule({
    controllers: [AdminEmailsController],
    providers: [
      Reflector,
      RolesGuard,
      RateLimitGuard,
      AdminEmailPreviewService,
      {
        provide: BrandedEmailRenderer,
        useValue: new BrandedEmailRenderer({
          get: () => 'https://logo.test/gogocash-logo.png',
        } as never),
      },
      { provide: AdminEmailsService, useValue: emails },
      { provide: AdminActivityService, useValue: { appendRead } },
      {
        provide: AdminScopeService,
        useValue: { resolveFromRequest: jest.fn() },
      },
    ],
  })
    .overrideGuard(AuthAdminGuard)
    .useValue(signedIn)
    .compile();
  const app = moduleRef.createNestApplication();
  app.useGlobalPipes(new ValidationPipe(GLOBAL_VALIDATION_PIPE_OPTIONS));
  app.useGlobalFilters(new SanitisedExceptionFilter());
  await app.init();
  return { app, emails, appendRead };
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

function get(h: Harness, suffix: string, headers: Record<string, string> = {}) {
  let call = request(h.app.getHttpServer()).get(`${PATH}/${suffix}`);
  for (const [name, value] of Object.entries(headers)) {
    call = call.set(name, value);
  }
  return call;
}

describe('GET /admin/emails/templates/:key/preview over HTTP (#5723)', () => {
  let h: Harness;
  beforeAll(async () => {
    h = await makeApp();
  });
  afterAll(async () => {
    await h?.app.close();
  });

  it('answers a viewer the HTML email as JSON, with no member read and no access-log row', async () => {
    const res = await get(h, 'withdrawal.paid/preview?locale=vi&format=html', {
      'x-test-sub': 'viewer-html',
    });

    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toMatch(/^application\/json/);
    expect(Object.keys(res.body).sort()).toEqual([
      'body',
      'format',
      'key',
      'locale',
      'rendered_locale',
      'subject',
    ]);
    expect(res.body).toMatchObject({
      key: 'withdrawal.paid',
      locale: 'vi',
      rendered_locale: 'vi',
      format: 'html',
    });
    expect(res.body.body.startsWith('<!DOCTYPE html')).toBe(true);
    expect(res.body.body).toContain('1,290.00 THB');
    expect(h.emails.listMembers).not.toHaveBeenCalled();
    expect(h.appendRead).not.toHaveBeenCalled();
  });

  it('answers the plain-text part for format=text', async () => {
    const res = await get(h, 'withdrawal.paid/preview?locale=th&format=text', {
      'x-test-sub': 'viewer-text',
    });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ format: 'text', rendered_locale: 'th' });
    expect(res.body.body).not.toContain('<');
  });

  it('lets a custom role with notification:view preview, and refuses one without it', async () => {
    const allowed = await get(h, 'withdrawal.paid/preview', {
      'x-test-sub': 'custom-ok',
      'x-test-role': 'ops_custom',
      'x-test-permissions': 'notification:view',
    });
    expect(allowed.status).toBe(200);

    const refused = await get(h, 'withdrawal.paid/preview', {
      'x-test-sub': 'custom-no',
      'x-test-role': 'ops_custom',
      'x-test-permissions': 'inbox:view',
    });
    expect(refused.status).toBe(403);
    expect(refused.body.message).toBe(FORBIDDEN);
  });

  it('refuses an unknown role id', async () => {
    const res = await get(h, 'withdrawal.paid/preview', {
      'x-test-sub': 'unknown-role',
      'x-test-role': 'not-a-role',
    });
    expect(res.status).toBe(403);
  });

  it('answers 404 with EMAIL_TEMPLATE_NOT_FOUND for an unknown key, the code surviving the filter', async () => {
    const res = await get(h, 'otp.email_verification/preview', {
      'x-test-sub': 'viewer-404',
    });
    expect(res.status).toBe(404);
    expect(res.body).toMatchObject({
      statusCode: 404,
      code: 'EMAIL_TEMPLATE_NOT_FOUND',
      message: 'There is no email with that key.',
    });
  });

  it('answers 400 with EMAIL_PREVIEW_LOCALE_INVALID for an unknown language, or a repeated one', async () => {
    for (const query of ['locale=fr', 'locale=en&locale=th', 'locale=']) {
      const res = await get(h, `withdrawal.paid/preview?${query}`, {
        'x-test-sub': 'viewer-400-locale',
      });
      expect({ query, status: res.status, code: res.body.code }).toEqual({
        query,
        status: 400,
        code: 'EMAIL_PREVIEW_LOCALE_INVALID',
      });
    }
  });

  it('answers 400 with EMAIL_PREVIEW_FORMAT_INVALID for an unknown format', async () => {
    const res = await get(h, 'withdrawal.paid/preview?format=pdf', {
      'x-test-sub': 'viewer-400-format',
    });
    expect(res.status).toBe(400);
    expect(res.body).toMatchObject({
      statusCode: 400,
      code: 'EMAIL_PREVIEW_FORMAT_INVALID',
      message: 'Choose a format: html or text.',
    });
  });
});

describe('GET /admin/emails/templates/:key/preview rate limit (#5723)', () => {
  // Its own app, so its own Reflector and in-memory budget.
  let h: Harness;
  beforeAll(async () => {
    h = await makeApp();
  });
  afterAll(async () => {
    await h?.app.close();
  });

  it('allows 30 previews a minute per admin across keys; the 31st is 429, and another admin at the same address goes on', async () => {
    const keys = [
      'withdrawal.paid',
      'cashback.tracked',
      'security.new_sign_in',
    ];
    const as = (sub: string, attempt: number) =>
      get(h, `${keys[attempt % keys.length]}/preview?format=text`, {
        'CF-Connecting-IP': '203.0.113.41',
        'x-test-sub': sub,
      });
    for (let attempt = 1; attempt <= 30; attempt += 1) {
      const response = await as('rate-a', attempt);
      expect({ attempt, status: response.status }).toEqual({
        attempt,
        status: 200,
      });
    }
    const blocked = await as('rate-a', 31);
    expect(blocked.status).toBe(429);
    expect(blocked.body).toMatchObject({
      statusCode: 429,
      code: 'RATE_LIMITED',
      bucket: 'principal',
    });
    expect((await as('rate-b', 1)).status).toBe(200);
  });
});
