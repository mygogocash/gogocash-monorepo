import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Logger } from '@nestjs/common';
import {
  BOT_FX_SOURCE,
  configureBotFxOutcomeSink,
  fetchBotFxRates,
  resetBotFxStateForTests,
} from './bot-fx-rates';
import { BotFxOutageService } from './bot-fx-outage.service';

/** Saturday 12:00 in Bangkok (05:00 UTC). */
const AT = new Date('2026-10-03T05:00:00.000Z');
const HOUR_MS = 60 * 60 * 1000;

/** The Mongo model, answering `findOneAndUpdate` with a row whose outage started at `failingSince`. */
function healthModel(failingSince: Date | null) {
  return {
    findOneAndUpdate: jest.fn().mockReturnValue({
      lean: () => ({
        exec: async () =>
          failingSince === null
            ? null
            : { _id: BOT_FX_SOURCE, failing_since: failingSince },
      }),
    }),
    deleteOne: jest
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
    service: new BotFxOutageService(model as never, alerts as never),
    model,
    alerts,
  };
}

const ago = (ms: number) => new Date(AT.getTime() - ms);

describe('BotFxOutageService (#3097 BOT outage alert)', () => {
  beforeEach(() => {
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    jest.spyOn(console, 'warn').mockImplementation(() => undefined);
  });

  afterEach(() => {
    jest.restoreAllMocks();
    configureBotFxOutcomeSink(null);
    resetBotFxStateForTests();
  });

  it('registers onto the BOT rate module at boot and unregisters on shutdown', async () => {
    const { service, model } = build();
    const failing = {
      now: AT,
      fetchImpl: async (): Promise<Response> => {
        throw new Error('down');
      },
      env: {
        BOT_FX_ENABLED: '1',
        BOT_FX_API_KEY: 'test-bot-fx-key-not-a-secret',
      },
    };

    service.onModuleInit();
    await fetchBotFxRates('MYR', failing);
    await new Promise((resolve) => setImmediate(resolve));
    expect(model.findOneAndUpdate).toHaveBeenCalledTimes(1);

    service.onModuleDestroy();
    resetBotFxStateForTests();
    await fetchBotFxRates('MYR', failing);
    await new Promise((resolve) => setImmediate(resolve));
    expect(model.findOneAndUpdate).toHaveBeenCalledTimes(1);
  });

  it('given BOT answers or has no key after boot > then the answer clears the outage row and the cause reaches the alert', async () => {
    const { service, model, alerts } = build(healthModel(ago(25 * HOUR_MS)));
    const fixture: unknown = JSON.parse(
      readFileSync(
        join(__dirname, 'fixtures/bot-daily-avg-exg-rate.json'),
        'utf8',
      ),
    );
    service.onModuleInit();

    await fetchBotFxRates('MYR', {
      now: AT,
      fetchImpl: async () =>
        ({ ok: true, status: 200, json: async () => fixture }) as Response,
      env: {
        BOT_FX_ENABLED: '1',
        BOT_FX_API_KEY: 'test-bot-fx-key-not-a-secret',
      },
    });
    await new Promise((resolve) => setImmediate(resolve));
    expect(model.deleteOne).toHaveBeenCalledWith({ _id: BOT_FX_SOURCE });

    await fetchBotFxRates('MYR', {
      now: AT,
      fetchImpl: async (): Promise<Response> => {
        throw new Error('not asked without a key');
      },
      env: { BOT_FX_ENABLED: '1' },
    });
    await new Promise((resolve) => setImmediate(resolve));
    expect(alerts.dispatch).toHaveBeenCalledTimes(1);
    expect(alerts.dispatch.mock.calls[0][0].vars).toEqual(
      expect.objectContaining({ reason: 'key_missing' }),
    );
  });

  it('keeps the earliest failure as the outage start, shared by every server', async () => {
    const { service, model, alerts } = build(healthModel(AT));

    await service.recordFailure('request_failed', AT);

    expect(model.findOneAndUpdate).toHaveBeenCalledWith(
      { _id: BOT_FX_SOURCE },
      { $min: { failing_since: AT } },
      { upsert: true, returnDocument: 'after' },
    );
    expect(alerts.dispatch).not.toHaveBeenCalled();
  });

  it('given no row comes back > then no alert', async () => {
    const { service, alerts } = build(healthModel(null));

    await expect(
      service.recordFailure('request_failed', AT),
    ).resolves.toBeUndefined();
    expect(alerts.dispatch).not.toHaveBeenCalled();
  });

  it('given BOT failing for 1 ms under 24 hours > then no alert', async () => {
    const { service, alerts } = build(healthModel(ago(24 * HOUR_MS - 1)));

    await service.recordFailure('request_failed', AT);

    expect(alerts.dispatch).not.toHaveBeenCalled();
  });

  it('given BOT failing for 24 hours > then one alert for the Bangkok day, naming the start, the last failure and the cause', async () => {
    const { service, alerts } = build(healthModel(ago(24 * HOUR_MS)));

    await service.recordFailure('request_failed', AT);

    expect(alerts.dispatch.mock.calls).toEqual([
      [
        {
          event: 'ops.fx.bot_rate_unavailable',
          occurrenceId: 'fx-bot-rate-unavailable:2026-10-03',
          vars: {
            occurredAt: '2026-10-02T05:00:00.000Z',
            occurredAtFailure: '2026-10-03T05:00:00.000Z',
            reason: 'request_failed',
          },
        },
      ],
    ]);
  });

  it('given more failures the same Bangkok day > then this server dispatches once, and the next Bangkok day alerts again', async () => {
    const { service, alerts } = build(healthModel(ago(30 * HOUR_MS)));

    await service.recordFailure('request_failed', AT);
    await service.recordFailure(
      'request_failed',
      new Date(AT.getTime() + 60_000),
    );
    // 16:00 UTC is 23:00 in Bangkok: still 3 Oct.
    await service.recordFailure(
      'key_missing',
      new Date(AT.getTime() + 11 * HOUR_MS),
    );
    expect(alerts.dispatch).toHaveBeenCalledTimes(1);

    // 17:00 UTC is midnight in Bangkok: 4 Oct.
    await service.recordFailure(
      'key_missing',
      new Date(AT.getTime() + 12 * HOUR_MS),
    );
    expect(alerts.dispatch).toHaveBeenCalledTimes(2);
    expect(alerts.dispatch.mock.calls[1][0]).toEqual(
      expect.objectContaining({
        occurrenceId: 'fx-bot-rate-unavailable:2026-10-04',
        vars: expect.objectContaining({ reason: 'key_missing' }),
      }),
    );
  });

  it('given BOT answers > then the outage row is deleted, so the next failure starts a new count', async () => {
    const { service, model } = build();

    await service.recordAnswer(AT);

    expect(model.deleteOne).toHaveBeenCalledWith({ _id: BOT_FX_SOURCE });
  });

  it('given the store fails > then it never throws and never alerts', async () => {
    const model = {
      findOneAndUpdate: jest.fn().mockReturnValue({
        lean: () => ({
          exec: async () => {
            throw new Error('mongo down');
          },
        }),
      }),
      deleteOne: jest.fn().mockReturnValue({
        exec: async () => {
          throw new Error('mongo down');
        },
      }),
    };
    const alerts = opsAlerts();
    const service = new BotFxOutageService(model as never, alerts as never);

    await expect(
      service.recordFailure('request_failed', AT),
    ).resolves.toBeUndefined();
    await expect(service.recordAnswer(AT)).resolves.toBeUndefined();
    expect(alerts.dispatch).not.toHaveBeenCalled();
  });

  it('given the alert dispatch throws > then recording still resolves', async () => {
    const alerts = {
      dispatch: jest.fn().mockRejectedValue(new Error('smtp down')),
    };
    const { service } = build(healthModel(ago(25 * HOUR_MS)), alerts);

    await expect(
      service.recordFailure('request_failed', AT),
    ).resolves.toBeUndefined();
    expect(alerts.dispatch).toHaveBeenCalledTimes(1);
  });
});
