import { MEMBER_CLAIM_ATTRIBUTION_SOURCE } from 'src/involve/claim-attach-unattributed';
import { parseUserIdFromAffSub1 } from 'src/withdraw/conversion-user-id.util';

import {
  MEMBER_TAG_PATTERN,
  UNTAGGED_ORDER_ALERT_ENABLED_ENV,
  UNTAGGED_ORDER_MATCH,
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

  /**
   * An order that arrived with no tag stays an untagged order after a member
   * recovers it with a missing-order claim: the #3103 claim-attach sets
   * `user_id` and `attribution_source: member_claim` and leaves `aff_sub1` as
   * the partner sent it. Without the second branch every recovery would shrink
   * a past week's count, and an attach before the morning run could hide a
   * burst from the alert.
   */
  describe('UNTAGGED_ORDER_MATCH', () => {
    it('matches no valid tag, and either no member or a member from a claim', () => {
      expect(UNTAGGED_ORDER_MATCH).toEqual({
        aff_sub1: { $not: MEMBER_TAG_PATTERN },
        $or: [
          { user_id: null },
          { attribution_source: MEMBER_CLAIM_ATTRIBUTION_SOURCE },
        ],
      });
    });
  });

  describe('isUntaggedOrderAlertEnabled', () => {
    it('reads UNTAGGED_ORDER_ALERT_ENABLED', () => {
      expect(UNTAGGED_ORDER_ALERT_ENABLED_ENV).toBe(
        'UNTAGGED_ORDER_ALERT_ENABLED',
      );
    });

    it.each([
      [undefined, false],
      ['', false],
      ['0', false],
      ['true', false],
      ['TRUE', false],
      [' 1 ', false],
      ['yes', false],
      ['1', true],
    ])(
      '%p is %p (opt-in, fail-closed: only the literal 1 sends)',
      (raw, expected) => {
        expect(isUntaggedOrderAlertEnabled(raw)).toBe(expected);
      },
    );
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
