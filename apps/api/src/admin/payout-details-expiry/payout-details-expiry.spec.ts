import {
  PAYOUT_CORRECTION_REMINDER_LEAD_MS,
  PAYOUT_CORRECTION_WINDOW_MS,
  canExpireOnDeadline,
  isNoticeLate,
  payoutCorrectionClockUnset,
  payoutDetailsExpiryMode,
  payoutDeadlineFrom,
} from './payout-details-expiry';

const DAY_MS = 24 * 60 * 60 * 1000;
const MINUTE_MS = 60 * 1000;

describe('payout-details expiry (#3473) pure rules', () => {
  describe('payoutDetailsExpiryMode', () => {
    it('given the literal 1 > then it applies', () => {
      expect(payoutDetailsExpiryMode('1')).toBe('apply');
    });

    it('given dry-run > then it only counts', () => {
      expect(payoutDetailsExpiryMode('dry-run')).toBe('dry-run');
    });

    it.each([undefined, '', '0', 'true', ' 1', '1 ', 'DRY-RUN', 'yes'])(
      'given %p > then it is off, so a typo can never write',
      (raw) => {
        expect(payoutDetailsExpiryMode(raw)).toBe('off');
      },
    );
  });

  describe('payoutDeadlineFrom', () => {
    it('given a stamp time > then the deadline is exactly 15 days later', () => {
      const at = new Date('2026-11-01T03:10:00.000Z');
      expect(PAYOUT_CORRECTION_WINDOW_MS).toBe(15 * DAY_MS);
      expect(payoutDeadlineFrom(at).toISOString()).toBe(
        '2026-11-16T03:10:00.000Z',
      );
    });
  });

  describe('canExpireOnDeadline (the expiry guard)', () => {
    const noticed = new Date('2026-11-01T03:10:00.000Z');
    const deadline = new Date(noticed.getTime() + 15 * DAY_MS);

    it('given a notice sent at the stamp > then the row may expire', () => {
      expect(
        canExpireOnDeadline({
          payout_correction_noticed_at: noticed,
          payout_correction_expires_at: deadline,
        }),
      ).toBe(true);
    });

    it('given a deadline one minute short of the notice plus 15 days > then it still may expire (tolerance)', () => {
      expect(
        canExpireOnDeadline({
          payout_correction_noticed_at: noticed,
          payout_correction_expires_at: new Date(
            deadline.getTime() - MINUTE_MS,
          ),
        }),
      ).toBe(true);
    });

    it('given a deadline set less than 15 days after the notice > then it refuses', () => {
      expect(
        canExpireOnDeadline({
          payout_correction_noticed_at: noticed,
          payout_correction_expires_at: new Date(
            deadline.getTime() - MINUTE_MS - 1,
          ),
        }),
      ).toBe(false);
      expect(
        canExpireOnDeadline({
          payout_correction_noticed_at: noticed,
          payout_correction_expires_at: new Date(
            noticed.getTime() + 14 * DAY_MS,
          ),
        }),
      ).toBe(false);
    });

    it('given no notice has gone out > then it refuses, whatever the deadline', () => {
      expect(
        canExpireOnDeadline({
          payout_correction_noticed_at: null,
          payout_correction_expires_at: deadline,
        }),
      ).toBe(false);
    });

    it('given no deadline > then it refuses', () => {
      expect(
        canExpireOnDeadline({
          payout_correction_noticed_at: noticed,
          payout_correction_expires_at: null,
        }),
      ).toBe(false);
    });
  });

  describe('isNoticeLate (the stale-stamp check before a notice)', () => {
    const stampedAt = new Date('2026-11-01T03:10:00.000Z');
    const expiresAt = new Date(stampedAt.getTime() + 15 * DAY_MS);

    it('given a stamp made this minute > then the notice is on time', () => {
      expect(isNoticeLate(expiresAt, stampedAt)).toBe(false);
      expect(
        isNoticeLate(expiresAt, new Date(stampedAt.getTime() + MINUTE_MS)),
      ).toBe(false);
    });

    it('given a stamp more than a minute old > then the notice is late', () => {
      expect(
        isNoticeLate(expiresAt, new Date(stampedAt.getTime() + MINUTE_MS + 1)),
      ).toBe(true);
      expect(
        isNoticeLate(expiresAt, new Date(stampedAt.getTime() + 2 * DAY_MS)),
      ).toBe(true);
    });
  });

  // #3473 M1: the deadline is the end of the stated Bangkok day. These pin that
  // the expiry guard and the stale-stamp check still hold for that deadline.
  describe('the end-of-day deadline (M1)', () => {
    // A notice at the 06:10 daily tick on 10 Nov 2026 Bangkok. The deadline is
    // 00:00 on 26 Nov Bangkok, so the stated day is 25 Nov.
    const noticed = new Date('2026-11-09T23:10:00.000Z');
    const deadline = new Date('2026-11-25T17:00:00.000Z');

    it('given a notice at the tick and the end-of-day deadline > then the row may expire, with a margin over the guard', () => {
      expect(
        canExpireOnDeadline({
          payout_correction_noticed_at: noticed,
          payout_correction_expires_at: deadline,
        }),
      ).toBe(true);
    });

    it('given a retry in the same tick > then the notice is on time, so the deadline is kept', () => {
      expect(isNoticeLate(deadline, noticed)).toBe(false);
    });

    it('given a retry on the next daily tick > then the notice is late, so the deadline restarts', () => {
      expect(isNoticeLate(deadline, new Date(noticed.getTime() + DAY_MS))).toBe(
        true,
      );
    });
  });

  describe('the clock fields and the reminder lead (#3473 slice 2)', () => {
    it('given an ask or re-ask > then the deadline, the notice and the reminder stamp are all cleared', () => {
      expect(payoutCorrectionClockUnset()).toEqual({
        payout_correction_expires_at: '',
        payout_correction_noticed_at: '',
        payout_correction_reminded_at: '',
      });
    });

    it('given a notice at the 06:10 run on 9 Nov > then the reminder starts with the run on 21 Nov, day 12, and not the run before', () => {
      // Due 25 Nov 00:00 Bangkok: the stated last day is 24 Nov.
      const deadline = new Date('2026-11-24T17:00:00.000Z');
      const day11Run = new Date('2026-11-19T23:10:00.000Z'); // 20 Nov 06:10 Bangkok
      const day12Run = new Date('2026-11-20T23:10:00.000Z'); // 21 Nov 06:10 Bangkok
      expect(deadline.getTime() - day11Run.getTime()).toBeGreaterThan(
        PAYOUT_CORRECTION_REMINDER_LEAD_MS,
      );
      expect(deadline.getTime() - day12Run.getTime()).toBeLessThanOrEqual(
        PAYOUT_CORRECTION_REMINDER_LEAD_MS,
      );
    });
  });
});
