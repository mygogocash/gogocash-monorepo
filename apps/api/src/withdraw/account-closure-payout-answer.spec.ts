import { BadRequestException } from '@nestjs/common';

import {
  ACCOUNT_CLOSURE_PAYOUT_IDEMPOTENCY_KEY,
  type AccountClosurePayoutPlan,
  assertMemberIdempotencyKeyAllowed,
  toAccountClosurePayoutAnswer,
} from './account-closure-payout';

const PAYABLE: AccountClosurePayoutPlan = {
  kind: 'payable',
  amount: 1234.56,
  currency: 'THB',
  minWithdraw: 50,
  method: {
    account_name: 'Alice',
    account_number: '0012345678',
    bank_name: 'KBANK',
  },
};

function payableWithAccountNumber(
  accountNumber: string,
): AccountClosurePayoutPlan {
  return {
    kind: 'payable',
    amount: 100,
    currency: 'THB',
    minWithdraw: 50,
    method: {
      account_name: 'Alice',
      account_number: accountNumber,
      bank_name: 'KBANK',
    },
  };
}

describe('the account closure payout answer (#3113 slice 2)', () => {
  it('given a payable plan and the switch on > then the amount, the minimum, the bank and its last 4 digits, and files_on_delete true', () => {
    expect(toAccountClosurePayoutAnswer(PAYABLE, true)).toEqual({
      amount: 1234.56,
      currency: 'THB',
      min_withdraw: 50,
      payable: true,
      reason: null,
      bank: { bank_name: 'KBANK', account_last4: '5678' },
      files_on_delete: true,
    });
  });

  it('given a payable plan and the switch off > then the same balance and bank, and files_on_delete false', () => {
    expect(toAccountClosurePayoutAnswer(PAYABLE, false)).toEqual({
      amount: 1234.56,
      currency: 'THB',
      min_withdraw: 50,
      payable: true,
      reason: null,
      bank: { bank_name: 'KBANK', account_last4: '5678' },
      files_on_delete: false,
    });
  });

  it.each([true, false])(
    'given a below-minimum plan and the switch on=%p > then the balance, the minimum and the reason, no bank, files_on_delete false',
    (switchOn) => {
      expect(
        toAccountClosurePayoutAnswer(
          {
            kind: 'not_payable',
            reason: 'below_minimum',
            amount: 30,
            currency: 'THB',
            minWithdraw: 50,
          },
          switchOn,
        ),
      ).toEqual({
        amount: 30,
        currency: 'THB',
        min_withdraw: 50,
        payable: false,
        reason: 'below_minimum',
        bank: null,
        files_on_delete: false,
      });
    },
  );

  it('given a plan that stopped before the balance read > then amount 0 and min_withdraw null', () => {
    expect(
      toAccountClosurePayoutAnswer(
        {
          kind: 'not_payable',
          reason: 'no_bank_rail',
          amount: 0,
          currency: 'THB',
          minWithdraw: null,
        },
        true,
      ),
    ).toEqual({
      amount: 0,
      currency: 'THB',
      min_withdraw: null,
      payable: false,
      reason: 'no_bank_rail',
      bank: null,
      files_on_delete: false,
    });
  });

  it.each<[string, string | null]>([
    ['0012345678', '5678'],
    ['123-4-56789-0', '7890'],
    [' 98765 ', '8765'],
    ['1234', null],
    ['12-34', null],
    ['', null],
  ])(
    'given the account number %p > then account_last4 is %p, never the whole number',
    (accountNumber, last4) => {
      expect(
        toAccountClosurePayoutAnswer(
          payableWithAccountNumber(accountNumber),
          true,
        ).bank,
      ).toEqual({ bank_name: 'KBANK', account_last4: last4 });
    },
  );

  it('never carries the account name or the full account number', () => {
    const text = JSON.stringify([
      toAccountClosurePayoutAnswer(PAYABLE, true),
      toAccountClosurePayoutAnswer(PAYABLE, false),
    ]);

    for (const secret of [
      'Alice',
      '0012345678',
      'account_name',
      'account_number',
    ]) {
      expect(text).not.toContain(secret);
    }
  });
});

describe('reserved closure idempotency keys (#3113 slice 2, review LOW 2)', () => {
  it.each([
    ACCOUNT_CLOSURE_PAYOUT_IDEMPOTENCY_KEY,
    'account-closure:v2',
    'account-closure:',
    'Account-Closure:v1',
    'ACCOUNT-CLOSURE:anything',
  ])('given the member key %p > then a 400 IDEMPOTENCY_KEY_RESERVED', (key) => {
    let thrown: unknown;
    try {
      assertMemberIdempotencyKeyAllowed(key);
    } catch (error) {
      thrown = error;
    }

    expect(thrown).toBeInstanceOf(BadRequestException);
    expect(thrown).toMatchObject({
      status: 400,
      response: {
        statusCode: 400,
        code: 'IDEMPOTENCY_KEY_RESERVED',
        message:
          'This Idempotency-Key is reserved. Send the request again with a different key.',
      },
    });
  });

  it.each([
    undefined,
    null,
    '',
    'idem-normal-bank-transfer',
    'legacy:3f1c',
    'account-closure',
    'my-account-closure:v1',
    'accountclosure:v1',
  ])('given the member key %p > then it is allowed', (key) => {
    expect(() =>
      assertMemberIdempotencyKeyAllowed(key as string | null | undefined),
    ).not.toThrow();
  });
});
