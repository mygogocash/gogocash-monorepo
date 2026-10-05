import { parseUserIdFromAffSub1 } from 'src/withdraw/conversion-user-id.util';

import {
  MEMBER_TAG_PATTERN,
  isUntaggedOrderAlertEnabled,
  resolveUntaggedOrderWeeklyThreshold,
} from './untagged-orders';

/**
 * #3130 slice C — what counts as an untagged order, and the two switches.
 */
describe('untagged orders', () => {
  /**
   * The Mongo filter cannot call `parseUserIdFromAffSub1`, so it carries its
   * own copy of the tag shape. If the two disagree, the weekly count reports
   * orders that are credited to a member, or misses ones that are not.
   */
  describe('MEMBER_TAG_PATTERN', () => {
    it.each([
      'user_id:68bf99fed9667685c1637607',
      '  user_id:68BF99FED9667685C1637607  ',
      'user_id:guest',
      'user_id: 68bf99fed9667685c1637607',
      'user_id:68bf99fed9667685c163760',
      'aaa.08123456789',
      '',
      'user_id:68bf99fed9667685c1637607x',
    ])('agrees with parseUserIdFromAffSub1 on %p', (affSub1) => {
      expect(MEMBER_TAG_PATTERN.test(affSub1)).toBe(
        parseUserIdFromAffSub1(affSub1) !== null,
      );
    });
  });

  describe('isUntaggedOrderAlertEnabled', () => {
    it.each([
      [undefined, false],
      ['', false],
      ['false', false],
      ['1', false],
      ['yes', false],
      ['true', true],
      [' TRUE ', true],
    ])('%p is %p (opt-in: only the literal true sends)', (raw, expected) => {
      expect(isUntaggedOrderAlertEnabled(raw)).toBe(expected);
    });
  });

  describe('resolveUntaggedOrderWeeklyThreshold', () => {
    const KEY = 'UNTAGGED_ORDER_WEEKLY_THRESHOLD';

    it('defaults to 5 a week, the owner example, without a warning', () => {
      expect(resolveUntaggedOrderWeeklyThreshold({})).toEqual({
        threshold: 5,
        fallback: false,
      });
      expect(resolveUntaggedOrderWeeklyThreshold({ [KEY]: '  ' })).toEqual({
        threshold: 5,
        fallback: false,
      });
    });

    it('takes a positive whole number', () => {
      expect(resolveUntaggedOrderWeeklyThreshold({ [KEY]: '12' })).toEqual({
        threshold: 12,
        fallback: false,
      });
    });

    it.each(['0', '-3', '2.5', 'five', '1e3', '99999999999999999999'])(
      'falls back to 5 and says so for %p',
      (raw) => {
        expect(resolveUntaggedOrderWeeklyThreshold({ [KEY]: raw })).toEqual({
          threshold: 5,
          fallback: true,
        });
      },
    );
  });
});
