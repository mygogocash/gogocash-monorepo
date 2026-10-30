import 'reflect-metadata';
import { INestApplication, Logger, ValidationPipe } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { ADMIN_V2_SUMMARY_PATHS } from '@gogocash/contracts';
import type { Request } from 'express';
import request from 'supertest';

import { AuthAdminGuard } from 'src/admin/jwt-auth-admin.guard';
import { RolesGuard } from 'src/admin/roles.guard';
import { AdminScopeService } from 'src/admin/scope/admin-scope.service';
import { FirebaseAuthGuard } from 'src/auth/firebase-auth.guard';
import { RateLimitGuard } from 'src/auth/rate-limit.guard';
import { SanitisedExceptionFilter } from 'src/common/sanitised-exception.filter';
import { GLOBAL_VALIDATION_PIPE_OPTIONS } from 'src/common/validation-pipe.options';
import { TermsAcceptanceGuard } from 'src/legal-documents/terms-acceptance.guard';

import { OfferController } from './offer.controller';
import { OfferService } from './offer.service';

/*
 * #4361 (BE-02, pages 33 and 38): the HTTP boundary of the category counts.
 * The real route table, the real global ValidationPipe and the real
 * SanitisedExceptionFilter, behind stand-in guards (who may reach the route
 * is pinned in admin-rbac-guards.spec.ts). The scope service throws if it is
 * ever asked: like its list, the summary reads no country scope.
 */

const PATH = ADMIN_V2_SUMMARY_PATHS.categories;
const LIST = '/offer/admin/category/list';
const ANSWER = {
  summary: {
    counts: {},
    totals: {},
    items: {
      [`66${'0'.repeat(20)}c1`]: { counts: { brands: 6, terms_brands: 2 } },
    },
    asOf: '2026-10-30T09:00:00.000Z',
  },
};
const TOKENS: Array<[string, Record<string, unknown>]> = [
  ['head office', { sub: 'hq-admin', role: 'viewer' }],
  [
    'a country admin',
    {
      sub: 'th-admin',
      role: 'viewer',
      scope: { kind: 'country', countryCodes: ['TH'] },
    },
  ],
  [
    'a region admin',
    {
      sub: 'sea-admin',
      role: 'viewer',
      scope: { kind: 'region', regionIds: ['sea'] },
    },
  ],
  [
    'an empty assignment',
    {
      sub: 'none-admin',
      role: 'viewer',
      scope: { kind: 'country', countryCodes: [] },
    },
  ],
];

const categoryService = () => ({
  getAdminCategoryList: jest.fn(async (_search: string) => []),
  getAdminCategoryListSummary: jest.fn(async (_search: string) => ANSWER),
});

describe('GET /offer/admin/category/list/summary over HTTP (#4361)', () => {
  let app: INestApplication;
  let errorLog: jest.SpyInstance;
  let user: Record<string, unknown> = TOKENS[0][1];
  const service = categoryService();
  const scope = {
    resolveFromRequest: jest.fn(async () => {
      throw new Error('the category counts must not read a scope');
    }),
  };
  const pass = { canActivate: () => true };
  const asAdmin = {
    canActivate: (context: {
      switchToHttp(): { getRequest(): Record<string, unknown> };
    }) => {
      context.switchToHttp().getRequest().user = { ...user };
      return true;
    },
  };

  beforeAll(async () => {
    errorLog = jest
      .spyOn(Logger.prototype, 'error')
      .mockImplementation(() => {});
    const moduleRef = await Test.createTestingModule({
      controllers: [OfferController],
      providers: [
        Reflector,
        { provide: OfferService, useValue: service },
        { provide: AdminScopeService, useValue: scope },
      ],
    })
      .overrideGuard(AuthAdminGuard)
      .useValue(asAdmin)
      .overrideGuard(RolesGuard)
      .useValue(pass)
      .overrideGuard(FirebaseAuthGuard)
      .useValue(pass)
      .overrideGuard(TermsAcceptanceGuard)
      .useValue(pass)
      .overrideGuard(RateLimitGuard)
      .useValue(pass)
      .compile();
    app = moduleRef.createNestApplication();
    app.useGlobalPipes(new ValidationPipe(GLOBAL_VALIDATION_PIPE_OPTIONS));
    app.useGlobalFilters(new SanitisedExceptionFilter());
    await app.init();
  });

  afterAll(async () => {
    if (app) await app.close();
    errorLog.mockRestore();
  });

  beforeEach(() => {
    jest.clearAllMocks();
    user = TOKENS[0][1];
  });

  it('routes /summary to the counts, never to the list', async () => {
    const res = await request(app.getHttpServer()).get(PATH).expect(200);
    expect(res.body).toEqual(ANSWER);
    expect(service.getAdminCategoryListSummary.mock.calls).toEqual([['']]);
    expect(service.getAdminCategoryList).not.toHaveBeenCalled();
  });

  it('still routes the list to the list', async () => {
    await request(app.getHttpServer()).get(LIST).expect(200);
    expect(service.getAdminCategoryList).toHaveBeenCalledTimes(1);
    expect(service.getAdminCategoryListSummary).not.toHaveBeenCalled();
  });

  it('answers 404 for any other path under the list, and counts nothing', async () => {
    await request(app.getHttpServer()).get(`${LIST}/other`).expect(404);
    expect(service.getAdminCategoryListSummary).not.toHaveBeenCalled();
    expect(service.getAdminCategoryList).not.toHaveBeenCalled();
  });

  it("takes the list's own query: the search, and every other key ignored as on the list", async () => {
    const query = {
      search: 'Food',
      market: 'TH',
      page: '2',
      limit: '5',
      status: 'any',
    };
    await request(app.getHttpServer()).get(PATH).query(query).expect(200);
    await request(app.getHttpServer()).get(LIST).query(query).expect(200);
    expect(service.getAdminCategoryListSummary.mock.calls).toEqual([['Food']]);
    expect(service.getAdminCategoryList.mock.calls).toEqual([['Food']]);
  });

  it.each(TOKENS)(
    'counts the same for %s: no scope is read, like the list',
    async (_label, token) => {
      user = token;
      const res = await request(app.getHttpServer())
        .get(PATH)
        .query({ search: 'Food' })
        .expect(200);
      expect(res.body).toEqual(ANSWER);
      expect(service.getAdminCategoryListSummary.mock.calls).toEqual([
        ['Food'],
      ]);
      expect(scope.resolveFromRequest).not.toHaveBeenCalled();
    },
  );

  it('answers 500 and no counts when a read fails', async () => {
    service.getAdminCategoryListSummary.mockRejectedValueOnce(
      new Error('operation exceeded time limit'),
    );
    const res = await request(app.getHttpServer()).get(PATH);
    expect(res.status).toBe(500);
    expect(res.body.summary).toBeUndefined();
    expect(JSON.stringify(res.body)).not.toContain('time limit');
  });
});

describe('OfferController reads the category search once, for the list and its summary (#4361)', () => {
  const service = categoryService();
  const controller = new OfferController(service as never, {} as never);

  beforeEach(() => jest.clearAllMocks());

  const READINGS: Array<[string, Record<string, unknown>, string]> = [
    ['no search', {}, ''],
    ['an empty search', { search: '' }, ''],
    ['a search', { search: 'Food' }, 'Food'],
    ['a padded search, never trimmed', { search: ' Food ' }, ' Food '],
    ['a repeated key', { search: ['Food', 'Fashion'] }, 'Food,Fashion'],
  ];

  it.each(READINGS)(
    'reads %s exactly as the list reads it',
    async (_label, query, expected) => {
      const req = { query } as unknown as Request;
      await controller.getAdminCategoryList(req);
      await controller.getAdminCategoryListSummary(req);
      expect(service.getAdminCategoryList.mock.calls).toEqual([[expected]]);
      expect(service.getAdminCategoryListSummary.mock.calls).toEqual([
        [expected],
      ]);
    },
  );
});
