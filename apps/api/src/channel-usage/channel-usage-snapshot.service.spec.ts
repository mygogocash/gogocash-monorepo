import { Logger } from '@nestjs/common';

import { ChannelUsageSnapshotService } from './channel-usage-snapshot.service';
import {
  LINE_QUOTA_CONSUMPTION_URL,
  LINE_QUOTA_URL,
  type LineQuotaHttpGet,
} from './line-quota-client';

const TOKEN = 'secret-line-token-must-never-be-logged';

type SnapshotModelMock = {
  createIndexes: jest.Mock;
  updateOne: jest.Mock;
};

function makeModel(): SnapshotModelMock {
  return {
    createIndexes: jest.fn().mockResolvedValue(undefined),
    updateOne: jest.fn().mockResolvedValue({ acknowledged: true }),
  };
}

function okGet(
  quota: unknown = { type: 'limited', value: 15000 },
  usage: unknown = { totalUsage: 4321 },
): jest.MockedFunction<LineQuotaHttpGet> {
  return jest.fn<ReturnType<LineQuotaHttpGet>, Parameters<LineQuotaHttpGet>>(
    async (url) => ({
      ok: true,
      status: 200,
      json: async () => (url === LINE_QUOTA_URL ? quota : usage),
    }),
  );
}

function loggedText(spies: jest.SpyInstance[]): string {
  return spies
    .flatMap((spy) => spy.mock.calls.flat())
    .map((arg) => (typeof arg === 'string' ? arg : JSON.stringify(arg)))
    .join('\n');
}

describe('ChannelUsageSnapshotService', () => {
  const previousToken = process.env.LINE_MESSAGING_CHANNEL_TOKEN;
  let spies: jest.SpyInstance[];

  beforeEach(() => {
    process.env.LINE_MESSAGING_CHANNEL_TOKEN = TOKEN;
    spies = (['log', 'warn', 'error', 'debug', 'verbose'] as const).map(
      (level) =>
        jest.spyOn(Logger.prototype, level).mockImplementation(() => undefined),
    );
  });

  afterEach(() => {
    jest.restoreAllMocks();
    if (previousToken === undefined) {
      delete process.env.LINE_MESSAGING_CHANNEL_TOKEN;
    } else {
      process.env.LINE_MESSAGING_CHANNEL_TOKEN = previousToken;
    }
  });

  it('upserts one row per (provider, Bangkok date) with the LINE quota values', async () => {
    const model = makeModel();
    const get = okGet();
    const service = new ChannelUsageSnapshotService(model as never, get);
    // 2026-09-26T19:00Z is 02:00 on 2026-09-27 in Bangkok.
    const now = new Date('2026-09-26T19:00:00Z');

    const result = await service.snapshotLine(now);

    expect(result).toEqual({
      status: 'stored',
      date: '2026-09-27',
      quota_type: 'limited',
      quota_value: 15000,
      total_usage: 4321,
    });
    expect(get.mock.calls.map(([url]) => url).sort()).toEqual(
      [LINE_QUOTA_CONSUMPTION_URL, LINE_QUOTA_URL].sort(),
    );
    expect(model.updateOne).toHaveBeenCalledTimes(1);
    const [filter, update, options] = model.updateOne.mock.calls[0];
    expect(filter).toEqual({ provider: 'line_oa', date: '2026-09-27' });
    expect(update).toEqual({
      $set: {
        quota_type: 'limited',
        quota_value: 15000,
        total_usage: 4321,
        fetched_at: now,
      },
      $setOnInsert: { provider: 'line_oa', date: '2026-09-27' },
    });
    expect(options).toEqual({ upsert: true });
  });

  it('is idempotent per day: a re-run targets the same row and creates indexes once', async () => {
    const model = makeModel();
    const service = new ChannelUsageSnapshotService(model as never, okGet());
    const now = new Date('2026-09-26T19:00:00Z');

    await service.snapshotLine(now);
    await service.snapshotLine(new Date(now.getTime() + 60_000));

    expect(model.createIndexes).toHaveBeenCalledTimes(1);
    expect(model.updateOne.mock.calls.map(([filter]) => filter)).toEqual([
      { provider: 'line_oa', date: '2026-09-27' },
      { provider: 'line_oa', date: '2026-09-27' },
    ]);
  });

  it('retries a lost upsert race as a plain update instead of inserting twice', async () => {
    const model = makeModel();
    model.updateOne
      .mockRejectedValueOnce(
        Object.assign(new Error('E11000'), { code: 11000 }),
      )
      .mockResolvedValueOnce({ acknowledged: true });
    const service = new ChannelUsageSnapshotService(model as never, okGet());

    const result = await service.snapshotLine(new Date('2026-09-26T19:00:00Z'));

    expect(result.status).toBe('stored');
    expect(model.updateOne).toHaveBeenCalledTimes(2);
    expect(model.updateOne.mock.calls[1][2]).toBeUndefined();
  });

  it('skips without calling LINE when the channel token is not configured', async () => {
    delete process.env.LINE_MESSAGING_CHANNEL_TOKEN;
    const model = makeModel();
    const get = okGet();
    const service = new ChannelUsageSnapshotService(model as never, get);

    const result = await service.snapshotLine(new Date('2026-09-26T19:00:00Z'));

    expect(result).toEqual({ status: 'skipped', reason: 'not_configured' });
    expect(get).not.toHaveBeenCalled();
    expect(model.updateOne).not.toHaveBeenCalled();
  });

  it('logs the status code only when LINE refuses, and writes nothing', async () => {
    const model = makeModel();
    const get: LineQuotaHttpGet = jest.fn(async () => ({
      ok: false,
      status: 401,
      json: async () => ({ message: `invalid token ${TOKEN}` }),
    }));
    const service = new ChannelUsageSnapshotService(model as never, get);

    const result = await service.snapshotLine(new Date('2026-09-26T19:00:00Z'));

    expect(result).toEqual({
      status: 'failed',
      reason: 'http_error',
      http_status: 401,
    });
    expect(model.updateOne).not.toHaveBeenCalled();
    expect(loggedText(spies)).toContain('status=401');
  });

  it('never writes the token to any log line on success, LINE failure, timeout or storage failure', async () => {
    const scenarios: Array<() => ChannelUsageSnapshotService> = [
      () => new ChannelUsageSnapshotService(makeModel() as never, okGet()),
      () =>
        new ChannelUsageSnapshotService(
          makeModel() as never,
          jest.fn(async () => ({
            ok: false,
            status: 403,
            json: async () => ({ token: TOKEN }),
          })),
        ),
      () =>
        new ChannelUsageSnapshotService(
          makeModel() as never,
          jest.fn(async () => {
            const error = new Error(`timed out Authorization: Bearer ${TOKEN}`);
            error.name = 'TimeoutError';
            throw error;
          }),
        ),
      () => {
        const model = makeModel();
        model.updateOne.mockRejectedValue(
          new Error(`write failed near Bearer ${TOKEN}`),
        );
        return new ChannelUsageSnapshotService(model as never, okGet());
      },
    ];

    for (const build of scenarios) {
      await build().snapshotLine(new Date('2026-09-26T19:00:00Z'));
    }

    const text = loggedText(spies);
    expect(text.length).toBeGreaterThan(0);
    expect(text).not.toContain(TOKEN);
    expect(text).not.toMatch(/Bearer\s/);
  });

  it('warns when consumption passes 80% of the LINE target limit', async () => {
    const service = new ChannelUsageSnapshotService(
      makeModel() as never,
      okGet({ type: 'limited', value: 1000 }, { totalUsage: 801 }),
    );

    await service.snapshotLine(new Date('2026-09-26T19:00:00Z'));

    const warn = spies[1];
    expect(warn.mock.calls.flat().join('\n')).toContain('LINE_QUOTA_HIGH');
  });

  it('does not warn at or under 80%', async () => {
    const service = new ChannelUsageSnapshotService(
      makeModel() as never,
      okGet({ type: 'limited', value: 1000 }, { totalUsage: 800 }),
    );

    await service.snapshotLine(new Date('2026-09-26T19:00:00Z'));

    const warn = spies[1];
    expect(warn.mock.calls.flat().join('\n')).not.toContain('LINE_QUOTA_HIGH');
  });
});
