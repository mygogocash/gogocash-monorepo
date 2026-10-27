import {
  isPartnerPaidConversion,
  partnerPaidConversionMongoMatch,
  partnerStatusWord,
} from './partner-paid';

/*
 * #3484 S1: the partner-paid predicate and its Mongo twin must agree on every
 * row shape. The twin is evaluated by a matcher that implements only the
 * operators the twin uses, with MongoDB's semantics: `$in` holding null matches
 * a missing or null field, `$ne: null` matches a field that exists and is not
 * null, `$exists: false` matches a missing field. Any other operator throws, so
 * a new operator cannot pass silently.
 */

type Row = Record<string, unknown>;

function matchesFilter(row: Row, filter: Row): boolean {
  return Object.entries(filter).every(([key, condition]) => {
    if (key === '$or') {
      return (condition as Row[]).some((part) => matchesFilter(row, part));
    }
    const value = row[key];
    if (
      condition !== null &&
      typeof condition === 'object' &&
      !(condition instanceof Date)
    ) {
      return Object.entries(condition as Row).every(([operator, operand]) => {
        switch (operator) {
          case '$in':
            return (operand as unknown[]).some((option) =>
              option === null
                ? value === undefined || value === null
                : value === option,
            );
          case '$ne':
            return operand === null
              ? value !== undefined && value !== null
              : value !== operand;
          case '$exists':
            return (value !== undefined) === operand;
          default:
            throw new Error(`unsupported operator ${operator}`);
        }
      });
    }
    return value === condition;
  });
}

const PAID_AT = new Date('2026-10-20T04:00:00.000Z');

const rows: Array<{ name: string; row: Row; partnerPaid: boolean }> = [
  {
    name: 'Involve paid, timestamp set, folded to approved',
    row: {
      source: 'involve',
      conversion_status: 'approved',
      partner_status: 'paid',
      partner_paid_at: PAID_AT,
    },
    partnerPaid: true,
  },
  {
    name: 'Involve paid word without a timestamp',
    row: {
      source: 'involve',
      conversion_status: 'approved',
      partner_status: 'paid',
    },
    partnerPaid: true,
  },
  {
    name: 'Involve approved only',
    row: {
      source: 'involve',
      conversion_status: 'approved',
      partner_status: 'approved',
    },
    partnerPaid: false,
  },
  {
    name: 'Involve pending',
    row: {
      source: 'involve',
      conversion_status: 'pending',
      partner_status: 'pending',
    },
    partnerPaid: false,
  },
  {
    name: 'Involve rejected, never paid',
    row: {
      source: 'involve',
      conversion_status: 'rejected',
      partner_status: 'rejected',
    },
    partnerPaid: false,
  },
  {
    name: 'Involve paid, later rejected: the timestamp stays (the settle step reads status)',
    row: {
      source: 'involve',
      conversion_status: 'rejected',
      partner_status: 'rejected',
      partner_paid_at: PAID_AT,
    },
    partnerPaid: true,
  },
  {
    name: 'AccessTrade success',
    row: {
      source: 'accesstrade',
      conversion_status: 'approved',
      partner_status: 'success',
    },
    partnerPaid: false,
  },
  {
    name: 'AccessTrade paid word (decision D: not paid)',
    row: {
      source: 'accesstrade',
      conversion_status: 'approved',
      partner_status: 'paid',
    },
    partnerPaid: false,
  },
  {
    name: 'AccessTrade row with a timestamp (ingest never writes one)',
    row: {
      source: 'accesstrade',
      conversion_status: 'approved',
      partner_paid_at: PAID_AT,
    },
    partnerPaid: false,
  },
  {
    name: 'Optimise validated (decision D: not paid)',
    row: {
      source: 'optimise',
      conversion_status: 'approved',
      partner_status: 'validated',
    },
    partnerPaid: false,
  },
  {
    name: 'legacy row with no source, stored as paid',
    row: { conversion_status: 'paid' },
    partnerPaid: true,
  },
  {
    name: 'legacy Involve row stored as paid',
    row: { source: 'involve', conversion_status: 'paid' },
    partnerPaid: true,
  },
  {
    name: 'legacy AccessTrade row stored as paid',
    row: { source: 'accesstrade', conversion_status: 'paid' },
    partnerPaid: false,
  },
];

describe('partner-paid conversions (#3484 S1)', () => {
  it.each(rows)('the predicate: $name', ({ row, partnerPaid }) => {
    expect(isPartnerPaidConversion(row)).toBe(partnerPaid);
  });

  it.each(rows)('the Mongo twin agrees: $name', ({ row, partnerPaid }) => {
    expect(matchesFilter(row, partnerPaidConversionMongoMatch())).toBe(
      partnerPaid,
    );
  });

  it('builds a fresh twin on every call, since Mongoose mutates filters', () => {
    const first = partnerPaidConversionMongoMatch();
    const second = partnerPaidConversionMongoMatch();
    expect(first).not.toBe(second);
    expect(first).toEqual(second);
  });

  it.each([
    [' Paid ', 'paid'],
    ['APPROVED', 'approved'],
    ['  validated\t', 'validated'],
    ['   ', undefined],
    ['', undefined],
    [42, undefined],
    [undefined, undefined],
  ])('partnerStatusWord(%p) is %p', (input, expected) => {
    expect(partnerStatusWord(input)).toBe(expected);
  });
});
