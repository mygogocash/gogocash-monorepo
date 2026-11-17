import { MongoTrackingTapDropCountAdapter } from './tracking-tap-drop-count.mongo.adapter';

/**
 * #6398 Part 1: the exact command the drop count port sends, through the tap
 * model's connection. The real-MongoDB behaviour is the contract's
 * (`tracking-tap-drop-count.port.contract.mongo.spec.ts`).
 */
describe('MongoTrackingTapDropCountAdapter (#6398)', () => {
  it('adds to the day by upsert on the day key, and stamps it with the given time', async () => {
    const updateOne = jest.fn().mockResolvedValue({});
    const collection = jest.fn(() => ({ updateOne }));
    const at = new Date('2026-11-15T05:00:00.000Z');
    await new MongoTrackingTapDropCountAdapter({
      db: { collection },
    } as never).addToDay('2026-11-15', 25, at);
    expect(collection).toHaveBeenCalledWith('tracking_tap_drop_counts');
    expect(updateOne).toHaveBeenCalledTimes(1);
    expect(updateOne.mock.calls[0]).toEqual([
      { _id: '2026-11-15' },
      { $inc: { count: 25 }, $set: { updated_at: at } },
      { upsert: true },
    ]);
  });

  it('lets a store failure out', async () => {
    const adapter = new MongoTrackingTapDropCountAdapter({
      db: {
        collection: () => ({
          updateOne: jest.fn().mockRejectedValue(new Error('mongo down')),
        }),
      },
    } as never);
    await expect(adapter.addToDay('2026-11-15', 1, new Date())).rejects.toThrow(
      'mongo down',
    );
  });
});
