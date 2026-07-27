import { Logger } from '@nestjs/common';
import { AnalyticsService } from './analytics.service';
import { AnalyticsContext } from './analytics-context';
import { PostHog } from 'posthog-node';

const mockCapture = jest.fn();
const mockShutdown = jest.fn();
const mockOn = jest.fn();
const mockGa4Send = jest.fn();
const mockGetGrantedPurposes = jest.fn();

jest.mock('posthog-node', () => ({
  PostHog: jest.fn().mockImplementation(() => ({
    capture: mockCapture,
    shutdown: mockShutdown,
    on: mockOn,
  })),
}));

jest.mock('./destinations/ga4-measurement-protocol', () => ({
  GA4MeasurementProtocolDestination: jest.fn().mockImplementation(() => ({
    configured: true,
    sendEvent: mockGa4Send,
  })),
}));

const baseContext: AnalyticsContext = {
  userId: 'user-1',
  locale: 'th',
  platform: 'api',
  consentId: 'install-1',
};

const allPurposes = () =>
  new Set([
    'essential',
    'product_analytics',
    'session_replay',
    'marketing_analytics',
  ]);

describe('AnalyticsService', () => {
  const ORIGINAL_ENV = process.env;
  const createService = () =>
    new AnalyticsService({
      getGrantedPurposes: mockGetGrantedPurposes,
    } as never);

  const flushBackgroundSend = () =>
    new Promise<void>((resolve) => setImmediate(resolve));

  beforeEach(() => {
    jest.clearAllMocks();
    process.env = { ...ORIGINAL_ENV };
    process.env.POSTHOG_KEY = 'test-key';
    delete process.env.POSTHOG_ENABLED;
    delete process.env.SERVER_ANALYTICS_CONSENT_GATE;
    mockGetGrantedPurposes.mockResolvedValue({
      ok: true,
      purposes: allPurposes(),
    });
    mockGa4Send.mockResolvedValue(undefined);
    mockShutdown.mockResolvedValue(undefined);
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'debug').mockImplementation(() => undefined);
  });

  afterAll(() => {
    process.env = ORIGINAL_ENV;
  });

  describe('boot > transport hygiene', () => {
    it('given no POSTHOG_KEY > then warns and logs consent-gate mode=shadow by default', () => {
      delete process.env.POSTHOG_KEY;
      const warn = jest.spyOn(Logger.prototype, 'warn');
      const log = jest.spyOn(Logger.prototype, 'log');

      createService();

      expect(warn).toHaveBeenCalledWith(
        expect.stringContaining('POSTHOG_KEY is missing'),
      );
      expect(log).toHaveBeenCalledWith(
        'PostHog analytics consent-gate mode=shadow',
      );
      expect(PostHog).not.toHaveBeenCalled();
    });

    it('given SERVER_ANALYTICS_CONSENT_GATE > then boot log reflects the env value', () => {
      process.env.SERVER_ANALYTICS_CONSENT_GATE = 'enforce';
      const log = jest.spyOn(Logger.prototype, 'log');

      createService();

      expect(log).toHaveBeenCalledWith(
        'PostHog analytics consent-gate mode=enforce',
      );
    });

    it('given a configured key > then wires the SDK error handler', () => {
      createService();

      expect(mockOn).toHaveBeenCalledWith('error', expect.any(Function));
    });
  });

  describe('capture > given no POSTHOG_KEY', () => {
    it('then it no-ops without constructing a client', async () => {
      delete process.env.POSTHOG_KEY;
      const service = createService();

      await service.capture('page_view', baseContext, {
        page_type: 'home',
        page_path: '/',
      });

      expect(PostHog).not.toHaveBeenCalled();
      expect(mockCapture).not.toHaveBeenCalled();
    });
  });

  describe('capture > auto-appended properties', () => {
    it('given RAILWAY_ENVIRONMENT_NAME > then env, locale and platform are appended', async () => {
      process.env.RAILWAY_ENVIRONMENT_NAME = 'production';
      const service = createService();

      await service.capture('page_view', baseContext, {
        page_type: 'home',
        page_path: '/',
      });

      expect(mockCapture).toHaveBeenCalledWith({
        distinctId: 'user-1',
        event: 'page_view',
        properties: expect.objectContaining({
          page_type: 'home',
          page_path: '/',
          env: 'production',
          locale: 'th',
          platform: 'api',
          authenticated_user_id: 'user-1',
        }),
      });
    });

    it('given no RAILWAY_ENVIRONMENT_NAME > then env falls back to NODE_ENV', async () => {
      delete process.env.RAILWAY_ENVIRONMENT_NAME;
      process.env.NODE_ENV = 'test';
      const service = createService();

      await service.capture('page_view', baseContext, {
        page_type: 'home',
        page_path: '/',
      });

      expect(mockCapture).toHaveBeenCalledWith(
        expect.objectContaining({
          properties: expect.objectContaining({ env: 'test' }),
        }),
      );
    });

    it('given neither RAILWAY_ENVIRONMENT_NAME nor NODE_ENV > then env is "unknown"', async () => {
      delete process.env.RAILWAY_ENVIRONMENT_NAME;
      delete process.env.NODE_ENV;
      const service = createService();

      await service.capture('page_view', baseContext, {
        page_type: 'home',
        page_path: '/',
      });

      expect(mockCapture).toHaveBeenCalledWith(
        expect.objectContaining({
          properties: expect.objectContaining({ env: 'unknown' }),
        }),
      );
    });
  });

  describe('capture > $set passthrough', () => {
    it('given $set person properties > then they reach the client unchanged', async () => {
      const service = createService();

      await service.capture('user_login', baseContext, {
        auth_provider: 'google',
        $set: { locale: 'th', provider: 'google', platform: 'api' },
      });

      expect(mockCapture).toHaveBeenCalledWith(
        expect.objectContaining({
          properties: expect.objectContaining({
            $set: { locale: 'th', provider: 'google', platform: 'api' },
          }),
        }),
      );
    });
  });

  describe('capture > given no resolvable distinct id', () => {
    it('then it does not send the event', async () => {
      const service = createService();

      await service.capture(
        'page_view',
        { platform: 'api' },
        { page_type: 'home', page_path: '/' },
      );

      expect(mockCapture).not.toHaveBeenCalled();
    });
  });

  describe('capture > consent gate (C1/C3/C4)', () => {
    const pageProps = { page_type: 'home', page_path: '/' } as const;
    const withdrawProps = {
      amount_band: '0-100',
      withdraw_method: 'bank_transfer',
    } as const;

    it('shadow > given purpose denied > then logs would_deny and still captures PH', async () => {
      process.env.SERVER_ANALYTICS_CONSENT_GATE = 'shadow';
      mockGetGrantedPurposes.mockResolvedValue({
        ok: true,
        purposes: new Set(['essential']),
      });
      const log = jest.spyOn(Logger.prototype, 'log');
      const service = createService();

      await service.capture('page_view', baseContext, pageProps);

      expect(mockCapture).toHaveBeenCalledWith(
        expect.objectContaining({ event: 'page_view' }),
      );
      expect(log).toHaveBeenCalledWith(
        expect.stringMatching(
          /would_deny.*event=page_view.*destination=PH.*deny_reason=purpose_denied/,
        ),
      );
      expect(mockGetGrantedPurposes).toHaveBeenCalledWith({
        consentId: 'install-1',
        userId: 'user-1',
      });
    });

    it('enforce > given purpose denied > then drops PH capture', async () => {
      process.env.SERVER_ANALYTICS_CONSENT_GATE = 'enforce';
      mockGetGrantedPurposes.mockResolvedValue({
        ok: true,
        purposes: new Set(['essential']),
      });
      const service = createService();

      await service.capture('page_view', baseContext, pageProps);

      expect(mockCapture).not.toHaveBeenCalled();
    });

    it('enforce > given legitimate-interest event > then captures without product_analytics', async () => {
      process.env.SERVER_ANALYTICS_CONSENT_GATE = 'enforce';
      mockGetGrantedPurposes.mockResolvedValue({
        ok: true,
        purposes: new Set(['essential']),
      });
      const service = createService();

      await service.capture('login_failed', baseContext, {
        auth_provider: 'phone',
        failure_reason: 'invalid_otp',
      });

      expect(mockCapture).toHaveBeenCalledWith(
        expect.objectContaining({ event: 'login_failed' }),
      );
      expect(mockGetGrantedPurposes).not.toHaveBeenCalled();
    });

    it('enforce > given missing consent id > then fails closed for PH', async () => {
      process.env.SERVER_ANALYTICS_CONSENT_GATE = 'enforce';
      mockGetGrantedPurposes.mockResolvedValue({
        ok: false,
        deny_reason: 'missing_consent_id',
      });
      const log = jest.spyOn(Logger.prototype, 'log');
      const service = createService();

      await service.capture(
        'page_view',
        { userId: 'user-1', platform: 'api' },
        pageProps,
      );

      expect(mockCapture).not.toHaveBeenCalled();
      expect(log).toHaveBeenCalledWith(
        expect.stringMatching(
          /deny.*event=page_view.*destination=PH.*deny_reason=missing_consent_id/,
        ),
      );
    });

    it('shadow > given lookup error > then logs would_deny and still captures', async () => {
      process.env.SERVER_ANALYTICS_CONSENT_GATE = 'shadow';
      mockGetGrantedPurposes.mockResolvedValue({
        ok: false,
        deny_reason: 'lookup_error',
      });
      const log = jest.spyOn(Logger.prototype, 'log');
      const service = createService();

      await service.capture('page_view', baseContext, pageProps);

      expect(mockCapture).toHaveBeenCalled();
      expect(log).toHaveBeenCalledWith(
        expect.stringMatching(/would_deny.*deny_reason=lookup_error/),
      );
    });

    it('enforce > given lookup error > then fails closed', async () => {
      process.env.SERVER_ANALYTICS_CONSENT_GATE = 'enforce';
      mockGetGrantedPurposes.mockResolvedValue({
        ok: false,
        deny_reason: 'lookup_error',
      });
      const service = createService();

      await service.capture('page_view', baseContext, pageProps);

      expect(mockCapture).not.toHaveBeenCalled();
    });

    it('off > given no product_analytics grant > then still captures PH ungated', async () => {
      process.env.SERVER_ANALYTICS_CONSENT_GATE = 'off';
      mockGetGrantedPurposes.mockResolvedValue({
        ok: true,
        purposes: new Set(['essential']),
      });
      const service = createService();

      await service.capture('page_view', baseContext, pageProps);

      expect(mockCapture).toHaveBeenCalled();
      expect(mockGetGrantedPurposes).not.toHaveBeenCalled();
    });

    it('GA branch > uses the same purpose resolution as PH', async () => {
      process.env.SERVER_ANALYTICS_CONSENT_GATE = 'enforce';
      mockGetGrantedPurposes.mockResolvedValue({
        ok: true,
        purposes: new Set(['product_analytics']),
      });
      const service = createService();

      await service.capture('withdraw_requested', baseContext, withdrawProps);
      await flushBackgroundSend();

      expect(mockGetGrantedPurposes).toHaveBeenCalledTimes(1);
      expect(mockCapture).toHaveBeenCalledWith(
        expect.objectContaining({ event: 'withdraw_requested' }),
      );
      expect(mockGa4Send).not.toHaveBeenCalled();
    });

    it('enforce > given marketing grant > then GA receives the routed event', async () => {
      process.env.SERVER_ANALYTICS_CONSENT_GATE = 'enforce';
      mockGetGrantedPurposes.mockResolvedValue({
        ok: true,
        purposes: allPurposes(),
      });
      const service = createService();

      await service.capture('withdraw_requested', baseContext, withdrawProps);
      await flushBackgroundSend();

      expect(mockGa4Send).toHaveBeenCalledWith(
        'user-1',
        'withdraw_requested',
        expect.objectContaining({ authenticated_user_id: 'user-1' }),
      );
    });

    it('shadow > given no marketing grant > then logs would_deny for GA and still sends', async () => {
      process.env.SERVER_ANALYTICS_CONSENT_GATE = 'shadow';
      mockGetGrantedPurposes.mockResolvedValue({
        ok: true,
        purposes: new Set(['product_analytics']),
      });
      const log = jest.spyOn(Logger.prototype, 'log');
      const service = createService();

      await service.capture('withdraw_requested', baseContext, withdrawProps);
      await flushBackgroundSend();

      expect(mockGa4Send).toHaveBeenCalled();
      expect(log).toHaveBeenCalledWith(
        expect.stringMatching(
          /would_deny.*destination=GA.*deny_reason=purpose_denied/,
        ),
      );
    });
  });

  describe('onModuleDestroy > shutdown hygiene', () => {
    it('given a live client > then shuts down with a 3s timeout', async () => {
      const service = createService();

      await service.onModuleDestroy();

      expect(mockShutdown).toHaveBeenCalledWith(3_000);
    });

    it('given shutdown rejects > then logs a warning and does not throw', async () => {
      mockShutdown.mockRejectedValue(new Error('flush timed out'));
      const warn = jest.spyOn(Logger.prototype, 'warn');
      const service = createService();

      await expect(service.onModuleDestroy()).resolves.toBeUndefined();
      expect(warn).toHaveBeenCalledWith(
        expect.stringContaining('PostHog shutdown failed'),
      );
    });
  });
});
