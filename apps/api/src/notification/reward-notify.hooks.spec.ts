import {
  buildReferralBonusClawbackNotifyHook,
  buildReferralBonusNotifyHook,
} from './reward-notify.hooks';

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
      vars: { amount: '20.00', currency: 'THB' },
    });
  });

  /**
   * #5722 slice 1.1: the credited amount is cut to 2 decimals, never rounded,
   * like every other money notice (#3106). `String(amount)` sent the raw
   * float, so a 12.3456 share was emailed as "12.3456 THB".
   */
  it('given an amount with more than 2 decimals > then it sends the amount cut to 2 decimals, not rounded', async () => {
    const dispatch = jest.fn().mockResolvedValue({ status: 'sent' });

    await buildReferralBonusNotifyHook({ dispatch })({
      userId: 'referrer-1',
      amount: 12.3456,
      currency: 'THB',
      idempotencyKey: 'k',
    });

    expect(dispatch.mock.calls[0][0].vars).toEqual({
      amount: '12.34',
      currency: 'THB',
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

describe('buildReferralBonusClawbackNotifyHook (18B slice 2, #4812)', () => {
  it('given a take-back line > then it sends referral.bonus_taken_back keyed by the line, the amount cut to 2 decimals', async () => {
    const dispatch = jest.fn().mockResolvedValue({ status: 'sent' });

    await buildReferralBonusClawbackNotifyHook({ dispatch })({
      kind: 'take_back',
      userId: 'inviter-1',
      amount: 10.559,
      currency: 'THB',
      reference: '701',
      idempotencyKey: 'referral-bonus-reversal:bonus-1:1:take_back',
    });

    expect(dispatch.mock.calls).toEqual([
      [
        {
          userId: 'inviter-1',
          event: 'referral.bonus_taken_back',
          occurrenceId: 'referral-bonus-reversal:bonus-1:1:take_back',
          vars: { amount: '10.55', currency: 'THB', reference: '701' },
        },
      ],
    ]);
  });

  it('given a give-back line > then it sends referral.bonus_restored keyed by that line', async () => {
    const dispatch = jest.fn().mockResolvedValue({ status: 'sent' });

    await buildReferralBonusClawbackNotifyHook({ dispatch })({
      kind: 'restore',
      userId: 'inviter-1',
      amount: 15,
      currency: 'USD',
      reference: '702',
      idempotencyKey: 'referral-bonus-reversal:bonus-2:2:restore',
    });

    expect(dispatch.mock.calls).toEqual([
      [
        {
          userId: 'inviter-1',
          event: 'referral.bonus_restored',
          occurrenceId: 'referral-bonus-reversal:bonus-2:2:restore',
          vars: { amount: '15.00', currency: 'USD', reference: '702' },
        },
      ],
    ]);
  });
});
