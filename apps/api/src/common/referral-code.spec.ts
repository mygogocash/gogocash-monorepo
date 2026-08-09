import {
  REFERRAL_CODE_FORMAT,
  generateReferralCode,
  normalizeReferralCode,
} from './referral-code';

describe('generateReferralCode', () => {
  it('given the default format > then returns a code of the configured length', () => {
    expect(generateReferralCode()).toHaveLength(REFERRAL_CODE_FORMAT.length);
  });

  it('given the default format > then every character comes from the configured alphabet', () => {
    for (let i = 0; i < 200; i += 1) {
      for (const char of generateReferralCode()) {
        expect(REFERRAL_CODE_FORMAT.alphabet).toContain(char);
      }
    }
  });

  it('given the default format > then never emits the look-alike characters I, L, O or U', () => {
    for (let i = 0; i < 200; i += 1) {
      expect(generateReferralCode()).not.toMatch(/[ILOU]/);
    }
  });

  it('given a numeric 4-digit format > then returns four digits', () => {
    const code = generateReferralCode({ alphabet: '0123456789', length: 4 });
    expect(code).toMatch(/^[0-9]{4}$/);
  });

  it('called repeatedly > then does not return a constant value', () => {
    const codes = new Set(
      Array.from({ length: 50 }, () => generateReferralCode()),
    );
    expect(codes.size).toBeGreaterThan(1);
  });
});

describe('normalizeReferralCode', () => {
  it('given lowercase input > then uppercases it', () => {
    expect(normalizeReferralCode('k7m2qx')).toBe('K7M2QX');
  });

  it('given surrounding whitespace and separators > then strips them', () => {
    expect(normalizeReferralCode('  K7M2-QX ')).toBe('K7M2QX');
    expect(normalizeReferralCode('K7M2 QX')).toBe('K7M2QX');
  });

  it('given the look-alike letter O > then maps it to the digit zero', () => {
    expect(normalizeReferralCode('OK7M2Q')).toBe('0K7M2Q');
  });

  it('given the look-alike letters I and L > then maps them to the digit one', () => {
    expect(normalizeReferralCode('IK7M2Q')).toBe('1K7M2Q');
    expect(normalizeReferralCode('LK7M2Q')).toBe('1K7M2Q');
  });

  it('given a generated code > then normalising it is a no-op', () => {
    const code = generateReferralCode();
    expect(normalizeReferralCode(code)).toBe(code);
  });

  it('given empty or non-string input > then returns an empty string', () => {
    expect(normalizeReferralCode('')).toBe('');
    expect(normalizeReferralCode('   ')).toBe('');
    expect(normalizeReferralCode(undefined)).toBe('');
    expect(normalizeReferralCode(null)).toBe('');
  });

  it('given an oversized input > then returns an empty string rather than a huge query value', () => {
    expect(normalizeReferralCode('A'.repeat(65))).toBe('');
  });
});
