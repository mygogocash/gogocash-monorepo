// The sign-in log first: before it exists, the suite stops here, before the
// auth controller and its imports start loading.
import { MemberSignInService } from 'src/member-sign-in/member-sign-in.service';
import { MemberSignInEvent } from 'src/member-sign-in/schemas/member-sign-in-event.schema';
import {
  INestApplication,
  Logger,
  UnauthorizedException,
} from '@nestjs/common';
import { getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import request from 'supertest';

import { AnalyticsService } from 'src/analytics/analytics.service';
import { AuthAdminGuard } from 'src/admin/jwt-auth-admin.guard';
import { TermsAcceptanceGuard } from 'src/legal-documents/terms-acceptance.guard';
import { NotificationService } from 'src/notification/notification.service';
import { PdpaConsentService } from 'src/pdpa/pdpa-consent.service';
import { EmailService } from '../email/email.service';
import { AuthController } from './auth.controller';
import { AuthService } from './auth.service';
import { FirebaseAuthGuard } from './firebase-auth.guard';
import { OtpService } from './otp.service';
import { RateLimitGuard } from './rate-limit.guard';

const MEMBER_ID = '665f0c0ffee0000000000001';

const authService = {
  signInFirebase: jest.fn(),
  signInMiniPaySiwe: jest.fn(),
  signInTelegram: jest.fn(),
  signInTelegramMiniApp: jest.fn(),
  signInLine: jest.fn(),
};
const notifications = {
  dispatch: jest.fn().mockResolvedValue({ status: 'sent' }),
};
const allow = { canActivate: () => true };

type Route = {
  path: string;
  method: string;
  mock: jest.Mock;
  body: Record<string, unknown>;
  bearer?: string;
};

/** The six routes that call notifyNewSignIn, with a body each one takes. */
const ROUTES: Route[] = [
  {
    path: '/auth/log-in',
    method: 'firebase',
    mock: authService.signInFirebase,
    body: { country: 'TH' },
    bearer: 'firebase-token',
  },
  {
    path: '/auth/register',
    method: 'firebase',
    mock: authService.signInFirebase,
    body: { country: 'TH' },
    bearer: 'firebase-token',
  },
  {
    path: '/auth/minipay-siwe',
    method: 'minipay',
    mock: authService.signInMiniPaySiwe,
    body: {
      address: `0x${'a'.repeat(40)}`,
      message: 'signed-message',
      signature: `0x${'1'.repeat(130)}`,
    },
  },
  {
    path: '/auth/log-in/telegram',
    method: 'telegram',
    mock: authService.signInTelegram,
    body: { auth_date: 1_700_000_000, first_name: 'GoGo', hash: 'h', id: 1 },
  },
  {
    path: '/auth/log-in/telegram-miniapp',
    method: 'telegram_miniapp',
    mock: authService.signInTelegramMiniApp,
    body: { initData: 'query_id=AA&hash=telegram-hash' },
  },
  {
    path: '/auth/line-login',
    method: 'line',
    mock: authService.signInLine,
    body: { id_line: 'U123' },
    bearer: 'line-token',
  },
];

const signedIn = (extra: Record<string, unknown> = {}) => ({
  token: 'jwt',
  refresh_token: 'refresh',
  user: { _id: MEMBER_ID, provider: 'google' },
  is_new_user: false,
  auth_flow: 'login',
  ...extra,
});

/**
 * #3478: with MEMBER_SIGN_IN_LOG_ENABLED on, every route that calls
 * notifyNewSignIn writes exactly one sign-in row when the sign-in succeeds
 * (registrations too) and none when it fails, and a failed write never fails
 * the sign-in. Real MemberSignInService over HTTP; only its model is faked.
 */
describe('AuthController > member sign-in log (#3478)', () => {
  const ORIGINAL = {
    log: process.env.MEMBER_SIGN_IN_LOG_ENABLED,
    secret: process.env.CF_EDGE_SECRET,
  };
  let app: INestApplication;
  let signInModel: { create: jest.Mock };

  const send = (route: Route) => {
    const call = request(app.getHttpServer())
      .post(route.path)
      .set('cf-connecting-ip', '203.0.113.24')
      .set('x-edge-auth', 'edge-secret')
      .set('X-GoGoCash-Client', 'android/1.0.12');
    return (
      route.bearer ? call.set('Authorization', `Bearer ${route.bearer}`) : call
    ).send(route.body);
  };

  beforeEach(async () => {
    jest.clearAllMocks();
    process.env.MEMBER_SIGN_IN_LOG_ENABLED = '1';
    process.env.CF_EDGE_SECRET = 'edge-secret';
    signInModel = { create: jest.fn().mockResolvedValue({}) };
    const moduleRef = await Test.createTestingModule({
      controllers: [AuthController],
      providers: [
        { provide: AuthService, useValue: authService },
        { provide: OtpService, useValue: {} },
        { provide: EmailService, useValue: {} },
        {
          provide: AnalyticsService,
          useValue: { capture: jest.fn().mockResolvedValue(undefined) },
        },
        { provide: NotificationService, useValue: notifications },
        {
          provide: PdpaConsentService,
          useValue: { linkConsentToUser: jest.fn() },
        },
        MemberSignInService,
        {
          provide: getModelToken(MemberSignInEvent.name),
          useValue: signInModel,
        },
      ],
    })
      .overrideGuard(RateLimitGuard)
      .useValue(allow)
      .overrideGuard(FirebaseAuthGuard)
      .useValue(allow)
      .overrideGuard(AuthAdminGuard)
      .useValue(allow)
      .overrideGuard(TermsAcceptanceGuard)
      .useValue(allow)
      .compile();
    app = moduleRef.createNestApplication();
    await app.init();
  });

  afterEach(async () => {
    await app?.close();
    for (const [key, value] of [
      ['MEMBER_SIGN_IN_LOG_ENABLED', ORIGINAL.log],
      ['CF_EDGE_SECRET', ORIGINAL.secret],
    ] as const) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    jest.restoreAllMocks();
  });

  it.each(ROUTES)(
    '$path > given the sign-in succeeds > then exactly one sign-in row, with method $method',
    async (route) => {
      route.mock.mockResolvedValue(signedIn());

      const res = await send(route);

      expect(res.status).toBe(201);
      expect(signInModel.create).toHaveBeenCalledTimes(1);
      const [row] = signInModel.create.mock.calls[0];
      expect(String(row.user_id)).toBe(MEMBER_ID);
      expect(row).toEqual(
        expect.objectContaining({
          action: 'sign_in',
          auth_method: route.method,
          ip: '203.0.113.24',
          ip_trusted: true,
          platform: 'android',
          app_version: '1.0.12',
        }),
      );
    },
  );

  it('POST /auth/register > given a brand-new account > then one row that says register, though no sign-in alert is sent', async () => {
    authService.signInFirebase.mockResolvedValue(
      signedIn({ is_new_user: true, auth_flow: 'register' }),
    );

    const res = await send(ROUTES[1]);

    expect(res.status).toBe(201);
    expect(signInModel.create).toHaveBeenCalledTimes(1);
    expect(signInModel.create).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'register', auth_method: 'firebase' }),
    );
    expect(notifications.dispatch).not.toHaveBeenCalled();
  });

  it.each(ROUTES)(
    '$path > given the sign-in fails > then no sign-in row',
    async (route) => {
      route.mock.mockRejectedValue(new UnauthorizedException('Sign-in failed'));

      const res = await send(route);

      expect(res.status).toBe(401);
      expect(signInModel.create).not.toHaveBeenCalled();
    },
  );

  it('POST /auth/log-in > given the sign-in log cannot be written > then the member is still signed in', async () => {
    authService.signInFirebase.mockResolvedValue(signedIn());
    signInModel.create.mockRejectedValue(new Error('mongo down'));
    const warn = jest
      .spyOn(Logger.prototype, 'warn')
      .mockImplementation(() => undefined);

    const res = await send(ROUTES[0]);

    expect(res.status).toBe(201);
    expect(res.body.token).toBe('jwt');
    expect(signInModel.create).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledWith('Member sign-in log write failed: Error');
  });

  it('POST /auth/log-in > given MEMBER_SIGN_IN_LOG_ENABLED is off > then no sign-in row', async () => {
    delete process.env.MEMBER_SIGN_IN_LOG_ENABLED;
    authService.signInFirebase.mockResolvedValue(signedIn());

    const res = await send(ROUTES[0]);

    expect(res.status).toBe(201);
    expect(signInModel.create).not.toHaveBeenCalled();
  });
});
