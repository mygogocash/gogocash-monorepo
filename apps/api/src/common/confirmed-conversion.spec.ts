import {
  confirmedAfterCutoverMongoMatch,
  isConfirmedConversion,
  resolvePaidOnlyWithdrawFrom,
  waitsForPartnerPayment,
} from './confirmed-conversion';

/*
 * #3107 D3: the Confirmed predicate and its Mongo twin must agree row for row.
 * The twin is evaluated by a matcher that implements only the operators the
 * twin uses, with MongoDB's semantics: `$in` and `$nin` holding null match a
 * missing or null field, `$ne: null` matches a field that is present and not
 * null, `$type: 'date'` matches a stored Date, `$lt` compares Dates, and `$not`
 * negates the operator object beside it. Any other operator throws, so a new
 * operator cannot pass silently.
 */

type Row = Record<string, unknown>;

function matchesOperator(
  value: unknown,
  operator: string,
  operand: unknown,
): boolean {
  switch (operator) {
    case '$in':
      return (operand as unknown[]).some((option) =>
        option === null
          ? value === undefined || value === null
          : value === option,
      );
    case '$nin':
      return !(operand as unknown[]).some((option) =>
        option === null
          ? value === undefined || value === null
          : value === option,
      );
    case '$ne':
      return operand === null
        ? value !== undefined && value !== null
        : value !== operand;
    case '$type':
      if (operand !== 'date')
        throw new Error(`unsupported $type ${String(operand)}`);
      return value instanceof Date;
    case '$lt':
      return (
        value instanceof Date && value.getTime() < (operand as Date).getTime()
      );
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
    if (key === '$or') {
      return (condition as Row[]).some((part) => matchesFilter(row, part));
    }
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

const FROM = new Date('2026-11-09T17:00:00.000Z'); // 2026-11-10 00:00 Asia/Bangkok
const BEFORE = new Date('2026-11-01T03:00:00.000Z');
const AFTER = new Date('2026-11-20T03:00:00.000Z');

const approved = (fields: Row): Row => ({
  conversion_status: 'approved',
  ...fields,
});

const rows: Array<{ name: string; row: Row; confirmed: boolean }> = [
  {
    name: 'Involve, stamped before the cut-over, not paid',
    row: approved({
      source: 'involve',
      partner_approved_at: BEFORE,
      datetime_conversion: BEFORE,
    }),
    confirmed: true,
  },
  {
    name: 'Involve, stamped exactly at the cut-over, not paid',
    row: approved({
      source: 'involve',
      partner_approved_at: FROM,
      datetime_conversion: BEFORE,
    }),
    confirmed: false,
  },
  {
    name: 'Involve, stamped after, not paid',
    row: approved({
      source: 'involve',
      partner_approved_at: AFTER,
      datetime_conversion: BEFORE,
    }),
    confirmed: false,
  },
  {
    name: 'Involve, stamped after, paid time set',
    row: approved({
      source: 'involve',
      partner_approved_at: AFTER,
      datetime_conversion: BEFORE,
      partner_paid_at: AFTER,
    }),
    confirmed: true,
  },
  {
    name: 'Involve, stamped after, paid word only',
    row: approved({
      source: 'involve',
      partner_approved_at: AFTER,
      datetime_conversion: BEFORE,
      partner_status: 'paid',
    }),
    confirmed: true,
  },
  {
    name: 'Involve, stamped after, unreadable purchase time, not paid',
    row: approved({
      source: 'involve',
      partner_approved_at: AFTER,
      datetime_conversion: '2026-12-01T00:00:00.000Z',
    }),
    confirmed: false,
  },
  {
    name: 'Involve, invalid stamp date, bought after, not paid',
    row: approved({
      source: 'involve',
      partner_approved_at: new Date(Number.NaN),
      datetime_conversion: AFTER,
    }),
    confirmed: false,
  },
  {
    name: 'legacy row stored paid, stamped after',
    row: {
      source: 'involve',
      conversion_status: 'paid',
      partner_approved_at: AFTER,
      datetime_conversion: BEFORE,
    },
    confirmed: true,
  },
  {
    name: 'Involve, no stamp, bought before',
    row: approved({ source: 'involve', datetime_conversion: BEFORE }),
    confirmed: true,
  },
  {
    name: 'Involve, no stamp, bought exactly at the cut-over',
    row: approved({ source: 'involve', datetime_conversion: FROM }),
    confirmed: false,
  },
  {
    name: 'no source, no stamp, bought after, not paid',
    row: approved({ datetime_conversion: AFTER }),
    confirmed: false,
  },
  {
    name: 'Involve, no stamp, unreadable purchase time',
    row: approved({
      source: 'involve',
      datetime_conversion: '2026-12-01T00:00:00.000Z',
    }),
    confirmed: true,
  },
  {
    name: 'AccessTrade, stamped after, not paid',
    row: approved({
      source: 'accesstrade',
      partner_status: 'success',
      partner_approved_at: AFTER,
      datetime_conversion: AFTER,
    }),
    confirmed: true,
  },
  {
    name: 'Optimise, stamped after',
    row: approved({
      source: 'optimise',
      partner_status: 'validated',
      partner_approved_at: AFTER,
      datetime_conversion: AFTER,
    }),
    confirmed: true,
  },
  {
    name: 'Impact, bought after',
    row: approved({ source: 'impact', datetime_conversion: AFTER }),
    confirmed: true,
  },
  {
    name: 'quest prize bought after',
    row: approved({
      source: 'involve',
      offer_name: 'reward_conversion_quest',
      datetime_conversion: AFTER,
    }),
    confirmed: true,
  },
  {
    name: 'synthetic reward flag',
    row: approved({
      source: 'involve',
      quest_synthetic_reward: true,
      datetime_conversion: AFTER,
    }),
    confirmed: true,
  },
  {
    name: 'referral bonus bought after',
    row: approved({
      source: 'involve',
      offer_name: 'referral_bonus_conversion',
      datetime_conversion: AFTER,
    }),
    confirmed: true,
  },
  {
    name: 'Involve, stamp null, bought after, paid time set',
    row: approved({
      source: 'involve',
      partner_approved_at: null,
      datetime_conversion: AFTER,
      partner_paid_at: AFTER,
    }),
    confirmed: true,
  },
  {
    name: 'Involve, stamped after, not paid, take-back open',
    row: approved({
      source: 'involve',
      partner_approved_at: AFTER,
      datetime_conversion: BEFORE,
      partner_reversal_open_at: AFTER,
    }),
    confirmed: true,
  },
  {
    name: 'Involve, no stamp, bought after, not paid, take-back open',
    row: approved({
      source: 'involve',
      datetime_conversion: AFTER,
      partner_reversal_open_at: AFTER,
    }),
    confirmed: true,
  },
];

// Status-only rows: the predicate reads the stored status itself. They are not
// in the twin table, because the twin assumes the caller already matched approved.
const statusRows: Array<{ name: string; row: Row; confirmed: boolean }> = [
  {
    name: 'pending, paid time set',
    row: {
      source: 'involve',
      conversion_status: 'pending',
      partner_paid_at: AFTER,
      partner_approved_at: BEFORE,
    },
    confirmed: false,
  },
  {
    name: 'rejected, bought before',
    row: {
      source: 'involve',
      conversion_status: 'rejected',
      datetime_conversion: BEFORE,
    },
    confirmed: false,
  },
  {
    name: "padded ' Approved ', stamped before",
    row: {
      source: 'involve',
      conversion_status: ' Approved ',
      partner_approved_at: BEFORE,
      datetime_conversion: BEFORE,
    },
    confirmed: true,
  },
];

describe('isConfirmedConversion and its Mongo twin (#3107 D3)', () => {
  it.each(rows)(
    'isConfirmedConversion with the cut-over set: $name',
    ({ row, confirmed }) => {
      expect(isConfirmedConversion(row, FROM)).toBe(confirmed);
    },
  );

  it.each(statusRows)(
    'isConfirmedConversion reads the stored status: $name',
    ({ row, confirmed }) => {
      expect(isConfirmedConversion(row, FROM)).toBe(confirmed);
    },
  );

  it.each(rows)('the Mongo twin agrees: $name', ({ row, confirmed }) => {
    expect(matchesFilter(row, confirmedAfterCutoverMongoMatch(FROM))).toBe(
      confirmed,
    );
  });

  it('with no cut-over every approved or legacy paid order is Confirmed, and no other status is', () => {
    for (const { row } of rows) {
      expect(isConfirmedConversion(row, null)).toBe(true);
    }
    expect(isConfirmedConversion(statusRows[0].row, null)).toBe(false);
    expect(isConfirmedConversion(statusRows[1].row, null)).toBe(false);
  });

  it('an open take-back keeps only a stored-approved order Confirmed: a rejected (admin edit, known limit 2) or pending row with the marker is not, with or without a cut-over (#3107 D3-B)', () => {
    for (const conversion_status of ['rejected', 'pending']) {
      const row = {
        source: 'involve',
        conversion_status,
        partner_approved_at: AFTER,
        partner_reversal_open_at: AFTER,
      };
      expect({
        conversion_status,
        cutOver: isConfirmedConversion(row, FROM),
        none: isConfirmedConversion(row, null),
      }).toEqual({ conversion_status, cutOver: false, none: false });
    }
  });

  it('builds a fresh twin on every call and copies the cut-over', () => {
    const first = confirmedAfterCutoverMongoMatch(FROM);
    const second = confirmedAfterCutoverMongoMatch(FROM);
    expect(first).not.toBe(second);
    expect(first.$or).not.toBe(second.$or);
    expect(first).toEqual(second);

    const from = new Date(FROM);
    const twin = confirmedAfterCutoverMongoMatch(from);
    from.setTime(0);
    expect(twin.$or).toContainEqual({
      partner_approved_at: { $type: 'date', $lt: FROM },
    });
  });
});

describe('waitsForPartnerPayment (#3107 tracked notice)', () => {
  const pending = (fields: Row): Row => ({
    conversion_status: 'pending',
    ...fields,
  });

  const waitRows: Array<{ name: string; row: Row; waits: boolean }> = [
    {
      name: 'Involve purchase made before the cut-over',
      row: pending({ source: 'involve', datetime_conversion: BEFORE }),
      waits: true,
    },
    {
      name: 'Involve purchase made after the cut-over',
      row: pending({ source: 'involve', datetime_conversion: AFTER }),
      waits: true,
    },
    {
      name: 'a postback row with no source',
      row: pending({ datetime_conversion: AFTER }),
      waits: true,
    },
    {
      name: 'a row whose source is null',
      row: pending({ source: null, datetime_conversion: AFTER }),
      waits: true,
    },
    {
      name: 'Involve purchase with no readable purchase time',
      row: pending({ source: 'involve' }),
      waits: true,
    },
    {
      name: 'AccessTrade purchase',
      row: pending({ source: 'accesstrade', datetime_conversion: AFTER }),
      waits: false,
    },
    {
      name: 'Optimise purchase',
      row: pending({ source: 'optimise', datetime_conversion: AFTER }),
      waits: false,
    },
    {
      name: 'Impact purchase',
      row: pending({ source: 'impact', datetime_conversion: AFTER }),
      waits: false,
    },
    {
      name: 'quest prize',
      row: pending({
        source: 'involve',
        quest_synthetic_reward: true,
        datetime_conversion: AFTER,
      }),
      waits: false,
    },
    {
      name: 'referral bonus payout',
      row: pending({
        source: 'involve',
        offer_name: 'referral_bonus_conversion',
        datetime_conversion: AFTER,
      }),
      waits: false,
    },
    {
      name: 'Involve purchase the partner has already paid',
      row: pending({
        source: 'involve',
        datetime_conversion: AFTER,
        partner_paid_at: AFTER,
      }),
      waits: false,
    },
  ];

  it.each(waitRows)('with the cut-over set: $name', ({ row, waits }) => {
    expect(waitsForPartnerPayment(row, FROM)).toBe(waits);
  });

  it('with no cut-over nothing waits', () => {
    for (const { name, row } of waitRows) {
      expect({ name, waits: waitsForPartnerPayment(row, null) }).toEqual({
        name,
        waits: false,
      });
    }
  });

  it('agrees with the withdraw gate once the order is approved after the cut-over and not yet paid', () => {
    for (const { name, row } of waitRows) {
      const approvedLater = {
        ...row,
        conversion_status: 'approved',
        partner_approved_at: AFTER,
      };
      expect({ name, waits: waitsForPartnerPayment(row, FROM) }).toEqual({
        name,
        waits: !isConfirmedConversion(approvedLater, FROM),
      });
    }
  });

  it('leaves the row it is given untouched', () => {
    const row = pending({ source: 'involve', datetime_conversion: BEFORE });
    const copy = { ...row };
    waitsForPartnerPayment(row, FROM);
    expect(row).toEqual(copy);
  });
});

describe('resolvePaidOnlyWithdrawFrom (#3107 D3)', () => {
  let warn: jest.SpyInstance;

  beforeEach(() => {
    warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
  });

  afterEach(() => {
    warn.mockRestore();
  });

  it('given the variable is unset > then the cut-over is off', () => {
    expect(resolvePaidOnlyWithdrawFrom({})).toBeNull();
    expect(warn).not.toHaveBeenCalled();
  });

  it.each(['', '   '])(
    'given a blank variable %j > then the cut-over is off',
    (value) => {
      expect(
        resolvePaidOnlyWithdrawFrom({ PAID_ONLY_WITHDRAW_FROM: value }),
      ).toBeNull();
      expect(warn).not.toHaveBeenCalled();
    },
  );

  it('given an ISO instant with an offset > then it is that instant', () => {
    expect(
      resolvePaidOnlyWithdrawFrom({
        PAID_ONLY_WITHDRAW_FROM: '2026-11-10T00:00:00+07:00',
      }),
    ).toEqual(FROM);
  });

  it.each(['2026-11-10', '2026', '2026-11-10T00:00:00'])(
    'given %j, which has no explicit offset > then it is off',
    (value) => {
      expect(
        resolvePaidOnlyWithdrawFrom({ PAID_ONLY_WITHDRAW_FROM: value }),
      ).toBeNull();
    },
  );

  it.each(['2026-13-01T00:00:00+07:00', '2026-11-10T25:00:00+07:00'])(
    'given %j, shaped like an instant but not a real one > then it is off and warns',
    (value) => {
      expect(
        resolvePaidOnlyWithdrawFrom({ PAID_ONLY_WITHDRAW_FROM: value }),
      ).toBeNull();
      expect(warn).toHaveBeenCalled();
    },
  );

  it('given an unreadable value > then it is off and warns once per value', () => {
    expect(
      resolvePaidOnlyWithdrawFrom({ PAID_ONLY_WITHDRAW_FROM: '10 Nov please' }),
    ).toBeNull();
    expect(
      resolvePaidOnlyWithdrawFrom({ PAID_ONLY_WITHDRAW_FROM: '10 Nov please' }),
    ).toBeNull();
    expect(warn).toHaveBeenCalledTimes(1);

    expect(
      resolvePaidOnlyWithdrawFrom({ PAID_ONLY_WITHDRAW_FROM: '11 Nov please' }),
    ).toBeNull();
    expect(warn).toHaveBeenCalledTimes(2);
  });
});
