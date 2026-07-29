import { ServiceUnavailableException } from '@nestjs/common';
import {
  assertWithdrawalRequestsEnabled,
  assertWithdrawalSettlementsEnabled,
  assertWithdrawalsEnabled,
  isWithdrawalRequestsEnabled,
  isWithdrawalSettlementsEnabled,
  isWithdrawalsEnabled,
} from './withdraw-gate';

describe('isWithdrawalsEnabled', () => {
  it('given the literal string false > then withdrawals are disabled', () => {
    expect(isWithdrawalsEnabled('false')).toBe(false);
  });

  it('given undefined (var not set) > then withdrawals stay enabled (fail-open for payouts)', () => {
    expect(isWithdrawalsEnabled(undefined)).toBe(true);
  });

  it('given non-literal variants > then withdrawals stay enabled (exact-match idiom)', () => {
    expect(isWithdrawalsEnabled('FALSE')).toBe(true);
    expect(isWithdrawalsEnabled('0')).toBe(true);
    expect(isWithdrawalsEnabled(' false')).toBe(true);
    expect(isWithdrawalsEnabled('true')).toBe(true);
  });
});

describe('assertWithdrawalsEnabled', () => {
  it('given false > then throws ServiceUnavailableException (clean 503, not a crash)', () => {
    expect(() => assertWithdrawalsEnabled('false')).toThrow(
      ServiceUnavailableException,
    );
  });

  it('given enabled > then does not throw', () => {
    expect(() => assertWithdrawalsEnabled('true')).not.toThrow();
    expect(() => assertWithdrawalsEnabled(undefined)).not.toThrow();
  });
});

describe('split withdrawal controls', () => {
  it('given the master flag is false > then requests and settlements both fail closed', () => {
    expect(isWithdrawalRequestsEnabled(undefined, 'false')).toBe(false);
    expect(isWithdrawalSettlementsEnabled(undefined, 'false')).toBe(false);
    expect(() => assertWithdrawalRequestsEnabled(undefined, 'false')).toThrow(
      ServiceUnavailableException,
    );
    expect(() =>
      assertWithdrawalSettlementsEnabled(undefined, 'false'),
    ).toThrow(ServiceUnavailableException);
  });

  it('given only requests are false > then new requests stop while settlements can continue', () => {
    expect(isWithdrawalRequestsEnabled('false', 'true')).toBe(false);
    expect(isWithdrawalSettlementsEnabled(undefined, 'true')).toBe(true);
  });

  it('given only settlements are false > then requests can queue without money movement', () => {
    expect(isWithdrawalRequestsEnabled(undefined, 'true')).toBe(true);
    expect(isWithdrawalSettlementsEnabled('false', 'true')).toBe(false);
  });

  it('given split flags are unset > then existing default-enabled behavior is preserved', () => {
    expect(isWithdrawalRequestsEnabled(undefined, undefined)).toBe(true);
    expect(isWithdrawalSettlementsEnabled(undefined, undefined)).toBe(true);
  });
});
