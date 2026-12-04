import 'reflect-metadata';

import { HttpException } from '@nestjs/common';
import { GUARDS_METADATA } from '@nestjs/common/constants';
import { JwtService } from '@nestjs/jwt';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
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
  ADD_SIGN_IN_STEP_UP_ENABLED_ENV,
  AuthService,
  PHONE_ADD_SIGN_IN_MAX_AGE_MS,
  PHONE_ADD_STEP_UP_ENABLED_ENV,
} from './auth.service';
import {
  LinkLineDto,
  MiniPaySiweLinkDto,
  ProveForSignInAddDto,
  TelegramAuthDto,
} from './dto/auth.dto';
import { FirebaseAuthGuard } from './firebase-auth.guard';
import { RATE_LIMIT_KEY, RateLimitGuard } from './rate-limit.guard';
import { ReauthProofService, hashReauthSubject } from './reauth-proof.service';
import { MongoReauthProofAdapter } from './reauth-proof.mongo.adapter';
import { ADD_SIGN_IN_PURPOSES } from './schemas/reauth-proof.schema';

type Row = Record<string, unknown>;
type AddPurpose = (typeof ADD_SIGN_IN_PURPOSES)[number];

function asTime(value: unknown): number | undefined {
  return value instanceof Date ? value.getTime() : undefined;
}

/** Evaluates a consume filter the way Mongo would, for the fields it uses. */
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

function restore(name: string, value: string | undefined) {
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
}

const oid = (suffix: string) => new Types.ObjectId(suffix.padStart(24, '0'));

/**
 * #4417: one "prove it's you" rule for every add route. Step 1 (POST
 * /auth/reauth/add-sign-in) issues a single-use proof for one route, named by
 * `purpose`; that route spends it while ADD_SIGN_IN_STEP_UP_ENABLED=1. Real
 * AuthService and real ReauthProofService over an in-memory proof model that
 * evaluates its filters.
 */
const MEMBER_PW = oid('a1');
const MEMBER_GOOGLE = oid('a2');
const MEMBER_FB = oid('a3');
const MEMBER_LINE_ONLY = oid('a4');
const MEMBER_PHONE = oid('a5');
const MEMBER_LINE_PHONE = oid('a6');
const MEMBER_LINKED_GOOGLE = oid('a7');
const MEMBER_LINE_PW = oid('a8');
const MEMBER_FB_EMAIL = oid('a9');
const MEMBER_PW_FB = oid('b1');

const EMAIL_PW = 'step.pw@gogocash.co';
const GMAIL = 'step.g@gmail.com';
const EMAIL_LINE_PHONE = 'step.linephone@gogocash.co';
const EMAIL_LINE_PW = 'step.linepw@gogocash.co';
const EMAIL_FB = 'step.fb@gogocash.co';
const EMAIL_PW_FB = 'step.pwfb@gogocash.co';
const NEW_EMAIL = 'step.new@gogocash.co';
const PHONE_MAIN = '+66844444444';
const PHONE_LINKED = '+66855555555';
const PHONE_OTHER = '+66866666666';
const NEW_PHONE = '+66877777777';
const JWT_SECRET = 'add-sign-in-spec-secret';
const ONE_HOUR_MS = 60 * 60_000;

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
  firebase_phone_uids?: string[];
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
    // Phone sign-up: id_firebase IS the phone login for PHONE_MAIN.
    {
      _id: MEMBER_PHONE,
      id_firebase: 'phone-main',
      provider: 'phone',
      verified_phone_e164: PHONE_MAIN,
      mobile: PHONE_MAIN,
    },
    // LINE sign-up that added a phone from Profile, with a verified email.
    {
      _id: MEMBER_LINE_PHONE,
      id_firebase: 'line_p',
      provider: 'line',
      email: EMAIL_LINE_PHONE,
      email_verified: true,
      verified_phone_e164: PHONE_LINKED,
      mobile: PHONE_LINKED,
      firebase_phone_uids: ['phone-linked'],
    },
    // LINE sign-up that linked a Google login from Profile: no email, no password.
    {
      _id: MEMBER_LINKED_GOOGLE,
      id_firebase: 'line_h',
      provider: 'line',
      id_google: 'google-linked',
    },
    // LINE sign-up that linked email + password from Profile.
    {
      _id: MEMBER_LINE_PW,
      id_firebase: 'line_b',
      provider: 'line',
      email: EMAIL_LINE_PW,
      email_verified: true,
      id_password: 'pw-linked',
    },
    // Facebook sign-up with a verified email.
    {
      _id: MEMBER_FB_EMAIL,
      id_firebase: 'fb-email-main',
      provider: 'facebook.com',
      email: EMAIL_FB,
      email_verified: true,
    },
    // Password sign-up that linked a Facebook login from Profile.
    {
      _id: MEMBER_PW_FB,
      id_firebase: 'pw-fbl',
      provider: 'password',
      email: EMAIL_PW_FB,
      email_verified: true,
      id_facebook: 'fb-linked',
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
  // Mirrors UserService.claimVerifiedEmail: every link stamps email_linked_at (#3670).
  const claimVerifiedEmail = jest.fn(
    async (id: Types.ObjectId, email: string, passwordUid?: string) => {
      const member = byId(id);
      if (!member) return null;
      member.email = email;
      member.email_verified = true;
      member.email_linked_at = new Date();
      if (passwordUid) member.id_password = passwordUid;
      return member;
    },
  );
  const claimSocialIdentity = jest.fn(
    async (id: Types.ObjectId, field: string, value: string) => {
      const member = byId(id);
      if (!member) return null;
      (member as unknown as Row)[field] = value;
      return member;
    },
  );
  // Another account already signs in with 'fb-held'.
  const firebaseLoginHeldByAnotherAccount = jest.fn(
    async (_id: unknown, uid: string) => uid === 'fb-held',
  );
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
      claimVerifiedPhone,
      claimVerifiedEmail,
      claimSocialIdentity,
      firebaseLoginHeldByAnotherAccount,
    } as never,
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
  return {
    service,
    byId,
    proofModel,
    claimVerifiedPhone,
    claimVerifiedEmail,
    claimSocialIdentity,
  };
}

/** A Firebase sign-in with `provider`, made `ageMs` ago. */
function signIn(uid: string, provider: string, ageMs = 0) {
  return {
    uid,
    auth_time: Math.floor((Date.now() - ageMs) / 1000),
    firebase: { sign_in_provider: provider },
  };
}

/** A Firebase phone sign-in for `phone`, made `ageMs` ago. */
function phoneSignIn(uid: string, phone: string, ageMs = 0) {
  return { ...signIn(uid, 'phone', ageMs), phone_number: phone };
}

async function proofFor(
  service: AuthService,
  member: Types.ObjectId,
  purpose: AddPurpose,
  input: { firebaseIdToken?: string; tempToken?: string },
) {
  const { reauth_proof } = await service.proveForSignInAdd({
    userId: member.toHexString(),
    purpose,
    ...input,
  });
  return reauth_proof;
}

let previousAddSignIn: string | undefined;
let previousPhoneAdd: string | undefined;

beforeEach(() => {
  verifyIdTokenMock.mockReset();
  useTokens({
    'pw-main': signIn('pw-main', 'password'),
    'pw-linked': signIn('pw-linked', 'password'),
    'google-main': signIn('google-main', 'google.com'),
    'fb-main': signIn('fb-main', 'facebook.com'),
    'google-linked': signIn('google-linked', 'google.com'),
    'fb-linked': signIn('fb-linked', 'facebook.com'),
    // A password login added at Firebase to MEMBER_FB_EMAIL's main login.
    'pw-on-fb-main': signIn('fb-email-main', 'password'),
    'phone-main': phoneSignIn('phone-main', PHONE_MAIN),
    'phone-main-stale': phoneSignIn(
      'phone-main',
      PHONE_MAIN,
      PHONE_ADD_SIGN_IN_MAX_AGE_MS + 60_000,
    ),
    'phone-main-other-number': phoneSignIn('phone-main', PHONE_OTHER),
    'phone-linked': phoneSignIn('phone-linked', PHONE_LINKED),
    'new-number': phoneSignIn(`phone-uid-${NEW_PHONE}`, NEW_PHONE),
    // Identities being linked.
    'google-new': signIn('google-new', 'google.com'),
    'fb-new': signIn('fb-new', 'facebook.com'),
    'fb-held': signIn('fb-held', 'facebook.com'),
    'pw-new-email': { ...signIn('pw-new-email', 'password'), email: NEW_EMAIL },
  });
  previousAddSignIn = process.env[ADD_SIGN_IN_STEP_UP_ENABLED_ENV];
  previousPhoneAdd = process.env[PHONE_ADD_STEP_UP_ENABLED_ENV];
  process.env[ADD_SIGN_IN_STEP_UP_ENABLED_ENV] = '1';
  delete process.env[PHONE_ADD_STEP_UP_ENABLED_ENV];
});

afterEach(() => {
  // The worker process is shared by every spec file under --maxWorkers=1.
  restore(ADD_SIGN_IN_STEP_UP_ENABLED_ENV, previousAddSignIn);
  restore(PHONE_ADD_STEP_UP_ENABLED_ENV, previousPhoneAdd);
});

describe('POST /auth/reauth/add-sign-in: one proof per add route (#4417)', () => {
  // A literal list on purpose: on main ADD_SIGN_IN_PURPOSES does not exist,
  // and spreading it here would fail the whole file before any test runs.
  it.each(['phone_add', 'social_link', 'email_password_link'] as const)(
    'issues a single-use %s proof bound to the member and that purpose',
    async (purpose) => {
      const { service, proofModel } = makeHarness();

      const result = await service.proveForSignInAdd({
        userId: MEMBER_PW.toHexString(),
        purpose,
        firebaseIdToken: 'pw-main',
      });

      expect(result).toMatchObject({
        purpose,
        reauth_proof: expect.any(String),
        expires_at: expect.any(String),
      });
      expect(proofModel.rows).toHaveLength(1);
      expect(proofModel.rows[0]).toMatchObject({
        purpose,
        method: 'password',
        status: 'issued',
        subject_hash: hashReauthSubject(MEMBER_PW.toHexString()),
      });
    },
  );

  it('refuses a purpose that is not an add route and stores nothing', async () => {
    const { service, proofModel } = makeHarness();

    for (const purpose of ['email_change', 'phone_change', 'admin']) {
      const error = await refusal(
        service.proveForSignInAdd({
          userId: MEMBER_PW.toHexString(),
          purpose: purpose as never,
          firebaseIdToken: 'pw-main',
        }),
      );
      expect(error.getResponse()).toMatchObject({
        code: 'PROOF_PURPOSE_INVALID',
      });
    }
    expect(proofModel.rows).toHaveLength(0);
  });

  it("accepts a phone sign-up's fresh phone sign-in through its own login, for the number it holds", async () => {
    const { service, proofModel } = makeHarness();

    await service.proveForSignInAdd({
      userId: MEMBER_PHONE.toHexString(),
      purpose: 'social_link',
      firebaseIdToken: 'phone-main',
    });

    expect(proofModel.rows[0]).toMatchObject({
      purpose: 'social_link',
      method: 'phone_code',
    });
  });

  it.each([
    [
      'a phone sign-in older than five minutes',
      MEMBER_PHONE,
      'phone-main-stale',
      'FRESH_SIGN_IN_REQUIRED',
    ],
    [
      'the main phone login signed in with another number',
      MEMBER_PHONE,
      'phone-main-other-number',
      'SIGN_IN_MISMATCH',
    ],
    [
      'a phone added from Profile, which is not the main login',
      MEMBER_LINE_PHONE,
      'phone-linked',
      'SIGN_IN_MISMATCH',
    ],
  ] as const)('refuses %s', async (_what, member, token, code) => {
    const { service, proofModel } = makeHarness();

    const error = await refusal(
      service.proveForSignInAdd({
        userId: member.toHexString(),
        purpose: 'social_link',
        firebaseIdToken: token,
      }),
    );

    expect(error.getResponse()).toMatchObject({ code });
    expect(proofModel.rows).toHaveLength(0);
  });

  it('keeps #3670 for a first phone: a phone sign-in never proves it', async () => {
    const { service, proofModel } = makeHarness();

    const error = await refusal(
      service.proveForSignInAdd({
        userId: MEMBER_PW.toHexString(),
        purpose: 'phone_add',
        firebaseIdToken: 'new-number',
      }),
    );

    expect(error.getResponse()).toMatchObject({
      code: 'FRESH_SIGN_IN_REQUIRED',
    });
    expect(proofModel.rows).toHaveLength(0);
  });

  it.each([
    [
      'a Google login linked from Profile',
      MEMBER_LINKED_GOOGLE,
      'google-linked',
      'SUPPORT_REQUIRED',
    ],
    [
      'a Facebook login linked from Profile',
      MEMBER_PW_FB,
      'fb-linked',
      'SIGN_IN_MISMATCH',
    ],
  ] as const)(
    'never takes %s as the proof',
    async (_what, member, token, code) => {
      const { service, proofModel } = makeHarness();

      const error = await refusal(
        service.proveForSignInAdd({
          userId: member.toHexString(),
          purpose: 'social_link',
          firebaseIdToken: token,
        }),
      );

      expect(error.getResponse()).toMatchObject({ code });
      expect(proofModel.rows).toHaveLength(0);
    },
  );

  it('never takes a password the session linked 1 hour ago (option A)', async () => {
    const { service, byId, proofModel } = makeHarness();
    const member = byId(MEMBER_LINE_PW);
    if (member) member.email_linked_at = new Date(Date.now() - ONE_HOUR_MS);

    const error = await refusal(
      service.proveForSignInAdd({
        userId: MEMBER_LINE_PW.toHexString(),
        purpose: 'social_link',
        firebaseIdToken: 'pw-linked',
      }),
    );

    expect(error.getResponse()).toMatchObject({ code: 'SUPPORT_REQUIRED' });
    expect(proofModel.rows).toHaveLength(0);
  });

  it('never takes a code to an email the session linked 1 hour ago (option A)', async () => {
    const { service, byId, proofModel } = makeHarness();
    const member = byId(MEMBER_GOOGLE);
    if (member) member.email_linked_at = new Date(Date.now() - ONE_HOUR_MS);

    const error = await refusal(
      service.proveForSignInAdd({
        userId: MEMBER_GOOGLE.toHexString(),
        purpose: 'social_link',
        tempToken: await codeFor(service, GMAIL),
      }),
    );

    expect(error.getResponse()).toMatchObject({ code: 'SUPPORT_REQUIRED' });
    expect(proofModel.rows).toHaveLength(0);
  });

  it('an email and password the same session just linked cannot prove the next add', async () => {
    const { service, proofModel } = makeHarness();
    const linkProof = await proofFor(
      service,
      MEMBER_FB,
      'email_password_link',
      {
        firebaseIdToken: 'fb-main',
      },
    );
    await service.linkEmailPassword(
      'pw-new-email',
      MEMBER_FB.toHexString(),
      await codeFor(service, NEW_EMAIL),
      linkProof,
    );

    const byCode = await refusal(
      service.proveForSignInAdd({
        userId: MEMBER_FB.toHexString(),
        purpose: 'social_link',
        tempToken: await codeFor(service, NEW_EMAIL),
      }),
    );
    expect(byCode.getResponse()).toMatchObject({
      code: 'PROOF_METHOD_NOT_AVAILABLE',
    });
    const byPassword = await refusal(
      service.proveForSignInAdd({
        userId: MEMBER_FB.toHexString(),
        purpose: 'social_link',
        firebaseIdToken: 'pw-new-email',
      }),
    );
    expect(byPassword.getResponse()).toMatchObject({
      code: 'PROOF_METHOD_NOT_AVAILABLE',
    });
    expect(proofModel.rows).toHaveLength(1);
  });

  it('tells a member with no proof that counts to contact support, in words for any sign-in method', async () => {
    const { service, proofModel } = makeHarness();

    const error = await refusal(
      service.proveForSignInAdd({
        userId: MEMBER_LINE_ONLY.toHexString(),
        purpose: 'social_link',
        firebaseIdToken: 'pw-main',
      }),
    );

    expect(error.getResponse()).toMatchObject({
      code: 'SUPPORT_REQUIRED',
      message:
        'To add a sign-in method, contact GoGoCash support so we can confirm it is you.',
    });
    expect(proofModel.rows).toHaveLength(0);
  });

  it('#4661: issues a single-use payout_wallet proof bound to the member, for POST /withdraw/request-manual', async () => {
    const { service, proofModel } = makeHarness();

    const result = await service.proveForSignInAdd({
      userId: MEMBER_PW.toHexString(),
      purpose: 'payout_wallet' as never,
      firebaseIdToken: 'pw-main',
    });

    expect(result).toMatchObject({
      purpose: 'payout_wallet',
      reauth_proof: expect.any(String),
      expires_at: expect.any(String),
    });
    expect(proofModel.rows).toHaveLength(1);
    expect(proofModel.rows[0]).toMatchObject({
      purpose: 'payout_wallet',
      method: 'password',
      status: 'issued',
      subject_hash: hashReauthSubject(MEMBER_PW.toHexString()),
    });
  });

  it('#4661: tells a member with no proof that counts to contact support, in words for a withdrawal to another wallet', async () => {
    const { service, proofModel } = makeHarness();

    const error = await refusal(
      service.proveForSignInAdd({
        userId: MEMBER_LINE_ONLY.toHexString(),
        purpose: 'payout_wallet' as never,
        firebaseIdToken: 'pw-main',
      }),
    );

    expect(error.getResponse()).toMatchObject({
      code: 'SUPPORT_REQUIRED',
      message:
        'To withdraw to a different wallet, contact GoGoCash support so we can confirm it is you.',
    });
    expect(proofModel.rows).toHaveLength(0);
  });

  it('refuses a Google sign-in and points to the email code without naming a phone number', async () => {
    const { service } = makeHarness();

    const error = await refusal(
      service.proveForSignInAdd({
        userId: MEMBER_GOOGLE.toHexString(),
        purpose: 'email_password_link',
        firebaseIdToken: 'google-main',
      }),
    );

    expect(error.getResponse()).toMatchObject({
      code: 'USE_EMAIL_CODE',
      message:
        'Google sign-in cannot confirm it is you. Use the code sent to your verified email instead.',
    });
  });
});

describe('POST /auth/link/social: a Google or Facebook link spends a social_link proof while the switch is on (#4417)', () => {
  it('refuses a link without a proof and links nothing', async () => {
    const { service, claimSocialIdentity } = makeHarness();

    const error = await refusal(
      service.linkFirebaseSocialIdentity('google-new', MEMBER_PW.toHexString()),
    );

    expect(error.getStatus()).toBe(400);
    expect(error.getResponse()).toMatchObject({
      code: 'ADD_SIGN_IN_PROOF_REQUIRED',
    });
    expect(claimSocialIdentity).not.toHaveBeenCalled();
  });

  it('tells a member with no proof that counts to contact support, and links nothing', async () => {
    const { service, claimSocialIdentity } = makeHarness();

    const error = await refusal(
      service.linkFirebaseSocialIdentity(
        'google-new',
        MEMBER_LINE_ONLY.toHexString(),
      ),
    );

    expect(error.getResponse()).toMatchObject({ code: 'SUPPORT_REQUIRED' });
    expect(claimSocialIdentity).not.toHaveBeenCalled();
  });

  it('links with a social_link proof, spends it, and refuses it a second time', async () => {
    const { service, byId, proofModel, claimSocialIdentity } = makeHarness();
    const proof = await proofFor(service, MEMBER_PW, 'social_link', {
      firebaseIdToken: 'pw-main',
    });

    await expect(
      service.linkFirebaseSocialIdentity(
        'google-new',
        MEMBER_PW.toHexString(),
        proof,
      ),
    ).resolves.toMatchObject({ provider: 'google', already_linked: false });
    expect(byId(MEMBER_PW)?.id_google).toBe('google-new');
    expect(proofModel.rows[0]).toMatchObject({
      purpose: 'social_link',
      status: 'consumed',
    });

    const again = await refusal(
      service.linkFirebaseSocialIdentity(
        'fb-new',
        MEMBER_PW.toHexString(),
        proof,
      ),
    );
    expect(again.getResponse()).toMatchObject({
      code: 'ADD_SIGN_IN_PROOF_REQUIRED',
    });
    expect(claimSocialIdentity).toHaveBeenCalledTimes(1);
  });

  it("refuses another member's proof and every other purpose's proof, and burns none of them", async () => {
    const { service, proofModel, claimSocialIdentity } = makeHarness();
    const otherMember = await proofFor(service, MEMBER_GOOGLE, 'social_link', {
      tempToken: await codeFor(service, GMAIL),
    });
    const phoneAdd = await proofFor(service, MEMBER_PW, 'phone_add', {
      firebaseIdToken: 'pw-main',
    });
    const emailPasswordLink = await proofFor(
      service,
      MEMBER_PW,
      'email_password_link',
      { firebaseIdToken: 'pw-main' },
    );
    const emailChange = (
      await service.proveCurrentEmail(
        await codeFor(service, EMAIL_PW),
        MEMBER_PW.toHexString(),
      )
    ).reauth_proof;

    for (const proof of [
      otherMember,
      phoneAdd,
      emailPasswordLink,
      emailChange,
    ]) {
      const error = await refusal(
        service.linkFirebaseSocialIdentity(
          'google-new',
          MEMBER_PW.toHexString(),
          proof,
        ),
      );
      expect(error.getResponse()).toMatchObject({
        code: 'ADD_SIGN_IN_PROOF_REQUIRED',
      });
    }
    expect(claimSocialIdentity).not.toHaveBeenCalled();
    expect(proofModel.rows.every((row) => row.status === 'issued')).toBe(true);
    // The phone_add proof still adds a first phone: a proof for one route is
    // never spent by another.
    await expect(
      service.verifyPhone('new-number', MEMBER_PW.toHexString(), phoneAdd),
    ).resolves.toMatchObject({ user: { verified_phone_e164: NEW_PHONE } });
  });

  it('refuses an expired proof and a proof issued before the last sign out everywhere', async () => {
    const { service, byId, proofModel, claimSocialIdentity } = makeHarness();
    const expired = await proofFor(service, MEMBER_PW, 'social_link', {
      firebaseIdToken: 'pw-main',
    });
    proofModel.rows[0].expires_at = new Date(Date.now() - 1_000);
    const beforeSignOut = await proofFor(service, MEMBER_PW, 'social_link', {
      firebaseIdToken: 'pw-main',
    });
    const member = byId(MEMBER_PW);
    if (member) member.sessions_revoked_at = new Date(Date.now() + 1_000);

    for (const proof of [expired, beforeSignOut]) {
      const error = await refusal(
        service.linkFirebaseSocialIdentity(
          'google-new',
          MEMBER_PW.toHexString(),
          proof,
        ),
      );
      expect(error.getResponse()).toMatchObject({
        code: 'ADD_SIGN_IN_PROOF_REQUIRED',
      });
    }
    expect(claimSocialIdentity).not.toHaveBeenCalled();
  });

  it('lets only one of two concurrent links spend the same proof', async () => {
    const { service, claimSocialIdentity } = makeHarness();
    const proof = await proofFor(service, MEMBER_PW, 'social_link', {
      firebaseIdToken: 'pw-main',
    });

    const results = await Promise.allSettled([
      service.linkFirebaseSocialIdentity(
        'google-new',
        MEMBER_PW.toHexString(),
        proof,
      ),
      service.linkFirebaseSocialIdentity(
        'fb-new',
        MEMBER_PW.toHexString(),
        proof,
      ),
    ]);

    expect(
      results.filter((result) => result.status === 'fulfilled'),
    ).toHaveLength(1);
    const rejected = results.find(
      (result): result is PromiseRejectedResult => result.status === 'rejected',
    );
    const reason = rejected?.reason as HttpException | undefined;
    expect(reason?.getResponse()).toMatchObject({
      code: 'ADD_SIGN_IN_PROOF_REQUIRED',
    });
    expect(claimSocialIdentity).toHaveBeenCalledTimes(1);
  });

  it('needs no proof for a re-tap of a link that already landed, and a taken identity leaves the proof unspent', async () => {
    const { service, byId, proofModel, claimSocialIdentity } = makeHarness();
    const member = byId(MEMBER_PW);
    if (member) member.id_google = 'google-new';

    await expect(
      service.linkFirebaseSocialIdentity('google-new', MEMBER_PW.toHexString()),
    ).resolves.toMatchObject({ already_linked: true });

    const proof = await proofFor(service, MEMBER_PW, 'social_link', {
      firebaseIdToken: 'pw-main',
    });
    const taken = await refusal(
      service.linkFirebaseSocialIdentity(
        'fb-held',
        MEMBER_PW.toHexString(),
        proof,
      ),
    );
    expect(taken.getStatus()).toBe(409);
    expect(proofModel.rows[0]).toMatchObject({ status: 'issued' });
    expect(claimSocialIdentity).not.toHaveBeenCalled();
  });

  it('PIN: with the switch off (unset, 0, true or padded), a link needs no proof, as today', async () => {
    for (const value of [undefined, '0', 'true', ' 1 ']) {
      restore(ADD_SIGN_IN_STEP_UP_ENABLED_ENV, value);
      const { service, byId, proofModel } = makeHarness();

      await service.linkFirebaseSocialIdentity(
        'google-new',
        MEMBER_PW.toHexString(),
      );

      expect(byId(MEMBER_PW)?.id_google).toBe('google-new');
      expect(proofModel.findOneAndUpdate).not.toHaveBeenCalled();
    }
  });
});

describe('POST /auth/link/email-password: spends an email_password_link proof while the switch is on (#4417)', () => {
  it('refuses a link without a proof and claims nothing', async () => {
    const { service, claimVerifiedEmail } = makeHarness();

    const error = await refusal(
      service.linkEmailPassword(
        'pw-new-email',
        MEMBER_FB.toHexString(),
        await codeFor(service, NEW_EMAIL),
      ),
    );

    expect(error.getResponse()).toMatchObject({
      code: 'ADD_SIGN_IN_PROOF_REQUIRED',
    });
    expect(claimVerifiedEmail).not.toHaveBeenCalled();
  });

  it('links with an email_password_link proof, spends it, and still stamps email_linked_at (#3670 option A)', async () => {
    const { service, byId, proofModel, claimVerifiedEmail } = makeHarness();
    const proof = await proofFor(service, MEMBER_FB, 'email_password_link', {
      firebaseIdToken: 'fb-main',
    });

    await service.linkEmailPassword(
      'pw-new-email',
      MEMBER_FB.toHexString(),
      await codeFor(service, NEW_EMAIL),
      proof,
    );

    expect(claimVerifiedEmail).toHaveBeenCalledWith(
      MEMBER_FB,
      NEW_EMAIL,
      'pw-new-email',
    );
    expect(byId(MEMBER_FB)?.email_linked_at).toBeInstanceOf(Date);
    expect(proofModel.rows[0]).toMatchObject({
      purpose: 'email_password_link',
      status: 'consumed',
    });
  });

  it('refuses a social_link proof', async () => {
    const { service, claimVerifiedEmail } = makeHarness();
    const proof = await proofFor(service, MEMBER_FB, 'social_link', {
      firebaseIdToken: 'fb-main',
    });

    const error = await refusal(
      service.linkEmailPassword(
        'pw-new-email',
        MEMBER_FB.toHexString(),
        await codeFor(service, NEW_EMAIL),
        proof,
      ),
    );

    expect(error.getResponse()).toMatchObject({
      code: 'ADD_SIGN_IN_PROOF_REQUIRED',
    });
    expect(claimVerifiedEmail).not.toHaveBeenCalled();
  });

  it('PIN: with the switch off, a link needs no proof, as today', async () => {
    restore(ADD_SIGN_IN_STEP_UP_ENABLED_ENV, undefined);
    const { service, claimVerifiedEmail } = makeHarness();

    await service.linkEmailPassword(
      'pw-new-email',
      MEMBER_FB.toHexString(),
      await codeFor(service, NEW_EMAIL),
    );

    expect(claimVerifiedEmail).toHaveBeenCalledWith(
      MEMBER_FB,
      NEW_EMAIL,
      'pw-new-email',
    );
  });
});

describe('POST /auth/firebase: a first phone follows the same switch (#4417)', () => {
  it('refuses a first phone without a proof while only ADD_SIGN_IN_STEP_UP_ENABLED is on', async () => {
    const { service, claimVerifiedPhone } = makeHarness();

    const error = await refusal(
      service.verifyPhone('new-number', MEMBER_PW.toHexString()),
    );

    expect(error.getResponse()).toMatchObject({
      code: 'ADD_PHONE_PROOF_REQUIRED',
    });
    expect(claimVerifiedPhone).not.toHaveBeenCalled();
  });

  it('adds it with a phone_add proof from POST /auth/reauth/add-sign-in, and refuses a social_link proof', async () => {
    const { service, byId, claimVerifiedPhone } = makeHarness();
    const social = await proofFor(service, MEMBER_PW, 'social_link', {
      firebaseIdToken: 'pw-main',
    });

    const refused = await refusal(
      service.verifyPhone('new-number', MEMBER_PW.toHexString(), social),
    );
    expect(refused.getResponse()).toMatchObject({
      code: 'ADD_PHONE_PROOF_REQUIRED',
    });
    expect(claimVerifiedPhone).not.toHaveBeenCalled();

    const phoneAdd = await proofFor(service, MEMBER_PW, 'phone_add', {
      firebaseIdToken: 'pw-main',
    });
    await service.verifyPhone('new-number', MEMBER_PW.toHexString(), phoneAdd);
    expect(byId(MEMBER_PW)?.verified_phone_e164).toBe(NEW_PHONE);
  });

  it('PIN: with both switches off, a first phone needs no proof, as today', async () => {
    restore(ADD_SIGN_IN_STEP_UP_ENABLED_ENV, undefined);
    const { service, byId } = makeHarness();

    await service.verifyPhone('new-number', MEMBER_PW.toHexString());

    expect(byId(MEMBER_PW)?.verified_phone_e164).toBe(NEW_PHONE);
  });
});

describe('POST /auth/reauth/email and /auth/reauth/password: the same rule while the switch is on (#4417)', () => {
  it('refuses a code to an email the session linked 1 hour ago when nothing else counts, and says to contact support', async () => {
    const { service, byId, proofModel } = makeHarness();
    const member = byId(MEMBER_GOOGLE);
    if (member) member.email_linked_at = new Date(Date.now() - ONE_HOUR_MS);

    const error = await refusal(
      service.proveCurrentEmail(
        await codeFor(service, GMAIL),
        MEMBER_GOOGLE.toHexString(),
      ),
    );

    expect(error.getResponse()).toMatchObject({
      code: 'SUPPORT_REQUIRED',
      message:
        'To change your email, contact GoGoCash support so we can confirm it is you.',
    });
    expect(proofModel.rows).toHaveLength(0);
  });

  it("refuses that code but takes a password sign-up's own password", async () => {
    const { service, byId, proofModel } = makeHarness();
    const member = byId(MEMBER_PW);
    if (member) member.email_linked_at = new Date(Date.now() - ONE_HOUR_MS);

    const error = await refusal(
      service.proveCurrentEmail(
        await codeFor(service, EMAIL_PW),
        MEMBER_PW.toHexString(),
      ),
    );
    expect(error.getResponse()).toMatchObject({
      code: 'PROOF_METHOD_NOT_AVAILABLE',
    });

    await expect(
      service.provePasswordForEmailChange('pw-main', MEMBER_PW.toHexString()),
    ).resolves.toMatchObject({ purpose: 'email_change' });
    expect(proofModel.rows).toHaveLength(1);
  });

  it("refuses a password login added at Firebase to a Facebook account's main login", async () => {
    const { service, proofModel } = makeHarness();

    const error = await refusal(
      service.provePasswordForEmailChange(
        'pw-on-fb-main',
        MEMBER_FB_EMAIL.toHexString(),
      ),
    );

    expect(error.getResponse()).toMatchObject({
      code: 'PROOF_METHOD_NOT_AVAILABLE',
    });
    expect(proofModel.rows).toHaveLength(0);
  });

  it('PIN: with the switch off, both still issue an email-change proof, as today (#3664)', async () => {
    restore(ADD_SIGN_IN_STEP_UP_ENABLED_ENV, undefined);
    const { service, byId } = makeHarness();
    const member = byId(MEMBER_GOOGLE);
    if (member) member.email_linked_at = new Date(Date.now() - ONE_HOUR_MS);

    await expect(
      service.proveCurrentEmail(
        await codeFor(service, GMAIL),
        MEMBER_GOOGLE.toHexString(),
      ),
    ).resolves.toMatchObject({ purpose: 'email_change' });
    await expect(
      service.provePasswordForEmailChange(
        'pw-on-fb-main',
        MEMBER_FB_EMAIL.toHexString(),
      ),
    ).resolves.toMatchObject({ purpose: 'email_change' });
  });
});

describe('POST /auth/reauth/add-sign-in: wiring, rate limit and body (#4417)', () => {
  const proto = AuthController.prototype as unknown as Record<
    string,
    (...args: unknown[]) => unknown
  >;

  it('runs Firebase auth, then Terms, then 5 a minute per member (30 per client)', () => {
    expect(
      Reflect.getMetadata(GUARDS_METADATA, proto.proveForSignInAdd),
    ).toEqual([FirebaseAuthGuard, TermsAcceptanceGuard, RateLimitGuard]);
    expect(
      Reflect.getMetadata(RATE_LIMIT_KEY, proto.proveForSignInAdd),
    ).toMatchObject({
      windowMs: 60_000,
      max: 5,
      authenticatedPrincipal: { maxPerClient: 30 },
    });
  });

  it('passes the session subject and the body to the service, and each add route passes its reauth_proof', async () => {
    const auth = {
      proveForSignInAdd: jest.fn().mockResolvedValue({}),
      linkFirebaseSocialIdentity: jest.fn().mockResolvedValue({}),
      linkEmailPassword: jest.fn().mockResolvedValue({}),
    };
    const controller = new AuthController(
      auth as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
    );
    const req = { user: { sub: MEMBER_PW.toHexString() } } as never;

    await controller.proveForSignInAdd(req, {
      purpose: 'social_link',
      temp_token: 'otp-temp',
    });
    await controller.linkFirebaseSocial(req, {
      idToken: 'google-new',
      reauth_proof: 'proof-1',
    });
    await controller.linkEmailPassword(req, {
      idToken: 'pw-new-email',
      temp_token: 'otp-temp',
      reauth_proof: 'proof-2',
    });

    expect(auth.proveForSignInAdd).toHaveBeenCalledWith({
      userId: MEMBER_PW.toHexString(),
      purpose: 'social_link',
      tempToken: 'otp-temp',
      firebaseIdToken: undefined,
    });
    expect(auth.linkFirebaseSocialIdentity).toHaveBeenCalledWith(
      'google-new',
      MEMBER_PW.toHexString(),
      'proof-1',
    );
    expect(auth.linkEmailPassword).toHaveBeenCalledWith(
      'pw-new-email',
      MEMBER_PW.toHexString(),
      'otp-temp',
      'proof-2',
    );
  });

  it('takes only an add purpose in the body', async () => {
    for (const purpose of [
      'email_change',
      'phone_change',
      '',
      'SOCIAL_LINK',
      'admin',
    ]) {
      const errors = await validate(
        plainToInstance(ProveForSignInAddDto, {
          purpose,
          temp_token: 'otp-temp',
        }),
      );
      expect(errors.map((error) => error.property)).toContain('purpose');
    }
    for (const purpose of ADD_SIGN_IN_PURPOSES) {
      const errors = await validate(
        plainToInstance(ProveForSignInAddDto, {
          purpose,
          temp_token: 'otp-temp',
        }),
      );
      expect(errors).toEqual([]);
    }
  });

  it('the LINE and Telegram routes pass reauth_proof to the service (slice 1b)', async () => {
    const auth = {
      linkLineIdentity: jest.fn().mockResolvedValue({}),
      linkTelegramIdentity: jest.fn().mockResolvedValue({}),
    };
    const controller = new AuthController(
      auth as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
    );
    const req = { user: { sub: MEMBER_PW.toHexString() } } as never;
    const telegram = {
      id: 77,
      first_name: 'A',
      auth_date: 1_700_000_000,
      hash: 'h',
      reauth_proof: 'proof-t',
    };

    await controller.linkLine(
      req,
      { id_line: 'U999', reauth_proof: 'proof-l' },
      'line-token',
    );
    await controller.linkTelegram(req, telegram);

    expect(auth.linkLineIdentity).toHaveBeenCalledWith({
      accessToken: 'line-token',
      idLine: 'U999',
      userId: MEMBER_PW.toHexString(),
      reauthProof: 'proof-l',
    });
    expect(auth.linkTelegramIdentity).toHaveBeenCalledWith({
      telegram,
      userId: MEMBER_PW.toHexString(),
      reauthProof: 'proof-t',
    });
  });

  it('the LINE, Telegram and MiniPay link bodies take reauth_proof and refuse an oversized one (slice 1b)', async () => {
    const options = { whitelist: true, forbidNonWhitelisted: true };
    const bodies: ReadonlyArray<
      readonly [new () => object, Record<string, unknown>]
    > = [
      [LinkLineDto, { id_line: 'U999' }],
      [
        TelegramAuthDto,
        { id: 77, first_name: 'A', auth_date: 1_700_000_000, hash: 'h' },
      ],
      [
        MiniPaySiweLinkDto,
        {
          address: '0x' + 'e'.repeat(40),
          message: 'sign in',
          signature: '0x' + '1'.repeat(130),
        },
      ],
    ];
    for (const [dto, body] of bodies) {
      expect(
        await validate(
          plainToInstance(dto, { ...body, reauth_proof: 'p'.repeat(43) }),
          options,
        ),
      ).toEqual([]);
      const tooLong = await validate(
        plainToInstance(dto, { ...body, reauth_proof: 'p'.repeat(129) }),
        options,
      );
      expect(tooLong.map((error) => error.property)).toContain('reauth_proof');
    }
  });
});
