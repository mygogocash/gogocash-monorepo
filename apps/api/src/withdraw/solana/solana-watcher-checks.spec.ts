import { decodeStrictBase58 } from './solana-base58';
import {
  checkSolanaConservation,
  decodeSplTokenAccount,
  diffSolanaVaultConfig,
  formatSolanaLamports,
  type SolanaConservationInput,
  type SolanaVaultConfigValues,
} from './solana-watcher-checks';

const MINT = '4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU';
const VAULT = '4CyfLznBBXqSvKhsLTXgRiqHX5NoxeAe7eaMjfKVsWNG';

/**
 * Contract v0 §9.3 step 4, as bigint:
 *   Σpaid <= total_claimed - baseline_total_claimed <= Σpaid + Σinflight
 *   N_paid <= claim_count - baseline_claim_count   <= N_paid + N_inflight
 * Each bound is checked exactly at, one below and one above its edge. The
 * lower bound takes the paid rows read before the vault, the upper bound the
 * paid and in-flight rows read after it (see the service spec).
 */
describe('checkSolanaConservation', () => {
  const input = (
    over: Partial<{
      totalClaimed: bigint;
      claimCount: bigint;
    }> = {},
  ): SolanaConservationInput => ({
    observed: {
      claimCount: over.claimCount ?? 13n,
      totalClaimed: over.totalClaimed ?? 1_000_000_000n + 7_000_000n,
    },
    baseline: { claimCount: 10n, totalClaimed: 1_000_000_000n },
    // 2 paid rows worth 5 USDC, 1 in flight worth 2 USDC.
    paid: { count: 2n, sum: 5_000_000n },
    paidAndInflight: { count: 3n, sum: 7_000_000n },
  });

  it('holds with every in-flight row landed (the upper edge)', () => {
    expect(checkSolanaConservation(input())).toEqual({ ok: true });
  });

  it('holds with nothing in flight landed yet (the lower edge)', () => {
    expect(
      checkSolanaConservation(
        input({ totalClaimed: 1_005_000_000n, claimCount: 12n }),
      ),
    ).toEqual({ ok: true });
  });

  it('fails one atomic unit above Σpaid + Σinflight: an unexplained payout', () => {
    expect(
      checkSolanaConservation(input({ totalClaimed: 1_007_000_001n })),
    ).toEqual({ ok: false, violated: ['amount_above_paid_and_inflight'] });
  });

  it('fails one atomic unit below Σpaid: a paid row the chain does not show', () => {
    expect(
      checkSolanaConservation(
        input({ totalClaimed: 1_004_999_999n, claimCount: 12n }),
      ),
    ).toEqual({ ok: false, violated: ['amount_below_paid'] });
  });

  it('fails one claim above N_paid + N_inflight', () => {
    expect(checkSolanaConservation(input({ claimCount: 14n }))).toEqual({
      ok: false,
      violated: ['count_above_paid_and_inflight'],
    });
  });

  it('fails one claim below N_paid', () => {
    expect(
      checkSolanaConservation(
        input({ claimCount: 11n, totalClaimed: 1_005_000_000n }),
      ),
    ).toEqual({ ok: false, violated: ['count_below_paid'] });
  });

  it('reports every bound that fails, amount first', () => {
    expect(
      checkSolanaConservation(
        input({ claimCount: 20n, totalClaimed: 1_100_000_000n }),
      ),
    ).toEqual({
      ok: false,
      violated: [
        'amount_above_paid_and_inflight',
        'count_above_paid_and_inflight',
      ],
    });
  });

  it('treats counters below the baseline as a violation, never as a negative pass', () => {
    expect(
      checkSolanaConservation({
        observed: { claimCount: 9n, totalClaimed: 999_999_999n },
        baseline: { claimCount: 10n, totalClaimed: 1_000_000_000n },
        paid: { count: 0n, sum: 0n },
        paidAndInflight: { count: 0n, sum: 0n },
      }),
    ).toEqual({
      ok: false,
      violated: ['amount_below_paid', 'count_below_paid'],
    });
  });

  it('takes each bound from its own read: a row paid after the vault read raises only the upper bound', () => {
    // Before the vault read: 2 paid (5 USDC). After it: the in-flight row
    // finalized too, so the upper read holds 3 paid and nothing in flight.
    expect(
      checkSolanaConservation({
        ...input({ totalClaimed: 1_005_000_000n, claimCount: 12n }),
        paid: { count: 2n, sum: 5_000_000n },
        paidAndInflight: { count: 3n, sum: 7_000_000n },
      }),
    ).toEqual({ ok: true });
  });

  it('is exact beyond 2^53 (bigint, never Number)', () => {
    const big = 2n ** 63n;
    expect(
      checkSolanaConservation({
        observed: { claimCount: 1n, totalClaimed: big + 1n },
        baseline: { claimCount: 0n, totalClaimed: big },
        paid: { count: 0n, sum: 0n },
        paidAndInflight: { count: 1n, sum: 1n },
      }),
    ).toEqual({ ok: true });
    expect(
      checkSolanaConservation({
        observed: { claimCount: 1n, totalClaimed: big + 2n },
        baseline: { claimCount: 0n, totalClaimed: big },
        paid: { count: 0n, sum: 0n },
        paidAndInflight: { count: 1n, sum: 1n },
      }).ok,
    ).toBe(false);
  });
});

/** §9.3 step 1: the five role and cap values compared with the expectation. */
describe('diffSolanaVaultConfig', () => {
  const expected: SolanaVaultConfigValues = {
    admin: 'HupSGTuM8ra7TEsYhF4M2NuDt3iEPQVJv3WGnrtDg9D4',
    guardian: MINT,
    claim_authority: VAULT,
    max_per_claim: '5000000',
    max_per_day: '20000000',
  };

  it('returns nothing when every value is equal', () => {
    expect(diffSolanaVaultConfig(expected, { ...expected })).toEqual([]);
  });

  it('names each changed field, in contract order', () => {
    expect(
      diffSolanaVaultConfig(expected, {
        ...expected,
        max_per_day: '30000000',
        admin: VAULT,
      }),
    ).toEqual(['admin', 'max_per_day']);
  });

  it('compares base58 case-sensitively', () => {
    expect(
      diffSolanaVaultConfig(expected, {
        ...expected,
        guardian: MINT.toLowerCase(),
      }),
    ).toEqual(['guardian']);
  });
});

/** Classic SPL Token account, 165 bytes: mint, owner, amount u64 LE, state. */
describe('decodeSplTokenAccount', () => {
  const account = (amount: bigint, state = 1, length = 165) => {
    const data = new Uint8Array(length);
    data.set(decodeStrictBase58(MINT, 32)!, 0);
    data.set(decodeStrictBase58(VAULT, 32)!, 32);
    new DataView(data.buffer).setBigUint64(64, amount, true);
    data[108] = state;
    return data;
  };

  it('reads the mint, the owner and the amount', () => {
    expect(decodeSplTokenAccount(account(12_345_678n))).toEqual({
      mint: MINT,
      owner: VAULT,
      amount: 12_345_678n,
      frozen: false,
    });
  });

  it('reads a frozen account and a u64 beyond 2^53 exactly', () => {
    expect(decodeSplTokenAccount(account(2n ** 64n - 1n, 2))).toEqual({
      mint: MINT,
      owner: VAULT,
      amount: 2n ** 64n - 1n,
      frozen: true,
    });
  });

  it.each([
    ['a short account', account(1n, 1, 164)],
    ['a Token-2022 sized account', account(1n, 1, 170)],
    ['an uninitialized account', account(1n, 0)],
    ['an unknown state', account(1n, 3)],
  ])('returns null for %s', (_label, data) => {
    expect(decodeSplTokenAccount(data)).toBeNull();
  });
});

describe('formatSolanaLamports', () => {
  it.each([
    [0n, '0'],
    [1n, '0.000000001'],
    [1_500_000_000n, '1.5'],
    [2_000_000_000n, '2'],
    [123_456_789_012n, '123.456789012'],
  ])('renders %s lamports as %s SOL', (lamports, sol) => {
    expect(formatSolanaLamports(lamports)).toBe(sol);
  });
});
