import {
  configureFxRatePersistence,
  getFxRatePersistence,
} from './fx-rate-persistence';
import { MongoFxAdapter } from './fx.mongo.adapter';
import { FxRateStoreService } from './fx-rate-store.service';
import { BOT_FX_SOURCE } from './bot-fx-rates';

function openStore(model: unknown, alerts: unknown = {}) {
  return new FxRateStoreService(
    new MongoFxAdapter(model as never, {} as never),
    alerts as never,
  );
}

function snapshotModelReturning(doc: unknown) {
  return {
    findById: jest.fn().mockReturnValue({
      lean: () => ({ exec: async () => doc }),
    }),
    updateOne: jest.fn().mockReturnValue({ exec: async () => ({}) }),
  };
}

describe('FxRateStoreService (#3097)', () => {
  afterEach(() => {
    configureFxRatePersistence(null);
  });

  it('registers the Mongo hooks on init and clears them on destroy', () => {
    const store = openStore(
      snapshotModelReturning(null) as never,
      { dispatch: jest.fn() } as never,
    );

    store.onModuleInit();
    expect(getFxRatePersistence()).not.toBeNull();

    store.onModuleDestroy();
    expect(getFxRatePersistence()).toBeNull();
  });

  it('loads a cleaned table with its fetch time, dropping non-codes and non-positive rates', async () => {
    const fetchedAt = new Date('2026-10-20T01:00:00.000Z');
    const model = snapshotModelReturning({
      rates: { USD: 0.03, BAD: -1, ZER: 0, NAN: 'x', $gt: 1 },
      fetched_at: fetchedAt,
    });
    const store = openStore(model as never, {} as never);

    await expect(store.loadLastGood('eur')).resolves.toEqual({
      rates: { USD: 0.03 },
      fetchedAt,
    });
    expect(model.findById).toHaveBeenCalledWith('EUR');
  });

  it('treats a stored row without a fetch time as missing', async () => {
    const store = openStore(
      snapshotModelReturning({ rates: { USD: 0.03 } }) as never,
      {} as never,
    );

    await expect(store.loadLastGood('EUR')).resolves.toBeNull();
  });

  it('never overwrites a newer stored table', async () => {
    const model = snapshotModelReturning(null);
    const store = openStore(model as never, {} as never);
    const fetchedAt = new Date('2026-10-20T01:00:00.000Z');

    await store.saveLastGood('myr', { USD: 0.22 }, fetchedAt);

    expect(model.updateOne).toHaveBeenCalledWith(
      { _id: 'MYR', fetched_at: { $lt: fetchedAt } },
      {
        $set: {
          rates: { USD: 0.22 },
          fetched_at: fetchedAt,
          source: 'exchangerate-api.com/v4/latest',
          bot_day: null,
        },
      },
      { upsert: true },
    );
  });

  it('swallows the duplicate-key answer that means a newer table is already stored', async () => {
    const model = snapshotModelReturning(null);
    model.updateOne.mockReturnValue({
      exec: async () => {
        throw Object.assign(new Error('E11000'), { code: 11000 });
      },
    });
    const store = openStore(model as never, {} as never);

    await expect(
      store.saveLastGood('MYR', { USD: 0.22 }, new Date()),
    ).resolves.toBeUndefined();
  });

  it('stores the source that priced the table (#3097 D7)', async () => {
    const model = snapshotModelReturning(null);
    const store = openStore(model as never, {} as never);
    const fetchedAt = new Date('2026-10-20T01:00:00.000Z');

    await store.saveLastGood(
      'MYR',
      { USD: 0.2, THB: 7 },
      fetchedAt,
      BOT_FX_SOURCE,
    );

    expect(model.updateOne).toHaveBeenCalledWith(
      { _id: 'MYR', fetched_at: { $lt: fetchedAt } },
      {
        $set: {
          rates: { USD: 0.2, THB: 7 },
          fetched_at: fetchedAt,
          source: 'bot.or.th/Stat-ExchangeRate/v2/DAILY_AVG_EXG_RATE',
          bot_day: null,
        },
      },
      { upsert: true },
    );
  });

  it('passes the source through the hooks it registers (#3097 D7)', async () => {
    const model = snapshotModelReturning(null);
    const store = openStore(model as never, { dispatch: jest.fn() } as never);
    store.onModuleInit();

    await getFxRatePersistence()?.saveLastGood(
      'PHP',
      { USD: 0.017 },
      new Date('2026-10-20T01:00:00.000Z'),
      BOT_FX_SOURCE,
      null,
    );

    expect(model.updateOne.mock.calls[0][1].$set.source).toBe(BOT_FX_SOURCE);
  });

  it('stores the BOT day beside a table BOT priced (#3097)', async () => {
    const model = snapshotModelReturning(null);
    const store = openStore(model as never, {} as never);
    const fetchedAt = new Date('2026-10-20T01:00:00.000Z');

    await store.saveLastGood(
      'MYR',
      { USD: 0.2, THB: 7 },
      fetchedAt,
      BOT_FX_SOURCE,
      '2026-10-02',
    );

    expect(model.updateOne).toHaveBeenCalledWith(
      { _id: 'MYR', fetched_at: { $lt: fetchedAt } },
      {
        $set: {
          rates: { USD: 0.2, THB: 7 },
          fetched_at: fetchedAt,
          source: BOT_FX_SOURCE,
          bot_day: '2026-10-02',
        },
      },
      { upsert: true },
    );
  });

  it('never stores a BOT day that is not a calendar day (#3097)', async () => {
    const model = snapshotModelReturning(null);
    const store = openStore(model as never, {} as never);
    const fetchedAt = new Date('2026-10-20T01:00:00.000Z');

    await store.saveLastGood(
      'MYR',
      { USD: 0.2 },
      fetchedAt,
      BOT_FX_SOURCE,
      '2026-10-02T00:00:00Z',
    );
    await store.saveLastGood(
      'MYR',
      { USD: 0.2 },
      fetchedAt,
      BOT_FX_SOURCE,
      'x2026-10-02',
    );

    expect(model.updateOne.mock.calls[0][1].$set).toHaveProperty(
      'bot_day',
      null,
    );
    expect(model.updateOne.mock.calls[1][1].$set).toHaveProperty(
      'bot_day',
      null,
    );
  });

  it('loads the source and BOT day stored with the table (#3097)', async () => {
    const fetchedAt = new Date('2026-10-20T01:00:00.000Z');
    const store = openStore(
      snapshotModelReturning({
        rates: { USD: 0.2 },
        fetched_at: fetchedAt,
        source: BOT_FX_SOURCE,
        bot_day: '2026-10-02',
      }) as never,
      {} as never,
    );

    await expect(store.loadLastGood('MYR')).resolves.toEqual({
      rates: { USD: 0.2 },
      fetchedAt,
      source: BOT_FX_SOURCE,
      botDay: '2026-10-02',
    });
  });

  it('reads a malformed stored BOT day as no day (#3097)', async () => {
    const fetchedAt = new Date('2026-10-20T01:00:00.000Z');
    const store = openStore(
      snapshotModelReturning({
        rates: { USD: 0.2 },
        fetched_at: fetchedAt,
        source: BOT_FX_SOURCE,
        bot_day: '2026/10/02',
      }) as never,
      {} as never,
    );

    const loaded = await store.loadLastGood('MYR');

    expect({ source: loaded?.source, botDay: loaded?.botDay }).toEqual({
      source: BOT_FX_SOURCE,
      botDay: undefined,
    });
  });

  it('reads a blank stored source as no source (#3097)', async () => {
    const fetchedAt = new Date('2026-10-20T01:00:00.000Z');
    const store = openStore(
      snapshotModelReturning({
        rates: { USD: 0.2 },
        fetched_at: fetchedAt,
        source: '  ',
        bot_day: '2026-10-02',
      }) as never,
      {} as never,
    );

    await expect(store.loadLastGood('MYR')).resolves.toEqual({
      rates: { USD: 0.2 },
      fetchedAt,
      botDay: '2026-10-02',
    });
  });

  it('passes the BOT day through the hooks it registers (#3097)', async () => {
    const model = snapshotModelReturning(null);
    const store = openStore(model as never, { dispatch: jest.fn() } as never);
    store.onModuleInit();

    await getFxRatePersistence()?.saveLastGood(
      'PHP',
      { USD: 0.017 },
      new Date('2026-10-20T01:00:00.000Z'),
      BOT_FX_SOURCE,
      '2026-10-02',
    );

    expect(model.updateOne.mock.calls[0][1].$set.bot_day).toBe('2026-10-02');
  });

  it('alerts once per currency per Bangkok day, however many orders hit the outage', async () => {
    const dispatch = jest.fn().mockResolvedValue({ status: 'sent' });
    const store = openStore(
      snapshotModelReturning(null) as never,
      { dispatch } as never,
    );
    store.onModuleInit();

    getFxRatePersistence()?.onColdFetchFailure?.('MYR');
    getFxRatePersistence()?.onColdFetchFailure?.('MYR');
    getFxRatePersistence()?.onColdFetchFailure?.('myr');
    await Promise.resolve();

    expect(dispatch).toHaveBeenCalledTimes(1);
    expect(dispatch).toHaveBeenCalledWith(
      expect.objectContaining({
        event: 'ops.fx.rate_fetch_failed',
        vars: expect.objectContaining({ currency: 'MYR' }),
      }),
    );
    expect(dispatch.mock.calls[0][0].occurrenceId).toMatch(
      /^fx-rate-fetch-failed:\d{4}-\d{2}-\d{2}:MYR$/,
    );
  });
});
