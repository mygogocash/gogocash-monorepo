import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Logger } from '@nestjs/common';
import { Mongoose } from 'mongoose';
import {
  BOT_FX_SOURCE,
  configureBotFxOutcomeSink,
  fetchBotFxRates,
  resetBotFxStateForTests,
} from './bot-fx-rates';
import { BotFxOutageService } from './bot-fx-outage.service';
import { MongoFxAdapter } from './fx.mongo.adapter';
import {
  FxSourceHealth,
  FxSourceHealthSchema,
} from './schemas/fx-source-health.schema';

/** Saturday 12:00 in Bangkok (05:00 UTC). */
const AT = new Date('2026-10-03T05:00:00.000Z');
const MINUTE_MS = 60 * 1000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;

function openBot(model: unknown, alerts: unknown) {
  return new BotFxOutageService(
    new MongoFxAdapter({} as never, model as never),
    alerts as never,
  );
}

type Doc = Record<string, unknown>;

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

function singleEntry(value: unknown): [string, unknown] {
  const entries =
    typeof value === 'object' && value !== null && !Array.isArray(value)
      ? Object.entries(value)
      : [];
  if (entries.length !== 1) {
    throw new Error(`expected one operator, got ${JSON.stringify(value)}`);
  }
  return entries[0];
}

/**
 * An in-memory `fx_source_health` for this spec. It applies the write the
 * service sends (an aggregation pipeline, or the classic `$min`/`$max`/`$set`
 * operators) to the stored row, so a test reads the start the write left
 * behind rather than one the test chose. It implements only what the service
 * sends: `_id` equality filters, `$set` stages over `$ifNull`, `$lt`, `$min`,
 * `$max` and `$cond` on dates. Anything else throws, so a changed query fails
 * the spec instead of matching by chance. As in Mongoose 9, an array update
 * without `updatePipeline: true` throws before any query runs.
 */
function outageStore(initial?: Doc) {
  const rows = new Map<string, Doc>();
  if (initial !== undefined) rows.set(String(initial._id), { ...initial });

  const idOf = (filter: Doc): string => {
    const keys = Object.keys(filter);
    if (
      keys.length !== 1 ||
      keys[0] !== '_id' ||
      typeof filter._id !== 'string'
    ) {
      throw new Error(`unsupported filter ${JSON.stringify(filter)}`);
    }
    return filter._id;
  };

  const dates = (op: string, values: unknown[]): number[] =>
    values.map((value) => {
      if (!(value instanceof Date)) {
        throw new Error(`${op} needs dates, got ${String(value)}`);
      }
      return value.getTime();
    });

  const evaluate = (expr: unknown, doc: Doc): unknown => {
    if (expr instanceof Date) return expr;
    if (typeof expr === 'string' && expr.startsWith('$')) {
      return doc[expr.slice(1)];
    }
    const [op, args] = singleEntry(expr);
    if (!Array.isArray(args)) throw new Error(`${op} takes an array`);
    const values = args.map((arg) => evaluate(arg, doc));
    switch (op) {
      case '$ifNull':
        return values[0] ?? values[1];
      case '$cond':
        return values[0] ? values[1] : values[2];
      case '$lt': {
        const [left, right] = dates(op, values);
        return left < right;
      }
      case '$min':
        return new Date(Math.min(...dates(op, values)));
      case '$max':
        return new Date(Math.max(...dates(op, values)));
      default:
        throw new Error(`unsupported operator ${op}`);
    }
  };

  const applyPipeline = (stages: unknown[], doc: Doc): Doc =>
    stages.reduce<Doc>((current, stage) => {
      const [op, spec] = singleEntry(stage);
      if (op !== '$set' || typeof spec !== 'object' || spec === null) {
        throw new Error(`unsupported stage ${op}`);
      }
      const next: Doc = { ...current };
      // Every expression in a $set stage reads the document as it was before the stage.
      for (const [field, expr] of Object.entries(spec)) {
        next[field] = evaluate(expr, current);
      }
      return next;
    }, doc);

  const applyOperators = (update: Doc, doc: Doc): Doc => {
    const next: Doc = { ...doc };
    for (const [op, fields] of Object.entries(update)) {
      if (typeof fields !== 'object' || fields === null) {
        throw new Error(`unsupported update ${op}`);
      }
      for (const [field, value] of Object.entries(fields)) {
        if (op === '$set') {
          next[field] = value;
        } else if (op === '$min' || op === '$max') {
          next[field] =
            next[field] === undefined
              ? value
              : evaluate({ [op]: [`$${field}`, value] }, next);
        } else {
          throw new Error(`unsupported update operator ${op}`);
        }
      }
    }
    return next;
  };

  return {
    findOneAndUpdate: jest.fn(
      (
        filter: Doc,
        update: Doc | unknown[],
        options: {
          upsert?: boolean;
          returnDocument?: string;
          updatePipeline?: boolean;
        },
      ) => {
        if (Array.isArray(update) && options.updatePipeline !== true) {
          throw new Error(
            'Cannot pass an array to query updates unless the `updatePipeline` option is set.',
          );
        }
        return {
          lean: () => ({
            exec: async () => {
              const id = idOf(filter);
              const before =
                rows.get(id) ?? (options.upsert ? { _id: id } : undefined);
              if (before === undefined) return null;
              const after = Array.isArray(update)
                ? applyPipeline(update, before)
                : applyOperators(update, before);
              rows.set(id, after);
              return {
                ...(options.returnDocument === 'after' ? after : before),
              };
            },
          }),
        };
      },
    ),
    deleteOne: jest.fn((filter: Doc) => ({
      exec: async () => ({ deletedCount: rows.delete(idOf(filter)) ? 1 : 0 }),
    })),
    stored: (id: string): Doc | undefined => rows.get(id),
  };
}

function opsAlerts() {
  return { dispatch: jest.fn().mockResolvedValue({ status: 'sent' }) };
}

function build(
  model: { findOneAndUpdate: jest.Mock; deleteOne: jest.Mock } = healthModel(
    null,
  ),
  alerts: { dispatch: jest.Mock } = opsAlerts(),
) {
  return {
    service: openBot(model as never, alerts as never),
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

  it('given BOT answers with a rate more than 6 Bangkok days old > then the outage row is kept and the alert names the stale feed (#5862 R-L5)', async () => {
    const { service, model, alerts } = build(healthModel(ago(25 * HOUR_MS)));
    const fixture: unknown = JSON.parse(
      readFileSync(
        join(__dirname, 'fixtures/bot-daily-avg-exg-rate.json'),
        'utf8',
      ),
    );
    service.onModuleInit();

    // The fixture's newest day is 2026-10-02; Saturday 2026-10-10 is 8 days on.
    await fetchBotFxRates('MYR', {
      now: new Date(AT.getTime() + 7 * DAY_MS),
      fetchImpl: async () =>
        ({ ok: true, status: 200, json: async () => fixture }) as Response,
      env: {
        BOT_FX_ENABLED: '1',
        BOT_FX_API_KEY: 'test-bot-fx-key-not-a-secret',
      },
    });
    await new Promise((resolve) => setImmediate(resolve));

    expect(model.deleteOne).not.toHaveBeenCalled();
    expect(model.findOneAndUpdate).toHaveBeenCalledTimes(1);
    expect(alerts.dispatch).toHaveBeenCalledTimes(1);
    expect(alerts.dispatch.mock.calls[0][0].vars).toEqual(
      expect.objectContaining({ reason: 'stale_rate' }),
    );
  });

  it('given no outage row yet > then the first failure stores the start and the last failure, with no alert', async () => {
    const store = outageStore();
    const { service, alerts } = build(store);

    await service.recordFailure('request_failed', AT);

    expect(store.stored(BOT_FX_SOURCE)).toEqual({
      _id: BOT_FX_SOURCE,
      failing_since: AT,
      last_failed_at: AT,
    });
    expect(alerts.dispatch).not.toHaveBeenCalled();
  });

  it('given a failure during an ongoing outage > then the earliest start is kept, the last failure moves on, and no alert is sent', async () => {
    const start = ago(HOUR_MS);
    const store = outageStore({
      _id: BOT_FX_SOURCE,
      failing_since: start,
      last_failed_at: ago(10 * MINUTE_MS),
    });
    const { service, alerts } = build(store);

    await service.recordFailure('request_failed', AT);

    expect(store.stored(BOT_FX_SOURCE)).toEqual({
      _id: BOT_FX_SOURCE,
      failing_since: start,
      last_failed_at: AT,
    });
    expect(alerts.dispatch).not.toHaveBeenCalled();
  });

  it('given a failure from before the stored start arrives late > then it moves the start back, and the last failure stays the latest', async () => {
    const latest = ago(10 * MINUTE_MS);
    const store = outageStore({
      _id: BOT_FX_SOURCE,
      failing_since: ago(HOUR_MS),
      last_failed_at: latest,
    });
    const { service } = build(store);

    await service.recordFailure('request_failed', ago(2 * HOUR_MS));

    expect(store.stored(BOT_FX_SOURCE)).toEqual({
      _id: BOT_FX_SOURCE,
      failing_since: ago(2 * HOUR_MS),
      last_failed_at: latest,
    });
  });

  it('given the outage start and the last failure both 7 days old > then the new failure starts the count again, with no alert', async () => {
    // The outage was not continued: BOT was not asked for days (the switch was
    // off, or no FX lookup ran), so the old failure cannot stand for a day now.
    const store = outageStore({
      _id: BOT_FX_SOURCE,
      failing_since: ago(7 * DAY_MS),
      last_failed_at: ago(7 * DAY_MS),
    });
    const { service, alerts } = build(store);

    await service.recordFailure('request_failed', AT);

    expect(store.stored(BOT_FX_SOURCE)?.failing_since).toEqual(AT);
    expect(store.stored(BOT_FX_SOURCE)).toEqual({
      _id: BOT_FX_SOURCE,
      failing_since: AT,
      last_failed_at: AT,
    });
    expect(alerts.dispatch).not.toHaveBeenCalled();
  });

  it('given the previous failure exactly 6 hours before > then the count goes on, so a 25-hour outage alerts', async () => {
    const store = outageStore({
      _id: BOT_FX_SOURCE,
      failing_since: ago(25 * HOUR_MS),
      last_failed_at: ago(6 * HOUR_MS),
    });
    const { service, alerts } = build(store);

    await service.recordFailure('request_failed', AT);

    expect(alerts.dispatch).toHaveBeenCalledTimes(1);
    expect(alerts.dispatch.mock.calls[0][0].vars).toEqual(
      expect.objectContaining({
        occurredAt: ago(25 * HOUR_MS).toISOString(),
        occurredAtFailure: AT.toISOString(),
      }),
    );
  });

  it('given the previous failure 6 hours and 1 ms before > then the count starts again, with no alert', async () => {
    const store = outageStore({
      _id: BOT_FX_SOURCE,
      failing_since: ago(25 * HOUR_MS),
      last_failed_at: ago(6 * HOUR_MS + 1),
    });
    const { service, alerts } = build(store);

    await service.recordFailure('request_failed', AT);

    expect(store.stored(BOT_FX_SOURCE)).toEqual({
      _id: BOT_FX_SOURCE,
      failing_since: AT,
      last_failed_at: AT,
    });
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
    const store = outageStore({
      _id: BOT_FX_SOURCE,
      failing_since: ago(25 * HOUR_MS),
      last_failed_at: ago(MINUTE_MS),
    });
    const { service, model, alerts } = build(store);

    await service.recordAnswer(AT);

    expect(model.deleteOne).toHaveBeenCalledWith({ _id: BOT_FX_SOURCE });
    expect(store.stored(BOT_FX_SOURCE)).toBeUndefined();

    await service.recordFailure('request_failed', AT);

    expect(store.stored(BOT_FX_SOURCE)).toEqual({
      _id: BOT_FX_SOURCE,
      failing_since: AT,
      last_failed_at: AT,
    });
    expect(alerts.dispatch).not.toHaveBeenCalled();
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
    const service = openBot(model as never, alerts as never);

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

  it('given the write is built on a real Mongoose 9 model > then a 25-hour outage alerts once, with no save failure', async () => {
    const warn = jest.spyOn(Logger.prototype, 'warn');
    const model = new Mongoose().model(
      FxSourceHealth.name,
      FxSourceHealthSchema,
    );
    const builds: string[] = [];
    // The real query is built here and never run, so no server is needed. A
    // rejected option throws during the build, as it would in production.
    const realWrite = {
      findOneAndUpdate: (...args: unknown[]) => {
        try {
          (model.findOneAndUpdate as (...a: unknown[]) => unknown).apply(
            model,
            args,
          );
          builds.push('query built');
        } catch (error) {
          builds.push(`build threw ${String(error)}`);
          throw error;
        }
        return {
          lean: () => ({
            exec: async () => ({
              _id: BOT_FX_SOURCE,
              failing_since: ago(25 * HOUR_MS),
              last_failed_at: ago(5 * MINUTE_MS),
            }),
          }),
        };
      },
      deleteOne: () => ({ exec: async () => ({ deletedCount: 1 }) }),
    };
    const alerts = opsAlerts();
    const service = openBot(realWrite as never, alerts as never);

    await service.recordFailure('request_failed', AT);

    expect({
      builds,
      saveFailures: warn.mock.calls
        .map((call) => String(call[0]))
        .filter((line) => line.startsWith('bot_fx_health_save_failed')),
      dispatched: alerts.dispatch.mock.calls.length,
    }).toEqual({
      builds: ['query built'],
      saveFailures: [],
      dispatched: 1,
    });
  });
});
