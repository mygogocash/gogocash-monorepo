import {
  UserIdentitySchema,
  USER_IDENTITY_UNIQUE_INDEX,
} from './user-identity.schema';

/**
 * The identity registry is a MONEY-adjacent auth join point (#1060): once
 * downstream reads switch from `User.address` / `User.id_line` to
 * `user_identities.external_user_id`, an unbounded active pair on
 * (provider, external_user_id) turns "who owns this MiniPay wallet" into a
 * coin flip. These tests pin the exact index shape the database must
 * arbitrate on. Broken here = broken security guarantee.
 */
describe('UserIdentitySchema', () => {
  it('carries autoIndex: false so index creation is a controlled migration', () => {
    expect(UserIdentitySchema.get('autoIndex')).toBe(false);
  });

  it('exposes the canonical unique-index shape as a shared constant', () => {
    expect(USER_IDENTITY_UNIQUE_INDEX).toEqual({
      collection: 'user_identities',
      name: 'uniq_user_identity',
      key: { provider: 1, external_user_id: 1 },
      partialFilterExpression: { released: false },
    });
  });

  it('defines the active-only partial unique index on (provider, external_user_id)', () => {
    const active = UserIdentitySchema.indexes().find(
      ([fields]) =>
        (fields as Record<string, unknown>).provider === 1 &&
        (fields as Record<string, unknown>).external_user_id === 1,
    );
    expect(active).toEqual([
      { provider: 1, external_user_id: 1 },
      {
        name: 'uniq_user_identity',
        unique: true,
        partialFilterExpression: { released: false },
      },
    ]);
  });

  it('indexes user_id so listForUser stays a bounded scan', () => {
    const userIndex = UserIdentitySchema.indexes().find(
      ([fields]) => (fields as Record<string, unknown>).user_id === 1,
    );
    expect(userIndex?.[0]).toEqual({ user_id: 1 });
  });
});
