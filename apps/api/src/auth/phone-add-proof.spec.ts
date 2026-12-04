import 'reflect-metadata';

import { HttpException } from '@nestjs/common';
import { GUARDS_METADATA } from '@nestjs/common/constants';
import { JwtService } from '@nestjs/jwt';
import { Types } from 'mongoose';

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
  PHONE_ADD_LINKED_LOGIN_MIN_AGE_MS,
  PHONE_ADD_SIGN_IN_MAX_AGE_MS,
  PHONE_ADD_STEP_UP_ENABLED_ENV,
} from './auth.service';
import { FirebaseAuthGuard } from './firebase-auth.guard';
import { RATE_LIMIT_KEY, RateLimitGuard } from './rate-limit.guard';
import { ReauthProofService, hashReauthSubject } from './reauth-proof.service';
import { MongoReauthProofAdapter } from './reauth-proof.mongo.adapter';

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

/**
 * #3670 (D19): adding a first phone. Step 1 proves it is the member by how
 * they sign in and returns a single-use `phone_add` proof; POST /auth/firebase
 * spends it while PHONE_ADD_STEP_UP_ENABLED=1. Real AuthService and real
 * ReauthProofService over an in-memory proof model that evaluates its filters.
 */
const MEMBER_PW = new Types.ObjectId('64d0000000000000000000a1');
const MEMBER_LINE_PW = new Types.ObjectId('64d0000000000000000000b2');
const MEMBER_GOOGLE = new Types.ObjectId('64d0000000000000000000c3');
const MEMBER_FB = new Types.ObjectId('64d0000000000000000000d4');
const MEMBER_LINE_ONLY = new Types.ObjectId('64d0000000000000000000e5');
const MEMBER_CHANGED = new Types.ObjectId('64d0000000000000000000f6');
const MEMBER_WITH_PHONE = new Types.ObjectId('64d0000000000000000000a7');
const MEMBER_LINKED_GOOGLE = new Types.ObjectId('64d000000000000000000101');
const MEMBER_LINE_LINKED_FB = new Types.ObjectId('64d000000000000000000102');
const MEMBER_EMAIL_LINKED_FB = new Types.ObjectId('64d000000000000000000103');
const MEMBER_RETIRED = new Types.ObjectId('64d000000000000000000104');
const MEMBER_RETIRED_ONLY = new Types.ObjectId('64d000000000000000000105');
const MEMBER_PHONE_AND_EMAIL = new Types.ObjectId('64d000000000000000000106');

const EMAIL_PW = 'member.pw@gogocash.co';
const EMAIL_LINE = 'member.line@gogocash.co';
const GMAIL = 'member.g@gmail.com';
const NEW_ADDRESS = 'new.address@gogocash.co';
const EMAIL_FB_LINKED = 'fb.linked@gogocash.co';
const EMAIL_RETIRED = 'retired.member@gogocash.co';
const EMAIL_PHONE = 'phone.member@gogocash.co';
const PHONE_HELD = '+66811111111';
const PHONE_OTHER = '+66822222222';
const NEW_PHONE = '+66833333333';
const JWT_SECRET = 'phone-add-spec-secret';
const ONE_HOUR_MS = 60 * 60_000;
const SEVEN_DAYS_MS = 7 * 24 * 60 * 60_000;
const EIGHT_DAYS_MS = 8 * 24 * 60 * 60_000;

type Member = {
  _id: Types.ObjectId;
  id_firebase: string;
  provider?: string;
  email?: string;
  email_verified?: boolean;
  email_linked_at?: Date;
  id_password?: string;
  id_google?: string;
  id_facebook?: string;
  retired_password_uids?: string[];
  verified_phone_e164?: string;
  mobile?: string;
  sessions_revoked_at?: Date;
};

function makeHarness() {
  const members: Member[] = [
    // Registered with email + password: id_firebase IS the password login.
    {
      _id: MEMBER_PW,
      id_firebase: 'pw-main',
      provider: 'password',
      email: EMAIL_PW,
      email_verified: true,
    },
    // LINE sign-up that linked email + password from Profile.
    {
      _id: MEMBER_LINE_PW,
      id_firebase: 'line_b',
      provider: 'line',
      email: EMAIL_LINE,
      email_verified: true,
      id_password: 'pw-linked',
    },
    // Google sign-up with its verified Gmail.
    {
      _id: MEMBER_GOOGLE,
      id_firebase: 'google-main',
      provider: 'google.com',
      email: GMAIL,
      email_verified: true,
    },
    // Facebook sign-up with no email.
    { _id: MEMBER_FB, id_firebase: 'fb-main', provider: 'facebook.com' },
    // LINE only: no email, no phone, no password.
    { _id: MEMBER_LINE_ONLY, id_firebase: 'line_e', provider: 'line' },
    // Password sign-up after an email change: the new address is id_password.
    {
      _id: MEMBER_CHANGED,
      id_firebase: 'pw-old',
      provider: 'password',
      email: NEW_ADDRESS,
      email_verified: true,
      id_password: 'pw-new',
    },
    // Already has a verified phone.
    {
      _id: MEMBER_WITH_PHONE,
      id_firebase: 'line_g',
      provider: 'line',
      verified_phone_e164: PHONE_HELD,
      mobile: PHONE_HELD,
    },
    // LINE sign-up that linked a Google login from Profile: no email, no password.
    {
      _id: MEMBER_LINKED_GOOGLE,
      id_firebase: 'line_h',
      provider: 'line',
      id_google: 'google-linked',
    },
    // LINE sign-up that linked a Facebook login from Profile: no email.
    {
      _id: MEMBER_LINE_LINKED_FB,
      id_firebase: 'line_i',
      provider: 'line',
      id_facebook: 'fb-linked-line',
    },
    // Email and password sign-up that linked a Facebook login from Profile.
    {
      _id: MEMBER_EMAIL_LINKED_FB,
      id_firebase: 'pw-fbl',
      provider: 'password',
      email: EMAIL_FB_LINKED,
      email_verified: true,
      id_facebook: 'fb-linked-email',
    },
    // Password sign-up whose login an email change retired (#4400), with no
    // password linked since.
    {
      _id: MEMBER_RETIRED,
      id_firebase: 'pw-retired',
      provider: 'password',
      email: EMAIL_RETIRED,
      email_verified: true,
      retired_password_uids: ['pw-retired'],
    },
    // The same, with no verified email: its only login is retired.
    {
      _id: MEMBER_RETIRED_ONLY,
      id_firebase: 'pw-retired-only',
      provider: 'password',
      retired_password_uids: ['pw-retired-only'],
    },
    // Has a verified email and a verified phone, so it can prove itself.
    {
      _id: MEMBER_PHONE_AND_EMAIL,
      id_firebase: 'pw-phone',
      provider: 'password',
      email: EMAIL_PHONE,
      email_verified: true,
      verified_phone_e164: PHONE_OTHER,
      mobile: PHONE_OTHER,
    },
  ];
  const byId = (id: Types.ObjectId) =>
    members.find((member) => member._id.equals(id));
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
  const claimVerifiedPhone = jest.fn(
    async (id: Types.ObjectId, phone: string) => {
      const member = byId(id);
      if (!member) return null;
      member.verified_phone_e164 = phone;
      member.mobile = phone;
      return member;
    },
  );
  const proofModel = makeProofModel();
  const proofs = new ReauthProofService(
    new MongoReauthProofAdapter(proofModel as never),
  );
  const config = { get: jest.fn(() => JWT_SECRET) };
  const unused = {} as never;
  const service = new AuthService(
    config as never,
    { findOne, claimVerifiedPhone } as never,
    new JwtService({}),
    unused,
    unused,
    unused,
    unused,
    unused,
    unused,
    undefined,
    proofs,
  );
  return { service, byId, claimVerifiedPhone, proofModel };
}

/** A Firebase sign-in with `provider`, made `ageMs` ago. */
function signIn(uid: string, provider: string, ageMs = 0) {
  return {
    uid,
    auth_time: Math.floor((Date.now() - ageMs) / 1000),
    firebase: { sign_in_provider: provider },
  };
}

let previousSwitch: string | undefined;

beforeEach(() => {
  jest.useRealTimers();
  verifyIdTokenMock.mockReset();
  useTokens({
    'pw-main': signIn('pw-main', 'password'),
    'pw-linked': signIn('pw-linked', 'password'),
    'pw-old': signIn('pw-old', 'password'),
    'pw-new': signIn('pw-new', 'password'),
    'google-main': signIn('google-main', 'google.com'),
    'fb-main': signIn('fb-main', 'facebook.com'),
    'google-linked': signIn('google-linked', 'google.com'),
    'fb-stranger': signIn('fb-stranger', 'facebook.com'),
    'fb-linked-line': signIn('fb-linked-line', 'facebook.com'),
    'fb-linked-email': signIn('fb-linked-email', 'facebook.com'),
    'fb-same-uid': signIn('google-main', 'facebook.com'),
    'pw-retired': signIn('pw-retired', 'password'),
    'pw-retired-only': signIn('pw-retired-only', 'password'),
    'pw-phone': signIn('pw-phone', 'password'),
    'pw-fb-linked': signIn('pw-fb-linked', 'password'),
    'pw-stale': signIn(
      'pw-main',
      'password',
      PHONE_ADD_SIGN_IN_MAX_AGE_MS + 60_000,
    ),
    'new-number': {
      uid: `phone-uid-${NEW_PHONE}`,
      phone_number: NEW_PHONE,
      auth_time: Math.floor(Date.now() / 1000),
      firebase: { sign_in_provider: 'phone' },
    },
    'held-number': {
      uid: `phone-uid-${PHONE_HELD}`,
      phone_number: PHONE_HELD,
      auth_time: Math.floor(Date.now() / 1000),
      firebase: { sign_in_provider: 'phone' },
    },
  });
  previousSwitch = process.env[PHONE_ADD_STEP_UP_ENABLED_ENV];
  process.env[PHONE_ADD_STEP_UP_ENABLED_ENV] = '1';
});

afterEach(() => {
  // The worker process is shared by every spec file under --maxWorkers=1.
  if (previousSwitch === undefined) {
    delete process.env[PHONE_ADD_STEP_UP_ENABLED_ENV];
  } else {
    process.env[PHONE_ADD_STEP_UP_ENABLED_ENV] = previousSwitch;
  }
  jest.useRealTimers();
});

describe('POST /auth/firebase: a first phone needs a fresh proof while the switch is on (#3670)', () => {
  it('refuses a first phone without a proof and adds nothing', async () => {
    const { service, claimVerifiedPhone } = makeHarness();

    const error = await refusal(
      service.verifyPhone('new-number', MEMBER_PW.toHexString()),
    );

    expect(error.getStatus()).toBe(400);
    expect(error.getResponse()).toMatchObject({
      code: 'ADD_PHONE_PROOF_REQUIRED',
    });
    expect(claimVerifiedPhone).not.toHaveBeenCalled();
  });

  it('tells a member with no way to prove it is them to contact support (SUPPORT_REQUIRED, D19 fallback)', async () => {
    const { service, claimVerifiedPhone } = makeHarness();

    const error = await refusal(
      service.verifyPhone('new-number', MEMBER_LINE_ONLY.toHexString()),
    );

    expect(error.getResponse()).toMatchObject({ code: 'SUPPORT_REQUIRED' });
    expect(claimVerifiedPhone).not.toHaveBeenCalled();
  });

  it('adds the phone with a proof from step 1, and spends the proof', async () => {
    const { service, byId, proofModel } = makeHarness();
    const { reauth_proof } = await service.proveForPhoneAdd({
      userId: MEMBER_PW.toHexString(),
      firebaseIdToken: 'pw-main',
    });

    await expect(
      service.verifyPhone('new-number', MEMBER_PW.toHexString(), reauth_proof),
    ).resolves.toMatchObject({ user: { verified_phone_e164: NEW_PHONE } });
    expect(byId(MEMBER_PW)?.verified_phone_e164).toBe(NEW_PHONE);
    expect(proofModel.rows[0]).toMatchObject({
      purpose: 'phone_add',
      status: 'consumed',
    });
  });

  it("refuses another purpose's proof and another member's proof", async () => {
    const { service, claimVerifiedPhone } = makeHarness();
    const emailChange = await service.proveCurrentEmail(
      await codeFor(service, EMAIL_PW),
      MEMBER_PW.toHexString(),
    );
    const someoneElse = await service.proveForPhoneAdd({
      userId: MEMBER_GOOGLE.toHexString(),
      tempToken: await codeFor(service, GMAIL),
    });

    for (const proof of [emailChange.reauth_proof, someoneElse.reauth_proof]) {
      const error = await refusal(
        service.verifyPhone('new-number', MEMBER_PW.toHexString(), proof),
      );
      expect(error.getResponse()).toMatchObject({
        code: 'ADD_PHONE_PROOF_REQUIRED',
      });
    }
    expect(claimVerifiedPhone).not.toHaveBeenCalled();
  });

  it('refuses a proof issued before the last sign out everywhere', async () => {
    const { service, byId, claimVerifiedPhone } = makeHarness();
    const { reauth_proof } = await service.proveForPhoneAdd({
      userId: MEMBER_PW.toHexString(),
      firebaseIdToken: 'pw-main',
    });
    const member = byId(MEMBER_PW);
    if (member) member.sessions_revoked_at = new Date(Date.now() + 1_000);

    const error = await refusal(
      service.verifyPhone('new-number', MEMBER_PW.toHexString(), reauth_proof),
    );

    expect(error.getResponse()).toMatchObject({
      code: 'ADD_PHONE_PROOF_REQUIRED',
    });
    expect(claimVerifiedPhone).not.toHaveBeenCalled();
  });

  it('PIN: with the switch off (unset, 0, true or padded), a first phone needs no proof, as today', async () => {
    for (const value of [undefined, '0', 'true', ' 1 ']) {
      if (value === undefined)
        delete process.env[PHONE_ADD_STEP_UP_ENABLED_ENV];
      else process.env[PHONE_ADD_STEP_UP_ENABLED_ENV] = value;
      const { service, byId } = makeHarness();

      await service.verifyPhone('new-number', MEMBER_PW.toHexString());

      expect(byId(MEMBER_PW)?.verified_phone_e164).toBe(NEW_PHONE);
    }
  });

  it('PIN: replacing a verified phone still needs the #3665 proof', async () => {
    const { service, claimVerifiedPhone } = makeHarness();

    const error = await refusal(
      service.verifyPhone('new-number', MEMBER_WITH_PHONE.toHexString()),
    );

    expect(error.getResponse()).toMatchObject({
      code: 'CURRENT_PHONE_PROOF_REQUIRED',
    });
    expect(claimVerifiedPhone).not.toHaveBeenCalled();
  });

  it('lets a member confirm the number already on the account with no proof, switch on', async () => {
    const { service, claimVerifiedPhone } = makeHarness();

    const result = await service.verifyPhone(
      'held-number',
      MEMBER_WITH_PHONE.toHexString(),
    );

    expect(result.user).toMatchObject({ verified_phone_e164: PHONE_HELD });
    expect(claimVerifiedPhone).toHaveBeenCalledTimes(1);
    expect(claimVerifiedPhone.mock.calls[0][1]).toBe(PHONE_HELD);
  });

  it('replacing a verified phone needs the #3665 proof, so a phone_add proof is refused', async () => {
    const { service, claimVerifiedPhone } = makeHarness();
    const { reauth_proof } = await service.proveForPhoneAdd({
      userId: MEMBER_PHONE_AND_EMAIL.toHexString(),
      firebaseIdToken: 'pw-phone',
    });

    const error = await refusal(
      service.verifyPhone(
        'new-number',
        MEMBER_PHONE_AND_EMAIL.toHexString(),
        reauth_proof,
      ),
    );

    expect(error.getResponse()).toMatchObject({
      code: 'CURRENT_PHONE_PROOF_REQUIRED',
    });
    expect(claimVerifiedPhone).not.toHaveBeenCalled();
  });
});

describe('POST /auth/reauth/add-phone: prove it is you by how you sign in (#3670)', () => {
  it.each([
    ['a password sign-up, with its password', MEMBER_PW, 'pw-main', 'password'],
    [
      'a LINE member, with the password linked from Profile',
      MEMBER_LINE_PW,
      'pw-linked',
      'password',
    ],
    [
      'a Facebook member, with a fresh Facebook sign-in',
      MEMBER_FB,
      'fb-main',
      'facebook',
    ],
  ] as const)(
    'issues a single-use phone_add proof to %s',
    async (_who, member, token, method) => {
      const { service, proofModel } = makeHarness();

      const result = await service.proveForPhoneAdd({
        userId: member.toHexString(),
        firebaseIdToken: token,
      });

      expect(result).toMatchObject({
        purpose: 'phone_add',
        reauth_proof: expect.any(String),
        expires_at: expect.any(String),
      });
      expect(proofModel.rows).toHaveLength(1);
      expect(proofModel.rows[0]).toMatchObject({
        purpose: 'phone_add',
        method,
        status: 'issued',
        subject_hash: hashReauthSubject(member.toHexString()),
      });
    },
  );

  it('accepts a fresh sign-in through the main Facebook login (id_firebase), end to end', async () => {
    const { service, byId } = makeHarness();
    const { reauth_proof } = await service.proveForPhoneAdd({
      userId: MEMBER_FB.toHexString(),
      firebaseIdToken: 'fb-main',
    });

    await expect(
      service.verifyPhone('new-number', MEMBER_FB.toHexString(), reauth_proof),
    ).resolves.toMatchObject({ user: { verified_phone_e164: NEW_PHONE } });
    expect(byId(MEMBER_FB)?.verified_phone_e164).toBe(NEW_PHONE);
  });

  it("issues one for a code to the account's verified email (a Google member's Gmail too)", async () => {
    const { service, proofModel } = makeHarness();

    await service.proveForPhoneAdd({
      userId: MEMBER_GOOGLE.toHexString(),
      tempToken: await codeFor(service, GMAIL),
    });

    expect(proofModel.rows[0]).toMatchObject({
      purpose: 'phone_add',
      method: 'email_code',
    });
  });

  it('refuses a stale sign-in, a phone sign-in, and an invalid token', async () => {
    const { service, proofModel } = makeHarness();

    for (const token of ['pw-stale', 'new-number', 'not-a-token']) {
      const error = await refusal(
        service.proveForPhoneAdd({
          userId: MEMBER_PW.toHexString(),
          firebaseIdToken: token,
        }),
      );
      expect(error.getResponse()).toMatchObject({
        code: 'FRESH_SIGN_IN_REQUIRED',
      });
    }
    expect(proofModel.rows).toHaveLength(0);
  });

  it("refuses a login that is not this account's, including the old password login of a changed email", async () => {
    const { service, proofModel } = makeHarness();

    for (const [member, token] of [
      [MEMBER_LINE_PW, 'pw-main'],
      [MEMBER_CHANGED, 'pw-old'],
    ] as const) {
      const error = await refusal(
        service.proveForPhoneAdd({
          userId: member.toHexString(),
          firebaseIdToken: token,
        }),
      );
      expect(error.getResponse()).toMatchObject({ code: 'SIGN_IN_MISMATCH' });
    }
    expect(proofModel.rows).toHaveLength(0);
    await expect(
      service.proveForPhoneAdd({
        userId: MEMBER_CHANGED.toHexString(),
        firebaseIdToken: 'pw-new',
      }),
    ).resolves.toMatchObject({ purpose: 'phone_add' });
  });

  it('refuses a Google sign-in even for the main login, and says to use the code sent to the verified email', async () => {
    const { service, proofModel } = makeHarness();

    const error = await refusal(
      service.proveForPhoneAdd({
        userId: MEMBER_GOOGLE.toHexString(),
        firebaseIdToken: 'google-main',
      }),
    );

    expect(error.getResponse()).toMatchObject({ code: 'USE_EMAIL_CODE' });
    expect((error.getResponse() as { message: string }).message).toMatch(
      /code sent to your verified email/,
    );
    expect(proofModel.rows).toHaveLength(0);
  });

  it("refuses a Google login linked from Profile, which is not the account's main login", async () => {
    const { service, proofModel } = makeHarness();

    const error = await refusal(
      service.proveForPhoneAdd({
        userId: MEMBER_LINKED_GOOGLE.toHexString(),
        firebaseIdToken: 'google-linked',
      }),
    );

    expect(error.getResponse()).toMatchObject({ code: 'SUPPORT_REQUIRED' });
    expect(proofModel.rows).toHaveLength(0);
  });

  it.each([
    [
      'a LINE member with no email',
      MEMBER_LINE_LINKED_FB,
      'fb-linked-line',
      'SUPPORT_REQUIRED',
    ],
    [
      'a member with a verified email',
      MEMBER_EMAIL_LINKED_FB,
      'fb-linked-email',
      'SIGN_IN_MISMATCH',
    ],
  ] as const)(
    'refuses a Facebook login linked from Profile (%s)',
    async (_who, member, token, code) => {
      const { service, proofModel } = makeHarness();

      const error = await refusal(
        service.proveForPhoneAdd({
          userId: member.toHexString(),
          firebaseIdToken: token,
        }),
      );

      expect(error.getResponse()).toMatchObject({ code });
      expect(proofModel.rows).toHaveLength(0);
    },
  );

  it("refuses a stranger's fresh Facebook sign-in for a member whose main login is Facebook", async () => {
    const { service, proofModel } = makeHarness();

    const error = await refusal(
      service.proveForPhoneAdd({
        userId: MEMBER_FB.toHexString(),
        firebaseIdToken: 'fb-stranger',
      }),
    );

    expect(error.getResponse()).toMatchObject({ code: 'SIGN_IN_MISMATCH' });
    expect(proofModel.rows).toHaveLength(0);
  });

  it('refuses a Facebook sign-in that shares the uid of an account created with Google', async () => {
    const { service, proofModel } = makeHarness();

    const error = await refusal(
      service.proveForPhoneAdd({
        userId: MEMBER_GOOGLE.toHexString(),
        firebaseIdToken: 'fb-same-uid',
      }),
    );

    expect(error.getResponse()).toMatchObject({ code: 'SIGN_IN_MISMATCH' });
    expect(proofModel.rows).toHaveLength(0);
  });

  it.each([
    [
      'the old password login of a changed email, with a verified email',
      MEMBER_RETIRED,
      'pw-retired',
      'SIGN_IN_MISMATCH',
    ],
    [
      'a retired password login, with no verified email',
      MEMBER_RETIRED_ONLY,
      'pw-retired-only',
      'SUPPORT_REQUIRED',
    ],
  ] as const)(
    'a retired password login never proves a phone add (%s)',
    async (_who, member, token, code) => {
      const { service, proofModel } = makeHarness();

      const error = await refusal(
        service.proveForPhoneAdd({
          userId: member.toHexString(),
          firebaseIdToken: token,
        }),
      );

      expect(error.getResponse()).toMatchObject({ code });
      expect(proofModel.rows).toHaveLength(0);
    },
  );

  it('refuses a code to another address, a forged code, and the email route for a member with no verified email', async () => {
    const { service } = makeHarness();

    const other = await refusal(
      service.proveForPhoneAdd({
        userId: MEMBER_PW.toHexString(),
        tempToken: await codeFor(service, 'someone.else@gogocash.co'),
      }),
    );
    expect(other.getResponse()).toMatchObject({
      code: 'CURRENT_EMAIL_MISMATCH',
    });

    const forged = await refusal(
      service.proveForPhoneAdd({
        userId: MEMBER_PW.toHexString(),
        tempToken: 'forged',
      }),
    );
    expect(forged.getResponse()).toMatchObject({
      code: 'FRESH_EMAIL_CODE_REQUIRED',
    });

    const noEmail = await refusal(
      service.proveForPhoneAdd({
        userId: MEMBER_FB.toHexString(),
        tempToken: await codeFor(service, 'fb.person@gogocash.co'),
      }),
    );
    expect(noEmail.getResponse()).toMatchObject({ code: 'NO_CURRENT_EMAIL' });
  });

  it('tells a LINE-only member to contact support and stores nothing (SUPPORT_REQUIRED, D19 fallback)', async () => {
    const { service, proofModel } = makeHarness();

    const error = await refusal(
      service.proveForPhoneAdd({
        userId: MEMBER_LINE_ONLY.toHexString(),
        firebaseIdToken: 'pw-main',
      }),
    );

    expect(error.getResponse()).toMatchObject({ code: 'SUPPORT_REQUIRED' });
    expect(proofModel.rows).toHaveLength(0);
  });

  it('asks for exactly one way to prove it', async () => {
    const { service } = makeHarness();

    for (const input of [
      {},
      { firebaseIdToken: 'pw-main', tempToken: 'otp-temp' },
      { firebaseIdToken: '  ', tempToken: '' },
    ]) {
      const error = await refusal(
        service.proveForPhoneAdd({ userId: MEMBER_PW.toHexString(), ...input }),
      );
      expect(error.getResponse()).toMatchObject({
        code: 'PROOF_METHOD_REQUIRED',
      });
    }
  });

  it('refuses a sign-in or a code made before the last sign out everywhere', async () => {
    const { service, byId } = makeHarness();
    const code = await codeFor(service, EMAIL_PW);
    const member = byId(MEMBER_PW);
    if (member) member.sessions_revoked_at = new Date(Date.now() + 5_000);

    const signInError = await refusal(
      service.proveForPhoneAdd({
        userId: MEMBER_PW.toHexString(),
        firebaseIdToken: 'pw-main',
      }),
    );
    expect(signInError.getResponse()).toMatchObject({
      code: 'FRESH_SIGN_IN_REQUIRED',
    });
    const codeError = await refusal(
      service.proveForPhoneAdd({
        userId: MEMBER_PW.toHexString(),
        tempToken: code,
      }),
    );
    expect(codeError.getResponse()).toMatchObject({
      code: 'FRESH_EMAIL_CODE_REQUIRED',
    });
  });
});

describe('POST /auth/reauth/add-phone: a login the session attached counts after 7 days (#3670, option A)', () => {
  it('refuses an email linked 1 hour ago when it is the only method, and says to contact support', async () => {
    const { service, byId, proofModel } = makeHarness();
    const member = byId(MEMBER_GOOGLE);
    if (member) member.email_linked_at = new Date(Date.now() - ONE_HOUR_MS);

    const error = await refusal(
      service.proveForPhoneAdd({
        userId: MEMBER_GOOGLE.toHexString(),
        tempToken: await codeFor(service, GMAIL),
      }),
    );

    expect(error.getResponse()).toMatchObject({ code: 'SUPPORT_REQUIRED' });
    expect(proofModel.rows).toHaveLength(0);
  });

  it('accepts the same email once it is 8 days old', async () => {
    const { service, byId, proofModel } = makeHarness();
    const member = byId(MEMBER_GOOGLE);
    if (member) member.email_linked_at = new Date(Date.now() - EIGHT_DAYS_MS);

    await service.proveForPhoneAdd({
      userId: MEMBER_GOOGLE.toHexString(),
      tempToken: await codeFor(service, GMAIL),
    });

    expect(proofModel.rows[0]).toMatchObject({
      purpose: 'phone_add',
      method: 'email_code',
    });
  });

  it('accepts the email at exactly 7 days (the minimum age is inclusive)', async () => {
    expect(PHONE_ADD_LINKED_LOGIN_MIN_AGE_MS).toBe(SEVEN_DAYS_MS);
    const { service, byId, proofModel } = makeHarness();
    const now = new Date();
    const member = byId(MEMBER_GOOGLE);
    if (member)
      member.email_linked_at = new Date(now.getTime() - SEVEN_DAYS_MS);

    await service.proveForPhoneAdd(
      {
        userId: MEMBER_GOOGLE.toHexString(),
        tempToken: await codeFor(service, GMAIL),
      },
      now,
    );

    expect(proofModel.rows[0]).toMatchObject({
      purpose: 'phone_add',
      method: 'email_code',
    });
  });

  it('refuses a password login linked 1 hour ago when it is the only method, and says to contact support', async () => {
    const { service, byId, proofModel } = makeHarness();
    const member = byId(MEMBER_LINE_PW);
    if (member) member.email_linked_at = new Date(Date.now() - ONE_HOUR_MS);

    const error = await refusal(
      service.proveForPhoneAdd({
        userId: MEMBER_LINE_PW.toHexString(),
        firebaseIdToken: 'pw-linked',
      }),
    );

    expect(error.getResponse()).toMatchObject({ code: 'SUPPORT_REQUIRED' });
    expect(proofModel.rows).toHaveLength(0);
  });

  it('accepts a fresh sign-in through that password login once it is 8 days old', async () => {
    const { service, byId, proofModel } = makeHarness();
    const member = byId(MEMBER_LINE_PW);
    if (member) member.email_linked_at = new Date(Date.now() - EIGHT_DAYS_MS);

    await service.proveForPhoneAdd({
      userId: MEMBER_LINE_PW.toHexString(),
      firebaseIdToken: 'pw-linked',
    });

    expect(proofModel.rows[0]).toMatchObject({
      purpose: 'phone_add',
      method: 'password',
    });
  });

  it("does not hold back a sign-up's own password login, even with an email linked 1 hour ago", async () => {
    const { service, byId, proofModel } = makeHarness();
    const member = byId(MEMBER_PW);
    if (member) member.email_linked_at = new Date(Date.now() - ONE_HOUR_MS);

    await service.proveForPhoneAdd({
      userId: MEMBER_PW.toHexString(),
      firebaseIdToken: 'pw-main',
    });

    expect(proofModel.rows[0]).toMatchObject({
      purpose: 'phone_add',
      method: 'password',
    });
  });

  it('refuses a password the session linked to a sign-up account 1 hour ago, and says to contact support', async () => {
    const { service, byId, proofModel } = makeHarness();
    const member = byId(MEMBER_PW);
    if (member) {
      member.id_password = 'pw-new';
      member.email_linked_at = new Date(Date.now() - ONE_HOUR_MS);
    }

    const error = await refusal(
      service.proveForPhoneAdd({
        userId: MEMBER_PW.toHexString(),
        firebaseIdToken: 'pw-new',
      }),
    );

    expect(error.getResponse()).toMatchObject({ code: 'SUPPORT_REQUIRED' });
    expect(proofModel.rows).toHaveLength(0);
  });

  it('accepts a fresh sign-in through a password the session linked to a sign-up account once it is 8 days old', async () => {
    const { service, byId, proofModel } = makeHarness();
    const member = byId(MEMBER_PW);
    if (member) {
      member.id_password = 'pw-new';
      member.email_linked_at = new Date(Date.now() - EIGHT_DAYS_MS);
    }

    await service.proveForPhoneAdd({
      userId: MEMBER_PW.toHexString(),
      firebaseIdToken: 'pw-new',
    });

    expect(proofModel.rows[0]).toMatchObject({
      purpose: 'phone_add',
      method: 'password',
    });
  });

  it('refuses a fresh password sign-in through a login linked 1 hour ago when the main login is Facebook', async () => {
    const { service, byId, proofModel } = makeHarness();
    const member = byId(MEMBER_FB);
    if (member) {
      member.id_password = 'pw-fb-linked';
      member.email_linked_at = new Date(Date.now() - ONE_HOUR_MS);
    }

    const error = await refusal(
      service.proveForPhoneAdd({
        userId: MEMBER_FB.toHexString(),
        firebaseIdToken: 'pw-fb-linked',
      }),
    );

    expect(error.getResponse()).toMatchObject({
      code: 'PROOF_METHOD_NOT_AVAILABLE',
    });
    expect(proofModel.rows).toHaveLength(0);
  });

  it('refuses a code to an email linked 1 hour ago when the main login is Facebook', async () => {
    const { service, byId, proofModel } = makeHarness();
    const member = byId(MEMBER_FB);
    if (member) {
      member.email = 'fb.person@gogocash.co';
      member.email_verified = true;
      member.email_linked_at = new Date(Date.now() - ONE_HOUR_MS);
    }

    const error = await refusal(
      service.proveForPhoneAdd({
        userId: MEMBER_FB.toHexString(),
        tempToken: await codeFor(service, 'fb.person@gogocash.co'),
      }),
    );

    expect(error.getResponse()).toMatchObject({
      code: 'PROOF_METHOD_NOT_AVAILABLE',
    });
    expect(proofModel.rows).toHaveLength(0);
  });
});

describe('POST /auth/reauth/add-phone: wiring and rate limit (#3670)', () => {
  const proto = AuthController.prototype as unknown as Record<
    string,
    (...args: unknown[]) => unknown
  >;

  it('runs Firebase auth, then Terms, then 5 a minute per member (30 per client)', () => {
    expect(
      Reflect.getMetadata(GUARDS_METADATA, proto.proveForPhoneAdd),
    ).toEqual([FirebaseAuthGuard, TermsAcceptanceGuard, RateLimitGuard]);
    expect(
      Reflect.getMetadata(RATE_LIMIT_KEY, proto.proveForPhoneAdd),
    ).toMatchObject({
      windowMs: 60_000,
      max: 5,
      authenticatedPrincipal: { maxPerClient: 30 },
    });
  });

  it('passes the session subject and the body to the service', async () => {
    const proveForPhoneAdd = jest.fn().mockResolvedValue({});
    const controller = new AuthController(
      { proveForPhoneAdd } as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
    );

    await controller.proveForPhoneAdd(
      { user: { sub: MEMBER_PW.toHexString() } } as never,
      { idToken: 'pw-main' },
    );

    expect(proveForPhoneAdd).toHaveBeenCalledWith({
      userId: MEMBER_PW.toHexString(),
      tempToken: undefined,
      firebaseIdToken: 'pw-main',
    });
  });
});
