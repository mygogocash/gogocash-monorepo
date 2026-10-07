import { cutMoney2 } from './cut-money';

describe('cutMoney2 (#3106)', () => {
  it('cuts to 2 decimals and never rounds up', () => {
    expect(cutMoney2(97.87000000000012)).toBe(97.87);
    expect(cutMoney2(24.958)).toBe(24.95);
    expect(cutMoney2(0.099)).toBe(0.09);
  });

  it('absorbs float noise that would otherwise flip a satang', () => {
    expect(cutMoney2(6.37)).toBe(6.37);
    expect(cutMoney2(0.1 + 0.2)).toBe(0.3);
  });

  it('keeps tiny positive cashback (no per-order minimum)', () => {
    expect(cutMoney2(0.03)).toBe(0.03);
  });

  it('treats non-finite input as 0', () => {
    expect(cutMoney2(Number.NaN)).toBe(0);
    expect(cutMoney2(Number.POSITIVE_INFINITY)).toBe(0);
  });
});
