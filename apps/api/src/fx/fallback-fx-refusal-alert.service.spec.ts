import { Logger } from '@nestjs/common';
import { outageAfterFailure } from './bot-fx-outage.service';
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
} from './fallback-fx-refusal-alert.service';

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

/**
 * The `fx_source_health` model, answering `findOneAndUpdate` with a row whose
 * refusal episode started at `failingSince`. The start itself is computed by
 * the same pipeline the BOT outage uses, pinned in `bot-fx-outage.service.spec.ts`.
 */
function healthModel(failingSince: Date | null) {
  return {
    findOneAndUpdate: jest.fn().mockReturnValue({
      lean: () => ({
        exec: async () =>
          failingSince === null ? null : { failing_since: failingSince },
      }),
    }),
    deleteMany: jest
      .fn()
      .mockReturnValue({ exec: async () => ({ deletedCount: 1 }) }),
  };
}

function opsAlerts() {
  return { dispatch: jest.fn().mockResolvedValue({ status: 'sent' }) };
}

function build(
  model: ReturnType<typeof healthModel> = healthModel(null),
  alerts: { dispatch: jest.Mock } = opsAlerts(),
) {
  return {
    service: new FallbackFxRefusalAlertService(model as never, alerts as never),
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

  it('keys one row per refused pair in fx_source_health, apart from the BOT row', () => {
    expect(fallbackFxRefusalHealthId('vnd', ' usd ')).toBe(
      'fallback-fx-refused:VND:USD',
    );
    expect(fallbackFxRefusalHealthId('USD', 'VND')).toBe(
      'fallback-fx-refused:USD:VND',
    );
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
    expect(model.deleteMany).toHaveBeenCalledTimes(1);

    service.onModuleDestroy();
    reportFallbackFxScreen('VND', screened, AT);
    await new Promise((resolve) => setImmediate(resolve));
    expect(model.findOneAndUpdate).toHaveBeenCalledTimes(1);
    expect(model.deleteMany).toHaveBeenCalledTimes(1);
  });

  it('given a refusal > then the pair row gets the outage start pipeline the BOT row uses, upserted, and no alert under 6 hours', async () => {
    const { service, model, alerts } = build(healthModel(AT));

    await service.recordRefusal('VND', VND_TO_USD, AT);

    expect(model.findOneAndUpdate).toHaveBeenCalledWith(
      { _id: 'fallback-fx-refused:VND:USD' },
      outageAfterFailure(AT),
      { upsert: true, returnDocument: 'after', updatePipeline: true },
    );
    expect(alerts.dispatch).not.toHaveBeenCalled();
  });

  it('given the pair refused for 1 ms under 6 hours > then no alert', async () => {
    const { service, alerts } = build(healthModel(ago(6 * HOUR_MS - 1)));

    await service.recordRefusal('VND', VND_TO_USD, AT);

    expect(alerts.dispatch).not.toHaveBeenCalled();
  });

  it('given the pair refused for 6 hours > then one alert for the episode, naming the pair, the start, the last refusal and the cause', async () => {
    const { service, alerts } = build(healthModel(ago(6 * HOUR_MS)));

    await service.recordRefusal('VND', VND_TO_USD, AT);

    expect(alerts.dispatch.mock.calls).toEqual([
      [
        {
          event: 'ops.fx.fallback_rate_refused',
          occurrenceId:
            'fx-fallback-rate-refused:VND:USD:2026-11-07T23:00:00.000Z',
          vars: {
            fxPair: 'VND to USD',
            occurredAt: '2026-11-07T23:00:00.000Z',
            occurredAtFailure: '2026-11-08T05:00:00.000Z',
            reason: 'outside_band',
          },
        },
      ],
    ]);
  });

  it('given more refusals in the same episode > then this server dispatches once, across Bangkok days', async () => {
    const { service, alerts } = build(healthModel(ago(10 * HOUR_MS)));

    await service.recordRefusal('VND', VND_TO_USD, AT);
    await service.recordRefusal(
      'VND',
      { ...VND_TO_USD, reason: 'jumped' },
      new Date(AT.getTime() + 10 * MINUTE_MS),
    );
    // 17:00 UTC is midnight in Bangkok: the next day, the same episode.
    await service.recordRefusal(
      'VND',
      VND_TO_USD,
      new Date(AT.getTime() + 12 * HOUR_MS),
    );

    expect(alerts.dispatch).toHaveBeenCalledTimes(1);
  });

  it('given a new episode of the same pair (a later start) > then it alerts again', async () => {
    const model = healthModel(ago(7 * HOUR_MS));
    const { service, alerts } = build(model);

    await service.recordRefusal('VND', VND_TO_USD, AT);
    model.findOneAndUpdate.mockReturnValue({
      lean: () => ({
        exec: async () => ({ failing_since: AT }),
      }),
    });
    await service.recordRefusal(
      'VND',
      VND_TO_USD,
      new Date(AT.getTime() + 6 * HOUR_MS),
    );

    expect(alerts.dispatch).toHaveBeenCalledTimes(2);
    expect(alerts.dispatch.mock.calls[1][0].occurrenceId).toBe(
      'fx-fallback-rate-refused:VND:USD:2026-11-08T05:00:00.000Z',
    );
  });

  it('given two pairs refused for 6 hours > then each pair is its own episode and alert', async () => {
    const { service, model, alerts } = build(healthModel(ago(6 * HOUR_MS)));

    await service.recordRefusal('VND', VND_TO_USD, AT);
    await service.recordRefusal(
      'USD',
      { code: 'VND', rate: 25, reason: 'outside_band', detail: 'x' },
      AT,
    );

    expect(model.findOneAndUpdate.mock.calls.map((call) => call[0])).toEqual([
      { _id: 'fallback-fx-refused:VND:USD' },
      { _id: 'fallback-fx-refused:USD:VND' },
    ]);
    expect(
      alerts.dispatch.mock.calls.map((call) => call[0].vars.fxPair),
    ).toEqual(['VND to USD', 'USD to VND']);
  });

  it('given rates accepted again > then their pair rows are deleted in one write, so the next refusal starts a new count', async () => {
    const { service, model, alerts } = build();

    await service.recordAcceptance('vnd', ['USD', 'thb'], AT);

    expect(model.deleteMany.mock.calls).toEqual([
      [
        {
          _id: {
            $in: ['fallback-fx-refused:VND:USD', 'fallback-fx-refused:VND:THB'],
          },
        },
      ],
    ]);
    expect(alerts.dispatch).not.toHaveBeenCalled();
  });

  it('given no accepted rate > then nothing is written', async () => {
    const { service, model } = build();

    await service.recordAcceptance('VND', [], AT);

    expect(model.deleteMany).not.toHaveBeenCalled();
  });

  it('given no row comes back > then no alert', async () => {
    const { service, alerts } = build(healthModel(null));

    await service.recordRefusal('VND', VND_TO_USD, AT);

    expect(alerts.dispatch).not.toHaveBeenCalled();
  });

  it('given the store fails > then it never throws and never alerts', async () => {
    const model = healthModel(ago(7 * HOUR_MS));
    model.findOneAndUpdate.mockReturnValue({
      lean: () => ({
        exec: async () => {
          throw new Error('mongo down');
        },
      }),
    });
    model.deleteMany.mockReturnValue({
      exec: async () => {
        throw new Error('mongo down');
      },
    });
    const { service, alerts } = build(model);

    await expect(
      service.recordRefusal('VND', VND_TO_USD, AT),
    ).resolves.toBeUndefined();
    await expect(
      service.recordAcceptance('VND', ['USD'], AT),
    ).resolves.toBeUndefined();
    expect(alerts.dispatch).not.toHaveBeenCalled();
  });

  it('given the dispatch throws > then it never throws', async () => {
    const alerts = { dispatch: jest.fn().mockRejectedValue(new Error('x')) };
    const { service } = build(healthModel(ago(7 * HOUR_MS)), alerts);

    await expect(
      service.recordRefusal('VND', VND_TO_USD, AT),
    ).resolves.toBeUndefined();
    expect(alerts.dispatch).toHaveBeenCalledTimes(1);
  });
});
