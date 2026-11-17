import { Logger } from '@nestjs/common';
import { outageAfterFailure, outageRestartsAt } from './bot-fx-outage.service';
import {
  configureFallbackFxScreenSink,
  reportFallbackFxScreen,
  screenFallbackFxRates,
  type FallbackFxRefusal,
} from './fallback-fx-sanity';
import {
  FALLBACK_FX_REFUSAL_ALERT_AFTER_MS,
  FallbackFxRefusalAlertService,
  fallbackFxRefusalHealthId,
  fallbackFxRefusedPair,
} from './fallback-fx-refusal-alert.service';
import { MongoFxAdapter } from './fx.mongo.adapter';

function openFallback(model: unknown, alerts: unknown) {
  return new FallbackFxRefusalAlertService(
    new MongoFxAdapter({} as never, model as never),
    alerts as never,
  );
}

/** Sunday 12:00 in Bangkok (05:00 UTC). */
const AT = new Date('2026-11-08T05:00:00.000Z');
const MINUTE_MS = 60 * 1000;
const HOUR_MS = 60 * MINUTE_MS;

const ago = (ms: number) => new Date(AT.getTime() - ms);

const VND_TO_USD: FallbackFxRefusal = {
  code: 'USD',
  rate: 0.04,
  reason: 'outside_band',
  detail: 'outside the plausible 1.33e-5 to 1.20e-4',
};
const VND_TO_THB: FallbackFxRefusal = {
  code: 'THB',
  rate: 1.4,
  reason: 'outside_band',
  detail: 'outside the plausible 1.56e-4 to 1.26e-2',
};
const USD_TO_VND: FallbackFxRefusal = {
  code: 'VND',
  rate: 25,
  reason: 'outside_band',
  detail: 'outside the plausible 8.33e+3 to 7.50e+4',
};

type Row = { failing_since: Date; refused_pairs?: string[] } | null;

/**
 * The `fx_source_health` model. `findOneAndUpdate` answers with `row`, the
 * currency's row after the update: its episode start and refused pairs. The
 * start itself is computed by the pipeline the BOT outage uses, pinned in
 * `bot-fx-outage.service.spec.ts`.
 */
function healthModel(row: Row, cleared = 1) {
  return {
    findOneAndUpdate: jest.fn().mockReturnValue({
      lean: () => ({ exec: async () => row }),
    }),
    updateMany: jest
      .fn()
      .mockReturnValue({ exec: async () => ({ modifiedCount: cleared }) }),
    deleteMany: jest
      .fn()
      .mockReturnValue({ exec: async () => ({ deletedCount: 1 }) }),
  };
}

const episode = (since: Date, pairs = ['VND:USD']): Row => ({
  failing_since: since,
  refused_pairs: pairs,
});

function opsAlerts() {
  return { dispatch: jest.fn().mockResolvedValue({ status: 'sent' }) };
}

function build(
  model: ReturnType<typeof healthModel> = healthModel(null),
  alerts: { dispatch: jest.Mock } = opsAlerts(),
) {
  return {
    service: openFallback(model as never, alerts as never),
    model,
    alerts,
  };
}

describe('FallbackFxRefusalAlertService (#5869 review R7)', () => {
  beforeEach(() => {
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  });

  afterEach(() => {
    jest.restoreAllMocks();
    configureFallbackFxScreenSink(null);
  });

  it('keys one row per refused currency in fx_source_health, apart from the BOT row, and names each pair base first', () => {
    expect(fallbackFxRefusalHealthId(' vnd ')).toBe('fallback-fx-refused:VND');
    expect(fallbackFxRefusedPair('usd', ' vnd ')).toBe('USD:VND');
    expect(FALLBACK_FX_REFUSAL_ALERT_AFTER_MS).toBe(6 * HOUR_MS);
  });

  it('registers onto the screen sink at boot and unregisters on shutdown', async () => {
    const { service, model } = build();
    const screened = screenFallbackFxRates(
      'VND',
      { USD: 0.04, THB: 0.0014 },
      null,
    );

    service.onModuleInit();
    reportFallbackFxScreen('VND', screened, AT);
    await new Promise((resolve) => setImmediate(resolve));
    expect(model.findOneAndUpdate).toHaveBeenCalledTimes(1);
    expect(model.updateMany).toHaveBeenCalledTimes(1);

    service.onModuleDestroy();
    reportFallbackFxScreen('VND', screened, AT);
    await new Promise((resolve) => setImmediate(resolve));
    expect(model.findOneAndUpdate).toHaveBeenCalledTimes(1);
    expect(model.updateMany).toHaveBeenCalledTimes(1);
  });

  it('given a refusal > then the currency row gets the refused pairs and the outage start pipeline the BOT row uses, upserted, and no alert under 6 hours', async () => {
    const { service, model, alerts } = build(healthModel(episode(AT)));

    await service.recordRefusal('vnd', 'VND', [VND_TO_USD, VND_TO_THB], AT);

    expect(model.findOneAndUpdate.mock.calls).toEqual([
      [
        { _id: 'fallback-fx-refused:VND' },
        [
          {
            $set: {
              refused_pairs: {
                $cond: [
                  outageRestartsAt(AT),
                  { $literal: ['VND:USD', 'VND:THB'] },
                  {
                    $setUnion: [
                      { $ifNull: ['$refused_pairs', []] },
                      { $literal: ['VND:USD', 'VND:THB'] },
                    ],
                  },
                ],
              },
            },
          },
          ...outageAfterFailure(AT),
        ],
        { upsert: true, returnDocument: 'after', updatePipeline: true },
      ],
    ]);
    expect(alerts.dispatch).not.toHaveBeenCalled();
  });

  it('given the currency refused for 1 ms under 6 hours > then no alert', async () => {
    const { service, alerts } = build(
      healthModel(episode(ago(6 * HOUR_MS - 1))),
    );

    await service.recordRefusal('VND', 'VND', [VND_TO_USD], AT);

    expect(alerts.dispatch).not.toHaveBeenCalled();
  });

  it('given the currency refused for 6 hours > then one alert for the episode, naming the currency, the tables, the start, the last refusal and the cause', async () => {
    const { service, alerts } = build(
      healthModel(
        episode(ago(6 * HOUR_MS), ['VND:USD', 'USD:VND', 'VND:THB', 'MYR:VND']),
      ),
    );

    await service.recordRefusal(
      'USD',
      'VND',
      [{ ...USD_TO_VND, reason: 'jumped' }, USD_TO_VND],
      AT,
    );

    expect(alerts.dispatch.mock.calls).toEqual([
      [
        {
          event: 'ops.fx.fallback_rate_refused',
          occurrenceId: 'fx-fallback-rate-refused:VND:2026-11-07T23:00:00.000Z',
          vars: {
            currency: 'VND',
            fxBases: 'MYR, USD, VND',
            occurredAt: '2026-11-07T23:00:00.000Z',
            occurredAtFailure: '2026-11-08T05:00:00.000Z',
            reason: 'outside_band',
          },
        },
      ],
    ]);
  });

  it('given only jumps > then the cause is the jump', async () => {
    const { service, alerts } = build(healthModel(episode(ago(7 * HOUR_MS))));

    await service.recordRefusal(
      'VND',
      'VND',
      [{ ...VND_TO_USD, reason: 'jumped' }],
      AT,
    );

    expect(alerts.dispatch.mock.calls[0][0].vars.reason).toBe('jumped');
  });

  it('given one slipped currency refused in many tables (#5907 review L1) > then this server sends one email for it, not one per pair', async () => {
    const model = healthModel(
      episode(ago(6 * HOUR_MS), ['VND:USD', 'VND:THB', 'USD:VND', 'MYR:VND']),
    );
    const { service, alerts } = build(model);
    service.onModuleInit();

    reportFallbackFxScreen(
      'VND',
      screenFallbackFxRates(
        'VND',
        { USD: 0.04, THB: 1.4, MYR: 0.19, SGD: 0.052 },
        null,
      ),
      AT,
    );
    reportFallbackFxScreen(
      'USD',
      screenFallbackFxRates('USD', { THB: 35, VND: 25, MYR: 5 }, null),
      AT,
    );
    reportFallbackFxScreen(
      'MYR',
      screenFallbackFxRates('MYR', { USD: 0.21, VND: 5, THB: 7 }, null),
      AT,
    );
    await new Promise((resolve) => setImmediate(resolve));

    expect(
      model.findOneAndUpdate.mock.calls.map((call) => call[0]._id),
    ).toEqual([
      'fallback-fx-refused:VND',
      'fallback-fx-refused:VND',
      'fallback-fx-refused:VND',
    ]);
    expect(alerts.dispatch).toHaveBeenCalledTimes(1);
    expect(alerts.dispatch.mock.calls[0][0].vars).toEqual(
      expect.objectContaining({ currency: 'VND', fxBases: 'MYR, USD, VND' }),
    );
  });

  it('given more refusals in the same episode > then this server dispatches once, across Bangkok days', async () => {
    const { service, alerts } = build(healthModel(episode(ago(10 * HOUR_MS))));

    await service.recordRefusal('VND', 'VND', [VND_TO_USD], AT);
    await service.recordRefusal(
      'VND',
      'VND',
      [{ ...VND_TO_USD, reason: 'jumped' }],
      new Date(AT.getTime() + 10 * MINUTE_MS),
    );
    // 17:00 UTC is midnight in Bangkok: the next day, the same episode.
    await service.recordRefusal(
      'VND',
      'VND',
      [VND_TO_USD],
      new Date(AT.getTime() + 12 * HOUR_MS),
    );

    expect(alerts.dispatch).toHaveBeenCalledTimes(1);
  });

  it('given a new episode of the same currency (a later start) > then it alerts again', async () => {
    const model = healthModel(episode(ago(7 * HOUR_MS)));
    const { service, alerts } = build(model);

    await service.recordRefusal('VND', 'VND', [VND_TO_USD], AT);
    model.findOneAndUpdate.mockReturnValue({
      lean: () => ({ exec: async () => episode(AT) }),
    });
    await service.recordRefusal(
      'VND',
      'VND',
      [VND_TO_USD],
      new Date(AT.getTime() + 6 * HOUR_MS),
    );

    expect(alerts.dispatch).toHaveBeenCalledTimes(2);
    expect(alerts.dispatch.mock.calls[1][0].occurrenceId).toBe(
      'fx-fallback-rate-refused:VND:2026-11-08T05:00:00.000Z',
    );
  });

  it('given two currencies refused for 6 hours > then each is its own episode and alert', async () => {
    const { service, model, alerts } = build(
      healthModel(episode(ago(6 * HOUR_MS))),
    );

    await service.recordRefusal('VND', 'VND', [VND_TO_USD], AT);
    await service.recordRefusal(
      'MYR',
      'TWD',
      [{ code: 'TWD', rate: 700, reason: 'outside_band', detail: 'x' }],
      AT,
    );

    expect(model.findOneAndUpdate.mock.calls.map((call) => call[0])).toEqual([
      { _id: 'fallback-fx-refused:VND' },
      { _id: 'fallback-fx-refused:TWD' },
    ]);
    expect(
      alerts.dispatch.mock.calls.map((call) => call[0].vars.currency),
    ).toEqual(['VND', 'TWD']);
  });

  it('given rates accepted again > then those pairs come off the base and code rows in one write, and a row left with none, not refused since, is deleted', async () => {
    const { service, model, alerts } = build();

    await service.recordAcceptance('vnd', ['USD', 'thb'], AT);

    expect(model.updateMany.mock.calls).toEqual([
      [
        {
          _id: {
            $in: [
              'fallback-fx-refused:VND',
              'fallback-fx-refused:USD',
              'fallback-fx-refused:THB',
            ],
          },
          refused_pairs: { $in: ['VND:USD', 'VND:THB'] },
        },
        [
          {
            $set: {
              refused_pairs: {
                $setDifference: [
                  { $ifNull: ['$refused_pairs', []] },
                  { $literal: ['VND:USD', 'VND:THB'] },
                ],
              },
            },
          },
        ],
        { updatePipeline: true },
      ],
    ]);
    expect(model.deleteMany.mock.calls).toEqual([
      [
        {
          _id: {
            $in: [
              'fallback-fx-refused:VND',
              'fallback-fx-refused:USD',
              'fallback-fx-refused:THB',
            ],
          },
          refused_pairs: { $size: 0 },
          last_failed_at: { $lte: AT },
        },
      ],
    ]);
    expect(alerts.dispatch).not.toHaveBeenCalled();
  });

  it('given accepted rates no row lists > then nothing is deleted (one indexed write per screen)', async () => {
    const { service, model } = build(healthModel(null, 0));

    await service.recordAcceptance('USD', ['THB'], AT);

    expect(model.updateMany).toHaveBeenCalledTimes(1);
    expect(model.deleteMany).not.toHaveBeenCalled();
  });

  it('given no accepted rate > then nothing is written', async () => {
    const { service, model } = build();

    await service.recordAcceptance('VND', [], AT);
    await service.recordRefusal('VND', 'VND', [], AT);

    expect(model.updateMany).not.toHaveBeenCalled();
    expect(model.findOneAndUpdate).not.toHaveBeenCalled();
  });

  it('given no row comes back > then no alert', async () => {
    const { service, alerts } = build(healthModel(null));

    await service.recordRefusal('VND', 'VND', [VND_TO_USD], AT);

    expect(alerts.dispatch).not.toHaveBeenCalled();
  });

  it('given a row with no refused pairs listed > then the email names the table of this screen', async () => {
    const { service, alerts } = build(
      healthModel({ failing_since: ago(7 * HOUR_MS) }),
    );

    await service.recordRefusal('usd', 'VND', [USD_TO_VND], AT);

    expect(alerts.dispatch.mock.calls[0][0].vars.fxBases).toBe('USD');
  });

  it('given the store fails > then it never throws and never alerts', async () => {
    const model = healthModel(episode(ago(7 * HOUR_MS)));
    model.findOneAndUpdate.mockReturnValue({
      lean: () => ({
        exec: async () => {
          throw new Error('mongo down');
        },
      }),
    });
    model.updateMany.mockReturnValue({
      exec: async () => {
        throw new Error('mongo down');
      },
    });
    const { service, alerts } = build(model);

    await expect(
      service.recordRefusal('VND', 'VND', [VND_TO_USD], AT),
    ).resolves.toBeUndefined();
    await expect(
      service.recordAcceptance('VND', ['USD'], AT),
    ).resolves.toBeUndefined();
    expect(alerts.dispatch).not.toHaveBeenCalled();
  });

  it('given the delete fails > then it never throws', async () => {
    const model = healthModel(null);
    model.deleteMany.mockReturnValue({
      exec: async () => {
        throw new Error('mongo down');
      },
    });
    const { service } = build(model);

    await expect(
      service.recordAcceptance('VND', ['USD'], AT),
    ).resolves.toBeUndefined();
    expect(model.deleteMany).toHaveBeenCalledTimes(1);
  });

  it('given the dispatch throws > then it never throws', async () => {
    const alerts = { dispatch: jest.fn().mockRejectedValue(new Error('x')) };
    const { service } = build(healthModel(episode(ago(7 * HOUR_MS))), alerts);

    await expect(
      service.recordRefusal('VND', 'VND', [VND_TO_USD], AT),
    ).resolves.toBeUndefined();
    expect(alerts.dispatch).toHaveBeenCalledTimes(1);
  });
});
