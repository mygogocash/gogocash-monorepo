import {
  HOME_MARKET,
  isMarketWithdrawalEnabled,
  resolveMarketAvailability,
} from '@gogocash/contracts';

/**
 * The market-availability resolution rules, as one definition both the API gate
 * and the admin panel read.
 *
 * These rules used to live in environment variables (`LAUNCHED_MARKETS` and
 * `WITHDRAWAL_REQUESTS_ENABLED_<MARKET>`), resolved by `market.ts` and
 * `withdraw-gate.ts`. Moving the source of truth into Mongo means the SAME
 * semantics have to survive the move, or a market silently changes state on
 * deploy — so each case below names the env behaviour it preserves.
 */
describe('resolveMarketAvailability', () => {
  it('launches only the home market when nothing is recorded', () => {
    // Preserves `LAUNCHED_MARKETS` unset meaning "only the home market is open".
    const availability = resolveMarketAvailability([]);
    expect(availability.TH.launched).toBe(true);
    expect(availability.VN.launched).toBe(false);
    expect(availability.PH.launched).toBe(false);
    expect(availability.LA.launched).toBe(false);
  });

  it('leaves withdrawals enabled where no opinion is recorded', () => {
    // Preserves `WITHDRAWAL_REQUESTS_ENABLED_<MARKET>` unset never pausing —
    // a dropped or missing row must not stop payouts.
    const availability = resolveMarketAvailability([]);
    expect(availability.TH.withdrawalsEnabled).toBe(true);
    expect(availability.PH.withdrawalsEnabled).toBe(true);
  });

  it('launches a market a row opts in', () => {
    const availability = resolveMarketAvailability([
      { market: 'PH', launched: true },
    ]);
    expect(availability.PH.launched).toBe(true);
    expect(availability.VN.launched).toBe(false);
  });

  it('pauses withdrawals for a launched market when a row says so', () => {
    const availability = resolveMarketAvailability([
      { market: 'PH', launched: true, withdrawals_enabled: false },
    ]);
    expect(availability.PH.launched).toBe(true);
    expect(availability.PH.withdrawalsEnabled).toBe(false);
  });

  it('lets the home market be braked — the emergency stop must work for TH too', () => {
    const availability = resolveMarketAvailability([
      { market: 'TH', withdrawals_enabled: false },
    ]);
    expect(availability.TH.withdrawalsEnabled).toBe(false);
  });

  it('refuses to unlaunch the home market, whatever the row claims', () => {
    // Not a safety hedge but a pre-existing structural invariant: every
    // unplaceable account falls back to the home market, so unlaunching it
    // would strand registration itself. `market.ts` documents the same rule for
    // DEFAULT_MARKET, and it has to survive the move off env.
    const availability = resolveMarketAvailability([
      { market: 'TH', launched: false },
    ]);
    expect(availability.TH.launched).toBe(true);
    expect(HOME_MARKET).toBe('TH');
  });

  it('drops rows naming a market this build does not know', () => {
    // Can only come from a newer writer or a hand-edited document. Passing an
    // unknown key through would hand callers a market they cannot resolve.
    const availability = resolveMarketAvailability([
      { market: 'SG', launched: true },
      { market: 'not-a-market', launched: true },
    ]);
    expect(Object.keys(availability).sort()).toEqual(['LA', 'PH', 'TH', 'VN']);
  });

  it('ignores non-boolean opinions rather than coercing them', () => {
    const availability = resolveMarketAvailability([
      { market: 'PH', launched: 'true', withdrawals_enabled: 0 },
    ]);
    expect(availability.PH.launched).toBe(false);
    expect(availability.PH.withdrawalsEnabled).toBe(true);
  });

  it('accepts lowercase and padded market codes', () => {
    const availability = resolveMarketAvailability([
      { market: ' ph ', launched: true },
    ]);
    expect(availability.PH.launched).toBe(true);
  });

  it('takes the last row when a market is recorded twice', () => {
    // The unique index makes this unreachable in production; the resolver still
    // must not produce a half-merged state if it ever happens.
    const availability = resolveMarketAvailability([
      { market: 'PH', launched: true },
      { market: 'PH', launched: false },
    ]);
    expect(availability.PH.launched).toBe(false);
  });
});

describe('isMarketWithdrawalEnabled', () => {
  it('refuses an unlaunched market even when its withdrawal row is enabled', () => {
    // The launch gate outranks the brake, exactly as withdraw-gate.ts:90-96
    // layered them: a market absent from LAUNCHED_MARKETS refused intake
    // regardless of the per-market switch.
    const availability = resolveMarketAvailability([
      { market: 'PH', launched: false, withdrawals_enabled: true },
    ]);
    expect(availability.PH.withdrawalsEnabled).toBe(true);
    expect(isMarketWithdrawalEnabled(availability, 'PH')).toBe(false);
  });

  it('allows a launched market with no brake', () => {
    expect(isMarketWithdrawalEnabled(resolveMarketAvailability([]), 'TH')).toBe(
      true,
    );
  });

  it('refuses a launched market whose brake is pulled', () => {
    const availability = resolveMarketAvailability([
      { market: 'PH', launched: true, withdrawals_enabled: false },
    ]);
    expect(isMarketWithdrawalEnabled(availability, 'PH')).toBe(false);
  });

  it('refuses an unrecognised market rather than falling back to the home market', () => {
    // `toWithdrawMarket` folds unknown input to TH, which is right for placing
    // an account and wrong for authorising a payout — folding here would let an
    // unknown market borrow Thailand's open brake.
    expect(isMarketWithdrawalEnabled(resolveMarketAvailability([]), 'SG')).toBe(
      false,
    );
  });
});
