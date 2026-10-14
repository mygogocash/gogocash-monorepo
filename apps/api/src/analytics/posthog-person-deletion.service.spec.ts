import { actorKeyForUserId } from './actor-key';
import {
  PosthogPersonDeletionService,
  resolvePostHogApiHost,
} from './posthog-person-deletion.service';

jest.mock('src/common/legacy-cron-gate', () => ({
  isLegacyCronEnabled: jest.fn(() => true),
  isLegacyCronJobEnabled: jest.fn(() => true),
}));

import {
  isLegacyCronEnabled,
  isLegacyCronJobEnabled,
} from 'src/common/legacy-cron-gate';

function buildModel() {
  const findOneAndUpdate = jest.fn();
  const findOne = jest.fn();
  const updateOne = jest.fn().mockResolvedValue({ matchedCount: 1 });
  const countDocuments = jest.fn().mockResolvedValue(0);
  return {
    findOneAndUpdate,
    findOne,
    updateOne,
    countDocuments,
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
  let model: ReturnType<typeof buildModel>;
  let service: PosthogPersonDeletionService;
  let fetchMock: jest.Mock;

  beforeEach(() => {
    jest.clearAllMocks();
    process.env = { ...ORIGINAL_ENV };
    process.env.POSTHOG_PERSONAL_API_KEY = 'phx_test_secret';
    process.env.POSTHOG_PROJECT_ID = '214303';
    process.env.POSTHOG_HOST = 'https://us.i.posthog.com';
    (isLegacyCronEnabled as jest.Mock).mockReturnValue(true);
    (isLegacyCronJobEnabled as jest.Mock).mockReturnValue(true);
    model = buildModel();
    service = new PosthogPersonDeletionService(model as never);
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
      model.findOneAndUpdate.mockResolvedValue({
        distinct_id: 'user-1',
        status: 'pending',
      });

      const result = await service.enqueueDeletion({
        distinctId: 'user-1',
        userId: 'user-1',
      });

      expect(model.findOneAndUpdate).toHaveBeenCalledWith(
        { distinct_id: 'user-1' },
        expect.objectContaining({
          $setOnInsert: expect.objectContaining({
            distinct_id: 'user-1',
            user_id_hash: actorKeyForUserId('user-1'),
            status: 'pending',
            attempts: 0,
          }),
        }),
        { upsert: true, returnDocument: 'after' },
      );
      expect(result.status).toBe('pending');
    });

    it('given an empty distinct id > then throws instead of enqueueing an opaque row', async () => {
      await expect(
        service.enqueueDeletion({ distinctId: '   ' }),
      ).rejects.toThrow(/non-empty distinctId/);
      expect(model.findOneAndUpdate).not.toHaveBeenCalled();
    });

    it('given a distinct id that already has a row > then the upsert never resets it to pending', async () => {
      // $setOnInsert only fires when the document is newly created — Mongo
      // itself enforces "never re-arm an existing row", this test documents
      // that no $set of status is ever issued by enqueueDeletion.
      model.findOneAndUpdate.mockResolvedValue({
        distinct_id: 'user-1',
        status: 'suppressed',
      });

      await service.enqueueDeletion({ distinctId: 'user-1' });

      const [, update] = model.findOneAndUpdate.mock.calls[0];
      expect(Object.keys(update)).toEqual(['$setOnInsert']);
    });
  });

  describe('suppress', () => {
    it('given a distinct id > then marks it suppressed and stamps completed_at', async () => {
      model.findOneAndUpdate.mockResolvedValue({
        distinct_id: 'user-2',
        status: 'suppressed',
      });

      const result = await service.suppress('user-2', 'manual ops action');

      expect(model.findOneAndUpdate).toHaveBeenCalledWith(
        { distinct_id: 'user-2' },
        expect.objectContaining({
          $set: expect.objectContaining({
            status: 'suppressed',
            completed_at: expect.any(Date),
            last_error: 'manual ops action',
          }),
        }),
        { upsert: true, returnDocument: 'after' },
      );
      expect(result.status).toBe('suppressed');
    });

    it('given no prior enqueue > then still creates the tombstone (upsert)', async () => {
      model.findOneAndUpdate.mockResolvedValue({
        distinct_id: 'user-3',
        status: 'suppressed',
      });

      await service.suppress('user-3');

      const [, update] = model.findOneAndUpdate.mock.calls[0];
      expect(update.$setOnInsert.distinct_id).toBe('user-3');
    });
  });

  describe('isSuppressed', () => {
    it('given a completed or suppressed row > then returns true', async () => {
      model.findOne.mockReturnValue({
        lean: jest.fn().mockResolvedValue({ status: 'suppressed' }),
      });

      await expect(service.isSuppressed('user-4')).resolves.toBe(true);
      expect(model.findOne).toHaveBeenCalledWith({
        distinct_id: 'user-4',
        status: { $in: ['completed', 'suppressed'] },
      });
    });

    it('given no matching terminal row > then returns false', async () => {
      model.findOne.mockReturnValue({
        lean: jest.fn().mockResolvedValue(null),
      });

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
      expect(model.findOneAndUpdate).not.toHaveBeenCalled();
    });

    it('given missing PostHog credentials > then never leases a row', async () => {
      delete process.env.POSTHOG_PERSONAL_API_KEY;

      await expect(service.processDue()).resolves.toBe(false);
      expect(model.findOneAndUpdate).not.toHaveBeenCalled();
    });

    // The unconfigured skip used to be entirely silent, which is the worst
    // shape for a PDPA claim: erasure rows queue forever while every log stays
    // clean, so "deletion removes the PostHog person" reads true and is not.
    it('given missing credentials AND queued rows > then warns once, without consuming them', async () => {
      const warn = jest
        .spyOn(require('@nestjs/common').Logger.prototype, 'warn')
        .mockImplementation(() => undefined);
      delete process.env.POSTHOG_PERSONAL_API_KEY;
      model.countDocuments.mockResolvedValue(3);

      await expect(service.processDue()).resolves.toBe(false);
      await expect(service.processDue()).resolves.toBe(false);

      expect(warn).toHaveBeenCalledTimes(1);
      expect(warn.mock.calls[0][0]).toMatch(/3 PostHog person-deletion row/);
      expect(warn.mock.calls[0][0]).toMatch(/POSTHOG_PERSONAL_API_KEY/);
      // Preserved, not consumed: no lease, no attempts increment, so they still
      // drain retroactively once the key is bound.
      expect(model.findOneAndUpdate).not.toHaveBeenCalled();
    });

    it('given missing credentials and an empty queue > then stays quiet', async () => {
      const warn = jest
        .spyOn(require('@nestjs/common').Logger.prototype, 'warn')
        .mockImplementation(() => undefined);
      delete process.env.POSTHOG_PERSONAL_API_KEY;
      model.countDocuments.mockResolvedValue(0);

      await expect(service.processDue()).resolves.toBe(false);

      expect(warn).not.toHaveBeenCalled();
    });

    // An observability count must never be able to break the drain path.
    it('given the pending-count query throws > then still returns false quietly', async () => {
      jest
        .spyOn(require('@nestjs/common').Logger.prototype, 'warn')
        .mockImplementation(() => undefined);
      delete process.env.POSTHOG_PERSONAL_API_KEY;
      model.countDocuments.mockRejectedValue(new Error('mongo down'));

      await expect(service.processDue()).resolves.toBe(false);
    });

    it('given no due row > then returns false', async () => {
      model.findOneAndUpdate.mockResolvedValue(null);

      await expect(service.processDue()).resolves.toBe(false);
    });

    it('given a fresh pending row > then fires bulk_delete and reschedules a status poll', async () => {
      model.findOneAndUpdate.mockResolvedValue(leasedRow());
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
      expect(model.updateOne).toHaveBeenCalledWith(
        { _id: 'row-1' },
        expect.objectContaining({
          $set: expect.objectContaining({
            vendor_job_id: expect.stringContaining('requested:'),
          }),
        }),
      );
      expect(model.updateOne).toHaveBeenCalledWith(
        { _id: 'row-1', lease_token: expect.any(String) },
        expect.objectContaining({
          $set: expect.objectContaining({ status: 'pending' }),
        }),
      );
    });

    it('given a row already requested from the vendor > then polls deletion_status and suppresses once cleared', async () => {
      model.findOneAndUpdate.mockResolvedValue(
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
      // suppress() upserts via findOneAndUpdate — second call after the lease.
      expect(model.findOneAndUpdate).toHaveBeenCalledWith(
        { distinct_id: 'user-6' },
        expect.objectContaining({
          $set: expect.objectContaining({ status: 'suppressed' }),
        }),
        { upsert: true, returnDocument: 'after' },
      );
    });

    it('given deletion_status still lists the distinct id > then stays pending for another poll', async () => {
      model.findOneAndUpdate.mockResolvedValueOnce(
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

      expect(model.updateOne).toHaveBeenCalledWith(
        { _id: 'row-1', lease_token: expect.any(String) },
        expect.objectContaining({
          $set: expect.objectContaining({ status: 'pending' }),
        }),
      );
      // Only ONE findOneAndUpdate — the lease. suppress() was never reached.
      expect(model.findOneAndUpdate).toHaveBeenCalledTimes(1);
    });

    it('given the vendor call fails below max attempts > then backs off but stays retryable', async () => {
      model.findOneAndUpdate.mockResolvedValue(leasedRow({ attempts: 2 }));
      fetchMock.mockResolvedValue({ ok: false, status: 500 });

      await expect(service.processDue()).resolves.toBe(true);

      expect(model.updateOne).toHaveBeenCalledWith(
        { _id: 'row-1', lease_token: expect.any(String) },
        expect.objectContaining({
          $set: expect.objectContaining({
            status: 'pending',
            last_error: expect.stringContaining('HTTP 500'),
          }),
        }),
      );
      // Never leaks the personal API key into the persisted error.
      const [, update] = model.updateOne.mock.calls[0];
      expect(update.$set.last_error).not.toContain('phx_test_secret');
    });

    it('given the vendor call fails at max attempts > then marks failed instead of retrying forever', async () => {
      model.findOneAndUpdate.mockResolvedValue(leasedRow({ attempts: 8 }));
      fetchMock.mockResolvedValue({ ok: false, status: 500 });

      await expect(service.processDue()).resolves.toBe(true);

      expect(model.updateOne).toHaveBeenCalledWith(
        { _id: 'row-1', lease_token: expect.any(String) },
        expect.objectContaining({
          $set: expect.objectContaining({ status: 'failed' }),
        }),
      );
    });
  });
});
