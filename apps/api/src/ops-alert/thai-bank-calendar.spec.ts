import {
  addThaiBankWorkingDaysAfter,
  bangkokCalendarDate,
  countThaiBankOpenDaysAfter,
  isThaiBankOpenDate,
  thaiBankSlaDueDate,
  thaiBankSlaElapsedWorkingDays,
  thaiBankSlaIsNearlyDue,
  thaiBankSlaIsOverdue,
} from './thai-bank-calendar';

describe('Thai bank calendar (BOT financial-institution holidays)', () => {
  it('closes Saturday and Sunday even when they are not named holidays', () => {
    expect(isThaiBankOpenDate('2026-09-05')).toBe(false); // Saturday
    expect(isThaiBankOpenDate('2026-09-06')).toBe(false); // Sunday
    expect(isThaiBankOpenDate('2026-09-07')).toBe(true); // Monday
  });

  it('closes BOT 2026 holidays including the 2 Jan special day', () => {
    expect(isThaiBankOpenDate('2026-01-01')).toBe(false);
    expect(isThaiBankOpenDate('2026-01-02')).toBe(false);
    expect(isThaiBankOpenDate('2026-03-03')).toBe(false); // Makha Bucha
    expect(isThaiBankOpenDate('2026-04-13')).toBe(false); // Songkran
    expect(isThaiBankOpenDate('2026-04-14')).toBe(false);
    expect(isThaiBankOpenDate('2026-04-15')).toBe(false);
    expect(isThaiBankOpenDate('2026-12-07')).toBe(false); // sub Father's Day
  });

  it('closes the 16 Oct 2026 Bangkok IMF extra holiday — HQ transfers from Bangkok', () => {
    expect(isThaiBankOpenDate('2026-10-16')).toBe(false);
    expect(isThaiBankOpenDate('2026-10-15')).toBe(true); // Thursday
  });

  it('closes BOT 2027 substitute Mondays, not the Sunday the holiday fell on', () => {
    expect(isThaiBankOpenDate('2027-02-21')).toBe(false); // Sunday Makha Bucha
    expect(isThaiBankOpenDate('2027-02-22')).toBe(false); // substitute
    expect(isThaiBankOpenDate('2027-02-23')).toBe(true);
    expect(isThaiBankOpenDate('2027-05-03')).toBe(false); // sub Labour Day
    expect(isThaiBankOpenDate('2027-05-04')).toBe(false); // Coronation
  });

  it('reads the Bangkok calendar date, not UTC', () => {
    // 17:00 UTC Sunday 6 Sep is 00:00 Monday 7 Sep in Bangkok.
    expect(bangkokCalendarDate(new Date('2026-09-06T17:00:00.000Z'))).toBe(
      '2026-09-07',
    );
    // 16:59 UTC is still Sunday evening in Bangkok.
    expect(bangkokCalendarDate(new Date('2026-09-06T16:59:00.000Z'))).toBe(
      '2026-09-06',
    );
  });

  it('counts only bank-open days strictly after the request date', () => {
    // Sunday request: Mon=1, Tue=2, Wed=3.
    expect(countThaiBankOpenDaysAfter('2026-09-06', '2026-09-07')).toBe(1);
    expect(countThaiBankOpenDaysAfter('2026-09-06', '2026-09-08')).toBe(2);
    expect(countThaiBankOpenDaysAfter('2026-09-06', '2026-09-09')).toBe(3);
    expect(countThaiBankOpenDaysAfter('2026-09-06', '2026-09-06')).toBe(0);
  });

  it('skips Songkran when adding three working days after a Friday request', () => {
    // Fri 10 Apr 2026 → skip 11-12 weekend and 13-15 Songkran → Thu 16, Fri 17, Mon 20.
    expect(addThaiBankWorkingDaysAfter('2026-04-10', 3)).toBe('2026-04-20');
  });

  it('puts the 3-working-day due date on the third bank-open day after the request', () => {
    // Sunday 6 Sep 2026 request → due Wednesday 9 Sep.
    expect(thaiBankSlaDueDate(new Date('2026-09-06T05:00:40.000Z'))).toBe(
      '2026-09-09',
    );
    // Wednesday 9 Sep 07:27 Bangkok (00:27 UTC) → Thu, Fri, Mon 14.
    expect(thaiBankSlaDueDate(new Date('2026-09-09T00:27:47.000Z'))).toBe(
      '2026-09-14',
    );
  });

  it('fires the reminder once two bank-open days have passed (one working day left)', () => {
    const sundayRequest = new Date('2026-09-06T05:00:40.000Z');
    // Monday 06:00 Bangkok = Sunday 23:00 UTC — only 1 working day (Mon) so far.
    expect(
      thaiBankSlaIsNearlyDue(
        sundayRequest,
        new Date('2026-09-06T23:00:00.000Z'),
      ),
    ).toBe(false);
    // Tuesday 06:00 Bangkok = Monday 23:00 UTC — 2 working days.
    expect(
      thaiBankSlaIsNearlyDue(
        sundayRequest,
        new Date('2026-09-07T23:00:00.000Z'),
      ),
    ).toBe(true);
    // Wednesday due morning still reminds (idempotency drops the duplicate).
    expect(
      thaiBankSlaIsNearlyDue(
        sundayRequest,
        new Date('2026-09-08T23:00:00.000Z'),
      ),
    ).toBe(true);
  });

  it('exposes elapsed working days for the email row', () => {
    expect(
      thaiBankSlaElapsedWorkingDays(
        new Date('2026-09-06T05:00:40.000Z'),
        new Date('2026-09-07T23:00:00.000Z'),
      ),
    ).toBe(2);
  });
});

describe('#3113 paused days and overdue', () => {
  // Bangkok is UTC+7. No Thai bank holiday falls between 6 and 15 Sep 2026.
  // Sun 6 Sep, 12:00 Bangkok: due Wed 9 Sep, or Mon 14 Sep with 3 paused days.
  const SUNDAY = new Date('2026-09-06T05:00:40.000Z');
  // Tue 8 Sep, 10:00 Bangkok: due Fri 11 Sep.
  const TUESDAY = new Date('2026-09-08T03:00:00.000Z');

  it('given 3 paused bank days > then the due date moves on to Mon 14 Sep', () => {
    expect(thaiBankSlaDueDate(SUNDAY, 3)).toBe('2026-09-14');
  });

  it('given no paused days > then the due date stays on Wed 9 Sep', () => {
    expect(thaiBankSlaDueDate(SUNDAY, 0)).toBe('2026-09-09');
    expect(thaiBankSlaDueDate(SUNDAY)).toBe('2026-09-09');
  });

  it('given 3 paused bank days > then the elapsed count leaves them out', () => {
    // Fri 11 Sep: 5 bank days used, 3 of them paused.
    expect(
      thaiBankSlaElapsedWorkingDays(
        SUNDAY,
        new Date('2026-09-10T23:00:00.000Z'),
        3,
      ),
    ).toBe(2);
  });

  it('given more paused days than days used > then the elapsed count is never below zero', () => {
    expect(
      thaiBankSlaElapsedWorkingDays(
        SUNDAY,
        new Date('2026-09-07T23:00:00.000Z'),
        9,
      ),
    ).toBe(0);
  });

  it('given an unreadable paused count > then it counts no pause', () => {
    const now = new Date('2026-09-07T23:00:00.000Z');
    expect(thaiBankSlaElapsedWorkingDays(SUNDAY, now, -2)).toBe(2);
    expect(thaiBankSlaElapsedWorkingDays(SUNDAY, now, Number.NaN)).toBe(2);
  });

  it('given the due date itself > then the row is not overdue yet', () => {
    expect(
      thaiBankSlaIsOverdue(TUESDAY, new Date('2026-09-10T23:00:00.000Z')),
    ).toBe(false);
  });

  it('given the Saturday after the due date > then the row is overdue', () => {
    expect(
      thaiBankSlaIsOverdue(TUESDAY, new Date('2026-09-11T23:00:00.000Z')),
    ).toBe(true);
  });

  it('given 3 paused bank days > then overdue starts from the moved due date', () => {
    expect(
      thaiBankSlaIsOverdue(SUNDAY, new Date('2026-09-13T23:00:00.000Z'), 3),
    ).toBe(false);
    expect(
      thaiBankSlaIsOverdue(SUNDAY, new Date('2026-09-14T23:00:00.000Z'), 3),
    ).toBe(true);
  });

  it('given 3 paused bank days > then the reminder day moves on by them', () => {
    expect(
      thaiBankSlaIsNearlyDue(SUNDAY, new Date('2026-09-09T23:00:00.000Z'), 3),
    ).toBe(false);
    expect(
      thaiBankSlaIsNearlyDue(SUNDAY, new Date('2026-09-10T23:00:00.000Z'), 3),
    ).toBe(true);
  });
});
