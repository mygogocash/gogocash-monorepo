import { averageHoursToSubmit } from './missing-order-submit-time';

const HOUR = 60 * 60 * 1000;
const filed = new Date('2026-09-20T02:00:00.000Z');
const submittedAfter = (hours: number) => ({
  createdAt: filed,
  partner_submitted_at: new Date(filed.getTime() + hours * HOUR),
});

describe('averageHoursToSubmit', () => {
  it('given no submitted claims > then there is no average', () => {
    expect(averageHoursToSubmit([])).toBeNull();
  });

  it('given claims submitted 2h and 5h after filing > then averages 3.5h', () => {
    expect(averageHoursToSubmit([submittedAfter(2), submittedAfter(5)])).toBe(
      3.5,
    );
  });

  it('given an uneven average > then rounds to one decimal', () => {
    // 1h 20m → 1.333… → 1.3
    expect(averageHoursToSubmit([submittedAfter(4 / 3)])).toBe(1.3);
  });

  it('given a claim missing either time > then leaves it out of the average', () => {
    expect(
      averageHoursToSubmit([
        submittedAfter(6),
        { createdAt: filed, partner_submitted_at: null },
        { partner_submitted_at: new Date(filed.getTime() + HOUR) },
      ]),
    ).toBe(6);
  });

  it('given a Submit time before the filing time > then leaves it out', () => {
    expect(averageHoursToSubmit([submittedAfter(3), submittedAfter(-2)])).toBe(
      3,
    );
  });
});
