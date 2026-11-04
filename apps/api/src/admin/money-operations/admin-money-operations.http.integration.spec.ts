import 'reflect-metadata';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import request from 'supertest';

import { ADMIN_V2_STRANDED_SEARCH_TOO_LONG_MESSAGE } from '@gogocash/contracts';
import { AuthAdminGuard } from 'src/admin/jwt-auth-admin.guard';
import { RolesGuard } from 'src/admin/roles.guard';
import { GLOBAL_VALIDATION_PIPE_OPTIONS } from 'src/common/validation-pipe.options';

import { AdminActivityService } from '../activity/admin-activity.service';
import { PERMISSIONS_KEY } from '../permissions.decorator';
import { ROLES_KEY } from '../roles.decorator';
import { AdminScopeService } from '../scope/admin-scope.service';
import { HQ_ACCESS } from '../scope/admin-geo-scope';
import { AdminMoneyOperationsController } from './admin-money-operations.controller';
import { AdminMoneyOperationsService } from './admin-money-operations.service';

/**
 * #2889 — the HTTP boundary of the money operations: the real global
 * ValidationPipe in front of the real controller, so a missing confirm, a
 * blank reason or an operator-injection body never reaches the service. Role
 * tiers are read from decorator metadata, the thing RolesGuard enforces.
 */
describe('admin money operations HTTP boundary', () => {
  let app: INestApplication;
  const service = {
    listHeldConversions: jest.fn(async () => ({ rows: [] })),
    listUnclaimedConversions: jest.fn(async () => ({ rows: [] })),
    previewHeldConversion: jest.fn(async () => ({ preview_token: 't' })),
    decideHeldConversion: jest.fn(async () => ({ released: true })),
    previewClaimAttach: jest.fn(async () => ({ preview_token: 't' })),
    claimAttach: jest.fn(async () => ({ attached: true })),
    listStrandedMyCashbackAccounts: jest.fn(async () => ({ rows: [] })),
    previewMyCashbackAdjudication: jest.fn(async () => ({ summary: {} })),
    adjudicateMyCashback: jest.fn(async () => ({ linked: true })),
    previewInvolveRefresh: jest.fn(async () => ({ preview_token: 't' })),
    applyInvolveRefresh: jest.fn(async () => ({ ingested: 0 })),
    previewInvolveRereadIds: jest.fn(async () => ({ preview_token: 't' })),
    applyInvolveRereadIds: jest.fn(async () => ({ read: 0 })),
  };
  const activity = {
    appendRead: jest.fn(async (_input: unknown) => undefined),
  };

  beforeAll(async () => {
    const allow = {
      canActivate: (context: {
        switchToHttp(): { getRequest(): Record<string, unknown> };
      }) => {
        context.switchToHttp().getRequest().user = {
          sub: 'admin-1',
          email: 'ops@gogocash.co',
        };
        return true;
      },
    };
    const moduleRef = await Test.createTestingModule({
      controllers: [AdminMoneyOperationsController],
      providers: [
        Reflector,
        { provide: AdminMoneyOperationsService, useValue: service },
        { provide: AdminActivityService, useValue: activity },
        {
          provide: AdminScopeService,
          useValue: { resolveFromRequest: async () => HQ_ACCESS },
        },
      ],
    })
      .overrideGuard(AuthAdminGuard)
      .useValue(allow)
      .overrideGuard(RolesGuard)
      .useValue(allow)
      .compile();
    app = moduleRef.createNestApplication();
    app.useGlobalPipes(new ValidationPipe(GLOBAL_VALIDATION_PIPE_OPTIONS));
    await app.init();
  });

  afterAll(async () => {
    if (app) await app.close();
  });

  beforeEach(() => jest.clearAllMocks());

  const confirm = {
    reason: 'Verified against the partner order export',
    confirm: true,
    preview_token: 'preview-token-000000000001',
    idempotency_key: 'idem-key-000000000001',
  };

  it('accepts a complete held-conversion decision', async () => {
    await request(app.getHttpServer())
      .post('/admin/money-operations/held-conversions/decide')
      .send({ ...confirm, conversion_id: '4242', decision: 'release' })
      .expect(201);
    expect(service.decideHeldConversion).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['confirm missing', { confirm: undefined }],
    ['confirm false', { confirm: false }],
    ['confirm as a string', { confirm: 'true' }],
    ['reason too short', { reason: 'ok' }],
    ['no preview token', { preview_token: undefined }],
    ['no idempotency key', { idempotency_key: undefined }],
    ['an unknown decision', { decision: 'approve' }],
    ['an operator-injection conversion id', { conversion_id: { $gt: '' } }],
    ['an unexpected field', { status: 'approved' }],
  ])(
    'rejects a decision with %s before it reaches the service',
    async (_label, patch) => {
      await request(app.getHttpServer())
        .post('/admin/money-operations/held-conversions/decide')
        .send({
          ...confirm,
          conversion_id: '4242',
          decision: 'release',
          ...patch,
        })
        .expect(400);
      expect(service.decideHeldConversion).not.toHaveBeenCalled();
    },
  );

  it('asks the held list for the Review panel facts only when include_review=true (#5185)', async () => {
    for (const [search, includeReview] of [
      ['', false],
      ['?include_review=true', true],
      ['?include_review=1', false],
      ['?include_review=false', false],
    ] as const) {
      service.listHeldConversions.mockClear();
      await request(app.getHttpServer())
        .get(`/admin/money-operations/held-conversions${search}`)
        .expect(200);
      expect(service.listHeldConversions).toHaveBeenCalledWith(HQ_ACCESS, {
        includeReview,
      });
    }
  });

  it('refuses any other held list parameter before it reaches the service (#5185)', async () => {
    await request(app.getHttpServer())
      .get('/admin/money-operations/held-conversions?status=approved')
      .expect(400);
    expect(service.listHeldConversions).not.toHaveBeenCalled();
  });

  it('asks the held preview for the Review panel facts only when include_review is true (#5185)', async () => {
    for (const [extra, includeReview] of [
      [{}, false],
      [{ include_review: true }, true],
      [{ include_review: 'yes' }, false],
    ] as const) {
      service.previewHeldConversion.mockClear();
      await request(app.getHttpServer())
        .post('/admin/money-operations/held-conversions/preview')
        .send({ conversion_id: '4242', ...extra })
        .expect(201);
      expect(service.previewHeldConversion).toHaveBeenCalledWith(
        '4242',
        expect.objectContaining({ id: 'admin-1' }),
        HQ_ACCESS,
        { includeReview },
      );
    }
  });

  const attach = {
    conversion_id: '900003516',
    user_id: 'aaaaaaaaaaaaaaaaaaaa3516',
  };

  it('reaches the claim-attach preview with a slash in the order number', async () => {
    await request(app.getHttpServer())
      .post('/admin/money-operations/claim-attach/preview')
      .send({ ...attach, order_id: 'TH-2208/77889' })
      .expect(201);
    expect(service.previewClaimAttach).toHaveBeenCalledWith(
      expect.objectContaining({ order_id: 'TH-2208/77889' }),
      expect.objectContaining({ id: 'admin-1' }),
      HQ_ACCESS,
    );
  });

  it('reaches the claim-attach apply with a slash in the order number', async () => {
    await request(app.getHttpServer())
      .post('/admin/money-operations/claim-attach')
      .send({ ...confirm, ...attach, order_id: 'TH-2208/77889' })
      .expect(201);
    expect(service.claimAttach).toHaveBeenCalledWith(
      expect.objectContaining({ order_id: 'TH-2208/77889', confirm: true }),
      expect.objectContaining({ id: 'admin-1' }),
      HQ_ACCESS,
    );
  });

  it.each([
    ['a space', 'TH 2208'],
    ['a backslash', 'TH\\2208'],
    ['markup', '<b>1234</b>'],
    ['an empty string', ''],
  ])(
    'still rejects a claim-attach order number with %s before it reaches the service',
    async (_label, orderId) => {
      await request(app.getHttpServer())
        .post('/admin/money-operations/claim-attach/preview')
        .send({ ...attach, order_id: orderId })
        .expect(400);
      await request(app.getHttpServer())
        .post('/admin/money-operations/claim-attach')
        .send({ ...confirm, ...attach, order_id: orderId })
        .expect(400);
      expect(service.previewClaimAttach).not.toHaveBeenCalled();
      expect(service.claimAttach).not.toHaveBeenCalled();
    },
  );

  it('lists the unclaimed orders for a viewer with page and limit, HQ-scoped', async () => {
    await request(app.getHttpServer())
      .get('/admin/money-operations/unclaimed?page=2&limit=25')
      .expect(200);
    expect(service.listUnclaimedConversions).toHaveBeenCalledWith(
      expect.objectContaining({ page: 2, limit: 25 }),
      HQ_ACCESS,
    );
  });

  it.each(['limit=101', 'limit=0', 'page=0', 'page=abc', 'status=approved'])(
    'rejects the unclaimed list query %s before it reaches the service',
    async (query) => {
      await request(app.getHttpServer())
        .get(`/admin/money-operations/unclaimed?${query}`)
        .expect(400);
      expect(service.listUnclaimedConversions).not.toHaveBeenCalled();
    },
  );

  it('rejects malformed MyCashback ids and cohorts', async () => {
    await request(app.getHttpServer())
      .post('/admin/money-operations/mycashback/adjudicate')
      .send({
        ...confirm,
        account_id: 'not-an-id',
        user_id: 'aaaaaaaaaaaaaaaaaaaaaaa1',
      })
      .expect(400);
    await request(app.getHttpServer())
      .post('/admin/money-operations/involve-refresh/apply')
      .send({ ...confirm, cohort: '2026-8' })
      .expect(400);
    expect(service.adjudicateMyCashback).not.toHaveBeenCalled();
    expect(service.applyInvolveRefresh).not.toHaveBeenCalled();
  });

  it('passes the authenticated admin, never a body-supplied one, to the service', async () => {
    await request(app.getHttpServer())
      .post('/admin/money-operations/involve-refresh/apply')
      .send({ ...confirm, cohort: '2026-08' })
      .expect(201);
    expect(service.applyInvolveRefresh).toHaveBeenCalledWith(
      expect.objectContaining({ cohort: '2026-08', confirm: true }),
      expect.objectContaining({ id: 'admin-1' }),
      HQ_ACCESS,
    );
  });

  // #5211: page 22's "Refresh these conversion IDs". Up to 20 Involve
  // conversion IDs, digits only; the apply carries the confirm step like
  // every other money write.
  const IDS = '/admin/money-operations/involve-reread-ids';
  const TWENTY = Array.from({ length: 20 }, (_, i) => String(670041400 + i));

  it('reaches the IDs re-read preview and apply with 20 Involve conversion IDs and the signed-in admin (#5211)', async () => {
    await request(app.getHttpServer())
      .post(`${IDS}/preview`)
      .send({ conversion_ids: TWENTY })
      .expect(201);
    await request(app.getHttpServer())
      .post(`${IDS}/apply`)
      .send({ ...confirm, conversion_ids: TWENTY })
      .expect(201);
    expect(service.previewInvolveRereadIds).toHaveBeenCalledWith(
      { conversion_ids: TWENTY },
      expect.objectContaining({ id: 'admin-1' }),
      HQ_ACCESS,
    );
    expect(service.applyInvolveRereadIds).toHaveBeenCalledWith(
      expect.objectContaining({
        conversion_ids: TWENTY,
        reason: confirm.reason,
        confirm: true,
        idempotency_key: confirm.idempotency_key,
      }),
      expect.objectContaining({ id: 'admin-1' }),
      HQ_ACCESS,
    );
  });

  it.each([
    ['no IDs', { conversion_ids: [] }],
    ['21 IDs', { conversion_ids: [...TWENTY, '670041499'] }],
    ['an ID with a letter', { conversion_ids: ['67004141a'] }],
    ['an ID with a slash', { conversion_ids: ['67/00'] }],
    ['an ID sent as a number', { conversion_ids: [670041412] }],
    ['the IDs as one string', { conversion_ids: '670041412' }],
    ['an operator-injection ID', { conversion_ids: [{ $gt: '' }] }],
    [
      'an unexpected field',
      { conversion_ids: ['670041412'], status: 'approved' },
    ],
  ])(
    'rejects an IDs re-read with %s before it reaches the service (#5211)',
    async (_label, body) => {
      await request(app.getHttpServer())
        .post(`${IDS}/preview`)
        .send(body)
        .expect(400);
      await request(app.getHttpServer())
        .post(`${IDS}/apply`)
        .send({ ...confirm, ...body })
        .expect(400);
      expect(service.previewInvolveRereadIds).not.toHaveBeenCalled();
      expect(service.applyInvolveRereadIds).not.toHaveBeenCalled();
    },
  );

  it.each([
    ['a reason under 10 characters', { reason: 'checked' }],
    ['confirm missing', { confirm: undefined }],
    ['no preview token', { preview_token: undefined }],
    ['no request id', { idempotency_key: undefined }],
  ])(
    'rejects an IDs re-read apply with %s before it reaches the service (#5211)',
    async (_label, patch) => {
      await request(app.getHttpServer())
        .post(`${IDS}/apply`)
        .send({ ...confirm, conversion_ids: ['670041412'], ...patch })
        .expect(400);
      expect(service.applyInvolveRereadIds).not.toHaveBeenCalled();
    },
  );

  const STRANDED = '/admin/money-operations/mycashback/stranded';

  it('still lists with no query, and passes a search to the service as sent (#4195)', async () => {
    await request(app.getHttpServer()).get(STRANDED).expect(200);
    await request(app.getHttpServer())
      .get(STRANDED)
      .query({ q: ' 081-234-5678 ' })
      .expect(200);
    expect(service.listStrandedMyCashbackAccounts.mock.calls).toEqual([
      [HQ_ACCESS, undefined],
      [HQ_ACCESS, ' 081-234-5678 '],
    ]);
  });

  it('takes a 254-character search and refuses 255, counted before trimming, in the contract words (#4195)', async () => {
    await request(app.getHttpServer())
      .get(STRANDED)
      .query({ q: '4'.repeat(254) })
      .expect(200);
    for (const q of ['4'.repeat(255), ` ${'4'.repeat(254)}`]) {
      const res = await request(app.getHttpServer())
        .get(STRANDED)
        .query({ q })
        .expect(400);
      expect(res.body.message).toEqual([
        ADMIN_V2_STRANDED_SEARCH_TOO_LONG_MESSAGE,
      ]);
    }
    expect(service.listStrandedMyCashbackAccounts).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['a second q', 'q=0812345678&q=0899990000', 'q must be a string'],
    ['an unknown key', 'search=0812345678', 'property search should not exist'],
  ])(
    'refuses a stranded search with %s, in the pipe words, before the service (#4195)',
    async (_label, query, message) => {
      const res = await request(app.getHttpServer())
        .get(`${STRANDED}?${query}`)
        .expect(400);
      expect(res.body.message).toEqual(expect.arrayContaining([message]));
      expect(service.listStrandedMyCashbackAccounts).not.toHaveBeenCalled();
    },
  );

  it('refuses an operator-shaped stranded query key before the service (#4195)', async () => {
    await request(app.getHttpServer()).get(`${STRANDED}?q[$ne]=x`).expect(400);
    expect(service.listStrandedMyCashbackAccounts).not.toHaveBeenCalled();
  });

  it('declares the tier for every route (reads viewer, writes above it)', () => {
    const reflector = new Reflector();
    const proto = AdminMoneyOperationsController.prototype;
    const tier = (handler: keyof typeof proto) => ({
      roles: reflector.get(ROLES_KEY, proto[handler]),
      permissions: reflector.get(PERMISSIONS_KEY, proto[handler]),
    });
    expect(tier('listHeld')).toEqual({
      roles: ['viewer'],
      permissions: undefined,
    });
    expect(tier('listUnclaimed')).toEqual({
      roles: ['viewer'],
      permissions: undefined,
    });
    expect(tier('previewHeld')).toEqual({
      roles: ['approver'],
      permissions: ['conversion:manage'],
    });
    expect(tier('decideHeld')).toEqual({
      roles: ['approver'],
      permissions: ['conversion:manage'],
    });
    expect(tier('listStranded')).toEqual({
      roles: ['approver'],
      permissions: ['withdraw:approve'],
    });
    expect(tier('previewMyCashback')).toEqual({
      roles: ['approver'],
      permissions: ['withdraw:approve'],
    });
    expect(tier('adjudicateMyCashback')).toEqual({
      roles: ['approver'],
      permissions: ['withdraw:approve'],
    });
    expect(tier('previewInvolveRefresh')).toEqual({
      roles: ['approver'],
      permissions: ['conversion:manage'],
    });
    expect(tier('applyInvolveRefresh')).toEqual({
      roles: ['superadmin'],
      permissions: undefined,
    });
    expect(tier('listHeldRules')).toEqual({
      roles: ['viewer'],
      permissions: undefined,
    });
    expect(tier('previewPartnerRefresh')).toEqual({
      roles: ['approver'],
      permissions: ['conversion:manage'],
    });
    expect(tier('applyPartnerRefresh')).toEqual({
      roles: ['superadmin'],
      permissions: undefined,
    });
    // #5211: the floor of the single-ID re-read the IDs box used before.
    expect(tier('previewInvolveRereadIds')).toEqual({
      roles: ['approver'],
      permissions: ['conversion:manage'],
    });
    expect(tier('applyInvolveRereadIds')).toEqual({
      roles: ['approver'],
      permissions: ['conversion:manage'],
    });
  });
});
