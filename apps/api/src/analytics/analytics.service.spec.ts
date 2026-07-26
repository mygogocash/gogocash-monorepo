import { AnalyticsService } from './analytics.service';
import { AnalyticsContext } from './analytics-context';
import { PostHog } from 'posthog-node';

const mockCapture = jest.fn();
const mockShutdown = jest.fn();
const mockGa4Send = jest.fn();
const mockHasGrantedPurpose = jest.fn();

jest.mock('posthog-node', () => ({
  PostHog: jest.fn().mockImplementation(() => ({
    capture: mockCapture,
    shutdown: mockShutdown,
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
};

describe('AnalyticsService', () => {
  const ORIGINAL_ENV = process.env;
  const createService = () =>
    new AnalyticsService({
      hasGrantedPurpose: mockHasGrantedPurpose,
    } as never);

  beforeEach(() => {
    jest.clearAllMocks();
    process.env = { ...ORIGINAL_ENV };
    process.env.POSTHOG_KEY = 'test-key';
    delete process.env.POSTHOG_ENABLED;
    mockHasGrantedPurpose.mockResolvedValue(false);
    mockGa4Send.mockResolvedValue(undefined);
  });

  afterAll(() => {
    process.env = ORIGINAL_ENV;
  });

  describe('capture > given no POSTHOG_KEY', () => {
    it('then it no-ops without constructing a client', async () => {
      delete process.env.POSTHOG_KEY;
      const service = createService();

      await service.capture('some_event', baseContext);

      expect(PostHog).not.toHaveBeenCalled();
      expect(mockCapture).not.toHaveBeenCalled();
    });
  });

  describe('capture > auto-appended properties', () => {
    it('given RAILWAY_ENVIRONMENT_NAME > then env, locale and platform are appended', async () => {
      process.env.RAILWAY_ENVIRONMENT_NAME = 'production';
      const service = createService();

      await service.capture('some_event', baseContext, { foo: 'bar' });

      expect(mockCapture).toHaveBeenCalledWith({
        distinctId: 'user-1',
        event: 'some_event',
        properties: expect.objectContaining({
          foo: 'bar',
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

      await service.capture('some_event', baseContext);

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

      await service.capture('some_event', baseContext);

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

      await service.capture('some_event', baseContext, {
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

      await service.capture('some_event', { platform: 'api' });

      expect(mockCapture).not.toHaveBeenCalled();
    });
  });

  describe('capture > server-side marketing destinations', () => {
    const flushBackgroundSend = () =>
      new Promise<void>((resolve) => setImmediate(resolve));

    it('given no durable marketing grant > then GA4 receives nothing', async () => {
      const service = createService();

      await service.capture('withdraw_requested', {
        ...baseContext,
        consentId: 'install-denied',
      });
      await flushBackgroundSend();

      expect(mockHasGrantedPurpose).toHaveBeenCalledWith({
        consentId: 'install-denied',
        purposeCode: 'MARKETING_ANALYTICS',
        userId: 'user-1',
      });
      expect(mockGa4Send).not.toHaveBeenCalled();
    });

    it('given a durable marketing grant > then GA4 receives the routed event', async () => {
      mockHasGrantedPurpose.mockResolvedValue(true);
      const service = createService();

      await service.capture('withdraw_requested', {
        ...baseContext,
        consentId: 'install-granted',
      });
      await flushBackgroundSend();

      expect(mockGa4Send).toHaveBeenCalledWith(
        'user-1',
        'withdraw_requested',
        expect.objectContaining({ authenticated_user_id: 'user-1' }),
      );
    });

    it('given consent storage is unavailable > then delivery fails closed', async () => {
      mockHasGrantedPurpose.mockRejectedValue(new Error('mongo unavailable'));
      const service = createService();

      await service.capture('withdraw_requested', {
        ...baseContext,
        consentId: 'install-unknown',
      });
      await flushBackgroundSend();

      expect(mockGa4Send).not.toHaveBeenCalled();
    });
  });
});
