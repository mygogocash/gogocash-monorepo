import { LEGITIMATE_INTEREST_EVENTS } from '@gogocash/analytics-schema';
import { Logger } from '@nestjs/common';
import { AnalyticsService } from './analytics.service';
import { AnalyticsContext } from './analytics-context';
import { PostHog } from 'posthog-node';

const mockCapture = jest.fn();
const mockShutdown = jest.fn();
const mockOn = jest.fn();
const mockGa4Send = jest.fn();
const mockGa4Flush = jest.fn();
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
    flush: mockGa4Flush,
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
  const createService = (outbox?: { enqueueMoneyEvent: jest.Mock }) =>
    new AnalyticsService(
      { getGrantedPurposes: mockGetGrantedPurposes } as never,
      outbox as never,
    );

  const flushBackgroundSend = () =>
    new Promise<void>((resolve) => setImmediate(resolve));

  beforeEach(() => {
    jest.clearAllMocks();
    process.env = { ...ORIGINAL_ENV };
    process.env.POSTHOG_KEY = 'test-key';
    delete process.env.POSTHOG_ENABLED;
    delete process.env.SERVER_ANALYTICS_CONSENT_GATE;
    delete process.env.DEPLOY_ENV;
    delete process.env.DEPLOY_REVISION;
    mockGetGrantedPurposes.mockResolvedValue({
      ok: true,
      purposes: allPurposes(),
    });
    mockGa4Send.mockResolvedValue(undefined);
    mockGa4Flush.mockResolvedValue(undefined);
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
      delete process.env.RAILWAY_ENVIRONMENT_NAME;
      delete process.env.NODE_ENV;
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

    it('production > given shadow gate > then throws and cannot boot', () => {
      process.env.RAILWAY_ENVIRONMENT_NAME = 'production';
      process.env.SERVER_ANALYTICS_CONSENT_GATE = 'shadow';

      expect(() => createService()).toThrow(
        /SERVER_ANALYTICS_CONSENT_GATE.*enforce/,
      );
    });

    it('production > given missing gate > then throws and cannot boot', () => {
      process.env.RAILWAY_ENVIRONMENT_NAME = 'production';
      delete process.env.SERVER_ANALYTICS_CONSENT_GATE;

      expect(() => createService()).toThrow(
        /SERVER_ANALYTICS_CONSENT_GATE.*enforce/,
      );
    });

    it('production > given unknown gate > then throws and cannot boot', () => {
      process.env.RAILWAY_ENVIRONMENT_NAME = 'production';
      process.env.SERVER_ANALYTICS_CONSENT_GATE = 'maybe';

      expect(() => createService()).toThrow(
        /SERVER_ANALYTICS_CONSENT_GATE.*enforce/,
      );
    });

    it('production > given enforce > then boots with mode=enforce', () => {
      process.env.RAILWAY_ENVIRONMENT_NAME = 'production';
      process.env.SERVER_ANALYTICS_CONSENT_GATE = 'enforce';
      const log = jest.spyOn(Logger.prototype, 'log');

      createService();

      expect(log).toHaveBeenCalledWith(
        'PostHog analytics consent-gate mode=enforce',
      );
    });

    it('non-production > given shadow > then boots (soak allowed)', () => {
      process.env.RAILWAY_ENVIRONMENT_NAME = 'staging';
      process.env.SERVER_ANALYTICS_CONSENT_GATE = 'shadow';
      const log = jest.spyOn(Logger.prototype, 'log');

      createService();

      expect(log).toHaveBeenCalledWith(
        'PostHog analytics consent-gate mode=shadow',
      );
    });

    // P1 step 3: the production check reads common/platform-identity.ts.
    it('production via DEPLOY_ENV (no Railway name) > given shadow gate > then throws and cannot boot', () => {
      delete process.env.RAILWAY_ENVIRONMENT_NAME;
      process.env.NODE_ENV = 'test';
      process.env.DEPLOY_ENV = 'production';
      process.env.SERVER_ANALYTICS_CONSENT_GATE = 'shadow';

      expect(() => createService()).toThrow(
        /SERVER_ANALYTICS_CONSENT_GATE.*enforce/,
      );
    });

    it('non-production via DEPLOY_ENV with the image NODE_ENV=production > given shadow > then boots', () => {
      delete process.env.RAILWAY_ENVIRONMENT_NAME;
      process.env.NODE_ENV = 'production';
      process.env.DEPLOY_ENV = 'preview';
      process.env.SERVER_ANALYTICS_CONSENT_GATE = 'shadow';
      const log = jest.spyOn(Logger.prototype, 'log');

      createService();

      expect(log).toHaveBeenCalledWith(
        'PostHog analytics consent-gate mode=shadow',
      );
    });

    it('DEPLOY_ENV disagreeing with Railway > given shadow gate > then the strict production reading refuses to boot', () => {
      process.env.RAILWAY_ENVIRONMENT_NAME = 'staging';
      process.env.DEPLOY_ENV = 'preview';
      process.env.SERVER_ANALYTICS_CONSENT_GATE = 'shadow';

      expect(() => createService()).toThrow(
        /SERVER_ANALYTICS_CONSENT_GATE.*enforce/,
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
      process.env.SERVER_ANALYTICS_CONSENT_GATE = 'enforce';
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

  describe('capture > platform-neutral labels (DEPLOY_ENV, DEPLOY_REVISION)', () => {
    beforeEach(() => {
      delete process.env.RAILWAY_ENVIRONMENT_NAME;
      delete process.env.RAILWAY_GIT_COMMIT_SHA;
    });

    it('given only DEPLOY_ENV and DEPLOY_REVISION > then env, environment and release come from them', async () => {
      process.env.DEPLOY_ENV = 'preview';
      process.env.DEPLOY_REVISION = 'abc123';
      const service = createService();

      await service.capture('page_view', baseContext, {
        page_type: 'home',
        page_path: '/',
      });

      expect(mockCapture).toHaveBeenCalledWith(
        expect.objectContaining({
          properties: expect.objectContaining({
            env: 'preview',
            environment: 'preview',
            release: 'abc123',
          }),
        }),
      );
    });

    it('given DEPLOY_ENV and RAILWAY_ENVIRONMENT_NAME that differ > then env and release keep the Railway values', async () => {
      process.env.DEPLOY_ENV = 'preview';
      process.env.RAILWAY_ENVIRONMENT_NAME = 'staging';
      process.env.DEPLOY_REVISION = 'def456';
      process.env.RAILWAY_GIT_COMMIT_SHA = 'abc123';
      // A conflict reads as production for the consent gate, so the gate must
      // be stated (enforce), as it is for any production boot.
      process.env.SERVER_ANALYTICS_CONSENT_GATE = 'enforce';
      const service = createService();

      await service.capture('page_view', baseContext, {
        page_type: 'home',
        page_path: '/',
      });

      expect(mockCapture).toHaveBeenCalledWith(
        expect.objectContaining({
          properties: expect.objectContaining({
            env: 'staging',
            environment: 'staging',
            release: 'abc123',
          }),
        }),
      );
    });
  });

  describe('capture > PH-1.2 runtime payload safety (projectEventPayload)', () => {
    it('given environment/surface/release context > then they are appended alongside env', async () => {
      process.env.RAILWAY_ENVIRONMENT_NAME = 'staging';
      process.env.RAILWAY_GIT_COMMIT_SHA = 'abc123';
      const service = createService();

      await service.capture(
        'page_view',
        { ...baseContext, surface: 'withdraw' },
        { page_type: 'home', page_path: '/' },
      );

      expect(mockCapture).toHaveBeenCalledWith(
        expect.objectContaining({
          properties: expect.objectContaining({
            env: 'staging',
            environment: 'staging',
            surface: 'withdraw',
            release: 'abc123',
          }),
        }),
      );
    });

    it('given a lifecycle="planned" event > then capture throws instead of silently shipping an unreviewed event', async () => {
      const service = createService();

      await expect(
        service.capture('kyc_started', baseContext, { kyc_level: 'basic' }),
      ).rejects.toThrow(/lifecycle="planned"/);

      expect(mockCapture).not.toHaveBeenCalled();
    });

    it('given consent_id in the event properties > then it never reaches PostHog', async () => {
      const service = createService();

      await service.capture('consent_granted', baseContext, {
        purposes: ['product_analytics'],
        method: 'IN_APP_ONBOARDING',
        consent_id: 'install-abc',
        cross_border_ack: true,
      });

      expect(mockCapture).toHaveBeenCalled();
      const [call] = mockCapture.mock.calls;
      expect(call[0].properties).not.toHaveProperty('consent_id');
    });

    it('given an unknown key outside the event schema/allowlist > then it is stripped before capture', async () => {
      const service = createService();

      await service.capture('page_view', baseContext, {
        page_type: 'home',
        page_path: '/',
        unexpected_debug_field: 'should-not-ship',
      } as never);

      const [call] = mockCapture.mock.calls;
      expect(call[0].properties).not.toHaveProperty('unexpected_debug_field');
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
    /**
     * The gated event must never reach the SDK. Asserting `mockCapture` was not
     * called AT ALL would also forbid the #1465 suppression counter, which is
     * emitted precisely because something was dropped — so assert on the event
     * name instead. This is narrower in wording and identical in force: a
     * regression that sends the denied event still fails.
     */
    const expectEventNotCaptured = (event: string) => {
      const captured = mockCapture.mock.calls.map((call) => call[0]?.event);
      expect(captured).not.toContain(event);
    };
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

    /*
     * #1465 — the gate denies silently.
     *
     * In enforce mode a denied money-path event is dropped and the ONLY trace
     * is a log line. Nothing counts the denials, so a zero in
     * `conversion_recorded` is indistinguishable from "the product had no
     * conversions" — which is exactly how a total telemetry blackout reads as
     * a quiet week.
     *
     * The counter has to be exempt from the gate itself, or the emit that
     * reports a denial is denied and recurses.
     */
    it('enforce > given a denied money event > then counts the suppression', async () => {
      process.env.SERVER_ANALYTICS_CONSENT_GATE = 'enforce';
      mockGetGrantedPurposes.mockResolvedValue({
        ok: true,
        purposes: new Set(['essential']),
      });
      const service = createService();

      await service.capture('withdraw_requested', baseContext, withdrawProps);

      expect(mockCapture).toHaveBeenCalledWith(
        expect.objectContaining({
          event: 'analytics_consent_suppressed',
          properties: expect.objectContaining({
            suppressed_event: 'withdraw_requested',
            destination: 'PH',
            deny_reason: 'purpose_denied',
          }),
        }),
      );
    });

    it('enforce > given a denied event > then the counter carries no member identity', async () => {
      // The suppression signal must never become a second PII channel: it
      // reports THAT something was dropped, never whose.
      process.env.SERVER_ANALYTICS_CONSENT_GATE = 'enforce';
      mockGetGrantedPurposes.mockResolvedValue({
        ok: true,
        purposes: new Set(['essential']),
      });
      const service = createService();

      await service.capture('withdraw_requested', baseContext, withdrawProps);

      const suppression = mockCapture.mock.calls
        .map((call) => call[0])
        .find((payload) => payload?.event === 'analytics_consent_suppressed');
      expect(suppression).toBeDefined();
      expect(JSON.stringify(suppression)).not.toContain('user-1');
      expect(JSON.stringify(suppression)).not.toContain('install-1');
    });

    it('enforce > given the suppression counter itself > then it is never gated (no recursion)', async () => {
      // If the counter were gated it would be denied, emit another counter,
      // and recurse. It must sit in LEGITIMATE_INTEREST_EVENTS.
      expect(
        LEGITIMATE_INTEREST_EVENTS.has('analytics_consent_suppressed'),
      ).toBe(true);
    });

    it('enforce > given purpose denied > then drops PH capture', async () => {
      process.env.SERVER_ANALYTICS_CONSENT_GATE = 'enforce';
      mockGetGrantedPurposes.mockResolvedValue({
        ok: true,
        purposes: new Set(['essential']),
      });
      const service = createService();

      await service.capture('page_view', baseContext, pageProps);

      expectEventNotCaptured('page_view');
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

      expectEventNotCaptured('page_view');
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

      expectEventNotCaptured('page_view');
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

  describe('capture > PH-1.4 outbox routing for money-authoritative events', () => {
    const withdrawProps = {
      amount_band: '0-100',
      withdraw_method: 'bank_transfer',
    } as const;

    const buildOutbox = () => ({
      enqueueMoneyEvent: jest.fn().mockResolvedValue({ status: 'pending' }),
    });

    it('given outbox disabled (default) > then a money event still fires directly, never touching the outbox', async () => {
      const outbox = buildOutbox();
      const service = createService(outbox);

      await service.capture('withdraw_requested', baseContext, {
        ...withdrawProps,
        insertId: 'withdraw:1:requested',
      });

      expect(outbox.enqueueMoneyEvent).not.toHaveBeenCalled();
      expect(mockCapture).toHaveBeenCalledWith(
        expect.objectContaining({ event: 'withdraw_requested' }),
      );
    });

    it('given outbox enabled and a real insertId > then the money event is enqueued, not captured directly', async () => {
      process.env.ANALYTICS_OUTBOX_ENABLED = 'true';
      const outbox = buildOutbox();
      const service = createService(outbox);

      await service.capture('withdraw_requested', baseContext, {
        ...withdrawProps,
        insertId: 'withdraw:1:requested',
      });

      expect(outbox.enqueueMoneyEvent).toHaveBeenCalledWith(
        expect.objectContaining({
          insertId: 'withdraw:1:requested',
          eventName: 'withdraw_requested',
          distinctId: 'user-1',
        }),
      );
      expect(mockCapture).not.toHaveBeenCalled();
    });

    it('given outbox enabled but the payload has no insertId > then it falls back to direct capture instead of dropping the event', async () => {
      process.env.ANALYTICS_OUTBOX_ENABLED = 'true';
      const outbox = buildOutbox();
      const warn = jest.spyOn(Logger.prototype, 'warn');
      const service = createService(outbox);

      await service.capture('withdraw_requested', baseContext, withdrawProps);

      expect(outbox.enqueueMoneyEvent).not.toHaveBeenCalled();
      expect(mockCapture).toHaveBeenCalledWith(
        expect.objectContaining({ event: 'withdraw_requested' }),
      );
      expect(warn).toHaveBeenCalledWith(
        expect.stringContaining('no insertId was supplied'),
      );
    });

    it('given outbox enabled but the event is not money-authoritative > then it still captures directly, ignoring insertId', async () => {
      process.env.ANALYTICS_OUTBOX_ENABLED = 'true';
      const outbox = buildOutbox();
      const service = createService(outbox);

      await service.capture('page_view', baseContext, {
        page_type: 'home',
        page_path: '/',
        insertId: 'irrelevant',
      } as never);

      expect(outbox.enqueueMoneyEvent).not.toHaveBeenCalled();
      expect(mockCapture).toHaveBeenCalled();
    });

    it('given the outbox enqueue throws > then it falls back to direct capture rather than losing the event', async () => {
      process.env.ANALYTICS_OUTBOX_ENABLED = 'true';
      const outbox = {
        enqueueMoneyEvent: jest.fn().mockRejectedValue(new Error('Mongo down')),
      };
      const service = createService(outbox);

      await service.capture('withdraw_requested', baseContext, {
        ...withdrawProps,
        insertId: 'withdraw:1:requested',
      });

      expect(mockCapture).toHaveBeenCalledWith(
        expect.objectContaining({ event: 'withdraw_requested' }),
      );
    });

    it('given a money event routed through the outbox > then insertId never leaks into the enqueued payload', async () => {
      process.env.ANALYTICS_OUTBOX_ENABLED = 'true';
      const outbox = buildOutbox();
      const service = createService(outbox);

      await service.capture('withdraw_requested', baseContext, {
        ...withdrawProps,
        insertId: 'withdraw:1:requested',
      });

      const [call] = outbox.enqueueMoneyEvent.mock.calls;
      expect(call[0].payload).not.toHaveProperty('insertId');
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

    it('given GA4 events are still buffered > then the batch window is drained on shutdown', async () => {
      const service = createService();

      await service.onModuleDestroy();

      // Without this, a SIGTERM silently drops the whole open batch window.
      expect(mockGa4Flush).toHaveBeenCalledTimes(1);
    });

    it('given no PostHog client > then GA4 is still flushed before the early return', async () => {
      delete process.env.POSTHOG_KEY;
      const service = createService();

      await service.onModuleDestroy();

      expect(mockGa4Flush).toHaveBeenCalledTimes(1);
      expect(mockShutdown).not.toHaveBeenCalled();
    });
  });
  /**
   * `capture()` can reject on purpose (catalog drift must stay loud, and the
   * consent lookup is a database call). The safety property therefore lives at
   * the CALL SITES: none may use a bare `void`, because an unhandled rejection
   * terminates the Node process on Node 26 — verified empirically when a
   * rejecting fire-and-forget promise killed a jest worker outright.
   */
  describe('capture > rejection contract', () => {
    it('given the consent lookup rejects > then the rejection surfaces to the caller', async () => {
      process.env.SERVER_ANALYTICS_CONSENT_GATE = 'enforce';
      mockGetGrantedPurposes.mockRejectedValue(new Error('mongo down'));
      const service = createService();

      await expect(
        service.capture('withdraw_requested', baseContext, {
          withdraw_method: 'bank_transfer',
        } as never),
      ).rejects.toThrow('mongo down');
    });

    it('given the marketing destination rejects > then no unhandled rejection escapes', async () => {
      // sendMarketingEvent is dispatched without awaiting from INSIDE capture, so
      // no call site could ever catch it — it must be caught there.
      mockGa4Send.mockRejectedValue(new Error('ga4 unreachable'));
      jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
      const service = createService();
      const unhandled: unknown[] = [];
      const onUnhandled = (reason: unknown) => unhandled.push(reason);
      process.on('unhandledRejection', onUnhandled);

      try {
        await service.capture('withdraw_requested', baseContext, {
          withdraw_method: 'bank_transfer',
        } as never);
        await flushBackgroundSend();
        await flushBackgroundSend();
      } finally {
        process.off('unhandledRejection', onUnhandled);
      }

      expect(unhandled).toEqual([]);
    });
  });
});
