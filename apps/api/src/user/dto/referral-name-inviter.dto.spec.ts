import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';

import { NameMyInviterDto } from './referral-name-inviter.dto';

/**
 * The app asks "Who invited you?" from two places — a card after sign-up and
 * a row on the Referral page — and says which, so the evidence row records
 * where the answer came from. Anything else is refused at the edge: a source
 * is a label we chose, not free text.
 */
const errorsFor = (payload: Record<string, unknown>, field: string) =>
  validateSync(plainToInstance(NameMyInviterDto, payload)).filter(
    (error) => error.property === field,
  );

describe('NameMyInviterDto > source', () => {
  it.each(['post_signup', 'referral_page'])(
    'given %s > then it is accepted',
    (source) => {
      expect(errorsFor({ code: 'K7M2QX', source }, 'source')).toEqual([]);
    },
  );

  it('given no source, as existing callers send > then it is accepted', () => {
    expect(errorsFor({ code: 'K7M2QX' }, 'source')).toEqual([]);
  });

  it.each(['named_after', 'signup', 'POST_SIGNUP', '', 42, ['post_signup']])(
    'given %p > then it is rejected',
    (source) => {
      expect(errorsFor({ code: 'K7M2QX', source }, 'source')).toHaveLength(1);
    },
  );
});
