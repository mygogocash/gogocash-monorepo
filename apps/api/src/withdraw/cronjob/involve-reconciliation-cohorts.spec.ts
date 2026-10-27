import {
  CONFIRMED_REREAD_DAYS,
  INVOLVE_FINAL_STATUS_LOOKBACK_MONTHS,
  INVOLVE_NEVER_STORED_FLOOR_COHORT,
  INVOLVE_RECONCILIATION_BOUNDS,
  REJECTED_REREAD_DAYS,
  decideInvolveReRead,
  finalStatusWindowOpen,
  involveCohortRange,
  involveCohortsBetween,
  isInvolveCohort,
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
