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
  it('given a paid referral bonus > then it dispatches referral.bonus_credited to the referrer', async () => {
    const dispatch = jest.fn().mockResolvedValue({ status: 'sent' });

    await buildReferralBonusNotifyHook({ dispatch })({
      userId: 'referrer-1',
      points: 20,
      idempotencyKey: 'legacy:referral-bonus:legacy:purchase:conversion:42',
    });

    expect(dispatch).toHaveBeenCalledWith({
      userId: 'referrer-1',
      event: 'referral.bonus_credited',
      occurrenceId: 'legacy:referral-bonus:legacy:purchase:conversion:42',
      vars: { points: '20' },
    });
  });
});
