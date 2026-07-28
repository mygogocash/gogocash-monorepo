import { getModelToken } from '@nestjs/mongoose';
import { Test, TestingModule } from '@nestjs/testing';
import { Types } from 'mongoose';

import { PartnerIdentityReattributionService } from './partner-identity-reattribution.service';
import { PartnerEventReceipt } from './schemas/partner-event-receipt.schema';

/**
 * Bare-bones model stub — the service only calls `updateMany`, so the stub
 * captures the filter/update args and returns a stable `modifiedCount`.
 */
function makeUpdateMany(): jest.Mock {
  return jest.fn().mockResolvedValue({ modifiedCount: 0, matchedCount: 0 });
}

async function makeService(updateMany: jest.Mock): Promise<{
  service: PartnerIdentityReattributionService;
}> {
  const moduleRef: TestingModule = await Test.createTestingModule({
    providers: [
      PartnerIdentityReattributionService,
      {
        provide: getModelToken(PartnerEventReceipt.name),
        useValue: { updateMany },
      },
    ],
  }).compile();
  return {
    service: moduleRef.get(PartnerIdentityReattributionService),
  };
}

describe('PartnerIdentityReattributionService', () => {
  describe('reattributeQuarantined > given a newly-linked (provider, external) > then only matching PARTNER_IDENTITY_UNLINKED rows are stamped', () => {
    it('scopes the update to unlinked quarantine reason and null user_id', async () => {
      const updateMany = makeUpdateMany();
      const { service } = await makeService(updateMany);
      const userId = new Types.ObjectId();
      await service.reattributeQuarantined({
        userId,
        provider: 'minipay',
        externalUserId: '0xabc',
      });
      expect(updateMany).toHaveBeenCalledTimes(1);
      const [filter, update] = updateMany.mock.calls[0]!;
      expect(filter).toMatchObject({
        identity_provider: 'minipay',
        external_user_id: '0xabc',
        outcome: 'quarantined',
        quarantine_reason: 'PARTNER_IDENTITY_UNLINKED',
        user_id: null,
      });
      // The stamped user_id MUST be an ObjectId, not the raw string form —
      // Phase 8's outbox joins on `_id`, and a string here would silently
      // miss the join.
      expect(update).toMatchObject({ $set: { user_id: userId } });
    });
  });

  describe('reattributeQuarantined > given the update fails > then it swallows and returns 0', () => {
    it('never propagates errors so the calling link() is not blocked', async () => {
      const updateMany = jest
        .fn()
        .mockRejectedValue(new Error('mongo blew up'));
      const { service } = await makeService(updateMany);
      const stamped = await service.reattributeQuarantined({
        userId: new Types.ObjectId(),
        provider: 'minipay',
        externalUserId: '0xabc',
      });
      expect(stamped).toBe(0);
    });
  });

  describe('reattributeQuarantined > given a blank identity > then it short-circuits', () => {
    it('does not scan when provider or externalUserId is empty', async () => {
      const updateMany = makeUpdateMany();
      const { service } = await makeService(updateMany);
      await service.reattributeQuarantined({
        userId: new Types.ObjectId(),
        provider: '',
        externalUserId: '0xabc',
      });
      await service.reattributeQuarantined({
        userId: new Types.ObjectId(),
        provider: 'minipay',
        externalUserId: '',
      });
      expect(updateMany).not.toHaveBeenCalled();
    });
  });
});
