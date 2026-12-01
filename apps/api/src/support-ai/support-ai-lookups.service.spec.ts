import type { MissingOrdersPort } from 'src/admin/missing-orders/missing-orders.port';
import {
  BALANCE_READ_FX,
  type WithdrawService,
} from 'src/withdraw/withdraw.service';

import { SupportAiLookupsService } from './support-ai-lookups.service';

const MEMBER = '68bf99fed9667685c1637607';

function setup() {
  const withdraws = {
    listCheckWithdrawNew: jest.fn().mockResolvedValue({
      allConversions: [
        {
          offer_name: 'Shopee',
          datetime_conversion: '2026-09-28T03:00:00.000Z',
          currency: 'THB',
          sale_amount: 890,
          payoutNew: 2.67,
          conversion_status: 'pending',
          adv_sub1: '2509280ABC8841',
        },
      ],
      withdrawList: [],
      data: {},
    }),
    findAll: jest.fn().mockResolvedValue({
      data: [
        {
          _id: 'w1',
          status: 'paid',
          method: 'bank',
          currency: 'THB',
          amount_total: 245,
          amount_net: 225,
          bank_name: 'Kasikornbank',
          account_number: '1234555193',
          account_name: 'Somchai K.',
          createdAt: '2026-11-20T03:00:00.000Z',
        },
      ],
      total: 1,
    }),
  };
  const missingOrders = {
    listNewestClaims: jest
      .fn()
      .mockResolvedValue([
        {
          status: 'pending',
          offer_snapshot: { name: 'Lazada' },
          order_id: '880011223344',
        },
      ]),
  };
  const service = new SupportAiLookupsService(
    withdraws as unknown as WithdrawService,
    missingOrders as unknown as MissingOrdersPort,
  );
  return { service, withdraws, missingOrders };
}

describe('SupportAiLookupsService', () => {
  it('reads orders through the member wallet route call, in the member words', async () => {
    const { service, withdraws } = setup();
    const rows = await service.orders(MEMBER, { shop: 'shopee' });
    expect(withdraws.listCheckWithdrawNew).toHaveBeenCalledWith(
      MEMBER,
      undefined,
      BALANCE_READ_FX,
      { memberStatusWords: true },
    );
    expect(rows).toEqual([
      expect.objectContaining({
        shop: 'Shopee',
        member_cashback: '2.67',
        order_id: '***8841',
      }),
    ]);
  });

  it('reads only this member claims, mapping a member word to its stored statuses', async () => {
    const { service, missingOrders } = setup();
    await service.claims(MEMBER, 'in_review');
    expect(missingOrders.listNewestClaims).toHaveBeenCalledWith(
      { member: MEMBER, statuses: ['under_review', 'investigating'] },
      20,
    );
    const rows = await service.claims(MEMBER);
    expect(missingOrders.listNewestClaims).toHaveBeenLastCalledWith(
      { member: MEMBER },
      20,
    );
    expect(rows).toEqual([
      expect.objectContaining({
        shop: 'Lazada',
        status: 'submitted',
        order_id: '***3344',
      }),
    ]);
  });

  it('reads the member withdrawals page and masks the account', async () => {
    const { service, withdraws } = setup();
    const rows = await service.withdrawals(MEMBER);
    expect(withdraws.findAll).toHaveBeenCalledWith(
      { page: 1, limit: 10 },
      MEMBER,
    );
    expect(rows).toEqual([
      expect.objectContaining({
        status: 'paid',
        account: '***5193',
        amount_net: '225.00',
      }),
    ]);
    expect(JSON.stringify(rows)).not.toContain('Somchai');
  });

  it('lets a failed read fail: the draft engine turns it into a handoff', async () => {
    const { service, withdraws } = setup();
    withdraws.findAll.mockRejectedValueOnce(new Error('User not found'));
    await expect(service.withdrawals(MEMBER)).rejects.toThrow('User not found');
  });
});
