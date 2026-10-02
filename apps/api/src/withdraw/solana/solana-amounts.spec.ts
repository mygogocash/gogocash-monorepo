import type { WithdrawFeeRateLike } from '../resolve-withdraw-fee';
import {
  SOLANA_DEFAULT_DUST_POLICY,
  SOLANA_U64_LIMIT,
  type SolanaAmountConfig,
  checkSolanaPayoutAmountBounds,
  convertSolanaThbToUsdc,
  formatSolanaUint,
  parseSolanaThbAmountMinor,
  parseSolanaUint,
  quoteSolanaPayoutAmounts,
  resolveSolanaFee,
  solanaMinorFromLedgerThb,
} from './solana-amounts';

/**
 * Reference oracle: a verbatim copy of `localMinorToUsdcBaseUnits` from the
 * public SDK (mygogocash/gogocash-public `src/amount.ts`, commit ffd0b52, the
 * commit that froze contract v0). The SDK takes a USD-per-THB fraction; the
 * contract's `thb_per_usd_e8` is the same rate as `{ numerator: 10^8,
 * denominator: thb_per_usd_e8 }`, so both formulas must agree on every input.
 * Replace this copy with the vendored SDK import once A0 (#2984) lands.
 */
function sdkLocalMinorToUsdcBaseUnits(
  localMinor: bigint,
  usdPerLocalUnit: { numerator: bigint; denominator: bigint },
): bigint {
  if (localMinor <= 0n) {
    throw new RangeError('Cashback payout must be a positive amount.');
  }
  if (usdPerLocalUnit.numerator <= 0n || usdPerLocalUnit.denominator <= 0n) {
    throw new RangeError('FX rate must be a positive fraction.');
  }
  const scaled = localMinor * usdPerLocalUnit.numerator * 10n ** BigInt(6);
  const base = scaled / (100n * usdPerLocalUnit.denominator);
  if (base === 0n) {
    throw new RangeError('Cashback converts to less than 1 USDC base unit.');
  }
  return base;
}

/** Deterministic 64-bit LCG so the property checks are reproducible. */
function lcg(seed: bigint): () => bigint {
  let state = seed;
  return () => {
    state = (state * 6364136223846793005n + 1442695040888963407n) % 2n ** 64n;
    return state;
  };
}

const THB_FEE_RATE: WithdrawFeeRateLike = {
  fee_withdraw_thb: 10,
  minimum_withdraw_thb: 50,
};

const CONFIG: SolanaAmountConfig = {
  SOLANA_WITHDRAW_MIN_PAYOUT_ATOMIC: 1_000_000n,
  SOLANA_WITHDRAW_MAX_PAYOUT_ATOMIC: 5_000_000n,
  SOLANA_WITHDRAW_FEE_FLOOR_MINOR: 500n,
  SOLANA_WITHDRAW_ATA_FEE_MINOR: 800n,
};

const FLOOR_CONFIG = {
  SOLANA_WITHDRAW_FEE_FLOOR_MINOR: 500n,
  SOLANA_WITHDRAW_ATA_FEE_MINOR: 800n,
};

describe('parseSolanaThbAmountMinor', () => {
  it.each([
    ['100', 10_000n],
    ['100.5', 10_050n],
    ['100.50', 10_050n],
    ['0.01', 1n],
    ['1.10', 110n],
    ['0', 0n],
    ['0.00', 0n],
    ['9999999999.99', 999_999_999_999n],
  ])(
    'parseSolanaThbAmountMinor > given %j > then it is %s satang (contract §6.4)',
    (input, expected) => {
      expect(parseSolanaThbAmountMinor(input)).toBe(expected);
    },
  );

  it.each([
    [''],
    [' 1'],
    ['1 '],
    ['1\n'],
    ['+1'],
    ['-1'],
    ['1e2'],
    ['1E2'],
    ['01'],
    ['00'],
    ['00.10'],
    ['1.'],
    ['.5'],
    ['1.234'],
    ['12345678901'],
    ['1,000'],
    ['1_000'],
    ['0x10'],
    ['NaN'],
    ['Infinity'],
    ['١٠٠'],
    ['１００'],
  ])(
    'parseSolanaThbAmountMinor > given the malformed string %j > then it refuses',
    (input) => {
      expect(parseSolanaThbAmountMinor(input)).toBeNull();
    },
  );

  it.each([[100], [100n], [null], [undefined], [{}], [['100']]])(
    'parseSolanaThbAmountMinor > given the non-string %p > then it refuses',
    (input) => {
      expect(parseSolanaThbAmountMinor(input)).toBeNull();
    },
  );
});

describe('parseSolanaUint / formatSolanaUint', () => {
  it('parseSolanaUint > given canonical decimal strings > then it returns the exact bigint', () => {
    expect(parseSolanaUint('0')).toBe(0n);
    expect(parseSolanaUint('2673002')).toBe(2_673_002n);
    expect(parseSolanaUint('18446744073709551615')).toBe(SOLANA_U64_LIMIT - 1n);
  });

  it.each([
    [''],
    ['-1'],
    ['+1'],
    ['01'],
    ['1.0'],
    ['1e3'],
    [' 1'],
    ['1 '],
    [1],
    [1n],
    [null],
  ])(
    'parseSolanaUint > given %p > then it refuses (§6.1 wire form)',
    (input) => {
      expect(parseSolanaUint(input)).toBeNull();
    },
  );

  it('formatSolanaUint > given a non-negative bigint > then it renders the §6.1 decimal string', () => {
    expect(formatSolanaUint(0n)).toBe('0');
    expect(formatSolanaUint(SOLANA_U64_LIMIT - 1n)).toBe(
      '18446744073709551615',
    );
  });

  it('formatSolanaUint > given a negative bigint > then it throws instead of storing a sign', () => {
    expect(() => formatSolanaUint(-1n)).toThrow(RangeError);
  });
});

describe('solanaMinorFromLedgerThb (the single §6.5 float boundary)', () => {
  it('solanaMinorFromLedgerThb > given 2-decimal Numbers > then it returns exact satang', () => {
    expect(solanaMinorFromLedgerThb(88.39)).toBe(8_839n);
    expect(solanaMinorFromLedgerThb(100)).toBe(10_000n);
    expect(solanaMinorFromLedgerThb(0)).toBe(0n);
    expect(solanaMinorFromLedgerThb(-12.5)).toBe(-1_250n);
  });

  it.each([[Number.NaN], [Number.POSITIVE_INFINITY], [1e300]])(
    'solanaMinorFromLedgerThb > given %p > then it throws rather than guess',
    (value) => {
      expect(() => solanaMinorFromLedgerThb(value)).toThrow(RangeError);
    },
  );
});

describe('convertSolanaThbToUsdc', () => {
  // Contract §6.3 worked examples (the amount fixture vector ids).
  const VECTORS: Array<{
    id: string;
    requested: bigint;
    fee: bigint;
    net: bigint;
    rate: bigint;
    atomic: bigint;
    value: bigint;
    memberDeducted: bigint;
    memberRemainder: bigint;
    treasuryDeducted: bigint;
    treasuryDust: bigint;
  }> = [
    {
      id: 'thb_basic',
      requested: 12_500n,
      fee: 0n,
      net: 12_500n,
      rate: 3_512_345_678n,
      atomic: 3_558_875n,
      value: 12_500n,
      memberDeducted: 12_500n,
      memberRemainder: 0n,
      treasuryDeducted: 12_500n,
      treasuryDust: 0n,
    },
    {
      id: 'thb_with_fee',
      requested: 15_000n,
      fee: 1_500n,
      net: 13_500n,
      rate: 3_398_765_432n,
      atomic: 3_972_030n,
      value: 13_500n,
      memberDeducted: 15_000n,
      memberRemainder: 0n,
      treasuryDeducted: 15_000n,
      treasuryDust: 0n,
    },
    {
      id: 'row 3 (provider rate, 2 Oct 2026)',
      requested: 10_000n,
      fee: 1_000n,
      net: 9_000n,
      rate: 3_367_000_000n,
      atomic: 2_673_002n,
      value: 9_000n,
      memberDeducted: 10_000n,
      memberRemainder: 0n,
      treasuryDeducted: 10_000n,
      treasuryDust: 0n,
    },
    {
      id: 'thb_exact_minimum',
      requested: 4_000n,
      fee: 0n,
      net: 4_000n,
      rate: 4_000_000_000n,
      atomic: 1_000_000n,
      value: 4_000n,
      memberDeducted: 4_000n,
      memberRemainder: 0n,
      treasuryDeducted: 4_000n,
      treasuryDust: 0n,
    },
    {
      id: 'edge_rate_policies_differ',
      requested: 12_600n,
      fee: 100n,
      net: 12_500n,
      rate: 2_600_000_000_000n,
      atomic: 4_807n,
      value: 12_499n,
      memberDeducted: 12_599n,
      memberRemainder: 1n,
      treasuryDeducted: 12_600n,
      treasuryDust: 1n,
    },
  ];

  it.each(VECTORS)(
    'convertSolanaThbToUsdc > given the §6.3 vector $id > then both dust policies match the contract table',
    (vector) => {
      const member = convertSolanaThbToUsdc({
        requestedMinor: vector.requested,
        feeMinor: vector.fee,
        thbPerUsdE8: vector.rate,
        dustPolicy: 'member_keeps_remainder',
      });
      expect(member).toEqual({
        net_minor: vector.net,
        payout_amount_atomic: vector.atomic,
        value_minor: vector.value,
        deducted_minor: vector.memberDeducted,
        remainder_minor: vector.memberRemainder,
        dust_policy: 'member_keeps_remainder',
      });

      const treasury = convertSolanaThbToUsdc({
        requestedMinor: vector.requested,
        feeMinor: vector.fee,
        thbPerUsdE8: vector.rate,
        dustPolicy: 'treasury_keeps_remainder',
      });
      expect(treasury).toEqual({
        net_minor: vector.net,
        payout_amount_atomic: vector.atomic,
        value_minor: vector.value,
        deducted_minor: vector.treasuryDeducted,
        remainder_minor: 0n,
        dust_policy: 'treasury_keeps_remainder',
      });
      // The treasury's dust is what was deducted but neither sent nor fee.
      expect(treasury.deducted_minor - vector.fee - treasury.value_minor).toBe(
        vector.treasuryDust,
      );
    },
  );

  it.each(VECTORS)(
    'convertSolanaThbToUsdc > given the §6.3 vector $id > then the public SDK localMinorToUsdcBaseUnits returns the same atomic amount',
    (vector) => {
      expect(
        sdkLocalMinorToUsdcBaseUnits(vector.net, {
          numerator: 100_000_000n,
          denominator: vector.rate,
        }),
      ).toBe(vector.atomic);
    },
  );

  it('convertSolanaThbToUsdc > given 3,000 seeded inputs > then it agrees with the SDK and never over-deducts', () => {
    const next = lcg(20261002n);
    for (let i = 0; i < 3_000; i += 1) {
      const net = (next() % 1_000_000_000_000n) + 1n;
      // Half the samples inside the production band, half anywhere below 10^12.
      const rate =
        i % 2 === 0
          ? 2_500_000_000n + (next() % 2_000_000_001n)
          : (next() % 999_999_999_999n) + 1n;
      const fee = next() % 5_000n;
      const result = convertSolanaThbToUsdc({
        requestedMinor: net + fee,
        feeMinor: fee,
        thbPerUsdE8: rate,
        dustPolicy: SOLANA_DEFAULT_DUST_POLICY,
      });
      let sdk = 0n;
      try {
        sdk = sdkLocalMinorToUsdcBaseUnits(net, {
          numerator: 100_000_000n,
          denominator: rate,
        });
      } catch {
        sdk = 0n;
      }
      expect(result.payout_amount_atomic).toBe(sdk);
      expect(result.net_minor).toBe(net);
      // Below 10^12 the floor loses less than one satang, so ceil restores
      // net exactly (contract §6.3, "Why D4 is nearly moot for THB").
      expect(result.value_minor).toBe(net);
      expect(result.deducted_minor).toBe(net + fee);
      expect(result.remainder_minor).toBe(0n);
    }
  });

  it('convertSolanaThbToUsdc > given a rate at or above 10^12 > then value_minor never exceeds net_minor and nothing is over-deducted', () => {
    const next = lcg(7n);
    for (let i = 0; i < 1_000; i += 1) {
      const net = (next() % 10_000_000n) + 1n;
      const rate = 1_000_000_000_000n + (next() % 10_000_000_000_000n);
      const result = convertSolanaThbToUsdc({
        requestedMinor: net,
        feeMinor: 0n,
        thbPerUsdE8: rate,
        dustPolicy: 'member_keeps_remainder',
      });
      expect(result.value_minor <= net).toBe(true);
      expect(result.deducted_minor <= net).toBe(true);
      expect(result.deducted_minor + result.remainder_minor).toBe(net);
    }
  });

  it('convertSolanaThbToUsdc > given a fee equal to the requested amount > then it throws (net must be > 0)', () => {
    expect(() =>
      convertSolanaThbToUsdc({
        requestedMinor: 1_000n,
        feeMinor: 1_000n,
        thbPerUsdE8: 3_367_000_000n,
        dustPolicy: 'member_keeps_remainder',
      }),
    ).toThrow(RangeError);
  });

  it('convertSolanaThbToUsdc > given a negative fee > then it throws', () => {
    expect(() =>
      convertSolanaThbToUsdc({
        requestedMinor: 1_000n,
        feeMinor: -1n,
        thbPerUsdE8: 3_367_000_000n,
        dustPolicy: 'member_keeps_remainder',
      }),
    ).toThrow(RangeError);
  });

  it.each([[0n], [-1n]])(
    'convertSolanaThbToUsdc > given the rate %s > then it throws instead of dividing by it',
    (rate) => {
      expect(() =>
        convertSolanaThbToUsdc({
          requestedMinor: 1_000n,
          feeMinor: 0n,
          thbPerUsdE8: rate,
          dustPolicy: 'member_keeps_remainder',
        }),
      ).toThrow(RangeError);
    },
  );

  it('convertSolanaThbToUsdc > given an unknown dust policy > then it throws', () => {
    expect(() =>
      convertSolanaThbToUsdc({
        requestedMinor: 1_000n,
        feeMinor: 0n,
        thbPerUsdE8: 3_367_000_000n,
        dustPolicy: 'split' as never,
      }),
    ).toThrow(/dust policy/);
  });

  it('SOLANA_DEFAULT_DUST_POLICY > is the contract v0 default while founder decision D4 is open', () => {
    expect(SOLANA_DEFAULT_DUST_POLICY).toBe('member_keeps_remainder');
  });
});

describe('checkSolanaPayoutAmountBounds', () => {
  const bounds = { minPayoutAtomic: 1_000_000n, maxPayoutAtomic: 5_000_000n };

  it('checkSolanaPayoutAmountBounds > given the inclusive edges > then both pass', () => {
    expect(checkSolanaPayoutAmountBounds(1_000_000n, bounds)).toBeNull();
    expect(checkSolanaPayoutAmountBounds(5_000_000n, bounds)).toBeNull();
  });

  it('checkSolanaPayoutAmountBounds > given one below the minimum > then below_minimum', () => {
    expect(checkSolanaPayoutAmountBounds(999_999n, bounds)).toBe(
      'below_minimum',
    );
    expect(checkSolanaPayoutAmountBounds(0n, bounds)).toBe('below_minimum');
  });

  it('checkSolanaPayoutAmountBounds > given one above the maximum > then above_maximum', () => {
    expect(checkSolanaPayoutAmountBounds(5_000_001n, bounds)).toBe(
      'above_maximum',
    );
  });

  it('checkSolanaPayoutAmountBounds > given 2^64 > then exceeds_u64 before any other bound', () => {
    expect(checkSolanaPayoutAmountBounds(SOLANA_U64_LIMIT, bounds)).toBe(
      'exceeds_u64',
    );
    expect(
      checkSolanaPayoutAmountBounds(SOLANA_U64_LIMIT - 1n, {
        minPayoutAtomic: 1n,
        maxPayoutAtomic: SOLANA_U64_LIMIT,
      }),
    ).toBeNull();
    expect(
      checkSolanaPayoutAmountBounds(SOLANA_U64_LIMIT, {
        minPayoutAtomic: 1n,
        maxPayoutAtomic: SOLANA_U64_LIMIT * 2n,
      }),
    ).toBe('exceeds_u64');
  });

  it('checkSolanaPayoutAmountBounds > given a configured minimum below 1 > then a zero payout is still refused', () => {
    expect(
      checkSolanaPayoutAmountBounds(0n, {
        minPayoutAtomic: 0n,
        maxPayoutAtomic: 5_000_000n,
      }),
    ).toBe('below_minimum');
  });
});

describe('resolveSolanaFee', () => {
  const base = {
    feeRate: THB_FEE_RATE,
    requestedMinor: 10_000n,
    availableBalance: 500,
    market: 'TH',
    recipientAtaAbsent: false,
    ataSponsorshipUsed: false,
    config: FLOOR_CONFIG,
  };

  it('resolveSolanaFee > given a policy fee above the floor > then the THB bank-lane base fee applies', () => {
    expect(resolveSolanaFee(base)).toEqual({
      ok: true,
      fee_minor: 1_000n,
      fee_policy_minor: 1_000n,
      fee_floor_minor: 500n,
      ata_sponsored: false,
    });
  });

  it('resolveSolanaFee > given a floor above the policy fee > then the floor applies', () => {
    expect(
      resolveSolanaFee({
        ...base,
        config: { ...FLOOR_CONFIG, SOLANA_WITHDRAW_FEE_FLOOR_MINOR: 1_500n },
      }),
    ).toMatchObject({ ok: true, fee_minor: 1_500n, fee_policy_minor: 1_000n });
  });

  it('resolveSolanaFee > given an absent ATA and an unused sponsorship > then the ATA is sponsored with no ATA fee', () => {
    expect(
      resolveSolanaFee({ ...base, recipientAtaAbsent: true }),
    ).toMatchObject({ ok: true, fee_floor_minor: 500n, ata_sponsored: true });
  });

  it('resolveSolanaFee > given an absent ATA and a used sponsorship > then the ATA fee joins the floor', () => {
    expect(
      resolveSolanaFee({
        ...base,
        recipientAtaAbsent: true,
        ataSponsorshipUsed: true,
      }),
    ).toEqual({
      ok: true,
      fee_minor: 1_300n,
      fee_policy_minor: 1_000n,
      fee_floor_minor: 1_300n,
      ata_sponsored: false,
    });
  });

  it('resolveSolanaFee > given an existing ATA and a used sponsorship > then no ATA fee applies', () => {
    expect(
      resolveSolanaFee({ ...base, ataSponsorshipUsed: true }),
    ).toMatchObject({ ok: true, fee_floor_minor: 500n, ata_sponsored: false });
  });

  it('resolveSolanaFee > given a THB global override > then the policy fee follows it as on the bank lane', () => {
    expect(
      resolveSolanaFee({
        ...base,
        feeRate: {
          ...THB_FEE_RATE,
          global_withdraw_fee: 15,
          global_withdraw_currency: 'THB',
        },
      }),
    ).toMatchObject({ ok: true, fee_policy_minor: 1_500n });
  });

  it('resolveSolanaFee > given a TH withdraw_regions row > then Thailand still ignores it', () => {
    expect(
      resolveSolanaFee({
        ...base,
        feeRate: {
          ...THB_FEE_RATE,
          withdraw_regions: [
            {
              countryCode: 'TH',
              currency: 'THB',
              feeWithdraw: 99,
              minimumWithdraw: 1,
            },
          ],
        },
      }),
    ).toMatchObject({ ok: true, fee_policy_minor: 1_000n });
  });

  it('resolveSolanaFee > given an amount under the FeeRate minimum > then below_minimum', () => {
    expect(resolveSolanaFee({ ...base, requestedMinor: 4_999n })).toEqual({
      ok: false,
      code: 'SOLANA_AMOUNT_OUT_OF_RANGE',
      reason: 'below_minimum',
    });
  });

  it('resolveSolanaFee > given an amount above the balance > then SOLANA_INSUFFICIENT_BALANCE', () => {
    expect(resolveSolanaFee({ ...base, availableBalance: 99.99 })).toEqual({
      ok: false,
      code: 'SOLANA_INSUFFICIENT_BALANCE',
    });
  });

  it('resolveSolanaFee > given a policy fee above the amount > then fee_exceeds_amount', () => {
    expect(
      resolveSolanaFee({
        ...base,
        feeRate: { fee_withdraw_thb: 20, minimum_withdraw_thb: 0 },
        requestedMinor: 1_000n,
      }),
    ).toEqual({
      ok: false,
      code: 'SOLANA_AMOUNT_OUT_OF_RANGE',
      reason: 'fee_exceeds_amount',
    });
  });

  it.each([[0n], [-1n], [BigInt(Number.MAX_SAFE_INTEGER) + 1n]])(
    'resolveSolanaFee > given requestedMinor %s > then it throws',
    (requestedMinor) => {
      expect(() => resolveSolanaFee({ ...base, requestedMinor })).toThrow(
        RangeError,
      );
    },
  );

  it('resolveSolanaFee > given a negative floor constant > then it throws', () => {
    expect(() =>
      resolveSolanaFee({
        ...base,
        config: { ...FLOOR_CONFIG, SOLANA_WITHDRAW_FEE_FLOOR_MINOR: -1n },
      }),
    ).toThrow(RangeError);
    expect(() =>
      resolveSolanaFee({
        ...base,
        config: { ...FLOOR_CONFIG, SOLANA_WITHDRAW_ATA_FEE_MINOR: -1n },
      }),
    ).toThrow(RangeError);
  });

  it('resolveSolanaFee > given a coupon failure reason from the preview > then it throws, because no coupon is ever passed', () => {
    jest.isolateModules(() => {
      jest.doMock('../resolve-withdraw-fee', () => ({
        ...jest.requireActual('../resolve-withdraw-fee'),
        resolveWithdrawFeePreview: () => ({
          ok: false,
          reason: 'coupon_expired',
        }),
      }));
      // eslint-disable-next-line @typescript-eslint/no-require-imports -- jest.isolateModules() needs require
      const isolated = require('./solana-amounts');
      expect(() => isolated.resolveSolanaFee(base)).toThrow(/coupon_expired/);
    });
    jest.dontMock('../resolve-withdraw-fee');
  });

  it('resolveSolanaFee > given a preview quoted in another currency > then it throws instead of misreading the fee', () => {
    jest.isolateModules(() => {
      jest.doMock('../resolve-withdraw-fee', () => ({
        ...jest.requireActual('../resolve-withdraw-fee'),
        resolveWithdrawFeePreview: () => ({
          ok: true,
          final_fee: 0.5,
          currency: 'USD',
        }),
      }));
      // eslint-disable-next-line @typescript-eslint/no-require-imports -- jest.isolateModules() needs require
      const isolated = require('./solana-amounts');
      expect(() => isolated.resolveSolanaFee(base)).toThrow(/THB/);
    });
    jest.dontMock('../resolve-withdraw-fee');
  });
});

describe('quoteSolanaPayoutAmounts', () => {
  const base = {
    amount: '100.00' as unknown,
    feeRate: THB_FEE_RATE,
    availableBalance: 500,
    market: 'TH',
    recipientAtaAbsent: false,
    ataSponsorshipUsed: false,
    thbPerUsdE8: 3_367_000_000n,
    onchainMaxPerClaimAtomic: 10_000_000n,
    config: CONFIG,
  };
  const outOfRange = (reason: string, max = '5000000') => ({
    ok: false,
    code: 'SOLANA_AMOUNT_OUT_OF_RANGE',
    reason,
    min_payout_atomic: '1000000',
    max_payout_atomic: max,
  });

  it('quoteSolanaPayoutAmounts > given the §6.3 row 3 request > then it quotes 2.673002 USDC and deducts 100.00 THB', () => {
    expect(quoteSolanaPayoutAmounts(base)).toEqual({
      ok: true,
      requested_minor: 10_000n,
      fee_minor: 1_000n,
      fee_policy_minor: 1_000n,
      fee_floor_minor: 500n,
      ata_sponsored: false,
      net_minor: 9_000n,
      payout_amount_atomic: 2_673_002n,
      value_minor: 9_000n,
      deducted_minor: 10_000n,
      remainder_minor: 0n,
      dust_policy: 'member_keeps_remainder',
    });
  });

  it.each([['abc'], ['0'], ['0.00'], ['-1'], ['1e3'], [''], [100]])(
    'quoteSolanaPayoutAmounts > given the amount %p > then invalid_amount with the payout range',
    (amount) => {
      expect(quoteSolanaPayoutAmounts({ ...base, amount })).toEqual(
        outOfRange('invalid_amount'),
      );
    },
  );

  it('quoteSolanaPayoutAmounts > given an amount under the FeeRate minimum > then below_minimum', () => {
    expect(quoteSolanaPayoutAmounts({ ...base, amount: '49.99' })).toEqual(
      outOfRange('below_minimum'),
    );
  });

  it('quoteSolanaPayoutAmounts > given an amount above the balance > then SOLANA_INSUFFICIENT_BALANCE', () => {
    expect(
      quoteSolanaPayoutAmounts({ ...base, availableBalance: 99.99 }),
    ).toEqual({ ok: false, code: 'SOLANA_INSUFFICIENT_BALANCE' });
  });

  it('quoteSolanaPayoutAmounts > given a policy fee equal to the amount > then fee_exceeds_amount', () => {
    expect(
      quoteSolanaPayoutAmounts({
        ...base,
        amount: '10.00',
        feeRate: { fee_withdraw_thb: 10, minimum_withdraw_thb: 0 },
      }),
    ).toEqual(outOfRange('fee_exceeds_amount'));
  });

  it('quoteSolanaPayoutAmounts > given a floor that reaches the amount > then fee_exceeds_amount', () => {
    expect(
      quoteSolanaPayoutAmounts({
        ...base,
        amount: '15.00',
        feeRate: { fee_withdraw_thb: 0, minimum_withdraw_thb: 0 },
        config: { ...CONFIG, SOLANA_WITHDRAW_FEE_FLOOR_MINOR: 1_500n },
      }),
    ).toEqual(outOfRange('fee_exceeds_amount'));
  });

  it('quoteSolanaPayoutAmounts > given a payout of 2^64 or more > then exceeds_u64 before the other bounds', () => {
    expect(
      quoteSolanaPayoutAmounts({
        ...base,
        amount: '9999999999.99',
        availableBalance: 10_000_000_000,
        thbPerUsdE8: 1n,
      }),
    ).toEqual(outOfRange('exceeds_u64'));
  });

  it('quoteSolanaPayoutAmounts > given the thb_exact_minimum vector > then exactly 1 USDC passes', () => {
    expect(
      quoteSolanaPayoutAmounts({
        ...base,
        amount: '40.00',
        feeRate: { fee_withdraw_thb: 0, minimum_withdraw_thb: 0 },
        config: { ...CONFIG, SOLANA_WITHDRAW_FEE_FLOOR_MINOR: 0n },
        thbPerUsdE8: 4_000_000_000n,
      }),
    ).toMatchObject({ ok: true, payout_amount_atomic: 1_000_000n });
  });

  it('quoteSolanaPayoutAmounts > given one satang under the minimum > then below_minimum', () => {
    expect(
      quoteSolanaPayoutAmounts({
        ...base,
        amount: '39.99',
        feeRate: { fee_withdraw_thb: 0, minimum_withdraw_thb: 0 },
        config: { ...CONFIG, SOLANA_WITHDRAW_FEE_FLOOR_MINOR: 0n },
        thbPerUsdE8: 4_000_000_000n,
      }),
    ).toEqual(outOfRange('below_minimum'));
  });

  it('quoteSolanaPayoutAmounts > given exactly the rail maximum > then it passes, and one satang more is above_maximum', () => {
    const at40 = { ...base, thbPerUsdE8: 4_000_000_000n };
    expect(
      quoteSolanaPayoutAmounts({ ...at40, amount: '210.00' }),
    ).toMatchObject({ ok: true, payout_amount_atomic: 5_000_000n });
    expect(quoteSolanaPayoutAmounts({ ...at40, amount: '210.01' })).toEqual(
      outOfRange('above_maximum'),
    );
  });

  it('quoteSolanaPayoutAmounts > given an onchain max_per_claim below the rail maximum > then the lower cap wins', () => {
    expect(
      quoteSolanaPayoutAmounts({
        ...base,
        amount: '210.00',
        thbPerUsdE8: 4_000_000_000n,
        onchainMaxPerClaimAtomic: 4_000_000n,
      }),
    ).toEqual(outOfRange('above_maximum', '4000000'));
  });

  it('quoteSolanaPayoutAmounts > given the edge_rate_policies_differ vector > then each dust policy deducts as §6.3 states', () => {
    const edge = {
      ...base,
      amount: '126.00',
      feeRate: { fee_withdraw_thb: 1, minimum_withdraw_thb: 0 },
      config: {
        ...CONFIG,
        SOLANA_WITHDRAW_MIN_PAYOUT_ATOMIC: 1n,
        SOLANA_WITHDRAW_FEE_FLOOR_MINOR: 0n,
      },
      thbPerUsdE8: 2_600_000_000_000n,
    };
    expect(quoteSolanaPayoutAmounts(edge)).toMatchObject({
      ok: true,
      payout_amount_atomic: 4_807n,
      deducted_minor: 12_599n,
      remainder_minor: 1n,
      dust_policy: 'member_keeps_remainder',
    });
    expect(
      quoteSolanaPayoutAmounts({
        ...edge,
        dustPolicy: 'treasury_keeps_remainder',
      }),
    ).toMatchObject({
      ok: true,
      deducted_minor: 12_600n,
      remainder_minor: 0n,
      dust_policy: 'treasury_keeps_remainder',
    });
  });

  it('quoteSolanaPayoutAmounts > given a sponsored ATA > then the quote says so', () => {
    expect(
      quoteSolanaPayoutAmounts({ ...base, recipientAtaAbsent: true }),
    ).toMatchObject({ ok: true, ata_sponsored: true });
  });

  it.each([
    [{ ...CONFIG, SOLANA_WITHDRAW_MIN_PAYOUT_ATOMIC: 0n }],
    [{ ...CONFIG, SOLANA_WITHDRAW_MAX_PAYOUT_ATOMIC: -1n }],
  ])(
    'quoteSolanaPayoutAmounts > given an invalid payout bound config > then it throws',
    (config) => {
      expect(() => quoteSolanaPayoutAmounts({ ...base, config })).toThrow(
        RangeError,
      );
    },
  );

  it('quoteSolanaPayoutAmounts > given a negative onchain max_per_claim > then it throws', () => {
    expect(() =>
      quoteSolanaPayoutAmounts({ ...base, onchainMaxPerClaimAtomic: -1n }),
    ).toThrow(RangeError);
  });
});
