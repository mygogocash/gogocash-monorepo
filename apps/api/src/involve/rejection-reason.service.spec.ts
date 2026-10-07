import {
  classifyRejectionReason,
  type ConversionRejectionReasonType,
} from 'src/common/conversion-rejection-reason';

import { RejectionReasonService } from './rejection-reason.service';

function mockModel(overrides: Record<string, unknown> = {}) {
  return {
    find: jest.fn().mockReturnValue({
      sort: jest.fn().mockReturnValue({
        limit: jest.fn().mockReturnValue({
          lean: jest.fn().mockReturnValue({
            exec: jest.fn().mockResolvedValue([]),
          }),
        }),
      }),
      lean: jest.fn().mockReturnValue({
        exec: jest.fn().mockResolvedValue([]),
      }),
    }),
    updateOne: jest.fn().mockResolvedValue({ acknowledged: true }),
    findOneAndUpdate: jest.fn().mockResolvedValue({}),
    ...overrides,
  };
}

describe('RejectionReasonService', () => {
  it('stamps shop_cant_find for the known Involve note and does not queue it', async () => {
    const unmapped = mockModel();
    const map = mockModel({
      find: jest.fn().mockReturnValue({
        lean: jest.fn().mockReturnValue({
          exec: jest.fn().mockResolvedValue([]),
        }),
      }),
    });
    const service = new RejectionReasonService(unmapped as never, map as never);
    const conversion: Record<string, unknown> = {
      conversion_id: 1,
      conversion_status: 'rejected',
      affiliate_remarks: 'Not match with advertiser report',
    };
    await service.stampAndQueue(conversion);
    expect(conversion.rejection_reason_type).toBe('shop_cant_find');
    expect(unmapped.updateOne).not.toHaveBeenCalled();
  });

  it('queues an unknown note and stamps other', async () => {
    const unmapped = mockModel();
    const map = mockModel({
      find: jest.fn().mockReturnValue({
        lean: jest.fn().mockReturnValue({
          exec: jest.fn().mockResolvedValue([]),
        }),
      }),
    });
    const service = new RejectionReasonService(unmapped as never, map as never);
    const conversion: Record<string, unknown> = {
      conversion_id: 99,
      conversion_status: 'rejected',
      affiliate_remarks: 'Invalid transaction per advertiser',
    };
    await service.stampAndQueue(conversion);
    expect(conversion.rejection_reason_type).toBe('other');
    expect(unmapped.updateOne).toHaveBeenCalledTimes(1);
    const [filter, update] = unmapped.updateOne.mock.calls[0];
    expect(filter).toEqual({
      note_key: 'invalid transaction per advertiser',
    });
    expect(update.$inc).toEqual({ sightings: 1 });
    expect(update.$set.open).toBe(true);
  });

  it('skips pending rows', async () => {
    const unmapped = mockModel();
    const map = mockModel();
    const service = new RejectionReasonService(unmapped as never, map as never);
    const conversion: Record<string, unknown> = {
      conversion_status: 'pending',
      affiliate_remarks: 'Not match with advertiser report',
    };
    await service.stampAndQueue(conversion);
    expect(conversion.rejection_reason_type).toBeUndefined();
    expect(unmapped.updateOne).not.toHaveBeenCalled();
  });

  it('mapNote writes override and closes the open queue row', async () => {
    const unmapped = mockModel();
    const map = mockModel({
      find: jest.fn().mockReturnValue({
        lean: jest.fn().mockReturnValue({
          exec: jest
            .fn()
            .mockResolvedValue([
              { note_key: 'weird partner wording', type: 'item_no_earn' },
            ]),
        }),
      }),
    });
    const service = new RejectionReasonService(unmapped as never, map as never);
    const type: ConversionRejectionReasonType = 'item_no_earn';
    await service.mapNote({
      note: 'Weird partner wording',
      type,
      actorId: 'admin-1',
    });
    expect(map.findOneAndUpdate).toHaveBeenCalled();
    expect(unmapped.updateOne).toHaveBeenCalledWith(
      { note_key: 'weird partner wording' },
      expect.objectContaining({
        $set: expect.objectContaining({
          open: false,
          mapped_type: type,
          mapped_by: 'admin-1',
        }),
      }),
    );
    const reloaded = await service.loadOverrides();
    expect(
      classifyRejectionReason({
        note: 'Weird partner wording',
        overrides: reloaded,
      }).type,
    ).toBe('item_no_earn');
  });
});
