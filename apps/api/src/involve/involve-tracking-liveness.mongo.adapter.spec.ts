import { getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import { Types } from 'mongoose';

import { Offer } from 'src/offer/schemas/offer.schema';

import {
  INVOLVE_TRACKING_LIVENESS_PORT_PROVIDER,
  MongoInvolveTrackingLivenessAdapter,
} from './involve-tracking-liveness.mongo.adapter';
import { InvolveTrackingLivenessPort } from './involve-tracking-liveness.port';
import { InvolveTrackingLivenessRun } from './schemas/involve-tracking-liveness-run.schema';

describe('MongoInvolveTrackingLivenessAdapter', () => {
  it('resolves Offer and InvolveTrackingLivenessRun model tokens distinctly through Nest DI', async () => {
    const offerStandIn = {
      countDocuments: jest.fn().mockResolvedValue(3),
      findById: jest.fn(),
    };
    const runStandIn = {
      countDocuments: jest.fn(),
      findById: jest
        .fn()
        .mockReturnValue({ lean: () => Promise.resolve(null) }),
    };

    const moduleRef = await Test.createTestingModule({
      providers: [
        INVOLVE_TRACKING_LIVENESS_PORT_PROVIDER,
        { provide: getModelToken(Offer.name), useValue: offerStandIn },
        {
          provide: getModelToken(InvolveTrackingLivenessRun.name),
          useValue: runStandIn,
        },
      ],
    }).compile();

    const port = moduleRef.get(InvolveTrackingLivenessPort);
    expect(await port.countCatalogOffers({ source: 'involve' })).toBe(3);
    expect(offerStandIn.countDocuments).toHaveBeenCalledWith({
      source: 'involve',
    });
    expect(runStandIn.countDocuments).not.toHaveBeenCalled();

    const runId = new Types.ObjectId('bbbbbbbbbbbbbbbbbbbbbbb1');
    await port.findRunById(runId);
    expect(runStandIn.findById).toHaveBeenCalledWith(runId);
    expect(offerStandIn.findById).not.toHaveBeenCalled();
  });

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
