import 'reflect-metadata';

import { randomBytes } from 'node:crypto';

import { ConflictException, HttpException } from '@nestjs/common';
import { ethers } from 'ethers';
import { Types } from 'mongoose';

// Firebase is never reached by MiniPay sign-in. It is mocked as the other
// MiniPay specs mock it, so importing AuthService loads no Firebase Admin. The
// wallet signatures (ethers), the SIWE checks and the sign-in run for real.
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

import { AuthService } from './auth.service';
import { MongoSiweNonceAdapter } from './siwe-nonce.mongo.adapter';

type Row = Record<string, unknown>;

type IdentityRow = {
  user_id: Types.ObjectId;
  provider: string;
  external_user_id: string;
  released: boolean;
};

type Member = {
  _id: Types.ObjectId;
  id_firebase: string;
  provider: string;
  address: string;
  disabled: boolean;
  anonymized_at: Date | null;
  /** #4336 slice C: set on an account merged into another one. */
  merged_into_user_id?: Types.ObjectId;
};

const DOMAIN = 'app.gogocash.co';
const CHAIN_ID = 42220;
const ERASED_AT = new Date('2026-10-01T03:00:00.000Z');

const testWallet = (byte: string) => new ethers.Wallet(`0x${byte.repeat(32)}`);
const WALLET_ERASED = testWallet('c1');
const WALLET_DISABLED = testWallet('c2');
const WALLET_REENABLED = testWallet('c3');
const WALLET_PURGED = testWallet('c4');
const WALLET_LIVE = testWallet('c5');
const WALLET_MERGED = testWallet('c6');
const WALLET_MERGED_DISABLED = testWallet('c7');
const lower = (signer: ethers.Wallet) => signer.address.toLowerCase();

const oid = (suffix: string) => new Types.ObjectId(suffix.padStart(24, '0'));
const MEMBER_ERASED = oid('e1');
const MEMBER_DISABLED = oid('e2');
const MEMBER_REENABLED = oid('e3');
const MEMBER_PURGED = oid('e4');
const MEMBER_LIVE = oid('e5');
const MEMBER_MERGED = oid('e6');
const MEMBER_MERGED_DISABLED = oid('e7');

/** Evaluates a filter the way Mongo would, for the operators these fakes get. */
function matches(row: Row, filter: Row): boolean {
  return Object.entries(filter).every(([key, condition]) => {
    const value = row[key];
    if (condition && typeof condition === 'object') {
      if ('$exists' in condition) {
        const exists = (condition as { $exists: boolean }).$exists;
        return exists ? value !== undefined : value === undefined;
      }
      if ('$gte' in condition) {
        return (
          value instanceof Date &&
          value.getTime() >= (condition as { $gte: Date }).$gte.getTime()
        );
      }
      return false;
    }
    return value === condition;
  });
}

/**
 * The `siwenonces` store, faked: `findOneAndDelete` removes and returns the
 * first row the filter matches, so a nonce is spent once.
 */
function makeNonceModel() {
  const rows: Row[] = [];
  return {
    rows,
    findOneAndDelete: jest.fn(async (filter: Row) => {
      const index = rows.findIndex((row) => matches(row, filter));
      if (index === -1) return null;
      const [row] = rows.splice(index, 1);
      return row;
    }),
  };
}

/**
 * The `user_identities` registry with UserIdentityService's rules for the
 * calls MiniPay sign-in makes: an active-only lookup, and a `link` that is
 * idempotent for its owner and refused for anyone else.
 */
function makeIdentityService(rows: IdentityRow[]) {
  const activeRow = (provider: string, external: string) =>
    rows.find(
      (row) =>
        row.provider === provider &&
        row.external_user_id === external &&
        !row.released,
    );
  return {
    rows,
    findByProviderExternal: jest.fn(
      async (provider: string, external: string) => {
        const key = String(external ?? '')
          .trim()
          .toLowerCase();
        return key ? (activeRow(provider, key) ?? null) : null;
      },
    ),
    link: jest.fn(
      async (input: {
        user_id: Types.ObjectId;
        provider: string;
        external_user_id: string;
      }) => {
        const key = input.external_user_id.trim().toLowerCase();
        const current = activeRow(input.provider, key);
        if (current) {
          if (current.user_id.equals(input.user_id)) return current;
          throw new ConflictException(
            'This identity is already linked to another GoGoCash member.',
          );
        }
        const row: IdentityRow = {
          user_id: new Types.ObjectId(String(input.user_id)),
          provider: input.provider,
          external_user_id: key,
          released: false,
        };
        rows.push(row);
        return row;
      },
    ),
  };
}

function makeHarness(
  options: {
    /** An account a registration raced and got back (`created: false`). */
    raced?: Member;
  } = {},
) {
  const erasedFirebaseId = (id: Types.ObjectId) =>
    `deleted:${id.toHexString()}`;
  const members: Member[] = [
    // A MiniPay sign-up as erasure on main leaves it: id_firebase rewritten,
    // address blanked, disabled and anonymized in one write, and its
    // user_identities row still active (#4644).
    {
      _id: MEMBER_ERASED,
      id_firebase: erasedFirebaseId(MEMBER_ERASED),
      provider: 'minipay',
      address: '',
      disabled: true,
      anonymized_at: ERASED_AT,
    },
    // A MiniPay sign-up an admin disabled. Not erased, so its id_firebase
    // still names the wallet.
    {
      _id: MEMBER_DISABLED,
      id_firebase: `minipay:${lower(WALLET_DISABLED)}`,
      provider: 'minipay',
      address: lower(WALLET_DISABLED),
      disabled: true,
      anonymized_at: null,
    },
    // An erased account whose disabled flag was later cleared. Nothing on
    // main does that, but anonymized_at alone must still refuse it.
    {
      _id: MEMBER_REENABLED,
      id_firebase: erasedFirebaseId(MEMBER_REENABLED),
      provider: 'minipay',
      address: '',
      disabled: false,
      anonymized_at: ERASED_AT,
    },
    // An erased MiniPay sign-up whose rows the erasure deleted (this fix).
    {
      _id: MEMBER_PURGED,
      id_firebase: erasedFirebaseId(MEMBER_PURGED),
      provider: 'minipay',
      address: '',
      disabled: true,
      anonymized_at: ERASED_AT,
    },
    // A live MiniPay sign-up.
    {
      _id: MEMBER_LIVE,
      id_firebase: `minipay:${lower(WALLET_LIVE)}`,
      provider: 'minipay',
      address: lower(WALLET_LIVE),
      disabled: false,
      anonymized_at: null,
    },
    // #4336 slice C: a MiniPay sign-up merged into the live member.
    {
      _id: MEMBER_MERGED,
      id_firebase: `minipay:${lower(WALLET_MERGED)}`,
      provider: 'minipay',
      address: lower(WALLET_MERGED),
      disabled: false,
      anonymized_at: null,
      merged_into_user_id: MEMBER_LIVE,
    },
    // Review round 1 F7: a merged MiniPay sign-up an admin disabled. Its own
    // refusal must run before it is forwarded to the live member.
    {
      _id: MEMBER_MERGED_DISABLED,
      id_firebase: `minipay:${lower(WALLET_MERGED_DISABLED)}`,
      provider: 'minipay',
      address: lower(WALLET_MERGED_DISABLED),
      disabled: true,
      anonymized_at: null,
      merged_into_user_id: MEMBER_LIVE,
    },
  ];
  const identity = (
    member: Types.ObjectId,
    signer: ethers.Wallet,
  ): IdentityRow => ({
    user_id: member,
    provider: 'minipay',
    external_user_id: lower(signer),
    released: false,
  });
  const identities = makeIdentityService([
    identity(MEMBER_ERASED, WALLET_ERASED),
    identity(MEMBER_DISABLED, WALLET_DISABLED),
    identity(MEMBER_REENABLED, WALLET_REENABLED),
    identity(MEMBER_LIVE, WALLET_LIVE),
    identity(MEMBER_MERGED, WALLET_MERGED),
    identity(MEMBER_MERGED_DISABLED, WALLET_MERGED_DISABLED),
  ]);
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
  // #4336 review round 1 F2: the raw merge-link read.
  const findMergeLink = jest.fn(async (id: unknown) => {
    const member = [...members, ...(options.raced ? [options.raced] : [])].find(
      (candidate) => candidate._id.equals(String(id)),
    );
    return member
      ? { _id: member._id, merged_into_user_id: member.merged_into_user_id }
      : null;
  });
  const jwtSign = jest.fn(() => 'signed.token');
  const nonceModel = makeNonceModel();
  const unused = {} as never;
  const service = new AuthService(
    { get: jest.fn(() => undefined) } as never,
    { findOne, findMergeLink, update } as never,
    { sign: jwtSign } as never,
    new MongoSiweNonceAdapter(nonceModel as never),
    unused,
    unused,
    {
      registerVerified: jest.fn(async () => {
        if (options.raced) return { user: options.raced, created: false };
        throw new Error('This spec never creates an account.');
      }),
    } as never,
    { registrationTermsAcceptance: jest.fn(async () => ({})) } as never,
    identities as never,
  );
  return { service, byId, update, jwtSign, nonceModel, identities };
}

type Harness = ReturnType<typeof makeHarness>;

/** An EIP-4361 message in the shape apps/app/src/auth/minipaySiwe.ts builds. */
function siweMessage(address: string, nonce: string): string {
  return [
    `${DOMAIN} wants you to sign in with your Ethereum account:`,
    address,
    '',
    'Sign in to GoGoCash with MiniPay.',
    '',
    `URI: https://${DOMAIN}`,
    'Version: 1',
    `Chain ID: ${CHAIN_ID}`,
    `Nonce: ${nonce}`,
    `Issued At: ${new Date().toISOString()}`,
  ].join('\n');
}

/** A MiniPay sign-in with `signer`, over a fresh GET /auth/siwe-nonce nonce. */
function signInWith(harness: Harness, signer: ethers.Wallet) {
  const address = lower(signer);
  const nonce = randomBytes(16).toString('hex');
  harness.nonceModel.rows.push({ nonce, address, createdAt: new Date() });
  const message = siweMessage(address, nonce);
  return harness.service.signInMiniPaySiwe({
    address,
    message,
    signature: signer.signMessageSync(message),
  } as never);
}

/** A MiniPay sign-in that may register (it carries the age attestation). */
function registerWith(harness: Harness, signer: ethers.Wallet) {
  const address = lower(signer);
  const nonce = randomBytes(16).toString('hex');
  harness.nonceModel.rows.push({ nonce, address, createdAt: new Date() });
  const message = siweMessage(address, nonce);
  return harness.service.signInMiniPaySiwe({
    address,
    message,
    signature: signer.signMessageSync(message),
    age_attested: true,
  } as never);
}

async function refusal(promise: Promise<unknown>) {
  const error = await promise.then(
    () => undefined,
    (caught: unknown) => caught,
  );
  expect(error).toBeInstanceOf(HttpException);
  return error as HttpException;
}

const ENV_KEYS = [
  'MINIPAY_ENABLED',
  'SIWE_EXPECTED_DOMAIN',
  'CHAIN_ID_WITHDRAW_CELO',
  'USER_IDENTITIES_READ_PRIMARY',
];
let savedEnv: Record<string, string | undefined> = {};

beforeEach(() => {
  savedEnv = Object.fromEntries(ENV_KEYS.map((key) => [key, process.env[key]]));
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

/** The user_identities read canary (#1060 Phase 11): only 'true' is on. */
function setReadCanary(state: 'off' | 'on') {
  if (state === 'on') process.env.USER_IDENTITIES_READ_PRIMARY = 'true';
  else delete process.env.USER_IDENTITIES_READ_PRIMARY;
}

describe('MiniPay sign-in never writes to a disabled or erased account (#4644)', () => {
  it("with the read canary on, an erased member's wallet is refused before anything is written to the erased account", async () => {
    setReadCanary('on');
    const harness = makeHarness();

    const error = await refusal(signInWith(harness, WALLET_ERASED));

    expect(error.getStatus()).toBe(401);
    // On main the sign-in found the erased account through the row erasure
    // left active, and wrote the wallet back into it before the disabled
    // check refused the session.
    expect(harness.update).not.toHaveBeenCalled();
    expect(harness.byId(MEMBER_ERASED)).toMatchObject({
      address: '',
      provider: 'minipay',
      id_firebase: `deleted:${MEMBER_ERASED.toHexString()}`,
    });
    expect(harness.identities.link).not.toHaveBeenCalled();
    expect(harness.jwtSign).not.toHaveBeenCalled();
    // The nonce is spent before the refusal, so a refused signed message
    // can never be replayed.
    expect(harness.nonceModel.findOneAndDelete).toHaveBeenCalledTimes(1);
    expect(harness.nonceModel.rows).toHaveLength(0);
  });

  it.each(['off', 'on'] as const)(
    'with the read canary %s, a MiniPay sign-up an admin disabled is refused before anything is written to it',
    async (canary) => {
      setReadCanary(canary);
      const harness = makeHarness();

      const error = await refusal(signInWith(harness, WALLET_DISABLED));

      expect(error.getStatus()).toBe(401);
      expect(harness.update).not.toHaveBeenCalled();
      expect(harness.identities.link).not.toHaveBeenCalled();
      expect(harness.nonceModel.findOneAndDelete).toHaveBeenCalledTimes(1);
      expect(harness.nonceModel.rows).toHaveLength(0);
    },
  );

  it('with the read canary on, an erased account whose disabled flag was cleared is still refused, with no write and no session', async () => {
    setReadCanary('on');
    const harness = makeHarness();

    const error = await refusal(signInWith(harness, WALLET_REENABLED));

    expect(error.getStatus()).toBe(401);
    expect(harness.update).not.toHaveBeenCalled();
    expect(harness.jwtSign).not.toHaveBeenCalled();
    expect(harness.nonceModel.findOneAndDelete).toHaveBeenCalledTimes(1);
    expect(harness.nonceModel.rows).toHaveLength(0);
  });

  it.each(['off', 'on'] as const)(
    'PIN: with the read canary %s, once erasure has deleted its rows the wallet finds no account, so it could register again',
    async (canary) => {
      setReadCanary(canary);
      const harness = makeHarness();

      const error = await refusal(signInWith(harness, WALLET_PURGED));

      // A new account needs the age confirmation and this spec gives none, so
      // the sign-in stops before it spends the nonce or writes anything.
      expect(error.getResponse()).toMatchObject({
        code: 'AGE_ATTESTATION_REQUIRED',
      });
      expect(harness.update).not.toHaveBeenCalled();
      expect(harness.nonceModel.rows).toHaveLength(1);
    },
  );

  it.each(['off', 'on'] as const)(
    'PIN: with the read canary %s, a live MiniPay sign-up still signs in and its wallet is written as before',
    async (canary) => {
      setReadCanary(canary);
      const harness = makeHarness();

      const session = await signInWith(harness, WALLET_LIVE);

      expect(session.user._id.equals(MEMBER_LIVE)).toBe(true);
      expect(harness.update).toHaveBeenCalledTimes(1);
      expect(harness.update).toHaveBeenCalledWith(MEMBER_LIVE, {
        address: lower(WALLET_LIVE),
        provider: 'minipay',
      });
    },
  );
});

describe('MiniPay sign-in to a merged account (#4336 slice C)', () => {
  it.each(['off', 'on'] as const)(
    'with the read canary %s, the wallet of an account merged into another opens the kept account, and nothing is written',
    async (canary) => {
      setReadCanary(canary);
      const harness = makeHarness();

      const session = await signInWith(harness, WALLET_MERGED);

      expect(session.user._id.equals(MEMBER_LIVE)).toBe(true);
      expect(session.is_new_user).toBe(false);
      expect(harness.update).not.toHaveBeenCalled();
      expect(harness.identities.link).not.toHaveBeenCalled();
      const minted = harness.jwtSign.mock.calls.map(
        (call) => (call as unknown as [{ userId?: unknown }])[0].userId,
      );
      expect(new Set(minted)).toEqual(new Set([MEMBER_LIVE.toHexString()]));
    },
  );
});

describe('MiniPay sign-in to a disabled merged account (#4336 review round 1 F7)', () => {
  it.each(['off', 'on'] as const)(
    'with the read canary %s, a disabled closed account is refused before it is forwarded, and nothing is written',
    async (canary) => {
      setReadCanary(canary);
      const harness = makeHarness();

      const error = await refusal(signInWith(harness, WALLET_MERGED_DISABLED));

      expect(error.getStatus()).toBe(401);
      expect(harness.update).not.toHaveBeenCalled();
      expect(harness.jwtSign).not.toHaveBeenCalled();
    },
  );
});

// Review round 2 R2-6 (mutant A23): the MiniPay registration hand-back.
describe('MiniPay registration that hands back a merged account (#4336 review round 2)', () => {
  it('given a registration race returns a closed account (created: false) > then the kept account, and the wallet identity is not linked to the closed one', async () => {
    const wallet = testWallet('c8');
    const raced: Member = {
      _id: oid('e8'),
      id_firebase: `minipay:${lower(wallet)}`,
      provider: 'minipay',
      address: lower(wallet),
      disabled: false,
      anonymized_at: null,
      merged_into_user_id: MEMBER_LIVE,
    };
    const harness = makeHarness({ raced });

    const session = await registerWith(harness, wallet);

    expect(session.user._id.equals(MEMBER_LIVE)).toBe(true);
    expect(session.is_new_user).toBe(false);
    expect(harness.identities.link).not.toHaveBeenCalled();
    const minted = harness.jwtSign.mock.calls.map(
      (call) => (call as unknown as [{ userId?: unknown }])[0].userId,
    );
    expect(new Set(minted)).toEqual(new Set([MEMBER_LIVE.toHexString()]));
  });
});
