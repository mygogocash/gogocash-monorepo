import 'reflect-metadata';

import { createHash } from 'node:crypto';

import { HttpException, Logger } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import mongoose, { Types } from 'mongoose';

// LINE's HTTP API is mocked; the proof store logic and crypto stay real.
jest.mock('axios', () => ({
  __esModule: true,
  default: { post: jest.fn(), get: jest.fn() },
  post: jest.fn(),
  get: jest.fn(),
}));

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

import axios from 'axios';
import { AUTH_FLOW_ERROR_CODES } from './auth-flow-error-codes';
import { AuthController } from './auth.controller';
import {
  ADD_SIGN_IN_STEP_UP_ENABLED_ENV,
  AuthService,
  PHONE_ADD_SIGN_IN_MAX_AGE_MS,
  PHONE_ADD_STEP_UP_ENABLED_ENV,
} from './auth.service';
import { ProveForPhoneAddDto, ProveForSignInAddDto } from './dto/auth.dto';
import { ReauthProofService, hashReauthSubject } from './reauth-proof.service';
import { MongoReauthProofAdapter } from './reauth-proof.mongo.adapter';
import {
  ADD_SIGN_IN_PURPOSES,
  REAUTH_PROOF_TTL_MS,
  ReauthProofSchema,
} from './schemas/reauth-proof.schema';
import { MongoTelegramAuthReplayAdapter } from './telegram-auth-replay.mongo.adapter';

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

/**
 * The single-use ledger, faked as the Telegram sign-in specs fake it: an
 * upsert with `returnDocument: 'before'` returns null when this call inserted
 * the digest, and the row when it was already there. The document an insert
 * writes (its `$setOnInsert`) is kept in `inserted`, so a test can read the
 * expiry the burn was stored with.
 */
function makeReplayModel() {
  const digests = new Set<string>();
  const inserted: Row[] = [];
  return {
    digests,
    inserted,
    findOneAndUpdate: jest.fn(
      async (
        filter: { signature_digest?: string },
        update: { $setOnInsert?: Row },
      ) => {
        const digest = String(filter?.signature_digest ?? '');
        if (digests.has(digest)) return { signature_digest: digest };
        digests.add(digest);
        inserted.push({ ...update.$setOnInsert });
        return null;
      },
    ),
  };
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
 * #3670 slice 2b: a fresh LINE sign-in (an ID token) through the account's
 * main LINE login proves it is the member. Real AuthService, real
 * ReauthProofService over an in-memory proof model, LINE's verify endpoint
 * mocked the way LINE answers.
 */
const LIFF_CHANNEL = '1650000001';
const NATIVE_CHANNEL = '2000000002';
const OTHER_CHANNEL = '1999999999';
const LINE_VERIFY_URL = 'https://api.line.me/oauth2/v2.1/verify';

const MEMBER_LINE = oid('d1');
const MEMBER_LINE_TWO = oid('d2');
const MEMBER_LINE_EMAIL = oid('d3');
const MEMBER_LINE_LINKED = oid('d4');
const MEMBER_LINE_SWAPPED = oid('d5');
const MEMBER_LINE_LEGACY = oid('d6');

const LINE_ID = `U${'a1'.repeat(16)}`;
const LINE_TWO_ID = `U${'b2'.repeat(16)}`;
const LINE_EMAIL_ID = `U${'c3'.repeat(16)}`;
const LINE_LINKED_ID = `U${'d4'.repeat(16)}`;
const LINE_OLD_ID = `U${'e5'.repeat(16)}`;
const LINE_NEW_ID = `U${'f6'.repeat(16)}`;
const NEW_PHONE = '+66877777777';
const JWT_SECRET = 'line-reauth-spec-secret';

type Member = {
  _id: Types.ObjectId;
  id_firebase: string;
  provider?: string;
  id_line?: string;
  id_google?: string;
  email?: string;
  email_verified?: boolean;
  verified_phone_e164?: string;
  mobile?: string;
  sessions_revoked_at?: Date;
};

function makeHarness(options: { lineChannels?: boolean } = {}) {
  const lineChannels = options.lineChannels ?? true;
  const members: Member[] = [
    // LINE only, created by a LINE sign-in.
    {
      _id: MEMBER_LINE,
      id_firebase: `line_${LINE_ID}`,
      provider: 'line',
      id_line: LINE_ID,
    },
    // Another LINE-only member.
    {
      _id: MEMBER_LINE_TWO,
      id_firebase: `line_${LINE_TWO_ID}`,
      provider: 'line',
      id_line: LINE_TWO_ID,
    },
    // LINE sign-up with a verified email.
    {
      _id: MEMBER_LINE_EMAIL,
      id_firebase: `line_${LINE_EMAIL_ID}`,
      provider: 'line',
      id_line: LINE_EMAIL_ID,
      email: 'line.email@gogocash.co',
      email_verified: true,
    },
    // Password sign-up that linked LINE from Profile.
    {
      _id: MEMBER_LINE_LINKED,
      id_firebase: 'pw-line-linked',
      provider: 'password',
      id_line: LINE_LINKED_ID,
      email: 'line.linked@gogocash.co',
      email_verified: true,
    },
    // LINE sign-up that linked Google, unlinked its LINE, then linked another
    // LINE account from Profile.
    {
      _id: MEMBER_LINE_SWAPPED,
      id_firebase: `line_${LINE_OLD_ID}`,
      provider: 'line',
      id_line: LINE_NEW_ID,
      id_google: 'google-line-swapped',
      email: 'line.swapped@gogocash.co',
      email_verified: true,
    },
    // A legacy LINE row with no LINE id on file.
    { _id: MEMBER_LINE_LEGACY, id_firebase: 'line_Ulegacy', provider: 'line' },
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
  const claimSocialIdentity = jest.fn(
    async (id: Types.ObjectId, field: string, value: string) => {
      const member = byId(id);
      if (!member) return null;
      (member as unknown as Row)[field] = value;
      return member;
    },
  );
  const firebaseLoginHeldByAnotherAccount = jest.fn(async () => false);
  const proofModel = makeProofModel();
  const replayModel = makeReplayModel();
  const config = {
    get: jest.fn((key: string) => {
      if (key === 'env.LINE_CHANNEL_ID') {
        return lineChannels ? LIFF_CHANNEL : undefined;
      }
      if (key === 'env.LINE_NATIVE_CHANNEL_ID') {
        return lineChannels ? NATIVE_CHANNEL : undefined;
      }
      return JWT_SECRET;
    }),
  };
  const unused = {} as never;
  const service = new AuthService(
    config as never,
    {
      findOne,
      claimVerifiedPhone,
      claimSocialIdentity,
      firebaseLoginHeldByAnotherAccount,
    } as never,
    new JwtService({}),
    unused,
    new MongoTelegramAuthReplayAdapter(replayModel as never),
    unused,
    unused,
    unused,
    undefined,
    new ReauthProofService(new MongoReauthProofAdapter(proofModel as never)),
  );
  return {
    service,
    byId,
    proofModel,
    replayModel,
    claimVerifiedPhone,
    claimSocialIdentity,
  };
}

type LineClaims = {
  iss: string;
  sub: string;
  aud: string;
  iat: number;
  exp: number;
  amr: string[];
  nonce?: string;
};

let tokenSerial = 0;

const segment = (value: unknown) =>
  Buffer.from(JSON.stringify(value)).toString('base64url');

/**
 * A LINE ID token as the LINE SDK hands it over: three canonical base64url
 * segments (header.payload.signature). The mocked LINE verify endpoint below
 * is what checks it.
 */
function lineIdToken(claims: Partial<LineClaims> = {}): string {
  const iat = claims.iat ?? nowSeconds();
  const payload: LineClaims = {
    iss: 'https://access.line.me',
    sub: LINE_ID,
    aud: NATIVE_CHANNEL,
    exp: iat + 3600,
    amr: ['lineautologin'],
    ...claims,
    iat,
  };
  tokenSerial += 1;
  // A 10-byte signature: its base64url form ends in a character with 4 unused
  // bits, so a non-canonical twin of it exists (withNonCanonicalSignature).
  const signature = Buffer.from(
    `sig-${String(tokenSerial).padStart(6, '0')}`,
  ).toString('base64url');
  return `${segment({ alg: 'ES256', typ: 'JWT' })}.${segment(payload)}.${signature}`;
}

const BASE64URL =
  'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';

/**
 * The same token with non-canonical trailing bits in its signature segment:
 * a lenient base64url decoder (Node's among them) reads the same bytes, so a
 * burn keyed on the raw string would let it prove a second time.
 */
function withNonCanonicalSignature(token: string): string {
  const [header, payload, signature] = token.split('.');
  const last = BASE64URL.indexOf(signature[signature.length - 1]);
  return `${header}.${payload}.${signature.slice(0, -1)}${BASE64URL[last + 1]}`;
}

/**
 * Stands in for POST https://api.line.me/oauth2/v2.1/verify the way LINE
 * answers: 400 for a token in `refused`, for a malformed token, or for a
 * client_id that is not the token's audience; otherwise the token's claims.
 * Like a lenient verifier, it does not look at the signature's encoding.
 */
function mockLineVerify(refused: ReadonlySet<string> = new Set()) {
  (axios.post as jest.Mock).mockImplementation(
    async (url: string, body: string) => {
      if (url !== LINE_VERIFY_URL) throw new Error(`unexpected URL ${url}`);
      const params = new URLSearchParams(body);
      const idToken = params.get('id_token') ?? '';
      const invalid = () =>
        Object.assign(new Error('Request failed with status code 400'), {
          response: {
            status: 400,
            data: {
              error: 'invalid_request',
              error_description: 'Invalid IdToken.',
            },
          },
        });
      if (refused.has(idToken)) throw invalid();
      let claims: LineClaims;
      try {
        claims = JSON.parse(
          Buffer.from(idToken.split('.')[1] ?? '', 'base64url').toString(
            'utf8',
          ),
        ) as LineClaims;
      } catch {
        throw invalid();
      }
      if (claims.aud !== params.get('client_id')) throw invalid();
      return { data: claims };
    },
  );
}

/**
 * The digest the burn stores for a LINE ID token: SHA-256 of the scope and
 * the VERIFIED claims, never of the raw token string.
 */
function lineBurnDigest(claims: {
  aud: string;
  sub: string;
  iat: number;
  nonce?: string;
}): string {
  const key = JSON.stringify([
    claims.aud,
    claims.sub,
    claims.iat,
    claims.nonce ?? null,
  ]);
  return createHash('sha256').update(`line_id_token:${key}`).digest('hex');
}

async function lineProof(
  service: AuthService,
  member: Types.ObjectId,
  purpose: AddPurpose,
  token: string,
  now?: Date,
) {
  const result = await service.proveForSignInAdd(
    { userId: member.toHexString(), purpose, lineIdToken: token },
    now,
  );
  return result.reauth_proof;
}

const FIREBASE_TOKENS: Record<string, () => unknown> = {
  'new-number': () => ({
    uid: `phone-uid-${NEW_PHONE}`,
    phone_number: NEW_PHONE,
    auth_time: nowSeconds(),
    firebase: { sign_in_provider: 'phone' },
  }),
  'google-new': () => ({
    uid: 'google-new',
    auth_time: nowSeconds(),
    firebase: { sign_in_provider: 'google.com' },
  }),
  'pw-main-stale': () => ({
    uid: 'pw-main',
    auth_time: nowSeconds(
      new Date(Date.now() - PHONE_ADD_SIGN_IN_MAX_AGE_MS - 60_000),
    ),
    firebase: { sign_in_provider: 'password' },
  }),
};

const ENV_KEYS = [
  ADD_SIGN_IN_STEP_UP_ENABLED_ENV,
  PHONE_ADD_STEP_UP_ENABLED_ENV,
];
let savedEnv: Record<string, string | undefined> = {};

beforeEach(() => {
  verifyIdTokenMock.mockReset();
  verifyIdTokenMock.mockImplementation(async (token: string) => {
    const make = FIREBASE_TOKENS[token];
    if (!make) throw new Error('invalid token');
    return make();
  });
  (axios.post as jest.Mock).mockReset();
  mockLineVerify();
  savedEnv = Object.fromEntries(ENV_KEYS.map((key) => [key, process.env[key]]));
  process.env[ADD_SIGN_IN_STEP_UP_ENABLED_ENV] = '1';
  delete process.env[PHONE_ADD_STEP_UP_ENABLED_ENV];
});

afterEach(() => {
  // The worker process is shared by every spec file under --maxWorkers=1.
  for (const key of ENV_KEYS) {
    if (savedEnv[key] === undefined) delete process.env[key];
    else process.env[key] = savedEnv[key];
  }
});

describe('POST /auth/reauth/add-sign-in and /add-phone: a fresh LINE sign-in through the main LINE login (#3670 slice 2b)', () => {
  it.each([...ADD_SIGN_IN_PURPOSES])(
    'issues a single-use %s proof bound to the member, made by a LINE sign-in',
    async (purpose) => {
      const { service, proofModel } = makeHarness();

      const result = await service.proveForSignInAdd({
        userId: MEMBER_LINE.toHexString(),
        purpose,
        lineIdToken: lineIdToken(),
      });

      expect(result).toMatchObject({
        purpose,
        reauth_proof: expect.any(String),
        expires_at: expect.any(String),
      });
      expect(proofModel.rows).toHaveLength(1);
      expect(proofModel.rows[0]).toMatchObject({
        purpose,
        method: 'line',
        status: 'issued',
        subject_hash: hashReauthSubject(MEMBER_LINE.toHexString()),
      });
    },
  );

  it('asks LINE to check the token against the GoGoCash channel it was issued for, and a first phone counts it', async () => {
    const { service, proofModel } = makeHarness();
    const token = lineIdToken({ aud: LIFF_CHANNEL });

    await service.proveForPhoneAdd({
      userId: MEMBER_LINE.toHexString(),
      lineIdToken: token,
    });

    expect(proofModel.rows[0]).toMatchObject({
      purpose: 'phone_add',
      method: 'line',
    });
    expect(axios.post).toHaveBeenCalledTimes(1);
    const [url, body, config] = (axios.post as jest.Mock).mock.calls[0];
    expect(url).toBe(LINE_VERIFY_URL);
    const params = new URLSearchParams(body as string);
    expect(params.get('id_token')).toBe(token);
    expect(params.get('client_id')).toBe(LIFF_CHANNEL);
    expect(config).toMatchObject({
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      timeout: 10_000,
    });
  });

  it('burns a key built from the verified claims, so one LINE sign-in proves once', async () => {
    const { service, proofModel, replayModel } = makeHarness();
    const iat = nowSeconds();
    const token = lineIdToken({ iat });

    await lineProof(service, MEMBER_LINE, 'social_link', token);
    const error = await refusal(
      service.proveForSignInAdd({
        userId: MEMBER_LINE.toHexString(),
        purpose: 'phone_add',
        lineIdToken: token,
      }),
    );

    expect(error.getResponse()).toMatchObject({
      code: 'FRESH_SIGN_IN_REQUIRED',
    });
    expect(proofModel.rows).toHaveLength(1);
    expect(replayModel.findOneAndUpdate.mock.calls[0][0]).toEqual({
      signature_digest: lineBurnDigest({
        aud: NATIVE_CHANNEL,
        sub: LINE_ID,
        iat,
      }),
    });
  });

  it('keeps the burn for the five-minute token window plus the five-minute replay margin', async () => {
    const { service, replayModel } = makeHarness();
    const iat = nowSeconds();

    await lineProof(service, MEMBER_LINE, 'social_link', lineIdToken({ iat }));

    // The token is accepted until iat + 300 s; its burn is kept 300 s longer.
    expect(replayModel.inserted).toEqual([
      {
        signature_digest: lineBurnDigest({
          aud: NATIVE_CHANNEL,
          sub: LINE_ID,
          iat,
        }),
        expires_at: new Date((iat + 300 + 300) * 1000),
      },
    ]);
  });

  it('burns the same key for two raw tokens with the same verified claims: they prove once', async () => {
    const { service, proofModel, replayModel } = makeHarness();
    const iat = nowSeconds();
    const token = lineIdToken({ iat });
    const [header, payload] = token.split('.');
    const twin = `${header}.${payload}.${Buffer.from('another-signature').toString('base64url')}`;

    await lineProof(service, MEMBER_LINE, 'social_link', token);
    const error = await refusal(
      service.proveForSignInAdd({
        userId: MEMBER_LINE.toHexString(),
        purpose: 'phone_add',
        lineIdToken: twin,
      }),
    );

    expect(twin).not.toBe(token);
    expect(error.getResponse()).toMatchObject({
      code: 'FRESH_SIGN_IN_REQUIRED',
    });
    expect(proofModel.rows).toHaveLength(1);
    const key = {
      signature_digest: lineBurnDigest({
        aud: NATIVE_CHANNEL,
        sub: LINE_ID,
        iat,
      }),
    };
    expect(
      replayModel.findOneAndUpdate.mock.calls.map((call) => call[0]),
    ).toEqual([key, key]);
  });

  it('refuses the same token re-encoded with non-canonical trailing bits before asking LINE: one token proves once', async () => {
    const { service, proofModel } = makeHarness();
    const token = lineIdToken();
    const twin = withNonCanonicalSignature(token);
    // A different string that a lenient decoder reads as the same signature.
    expect(twin).not.toBe(token);
    expect(
      Buffer.from(twin.split('.')[2], 'base64url').equals(
        Buffer.from(token.split('.')[2], 'base64url'),
      ),
    ).toBe(true);

    await lineProof(service, MEMBER_LINE, 'social_link', token);
    const error = await refusal(
      service.proveForSignInAdd({
        userId: MEMBER_LINE.toHexString(),
        purpose: 'phone_add',
        lineIdToken: twin,
      }),
    );

    expect(error.getResponse()).toMatchObject({
      code: 'FRESH_SIGN_IN_REQUIRED',
    });
    expect(proofModel.rows).toHaveLength(1);
    expect(axios.post).toHaveBeenCalledTimes(1);
  });

  it('keeps two LINE logins in the same second apart by their nonce', async () => {
    const { service, proofModel } = makeHarness();
    const iat = nowSeconds();

    await lineProof(
      service,
      MEMBER_LINE,
      'social_link',
      lineIdToken({ iat, nonce: 'nonce-1' }),
    );
    await lineProof(
      service,
      MEMBER_LINE,
      'phone_add',
      lineIdToken({ iat, nonce: 'nonce-2' }),
    );

    expect(proofModel.rows).toHaveLength(2);
  });

  it.each([
    [
      'older than five minutes',
      (now: number) => lineIdToken({ iat: now - 301 }),
      true,
    ],
    [
      'dated more than a minute ahead',
      (now: number) => lineIdToken({ iat: now + 61 }),
      true,
    ],
    [
      'issued for another LINE channel',
      (now: number) => lineIdToken({ iat: now, aud: OTHER_CHANNEL }),
      false,
    ],
    [
      'that is a LINE access token, not an ID token',
      (_now: number) => 'bNl4YEFPI/hjFWhTqexp4MuEw5YPs7qhr6dJDXKwNPuLka',
      false,
    ],
  ] as const)(
    'refuses a token %s, and stores and burns nothing',
    async (_what, make, asksLine) => {
      const { service, proofModel, replayModel } = makeHarness();
      const now = new Date();

      const error = await refusal(
        service.proveForSignInAdd(
          {
            userId: MEMBER_LINE.toHexString(),
            purpose: 'social_link',
            lineIdToken: make(nowSeconds(now)),
          },
          now,
        ),
      );

      expect(error.getResponse()).toMatchObject({
        code: 'FRESH_SIGN_IN_REQUIRED',
      });
      expect(proofModel.rows).toHaveLength(0);
      expect(replayModel.findOneAndUpdate).not.toHaveBeenCalled();
      expect((axios.post as jest.Mock).mock.calls.length > 0).toBe(asksLine);
    },
  );

  it.each([
    ['with two segments', () => 'aGVhZGVy.cGF5bG9hZA'],
    ['with four segments', () => `${lineIdToken()}.c2ln`],
    ['with base64 padding', () => `${lineIdToken()}=`],
    [
      'with a character outside base64url',
      () => `${lineIdToken().slice(0, -1)}+`,
    ],
  ] as const)(
    'refuses a token %s before asking LINE, and stores and burns nothing',
    async (_what, make) => {
      const { service, proofModel, replayModel } = makeHarness();

      const error = await refusal(
        service.proveForSignInAdd({
          userId: MEMBER_LINE.toHexString(),
          purpose: 'social_link',
          lineIdToken: make(),
        }),
      );

      expect(error.getResponse()).toMatchObject({
        code: 'FRESH_SIGN_IN_REQUIRED',
      });
      expect(axios.post).not.toHaveBeenCalled();
      expect(proofModel.rows).toHaveLength(0);
      expect(replayModel.findOneAndUpdate).not.toHaveBeenCalled();
    },
  );

  it('refuses a token LINE does not accept (forged or expired), and stores and burns nothing', async () => {
    const { service, proofModel, replayModel } = makeHarness();
    const token = lineIdToken();
    mockLineVerify(new Set([token]));

    const error = await refusal(
      service.proveForSignInAdd({
        userId: MEMBER_LINE.toHexString(),
        purpose: 'social_link',
        lineIdToken: token,
      }),
    );

    expect(error.getResponse()).toMatchObject({
      code: 'FRESH_SIGN_IN_REQUIRED',
    });
    expect(proofModel.rows).toHaveLength(0);
    expect(replayModel.findOneAndUpdate).not.toHaveBeenCalled();
  });

  it.each([
    [
      'an aud that is not the channel the token was sent for',
      (claims: LineClaims) => ({ ...claims, aud: OTHER_CHANNEL }),
    ],
    ['no sub', (claims: LineClaims) => ({ ...claims, sub: undefined })],
    [
      'an iat that is a string, not a number',
      (claims: LineClaims) => ({ ...claims, iat: String(claims.iat) }),
    ],
  ] as const)(
    'refuses LINE answering 200 with %s, and stores and burns nothing',
    async (_what, answer) => {
      const { service, proofModel, replayModel } = makeHarness();
      const iat = nowSeconds();
      const claims: LineClaims = {
        iss: 'https://access.line.me',
        sub: LINE_ID,
        aud: NATIVE_CHANNEL,
        iat,
        exp: iat + 3600,
        amr: ['lineautologin'],
      };
      (axios.post as jest.Mock).mockResolvedValue({ data: answer(claims) });

      const error = await refusal(
        service.proveForSignInAdd({
          userId: MEMBER_LINE.toHexString(),
          purpose: 'social_link',
          lineIdToken: lineIdToken({ iat }),
        }),
      );

      expect(error.getResponse()).toMatchObject({
        code: 'FRESH_SIGN_IN_REQUIRED',
      });
      expect(axios.post).toHaveBeenCalledTimes(1);
      expect(proofModel.rows).toHaveLength(0);
      expect(replayModel.findOneAndUpdate).not.toHaveBeenCalled();
    },
  );

  it('accepts a token exactly five minutes old, and one a minute ahead (clock skew)', async () => {
    const { service, proofModel } = makeHarness();
    const now = new Date();

    await lineProof(
      service,
      MEMBER_LINE,
      'social_link',
      lineIdToken({ iat: nowSeconds(now) - 300 }),
      now,
    );
    await lineProof(
      service,
      MEMBER_LINE,
      'phone_add',
      lineIdToken({ iat: nowSeconds(now) + 60 }),
      now,
    );

    expect(proofModel.rows).toHaveLength(2);
  });

  it('refuses a token minted before the last sign out everywhere', async () => {
    const { service, byId, proofModel } = makeHarness();
    const now = new Date();
    const member = byId(MEMBER_LINE);
    if (member) member.sessions_revoked_at = now;

    const error = await refusal(
      service.proveForSignInAdd(
        {
          userId: MEMBER_LINE.toHexString(),
          purpose: 'social_link',
          lineIdToken: lineIdToken({ iat: nowSeconds(now) - 30 }),
        },
        now,
      ),
    );

    expect(error.getResponse()).toMatchObject({
      code: 'FRESH_SIGN_IN_REQUIRED',
    });
    expect(proofModel.rows).toHaveLength(0);
  });

  it('issues a proof to a token minted after a sign out everywhere ten minutes earlier', async () => {
    const { service, byId, proofModel } = makeHarness();
    const now = new Date();
    const member = byId(MEMBER_LINE);
    if (member) {
      member.sessions_revoked_at = new Date(now.getTime() - 10 * 60_000);
    }

    await lineProof(
      service,
      MEMBER_LINE,
      'social_link',
      lineIdToken({ iat: nowSeconds(now) }),
      now,
    );

    expect(proofModel.rows).toHaveLength(1);
    expect(proofModel.rows[0]).toMatchObject({
      method: 'line',
      status: 'issued',
    });
  });

  it.each([
    ["another member's LINE account", MEMBER_LINE, LINE_TWO_ID, true],
    [
      'a LINE login linked from Profile',
      MEMBER_LINE_LINKED,
      LINE_LINKED_ID,
      false,
    ],
    [
      'a LINE login linked from Profile after the original was unlinked',
      MEMBER_LINE_SWAPPED,
      LINE_NEW_ID,
      false,
    ],
    [
      'the LINE account a sign-up was created with, once unlinked',
      MEMBER_LINE_SWAPPED,
      LINE_OLD_ID,
      false,
    ],
  ] as const)(
    'refuses %s with SIGN_IN_MISMATCH, and stores and burns nothing',
    async (_what, member, sub, asksLine) => {
      const { service, proofModel, replayModel } = makeHarness();

      const error = await refusal(
        service.proveForSignInAdd({
          userId: member.toHexString(),
          purpose: 'social_link',
          lineIdToken: lineIdToken({ sub }),
        }),
      );

      expect(error.getResponse()).toMatchObject({ code: 'SIGN_IN_MISMATCH' });
      expect(proofModel.rows).toHaveLength(0);
      expect(replayModel.findOneAndUpdate).not.toHaveBeenCalled();
      expect((axios.post as jest.Mock).mock.calls.length > 0).toBe(asksLine);
    },
  );

  it('tells a legacy LINE account with no LINE id on file to contact support, and asks LINE nothing', async () => {
    const { service, proofModel } = makeHarness();

    const error = await refusal(
      service.proveForSignInAdd({
        userId: MEMBER_LINE_LEGACY.toHexString(),
        purpose: 'social_link',
        lineIdToken: lineIdToken(),
      }),
    );

    expect(error.getResponse()).toMatchObject({ code: 'SUPPORT_REQUIRED' });
    expect(proofModel.rows).toHaveLength(0);
    expect(axios.post).not.toHaveBeenCalled();
  });

  it('asks for exactly one way to prove it', async () => {
    const { service, proofModel } = makeHarness();

    for (const extra of [
      { tempToken: 'otp-temp' },
      { firebaseIdToken: 'pw-main-stale' },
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
        service.proveForSignInAdd({
          userId: MEMBER_LINE.toHexString(),
          purpose: 'social_link',
          lineIdToken: lineIdToken(),
          ...extra,
        } as never),
      );
      expect(error.getResponse()).toMatchObject({
        code: 'PROOF_METHOD_REQUIRED',
      });
    }
    expect(proofModel.rows).toHaveLength(0);
    expect(axios.post).not.toHaveBeenCalled();
  });

  it('answers 502 when LINE cannot be reached, and stores and burns nothing', async () => {
    const { service, proofModel, replayModel } = makeHarness();
    (axios.post as jest.Mock).mockRejectedValue(new Error('socket hang up'));

    const error = await refusal(
      service.proveForSignInAdd({
        userId: MEMBER_LINE.toHexString(),
        purpose: 'social_link',
        lineIdToken: lineIdToken(),
      }),
    );

    expect(error.getStatus()).toBe(502);
    expect(proofModel.rows).toHaveLength(0);
    expect(replayModel.findOneAndUpdate).not.toHaveBeenCalled();
  });

  it('answers 502 when LINE answers with a server error, and stores and burns nothing', async () => {
    const { service, proofModel, replayModel } = makeHarness();
    (axios.post as jest.Mock).mockRejectedValue(
      Object.assign(new Error('Request failed with status code 503'), {
        response: { status: 503 },
      }),
    );

    const error = await refusal(
      service.proveForSignInAdd({
        userId: MEMBER_LINE.toHexString(),
        purpose: 'social_link',
        lineIdToken: lineIdToken(),
      }),
    );

    expect(error.getStatus()).toBe(502);
    expect(proofModel.rows).toHaveLength(0);
    expect(replayModel.findOneAndUpdate).not.toHaveBeenCalled();
  });

  it('answers 503 when no GoGoCash LINE channel is configured, and asks LINE nothing', async () => {
    const { service, proofModel } = makeHarness({ lineChannels: false });

    const error = await refusal(
      service.proveForSignInAdd({
        userId: MEMBER_LINE.toHexString(),
        purpose: 'social_link',
        lineIdToken: lineIdToken(),
      }),
    );

    expect(error.getStatus()).toBe(503);
    expect(proofModel.rows).toHaveLength(0);
    expect(axios.post).not.toHaveBeenCalled();
  });

  it('answers 503 when the replay store fails, not FRESH_SIGN_IN_REQUIRED, and stores no proof', async () => {
    const { service, proofModel, replayModel } = makeHarness();
    replayModel.findOneAndUpdate.mockRejectedValueOnce(
      new Error('connection timed out'),
    );

    const error = await refusal(
      service.proveForSignInAdd({
        userId: MEMBER_LINE.toHexString(),
        purpose: 'social_link',
        lineIdToken: lineIdToken(),
      }),
    );

    // #3670 (the #4772 review F2): a 503 with no step-up code, which the app
    // reads as AUTH_SERVICE_UNAVAILABLE (try again), never as the LINE dead
    // end that sends a LINE-only member to support.
    expect(error.getStatus()).toBe(503);
    expect(error.getResponse()).not.toHaveProperty('code');
    expect(replayModel.findOneAndUpdate).toHaveBeenCalledTimes(1);
    expect(proofModel.rows).toHaveLength(0);
  });

  it('PIN: a burn that loses the race on the unique index still answers FRESH_SIGN_IN_REQUIRED', async () => {
    const { service, proofModel, replayModel } = makeHarness();
    replayModel.findOneAndUpdate.mockRejectedValueOnce(
      Object.assign(new Error('E11000 duplicate key'), { code: 11000 }),
    );

    const error = await refusal(
      service.proveForSignInAdd({
        userId: MEMBER_LINE.toHexString(),
        purpose: 'social_link',
        lineIdToken: lineIdToken(),
      }),
    );

    expect(error.getStatus()).toBe(400);
    expect(error.getResponse()).toMatchObject({
      code: 'FRESH_SIGN_IN_REQUIRED',
    });
    expect(proofModel.rows).toHaveLength(0);
  });

  it('PIN: with both switches off, GET /auth/social-links lists no LINE method, as today', async () => {
    delete process.env[ADD_SIGN_IN_STEP_UP_ENABLED_ENV];
    delete process.env[PHONE_ADD_STEP_UP_ENABLED_ENV];
    const { service } = makeHarness();

    await expect(
      service.getSocialLinks(MEMBER_LINE.toHexString()),
    ).resolves.toMatchObject({ step_up_methods: [] });
    await expect(
      service.getSocialLinks(MEMBER_LINE_EMAIL.toHexString()),
    ).resolves.toMatchObject({ step_up_methods: ['email_code'] });
  });

  it('lists line in GET /auth/social-links for the main LINE login only, while either switch is on', async () => {
    const { service } = makeHarness();

    await expect(
      service.getSocialLinks(MEMBER_LINE.toHexString()),
    ).resolves.toMatchObject({ step_up_methods: ['line'] });
    await expect(
      service.getSocialLinks(MEMBER_LINE_EMAIL.toHexString()),
    ).resolves.toMatchObject({ step_up_methods: ['email_code', 'line'] });
    await expect(
      service.getSocialLinks(MEMBER_LINE_LINKED.toHexString()),
    ).resolves.toMatchObject({ step_up_methods: ['email_code', 'password'] });
    await expect(
      service.getSocialLinks(MEMBER_LINE_SWAPPED.toHexString()),
    ).resolves.toMatchObject({ step_up_methods: ['email_code'] });

    delete process.env[ADD_SIGN_IN_STEP_UP_ENABLED_ENV];
    process.env[PHONE_ADD_STEP_UP_ENABLED_ENV] = '1';
    await expect(
      service.getSocialLinks(MEMBER_LINE.toHexString()),
    ).resolves.toMatchObject({ step_up_methods: ['line'] });
  });
});

describe('with both switches off, every LINE body answers PROOF_METHOD_NOT_AVAILABLE before any LINE call (#3670 slice 2b)', () => {
  beforeEach(() => {
    delete process.env[ADD_SIGN_IN_STEP_UP_ENABLED_ENV];
    delete process.env[PHONE_ADD_STEP_UP_ENABLED_ENV];
  });

  // The switch-off gate in proveForSignInAdd runs before the account is read
  // and before LINE is asked anything, so every case answers the same way.
  it.each([
    ['a token that is not a JWT', MEMBER_LINE_EMAIL, () => 'not-a-jwt', true],
    [
      'a token for another LINE channel',
      MEMBER_LINE_EMAIL,
      () => lineIdToken({ sub: LINE_EMAIL_ID, aud: OTHER_CHANNEL }),
      true,
    ],
    [
      'a genuine token from a LINE-only member',
      MEMBER_LINE,
      () => lineIdToken(),
      true,
    ],
    [
      'a genuine token for a LINE login linked from Profile',
      MEMBER_LINE_LINKED,
      () => lineIdToken({ sub: LINE_LINKED_ID }),
      true,
    ],
    [
      'a genuine token while no LINE channel is configured',
      MEMBER_LINE,
      () => lineIdToken(),
      false,
    ],
  ] as const)(
    'answers %s with PROOF_METHOD_NOT_AVAILABLE, asks LINE nothing, and stores and burns nothing',
    async (_what, member, make, lineChannels) => {
      const { service, proofModel, replayModel } = makeHarness({
        lineChannels,
      });

      const error = await refusal(
        service.proveForSignInAdd({
          userId: member.toHexString(),
          purpose: 'social_link',
          lineIdToken: make(),
        }),
      );

      expect(error.getStatus()).toBe(400);
      expect(error.getResponse()).toMatchObject({
        code: 'PROOF_METHOD_NOT_AVAILABLE',
      });
      expect(axios.post).not.toHaveBeenCalled();
      expect(proofModel.rows).toHaveLength(0);
      expect(replayModel.findOneAndUpdate).not.toHaveBeenCalled();
    },
  );

  it('answers the same on POST /auth/reauth/add-phone', async () => {
    const { service, proofModel } = makeHarness();

    const error = await refusal(
      service.proveForPhoneAdd({
        userId: MEMBER_LINE.toHexString(),
        lineIdToken: lineIdToken(),
      }),
    );

    expect(error.getResponse()).toMatchObject({
      code: 'PROOF_METHOD_NOT_AVAILABLE',
    });
    expect(axios.post).not.toHaveBeenCalled();
    expect(proofModel.rows).toHaveLength(0);
  });
});

describe('spending a LINE-earned proof (#3670 slice 2b)', () => {
  it('adds a first phone with it, spends it, and refuses it a second time', async () => {
    const { service, byId, proofModel } = makeHarness();
    const { reauth_proof } = await service.proveForPhoneAdd({
      userId: MEMBER_LINE.toHexString(),
      lineIdToken: lineIdToken(),
    });

    await expect(
      service.verifyPhone(
        'new-number',
        MEMBER_LINE.toHexString(),
        reauth_proof,
      ),
    ).resolves.toMatchObject({ user: { verified_phone_e164: NEW_PHONE } });
    expect(proofModel.rows[0]).toMatchObject({
      purpose: 'phone_add',
      status: 'consumed',
    });

    // The phone is removed again, so the next add is a first phone once more.
    const member = byId(MEMBER_LINE);
    if (member) {
      delete member.verified_phone_e164;
      delete member.mobile;
    }
    const error = await refusal(
      service.verifyPhone(
        'new-number',
        MEMBER_LINE.toHexString(),
        reauth_proof,
      ),
    );
    expect(error.getResponse()).toMatchObject({
      code: 'ADD_PHONE_PROOF_REQUIRED',
    });
  });

  it('asks a LINE-only member for a proof instead of sending them to support', async () => {
    const { service, claimVerifiedPhone } = makeHarness();

    const error = await refusal(
      service.verifyPhone('new-number', MEMBER_LINE.toHexString()),
    );

    expect(error.getResponse()).toMatchObject({
      code: 'ADD_PHONE_PROOF_REQUIRED',
    });
    expect(claimVerifiedPhone).not.toHaveBeenCalled();
  });

  it("refuses another member's LINE-earned proof", async () => {
    const { service, claimVerifiedPhone } = makeHarness();
    const { reauth_proof } = await service.proveForPhoneAdd({
      userId: MEMBER_LINE_TWO.toHexString(),
      lineIdToken: lineIdToken({ sub: LINE_TWO_ID }),
    });

    const error = await refusal(
      service.verifyPhone(
        'new-number',
        MEMBER_LINE.toHexString(),
        reauth_proof,
      ),
    );

    expect(error.getResponse()).toMatchObject({
      code: 'ADD_PHONE_PROOF_REQUIRED',
    });
    expect(claimVerifiedPhone).not.toHaveBeenCalled();
  });

  it('keeps a social_link proof for its own route: POST /auth/firebase refuses it without burning it, then POST /auth/link/social spends it', async () => {
    const { service, claimVerifiedPhone, claimSocialIdentity } = makeHarness();
    const reauthProof = await lineProof(
      service,
      MEMBER_LINE,
      'social_link',
      lineIdToken(),
    );

    const error = await refusal(
      service.verifyPhone('new-number', MEMBER_LINE.toHexString(), reauthProof),
    );
    expect(error.getResponse()).toMatchObject({
      code: 'ADD_PHONE_PROOF_REQUIRED',
    });
    expect(claimVerifiedPhone).not.toHaveBeenCalled();

    await expect(
      service.linkFirebaseSocialIdentity(
        'google-new',
        MEMBER_LINE.toHexString(),
        reauthProof,
      ),
    ).resolves.toMatchObject({ provider: 'google', already_linked: false });
    expect(claimSocialIdentity).toHaveBeenCalledWith(
      MEMBER_LINE,
      'id_google',
      'google-new',
    );
  });

  it('refuses a LINE-earned proof once its 10 minutes are over', async () => {
    const { service, claimVerifiedPhone } = makeHarness();
    const issuedAt = new Date(Date.now() - REAUTH_PROOF_TTL_MS - 60_000);
    const { reauth_proof } = await service.proveForPhoneAdd(
      {
        userId: MEMBER_LINE.toHexString(),
        lineIdToken: lineIdToken({ iat: nowSeconds(issuedAt) }),
      },
      issuedAt,
    );

    const error = await refusal(
      service.verifyPhone(
        'new-number',
        MEMBER_LINE.toHexString(),
        reauth_proof,
      ),
    );

    expect(error.getResponse()).toMatchObject({
      code: 'ADD_PHONE_PROOF_REQUIRED',
    });
    expect(claimVerifiedPhone).not.toHaveBeenCalled();
  });

  it('lets only one of two concurrent adds spend the same proof', async () => {
    const { service, claimVerifiedPhone } = makeHarness();
    const { reauth_proof } = await service.proveForPhoneAdd({
      userId: MEMBER_LINE.toHexString(),
      lineIdToken: lineIdToken(),
    });

    const results = await Promise.allSettled([
      service.verifyPhone(
        'new-number',
        MEMBER_LINE.toHexString(),
        reauth_proof,
      ),
      service.verifyPhone(
        'new-number',
        MEMBER_LINE.toHexString(),
        reauth_proof,
      ),
    ]);

    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(claimVerifiedPhone).toHaveBeenCalledTimes(1);
  });
});

describe('the proof store, the request bodies and the routes (#3670 slice 2b)', () => {
  it('stores a proof made by a LINE sign-in, for every add purpose', async () => {
    const Model = mongoose.model('ReauthProofLineSpec', ReauthProofSchema);
    for (const purpose of ADD_SIGN_IN_PURPOSES) {
      const doc = new Model({
        proof_hash: 'a'.repeat(64),
        user_id: MEMBER_LINE,
        purpose,
        method: 'line',
        subject_hash: 'b'.repeat(64),
        status: 'issued',
        issued_at: new Date(),
        expires_at: new Date(Date.now() + REAUTH_PROOF_TTL_MS),
      });
      await expect(doc.validate()).resolves.toBeUndefined();
    }
  });

  it('takes a LINE ID token in both bodies', async () => {
    const options = { whitelist: true, forbidNonWhitelisted: true };

    expect(
      await validate(
        plainToInstance(ProveForSignInAddDto, {
          purpose: 'social_link',
          line_id_token: lineIdToken(),
        }),
        options,
      ),
    ).toEqual([]);
    expect(
      await validate(
        plainToInstance(ProveForPhoneAddDto, {
          line_id_token: 'x'.repeat(8192),
        }),
        options,
      ),
    ).toEqual([]);
  });

  it('PIN: refuses a LINE ID token that is not a string or is too long', async () => {
    const options = { whitelist: true, forbidNonWhitelisted: true };

    for (const line_id_token of [123, 'x'.repeat(8193)]) {
      const errors = await validate(
        plainToInstance(ProveForSignInAddDto, {
          purpose: 'social_link',
          line_id_token,
        }),
        options,
      );
      expect(errors.map((error) => error.property)).toContain('line_id_token');
    }
  });

  it('passes the LINE ID token from both routes to the service', async () => {
    const auth = {
      proveForSignInAdd: jest.fn().mockResolvedValue({}),
      proveForPhoneAdd: jest.fn().mockResolvedValue({}),
    };
    const controller = new AuthController(
      auth as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
    );
    const req = { user: { sub: MEMBER_LINE.toHexString() } } as never;
    const token = lineIdToken();

    await controller.proveForSignInAdd(req, {
      purpose: 'social_link',
      line_id_token: token,
    });
    await controller.proveForPhoneAdd(req, { line_id_token: token });

    expect(auth.proveForSignInAdd).toHaveBeenCalledWith({
      userId: MEMBER_LINE.toHexString(),
      purpose: 'social_link',
      tempToken: undefined,
      firebaseIdToken: undefined,
      telegram: undefined,
      lineIdToken: token,
    });
    expect(auth.proveForPhoneAdd).toHaveBeenCalledWith({
      userId: MEMBER_LINE.toHexString(),
      tempToken: undefined,
      firebaseIdToken: undefined,
      telegram: undefined,
      lineIdToken: token,
    });
  });

  it('PIN: every code the LINE proof answers with reaches the app', () => {
    for (const code of [
      'FRESH_SIGN_IN_REQUIRED',
      'SIGN_IN_MISMATCH',
      'PROOF_METHOD_REQUIRED',
      'PROOF_METHOD_NOT_AVAILABLE',
      'SUPPORT_REQUIRED',
    ]) {
      expect(AUTH_FLOW_ERROR_CODES).toContain(code);
    }
  });

  it('never logs the ID token or the LINE user id', async () => {
    const lines: string[] = [];
    const spies = (['log', 'warn', 'error', 'debug'] as const).map((level) =>
      jest
        .spyOn(Logger.prototype, level)
        .mockImplementation((...args: unknown[]) => {
          lines.push(args.map(String).join(' '));
        }),
    );
    try {
      const { service } = makeHarness();
      const fresh = lineIdToken();
      const stale = lineIdToken({ iat: nowSeconds() - 3600 });

      await lineProof(service, MEMBER_LINE, 'social_link', fresh);
      await refusal(
        service.proveForSignInAdd({
          userId: MEMBER_LINE.toHexString(),
          purpose: 'social_link',
          lineIdToken: fresh,
        }),
      );
      await refusal(
        service.proveForSignInAdd({
          userId: MEMBER_LINE.toHexString(),
          purpose: 'social_link',
          lineIdToken: stale,
        }),
      );

      expect(lines.length).toBeGreaterThan(0);
      for (const line of lines) {
        expect(line).not.toContain(fresh);
        expect(line).not.toContain(stale);
        expect(line).not.toContain(LINE_ID);
      }
    } finally {
      for (const spy of spies) spy.mockRestore();
    }
  });
});
