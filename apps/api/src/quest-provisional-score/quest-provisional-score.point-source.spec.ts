import {
  questPointProjectionNeedsRefresh,
  questPointSourceTimestamp,
  summarizeQuestPointSources,
} from './quest-provisional-score.point-source';

describe('Quest provisional-score Point sources', () => {
  it('uses the same referral and social timestamps as the legacy ranking', () => {
    const createdAt = new Date('2026-07-02T00:00:00.000Z');
    const updatedAt = new Date('2026-07-03T00:00:00.000Z');
    expect(
      questPointSourceTimestamp({
        type: 'add',
        action: 'referral',
        createdAt,
        updatedAt,
      }),
    ).toEqual(createdAt);
    expect(
      questPointSourceTimestamp({
        type: 'add',
        action: 'reward_quest_social_share',
        createdAt,
        updatedAt,
      }),
    ).toEqual(updatedAt);
    expect(
      questPointSourceTimestamp({
        type: 'add',
        action: 'purchase',
        createdAt,
        updatedAt,
      }),
    ).toBeNull();
  });

  it('produces stable sums and changes its high-water hash for source drift', () => {
    const referral = {
      _id: '000000000000000000000001',
      user_id: '000000000000000000000101',
      type: 'add',
      action: 'referral',
      point: 20,
      createdAt: new Date('2026-07-02T00:00:00.000Z'),
      updatedAt: new Date('2026-07-02T00:00:00.000Z'),
    };
    const social = {
      _id: '000000000000000000000002',
      user_id: '000000000000000000000101',
      type: 'add',
      action: 'reward_quest_social_share',
      point: 30,
      createdAt: new Date('2026-07-03T00:00:00.000Z'),
      updatedAt: new Date('2026-07-04T00:00:00.000Z'),
    };
    const summary = summarizeQuestPointSources([referral], [social]);

    expect(summary).toMatchObject({
      referralPoints: 20,
      socialPoints: 30,
    });
    expect(summary.pointSourceHighWater).toMatch(/^[a-f0-9]{64}$/);
    expect(summarizeQuestPointSources([referral], [social])).toEqual(summary);
    expect(
      summarizeQuestPointSources([{ ...referral, point: 21 }], [social])
        .pointSourceHighWater,
    ).not.toBe(summary.pointSourceHighWater);
  });

  it('fails closed for an invalid or negative source row', () => {
    expect(() =>
      summarizeQuestPointSources(
        [
          {
            _id: '000000000000000000000001',
            type: 'remove',
            action: 'referral',
            point: 20,
          },
        ],
        [],
      ),
    ).toThrow(/invalid row/i);
    expect(() =>
      summarizeQuestPointSources(
        [
          {
            _id: '000000000000000000000001',
            type: 'add',
            action: 'referral',
            point: -1,
          },
        ],
        [],
      ),
    ).toThrow(/invalid/i);
  });

  it('detects both missing and stale point-derived projections', () => {
    const summary = summarizeQuestPointSources(
      [
        {
          _id: '000000000000000000000001',
          type: 'add',
          action: 'referral',
          point: 20,
          createdAt: new Date('2026-07-02T00:00:00.000Z'),
        },
      ],
      [],
    );
    expect(questPointProjectionNeedsRefresh(null, summary)).toBe(true);
    expect(
      questPointProjectionNeedsRefresh(
        {
          referral_points: 10,
          social_points: 0,
          point_source_high_water: summary.pointSourceHighWater,
        },
        summary,
      ),
    ).toBe(true);
    expect(
      questPointProjectionNeedsRefresh(
        {
          referral_points: 20,
          social_points: 0,
          point_source_high_water: 'stale',
        },
        summary,
      ),
    ).toBe(true);
    expect(
      questPointProjectionNeedsRefresh(
        {
          referral_points: 20,
          social_points: 0,
          point_source_high_water: summary.pointSourceHighWater,
        },
        summary,
      ),
    ).toBe(false);
  });
});
