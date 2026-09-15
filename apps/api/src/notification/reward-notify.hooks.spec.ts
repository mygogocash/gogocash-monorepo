import {
  buildCashbackConfirmedNotifyHook,
  buildReferralBonusNotifyHook,
} from './reward-notify.hooks';

describe('buildCashbackConfirmedNotifyHook', () => {
  it('given a completed purchase conversion > then it dispatches cashback.confirmed keyed on the payout key', async () => {
    const dispatch = jest.fn().mockResolvedValue({ status: 'sent' });

    await buildCashbackConfirmedNotifyHook({ dispatch })({
      userId: 'user-1',
      amount: 200,
      conversionId: 42,
      payoutKey: 'legacy:purchase:conversion:42',
    });

    expect(dispatch).toHaveBeenCalledWith({
      userId: 'user-1',
      event: 'cashback.confirmed',
      // The money ledger's payout key IS the occurrence identity, so a replayed
      // cron pass cannot email twice.
      occurrenceId: 'legacy:purchase:conversion:42',
      vars: {
        amount: '200',
        currency: 'points',
        reference: '42',
      },
    });
  });
});

describe('buildReferralBonusNotifyHook', () => {
  /**
   * The inviter's share is CASH, not points (#2588).
   *
   * `creditReferrerCash` mints a conversion into their withdrawable wallet, and
   * the writer says so outright: "It is paid as CASH into the inviter's wallet,
   * alongside their own approved cashback — not as points. Points are a quest
   * score." The hook parameter was nonetheless named `points`, and all three
   * locales rendered it as points, so an inviter paid ฿21 was emailed
   * "Your referral earned you 21 points".
   */
  it('given a paid referral bonus > then it dispatches the cash amount and its currency', async () => {
    const dispatch = jest.fn().mockResolvedValue({ status: 'sent' });

    await buildReferralBonusNotifyHook({ dispatch })({
      userId: 'referrer-1',
      amount: 20,
      currency: 'THB',
      idempotencyKey: 'legacy:referral-bonus:legacy:purchase:conversion:42',
    });

    expect(dispatch).toHaveBeenCalledWith({
      userId: 'referrer-1',
      event: 'referral.bonus_credited',
      occurrenceId: 'legacy:referral-bonus:legacy:purchase:conversion:42',
      vars: { amount: '20', currency: 'THB' },
    });
  });

  it('given a paid referral bonus > then it never sends a points var', async () => {
    const dispatch = jest.fn().mockResolvedValue({ status: 'sent' });

    await buildReferralBonusNotifyHook({ dispatch })({
      userId: 'referrer-1',
      amount: 20,
      currency: 'THB',
      idempotencyKey: 'k',
    });

    expect(dispatch.mock.calls[0][0].vars).not.toHaveProperty('points');
  });
});
