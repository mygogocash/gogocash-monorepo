import { ConflictException } from '@nestjs/common';
import { createConnection } from 'mongoose';

import {
  NOT_ERASED,
  assertMemberNotErased,
  erasedMemberRefusal,
} from './erased-member-refusal';
import { User, UserSchema } from './schemas/user.schema';

describe('erased-member refusal (#4422, #4786)', () => {
  // The words the admin contact edits have answered with since #4422.
  const ERASED_MESSAGE =
    "This member's personal data was removed, so their profile and contacts can't be changed.";
  const UserDocumentModel = createConnection().model(User.name, UserSchema);
  const erasedAt = new Date('2026-10-02T03:00:00.000Z');

  it('erasedMemberRefusal > is a 409 with the contact edits words and no code', () => {
    const refusal = erasedMemberRefusal();

    expect(refusal).toBeInstanceOf(ConflictException);
    expect(refusal.getStatus()).toBe(409);
    expect(refusal.getResponse()).toEqual({
      statusCode: 409,
      message: ERASED_MESSAGE,
      error: 'Conflict',
    });
  });

  it.each([
    ['a lean', { anonymized_at: erasedAt }],
    [
      'a hydrated Mongoose',
      UserDocumentModel.hydrate({ anonymized_at: erasedAt }),
    ],
  ])('assertMemberNotErased > refuses %s erased member', (_label, member) => {
    expect(() => assertMemberNotErased(member)).toThrow(
      new ConflictException(ERASED_MESSAGE),
    );
  });

  it.each([
    ['never deleted', {}],
    [
      'in the 30-day grace window',
      {
        deletion_requested_at: new Date('2026-10-28T05:00:00.000Z'),
        deletion_scheduled_for: new Date('2026-11-27T05:00:00.000Z'),
        anonymized_at: null,
      },
    ],
    [
      'in the grace window, as a hydrated Mongoose document',
      UserDocumentModel.hydrate({
        deletion_scheduled_for: new Date('2026-11-27T05:00:00.000Z'),
      }),
    ],
  ])('assertMemberNotErased > lets a member %s through', (_label, member) => {
    expect(() => assertMemberNotErased(member)).not.toThrow();
  });

  it('NOT_ERASED > matches only a row with no erasure stamp (absent or null)', () => {
    expect(NOT_ERASED).toEqual({ anonymized_at: null });
  });
});
