import { Logger } from '@nestjs/common';

import { AnalyticsService } from './analytics.service';
import type { AnalyticsContext } from './analytics-context';

const mockCapture = jest.fn();
const mockIdentify = jest.fn();
const mockShutdown = jest.fn();
const mockGa4Send = jest.fn();
const mockGetGrantedPurposes = jest.fn();

jest.mock('posthog-node', () => ({
  PostHog: jest.fn().mockImplementation(() => ({
    capture: mockCapture,
    identify: mockIdentify,
    shutdown: mockShutdown,
    on: jest.fn(),
  })),
}));

jest.mock('./destinations/ga4-measurement-protocol', () => ({
  GA4MeasurementProtocolDestination: jest.fn().mockImplementation(() => ({
    configured: true,
    sendEvent: mockGa4Send,
    flush: jest.fn().mockResolvedValue(undefined),
  })),
}));

const PAGE = { page_type: 'home', page_path: '/' } as const;

const WITHDRAW = {
  amount_band: '0-100',
  withdraw_method: 'bank_transfer',
} as const;

const context = (userId: string): AnalyticsContext => ({
  userId,
  locale: 'th',
  platform: 'api',
  consentId: 'install-1',
});

/**
 * #6645 step 5: the direct `capture` and `identify` read only the registry's
 * in-memory set, and an erased id is dropped.
 */
describe('AnalyticsService and an erased member', () => {
  const ORIGINAL_ENV = process.env;
  let registry: { holds: jest.Mock; has: jest.Mock };
  let outbox: { enqueueMoneyEvent: jest.Mock };

  const build = () =>
    new AnalyticsService(
      { getGrantedPurposes: mockGetGrantedPurposes } as never,
      outbox as never,
      registry as never,
    );

  beforeEach(() => {
    jest.clearAllMocks();
    mockGa4Send.mockResolvedValue(undefined);
    process.env = { ...ORIGINAL_ENV, POSTHOG_KEY: 'test-key' };
    delete process.env.SERVER_ANALYTICS_CONSENT_GATE;
    delete process.env.RAILWAY_ENVIRONMENT_NAME;
    delete process.env.NODE_ENV;
    mockGetGrantedPurposes.mockResolvedValue({
      ok: true,
      purposes: new Set([
        'essential',
        'product_analytics',
        'session_replay',
        'marketing_analytics',
      ]),
    });
    registry = {
      holds: jest.fn((id: string) => id === 'erased-user'),
      has: jest.fn(),
    };
    outbox = { enqueueMoneyEvent: jest.fn().mockResolvedValue({}) };
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'debug').mockImplementation(() => undefined);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  afterAll(() => {
    process.env = ORIGINAL_ENV;
  });

  it('capture drops an event for an erased id', async () => {
    await build().capture('page_view', context('erased-user'), PAGE);
    expect(mockCapture).not.toHaveBeenCalled();
    expect(mockGetGrantedPurposes).not.toHaveBeenCalled();
  });

  it('capture still sends for an id the registry does not hold', async () => {
    await build().capture('page_view', context('member-1'), PAGE);
    expect(mockCapture).toHaveBeenCalledTimes(1);
  });

  it('capture sends as today when the registry holds nothing yet (not loaded)', async () => {
    registry.holds.mockReturnValue(false);
    await build().capture('page_view', context('erased-user'), PAGE);
    expect(mockCapture).toHaveBeenCalledTimes(1);
  });

  it('capture never awaits a database read: it uses holds, not has', async () => {
    await build().capture('page_view', context('member-1'), PAGE);
    expect(registry.holds).toHaveBeenCalledWith('member-1');
    expect(registry.has).not.toHaveBeenCalled();
  });

  it('does not enqueue a money event to the outbox for an erased id, and sends nothing directly', async () => {
    process.env.ANALYTICS_OUTBOX_ENABLED = 'true';
    await build().capture('withdraw_requested', context('erased-user'), {
      ...WITHDRAW,
      insertId: 'withdraw:1:requested',
    });
    expect(outbox.enqueueMoneyEvent).not.toHaveBeenCalled();
    expect(mockCapture).not.toHaveBeenCalled();
  });

  it('still enqueues a money event for a member who is not erased', async () => {
    process.env.ANALYTICS_OUTBOX_ENABLED = 'true';
    await build().capture('withdraw_requested', context('member-1'), {
      ...WITHDRAW,
      insertId: 'withdraw:1:requested',
    });
    expect(outbox.enqueueMoneyEvent).toHaveBeenCalledTimes(1);
  });

  it('identify drops an erased id and never reads the database', async () => {
    await build().identify(context('erased-user'), { plan: 'x' });
    expect(mockIdentify).not.toHaveBeenCalled();
    expect(registry.has).not.toHaveBeenCalled();
  });

  it('identify still sends for another id, and when the registry holds nothing yet', async () => {
    await build().identify(context('member-1'), { plan: 'x' });
    expect(mockIdentify).toHaveBeenCalledTimes(1);
    registry.holds.mockReturnValue(false);
    await build().identify(context('erased-user'), { plan: 'x' });
    expect(mockIdentify).toHaveBeenCalledTimes(2);
  });

  it('works with no registry wired: a service built the old way sends', async () => {
    const plain = new AnalyticsService(
      { getGrantedPurposes: mockGetGrantedPurposes } as never,
      outbox as never,
    );
    await plain.capture('page_view', context('erased-user'), PAGE);
    expect(mockCapture).toHaveBeenCalledTimes(1);
  });

  // #6645 review L1: the check before the awaited steps is not enough, an
  // erasure can land while they run. It is repeated, in memory, right before
  // each real send.
  describe('an erasure that lands while the awaited steps run', () => {
    const erasedLater = () => {
      const state = { erased: false };
      registry.holds.mockImplementation(
        (id: string) => state.erased && id === 'late-user',
      );
      return state;
    };
    const pendingConsent = () => {
      let release!: () => void;
      mockGetGrantedPurposes.mockImplementation(
        () =>
          new Promise((resolve) => {
            release = () =>
              resolve({
                ok: true,
                purposes: new Set([
                  'essential',
                  'product_analytics',
                  'session_replay',
                  'marketing_analytics',
                ]),
              });
          }),
      );
      return () => release();
    };

    it('sends nothing to PostHog when the id is added during the consent lookup', async () => {
      const state = erasedLater();
      const release = pendingConsent();
      const sent = build().capture('page_view', context('late-user'), PAGE);

      state.erased = true;
      release();
      await sent;

      expect(mockCapture).not.toHaveBeenCalled();
    });

    it('enqueues nothing to the outbox and sends nothing to GA when the id is added during the consent lookup', async () => {
      process.env.ANALYTICS_OUTBOX_ENABLED = 'true';
      const state = erasedLater();
      const release = pendingConsent();
      const sent = build().capture('withdraw_requested', context('late-user'), {
        ...WITHDRAW,
        insertId: 'withdraw:2:requested',
      });

      state.erased = true;
      release();
      await sent;
      await new Promise<void>((resolve) => setImmediate(resolve));

      expect(outbox.enqueueMoneyEvent).not.toHaveBeenCalled();
      expect(mockCapture).not.toHaveBeenCalled();
      expect(mockGa4Send).not.toHaveBeenCalled();
    });

    it('sends nothing to GA when the id is added while the outbox enqueue is pending', async () => {
      process.env.ANALYTICS_OUTBOX_ENABLED = 'true';
      const state = erasedLater();
      let finish!: () => void;
      outbox.enqueueMoneyEvent.mockImplementation(
        () => new Promise((resolve) => (finish = () => resolve({}))),
      );
      const sent = build().capture('withdraw_requested', context('late-user'), {
        ...WITHDRAW,
        insertId: 'withdraw:3:requested',
      });
      await new Promise<void>((resolve) => setImmediate(resolve));
      expect(outbox.enqueueMoneyEvent).toHaveBeenCalledTimes(1);

      state.erased = true;
      finish();
      await sent;
      await new Promise<void>((resolve) => setImmediate(resolve));

      expect(mockGa4Send).not.toHaveBeenCalled();
    });

    it('sends nothing to PostHog when the outbox enqueue fails and the id was added while it was pending', async () => {
      // The fall-through: a money event whose enqueue fails is sent directly
      // instead. An erasure that landed during the enqueue must stop that send.
      process.env.ANALYTICS_OUTBOX_ENABLED = 'true';
      const state = erasedLater();
      let fail!: () => void;
      outbox.enqueueMoneyEvent.mockImplementation(
        () =>
          new Promise((_resolve, reject) => {
            fail = () => reject(new Error('store down'));
          }),
      );
      const sent = build().capture('withdraw_requested', context('late-user'), {
        ...WITHDRAW,
        insertId: 'withdraw:4:requested',
      });
      await new Promise<void>((resolve) => setImmediate(resolve));
      expect(outbox.enqueueMoneyEvent).toHaveBeenCalledTimes(1);

      state.erased = true;
      fail();
      await sent;
      await new Promise<void>((resolve) => setImmediate(resolve));

      expect(mockCapture).not.toHaveBeenCalled();
      expect(mockGa4Send).not.toHaveBeenCalled();
    });

    it('sends directly, as before, when the outbox enqueue fails for a member who is not erased', async () => {
      process.env.ANALYTICS_OUTBOX_ENABLED = 'true';
      erasedLater();
      outbox.enqueueMoneyEvent.mockRejectedValue(new Error('store down'));
      await build().capture('withdraw_requested', context('other-user'), {
        ...WITHDRAW,
        insertId: 'withdraw:5:requested',
      });
      await new Promise<void>((resolve) => setImmediate(resolve));
      expect(mockCapture).toHaveBeenCalledTimes(1);
    });

    it('still sends for a member who is not erased (the repeated check is not a block)', async () => {
      erasedLater();
      await build().capture('page_view', context('other-user'), PAGE);
      expect(mockCapture).toHaveBeenCalledTimes(1);
    });

    it('never reads the database in any of these checks', async () => {
      const state = erasedLater();
      const release = pendingConsent();
      const sent = build().capture('page_view', context('late-user'), PAGE);
      state.erased = true;
      release();
      await sent;
      expect(registry.has).not.toHaveBeenCalled();
    });
  });
});
