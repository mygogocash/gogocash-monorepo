import {
  BadRequestException,
  ServiceUnavailableException,
} from '@nestjs/common';

import {
  COMPILED_COUNTRIES,
  type CountryRecord,
  type MarketAvailabilityRowLike,
  resolveMarketAvailability,
} from '@gogocash/contracts';

import {
  assertMarketWithdrawalOpen,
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
  isMarketWithdrawalOpen,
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
    for (const market of ['VN', 'PH', 'LA', 'ID', 'SG', 'MY', 'MM']) {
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

  it('an unrecognised ISO-2 is fail-closed rather than inheriting Thai bank rails', () => {
    expect(() => assertPayoutRailAllowedForMarket('ZZ', 'bank')).toThrow(
      BadRequestException,
    );
    expect(() => assertPayoutRailAllowedForMarket('ZZ', 'crypto')).toThrow(
      BadRequestException,
    );
  });

  it('honours registry rails for a created country beyond the seed', () => {
    const cambodia: CountryRecord = {
      iso2: 'KH',
      name: 'Cambodia',
      timezone: 'Asia/Phnom_Penh',
      locale_ids: ['en'],
      payout_rails: ['crypto'],
      fee_lane: 'USD',
    };
    const countries = [...COMPILED_COUNTRIES, cambodia];
    expect(() =>
      assertPayoutRailAllowedForMarket('KH', 'crypto', countries),
    ).not.toThrow();
    expect(() =>
      assertPayoutRailAllowedForMarket('KH', 'bank', countries),
    ).toThrow(BadRequestException);
    expect(() => assertPayoutRailAllowedForMarket('KH', 'crypto')).toThrow(
      BadRequestException,
    );
  });
});

/**
 * The per-market state is no longer read from the environment. `availability`
 * arrives as the resolved `market_availability` rows, so these fixtures record
 * rows rather than variables — the same rows the admin panel writes.
 */
const availabilityOf = (...rows: MarketAvailabilityRowLike[]) =>
  resolveMarketAvailability(rows);

/** No rows recorded at all: only the home market is open. */
const NO_ROWS = availabilityOf();

const NO_ENV = {} as NodeJS.ProcessEnv;

describe('per-market request switch (M1)', () => {
  it('pauses exactly one market while others flow', () => {
    // VN and PH launched so this isolates the brake; launch gating itself is
    // covered separately below (#1923).
    const availability = availabilityOf(
      { market: 'VN', launched: true, withdrawals_enabled: false },
      { market: 'PH', launched: true },
    );
    expect(
      isWithdrawalRequestsEnabledForMarket('VN', availability, NO_ENV),
    ).toBe(false);
    expect(
      isWithdrawalRequestsEnabledForMarket('TH', availability, NO_ENV),
    ).toBe(true);
    expect(
      isWithdrawalRequestsEnabledForMarket('PH', availability, NO_ENV),
    ).toBe(true);
    expect(() =>
      assertWithdrawalRequestsEnabledForMarket('VN', availability, NO_ENV),
    ).toThrow(ServiceUnavailableException);
  });

  it('global switches always win over a per-market open', () => {
    // The masters stayed in the environment deliberately: they are the
    // emergency brake, and pulling them must not depend on a database read.
    const env = { WITHDRAWALS_ENABLED: 'false' } as NodeJS.ProcessEnv;
    const availability = availabilityOf({
      market: 'VN',
      launched: true,
      withdrawals_enabled: true,
    });
    expect(isWithdrawalRequestsEnabledForMarket('VN', availability, env)).toBe(
      false,
    );
  });

  it('absent market or absent brake opinion falls back to the open posture', () => {
    expect(
      isWithdrawalRequestsEnabledForMarket(undefined, NO_ROWS, NO_ENV),
    ).toBe(true);
    expect(isWithdrawalRequestsEnabledForMarket('', NO_ROWS, NO_ENV)).toBe(
      true,
    );
    // A launched market with no recorded brake keeps paying — exactly as an
    // unset `WITHDRAWAL_REQUESTS_ENABLED_<MARKET>` never paused one. A dropped
    // row must not be able to stop a live market.
    expect(
      isWithdrawalRequestsEnabledForMarket(
        'VN',
        availabilityOf({ market: 'VN', launched: true }),
        NO_ENV,
      ),
    ).toBe(true);
    // Only a real boolean is an opinion. A stringly-typed `"false"` from a bad
    // write is ignored rather than coerced, which is the recorded-row analogue
    // of the old exact-match idiom: a typo never silently stops payouts.
    expect(
      isWithdrawalRequestsEnabledForMarket(
        'VN',
        availabilityOf({
          market: 'VN',
          launched: true,
          withdrawals_enabled: 'false',
        }),
        NO_ENV,
      ),
    ).toBe(true);
  });
});

/**
 * #1923. The opt-OUT idiom above is deliberate and stays: for a live market, a
 * dropped or malformed brake must never silently pause real payouts. That
 * reasoning inverts for a market nobody has opened — there the worse failure is
 * an unproven USD/stablecoin lane being reachable — so launch is the one
 * dimension that is opt-IN.
 */
describe('per-market launch gating (#1923)', () => {
  it('given an unlaunched market > then intake is refused however open everything else is', () => {
    const env = {
      WITHDRAWALS_ENABLED: 'true',
      WITHDRAWAL_REQUESTS_ENABLED: 'true',
    } as NodeJS.ProcessEnv;
    // The brake is explicitly released and the market is still closed.
    const availability = availabilityOf({
      market: 'VN',
      launched: false,
      withdrawals_enabled: true,
    });
    expect(isWithdrawalRequestsEnabledForMarket('VN', availability, env)).toBe(
      false,
    );
    expect(() =>
      assertWithdrawalRequestsEnabledForMarket('VN', availability, env),
    ).toThrow(ServiceUnavailableException);
  });

  it('given no recorded row at all > then a non-home market is closed', () => {
    // Mirrors unset `LAUNCHED_MARKETS`: silence means "not launched", never
    // "launched by default".
    expect(isWithdrawalRequestsEnabledForMarket('VN', NO_ROWS, NO_ENV)).toBe(
      false,
    );
  });

  it('given a launched market and no brake opinion > then it flows', () => {
    // Launching is what opens the market; the brake stays an override for
    // pausing it again, not a second thing to remember on launch day.
    expect(
      isWithdrawalRequestsEnabledForMarket(
        'VN',
        availabilityOf({ market: 'VN', launched: true }),
        NO_ENV,
      ),
    ).toBe(true);
  });

  it('given a launched market explicitly paused > then the brake still wins', () => {
    expect(
      isWithdrawalRequestsEnabledForMarket(
        'VN',
        availabilityOf({
          market: 'VN',
          launched: true,
          withdrawals_enabled: false,
        }),
        NO_ENV,
      ),
    ).toBe(false);
  });

  it('given the home market > then launch gating never blocks it', () => {
    // TH is always launched; gating it would pause the live business the
    // moment this shipped. Even a row claiming otherwise cannot close it.
    expect(isWithdrawalRequestsEnabledForMarket('TH', NO_ROWS, NO_ENV)).toBe(
      true,
    );
    expect(
      isWithdrawalRequestsEnabledForMarket(
        'TH',
        availabilityOf({ market: 'TH', launched: false }),
        NO_ENV,
      ),
    ).toBe(true);
  });

  it('given an absent or malformed market > then the global posture still decides', () => {
    // Every pre-market account carries no market at all — they must keep
    // flowing exactly as before.
    for (const market of [undefined, '', '   ', 'SEA']) {
      expect(
        isWithdrawalRequestsEnabledForMarket(market, NO_ROWS, NO_ENV),
      ).toBe(true);
    }
  });

  it('given a two-letter market this build does not know > then intake is refused', () => {
    // 'SG' parses as a market code but resolves to no state. Unknown must not
    // inherit the home market's open brake.
    expect(isWithdrawalRequestsEnabledForMarket('SG', NO_ROWS, NO_ENV)).toBe(
      false,
    );
  });
});

// Signature issuance honours the market's own state but not the global
// request switch, which the runbook scopes to bank-transfer and MiniPay.
describe('market-only valve (getSign)', () => {
  it('given a closed or braked market > then it refuses', () => {
    expect(
      isMarketWithdrawalOpen(
        'VN',
        availabilityOf({ market: 'VN', launched: false }),
      ),
    ).toBe(false);
    expect(() =>
      assertMarketWithdrawalOpen(
        'VN',
        availabilityOf({
          market: 'VN',
          launched: true,
          withdrawals_enabled: false,
        }),
      ),
    ).toThrow(ServiceUnavailableException);
  });

  it('given WITHDRAWAL_REQUESTS_ENABLED=false > then an open market stays open', () => {
    const previous = process.env.WITHDRAWAL_REQUESTS_ENABLED;
    process.env.WITHDRAWAL_REQUESTS_ENABLED = 'false';
    try {
      expect(
        isMarketWithdrawalOpen(
          'VN',
          availabilityOf({ market: 'VN', launched: true }),
        ),
      ).toBe(true);
    } finally {
      if (previous === undefined) {
        delete process.env.WITHDRAWAL_REQUESTS_ENABLED;
      } else {
        process.env.WITHDRAWAL_REQUESTS_ENABLED = previous;
      }
    }
  });

  it('given the home market or an absent market > then it stays open', () => {
    for (const market of ['TH', undefined, '', 'SEA']) {
      expect(isMarketWithdrawalOpen(market, NO_ROWS)).toBe(true);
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
