import 'reflect-metadata';

import { randomBytes } from 'node:crypto';

import {
  ConflictException,
  HttpException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ethers } from 'ethers';
import { Types } from 'mongoose';

// Firebase is never reached by these paths. It is mocked as the other MiniPay
// specs mock it, so importing AuthService loads no Firebase Admin. The wallet
// signatures (ethers), the SIWE checks, MiniPay sign-in, the unlink and its
// policy all run for real.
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
  email?: string;
  email_verified?: boolean;
  verified_phone_e164?: string;
  id_google?: string;
  id_line?: string;
};

const DOMAIN = 'app.gogocash.co';
const CHAIN_ID = 42220;

const testWallet = (byte: string) => new ethers.Wallet(`0x${byte.repeat(32)}`);
const WALLET_PHONE = testWallet('11');
const WALLET_ONLY = testWallet('22');
const WALLET_CLEARED = testWallet('33');
const WALLET_UNLINKED = testWallet('44');
const WALLET_SWAPPED_MAIN = testWallet('55');
const WALLET_SWAPPED_PROFILE = testWallet('66');
const WALLET_PASSWORD_LINKED = testWallet('77');
const WALLET_FIRST = testWallet('88');
const WALLET_SECOND = testWallet('99');
const WALLET_BLANKED = testWallet('aa');
const WALLET_LINE = testWallet('bb');
const lower = (signer: ethers.Wallet) => signer.address.toLowerCase();

const oid = (suffix: string) => new Types.ObjectId(suffix.padStart(24, '0'));
const MEMBER_PHONE = oid('f1');
const MEMBER_ONLY = oid('f2');
const MEMBER_CLEARED = oid('f3');
const MEMBER_UNLINKED = oid('f4');
const MEMBER_SWAPPED = oid('f5');
const MEMBER_PASSWORD = oid('f6');
const MEMBER_TWO_WALLETS = oid('f7');
const MEMBER_BLANKED = oid('f8');
const MEMBER_LINE = oid('f9');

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
 * The `user_identities` registry with UserIdentityService's rules: one active
 * row per wallet, `link` is idempotent for its owner and refused for anyone
 * else, `release` flips the owner's active row to released, and
 * `listForUser` returns a member's active rows.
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
    listForUser: jest.fn(async (userId: Types.ObjectId) =>
      rows.filter((row) => row.user_id.equals(userId) && !row.released),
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
    release: jest.fn(
      async (input: {
        user_id: Types.ObjectId;
        provider: string;
        external_user_id: string;
      }) => {
        const key = String(input.external_user_id ?? '')
          .trim()
          .toLowerCase();
        const current = activeRow(input.provider, key);
        if (current && current.user_id.equals(input.user_id)) {
          current.released = true;
        }
      },
    ),
  };
}

function makeHarness() {
  const members: Member[] = [
    // MiniPay sign-up that later added a verified phone from Profile.
    {
      _id: MEMBER_PHONE,
      id_firebase: `minipay:${lower(WALLET_PHONE)}`,
      provider: 'minipay',
      address: lower(WALLET_PHONE),
      verified_phone_e164: '+66811111111',
    },
    // MiniPay only.
    {
      _id: MEMBER_ONLY,
      id_firebase: `minipay:${lower(WALLET_ONLY)}`,
      provider: 'minipay',
      address: lower(WALLET_ONLY),
    },
    // MiniPay sign-up with a phone whose address column a phone sign-in
    // blanked (signInFirebase writes address '' when the client sends none).
    {
      _id: MEMBER_CLEARED,
      id_firebase: `minipay:${lower(WALLET_CLEARED)}`,
      provider: 'minipay',
      address: '',
      verified_phone_e164: '+66822222222',
    },
    // MiniPay sign-up with Google whose wallet an older build unlinked: the
    // column is blank and the registry row released, id_firebase kept.
    {
      _id: MEMBER_UNLINKED,
      id_firebase: `minipay:${lower(WALLET_UNLINKED)}`,
      provider: 'minipay',
      address: '',
      id_google: 'g-uid-f4',
    },
    // MiniPay sign-up with a phone that then linked another wallet from Profile.
    {
      _id: MEMBER_SWAPPED,
      id_firebase: `minipay:${lower(WALLET_SWAPPED_MAIN)}`,
      provider: 'minipay',
      address: lower(WALLET_SWAPPED_PROFILE),
      verified_phone_e164: '+66833333333',
    },
    // Password sign-up that linked a wallet from Profile.
    {
      _id: MEMBER_PASSWORD,
      id_firebase: 'pw-uid-f6',
      provider: 'password',
      address: lower(WALLET_PASSWORD_LINKED),
      email: 'pw.member@gogocash.co',
      email_verified: true,
    },
    // Password sign-up that linked one wallet from Profile, then another:
    // the second link overwrote the address column and left the first row
    // active.
    {
      _id: MEMBER_TWO_WALLETS,
      id_firebase: 'pw-uid-f7',
      provider: 'password',
      address: lower(WALLET_SECOND),
      email: 'two.wallets@gogocash.co',
      email_verified: true,
    },
    // Google sign-up that linked a wallet from Profile; its next Firebase
    // sign-in blanked the address column (the app sends no address).
    {
      _id: MEMBER_BLANKED,
      id_firebase: 'g-uid-f8',
      provider: 'google.com',
      address: '',
    },
    // LINE sign-up that linked a wallet from Profile.
    {
      _id: MEMBER_LINE,
      id_firebase: 'line_U9',
      provider: 'line',
      address: lower(WALLET_LINE),
      id_line: 'U9',
    },
  ];
  const identity = (
    member: Types.ObjectId,
    signer: ethers.Wallet,
    released = false,
  ): IdentityRow => ({
    user_id: member,
    provider: 'minipay',
    external_user_id: lower(signer),
    released,
  });
  const identities = makeIdentityService([
    identity(MEMBER_PHONE, WALLET_PHONE),
    identity(MEMBER_ONLY, WALLET_ONLY),
    identity(MEMBER_CLEARED, WALLET_CLEARED),
    identity(MEMBER_UNLINKED, WALLET_UNLINKED, true),
    identity(MEMBER_SWAPPED, WALLET_SWAPPED_MAIN),
    identity(MEMBER_SWAPPED, WALLET_SWAPPED_PROFILE),
    identity(MEMBER_PASSWORD, WALLET_PASSWORD_LINKED),
    identity(MEMBER_TWO_WALLETS, WALLET_FIRST),
    identity(MEMBER_TWO_WALLETS, WALLET_SECOND),
    identity(MEMBER_BLANKED, WALLET_BLANKED),
    identity(MEMBER_LINE, WALLET_LINE),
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
  const nonceModel = makeNonceModel();
  const unused = {} as never;
  const service = new AuthService(
    { get: jest.fn(() => undefined) } as never,
    {
      findOne,
      update,
      // #4336 review round 1 F2: the raw merge-link read. Never merged.
      findMergeLink: jest.fn(async (id: unknown) => ({ _id: id })),
    } as never,
    { sign: jest.fn(() => 'signed.token') } as never,
    new MongoSiweNonceAdapter(nonceModel as never),
    unused,
    unused,
    {
      registerVerified: jest.fn(async () => {
        throw new Error('This spec never creates an account.');
      }),
    } as never,
    { registrationTermsAcceptance: jest.fn(async () => ({})) } as never,
    identities as never,
  );
  return { service, byId, update, nonceModel, identities };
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

async function refusal(promise: Promise<unknown>) {
  const error = await promise.then(
    () => undefined,
    (caught: unknown) => caught,
  );
  expect(error).toBeInstanceOf(HttpException);
  return error as HttpException;
}

/** A promise's value, or its error, so a RED test fails on its assertion. */
function settle(promise: Promise<unknown>): Promise<unknown> {
  return promise.then(
    (value) => value,
    (caught: unknown) => caught,
  );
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

describe('DELETE /auth/identities/minipay and the wallet an account signs in with (#4617)', () => {
  it.each(['off', 'on'] as const)(
    'with the read canary %s, a wallet the member unlinked never signs in to the account again',
    async (canary) => {
      setReadCanary(canary);
      const harness = makeHarness();

      const unlink = await harness.service
        .unlinkMiniPayIdentity(MEMBER_PHONE.toHexString())
        .then(
          () => 'unlinked' as const,
          () => 'refused' as const,
        );
      const session = await signInWith(harness, WALLET_PHONE);

      // On main the unlink answers `unlinked: true`, yet the same wallet still
      // signs in to the account through its id_firebase.
      expect({
        unlink,
        signsInToTheAccount: session.user._id.equals(MEMBER_PHONE),
      }).not.toEqual({ unlink: 'unlinked', signsInToTheAccount: true });
    },
  );

  it('refuses to unlink the wallet a MiniPay sign-up signs in with, with PARTNER_UNLINK_PRIMARY_METHOD (409), and changes nothing', async () => {
    const harness = makeHarness();

    const error = await refusal(
      harness.service.unlinkMiniPayIdentity(MEMBER_PHONE.toHexString()),
    );

    expect(error.getStatus()).toBe(409);
    expect(error.getResponse()).toMatchObject({
      code: 'PARTNER_UNLINK_PRIMARY_METHOD',
    });
    expect(harness.identities.release).not.toHaveBeenCalled();
    expect(harness.update).not.toHaveBeenCalled();
    expect(harness.byId(MEMBER_PHONE)?.address).toBe(lower(WALLET_PHONE));
    expect(
      harness.identities.rows.filter((row) => row.user_id.equals(MEMBER_PHONE)),
    ).toEqual([
      expect.objectContaining({
        external_user_id: lower(WALLET_PHONE),
        released: false,
      }),
    ]);
    // It is still the account's main login, so it still signs in.
    const session = await signInWith(harness, WALLET_PHONE);
    expect(session.user._id.equals(MEMBER_PHONE)).toBe(true);
  });

  it.each([
    ['with no other sign-in method', MEMBER_ONLY],
    ['whose address column a phone sign-in blanked', MEMBER_CLEARED],
    ['whose wallet an older build already unlinked', MEMBER_UNLINKED],
    [
      'whose address column names another wallet linked from Profile',
      MEMBER_SWAPPED,
    ],
  ] as const)(
    'refuses any unlink on a MiniPay sign-up %s with PARTNER_UNLINK_PRIMARY_METHOD (409), and changes nothing',
    async (_what, member) => {
      const harness = makeHarness();

      const error = await refusal(
        harness.service.unlinkMiniPayIdentity(member.toHexString()),
      );

      expect(error.getStatus()).toBe(409);
      expect(error.getResponse()).toMatchObject({
        code: 'PARTNER_UNLINK_PRIMARY_METHOD',
      });
      expect(harness.identities.release).not.toHaveBeenCalled();
      expect(harness.update).not.toHaveBeenCalled();
    },
  );

  it.each(['off', 'on'] as const)(
    'PIN: with the read canary %s, still unlinks a wallet linked from Profile on a password account, and that wallet then finds no account to sign in to',
    async (canary) => {
      setReadCanary(canary);
      const harness = makeHarness();

      const result = await harness.service.unlinkMiniPayIdentity(
        MEMBER_PASSWORD.toHexString(),
      );
      const error = await refusal(signInWith(harness, WALLET_PASSWORD_LINKED));

      expect(result).toEqual({
        unlinked: true,
        linked: false,
        is_primary_sign_in: false,
        can_unlink: false,
      });
      expect(harness.byId(MEMBER_PASSWORD)).toMatchObject({
        address: '',
        provider: 'password',
        id_firebase: 'pw-uid-f6',
      });
      expect(
        harness.identities.rows.find((row) =>
          row.user_id.equals(MEMBER_PASSWORD),
        ),
      ).toMatchObject({ released: true });
      // Only a new account could take this wallet now, and this spec gives
      // no age confirmation, so the sign-in stops before it spends the nonce.
      expect(error.getResponse()).toMatchObject({
        code: 'AGE_ATTESTATION_REQUIRED',
      });
      expect(harness.nonceModel.rows).toHaveLength(1);
    },
  );
});

describe('DELETE /auth/identities/minipay releases every wallet linked from Profile (#4617)', () => {
  it('with the read canary on, releases both wallets a password member linked from Profile, so neither signs in to the account again', async () => {
    setReadCanary('on');
    const harness = makeHarness();

    const result = await harness.service.unlinkMiniPayIdentity(
      MEMBER_TWO_WALLETS.toHexString(),
    );

    expect(result).toMatchObject({ unlinked: true, linked: false });
    // On main only the wallet the address column names was released, so the
    // first wallet kept signing in to the account.
    expect(
      harness.identities.rows.filter((row) =>
        row.user_id.equals(MEMBER_TWO_WALLETS),
      ),
    ).toEqual([
      expect.objectContaining({
        external_user_id: lower(WALLET_FIRST),
        released: true,
      }),
      expect.objectContaining({
        external_user_id: lower(WALLET_SECOND),
        released: true,
      }),
    ]);
    for (const wallet of [WALLET_FIRST, WALLET_SECOND]) {
      const error = await refusal(signInWith(harness, wallet));
      expect(error.getResponse()).toMatchObject({
        code: 'AGE_ATTESTATION_REQUIRED',
      });
    }
    expect(harness.byId(MEMBER_TWO_WALLETS)).toMatchObject({
      address: '',
      provider: 'password',
    });
  });

  it('with the read canary on, unlinks a wallet linked from Profile after a Firebase sign-in blanked the address column, and that wallet no longer signs in', async () => {
    setReadCanary('on');
    const harness = makeHarness();

    const outcome = await settle(
      harness.service.unlinkMiniPayIdentity(MEMBER_BLANKED.toHexString()),
    );

    // On main the blank column answered PARTNER_UNLINK_NOT_LINKED while the
    // row stayed active and the wallet still signed in.
    expect(outcome).toMatchObject({ unlinked: true, linked: false });
    expect(
      harness.identities.rows.find((row) => row.user_id.equals(MEMBER_BLANKED)),
    ).toMatchObject({ released: true });
    const error = await refusal(signInWith(harness, WALLET_BLANKED));
    expect(error.getResponse()).toMatchObject({
      code: 'AGE_ATTESTATION_REQUIRED',
    });
  });

  it.each([
    ['reading the rows', 'listForUser'],
    ['a release', 'release'],
  ] as const)(
    'answers 503 when %s fails, and keeps the address column and the row, so the member is never told "unlinked" while the wallet still signs in',
    async (_what, method) => {
      setReadCanary('on');
      const harness = makeHarness();
      (harness.identities[method] as jest.Mock).mockRejectedValueOnce(
        new Error('mongo unreachable'),
      );

      const outcome = await settle(
        harness.service.unlinkMiniPayIdentity(MEMBER_PASSWORD.toHexString()),
      );

      // On main the failure was only logged and the route answered
      // unlinked: true.
      expect(outcome).toBeInstanceOf(ServiceUnavailableException);
      expect(harness.update).not.toHaveBeenCalled();
      expect(harness.byId(MEMBER_PASSWORD)?.address).toBe(
        lower(WALLET_PASSWORD_LINKED),
      );
      expect(
        harness.identities.rows.find((row) =>
          row.user_id.equals(MEMBER_PASSWORD),
        ),
      ).toMatchObject({ released: false });
    },
  );

  it('answers 503 when the second of two releases fails, keeps the address column, and a retry releases the rest', async () => {
    setReadCanary('on');
    const harness = makeHarness();
    const release = harness.identities.release as jest.Mock;
    const realRelease = release.getMockImplementation();
    release
      .mockImplementationOnce(realRelease!)
      .mockRejectedValueOnce(new Error('mongo unreachable'));
    const addressBefore = harness.byId(MEMBER_TWO_WALLETS)?.address;

    const outcome = await settle(
      harness.service.unlinkMiniPayIdentity(MEMBER_TWO_WALLETS.toHexString()),
    );

    // Half done: one row released, one still active. The member must not be
    // told "unlinked" while the second wallet still signs in.
    expect(outcome).toBeInstanceOf(ServiceUnavailableException);
    expect(harness.update).not.toHaveBeenCalled();
    expect(harness.byId(MEMBER_TWO_WALLETS)?.address).toBe(addressBefore);
    const mine = () =>
      harness.identities.rows.filter((row) =>
        row.user_id.equals(MEMBER_TWO_WALLETS),
      );
    expect(mine().filter((row) => row.released)).toHaveLength(1);
    expect(mine().filter((row) => !row.released)).toHaveLength(1);

    // The member retries and the rest is released.
    const retried = await harness.service.unlinkMiniPayIdentity(
      MEMBER_TWO_WALLETS.toHexString(),
    );
    expect(retried).toMatchObject({ unlinked: true, linked: false });
    expect(mine().every((row) => row.released)).toBe(true);
  });

  it('PIN: with the read canary on, a password member who signed in with the wallet linked from Profile can still unlink it, and it then finds no account', async () => {
    setReadCanary('on');
    const harness = makeHarness();

    const session = await signInWith(harness, WALLET_PASSWORD_LINKED);
    expect(session.user._id.equals(MEMBER_PASSWORD)).toBe(true);
    // #5169: that sign-in no longer overwrites provider with minipay, which
    // hid a password main login from the email change. Both fields are
    // unchanged, and the unlink rule reads only id_firebase.
    expect(harness.byId(MEMBER_PASSWORD)).toMatchObject({
      provider: 'password',
      id_firebase: 'pw-uid-f6',
    });

    const result = await harness.service.unlinkMiniPayIdentity(
      MEMBER_PASSWORD.toHexString(),
    );
    const error = await refusal(signInWith(harness, WALLET_PASSWORD_LINKED));

    expect(result).toMatchObject({
      unlinked: true,
      linked: false,
      is_primary_sign_in: false,
    });
    expect(error.getResponse()).toMatchObject({
      code: 'AGE_ATTESTATION_REQUIRED',
    });
  });

  it('PIN: a password member whose provider a sign-in before #5169 overwrote with minipay can still unlink the wallet linked from Profile', async () => {
    setReadCanary('on');
    const harness = makeHarness();
    // A row written before #5169: the sign-in through the linked wallet set
    // provider to minipay. id_firebase is still the password login and the
    // unlink rule reads only id_firebase, so a rule keyed on provider fails
    // here.
    const member = harness.byId(MEMBER_PASSWORD);
    if (!member) throw new Error('fixture MEMBER_PASSWORD is missing');
    member.provider = 'minipay';

    const result = await harness.service.unlinkMiniPayIdentity(
      MEMBER_PASSWORD.toHexString(),
    );

    expect(result).toMatchObject({
      unlinked: true,
      linked: false,
      is_primary_sign_in: false,
    });
  });

  it('PIN: a LINE sign-up still unlinks a wallet linked from Profile', async () => {
    const harness = makeHarness();

    const result = await harness.service.unlinkMiniPayIdentity(
      MEMBER_LINE.toHexString(),
    );

    expect(result).toMatchObject({
      unlinked: true,
      linked: false,
      is_primary_sign_in: false,
    });
    expect(
      harness.identities.rows.find((row) => row.user_id.equals(MEMBER_LINE)),
    ).toMatchObject({ released: true });
  });
});
