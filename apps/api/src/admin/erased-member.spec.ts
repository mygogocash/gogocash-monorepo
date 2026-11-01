import { ConflictException } from '@nestjs/common';
import { createConnection } from 'mongoose';
import { User, UserSchema } from 'src/user/schemas/user.schema';
import { assertMemberNotErased } from './erased-member';

describe('assertMemberNotErased (#4786)', () => {
  // The exact words the admin contact edits already use (#4422).
  const ERASED_MESSAGE =
    "This member's personal data was removed, so their profile and contacts can't be changed.";
  const UserDocumentModel = createConnection().model(User.name, UserSchema);
  const erasedAt = new Date('2026-10-02T03:00:00.000Z');

  it.each([
    ['a lean', { anonymized_at: erasedAt }],
    [
      'a hydrated Mongoose',
      UserDocumentModel.hydrate({ anonymized_at: erasedAt }),
    ],
  ])(
    'refuses %s erased member document with 409 and the contact-edit words',
    (_label, member) => {
      expect(() => assertMemberNotErased(member)).toThrow(
        new ConflictException(ERASED_MESSAGE),
      );
    },
  );

  it.each([
    ['never deleted', {}],
    ['in the 30-day grace window', { anonymized_at: null }],
  ])('lets a member %s through', (_label, member) => {
    expect(() => assertMemberNotErased(member)).not.toThrow();
  });
});
