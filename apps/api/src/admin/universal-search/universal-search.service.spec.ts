import { BadRequestException } from '@nestjs/common';
import { Types } from 'mongoose';

import { HQ_ACCESS } from '../scope/admin-geo-scope';
import { UniversalSearchService } from './universal-search.service';

function chain(result: unknown) {
  const c: Record<string, jest.Mock> = {};
  for (const step of ['select', 'sort', 'skip', 'limit', 'lean', 'populate']) {
    c[step] = jest.fn(() => c);
  }
  c.exec = jest.fn().mockResolvedValue(result);
  return c;
}

describe('UniversalSearchService (#3132)', () => {
  const memberId = new Types.ObjectId();
  let userModel: { find: jest.Mock };
  let conversionModel: { find: jest.Mock };
  let claimModel: { find: jest.Mock };
  let tapModel: { find: jest.Mock };
  let withdrawModel: { find: jest.Mock };
  let service: UniversalSearchService;

  beforeEach(() => {
    userModel = { find: jest.fn().mockReturnValue(chain([])) };
    conversionModel = { find: jest.fn().mockReturnValue(chain([])) };
    claimModel = { find: jest.fn().mockReturnValue(chain([])) };
    tapModel = { find: jest.fn().mockReturnValue(chain([])) };
    withdrawModel = { find: jest.fn().mockReturnValue(chain([])) };
    service = new UniversalSearchService(
      userModel as never,
      conversionModel as never,
      claimModel as never,
      tapModel as never,
      withdrawModel as never,
    );
  });

  it('search > given blank q > then refuses', async () => {
    await expect(service.search('   ', {}, HQ_ACCESS)).rejects.toBeInstanceOf(
      BadRequestException,
    );
  });

  it('search > given a conversion id > then returns the partner record and linked member', async () => {
    conversionModel.find
      .mockReturnValueOnce(
        chain([
          {
            conversion_id: 763322654,
            provider_conversion_id: 'ia-763322654',
            offer_name: 'Shopee TH',
            conversion_status: 'pending',
            adv_sub1: 'ORDER-99',
            user_id: memberId,
            source: 'involve',
          },
        ]),
      )
      .mockReturnValue(chain([]));
    userModel.find
      .mockReturnValueOnce(chain([])) // findMembers
      .mockReturnValueOnce(
        chain([
          {
            _id: memberId,
            email: 'shopper@example.com',
            username: 'shopper',
          },
        ]),
      ) // membersByIds
      .mockReturnValue(chain([]));
    claimModel.find.mockReturnValue(chain([]));
    tapModel.find.mockReturnValue(chain([]));
    withdrawModel.find.mockReturnValue(chain([]));

    const result = await service.search('763322654', { limit: 5 }, HQ_ACCESS);

    expect(result.query).toBe('763322654');
    expect(result.conversions).toHaveLength(1);
    expect(result.conversions[0]?.conversion_id).toBe(763322654);
    expect(result.chains).toHaveLength(1);
    expect(result.chains[0]?.member?.email).toBe('shopper@example.com');
    expect(result.chains[0]?.matched_by).toContain('conversion_id');

    const seedFilter = conversionModel.find.mock.calls[0][0] as {
      $or: Record<string, unknown>[];
    };
    expect(seedFilter.$or).toEqual(
      expect.arrayContaining([
        { conversion_id: { $in: ['763322654', 763322654] } },
        { provider_conversion_id: { $eq: '763322654' } },
        { order_key: { $eq: '763322654' } },
        { adv_sub1: { $eq: '763322654' } },
      ]),
    );
  });

  it('search > given an order number > then links conversion and claim', async () => {
    conversionModel.find
      .mockReturnValueOnce(
        chain([
          {
            conversion_id: 1001,
            adv_sub1: 'LZD-555',
            user_id: memberId,
            offer_name: 'Lazada',
            conversion_status: 'approved',
          },
        ]),
      )
      .mockReturnValue(
        chain([
          {
            conversion_id: 1001,
            adv_sub1: 'LZD-555',
            user_id: memberId,
            offer_name: 'Lazada',
            conversion_status: 'approved',
          },
        ]),
      );
    claimModel.find
      .mockReturnValueOnce(
        chain([
          {
            _id: new Types.ObjectId(),
            order_id: 'LZD-555',
            status: 'under_review',
            user_id: memberId,
            offer_snapshot: { name: 'Lazada' },
          },
        ]),
      )
      .mockReturnValue(chain([]));
    userModel.find
      .mockReturnValueOnce(chain([]))
      .mockReturnValueOnce(
        chain([{ _id: memberId, email: 'a@b.co', username: 'a' }]),
      )
      .mockReturnValue(chain([]));
    tapModel.find.mockReturnValue(chain([]));
    withdrawModel.find.mockReturnValue(chain([]));

    const result = await service.search('LZD-555', {}, HQ_ACCESS);

    expect(result.chains).toHaveLength(1);
    expect(result.chains[0]?.conversions[0]?.adv_sub1).toBe('LZD-555');
    expect(result.chains[0]?.claims[0]?.order_id).toBe('LZD-555');
    expect(result.chains[0]?.matched_by).toEqual(
      expect.arrayContaining(['order_number', 'claim']),
    );
  });

  it('search > given a member ObjectId > then returns taps and withdraws on the chain', async () => {
    const tapId = new Types.ObjectId();
    const withdrawId = new Types.ObjectId();
    userModel.find
      .mockReturnValueOnce(
        chain([
          {
            _id: memberId,
            email: 'm@x.co',
            username: 'm',
          },
        ]),
      )
      .mockReturnValue(
        chain([
          {
            _id: memberId,
            email: 'm@x.co',
            username: 'm',
          },
        ]),
      );
    conversionModel.find.mockReturnValue(chain([]));
    claimModel.find.mockReturnValue(chain([]));
    tapModel.find
      .mockReturnValueOnce(
        chain([
          {
            _id: tapId,
            user_id: memberId,
            offer_id: 520,
            partner: 'involve',
            flow: 'involve_create_affiliate',
            result: 'success',
            occurred_at: new Date('2026-10-01T00:00:00.000Z'),
          },
        ]),
      )
      .mockReturnValue(chain([]));
    withdrawModel.find.mockReturnValue(
      chain([
        {
          _id: withdrawId,
          user_id: memberId,
          status: 'pending',
          amount_net: 80,
          currency: 'THB',
          conversion_id: [1001],
        },
      ]),
    );

    const result = await service.search(
      memberId.toHexString(),
      {},
      HQ_ACCESS,
    );

    expect(result.chains).toHaveLength(1);
    expect(result.chains[0]?.member?._id).toBe(memberId.toHexString());
    expect(result.chains[0]?.taps).toHaveLength(1);
    expect(result.chains[0]?.withdraws[0]?.amount_net).toBe(80);
    expect(result.chains[0]?.matched_by).toContain('member');
  });

  it('search > given order_key on a conversion > then classifies as order_key', async () => {
    conversionModel.find
      .mockReturnValueOnce(
        chain([
          {
            conversion_id: 9,
            order_key: 'involve:shopee:ORD1:0',
            user_id: memberId,
          },
        ]),
      )
      .mockReturnValue(chain([]));
    userModel.find
      .mockReturnValueOnce(chain([]))
      .mockReturnValueOnce(
        chain([{ _id: memberId, email: 'k@x.co' }]),
      )
      .mockReturnValue(chain([]));
    claimModel.find.mockReturnValue(chain([]));
    tapModel.find.mockReturnValue(chain([]));
    withdrawModel.find.mockReturnValue(chain([]));

    const result = await service.search('involve:shopee:ORD1:0', {}, HQ_ACCESS);
    expect(result.chains[0]?.matched_by).toContain('order_key');
  });
});
