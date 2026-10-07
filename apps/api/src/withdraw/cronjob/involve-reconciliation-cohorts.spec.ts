import {
  INVOLVE_FINAL_STATUS_LOOKBACK_MONTHS,
  involveCohortsBetween,
  isInvolveCohort,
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
  });

  describe('involveCohortsBetween', () => {
    it('expands an inclusive Jan–May 2026 one-off range', () => {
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
      // No Pending in Jan–Jun → those months are omitted; only recent 4 remain.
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
      ).toEqual([
        '2026-02',
        '2026-07',
        '2026-08',
        '2026-09',
        '2026-10',
      ]);
    });
  });
});
