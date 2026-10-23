import { Types } from 'mongoose';

import { toMemberListCheck } from './member-withdraw';
import { WithdrawService } from './withdraw.service';

/**
 * #3131 — `POST /withdraw/list-check` says why a store turned an order down:
 * a server-decided reason type and shop name on ended purchases. The
 * partner's note is never copied into them, and amounts are untouched.
 */
const USER_ID = '507f1f77bcf86cd799439011';

function chain(value: unknown) {
  return {
    sort: jest.fn().mockReturnValue({
      lean: jest.fn().mockResolvedValue(value),
    }),
  };
}

function makeService(conversions: Record<string, unknown>[]) {
  const aggregate = jest.fn().mockReturnValue({
    exec: jest.fn().mockResolvedValue(conversions),
  });
  const service = new WithdrawService(
    {
      findOne: jest.fn().mockResolvedValue({
        _id: new Types.ObjectId(USER_ID),
        email: 'member@example.com',
      }),
    } as never,
    { find: jest.fn().mockReturnValue(chain([])) } as never,
    {
      findOne: jest.fn().mockReturnValue({
        exec: jest.fn().mockResolvedValue({ max_cap: 100, system: 10 }),
      }),
    } as never,
    {} as never,
    { aggregate } as never,
    {} as never,
    {} as never,
    { find: jest.fn().mockReturnValue(chain([])) } as never,
    { findById: jest.fn() } as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    // walletAdjustmentModel: list-check reports the adjustment net.
    {
      find: jest.fn().mockReturnValue({
        lean: jest.fn().mockResolvedValue([]),
      }),
    } as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
  );
  // No live FX in a unit test: totals are not what this spec is about.
  jest
    .spyOn(service, 'convertCurrencyUsd')
    .mockResolvedValue({ usdAmount: 0 } as never);
  jest
    .spyOn(service, 'convertCurrencyThb')
    .mockResolvedValue({ amount: 0 } as never);
  return { service, aggregate };
}

const rejected = {
  _id: 'c1',
  conversion_id: 763322654,
  conversion_status: 'rejected',
  affiliate_remarks: 'Not match with advertiser report',
  offer_name: 'Shopee TH - CPS',
  offer_name_display: 'Shopee',
  currency: 'THB',
  payout: 170.13,
  payoutNew: 153.12,
};
const pending = {
  _id: 'c2',
  conversion_id: 2,
  conversion_status: 'pending',
  affiliate_remarks: 'Lipstick set 3 colours',
  offer_name: 'Lazada TH - CPS',
  currency: 'THB',
  payout: 10,
  payoutNew: 9,
};

describe('list-check > rejection reason fields (#3131)', () => {
  it('projects the stored type from Mongo', async () => {
    const { service, aggregate } = makeService([]);

    await service.listCheckWithdrawNew(USER_ID);

    const pipeline = aggregate.mock.calls[0][0] as Record<string, unknown>[];
    const project = pipeline.find((stage) => '$project' in stage)!
      .$project as Record<string, unknown>;
    expect(project.rejection_reason_type).toBe(1);
  });

  it('sends the member no partner note on a typed rejected order; the admin route keeps it', async () => {
    const { service } = makeService([{ ...rejected }, { ...pending }]);

    const admin = await service.listCheckWithdrawNew(USER_ID);
    const member = toMemberListCheck(admin);

    const memberRows = member.allConversions as Record<string, unknown>[];
    expect(memberRows[0]).not.toHaveProperty('affiliate_remarks');
    expect(JSON.stringify(member).toLowerCase()).not.toContain(
      'advertiser report',
    );
    // An open order's remark is its product title (#991) and stays.
    expect(memberRows[1].affiliate_remarks).toBe('Lipstick set 3 colours');
    // The admin result is not mutated by the member projection.
    expect(
      (admin.allConversions as Record<string, unknown>[])[0].affiliate_remarks,
    ).toBe('Not match with advertiser report');
  });

  it('gives an ended purchase its type and shop, and an open one nulls', async () => {
    const { service } = makeService([{ ...rejected }, { ...pending }]);

    const result = toMemberListCheck(
      await service.listCheckWithdrawNew(USER_ID),
    );

    const byId = Object.fromEntries(
      (result.allConversions as Record<string, unknown>[]).map((row) => [
        row._id,
        row,
      ]),
    );
    expect(byId.c1).toEqual(
      expect.objectContaining({
        rejection_reason_type: 'shop_cant_find',
        rejection_brand: 'Shopee',
        conversion_status: 'rejected',
        payoutNew: 153.12,
      }),
    );
    expect(byId.c2).toEqual(
      expect.objectContaining({
        rejection_reason_type: null,
        rejection_brand: null,
        conversion_status: 'pending',
        payoutNew: 9,
      }),
    );
  });

  it('keeps a stored type over the note', async () => {
    const { service } = makeService([
      { ...rejected, rejection_reason_type: 'repeat' },
    ]);

    const result = await service.listCheckWithdrawNew(USER_ID);

    expect(
      (result.allConversions as Record<string, unknown>[])[0]
        .rejection_reason_type,
    ).toBe('repeat');
  });
});
