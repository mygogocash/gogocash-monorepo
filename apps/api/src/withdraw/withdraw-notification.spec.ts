import { Types } from 'mongoose';

import { withdrawalNotificationInput } from './withdraw-notification';

/**
 * The one shape every withdrawal lifecycle notification is dispatched with.
 *
 * Both the member-facing withdraw service and the admin bank-transfer workflow
 * build their dispatch through this function, so the amount formatting and the
 * occurrence identity cannot drift between the two callers.
 */
describe('withdrawalNotificationInput', () => {
  const id = new Types.ObjectId();
  const userId = new Types.ObjectId();

  it('given a withdrawal record > then the withdrawal id is the occurrence and the reference', () => {
    expect(
      withdrawalNotificationInput('withdrawal.approved', {
        _id: id,
        user_id: userId,
        amount_net: 250,
        currency: 'THB',
        method: 'bank_transfer',
      }),
    ).toEqual({
      userId: String(userId),
      event: 'withdrawal.approved',
      occurrenceId: String(id),
      vars: {
        amount: '250.00',
        currency: 'THB',
        method: 'bank_transfer',
        reference: String(id),
      },
    });
  });

  it('given no amount > then it formats zero rather than inventing one', () => {
    const input = withdrawalNotificationInput('withdrawal.paid', {
      _id: id,
      user_id: userId,
    });

    expect(input.vars).toEqual({
      amount: '0.00',
      currency: '',
      method: '',
      reference: String(id),
    });
  });

  it('given an amount with more than 2 decimals > then it is cut, never rounded (#3106)', () => {
    const amountOf = (amount_net: number) =>
      withdrawalNotificationInput('withdrawal.paid', {
        _id: id,
        user_id: userId,
        amount_net,
      }).vars?.amount;

    expect(amountOf(24.958)).toBe('24.95');
    expect(amountOf(0.1 + 0.2)).toBe('0.30');
    expect(amountOf(97.87000000000012)).toBe('97.87');
    expect(amountOf(0.999)).toBe('0.99');
  });

  it('given a non-finite amount > then the amount is left blank for the copy fallback', () => {
    const input = withdrawalNotificationInput('withdrawal.paid', {
      _id: id,
      user_id: userId,
      amount_net: Number.NaN,
    });

    expect(input.vars?.amount).toBe('');
  });

  it('given a member-facing reason > then it is carried; without one there is no reason key', () => {
    const withReason = withdrawalNotificationInput(
      'withdrawal.rejected',
      { _id: id, user_id: userId },
      'the payout could not be recorded on-chain',
    );
    const withoutReason = withdrawalNotificationInput('withdrawal.rejected', {
      _id: id,
      user_id: userId,
    });

    expect(withReason.vars?.reason).toBe(
      'the payout could not be recorded on-chain',
    );
    expect(withoutReason.vars).not.toHaveProperty('reason');
  });
});
