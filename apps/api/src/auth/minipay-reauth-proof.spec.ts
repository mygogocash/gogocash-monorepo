import 'reflect-metadata';

import { randomBytes } from 'node:crypto';

import { HttpException, Logger } from '@nestjs/common';
import { GUARDS_METADATA } from '@nestjs/common/constants';
import { JwtService } from '@nestjs/jwt';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { ethers } from 'ethers';
import mongoose, { Types } from 'mongoose';

// Firebase is mocked only for the phone add that spends a proof. The wallet
// signatures (ethers), the SIWE checks and the proof store logic stay real.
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
import { AUTH_FLOW_ERROR_CODES } from './auth-flow-error-codes';
import { AuthController } from './auth.controller';
import {
  ADD_SIGN_IN_STEP_UP_ENABLED_ENV,
  AuthService,
  PHONE_ADD_STEP_UP_ENABLED_ENV,
} from './auth.service';
import {
  MiniPayReauthNonceDto,
  ProveForPhoneAddDto,
  ProveForSignInAddDto,
} from './dto/auth.dto';
import { FirebaseAuthGuard } from './firebase-auth.guard';
import { RATE_LIMIT_KEY, RateLimitGuard } from './rate-limit.guard';
import { ReauthProofService, hashReauthSubject } from './reauth-proof.service';
import { MongoReauthProofAdapter } from './reauth-proof.mongo.adapter';
import {
  ADD_SIGN_IN_PURPOSES,
  REAUTH_PROOF_TTL_MS,
  ReauthProofSchema,
} from './schemas/reauth-proof.schema';
import { SiweNonceSchema } from './schemas/siwe-nonce.schema';
import { MongoSiweNonceAdapter } from './siwe-nonce.mongo.adapter';

type Row = Record<string, unknown>;
type AddPurpose = (typeof ADD_SIGN_IN_PURPOSES)[number];

function asTime(value: unknown): number | undefined {
  return value instanceof Date ? value.getTime() : undefined;
}

/** Evaluates a filter the way Mongo would, for the operators these fakes get. */
function matches(row: Row, filter: Row): boolean {
  return Object.entries(filter).every(([key, condition]) => {
    const value = row[key];
    if (condition instanceof Types.ObjectId) {
      return value instanceof Types.ObjectId && value.equals(condition);
    }
    if (condition && typeof condition === 'object') {
      if ('$exists' in condition) {
        const exists = (condition as { $exists: boolean }).$exists;
        return exists ? value !== undefined : value === undefined;
      }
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

/**
 * The `siwenonces` store, faked: `create` stamps `createdAt` as the schema's
 * timestamps do, and `findOneAndDelete` removes and returns the first row the
 * filter matches, so a nonce is spent once.
 */
function makeNonceModel() {
  const rows: Row[] = [];
  return {
    rows,
    create: jest.fn(async (doc: Row) => {
      const row = { ...doc, createdAt: new Date() };
      rows.push(row);
      return row;
    }),
    findOneAndDelete: jest.fn(async (filter: Row) => {
      const index = rows.findIndex((row) => matches(row, filter));
      if (index === -1) return null;
      const [row] = rows.splice(index, 1);
      return row;
    }),
  };
}

type NonceModel = ReturnType<typeof makeNonceModel>;

/**
 * A nonce row as POST /auth/reauth/minipay-nonce stores it or, with no
 * `userId` and `purpose`, as GET /auth/siwe-nonce (sign-in) stores it.
 */
function seedNonce(
  nonceModel: NonceModel,
  fields: {
    address: string;
    userId?: Types.ObjectId;
    purpose?: AddPurpose;
    createdAt?: Date;
  },
): string {
  const nonce = randomBytes(16).toString('hex');
  nonceModel.rows.push({
    nonce,
    address: fields.address,
    ...(fields.userId ? { user_id: fields.userId } : {}),
    ...(fields.purpose ? { purpose: fields.purpose } : {}),
    createdAt: fields.createdAt ?? new Date(),
  });
  return nonce;
}

async function refusal(promise: Promise<unknown>) {
  const error = await promise.then(
    () => undefined,
    (caught: unknown) => caught,
  );
  expect(error).toBeInstanceOf(HttpException);
  return error as HttpException;
}

const oid = (suffix: string) => new Types.ObjectId(suffix.padStart(24, '0'));
const nowSeconds = (at: Date = new Date()) => Math.floor(at.getTime() / 1000);

/**
 * #3670 slice 2c: a fresh SIWE signature by the account's main MiniPay
 * wallet, over a nonce bound to the member and the purpose, proves it is the
 * member. Real AuthService, real ReauthProofService over an in-memory proof
 * model, real ethers signatures from fixed test keys.
 */
const DOMAIN = 'app.gogocash.co';
const CHAIN_ID = 42220;

const testWallet = (byte: string) => new ethers.Wallet(`0x${byte.repeat(32)}`);
const WALLET = testWallet('11');
const WALLET_TWO = testWallet('22');
const WALLET_EMAIL = testWallet('33');
const WALLET_LINKED = testWallet('44');
const WALLET_OLD = testWallet('55');
const WALLET_NEW = testWallet('66');
const WALLET_CASED = testWallet('77');
const lower = (signer: ethers.Wallet) => signer.address.toLowerCase();

const MEMBER_MP = oid('e1');
const MEMBER_MP_TWO = oid('e2');
const MEMBER_MP_EMAIL = oid('e3');
const MEMBER_MP_LINKED = oid('e4');
const MEMBER_MP_SWAPPED = oid('e5');
const MEMBER_MP_CASED = oid('e6');
const MEMBER_NONE = oid('e7');

const NEW_PHONE = '+66877777777';
const JWT_SECRET = 'minipay-reauth-spec-secret';

type Member = {
  _id: Types.ObjectId;
  id_firebase: string;
  provider?: string;
  address?: string;
  email?: string;
  email_verified?: boolean;
  verified_phone_e164?: string;
  mobile?: string;
  sessions_revoked_at?: Date;
};

function makeHarness() {
  const members: Member[] = [
    // MiniPay only, created by a MiniPay sign-in.
    {
      _id: MEMBER_MP,
      id_firebase: `minipay:${lower(WALLET)}`,
      provider: 'minipay',
      address: lower(WALLET),
    },
    // Another MiniPay-only member.
    {
      _id: MEMBER_MP_TWO,
      id_firebase: `minipay:${lower(WALLET_TWO)}`,
      provider: 'minipay',
      address: lower(WALLET_TWO),
    },
    // MiniPay sign-up with a verified email.
    {
      _id: MEMBER_MP_EMAIL,
      id_firebase: `minipay:${lower(WALLET_EMAIL)}`,
      provider: 'minipay',
      address: lower(WALLET_EMAIL),
      email: 'minipay.email@gogocash.co',
      email_verified: true,
    },
    // Password sign-up that linked a wallet from Profile; a MiniPay sign-in
    // with that wallet (identity read canary) then rewrote `provider`.
    {
      _id: MEMBER_MP_LINKED,
      id_firebase: 'pw-mp-linked',
      provider: 'minipay',
      address: lower(WALLET_LINKED),
      email: 'minipay.linked@gogocash.co',
      email_verified: true,
    },
    // MiniPay sign-up that then linked another wallet from Profile.
    {
      _id: MEMBER_MP_SWAPPED,
      id_firebase: `minipay:${lower(WALLET_OLD)}`,
      provider: 'minipay',
      address: lower(WALLET_NEW),
      email: 'minipay.swapped@gogocash.co',
      email_verified: true,
    },
    // A legacy MiniPay row whose id_firebase is not lower case.
    {
      _id: MEMBER_MP_CASED,
      id_firebase: `minipay:${WALLET_CASED.address}`,
      provider: 'minipay',
      address: lower(WALLET_CASED),
      email: 'minipay.cased@gogocash.co',
      email_verified: true,
    },
    // A legacy LINE row with no LINE id on file: no proof counts.
    { _id: MEMBER_NONE, id_firebase: 'line_Ulegacy', provider: 'line' },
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
  const update = jest.fn(async (id: unknown, patch: Row) => {
    const member = members.find((candidate) =>
      candidate._id.equals(String(id)),
    );
    if (!member) return null;
    Object.assign(member, patch);
    return member;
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
  const claimSocialIdentity = jest.fn(async () => null);
  const firebaseLoginHeldByAnotherAccount = jest.fn(async () => false);
  const nonceModel = makeNonceModel();
  const proofModel = makeProofModel();
  const userIdentityService = {
    findByProviderExternal: jest.fn(async () => null),
    link: jest.fn(async () => undefined),
  };
  const config = { get: jest.fn(() => JWT_SECRET) };
  const unused = {} as never;
  const service = new AuthService(
    config as never,
    {
      findOne,
      update,
      claimVerifiedPhone,
      claimSocialIdentity,
      firebaseLoginHeldByAnotherAccount,
    } as never,
    new JwtService({}),
    new MongoSiweNonceAdapter(nonceModel as never),
    unused,
    unused,
    unused,
    unused,
    userIdentityService as never,
    new ReauthProofService(new MongoReauthProofAdapter(proofModel as never)),
  );
  return {
    service,
    byId,
    findOne,
    nonceModel,
    proofModel,
    userIdentityService,
    claimVerifiedPhone,
  };
}

type Harness = ReturnType<typeof makeHarness>;

type SiweFields = {
  nonce: string;
  address?: string;
  issuedAt?: Date;
  domain?: string;
  uri?: string;
  chainId?: number;
};

/** An EIP-4361 message in the shape apps/app/src/auth/minipaySiwe.ts builds. */
function siweMessage(fields: SiweFields & { address: string }): string {
  const domain = fields.domain ?? DOMAIN;
  return [
    `${domain} wants you to sign in with your Ethereum account:`,
    fields.address,
    '',
    "Confirm it's you on GoGoCash.",
    '',
    `URI: ${fields.uri ?? `https://${domain}`}`,
    'Version: 1',
    `Chain ID: ${fields.chainId ?? CHAIN_ID}`,
    `Nonce: ${fields.nonce}`,
    `Issued At: ${(fields.issuedAt ?? new Date()).toISOString()}`,
  ].join('\n');
}

/** The wallet signs the message, as MiniPay's personal_sign does. */
function signed(signer: ethers.Wallet, fields: SiweFields) {
  const message = siweMessage({
    ...fields,
    address: fields.address ?? lower(signer),
  });
  return { message, signature: signer.signMessageSync(message) };
}

/** Seeds a nonce for the member, the purpose and the signer, then proves with it. */
async function miniPayProof(
  harness: Harness,
  member: Types.ObjectId,
  purpose: AddPurpose,
  signer: ethers.Wallet,
  now?: Date,
) {
  const nonce = seedNonce(harness.nonceModel, {
    address: lower(signer),
    userId: member,
    purpose,
    createdAt: now,
  });
  const result = await harness.service.proveForSignInAdd(
    {
      userId: member.toHexString(),
      purpose,
      miniPay: signed(signer, { nonce, issuedAt: now }),
    },
    now,
  );
  return result.reauth_proof;
}

/** The same signature with `v` written as 0 or 1 instead of 27 or 28. */
function withZeroBasedV(signature: string): string {
  const v = parseInt(signature.slice(-2), 16);
  return `${signature.slice(0, -2)}${(v - 27).toString(16).padStart(2, '0')}`;
}

/** The same signature in upper-case hex. */
function withUpperCaseHex(signature: string): string {
  return `0x${signature.slice(2).toUpperCase()}`;
}

const FIREBASE_TOKENS: Record<string, () => unknown> = {
  'new-number': () => ({
    uid: `phone-uid-${NEW_PHONE}`,
    phone_number: NEW_PHONE,
    auth_time: nowSeconds(),
    firebase: { sign_in_provider: 'phone' },
  }),
};

const ENV_KEYS = [
  ADD_SIGN_IN_STEP_UP_ENABLED_ENV,
  PHONE_ADD_STEP_UP_ENABLED_ENV,
  'MINIPAY_ENABLED',
  'SIWE_EXPECTED_DOMAIN',
  'CHAIN_ID_WITHDRAW_CELO',
  'USER_IDENTITIES_READ_PRIMARY',
];
let savedEnv: Record<string, string | undefined> = {};

beforeEach(() => {
  verifyIdTokenMock.mockReset();
  verifyIdTokenMock.mockImplementation(async (token: string) => {
    const make = FIREBASE_TOKENS[token];
    if (!make) throw new Error('invalid token');
    return make();
  });
  savedEnv = Object.fromEntries(ENV_KEYS.map((key) => [key, process.env[key]]));
  process.env[ADD_SIGN_IN_STEP_UP_ENABLED_ENV] = '1';
  delete process.env[PHONE_ADD_STEP_UP_ENABLED_ENV];
  process.env.MINIPAY_ENABLED = 'true';
  process.env.SIWE_EXPECTED_DOMAIN = DOMAIN;
  process.env.CHAIN_ID_WITHDRAW_CELO = String(CHAIN_ID);
  delete process.env.USER_IDENTITIES_READ_PRIMARY;
});

afterEach(() => {
  for (const key of ENV_KEYS) {
    if (savedEnv[key] === undefined) delete process.env[key];
    else process.env[key] = savedEnv[key];
  }
});

describe('POST /auth/reauth/add-sign-in and /add-phone: a fresh signature by the main MiniPay wallet (#3670 slice 2c)', () => {
  it.each([...ADD_SIGN_IN_PURPOSES])(
    'issues a single-use %s proof bound to the member, made by a MiniPay wallet signature, and spends the nonce',
    async (purpose) => {
      const harness = makeHarness();
      const nonce = seedNonce(harness.nonceModel, {
        address: lower(WALLET),
        userId: MEMBER_MP,
        purpose,
      });

      const result = await harness.service.proveForSignInAdd({
        userId: MEMBER_MP.toHexString(),
        purpose,
        miniPay: signed(WALLET, { nonce }),
      });

      expect(result).toMatchObject({
        purpose,
        reauth_proof: expect.any(String),
        expires_at: expect.any(String),
      });
      expect(harness.proofModel.rows).toHaveLength(1);
      expect(harness.proofModel.rows[0]).toMatchObject({
        purpose,
        method: 'minipay',
        status: 'issued',
        subject_hash: hashReauthSubject(MEMBER_MP.toHexString()),
      });
      expect(harness.nonceModel.rows).toHaveLength(0);
    },
  );

  it('spends a nonce bound to the member, the wallet and the purpose, from POST /auth/reauth/add-phone too', async () => {
    const harness = makeHarness();
    const now = new Date();
    const nonce = seedNonce(harness.nonceModel, {
      address: lower(WALLET),
      userId: MEMBER_MP,
      purpose: 'phone_add',
    });

    await harness.service.proveForPhoneAdd(
      {
        userId: MEMBER_MP.toHexString(),
        miniPay: signed(WALLET, { nonce, issuedAt: now }),
      },
      now,
    );

    expect(harness.proofModel.rows[0]).toMatchObject({
      purpose: 'phone_add',
      method: 'minipay',
    });
    expect(harness.nonceModel.findOneAndDelete).toHaveBeenCalledTimes(1);
    const [filter] = harness.nonceModel.findOneAndDelete.mock.calls[0] as [Row];
    expect(filter).toEqual({
      nonce,
      address: lower(WALLET),
      user_id: expect.any(Types.ObjectId),
      purpose: 'phone_add',
      createdAt: { $gte: new Date(now.getTime() - 5 * 60_000) },
    });
    expect((filter.user_id as Types.ObjectId).equals(MEMBER_MP)).toBe(true);
  });

  it('proves once: the same signed message is refused the second time, and nothing more is issued', async () => {
    const harness = makeHarness();
    const nonce = seedNonce(harness.nonceModel, {
      address: lower(WALLET),
      userId: MEMBER_MP,
      purpose: 'social_link',
    });
    const miniPay = signed(WALLET, { nonce });

    await harness.service.proveForSignInAdd({
      userId: MEMBER_MP.toHexString(),
      purpose: 'social_link',
      miniPay,
    });
    const error = await refusal(
      harness.service.proveForSignInAdd({
        userId: MEMBER_MP.toHexString(),
        purpose: 'social_link',
        miniPay,
      }),
    );

    expect(error.getResponse()).toMatchObject({
      code: 'FRESH_SIGN_IN_REQUIRED',
    });
    expect(harness.proofModel.rows).toHaveLength(1);
  });

  it.each([
    ['with v written as 0 or 1', withZeroBasedV],
    ['in upper-case hex', withUpperCaseHex],
  ] as const)(
    'refuses the same message with its signature re-encoded %s: the nonce, not the signature, is the single-use key',
    async (_what, reencode) => {
      const harness = makeHarness();
      const nonce = seedNonce(harness.nonceModel, {
        address: lower(WALLET),
        userId: MEMBER_MP,
        purpose: 'social_link',
      });
      const miniPay = signed(WALLET, { nonce });
      const twin = reencode(miniPay.signature);
      // A different string that ethers accepts for the same wallet.
      expect(twin).not.toBe(miniPay.signature);
      expect(ethers.verifyMessage(miniPay.message, twin)).toBe(WALLET.address);

      await harness.service.proveForSignInAdd({
        userId: MEMBER_MP.toHexString(),
        purpose: 'social_link',
        miniPay,
      });
      const error = await refusal(
        harness.service.proveForSignInAdd({
          userId: MEMBER_MP.toHexString(),
          purpose: 'social_link',
          miniPay: { message: miniPay.message, signature: twin },
        }),
      );

      expect(error.getResponse()).toMatchObject({
        code: 'FRESH_SIGN_IN_REQUIRED',
      });
      expect(harness.proofModel.rows).toHaveLength(1);
    },
  );

  it('refuses a nonce issued for another add route, and leaves it unspent', async () => {
    const harness = makeHarness();
    const nonce = seedNonce(harness.nonceModel, {
      address: lower(WALLET),
      userId: MEMBER_MP,
      purpose: 'line_link',
    });

    const error = await refusal(
      harness.service.proveForSignInAdd({
        userId: MEMBER_MP.toHexString(),
        purpose: 'social_link',
        miniPay: signed(WALLET, { nonce }),
      }),
    );

    expect(error.getResponse()).toMatchObject({
      code: 'FRESH_SIGN_IN_REQUIRED',
    });
    expect(harness.nonceModel.rows).toHaveLength(1);
    expect(harness.proofModel.rows).toHaveLength(0);
  });

  it('refuses a nonce bound to another member, even one naming this wallet, and leaves it unspent', async () => {
    const harness = makeHarness();
    const nonce = seedNonce(harness.nonceModel, {
      address: lower(WALLET),
      userId: MEMBER_MP_TWO,
      purpose: 'social_link',
    });

    const error = await refusal(
      harness.service.proveForSignInAdd({
        userId: MEMBER_MP.toHexString(),
        purpose: 'social_link',
        miniPay: signed(WALLET, { nonce }),
      }),
    );

    expect(error.getResponse()).toMatchObject({
      code: 'FRESH_SIGN_IN_REQUIRED',
    });
    expect(harness.nonceModel.rows).toHaveLength(1);
    expect(harness.proofModel.rows).toHaveLength(0);
  });

  it('refuses a nonce minted for sign-in (GET /auth/siwe-nonce), and leaves it for sign-in', async () => {
    const harness = makeHarness();
    const nonce = seedNonce(harness.nonceModel, { address: lower(WALLET) });

    const error = await refusal(
      harness.service.proveForSignInAdd({
        userId: MEMBER_MP.toHexString(),
        purpose: 'social_link',
        miniPay: signed(WALLET, { nonce }),
      }),
    );

    expect(error.getResponse()).toMatchObject({
      code: 'FRESH_SIGN_IN_REQUIRED',
    });
    expect(harness.nonceModel.rows).toHaveLength(1);
    expect(harness.proofModel.rows).toHaveLength(0);
  });

  it('accepts a nonce exactly five minutes old, and refuses one 301 seconds old, leaving it unspent', async () => {
    const harness = makeHarness();
    const now = new Date();
    const fresh = seedNonce(harness.nonceModel, {
      address: lower(WALLET),
      userId: MEMBER_MP,
      purpose: 'social_link',
      createdAt: new Date(now.getTime() - 300_000),
    });
    const stale = seedNonce(harness.nonceModel, {
      address: lower(WALLET),
      userId: MEMBER_MP,
      purpose: 'phone_add',
      createdAt: new Date(now.getTime() - 301_000),
    });

    await harness.service.proveForSignInAdd(
      {
        userId: MEMBER_MP.toHexString(),
        purpose: 'social_link',
        miniPay: signed(WALLET, { nonce: fresh, issuedAt: now }),
      },
      now,
    );
    const error = await refusal(
      harness.service.proveForSignInAdd(
        {
          userId: MEMBER_MP.toHexString(),
          purpose: 'phone_add',
          miniPay: signed(WALLET, { nonce: stale, issuedAt: now }),
        },
        now,
      ),
    );

    expect(error.getResponse()).toMatchObject({
      code: 'FRESH_SIGN_IN_REQUIRED',
    });
    expect(harness.proofModel.rows).toHaveLength(1);
    expect(harness.nonceModel.rows.map((row) => row.nonce)).toEqual([stale]);
  });

  it.each([
    [
      'for another site',
      (now: Date) => ({ domain: 'evil.example', issuedAt: now }),
    ],
    [
      'whose URI is another host',
      (now: Date) => ({ uri: 'https://evil.example', issuedAt: now }),
    ],
    [
      'whose URI is not https',
      (now: Date) => ({ uri: `http://${DOMAIN}`, issuedAt: now }),
    ],
    ['for another chain', (now: Date) => ({ chainId: 1, issuedAt: now })],
    [
      'issued more than five minutes ago',
      (now: Date) => ({ issuedAt: new Date(now.getTime() - 301_000) }),
    ],
    [
      'dated more than a minute ahead',
      (now: Date) => ({ issuedAt: new Date(now.getTime() + 61_000) }),
    ],
    [
      'naming another wallet than the one that signed',
      (now: Date) => ({ address: lower(WALLET_TWO), issuedAt: now }),
    ],
  ] as const)(
    'refuses a message %s with a 400, and spends and issues nothing',
    async (_what, overrides) => {
      const harness = makeHarness();
      const now = new Date();
      const nonce = seedNonce(harness.nonceModel, {
        address: lower(WALLET),
        userId: MEMBER_MP,
        purpose: 'social_link',
      });

      const error = await refusal(
        harness.service.proveForSignInAdd(
          {
            userId: MEMBER_MP.toHexString(),
            purpose: 'social_link',
            miniPay: signed(WALLET, { nonce, ...overrides(now) }),
          },
          now,
        ),
      );

      // 400, never 401: the app reads a 401 as an expired session.
      expect(error.getStatus()).toBe(400);
      expect(error.getResponse()).toMatchObject({
        code: 'FRESH_SIGN_IN_REQUIRED',
      });
      expect(harness.nonceModel.findOneAndDelete).not.toHaveBeenCalled();
      expect(harness.nonceModel.rows).toHaveLength(1);
      expect(harness.proofModel.rows).toHaveLength(0);
    },
  );

  it('accepts a message issued exactly five minutes ago, one a minute ahead, and one naming the wallet in EIP-55 form', async () => {
    const harness = makeHarness();
    const now = new Date();
    const cases = [
      { purpose: 'social_link', issuedAt: new Date(now.getTime() - 300_000) },
      { purpose: 'phone_add', issuedAt: new Date(now.getTime() + 60_000) },
      { purpose: 'line_link', issuedAt: now, address: WALLET.address },
    ] as const;

    for (const { purpose, ...fields } of cases) {
      const nonce = seedNonce(harness.nonceModel, {
        address: lower(WALLET),
        userId: MEMBER_MP,
        purpose,
      });
      await harness.service.proveForSignInAdd(
        {
          userId: MEMBER_MP.toHexString(),
          purpose,
          miniPay: signed(WALLET, { nonce, ...fields }),
        },
        now,
      );
    }

    expect(harness.proofModel.rows).toHaveLength(3);
  });

  it('refuses a signature that does not verify, and spends and issues nothing', async () => {
    const harness = makeHarness();
    const nonce = seedNonce(harness.nonceModel, {
      address: lower(WALLET),
      userId: MEMBER_MP,
      purpose: 'social_link',
    });
    const { message } = signed(WALLET, { nonce });

    const error = await refusal(
      harness.service.proveForSignInAdd({
        userId: MEMBER_MP.toHexString(),
        purpose: 'social_link',
        miniPay: { message, signature: `0x${'00'.repeat(65)}` },
      }),
    );

    expect(error.getResponse()).toMatchObject({
      code: 'FRESH_SIGN_IN_REQUIRED',
    });
    expect(harness.nonceModel.findOneAndDelete).not.toHaveBeenCalled();
    expect(harness.nonceModel.rows).toHaveLength(1);
    expect(harness.proofModel.rows).toHaveLength(0);
  });

  it.each([
    ["another member's wallet", MEMBER_MP, WALLET_TWO, lower(WALLET)],
    [
      'a wallet linked from Profile',
      MEMBER_MP_LINKED,
      WALLET_LINKED,
      lower(WALLET_LINKED),
    ],
    [
      'a wallet linked from Profile after a MiniPay sign-up',
      MEMBER_MP_SWAPPED,
      WALLET_NEW,
      lower(WALLET_NEW),
    ],
    [
      'the wallet of a MiniPay row whose id_firebase is not lower case',
      MEMBER_MP_CASED,
      WALLET_CASED,
      lower(WALLET_CASED),
    ],
  ] as const)(
    'refuses %s with SIGN_IN_MISMATCH, and spends and issues nothing',
    async (_what, member, signer, nonceAddress) => {
      const harness = makeHarness();
      const nonce = seedNonce(harness.nonceModel, {
        address: nonceAddress,
        userId: member,
        purpose: 'social_link',
      });

      const error = await refusal(
        harness.service.proveForSignInAdd({
          userId: member.toHexString(),
          purpose: 'social_link',
          miniPay: signed(signer, { nonce }),
        }),
      );

      expect(error.getResponse()).toMatchObject({ code: 'SIGN_IN_MISMATCH' });
      expect(harness.nonceModel.rows).toHaveLength(1);
      expect(harness.proofModel.rows).toHaveLength(0);
    },
  );

  it('counts the wallet a MiniPay sign-up was created with, even after another wallet was linked from Profile', async () => {
    const harness = makeHarness();

    await miniPayProof(harness, MEMBER_MP_SWAPPED, 'social_link', WALLET_OLD);

    expect(harness.proofModel.rows).toHaveLength(1);
  });

  it('refuses a nonce issued before the last sign out everywhere, and leaves it unspent', async () => {
    const harness = makeHarness();
    const now = new Date();
    const member = harness.byId(MEMBER_MP);
    if (member) member.sessions_revoked_at = now;
    const nonce = seedNonce(harness.nonceModel, {
      address: lower(WALLET),
      userId: MEMBER_MP,
      purpose: 'social_link',
      createdAt: new Date(now.getTime() - 30_000),
    });

    const error = await refusal(
      harness.service.proveForSignInAdd(
        {
          userId: MEMBER_MP.toHexString(),
          purpose: 'social_link',
          miniPay: signed(WALLET, { nonce, issuedAt: now }),
        },
        now,
      ),
    );

    expect(error.getResponse()).toMatchObject({
      code: 'FRESH_SIGN_IN_REQUIRED',
    });
    expect(harness.nonceModel.rows).toHaveLength(1);
    expect(harness.proofModel.rows).toHaveLength(0);
  });

  it('accepts a nonce issued after an earlier sign out everywhere', async () => {
    const harness = makeHarness();
    const now = new Date();
    const member = harness.byId(MEMBER_MP);
    if (member) member.sessions_revoked_at = new Date(now.getTime() - 600_000);

    await miniPayProof(harness, MEMBER_MP, 'social_link', WALLET, now);

    expect(harness.proofModel.rows).toHaveLength(1);
  });

  it('asks for exactly one way to prove it, and spends nothing', async () => {
    const harness = makeHarness();
    const nonce = seedNonce(harness.nonceModel, {
      address: lower(WALLET),
      userId: MEMBER_MP,
      purpose: 'social_link',
    });
    const miniPay = signed(WALLET, { nonce });

    for (const extra of [
      { tempToken: 'otp-temp' },
      { firebaseIdToken: 'pw-main-stale' },
      { lineIdToken: 'a.b.c' },
      {
        telegram: {
          id: 1,
          first_name: 'T',
          auth_date: nowSeconds(),
          hash: 'h',
        },
      },
    ]) {
      const error = await refusal(
        harness.service.proveForSignInAdd({
          userId: MEMBER_MP.toHexString(),
          purpose: 'social_link',
          miniPay,
          ...extra,
        } as never),
      );
      expect(error.getResponse()).toMatchObject({
        code: 'PROOF_METHOD_REQUIRED',
      });
    }
    expect(harness.nonceModel.findOneAndDelete).not.toHaveBeenCalled();
    expect(harness.nonceModel.rows).toHaveLength(1);
  });

  it.each([
    [
      'SIWE_EXPECTED_DOMAIN is not set',
      () => {
        delete process.env.SIWE_EXPECTED_DOMAIN;
      },
    ],
    [
      'CHAIN_ID_WITHDRAW_CELO is not a chain id',
      () => {
        process.env.CHAIN_ID_WITHDRAW_CELO = 'celo';
      },
    ],
  ] as const)(
    'answers 503 when %s, and spends and issues nothing',
    async (_what, misconfigure) => {
      const harness = makeHarness();
      const nonce = seedNonce(harness.nonceModel, {
        address: lower(WALLET),
        userId: MEMBER_MP,
        purpose: 'social_link',
      });
      const miniPay = signed(WALLET, { nonce });
      misconfigure();

      const error = await refusal(
        harness.service.proveForSignInAdd({
          userId: MEMBER_MP.toHexString(),
          purpose: 'social_link',
          miniPay,
        }),
      );

      expect(error.getStatus()).toBe(503);
      expect(harness.nonceModel.findOneAndDelete).not.toHaveBeenCalled();
      expect(harness.nonceModel.rows).toHaveLength(1);
      expect(harness.proofModel.rows).toHaveLength(0);
    },
  );

  it('with MiniPay off on this environment, sends a MiniPay-only member to support and spends nothing', async () => {
    delete process.env.MINIPAY_ENABLED;
    const harness = makeHarness();
    const only = seedNonce(harness.nonceModel, {
      address: lower(WALLET),
      userId: MEMBER_MP,
      purpose: 'social_link',
    });
    const withEmail = seedNonce(harness.nonceModel, {
      address: lower(WALLET_EMAIL),
      userId: MEMBER_MP_EMAIL,
      purpose: 'social_link',
    });

    const onlyError = await refusal(
      harness.service.proveForSignInAdd({
        userId: MEMBER_MP.toHexString(),
        purpose: 'social_link',
        miniPay: signed(WALLET, { nonce: only }),
      }),
    );
    const emailError = await refusal(
      harness.service.proveForSignInAdd({
        userId: MEMBER_MP_EMAIL.toHexString(),
        purpose: 'social_link',
        miniPay: signed(WALLET_EMAIL, { nonce: withEmail }),
      }),
    );

    expect(onlyError.getResponse()).toMatchObject({ code: 'SUPPORT_REQUIRED' });
    expect(emailError.getResponse()).toMatchObject({
      code: 'PROOF_METHOD_NOT_AVAILABLE',
    });
    expect(harness.nonceModel.rows).toHaveLength(2);
    expect(harness.proofModel.rows).toHaveLength(0);
  });

  it('answers 500 and issues nothing when the nonce cannot be spent', async () => {
    const harness = makeHarness();
    const nonce = seedNonce(harness.nonceModel, {
      address: lower(WALLET),
      userId: MEMBER_MP,
      purpose: 'social_link',
    });
    harness.nonceModel.findOneAndDelete.mockRejectedValueOnce(
      new Error('connection reset'),
    );

    const error = await refusal(
      harness.service.proveForSignInAdd({
        userId: MEMBER_MP.toHexString(),
        purpose: 'social_link',
        miniPay: signed(WALLET, { nonce }),
      }),
    );

    expect(error.getStatus()).toBe(500);
    expect(harness.proofModel.rows).toHaveLength(0);
  });

  it('lets only one of two concurrent proofs spend the same nonce', async () => {
    const harness = makeHarness();
    const nonce = seedNonce(harness.nonceModel, {
      address: lower(WALLET),
      userId: MEMBER_MP,
      purpose: 'social_link',
    });
    const miniPay = signed(WALLET, { nonce });
    const prove = () =>
      harness.service.proveForSignInAdd({
        userId: MEMBER_MP.toHexString(),
        purpose: 'social_link',
        miniPay,
      });

    const results = await Promise.allSettled([prove(), prove()]);

    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(harness.proofModel.rows).toHaveLength(1);
  });

  it('PIN: with both switches off, GET /auth/social-links lists no MiniPay method, as today', async () => {
    delete process.env[ADD_SIGN_IN_STEP_UP_ENABLED_ENV];
    delete process.env[PHONE_ADD_STEP_UP_ENABLED_ENV];
    const { service } = makeHarness();

    await expect(
      service.getSocialLinks(MEMBER_MP.toHexString()),
    ).resolves.toMatchObject({ step_up_methods: [] });
    await expect(
      service.getSocialLinks(MEMBER_MP_EMAIL.toHexString()),
    ).resolves.toMatchObject({ step_up_methods: ['email_code'] });
  });

  it('lists minipay in GET /auth/social-links for the main MiniPay wallet only, while a switch is on and MiniPay is on', async () => {
    const { service } = makeHarness();
    const listed = async (member: Types.ObjectId) =>
      (await service.getSocialLinks(member.toHexString())).step_up_methods;

    expect(await listed(MEMBER_MP)).toEqual(['minipay']);
    expect(await listed(MEMBER_MP_EMAIL)).toEqual(['email_code', 'minipay']);
    expect(await listed(MEMBER_MP_LINKED)).toEqual(['email_code']);
    expect(await listed(MEMBER_MP_SWAPPED)).toEqual(['email_code', 'minipay']);
    expect(await listed(MEMBER_MP_CASED)).toEqual(['email_code']);

    delete process.env[ADD_SIGN_IN_STEP_UP_ENABLED_ENV];
    process.env[PHONE_ADD_STEP_UP_ENABLED_ENV] = '1';
    expect(await listed(MEMBER_MP)).toEqual(['minipay']);

    delete process.env.MINIPAY_ENABLED;
    expect(await listed(MEMBER_MP)).toEqual([]);
  });
});

describe('POST /auth/reauth/minipay-nonce: a nonce bound to the member, the main wallet and one add route (#3670 slice 2c)', () => {
  it('issues a 32-character nonce for the main MiniPay wallet, bound to the member and the purpose, which then proves a first phone', async () => {
    const harness = makeHarness();

    const { nonce } = await harness.service.issueMiniPayReauthNonce({
      userId: MEMBER_MP.toHexString(),
      purpose: 'phone_add',
    });

    expect(nonce).toMatch(/^[0-9a-f]{32}$/);
    expect(harness.nonceModel.rows).toHaveLength(1);
    expect(harness.nonceModel.rows[0]).toMatchObject({
      nonce,
      address: lower(WALLET),
      purpose: 'phone_add',
    });
    expect(
      (harness.nonceModel.rows[0].user_id as Types.ObjectId).equals(MEMBER_MP),
    ).toBe(true);

    await harness.service.proveForPhoneAdd({
      userId: MEMBER_MP.toHexString(),
      miniPay: signed(WALLET, { nonce }),
    });

    expect(harness.proofModel.rows[0]).toMatchObject({
      purpose: 'phone_add',
      method: 'minipay',
    });
    expect(harness.nonceModel.rows).toHaveLength(0);
  });

  it('issues a new nonce on each call', async () => {
    const harness = makeHarness();

    const first = await harness.service.issueMiniPayReauthNonce({
      userId: MEMBER_MP.toHexString(),
      purpose: 'social_link',
    });
    const second = await harness.service.issueMiniPayReauthNonce({
      userId: MEMBER_MP.toHexString(),
      purpose: 'social_link',
    });

    expect(first.nonce).not.toBe(second.nonce);
    expect(harness.nonceModel.rows).toHaveLength(2);
  });

  it.each([...ADD_SIGN_IN_PURPOSES])(
    'stores exactly the requested %s purpose on the nonce, so only that route can spend it',
    async (purpose) => {
      const harness = makeHarness();

      const { nonce } = await harness.service.issueMiniPayReauthNonce({
        userId: MEMBER_MP.toHexString(),
        purpose,
      });

      expect(harness.nonceModel.rows).toHaveLength(1);
      expect(harness.nonceModel.rows[0]).toMatchObject({ nonce, purpose });
    },
  );

  it('binds the nonce to the main wallet, not the editable address: the main wallet proves, and the address wallet gets SIGN_IN_MISMATCH', async () => {
    const harness = makeHarness();

    // MEMBER_MP_SWAPPED: id_firebase is minipay:<WALLET_OLD>, address is <WALLET_NEW>.
    const { nonce } = await harness.service.issueMiniPayReauthNonce({
      userId: MEMBER_MP_SWAPPED.toHexString(),
      purpose: 'social_link',
    });
    expect(harness.nonceModel.rows[0]).toMatchObject({
      nonce,
      address: lower(WALLET_OLD),
      purpose: 'social_link',
    });

    const error = await refusal(
      harness.service.proveForSignInAdd({
        userId: MEMBER_MP_SWAPPED.toHexString(),
        purpose: 'social_link',
        miniPay: signed(WALLET_NEW, { nonce }),
      }),
    );

    expect(error.getResponse()).toMatchObject({ code: 'SIGN_IN_MISMATCH' });
    expect(harness.nonceModel.rows).toHaveLength(1);
    expect(harness.proofModel.rows).toHaveLength(0);

    await harness.service.proveForSignInAdd({
      userId: MEMBER_MP_SWAPPED.toHexString(),
      purpose: 'social_link',
      miniPay: signed(WALLET_OLD, { nonce }),
    });

    expect(harness.proofModel.rows).toHaveLength(1);
    expect(harness.proofModel.rows[0]).toMatchObject({
      purpose: 'social_link',
      method: 'minipay',
    });
    expect(harness.nonceModel.rows).toHaveLength(0);
  });

  it.each([
    [
      'a member whose wallet was linked from Profile',
      'PROOF_METHOD_NOT_AVAILABLE',
      MEMBER_MP_LINKED,
    ],
    [
      'a MiniPay row whose id_firebase is not lower case',
      'PROOF_METHOD_NOT_AVAILABLE',
      MEMBER_MP_CASED,
    ],
    ['a member with no proof that counts', 'SUPPORT_REQUIRED', MEMBER_NONE],
  ] as const)(
    'refuses %s with %s, and stores nothing',
    async (_what, code, member) => {
      const harness = makeHarness();

      const error = await refusal(
        harness.service.issueMiniPayReauthNonce({
          userId: member.toHexString(),
          purpose: 'social_link',
        }),
      );

      expect(error.getResponse()).toMatchObject({ code });
      expect(harness.nonceModel.create).not.toHaveBeenCalled();
    },
  );

  it('with both switches off, answers PROOF_METHOD_NOT_AVAILABLE before reading the account, and stores nothing', async () => {
    delete process.env[ADD_SIGN_IN_STEP_UP_ENABLED_ENV];
    delete process.env[PHONE_ADD_STEP_UP_ENABLED_ENV];
    const harness = makeHarness();

    const error = await refusal(
      harness.service.issueMiniPayReauthNonce({
        userId: MEMBER_MP.toHexString(),
        purpose: 'phone_add',
      }),
    );

    expect(error.getStatus()).toBe(400);
    expect(error.getResponse()).toMatchObject({
      code: 'PROOF_METHOD_NOT_AVAILABLE',
    });
    expect(harness.findOne).not.toHaveBeenCalled();
    expect(harness.nonceModel.create).not.toHaveBeenCalled();
  });

  it('with MiniPay off, sends a MiniPay-only member to support, and stores nothing', async () => {
    delete process.env.MINIPAY_ENABLED;
    const harness = makeHarness();

    const onlyError = await refusal(
      harness.service.issueMiniPayReauthNonce({
        userId: MEMBER_MP.toHexString(),
        purpose: 'phone_add',
      }),
    );
    const emailError = await refusal(
      harness.service.issueMiniPayReauthNonce({
        userId: MEMBER_MP_EMAIL.toHexString(),
        purpose: 'phone_add',
      }),
    );

    expect(onlyError.getResponse()).toMatchObject({ code: 'SUPPORT_REQUIRED' });
    expect(emailError.getResponse()).toMatchObject({
      code: 'PROOF_METHOD_NOT_AVAILABLE',
    });
    expect(harness.nonceModel.create).not.toHaveBeenCalled();
  });

  it('refuses a purpose that is not an add route before reading the account', async () => {
    const harness = makeHarness();

    const error = await refusal(
      harness.service.issueMiniPayReauthNonce({
        userId: MEMBER_MP.toHexString(),
        purpose: 'email_change' as never,
      }),
    );

    expect(error.getResponse()).toMatchObject({
      code: 'PROOF_PURPOSE_INVALID',
    });
    expect(harness.findOne).not.toHaveBeenCalled();
    expect(harness.nonceModel.create).not.toHaveBeenCalled();
  });
});

describe('with both switches off, every MiniPay body answers PROOF_METHOD_NOT_AVAILABLE before the account is read (#3670 slice 2c)', () => {
  beforeEach(() => {
    delete process.env[ADD_SIGN_IN_STEP_UP_ENABLED_ENV];
    delete process.env[PHONE_ADD_STEP_UP_ENABLED_ENV];
  });

  // The switch-off gate in proveForSignInAdd runs before the account is read,
  // before any signature check and before any nonce is spent, so every case
  // answers the same way.
  it.each([
    ['a message that is not SIWE', MEMBER_MP_EMAIL, WALLET_EMAIL, false, false],
    [
      'a genuine signature from a MiniPay-only member',
      MEMBER_MP,
      WALLET,
      true,
      false,
    ],
    [
      'a genuine signature by a wallet linked from Profile',
      MEMBER_MP_LINKED,
      WALLET_LINKED,
      true,
      false,
    ],
    [
      'a genuine signature while the SIWE domain is not set',
      MEMBER_MP,
      WALLET,
      true,
      true,
    ],
  ] as const)(
    'answers %s with PROOF_METHOD_NOT_AVAILABLE, and reads, spends and issues nothing',
    async (_what, member, signer, genuine, unsetDomain) => {
      const harness = makeHarness();
      const nonce = seedNonce(harness.nonceModel, {
        address: lower(signer),
        userId: member,
        purpose: 'social_link',
      });
      const miniPay = genuine
        ? signed(signer, { nonce })
        : { message: 'hello', signature: `0x${'00'.repeat(65)}` };
      if (unsetDomain) delete process.env.SIWE_EXPECTED_DOMAIN;

      const error = await refusal(
        harness.service.proveForSignInAdd({
          userId: member.toHexString(),
          purpose: 'social_link',
          miniPay,
        }),
      );

      expect(error.getStatus()).toBe(400);
      expect(error.getResponse()).toMatchObject({
        code: 'PROOF_METHOD_NOT_AVAILABLE',
      });
      expect(harness.findOne).not.toHaveBeenCalled();
      expect(harness.nonceModel.findOneAndDelete).not.toHaveBeenCalled();
      expect(harness.nonceModel.rows).toHaveLength(1);
      expect(harness.proofModel.rows).toHaveLength(0);
    },
  );

  it('answers the same on POST /auth/reauth/add-phone', async () => {
    const harness = makeHarness();
    const nonce = seedNonce(harness.nonceModel, {
      address: lower(WALLET),
      userId: MEMBER_MP,
      purpose: 'phone_add',
    });

    const error = await refusal(
      harness.service.proveForPhoneAdd({
        userId: MEMBER_MP.toHexString(),
        miniPay: signed(WALLET, { nonce }),
      }),
    );

    expect(error.getResponse()).toMatchObject({
      code: 'PROOF_METHOD_NOT_AVAILABLE',
    });
    expect(harness.findOne).not.toHaveBeenCalled();
    expect(harness.proofModel.rows).toHaveLength(0);
  });
});

describe('spending a MiniPay-earned proof (#3670 slice 2c)', () => {
  it('adds a first phone with it, spends it, and refuses it a second time', async () => {
    const harness = makeHarness();
    const nonce = seedNonce(harness.nonceModel, {
      address: lower(WALLET),
      userId: MEMBER_MP,
      purpose: 'phone_add',
    });
    const { reauth_proof } = await harness.service.proveForPhoneAdd({
      userId: MEMBER_MP.toHexString(),
      miniPay: signed(WALLET, { nonce }),
    });

    await expect(
      harness.service.verifyPhone(
        'new-number',
        MEMBER_MP.toHexString(),
        reauth_proof,
      ),
    ).resolves.toMatchObject({ user: { verified_phone_e164: NEW_PHONE } });
    expect(harness.proofModel.rows[0]).toMatchObject({
      purpose: 'phone_add',
      status: 'consumed',
    });

    // The phone is removed again, so the next add is a first phone once more.
    const member = harness.byId(MEMBER_MP);
    if (member) {
      delete member.verified_phone_e164;
      delete member.mobile;
    }
    const error = await refusal(
      harness.service.verifyPhone(
        'new-number',
        MEMBER_MP.toHexString(),
        reauth_proof,
      ),
    );
    expect(error.getResponse()).toMatchObject({
      code: 'ADD_PHONE_PROOF_REQUIRED',
    });
  });

  it('asks a MiniPay-only member for a proof instead of sending them to support', async () => {
    const harness = makeHarness();

    const error = await refusal(
      harness.service.verifyPhone('new-number', MEMBER_MP.toHexString()),
    );

    expect(error.getResponse()).toMatchObject({
      code: 'ADD_PHONE_PROOF_REQUIRED',
    });
    expect(harness.claimVerifiedPhone).not.toHaveBeenCalled();
  });

  it("refuses another member's MiniPay-earned proof", async () => {
    const harness = makeHarness();
    const nonce = seedNonce(harness.nonceModel, {
      address: lower(WALLET_TWO),
      userId: MEMBER_MP_TWO,
      purpose: 'phone_add',
    });
    const { reauth_proof } = await harness.service.proveForPhoneAdd({
      userId: MEMBER_MP_TWO.toHexString(),
      miniPay: signed(WALLET_TWO, { nonce }),
    });

    const error = await refusal(
      harness.service.verifyPhone(
        'new-number',
        MEMBER_MP.toHexString(),
        reauth_proof,
      ),
    );

    expect(error.getResponse()).toMatchObject({
      code: 'ADD_PHONE_PROOF_REQUIRED',
    });
    expect(harness.claimVerifiedPhone).not.toHaveBeenCalled();
  });
});

describe('a nonce minted for a proof never signs in or links (#3670 slice 2c)', () => {
  it('POST /auth/minipay-siwe refuses it and leaves it for the proof', async () => {
    const harness = makeHarness();
    const nonce = seedNonce(harness.nonceModel, {
      address: lower(WALLET),
      userId: MEMBER_MP,
      purpose: 'social_link',
    });
    const miniPay = signed(WALLET, { nonce });

    await expect(
      harness.service.signInMiniPaySiwe({
        address: lower(WALLET),
        ...miniPay,
      } as never),
    ).rejects.toMatchObject({
      message: 'Your wallet sign-in request expired.',
    });
    expect(harness.nonceModel.rows).toHaveLength(1);

    await harness.service.proveForSignInAdd({
      userId: MEMBER_MP.toHexString(),
      purpose: 'social_link',
      miniPay,
    });
    expect(harness.proofModel.rows).toHaveLength(1);
    expect(harness.nonceModel.rows).toHaveLength(0);
  });

  it('POST /auth/identities/minipay/link refuses it and leaves it for the proof', async () => {
    const harness = makeHarness();
    const nonce = seedNonce(harness.nonceModel, {
      address: lower(WALLET),
      userId: MEMBER_MP,
      purpose: 'minipay_link',
    });
    const miniPay = signed(WALLET, { nonce });

    // Another member's session tries to link this wallet with it.
    await expect(
      harness.service.linkMiniPayIdentity(MEMBER_MP_LINKED.toHexString(), {
        address: lower(WALLET),
        ...miniPay,
      }),
    ).rejects.toMatchObject({
      message: 'Your wallet sign-in request expired.',
    });
    expect(harness.nonceModel.rows).toHaveLength(1);
    expect(harness.userIdentityService.link).not.toHaveBeenCalled();
  });
});

describe('the proof store, the nonce store, the request bodies and the routes (#3670 slice 2c)', () => {
  it('stores a proof made by a MiniPay wallet signature, for every add purpose', async () => {
    const Model = mongoose.model('ReauthProofMiniPaySpec', ReauthProofSchema);
    for (const purpose of ADD_SIGN_IN_PURPOSES) {
      const doc = new Model({
        proof_hash: 'a'.repeat(64),
        user_id: MEMBER_MP,
        purpose,
        method: 'minipay',
        subject_hash: 'b'.repeat(64),
        status: 'issued',
        issued_at: new Date(),
        expires_at: new Date(Date.now() + REAUTH_PROOF_TTL_MS),
      });
      await expect(doc.validate()).resolves.toBeUndefined();
    }
  });

  it('stores a proof nonce with its member and purpose, and a sign-in nonce without them', async () => {
    const Model = mongoose.model('SiweNonceMiniPaySpec', SiweNonceSchema);

    const proofNonce = new Model({
      nonce: 'a'.repeat(32),
      address: lower(WALLET),
      user_id: MEMBER_MP.toHexString(),
      purpose: 'phone_add',
    });
    await expect(proofNonce.validate()).resolves.toBeUndefined();
    expect(proofNonce.user_id).toBeInstanceOf(Types.ObjectId);
    expect(String(proofNonce.user_id)).toBe(MEMBER_MP.toHexString());
    expect(proofNonce.purpose).toBe('phone_add');

    const signInNonce = new Model({
      nonce: 'b'.repeat(32),
      address: lower(WALLET),
    });
    await expect(signInNonce.validate()).resolves.toBeUndefined();
    expect(signInNonce.user_id).toBeUndefined();
    expect(signInNonce.purpose).toBeUndefined();

    const badPurpose = new Model({
      nonce: 'c'.repeat(32),
      address: lower(WALLET),
      purpose: 'email_change',
    });
    await expect(badPurpose.validate()).rejects.toThrow();
  });

  it('takes a MiniPay message and signature in both bodies', async () => {
    const options = { whitelist: true, forbidNonWhitelisted: true };
    const minipay = signed(WALLET, { nonce: 'a'.repeat(32) });

    expect(
      await validate(
        plainToInstance(ProveForSignInAddDto, {
          purpose: 'social_link',
          minipay,
        }),
        options,
      ),
    ).toEqual([]);
    expect(
      await validate(
        plainToInstance(ProveForPhoneAddDto, {
          minipay: { message: 'x'.repeat(4096), signature: minipay.signature },
        }),
        options,
      ),
    ).toEqual([]);
  });

  it('PIN: refuses a MiniPay body that is not an object, has an extra field, a message that is too long, or a signature that is not 65 bytes of hex', async () => {
    const options = { whitelist: true, forbidNonWhitelisted: true };
    const { message, signature } = signed(WALLET, { nonce: 'a'.repeat(32) });

    for (const minipay of [
      'not-an-object',
      { message, signature, address: lower(WALLET) },
      { message: 'x'.repeat(4097), signature },
      { message, signature: signature.slice(0, -2) },
      { message, signature: `${signature.slice(0, -1)}z` },
    ]) {
      const errors = await validate(
        plainToInstance(ProveForSignInAddDto, {
          purpose: 'social_link',
          minipay,
        }),
        options,
      );
      expect(errors.map((error) => error.property)).toContain('minipay');
    }
  });

  it('takes one add route as the nonce purpose, and nothing else', async () => {
    const options = { whitelist: true, forbidNonWhitelisted: true };

    for (const purpose of ADD_SIGN_IN_PURPOSES) {
      expect(
        await validate(
          plainToInstance(MiniPayReauthNonceDto, { purpose }),
          options,
        ),
      ).toEqual([]);
    }
    for (const body of [
      {},
      { purpose: 'email_change' },
      { purpose: 'SOCIAL_LINK' },
      { purpose: 'phone_add', address: lower(WALLET) },
    ]) {
      const errors = await validate(
        plainToInstance(MiniPayReauthNonceDto, body),
        options,
      );
      expect(errors.length).toBeGreaterThan(0);
    }
  });

  it('guards the nonce route like the proof routes: Firebase auth, then Terms, then 5 a minute per member (30 per client)', () => {
    const proto = AuthController.prototype as unknown as Record<
      string,
      (...args: unknown[]) => unknown
    >;

    expect(
      Reflect.getMetadata(GUARDS_METADATA, proto.issueMiniPayReauthNonce),
    ).toEqual([FirebaseAuthGuard, TermsAcceptanceGuard, RateLimitGuard]);
    expect(
      Reflect.getMetadata(RATE_LIMIT_KEY, proto.issueMiniPayReauthNonce),
    ).toMatchObject({
      windowMs: 60_000,
      max: 5,
      authenticatedPrincipal: { maxPerClient: 30 },
    });
  });

  it('passes the MiniPay body from both proof routes, and the purpose to the nonce route', async () => {
    const auth = {
      proveForSignInAdd: jest.fn().mockResolvedValue({}),
      proveForPhoneAdd: jest.fn().mockResolvedValue({}),
      issueMiniPayReauthNonce: jest.fn().mockResolvedValue({ nonce: 'n' }),
    };
    const controller = new AuthController(
      auth as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
    );
    const req = { user: { sub: MEMBER_MP.toHexString() } } as never;
    const minipay = signed(WALLET, { nonce: 'a'.repeat(32) });

    await controller.proveForSignInAdd(req, {
      purpose: 'social_link',
      minipay,
    });
    await controller.proveForPhoneAdd(req, { minipay });
    await expect(
      controller.issueMiniPayReauthNonce(req, { purpose: 'line_link' }),
    ).resolves.toEqual({ nonce: 'n' });

    expect(auth.proveForSignInAdd).toHaveBeenCalledWith({
      userId: MEMBER_MP.toHexString(),
      purpose: 'social_link',
      tempToken: undefined,
      firebaseIdToken: undefined,
      telegram: undefined,
      lineIdToken: undefined,
      miniPay: minipay,
    });
    expect(auth.proveForPhoneAdd).toHaveBeenCalledWith({
      userId: MEMBER_MP.toHexString(),
      tempToken: undefined,
      firebaseIdToken: undefined,
      telegram: undefined,
      lineIdToken: undefined,
      miniPay: minipay,
    });
    expect(auth.issueMiniPayReauthNonce).toHaveBeenCalledWith({
      userId: MEMBER_MP.toHexString(),
      purpose: 'line_link',
    });
  });

  it('PIN: every code the MiniPay proof and its nonce answer with reaches the app', () => {
    for (const code of [
      'FRESH_SIGN_IN_REQUIRED',
      'SIGN_IN_MISMATCH',
      'PROOF_METHOD_REQUIRED',
      'PROOF_METHOD_NOT_AVAILABLE',
      'PROOF_PURPOSE_INVALID',
      'SUPPORT_REQUIRED',
    ]) {
      expect(AUTH_FLOW_ERROR_CODES).toContain(code);
    }
  });

  it('never logs the message, the signature, the nonce or the wallet', async () => {
    const lines: string[] = [];
    const spies = (['log', 'warn', 'error', 'debug'] as const).map((level) =>
      jest
        .spyOn(Logger.prototype, level)
        .mockImplementation((...args: unknown[]) => {
          lines.push(args.map(String).join(' '));
        }),
    );
    try {
      const harness = makeHarness();
      const nonce = seedNonce(harness.nonceModel, {
        address: lower(WALLET),
        userId: MEMBER_MP,
        purpose: 'social_link',
      });
      const miniPay = signed(WALLET, { nonce });
      const stale = signed(WALLET, {
        nonce,
        issuedAt: new Date(Date.now() - 3_600_000),
      });
      const forged = {
        message: miniPay.message,
        signature: `0x${'00'.repeat(65)}`,
      };
      const prove = (body: { message: string; signature: string }) =>
        harness.service.proveForSignInAdd({
          userId: MEMBER_MP.toHexString(),
          purpose: 'social_link',
          miniPay: body,
        });

      await prove(miniPay);
      await refusal(prove(miniPay));
      await refusal(prove(stale));
      await refusal(prove(forged));

      expect(lines.length).toBeGreaterThan(0);
      for (const line of lines) {
        expect(line).not.toContain(nonce);
        expect(line).not.toContain(miniPay.signature.slice(2, 34));
        expect(line).not.toContain(lower(WALLET));
        expect(line).not.toContain(WALLET.address);
        expect(line).not.toContain(DOMAIN);
      }
    } finally {
      for (const spy of spies) spy.mockRestore();
    }
  });
});
