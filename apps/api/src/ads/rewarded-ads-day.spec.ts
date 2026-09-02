import { bangkokDayKey } from './rewarded-ads-day';

describe('bangkokDayKey', () => {
  it('uses Asia/Bangkok (UTC+7, no DST), not the host timezone', () => {
    // 2026-09-02 23:30 Bangkok == 16:30 UTC same calendar day.
    expect(bangkokDayKey(new Date('2026-09-02T16:30:00.000Z'))).toBe(
      '2026-09-02',
    );
    // 00:30 Bangkok on the 3rd == 17:30 UTC on the 2nd.
    expect(bangkokDayKey(new Date('2026-09-02T17:30:00.000Z'))).toBe(
      '2026-09-03',
    );
  });
});
