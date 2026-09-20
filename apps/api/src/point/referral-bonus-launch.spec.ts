import {
  conversionApprovedAt,
  planStartLineStamp,
} from './referral-bonus-launch';

describe('conversionApprovedAt', () => {
  const APPROVED = new Date('2026-10-05T09:00:00.000Z');
  const SHOPPED = new Date('2026-09-28T12:00:00.000Z');

  it('given a purchase the network has approved > uses the approval moment, not the shopping day', () => {
    expect(
      conversionApprovedAt({
        lifecycle_occurred_at: APPROVED,
        datetime_conversion: SHOPPED,
      }),
    ).toEqual(APPROVED);
  });

  it('given a purchase ingested before approval moments were recorded > falls back to the shopping day', () => {
    expect(conversionApprovedAt({ datetime_conversion: SHOPPED })).toEqual(
      SHOPPED,
    );
  });

  it('given dates stored as strings > reads them as dates', () => {
    expect(
      conversionApprovedAt({ lifecycle_occurred_at: APPROVED.toISOString() }),
    ).toEqual(APPROVED);
  });

  it('given an unreadable date > falls through to the next source rather than trusting it', () => {
    expect(
      conversionApprovedAt({
        lifecycle_occurred_at: 'not a date',
        datetime_conversion: SHOPPED,
      }),
    ).toEqual(SHOPPED);
  });

  it('given a purchase carrying no date at all > returns null, so the caller can refuse to guess', () => {
    expect(conversionApprovedAt({})).toBeNull();
  });
});

describe('planStartLineStamp', () => {
  const NOW = new Date('2026-10-01T09:15:00.000Z');
  const EARLIER = new Date('2026-09-20T00:00:00.000Z');

  it('given the bonus is switched on and no line has ever been drawn > draws it now', () => {
    expect(
      planStartLineStamp({ enabled: true, storedStartedAt: null, now: NOW }),
    ).toEqual(NOW);
  });

  it('given the bonus is switched off > draws nothing, so a service booting with it off cannot start the clock', () => {
    expect(
      planStartLineStamp({ enabled: false, storedStartedAt: null, now: NOW }),
    ).toBeNull();
  });

  it('given a line already exists > leaves it alone, so a pause and restart never moves it', () => {
    expect(
      planStartLineStamp({
        enabled: true,
        storedStartedAt: EARLIER,
        now: NOW,
      }),
    ).toBeNull();
  });
});
