import { Test, TestingModule } from '@nestjs/testing';
import {
  BadRequestException,
  INestApplication,
  ServiceUnavailableException,
  ValidationPipe,
} from '@nestjs/common';
import request from 'supertest';
import {
  codeInEmail,
  emailServiceWithFakeResend,
  settleOnFakeClock,
} from 'src/email/testing/fake-resend';
import { AuthController } from './auth.controller';
import { AuthService } from './auth.service';
import { OtpService } from './otp.service';
import { EmailService } from '../email/email.service';
import { AnalyticsService } from 'src/analytics/analytics.service';
import { NotificationService } from 'src/notification/notification.service';
import { PdpaConsentService } from 'src/pdpa/pdpa-consent.service';
import { RateLimitGuard } from './rate-limit.guard';
import { FirebaseAuthGuard } from './firebase-auth.guard';
import { AuthAdminGuard } from 'src/admin/jwt-auth-admin.guard';
import { GLOBAL_VALIDATION_PIPE_OPTIONS } from 'src/common/validation-pipe.options';
import { TermsAcceptanceGuard } from 'src/legal-documents/terms-acceptance.guard';
import type { Request } from 'express';

// Mocked collaborators — the controller is exercised over real HTTP (supertest)
// so the route-level ValidationPipe wiring is what's under test, not the pipe in
// isolation. A NoSQL operator object in `email` MUST be rejected at the boundary
// before any OtpService/Mongo call (H1/C3 injection on the unauthenticated OTP
// endpoints).
const otpService = {
  createOtp: jest.fn(),
  verifyOtp: jest.fn(),
};
const emailService = { sendOtp: jest.fn() };
const authService = {
  generateTempToken: jest.fn(),
  refreshSession: jest.fn(),
  issueSiweNonce: jest.fn(),
  signIn: jest.fn(),
  signInFirebase: jest.fn(),
  signInMiniPaySiwe: jest.fn(),
  signInTelegram: jest.fn(),
  signInTelegramMiniApp: jest.fn(),
  signInLine: jest.fn(),
};
const analytics = { capture: jest.fn().mockResolvedValue(undefined) };
const notifications = {
  dispatch: jest.fn().mockResolvedValue({ status: 'sent' }),
};
const consentService = {
  linkConsentToUser: jest
    .fn()
    .mockResolvedValue({ linked: true, id: 'link-1' }),
};
const allow = { canActivate: () => true };

describe('AuthController', () => {
  let controller: AuthController;
  let app: INestApplication;

  beforeEach(async () => {
    jest.clearAllMocks();
    const moduleRef: TestingModule = await Test.createTestingModule({
      controllers: [AuthController],
      providers: [
        { provide: AuthService, useValue: authService },
        { provide: OtpService, useValue: otpService },
        { provide: EmailService, useValue: emailService },
        { provide: AnalyticsService, useValue: analytics },
        { provide: NotificationService, useValue: notifications },
        { provide: PdpaConsentService, useValue: consentService },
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

    controller = moduleRef.get<AuthController>(AuthController);
    app = moduleRef.createNestApplication();
    await app.init();
  });

  afterEach(async () => {
    await app?.close();
  });

  it('should be defined', () => {
    expect(controller).toBeDefined();
  });

  describe('POST /auth/sign-in > retired provider compatibility route', () => {
    it('returns 401 before AuthService or provider logic can run', async () => {
      const res = await request(app.getHttpServer())
        .post('/auth/sign-in')
        .send({
          address: '0xabc',
          id_crossmint: 'historical-id',
          email: 'user@example.com',
        });

      expect(res.status).toBe(401);
      expect(authService.signIn).not.toHaveBeenCalled();
    });
  });

  describe('Firebase login/register intent', () => {
    it('POST /auth/log-in disables implicit phone registration', async () => {
      authService.signInFirebase.mockResolvedValue({
        token: 'jwt',
        user: { _id: 'user-1', provider: 'phone' },
      });

      const res = await request(app.getHttpServer())
        .post('/auth/log-in')
        .set('Authorization', 'Bearer firebase-token')
        .send({ country: 'TH' });

      expect(res.status).toBe(201);
      expect(authService.signInFirebase).toHaveBeenCalledWith(
        'firebase-token',
        expect.objectContaining({ country: 'TH' }),
        { allowPhoneRegistration: false },
      );
    });

    it('POST /auth/register allows explicit phone registration', async () => {
      authService.signInFirebase.mockResolvedValue({
        token: 'jwt',
        user: { _id: 'user-1', provider: 'phone' },
      });

      const res = await request(app.getHttpServer())
        .post('/auth/register')
        .set('Authorization', 'Bearer firebase-token')
        .send({ country: 'TH' });

      expect(res.status).toBe(201);
      expect(authService.signInFirebase).toHaveBeenCalledWith(
        'firebase-token',
        expect.objectContaining({ country: 'TH' }),
        { allowPhoneRegistration: true, allowPasswordRegistration: true },
      );
    });

    it('POST /auth/register records a login when Firebase resolves an existing user', async () => {
      authService.signInFirebase.mockResolvedValue({
        auth_flow: 'login',
        is_new_user: false,
        token: 'jwt',
        user: {
          _id: 'user-1',
          email: 'member@gogocash.co',
          provider: 'phone',
          username: 'member',
        },
      });

      await request(app.getHttpServer())
        .post('/auth/register')
        .set('Authorization', 'Bearer firebase-token')
        .send({ country: 'TH' });

      expect(analytics.capture).toHaveBeenCalledWith(
        'user_login',
        expect.any(Object),
        expect.objectContaining({ auth_provider: 'phone' }),
      );
      expect(analytics.capture).not.toHaveBeenCalledWith(
        'complete_registration',
        expect.anything(),
        expect.anything(),
      );
    });

    it('POST /auth/log-in > given X-PDPA-Consent-ID > then links consent to the user', async () => {
      authService.signInFirebase.mockResolvedValue({
        token: 'jwt',
        user: { _id: 'user-1', provider: 'phone' },
      });

      const res = await request(app.getHttpServer())
        .post('/auth/log-in')
        .set('Authorization', 'Bearer firebase-token')
        .set('X-PDPA-Consent-ID', 'install-abc')
        .send({ country: 'TH' });

      expect(res.status).toBe(201);
      expect(consentService.linkConsentToUser).toHaveBeenCalledWith(
        'install-abc',
        'user-1',
      );
    });

    it('POST /auth/register > given X-PDPA-Consent-ID > then links consent to the user', async () => {
      authService.signInFirebase.mockResolvedValue({
        auth_flow: 'register',
        is_new_user: true,
        token: 'jwt',
        user: { _id: 'user-2', provider: 'phone' },
      });

      const res = await request(app.getHttpServer())
        .post('/auth/register')
        .set('Authorization', 'Bearer firebase-token')
        .set('X-PDPA-Consent-ID', 'install-xyz')
        .send({ country: 'TH' });

      expect(res.status).toBe(201);
      expect(consentService.linkConsentToUser).toHaveBeenCalledWith(
        'install-xyz',
        'user-2',
      );
    });

    /**
     * #1496 — the self-healing half. Every session-MINTING route already
     * links, so the members stuck at deny_reason=missing_row are those whose
     * sessions predate the linking. Refresh is the one route every existing
     * member revisits, so linking there heals the backlog organically on the
     * next token rotation — no backfill required.
     */
    it('POST /auth/refresh > given X-PDPA-Consent-ID > then links consent to the token owner', async () => {
      authService.refreshSession.mockResolvedValue({
        token: 'new-jwt',
        refresh_token: 'new-refresh',
        userId: 'user-9',
      });

      const res = await request(app.getHttpServer())
        .post('/auth/refresh')
        .set('X-PDPA-Consent-ID', 'install-heal')
        .send({ refresh_token: 'old-refresh' });

      expect(res.status).toBe(201);
      expect(consentService.linkConsentToUser).toHaveBeenCalledWith(
        'install-heal',
        'user-9',
      );
    });

    it('POST /auth/refresh > then the response body carries only the token pair', async () => {
      // userId rides the service return for the link above; leaking it into
      // the response would silently widen the wire contract.
      authService.refreshSession.mockResolvedValue({
        token: 'new-jwt',
        refresh_token: 'new-refresh',
        userId: 'user-9',
      });

      const res = await request(app.getHttpServer())
        .post('/auth/refresh')
        .set('X-PDPA-Consent-ID', 'install-heal')
        .send({ refresh_token: 'old-refresh' });

      expect(res.body).toEqual({
        token: 'new-jwt',
        refresh_token: 'new-refresh',
      });
    });

    it('POST /auth/refresh > given no consent header > then refreshes without linking', async () => {
      authService.refreshSession.mockResolvedValue({
        token: 'new-jwt',
        refresh_token: 'new-refresh',
        userId: 'user-9',
      });

      const res = await request(app.getHttpServer())
        .post('/auth/refresh')
        .send({ refresh_token: 'old-refresh' });

      expect(res.status).toBe(201);
      expect(consentService.linkConsentToUser).not.toHaveBeenCalled();
    });

    it('POST /auth/refresh > given the link write fails > then the refresh still succeeds', async () => {
      // Same contract as every minting route: a link failure cannot block auth.
      authService.refreshSession.mockResolvedValue({
        token: 'new-jwt',
        refresh_token: 'new-refresh',
        userId: 'user-9',
      });
      consentService.linkConsentToUser.mockRejectedValueOnce(
        new Error('mongo down'),
      );

      const res = await request(app.getHttpServer())
        .post('/auth/refresh')
        .set('X-PDPA-Consent-ID', 'install-heal')
        .send({ refresh_token: 'old-refresh' });

      expect(res.status).toBe(201);
      expect(res.body).toEqual({
        token: 'new-jwt',
        refresh_token: 'new-refresh',
      });
    });

    it('POST /auth/log-in > given no consent header > then does not link consent', async () => {
      authService.signInFirebase.mockResolvedValue({
        token: 'jwt',
        user: { _id: 'user-1', provider: 'phone' },
      });

      await request(app.getHttpServer())
        .post('/auth/log-in')
        .set('Authorization', 'Bearer firebase-token')
        .send({ country: 'TH' });

      expect(consentService.linkConsentToUser).not.toHaveBeenCalled();
    });

    it.each([
      {
        configure: () =>
          authService.signInMiniPaySiwe.mockResolvedValue({
            token: 'jwt-minipay',
            user: { _id: 'user-minipay', provider: 'minipay' },
          }),
        path: '/auth/minipay-siwe',
        body: {
          address: `0x${'a'.repeat(40)}`,
          message: 'signed-message',
          signature: `0x${'1'.repeat(130)}`,
        },
        userId: 'user-minipay',
      },
      {
        configure: () =>
          authService.signInTelegram.mockResolvedValue({
            token: 'jwt-telegram',
            user: { _id: 'user-telegram', provider: 'telegram' },
          }),
        path: '/auth/log-in/telegram',
        body: {
          auth_date: 1_700_000_000,
          first_name: 'GoGo',
          hash: 'telegram-hash',
          id: 12345,
        },
        userId: 'user-telegram',
      },
      {
        configure: () =>
          authService.signInTelegramMiniApp.mockResolvedValue({
            token: 'jwt-telegram-miniapp',
            user: { _id: 'user-telegram-miniapp', provider: 'telegram' },
          }),
        path: '/auth/log-in/telegram-miniapp',
        body: { initData: 'query_id=AA&hash=telegram-hash' },
        userId: 'user-telegram-miniapp',
      },
      {
        configure: () =>
          authService.signInLine.mockResolvedValue({
            token: 'jwt-line',
            user: { _id: 'user-line', provider: 'line' },
          }),
        path: '/auth/line-login',
        body: { id_line: 'U123' },
        userId: 'user-line',
      },
    ])(
      '$path > given X-PDPA-Consent-ID > awaits an account link for the authenticated result',
      async ({ configure, path, body, userId }) => {
        configure();

        const res = await request(app.getHttpServer())
          .post(path)
          .set('X-PDPA-Consent-ID', 'install-provider')
          .send(body);

        expect(res.status).toBe(201);
        expect(consentService.linkConsentToUser).toHaveBeenCalledWith(
          'install-provider',
          userId,
        );
      },
    );

    it('given consent linking fails after a successful auth exchange > still returns the session', async () => {
      authService.signInMiniPaySiwe.mockResolvedValue({
        token: 'jwt-minipay',
        user: { _id: 'user-minipay', provider: 'minipay' },
      });
      consentService.linkConsentToUser.mockRejectedValueOnce(
        new Error('mongo unavailable'),
      );

      const res = await request(app.getHttpServer())
        .post('/auth/minipay-siwe')
        .set('X-PDPA-Consent-ID', 'install-provider')
        .send({
          address: `0x${'a'.repeat(40)}`,
          message: 'signed-message',
          signature: `0x${'1'.repeat(130)}`,
        });

      expect(res.status).toBe(201);
      expect(res.body.token).toBe('jwt-minipay');
    });

    it('waits for the best-effort account-link write before returning the session', async () => {
      authService.signInMiniPaySiwe.mockResolvedValue({
        token: 'jwt-minipay',
        user: { _id: 'user-minipay', provider: 'minipay' },
      });
      let releaseLink:
        ((value: { linked: boolean; id: string }) => void) | undefined;
      consentService.linkConsentToUser.mockReturnValueOnce(
        new Promise((resolve) => {
          releaseLink = resolve;
        }),
      );
      const req = {
        headers: { 'x-pdpa-consent-id': 'install-provider' },
      } as unknown as Request;

      let settled = false;
      const response = controller
        .loginMiniPaySiwe(req, {
          address: `0x${'a'.repeat(40)}`,
          message: 'signed-message',
          signature: `0x${'1'.repeat(130)}`,
        })
        .finally(() => {
          settled = true;
        });
      await new Promise((resolve) => setImmediate(resolve));

      expect(consentService.linkConsentToUser).toHaveBeenCalled();
      expect(settled).toBe(false);
      releaseLink?.({ linked: true, id: 'link-1' });
      await expect(response).resolves.toMatchObject({ token: 'jwt-minipay' });
    });

    it('bounds a hung account-link write without withholding the authenticated session', async () => {
      jest.useFakeTimers();
      authService.signInMiniPaySiwe.mockResolvedValue({
        token: 'jwt-minipay',
        user: { _id: 'user-minipay', provider: 'minipay' },
      });
      consentService.linkConsentToUser.mockReturnValueOnce(
        new Promise(() => undefined),
      );
      const req = {
        headers: { 'x-pdpa-consent-id': 'install-provider' },
      } as unknown as Request;

      const response = controller.loginMiniPaySiwe(req, {
        address: `0x${'a'.repeat(40)}`,
        message: 'signed-message',
        signature: `0x${'1'.repeat(130)}`,
      });
      await jest.advanceTimersByTimeAsync(750);

      await expect(response).resolves.toMatchObject({ token: 'jwt-minipay' });
      jest.useRealTimers();
    });
  });

  describe('analytics person properties > PDPA-safe $set allowlist', () => {
    it('POST /auth/log-in > $set allowlist + signup_date via $set_once', async () => {
      authService.signInFirebase.mockResolvedValue({
        auth_flow: 'login',
        token: 'jwt',
        user: {
          _id: 'user-1',
          email: 'member@gogocash.co',
          provider: 'google',
          username: 'member',
          createdAt: new Date('2026-01-15T12:00:00.000Z'),
        },
      });

      await request(app.getHttpServer())
        .post('/auth/log-in')
        .set('Authorization', 'Bearer firebase-token')
        .set('x-app-locale', 'th')
        .send({ country: 'TH', pathname: '/login' });

      const loginCall = analytics.capture.mock.calls.find(
        ([event]) => event === 'user_login',
      );
      expect(loginCall).toBeDefined();
      const props = loginCall![2];
      const set = props.$set;

      expect(set).not.toHaveProperty('email');
      expect(set).not.toHaveProperty('username');
      expect(set).not.toHaveProperty('name');
      expect(set).not.toHaveProperty('phone_e164');
      expect(set).not.toHaveProperty('full_name');
      expect(set).not.toHaveProperty('signup_date');
      expect(props).not.toHaveProperty('pathname');
      expect(set).toEqual({
        locale: 'th',
        region: 'TH',
        platform: 'api',
        login_state: 'authenticated',
        auth_flow: 'login',
        signup_source: 'google',
      });
      expect(props.$set_once).toEqual({ signup_date: '2026-01-15' });
    });

    it('POST /auth/register > $set allowlist + signup_date via $set_once', async () => {
      authService.signInFirebase.mockResolvedValue({
        auth_flow: 'register',
        is_new_user: true,
        token: 'jwt',
        user: {
          _id: 'user-2',
          email: 'newbie@gogocash.co',
          provider: 'phone',
          username: 'newbie',
          createdAt: new Date('2026-07-27T08:00:00.000Z'),
        },
      });

      await request(app.getHttpServer())
        .post('/auth/register')
        .set('Authorization', 'Bearer firebase-token')
        .send({ country: 'TH', pathname: '/register' });

      const registerCall = analytics.capture.mock.calls.find(
        ([event]) => event === 'complete_registration',
      );
      expect(registerCall).toBeDefined();
      const props = registerCall![2];
      const set = props.$set;

      expect(set).not.toHaveProperty('email');
      expect(set).not.toHaveProperty('username');
      expect(set).not.toHaveProperty('name');
      expect(set).not.toHaveProperty('phone_e164');
      expect(set).not.toHaveProperty('full_name');
      expect(set).not.toHaveProperty('signup_date');
      expect(props).not.toHaveProperty('pathname');
      expect(set).toEqual({
        locale: 'en',
        region: 'TH',
        platform: 'api',
        login_state: 'authenticated',
        auth_flow: 'register',
        signup_source: 'phone',
      });
      expect(props.$set_once).toEqual({ signup_date: '2026-07-27' });
    });
  });

  describe('POST /auth/email/request-otp > given a NoSQL operator object as email', () => {
    it('then it is rejected with 400 before any OtpService call', async () => {
      const res = await request(app.getHttpServer())
        .post('/auth/email/request-otp')
        .send({ email: { $gt: '' } });

      expect(res.status).toBe(400);
      expect(otpService.createOtp).not.toHaveBeenCalled();
    });
  });

  describe('POST /auth/email/request-otp > given a valid email', () => {
    it('then OtpService.createOtp is called with the email string', async () => {
      otpService.createOtp.mockResolvedValue('123456');
      emailService.sendOtp.mockResolvedValue(undefined);

      const res = await request(app.getHttpServer())
        .post('/auth/email/request-otp')
        .send({ email: 'user@example.com' });

      expect(res.status).toBe(201);
      expect(otpService.createOtp).toHaveBeenCalledWith('user@example.com');
    });

    it('then the email states the 5 minutes this code lives (#5722)', async () => {
      otpService.createOtp.mockResolvedValue('123456');
      emailService.sendOtp.mockResolvedValue(undefined);

      await request(app.getHttpServer())
        .post('/auth/email/request-otp')
        .send({ email: 'user@example.com' });

      expect(emailService.sendOtp).toHaveBeenCalledWith(
        'user@example.com',
        '123456',
        5,
      );
    });
  });

  /**
   * #5722 slice 1.3b (#5747 review L3): Resend took the code email, but its
   * answer did not come back inside the send's time limit. The code stays
   * (nothing here deletes it), and the answer tells the member to look in the
   * inbox before asking again, since a new code replaces the one they hold.
   */
  describe('POST /auth/email/request-otp > through the real EmailService and a fake Resend', () => {
    afterEach(() => {
      emailService.sendOtp.mockReset();
      otpService.createOtp.mockReset();
    });

    it('given Resend accepts the email and then times out > then the code is not replaced and the answer says to check the inbox', async () => {
      otpService.createOtp.mockResolvedValue('123456');
      const { emailService: real, requests } = emailServiceWithFakeResend(
        'accepts-then-times-out',
      );
      emailService.sendOtp.mockImplementation(
        (to: string, otp: string, minutes: number) =>
          real.sendOtp(to, otp, minutes),
      );

      const outcome = await settleOnFakeClock(() =>
        controller.requestOtp({ email: 'user@example.com' }),
      );

      expect(codeInEmail(requests[0])).toBe('123456');
      expect(otpService.createOtp).toHaveBeenCalledTimes(1);
      expect(outcome.error).toBeInstanceOf(ServiceUnavailableException);
      expect((outcome.error as Error).message).toBe(
        'We could not confirm that the code email was sent. Check your inbox and spam folder: if it arrived, the code works for 5 minutes. If it has not arrived, try again shortly.',
      );
    });

    it('given a 400 refusal (the email was certainly not sent) > then the answer is the usual 503', async () => {
      otpService.createOtp.mockResolvedValue('123456');
      const { emailService: real } = emailServiceWithFakeResend({
        refuses: { statusCode: 400, name: 'validation_error' },
      });
      emailService.sendOtp.mockImplementation(
        (to: string, otp: string, minutes: number) =>
          real.sendOtp(to, otp, minutes),
      );

      const outcome = await settleOnFakeClock(() =>
        controller.requestOtp({ email: 'user@example.com' }),
      );

      expect((outcome.error as Error).message).toBe(
        'Email delivery is temporarily unavailable. Please try again, or contact an administrator if it continues.',
      );
    });
  });

  describe('POST /auth/email/verify-otp (#2217 wrong vs expired)', () => {
    it('a wrong code is 401 and does not mention expiry', async () => {
      otpService.verifyOtp.mockResolvedValue(false);

      const res = await request(app.getHttpServer())
        .post('/auth/email/verify-otp')
        .send({ email: 'user@example.com', otp: '000000' });

      expect(res.status).toBe(401);
      expect(JSON.stringify(res.body)).not.toMatch(/expired/i);
      expect(authService.generateTempToken).not.toHaveBeenCalled();
    });

    it('an expired code stays 400 so the member is told to send a new one', async () => {
      otpService.verifyOtp.mockRejectedValue(
        new BadRequestException(
          'OTP not found or expired. Please request a new one.',
        ),
      );

      const res = await request(app.getHttpServer())
        .post('/auth/email/verify-otp')
        .send({ email: 'user@example.com', otp: '123456' });

      expect(res.status).toBe(400);
      expect(JSON.stringify(res.body)).toMatch(/expired/i);
      expect(authService.generateTempToken).not.toHaveBeenCalled();
    });
  });

  /*
   * POST /auth/send-otp and POST /auth/verify-otp are REMOVED (#2216).
   *
   * They had no caller in this repository, were internet-reachable, and
   * send-otp emailed a login code to any address supplied. #2212 locked them
   * behind LEGACY_EMAIL_OTP_ENABLED; #2216 deletes the door, the UserOtp
   * collection, and the switch. A leftover LEGACY_EMAIL_OTP_ENABLED=true must
   * not bring them back.
   *
   * These tests are the fence: re-adding the routes turns them red.
   */
  describe('POST /auth/send-otp and /auth/verify-otp (removed, #2216)', () => {
    const previous = process.env.LEGACY_EMAIL_OTP_ENABLED;

    afterEach(() => {
      if (previous === undefined) delete process.env.LEGACY_EMAIL_OTP_ENABLED;
      else process.env.LEGACY_EMAIL_OTP_ENABLED = previous;
    });

    it('send-otp is gone even when the retired switch is on', async () => {
      process.env.LEGACY_EMAIL_OTP_ENABLED = 'true';
      const res = await request(app.getHttpServer())
        .post('/auth/send-otp')
        .send({ email: 'anyone@example.com' });

      expect(res.status).toBe(404);
      expect(otpService.verifyOtp).not.toHaveBeenCalled();
    });

    it('verify-otp is gone even when the retired switch is on', async () => {
      process.env.LEGACY_EMAIL_OTP_ENABLED = 'true';
      const res = await request(app.getHttpServer())
        .post('/auth/verify-otp')
        .send({ email: 'anyone@example.com', otp: '123456' });

      expect(res.status).toBe(404);
      expect(otpService.verifyOtp).not.toHaveBeenCalled();
    });
  });

  /*
   * POST /auth/phone-sign-in/eligibility is REMOVED, not refactored.
   *
   * It carried no auth guard and answered "does an account exist for this
   * phone number?" to anyone who asked. isPhoneLoginEligible did a real
   * lookup (verified_phone_e164, then the mobile-format candidates) and
   * returned true only for an existing, non-disabled user — a truthful
   * yes/no per number. A 5/min per-caller limit does not stop enumeration of
   * a national mobile range by anyone willing to rotate source addresses.
   *
   * Nothing calls it. Its only client, apps/app/src/auth/phoneLoginEligibility.ts,
   * stopped being used in #1033 (2026-07-27) when /login gained the ability to
   * create accounts via phone — after which "is this number eligible" stopped
   * being a question the product asks at all.
   *
   * These tests are the fence: re-adding the route turns them red rather than
   * quietly restoring the oracle.
   */
  describe('POST /auth/phone-sign-in/eligibility (removed)', () => {
    it('is gone, so an unauthenticated caller cannot probe whether a phone has an account', async () => {
      const res = await request(app.getHttpServer())
        .post('/auth/phone-sign-in/eligibility')
        .send({ phone_e164: '+66812345678' });

      expect(res.status).toBe(404);
    });

    it('answers identically for a second number, so the status is not itself a lookup result', async () => {
      // Guards a "fix" that keeps the route and 404s only for unknown numbers —
      // that would still be an oracle, merely an inverted one.
      const res = await request(app.getHttpServer())
        .post('/auth/phone-sign-in/eligibility')
        .send({ phone_e164: '+66812345679' });

      expect(res.status).toBe(404);
    });
  });

  // The Mini App route has NO per-route ValidationPipe; only the global pipe
  // (main.ts) validates its DTO. This block builds a dedicated app wired with
  // the SAME GLOBAL_VALIDATION_PIPE_OPTIONS so the DTO boundary is exercised
  // exactly as in production — the shared `app` above (per-route pipes only)
  // would let malformed initData through.
  describe('POST /auth/log-in/telegram-miniapp', () => {
    let miniApp: INestApplication;

    beforeEach(async () => {
      const moduleRef: TestingModule = await Test.createTestingModule({
        controllers: [AuthController],
        providers: [
          { provide: AuthService, useValue: authService },
          { provide: OtpService, useValue: otpService },
          { provide: EmailService, useValue: emailService },
          { provide: AnalyticsService, useValue: analytics },
          { provide: NotificationService, useValue: notifications },
          { provide: PdpaConsentService, useValue: consentService },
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

      miniApp = moduleRef.createNestApplication();
      miniApp.useGlobalPipes(
        new ValidationPipe(GLOBAL_VALIDATION_PIPE_OPTIONS),
      );
      await miniApp.init();
    });

    afterEach(async () => {
      await miniApp?.close();
    });

    it('given a valid initData string > calls signInTelegramMiniApp with the raw initData and returns the session envelope', async () => {
      const initData =
        'query_id=AA&user=%7B%22id%22%3A1%7D&auth_date=1700000000&hash=abc';
      authService.signInTelegramMiniApp.mockResolvedValue({
        token: 'jwt',
        user: { _id: 'u1', provider: 'telegram' },
        is_new_user: false,
        auth_flow: 'login',
      });

      const res = await request(miniApp.getHttpServer())
        .post('/auth/log-in/telegram-miniapp')
        .send({ initData });

      expect(res.status).toBe(201);
      // The raw query string is passed through untouched — its exact bytes are
      // part of the signature the service verifies.
      expect(authService.signInTelegramMiniApp).toHaveBeenCalledWith(
        initData,
        undefined,
        {
          terms_content_sha256: undefined,
          terms_version: undefined,
        },
        undefined,
        undefined,
      );
      expect(res.body).toMatchObject({
        message: 'Login successful!',
        token: 'jwt',
        auth_flow: 'login',
      });
    });

    it('given a sibling referral_id > forwards it as the fifth argument', async () => {
      const initData =
        'query_id=AA&user=%7B%22id%22%3A1%7D&auth_date=1700000000&hash=abc';
      authService.signInTelegramMiniApp.mockResolvedValue({
        token: 'jwt',
        user: { _id: 'u1', provider: 'telegram' },
        is_new_user: true,
        auth_flow: 'register',
      });

      const res = await request(miniApp.getHttpServer())
        .post('/auth/log-in/telegram-miniapp')
        .send({ initData, referral_id: 'K7M2QX' });

      expect(res.status).toBe(201);
      expect(authService.signInTelegramMiniApp).toHaveBeenCalledWith(
        initData,
        undefined,
        {
          terms_content_sha256: undefined,
          terms_version: undefined,
        },
        undefined,
        'K7M2QX',
      );
    });

    it('given a missing initData > rejects with 400 before AuthService is called', async () => {
      const res = await request(miniApp.getHttpServer())
        .post('/auth/log-in/telegram-miniapp')
        .send({});

      expect(res.status).toBe(400);
      expect(authService.signInTelegramMiniApp).not.toHaveBeenCalled();
    });

    it('given a NoSQL operator object as initData > rejects with 400 before AuthService is called', async () => {
      const res = await request(miniApp.getHttpServer())
        .post('/auth/log-in/telegram-miniapp')
        .send({ initData: { $gt: '' } });

      expect(res.status).toBe(400);
      expect(authService.signInTelegramMiniApp).not.toHaveBeenCalled();
    });
  });

  // Address-bound SIWE nonce (#1060 Phase 1): the global ValidationPipe must
  // 400 missing/invalid `address` before AuthService issues an unbound nonce.
  describe('GET /auth/siwe-nonce', () => {
    let siweApp: INestApplication;
    const ADDRESS = '0x' + 'a'.repeat(40);

    beforeEach(async () => {
      const moduleRef: TestingModule = await Test.createTestingModule({
        controllers: [AuthController],
        providers: [
          { provide: AuthService, useValue: authService },
          { provide: OtpService, useValue: otpService },
          { provide: EmailService, useValue: emailService },
          { provide: AnalyticsService, useValue: analytics },
          { provide: NotificationService, useValue: notifications },
          { provide: PdpaConsentService, useValue: consentService },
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

      siweApp = moduleRef.createNestApplication();
      siweApp.useGlobalPipes(
        new ValidationPipe(GLOBAL_VALIDATION_PIPE_OPTIONS),
      );
      await siweApp.init();
    });

    afterEach(async () => {
      await siweApp?.close();
    });

    it('given a valid address > issues a nonce bound to that wallet', async () => {
      authService.issueSiweNonce.mockResolvedValue({ nonce: 'abc123nonce' });

      const res = await request(siweApp.getHttpServer()).get(
        `/auth/siwe-nonce?address=${ADDRESS}`,
      );

      expect(res.status).toBe(200);
      expect(res.body).toEqual({ nonce: 'abc123nonce' });
      expect(authService.issueSiweNonce).toHaveBeenCalledWith(ADDRESS);
    });

    it('given a missing address > rejects with 400 before AuthService is called', async () => {
      const res = await request(siweApp.getHttpServer()).get(
        '/auth/siwe-nonce',
      );

      expect(res.status).toBe(400);
      expect(authService.issueSiweNonce).not.toHaveBeenCalled();
    });

    it('given an invalid address > rejects with 400 before AuthService is called', async () => {
      const res = await request(siweApp.getHttpServer()).get(
        '/auth/siwe-nonce?address=not-an-address',
      );

      expect(res.status).toBe(400);
      expect(authService.issueSiweNonce).not.toHaveBeenCalled();
    });
  });

  // ---------------------------------------------------------------------------
  // security.new_sign_in notification.
  //
  // This is the ONLY wired event with alwaysSend:true — it deliberately ignores
  // the per-user email opt-out, because a sign-in alert that a thief can switch
  // off is not a security control. That makes it the one event capable of mailing
  // a member who never opted in, so the occurrence grain matters enormously: the
  // mobile app re-authenticates on launch, and a per-request grain would email on
  // every app open. The grain is (user, provider, UTC day).
  // ---------------------------------------------------------------------------
  describe('security.new_sign_in notification', () => {
    beforeEach(() => {
      jest.useFakeTimers().setSystemTime(new Date('2026-07-25T05:12:00.000Z'));
    });

    afterEach(() => {
      jest.useRealTimers();
    });

    it('POST /auth/log-in > given a returning member > then dispatches security.new_sign_in bucketed to the UTC day', async () => {
      authService.signInFirebase.mockResolvedValue({
        token: 'jwt',
        user: { _id: 'user-1', provider: 'google' },
        is_new_user: false,
        auth_flow: 'login',
      });

      await request(app.getHttpServer())
        .post('/auth/log-in')
        .set('Authorization', 'Bearer firebase-token')
        .send({ country: 'TH' });

      expect(notifications.dispatch).toHaveBeenCalledWith({
        userId: 'user-1',
        event: 'security.new_sign_in',
        // Bucket segment is the auth METHOD (stable, endpoint-derived); the
        // member-facing detail names the provider THEY recognise. "firebase" is
        // our vendor, "google" is the button they pressed.
        occurrenceId: 'user-1:firebase:2026-07-25',
        vars: {
          detail: 'Signed in with google',
          // #5722: one ISO instant; the copy catalog shows it per locale on
          // the Bangkok clock, so the sender no longer writes a UTC label.
          occurredAt: '2026-07-25T05:12:00.000Z',
        },
      });
    });

    it('POST /auth/register > given a brand-new account > then no sign-in alert is dispatched', async () => {
      // The member is looking at the screen that just created the account.
      // "New sign-in to your GoGoCash account" would read as a breach warning
      // about their own registration.
      authService.signInFirebase.mockResolvedValue({
        token: 'jwt',
        user: { _id: 'user-2', provider: 'phone' },
        is_new_user: true,
        auth_flow: 'register',
      });

      await request(app.getHttpServer())
        .post('/auth/register')
        .set('Authorization', 'Bearer firebase-token')
        .send({ country: 'TH' });

      expect(notifications.dispatch).not.toHaveBeenCalled();
    });

    it('POST /auth/log-in twice in the same UTC day > then both use one occurrence id so the ledger sends once', async () => {
      // The anti-spam guarantee. The app re-authenticates on every launch; this
      // is what stops that becoming one email per launch.
      authService.signInFirebase.mockResolvedValue({
        token: 'jwt',
        user: { _id: 'user-1', provider: 'google' },
        auth_flow: 'login',
      });

      await request(app.getHttpServer())
        .post('/auth/log-in')
        .set('Authorization', 'Bearer firebase-token')
        .send({ country: 'TH' });
      await request(app.getHttpServer())
        .post('/auth/log-in')
        .set('Authorization', 'Bearer firebase-token')
        .send({ country: 'TH' });

      const occurrenceIds = notifications.dispatch.mock.calls.map(
        (call: [{ occurrenceId: string }]) => call[0].occurrenceId,
      );
      expect(occurrenceIds).toEqual([
        'user-1:firebase:2026-07-25',
        'user-1:firebase:2026-07-25',
      ]);
    });

    it('POST /auth/log-in > given the mail transport throws > then the member is still signed in', async () => {
      // Blast radius: a mail outage must never cost anyone access to their money.
      authService.signInFirebase.mockResolvedValue({
        token: 'jwt',
        user: { _id: 'user-1', provider: 'google' },
        auth_flow: 'login',
      });
      notifications.dispatch.mockRejectedValue(new Error('mail exploded'));

      const res = await request(app.getHttpServer())
        .post('/auth/log-in')
        .set('Authorization', 'Bearer firebase-token')
        .send({ country: 'TH' });

      expect(res.status).toBe(201);
      expect(res.body.token).toBe('jwt');
    });

    it('POST /auth/line-login > given a returning LINE member > then dispatches with the line provider', async () => {
      authService.signInLine.mockResolvedValue({
        token: 'jwt',
        user: { _id: 'user-3' },
        auth_flow: 'login',
      });

      await request(app.getHttpServer())
        .post('/auth/line-login')
        .set('Authorization', 'Bearer line-token')
        .send({ id_line: 'L1', email: 'member@gogocash.co' });

      expect(notifications.dispatch).toHaveBeenCalledWith(
        expect.objectContaining({
          userId: 'user-3',
          event: 'security.new_sign_in',
          occurrenceId: 'user-3:line:2026-07-25',
        }),
      );
    });
  });
});
