import { AnalyticsOutboxConsumerService } from './analytics-outbox-consumer.service';
import { MongoAnalyticsOutboxAdapter } from './analytics-outbox.mongo.adapter';
import { outboxEventUuid } from './outbox-event-uuid';

jest.mock('src/common/legacy-cron-gate', () => ({
  isLegacyCronEnabled: jest.fn(() => true),
}));

import { isLegacyCronEnabled } from 'src/common/legacy-cron-gate';

function buildModel() {
  return {
    findOneAndUpdate: jest.fn(),
    updateOne: jest.fn().mockResolvedValue({ matchedCount: 1 }),
  };
}

function buildOutboxService() {
  return { pruneDelivered: jest.fn().mockResolvedValue(0) };
}

describe('AnalyticsOutboxConsumerService', () => {
  const ORIGINAL_ENV = process.env;
  let model: ReturnType<typeof buildModel>;
  let outbox: ReturnType<typeof buildOutboxService>;
  let service: AnalyticsOutboxConsumerService;
  let fetchMock: jest.Mock;

  beforeEach(() => {
    jest.clearAllMocks();
    process.env = { ...ORIGINAL_ENV };
    process.env.POSTHOG_KEY = 'phc_test_key';
    process.env.POSTHOG_HOST = 'https://us.i.posthog.com';
    (isLegacyCronEnabled as jest.Mock).mockReturnValue(true);
    model = buildModel();
    outbox = buildOutboxService();
    service = new AnalyticsOutboxConsumerService(
      new MongoAnalyticsOutboxAdapter(model as never),
      outbox as never,
    );
    fetchMock = jest.fn();
    global.fetch = fetchMock as unknown as typeof fetch;
    jest
      .spyOn(require('@nestjs/common').Logger.prototype, 'error')
      .mockImplementation(() => undefined);
  });

  afterAll(() => {
    process.env = ORIGINAL_ENV;
  });

  // The model hands back a hydrated document, which the adapter turns plain
  // with `toObject`: the stand-in row has the same method.
  const leasedRow = (overrides: Record<string, unknown> = {}) => {
    const fields = {
      _id: 'row-1',
      event_name: 'withdraw_requested',
      distinct_id: 'user-1',
      payload: { withdraw_method: 'bank_transfer', amount_band: '1k-5k' },
      occurred_at: new Date('2026-07-01T00:00:00.000Z'),
      attempts: 1,
      ...overrides,
    };
    return Object.defineProperty(fields, 'toObject', {
      value: () => ({ ...fields }),
    });
  };

  describe('drainOne', () => {
    it('given no POSTHOG_KEY > then never leases a row', async () => {
      delete process.env.POSTHOG_KEY;

      await expect(service.drainOne()).resolves.toBe(false);
      expect(model.findOneAndUpdate).not.toHaveBeenCalled();
    });

    it('given no due row > then returns false', async () => {
      model.findOneAndUpdate.mockResolvedValue(null);

      await expect(service.drainOne()).resolves.toBe(false);
    });

    it('given a due row and a healthy PostHog capture endpoint > then delivers and marks completed', async () => {
      model.findOneAndUpdate.mockResolvedValue(leasedRow());
      fetchMock.mockResolvedValue({ ok: true, status: 200 });

      await expect(service.drainOne()).resolves.toBe(true);

      expect(fetchMock).toHaveBeenCalledWith(
        'https://us.i.posthog.com/i/v0/e/',
        expect.objectContaining({ method: 'POST' }),
      );
      const body = JSON.parse(fetchMock.mock.calls[0][1].body as string);
      expect(body).toEqual({
        api_key: 'phc_test_key',
        event: 'withdraw_requested',
        distinct_id: 'user-1',
        properties: { withdraw_method: 'bank_transfer', amount_band: '1k-5k' },
        timestamp: '2026-07-01T00:00:00.000Z',
        uuid: outboxEventUuid({
          _id: 'row-1' as never,
          source_type: undefined,
          source_event_id: undefined,
        }),
      });
      expect(model.updateOne).toHaveBeenCalledWith(
        { _id: 'row-1', lease_token: expect.any(String) },
        expect.objectContaining({
          $set: expect.objectContaining({ status: 'completed' }),
        }),
      );
    });

    it('given a 429 rate limit on the first attempt then a 200 on a later attempt > then it eventually delivers (chaos)', async () => {
      // Attempt 1: rate limited — must be retried, not dropped.
      model.findOneAndUpdate.mockResolvedValueOnce(leasedRow({ attempts: 1 }));
      fetchMock.mockResolvedValueOnce({ ok: false, status: 429 });

      await expect(service.drainOne()).resolves.toBe(true);
      expect(model.updateOne).toHaveBeenCalledWith(
        { _id: 'row-1', lease_token: expect.any(String) },
        expect.objectContaining({
          $set: expect.objectContaining({
            status: 'retryable',
            error_class: 'rate_limited',
          }),
        }),
      );

      // Attempt 2 (simulating the row becoming available again after backoff): succeeds.
      jest.clearAllMocks();
      model.findOneAndUpdate.mockResolvedValueOnce(leasedRow({ attempts: 2 }));
      fetchMock.mockResolvedValueOnce({ ok: true, status: 200 });

      await expect(service.drainOne()).resolves.toBe(true);
      expect(model.updateOne).toHaveBeenCalledWith(
        { _id: 'row-1', lease_token: expect.any(String) },
        expect.objectContaining({
          $set: expect.objectContaining({ status: 'completed' }),
        }),
      );
    });

    it('given a persistent 500 across MAX_ATTEMPTS > then quarantines instead of retrying forever', async () => {
      model.findOneAndUpdate.mockResolvedValue(leasedRow({ attempts: 10 }));
      fetchMock.mockResolvedValue({ ok: false, status: 500 });

      await expect(service.drainOne()).resolves.toBe(true);

      expect(model.updateOne).toHaveBeenCalledWith(
        { _id: 'row-1', lease_token: expect.any(String) },
        expect.objectContaining({
          $set: expect.objectContaining({
            status: 'quarantined',
            error_class: 'server_error',
          }),
        }),
      );
    });

    it('given a non-retryable 400 > then quarantines immediately without waiting for MAX_ATTEMPTS', async () => {
      model.findOneAndUpdate.mockResolvedValue(leasedRow({ attempts: 1 }));
      fetchMock.mockResolvedValue({ ok: false, status: 400 });

      await expect(service.drainOne()).resolves.toBe(true);

      expect(model.updateOne).toHaveBeenCalledWith(
        { _id: 'row-1', lease_token: expect.any(String) },
        expect.objectContaining({
          $set: expect.objectContaining({
            status: 'quarantined',
            error_class: 'client_error',
          }),
        }),
      );
    });

    it('given a fetch timeout > then retries as a timeout, not a permanent failure', async () => {
      model.findOneAndUpdate.mockResolvedValue(leasedRow({ attempts: 1 }));
      const abortError = new Error('The operation was aborted');
      abortError.name = 'TimeoutError';
      fetchMock.mockRejectedValue(abortError);

      await expect(service.drainOne()).resolves.toBe(true);

      expect(model.updateOne).toHaveBeenCalledWith(
        { _id: 'row-1', lease_token: expect.any(String) },
        expect.objectContaining({
          $set: expect.objectContaining({
            status: 'retryable',
            error_class: 'timeout',
          }),
        }),
      );
    });

    it('given a retried delivery after lease expiry > then sends the identical deterministic uuid, timestamp, and distinct_id', async () => {
      const rowData = {
        _id: 'row-1',
        source_type: 'withdraw',
        source_event_id: 'wd-99',
        attempts: 1,
      };
      model.findOneAndUpdate
        .mockResolvedValueOnce(leasedRow(rowData))
        .mockResolvedValueOnce(leasedRow({ ...rowData, attempts: 2 }));
      fetchMock
        .mockResolvedValueOnce({ ok: false, status: 500 })
        .mockResolvedValueOnce({ ok: true, status: 200 });

      await service.drainOne();
      await service.drainOne();

      const first = JSON.parse(fetchMock.mock.calls[0][1].body as string);
      const second = JSON.parse(fetchMock.mock.calls[1][1].body as string);
      expect(first.uuid).toBe(second.uuid);
      expect(first.timestamp).toBe(second.timestamp);
      expect(first.distinct_id).toBe(second.distinct_id);
    });

    it('given markCompleted, markRetryable, or markQuarantined returns lost (stale lease) > then warns and returns false so the drain loop stops', async () => {
      const warn = jest
        .spyOn(require('@nestjs/common').Logger.prototype, 'warn')
        .mockImplementation(() => undefined);
      model.updateOne.mockResolvedValue({ matchedCount: 0 });

      model.findOneAndUpdate.mockResolvedValueOnce(leasedRow());
      fetchMock.mockResolvedValueOnce({ ok: true, status: 200 });
      await expect(service.drainOne()).resolves.toBe(false);

      model.findOneAndUpdate.mockResolvedValueOnce(leasedRow({ attempts: 1 }));
      fetchMock.mockResolvedValueOnce({ ok: false, status: 500 });
      await expect(service.drainOne()).resolves.toBe(false);

      model.findOneAndUpdate.mockResolvedValueOnce(leasedRow({ attempts: 10 }));
      fetchMock.mockResolvedValueOnce({ ok: false, status: 400 });
      await expect(service.drainOne()).resolves.toBe(false);

      expect(warn).toHaveBeenCalledTimes(3);
    });
  });

  describe('scheduledDrain', () => {
    it('given legacy cron disabled > then never touches the model', async () => {
      (isLegacyCronEnabled as jest.Mock).mockReturnValue(false);

      await service.scheduledDrain();

      expect(model.findOneAndUpdate).not.toHaveBeenCalled();
      expect(outbox.pruneDelivered).not.toHaveBeenCalled();
    });

    it('given cron enabled and nothing due > then still prunes delivered rows', async () => {
      model.findOneAndUpdate.mockResolvedValue(null);

      await service.scheduledDrain();

      expect(outbox.pruneDelivered).toHaveBeenCalledWith(expect.any(Date));
    });
  });
});
