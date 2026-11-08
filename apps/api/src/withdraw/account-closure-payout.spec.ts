import {
  BadRequestException,
  ConflictException,
  HttpException,
  ServiceUnavailableException,
} from '@nestjs/common';

import {
  ACCOUNT_CLOSURE_PAYOUT_IDEMPOTENCY_KEY,
  closurePayoutAmountThb,
  closurePayoutSkipReasonOf,
  isAccountClosurePayoutEnabled,
  pickClosurePayoutMethod,
} from './account-closure-payout';
import { WithdrawBlockedError } from './withdraw-analytics';

const at = (iso: string) => new Date(iso);

describe('account closure payout rules (#3113 decision 17)', () => {
  it('uses one fixed key, so an account can hold only one closure payout', () => {
    expect(ACCOUNT_CLOSURE_PAYOUT_IDEMPOTENCY_KEY).toBe('account-closure:v1');
  });

  describe('isAccountClosurePayoutEnabled', () => {
    it.each(['1', 'true'])('given %p > then it is on', (value) => {
      expect(
        isAccountClosurePayoutEnabled({
          ACCOUNT_CLOSURE_PAYOUT_ENABLED: value,
        }),
      ).toBe(true);
    });

    it.each([undefined, '', '0', 'false', 'TRUE', 'yes', ' 1', '1 '])(
      'given %p > then it is off',
      (value) => {
        expect(
          isAccountClosurePayoutEnabled({
            ACCOUNT_CLOSURE_PAYOUT_ENABLED: value,
          }),
        ).toBe(false);
      },
    );
  });

  describe('pickClosurePayoutMethod', () => {
    it('given no saved method > then there is none', () => {
      expect(pickClosurePayoutMethod([])).toBeNull();
    });

    it('given several > then the default one wins, trimmed, with account_no as the account number', () => {
      expect(
        pickClosurePayoutMethod([
          {
            _id: 'a',
            account_no: '1111111111',
            account_name: 'Old',
            bank_name: 'SCB',
            is_default: false,
            updatedAt: at('2026-10-29T00:00:00Z'),
          },
          {
            _id: 'b',
            account_no: ' 0012345678 ',
            account_name: ' Alice ',
            bank_name: ' KBANK ',
            is_default: true,
            updatedAt: at('2026-01-01T00:00:00Z'),
          },
        ]),
      ).toEqual({
        account_name: 'Alice',
        account_number: '0012345678',
        bank_name: 'KBANK',
      });
    });

    it('given no default > then the most recently updated wins', () => {
      expect(
        pickClosurePayoutMethod([
          {
            _id: 'a',
            account_no: '1111111111',
            account_name: 'Older',
            bank_name: 'SCB',
            updatedAt: at('2026-01-01T00:00:00Z'),
          },
          {
            _id: 'b',
            account_no: '2222222222',
            account_name: 'Newer',
            bank_name: 'BBL',
            updatedAt: at('2026-10-01T00:00:00Z'),
          },
        ])?.account_name,
      ).toBe('Newer');
    });

    it('given a method a returned transfer flagged > then it is never picked', () => {
      const flagged = {
        _id: 'a',
        account_no: '1111111111',
        account_name: 'Flagged',
        bank_name: 'SCB',
        is_default: true,
        needs_update_at: at('2026-10-20T00:00:00Z'),
      };
      expect(pickClosurePayoutMethod([flagged])).toBeNull();
      expect(
        pickClosurePayoutMethod([
          flagged,
          {
            _id: 'b',
            account_no: '2222222222',
            account_name: 'Clean',
            bank_name: 'BBL',
            needs_update_at: null,
          },
        ])?.account_name,
      ).toBe('Clean');
    });

    it('given a method with a blank field > then it is skipped', () => {
      expect(
        pickClosurePayoutMethod([
          {
            _id: 'a',
            account_no: '',
            account_name: 'No number',
            bank_name: 'SCB',
          },
          {
            _id: 'b',
            account_no: '3333333333',
            account_name: '  ',
            bank_name: 'SCB',
          },
          {
            _id: 'c',
            account_no: '4444444444',
            account_name: 'No bank',
            bank_name: '',
          },
        ]),
      ).toBeNull();
    });
  });

  describe('closurePayoutAmountThb', () => {
    it.each([
      [1234.567, 1234.56],
      [50, 50],
      [49.999, 49.99],
      [0.1 + 0.2, 0.3],
      [0, 0],
      [-5, 0],
      [Number.NaN, 0],
      [undefined, 0],
    ])(
      'given %p > then it pays %p (whole satang, cut, never rounded)',
      (input, expected) => {
        expect(closurePayoutAmountThb(input)).toBe(expected);
      },
    );
  });

  describe('closurePayoutSkipReasonOf', () => {
    it.each([
      [
        'below the minimum',
        new WithdrawBlockedError('below_minimum', 10, 'x'),
        'below_minimum',
      ],
      [
        'the balance moved',
        new WithdrawBlockedError('insufficient_balance', 10, 'x'),
        'balance_changed',
      ],
      [
        'a frozen wallet',
        new WithdrawBlockedError('wallet_frozen', undefined, 'x', 403),
        'wallet_frozen',
      ],
      [
        'a paused block',
        new WithdrawBlockedError('withdrawals_paused', undefined, 'x', 503),
        'withdrawals_paused',
      ],
      [
        'the paused switch',
        new ServiceUnavailableException('paused'),
        'withdrawals_paused',
      ],
      [
        'a returned account',
        new ConflictException({
          statusCode: 409,
          code: 'PAYOUT_ACCOUNT_RETURNED',
          message: 'x',
        }),
        'account_returned',
      ],
      [
        'the key bound to another payout',
        new ConflictException({
          statusCode: 409,
          code: 'IDEMPOTENCY_KEY_EFFECT_MISMATCH',
          message: 'x',
        }),
        'already_filed',
      ],
      [
        'the key already settled',
        new ConflictException({
          statusCode: 409,
          code: 'IDEMPOTENCY_KEY_ALREADY_SETTLED',
          message: 'x',
        }),
        'already_filed',
      ],
      [
        'a duplicate key',
        Object.assign(new Error('E11000'), { code: 11000 }),
        'already_filed',
      ],
      [
        'a balance that cannot be read',
        new HttpException(
          {
            statusCode: 503,
            code: 'MANUAL_CASHBACK_POLICY_UNRESOLVED',
            message: 'x',
          },
          503,
        ),
        'balance_unavailable',
      ],
      [
        // #5862 R-L6: the deletion was cancelled before the filing locked
        // the member row.
        'a deletion no longer pending under the member lock',
        new ConflictException({
          statusCode: 409,
          code: 'ACCOUNT_CLOSURE_NOT_PENDING',
          message: 'x',
        }),
        'not_pending_deletion',
      ],
    ])('given %s > then %p', (_label, error, expected) => {
      expect(closurePayoutSkipReasonOf(error)).toBe(expected);
    });

    it.each([
      ['a plain error', new Error('db down')],
      ['a bad request', new BadRequestException('nope')],
      [
        'a conflict with another code',
        new ConflictException({ code: 'OTHER' }),
      ],
      ['not an error', 'boom'],
    ])(
      'given %s > then it is not a skip (the caller rethrows)',
      (_label, error) => {
        expect(closurePayoutSkipReasonOf(error)).toBeNull();
      },
    );
  });
});
