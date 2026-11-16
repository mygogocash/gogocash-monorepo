import { actorKeyForUserId } from './actor-key';
import {
  PosthogPersonDeletionService,
  resolvePostHogApiHost,
} from './posthog-person-deletion.service';

jest.mock('src/common/legacy-cron-gate', () => ({
  isLegacyCronEnabled: jest.fn(() => true),
}));

import { isLegacyCronEnabled } from 'src/common/legacy-cron-gate';

function buildPort() {
  return {
    enqueue: jest.fn(),
    suppress: jest.fn(),
    isSuppressed: jest.fn(),
    countQueued: jest.fn().mockResolvedValue(0),
    claimNext: jest.fn(),
    recordVendorJob: jest.fn().mockResolvedValue('applied'),
    markPending: jest.fn().mockResolvedValue('applied'),
    markRetry: jest.fn().mockResolvedValue('applied'),
    markFailed: jest.fn().mockResolvedValue('applied'),
  };
}

describe('resolvePostHogApiHost', () => {
  it('maps a US Cloud ingestion host to the app/API host', () => {
    expect(resolvePostHogApiHost('https://us.i.posthog.com')).toBe(
      'https://us.posthog.com',
    );
  });

  it('maps an EU Cloud ingestion host to the app/API host', () => {
    expect(resolvePostHogApiHost('https://eu.i.posthog.com')).toBe(
      'https://eu.posthog.com',
    );
  });

  it('passes through a self-hosted host unchanged', () => {
    expect(resolvePostHogApiHost('https://posthog.example.com')).toBe(
      'https://posthog.example.com',
    );
  });

  it('defaults to the US Cloud app host when unset', () => {
    expect(resolvePostHogApiHost(undefined)).toBe('https://us.posthog.com');
  });
});

describe('PosthogPersonDeletionService', () => {
  const ORIGINAL_ENV = process.env;
  let port: ReturnType<typeof buildPort>;
  let service: PosthogPersonDeletionService;
  let fetchMock: jest.Mock;

  beforeEach(() => {
    jest.clearAllMocks();
    process.env = { ...ORIGINAL_ENV };
    process.env.POSTHOG_PERSONAL_API_KEY = 'phx_test_secret';
    process.env.POSTHOG_PROJECT_ID = '214303';
    process.env.POSTHOG_HOST = 'https://us.i.posthog.com';
    (isLegacyCronEnabled as jest.Mock).mockReturnValue(true);
    port = buildPort();
    service = new PosthogPersonDeletionService(port as never);
    fetchMock = jest.fn();
    global.fetch = fetchMock as unknown as typeof fetch;
    jest
      .spyOn(require('@nestjs/common').Logger.prototype, 'error')
      .mockImplementation(() => undefined);
  });

  afterAll(() => {
    process.env = ORIGINAL_ENV;
  });

  describe('enqueueDeletion', () => {
    it('given a fresh distinct id > then upserts a pending row with a hashed user id', async () => {
      port.enqueue.mockResolvedValue({
        distinct_id: 'user-1',
        status: 'pending',
      });

      const result = await service.enqueueDeletion({
        distinctId: 'user-1',
        userId: 'user-1',
      });

      expect(port.enqueue).toHaveBeenCalledWith({
        distinctId: 'user-1',
        userIdHash: actorKeyForUserId('user-1'),
        now: expect.any(Date),
      });
      expect(result.status).toBe('pending');
    });

    it('given an empty distinct id > then throws instead of enqueueing an opaque row', async () => {
      await expect(
        service.enqueueDeletion({ distinctId: '   ' }),
      ).rejects.toThrow(/non-empty distinctId/);
      expect(port.enqueue).not.toHaveBeenCalled();
    });

    it('given a distinct id that already has a row > then the upsert never resets it to pending', async () => {
      // The port's enqueue only sets fields on insert (the adapter spec and the
      // contract pin that), so "never re-arm an existing row" holds as long as
      // enqueueDeletion asks for nothing but an enqueue.
      port.enqueue.mockResolvedValue({
        distinct_id: 'user-1',
        status: 'suppressed',
      });

      await service.enqueueDeletion({ distinctId: 'user-1' });

      expect(port.enqueue).toHaveBeenCalledTimes(1);
      expect(port.enqueue).toHaveBeenCalledWith({
        distinctId: 'user-1',
        userIdHash: undefined,
        now: expect.any(Date),
      });
      expect(port.suppress).not.toHaveBeenCalled();
      expect(port.markPending).not.toHaveBeenCalled();
      expect(port.markRetry).not.toHaveBeenCalled();
      expect(port.markFailed).not.toHaveBeenCalled();
    });
  });

  describe('suppress', () => {
    it('given a distinct id > then marks it suppressed and stamps completed_at', async () => {
      port.suppress.mockResolvedValue({
        distinct_id: 'user-2',
        status: 'suppressed',
      });

      const result = await service.suppress('user-2', 'manual ops action');

      expect(port.suppress).toHaveBeenCalledWith(
        'user-2',
        expect.any(Date),
        'manual ops action',
      );
      expect(result.status).toBe('suppressed');
    });

    it('given no prior enqueue > then still creates the tombstone (upsert)', async () => {
      port.suppress.mockResolvedValue({
        distinct_id: 'user-3',
        status: 'suppressed',
      });

      await service.suppress('user-3');

      // The port's suppress is the upsert: it creates the row when none exists.
      expect(port.suppress).toHaveBeenCalledWith(
        'user-3',
        expect.any(Date),
        undefined,
      );
    });

    it('given a reason over 1000 characters > then passes only the first 1000', async () => {
      port.suppress.mockResolvedValue({ status: 'suppressed' });

      await service.suppress('user-3', 'x'.repeat(1_500));

      expect(port.suppress.mock.calls[0][2]).toBe('x'.repeat(1_000));
    });

    it('given a blank distinct id > then throws without touching the store', async () => {
      await expect(service.suppress('  ')).rejects.toThrow(
        /non-empty distinctId/,
      );
      expect(port.suppress).not.toHaveBeenCalled();
    });
  });

  describe('isSuppressed', () => {
    it('given a completed or suppressed row > then returns true', async () => {
      port.isSuppressed.mockResolvedValue(true);

      await expect(service.isSuppressed('user-4')).resolves.toBe(true);
      expect(port.isSuppressed).toHaveBeenCalledWith('user-4');
    });

    it('given no matching terminal row > then returns false', async () => {
      port.isSuppressed.mockResolvedValue(false);

      await expect(service.isSuppressed('user-5')).resolves.toBe(false);
    });
  });

  describe('processDue', () => {
    const leasedRow = (overrides: Record<string, unknown> = {}) => ({
      _id: 'row-1',
      distinct_id: 'user-6',
      attempts: 1,
      vendor_job_id: undefined,
      ...overrides,
    });

    it('given legacy cron disabled > then never leases a row', async () => {
      (isLegacyCronEnabled as jest.Mock).mockReturnValue(false);

      await expect(service.processDue()).resolves.toBe(false);
      expect(port.claimNext).not.toHaveBeenCalled();
    });

    it('given missing PostHog credentials > then never leases a row', async () => {
      delete process.env.POSTHOG_PERSONAL_API_KEY;

      await expect(service.processDue()).resolves.toBe(false);
      expect(port.claimNext).not.toHaveBeenCalled();
    });

    // The unconfigured skip used to be entirely silent, which is the worst
    // shape for a PDPA claim: erasure rows queue forever while every log stays
    // clean, so "deletion removes the PostHog person" reads true and is not.
    it('given missing credentials AND queued rows > then warns once, without consuming them', async () => {
      const warn = jest
        .spyOn(require('@nestjs/common').Logger.prototype, 'warn')
        .mockImplementation(() => undefined);
      delete process.env.POSTHOG_PERSONAL_API_KEY;
      port.countQueued.mockResolvedValue(3);

      await expect(service.processDue()).resolves.toBe(false);
      await expect(service.processDue()).resolves.toBe(false);

      expect(warn).toHaveBeenCalledTimes(1);
      expect(warn.mock.calls[0][0]).toMatch(/3 PostHog person-deletion row/);
      expect(warn.mock.calls[0][0]).toMatch(/POSTHOG_PERSONAL_API_KEY/);
      // Preserved, not consumed: no lease, no attempts increment, so they still
      // drain retroactively once the key is bound.
      expect(port.claimNext).not.toHaveBeenCalled();
    });

    it('given missing credentials and an empty queue > then stays quiet', async () => {
      const warn = jest
        .spyOn(require('@nestjs/common').Logger.prototype, 'warn')
        .mockImplementation(() => undefined);
      delete process.env.POSTHOG_PERSONAL_API_KEY;
      port.countQueued.mockResolvedValue(0);

      await expect(service.processDue()).resolves.toBe(false);

      expect(warn).not.toHaveBeenCalled();
    });

    // An observability count must never be able to break the drain path.
    it('given the pending-count query throws > then still returns false quietly', async () => {
      jest
        .spyOn(require('@nestjs/common').Logger.prototype, 'warn')
        .mockImplementation(() => undefined);
      delete process.env.POSTHOG_PERSONAL_API_KEY;
      port.countQueued.mockRejectedValue(new Error('mongo down'));

      await expect(service.processDue()).resolves.toBe(false);
    });

    it('given no due row > then returns false', async () => {
      port.claimNext.mockResolvedValue(null);

      await expect(service.processDue()).resolves.toBe(false);
    });

    it('given a due row > then claims it with a fresh token, the caller now and a 60 s lease', async () => {
      port.claimNext.mockResolvedValue(null);
      const now = new Date('2026-11-16T12:00:00.000Z');

      await service.processDue(now);
      await service.processDue(now);

      const [first] = port.claimNext.mock.calls[0];
      const [second] = port.claimNext.mock.calls[1];
      expect(first).toEqual({
        leaseToken: expect.any(String),
        now,
        leaseExpiresAt: new Date('2026-11-16T12:01:00.000Z'),
      });
      expect(second.leaseToken).not.toBe(first.leaseToken);
    });

    it('given a fresh pending row > then fires bulk_delete and reschedules a status poll', async () => {
      port.claimNext.mockResolvedValue(leasedRow());
      fetchMock.mockResolvedValue({ ok: true, status: 200 });

      await expect(service.processDue()).resolves.toBe(true);

      expect(fetchMock).toHaveBeenCalledWith(
        'https://us.posthog.com/api/projects/214303/persons/bulk_delete/',
        expect.objectContaining({
          method: 'POST',
          headers: expect.objectContaining({
            Authorization: 'Bearer phx_test_secret',
          }),
        }),
      );
      const body = JSON.parse(fetchMock.mock.calls[0][1].body as string);
      expect(body).toEqual({
        distinct_ids: ['user-6'],
        delete_events: true,
      });
      // Not yet confirmed — rescheduled as pending, never marked suppressed.
      expect(port.recordVendorJob).toHaveBeenCalledWith(
        'row-1',
        expect.stringContaining('requested:'),
      );
      expect(port.markPending).toHaveBeenCalledWith(
        'row-1',
        expect.any(String),
        expect.any(Date),
      );
      expect(port.suppress).not.toHaveBeenCalled();
    });

    it('given a row claimed with a token > then every later write presents that same token', async () => {
      port.claimNext.mockResolvedValue(leasedRow());
      fetchMock.mockResolvedValue({ ok: true, status: 200 });

      await service.processDue();

      const token = port.claimNext.mock.calls[0][0].leaseToken;
      expect(port.markPending.mock.calls[0][1]).toBe(token);
    });

    it('given a reschedule after an unconfirmed poll > then available_at is now plus the backoff for the attempt count', async () => {
      const now = new Date('2026-11-16T12:00:00.000Z');
      fetchMock.mockResolvedValue({ ok: true, status: 200 });
      for (const [attempts, backoffMs] of [
        [1, 30_000],
        [2, 60_000],
        [5, 480_000],
        [9, 7_680_000],
        // The exponent stops at 8, so the 6 h cap is never reached.
        [40, 7_680_000],
      ]) {
        port.markPending.mockClear();
        port.claimNext.mockResolvedValue(leasedRow({ attempts }));
        await service.processDue(now);
        expect(port.markPending.mock.calls[0][2]).toEqual(
          new Date(now.getTime() + backoffMs),
        );
      }
    });

    it('given a row already requested from the vendor > then polls deletion_status and suppresses once cleared', async () => {
      port.claimNext.mockResolvedValue(
        leasedRow({ vendor_job_id: 'requested:2026-07-01T00:00:00.000Z' }),
      );
      fetchMock.mockResolvedValue({
        ok: true,
        status: 200,
        json: jest.fn().mockResolvedValue({ results: [] }),
      });

      await expect(service.processDue()).resolves.toBe(true);

      expect(fetchMock).toHaveBeenCalledWith(
        'https://us.posthog.com/api/projects/214303/persons/deletion_status/',
        expect.objectContaining({
          headers: { Authorization: 'Bearer phx_test_secret' },
        }),
      );
      // The terminal step: suppress, with no reason, after the lease.
      expect(port.suppress).toHaveBeenCalledWith(
        'user-6',
        expect.any(Date),
        undefined,
      );
      expect(port.markPending).not.toHaveBeenCalled();
    });

    it('given deletion_status still lists the distinct id > then stays pending for another poll', async () => {
      port.claimNext.mockResolvedValueOnce(
        leasedRow({ vendor_job_id: 'requested:2026-07-01T00:00:00.000Z' }),
      );
      fetchMock.mockResolvedValue({
        ok: true,
        status: 200,
        json: jest
          .fn()
          .mockResolvedValue({ results: [{ distinct_ids: ['user-6'] }] }),
      });

      await expect(service.processDue()).resolves.toBe(true);

      expect(port.markPending).toHaveBeenCalledWith(
        'row-1',
        expect.any(String),
        expect.any(Date),
      );
      // Only the lease. suppress() was never reached.
      expect(port.claimNext).toHaveBeenCalledTimes(1);
      expect(port.suppress).not.toHaveBeenCalled();
    });

    it('given the vendor call fails below max attempts > then backs off but stays retryable', async () => {
      port.claimNext.mockResolvedValue(leasedRow({ attempts: 2 }));
      fetchMock.mockResolvedValue({ ok: false, status: 500 });
      const now = new Date('2026-11-16T12:00:00.000Z');

      await expect(service.processDue(now)).resolves.toBe(true);

      expect(port.markRetry).toHaveBeenCalledWith('row-1', expect.any(String), {
        availableAt: new Date(now.getTime() + 60_000),
        message: expect.stringContaining('HTTP 500'),
      });
      // Never leaks the personal API key into the persisted error.
      const [, , retry] = port.markRetry.mock.calls[0];
      expect(retry.message).not.toContain('phx_test_secret');
      expect(port.markFailed).not.toHaveBeenCalled();
    });

    it('given the vendor call fails at max attempts > then marks failed instead of retrying forever', async () => {
      port.claimNext.mockResolvedValue(leasedRow({ attempts: 8 }));
      fetchMock.mockResolvedValue({ ok: false, status: 500 });

      await expect(service.processDue()).resolves.toBe(true);

      expect(port.markFailed).toHaveBeenCalledWith(
        'row-1',
        expect.any(String),
        expect.stringContaining('HTTP 500'),
      );
      expect(port.markRetry).not.toHaveBeenCalled();
    });

    it('given a failure with a long message > then persists only its first 1000 characters', async () => {
      port.claimNext.mockResolvedValue(leasedRow({ attempts: 2 }));
      fetchMock.mockRejectedValue(new Error('x'.repeat(1_500)));

      await service.processDue();

      expect(port.markRetry.mock.calls[0][2].message).toBe('x'.repeat(1_000));
    });
  });
});
