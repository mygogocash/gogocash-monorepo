import {
  INVOLVE_FINAL_STATUS_LOOKBACK_MONTHS,
  INVOLVE_RECONCILIATION_BOUNDS,
  decideInvolveReRead,
  involveCohortsBetween,
  isInvolveCohort,
  pickOlderPendingCohorts,
  recentInvolveCohorts,
  selectInvolveReconciliationCohorts,
} from './involve-reconciliation-cohorts';

describe('involve-reconciliation-cohorts (#3098)', () => {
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
  });
});
