import { ExecutionContext, INestApplication } from '@nestjs/common';
import { getModelToken } from '@nestjs/mongoose';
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
import { FirebaseAuthGuard } from 'src/auth/firebase-auth.guard';
import { RateLimitGuard } from 'src/auth/rate-limit.guard';
import { EmailService } from 'src/email/email.service';
import { TermsAcceptanceGuard } from 'src/legal-documents/terms-acceptance.guard';
import { NotificationService } from 'src/notification/notification.service';
import { PlayIntegrityGuard } from 'src/play-integrity/play-integrity.guard';
import { UserIdentity } from 'src/user/schemas/user-identity.schema';
import { User } from 'src/user/schemas/user.schema';
import { UserService } from 'src/user/user.service';
import { AdminMemberErasureService } from './admin-member-erasure.service';
import { UserContactOtp } from './schemas/user-contact-otp.schema';
import { UserContactOtpService } from './user-contact-otp.service';
import { USER_CONTACT_OTP_PORT_PROVIDER } from './user-contact-otp.mongo.adapter';
import { WithdrawController } from './withdraw.controller';
import { WithdrawService } from './withdraw.service';

/**
 * #4422: the three contact routes (send a code, check it, save) refuse an
 * erased member, and only after the signed-in admin's markets are applied.
 * The real controller, AdminScopeService and UserContactOtpService run; only
 * their models and senders are stood in. The scope comes from
 * `req.user.scope`, as AuthAdminGuard sets it, so a route that drops the
 * request answers head office and its Vietnam test fails.
 */
const MEMBER_ID = '69520564e1e210338c1d2b87';
const ERASED_MESSAGE =
  "This member's personal data was removed, so their profile and contacts can't be changed.";
const ROUTES: Array<[string, Record<string, unknown>]> = [
  [
    '/withdraw/send-user-contact-otp',
    { userId: MEMBER_ID, channel: 'email', target: 'new@example.com' },
  ],
  [
    '/withdraw/verify-user-contact-otp',
    {
      userId: MEMBER_ID,
      channel: 'email',
      target: 'new@example.com',
      otp: '123456',
    },
  ],
  [
    '/withdraw/update-withdraw-user',
    { userId: MEMBER_ID, fullName: 'Ada Lovelace' },
  ],
];

describe('the contact routes refuse an erased member after the admin scope (#4422)', () => {
  let app: INestApplication;
  /** A Thai member as the nightly purge leaves them. */
  const erasedThaiMember = {
    _id: new Types.ObjectId(MEMBER_ID),
    market: 'TH',
    anonymized_at: new Date('2026-10-02T03:00:00.000Z'),
    disabled: true,
    id_firebase: `deleted:${MEMBER_ID}`,
  };
  const userModel = {
    findById: jest.fn(() => ({
      exec: jest.fn().mockResolvedValue(erasedThaiMember),
    })),
    findOne: jest.fn(),
    findOneAndUpdate: jest.fn(),
  };
  const otpModel = {
    findOneAndUpdate: jest.fn(),
    findOne: jest.fn(),
    deleteOne: jest.fn(),
  };
  const emailService = { sendOtp: jest.fn() };
  const notifications = { dispatch: jest.fn() };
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
  // The country the signed-in admin is scoped to; each test sets it.
  let adminCountry = 'VN';

  beforeAll(async () => {
    const marketAdmin = {
      canActivate(context: ExecutionContext) {
        context.switchToHttp().getRequest<Request>().user = {
          sub: 'admin-1',
          username: 'Market admin',
          role: 'approver',
          scope: { kind: 'country', countryCodes: [adminCountry] },
        };
        return true;
      },
    };
    const moduleRef = await Test.createTestingModule({
      controllers: [WithdrawController],
      providers: [
        UserContactOtpService,
        USER_CONTACT_OTP_PORT_PROVIDER,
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
        { provide: getModelToken(UserContactOtp.name), useValue: otpModel },
        {
          provide: getModelToken(UserIdentity.name),
          useValue: { find: jest.fn() },
        },
        {
          provide: UserService,
          useValue: { incrementSessionVersion: jest.fn().mockResolvedValue(1) },
        },
        { provide: EmailService, useValue: emailService },
        { provide: NotificationService, useValue: notifications },
        { provide: WithdrawService, useValue: {} },
        { provide: AdminMemberErasureService, useValue: {} },
        { provide: AdminActivityService, useValue: {} },
      ],
    })
      .overrideGuard(AuthAdminGuard)
      .useValue(marketAdmin)
      .overrideGuard(RolesGuard)
      .useValue(marketAdmin)
      .overrideGuard(FirebaseAuthGuard)
      .useValue(marketAdmin)
      .overrideGuard(TermsAcceptanceGuard)
      .useValue(marketAdmin)
      .overrideGuard(RateLimitGuard)
      .useValue(marketAdmin)
      .overrideGuard(PlayIntegrityGuard)
      .useValue(marketAdmin)
      .compile();

    app = moduleRef.createNestApplication();
    await app.init();
  });

  afterAll(async () => {
    await app?.close();
  });

  beforeEach(() => {
    jest.clearAllMocks();
    // Shapes of the real query chains, so a route that skips the refusal
    // answers as it does today (201, or 400 with no code on file).
    otpModel.findOneAndUpdate.mockReturnValue({
      exec: jest.fn().mockResolvedValue({}),
    });
    otpModel.findOne.mockReturnValue({
      exec: jest.fn().mockResolvedValue(null),
    });
    otpModel.deleteOne.mockReturnValue({
      exec: jest.fn().mockResolvedValue({ deletedCount: 1 }),
    });
    userModel.findOneAndUpdate.mockReturnValue({
      exec: jest.fn().mockResolvedValue({ _id: MEMBER_ID }),
    });
    emailService.sendOtp.mockResolvedValue(undefined);
    notifications.dispatch.mockResolvedValue({ status: 'sent' });
  });

  it.each(ROUTES)(
    'POST %s > given an admin scoped to Vietnam > then 403 out of scope, so the deletion of a Thai member is not revealed',
    async (path, body) => {
      adminCountry = 'VN';

      const response = await request(app.getHttpServer())
        .post(path)
        .send(body)
        .expect(403);

      expect(response.body.message).toBe(ADMIN_GEO_OUT_OF_SCOPE);
      expect(userModel.findById).toHaveBeenCalledTimes(1);
      expect(otpModel.findOneAndUpdate).not.toHaveBeenCalled();
      expect(otpModel.findOne).not.toHaveBeenCalled();
      expect(userModel.findOneAndUpdate).not.toHaveBeenCalled();
      expect(emailService.sendOtp).not.toHaveBeenCalled();
    },
  );

  it.each(ROUTES)(
    'POST %s > given an admin scoped to Thailand > then 409 for the erased member and nothing is written, so the refusal above is the scope',
    async (path, body) => {
      adminCountry = 'TH';

      const response = await request(app.getHttpServer())
        .post(path)
        .send(body)
        .expect(409);

      expect(response.body.message).toBe(ERASED_MESSAGE);
      expect(otpModel.findOneAndUpdate).not.toHaveBeenCalled();
      expect(otpModel.findOne).not.toHaveBeenCalled();
      expect(userModel.findOneAndUpdate).not.toHaveBeenCalled();
      expect(emailService.sendOtp).not.toHaveBeenCalled();
    },
  );

  it('given an active in-scope Thai member > then email OTP send and email change return 400 ADMIN_EMAIL_SAVE_DISABLED (#6335)', async () => {
    adminCountry = 'TH';
    userModel.findById.mockReturnValueOnce({
      exec: jest.fn().mockResolvedValue({
        _id: new Types.ObjectId(MEMBER_ID),
        market: 'TH',
        email: 'old@example.com',
        id_firebase: 'line_U1',
      }),
    });

    const otpRes = await request(app.getHttpServer())
      .post('/withdraw/send-user-contact-otp')
      .send({ userId: MEMBER_ID, channel: 'email', target: 'new@example.com' })
      .expect(400);
    expect(otpRes.body.code).toBe('ADMIN_EMAIL_SAVE_DISABLED');
    expect(otpModel.findOneAndUpdate).not.toHaveBeenCalled();
    expect(emailService.sendOtp).not.toHaveBeenCalled();

    userModel.findById.mockReturnValueOnce({
      exec: jest.fn().mockResolvedValue({
        _id: new Types.ObjectId(MEMBER_ID),
        market: 'TH',
        email: 'old@example.com',
        id_firebase: 'line_U1',
      }),
    });

    const saveRes = await request(app.getHttpServer())
      .post('/withdraw/update-withdraw-user')
      .send({ userId: MEMBER_ID, emails: ['new@example.com'] })
      .expect(400);
    expect(saveRes.body.code).toBe('ADMIN_EMAIL_SAVE_DISABLED');
    expect(userModel.findOneAndUpdate).not.toHaveBeenCalled();
  });
});
