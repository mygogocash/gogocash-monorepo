import { Types } from 'mongoose';

import {
  claimOrderNumbersByUser,
  partnerOutcomeCounts,
  type OutcomeConversion,
} from './missing-order-partner-outcome';

const CLAIMANT = new Types.ObjectId('507f1f77bcf86cd799439011');
const OTHER_MEMBER = new Types.ObjectId('507f1f77bcf86cd799439099');

const claim = (orderId: string, userId: unknown = CLAIMANT) => ({
  user_id: userId,
  order_id: orderId,
});
const conversion = (
  status: string,
  subs: Partial<OutcomeConversion> = {},
): OutcomeConversion => ({
  user_id: CLAIMANT,
  conversion_status: status,
  ...subs,
});

describe('partnerOutcomeCounts', () => {
  it('given no submitted claims > then counts nothing', () => {
    expect(partnerOutcomeCounts([], [])).toEqual({
      submitted: 0,
      approved: 0,
      rejected: 0,
    });
  });

  it('given the partner approved the order > then the claim counts as approved', () => {
    const result = partnerOutcomeCounts(
      [claim('260924USU7E6K4')],
      [conversion('approved', { adv_sub2: '260924USU7E6K4' })],
    );

    expect(result).toEqual({ submitted: 1, approved: 1, rejected: 0 });
  });

  it('given the partner already paid the order > then it also counts as approved', () => {
    const result = partnerOutcomeCounts(
      [claim('260924USU7E6K4')],
      [conversion('paid', { adv_sub2: '260924USU7E6K4' })],
    );

    expect(result.approved).toBe(1);
  });

  it('given every item of the order was rejected > then the claim counts as rejected', () => {
    const result = partnerOutcomeCounts(
      [claim('260924USU7E6K4')],
      [
        conversion('rejected', { adv_sub2: '260924USU7E6K4' }),
        conversion('rejected', { adv_sub2: '260924USU7E6K4' }),
      ],
    );

    expect(result).toEqual({ submitted: 1, approved: 0, rejected: 1 });
  });

  it('given one item approved and one rejected > then the claim counts as approved', () => {
    const result = partnerOutcomeCounts(
      [claim('260924USU7E6K4')],
      [
        conversion('rejected', { adv_sub2: '260924USU7E6K4' }),
        conversion('approved', { adv_sub2: '260924USU7E6K4' }),
      ],
    );

    expect(result).toEqual({ submitted: 1, approved: 1, rejected: 0 });
  });

  it('given the partner has not answered yet > then the claim counts in neither', () => {
    const result = partnerOutcomeCounts(
      [claim('260924USU7E6K4'), claim('250918QK7XT3MB')],
      [conversion('pending', { adv_sub2: '260924USU7E6K4' })],
    );

    expect(result).toEqual({ submitted: 2, approved: 0, rejected: 0 });
  });

  it('given the customer typed the order number in lowercase with spaces > then it still matches', () => {
    const result = partnerOutcomeCounts(
      [claim('  260924usu7e6k4 ')],
      [conversion('approved', { adv_sub2: '260924USU7E6K4' })],
    );

    expect(result.approved).toBe(1);
  });

  it('given the partner put the order number in another order field > then it still matches', () => {
    const result = partnerOutcomeCounts(
      [claim('1043877652219044')],
      [conversion('rejected', { adv_sub1: '1043877652219044' })],
    );

    expect(result.rejected).toBe(1);
  });

  it('#3094 > given Shopee TH keeps the order as checkout | order in adv_sub1 > then it still matches', () => {
    const result = partnerOutcomeCounts(
      [claim('260224GR68U4U3')],
      [conversion('approved', { adv_sub1: '123456789 | 260224gr68u4u3' })],
    );

    expect(result.approved).toBe(1);
  });

  it('#3094 > given a field that only contains the order number inside other text > then it does not match', () => {
    const result = partnerOutcomeCounts(
      [claim('260224GR68U4U3')],
      [conversion('approved', { adv_sub3: 'Gift 260224GR68U4U3 box' })],
    );

    expect(result.approved).toBe(0);
  });

  it('given a claim saved with the older orderId field > then it still matches', () => {
    const result = partnerOutcomeCounts(
      [{ user_id: CLAIMANT, orderId: '260924USU7E6K4' }],
      [conversion('approved', { adv_sub2: '260924USU7E6K4' })],
    );

    expect(result.approved).toBe(1);
  });

  it('#3094 > given only another member has a conversion for the order number > then the claim counts in neither', () => {
    const result = partnerOutcomeCounts(
      [claim('260924USU7E6K4')],
      [
        conversion('approved', {
          user_id: OTHER_MEMBER,
          adv_sub2: '260924USU7E6K4',
        }),
      ],
    );

    expect(result).toEqual({ submitted: 1, approved: 0, rejected: 0 });
  });

  it('#3094 > given two members claimed the same order number > then each claim reads only its own conversions', () => {
    const result = partnerOutcomeCounts(
      [claim('260924USU7E6K4'), claim('260924USU7E6K4', OTHER_MEMBER)],
      [
        conversion('approved', { adv_sub2: '260924USU7E6K4' }),
        conversion('rejected', {
          user_id: OTHER_MEMBER,
          adv_sub2: '260924USU7E6K4',
        }),
      ],
    );

    expect(result).toEqual({ submitted: 2, approved: 1, rejected: 1 });
  });

  it('#3094 > given a claim or conversion with no member > then it never matches', () => {
    const result = partnerOutcomeCounts(
      [{ order_id: '260924USU7E6K4' }, claim('250918QK7XT3MB')],
      [
        conversion('approved', {
          user_id: undefined,
          adv_sub2: '260924USU7E6K4',
        }),
        conversion('approved', {
          user_id: undefined,
          adv_sub2: '250918QK7XT3MB',
        }),
      ],
    );

    expect(result).toEqual({ submitted: 2, approved: 0, rejected: 0 });
  });
});

describe('claimOrderNumbersByUser', () => {
  it('groups each claimant’s order numbers, normalized and de-duplicated', () => {
    const byUser = claimOrderNumbersByUser([
      claim(' 260924usu7e6k4 '),
      claim('260924USU7E6K4'),
      { user_id: CLAIMANT, orderId: '250918QK7XT3MB' },
      claim('2775771202253103481', OTHER_MEMBER),
    ]);

    expect(
      [...byUser.entries()].map(([user, orders]) => [user, [...orders]]),
    ).toEqual([
      [CLAIMANT.toHexString(), ['260924USU7E6K4', '250918QK7XT3MB']],
      [OTHER_MEMBER.toHexString(), ['2775771202253103481']],
    ]);
  });

  it('leaves out claims with no member, or an order number too short or unsafe to look up', () => {
    const byUser = claimOrderNumbersByUser([
      { order_id: '260924USU7E6K4' },
      claim('260924USU7E6K4', 'not-an-id'),
      claim('A1'),
      claim('2609\u000024USU7E6K4'),
    ]);

    expect(byUser.size).toBe(0);
  });
});
