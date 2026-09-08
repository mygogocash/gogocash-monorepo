import {
  questPointProjectionNeedsRefresh,
  questPointSourceTimestamp,
  questReferralAwardQuestId,
  questReferralPointSourceFilter,
  questRefreshAccepts,
  questRefreshCandidateFilter,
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

describe('quest task referral awards on the leaderboard (#2352)', () => {
  const questId = '68801122334455667788aabb';
  const awardKey = (suffix = '') =>
    `quest:${questId}:task:task_ref_01:referrer:aaaaaaaaaaaaaaaaaaaaaaaa:referee:bbbbbbbbbbbbbbbbbbbbbbbb:epoch:0${suffix}`;

  describe('questReferralAwardQuestId', () => {
    it('reads the quest out of a referral award key', () => {
      expect(questReferralAwardQuestId(awardKey())).toBe(questId);
    });

    it('reads the quest out of a compensation key too', () => {
      expect(questReferralAwardQuestId(awardKey(':compensation'))).toBe(
        questId,
      );
    });

    it('ignores a non-referral task award — those score as conversions', () => {
      expect(
        questReferralAwardQuestId(
          `quest:${questId}:task:task_brand_01:user:aaaaaaaaaaaaaaaaaaaaaaaa:epoch:0`,
        ),
      ).toBeNull();
    });

    it('ignores a display-only partner award in another namespace', () => {
      expect(
        questReferralAwardQuestId(
          `partnersoft:minipay:quest:${questId}:task:t:referrer:a:referee:b`,
        ),
      ).toBeNull();
    });

    it('ignores anything that is not an award key', () => {
      expect(
        questReferralAwardQuestId('referral:base:v1:referrer:a:referee:b'),
      ).toBeNull();
      expect(questReferralAwardQuestId('')).toBeNull();
      expect(questReferralAwardQuestId(undefined)).toBeNull();
    });
  });

  describe('summarizeQuestPointSources nets reversals', () => {
    const row = (point: number, type: string, id: string) => ({
      _id: id,
      point,
      type,
      action: 'quest_task_v2',
      createdAt: new Date('2026-07-20T00:00:00.000Z'),
      updatedAt: new Date('2026-07-20T00:00:00.000Z'),
      idempotency_key: awardKey(),
    });

    it('adds the two halves of one friend together', () => {
      expect(
        summarizeQuestPointSources([row(5, 'add', 'a'), row(5, 'add', 'b')], [])
          .referralPoints,
      ).toBe(10);
    });

    it('takes back a refunded half', () => {
      expect(
        summarizeQuestPointSources(
          [row(5, 'add', 'a'), row(5, 'add', 'b'), row(5, 'remove', 'c')],
          [],
        ).referralPoints,
      ).toBe(5);
    });

    it('still accepts the legacy referral rows already on the board', () => {
      expect(
        summarizeQuestPointSources(
          [
            {
              _id: 'legacy',
              point: 50,
              type: 'add',
              action: 'referral',
              createdAt: new Date('2026-07-02T00:00:00.000Z'),
            },
          ],
          [],
        ).referralPoints,
      ).toBe(50);
    });

    it('refuses a row that is neither', () => {
      expect(() =>
        summarizeQuestPointSources(
          [{ _id: 'x', point: 5, type: 'add', action: 'purchase' }],
          [],
        ),
      ).toThrow();
    });
  });

  it('timestamps a quest task award so a change is noticed', () => {
    const updatedAt = new Date('2026-09-20T00:00:00.000Z');
    expect(
      questPointSourceTimestamp({
        type: 'remove',
        action: 'quest_task_v2',
        createdAt: new Date('2026-07-20T00:00:00.000Z'),
        updatedAt,
        idempotency_key: awardKey(':compensation'),
      }),
    ).toEqual(updatedAt);
  });
});

describe('questReferralPointSourceFilter (#2352)', () => {
  const userId = 'aaaaaaaaaaaaaaaaaaaaaaaa';
  const questId = '68801122334455667788aabb';
  const windowStart = new Date('2026-07-01T00:00:00.000Z');
  const windowEnd = new Date('2026-08-01T00:00:00.000Z');

  const filter = () =>
    questReferralPointSourceFilter(userId, questId, {
      window_start_at: windowStart,
      window_end_exclusive_at: windowEnd,
    });

  it('always scopes to the one member', () => {
    expect(String(filter().user_id)).toBe(userId);
  });

  it('keeps the legacy referral rows inside the campaign window', () => {
    const legacy = filter().$or.find(
      (clause: Record<string, unknown>) => clause.action === 'referral',
    );
    expect(legacy).toMatchObject({
      action: 'referral',
      type: 'add',
      createdAt: { $gte: windowStart, $lt: windowEnd },
    });
  });

  it('takes quest task referral awards by quest, with no date bound', () => {
    const award = filter().$or.find(
      (clause: Record<string, unknown>) => clause.action === 'quest_task_v2',
    );
    expect(award.createdAt).toBeUndefined();
    expect(award.updatedAt).toBeUndefined();
    expect(award.idempotency_key.$regex).toContain(questId);
    expect(
      new RegExp(award.idempotency_key.$regex).test(
        `quest:${questId}:task:t1:referrer:${userId}:referee:bbbbbbbbbbbbbbbbbbbbbbbb:epoch:0`,
      ),
    ).toBe(true);
  });

  it('does not match another quest', () => {
    const award = filter().$or.find(
      (clause: Record<string, unknown>) => clause.action === 'quest_task_v2',
    );
    expect(
      new RegExp(award.idempotency_key.$regex).test(
        'quest:99999999999999999999aabb:task:t1:referrer:x:referee:y:epoch:0',
      ),
    ).toBe(false);
  });

  it('does not match this quest’s brand task awards', () => {
    const award = filter().$or.find(
      (clause: Record<string, unknown>) => clause.action === 'quest_task_v2',
    );
    expect(
      new RegExp(award.idempotency_key.$regex).test(
        `quest:${questId}:task:t1:user:${userId}:epoch:0`,
      ),
    ).toBe(false);
  });
});

describe('refreshing the board for a referral award (#2352)', () => {
  const questId = '68801122334455667788aabb';
  const otherQuest = '99999999999999999999aabb';
  const inWindow = new Date('2026-07-15T00:00:00.000Z');
  const longAfter = new Date('2026-09-20T00:00:00.000Z');
  const config = {
    window_start_at: new Date('2026-07-01T00:00:00.000Z'),
    window_end_exclusive_at: new Date('2026-08-01T00:00:00.000Z'),
    arrival_grace_end_at: new Date('2026-11-01T00:00:00.000Z'),
  };
  const allowlist = [questId, otherQuest];

  describe('which quests are considered', () => {
    it('given a referral award > pins the quest named in its key', () => {
      const filter = questRefreshCandidateFilter(allowlist, longAfter, questId);
      expect(filter._id).toEqual({ $in: [questId] });
      expect(filter['provisional_scoring.window_start_at']).toBeUndefined();
      expect(
        filter['provisional_scoring.window_end_exclusive_at'],
      ).toBeUndefined();
    });

    it('given a referral award for a quest outside the allowlist > considers none', () => {
      const filter = questRefreshCandidateFilter(
        [otherQuest],
        longAfter,
        questId,
      );
      expect(filter._id).toEqual({ $in: [] });
    });

    it('given any other point > keeps matching on the window', () => {
      const filter = questRefreshCandidateFilter(allowlist, inWindow, null);
      expect(filter._id).toEqual({ $in: allowlist });
      expect(filter['provisional_scoring.window_start_at']).toEqual({
        $lte: inWindow,
      });
    });
  });

  describe('whether the rebuild runs', () => {
    it('given a referral award long after the window > still rebuilds', () => {
      expect(
        questRefreshAccepts(questId, questId, longAfter, longAfter, config),
      ).toBe(true);
    });

    it('given a referral award for a different quest > refuses', () => {
      expect(
        questRefreshAccepts(questId, otherQuest, longAfter, longAfter, config),
      ).toBe(false);
    });

    it('given a referral award past the operator’s arrival grace > refuses', () => {
      const past = new Date('2026-12-01T00:00:00.000Z');
      expect(questRefreshAccepts(questId, questId, past, past, config)).toBe(
        false,
      );
    });

    it('given any other point outside the window > refuses, as before', () => {
      expect(
        questRefreshAccepts(null, questId, longAfter, longAfter, config),
      ).toBe(false);
    });

    it('given any other point inside the window > accepts, as before', () => {
      expect(
        questRefreshAccepts(null, questId, inWindow, inWindow, config),
      ).toBe(true);
    });
  });
});
