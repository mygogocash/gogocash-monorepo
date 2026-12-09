import { Logger } from '@nestjs/common';

import { AnalyticsOutboxConsumerService } from './analytics-outbox-consumer.service';
import { ErasedMemberRegistry } from './erased-member-registry';

jest.mock('src/common/legacy-cron-gate', () => ({
  isLegacyCronEnabled: jest.fn(() => true),
}));

/**
 * #6645 step 5: the consumer asks the erased-member registry after a claim and
 * before it sends anything.
 */
describe('AnalyticsOutboxConsumerService and an erased member', () => {
  const ORIGINAL_ENV = process.env;
  const row = (overrides: Record<string, unknown> = {}) => ({
    _id: 'row-1',
    event_name: 'withdraw_requested',
    distinct_id: 'erased-secret-id',
    payload: { amount_band: 'secret-payload' },
    occurred_at: new Date('2026-07-01T00:00:00.000Z'),
    attempts: 1,
    ...overrides,
  });
  let port: Record<string, jest.Mock>;
  let registry: { has: jest.Mock };
  let fetchMock: jest.Mock;
  let logs: string[];
  let service: AnalyticsOutboxConsumerService;

  beforeEach(() => {
    process.env = { ...ORIGINAL_ENV, POSTHOG_KEY: 'phc_test_key' };
    port = {
      claimNext: jest.fn().mockResolvedValue(row()),
      markCompleted: jest.fn().mockResolvedValue('applied'),
      markQuarantined: jest.fn().mockResolvedValue('applied'),
      markRetryable: jest.fn().mockResolvedValue('applied'),
      parkUntil: jest.fn().mockResolvedValue('applied'),
      discard: jest.fn().mockResolvedValue('applied'),
    };
    registry = { has: jest.fn().mockResolvedValue(false) };
    fetchMock = jest.fn().mockResolvedValue({ ok: true, status: 200 });
    global.fetch = fetchMock as unknown as typeof fetch;
    logs = [];
    const record = (m: unknown) => {
      logs.push(String(m));
    };
    jest.spyOn(Logger.prototype, 'log').mockImplementation(record);
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(record);
    jest.spyOn(Logger.prototype, 'error').mockImplementation(record);
    service = new AnalyticsOutboxConsumerService(
      port as never,
      { pruneDelivered: jest.fn() } as never,
      registry as never,
    );
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  afterAll(() => {
    process.env = ORIGINAL_ENV;
  });

  it('discards the row of an erased member, sends nothing, and still answers true', async () => {
    registry.has.mockResolvedValue(true);

    await expect(service.drainOne()).resolves.toBe(true);

    expect(registry.has).toHaveBeenCalledWith('erased-secret-id');
    expect(fetchMock).not.toHaveBeenCalled();
    expect(port.discard).toHaveBeenCalledWith('row-1', expect.any(String));
    const token = port.claimNext.mock.calls[0][0].leaseToken;
    expect(port.discard.mock.calls[0][1]).toBe(token);
    expect(port.markCompleted).not.toHaveBeenCalled();
    expect(port.markQuarantined).not.toHaveBeenCalled();
    expect(port.markRetryable).not.toHaveBeenCalled();
  });

  it('logs one info line with no id and no payload', async () => {
    registry.has.mockResolvedValue(true);
    const log = jest.spyOn(Logger.prototype, 'log');

    await service.drainOne();

    expect(log).toHaveBeenCalledTimes(1);
    expect(logs.join('\n')).not.toContain('erased-secret-id');
    expect(logs.join('\n')).not.toContain('secret-payload');
  });

  it('is not an error when the discard is lost: another consumer holds the row', async () => {
    registry.has.mockResolvedValue(true);
    port.discard.mockResolvedValue('lost');

    await expect(service.drainOne()).resolves.toBe(true);

    expect(fetchMock).not.toHaveBeenCalled();
    expect(port.markRetryable).not.toHaveBeenCalled();
    expect(port.markQuarantined).not.toHaveBeenCalled();
  });

  it('delivers a member who is not erased exactly as before, after asking the registry', async () => {
    await expect(service.drainOne()).resolves.toBe(true);

    expect(registry.has).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const body = JSON.parse(fetchMock.mock.calls[0][1].body as string);
    expect(body.distinct_id).toBe('erased-secret-id');
    expect(port.markCompleted).toHaveBeenCalledWith(
      'row-1',
      expect.any(String),
      expect.any(Date),
    );
    expect(port.discard).not.toHaveBeenCalled();
  });

  it('asks the registry after the claim and before the send', async () => {
    const order: string[] = [];
    port.claimNext.mockImplementation(async () => {
      order.push('claim');
      return row();
    });
    registry.has.mockImplementation(async () => {
      order.push('ask');
      return false;
    });
    fetchMock.mockImplementation(async () => {
      order.push('send');
      return { ok: true, status: 200 };
    });

    await service.drainOne();

    expect(order).toEqual(['claim', 'ask', 'send']);
  });

  it('never sends when the registry fails: the row is parked without counting the claim, not dropped, not quarantined, not counted as a retry', async () => {
    registry.has.mockRejectedValue(new Error('db down erased-secret-id'));

    await expect(service.drainOne()).resolves.toBe(true);

    expect(fetchMock).not.toHaveBeenCalled();
    expect(port.discard).not.toHaveBeenCalled();
    expect(port.markCompleted).not.toHaveBeenCalled();
    expect(port.markQuarantined).not.toHaveBeenCalled();
    expect(port.markRetryable).not.toHaveBeenCalled();
    expect(port.parkUntil).toHaveBeenCalledWith(
      'row-1',
      expect.any(String),
      expect.objectContaining({
        availableAt: expect.any(Date),
        errorClass: 'erased_check_failed',
      }),
    );
    expect(logs.join('\n')).not.toContain('erased-secret-id');
    expect(port.parkUntil.mock.calls[0][2].message).not.toContain(
      'erased-secret-id',
    );
  });

  it('ten blips in a row park ten times and never reach the retry or quarantine write, however many attempts the row has', async () => {
    registry.has.mockRejectedValue(new Error('db down'));
    port.claimNext.mockResolvedValue(row({ attempts: 10 }));

    for (let i = 0; i < 10; i += 1) {
      await expect(service.drainOne()).resolves.toBe(true);
    }

    expect(port.parkUntil).toHaveBeenCalledTimes(10);
    expect(port.markRetryable).not.toHaveBeenCalled();
    expect(port.markQuarantined).not.toHaveBeenCalled();
  });

  it('backs off exponentially and alerts on repeated erased-member check failures without leaking distinct_id, then resets on recovery', async () => {
    registry.has.mockRejectedValue(new Error('db down erased-secret-id'));
    port.claimNext.mockResolvedValue(row({ attempts: 1 }));
    const warn = jest.spyOn(Logger.prototype, 'warn');
    const error = jest.spyOn(Logger.prototype, 'error');
    const base = new Date('2026-07-01T00:00:00.000Z');

    for (let i = 0; i < 8; i += 1) {
      await service.drainOne(base);
    }

    const delays = port.parkUntil.mock.calls.map(
      (call) => (call[2].availableAt as Date).getTime() - base.getTime(),
    );
    expect(delays[0]).toBe(5_000);
    expect(delays[1]).toBe(10_000);
    expect(delays[2]).toBe(20_000);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(error).toHaveBeenCalledTimes(1);
    expect(logs.join('\n')).not.toContain('erased-secret-id');

    registry.has.mockResolvedValueOnce(false);
    await service.drainOne(base);

    registry.has.mockRejectedValueOnce(new Error('db blip again'));
    await service.drainOne(base);
    const afterResetDelay =
      (port.parkUntil.mock.calls[8][2].availableAt as Date).getTime() -
      base.getTime();
    expect(afterResetDelay).toBe(5_000);
    expect(warn).toHaveBeenCalledTimes(2);
  });

  it('a real delivery failure still counts: it goes through markRetryable', async () => {
    fetchMock.mockResolvedValue({ ok: false, status: 500 });

    await expect(service.drainOne()).resolves.toBe(true);

    expect(port.markRetryable).toHaveBeenCalledTimes(1);
    expect(port.parkUntil).not.toHaveBeenCalled();
  });

  describe('with the real registry, loaded and under its limit, holding a stale set', () => {
    let store: { listErasedDistinctIds: jest.Mock; isErased: jest.Mock };
    let real: ErasedMemberRegistry;

    beforeEach(async () => {
      store = {
        listErasedDistinctIds: jest
          .fn()
          .mockResolvedValue({ ids: ['someone-else'], truncated: false }),
        isErased: jest.fn().mockResolvedValue(false),
      };
      real = new ErasedMemberRegistry(store as never);
      await real.refresh();
      expect(real.isLoaded()).toBe(true);
      service = new AnalyticsOutboxConsumerService(
        port as never,
        { pruneDelivered: jest.fn() } as never,
        real,
      );
    });

    it('a member erased on another instance since the load (not in the set, the store says erased) is discarded and nothing is sent', async () => {
      store.isErased.mockResolvedValue(true);

      await expect(service.drainOne()).resolves.toBe(true);

      expect(store.isErased).toHaveBeenCalledWith('erased-secret-id');
      expect(fetchMock).not.toHaveBeenCalled();
      expect(port.discard).toHaveBeenCalledTimes(1);
      expect(port.markCompleted).not.toHaveBeenCalled();
    });

    it('a member the store does not know is delivered as before, after exactly one point read', async () => {
      await expect(service.drainOne()).resolves.toBe(true);

      expect(store.isErased).toHaveBeenCalledTimes(1);
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(port.markCompleted).toHaveBeenCalledTimes(1);
      expect(port.discard).not.toHaveBeenCalled();
    });

    it('a member in the set is discarded with no point read', async () => {
      port.claimNext.mockResolvedValue(row({ distinct_id: 'someone-else' }));

      await service.drainOne();

      expect(store.isErased).not.toHaveBeenCalled();
      expect(port.discard).toHaveBeenCalledTimes(1);
      expect(fetchMock).not.toHaveBeenCalled();
    });
  });

  it('does nothing extra when no registry is wired: a consumer built the old way delivers', async () => {
    const plain = new AnalyticsOutboxConsumerService(
      port as never,
      { pruneDelivered: jest.fn() } as never,
    );
    await expect(plain.drainOne()).resolves.toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
