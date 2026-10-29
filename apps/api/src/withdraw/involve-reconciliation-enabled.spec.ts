import {
  isInvolveReconciliationEnabled,
  isInvolveRereadUntilPaidEnabled,
} from './involve-reconciliation-enabled';

describe('isInvolveReconciliationEnabled', () => {
  it('is on when the variable is unset', () => {
    expect(isInvolveReconciliationEnabled({})).toBe(true);
  });

  it.each<[string, boolean]>([
    ['false', false],
    ['true', true],
    ['1', true],
    ['0', true],
    ['', true],
    ['False', true],
    ['FALSE', true],
    [' false', true],
  ])('reads INVOLVE_RECONCILIATION_ENABLED=%p as %p', (raw, expected) => {
    expect(
      isInvolveReconciliationEnabled({ INVOLVE_RECONCILIATION_ENABLED: raw }),
    ).toBe(expected);
  });

  it('reads process.env at call time when no env is passed', () => {
    const previous = process.env.INVOLVE_RECONCILIATION_ENABLED;
    try {
      process.env.INVOLVE_RECONCILIATION_ENABLED = 'false';
      expect(isInvolveReconciliationEnabled()).toBe(false);
      delete process.env.INVOLVE_RECONCILIATION_ENABLED;
      expect(isInvolveReconciliationEnabled()).toBe(true);
    } finally {
      if (previous === undefined)
        delete process.env.INVOLVE_RECONCILIATION_ENABLED;
      else process.env.INVOLVE_RECONCILIATION_ENABLED = previous;
    }
  });
});

describe('isInvolveRereadUntilPaidEnabled (#3107)', () => {
  it('is on when the variable is unset', () => {
    expect(isInvolveRereadUntilPaidEnabled({})).toBe(true);
  });

  it.each<[string, boolean]>([
    ['false', false],
    ['true', true],
    ['1', true],
    ['0', true],
    ['', true],
    ['False', true],
    ['FALSE', true],
    [' false', true],
  ])('reads INVOLVE_REREAD_UNTIL_PAID_ENABLED=%p as %p', (raw, expected) => {
    expect(
      isInvolveRereadUntilPaidEnabled({
        INVOLVE_REREAD_UNTIL_PAID_ENABLED: raw,
      }),
    ).toBe(expected);
  });
});
