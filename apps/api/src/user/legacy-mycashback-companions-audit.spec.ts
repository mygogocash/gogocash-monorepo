import { Types } from 'mongoose';

import { userLinkedCount } from '../../scripts/audit-legacy-mycashback-companions';

/**
 * The companion audit's `user_linked_count` column and its
 * `usersAlreadyLinked` summary (#810) must count the accounts settlement
 * would see, which is what resolveLinkedMyCashbackIds returns (#3180). A
 * raw array length counts an account once per representation.
 */
describe('audit-legacy-mycashback-companions userLinkedCount (#3180)', () => {
  // Fixed hex with the letters a-f, so letter case matters in every run.
  const x = new Types.ObjectId('65f0c0ffee0123456789abcd');
  const y = new Types.ObjectId('65f0deadbeef0123456789ab');

  it('given one account as an ObjectId and as hex strings in any case > then it counts one account', () => {
    expect(
      userLinkedCount({
        mycashback_linked_ids: [
          x,
          x.toHexString(),
          x.toHexString().toUpperCase(),
        ],
      }),
    ).toBe(1);
  });

  it('given two distinct accounts > then it counts two', () => {
    expect(userLinkedCount({ mycashback_linked_ids: [x, y] })).toBe(2);
  });

  it('given no valid link > then it counts zero, as settlement does', () => {
    expect(userLinkedCount({})).toBe(0);
    expect(userLinkedCount({ mycashback_linked_ids: null })).toBe(0);
    expect(userLinkedCount({ mycashback_linked_ids: [] })).toBe(0);
    expect(userLinkedCount({ mycashback_linked_ids: ['mcb-07', null] })).toBe(
      0,
    );
  });
});
