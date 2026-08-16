import {
  PAYOUT_TEXT_MAX_LENGTH,
  canonicalThaiMobile,
  evaluatePayoutAccountNumber,
  evaluatePayoutBankCode,
  evaluatePayoutIdentifier,
  isPromptPayBankName,
  isPromptPayIdentifier,
} from '../../../../packages/contracts/src/index';

/**
 * Shared payout identifier rules. These previously existed ONLY in the React
 * Native money screen, so anything posted straight to the API bypassed them.
 *
 * The cases below pin the two decisions that are easy to "simplify" into a
 * production outage: PromptPay is discriminated by `bank_name` (not by a
 * `method` field, which the client never sends), and neither `bank_name` nor
 * `bank_code` is an allowlist.
 */
describe('payout identifier shared contract', () => {
  describe('PromptPay discrimination', () => {
    it.each([
      ['PromptPay (Phone)', true],
      ['PromptPay (Citizen ID)', true],
      ['promptpay', true],
      ['Kasikorn Bank', false],
      ['SCB', false],
      [undefined, false],
    ])('bank_name %s > isPromptPay=%s', (bankName, expected) => {
      expect(isPromptPayBankName(bankName as string | undefined)).toBe(
        expected,
      );
    });
  });

  describe('PromptPay identifiers', () => {
    it.each([
      ['0812345678', '10-digit mobile'],
      ['812345678', '9-digit mobile without the leading zero'],
      ['1234567890123', '13-digit citizen/tax id'],
      ['123456789012345', '15-digit e-wallet id'],
      ['081-234-5678', 'separators are stripped'],
    ])('accepts %s (%s)', (value) => {
      expect(isPromptPayIdentifier(value)).toBe(true);
    });

    it.each([
      ['12345', 'too short'],
      ['08123456789', '11 digits is neither mobile nor id'],
      ['abcdefghij', 'not digits'],
    ])('rejects %s (%s)', (value) => {
      expect(isPromptPayIdentifier(value)).toBe(false);
    });

    it('normalizes the 9-digit mobile the account-setup flow emits', () => {
      // Both client flows must agree on the same phone number.
      expect(canonicalThaiMobile('812345678')).toBe('0812345678');
      expect(canonicalThaiMobile('0812345678')).toBe('0812345678');
    });

    it('rejects the 25-digit "phone" the old client rule accepted', () => {
      // The money screen used `length < 9`, so this passed.
      const result = evaluatePayoutAccountNumber(
        '1'.repeat(25),
        'PromptPay (Phone)',
      );
      expect(result.ok).toBe(false);
      expect(result.ok === false && result.reason).toBe('promptpay_length');
    });
  });

  describe('bank account numbers', () => {
    it('accepts a normal Thai bank account number', () => {
      expect(evaluatePayoutAccountNumber('1234567890', 'Kasikorn').ok).toBe(
        true,
      );
    });

    it.each([['123'], ['1'.repeat(21)]])(
      'rejects out-of-range length %s',
      (value) => {
        const result = evaluatePayoutAccountNumber(value, 'Kasikorn');
        expect(result.ok).toBe(false);
        expect(result.ok === false && result.reason).toBe(
          'account_number_length',
        );
      },
    );

    it('rejects non-digits', () => {
      const result = evaluatePayoutAccountNumber('12ab5678', 'Kasikorn');
      expect(result.ok === false && result.reason).toBe('not_digits');
    });
  });

  describe('bank code is a shape check, never an allowlist', () => {
    it.each([['000'], ['004'], ['002'], ['PP']])(
      'accepts the real production value %s',
      (code) => {
        // resolveBankCode returns "000" for every bank except Kasikorn and
        // Bangkok Bank. An @IsIn allowlist would 400 every SCB/KTB payout.
        expect(evaluatePayoutBankCode(code).ok).toBe(true);
      },
    );

    it('rejects an over-long or non-alphanumeric code', () => {
      expect(evaluatePayoutBankCode('X'.repeat(9)).ok).toBe(false);
      expect(evaluatePayoutBankCode('00-4').ok).toBe(false);
    });
  });

  describe('free-text fields', () => {
    it('bounds length — an unbounded bank_name was persistable', () => {
      const result = evaluatePayoutIdentifier({
        bankName: 'X'.repeat(PAYOUT_TEXT_MAX_LENGTH + 1),
      });
      expect(result.ok === false && result.reason).toBe('too_long');
    });

    it('rejects control characters and newlines', () => {
      const result = evaluatePayoutIdentifier({
        accountName: `Somchai${String.fromCharCode(10)}injected`,
      });
      expect(result.ok === false && result.reason).toBe('control_char');
    });

    it('rejects whitespace-only', () => {
      const result = evaluatePayoutIdentifier({ accountName: '   ' });
      expect(result.ok === false && result.reason).toBe('empty');
    });
  });

  describe('partial payloads', () => {
    // Both payout DTOs are deliberately partial: CreateWithdrawDto is shared
    // by rails that populate different subsets, and PATCH /withdraw/methods/:id
    // sends only what changed. Absent must not mean invalid.
    it('skips fields that were not supplied', () => {
      expect(evaluatePayoutIdentifier({}).ok).toBe(true);
      expect(evaluatePayoutIdentifier({ bankCode: '000' }).ok).toBe(true);
    });

    it('routes the account number through the supplied bank_name', () => {
      // Same digits: valid as PromptPay, invalid as a 13-digit bank account is
      // fine too — what matters is that bank_name selects the rule.
      expect(
        evaluatePayoutIdentifier({
          bankName: 'PromptPay (Phone)',
          accountNumber: '0812345678',
        }).ok,
      ).toBe(true);
      expect(
        evaluatePayoutIdentifier({
          bankName: 'Kasikorn',
          accountNumber: '081',
        }).ok,
      ).toBe(false);
    });
  });
});
