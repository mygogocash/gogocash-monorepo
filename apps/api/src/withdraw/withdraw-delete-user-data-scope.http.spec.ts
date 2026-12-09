import { ExecutionContext, INestApplication } from '@nestjs/common';
import { getConnectionToken, getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import type { Request } from 'express';
import { Types } from 'mongoose';
import request from 'supertest';

import { AdminActivityService } from 'src/admin/activity/admin-activity.service';
import { AuthAdminGuard } from 'src/admin/jwt-auth-admin.guard';
import { RolesGuard } from 'src/admin/roles.guard';
import { ADMIN_GEO_OUT_OF_SCOPE } from 'src/admin/scope/admin-geo-scope';
import { AdminRegion } from 'src/admin/scope/admin-region.schema';
import { AdminScopeService } from 'src/admin/scope/admin-scope.service';
import { ADMIN_SCOPE_PORT_PROVIDER } from 'src/admin/scope/admin-scope.mongo.adapter';
import { UserAdmin } from 'src/admin/user-admin/schemas/user-admin.schema';
import { AnalyticsService } from 'src/analytics/analytics.service';
import { FirebaseAuthGuard } from 'src/auth/firebase-auth.guard';
import { RateLimitGuard } from 'src/auth/rate-limit.guard';
import { TermsAcceptanceGuard } from 'src/legal-documents/terms-acceptance.guard';
import { PlayIntegrityGuard } from 'src/play-integrity/play-integrity.guard';
import { TRANSACTION_PORT_PROVIDER } from 'src/data-access/transaction.mongo.adapter';
import { User } from 'src/user/schemas/user.schema';
import { AdminMemberErasureService } from './admin-member-erasure.service';
import { ADMIN_MEMBER_ERASURE_PORT_PROVIDER } from './admin-member-erasure.mongo.adapter';
import { UserContactOtpService } from './user-contact-otp.service';
import { WithdrawController } from './withdraw.controller';
import { WithdrawService } from './withdraw.service';

/**
 * #4422 (from the #4420 review): POST /withdraw/delete-user-data applies the
 * signed-in admin's markets. The other controller specs build the controller
 * without AdminScopeService, so `resolveAccess` falls back to HQ and a revert
 * to `HQ_ACCESS` still passed them. Here the real erasure service and the real
 * AdminScopeService run behind the real controller; only their models are
 * stood in. The admin's scope comes from `req.user.scope`, as AuthAdminGuard
 * sets it, so a lookup that drops the request answers HQ and fails the
 * Vietnam test.
 */
const MEMBER_ID = '69520564e1e210338c1d2b87';

describe('POST /withdraw/delete-user-data applies the admin country scope (#4422)', () => {
  let app: INestApplication;
  const thaiMember = {
    _id: new Types.ObjectId(MEMBER_ID),
    market: 'TH',
    deletion_requested_at: null,
    deletion_scheduled_for: null,
    anonymized_at: null,
  };
  const userModel = {
    findById: jest.fn(() => ({
      select: jest.fn().mockReturnThis(),
      lean: jest.fn().mockReturnThis(),
      exec: jest.fn().mockResolvedValue(thaiMember),
    })),
    findOneAndUpdate: jest.fn(),
    // #4336 (founder answer 3 B): the accounts merged into the member. None.
    find: jest.fn(() => ({ exec: jest.fn().mockResolvedValue([]) })),
    updateMany: jest.fn(),
  };
  const session = {
    withTransaction: jest.fn(async (work: () => Promise<void>) => work()),
    endSession: jest.fn(),
  };
  const connection = { startSession: jest.fn() };
  const adminActivity = {
    appendRequiredInTx: jest.fn(),
    appendRead: jest.fn(),
  };
  const analytics = { capture: jest.fn() };
  // The admin_regions store behind AdminScopeService: the boot seed (updateOne)
  // and listRegions (find). No rows are stored, so listRegions answers SEA.
  const adminRegionModel = {
    updateOne: jest.fn(() => ({
      exec: jest.fn().mockResolvedValue(undefined),
    })),
    find: jest.fn(() => ({
      sort: () => ({ lean: () => ({ exec: () => Promise.resolve([]) }) }),
    })),
  };
  // The country the signed-in admin is scoped to. Each test sets it; the guard
  // stub puts it on req.user.scope, where AdminScopeService reads it.
  let adminCountry = 'VN';

  beforeAll(async () => {
    // A signed-in Super Admin. Who may reach the route is pinned by the RBAC
    // specs; this file is about which members they may reach.
    const superAdmin = {
      canActivate(context: ExecutionContext) {
        context.switchToHttp().getRequest<Request>().user = {
          sub: 'admin-1',
          username: 'Market admin',
          role: 'superadmin',
          scope: { kind: 'country', countryCodes: [adminCountry] },
        };
        return true;
      },
    };
    const moduleRef = await Test.createTestingModule({
      controllers: [WithdrawController],
      providers: [
        AdminMemberErasureService,
        ADMIN_MEMBER_ERASURE_PORT_PROVIDER,
        TRANSACTION_PORT_PROVIDER,
        AdminScopeService,
        ADMIN_SCOPE_PORT_PROVIDER,
        {
          provide: getModelToken(AdminRegion.name),
          useValue: adminRegionModel,
        },
        {
          provide: getModelToken(UserAdmin.name),
          useValue: { findById: jest.fn() },
        },
        { provide: getModelToken(User.name), useValue: userModel },
        { provide: getConnectionToken(), useValue: connection },
        { provide: AdminActivityService, useValue: adminActivity },
        { provide: AnalyticsService, useValue: analytics },
        { provide: WithdrawService, useValue: {} },
        { provide: UserContactOtpService, useValue: {} },
      ],
    })
      .overrideGuard(AuthAdminGuard)
      .useValue(superAdmin)
      .overrideGuard(RolesGuard)
      .useValue(superAdmin)
      .overrideGuard(FirebaseAuthGuard)
      .useValue(superAdmin)
      .overrideGuard(TermsAcceptanceGuard)
      .useValue(superAdmin)
      .overrideGuard(RateLimitGuard)
      .useValue(superAdmin)
      .overrideGuard(PlayIntegrityGuard)
      .useValue(superAdmin)
      .compile();

    app = moduleRef.createNestApplication();
    await app.init();
  });

  afterAll(async () => {
    await app?.close();
  });

  beforeEach(() => {
    jest.clearAllMocks();
    connection.startSession.mockResolvedValue(session);
    session.endSession.mockResolvedValue(undefined);
    userModel.findOneAndUpdate.mockResolvedValue({
      ...thaiMember,
      deletion_requested_at: new Date(),
      deletion_scheduled_for: new Date(),
    });
    adminActivity.appendRequiredInTx.mockResolvedValue(undefined);
    adminActivity.appendRead.mockResolvedValue(undefined);
    analytics.capture.mockResolvedValue(undefined);
  });

  it('given a Super Admin scoped to Vietnam > then a Thai member is refused with 403 and nothing is written', async () => {
    adminCountry = 'VN';

    const response = await request(app.getHttpServer())
      .post('/withdraw/delete-user-data')
      .send({ userId: MEMBER_ID })
      .expect(403);

    expect(response.body.message).toBe(ADMIN_GEO_OUT_OF_SCOPE);
    expect(connection.startSession).not.toHaveBeenCalled();
    expect(userModel.findOneAndUpdate).not.toHaveBeenCalled();
    expect(adminActivity.appendRequiredInTx).not.toHaveBeenCalled();
    expect(analytics.capture).not.toHaveBeenCalled();
  });

  it('given a Super Admin scoped to Thailand > then the same member is scheduled, so the refusal above is the scope', async () => {
    adminCountry = 'TH';

    const response = await request(app.getHttpServer())
      .post('/withdraw/delete-user-data')
      .send({ userId: MEMBER_ID })
      .expect(201);

    expect(response.body).toEqual({
      status: 'scheduled',
      deletionScheduledFor: expect.any(String),
      anonymizedAt: null,
      mergedAccountIds: [],
    });
    expect(userModel.findOneAndUpdate).toHaveBeenCalledTimes(1);
    expect(adminActivity.appendRequiredInTx).toHaveBeenCalledTimes(1);
  });
});
