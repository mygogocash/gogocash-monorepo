import {
  CONFIRMED_REREAD_DAYS,
  INVOLVE_FINAL_STATUS_LOOKBACK_MONTHS,
  INVOLVE_NEVER_STORED_FLOOR_COHORT,
  INVOLVE_PAYMENT_OVERDUE_DAYS,
  INVOLVE_RECONCILIATION_BOUNDS,
  REJECTED_REREAD_DAYS,
  awaitingPartnerPaymentMongoMatch,
  decideInvolveReRead,
  finalStatusWindowOpen,
  involveCohortRange,
  involveCohortsBetween,
  isAwaitingPartnerPayment,
  isInvolveCohort,
  openNotPendingConversionMongoMatch,
  partnerPaymentOverdueMongoMatch,
  pickOlderPendingCohorts,
  recentInvolveCohorts,
  rereadWindowStart,
  selectInvolveReconciliationCohorts,
  selectStatusBasedReconciliationCohorts,
} from './involve-reconciliation-cohorts';

describe('involve-reconciliation-cohorts (#3098, #3110)', () => {
  describe('isInvolveCohort', () => {
    it('accepts YYYY-MM calendar months', () => {
      expect(isInvolveCohort('2026-01')).toBe(true);
      expect(isInvolveCohort('2026-12')).toBe(true);
    });

    it('rejects malformed values', () => {
      expect(isInvolveCohort('2026-13')).toBe(false);
      expect(isInvolveCohort('2026-00')).toBe(false);
      expect(isInvolveCohort('2026-1')).toBe(false);
      expect(isInvolveCohort('2026')).toBe(false);
    });
  });

  describe('recentInvolveCohorts', () => {
    it('returns the last N calendar months ending at now UTC', () => {
      const now = new Date('2026-10-07T12:00:00.000Z');
      expect(recentInvolveCohorts(now, 4)).toEqual([
        '2026-07',
        '2026-08',
        '2026-09',
        '2026-10',
      ]);
    });

    it('defaults to the final-status lookback of 4 months', () => {
      expect(INVOLVE_FINAL_STATUS_LOOKBACK_MONTHS).toBe(4);
      const now = new Date('2026-03-01T00:00:00.000Z');
      expect(recentInvolveCohorts(now)).toEqual([
        '2025-12',
        '2026-01',
        '2026-02',
        '2026-03',
      ]);
    });

    it('refuses a window that is not an integer from 1 to 24', () => {
      const now = new Date('2026-10-07T12:00:00.000Z');
      expect(INVOLVE_RECONCILIATION_BOUNDS.maxLookbackMonths).toBe(24);
      expect(recentInvolveCohorts(now, 24)).toHaveLength(24);
      for (const months of [0, -1, 25, 2.5, Number.NaN]) {
        expect(() => recentInvolveCohorts(now, months)).toThrow(
          'INVALID_LOOKBACK_MONTHS',
        );
      }
    });
  });

  describe('involveCohortsBetween', () => {
    it('expands an inclusive Jan-May 2026 one-off range', () => {
      expect(involveCohortsBetween('2026-01', '2026-05')).toEqual([
        '2026-01',
        '2026-02',
        '2026-03',
        '2026-04',
        '2026-05',
      ]);
    });

    it('crosses a year boundary', () => {
      expect(involveCohortsBetween('2025-11', '2026-02')).toEqual([
        '2025-11',
        '2025-12',
        '2026-01',
        '2026-02',
      ]);
    });

    it('rejects inverted or invalid ranges', () => {
      expect(() => involveCohortsBetween('2026-05', '2026-01')).toThrow(
        'INVALID_COHORT_RANGE',
      );
      expect(() => involveCohortsBetween('2026-1', '2026-05')).toThrow(
        'INVALID_COHORT_RANGE',
      );
    });
  });

  describe('selectInvolveReconciliationCohorts', () => {
    const now = new Date('2026-10-07T12:00:00.000Z');

    it('keeps re-reading Pending months older than the 4-month lookback', () => {
      expect(
        selectInvolveReconciliationCohorts(now, [
          '2026-01',
          '2026-03',
          '2026-05',
        ]),
      ).toEqual([
        '2026-01',
        '2026-03',
        '2026-05',
        '2026-07',
        '2026-08',
        '2026-09',
        '2026-10',
      ]);
    });

    it('does not pull final-only months older than the lookback', () => {
      expect(selectInvolveReconciliationCohorts(now, [])).toEqual([
        '2026-07',
        '2026-08',
        '2026-09',
        '2026-10',
      ]);
    });

    it('dedupes Pending months that already sit inside the lookback', () => {
      expect(
        selectInvolveReconciliationCohorts(now, ['2026-08', '2026-08']),
      ).toEqual(['2026-07', '2026-08', '2026-09', '2026-10']);
    });

    it('ignores malformed pending cohort labels', () => {
      expect(
        selectInvolveReconciliationCohorts(now, ['nope', '2026-02']),
      ).toEqual(['2026-02', '2026-07', '2026-08', '2026-09', '2026-10']);
    });
  });

  describe('pickOlderPendingCohorts', () => {
    const now = new Date('2026-10-20T20:30:00.000Z');
    const DAY_MS = 24 * 60 * 60 * 1000;
    const nine = involveCohortsBetween('2025-10', '2026-06');

    it('takes every month, oldest first, when they fit under the cap', () => {
      expect(
        pickOlderPendingCohorts(['2026-03', '2026-01', '2026-01'], 6, now),
      ).toEqual({ selected: ['2026-01', '2026-03'], deferred: [] });
    });

    it('takes at most the cap and defers the rest', () => {
      const { selected, deferred } = pickOlderPendingCohorts(nine, 6, now);
      expect(selected).toHaveLength(6);
      expect(deferred).toHaveLength(3);
      expect([...selected, ...deferred].sort()).toEqual(nine);
    });

    it('reaches every month within ceil(count / cap) days', () => {
      for (const cap of [1, 2, 4, 6]) {
        const seen = new Set<string>();
        const days = Math.ceil(nine.length / cap);
        for (let day = 0; day < days; day += 1) {
          const at = new Date(now.getTime() + day * DAY_MS);
          for (const cohort of pickOlderPendingCohorts(nine, cap, at)
            .selected) {
            seen.add(cohort);
          }
        }
        expect([...seen].sort()).toEqual(nine);
      }
    });

    it('picks nothing for a cap that is not a positive integer', () => {
      expect(pickOlderPendingCohorts(nine, 0, now).selected).toEqual([]);
    });
  });

  describe('decideInvolveReRead', () => {
    it('passes on every row we hold as open, or do not hold at all', () => {
      for (const stored of [undefined, 'pending', 'quarantined', '']) {
        for (const inLookback of [true, false]) {
          expect(decideInvolveReRead(stored, 'approved', inLookback)).toBe(
            'ingest',
          );
          expect(decideInvolveReRead(stored, 'pending', inLookback)).toBe(
            'ingest',
          );
        }
      }
    });

    it('leaves final rows alone in a month older than the lookback', () => {
      for (const stored of ['approved', 'paid', 'rejected', ' Approved ']) {
        expect(decideInvolveReRead(stored, 'approved', false)).toBe(
          'skip_final_outside_lookback',
        );
        expect(decideInvolveReRead(stored, 'pending', false)).toBe(
          'skip_final_outside_lookback',
        );
      }
    });

    it('never moves a final row back to an open status', () => {
      for (const stored of ['approved', 'paid', 'rejected', 'reversed']) {
        for (const partner of ['pending', undefined, '', 'processing']) {
          expect(decideInvolveReRead(stored, partner, true)).toBe(
            'skip_backwards',
          );
        }
      }
    });

    it('lets the partner decide between final statuses inside the lookback', () => {
      expect(decideInvolveReRead('approved', 'rejected', true)).toBe('ingest');
      expect(decideInvolveReRead('approved', 'paid', true)).toBe('ingest');
      expect(decideInvolveReRead('rejected', 'approved', true)).toBe('ingest');
    });

    // #4157: before 2026-01 the partner's history belongs to the legacy
    // programmes, which name no member. A row we have never stored is imported
    // only from the floor month on.
    it('imports a never-stored row only from the floor month on', () => {
      expect(INVOLVE_NEVER_STORED_FLOOR_COHORT).toBe('2026-01');
      for (const inLookback of [true, false]) {
        for (const partner of ['pending', 'approved', 'rejected']) {
          expect(
            decideInvolveReRead(undefined, partner, inLookback, '2025-09'),
          ).toBe('skip_never_stored_before_floor');
          expect(
            decideInvolveReRead(undefined, partner, inLookback, '2025-12'),
          ).toBe('skip_never_stored_before_floor');
          expect(
            decideInvolveReRead(undefined, partner, inLookback, '2026-01'),
          ).toBe('ingest');
          expect(
            decideInvolveReRead(undefined, partner, inLookback, '2026-05'),
          ).toBe('ingest');
        }
      }
    });
  });

  // #3110, the owner's status rule (2 Oct 2026): Pending always, Confirmed
  // for 30 days, Rejected for 90 days, and the months of open claims.
  describe('status-based re-read (#3110)', () => {
    const NOW = new Date('2026-10-20T20:30:00.000Z');
    const DAY = 24 * 60 * 60 * 1000;

    it('pins the Confirmed and Rejected windows the owner set', () => {
      expect(CONFIRMED_REREAD_DAYS).toBe(30);
      expect(REJECTED_REREAD_DAYS).toBe(90);
    });

    it('rereadWindowStart is that many whole days before now', () => {
      expect(rereadWindowStart(NOW, 30).toISOString()).toBe(
        '2026-09-20T20:30:00.000Z',
      );
      expect(rereadWindowStart(NOW, 90).toISOString()).toBe(
        '2026-07-22T20:30:00.000Z',
      );
      expect(() => rereadWindowStart(NOW, -1)).toThrow('INVALID_REREAD_DAYS');
      expect(() => rereadWindowStart(NOW, Number.NaN)).toThrow(
        'INVALID_REREAD_DAYS',
      );
    });

    it('keeps a Confirmed row open for re-read for 30 days after it last changed', () => {
      for (const status of ['approved', 'paid', ' Approved ']) {
        expect(
          finalStatusWindowOpen(
            status,
            new Date(NOW.getTime() - 29 * DAY),
            NOW,
          ),
        ).toBe(true);
        expect(
          finalStatusWindowOpen(
            status,
            new Date(NOW.getTime() - 31 * DAY),
            NOW,
          ),
        ).toBe(false);
      }
    });

    it('keeps a Rejected row open for re-read for 90 days after it last changed', () => {
      for (const status of ['rejected', 'reversed', 'cancelled', 'declined']) {
        expect(
          finalStatusWindowOpen(
            status,
            new Date(NOW.getTime() - 89 * DAY),
            NOW,
          ),
        ).toBe(true);
        expect(
          finalStatusWindowOpen(
            status,
            new Date(NOW.getTime() - 91 * DAY),
            NOW,
          ),
        ).toBe(false);
      }
    });

    it('never opens a window for an open row, or without a usable date', () => {
      const recent = new Date(NOW.getTime() - DAY);
      // Open rows are re-read by the Pending rule, not by a final window.
      expect(finalStatusWindowOpen('pending', recent, NOW)).toBe(false);
      expect(finalStatusWindowOpen(undefined, recent, NOW)).toBe(false);
      for (const changedAt of [undefined, null, 'not a date', {}]) {
        expect(finalStatusWindowOpen('approved', changedAt, NOW)).toBe(false);
      }
      expect(finalStatusWindowOpen('rejected', recent.toISOString(), NOW)).toBe(
        true,
      );
    });

    it('unions Pending, recent Confirmed, recent Rejected and open-claim months, oldest first', () => {
      expect(
        selectStatusBasedReconciliationCohorts({
          pendingCohorts: ['2026-01', '2026-05'],
          confirmedRecentCohorts: ['2026-09', '2026-01'],
          rejectedRecentCohorts: ['2026-08'],
          openClaimCohorts: ['2026-03', 'bad', '2026-13'],
        }),
      ).toEqual(['2026-01', '2026-03', '2026-05', '2026-08', '2026-09']);
      expect(
        selectStatusBasedReconciliationCohorts({
          pendingCohorts: [],
          confirmedRecentCohorts: [],
          rejectedRecentCohorts: [],
          openClaimCohorts: [],
        }),
      ).toEqual([]);
    });

    it('involveCohortRange gives the first and last calendar day of the month', () => {
      expect(involveCohortRange('2026-02')).toEqual({
        start_date: '2026-02-01',
        end_date: '2026-02-28',
      });
      expect(involveCohortRange('2024-02').end_date).toBe('2024-02-29');
      expect(() => involveCohortRange('2026-13')).toThrow('INVALID_COHORT');
    });
  });
});

/*
 * #3107: the until-paid predicates and their Mongo twins. The twins are
 * evaluated by a matcher with MongoDB's semantics for only the operators they
 * use: a bare `null` and `$in` holding null match a missing or null field,
 * `$ne` is plain inequality, `$gt` compares numbers only (a text id never
 * matches), `$gte` / `$lte` compare Dates, `$type: 'date'` matches a Date. `$not`
 * negates its operators (a missing field matches). Any other operator throws,
 * so a new one cannot pass silently.
 */
type MatchRow = Record<string, unknown>;

function matchesOperator(value: unknown, operator: string, operand: unknown) {
  switch (operator) {
    case '$in':
      return (operand as unknown[]).some((option) =>
        option === null
          ? value === undefined || value === null
          : value === option,
      );
    case '$ne':
      return value !== operand;
    case '$nin':
      return !matchesOperator(value, '$in', operand);
    case '$gt':
      return typeof value === 'number' && value > (operand as number);
    case '$gte':
      return (
        value instanceof Date && value.getTime() >= (operand as Date).getTime()
      );
    case '$not':
      return !Object.entries(operand as MatchRow).every(
        ([inner, innerOperand]) => matchesOperator(value, inner, innerOperand),
      );
    case '$lt':
      // Used inside `$not` by the take-back window (#3107 D3-B).
      return (
        value instanceof Date && value.getTime() < (operand as Date).getTime()
      );
    case '$lte':
      return (
        value instanceof Date && value.getTime() <= (operand as Date).getTime()
      );
    case '$type':
      if (operand !== 'date')
        throw new Error(`unsupported $type ${String(operand)}`);
      return value instanceof Date;
    default:
      throw new Error(`unsupported operator ${operator}`);
  }
}

function matchesFilter(row: MatchRow, filter: MatchRow): boolean {
  return Object.entries(filter).every(([key, condition]) => {
    if (key === '$or') {
      return (condition as MatchRow[]).some((part) => matchesFilter(row, part));
    }
    const value = row[key];
    if (condition === null) return value === undefined || value === null;
    if (typeof condition === 'object' && !(condition instanceof Date)) {
      return Object.entries(condition as MatchRow).every(
        ([operator, operand]) => matchesOperator(value, operator, operand),
      );
    }
    return value === condition;
  });
}

describe('until-paid re-read (#3107)', () => {
  const READ_AT = new Date('2027-01-15T00:00:00.000Z');
  const STAMP = new Date('2026-11-12T03:00:00.000Z');
  const JUNE = new Date('2026-06-10T00:00:00.000Z');
  const base: MatchRow = {
    conversion_id: 9001,
    conversion_status: 'approved',
    source: 'involve',
    datetime_conversion: new Date('2026-10-15T05:00:00.000Z'),
  };
  const awaitingRows: Array<{
    name: string;
    row: MatchRow;
    awaiting: boolean;
  }> = [
    {
      name: 'approved, bought from October, not paid',
      row: base,
      awaiting: true,
    },
    {
      name: 'stamped approval, bought before October',
      row: { ...base, datetime_conversion: JUNE, partner_approved_at: STAMP },
      awaiting: true,
    },
    {
      name: 'no stamp, bought at the last instant of September',
      row: {
        ...base,
        datetime_conversion: new Date('2026-09-30T23:59:59.999Z'),
      },
      awaiting: false,
    },
    {
      name: 'no stamp, bought at the first instant of October',
      row: {
        ...base,
        datetime_conversion: new Date('2026-10-01T00:00:00.000Z'),
      },
      awaiting: true,
    },
    {
      name: 'no source (legacy Involve)',
      row: { ...base, source: undefined },
      awaiting: true,
    },
    { name: 'null source', row: { ...base, source: null }, awaiting: true },
    {
      name: 'AccessTrade',
      row: { ...base, source: 'accesstrade' },
      awaiting: false,
    },
    {
      name: 'paid time set',
      row: { ...base, partner_paid_at: STAMP },
      awaiting: false,
    },
    {
      name: 'paid time null',
      row: { ...base, partner_paid_at: null },
      awaiting: true,
    },
    {
      name: 'partner word paid',
      row: { ...base, partner_status: 'paid' },
      awaiting: false,
    },
    {
      name: 'partner word approved',
      row: { ...base, partner_status: 'approved' },
      awaiting: true,
    },
    {
      name: 'legacy stored paid',
      row: { ...base, conversion_status: 'paid' },
      awaiting: false,
    },
    {
      name: 'pending',
      row: { ...base, conversion_status: 'pending' },
      awaiting: false,
    },
    {
      name: 'rejected',
      row: { ...base, conversion_status: 'rejected' },
      awaiting: false,
    },
    {
      name: 'our own payout row (negative id)',
      row: { ...base, conversion_id: -5 },
      awaiting: false,
    },
    {
      name: 'id stored as text',
      row: { ...base, conversion_id: '9001' },
      awaiting: false,
    },
    {
      name: 'no purchase date, stamped',
      row: {
        ...base,
        datetime_conversion: undefined,
        partner_approved_at: STAMP,
      },
      awaiting: false,
    },
    {
      name: 'purchase date as text',
      row: { ...base, datetime_conversion: '2026-10-15' },
      awaiting: false,
    },
    {
      name: 'stamp as text, bought before October',
      row: {
        ...base,
        datetime_conversion: JUNE,
        partner_approved_at: '2026-11-12',
      },
      awaiting: false,
    },
    {
      name: 'Create Reward row: positive hashed id, quest payout flag',
      row: {
        ...base,
        conversion_id: 762748192318023,
        offer_name: 'reward_conversion_quest',
        quest_synthetic_reward: true,
      },
      awaiting: false,
    },
    {
      name: 'reserved reward name alone, no payout flag',
      row: { ...base, offer_name: 'reward_conversion_quest' },
      awaiting: false,
    },
    {
      name: 'referral bonus name, no payout flag',
      row: { ...base, offer_name: 'referral_bonus_conversion' },
      awaiting: false,
    },
    {
      name: 'open take-back inside the re-read window',
      row: {
        ...base,
        partner_approved_at: STAMP,
        partner_reversal_open_at: new Date('2027-01-10T00:00:00.000Z'),
      },
      awaiting: true,
    },
    {
      name: 'open take-back exactly 90 days before the run',
      row: {
        ...base,
        partner_reversal_open_at: new Date('2026-10-17T00:00:00.000Z'),
      },
      awaiting: true,
    },
    {
      name: 'open take-back one millisecond older than the window',
      row: {
        ...base,
        partner_reversal_open_at: new Date('2026-10-16T23:59:59.999Z'),
      },
      awaiting: false,
    },
    {
      name: 'open take-back long ago',
      row: {
        ...base,
        partner_approved_at: STAMP,
        partner_reversal_open_at: new Date('2026-06-01T00:00:00.000Z'),
      },
      awaiting: false,
    },
    {
      name: 'a non-date marker reads as no take-back',
      row: { ...base, partner_reversal_open_at: '2026-06-01' },
      awaiting: true,
    },
    {
      name: 'a null marker reads as no take-back',
      row: { ...base, partner_reversal_open_at: null },
      awaiting: true,
    },
  ];

  it.each(awaitingRows)(
    'isAwaitingPartnerPayment: $name',
    ({ row, awaiting }) => {
      expect({
        row,
        awaiting: isAwaitingPartnerPayment(row, READ_AT),
      }).toEqual({
        row,
        awaiting,
      });
    },
  );

  it.each(awaitingRows)('the Mongo twin agrees: $name', ({ row, awaiting }) => {
    expect({
      row,
      awaiting: matchesFilter(row, awaitingPartnerPaymentMongoMatch(READ_AT)),
    }).toEqual({ row, awaiting });
  });

  const APPROVED_BY = new Date('2026-08-20T00:00:00.000Z');
  const overdueRows: Array<{ name: string; row: MatchRow; overdue: boolean }> =
    [
      {
        name: 'approved exactly at the cut-off',
        row: { ...base, partner_approved_at: APPROVED_BY },
        overdue: true,
      },
      {
        name: 'approved 1 ms after the cut-off',
        row: {
          ...base,
          partner_approved_at: new Date(APPROVED_BY.getTime() + 1),
        },
        overdue: false,
      },
      {
        name: 'approved long before',
        row: { ...base, partner_approved_at: JUNE },
        overdue: true,
      },
      { name: 'no stamp', row: base, overdue: false },
      {
        name: 'paid time set',
        row: { ...base, partner_approved_at: JUNE, partner_paid_at: STAMP },
        overdue: false,
      },
      {
        name: 'partner word paid',
        row: { ...base, partner_approved_at: JUNE, partner_status: 'paid' },
        overdue: false,
      },
      {
        name: 'AccessTrade',
        row: { ...base, partner_approved_at: JUNE, source: 'accesstrade' },
        overdue: false,
      },
      {
        name: 'legacy stored paid',
        row: { ...base, partner_approved_at: JUNE, conversion_status: 'paid' },
        overdue: false,
      },
      {
        name: 'negative id',
        row: { ...base, partner_approved_at: JUNE, conversion_id: -1 },
        overdue: false,
      },
      {
        name: 'no source',
        row: { ...base, partner_approved_at: JUNE, source: undefined },
        overdue: true,
      },
      {
        name: 'Create Reward row with a stamped approval (defence in depth)',
        row: {
          ...base,
          partner_approved_at: JUNE,
          conversion_id: 762748192318023,
          offer_name: 'reward_conversion_quest',
          quest_synthetic_reward: true,
        },
        overdue: false,
      },
      {
        name: 'an open take-back is never overdue',
        row: {
          ...base,
          partner_approved_at: APPROVED_BY,
          partner_reversal_open_at: new Date('2026-09-01T00:00:00.000Z'),
        },
        overdue: false,
      },
      {
        name: 'a non-date marker is still overdue',
        row: {
          ...base,
          partner_approved_at: APPROVED_BY,
          partner_reversal_open_at: 'x',
        },
        overdue: true,
      },
    ];

  it.each(overdueRows)(
    'partnerPaymentOverdueMongoMatch: $name',
    ({ row, overdue }) => {
      expect({
        row,
        overdue: matchesFilter(
          row,
          partnerPaymentOverdueMongoMatch(APPROVED_BY),
        ),
      }).toEqual({ row, overdue });
    },
  );

  const openBase: MatchRow = {
    conversion_id: 7001,
    source: 'involve',
    datetime_conversion: JUNE,
  };
  const openRows: Array<{ name: string; row: MatchRow; open: boolean }> = [
    {
      name: 'processing',
      row: { ...openBase, conversion_status: 'processing' },
      open: true,
    },
    {
      name: 'blank status',
      row: { ...openBase, conversion_status: '' },
      open: true,
    },
    { name: 'missing status', row: openBase, open: true },
    {
      name: 'null status',
      row: { ...openBase, conversion_status: null },
      open: true,
    },
    {
      name: 'held as unconfirmed_first_approval',
      row: {
        ...openBase,
        conversion_status: 'quarantined',
        flag_reason: 'unconfirmed_first_approval',
      },
      open: true,
    },
    {
      name: 'held as predates_mint',
      row: {
        ...openBase,
        conversion_status: 'quarantined',
        flag_reason: 'predates_mint',
      },
      open: true,
    },
    {
      name: 'held for another reason',
      row: {
        ...openBase,
        conversion_status: 'quarantined',
        flag_reason: 'activation_mismatch',
      },
      open: false,
    },
    {
      name: 'pending (the Pending lookup has it)',
      row: { ...openBase, conversion_status: 'pending' },
      open: false,
    },
    {
      name: 'approved',
      row: { ...openBase, conversion_status: 'approved' },
      open: false,
    },
    {
      name: 'processing at AccessTrade',
      row: {
        ...openBase,
        conversion_status: 'processing',
        source: 'accesstrade',
      },
      open: false,
    },
    {
      name: 'processing, negative id',
      row: { ...openBase, conversion_status: 'processing', conversion_id: -2 },
      open: false,
    },
    {
      name: 'processing, no purchase date',
      row: {
        ...openBase,
        conversion_status: 'processing',
        datetime_conversion: undefined,
      },
      open: false,
    },
    {
      name: 'processing, no source',
      row: { ...openBase, conversion_status: 'processing', source: undefined },
      open: true,
    },
  ];

  it.each(openRows)(
    'openNotPendingConversionMongoMatch: $name',
    ({ row, open }) => {
      expect({
        row,
        open: matchesFilter(row, openNotPendingConversionMongoMatch()),
      }).toEqual({ row, open });
    },
  );

  it("the take-back window is counted from the run's instant", () => {
    expect(
      awaitingPartnerPaymentMongoMatch(READ_AT).partner_reversal_open_at,
    ).toEqual({ $not: { $lt: new Date('2026-10-17T00:00:00.000Z') } });
  });

  it('builds each filter fresh on every call, since Mongoose mutates filters', () => {
    expect(awaitingPartnerPaymentMongoMatch(READ_AT)).not.toBe(
      awaitingPartnerPaymentMongoMatch(READ_AT),
    );
    expect(awaitingPartnerPaymentMongoMatch(READ_AT)).toEqual(
      awaitingPartnerPaymentMongoMatch(READ_AT),
    );
    expect(openNotPendingConversionMongoMatch()).not.toBe(
      openNotPendingConversionMongoMatch(),
    );
    const first = partnerPaymentOverdueMongoMatch(APPROVED_BY);
    expect(first).not.toBe(partnerPaymentOverdueMongoMatch(APPROVED_BY));
    expect((first.partner_approved_at as { $lte: Date }).$lte).not.toBe(
      APPROVED_BY,
    );
  });

  it('merges the open and awaiting-payment months with the status months, once each, oldest first', () => {
    expect(
      selectStatusBasedReconciliationCohorts({
        pendingCohorts: ['2026-03'],
        confirmedRecentCohorts: [],
        rejectedRecentCohorts: [],
        openClaimCohorts: [],
        openCohorts: ['2026-02', 'bad'],
        awaitingPaymentCohorts: ['2026-01', '2026-03'],
      }),
    ).toEqual(['2026-01', '2026-02', '2026-03']);
  });

  it('lists an order 75 days after approval: 30 days past the 45-day terms', () => {
    expect(INVOLVE_PAYMENT_OVERDUE_DAYS).toBe(75);
  });
});
