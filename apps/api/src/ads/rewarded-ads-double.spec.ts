import {
  AD_REWARD_PLACEMENT_DAILY_CHECKIN_BOOST,
  AD_REWARD_PLACEMENT_DOUBLE_REWARD,
  DOUBLE_REWARD_ACTIONS,
  dailyCheckinGrantLedgerKey,
  doubleRewardLedgerKey,
  doubleRewardPoints,
  isRewardedAdsDoubleEnabled,
  parseDoubleRewardGrantRef,
  parseQuestTaskAwardKey,
  parseRewardedAdsDoubleMaxPoints,
  questTaskGrantIdentity,
} from './rewarded-ads-double';

const USER = '64b000000000000000000001';
const OTHER = '64b000000000000000000002';
const QUEST = '65c000000000000000000003';
const REFEREE = '64b000000000000000000009';

describe('rewarded-ads double reward rules', () => {
  describe('REWARDED_ADS_DOUBLE_ENABLED', () => {
    it('opens only on the literal "1"', () => {
      expect(
        isRewardedAdsDoubleEnabled({ REWARDED_ADS_DOUBLE_ENABLED: '1' }),
      ).toBe(true);
      for (const value of [undefined, '', '0', 'true', ' 1 ', 'yes']) {
        expect(
          isRewardedAdsDoubleEnabled({ REWARDED_ADS_DOUBLE_ENABLED: value }),
        ).toBe(false);
      }
    });
  });

  describe('REWARDED_ADS_DOUBLE_MAX_POINTS', () => {
    it('defaults to 50 and accepts a positive integer', () => {
      expect(parseRewardedAdsDoubleMaxPoints({})).toBe(50);
      expect(
        parseRewardedAdsDoubleMaxPoints({ REWARDED_ADS_DOUBLE_MAX_POINTS: '' }),
      ).toBe(50);
      expect(
        parseRewardedAdsDoubleMaxPoints({
          REWARDED_ADS_DOUBLE_MAX_POINTS: '20',
        }),
      ).toBe(20);
    });

    it('fails closed (null) on anything that is not a positive integer', () => {
      for (const value of ['0', '-5', '1.5', 'abc', '1e3', '050']) {
        expect(
          parseRewardedAdsDoubleMaxPoints({
            REWARDED_ADS_DOUBLE_MAX_POINTS: value,
          }),
        ).toBeNull();
      }
    });
  });

  describe('doubleRewardPoints', () => {
    it('pays a quest task reward again, capped at the max', () => {
      expect(doubleRewardPoints('quest_task', 10, 50)).toBe(10);
      expect(doubleRewardPoints('quest_task', 80, 50)).toBe(50);
      expect(doubleRewardPoints('quest_task', 10, 5)).toBe(5);
    });

    it('keeps a check-in day inside the 50-point daily ceiling (contract D4)', () => {
      expect(doubleRewardPoints('daily_checkin', 20, 50)).toBe(20);
      expect(doubleRewardPoints('daily_checkin', 25, 50)).toBe(25);
      expect(doubleRewardPoints('daily_checkin', 35, 50)).toBe(15);
      expect(doubleRewardPoints('daily_checkin', 50, 50)).toBe(0);
      expect(doubleRewardPoints('daily_checkin', 20, 10)).toBe(10);
    });

    it('grants nothing for a malformed base or max', () => {
      for (const base of [0, -1, 1.5, Number.NaN]) {
        expect(doubleRewardPoints('quest_task', base, 50)).toBe(0);
        expect(doubleRewardPoints('daily_checkin', base, 50)).toBe(0);
      }
      expect(doubleRewardPoints('quest_task', 10, 0)).toBe(0);
      expect(doubleRewardPoints('quest_task', 10, 2.5)).toBe(0);
    });
  });

  describe('ledger identities', () => {
    it('derives the check-in and quest grant identities from the member', () => {
      expect(dailyCheckinGrantLedgerKey(USER, '2026-10-24')).toBe(
        `daily_checkin:${USER}:2026-10-24`,
      );
      expect(questTaskGrantIdentity(QUEST, 'task_abc', USER)).toBe(
        `quest:${QUEST}:task:task_abc:user:${USER}`,
      );
    });

    it('keys every double outside the rank-bearing quest: namespace', () => {
      const key = doubleRewardLedgerKey(
        questTaskGrantIdentity(QUEST, 'task_abc', USER),
      );
      expect(key).toBe(
        `ad_double:v1:quest:${QUEST}:task:task_abc:user:${USER}`,
      );
      expect(key.startsWith('quest:')).toBe(false);
    });

    it('books doubles under their own non-quest actions', () => {
      expect(DOUBLE_REWARD_ACTIONS).toEqual({
        daily_checkin: 'daily_checkin_boost',
        quest_task: 'quest_task_ad_double',
      });
    });

    it('names the placements', () => {
      expect(AD_REWARD_PLACEMENT_DOUBLE_REWARD).toBe('double_reward');
      expect(AD_REWARD_PLACEMENT_DAILY_CHECKIN_BOOST).toBe(
        'daily_checkin_boost',
      );
    });
  });

  describe('parseQuestTaskAwardKey', () => {
    const base = `quest:${QUEST}:task:task_abc:user:${USER}`;

    it('reads a plain task award for this member', () => {
      expect(parseQuestTaskAwardKey(`${base}:epoch:0`, USER)).toEqual({
        identity: base,
        questId: QUEST,
        taskKey: 'task_abc',
        epoch: 0,
      });
      expect(parseQuestTaskAwardKey(`${base}:epoch:12`, USER)?.epoch).toBe(12);
    });

    it('refuses referral, partner display-only, compensation and other members', () => {
      for (const key of [
        `quest:${QUEST}:task:task_abc:referrer:${USER}:referee:${REFEREE}:epoch:0`,
        `quest:${QUEST}:task:task_abc:referrer:${USER}:referee:${REFEREE}:stage:purchased:epoch:0`,
        `partnersoft:acme:quest:${QUEST}:task:task_abc:user:${USER}:epoch:0`,
        `${base}:epoch:0:compensation`,
        `quest:${QUEST}:task:task_abc:user:${OTHER}:epoch:0`,
        `${base}:gogopass:v1`,
        `${base}:epoch:x`,
        `daily_checkin:${USER}:2026-10-24`,
        '',
      ]) {
        expect(parseQuestTaskAwardKey(key, USER)).toBeNull();
      }
    });
  });

  describe('parseDoubleRewardGrantRef', () => {
    it('accepts a check-in and a quest task reference', () => {
      expect(parseDoubleRewardGrantRef({ source: 'daily_checkin' })).toEqual({
        source: 'daily_checkin',
      });
      expect(
        parseDoubleRewardGrantRef({
          source: 'quest_task',
          questId: QUEST.toUpperCase(),
          taskKey: 'task_abc-1',
        }),
      ).toEqual({
        source: 'quest_task',
        questId: QUEST,
        taskKey: 'task_abc-1',
      });
    });

    it('refuses any other source or a malformed quest reference', () => {
      for (const value of [
        undefined,
        null,
        'daily_checkin',
        {},
        { source: 'referral' },
        { source: 'admin_grant' },
        { source: 'purchase' },
        { source: 'quest_task', questId: QUEST },
        { source: 'quest_task', taskKey: 'task_abc' },
        { source: 'quest_task', questId: 'not-an-id', taskKey: 'task_abc' },
        { source: 'quest_task', questId: QUEST, taskKey: 'a:b' },
        { source: 'quest_task', questId: QUEST, taskKey: '' },
        { source: 'quest_task', questId: QUEST, taskKey: 'x'.repeat(129) },
      ]) {
        expect(parseDoubleRewardGrantRef(value)).toBeNull();
      }
    });
  });
});
