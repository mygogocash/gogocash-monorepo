import {
  evaluateMiniPayUnlink,
  evaluateSocialUnlink,
  firebaseSocialIdentityField,
  firebaseSocialProviderFromSignInProvider,
  isMiniPayPrimaryAccount,
  isPrimarySignInProvider,
  isSyntheticFirebaseId,
  LINKABLE_SOCIAL_PROVIDERS,
  listUsableSignInMethods,
} from './social-link-policy';

describe('social-link-policy', () => {
  describe('firebaseSocialProviderFromSignInProvider', () => {
    it('given google.com > then it maps to google', () => {
      expect(firebaseSocialProviderFromSignInProvider('google.com')).toBe(
        'google',
      );
      expect(firebaseSocialIdentityField('google.com')).toBe('id_google');
    });

    it('given facebook.com > then it maps to facebook', () => {
      expect(firebaseSocialProviderFromSignInProvider('facebook.com')).toBe(
        'facebook',
      );
      expect(firebaseSocialIdentityField('facebook.com')).toBe('id_facebook');
    });

    // Fail closed: a phone/password/apple credential must never be filed under
    // one of the two fields the sign-in path resolves as a social link.
    it.each(['phone', 'password', 'apple.com', 'twitter.com', undefined, null])(
      'given %s > then there is no linkable provider',
      (signInProvider) => {
        expect(
          firebaseSocialProviderFromSignInProvider(signInProvider as string),
        ).toBeNull();
        expect(
          firebaseSocialIdentityField(signInProvider as string),
        ).toBeNull();
      },
    );
  });

  describe('isSyntheticFirebaseId', () => {
    // These are JWT-binding filler minted by logins that never touch Firebase.
    // Nobody can present one to Firebase, so none is a usable sign-in method.
    it.each(['line_U123', 'telegram_456', 'minipay:0xabc', '', '   '])(
      'given %s > then it is synthetic',
      (value) => {
        expect(isSyntheticFirebaseId(value)).toBe(true);
      },
    );

    it('given a real Firebase uid > then it is not synthetic', () => {
      expect(isSyntheticFirebaseId('7Xk2mQpLrS3tUv9wYz')).toBe(false);
    });

    it('given undefined > then it is synthetic', () => {
      expect(isSyntheticFirebaseId(undefined)).toBe(true);
    });
  });

  describe('listUsableSignInMethods', () => {
    it('given a LINE-registered account > then only line counts', () => {
      expect(
        listUsableSignInMethods({
          id_firebase: 'line_U123',
          provider: 'line',
          id_line: 'U123',
        }),
      ).toEqual(['line']);
    });

    it('given a Firebase account with a verified phone > then both count', () => {
      expect(
        listUsableSignInMethods({
          id_firebase: 'real-uid',
          provider: 'google.com',
          verified_phone_e164: '+66812345678',
        }),
      ).toEqual(['firebase', 'phone']);
    });

    it('given linked google + facebook on a telegram account > then all three count', () => {
      expect(
        listUsableSignInMethods({
          id_firebase: 'telegram_9',
          provider: 'telegram',
          id_telegram: '9',
          id_google: 'g-uid',
          id_facebook: 'f-uid',
        }),
      ).toEqual(['google', 'facebook', 'telegram']);
    });

    it('given empty-string identity fields > then they do not count', () => {
      expect(
        listUsableSignInMethods({
          id_firebase: '',
          id_line: '',
          id_telegram: '',
          verified_phone_e164: '',
        }),
      ).toEqual([]);
    });
  });

  describe('isPrimarySignInProvider', () => {
    it('given a Google-registered account > then google is primary', () => {
      expect(
        isPrimarySignInProvider(
          { id_firebase: 'real-uid', provider: 'google.com' },
          'google',
        ),
      ).toBe(true);
    });

    it('given a LINE-registered account with google linked > then google is not primary', () => {
      expect(
        isPrimarySignInProvider(
          { id_firebase: 'line_U1', provider: 'line', id_google: 'g' },
          'google',
        ),
      ).toBe(false);
    });

    // LINE/Telegram never occupy id_firebase with a real credential, so they are
    // never "primary" in the Firebase sense — the last-method rule covers them.
    it('given a LINE account > then line is not treated as primary', () => {
      expect(
        isPrimarySignInProvider(
          { id_firebase: 'line_U1', provider: 'line', id_line: 'U1' },
          'line',
        ),
      ).toBe(false);
    });
  });

  describe('evaluateSocialUnlink', () => {
    it('given the provider is not linked > then it reports not-linked', () => {
      expect(
        evaluateSocialUnlink({ id_firebase: 'real-uid' }, 'google'),
      ).toEqual({ allowed: false, reason: 'not-linked' });
    });

    it('given Google is primary without a mirror field > then it reports primary-method, not not-linked', () => {
      expect(
        evaluateSocialUnlink(
          { id_firebase: 'real-uid', provider: 'google.com' },
          'google',
        ),
      ).toEqual({ allowed: false, reason: 'primary-method' });
    });

    // The lockout case this rule exists for: LINE is the ONLY way in, and
    // `id_firebase` is the synthetic `line_*` filler, not a credential.
    it('given LINE is the only sign-in method > then unlink is refused', () => {
      expect(
        evaluateSocialUnlink(
          { id_firebase: 'line_U123', provider: 'line', id_line: 'U123' },
          'line',
        ),
      ).toEqual({ allowed: false, reason: 'last-method' });
    });

    it('given a Google-registered account > then unlinking google is refused as primary', () => {
      expect(
        evaluateSocialUnlink(
          {
            id_firebase: 'real-uid',
            provider: 'google.com',
            id_google: 'real-uid',
            id_line: 'U1',
          },
          'google',
        ),
      ).toEqual({ allowed: false, reason: 'primary-method' });
    });

    it('given another method remains > then unlink is allowed', () => {
      expect(
        evaluateSocialUnlink(
          {
            id_firebase: 'line_U123',
            provider: 'line',
            id_line: 'U123',
            id_telegram: '77',
          },
          'telegram',
        ),
      ).toEqual({ allowed: true, reason: null });
    });

    it('given a verified phone remains > then unlinking the last social is allowed', () => {
      expect(
        evaluateSocialUnlink(
          {
            id_firebase: 'line_U123',
            provider: 'line',
            id_line: 'U123',
            verified_phone_e164: '+66812345678',
          },
          'line',
        ),
      ).toEqual({ allowed: true, reason: null });
    });
  });

  // The partner-program identity (`minipay`) has its own SIWE-verified
  // link/unlink route; adding it to the generic social list would bypass
  // those checks. Guarding this constant with a red test means adding a
  // provider here without also thinking about the SIWE path fails loud.
  describe('LINKABLE_SOCIAL_PROVIDERS partner-provider exclusion', () => {
    it('does not include minipay', () => {
      expect(LINKABLE_SOCIAL_PROVIDERS).not.toContain('minipay');
    });

    it('only lists the four social sign-in methods', () => {
      expect([...LINKABLE_SOCIAL_PROVIDERS]).toEqual([
        'google',
        'facebook',
        'line',
        'telegram',
      ]);
    });
  });

  describe('isMiniPayPrimaryAccount', () => {
    it('given a minipay-synthetic id_firebase > then true', () => {
      expect(isMiniPayPrimaryAccount({ id_firebase: 'minipay:0xabc123' })).toBe(
        true,
      );
    });

    it('given a real firebase uid > then false', () => {
      expect(
        isMiniPayPrimaryAccount({ id_firebase: '7Xk2mQpLrS3tUv9wYz' }),
      ).toBe(false);
    });

    it.each([undefined, '', '   ', 'line_U9', 'telegram_9'])(
      'given %j > then false',
      (value) => {
        expect(
          isMiniPayPrimaryAccount({
            id_firebase: value as string | undefined,
          }),
        ).toBe(false);
      },
    );
  });

  describe('evaluateMiniPayUnlink', () => {
    it('given no wallet on either the column or the registry > then not-linked', () => {
      expect(
        evaluateMiniPayUnlink(
          { id_firebase: 'real-uid', provider: 'google.com' },
          false,
        ),
      ).toEqual({ allowed: false, reason: 'not-linked' });
    });

    // Lockout rule: minipay-registered user with no other sign-in method
    // MUST NOT be able to unlink their wallet. #4617: refused as the main
    // login, like every MiniPay-primary account.
    it('given minipay is the only sign-in method > then primary-method', () => {
      expect(
        evaluateMiniPayUnlink(
          {
            id_firebase: 'minipay:0xabc',
            provider: 'minipay',
            address: '0xabc',
          },
          true,
        ),
      ).toEqual({ allowed: false, reason: 'primary-method' });
    });

    // #4617: MiniPay sign-in finds the account by id_firebase, which unlink
    // never changes, so another sign-in method does not make it unlinkable.
    it('given minipay primary with a linked google > then primary-method', () => {
      expect(
        evaluateMiniPayUnlink(
          {
            id_firebase: 'minipay:0xabc',
            provider: 'minipay',
            address: '0xabc',
            id_google: 'g-uid',
          },
          true,
        ),
      ).toEqual({ allowed: false, reason: 'primary-method' });
    });

    // #4617: a blank address column (a phone sign-in blanks it, and so did an
    // older unlink) does not decide how the account signs in.
    it('given minipay primary with no wallet on the column or the registry > then primary-method, not not-linked', () => {
      expect(
        evaluateMiniPayUnlink(
          {
            id_firebase: 'minipay:0xabc',
            provider: 'minipay',
            verified_phone_e164: '+66811111111',
          },
          false,
        ),
      ).toEqual({ allowed: false, reason: 'primary-method' });
    });

    it('given a firebase-primary account with a linked wallet > then allowed', () => {
      expect(
        evaluateMiniPayUnlink(
          {
            id_firebase: 'real-uid',
            provider: 'google.com',
            address: '0xabc',
          },
          true,
        ),
      ).toEqual({ allowed: true, reason: null });
    });

    // The registry row alone is enough to say "there is something to unlink"
    // even if User.address has not been backfilled yet (dual-write can lag
    // during the read-canary window).
    it('given only the identity registry row present > then wallet counts as linked', () => {
      expect(
        evaluateMiniPayUnlink(
          {
            id_firebase: 'real-uid',
            provider: 'google.com',
          },
          true,
        ),
      ).toEqual({ allowed: true, reason: null });
    });

    // Symmetric to the case above: a legacy address column with no registry
    // row still means "there is something to unlink" — do not force the
    // caller through a backfill first.
    it('given only the User.address column present > then wallet counts as linked', () => {
      expect(
        evaluateMiniPayUnlink(
          {
            id_firebase: 'real-uid',
            provider: 'google.com',
            address: '0xabc',
          },
          false,
        ),
      ).toEqual({ allowed: true, reason: null });
    });

    // #4617 follow-up: the rule reads id_firebase, never provider. A MiniPay
    // sign-up whose provider says something else is still refused.
    it('given minipay primary whose provider says phone > then primary-method', () => {
      expect(
        evaluateMiniPayUnlink(
          {
            id_firebase: 'minipay:0xabc',
            provider: 'phone',
            verified_phone_e164: '+66811111111',
            address: '0xabc',
          },
          true,
        ),
      ).toEqual({ allowed: false, reason: 'primary-method' });
    });

    // A canary-on MiniPay sign-in through a Profile wallet sets provider to
    // minipay on a password sign-up. Its id_firebase is unchanged, so its
    // Profile wallet still unlinks.
    it('given a password sign-up whose provider says minipay > then allowed', () => {
      expect(
        evaluateMiniPayUnlink(
          {
            id_firebase: 'pw-uid',
            provider: 'minipay',
            address: '0xabc',
          },
          true,
        ),
      ).toEqual({ allowed: true, reason: null });
    });

    // A LINE or Telegram id_firebase is a stand-in too, but MiniPay sign-in
    // never finds an account by it, so a wallet linked from Profile unlinks.
    it.each([
      ['LINE', { id_firebase: 'line_U1', id_line: 'U1', provider: 'line' }],
      [
        'Telegram',
        { id_firebase: 'telegram_42', id_telegram: '42', provider: 'telegram' },
      ],
    ] as const)(
      'given a %s sign-up with a wallet linked from Profile > then allowed',
      (_name, account) => {
        expect(
          evaluateMiniPayUnlink({ ...account, address: '0xabc' }, true),
        ).toEqual({ allowed: true, reason: null });
      },
    );
  });
});
