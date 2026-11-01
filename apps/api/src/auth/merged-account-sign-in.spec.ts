import 'reflect-metadata';

import { HttpException } from '@nestjs/common';
import { Types } from 'mongoose';

/**
 * #4336 slice C, AC 12 and 16: every sign-in that finds a CLOSED account (one
 * merged into another) opens the KEPT account, follows chains, works with
 * MEMBER_MERGE_ENABLED off, and fails closed on a link it cannot follow.
 *
 * Firebase is faked at the token boundary only: each test says what the
 * verified token holds. The account table is in memory, and every lookup and
 * write the sign-in makes goes through it.
 */
const decodedByToken = new Map<string, Record<string, unknown>>();
jest.mock('./firebase-admin.provider', () => ({
  __esModule: true,
  getAdminAuth: jest.fn(() => ({})),
  getSecondaryAdminAuth: jest.fn(() => null),
  verifyFirebaseIdToken: jest.fn(async (token: string) =>
    decodedByToken.get(token),
  ),
  verifyFirebaseIdTokenWithProject: jest.fn(async (token: string) => {
    const decoded = decodedByToken.get(token);
    if (!decoded) throw new Error('bad token');
    return { decoded, project: 'primary' };
  }),
}));

import {
  AuthService,
  MERGED_ACCOUNT_SIGN_IN_REFUSED_MESSAGE,
} from './auth.service';

type Row = Record<string, unknown> & { _id: Types.ObjectId };

const NOW_S = () => Math.floor(Date.now() / 1000);

function sameValue(field: unknown, wanted: unknown): boolean {
  if (wanted instanceof Types.ObjectId) {
    return field != null && String(field) === wanted.toHexString();
  }
  return field === wanted;
}

function makeHarness(
  rows: Row[],
  options: {
    /** An account a registration raced and got back (`created: false`). */
    raced?: Row;
  } = {},
) {
  const findOne = jest.fn(async (filter: Record<string, unknown>) => {
    const entries = Object.entries(filter);
    return (
      rows.find((row) =>
        entries.every(([key, wanted]) => sameValue(row[key], wanted)),
      ) ?? null
    );
  });
  const update = jest.fn(
    async (id: unknown, patch: Record<string, unknown>) => {
      const row = rows.find(
        (candidate) => String(candidate._id) === String(id),
      );
      if (!row) return null;
      Object.assign(row, patch);
      return row;
    },
  );
  const countBy = jest.fn(async (filter: Record<string, unknown>) => {
    const entries = Object.entries(filter);
    return rows.filter((row) =>
      entries.every(([key, wanted]) => sameValue(row[key], wanted)),
    ).length;
  });
  const signed: Record<string, unknown>[] = [];
  const jwtService = {
    sign: jest.fn((payload: Record<string, unknown>) => {
      signed.push(payload);
      return `jwt.${String(payload.userId)}.${payload.typ ?? 'access'}`;
    }),
    verify: jest.fn(),
  };
  const replayModel = { findOneAndUpdate: jest.fn(async () => null) };
  const handoffModel = { findOneAndDelete: jest.fn() };
  const unused = {} as never;
  const service = new AuthService(
    { get: jest.fn(() => undefined) } as never,
    {
      findOne,
      update,
      countBy,
      firebaseLoginHeldByAnyAccount: jest.fn(async () => false),
    } as never,
    jwtService as never,
    unused,
    unused,
    replayModel as never,
    handoffModel as never,
    {
      registerVerified: jest.fn(async () => {
        if (options.raced) return { user: options.raced, created: false };
        throw new Error('This spec never creates an account.');
      }),
    } as never,
    { registrationTermsAcceptance: jest.fn(async () => ({})) } as never,
  );
  /** The user ids every minted token names. */
  const sessionsFor = () => [
    ...new Set(signed.map((claims) => String(claims.userId))),
  ];
  return { service, findOne, update, jwtService, handoffModel, sessionsFor };
}

/** A token Firebase verified, holding `claims`. */
function firebaseToken(claims: Record<string, unknown>): string {
  const token = `token-${decodedByToken.size + 1}`;
  decodedByToken.set(token, {
    auth_time: NOW_S(),
    firebase: { sign_in_provider: 'google.com' },
    ...claims,
  });
  return token;
}

async function refusal(promise: Promise<unknown>): Promise<HttpException> {
  const error = await promise.then(
    () => undefined,
    (caught: unknown) => caught,
  );
  expect(error).toBeInstanceOf(HttpException);
  return error as HttpException;
}

const member = (fields: Record<string, unknown> = {}): Row => ({
  _id: new Types.ObjectId(),
  disabled: false,
  session_version: 0,
  ...fields,
});

const originalEnv = process.env;
beforeEach(() => {
  process.env = { ...originalEnv };
  // AC 16: forwarding reads the data, never the switch.
  delete process.env.MEMBER_MERGE_ENABLED;
  decodedByToken.clear();
});
afterAll(() => {
  process.env = originalEnv;
});

describe('Firebase sign-in to a closed account (#4336 AC 12)', () => {
  it('given the closed account own login (id_firebase) > then a session for the kept account, and nothing is written', async () => {
    const kept = member({ id_firebase: 'uid-kept', username: 'Kept' });
    const closed = member({
      id_firebase: 'uid-closed',
      merged_into_user_id: kept._id,
    });
    const h = makeHarness([closed, kept]);

    const result = await h.service.signInFirebase(
      firebaseToken({ uid: 'uid-closed' }),
      {} as never,
    );

    expect(String(result.user._id)).toBe(kept._id.toHexString());
    expect(result.is_new_user).toBe(false);
    expect(result.auth_flow).toBe('login');
    expect(h.sessionsFor()).toEqual([kept._id.toHexString()]);
    expect(h.update).not.toHaveBeenCalled();
  });

  it('given a Google login linked on the closed account (id_google) > then the kept account', async () => {
    const kept = member({ id_firebase: 'uid-kept' });
    const closed = member({
      id_firebase: 'uid-closed-main',
      id_google: 'uid-closed-google',
      merged_into_user_id: kept._id,
    });
    const h = makeHarness([closed, kept]);

    const result = await h.service.signInFirebase(
      firebaseToken({ uid: 'uid-closed-google' }),
      {} as never,
    );

    expect(String(result.user._id)).toBe(kept._id.toHexString());
    expect(h.sessionsFor()).toEqual([kept._id.toHexString()]);
  });

  it('given the closed account password login (id_password) > then the kept account', async () => {
    const kept = member({ id_firebase: 'uid-kept' });
    const closed = member({
      id_firebase: 'uid-closed-main',
      id_password: 'uid-closed-password',
      merged_into_user_id: kept._id,
    });
    const h = makeHarness([closed, kept]);

    const result = await h.service.signInFirebase(
      firebaseToken({
        uid: 'uid-closed-password',
        firebase: { sign_in_provider: 'password' },
      }),
      {} as never,
    );

    expect(String(result.user._id)).toBe(kept._id.toHexString());
  });

  it('given a fresh phone sign-in that finds the closed account by its verified phone > then the kept account', async () => {
    const kept = member({ id_firebase: 'uid-kept' });
    const closed = member({
      id_firebase: 'uid-closed-main',
      verified_phone_e164: '+66811111111',
      merged_into_user_id: kept._id,
    });
    const h = makeHarness([closed, kept]);

    const result = await h.service.signInFirebase(
      firebaseToken({
        uid: 'uid-new-phone-login',
        phone_number: '+66811111111',
        firebase: { sign_in_provider: 'phone' },
      }),
      {} as never,
    );

    expect(String(result.user._id)).toBe(kept._id.toHexString());
    expect(h.update).not.toHaveBeenCalled();
  });

  it('given a fresh phone sign-in that finds the closed account by its legacy mobile > then the kept account', async () => {
    const kept = member({ id_firebase: 'uid-kept' });
    const closed = member({
      id_firebase: 'uid-closed-main',
      mobile: '0866666666',
      merged_into_user_id: kept._id,
    });
    const h = makeHarness([closed, kept]);

    const result = await h.service.signInFirebase(
      firebaseToken({
        uid: 'uid-new-phone-login',
        phone_number: '+66866666666',
        firebase: { sign_in_provider: 'phone' },
      }),
      {} as never,
    );

    expect(String(result.user._id)).toBe(kept._id.toHexString());
    expect(h.update).not.toHaveBeenCalled();
  });

  it('given a registration that raced an account which is merged (created: false) > then the kept account', async () => {
    const kept = member({ id_firebase: 'uid-kept' });
    const raced = member({
      id_firebase: 'uid-raced',
      merged_into_user_id: kept._id,
    });
    // The lookups miss (the race), and registration hands the merged one back.
    const h = makeHarness([kept], { raced });

    const result = await h.service.signInFirebase(
      firebaseToken({ uid: 'uid-raced' }),
      { age_attested: true } as never,
    );

    expect(String(result.user._id)).toBe(kept._id.toHexString());
    expect(result.is_new_user).toBe(false);
    expect(h.sessionsFor()).toEqual([kept._id.toHexString()]);
  });

  it('given the #2816 holder of the number is a closed account > then the kept account', async () => {
    const kept = member({ id_firebase: 'uid-kept' });
    const holder = member({
      id_firebase: 'uid-holder',
      verified_phone_e164: '+66822222222',
      merged_into_user_id: kept._id,
    });
    // The login P still holds the number the account moved off.
    const previous = member({
      id_firebase: 'uid-p',
      provider: 'phone',
      verified_phone_e164: '+66833333333',
    });
    const h = makeHarness([previous, holder, kept]);

    const result = await h.service.signInFirebase(
      firebaseToken({
        uid: 'uid-p',
        phone_number: '+66822222222',
        firebase: { sign_in_provider: 'phone' },
      }),
      {} as never,
    );

    expect(String(result.user._id)).toBe(kept._id.toHexString());
    expect(h.sessionsFor()).toEqual([kept._id.toHexString()]);
  });

  it('given A merged into B, then B into C > then a sign-in with A lands on C (AC 16)', async () => {
    const c = member({ id_firebase: 'uid-c' });
    const b = member({ id_firebase: 'uid-b', merged_into_user_id: c._id });
    const a = member({
      id_firebase: 'uid-a',
      // #2867: a pointer stored as the hex string is followed too.
      merged_into_user_id: b._id.toHexString(),
    });
    const h = makeHarness([a, b, c]);

    const result = await h.service.signInFirebase(
      firebaseToken({ uid: 'uid-a' }),
      {} as never,
    );

    expect(String(result.user._id)).toBe(c._id.toHexString());
    expect(h.sessionsFor()).toEqual([c._id.toHexString()]);
  });

  it('given MEMBER_MERGE_ENABLED is set to anything but 1 > then forwarding still runs (AC 16)', async () => {
    process.env.MEMBER_MERGE_ENABLED = '0';
    const kept = member({ id_firebase: 'uid-kept' });
    const closed = member({
      id_firebase: 'uid-closed',
      merged_into_user_id: kept._id,
    });
    const h = makeHarness([closed, kept]);

    const result = await h.service.signInFirebase(
      firebaseToken({ uid: 'uid-closed' }),
      {} as never,
    );
    expect(String(result.user._id)).toBe(kept._id.toHexString());
  });

  it.each([
    ['a malformed pointer', () => 'Somchai'],
    ['a pointer to an account that does not exist', () => new Types.ObjectId()],
  ])(
    'given %s > then the sign-in is refused with a plain message and no session (#5165 L4)',
    async (_label, pointer) => {
      const closed = member({
        id_firebase: 'uid-closed',
        merged_into_user_id: pointer(),
      });
      const h = makeHarness([closed]);

      const error = await refusal(
        h.service.signInFirebase(
          firebaseToken({ uid: 'uid-closed' }),
          {} as never,
        ),
      );

      expect(error.getStatus()).toBe(401);
      expect(error.message).toBe(MERGED_ACCOUNT_SIGN_IN_REFUSED_MESSAGE);
      expect(h.jwtService.sign).not.toHaveBeenCalled();
      expect(h.update).not.toHaveBeenCalled();
    },
  );

  it('given a merge loop (A into B, B into A) > then refused, no session', async () => {
    const aId = new Types.ObjectId();
    const bId = new Types.ObjectId();
    const a = member({
      _id: aId,
      id_firebase: 'uid-a',
      merged_into_user_id: bId,
    });
    const b = member({
      _id: bId,
      id_firebase: 'uid-b',
      merged_into_user_id: aId,
    });
    const h = makeHarness([a, b]);

    const error = await refusal(
      h.service.signInFirebase(firebaseToken({ uid: 'uid-a' }), {} as never),
    );
    expect(error.message).toBe(MERGED_ACCOUNT_SIGN_IN_REFUSED_MESSAGE);
    expect(h.jwtService.sign).not.toHaveBeenCalled();
  });

  it('given the kept account is disabled > then 403, no session for either account', async () => {
    const kept = member({ id_firebase: 'uid-kept', disabled: true });
    const closed = member({
      id_firebase: 'uid-closed',
      merged_into_user_id: kept._id,
    });
    const h = makeHarness([closed, kept]);

    const error = await refusal(
      h.service.signInFirebase(
        firebaseToken({ uid: 'uid-closed' }),
        {} as never,
      ),
    );
    expect(error.getStatus()).toBe(403);
    expect(h.jwtService.sign).not.toHaveBeenCalled();
  });

  it('given the kept account signed out everywhere after this login > then SESSION_REVOKED (SEC-7 on the kept account)', async () => {
    const authTime = NOW_S() - 600;
    const kept = member({
      id_firebase: 'uid-kept',
      sessions_revoked_at: new Date((authTime + 60) * 1000),
    });
    const closed = member({
      id_firebase: 'uid-closed',
      merged_into_user_id: kept._id,
    });
    const h = makeHarness([closed, kept]);

    const error = await refusal(
      h.service.signInFirebase(
        firebaseToken({ uid: 'uid-closed', auth_time: authTime }),
        {} as never,
      ),
    );
    expect(error.getResponse()).toMatchObject({ code: 'SESSION_REVOKED' });
    expect(h.jwtService.sign).not.toHaveBeenCalled();
  });

  it('given a login made before the merge ended the closed account sessions > then SESSION_REVOKED, not a kept session', async () => {
    const authTime = NOW_S() - 600;
    const kept = member({ id_firebase: 'uid-kept' });
    const closed = member({
      id_firebase: 'uid-closed',
      merged_into_user_id: kept._id,
      sessions_revoked_at: new Date((authTime + 60) * 1000),
    });
    const h = makeHarness([closed, kept]);

    const error = await refusal(
      h.service.signInFirebase(
        firebaseToken({ uid: 'uid-closed', auth_time: authTime }),
        {} as never,
      ),
    );
    expect(error.getResponse()).toMatchObject({ code: 'SESSION_REVOKED' });
    expect(h.jwtService.sign).not.toHaveBeenCalled();
  });

  it('given a phone sign-in whose number is not the closed account verified phone > then the #2816 refusal still applies', async () => {
    const kept = member({ id_firebase: 'uid-kept' });
    const closed = member({
      id_firebase: 'uid-closed',
      provider: 'phone',
      verified_phone_e164: '+66844444444',
      merged_into_user_id: kept._id,
    });
    const h = makeHarness([closed, kept]);

    const error = await refusal(
      h.service.signInFirebase(
        firebaseToken({
          uid: 'uid-closed',
          phone_number: '+66855555555',
          firebase: { sign_in_provider: 'phone' },
        }),
        {} as never,
      ),
    );
    expect(error.getResponse()).toMatchObject({ code: 'PHONE_LINK_REQUIRED' });
    expect(h.jwtService.sign).not.toHaveBeenCalled();
  });

  it('given an account that was never merged > then the sign-in is unchanged (its own session, its usual write)', async () => {
    const live = member({ id_firebase: 'uid-live', username: 'Live' });
    const h = makeHarness([live]);

    const result = await h.service.signInFirebase(
      firebaseToken({ uid: 'uid-live' }),
      {} as never,
    );

    expect(String(result.user._id)).toBe(live._id.toHexString());
    expect(h.update).toHaveBeenCalledTimes(1);
    expect(h.sessionsFor()).toEqual([live._id.toHexString()]);
  });
});

describe('Telegram, LINE and email sign-in to a closed account (#4336 AC 12)', () => {
  it('given the closed account Telegram > then the kept account, nothing written', async () => {
    process.env.TELEGRAM_LOGIN_BOT_TOKEN = 'bot-token';
    const kept = member({ id_firebase: 'uid-kept' });
    const closed = member({
      id_telegram: '777',
      id_firebase: 'telegram_777',
      merged_into_user_id: kept._id,
    });
    const h = makeHarness([closed, kept]);
    jest.spyOn(h.service, 'verifyTelegramAuth').mockResolvedValue(true);

    const result = await h.service.signInTelegram({
      id: 777,
      auth_date: NOW_S(),
      hash: 'a'.repeat(64),
    } as never);

    expect(String(result.user._id)).toBe(kept._id.toHexString());
    expect(h.sessionsFor()).toEqual([kept._id.toHexString()]);
    expect(h.update).not.toHaveBeenCalled();
  });

  it('given the kept account signed out everywhere after the Telegram payload was signed > then refused (SEC-7 on the kept account)', async () => {
    process.env.TELEGRAM_LOGIN_BOT_TOKEN = 'bot-token';
    const authDate = NOW_S() - 10;
    const kept = member({
      id_firebase: 'uid-kept',
      sessions_revoked_at: new Date((authDate + 5) * 1000),
    });
    const closed = member({
      id_telegram: '778',
      id_firebase: 'telegram_778',
      merged_into_user_id: kept._id,
    });
    const h = makeHarness([closed, kept]);
    jest.spyOn(h.service, 'verifyTelegramAuth').mockResolvedValue(true);

    await refusal(
      h.service.signInTelegram({
        id: 778,
        auth_date: authDate,
        hash: 'b'.repeat(64),
      } as never),
    );
    expect(h.jwtService.sign).not.toHaveBeenCalled();
  });

  it('given the closed account LINE > then the kept account, and no LINE id lands on either', async () => {
    const kept = member({ id_firebase: 'uid-kept' });
    const closed = member({
      id_line: 'U-closed',
      id_firebase: 'line_U-closed',
      merged_into_user_id: kept._id,
    });
    const h = makeHarness([closed, kept]);
    // LINE's own token and profile checks stand in for the network calls.
    Object.assign(h.service as object, {
      verifyLineAccessToken: jest.fn(async () => ({
        client_id: 'line-channel',
      })),
      assertLineTokenChannel: jest.fn(),
      getLineProfile: jest.fn(async () => ({ userId: 'U-closed' })),
    });

    const result = await h.service.signInLine(
      { id_line: 'U-closed' } as never,
      'line-access-token',
    );

    expect(String(result.user._id)).toBe(kept._id.toHexString());
    expect(h.sessionsFor()).toEqual([kept._id.toHexString()]);
    expect(h.update).not.toHaveBeenCalled();
  });

  it('given the closed account email (email code sign-in) > then the kept account', async () => {
    const kept = member({ id_firebase: 'uid-kept' });
    const closed = member({
      email: 'closed@example.com',
      merged_into_user_id: kept._id,
    });
    const h = makeHarness([closed, kept]);

    const result = await h.service.signInWithEmailOtp('closed@example.com');

    expect(String(result.user._id)).toBe(kept._id.toHexString());
    expect(h.update).not.toHaveBeenCalled();
  });
});

describe('sessions of a closed account (#4336 slice C)', () => {
  it('given a refresh token of a closed account > then refused, even when its version still matches', async () => {
    const kept = member();
    const closed = member({ merged_into_user_id: kept._id });
    const h = makeHarness([closed, kept]);
    h.jwtService.verify.mockReturnValue({
      typ: 'refresh',
      userId: closed._id.toHexString(),
      session_version: 0,
    });

    const error = await refusal(h.service.refreshSession('refresh-token'));
    expect(error.getStatus()).toBe(401);
    expect(h.jwtService.sign).not.toHaveBeenCalled();
  });

  it('given a refresh token of a live account > then it still rotates', async () => {
    const live = member();
    const h = makeHarness([live]);
    h.jwtService.verify.mockReturnValue({
      typ: 'refresh',
      userId: live._id.toHexString(),
      session_version: 0,
    });

    const result = await h.service.refreshSession('refresh-token');
    expect(result.userId).toBe(live._id.toHexString());
  });

  it('given a sign-in hand-off for an account merged since it was issued > then refused like an expired link', async () => {
    const kept = member();
    const closed = member({ merged_into_user_id: kept._id });
    const h = makeHarness([closed, kept]);
    h.handoffModel.findOneAndDelete.mockResolvedValue({
      user_id: closed._id,
      session: {},
    });

    const error = await refusal(
      h.service.exchangeMobileAuthHandoff({
        code: 'a'.repeat(64),
        code_verifier: 'b'.repeat(64),
        state: 'c'.repeat(32),
      }),
    );
    expect(error.getStatus()).toBe(401);
    expect(h.jwtService.sign).not.toHaveBeenCalled();
  });
});
