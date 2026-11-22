import { Types } from 'mongoose';

import { MongoInvolveTrackingLivenessAdapter } from './involve-tracking-liveness.mongo.adapter';

describe('MongoInvolveTrackingLivenessAdapter', () => {
  it('listHealthPage sends the same aggregation stages as main', async () => {
    const aggregate = jest
      .fn()
      .mockReturnValue({ exec: () => Promise.resolve([]) });
    const adapter = new MongoInvolveTrackingLivenessAdapter(
      { countDocuments: jest.fn(), aggregate } as never,
      {} as never,
    );
    await adapter.listHealthPage({ source: 'involve' }, 2, 25);
    expect(aggregate).toHaveBeenCalledWith(
      expect.arrayContaining([
        { $match: { source: 'involve' } },
        expect.objectContaining({ $addFields: expect.any(Object) }),
        { $sort: { _hop_rank: 1, tracking_hop_probed_at: -1 } },
        { $skip: 25 },
        { $limit: 25 },
      ]),
    );
  });

  it('claimNextQueuedRun uses findOneAndUpdate on queued rows', async () => {
    const findOneAndUpdate = jest
      .fn()
      .mockResolvedValue({ _id: new Types.ObjectId(), status: 'running' });
    const adapter = new MongoInvolveTrackingLivenessAdapter(
      {} as never,
      { findOneAndUpdate } as never,
    );
    await adapter.claimNextQueuedRun(new Date('2026-11-17T00:00:00.000Z'));
    expect(findOneAndUpdate).toHaveBeenCalledWith(
      { status: 'queued' },
      expect.objectContaining({
        $set: expect.objectContaining({ status: 'running' }),
      }),
      { sort: { createdAt: 1 }, returnDocument: 'after' },
    );
  });
});
