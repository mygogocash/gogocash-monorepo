import { Types } from 'mongoose';

import {
  SOLANA_DAILY_LIMIT_DEFAULTS,
  SOLANA_DAILY_LIMIT_PROJECTION,
  buildSolanaDailyLimitFilter,
  evaluateSolanaDailyLimit,
  solanaUtcDayStart,
} from './solana-daily-limits';

const { maxClaimsPerDay, maxAtomicPerDay } = SOLANA_DAILY_LIMIT_DEFAULTS;

const rows = (...amounts: unknown[]) =>
  amounts.map((solana_amount_atomic) => ({ solana_amount_atomic }));

const LIMIT = { ok: false, status: 409, code: 'SOLANA_DAILY_LIMIT' } as const;

describe('Solana per-member daily limits (contract v0 §7.6)', () => {
  it('defaults to 3 claims and 20000000 atomic (20 USDC) a day', () => {
    expect(maxClaimsPerDay).toBe(3);
    expect(maxAtomicPerDay).toBe(20_000_000n);
  });

  describe('the UTC day', () => {
    it.each([
      ['2026-10-02T00:00:00.000Z', '2026-10-02T00:00:00.000Z'],
      ['2026-10-02T06:20:00.000Z', '2026-10-02T00:00:00.000Z'],
      ['2026-10-02T23:59:59.999Z', '2026-10-02T00:00:00.000Z'],
      // 06:59 in Bangkok on 3 Oct is still 2 Oct in UTC.
      ['2026-10-02T23:59:00.000+00:00', '2026-10-02T00:00:00.000Z'],
      ['2026-10-03T00:00:00.000Z', '2026-10-03T00:00:00.000Z'],
      ['2028-02-29T12:00:00.000Z', '2028-02-29T00:00:00.000Z'],
    ])('given %s > then the day starts at %s', (now, start) => {
      expect(solanaUtcDayStart(new Date(now)).toISOString()).toBe(start);
    });
  });

  it('builds the filter over this member’s non-released solana_usdc rows since UTC midnight', () => {
    const userId = new Types.ObjectId('64f000000000000000000001');
    expect(
      buildSolanaDailyLimitFilter(userId, new Date('2026-10-02T06:20:00.000Z')),
    ).toEqual({
      user_id: userId,
      method: 'solana_usdc',
      solana_claim_state: { $ne: 'released' },
      createdAt: { $gte: new Date('2026-10-02T00:00:00.000Z') },
    });
    expect(SOLANA_DAILY_LIMIT_PROJECTION).toEqual({
      _id: 0,
      solana_amount_atomic: 1,
    });
  });

  describe('the claim count', () => {
    it('given no row today > then a payout within the amount limit passes', () => {
      expect(
        evaluateSolanaDailyLimit({
          rows: [],
          payoutAtomic: 5_000_000n,
          maxClaimsPerDay,
          maxAtomicPerDay,
        }),
      ).toEqual({ ok: true });
    });

    it('given two rows today > then the third claim passes', () => {
      expect(
        evaluateSolanaDailyLimit({
          rows: rows('1000000', '1000000'),
          payoutAtomic: 1_000_000n,
          maxClaimsPerDay,
          maxAtomicPerDay,
        }),
      ).toEqual({ ok: true });
    });

    it('given three rows today > then a fourth is refused (count >= max)', () => {
      expect(
        evaluateSolanaDailyLimit({
          rows: rows('1000000', '1000000', '1000000'),
          payoutAtomic: 1_000_000n,
          maxClaimsPerDay,
          maxAtomicPerDay,
        }),
      ).toEqual({ ...LIMIT, cause: 'claims' });
    });

    it('given a claim limit of 0 > then every claim is refused', () => {
      expect(
        evaluateSolanaDailyLimit({
          rows: [],
          payoutAtomic: 1n,
          maxClaimsPerDay: 0,
          maxAtomicPerDay,
        }),
      ).toEqual({ ...LIMIT, cause: 'claims' });
    });
  });

  describe('the amount, inclusive of this request', () => {
    it('given a sum plus payout exactly at the limit > then it passes', () => {
      expect(
        evaluateSolanaDailyLimit({
          rows: rows('5000000', '10000000'),
          payoutAtomic: 5_000_000n,
          maxClaimsPerDay,
          maxAtomicPerDay,
        }),
      ).toEqual({ ok: true });
    });

    it('given one atomic unit over the limit > then it is refused', () => {
      expect(
        evaluateSolanaDailyLimit({
          rows: rows('5000000', '10000000'),
          payoutAtomic: 5_000_001n,
          maxClaimsPerDay,
          maxAtomicPerDay,
        }),
      ).toEqual({ ...LIMIT, cause: 'amount' });
    });

    it('given a first payout above the limit on its own > then it is refused', () => {
      expect(
        evaluateSolanaDailyLimit({
          rows: [],
          payoutAtomic: 20_000_001n,
          maxClaimsPerDay,
          maxAtomicPerDay,
        }),
      ).toEqual({ ...LIMIT, cause: 'amount' });
    });

    it('sums as bigint, exact beyond 2^53', () => {
      // 2^53 + 1 is not representable as a Number; a float sum would round
      // it down and pass a payout one unit over the limit.
      const big = '9007199254740993';
      expect(
        evaluateSolanaDailyLimit({
          rows: rows(big),
          payoutAtomic: 1n,
          maxClaimsPerDay,
          maxAtomicPerDay: 9_007_199_254_740_993n,
        }),
      ).toEqual({ ...LIMIT, cause: 'amount' });
      expect(
        evaluateSolanaDailyLimit({
          rows: rows(big),
          payoutAtomic: 1n,
          maxClaimsPerDay,
          maxAtomicPerDay: 9_007_199_254_740_994n,
        }),
      ).toEqual({ ok: true });
    });
  });

  describe('a counted row whose amount cannot be read', () => {
    it.each([
      ['missing', undefined],
      ['a Number', 1_000_000],
      ['zero', '0'],
      ['a leading zero', '01000000'],
      ['a decimal', '1.5'],
      ['negative', '-1'],
      ['above u64', '18446744073709551616'],
    ])(
      'given an amount that is %s > then the request is refused, never undercounted',
      (_label, amount) => {
        expect(
          evaluateSolanaDailyLimit({
            rows: rows(amount),
            payoutAtomic: 1n,
            maxClaimsPerDay,
            maxAtomicPerDay,
          }),
        ).toEqual({ ...LIMIT, cause: 'unreadable_row' });
      },
    );
  });

  describe('limits or a payout no comparison can trust', () => {
    it.each([
      ['a NaN claim limit', { maxClaimsPerDay: Number.NaN }],
      ['an infinite claim limit', { maxClaimsPerDay: Infinity }],
      ['a fractional claim limit', { maxClaimsPerDay: 2.5 }],
      ['a negative claim limit', { maxClaimsPerDay: -1 }],
      ['a negative amount limit', { maxAtomicPerDay: -1n }],
      ['a Number amount limit', { maxAtomicPerDay: 20_000_000 }],
      ['a zero payout', { payoutAtomic: 0n }],
      ['a negative payout', { payoutAtomic: -5_000_000n }],
      ['a Number payout', { payoutAtomic: 1_000_000 }],
    ])(
      'given %s > then the request is refused (fails closed), even with no row today',
      (_label, over) => {
        expect(
          evaluateSolanaDailyLimit({
            rows: rows(),
            payoutAtomic: 1_000_000n,
            maxClaimsPerDay,
            maxAtomicPerDay,
            ...(over as Record<string, unknown>),
          } as Parameters<typeof evaluateSolanaDailyLimit>[0]),
        ).toEqual({ ...LIMIT, cause: 'invalid_input' });
      },
    );

    it('given a negative payout next to a full day > then it cannot lower the sum below the limit', () => {
      expect(
        evaluateSolanaDailyLimit({
          rows: rows('20000000'),
          payoutAtomic: -1n,
          maxClaimsPerDay,
          maxAtomicPerDay,
        }),
      ).toEqual({ ...LIMIT, cause: 'invalid_input' });
    });
  });
});
