import {
  configureFxRatePersistence,
  getFxRatePersistence,
} from './fx-rate-persistence';
import { FxRateStoreService } from './fx-rate-store.service';

describe('FxRateStoreService', () => {
  afterEach(() => {
    configureFxRatePersistence(null);
  });

  it('registers Mongo load/save hooks on init and clears them on destroy', () => {
    const lean = jest.fn().mockReturnValue({
      exec: async () => ({
        rates: { USD: 0.03 },
        fetched_at: new Date(),
        source: 'exchangerate-api.com/v4/latest',
      }),
    });
    const snapshotModel = {
      findById: jest.fn().mockReturnValue({ lean }),
      findByIdAndUpdate: jest.fn().mockReturnValue({ exec: async () => ({}) }),
    };
    const opsAlerts = {
      dispatch: jest.fn().mockResolvedValue({ status: 'sent' }),
    };
    const store = new FxRateStoreService(
      snapshotModel as never,
      opsAlerts as never,
    );

    store.onModuleInit();
    expect(getFxRatePersistence()).not.toBeNull();

    store.onModuleDestroy();
    expect(getFxRatePersistence()).toBeNull();
  });

  it('loads a cleaned last-good snapshot and ignores non-positive rates', async () => {
    const lean = jest.fn().mockReturnValue({
      exec: async () => ({
        rates: { USD: 0.03, BAD: -1, ZERO: 0, NAN: 'x' },
      }),
    });
    const store = new FxRateStoreService(
      {
        findById: jest.fn().mockReturnValue({ lean }),
        findByIdAndUpdate: jest.fn(),
      } as never,
      { dispatch: jest.fn() } as never,
    );

    await expect(store.loadLastGood('eur')).resolves.toEqual({ USD: 0.03 });
  });

  it('persists provider source and BOT period, and unsets period for the free source', async () => {
    const exec = jest.fn().mockResolvedValue({});
    const findByIdAndUpdate = jest.fn().mockReturnValue({ exec });
    const store = new FxRateStoreService(
      { findById: jest.fn(), findByIdAndUpdate } as never,
      { dispatch: jest.fn() } as never,
    );

    await store.saveLastGood(
      'MYR',
      { USD: 0.2, THB: 7 },
      {
        source: 'bot.or.th/Stat-ExchangeRate/v2/DAILY_AVG_EXG_RATE',
        period: '2026-10-02',
      },
    );
    expect(findByIdAndUpdate).toHaveBeenCalledWith(
      'MYR',
      {
        $set: {
          rates: { USD: 0.2, THB: 7 },
          fetched_at: expect.any(Date),
          source: 'bot.or.th/Stat-ExchangeRate/v2/DAILY_AVG_EXG_RATE',
          period: '2026-10-02',
        },
      },
      { upsert: true },
    );

    await store.saveLastGood('MYR', { USD: 0.22 });
    expect(findByIdAndUpdate).toHaveBeenLastCalledWith(
      'MYR',
      {
        $set: {
          rates: { USD: 0.22 },
          fetched_at: expect.any(Date),
          source: 'exchangerate-api.com/v4/latest',
        },
        $unset: { period: 1 },
      },
      { upsert: true },
    );
  });

  it('dispatches a deduped ops alert for a cold fetch failure', async () => {
    const dispatch = jest.fn().mockResolvedValue({ status: 'sent' });
    const store = new FxRateStoreService(
      {
        findById: jest.fn().mockReturnValue({
          lean: () => ({ exec: async () => null }),
        }),
        findByIdAndUpdate: jest.fn(),
      } as never,
      { dispatch } as never,
    );
    store.onModuleInit();
    getFxRatePersistence()?.onColdFetchFailure?.('MYR');

    // Let the void promise settle.
    await Promise.resolve();
    await Promise.resolve();

    expect(dispatch).toHaveBeenCalledWith(
      expect.objectContaining({
        event: 'ops.fx.rate_fetch_failed',
        vars: expect.objectContaining({
          currency: 'MYR',
          reason: 'upstream_unreachable_cold_cache',
        }),
      }),
    );
    expect(dispatch.mock.calls[0][0].occurrenceId).toMatch(
      /^fx-rate-fetch-failed:\d{4}-\d{2}-\d{2}:MYR$/,
    );
  });
});
