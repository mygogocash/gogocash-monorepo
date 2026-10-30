import {
  heldOrderMongoExclusion,
  isHeldFromWithdrawal,
  isHeldOrderExclusionEnabled,
} from './held-order-withdrawable';

/*
 * #3108 item 4 (founder decision, 30 Oct 2026): a held (flagged) order is left
 * out of the withdrawable balance until it is released, while the opt-in switch
 * is on. The rule and its Mongo twin must agree row for row. The matcher
 * implements only the operators the twin uses, with MongoDB's semantics: `$nor`
 * matches when no part matches, a plain value matches by equality,
 * `$type: 'date'` matches a stored Date and `$not` negates the operator object
 * beside it. Any other operator throws.
 */

type Row = Record<string, unknown>;

function matchesOperator(
  value: unknown,
  operator: string,
  operand: unknown,
): boolean {
  switch (operator) {
    case '$type':
      if (operand !== 'date') {
        throw new Error(`unsupported $type ${String(operand)}`);
      }
      return value instanceof Date;
    case '$not':
      return !Object.entries(operand as Row).every(([nested, nestedOperand]) =>
        matchesOperator(value, nested, nestedOperand),
      );
    default:
      throw new Error(`unsupported operator ${operator}`);
  }
}

function matchesFilter(row: Row, filter: Row): boolean {
  return Object.entries(filter).every(([key, condition]) => {
    if (key === '$nor') {
      return !(condition as Row[]).some((part) => matchesFilter(row, part));
    }
    if (key.startsWith('$')) throw new Error(`unsupported operator ${key}`);
    const value = row[key];
    if (
      condition !== null &&
      typeof condition === 'object' &&
      !(condition instanceof Date)
    ) {
      return Object.entries(condition as Row).every(([operator, operand]) =>
        matchesOperator(value, operator, operand),
      );
    }
    return value === condition;
  });
}

const OPEN_AT = new Date('2026-10-20T03:00:00.000Z');

const rows: Array<{ name: string; row: Row; held: boolean }> = [
  { name: 'flagged, no take-back line', row: { flagged: true }, held: true },
  {
    name: 'flagged by a postback soft flag',
    row: { flagged: true, flag_reason: 'missing_merchant_id' },
    held: true,
  },
  {
    name: 'flagged, take-back marker that is not a date',
    row: {
      flagged: true,
      partner_reversal_open_at: '2026-10-20T03:00:00.000Z',
    },
    held: true,
  },
  {
    name: 'flagged with an open take-back line',
    row: { flagged: true, partner_reversal_open_at: OPEN_AT },
    held: false,
  },
  {
    name: 'flagged, take-back marker null (no open line)',
    row: { flagged: true, partner_reversal_open_at: null },
    held: true,
  },
  {
    name: 'released (flag false)',
    row: { flagged: false, flag_reason: 'unmatched_attribution' },
    held: false,
  },
  { name: 'no flag field', row: {}, held: false },
  { name: 'flag null', row: { flagged: null }, held: false },
  {
    name: 'flag stored as the string true',
    row: { flagged: 'true' },
    held: false,
  },
  { name: 'flag stored as 1', row: { flagged: 1 }, held: false },
];

describe('isHeldFromWithdrawal and its Mongo twin (#3108 item 4)', () => {
  it.each(rows)('isHeldFromWithdrawal: $name', ({ row, held }) => {
    expect(isHeldFromWithdrawal(row)).toBe(held);
  });

  it.each(rows)(
    'the Mongo twin keeps exactly the rows that are not held: $name',
    ({ row, held }) => {
      expect(matchesFilter(row, heldOrderMongoExclusion())).toBe(!held);
    },
  );

  it('builds a fresh twin on every call', () => {
    const first = heldOrderMongoExclusion();
    const second = heldOrderMongoExclusion();
    expect(first).not.toBe(second);
    expect(first.$nor).not.toBe(second.$nor);
    expect(first).toEqual(second);
  });
});

describe('isHeldOrderExclusionEnabled (#3108 item 4 opt-in switch)', () => {
  it('is on only for the literal 1 or true, and off for unset or any other value', () => {
    for (const value of [
      undefined,
      '',
      '0',
      'false',
      'FALSE',
      'TRUE',
      'True',
      ' 1',
      '1 ',
      ' true',
      'yes',
      'on',
    ]) {
      expect(
        isHeldOrderExclusionEnabled({
          HELD_ORDERS_NOT_WITHDRAWABLE_ENABLED: value,
        } as NodeJS.ProcessEnv),
      ).toBe(false);
    }
    expect(isHeldOrderExclusionEnabled({} as NodeJS.ProcessEnv)).toBe(false);
    for (const value of ['1', 'true']) {
      expect(
        isHeldOrderExclusionEnabled({
          HELD_ORDERS_NOT_WITHDRAWABLE_ENABLED: value,
        } as NodeJS.ProcessEnv),
      ).toBe(true);
    }
  });

  it('reads process.env on every call by default', () => {
    const previous = process.env.HELD_ORDERS_NOT_WITHDRAWABLE_ENABLED;
    try {
      process.env.HELD_ORDERS_NOT_WITHDRAWABLE_ENABLED = '1';
      expect(isHeldOrderExclusionEnabled()).toBe(true);
      delete process.env.HELD_ORDERS_NOT_WITHDRAWABLE_ENABLED;
      expect(isHeldOrderExclusionEnabled()).toBe(false);
    } finally {
      if (previous === undefined) {
        delete process.env.HELD_ORDERS_NOT_WITHDRAWABLE_ENABLED;
      } else {
        process.env.HELD_ORDERS_NOT_WITHDRAWABLE_ENABLED = previous;
      }
    }
  });
});
