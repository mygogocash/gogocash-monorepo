import { ExecutionContext, INestApplication } from '@nestjs/common';
import { getConnectionToken, getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import type { Request } from 'express';
import { Types } from 'mongoose';
import request from 'supertest';

import { AdminActivityService } from 'src/admin/activity/admin-activity.service';
import { AuthAdminGuard } from 'src/admin/jwt-auth-admin.guard';
import { RolesGuard } from 'src/admin/roles.guard';
import {
  ADMIN_GEO_OUT_OF_SCOPE,
  type AdminGeoAccess,
} from 'src/admin/scope/admin-geo-scope';
import { AdminScopeService } from 'src/admin/scope/admin-scope.service';
import { AnalyticsService } from 'src/analytics/analytics.service';
import { FirebaseAuthGuard } from 'src/auth/firebase-auth.guard';
import { RateLimitGuard } from 'src/auth/rate-limit.guard';
import { TermsAcceptanceGuard } from 'src/legal-documents/terms-acceptance.guard';
import { PlayIntegrityGuard } from 'src/play-integrity/play-integrity.guard';
import { User } from 'src/user/schemas/user.schema';
import { AdminMemberErasureService } from './admin-member-erasure.service';
import { UserContactOtpService } from './user-contact-otp.service';
import { WithdrawController } from './withdraw.controller';
import { WithdrawService } from './withdraw.service';

/**
 * #4422 (from the #4420 review): POST /withdraw/delete-user-data applies the
 * signed-in admin's markets. The other controller specs build the controller
 * without AdminScopeService, so `resolveAccess` falls back to HQ and a revert
 * to `HQ_ACCESS` still passed them. Here the real erasure service runs behind
 * the real controller; only its stores and the scope lookup are stood in.
 */
const MEMBER_ID = '69520564e1e210338c1d2b87';

const VN_ACCESS: AdminGeoAccess = {
  scope: { kind: 'country', countryCodes: ['VN'] },
  countrySet: ['VN'],
};
const TH_ACCESS: AdminGeoAccess = {
  scope: { kind: 'country', countryCodes: ['TH'] },
  countrySet: ['TH'],
};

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
  };
  const session = {
    withTransaction: jest.fn(async (work: () => Promise<void>) => work()),
    endSession: jest.fn(),
  };
  const connection = { startSession: jest.fn() };
  const adminActivity = { appendRequired: jest.fn(), appendRead: jest.fn() };
  const analytics = { capture: jest.fn() };
  const resolveFromRequest = jest.fn();

  beforeAll(async () => {
    // A signed-in Super Admin. Who may reach the route is pinned by the RBAC
    // specs; this file is about which members they may reach.
    const superAdmin = {
      canActivate(context: ExecutionContext) {
        context.switchToHttp().getRequest<Request>().user = {
          sub: 'admin-1',
          username: 'Market admin',
          role: 'superadmin',
        };
        return true;
      },
    };
    const moduleRef = await Test.createTestingModule({
      controllers: [WithdrawController],
      providers: [
        AdminMemberErasureService,
        { provide: getModelToken(User.name), useValue: userModel },
        { provide: getConnectionToken(), useValue: connection },
        { provide: AdminActivityService, useValue: adminActivity },
        { provide: AnalyticsService, useValue: analytics },
        { provide: AdminScopeService, useValue: { resolveFromRequest } },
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
    adminActivity.appendRequired.mockResolvedValue(undefined);
    adminActivity.appendRead.mockResolvedValue(undefined);
    analytics.capture.mockResolvedValue(undefined);
  });

  it('given a Super Admin scoped to Vietnam > then a Thai member is refused with 403 and nothing is written', async () => {
    resolveFromRequest.mockResolvedValueOnce(VN_ACCESS);

    const response = await request(app.getHttpServer())
      .post('/withdraw/delete-user-data')
      .send({ userId: MEMBER_ID })
      .expect(403);

    expect(response.body.message).toBe(ADMIN_GEO_OUT_OF_SCOPE);
    expect(resolveFromRequest).toHaveBeenCalledTimes(1);
    expect(connection.startSession).not.toHaveBeenCalled();
    expect(userModel.findOneAndUpdate).not.toHaveBeenCalled();
    expect(adminActivity.appendRequired).not.toHaveBeenCalled();
    expect(analytics.capture).not.toHaveBeenCalled();
  });

  it('given a Super Admin scoped to Thailand > then the same member is scheduled, so the refusal above is the scope', async () => {
    resolveFromRequest.mockResolvedValueOnce(TH_ACCESS);

    const response = await request(app.getHttpServer())
      .post('/withdraw/delete-user-data')
      .send({ userId: MEMBER_ID })
      .expect(201);

    expect(response.body).toEqual({
      status: 'scheduled',
      deletionScheduledFor: expect.any(String),
      anonymizedAt: null,
    });
    expect(userModel.findOneAndUpdate).toHaveBeenCalledTimes(1);
    expect(adminActivity.appendRequired).toHaveBeenCalledTimes(1);
  });
});
