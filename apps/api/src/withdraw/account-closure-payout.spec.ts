import {
  BadRequestException,
  ConflictException,
  HttpException,
  ServiceUnavailableException,
} from '@nestjs/common';

import { DuplicateKeyError } from 'src/data-access/duplicate-key.error';
import {
  ACCOUNT_CLOSURE_ALREADY_FILED,
  ACCOUNT_CLOSURE_BALANCE_CHANGED,
  ACCOUNT_CLOSURE_PAYOUT_IDEMPOTENCY_KEY,
  closurePayoutAmountThb,
  closurePayoutKeyMongoMatch,
  closurePayoutKeyPrefixBounds,
  closurePayoutSkipReasonOf,
  isAccountClosurePayoutEnabled,
  isAccountClosurePayoutKey,
  pickClosurePayoutMethod,
  resolveClosurePayoutFilingSlot,
} from './account-closure-payout';
import { WithdrawBlockedError } from './withdraw-analytics';

const at = (iso: string) => new Date(iso);

describe('account closure payout rules (#3113 decision 17)', () => {
  it('uses account-closure:v1 as the base key for the first closure payout attempt', () => {
    expect(ACCOUNT_CLOSURE_PAYOUT_IDEMPOTENCY_KEY).toBe('account-closure:v1');
  });

  describe('closure payout key family & re-filing slot (#3113 Call 4)', () => {
    it('closurePayoutKeyPrefixBounds frames every re-file key under baseKey:', () => {
      expect(closurePayoutKeyPrefixBounds()).toEqual({
        lower: 'account-closure:v1:',
        upper: 'account-closure:v1;',
      });
      expect(closurePayoutKeyPrefixBounds('account-closure:v2')).toEqual({
        lower: 'account-closure:v2:',
        upper: 'account-closure:v2;',
      });
    });

    it('closurePayoutKeyMongoMatch returns a fresh $or filter per call', () => {
      const first = closurePayoutKeyMongoMatch();
      const second = closurePayoutKeyMongoMatch();
      expect(first).not.toBe(second);
      expect(first).toEqual({
        $or: [
          { idempotency_key: 'account-closure:v1' },
          {
            idempotency_key: {
              $gte: 'account-closure:v1:',
              $lt: 'account-closure:v1;',
            },
          },
        ],
      });
    });

    it.each([
      ['account-closure:v1', true],
      ['account-closure:v1:2', true],
      ['account-closure:v1:10', true],
      // #3113 founder decision 1C (11 Dec 2026): no limit on attempts, so an
      // 11th attempt key is a closure key. Only the parse bound remains.
      ['account-closure:v1:11', true],
      ['account-closure:v1:1000000', true],
      ['account-closure:v1:1000001', false],
      ['account-closure:v1:', false],
      ['account-closure:v1:0', false],
      ['account-closure:v1:1', false],
      ['account-closure:v1:foo', false],
      ['account-closure:v2', false],
      ['account-closure:v10', false],
      ['ACCOUNT-CLOSURE:V1', false],
      ['ACCOUNT-CLOSURE:V1:2', false],
      ['account-closure:', false],
      ['withdraw:1', false],
      [undefined, false],
      [null, false],
      [123, false],
    ])('isAccountClosurePayoutKey(%p) => %p', (key, expected) => {
      expect(isAccountClosurePayoutKey(key)).toBe(expected);
    });

    // #3113 founder decision 1C (11 Dec 2026): no limit on closure payout
    // attempts. Replaces the 10-attempt cap (Call 4 H2).
    // https://github.com/mygogocash/gogocash-monorepo/issues/3113#issuecomment-7620313302
    it.each([10, 11, 25])(
      'given %p released closure payouts > the next attempt is still available (no attempt limit)',
      (released) => {
        const prior = Array.from({ length: released }, (_, i) => ({
          _id: `w${i + 1}`,
          idempotency_key:
            i === 0 ? 'account-closure:v1' : `account-closure:v1:${i + 1}`,
          status: i % 2 === 0 ? 'rejected' : 'returned',
        }));
        expect(resolveClosurePayoutFilingSlot(prior)).toEqual({
          kind: 'available',
          idempotencyKey: `account-closure:v1:${released + 1}`,
        });
      },
    );

    it('given one released prior key at attempt 10 > attempt 11 is available (no attempt limit)', () => {
      expect(
        resolveClosurePayoutFilingSlot([
          {
            _id: 'w1',
            idempotency_key: 'account-closure:v1:10',
            status: 'rejected',
          },
        ]),
      ).toEqual({ kind: 'available', idempotencyKey: 'account-closure:v1:11' });
    });

    it('given no prior closure payout > attempt 1 uses account-closure:v1', () => {
      expect(resolveClosurePayoutFilingSlot([])).toEqual({
        kind: 'available',
        idempotencyKey: 'account-closure:v1',
      });
    });

    it.each(['rejected', 'returned', 'REJECTED', ' Returned '])(
      'given one prior closure payout in %p > attempt 2 uses account-closure:v1:2',
      (status) => {
        expect(
          resolveClosurePayoutFilingSlot([
            {
              _id: 'w1',
              idempotency_key: 'account-closure:v1',
              status,
            },
          ]),
        ).toEqual({
          kind: 'available',
          idempotencyKey: 'account-closure:v1:2',
        });
      },
    );

    it('given multiple prior released closure payouts > advances deterministically past the highest attempt', () => {
      expect(
        resolveClosurePayoutFilingSlot([
          {
            _id: 'w1',
            idempotency_key: 'account-closure:v1',
            status: 'rejected',
          },
          {
            _id: 'w2',
            idempotency_key: 'account-closure:v1:2',
            status: 'returned',
          },
        ]),
      ).toEqual({
        kind: 'available',
        idempotencyKey: 'account-closure:v1:3',
      });
      // Gap in numbering: never collides with an existing attempt key.
      expect(
        resolveClosurePayoutFilingSlot([
          {
            _id: 'w1',
            idempotency_key: 'account-closure:v1',
            status: 'rejected',
          },
          {
            _id: 'w5',
            idempotency_key: 'account-closure:v1:5',
            status: 'returned',
          },
        ]),
      ).toEqual({
        kind: 'available',
        idempotencyKey: 'account-closure:v1:6',
      });
    });

    it('given a prior key with an out-of-range or non-numeric suffix > picks a safe collision-free attempt key', () => {
      expect(
        resolveClosurePayoutFilingSlot([
          {
            _id: 'w1',
            idempotency_key: 'account-closure:v1:9007199254740991',
            status: 'rejected',
          },
          {
            _id: 'w2',
            idempotency_key: 'account-closure:v1:weird',
            status: 'returned',
          },
        ]),
      ).toEqual({
        kind: 'available',
        idempotencyKey: 'account-closure:v1:3',
      });
    });

    it.each([
      'pending',
      'awaiting_payout_details',
      'approved',
      'paid',
      'completed',
      'Pending ',
      'APPROVED',
      'processing',
      '',
      null,
      undefined,
      42,
      ['returned'],
    ])(
      'given any prior closure payout in non-released status %p > blocked (fail closed)',
      (status) => {
        expect(
          resolveClosurePayoutFilingSlot([
            {
              _id: 'w1',
              idempotency_key: 'account-closure:v1',
              status: 'rejected',
            },
            {
              _id: 'w2',
              idempotency_key: 'account-closure:v1:2',
              status,
            },
          ]),
        ).toEqual({ kind: 'blocked' });
      },
    );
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
        'a Postgres unique violation (23505)',
        Object.assign(new Error('duplicate'), { code: '23505' }),
        'already_filed',
      ],
      ['a port DuplicateKeyError', new DuplicateKeyError(), 'already_filed'],
      [
        'an active or settled closure payout under the member lock (#3113 Call 4)',
        new ConflictException({
          statusCode: 409,
          code: ACCOUNT_CLOSURE_ALREADY_FILED,
          message: 'x',
        }),
        'already_filed',
      ],
      [
        'locked available balance changed between plan and write (#3113 Call 4)',
        new ConflictException({
          statusCode: 409,
          code: ACCOUNT_CLOSURE_BALANCE_CHANGED,
          message: 'x',
        }),
        'balance_changed',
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
