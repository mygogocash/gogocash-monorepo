import {
  productionBalanceSource,
  withdrawBalanceSource,
  PostFlipMonitorError,
} from './post-flip-invariants';

describe('monitor BalanceSource (MON2)', () => {
  it('production stub still fails closed when unwired', async () => {
    await expect(
      productionBalanceSource.findNegativeBalances({ limit: 1 }),
    ).rejects.toBeInstanceOf(PostFlipMonitorError);
  });

  it('withdrawBalanceSource returns only negative ids, never amounts', async () => {
    const source = withdrawBalanceSource({
      listUserIds: async () => [
        'aaaaaaaaaaaaaaaaaaaaaaaa',
        'bbbbbbbbbbbbbbbbbbbbbbbb',
      ],
      checkWithdraw: async (id) =>
        id.startsWith('a') ? { balance: -1 } : { balance: 10 },
      checkWithdrawMyCashback: async () => ({ cashback: 0 }),
    });
    const result = await source.findNegativeBalances({ limit: 10 });
    expect(result.count).toBe(1);
    expect(result.userIds).toEqual(['aaaaaaaaaaaaaaaaaaaaaaaa']);
    expect(JSON.stringify(result)).not.toMatch(/-1|10|cashback|balance/);
  });
});
