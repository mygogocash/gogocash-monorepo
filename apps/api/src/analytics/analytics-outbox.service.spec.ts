import { AnalyticsOutboxService } from './analytics-outbox.service';

function buildModel() {
  return {
    findOneAndUpdate: jest.fn(),
    deleteMany: jest.fn().mockResolvedValue({ deletedCount: 0 }),
  };
}

describe('AnalyticsOutboxService', () => {
  let model: ReturnType<typeof buildModel>;
  let service: AnalyticsOutboxService;

  beforeEach(() => {
    model = buildModel();
    service = new AnalyticsOutboxService(model as never);
  });

  describe('enqueueMoneyEvent', () => {
    const input = {
      insertId: 'conversion:abc123',
      eventName: 'conversion_recorded' as const,
      distinctId: 'user-1',
      payload: { source: 'involve', status: 'confirmed' },
      occurredAt: new Date('2026-07-01T00:00:00.000Z'),
    };

    it('given a fresh insertId > then upserts a pending row keyed on (source_type, source_event_id)', async () => {
      model.findOneAndUpdate.mockResolvedValue({
        source_event_id: 'conversion:abc123',
        status: 'pending',
      });

      const result = await service.enqueueMoneyEvent(input);

      expect(model.findOneAndUpdate).toHaveBeenCalledWith(
        {
          source_type: 'analytics_money_event',
          source_event_id: 'conversion:abc123',
        },
        expect.objectContaining({
          $setOnInsert: expect.objectContaining({
            source_type: 'analytics_money_event',
            source_event_id: 'conversion:abc123',
            event_name: 'conversion_recorded',
            distinct_id: 'user-1',
            payload: input.payload,
            occurred_at: input.occurredAt,
            status: 'pending',
            attempts: 0,
          }),
        }),
        { upsert: true, returnDocument: 'after' },
      );
      expect(result.status).toBe('pending');
    });

    it('given the same insertId enqueued twice > then the second call is the identical upsert (one row, not two)', async () => {
      model.findOneAndUpdate.mockResolvedValue({
        source_event_id: 'conversion:abc123',
        status: 'pending',
      });

      await service.enqueueMoneyEvent(input);
      await service.enqueueMoneyEvent(input);

      expect(model.findOneAndUpdate).toHaveBeenCalledTimes(2);
      const [firstFilter] = model.findOneAndUpdate.mock.calls[0];
      const [secondFilter] = model.findOneAndUpdate.mock.calls[1];
      expect(firstFilter).toEqual(secondFilter);
    });

    it('given a blank insertId > then throws instead of silently enqueueing an undeduplicated row', async () => {
      await expect(
        service.enqueueMoneyEvent({ ...input, insertId: '  ' }),
      ).rejects.toThrow(/non-empty insertId/);
      expect(model.findOneAndUpdate).not.toHaveBeenCalled();
    });
  });

  describe('pruneDelivered', () => {
    it('given a cutoff > then deletes completed rows delivered before it', async () => {
      const cutoff = new Date('2026-06-01T00:00:00.000Z');

      const deleted = await service.pruneDelivered(cutoff);

      expect(model.deleteMany).toHaveBeenCalledWith({
        status: 'completed',
        delivered_at: { $lte: cutoff },
      });
      expect(deleted).toBe(0);
    });
  });
});
