import { ExecutionContext, UnauthorizedException } from '@nestjs/common';
import { Types } from 'mongoose';

import {
  FirebaseAuthGuard,
  resetSessionVersionCacheForTests,
} from './firebase-auth.guard';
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
      makeUserModel(rows) as never,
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
        makeUserModel(rows) as never,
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
