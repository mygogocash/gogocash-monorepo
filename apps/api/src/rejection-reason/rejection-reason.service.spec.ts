import { RejectionReasonService } from './rejection-reason.service';

describe('RejectionReasonService.stampAndQueue (#3131)', () => {
  const unmappedModel = {
    updateOne: jest.fn().mockResolvedValue({ acknowledged: true }),
  };
  const noteMapModel = {
    find: jest.fn(() => ({
      lean: () => ({ exec: () => Promise.resolve([]) }),
    })),
    findOneAndUpdate: jest.fn().mockResolvedValue({}),
    updateOne: jest.fn().mockResolvedValue({}),
  };

  beforeEach(() => {
    jest.clearAllMocks();
  });

  const service = () =>
    new RejectionReasonService(unmappedModel as never, noteMapModel as never);

  it('stamps shop_cant_find for the Involve advertiser-report note', async () => {
    const conversion: Record<string, unknown> = {
      conversion_id: 1,
      conversion_status: 'rejected',
      affiliate_remarks: 'Not match with advertiser report',
    };
    await service().stampAndQueue(conversion);
    expect(conversion.rejection_reason_type).toBe('shop_cant_find');
    expect(unmappedModel.updateOne).not.toHaveBeenCalled();
    expect(conversion.affiliate_remarks).toBe(
      'Not match with advertiser report',
    );
  });

  it('queues an unmapped note when classification falls back to other', async () => {
    const conversion: Record<string, unknown> = {
      conversion_id: 2,
      conversion_status: 'rejected',
      affiliate_remarks: 'Opaque partner remark 99',
    };
    await service().stampAndQueue(conversion);
    expect(conversion.rejection_reason_type).toBe('other');
    expect(unmappedModel.updateOne).toHaveBeenCalledWith(
      { note_key: 'opaque partner remark 99' },
      expect.objectContaining({
        $inc: { hit_count: 1 },
      }),
      { upsert: true },
    );
  });

  it('does not stamp non-rejected rows', async () => {
    const conversion: Record<string, unknown> = {
      conversion_id: 3,
      conversion_status: 'pending',
      affiliate_remarks: 'Not match with advertiser report',
    };
    await service().stampAndQueue(conversion);
    expect(conversion.rejection_reason_type).toBeUndefined();
  });
});
