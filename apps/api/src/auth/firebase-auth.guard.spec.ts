import { ExecutionContext, UnauthorizedException } from '@nestjs/common';
import { FirebaseAuthGuard } from './firebase-auth.guard';
import { MongoMemberGuardAccountsAdapter } from './member-guard-accounts.mongo.adapter';
import {
  verifyFirebaseIdToken,
  verifyFirebaseIdTokenWithProject,
} from './firebase-admin.provider';

jest.mock('./firebase-admin.provider', () => ({
  getAdminAuth: jest.fn(),
  verifyFirebaseIdToken: jest.fn(),
  verifyFirebaseIdTokenWithProject: jest.fn(),
}));

type DecodedToken = {
  uid: string;
  email?: string;
  email_verified?: boolean;
  auth_time?: number;
};

describe('FirebaseAuthGuard (Firebase ID token path)', () => {
  const VICTIM_ID = '68bf99fed9667685c1637607';
  const VICTIM_EMAIL = 'victim@example.com';
  const VICTIM_UID = 'victim-firebase-uid';

  let verifyIdToken: jest.Mock;
  let findOne: jest.Mock;
  let guard: FirebaseAuthGuard;
  // Account-state fields layered onto the stored victim row. Tests set this to
  // model a disabled or anonymised account; null models a deleted one.
  let storedState: Record<string, unknown> | null;

  // The mock database holds ONE user: the victim, registered under
  // VICTIM_UID / VICTIM_EMAIL with a verified email. It answers queries the way
  // Mongo would: a lookup matches only if the query's $or contains a clause
  // whose every field equals the stored row's value.
  const buildFindOne = () =>
    jest
      .fn()
      .mockImplementation(
        (
          query: Record<string, unknown>,
          projection?: Record<string, unknown>,
        ) => {
          const row = storedState
            ? {
                _id: VICTIM_ID,
                id_firebase: VICTIM_UID,
                email: VICTIM_EMAIL,
                email_verified: true,
                ...storedState,
              }
            : null;
          // #4336 review round 3 (R3-1): the guard asks by uid (an `$or` of
          // its logins) first, and only then by verified email (a plain
          // filter), so both shapes are answered.
          const clauses = (query?.$or ?? (query ? [query] : [])) as Record<
            string,
            unknown
          >[];
          const matches =
            row !== null &&
            clauses.some((clause) =>
              Object.entries(clause).every(
                ([field, value]) =>
                  (row as Record<string, unknown>)[field] === value,
              ),
            );
          // Like Mongo, a projection returns only the fields it names (plus
          // _id), so a field the guard forgets to project reads as absent.
          const projected =
            matches && row && projection
              ? Object.fromEntries(
                  Object.entries(row).filter(
                    ([field]) => field === '_id' || projection[field] === 1,
                  ),
                )
              : row;
          return {
            lean: jest.fn().mockResolvedValue(matches ? projected : null),
          };
        },
      );

  const contextFor = (token: string) => {
    const request: Record<string, unknown> = {
      headers: { authorization: `Bearer ${token}` },
    };
    const context = {
      switchToHttp: () => ({ getRequest: () => request }),
    } as ExecutionContext;
    return { context, request };
  };

  beforeEach(() => {
    verifyIdToken = verifyFirebaseIdToken as jest.Mock;
    verifyIdToken.mockReset();
    const verifyWithProject = verifyFirebaseIdTokenWithProject as jest.Mock;
    verifyWithProject.mockReset();
    verifyWithProject.mockImplementation(async (token: string) => ({
      decoded: await verifyIdToken(token),
      project: 'primary',
    }));
    storedState = {};
    findOne = buildFindOne();
    const userModel = { findOne } as never;
    // JWT path always falls through so every test exercises the Firebase path.
    const jwtService = {
      verify: jest.fn(() => {
        throw new Error('not a backend JWT');
      }),
    } as never;
    guard = new FirebaseAuthGuard(
      new MongoMemberGuardAccountsAdapter(userModel),
      jwtService,
    );
  });

  it('given an UNVERIFIED-email token carrying the victim email > then rejects instead of resolving the victim account', async () => {
    const decoded: DecodedToken = {
      uid: 'attacker-uid',
      email: VICTIM_EMAIL,
      email_verified: false,
    };
    verifyIdToken.mockResolvedValue(decoded);
    const { context } = contextFor(`unverified-email-attack-${Date.now()}`);

    await expect(guard.canActivate(context)).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
  });

  it('given a token with no email_verified claim at all > then the email fallback is not used', async () => {
    verifyIdToken.mockResolvedValue({
      uid: 'attacker-uid-2',
      email: VICTIM_EMAIL,
    } satisfies DecodedToken);
    const { context } = contextFor(`missing-claim-attack-${Date.now()}`);

    await expect(guard.canActivate(context)).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
  });

  it('given a VERIFIED-email token > then resolves the user via the email fallback', async () => {
    verifyIdToken.mockResolvedValue({
      uid: 'new-project-uid',
      email: VICTIM_EMAIL,
      email_verified: true,
    } satisfies DecodedToken);
    const { context, request } = contextFor(`verified-email-${Date.now()}`);

    await expect(guard.canActivate(context)).resolves.toBe(true);
    expect((request.user as { sub: string }).sub).toBe(VICTIM_ID);
  });

  it('given a verified token whose email is held by an account that never proved it > then rejects instead of resolving that account (SEC-4)', async () => {
    // Email squatting: someone registered VICTIM_EMAIL through an unverified
    // Firebase password account. The real owner's verified Google token must
    // not land in the squatter's account through the email fallback.
    storedState = {
      id_firebase: 'squatter-password-uid',
      email_verified: false,
    };
    verifyIdToken.mockResolvedValue({
      uid: 'owner-google-uid',
      email: VICTIM_EMAIL,
      email_verified: true,
    } satisfies DecodedToken);
    const { context, request } = contextFor(`squatted-email-${Date.now()}`);

    await expect(guard.canActivate(context)).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
    expect(request.user).toBeUndefined();
  });

  it('given a verified token and a stored row with no email_verified field > then the email fallback is not used (SEC-4)', async () => {
    storedState = { id_firebase: 'legacy-uid', email_verified: undefined };
    verifyIdToken.mockResolvedValue({
      uid: 'owner-google-uid-2',
      email: VICTIM_EMAIL,
      email_verified: true,
    } satisfies DecodedToken);
    const { context } = contextFor(`unproven-email-${Date.now()}`);

    await expect(guard.canActivate(context)).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
  });

  it('given a uid match > then resolves regardless of email verification', async () => {
    verifyIdToken.mockResolvedValue({
      uid: VICTIM_UID,
      email: 'anything@else.com',
      email_verified: false,
    } satisfies DecodedToken);
    const { context, request } = contextFor(`uid-match-${Date.now()}`);

    await expect(guard.canActivate(context)).resolves.toBe(true);
    expect((request.user as { sub: string }).sub).toBe(VICTIM_ID);
  });

  it('given a verified-email fallback where the token uid differs from the stored id_firebase > then logs a uid-mismatch warning', async () => {
    verifyIdToken.mockResolvedValue({
      uid: 'new-project-uid',
      email: VICTIM_EMAIL,
      email_verified: true,
    } satisfies DecodedToken);
    const warn = jest
      .spyOn(
        (guard as unknown as { logger: { warn: (msg: string) => void } })
          .logger,
        'warn',
      )
      .mockImplementation(() => undefined);
    const { context } = contextFor(`uid-mismatch-${Date.now()}`);

    await expect(guard.canActivate(context)).resolves.toBe(true);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('uid mismatch'));
  });

  /*
   * Account state. The backend-JWT path refuses an account that is disabled or
   * no longer exists (see firebase-auth.guard.backend-token.spec.ts). This path
   * must refuse the same accounts with the same generic copy, so which
   * credential a caller presents cannot change whether a closed account works.
   */
  describe('account state', () => {
    const GENERIC_401 = 'Your session has expired. Please sign in again.';

    const uidMatchToken = () => {
      verifyIdToken.mockResolvedValue({
        uid: VICTIM_UID,
      } satisfies DecodedToken);
    };

    it('given a disabled account > then rejects with the generic session copy', async () => {
      storedState = { disabled: true };
      uidMatchToken();
      const { context, request } = contextFor(`disabled-${Date.now()}`);

      const error = await guard.canActivate(context).then(
        () => null,
        (rejection: unknown) => rejection,
      );

      expect(error).toBeInstanceOf(UnauthorizedException);
      expect((error as UnauthorizedException).message).toBe(GENERIC_401);
      expect(request.user).toBeUndefined();
    });

    it('given an anonymised account reached through the verified-email fallback > then rejects', async () => {
      // Erasure sets `disabled: true` in the same write as `anonymized_at`.
      storedState = { anonymized_at: new Date(), disabled: true };
      verifyIdToken.mockResolvedValue({
        uid: 'another-project-uid',
        email: VICTIM_EMAIL,
        email_verified: true,
      } satisfies DecodedToken);
      const { context, request } = contextFor(`anonymised-${Date.now()}`);

      await expect(guard.canActivate(context)).rejects.toBeInstanceOf(
        UnauthorizedException,
      );
      expect(request.user).toBeUndefined();
    });

    it('given a deleted account > then rejects with the generic session copy', async () => {
      storedState = null;
      uidMatchToken();
      const { context, request } = contextFor(`deleted-${Date.now()}`);

      await expect(guard.canActivate(context)).rejects.toThrow(GENERIC_401);
      expect(request.user).toBeUndefined();
    });

    it('given a disabled account > then a repeat of the same token is refused too, not served from the token cache', async () => {
      storedState = { disabled: true };
      uidMatchToken();
      const token = `disabled-repeat-${Date.now()}`;

      await expect(
        guard.canActivate(contextFor(token).context),
      ).rejects.toBeInstanceOf(UnauthorizedException);
      await expect(
        guard.canActivate(contextFor(token).context),
      ).rejects.toBeInstanceOf(UnauthorizedException);
    });

    it('given an active account > then still authenticates and reads the account state in the same query', async () => {
      storedState = { disabled: false };
      uidMatchToken();
      const { context, request } = contextFor(`active-${Date.now()}`);

      await expect(guard.canActivate(context)).resolves.toBe(true);
      expect(request.user).toEqual({
        sub: VICTIM_ID,
        userId: VICTIM_ID,
        firebaseId: VICTIM_UID,
      });
      // One read, not two: the state check rides on the identity lookup.
      expect(findOne).toHaveBeenCalledTimes(1);
      expect(findOne.mock.calls[0][1]).toEqual(
        expect.objectContaining({ disabled: 1 }),
      );
    });

    it('given a row predating the disabled field > then authenticates', async () => {
      storedState = {};
      uidMatchToken();
      const { context } = contextFor(`legacy-row-${Date.now()}`);

      await expect(guard.canActivate(context)).resolves.toBe(true);
    });
  });

  /*
   * SEC-7 — "sign out everywhere" bumps session_version, which only the
   * backend-JWT path can see. A Firebase ID token carries no version, so this
   * path used to keep accepting every Firebase login the account had, for as
   * long as the device kept refreshing it. The stored revocation time ends any
   * login whose `auth_time` is older.
   */
  describe('sign out everywhere (SEC-7)', () => {
    const REVOKED_AT = new Date('2026-10-17T03:00:00.500Z');
    const epochSeconds = (iso: string) =>
      Math.floor(new Date(iso).getTime() / 1000);

    it('given a Firebase login made before sign out everywhere > then rejects', async () => {
      storedState = { sessions_revoked_at: REVOKED_AT };
      verifyIdToken.mockResolvedValue({
        uid: VICTIM_UID,
        auth_time: epochSeconds('2026-10-17T02:00:00.000Z'),
      } satisfies DecodedToken);
      const { context, request } = contextFor(`pre-revoke-${Date.now()}`);

      await expect(guard.canActivate(context)).rejects.toThrow(
        'Your session has expired. Please sign in again.',
      );
      expect(request.user).toBeUndefined();
    });

    it('given a Firebase login made after sign out everywhere > then authenticates', async () => {
      storedState = { sessions_revoked_at: REVOKED_AT };
      verifyIdToken.mockResolvedValue({
        uid: VICTIM_UID,
        auth_time: epochSeconds('2026-10-17T03:00:01.000Z'),
      } satisfies DecodedToken);
      const { context } = contextFor(`post-revoke-${Date.now()}`);

      await expect(guard.canActivate(context)).resolves.toBe(true);
    });

    it('given an account that never signed out everywhere > then a token without auth_time still authenticates', async () => {
      storedState = {};
      verifyIdToken.mockResolvedValue({
        uid: VICTIM_UID,
      } satisfies DecodedToken);
      const { context } = contextFor(`never-revoked-${Date.now()}`);

      await expect(guard.canActivate(context)).resolves.toBe(true);
    });

    it('given a revoked login reached through the verified-email fallback > then rejects too', async () => {
      storedState = { sessions_revoked_at: REVOKED_AT };
      verifyIdToken.mockResolvedValue({
        uid: 'other-project-uid',
        email: VICTIM_EMAIL,
        email_verified: true,
        auth_time: epochSeconds('2026-10-17T01:00:00.000Z'),
      } satisfies DecodedToken);
      const { context } = contextFor(`pre-revoke-email-${Date.now()}`);

      await expect(guard.canActivate(context)).rejects.toBeInstanceOf(
        UnauthorizedException,
      );
    });

    it('given a phone sign-up stamped with its own sign-in time > then that sign-in authenticates and an older one is rejected (#2816)', async () => {
      const signUpSeconds = epochSeconds('2026-10-28T10:00:00.000Z');
      storedState = { sessions_revoked_at: new Date(signUpSeconds * 1000) };
      verifyIdToken.mockResolvedValue({
        uid: VICTIM_UID,
        auth_time: signUpSeconds,
      } satisfies DecodedToken);

      await expect(
        guard.canActivate(
          contextFor(`signup-same-second-${Date.now()}`).context,
        ),
      ).resolves.toBe(true);

      verifyIdToken.mockResolvedValue({
        uid: VICTIM_UID,
        auth_time: signUpSeconds - 1,
      } satisfies DecodedToken);

      await expect(
        guard.canActivate(
          contextFor(`signup-older-session-${Date.now()}`).context,
        ),
      ).rejects.toBeInstanceOf(UnauthorizedException);
    });
  });

  /*
   * Decision 15 (2026-10-25). The staging Firebase project is a secondary login
   * only. Its token resolves an account by uid alone, never by verified email,
   * and a uid that is not a real Firebase uid is refused before any lookup.
   */
  describe('secondary (staging) project token', () => {
    const STAGING_UID = 'stagingUid' + '0'.repeat(18);
    const OTHER_UID = 'a'.repeat(28);

    const secondaryToken = (decoded: Record<string, unknown>) => {
      // The primary verifier is primed too, so a guard that ignores the
      // project still reaches its lookups.
      verifyIdToken.mockResolvedValue(decoded);
      (verifyFirebaseIdTokenWithProject as jest.Mock).mockResolvedValueOnce({
        decoded,
        project: 'secondary',
      });
    };

    const spyOnWarn = () =>
      jest
        .spyOn(
          (guard as unknown as { logger: { warn: (msg: string) => void } })
            .logger,
          'warn',
        )
        .mockImplementation(() => undefined);

    it('given a staging token whose uid is the stored id_firebase > then resolves that user and logs the allowed line', async () => {
      storedState = { id_firebase: STAGING_UID };
      secondaryToken({
        uid: STAGING_UID,
        firebase: { sign_in_provider: 'phone' },
      });
      const warn = spyOnWarn();
      const { context, request } = contextFor(`secondary-uid-${Date.now()}`);

      await expect(guard.canActivate(context)).resolves.toBe(true);
      expect((request.user as { sub: string }).sub).toBe(VICTIM_ID);
      expect(warn).toHaveBeenCalledWith(
        `firebase_secondary_login path=guard outcome=allowed reason=- provider=phone user=${VICTIM_ID}`,
      );
    });

    it('given a staging token with another real uid and a verified email of a member > then rejects, and the email is never queried', async () => {
      secondaryToken({
        uid: OTHER_UID,
        email: VICTIM_EMAIL,
        email_verified: true,
        firebase: { sign_in_provider: 'google.com' },
      });
      const warn = spyOnWarn();
      const { context, request } = contextFor(`secondary-email-${Date.now()}`);

      await expect(guard.canActivate(context)).rejects.toBeInstanceOf(
        UnauthorizedException,
      );
      expect(request.user).toBeUndefined();
      expect(JSON.stringify(findOne.mock.calls)).not.toContain(VICTIM_EMAIL);
      expect(warn).toHaveBeenCalledWith(
        'firebase_secondary_login path=guard outcome=refused reason=unlinked provider=google.com user=-',
      );
    });

    it('given a staging token whose made-up uid equals a stored made-up id_firebase > then rejects before any lookup', async () => {
      const uid = 'email_victim@x.com';
      storedState = { id_firebase: uid };
      secondaryToken({ uid, firebase: { sign_in_provider: 'password' } });
      const { context, request } = contextFor(
        `secondary-made-up-${Date.now()}`,
      );

      await expect(guard.canActivate(context)).rejects.toBeInstanceOf(
        UnauthorizedException,
      );
      expect(findOne).not.toHaveBeenCalled();
      expect(request.user).toBeUndefined();
    });

    it('given a staging phone token whose number is not the verified phone of its account > then rejects it (#2816)', async () => {
      storedState = {
        id_firebase: STAGING_UID,
        verified_phone_e164: '+66899999999',
      };
      secondaryToken({
        uid: STAGING_UID,
        phone_number: '+66812345678',
        firebase: { sign_in_provider: 'phone' },
      });
      spyOnWarn();
      const { context, request } = contextFor(
        `secondary-replaced-phone-${Date.now()}`,
      );

      await expect(guard.canActivate(context)).rejects.toBeInstanceOf(
        UnauthorizedException,
      );
      expect(request.user).toBeUndefined();
    });
  });

  describe('a password login retired by an email change (#3664)', () => {
    it('given a password sign-in through the retired uid > then rejects it', async () => {
      storedState = {
        id_password: 'pw-new',
        retired_password_uids: [VICTIM_UID],
      };
      verifyIdToken.mockResolvedValue({
        uid: VICTIM_UID,
        email: 'old.address@example.com',
        email_verified: true,
        firebase: { sign_in_provider: 'password' },
      });
      const { context, request } = contextFor(`retired-password-${Date.now()}`);

      await expect(guard.canActivate(context)).rejects.toBeInstanceOf(
        UnauthorizedException,
      );
      expect(request.user).toBeUndefined();
    });

    it('given a Google sign-in on that same uid > then resolves the account', async () => {
      storedState = {
        id_password: 'pw-new',
        retired_password_uids: [VICTIM_UID],
      };
      verifyIdToken.mockResolvedValue({
        uid: VICTIM_UID,
        email: VICTIM_EMAIL,
        email_verified: true,
        firebase: { sign_in_provider: 'google.com' },
      });
      const { context, request } = contextFor(`retired-google-${Date.now()}`);

      await expect(guard.canActivate(context)).resolves.toBe(true);
      expect(request.user).toMatchObject({ sub: VICTIM_ID });
    });

    it('given the retired uid is the account password login again > then resolves the account', async () => {
      storedState = {
        id_password: VICTIM_UID,
        retired_password_uids: [VICTIM_UID],
      };
      verifyIdToken.mockResolvedValue({
        uid: VICTIM_UID,
        email: VICTIM_EMAIL,
        email_verified: true,
        firebase: { sign_in_provider: 'password' },
      });
      const { context } = contextFor(`reacquired-password-${Date.now()}`);

      await expect(guard.canActivate(context)).resolves.toBe(true);
    });
  });

  describe('a phone login the account moved off (#2816)', () => {
    it('given a phone sign-in whose number is not the verified phone > then rejects it', async () => {
      storedState = { verified_phone_e164: '+66899999999' };
      verifyIdToken.mockResolvedValue({
        uid: VICTIM_UID,
        phone_number: '+66812345678',
        firebase: { sign_in_provider: 'phone' },
      });
      const { context, request } = contextFor(`replaced-phone-${Date.now()}`);

      await expect(guard.canActivate(context)).rejects.toBeInstanceOf(
        UnauthorizedException,
      );
      expect(request.user).toBeUndefined();
    });

    it('given a phone sign-in with the verified phone > then resolves the account', async () => {
      storedState = { verified_phone_e164: '+66812345678' };
      verifyIdToken.mockResolvedValue({
        uid: VICTIM_UID,
        phone_number: '+66812345678',
        firebase: { sign_in_provider: 'phone' },
      });
      const { context, request } = contextFor(`current-phone-${Date.now()}`);

      await expect(guard.canActivate(context)).resolves.toBe(true);
      expect(request.user).toMatchObject({ sub: VICTIM_ID });
    });

    it('given an account with no verified phone > then a phone sign-in still resolves it', async () => {
      storedState = {};
      verifyIdToken.mockResolvedValue({
        uid: VICTIM_UID,
        phone_number: '+66812345678',
        firebase: { sign_in_provider: 'phone' },
      });
      const { context } = contextFor(`no-verified-phone-${Date.now()}`);

      await expect(guard.canActivate(context)).resolves.toBe(true);
    });

    it('given a Google sign-in on an account that moved its phone > then resolves the account', async () => {
      storedState = { verified_phone_e164: '+66899999999' };
      verifyIdToken.mockResolvedValue({
        uid: VICTIM_UID,
        email: VICTIM_EMAIL,
        email_verified: true,
        phone_number: '+66812345678',
        firebase: { sign_in_provider: 'google.com' },
      });
      const { context } = contextFor(`moved-phone-google-${Date.now()}`);

      await expect(guard.canActivate(context)).resolves.toBe(true);
    });

    it('given the same old-number phone token sent twice > then rejects both requests, so the refusal is never served from the token cache', async () => {
      // The #2816 check runs before the decoded token is cached. If it ran
      // after the cache write, the first request would cache the token and the
      // second would pass on the cache hit.
      storedState = { verified_phone_e164: '+66899999999' };
      verifyIdToken.mockResolvedValue({
        uid: VICTIM_UID,
        phone_number: '+66812345678',
        firebase: { sign_in_provider: 'phone' },
      });
      const token = `replaced-phone-twice-${Date.now()}`;

      for (let attempt = 0; attempt < 2; attempt += 1) {
        const { context, request } = contextFor(token);

        await expect(guard.canActivate(context)).rejects.toBeInstanceOf(
          UnauthorizedException,
        );
        expect(request.user).toBeUndefined();
      }
    });

    it('given a password sign-in on a phone sign-up own login > then rejects it', async () => {
      // Whoever still holds a session for a recycled number's old login can
      // add a password to it at Firebase, with no SMS. The app never does.
      storedState = { provider: 'phone', verified_phone_e164: '+66812345678' };
      verifyIdToken.mockResolvedValue({
        uid: VICTIM_UID,
        email: 'old.owner@example.com',
        email_verified: true,
        phone_number: '+66812345678',
        firebase: { sign_in_provider: 'password' },
      });
      const { context, request } = contextFor(
        `phone-signup-password-${Date.now()}`,
      );

      await expect(guard.canActivate(context)).rejects.toBeInstanceOf(
        UnauthorizedException,
      );
      expect(request.user).toBeUndefined();
    });

    it('given a phone sign-in on a phone sign-up own login > then resolves the account', async () => {
      storedState = { provider: 'phone', verified_phone_e164: '+66812345678' };
      verifyIdToken.mockResolvedValue({
        uid: VICTIM_UID,
        phone_number: '+66812345678',
        firebase: { sign_in_provider: 'phone' },
      });
      const { context } = contextFor(`phone-signup-phone-${Date.now()}`);

      await expect(guard.canActivate(context)).resolves.toBe(true);
    });

    it('given a Google login linked from Profile on a phone sign-up > then resolves the account', async () => {
      storedState = { provider: 'phone', id_google: 'linked-google-uid' };
      verifyIdToken.mockResolvedValue({
        uid: 'linked-google-uid',
        firebase: { sign_in_provider: 'google.com' },
      });
      const { context, request } = contextFor(
        `phone-signup-linked-google-${Date.now()}`,
      );

      await expect(guard.canActivate(context)).resolves.toBe(true);
      expect(request.user).toMatchObject({ sub: VICTIM_ID });
    });
  });
});
