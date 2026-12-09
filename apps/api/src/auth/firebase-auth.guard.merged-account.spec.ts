import { ExecutionContext, UnauthorizedException } from '@nestjs/common';
import { Types } from 'mongoose';

import {
  FirebaseAuthGuard,
  resetSessionVersionCacheForTests,
} from './firebase-auth.guard';
import { MongoMemberGuardAccountsAdapter } from './member-guard-accounts.mongo.adapter';
import { verifyFirebaseIdTokenWithProject } from './firebase-admin.provider';

jest.mock('./firebase-admin.provider', () => ({
  getAdminAuth: jest.fn(),
  verifyFirebaseIdToken: jest.fn(),
  verifyFirebaseIdTokenWithProject: jest.fn(),
}));

/**
 * #4336 slice C: the guard and a closed (merged) account.
 * - A Firebase ID token of a closed account's login acts as the KEPT account
 *   (AC 12), follows chains (AC 16) and fails closed (#5165 L4).
 * - A backend session naming a closed account is refused, whatever its
 *   version: the merge ends those sessions, and no path may revive one.
 */
type Row = Record<string, unknown> & { _id: Types.ObjectId };

function sameValue(field: unknown, wanted: unknown): boolean {
  if (wanted instanceof Types.ObjectId) {
    return field != null && String(field) === wanted.toHexString();
  }
  if (typeof wanted === 'string' && field instanceof Types.ObjectId) {
    return field.toHexString() === wanted;
  }
  return field === wanted;
}

/** `users`, answering the guard's lookups the way Mongo would. */
function makeUserModel(rows: Row[]) {
  const matches = (row: Row, filter: Record<string, unknown>): boolean =>
    Object.entries(filter).every(([key, wanted]) =>
      key === '$or'
        ? (wanted as Record<string, unknown>[]).some((clause) =>
            matches(row, clause),
          )
        : sameValue(row[key], wanted),
    );
  const findOne = jest.fn(
    (filter: Record<string, unknown>, projection?: Record<string, 1>) => {
      const row = rows.find((candidate) => matches(candidate, filter)) ?? null;
      // A projection returns only the fields it names (plus _id), so a field
      // the guard forgets to project reads as absent.
      const projected =
        row && projection
          ? Object.fromEntries(
              Object.entries(row).filter(
                ([field]) => field === '_id' || projection[field] === 1,
              ),
            )
          : row;
      const result = Promise.resolve(projected);
      return {
        lean: () => Object.assign(result, { exec: () => result }),
      };
    },
  );
  return { findOne };
}

function contextFor(token: string) {
  const request: Record<string, unknown> = {
    headers: { authorization: `Bearer ${token}` },
  };
  const context = {
    switchToHttp: () => ({ getRequest: () => request }),
  } as ExecutionContext;
  return { context, request };
}

const member = (fields: Record<string, unknown> = {}): Row => ({
  _id: new Types.ObjectId(),
  disabled: false,
  session_version: 0,
  ...fields,
});

let tokenSeq = 0;
const NOW_S = () => Math.floor(Date.now() / 1000);

describe('FirebaseAuthGuard and a merged account (#4336 slice C)', () => {
  const verifyWithProject = verifyFirebaseIdTokenWithProject as jest.Mock;

  beforeEach(() => {
    resetSessionVersionCacheForTests();
    verifyWithProject.mockReset();
  });

  /** The guard over `rows`; a Firebase token verifies to `decoded`. */
  function firebaseGuard(rows: Row[], decoded: Record<string, unknown>) {
    verifyWithProject.mockResolvedValue({
      decoded: {
        auth_time: NOW_S(),
        firebase: { sign_in_provider: 'google.com' },
        ...decoded,
      },
      project: 'primary',
    });
    const jwtService = {
      verify: jest.fn(() => {
        throw new Error('not a backend JWT');
      }),
    };
    return new FirebaseAuthGuard(
      new MongoMemberGuardAccountsAdapter(makeUserModel(rows) as never),
      jwtService as never,
    );
  }

  async function subjectOf(guard: FirebaseAuthGuard): Promise<string> {
    tokenSeq += 1;
    const { context, request } = contextFor(`firebase-token-${tokenSeq}`);
    await guard.canActivate(context);
    return String((request.user as { sub: string }).sub);
  }

  async function refused(guard: FirebaseAuthGuard): Promise<void> {
    tokenSeq += 1;
    const { context } = contextFor(`firebase-token-${tokenSeq}`);
    await expect(guard.canActivate(context)).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
  }

  describe('a Firebase ID token', () => {
    it('given the closed account login > then the request acts as the kept account', async () => {
      const kept = member({ id_firebase: 'uid-kept' });
      const closed = member({
        id_firebase: 'uid-closed',
        merged_into_user_id: kept._id,
      });
      const guard = firebaseGuard([closed, kept], { uid: 'uid-closed' });

      await expect(subjectOf(guard)).resolves.toBe(kept._id.toHexString());
    });

    it('given a Google login linked on the closed account > then the kept account', async () => {
      const kept = member({ id_firebase: 'uid-kept' });
      const closed = member({
        id_firebase: 'uid-closed',
        id_google: 'uid-closed-google',
        merged_into_user_id: kept._id,
      });
      const guard = firebaseGuard([closed, kept], {
        uid: 'uid-closed-google',
      });

      await expect(subjectOf(guard)).resolves.toBe(kept._id.toHexString());
    });

    it('given A into B, then B into C > then C', async () => {
      const c = member({ id_firebase: 'uid-c' });
      const b = member({
        id_firebase: 'uid-b',
        merged_into_user_id: c._id.toHexString(),
      });
      const a = member({ id_firebase: 'uid-a', merged_into_user_id: b._id });
      const guard = firebaseGuard([a, b, c], { uid: 'uid-a' });

      await expect(subjectOf(guard)).resolves.toBe(c._id.toHexString());
    });

    it.each([
      ['a malformed pointer', () => 'not-an-id'],
      ['a pointer to no account', () => new Types.ObjectId()],
    ])('given %s > then refused', async (_label, pointer) => {
      const closed = member({
        id_firebase: 'uid-closed',
        merged_into_user_id: pointer(),
      });
      await refused(firebaseGuard([closed], { uid: 'uid-closed' }));
    });

    it('given a merge loop > then refused', async () => {
      const aId = new Types.ObjectId();
      const bId = new Types.ObjectId();
      const rows = [
        member({ _id: aId, id_firebase: 'uid-a', merged_into_user_id: bId }),
        member({ _id: bId, id_firebase: 'uid-b', merged_into_user_id: aId }),
      ];
      await refused(firebaseGuard(rows, { uid: 'uid-a' }));
    });

    it.each([
      ['disabled', { disabled: true }],
      ['erased', { anonymized_at: new Date('2026-10-01T00:00:00Z') }],
    ])('given the kept account is %s > then refused', async (_label, state) => {
      const kept = member({ id_firebase: 'uid-kept', ...state });
      const closed = member({
        id_firebase: 'uid-closed',
        merged_into_user_id: kept._id,
      });
      await refused(firebaseGuard([closed, kept], { uid: 'uid-closed' }));
    });

    it('given the kept account signed out everywhere after this login > then refused (SEC-7)', async () => {
      const authTime = NOW_S() - 600;
      const kept = member({
        id_firebase: 'uid-kept',
        sessions_revoked_at: new Date((authTime + 60) * 1000),
      });
      const closed = member({
        id_firebase: 'uid-closed',
        merged_into_user_id: kept._id,
      });
      await refused(
        firebaseGuard([closed, kept], {
          uid: 'uid-closed',
          auth_time: authTime,
        }),
      );
    });

    it('given an account that was never merged > then its own id', async () => {
      const live = member({ id_firebase: 'uid-live' });
      const guard = firebaseGuard([live], { uid: 'uid-live' });

      await expect(subjectOf(guard)).resolves.toBe(live._id.toHexString());
    });

    // Review round 1 F7: the second request with the same token is answered
    // from the 60 s cache, with no read at all, so the cache must hold the
    // kept account too.
    it('given the same token twice (the cached path) > then both requests act as the kept account', async () => {
      const kept = member({ id_firebase: 'uid-kept' });
      const closed = member({
        id_firebase: 'uid-closed',
        merged_into_user_id: kept._id,
      });
      const guard = firebaseGuard([closed, kept], { uid: 'uid-closed' });
      tokenSeq += 1;
      const token = `firebase-token-${tokenSeq}`;

      const first = contextFor(token);
      await guard.canActivate(first.context);
      const second = contextFor(token);
      await guard.canActivate(second.context);

      expect(verifyWithProject).toHaveBeenCalledTimes(1);
      expect((first.request.user as { sub: string }).sub).toBe(
        kept._id.toHexString(),
      );
      expect((second.request.user as { sub: string }).sub).toBe(
        kept._id.toHexString(),
      );
      expect((second.request.user as { userId: string }).userId).toBe(
        kept._id.toHexString(),
      );
    });

    // Review round 1 F7: the closed account's own refusals still run before
    // forwarding. The kept account here passes every check of its own.
    it('given a password login the closed account retired (#3664) > then refused', async () => {
      const kept = member({ id_firebase: 'uid-kept' });
      const closed = member({
        id_firebase: 'uid-closed',
        provider: 'google.com',
        retired_password_uids: ['uid-closed'],
        merged_into_user_id: kept._id,
      });
      await refused(
        firebaseGuard([closed, kept], {
          uid: 'uid-closed',
          firebase: { sign_in_provider: 'password' },
        }),
      );
    });

    it('given a phone login whose number the closed account moved off (#2816) > then refused', async () => {
      const kept = member({ id_firebase: 'uid-kept' });
      const closed = member({
        id_firebase: 'uid-closed-phone',
        provider: 'phone',
        verified_phone_e164: '+66844444444',
        merged_into_user_id: kept._id,
      });
      await refused(
        firebaseGuard([closed, kept], {
          uid: 'uid-closed-phone',
          phone_number: '+66855555555',
          firebase: { sign_in_provider: 'phone' },
        }),
      );
    });

    // Review round 1 F1 (founder answer 1 A): the kept account's own #2816
    // and #3664 checks run on a forwarded login too.
    describe('the kept account own checks (review round 1 F1)', () => {
      const OLD = '+66811111111';
      const NEW = '+66822222222';

      it('given the closed account old number, and the kept account holds another verified phone > then refused', async () => {
        const kept = member({
          id_firebase: 'uid-new-phone',
          provider: 'phone',
          verified_phone_e164: NEW,
        });
        const closed = member({
          id_firebase: 'uid-old-phone',
          provider: 'phone',
          verified_phone_e164: OLD,
          merged_into_user_id: kept._id,
        });
        await refused(
          firebaseGuard([closed, kept], {
            uid: 'uid-old-phone',
            phone_number: OLD,
            firebase: { sign_in_provider: 'phone' },
          }),
        );
      });

      it('given the closed account old number, and the kept account has no verified phone > then the kept account', async () => {
        const kept = member({ id_firebase: 'uid-kept' });
        const closed = member({
          id_firebase: 'uid-old-phone',
          provider: 'phone',
          verified_phone_e164: OLD,
          merged_into_user_id: kept._id,
        });
        const guard = firebaseGuard([closed, kept], {
          uid: 'uid-old-phone',
          phone_number: OLD,
          firebase: { sign_in_provider: 'phone' },
        });

        await expect(subjectOf(guard)).resolves.toBe(kept._id.toHexString());
      });

      it('given the closed account password login, and the kept account has its own > then refused', async () => {
        const kept = member({
          id_firebase: 'uid-kept',
          id_password: 'uid-kept-password',
        });
        const closed = member({
          id_firebase: 'uid-closed-password',
          provider: 'password',
          merged_into_user_id: kept._id,
        });
        await refused(
          firebaseGuard([closed, kept], {
            uid: 'uid-closed-password',
            firebase: { sign_in_provider: 'password' },
          }),
        );
      });

      it('control, never merged: a phone login whose number is the account verified phone > then its own id', async () => {
        const live = member({
          id_firebase: 'uid-phone',
          provider: 'phone',
          verified_phone_e164: NEW,
        });
        const guard = firebaseGuard([live], {
          uid: 'uid-phone',
          phone_number: NEW,
          firebase: { sign_in_provider: 'phone' },
        });

        await expect(subjectOf(guard)).resolves.toBe(live._id.toHexString());
      });
    });
  });

  /**
   * #4336 review round 3 (R3-1): the guard resolves a token by its own uid
   * first. A closed (merged) account found ONLY by its verified email is
   * refused, never forwarded: a new login that proves the closed account's
   * inbox is no way into the kept account (founder answer 1 A).
   */
  describe('the verified-email fallback and a merged account (review round 3 R3-1)', () => {
    const kept = () =>
      member({
        id_firebase: 'uid-kept',
        verified_phone_e164: '+66822222222',
      });
    const closedOf = (keptRow: Row) =>
      member({
        id_firebase: 'uid-closed',
        email: 'closed@example.com',
        email_verified: true,
        merged_into_user_id: keptRow._id,
      });
    const emailToken = (provider: string) => ({
      uid: 'uid-brand-new',
      email: 'closed@example.com',
      email_verified: true,
      firebase: { sign_in_provider: provider },
    });

    it.each([
      ['E1: a Google login', 'google.com'],
      ['E4: an Apple login', 'apple.com'],
    ])(
      'given %s from a new uid carrying the closed account verified email > then refused',
      async (_label, provider) => {
        const k = kept();
        const c = closedOf(k);
        await refused(firebaseGuard([c, k], emailToken(provider)));
      },
    );

    it('E2: given a password login from a new uid carrying the closed account email, and the kept account is a LINE account > then refused', async () => {
      const k = member({ id_firebase: 'line_U-kept', id_line: 'U-kept' });
      const c = closedOf(k);
      await refused(firebaseGuard([c, k], emailToken('password')));
    });

    it('E5: given the same refused token twice (the cached path) > then refused both times, never cached as the kept account', async () => {
      const k = kept();
      const c = closedOf(k);
      const guard = firebaseGuard([c, k], emailToken('google.com'));
      tokenSeq += 1;
      const token = `firebase-token-${tokenSeq}`;

      await expect(
        guard.canActivate(contextFor(token).context),
      ).rejects.toBeInstanceOf(UnauthorizedException);
      await expect(
        guard.canActivate(contextFor(token).context),
      ).rejects.toBeInstanceOf(UnauthorizedException);
    });

    it('C1 control: a new uid carrying a never-merged account verified email > then that account, as before', async () => {
      const live = member({
        id_firebase: 'uid-live',
        email: 'live@example.com',
        email_verified: true,
      });
      const guard = firebaseGuard([live], {
        uid: 'uid-brand-new',
        email: 'live@example.com',
        email_verified: true,
      });

      await expect(subjectOf(guard)).resolves.toBe(live._id.toHexString());
    });

    it('control: the closed account own uid, with its email > then still the kept account', async () => {
      const k = kept();
      const c = closedOf(k);
      const guard = firebaseGuard([c, k], {
        uid: 'uid-closed',
        email: 'closed@example.com',
        email_verified: true,
      });

      await expect(subjectOf(guard)).resolves.toBe(k._id.toHexString());
    });

    it('control: a row holding the token uid wins over another row holding its email (uid first)', async () => {
      const own = member({ id_firebase: 'uid-own' });
      const other = member({
        id_firebase: 'uid-other',
        email: 'shared@example.com',
        email_verified: true,
      });
      const guard = firebaseGuard([other, own], {
        uid: 'uid-own',
        email: 'shared@example.com',
        email_verified: true,
      });

      await expect(subjectOf(guard)).resolves.toBe(own._id.toHexString());
    });
  });

  // Review round 3 R3-2: the guard reads the kept account's linked logins.
  describe('the kept account own logins (review round 3 R3-2)', () => {
    it.each([
      ['a linked password login', { id_password: 'uid-kept-password' }],
      ['a linked Google login', { id_google: 'uid-kept-google' }],
    ])(
      'given a LINE kept account with %s > then the closed account password is refused',
      async (_label, linked) => {
        const k = member({
          id_firebase: 'line_U-kept',
          id_line: 'U-kept',
          ...linked,
        });
        const c = member({
          id_firebase: 'uid-closed-password',
          provider: 'password',
          merged_into_user_id: k._id,
        });
        await refused(
          firebaseGuard([c, k], {
            uid: 'uid-closed-password',
            firebase: { sign_in_provider: 'password' },
          }),
        );
      },
    );
  });

  describe('a backend session', () => {
    function jwtGuard(rows: Row[], subject: Types.ObjectId) {
      const jwtService = {
        verify: jest.fn(() => ({
          userId: subject.toHexString(),
          session_version: 0,
        })),
      };
      return new FirebaseAuthGuard(
        new MongoMemberGuardAccountsAdapter(makeUserModel(rows) as never),
        jwtService as never,
      );
    }

    it.each([
      ['merged into a live account', (kept: Types.ObjectId) => kept],
      ['holding a malformed pointer', () => 'garbage'],
    ])(
      'given its account is %s > then refused even though its version matches',
      async (_label, pointer) => {
        const kept = member();
        const closed = member({ merged_into_user_id: pointer(kept._id) });
        const guard = jwtGuard([closed, kept], closed._id);

        const { context } = contextFor('backend-jwt');
        await expect(guard.canActivate(context)).rejects.toBeInstanceOf(
          UnauthorizedException,
        );
      },
    );

    it('given a live account > then accepted', async () => {
      const live = member();
      const guard = jwtGuard([live], live._id);

      const { context, request } = contextFor('backend-jwt');
      await expect(guard.canActivate(context)).resolves.toBe(true);
      expect((request.user as { sub: string }).sub).toBe(
        live._id.toHexString(),
      );
    });
  });
});
