import 'reflect-metadata';

import {
  BadRequestException,
  ConflictException,
  ExecutionContext,
  ForbiddenException,
  HttpException,
  Logger,
} from '@nestjs/common';
import { GUARDS_METADATA } from '@nestjs/common/constants';
import { Reflector } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import mongoose, { Types } from 'mongoose';

const verifyIdTokenMock = jest.fn();
jest.mock('./firebase-admin.provider', () => ({
  __esModule: true,
  getAdminAuth: jest.fn(() => ({ verifyIdToken: verifyIdTokenMock })),
  verifyFirebaseIdToken: jest.fn((token: string) => verifyIdTokenMock(token)),
  verifyFirebaseIdTokenWithProject: jest.fn(async (token: string) => ({
    decoded: await verifyIdTokenMock(token),
    project: 'primary',
  })),
  getSecondaryAdminAuth: jest.fn(() => null),
}));

import { TermsAcceptanceGuard } from '../legal-documents/terms-acceptance.guard';
import { AuthController } from './auth.controller';
import {
  AuthService,
  CURRENT_PASSWORD_SIGN_IN_MAX_AGE_MS,
} from './auth.service';
import { FirebaseAuthGuard } from './firebase-auth.guard';
import { RATE_LIMIT_KEY, RateLimitGuard } from './rate-limit.guard';
import { ReauthProofService } from './reauth-proof.service';
import { MongoReauthProofAdapter } from './reauth-proof.mongo.adapter';
import {
  currentPasswordLoginOf,
  passwordSignInRetired,
} from './retired-password-login';
import {
  REAUTH_PROOF_TTL_MS,
  ReauthProofSchema,
} from './schemas/reauth-proof.schema';
import { thrownBy } from 'src/test-support/thrown-by';

/**
 * #3664 — changing an email: step 1 proves it is the member (the account's
 * password, or a code to the CURRENT email), step 3 proves the NEW inbox with
 * its own code and swaps the address on the same account. These run the real
 * AuthService against the real ReauthProofService, over an in-memory proof
 * model that evaluates the filters it sends, so wrong, expired, reused and
 * another member's proofs are refused by the actual spend query.
 */

const MEMBER_A = new Types.ObjectId('64c0000000000000000000a1');
const MEMBER_B = new Types.ObjectId('64c0000000000000000000b2');
const MEMBER_GOOGLE = new Types.ObjectId('64c0000000000000000000c3');
const MEMBER_LINE_ONLY = new Types.ObjectId('64c0000000000000000000d4');
const MEMBER_UNVERIFIED = new Types.ObjectId('64c0000000000000000000e5');

const EMAIL_A = 'member.a@gogocash.co';
const EMAIL_B = 'member.b@gogocash.co';
const EMAIL_GOOGLE = 'member.g@gmail.com';
const NEW_EMAIL = 'fresh.address@gogocash.co';
const JWT_SECRET = 'email-change-spec-secret';

type Row = Record<string, unknown>;

function asTime(value: unknown): number | undefined {
  return value instanceof Date ? value.getTime() : undefined;
}

function matches(row: Row, filter: Row): boolean {
  return Object.entries(filter).every(([key, condition]) => {
    const value = row[key];
    if (condition instanceof Types.ObjectId) {
      return value instanceof Types.ObjectId && value.equals(condition);
    }
    if (condition && typeof condition === 'object') {
      const time = asTime(value);
      if (time === undefined) return false;
      if ('$gt' in condition) {
        return time > (condition as { $gt: Date }).$gt.getTime();
      }
      if ('$gte' in condition) {
        return time >= (condition as { $gte: Date }).$gte.getTime();
      }
      return false;
    }
    return value === condition;
  });
}

function makeProofModel() {
  const rows: Row[] = [];
  return {
    rows,
    create: jest.fn(async (doc: Row) => {
      const row = { ...doc, user_id: new Types.ObjectId(String(doc.user_id)) };
      rows.push(row);
      return row;
    }),
    findOneAndUpdate: jest.fn(
      (filter: Row, update: { $set: Row }, options?: Row) => ({
        exec: async () => {
          const row = rows.find((candidate) => matches(candidate, filter));
          if (!row) return null;
          Object.assign(row, update.$set);
          return options?.returnDocument === 'after' ? { ...row } : null;
        },
      }),
    ),
  };
}

type Member = {
  _id: Types.ObjectId;
  id_firebase: string;
  provider?: string;
  email?: string;
  email_verified?: boolean;
  id_password?: string;
  id_google?: string;
  firebase_uids_pending_delete?: string[];
  retired_password_uids?: string[];
  disabled?: boolean;
  sessions_revoked_at?: Date;
};

const LOGIN_FIELDS = [
  'id_firebase',
  'id_google',
  'id_facebook',
  'id_password',
] as const;

function makeHarness(options: { wireProofs?: boolean } = {}) {
  const members: Member[] = [
    // LINE sign-up that linked email + password from Profile.
    {
      _id: MEMBER_A,
      id_firebase: 'line_a',
      provider: 'line',
      email: EMAIL_A,
      email_verified: true,
      id_password: 'pw-uid-a',
    },
    // Registered with email + password: id_firebase IS the password login.
    {
      _id: MEMBER_B,
      id_firebase: 'pw-uid-b',
      provider: 'password',
      email: EMAIL_B,
      email_verified: true,
    },
    // Google sign-up: verified Gmail, no password.
    {
      _id: MEMBER_GOOGLE,
      id_firebase: 'google-uid-g',
      provider: 'google.com',
      email: EMAIL_GOOGLE,
      email_verified: true,
    },
    // LINE only: no email, no phone, no password (#3670).
    { _id: MEMBER_LINE_ONLY, id_firebase: 'line_d', provider: 'line' },
    // An address that was never proven.
    {
      _id: MEMBER_UNVERIFIED,
      id_firebase: 'line_e',
      provider: 'line',
      email: 'unproven@gogocash.co',
      email_verified: false,
    },
  ];
  const byId = (id: Types.ObjectId | string) =>
    members.find((member) => member._id.equals(String(id)));

  const findOne = jest.fn(async (filter: Row) => {
    const [[key, value]] = Object.entries(filter);
    return (
      members.find((member) => {
        const field = (member as unknown as Row)[key];
        return value instanceof Types.ObjectId
          ? field instanceof Types.ObjectId && field.equals(value)
          : field === value;
      }) ?? null
    );
  });
  const firebaseLoginHeldByAnotherAccount = jest.fn(
    async (
      userId: Types.ObjectId,
      uid: string,
      fields: readonly string[] = LOGIN_FIELDS,
    ) =>
      members.some(
        (member) =>
          !member._id.equals(userId) &&
          fields.some((field) => (member as unknown as Row)[field] === uid),
      ),
  );
  // Mirrors UserService.replaceVerifiedEmail: compare-and-set on the stored
  // verified address, the UNIQUE email index as the last word, and the old
  // password logins queued or retired in the same write (#3664).
  const replaceVerifiedEmail = jest.fn(
    async (
      id: Types.ObjectId,
      expectedEmail: string,
      newEmail: string,
      passwordUid?: string,
      oldPasswordLogins: { remove: string[]; retire: string[] } = {
        remove: [],
        retire: [],
      },
    ) => {
      const member = byId(id);
      if (
        !member ||
        member.email !== expectedEmail ||
        member.email_verified !== true
      ) {
        return null;
      }
      if (
        members.some((other) => other !== member && other.email === newEmail)
      ) {
        throw new ConflictException({ code: 'EMAIL_ALREADY_LINKED' });
      }
      member.email = newEmail;
      member.email_verified = true;
      if (passwordUid) member.id_password = passwordUid;
      if (oldPasswordLogins.remove.length > 0) {
        member.firebase_uids_pending_delete = [
          ...new Set([
            ...(member.firebase_uids_pending_delete ?? []),
            ...oldPasswordLogins.remove,
          ]),
        ];
      }
      if (oldPasswordLogins.retire.length > 0) {
        member.retired_password_uids = [
          ...new Set([
            ...(member.retired_password_uids ?? []),
            ...oldPasswordLogins.retire,
          ]),
        ];
      }
      return member;
    },
  );
  const claimVerifiedEmail = jest.fn();

  const proofModel = makeProofModel();
  const proofs = new ReauthProofService(
    new MongoReauthProofAdapter(proofModel as never),
  );
  const config = { get: jest.fn(() => JWT_SECRET) };
  const unused = {} as never;
  const service = new AuthService(
    config as never,
    {
      findOne,
      firebaseLoginHeldByAnotherAccount,
      replaceVerifiedEmail,
      claimVerifiedEmail,
    } as never,
    new JwtService({}),
    unused,
    unused,
    unused,
    unused,
    unused,
    unused,
    undefined,
    options.wireProofs === false ? undefined : proofs,
  );
  return {
    service,
    members,
    byId,
    proofModel,
    proofs,
    replaceVerifiedEmail,
    claimVerifiedEmail,
  };
}

const nowSeconds = () => Math.floor(Date.now() / 1000);

/** A Firebase password sign-in made `ageMs` ago. */
function passwordLogin(uid: string, email: string, ageMs = 0) {
  return {
    uid,
    email,
    email_verified: false,
    auth_time: Math.floor((Date.now() - ageMs) / 1000),
    firebase: { sign_in_provider: 'password' },
  };
}

function useTokens(tokens: Record<string, unknown>) {
  verifyIdTokenMock.mockImplementation(async (token: string) => {
    if (!(token in tokens)) throw new Error('invalid token');
    return tokens[token];
  });
}

async function refusal(promise: Promise<unknown>) {
  const error = await promise.then(
    () => undefined,
    (caught: unknown) => caught,
  );
  expect(error).toBeInstanceOf(HttpException);
  return error as HttpException;
}

/** What POST /auth/email/verify-otp hands back after a correct code. */
function codeFor(service: AuthService, email: string) {
  return service.generateTempToken(email);
}

beforeEach(() => {
  jest.useRealTimers();
  verifyIdTokenMock.mockReset();
  useTokens({
    'pw-a': passwordLogin('pw-uid-a', EMAIL_A),
    'pw-b': passwordLogin('pw-uid-b', EMAIL_B),
    'new-pw': passwordLogin('pw-uid-new', NEW_EMAIL),
  });
});

afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
});

describe('POST /auth/email/change: a step-1 proof is required (#3664)', () => {
  it('refuses a change without a proof and leaves the email as it was', async () => {
    const { service, byId, replaceVerifiedEmail } = makeHarness();

    const error = await refusal(
      service.changeEmail({
        userId: MEMBER_A.toHexString(),
        tempToken: await codeFor(service, NEW_EMAIL),
        firebaseIdToken: 'new-pw',
      }),
    );

    expect(error).toBeInstanceOf(BadRequestException);
    expect(error.getStatus()).toBe(400);
    expect(error.getResponse()).toMatchObject({
      code: 'CURRENT_EMAIL_PROOF_REQUIRED',
    });
    expect(replaceVerifiedEmail).not.toHaveBeenCalled();
    expect(byId(MEMBER_A)?.email).toBe(EMAIL_A);
  });

  it('with a code to the current email, moves the email and its password login to the new address on the same account', async () => {
    const { service, byId } = makeHarness();
    const { reauth_proof } = await service.proveCurrentEmail(
      await codeFor(service, EMAIL_A),
      MEMBER_A.toHexString(),
    );

    const result = await service.changeEmail({
      userId: MEMBER_A.toHexString(),
      tempToken: await codeFor(service, NEW_EMAIL),
      reauthProof: reauth_proof,
      firebaseIdToken: 'new-pw',
    });

    expect(result.user).toMatchObject({
      _id: MEMBER_A,
      email: NEW_EMAIL,
      email_verified: true,
      id_password: 'pw-uid-new',
      id_firebase: 'line_a',
    });
    expect(byId(MEMBER_A)?.email).toBe(NEW_EMAIL);
  });

  it("with the account's password, changes the email of a member who registered with one", async () => {
    const { service, byId } = makeHarness();
    const { reauth_proof } = await service.provePasswordForEmailChange(
      'pw-b',
      MEMBER_B.toHexString(),
    );

    await service.changeEmail({
      userId: MEMBER_B.toHexString(),
      tempToken: await codeFor(service, NEW_EMAIL),
      reauthProof: reauth_proof,
      firebaseIdToken: 'new-pw',
    });

    expect(byId(MEMBER_B)).toMatchObject({
      email: NEW_EMAIL,
      id_password: 'pw-uid-new',
      // The account's first login stays its id (owner's identity rule).
      id_firebase: 'pw-uid-b',
    });
  });

  it('refuses a wrong proof', async () => {
    const { service, replaceVerifiedEmail } = makeHarness();
    await service.proveCurrentEmail(
      await codeFor(service, EMAIL_A),
      MEMBER_A.toHexString(),
    );

    const error = await refusal(
      service.changeEmail({
        userId: MEMBER_A.toHexString(),
        tempToken: await codeFor(service, NEW_EMAIL),
        reauthProof: 'not-the-proof-the-server-issued-xxxxxxxxxxx',
        firebaseIdToken: 'new-pw',
      }),
    );

    expect(error.getResponse()).toMatchObject({
      code: 'CURRENT_EMAIL_PROOF_REQUIRED',
    });
    expect(replaceVerifiedEmail).not.toHaveBeenCalled();
  });

  it('refuses an expired proof', async () => {
    const { service, replaceVerifiedEmail } = makeHarness();
    const start = new Date('2026-10-20T10:00:00.000Z');
    jest.useFakeTimers({ now: start, doNotFake: ['nextTick', 'setImmediate'] });
    const { reauth_proof } = await service.proveCurrentEmail(
      await codeFor(service, EMAIL_A),
      MEMBER_A.toHexString(),
    );

    jest.setSystemTime(new Date(start.getTime() + REAUTH_PROOF_TTL_MS + 1));
    useTokens({ 'new-pw': passwordLogin('pw-uid-new', NEW_EMAIL) });
    const error = await refusal(
      service.changeEmail({
        userId: MEMBER_A.toHexString(),
        // A fresh code to the new address; only the proof is stale.
        tempToken: await codeFor(service, NEW_EMAIL),
        reauthProof: reauth_proof,
        firebaseIdToken: 'new-pw',
      }),
    );

    expect(error.getResponse()).toMatchObject({
      code: 'CURRENT_EMAIL_PROOF_REQUIRED',
    });
    expect(replaceVerifiedEmail).not.toHaveBeenCalled();
  });

  it('refuses a reused proof', async () => {
    const { service, byId } = makeHarness();
    const { reauth_proof } = await service.proveCurrentEmail(
      await codeFor(service, EMAIL_A),
      MEMBER_A.toHexString(),
    );
    await service.changeEmail({
      userId: MEMBER_A.toHexString(),
      tempToken: await codeFor(service, NEW_EMAIL),
      reauthProof: reauth_proof,
      firebaseIdToken: 'new-pw',
    });
    useTokens({
      'back-pw': passwordLogin('pw-uid-back', 'another@gogocash.co'),
    });

    const error = await refusal(
      service.changeEmail({
        userId: MEMBER_A.toHexString(),
        tempToken: await codeFor(service, 'another@gogocash.co'),
        reauthProof: reauth_proof,
        firebaseIdToken: 'back-pw',
      }),
    );

    expect(error.getResponse()).toMatchObject({
      code: 'CURRENT_EMAIL_PROOF_REQUIRED',
    });
    expect(byId(MEMBER_A)?.email).toBe(NEW_EMAIL);
  });

  it("refuses another member's proof, and the owner can still spend it", async () => {
    const { service, byId } = makeHarness();
    const { reauth_proof } = await service.proveCurrentEmail(
      await codeFor(service, EMAIL_A),
      MEMBER_A.toHexString(),
    );

    const error = await refusal(
      service.changeEmail({
        userId: MEMBER_B.toHexString(),
        tempToken: await codeFor(service, NEW_EMAIL),
        reauthProof: reauth_proof,
        firebaseIdToken: 'new-pw',
      }),
    );
    expect(error.getResponse()).toMatchObject({
      code: 'CURRENT_EMAIL_PROOF_REQUIRED',
    });
    expect(byId(MEMBER_B)?.email).toBe(EMAIL_B);

    await expect(
      service.changeEmail({
        userId: MEMBER_A.toHexString(),
        tempToken: await codeFor(service, NEW_EMAIL),
        reauthProof: reauth_proof,
        firebaseIdToken: 'new-pw',
      }),
    ).resolves.toMatchObject({ user: { email: NEW_EMAIL } });
  });

  it('refuses a phone-change proof: a proof only works for its own purpose', async () => {
    const { service, proofs, replaceVerifiedEmail } = makeHarness();
    const { proof } = await proofs.issue({
      userId: MEMBER_A.toHexString(),
      purpose: 'phone_change',
      method: 'phone_code',
      subject: EMAIL_A,
    });

    const error = await refusal(
      service.changeEmail({
        userId: MEMBER_A.toHexString(),
        tempToken: await codeFor(service, NEW_EMAIL),
        reauthProof: proof,
        firebaseIdToken: 'new-pw',
      }),
    );

    expect(error.getResponse()).toMatchObject({
      code: 'CURRENT_EMAIL_PROOF_REQUIRED',
    });
    expect(replaceVerifiedEmail).not.toHaveBeenCalled();
  });

  it('refuses a proof issued before the last sign out everywhere', async () => {
    const { service, byId } = makeHarness();
    const { reauth_proof } = await service.proveCurrentEmail(
      await codeFor(service, EMAIL_A),
      MEMBER_A.toHexString(),
    );
    byId(MEMBER_A)!.sessions_revoked_at = new Date(Date.now() + 1_000);

    const error = await refusal(
      service.changeEmail({
        userId: MEMBER_A.toHexString(),
        tempToken: await codeFor(service, NEW_EMAIL),
        reauthProof: reauth_proof,
        firebaseIdToken: 'new-pw',
      }),
    );

    expect(error.getResponse()).toMatchObject({
      code: 'CURRENT_EMAIL_PROOF_REQUIRED',
    });
    expect(byId(MEMBER_A)?.email).toBe(EMAIL_A);
  });

  it('burns a proof for an address the account no longer holds', async () => {
    const { service, byId, replaceVerifiedEmail } = makeHarness();
    const { reauth_proof } = await service.proveCurrentEmail(
      await codeFor(service, EMAIL_A),
      MEMBER_A.toHexString(),
    );
    // The verified email moved on by another path after the proof was issued.
    byId(MEMBER_A)!.email = 'moved.on@gogocash.co';

    const error = await refusal(
      service.changeEmail({
        userId: MEMBER_A.toHexString(),
        tempToken: await codeFor(service, NEW_EMAIL),
        reauthProof: reauth_proof,
        firebaseIdToken: 'new-pw',
      }),
    );

    expect(error.getResponse()).toMatchObject({
      code: 'CURRENT_EMAIL_PROOF_REQUIRED',
    });
    expect(replaceVerifiedEmail).not.toHaveBeenCalled();
  });

  it('fails closed when the proof store is not wired', async () => {
    const { service, replaceVerifiedEmail } = makeHarness({
      wireProofs: false,
    });

    const error = await refusal(
      service.changeEmail({
        userId: MEMBER_A.toHexString(),
        tempToken: await codeFor(service, NEW_EMAIL),
        reauthProof: 'p'.repeat(43),
        firebaseIdToken: 'new-pw',
      }),
    );

    expect(error.getResponse()).toMatchObject({
      code: 'CURRENT_EMAIL_PROOF_REQUIRED',
    });
    expect(replaceVerifiedEmail).not.toHaveBeenCalled();
  });
});

describe('POST /auth/email/change: the new email must be verified (#3664)', () => {
  async function proofForA(service: AuthService) {
    return (
      await service.proveCurrentEmail(
        await codeFor(service, EMAIL_A),
        MEMBER_A.toHexString(),
      )
    ).reauth_proof;
  }

  it('refuses without a valid code to the new email, and does not spend the proof', async () => {
    const { service, byId } = makeHarness();
    const proof = await proofForA(service);
    const forged = new JwtService({}).sign(
      { email: NEW_EMAIL, typ: 'otp', type: 'otp_verified' },
      { secret: 'not-the-server-secret', expiresIn: '5m' },
    );

    for (const tempToken of [forged, 'not-a-token']) {
      const error = await refusal(
        service.changeEmail({
          userId: MEMBER_A.toHexString(),
          tempToken,
          reauthProof: proof,
          firebaseIdToken: 'new-pw',
        }),
      );
      expect(error.getStatus()).toBe(400);
      expect(error.getResponse()).toMatchObject({
        code: 'NEW_EMAIL_CODE_REQUIRED',
      });
    }
    expect(byId(MEMBER_A)?.email).toBe(EMAIL_A);

    await expect(
      service.changeEmail({
        userId: MEMBER_A.toHexString(),
        tempToken: await codeFor(service, NEW_EMAIL),
        reauthProof: proof,
        firebaseIdToken: 'new-pw',
      }),
    ).resolves.toMatchObject({ user: { email: NEW_EMAIL } });
  });

  it('refuses an expired code to the new email', async () => {
    const { service, replaceVerifiedEmail } = makeHarness();
    const start = new Date('2026-10-20T10:00:00.000Z');
    jest.useFakeTimers({ now: start, doNotFake: ['nextTick', 'setImmediate'] });
    const newCode = await codeFor(service, NEW_EMAIL);
    // Five-minute temp token, six minutes later; the proof is still live.
    jest.setSystemTime(new Date(start.getTime() + 6 * 60_000));
    const proof = await proofForA(service);
    useTokens({ 'new-pw': passwordLogin('pw-uid-new', NEW_EMAIL) });

    const error = await refusal(
      service.changeEmail({
        userId: MEMBER_A.toHexString(),
        tempToken: newCode,
        reauthProof: proof,
        firebaseIdToken: 'new-pw',
      }),
    );

    expect(error.getResponse()).toMatchObject({
      code: 'NEW_EMAIL_CODE_REQUIRED',
    });
    expect(replaceVerifiedEmail).not.toHaveBeenCalled();
  });

  it('refuses a password login for an address other than the verified new email', async () => {
    const { service, replaceVerifiedEmail } = makeHarness();
    const proof = await proofForA(service);
    useTokens({
      'other-pw': passwordLogin('pw-uid-other', 'someone.else@gogocash.co'),
      google: {
        uid: 'google-uid-x',
        email: NEW_EMAIL,
        email_verified: true,
        auth_time: nowSeconds(),
        firebase: { sign_in_provider: 'google.com' },
      },
    });

    for (const firebaseIdToken of ['other-pw', 'google', 'forged']) {
      const error = await refusal(
        service.changeEmail({
          userId: MEMBER_A.toHexString(),
          tempToken: await codeFor(service, NEW_EMAIL),
          reauthProof: proof,
          firebaseIdToken,
        }),
      );
      expect(error.getStatus()).toBe(400);
      expect(error.getResponse()).toMatchObject({
        code: 'NEW_EMAIL_PASSWORD_REQUIRED',
      });
    }
    expect(replaceVerifiedEmail).not.toHaveBeenCalled();
  });

  it('needs the password login for the new address when the account signs in with a password', async () => {
    const { service, replaceVerifiedEmail } = makeHarness();
    const proof = await proofForA(service);

    const error = await refusal(
      service.changeEmail({
        userId: MEMBER_A.toHexString(),
        tempToken: await codeFor(service, NEW_EMAIL),
        reauthProof: proof,
      }),
    );

    expect(error.getResponse()).toMatchObject({
      code: 'NEW_EMAIL_PASSWORD_REQUIRED',
    });
    expect(replaceVerifiedEmail).not.toHaveBeenCalled();
  });

  it('changes the email of a member with no password without one', async () => {
    const { service, byId } = makeHarness();
    const { reauth_proof } = await service.proveCurrentEmail(
      await codeFor(service, EMAIL_GOOGLE),
      MEMBER_GOOGLE.toHexString(),
    );

    await service.changeEmail({
      userId: MEMBER_GOOGLE.toHexString(),
      tempToken: await codeFor(service, NEW_EMAIL),
      reauthProof: reauth_proof,
    });

    expect(byId(MEMBER_GOOGLE)).toMatchObject({
      email: NEW_EMAIL,
      email_verified: true,
      id_firebase: 'google-uid-g',
    });
    expect(byId(MEMBER_GOOGLE)?.id_password).toBeUndefined();
  });

  it('refuses the address the account already has', async () => {
    const { service } = makeHarness();
    const proof = await proofForA(service);

    const error = await refusal(
      service.changeEmail({
        userId: MEMBER_A.toHexString(),
        tempToken: await codeFor(service, EMAIL_A.toUpperCase()),
        reauthProof: proof,
        firebaseIdToken: 'pw-a',
      }),
    );

    expect(error.getResponse()).toMatchObject({ code: 'EMAIL_UNCHANGED' });
  });

  it('refuses a member with no verified email (add one instead; #3670 for LINE-only members)', async () => {
    const { service } = makeHarness();

    for (const member of [MEMBER_LINE_ONLY, MEMBER_UNVERIFIED]) {
      const error = await refusal(
        service.changeEmail({
          userId: member.toHexString(),
          tempToken: await codeFor(service, NEW_EMAIL),
          reauthProof: 'p'.repeat(43),
        }),
      );
      expect(error.getStatus()).toBe(400);
      expect(error.getResponse()).toMatchObject({ code: 'NO_CURRENT_EMAIL' });
    }
  });
});

describe('POST /auth/email/change: never attaches an email another account owns (#3664)', () => {
  it('refuses a new email held by another account, and does not spend the proof', async () => {
    const { service, byId, replaceVerifiedEmail } = makeHarness();
    const { reauth_proof } = await service.proveCurrentEmail(
      await codeFor(service, EMAIL_A),
      MEMBER_A.toHexString(),
    );
    useTokens({
      'b-pw': passwordLogin('pw-uid-b-copy', EMAIL_B),
      'new-pw': passwordLogin('pw-uid-new', NEW_EMAIL),
    });

    const error = await refusal(
      service.changeEmail({
        userId: MEMBER_A.toHexString(),
        tempToken: await codeFor(service, EMAIL_B),
        reauthProof: reauth_proof,
        firebaseIdToken: 'b-pw',
      }),
    );
    expect(error).toBeInstanceOf(ConflictException);
    expect(error.getResponse()).toMatchObject({ code: 'EMAIL_ALREADY_LINKED' });
    expect(replaceVerifiedEmail).not.toHaveBeenCalled();
    expect(byId(MEMBER_B)?.email).toBe(EMAIL_B);

    await expect(
      service.changeEmail({
        userId: MEMBER_A.toHexString(),
        tempToken: await codeFor(service, NEW_EMAIL),
        reauthProof: reauth_proof,
        firebaseIdToken: 'new-pw',
      }),
    ).resolves.toMatchObject({ user: { email: NEW_EMAIL } });
  });

  it("refuses a password login that is another account's login", async () => {
    const { service, replaceVerifiedEmail } = makeHarness();
    const { reauth_proof } = await service.proveCurrentEmail(
      await codeFor(service, EMAIL_A),
      MEMBER_A.toHexString(),
    );
    // MEMBER_B's own password login, re-pointed at an unused address.
    useTokens({ stolen: passwordLogin('pw-uid-b', NEW_EMAIL) });

    const error = await refusal(
      service.changeEmail({
        userId: MEMBER_A.toHexString(),
        tempToken: await codeFor(service, NEW_EMAIL),
        reauthProof: reauth_proof,
        firebaseIdToken: 'stolen',
      }),
    );

    expect(error).toBeInstanceOf(ConflictException);
    expect(replaceVerifiedEmail).not.toHaveBeenCalled();
  });
});

describe('POST /auth/email/change: the old address stops signing in (#3664 slice 1)', () => {
  it('queues the old password login of a member who linked email from Profile, in the same write', async () => {
    const { service, byId, replaceVerifiedEmail } = makeHarness();
    const { reauth_proof } = await service.proveCurrentEmail(
      await codeFor(service, EMAIL_A),
      MEMBER_A.toHexString(),
    );

    await service.changeEmail({
      userId: MEMBER_A.toHexString(),
      tempToken: await codeFor(service, NEW_EMAIL),
      reauthProof: reauth_proof,
      firebaseIdToken: 'new-pw',
    });

    expect(replaceVerifiedEmail.mock.calls[0][4]).toEqual({
      remove: ['pw-uid-a'],
      retire: [],
    });
    expect(byId(MEMBER_A)).toMatchObject({
      id_password: 'pw-uid-new',
      firebase_uids_pending_delete: ['pw-uid-a'],
    });
    expect(byId(MEMBER_A)?.retired_password_uids).toBeUndefined();
  });

  it("retires a password sign-up's main login instead of queueing it", async () => {
    const { service, byId } = makeHarness();
    const { reauth_proof } = await service.provePasswordForEmailChange(
      'pw-b',
      MEMBER_B.toHexString(),
    );

    await service.changeEmail({
      userId: MEMBER_B.toHexString(),
      tempToken: await codeFor(service, NEW_EMAIL),
      reauthProof: reauth_proof,
      firebaseIdToken: 'new-pw',
    });

    expect(byId(MEMBER_B)).toMatchObject({
      id_firebase: 'pw-uid-b',
      id_password: 'pw-uid-new',
      retired_password_uids: ['pw-uid-b'],
    });
    expect(byId(MEMBER_B)?.firebase_uids_pending_delete).toBeUndefined();
  });

  it('retires the main login of a Google sign-up too, so a password added to it later does not sign in (#4430 item 1)', async () => {
    const { service, byId, replaceVerifiedEmail } = makeHarness();
    const { reauth_proof } = await service.proveCurrentEmail(
      await codeFor(service, EMAIL_GOOGLE),
      MEMBER_GOOGLE.toHexString(),
    );

    await service.changeEmail({
      userId: MEMBER_GOOGLE.toHexString(),
      tempToken: await codeFor(service, NEW_EMAIL),
      reauthProof: reauth_proof,
    });

    expect(replaceVerifiedEmail.mock.calls[0][4]).toEqual({
      remove: [],
      retire: ['google-uid-g'],
    });
    // #5169 NIT 2: what the name promises. A password added to that Firebase
    // login later is refused on the stored account; the Google sign-in on the
    // same uid is not.
    const stored = byId(MEMBER_GOOGLE);
    expect(stored?.retired_password_uids).toEqual(['google-uid-g']);
    expect(passwordSignInRetired(stored, 'google-uid-g', 'password')).toBe(
      true,
    );
    expect(passwordSignInRetired(stored, 'google-uid-g', 'google.com')).toBe(
      false,
    );
  });

  it('after a password sign-up changes its email, the old password no longer proves it is them', async () => {
    const { service } = makeHarness();
    const { reauth_proof } = await service.provePasswordForEmailChange(
      'pw-b',
      MEMBER_B.toHexString(),
    );
    await service.changeEmail({
      userId: MEMBER_B.toHexString(),
      tempToken: await codeFor(service, NEW_EMAIL),
      reauthProof: reauth_proof,
      firebaseIdToken: 'new-pw',
    });

    const error = await refusal(
      service.provePasswordForEmailChange('pw-b', MEMBER_B.toHexString()),
    );
    expect(error.getResponse()).toMatchObject({
      code: 'CURRENT_PASSWORD_MISMATCH',
    });
    await expect(
      service.provePasswordForEmailChange('new-pw', MEMBER_B.toHexString()),
    ).resolves.toMatchObject({ purpose: 'email_change' });
  });

  it('#4430 item 1: a password sign-up whose last sign-in was Google > the change retires its login, and the old password no longer proves it is them', async () => {
    const { service, byId, replaceVerifiedEmail } = makeHarness();
    const memberB = byId(MEMBER_B);
    if (!memberB) throw new Error('fixture MEMBER_B is missing');
    // signInFirebase rewrites provider on every sign-in through id_firebase,
    // so a Google sign-in on the same Firebase login leaves 'google.com'.
    memberB.provider = 'google.com';
    const { reauth_proof } = await service.proveCurrentEmail(
      await codeFor(service, EMAIL_B),
      MEMBER_B.toHexString(),
    );

    await service.changeEmail({
      userId: MEMBER_B.toHexString(),
      tempToken: await codeFor(service, NEW_EMAIL),
      reauthProof: reauth_proof,
    });

    expect(replaceVerifiedEmail.mock.calls[0][4]).toEqual({
      remove: [],
      retire: ['pw-uid-b'],
    });
    expect(byId(MEMBER_B)?.retired_password_uids).toEqual(['pw-uid-b']);
    const error = await refusal(
      service.provePasswordForEmailChange('pw-b', MEMBER_B.toHexString()),
    );
    expect(error.getResponse()).toMatchObject({
      code: 'CURRENT_PASSWORD_MISMATCH',
    });
  });
});

// #5169: MiniPay, LINE, Telegram and email-code sign-ins write `provider`
// without signing in through the main Firebase login. A password sign-up that
// signed in with MiniPay through a linked wallet therefore read 'minipay'
// while its main login was still its password login. An email change retires
// that login (#4430 item 1), and the member path asked for no new password
// because it read provider === 'password': the old password was refused and
// nothing replaced it. The member now sets the new address's password, as a
// member whose provider says 'password' does.
describe('POST /auth/email/change: a main login whose provider a sign-in elsewhere wrote (#5169)', () => {
  const STAND_INS: Array<[provider: string, mainLogin: string]> = [
    ['minipay', `minipay:0x${'a'.repeat(40)}`],
    ['line', 'line_b'],
    ['telegram', 'telegram_9'],
    ['email', 'email_b'],
  ];

  async function proofForB(service: AuthService) {
    return (
      await service.proveCurrentEmail(
        await codeFor(service, EMAIL_B),
        MEMBER_B.toHexString(),
      )
    ).reauth_proof;
  }

  it.each(['minipay', 'line', 'telegram', 'email'])(
    'given a real Firebase main login and provider %s > then it asks for the new address password and writes nothing',
    async (provider) => {
      const { service, byId, replaceVerifiedEmail } = makeHarness();
      const member = byId(MEMBER_B);
      if (!member) throw new Error('fixture MEMBER_B is missing');
      member.provider = provider;
      const reauth_proof = await proofForB(service);

      const error = await refusal(
        service.changeEmail({
          userId: MEMBER_B.toHexString(),
          tempToken: await codeFor(service, NEW_EMAIL),
          reauthProof: reauth_proof,
        }),
      );

      expect(error.getStatus()).toBe(400);
      expect(error.getResponse()).toMatchObject({
        code: 'NEW_EMAIL_PASSWORD_REQUIRED',
      });
      expect(replaceVerifiedEmail).not.toHaveBeenCalled();
      expect(member.email).toBe(EMAIL_B);
      expect(member.retired_password_uids).toBeUndefined();
      // The refusal came before the proof was spent: the same proof carries
      // the change once the password is sent.
      await expect(
        service.changeEmail({
          userId: MEMBER_B.toHexString(),
          tempToken: await codeFor(service, NEW_EMAIL),
          reauthProof: reauth_proof,
          firebaseIdToken: 'new-pw',
        }),
      ).resolves.toMatchObject({ user: { email: NEW_EMAIL } });
    },
  );

  it('given the new address password > then the old main login is retired and the member keeps a password login that signs in', async () => {
    const { service, byId } = makeHarness();
    const member = byId(MEMBER_B);
    if (!member) throw new Error('fixture MEMBER_B is missing');
    member.provider = 'minipay';
    const reauth_proof = await proofForB(service);

    await service.changeEmail({
      userId: MEMBER_B.toHexString(),
      tempToken: await codeFor(service, NEW_EMAIL),
      reauthProof: reauth_proof,
      firebaseIdToken: 'new-pw',
    });

    expect(member).toMatchObject({
      id_firebase: 'pw-uid-b',
      id_password: 'pw-uid-new',
      retired_password_uids: ['pw-uid-b'],
    });
    // Nothing left the member without a way in: the old password is refused
    // and the new one is the account's password login.
    expect(passwordSignInRetired(member, 'pw-uid-b', 'password')).toBe(true);
    expect(passwordSignInRetired(member, 'pw-uid-new', 'password')).toBe(false);
    expect(currentPasswordLoginOf(member)).toBe('pw-uid-new');
  });

  it.each(STAND_INS)(
    'PIN: given provider %s on the stand-in main login %s > then no password is needed, as before',
    async (provider, mainLogin) => {
      const { service, byId, replaceVerifiedEmail } = makeHarness();
      const member = byId(MEMBER_B);
      if (!member) throw new Error('fixture MEMBER_B is missing');
      member.provider = provider;
      member.id_firebase = mainLogin;
      const reauth_proof = await proofForB(service);

      await service.changeEmail({
        userId: MEMBER_B.toHexString(),
        tempToken: await codeFor(service, NEW_EMAIL),
        reauthProof: reauth_proof,
      });

      expect(replaceVerifiedEmail).toHaveBeenCalledTimes(1);
      expect(replaceVerifiedEmail.mock.calls[0][4]).toEqual({
        remove: [],
        retire: [],
      });
      expect(member.email).toBe(NEW_EMAIL);
    },
  );

  it.each(['facebook.com', 'phone'])(
    'PIN: given provider %s, which a sign-in through the main login writes > then no password is needed, as before',
    async (provider) => {
      const { service, byId } = makeHarness();
      const member = byId(MEMBER_B);
      if (!member) throw new Error('fixture MEMBER_B is missing');
      member.provider = provider;
      const reauth_proof = await proofForB(service);

      await expect(
        service.changeEmail({
          userId: MEMBER_B.toHexString(),
          tempToken: await codeFor(service, NEW_EMAIL),
          reauthProof: reauth_proof,
        }),
      ).resolves.toMatchObject({ user: { email: NEW_EMAIL } });
    },
  );
});

describe('POST /auth/reauth/email: a code to the current email (#3664)', () => {
  it('issues a single-use proof bound to the member and the current email', async () => {
    const { service, proofModel } = makeHarness();

    const result = await service.proveCurrentEmail(
      await codeFor(service, EMAIL_A),
      MEMBER_A.toHexString(),
    );

    expect(result).toEqual({
      reauth_proof: expect.stringMatching(/^[A-Za-z0-9_-]{43}$/),
      purpose: 'email_change',
      expires_at: expect.any(String),
    });
    expect(proofModel.rows).toEqual([
      expect.objectContaining({
        purpose: 'email_change',
        method: 'email_code',
      }),
    ]);
    const stored = JSON.stringify(proofModel.rows);
    expect(stored).not.toContain(result.reauth_proof);
    expect(stored).not.toContain(EMAIL_A);
  });

  it('refuses a code to an address that is not the one on the account', async () => {
    const { service, proofModel } = makeHarness();

    const error = await refusal(
      service.proveCurrentEmail(
        await codeFor(service, NEW_EMAIL),
        MEMBER_A.toHexString(),
      ),
    );

    expect(error.getStatus()).toBe(400);
    expect(error.getResponse()).toMatchObject({
      code: 'CURRENT_EMAIL_MISMATCH',
    });
    expect(proofModel.create).not.toHaveBeenCalled();
  });

  it('refuses a forged or expired code', async () => {
    const { service, proofModel } = makeHarness();

    const error = await refusal(
      service.proveCurrentEmail('not-a-token', MEMBER_A.toHexString()),
    );

    expect(error.getStatus()).toBe(400);
    expect(error.getResponse()).toMatchObject({
      code: 'FRESH_EMAIL_CODE_REQUIRED',
    });
    expect(proofModel.create).not.toHaveBeenCalled();
  });

  it('refuses a code checked before the last sign out everywhere', async () => {
    const { service, byId, proofModel } = makeHarness();
    const code = await codeFor(service, EMAIL_A);
    byId(MEMBER_A)!.sessions_revoked_at = new Date((nowSeconds() + 2) * 1000);

    const error = await refusal(
      service.proveCurrentEmail(code, MEMBER_A.toHexString()),
    );

    expect(error.getStatus()).toBe(400);
    expect(error.getResponse()).toMatchObject({
      code: 'FRESH_EMAIL_CODE_REQUIRED',
    });
    expect(proofModel.create).not.toHaveBeenCalled();
  });

  it('refuses a member with no verified email', async () => {
    const { service } = makeHarness();

    const error = await refusal(
      service.proveCurrentEmail(
        await codeFor(service, 'unproven@gogocash.co'),
        MEMBER_UNVERIFIED.toHexString(),
      ),
    );

    expect(error.getResponse()).toMatchObject({ code: 'NO_CURRENT_EMAIL' });
  });
});

describe("POST /auth/reauth/password: the account's password (#3664)", () => {
  it.each([
    ['a password login linked from Profile', 'pw-a', MEMBER_A],
    ['the password login the account registered with', 'pw-b', MEMBER_B],
  ])('issues a proof for %s', async (_label, token, member) => {
    const { service, proofModel } = makeHarness();

    const result = await service.provePasswordForEmailChange(
      token,
      member.toHexString(),
    );

    expect(result.purpose).toBe('email_change');
    expect(proofModel.rows).toEqual([
      expect.objectContaining({ purpose: 'email_change', method: 'password' }),
    ]);
  });

  it('refuses a password sign-in older than the freshness window', async () => {
    const { service, proofModel } = makeHarness();
    useTokens({
      'stale-a': passwordLogin(
        'pw-uid-a',
        EMAIL_A,
        CURRENT_PASSWORD_SIGN_IN_MAX_AGE_MS + 60_000,
      ),
    });

    const error = await refusal(
      service.provePasswordForEmailChange('stale-a', MEMBER_A.toHexString()),
    );

    expect(error.getStatus()).toBe(400);
    expect(error.getResponse()).toMatchObject({
      code: 'FRESH_PASSWORD_SIGN_IN_REQUIRED',
    });
    expect(proofModel.create).not.toHaveBeenCalled();
  });

  it('refuses a non-password sign-in and an invalid token', async () => {
    const { service, proofModel } = makeHarness();
    useTokens({
      google: {
        uid: 'google-uid-g',
        email: EMAIL_GOOGLE,
        auth_time: nowSeconds(),
        firebase: { sign_in_provider: 'google.com' },
      },
    });

    for (const token of ['google', 'forged']) {
      const error = await refusal(
        service.provePasswordForEmailChange(token, MEMBER_GOOGLE.toHexString()),
      );
      expect(error.getStatus()).toBe(400);
      expect(error.getResponse()).toMatchObject({
        code: 'FRESH_PASSWORD_SIGN_IN_REQUIRED',
      });
    }
    expect(proofModel.create).not.toHaveBeenCalled();
  });

  it("refuses another account's password", async () => {
    const { service, proofModel } = makeHarness();

    const error = await refusal(
      service.provePasswordForEmailChange('pw-b', MEMBER_A.toHexString()),
    );

    expect(error.getResponse()).toMatchObject({
      code: 'CURRENT_PASSWORD_MISMATCH',
    });
    expect(proofModel.create).not.toHaveBeenCalled();
  });

  it('refuses a password sign-in made before the last sign out everywhere, and a disabled account', async () => {
    const { service, byId } = makeHarness();
    byId(MEMBER_A)!.sessions_revoked_at = new Date((nowSeconds() + 2) * 1000);

    const error = await refusal(
      service.provePasswordForEmailChange('pw-a', MEMBER_A.toHexString()),
    );
    expect(error.getResponse()).toMatchObject({
      code: 'FRESH_PASSWORD_SIGN_IN_REQUIRED',
    });

    byId(MEMBER_B)!.disabled = true;
    await expect(
      service.provePasswordForEmailChange('pw-b', MEMBER_B.toHexString()),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });
});

describe('the email-change proof store and logs (#3664)', () => {
  it('stores email_change proofs made by an email code or a password', async () => {
    const Model = mongoose.model(
      'ReauthProofEmailChangeSpec',
      ReauthProofSchema,
    );
    for (const method of ['email_code', 'password']) {
      const doc = new Model({
        proof_hash: 'a'.repeat(64),
        user_id: MEMBER_A,
        purpose: 'email_change',
        method,
        subject_hash: 'b'.repeat(64),
        status: 'issued',
        issued_at: new Date(),
        expires_at: new Date(Date.now() + REAUTH_PROOF_TTL_MS),
      });
      await expect(doc.validate()).resolves.toBeUndefined();
    }
  });

  it('never logs a proof, a token or an email address', async () => {
    const lines: string[] = [];
    for (const level of ['log', 'warn', 'error', 'debug'] as const) {
      jest
        .spyOn(Logger.prototype, level)
        .mockImplementation((...args: unknown[]) => {
          lines.push(args.map(String).join(' '));
        });
    }
    const { service } = makeHarness();
    const code = await codeFor(service, EMAIL_A);
    const { reauth_proof } = await service.proveCurrentEmail(
      code,
      MEMBER_A.toHexString(),
    );
    const newCode = await codeFor(service, NEW_EMAIL);
    const attempts = [
      service.changeEmail({
        userId: MEMBER_B.toHexString(),
        tempToken: newCode,
        reauthProof: reauth_proof,
        firebaseIdToken: 'new-pw',
      }),
      service.changeEmail({
        userId: MEMBER_A.toHexString(),
        tempToken: newCode,
        reauthProof: 'x'.repeat(43),
        firebaseIdToken: 'forged-token-value',
      }),
      service.provePasswordForEmailChange(
        'forged-token-value',
        MEMBER_A.toHexString(),
      ),
    ];
    for (const attempt of attempts) {
      await attempt.catch(() => undefined);
    }

    expect(lines.length).toBeGreaterThan(0);
    const logged = lines.join('\n');
    for (const secret of [
      reauth_proof,
      code,
      newCode,
      EMAIL_A,
      EMAIL_B,
      NEW_EMAIL,
      'forged-token-value',
    ]) {
      expect(logged).not.toContain(secret);
    }
  });
});

describe('POST /auth/link/email-password stays add-only (#3664)', () => {
  it('still refuses to replace a verified email, so it is no way around the proof', async () => {
    const { service, claimVerifiedEmail, byId } = makeHarness();

    await expect(
      service.linkEmailPassword(
        'new-pw',
        MEMBER_A.toHexString(),
        await codeFor(service, NEW_EMAIL),
      ),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(claimVerifiedEmail).not.toHaveBeenCalled();
    expect(byId(MEMBER_A)?.email).toBe(EMAIL_A);
  });
});

describe('email-change routes: wiring and rate limits (#3664)', () => {
  const proto = AuthController.prototype as unknown as Record<
    string,
    (...args: unknown[]) => unknown
  >;
  const HANDLERS = [
    'proveCurrentEmail',
    'provePasswordForEmailChange',
    'changeEmail',
  ] as const;

  it.each(HANDLERS)(
    '%s runs Firebase auth, then Terms, then the rate limit',
    (handler) => {
      expect(Reflect.getMetadata(GUARDS_METADATA, proto[handler])).toEqual([
        FirebaseAuthGuard,
        TermsAcceptanceGuard,
        RateLimitGuard,
      ]);
    },
  );

  it.each(HANDLERS)(
    '%s allows 5 calls a minute per member, then answers 429',
    (handler) => {
      const max = 5;
      const guard = new RateLimitGuard(new Reflector());
      const context = (sub: string) =>
        ({
          switchToHttp: () => ({
            getRequest: () => ({
              route: { path: `/auth/${handler}` },
              headers: {},
              socket: { remoteAddress: '203.0.113.9' },
              user: { sub },
            }),
            getResponse: () => ({ setHeader: jest.fn() }),
          }),
          getHandler: () => proto[handler],
          getClass: () => AuthController,
        }) as unknown as ExecutionContext;

      expect(Reflect.getMetadata(RATE_LIMIT_KEY, proto[handler])).toMatchObject(
        { windowMs: 60_000, max, authenticatedPrincipal: { maxPerClient: 30 } },
      );
      for (let call = 0; call < max; call += 1) {
        expect(guard.canActivate(context(MEMBER_A.toHexString()))).toBe(true);
      }
      const limited = thrownBy(() =>
        guard.canActivate(context(MEMBER_A.toHexString())),
      );
      expect(limited).toBeInstanceOf(HttpException);
      expect((limited as HttpException).getStatus()).toBe(429);
      // Another member behind the same address keeps their own budget.
      expect(guard.canActivate(context(MEMBER_B.toHexString()))).toBe(true);
    },
  );

  function controllerWith(auth: Record<string, jest.Mock>) {
    const dispatch = jest.fn().mockResolvedValue({ status: 'sent' });
    const controller = new AuthController(
      auth as never,
      {} as never,
      {} as never,
      {} as never,
      { dispatch } as never,
      {} as never,
    );
    return { controller, dispatch };
  }

  it('step 1 routes pass the session subject and the body to the service', async () => {
    const proveCurrentEmail = jest.fn().mockResolvedValue({});
    const provePasswordForEmailChange = jest.fn().mockResolvedValue({});
    const { controller } = controllerWith({
      proveCurrentEmail,
      provePasswordForEmailChange,
    });
    const req = { user: { sub: MEMBER_A.toHexString() } } as never;

    await controller.proveCurrentEmail(req, { temp_token: 'otp-temp' });
    await controller.provePasswordForEmailChange(req, { idToken: 'pw-token' });

    expect(proveCurrentEmail).toHaveBeenCalledWith(
      'otp-temp',
      MEMBER_A.toHexString(),
    );
    expect(provePasswordForEmailChange).toHaveBeenCalledWith(
      'pw-token',
      MEMBER_A.toHexString(),
    );
  });

  it('step 3 passes the proof through and sends the email-changed alert, keyed without the address', async () => {
    const changeEmail = jest.fn().mockResolvedValue({ user: {} });
    const { controller, dispatch } = controllerWith({
      changeEmailKeepingThisSession: changeEmail,
    });

    await controller.changeEmail(
      { user: { sub: MEMBER_A.toHexString() } } as never,
      { reauth_proof: 'proof-value', temp_token: 'otp-temp', idToken: 'pw' },
    );

    expect(changeEmail).toHaveBeenCalledWith({
      userId: MEMBER_A.toHexString(),
      tempToken: 'otp-temp',
      reauthProof: 'proof-value',
      firebaseIdToken: 'pw',
    });
    expect(dispatch).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: MEMBER_A.toHexString(),
        event: 'security.email_changed',
      }),
    );
    expect(dispatch.mock.calls[0][0].occurrenceId).not.toContain('@');
    // #5722: the time goes out as one ISO instant, which the copy catalog
    // shows per locale on the Bangkok clock; never a pre-formatted UTC text.
    const sentAt = dispatch.mock.calls[0][0].vars.occurredAt as string;
    expect(sentAt).toBe(new Date(sentAt).toISOString());
  });

  it('step 3 answers without waiting for the email-changed alert, which still goes out (#5179)', async () => {
    // The change has already ended the other sessions, so every moment before
    // the answer reaches the device that made it is a moment its next request
    // can be refused.
    const changeEmail = jest.fn().mockResolvedValue({ user: { email: 'x' } });
    const { controller, dispatch } = controllerWith({
      changeEmailKeepingThisSession: changeEmail,
    });
    dispatch.mockReturnValue(new Promise(() => undefined)); // the mailer never answers
    let timer: NodeJS.Timeout | undefined;
    const gaveUp = new Promise<string>((resolve) => {
      timer = setTimeout(() => resolve('waited for the alert'), 100);
    });

    const outcome = await Promise.race([
      controller
        .changeEmail({ user: { sub: MEMBER_A.toHexString() } } as never, {
          reauth_proof: 'p',
          temp_token: 't',
        })
        .then(() => 'answered'),
      gaveUp,
    ]);
    clearTimeout(timer);

    expect(outcome).toBe('answered');
    expect(dispatch).toHaveBeenCalledTimes(1);
    expect(dispatch).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: MEMBER_A.toHexString(),
        event: 'security.email_changed',
      }),
    );
  });

  it('a failed alert does not fail a change that already landed, and a refused change sends none', async () => {
    const changeEmail = jest.fn().mockResolvedValue({ user: { email: 'x' } });
    const { controller, dispatch } = controllerWith({
      changeEmailKeepingThisSession: changeEmail,
    });
    dispatch.mockRejectedValue(new Error('mailer down'));
    const req = { user: { sub: MEMBER_A.toHexString() } } as never;
    const body = { reauth_proof: 'p', temp_token: 't' };

    await expect(controller.changeEmail(req, body)).resolves.toEqual({
      user: { email: 'x' },
    });

    dispatch.mockClear();
    changeEmail.mockRejectedValue(
      new BadRequestException({ code: 'CURRENT_EMAIL_PROOF_REQUIRED' }),
    );
    await expect(controller.changeEmail(req, body)).rejects.toBeInstanceOf(
      BadRequestException,
    );
    expect(dispatch).not.toHaveBeenCalled();
  });
});
