import {
  conversionApprovedAt,
  isInsideBonusPeriod,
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

describe('isInsideBonusPeriod', () => {
  const PERIOD = {
    startsAt: new Date('2026-11-01T00:00:00.000Z'),
    endsAt: new Date('2026-11-30T23:59:59.999Z'),
  };

  it('given the friend joined during the period and their purchase was approved during it > inside', () => {
    expect(
      isInsideBonusPeriod({
        friendJoinedAt: new Date('2026-11-03T10:00:00.000Z'),
        approvedAt: new Date('2026-11-20T10:00:00.000Z'),
        period: PERIOD,
      }),
    ).toBe(true);
  });

  it('given a friend who joined before the period > outside, however much they shop during it', () => {
    /*
     * The campaign exists to get new friends invited. A member who was already
     * on the books earns their inviter under the ordinary rules — otherwise
     * announcing a period would quietly re-price every friendship already
     * made, and drive no new invitations at all.
     */
    expect(
      isInsideBonusPeriod({
        friendJoinedAt: new Date('2026-08-01T00:00:00.000Z'),
        approvedAt: new Date('2026-11-20T10:00:00.000Z'),
        period: PERIOD,
      }),
    ).toBe(false);
  });

  it('given a friend who joined during the period but whose purchase is approved after it > outside', () => {
    expect(
      isInsideBonusPeriod({
        friendJoinedAt: new Date('2026-11-03T10:00:00.000Z'),
        approvedAt: new Date('2026-12-02T10:00:00.000Z'),
        period: PERIOD,
      }),
    ).toBe(false);
  });

  it('given both ends exactly on the boundary > inside, because an operator typing a date means that whole moment', () => {
    expect(
      isInsideBonusPeriod({
        friendJoinedAt: PERIOD.startsAt,
        approvedAt: PERIOD.endsAt,
        period: PERIOD,
      }),
    ).toBe(true);
  });

  it('given no period is configured > outside, so the ordinary limit keeps applying', () => {
    expect(
      isInsideBonusPeriod({
        friendJoinedAt: new Date('2026-11-03T10:00:00.000Z'),
        approvedAt: new Date('2026-11-20T10:00:00.000Z'),
        period: { startsAt: null, endsAt: null },
      }),
    ).toBe(false);
  });

  it('given a half-configured period > outside, rather than guessing the missing end', () => {
    expect(
      isInsideBonusPeriod({
        friendJoinedAt: new Date('2026-11-03T10:00:00.000Z'),
        approvedAt: new Date('2026-11-20T10:00:00.000Z'),
        period: { startsAt: PERIOD.startsAt, endsAt: null },
      }),
    ).toBe(false);
  });

  it('given we do not know when the friend joined > outside, because the ordinary limit is the safe answer', () => {
    expect(
      isInsideBonusPeriod({
        friendJoinedAt: null,
        approvedAt: new Date('2026-11-20T10:00:00.000Z'),
        period: PERIOD,
      }),
    ).toBe(false);
  });
});
