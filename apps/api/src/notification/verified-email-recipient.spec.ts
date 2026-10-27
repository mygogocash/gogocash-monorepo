import { verifiedEmailRecipient } from './verified-email-recipient';

describe('verifiedEmailRecipient (#3473, the one email channel rule)', () => {
  it('given a verified account with an address > then the trimmed address is the recipient', () => {
    expect(
      verifiedEmailRecipient({
        email: '  member@example.com ',
        email_verified: true,
      }),
    ).toBe('member@example.com');
  });

  it.each([[null], [undefined]] as const)(
    'given no account (%p) > then there is no recipient',
    (account) => {
      expect(verifiedEmailRecipient(account)).toBeNull();
    },
  );

  it.each([[''], ['   '], [null], [undefined]] as const)(
    'given the address %p > then there is no recipient, however verified',
    (email) => {
      expect(
        verifiedEmailRecipient({ email, email_verified: true }),
      ).toBeNull();
    },
  );

  it.each([[false], [null], [undefined], ['true']] as const)(
    'given email_verified %p > then there is no recipient',
    (emailVerified) => {
      expect(
        verifiedEmailRecipient({
          email: 'member@example.com',
          email_verified: emailVerified as unknown as boolean,
        }),
      ).toBeNull();
    },
  );
});
