import { sumNetLedgerPoints } from './net-ledger-points';

describe('sumNetLedgerPoints', () => {
  it('adds add rows and takes remove rows away', () => {
    expect(
      sumNetLedgerPoints([
        { type: 'add', point: 10 },
        { type: 'add', point: 10 },
        { type: 'remove', point: 5 },
      ]),
    ).toBe(15);
  });

  it('skips a row whose point is not a finite number, and a row of any other type', () => {
    expect(
      sumNetLedgerPoints([
        { type: 'add', point: 10 },
        { type: 'add', point: Number.NaN },
        { type: 'add', point: Number.POSITIVE_INFINITY },
        { type: 'add', point: '10' },
        { type: 'add' },
        { type: 'hold', point: 99 },
      ]),
    ).toBe(10);
  });

  it('never reports less than zero', () => {
    expect(sumNetLedgerPoints([{ type: 'remove', point: 5 }])).toBe(0);
  });

  it('is zero for no rows', () => {
    expect(sumNetLedgerPoints([])).toBe(0);
  });
});
