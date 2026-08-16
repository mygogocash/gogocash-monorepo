import {
  BadRequestException,
  ServiceUnavailableException,
} from '@nestjs/common';
import {
  assertPayoutRailAllowedForMarket,
  assertProductionClosedWithdrawalContainment,
  assertWithdrawalRequestsEnabled,
  assertWithdrawalRequestsEnabledForMarket,
  assertWithdrawalSettlementsEnabled,
  assertWithdrawalsEnabled,
  isWithdrawalRequestsEnabled,
  isWithdrawalRequestsEnabledForMarket,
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

// #1906: the stablecoin-only rule was previously enforced nowhere on the
// server — `resolvePayoutMethodTabs` computed an allowed-rail list on the
// client and only a single boolean was read from it, so a VN member could file
// a THB bank withdrawal no operator could settle.
describe('per-market payout rail policy (#1906)', () => {
  it('refuses the Thai fiat rails for a stablecoin-only market', () => {
    for (const market of ['VN', 'PH', 'LA']) {
      expect(() => assertPayoutRailAllowedForMarket(market, 'bank')).toThrow(
        BadRequestException,
      );
      expect(() =>
        assertPayoutRailAllowedForMarket(market, 'promptpay'),
      ).toThrow(BadRequestException);
      expect(() =>
        assertPayoutRailAllowedForMarket(market, 'crypto'),
      ).not.toThrow();
    }
  });

  it('leaves every Thai rail open, including for legacy accounts with no market', () => {
    for (const market of ['TH', 'th', ' th ', undefined, null, '']) {
      expect(() =>
        assertPayoutRailAllowedForMarket(market, 'bank'),
      ).not.toThrow();
      expect(() =>
        assertPayoutRailAllowedForMarket(market, 'promptpay'),
      ).not.toThrow();
      expect(() =>
        assertPayoutRailAllowedForMarket(market, 'crypto'),
      ).not.toThrow();
    }
  });

  it('rejects as a permanent policy block, not a temporary pause', () => {
    // The kill-switch valves throw ServiceUnavailable with "temporarily
    // paused" copy. A rail a market does not have will never open by retrying,
    // so reusing that shape would promise a recovery that never comes.
    try {
      assertPayoutRailAllowedForMarket('VN', 'bank');
      throw new Error('expected a rejection');
    } catch (error) {
      expect(error).toBeInstanceOf(BadRequestException);
      expect(error).not.toBeInstanceOf(ServiceUnavailableException);
      expect((error as BadRequestException).message).toContain('VN');
      expect((error as BadRequestException).message).not.toContain(
        'temporarily',
      );
    }
  });

  it('an unrecognised market resolves to the default market rather than locking the member out', () => {
    expect(() => assertPayoutRailAllowedForMarket('ZZ', 'bank')).not.toThrow();
  });
});

describe('per-market request switch (M1)', () => {
  it('pauses exactly one market while others flow', () => {
    // VN and PH launched so this isolates the valve; launch gating itself is
    // covered separately below (#1923).
    const env = {
      LAUNCHED_MARKETS: 'VN,PH',
      WITHDRAWAL_REQUESTS_ENABLED_VN: 'false',
    } as NodeJS.ProcessEnv;
    expect(isWithdrawalRequestsEnabledForMarket('VN', env)).toBe(false);
    expect(isWithdrawalRequestsEnabledForMarket('TH', env)).toBe(true);
    expect(isWithdrawalRequestsEnabledForMarket('PH', env)).toBe(true);
    expect(() => assertWithdrawalRequestsEnabledForMarket('VN', env)).toThrow(
      ServiceUnavailableException,
    );
  });

  it('global switches always win over a per-market open', () => {
    const env = {
      WITHDRAWALS_ENABLED: 'false',
      WITHDRAWAL_REQUESTS_ENABLED_VN: 'true',
    } as NodeJS.ProcessEnv;
    expect(isWithdrawalRequestsEnabledForMarket('VN', env)).toBe(false);
  });

  it('absent market or unset per-market variable falls back to global posture', () => {
    expect(
      isWithdrawalRequestsEnabledForMarket(undefined, {} as NodeJS.ProcessEnv),
    ).toBe(true);
    expect(
      isWithdrawalRequestsEnabledForMarket('', {} as NodeJS.ProcessEnv),
    ).toBe(true);
    expect(
      isWithdrawalRequestsEnabledForMarket('VN', {
        LAUNCHED_MARKETS: 'VN',
      } as NodeJS.ProcessEnv),
    ).toBe(true);
    // Only the literal 'false' pauses — a typo never silently stops payouts.
    // (Launch is the exception, and is asserted separately: an unlaunched
    // market refuses intake regardless of this variable.)
    expect(
      isWithdrawalRequestsEnabledForMarket('VN', {
        LAUNCHED_MARKETS: 'VN',
        WITHDRAWAL_REQUESTS_ENABLED_VN: 'flase',
      } as NodeJS.ProcessEnv),
    ).toBe(true);
  });
});

/**
 * #1923. The literal-'false' idiom above is deliberate and stays: for a live
 * market, a dropped or typo'd variable must never silently pause real payouts.
 * That reasoning inverts for a market nobody has opened — there the worse
 * failure is an unproven USD/stablecoin lane being reachable — so launch is the
 * one dimension that is opt-IN.
 */
describe('per-market launch gating (#1923)', () => {
  it('given an unlaunched market > then intake is refused however open everything else is', () => {
    const env = {
      WITHDRAWALS_ENABLED: 'true',
      WITHDRAWAL_REQUESTS_ENABLED: 'true',
      WITHDRAWAL_REQUESTS_ENABLED_VN: 'true',
    } as NodeJS.ProcessEnv;
    expect(isWithdrawalRequestsEnabledForMarket('VN', env)).toBe(false);
    expect(() => assertWithdrawalRequestsEnabledForMarket('VN', env)).toThrow(
      ServiceUnavailableException,
    );
  });

  it('given a launched market and no per-market variable > then it flows', () => {
    // Launching is what opens the market; the valve stays an override for
    // pausing it again, not a second thing to remember on launch day.
    const env = { LAUNCHED_MARKETS: 'VN' } as NodeJS.ProcessEnv;
    expect(isWithdrawalRequestsEnabledForMarket('VN', env)).toBe(true);
  });

  it('given a launched market explicitly paused > then the valve still wins', () => {
    const env = {
      LAUNCHED_MARKETS: 'VN',
      WITHDRAWAL_REQUESTS_ENABLED_VN: 'false',
    } as NodeJS.ProcessEnv;
    expect(isWithdrawalRequestsEnabledForMarket('VN', env)).toBe(false);
  });

  it('given the home market > then launch gating never blocks it', () => {
    // TH is always launched; gating it would pause the live business the
    // moment this shipped.
    expect(
      isWithdrawalRequestsEnabledForMarket('TH', {} as NodeJS.ProcessEnv),
    ).toBe(true);
  });

  it('given an absent or malformed market > then the global posture still decides', () => {
    // Every pre-market account carries no market at all — they must keep
    // flowing exactly as before.
    for (const market of [undefined, '', '   ', 'SEA']) {
      expect(
        isWithdrawalRequestsEnabledForMarket(market, {} as NodeJS.ProcessEnv),
      ).toBe(true);
    }
  });
});

describe('assertProductionClosedWithdrawalContainment', () => {
  it('given closed testing is not explicitly enabled > then preserves normal runtime defaults', () => {
    expect(() =>
      assertProductionClosedWithdrawalContainment({
        PRODUCTION_CLOSED_TEST_MODE: 'false',
      }),
    ).not.toThrow();
    expect(() => assertProductionClosedWithdrawalContainment({})).not.toThrow();
  });

  it('given a malformed closed-test mode > then startup fails instead of silently ignoring it', () => {
    expect(() =>
      assertProductionClosedWithdrawalContainment({
        PRODUCTION_CLOSED_TEST_MODE: 'TRUE',
      }),
    ).toThrow(
      'PRODUCTION_CLOSED_TEST_MODE must equal the literal true or false',
    );
  });

  it('given closed testing has the required explicit posture > then startup is allowed', () => {
    expect(() =>
      assertProductionClosedWithdrawalContainment({
        PRODUCTION_CLOSED_TEST_MODE: 'true',
        WITHDRAWALS_ENABLED: 'true',
        WITHDRAWAL_REQUESTS_ENABLED: 'true',
        WITHDRAWAL_SETTLEMENTS_ENABLED: 'false',
      }),
    ).not.toThrow();
  });

  it('given closed testing leaves settlement implicit > then startup fails closed', () => {
    expect(() =>
      assertProductionClosedWithdrawalContainment({
        PRODUCTION_CLOSED_TEST_MODE: 'true',
        WITHDRAWALS_ENABLED: 'true',
        WITHDRAWAL_REQUESTS_ENABLED: 'true',
      }),
    ).toThrow(
      'PRODUCTION_CLOSED_TEST_MODE requires WITHDRAWAL_SETTLEMENTS_ENABLED=false',
    );
  });

  it('given closed testing uses any non-exact control value > then startup reports every required correction', () => {
    expect(() =>
      assertProductionClosedWithdrawalContainment({
        PRODUCTION_CLOSED_TEST_MODE: 'true',
        WITHDRAWALS_ENABLED: 'TRUE',
        WITHDRAWAL_REQUESTS_ENABLED: '1',
        WITHDRAWAL_SETTLEMENTS_ENABLED: ' false',
      }),
    ).toThrow(
      'PRODUCTION_CLOSED_TEST_MODE requires WITHDRAWALS_ENABLED=true, WITHDRAWAL_REQUESTS_ENABLED=true, WITHDRAWAL_SETTLEMENTS_ENABLED=false',
    );
  });
});
