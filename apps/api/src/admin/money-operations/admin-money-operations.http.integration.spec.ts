import 'reflect-metadata';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import request from 'supertest';

import { AuthAdminGuard } from 'src/admin/jwt-auth-admin.guard';
import { RolesGuard } from 'src/admin/roles.guard';
import { GLOBAL_VALIDATION_PIPE_OPTIONS } from 'src/common/validation-pipe.options';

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
  });
});
