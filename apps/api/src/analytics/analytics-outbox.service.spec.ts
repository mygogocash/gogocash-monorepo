import type { AnalyticsOutboxPort } from './analytics-outbox.port';
import { AnalyticsOutboxService } from './analytics-outbox.service';

function buildPort() {
  return {
    enqueue: jest.fn(),
    deleteDeliveredUpTo: jest.fn().mockResolvedValue(0),
  };
}

describe('AnalyticsOutboxService', () => {
  let port: ReturnType<typeof buildPort>;
  let service: AnalyticsOutboxService;

  beforeEach(() => {
    port = buildPort();
    service = new AnalyticsOutboxService(
      port as unknown as AnalyticsOutboxPort,
    );
  });

  describe('enqueueMoneyEvent', () => {
    const input = {
      insertId: 'conversion:abc123',
      eventName: 'conversion_recorded' as const,
      distinctId: 'user-1',
      payload: { source: 'involve', status: 'confirmed' },
      occurredAt: new Date('2026-07-01T00:00:00.000Z'),
    };

    it('given a fresh insertId > then enqueues a row keyed on (analytics_money_event, insertId) with the fields given', async () => {
      port.enqueue.mockResolvedValue({
        source_event_id: 'conversion:abc123',
        status: 'pending',
      });

      const result = await service.enqueueMoneyEvent(input);

      expect(port.enqueue).toHaveBeenCalledWith({
        sourceType: 'analytics_money_event',
        sourceEventId: 'conversion:abc123',
        eventName: 'conversion_recorded',
        distinctId: 'user-1',
        payload: input.payload,
        occurredAt: input.occurredAt,
        availableAt: expect.any(Date),
      });
      expect(result.status).toBe('pending');
    });

    it('takes available_at from the application clock at the call', async () => {
      jest.useFakeTimers().setSystemTime(new Date('2026-08-01T10:00:00.000Z'));
      try {
        port.enqueue.mockResolvedValue({ status: 'pending' });
        await service.enqueueMoneyEvent(input);
        expect(port.enqueue.mock.calls[0][0].availableAt).toEqual(
          new Date('2026-08-01T10:00:00.000Z'),
        );
      } finally {
        jest.useRealTimers();
      }
    });

    it('given the same insertId enqueued twice > then both calls pass the identical key to the port', async () => {
      port.enqueue.mockResolvedValue({
        source_event_id: 'conversion:abc123',
        status: 'pending',
      });

      await service.enqueueMoneyEvent(input);
      await service.enqueueMoneyEvent(input);

      expect(port.enqueue).toHaveBeenCalledTimes(2);
      const [first] = port.enqueue.mock.calls[0];
      const [second] = port.enqueue.mock.calls[1];
      expect(first.sourceType).toBe(second.sourceType);
      expect(first.sourceEventId).toBe(second.sourceEventId);
    });

    it('given an insertId with surrounding spaces > then passes the trimmed id', async () => {
      port.enqueue.mockResolvedValue({ status: 'pending' });

      await service.enqueueMoneyEvent({
        ...input,
        insertId: '  conversion:abc123 \n',
      });

      expect(port.enqueue.mock.calls[0][0].sourceEventId).toBe(
        'conversion:abc123',
      );
    });

    it('given a blank insertId > then throws instead of silently enqueueing an undeduplicated row', async () => {
      await expect(
        service.enqueueMoneyEvent({ ...input, insertId: '  ' }),
      ).rejects.toThrow(/non-empty insertId/);
      expect(port.enqueue).not.toHaveBeenCalled();
    });

    it('lets a store failure out', async () => {
      const failure = new Error('store down');
      port.enqueue.mockRejectedValue(failure);
      await expect(service.enqueueMoneyEvent(input)).rejects.toBe(failure);
    });
  });

  describe('pruneDelivered', () => {
    it('given a cutoff > then asks the port to delete the delivered rows up to it and answers the count', async () => {
      const cutoff = new Date('2026-06-01T00:00:00.000Z');
      port.deleteDeliveredUpTo.mockResolvedValue(4);

      const deleted = await service.pruneDelivered(cutoff);

      expect(port.deleteDeliveredUpTo).toHaveBeenCalledWith(cutoff);
      expect(deleted).toBe(4);
    });
  });

  describe('reconcileMissingRows', () => {
    it('stays a stub that scans and enqueues nothing', async () => {
      await expect(service.reconcileMissingRows()).resolves.toEqual({
        scanned: 0,
        enqueued: 0,
      });
      expect(port.enqueue).not.toHaveBeenCalled();
    });
  });
});
