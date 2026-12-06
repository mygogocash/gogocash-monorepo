import 'reflect-metadata';

import { HttpException, Logger } from '@nestjs/common';
import mongoose, { Types } from 'mongoose';
import { UserSchema } from 'src/user/schemas/user.schema';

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

// The Mini App's initData HMAC is Telegram's; each Mini App test says what
// the verified initData holds. Everything else in the module is real.
jest.mock('./telegram-initdata', () => {
  const actual = jest.requireActual('./telegram-initdata');
  return {
    ...actual,
    verifyTelegramInitData: jest.fn(actual.verifyTelegramInitData),
  };
});
// Email code registration is switched off in the manifest today; the one
// test of its hand-back switches it on for itself.
jest.mock('src/quest-task-engine/registration-source.manifest', () => {
  const actual = jest.requireActual(
    'src/quest-task-engine/registration-source.manifest',
  );
  return {
    ...actual,
    assertRegistrationSourceEnabled: jest.fn(
      actual.assertRegistrationSourceEnabled,
    ),
  };
});

import {
  AuthService,
  MERGED_ACCOUNT_SIGN_IN_REFUSED_MESSAGE,
} from './auth.service';
import { verifyTelegramInitData } from './telegram-initdata';
import { assertRegistrationSourceEnabled } from 'src/quest-task-engine/registration-source.manifest';
import { MongoMobileAuthHandoffAdapter } from './mobile-auth-handoff.mongo.adapter';
import { MongoTelegramAuthReplayAdapter } from './telegram-auth-replay.mongo.adapter';

type Row = Record<string, unknown> & { _id: Types.ObjectId };

const NOW_S = () => Math.floor(Date.now() / 1000);

function sameValue(field: unknown, wanted: unknown): boolean {
  if (wanted instanceof Types.ObjectId) {
    return field != null && String(field) === wanted.toHexString();
  }
  return field === wanted;
}

/**
 * Review round 1 F2: production reads go through Mongoose, and `findOne`
 * returns a FULL document hydrated through `UserSchema`, which drops a merge
 * pointer it cannot cast. With `hydrated`, the harness returns exactly that,
 * so a test sees what production sees. `findMergeLink` is the raw (lean) read
 * and always returns the stored value.
 */
const HydratingUserModel = mongoose.model('MergedSignInSpecUser', UserSchema);

function makeHarness(
  rows: Row[],
  options: {
    /** An account a registration raced and got back (`created: false`). */
    raced?: Row;
    /** Return full Mongoose documents from findOne/update, as production. */
    hydrated?: boolean;
  } = {},
) {
  const asRead = (row: Row | null | undefined) =>
    row ? (options.hydrated ? HydratingUserModel.hydrate(row) : row) : null;
  const findOne = jest.fn(async (filter: Record<string, unknown>) => {
    const entries = Object.entries(filter);
    return asRead(
      rows.find((row) =>
        entries.every(([key, wanted]) => sameValue(row[key], wanted)),
      ),
    );
  });
  const findMergeLink = jest.fn(async (id: unknown) => {
    const row = [...rows, ...(options.raced ? [options.raced] : [])].find(
      (candidate) => String(candidate._id) === String(id),
    );
    return row
      ? { _id: row._id, merged_into_user_id: row.merged_into_user_id }
      : null;
  });
  const update = jest.fn(
    async (id: unknown, patch: Record<string, unknown>) => {
      const row = rows.find(
        (candidate) => String(candidate._id) === String(id),
      );
      if (!row) return null;
      Object.assign(row, patch);
      return asRead(row);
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
      findMergeLink,
      update,
      countBy,
      firebaseLoginHeldByAnyAccount: jest.fn(async () => false),
    } as never,
    jwtService as never,
    unused,
    new MongoTelegramAuthReplayAdapter(replayModel as never),
    new MongoMobileAuthHandoffAdapter(handoffModel as never),
    {
      registerVerified: jest.fn(async () => {
        if (options.raced) {
          return { user: asRead(options.raced), created: false };
        }
        throw new Error('This spec never creates an account.');
      }),
    } as never,
    { registrationTermsAcceptance: jest.fn(async () => ({})) } as never,
  );
  /** The user ids every minted token names. */
  const sessionsFor = () => [
    ...new Set(signed.map((claims) => String(claims.userId))),
  ];
  /** The claims of every minted token. */
  const claims = () => signed;
  return {
    service,
    findOne,
    findMergeLink,
    update,
    jwtService,
    handoffModel,
    sessionsFor,
    claims,
  };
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

  it('given the closed account password login (id_password), and the kept account has no Firebase login (a LINE account) > then the kept account', async () => {
    const kept = member({ id_firebase: 'line_U-kept', id_line: 'U-kept' });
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

  // Review round 2 R2-1: the closed account's email is never a way into the
  // kept account.
  it('given the closed account email (email code sign-in) > then refused, no session, no write', async () => {
    const kept = member({ id_firebase: 'uid-kept' });
    const closed = member({
      email: 'closed@example.com',
      merged_into_user_id: kept._id,
    });
    const h = makeHarness([closed, kept]);

    const error = await refusal(
      h.service.signInWithEmailOtp('closed@example.com'),
    );

    expect(error.getStatus()).toBe(401);
    expect(error.message).toContain("can't sign you in");
    expect(h.jwtService.sign).not.toHaveBeenCalled();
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

/**
 * Review round 1 F2 (#5165 L4): production rows are FULL Mongoose documents,
 * and hydrating one through `UserSchema` drops a merge pointer that cannot be
 * cast to an ObjectId. These run the sign-in, refresh and hand-off on such
 * documents, so a broken pointer must still fail closed.
 */
describe('a broken merge pointer on a full Mongoose document (review round 1 F2)', () => {
  it('the harness hydrates as production does: the malformed pointer is gone from the document', () => {
    const doc = HydratingUserModel.hydrate(
      member({ merged_into_user_id: 'Somchai' }),
    );
    expect(
      (doc as unknown as { merged_into_user_id?: unknown }).merged_into_user_id,
    ).toBeUndefined();
  });

  it.each([
    ['a name', 'Somchai'],
    ['a blank', ''],
    ['a number', 42],
    ['an object', { not: 'an id' }],
  ])(
    'given a closed account whose pointer is %s > then the sign-in is refused, no session, no write',
    async (_label, pointer) => {
      const closed = member({
        id_firebase: 'uid-closed',
        merged_into_user_id: pointer,
      });
      const h = makeHarness([closed], { hydrated: true });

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

  it('given A merged into B, and B pointer is malformed > then refused, never a session for B', async () => {
    const b = member({ id_firebase: 'uid-b', merged_into_user_id: 42 });
    const a = member({ id_firebase: 'uid-a', merged_into_user_id: b._id });
    const h = makeHarness([a, b], { hydrated: true });

    const error = await refusal(
      h.service.signInFirebase(firebaseToken({ uid: 'uid-a' }), {} as never),
    );

    expect(error.message).toBe(MERGED_ACCOUNT_SIGN_IN_REFUSED_MESSAGE);
    expect(h.jwtService.sign).not.toHaveBeenCalled();
  });

  it('given a well-formed pointer on a full document > then the kept account (control)', async () => {
    const kept = member({ id_firebase: 'uid-kept' });
    const closed = member({
      id_firebase: 'uid-closed',
      merged_into_user_id: kept._id,
    });
    const h = makeHarness([closed, kept], { hydrated: true });

    const result = await h.service.signInFirebase(
      firebaseToken({ uid: 'uid-closed' }),
      {} as never,
    );

    expect(String(result.user._id)).toBe(kept._id.toHexString());
    expect(h.sessionsFor()).toEqual([kept._id.toHexString()]);
  });

  it('given a never-merged full document > then its own session (control)', async () => {
    const live = member({ id_firebase: 'uid-live' });
    const h = makeHarness([live], { hydrated: true });

    const result = await h.service.signInFirebase(
      firebaseToken({ uid: 'uid-live' }),
      {} as never,
    );

    expect(String(result.user._id)).toBe(live._id.toHexString());
  });

  it('given a refresh token of an account whose pointer is malformed > then refused', async () => {
    const closed = member({ merged_into_user_id: 'Somchai' });
    const h = makeHarness([closed], { hydrated: true });
    h.jwtService.verify.mockReturnValue({
      typ: 'refresh',
      userId: closed._id.toHexString(),
      session_version: 0,
    });

    const error = await refusal(h.service.refreshSession('refresh-token'));
    expect(error.getStatus()).toBe(401);
    expect(h.jwtService.sign).not.toHaveBeenCalled();
  });

  it('given a sign-in hand-off of an account whose pointer is malformed > then refused', async () => {
    const closed = member({ merged_into_user_id: 'Somchai' });
    const h = makeHarness([closed], { hydrated: true });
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

/**
 * Review round 1 F1, founder answer 1 A (1 Nov 2026): after forwarding, the
 * KEPT account's own #2816 and #3664 checks run against the sign-in.
 */
describe('a closed account phone or password opening the kept account (review round 1 F1)', () => {
  const OLD = '+66811111111';
  const NEW = '+66822222222';
  const phoneToken = (uid: string, number: string) =>
    firebaseToken({
      uid,
      phone_number: number,
      firebase: { sign_in_provider: 'phone' },
    });

  it('control, never merged: the member moved off OLD to NEW > then the next holder of OLD gets PHONE_LINK_REQUIRED', async () => {
    const member1 = member({
      id_firebase: 'uid-old-phone',
      provider: 'phone',
      verified_phone_e164: NEW,
      mobile: OLD,
    });
    const h = makeHarness([member1]);

    const error = await refusal(
      h.service.signInFirebase(phoneToken('uid-old-phone', OLD), {} as never),
    );

    expect(error.getStatus()).toBe(401);
    expect(error.getResponse()).toMatchObject({ code: 'PHONE_LINK_REQUIRED' });
    expect(h.jwtService.sign).not.toHaveBeenCalled();
  });

  it('merged: the closed account holds OLD, the kept account NEW > then the next holder of OLD is refused (MERGED_SIGN_IN_REFUSED), not the kept account', async () => {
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
      sessions_revoked_at: new Date(Date.now() - 86_400_000),
    });
    const h = makeHarness([closed, kept]);

    const error = await refusal(
      h.service.signInFirebase(phoneToken('uid-old-phone', OLD), {} as never),
    );

    expect(error.getStatus()).toBe(401);
    expect(error.getResponse()).toMatchObject({
      code: 'MERGED_SIGN_IN_REFUSED',
    });
    expect(h.jwtService.sign).not.toHaveBeenCalled();
    expect(h.update).not.toHaveBeenCalled();
  });

  it('merged: the kept account has no verified phone > then the closed account phone still opens it', async () => {
    const kept = member({ id_firebase: 'uid-kept-google' });
    const closed = member({
      id_firebase: 'uid-old-phone',
      provider: 'phone',
      verified_phone_e164: OLD,
      merged_into_user_id: kept._id,
    });
    const h = makeHarness([closed, kept]);

    const result = await h.service.signInFirebase(
      phoneToken('uid-old-phone', OLD),
      {} as never,
    );

    expect(String(result.user._id)).toBe(kept._id.toHexString());
  });

  it('merged: the #2816 holder of the number is closed, and the kept account has another verified phone > then MERGED_SIGN_IN_REFUSED', async () => {
    const kept = member({ id_firebase: 'uid-kept', verified_phone_e164: NEW });
    const holder = member({
      id_firebase: 'uid-holder',
      verified_phone_e164: OLD,
      merged_into_user_id: kept._id,
    });
    const previous = member({
      id_firebase: 'uid-p',
      provider: 'phone',
      verified_phone_e164: '+66833333333',
    });
    const h = makeHarness([previous, holder, kept]);

    const error = await refusal(
      h.service.signInFirebase(phoneToken('uid-p', OLD), {} as never),
    );

    expect(error.getResponse()).toMatchObject({
      code: 'MERGED_SIGN_IN_REFUSED',
    });
    expect(h.jwtService.sign).not.toHaveBeenCalled();
  });

  it('merged: the closed account password login, and the kept account has its own > then MERGED_SIGN_IN_REFUSED', async () => {
    const kept = member({
      id_firebase: 'uid-kept-main',
      id_password: 'uid-kept-password',
    });
    const closed = member({
      id_firebase: 'uid-closed-main',
      id_password: 'uid-closed-password',
      merged_into_user_id: kept._id,
    });
    const h = makeHarness([closed, kept]);

    const error = await refusal(
      h.service.signInFirebase(
        firebaseToken({
          uid: 'uid-closed-password',
          firebase: { sign_in_provider: 'password' },
        }),
        {} as never,
      ),
    );

    expect(error.getStatus()).toBe(401);
    expect(error.getResponse()).toMatchObject({
      code: 'MERGED_SIGN_IN_REFUSED',
    });
    expect(h.jwtService.sign).not.toHaveBeenCalled();
  });

  it('merged: the closed account password sign-up, and the kept account has a password sign-up of its own > then MERGED_SIGN_IN_REFUSED', async () => {
    const kept = member({ id_firebase: 'uid-kept-pw', provider: 'password' });
    const closed = member({
      id_firebase: 'uid-closed-pw',
      provider: 'password',
      merged_into_user_id: kept._id,
    });
    const h = makeHarness([closed, kept]);

    const error = await refusal(
      h.service.signInFirebase(
        firebaseToken({
          uid: 'uid-closed-pw',
          firebase: { sign_in_provider: 'password' },
        }),
        {} as never,
      ),
    );

    expect(error.getResponse()).toMatchObject({
      code: 'MERGED_SIGN_IN_REFUSED',
    });
  });

  it('merged: a Google login of the closed account > then still the kept account (only phone and password are checked)', async () => {
    const kept = member({
      id_firebase: 'uid-kept-pw',
      provider: 'password',
      verified_phone_e164: NEW,
    });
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
  });
});

/**
 * Review round 1 F7: every refusal that belongs to the CLOSED account still
 * runs before forwarding, and every kept-account check runs on each
 * forwarding path. Each case would open the kept account if its check were
 * skipped for a merged row.
 */
describe('the closed account refusals and the kept account checks on every path (review round 1 F7)', () => {
  it('given the closed account is disabled > then 403, no session for either account', async () => {
    const kept = member({ id_firebase: 'uid-kept' });
    const closed = member({
      id_firebase: 'uid-closed',
      disabled: true,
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

  it('given a password login the closed account retired on an email change (#3664) > then EMAIL_LINK_REQUIRED', async () => {
    // The kept account has no Firebase login (a LINE account), so only the
    // closed row's own #3664 check can refuse this.
    const kept = member({ id_firebase: 'line_U-kept', id_line: 'U-kept' });
    const closed = member({
      id_firebase: 'uid-closed',
      provider: 'google.com',
      retired_password_uids: ['uid-closed'],
      merged_into_user_id: kept._id,
    });
    const h = makeHarness([closed, kept]);

    const error = await refusal(
      h.service.signInFirebase(
        firebaseToken({
          uid: 'uid-closed',
          firebase: { sign_in_provider: 'password' },
        }),
        {} as never,
      ),
    );
    expect(error.getResponse()).toMatchObject({ code: 'EMAIL_LINK_REQUIRED' });
    expect(h.jwtService.sign).not.toHaveBeenCalled();
  });

  it('given another method on the closed account phone sign-up login (#2816) > then refused', async () => {
    const kept = member({ id_firebase: 'uid-kept' });
    const closed = member({
      id_firebase: 'uid-closed-phone',
      provider: 'phone',
      merged_into_user_id: kept._id,
    });
    const h = makeHarness([closed, kept]);

    const error = await refusal(
      h.service.signInFirebase(
        firebaseToken({
          uid: 'uid-closed-phone',
          firebase: { sign_in_provider: 'google.com' },
        }),
        {} as never,
      ),
    );
    expect(error.getStatus()).toBe(401);
    expect(h.jwtService.sign).not.toHaveBeenCalled();
  });

  it('given a stale phone sign-in that finds the closed account by its number (#2816) > then PHONE_SIGN_IN_STALE', async () => {
    const kept = member({ id_firebase: 'uid-kept' });
    const closed = member({
      id_firebase: 'uid-closed-main',
      verified_phone_e164: '+66811111111',
      merged_into_user_id: kept._id,
    });
    const h = makeHarness([closed, kept]);

    const error = await refusal(
      h.service.signInFirebase(
        firebaseToken({
          uid: 'uid-new-phone-login',
          phone_number: '+66811111111',
          auth_time: NOW_S() - 3600,
          firebase: { sign_in_provider: 'phone' },
        }),
        {} as never,
      ),
    );
    expect(error.getResponse()).toMatchObject({ code: 'PHONE_SIGN_IN_STALE' });
    expect(h.jwtService.sign).not.toHaveBeenCalled();
  });

  it('given the #2816 holder is closed, and the kept account signed out everywhere after this login > then SESSION_REVOKED', async () => {
    const authTime = NOW_S() - 60;
    const kept = member({
      id_firebase: 'uid-kept',
      sessions_revoked_at: new Date((authTime + 30) * 1000),
    });
    const holder = member({
      id_firebase: 'uid-holder',
      verified_phone_e164: '+66822222222',
      merged_into_user_id: kept._id,
    });
    const previous = member({
      id_firebase: 'uid-p',
      provider: 'phone',
      verified_phone_e164: '+66833333333',
    });
    const h = makeHarness([previous, holder, kept]);

    const error = await refusal(
      h.service.signInFirebase(
        firebaseToken({
          uid: 'uid-p',
          phone_number: '+66822222222',
          auth_time: authTime,
          firebase: { sign_in_provider: 'phone' },
        }),
        {} as never,
      ),
    );
    expect(error.getResponse()).toMatchObject({ code: 'SESSION_REVOKED' });
    expect(h.jwtService.sign).not.toHaveBeenCalled();
  });

  it('given a registration race hands back a closed account, and the kept account signed out everywhere after this login > then SESSION_REVOKED', async () => {
    const authTime = NOW_S() - 600;
    const kept = member({
      id_firebase: 'uid-kept',
      sessions_revoked_at: new Date((authTime + 60) * 1000),
    });
    const raced = member({
      id_firebase: 'uid-raced',
      merged_into_user_id: kept._id,
    });
    const h = makeHarness([kept], { raced });

    const error = await refusal(
      h.service.signInFirebase(
        firebaseToken({ uid: 'uid-raced', auth_time: authTime }),
        { age_attested: true } as never,
      ),
    );
    expect(error.getResponse()).toMatchObject({ code: 'SESSION_REVOKED' });
    expect(h.jwtService.sign).not.toHaveBeenCalled();
  });

  it('given the kept account is erased (anonymized) but not marked disabled > then refused', async () => {
    const kept = member({
      id_firebase: 'uid-kept',
      anonymized_at: new Date('2026-10-01T00:00:00Z'),
    });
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

  it('given the two accounts have different session versions > then the forwarded session carries the kept account version and password login', async () => {
    const kept = member({
      id_firebase: 'uid-kept',
      id_password: 'uid-kept-password',
      session_version: 3,
    });
    const closed = member({
      id_firebase: 'uid-closed',
      id_password: 'uid-closed-password',
      session_version: 7,
      merged_into_user_id: kept._id,
    });
    const h = makeHarness([closed, kept]);

    await h.service.signInFirebase(
      firebaseToken({ uid: 'uid-closed' }),
      {} as never,
    );

    expect(h.claims().length).toBeGreaterThan(0);
    for (const claims of h.claims()) {
      expect(claims).toMatchObject({
        userId: kept._id.toHexString(),
        session_version: 3,
        passwordLoginId: 'uid-kept-password',
      });
    }
  });

  it('given the closed account Telegram signed out everywhere after the widget payload was signed > then SESSION_REVOKED', async () => {
    process.env.TELEGRAM_LOGIN_BOT_TOKEN = 'bot-token';
    const authDate = NOW_S() - 10;
    const kept = member({ id_firebase: 'uid-kept' });
    const closed = member({
      id_telegram: '780',
      id_firebase: 'telegram_780',
      sessions_revoked_at: new Date((authDate + 5) * 1000),
      merged_into_user_id: kept._id,
    });
    const h = makeHarness([closed, kept]);
    jest.spyOn(h.service, 'verifyTelegramAuth').mockResolvedValue(true);

    const error = await refusal(
      h.service.signInTelegram({
        id: 780,
        auth_date: authDate,
        hash: 'c'.repeat(64),
      } as never),
    );
    expect(error.getResponse()).toMatchObject({ code: 'SESSION_REVOKED' });
    expect(h.jwtService.sign).not.toHaveBeenCalled();
  });

  it('given a Mini App sign-in to a closed account, and the kept account signed out everywhere after initData was signed > then SESSION_REVOKED', async () => {
    process.env.TELEGRAM_BOT_TOKEN = 'mini-app-bot-token';
    const authDate = NOW_S() - 120;
    const kept = member({
      id_firebase: 'uid-kept',
      sessions_revoked_at: new Date((authDate + 60) * 1000),
    });
    const closed = member({
      id_telegram: '781',
      id_firebase: 'telegram_781',
      merged_into_user_id: kept._id,
    });
    const h = makeHarness([closed, kept]);
    (verifyTelegramInitData as jest.Mock).mockReturnValueOnce({
      valid: true,
      user: { id: 781 },
      hash: 'd'.repeat(64),
      authDate,
    });

    const error = await refusal(h.service.signInTelegramMiniApp('initData'));
    expect(error.getResponse()).toMatchObject({ code: 'SESSION_REVOKED' });
    expect(h.jwtService.sign).not.toHaveBeenCalled();
  });

  it('given a Mini App sign-in to a closed account (control) > then the kept account', async () => {
    process.env.TELEGRAM_BOT_TOKEN = 'mini-app-bot-token';
    const kept = member({ id_firebase: 'uid-kept' });
    const closed = member({
      id_telegram: '782',
      id_firebase: 'telegram_782',
      merged_into_user_id: kept._id,
    });
    const h = makeHarness([closed, kept]);
    (verifyTelegramInitData as jest.Mock).mockReturnValueOnce({
      valid: true,
      user: { id: 782 },
      hash: 'e'.repeat(64),
      authDate: NOW_S() - 5,
    });

    const result = await h.service.signInTelegramMiniApp('initData');
    expect(String(result.user._id)).toBe(kept._id.toHexString());
    expect(h.update).not.toHaveBeenCalled();
  });
});

/**
 * Review round 1 F3 and F4: the registration hand-backs of Telegram, LINE
 * and email code forward like the Firebase one, and the email code path
 * refuses a disabled closed account before it forwards.
 */
describe('registration hand-backs and the email code path (review round 1 F3, F4)', () => {
  it('given a Telegram registration hands back a closed account (created: false) > then the kept account', async () => {
    process.env.TELEGRAM_LOGIN_BOT_TOKEN = 'bot-token';
    const kept = member({ id_firebase: 'uid-kept' });
    // Found by `telegram_<id>` only: its id_telegram field disagrees.
    const raced = member({
      id_firebase: 'telegram_790',
      merged_into_user_id: kept._id,
    });
    const h = makeHarness([kept], { raced });
    jest.spyOn(h.service, 'verifyTelegramAuth').mockResolvedValue(true);

    const result = await h.service.signInTelegram({
      id: 790,
      auth_date: NOW_S(),
      hash: 'f'.repeat(64),
      age_attested: true,
    } as never);

    expect(String(result.user._id)).toBe(kept._id.toHexString());
    expect(h.sessionsFor()).toEqual([kept._id.toHexString()]);
  });

  it('given a LINE registration hands back a closed account (created: false) > then the kept account', async () => {
    const kept = member({ id_firebase: 'uid-kept' });
    const raced = member({
      id_firebase: 'line_U-raced',
      merged_into_user_id: kept._id,
    });
    const h = makeHarness([kept], { raced });
    Object.assign(h.service as object, {
      verifyLineAccessToken: jest.fn(async () => ({
        client_id: 'line-channel',
      })),
      assertLineTokenChannel: jest.fn(),
      getLineProfile: jest.fn(async () => ({ userId: 'U-raced' })),
    });

    const result = await h.service.signInLine(
      { id_line: 'U-raced', age_attested: true } as never,
      'line-access-token',
    );

    expect(String(result.user._id)).toBe(kept._id.toHexString());
    expect(h.sessionsFor()).toEqual([kept._id.toHexString()]);
  });

  it('given an email code registration hands back a closed account (created: false) > then refused, never forwarded (review round 2 R2-1)', async () => {
    const kept = member({ id_firebase: 'uid-kept' });
    const raced = member({
      id_firebase: 'email_moved@example.com',
      merged_into_user_id: kept._id,
    });
    const h = makeHarness([kept], { raced });
    (assertRegistrationSourceEnabled as jest.Mock).mockReturnValueOnce({
      source: 'email_otp',
      enabled: true,
    });

    const error = await refusal(
      h.service.signInWithEmailOtp('moved@example.com', true),
    );

    expect(error.getStatus()).toBe(401);
    expect(h.jwtService.sign).not.toHaveBeenCalled();
  });

  it('given the closed account found by the email code is disabled > then 403 before forwarding, no session', async () => {
    const kept = member({ id_firebase: 'uid-kept' });
    const closed = member({
      email: 'disabled-closed@example.com',
      disabled: true,
      merged_into_user_id: kept._id,
    });
    const h = makeHarness([closed, kept]);

    const error = await refusal(
      h.service.signInWithEmailOtp('disabled-closed@example.com'),
    );
    expect(error.getStatus()).toBe(403);
    expect(h.jwtService.sign).not.toHaveBeenCalled();
  });
});

/**
 * Review round 2: R2-1 (LINE by the closed account's email), R2-3 (the kept
 * account's password logins from stable fields), R2-4 (the code and copy)
 * and the surviving mutants A7 and A14.
 */
describe('review round 2: email, password and the forwarded refusals', () => {
  function lineHarness(rows: Row[], profileId: string, email: string) {
    const h = makeHarness(rows);
    Object.assign(h.service as object, {
      verifyLineAccessToken: jest.fn(async () => ({
        client_id: 'line-channel',
      })),
      assertLineTokenChannel: jest.fn(),
      getLineProfile: jest.fn(async () => ({ userId: profileId })),
      verifyTempToken: jest.fn(() => ({ email })),
    });
    return h;
  }

  it('R2-1: given a LINE sign-in that proves the closed account email > then refused with the link-LINE-from-Profile answer, never the kept account', async () => {
    const kept = member({ id_firebase: 'uid-kept' });
    const closed = member({
      email: 'closed@example.com',
      email_verified: true,
      merged_into_user_id: kept._id,
    });
    const h = lineHarness([closed, kept], 'U-stranger', 'closed@example.com');

    const error = await refusal(
      h.service.signInLine(
        { id_line: 'U-stranger', email: 'closed@example.com' } as never,
        'line-access-token',
        'email-code-temp-token',
      ),
    );

    expect(error.getStatus()).toBe(401);
    expect(error.message).toContain('link LINE from your profile');
    expect(h.jwtService.sign).not.toHaveBeenCalled();
    expect(h.update).not.toHaveBeenCalled();
  });

  it('R2-1 control: a LINE sign-in that proves a never-merged account email > then that account, LINE attached as before', async () => {
    const live = member({
      id_firebase: 'uid-live',
      email: 'live@example.com',
      email_verified: true,
    });
    const h = lineHarness([live], 'U-new', 'live@example.com');

    const result = await h.service.signInLine(
      { id_line: 'U-new', email: 'live@example.com' } as never,
      'line-access-token',
      'email-code-temp-token',
    );

    expect(String(result.user._id)).toBe(live._id.toHexString());
    expect(h.update).toHaveBeenCalledTimes(1);
  });

  it('R2-3: given the kept account is a password sign-up whose last sign-in was Google (provider reads google.com) > then the closed account password is still refused', async () => {
    const kept = member({ id_firebase: 'uid-kept-pw', provider: 'google.com' });
    const closed = member({
      id_firebase: 'uid-closed-pw',
      provider: 'password',
      merged_into_user_id: kept._id,
    });
    const h = makeHarness([closed, kept]);

    const error = await refusal(
      h.service.signInFirebase(
        firebaseToken({
          uid: 'uid-closed-pw',
          firebase: { sign_in_provider: 'password' },
        }),
        {} as never,
      ),
    );

    expect(error.getResponse()).toMatchObject({
      code: 'MERGED_SIGN_IN_REFUSED',
    });
    expect(h.jwtService.sign).not.toHaveBeenCalled();
  });

  it('R2-3: given the kept account own password login on its main login > then a password sign-in with it is not refused by this rule', async () => {
    const kept = member({ id_firebase: 'uid-kept-pw', provider: 'google.com' });
    const h = makeHarness([kept]);

    const result = await h.service.signInFirebase(
      firebaseToken({
        uid: 'uid-kept-pw',
        firebase: { sign_in_provider: 'password' },
      }),
      {} as never,
    );

    expect(String(result.user._id)).toBe(kept._id.toHexString());
  });

  it('R2-4: the forwarded refusal never tells the member to link from Profile', async () => {
    const kept = member({
      id_firebase: 'uid-new-phone',
      verified_phone_e164: '+66822222222',
    });
    const closed = member({
      id_firebase: 'uid-old-phone',
      provider: 'phone',
      verified_phone_e164: '+66811111111',
      merged_into_user_id: kept._id,
    });
    const h = makeHarness([closed, kept]);

    const error = await refusal(
      h.service.signInFirebase(
        firebaseToken({
          uid: 'uid-old-phone',
          phone_number: '+66811111111',
          firebase: { sign_in_provider: 'phone' },
        }),
        {} as never,
      ),
    );

    const answer = error.getResponse() as { code: string; message: string };
    expect(answer.code).toBe('MERGED_SIGN_IN_REFUSED');
    expect(answer.message).not.toMatch(/profile/i);
    expect(answer.message).not.toMatch(/\blink/i);
    expect(answer.message).toContain('other sign-in method');
  });

  it('A14: given a registration race hands back a closed account, and the password login is not one of the kept account > then refused (the kept account check runs on the race path)', async () => {
    const kept = member({ id_firebase: 'uid-kept' });
    const raced = member({
      id_firebase: 'uid-raced-pw',
      provider: 'password',
      merged_into_user_id: kept._id,
    });
    const h = makeHarness([kept], { raced });

    const error = await refusal(
      h.service.signInFirebase(
        firebaseToken({
          uid: 'uid-raced-pw',
          firebase: { sign_in_provider: 'password' },
        }),
        { age_attested: true } as never,
        // The register route: a password sign-in may create an account.
        { allowPasswordRegistration: true },
      ),
    );

    expect(error.getResponse()).toMatchObject({
      code: 'MERGED_SIGN_IN_REFUSED',
    });
    expect(h.jwtService.sign).not.toHaveBeenCalled();
  });

  it('A7: given a refresh token whose account cannot be read back by the raw read > then refused', async () => {
    const warns = jest
      .spyOn(Logger.prototype, 'warn')
      .mockImplementation(() => undefined);
    const live = member();
    const h = makeHarness([live]);
    h.findMergeLink.mockResolvedValueOnce(null);
    h.jwtService.verify.mockReturnValue({
      typ: 'refresh',
      userId: live._id.toHexString(),
      session_version: 0,
    });

    const error = await refusal(h.service.refreshSession('refresh-token'));

    expect(error.getStatus()).toBe(401);
    expect(h.jwtService.sign).not.toHaveBeenCalled();
    warns.mockRestore();
  });
});

/**
 * Review round 3: R3-2 (the kept account's own logins), R3-3 (the login check
 * before the kept account's state), R3-5 (a non-phone login carrying a phone
 * number) and R3-6 (a malformed pointer on the email code path).
 */
describe('review round 3: the kept account own checks', () => {
  const passwordToken = (uid: string) =>
    firebaseToken({ uid, firebase: { sign_in_provider: 'password' } });

  async function closedPasswordSignIn(keptFields: Record<string, unknown>) {
    const kept = member(keptFields);
    const closed = member({
      id_firebase: 'uid-closed-pw',
      provider: 'password',
      merged_into_user_id: kept._id,
    });
    const h = makeHarness([closed, kept]);
    const outcome = await h.service
      .signInFirebase(passwordToken('uid-closed-pw'), {} as never)
      .then(
        (result) => ({ user: String(result.user._id) }),
        (error: unknown) => ({ error: error as HttpException }),
      );
    return { kept, h, outcome };
  }

  it.each([
    [
      'K1: a LINE account with a linked Google login',
      {
        id_firebase: 'line_U-kept',
        id_line: 'U-kept',
        id_google: 'uid-kept-google',
      },
    ],
    [
      'K2: a Google main login whose password an email change retired',
      {
        id_firebase: 'uid-kept-main',
        provider: 'google.com',
        retired_password_uids: ['uid-kept-main'],
      },
    ],
    [
      'a LINE account with a linked password login',
      {
        id_firebase: 'line_U-kept',
        id_line: 'U-kept',
        id_password: 'uid-kept-password',
      },
    ],
    [
      'a LINE account with a linked Facebook login',
      {
        id_firebase: 'line_U-kept',
        id_line: 'U-kept',
        id_facebook: 'uid-kept-facebook',
      },
    ],
  ])(
    'R3-2: given the kept account is %s > then the closed account password is refused',
    async (_label, keptFields) => {
      const { h, outcome } = await closedPasswordSignIn(keptFields);

      expect('error' in outcome).toBe(true);
      expect(
        (outcome as { error: HttpException }).error.getResponse(),
      ).toMatchObject({ code: 'MERGED_SIGN_IN_REFUSED' });
      expect(h.jwtService.sign).not.toHaveBeenCalled();
    },
  );

  it.each([
    ['an email-code account', { id_firebase: 'email_kept@example.com' }],
    ['a Telegram account', { id_firebase: 'telegram_99', id_telegram: '99' }],
  ])(
    'R3-2: given the kept account is %s with no Firebase login > then the closed account password still opens it',
    async (_label, keptFields) => {
      const { kept, outcome } = await closedPasswordSignIn(keptFields);

      expect(outcome).toEqual({ user: kept._id.toHexString() });
    },
  );

  it('R3-3: given a disabled kept account and a recycled number of the closed account > then the login refusal, never the account state', async () => {
    const kept = member({
      id_firebase: 'uid-kept',
      verified_phone_e164: '+66822222222',
      disabled: true,
    });
    const closed = member({
      id_firebase: 'uid-old-phone',
      provider: 'phone',
      verified_phone_e164: '+66811111111',
      merged_into_user_id: kept._id,
    });
    const h = makeHarness([closed, kept]);

    const error = await refusal(
      h.service.signInFirebase(
        firebaseToken({
          uid: 'uid-old-phone',
          phone_number: '+66811111111',
          firebase: { sign_in_provider: 'phone' },
        }),
        {} as never,
      ),
    );

    expect(error.getStatus()).toBe(401);
    expect(error.getResponse()).toMatchObject({
      code: 'MERGED_SIGN_IN_REFUSED',
    });
    expect(error.message).not.toMatch(/disabled/i);
  });

  it('R3-5: given a Google login of the closed account that carries a phone number other than the kept account verified phone > then refused', async () => {
    const kept = member({
      id_firebase: 'uid-kept',
      verified_phone_e164: '+66822222222',
    });
    const closed = member({
      id_firebase: 'uid-closed-phone-login',
      provider: 'google.com',
      merged_into_user_id: kept._id,
    });
    const h = makeHarness([closed, kept]);

    const error = await refusal(
      h.service.signInFirebase(
        firebaseToken({
          uid: 'uid-closed-phone-login',
          phone_number: '+66811111111',
          firebase: { sign_in_provider: 'google.com' },
        }),
        {} as never,
      ),
    );

    expect(error.getResponse()).toMatchObject({
      code: 'MERGED_SIGN_IN_REFUSED',
    });
    expect(h.jwtService.sign).not.toHaveBeenCalled();
  });

  it('R3-5 control: the same Google login with no phone number > then the kept account', async () => {
    const kept = member({
      id_firebase: 'uid-kept',
      verified_phone_e164: '+66822222222',
    });
    const closed = member({
      id_firebase: 'uid-closed-google',
      provider: 'google.com',
      merged_into_user_id: kept._id,
    });
    const h = makeHarness([closed, kept]);

    const result = await h.service.signInFirebase(
      firebaseToken({ uid: 'uid-closed-google' }),
      {} as never,
    );

    expect(String(result.user._id)).toBe(kept._id.toHexString());
  });

  it('R3-6: given the email code finds a closed account whose pointer is malformed (a full Mongoose document) > then refused, no write, no session', async () => {
    const closed = member({
      email: 'broken@example.com',
      merged_into_user_id: 'Somchai',
    });
    const h = makeHarness([closed], { hydrated: true });

    const error = await refusal(
      h.service.signInWithEmailOtp('broken@example.com'),
    );

    expect(error.getStatus()).toBe(401);
    expect(h.update).not.toHaveBeenCalled();
    expect(h.jwtService.sign).not.toHaveBeenCalled();
  });
});
