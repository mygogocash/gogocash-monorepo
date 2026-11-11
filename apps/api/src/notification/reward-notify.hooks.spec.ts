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

  /**
   * #5722 review round 1 (L2): the cut is made on the printed digits, never
   * with float maths. `Math.trunc(0.29 * 100) / 100` is 0.28, because
   * 0.29 * 100 is 28.999999999999996 in binary floating point.
   */
  it('given an amount whose float times 100 falls just short > then it still sends the amount as written', async () => {
    const dispatch = jest.fn().mockResolvedValue({ status: 'sent' });

    await buildReferralBonusNotifyHook({ dispatch })({
      userId: 'referrer-1',
      amount: 0.29,
      currency: 'THB',
      idempotencyKey: 'k',
    });

    expect(dispatch.mock.calls[0][0].vars).toEqual({
      amount: '0.29',
      currency: 'THB',
    });
  });

  // #5722 review round 1 (L2): the currency is the one the bonus was paid in,
  // carried through, never assumed to be baht.
  it.each(['VND', 'USD'])(
    'given a bonus paid in %s > then it sends that currency',
    async (currency) => {
      const dispatch = jest.fn().mockResolvedValue({ status: 'sent' });

      await buildReferralBonusNotifyHook({ dispatch })({
        userId: 'referrer-1',
        amount: 15,
        currency,
        idempotencyKey: 'k',
      });

      expect(dispatch.mock.calls[0][0].vars).toEqual({
        amount: '15.00',
        currency,
      });
    },
  );

  /**
   * #5722 review round 1 (L1): the settle path builds the amount with
   * `Number(bonus.payout)`, so a row with no payout gives NaN. `cutMoney2(NaN)`
   * is 0, which would email "Added to your withdrawable balance: 0.00 THB", a
   * false amount. Like the other member money notices, an amount that is not a
   * number is sent empty, and the copy says "your balance" instead.
   */
  it.each([Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY])(
    'given an amount that is not a finite number (%s) > then it sends no amount rather than 0.00',
    async (amount) => {
      const dispatch = jest.fn().mockResolvedValue({ status: 'sent' });

      await buildReferralBonusNotifyHook({ dispatch })({
        userId: 'referrer-1',
        amount,
        currency: 'THB',
        idempotencyKey: 'k',
      });

      expect(dispatch.mock.calls[0][0].vars).toEqual({
        amount: '',
        currency: 'THB',
      });
    },
  );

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

  // #5722 review round 1 (L1): the same guard as the credited notice.
  it.each([Number.NaN, Number.POSITIVE_INFINITY])(
    'given an amount that is not a finite number (%s) > then it sends no amount rather than 0.00',
    async (amount) => {
      const dispatch = jest.fn().mockResolvedValue({ status: 'sent' });

      await buildReferralBonusClawbackNotifyHook({ dispatch })({
        kind: 'take_back',
        userId: 'inviter-1',
        amount,
        currency: 'THB',
        reference: '701',
        idempotencyKey: 'referral-bonus-reversal:bonus-1:1:take_back',
      });

      expect(dispatch.mock.calls[0][0].vars).toEqual({
        amount: '',
        currency: 'THB',
        reference: '701',
      });
    },
  );

  it('given an amount whose float times 100 falls just short > then it still sends the amount as written', async () => {
    const dispatch = jest.fn().mockResolvedValue({ status: 'sent' });

    await buildReferralBonusClawbackNotifyHook({ dispatch })({
      kind: 'restore',
      userId: 'inviter-1',
      amount: 0.29,
      currency: 'THB',
      reference: '702',
      idempotencyKey: 'referral-bonus-reversal:bonus-2:2:restore',
    });

    expect(dispatch.mock.calls[0][0].vars).toEqual({
      amount: '0.29',
      currency: 'THB',
      reference: '702',
    });
  });
});
