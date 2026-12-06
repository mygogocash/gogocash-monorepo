import 'reflect-metadata';

import { createHash, createHmac } from 'node:crypto';

import { HttpException, Logger } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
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
 * The Telegram single-use ledger, faked as the sign-in specs fake it: an
 * upsert with `returnDocument: 'before'` returns null when this call inserted
 * the digest, and the row when it was already there.
 */
function makeReplayModel() {
  const digests = new Set<string>();
  return {
    digests,
    findOneAndUpdate: jest.fn(async (filter: { signature_digest?: string }) => {
      const digest = String(filter?.signature_digest ?? '');
      if (digests.has(digest)) return { signature_digest: digest };
      digests.add(digest);
      return null;
    }),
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
 * #3670 slice 2a: a fresh Telegram Login Widget confirmation through the
 * account's main Telegram login proves it is the member. Real AuthService,
 * real ReauthProofService over an in-memory proof model, and Telegram's real
 * HMAC.
 */
const MEMBER_TG = oid('c1');
const MEMBER_TG_TWO = oid('c2');
const MEMBER_TG_EMAIL = oid('c3');
const MEMBER_TG_LINKED = oid('c4');
const MEMBER_TG_LINKED_ONLY = oid('c5');
const MEMBER_TG_UNLINKED = oid('c6');
const MEMBER_PW = oid('c7');

const TG_ID = 712345601;
const TG_TWO_ID = 712345602;
const TG_EMAIL_ID = 712345603;
const TG_LINKED_ID = 712345604;
const TG_LINKED_ONLY_ID = 712345605;
const TG_UNLINKED_ID = 712345606;
const LOGIN_BOT_TOKEN = 'login-bot-secret';
const MINI_APP_BOT_TOKEN = 'mini-app-bot-secret';
const NEW_PHONE = '+66877777777';
const JWT_SECRET = 'telegram-reauth-spec-secret';

type Member = {
  _id: Types.ObjectId;
  id_firebase: string;
  provider?: string;
  id_telegram?: string;
  id_google?: string;
  email?: string;
  email_verified?: boolean;
  verified_phone_e164?: string;
  mobile?: string;
  sessions_revoked_at?: Date;
};

function makeHarness() {
  const members: Member[] = [
    // Telegram only, created by a Telegram sign-in.
    {
      _id: MEMBER_TG,
      id_firebase: `telegram_${TG_ID}`,
      provider: 'telegram',
      id_telegram: String(TG_ID),
    },
    // Another Telegram-only member.
    {
      _id: MEMBER_TG_TWO,
      id_firebase: `telegram_${TG_TWO_ID}`,
      provider: 'telegram',
      id_telegram: String(TG_TWO_ID),
    },
    // Telegram sign-up with a verified email.
    {
      _id: MEMBER_TG_EMAIL,
      id_firebase: `telegram_${TG_EMAIL_ID}`,
      provider: 'telegram',
      id_telegram: String(TG_EMAIL_ID),
      email: 'tg.email@gogocash.co',
      email_verified: true,
    },
    // Password sign-up that linked Telegram from Profile.
    {
      _id: MEMBER_TG_LINKED,
      id_firebase: 'pw-tg-linked',
      provider: 'password',
      id_telegram: String(TG_LINKED_ID),
      email: 'tg.linked@gogocash.co',
      email_verified: true,
    },
    // MiniPay sign-up that linked Telegram from Profile: nothing else.
    {
      _id: MEMBER_TG_LINKED_ONLY,
      id_firebase: `minipay:0x${'a'.repeat(40)}`,
      provider: 'minipay',
      id_telegram: String(TG_LINKED_ONLY_ID),
    },
    // Telegram sign-up that linked Google, then unlinked its Telegram.
    {
      _id: MEMBER_TG_UNLINKED,
      id_firebase: `telegram_${TG_UNLINKED_ID}`,
      provider: 'telegram',
      id_google: 'google-tg-unlinked',
      email: 'tg.unlinked@gogocash.co',
      email_verified: true,
    },
    // Password sign-up, no Telegram.
    {
      _id: MEMBER_PW,
      id_firebase: 'pw-main',
      provider: 'password',
      email: 'tg.pw@gogocash.co',
      email_verified: true,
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
  const unused = {} as never;
  const service = new AuthService(
    { get: jest.fn(() => JWT_SECRET) } as never,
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

type WidgetFields = {
  id: number;
  first_name: string;
  username?: string;
  auth_date: number;
};

/**
 * A Login Widget result, signed as Telegram signs it: HMAC-SHA-256 of the
 * sorted `key=value` lines, keyed by SHA-256 of the bot token.
 */
function widget(
  fields: Partial<WidgetFields> = {},
  botToken = LOGIN_BOT_TOKEN,
): WidgetFields & { hash: string } {
  const unsigned: WidgetFields = {
    id: TG_ID,
    first_name: 'Tele',
    auth_date: nowSeconds(),
    ...fields,
  };
  const dataCheckString = Object.keys(unsigned)
    .sort()
    .map((key) => `${key}=${unsigned[key as keyof WidgetFields]}`)
    .join('\n');
  const secretKey = createHash('sha256').update(botToken).digest();
  return {
    ...unsigned,
    hash: createHmac('sha256', secretKey).update(dataCheckString).digest('hex'),
  };
}

/** The digest consumeTelegramSignature stores for a widget payload. */
function widgetDigest(hash: string): string {
  return createHash('sha256').update(`widget:${hash}`).digest('hex');
}

async function telegramProof(
  service: AuthService,
  member: Types.ObjectId,
  purpose: AddPurpose,
  telegram: ReturnType<typeof widget>,
  now?: Date,
) {
  const result = await service.proveForSignInAdd(
    { userId: member.toHexString(), purpose, telegram },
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
  'pw-other': () => ({
    uid: 'pw-other',
    auth_time: nowSeconds(),
    firebase: { sign_in_provider: 'password' },
  }),
};

const ENV_KEYS = [
  ADD_SIGN_IN_STEP_UP_ENABLED_ENV,
  PHONE_ADD_STEP_UP_ENABLED_ENV,
  'TELEGRAM_LOGIN_BOT_TOKEN',
  'MINIPAY_ENABLED',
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
  process.env.TELEGRAM_LOGIN_BOT_TOKEN = LOGIN_BOT_TOKEN;
  // MiniPay off: a MiniPay sign-up here has no wallet proof (#3670 slice 2c),
  // so the member whose only Telegram login was linked from Profile still has
  // no proof that counts.
  delete process.env.MINIPAY_ENABLED;
});

afterEach(() => {
  // The worker process is shared by every spec file under --maxWorkers=1.
  for (const key of ENV_KEYS) {
    if (savedEnv[key] === undefined) delete process.env[key];
    else process.env[key] = savedEnv[key];
  }
});

describe('POST /auth/reauth/add-sign-in and /add-phone: a fresh Telegram confirmation through the main Telegram login (#3670 slice 2a)', () => {
  it.each([...ADD_SIGN_IN_PURPOSES])(
    'issues a single-use %s proof bound to the member, made by a Telegram confirmation',
    async (purpose) => {
      const { service, proofModel } = makeHarness();

      const result = await service.proveForSignInAdd({
        userId: MEMBER_TG.toHexString(),
        purpose,
        telegram: widget(),
      });

      expect(result).toMatchObject({
        purpose,
        reauth_proof: expect.any(String),
        expires_at: expect.any(String),
      });
      expect(proofModel.rows).toHaveLength(1);
      expect(proofModel.rows[0]).toMatchObject({
        purpose,
        method: 'telegram',
        status: 'issued',
        subject_hash: hashReauthSubject(MEMBER_TG.toHexString()),
      });
    },
  );

  it('issues the phone_add proof from POST /auth/reauth/add-phone too: a first phone counts it', async () => {
    const { service, proofModel } = makeHarness();

    await service.proveForPhoneAdd({
      userId: MEMBER_TG.toHexString(),
      telegram: widget(),
    });

    expect(proofModel.rows[0]).toMatchObject({
      purpose: 'phone_add',
      method: 'telegram',
    });
  });

  it('burns the payload in the widget scope Telegram sign-in and linking use, so one confirmation proves once', async () => {
    const { service, proofModel, replayModel } = makeHarness();
    const telegram = widget();

    await telegramProof(service, MEMBER_TG, 'social_link', telegram);
    const error = await refusal(
      service.proveForSignInAdd({
        userId: MEMBER_TG.toHexString(),
        purpose: 'phone_add',
        telegram,
      }),
    );

    expect(error.getResponse()).toMatchObject({
      code: 'FRESH_SIGN_IN_REQUIRED',
    });
    expect(proofModel.rows).toHaveLength(1);
    expect(replayModel.findOneAndUpdate.mock.calls[0][0]).toEqual({
      signature_digest: widgetDigest(telegram.hash),
    });
  });

  it('refuses a payload that a Telegram sign-in or a Telegram link already used', async () => {
    const { service, proofModel, replayModel } = makeHarness();
    const telegram = widget();
    replayModel.digests.add(widgetDigest(telegram.hash));

    const error = await refusal(
      service.proveForSignInAdd({
        userId: MEMBER_TG.toHexString(),
        purpose: 'social_link',
        telegram,
      }),
    );

    expect(error.getResponse()).toMatchObject({
      code: 'FRESH_SIGN_IN_REQUIRED',
    });
    expect(proofModel.rows).toHaveLength(0);
  });

  it('PIN: refuses a used widget payload re-sent with its hash upper-cased, and burns nothing new', async () => {
    const { service, proofModel, replayModel } = makeHarness();
    const telegram = widget();
    replayModel.digests.add(widgetDigest(telegram.hash));

    // Telegram sends lower-case hex. An upper-cased copy of a used hash would
    // key a fresh burn, so it is refused before any burn is attempted.
    const error = await refusal(
      service.proveForSignInAdd({
        userId: MEMBER_TG.toHexString(),
        purpose: 'social_link',
        telegram: { ...telegram, hash: telegram.hash.toUpperCase() },
      }),
    );

    expect(error.getResponse()).toMatchObject({
      code: 'FRESH_SIGN_IN_REQUIRED',
    });
    expect(proofModel.rows).toHaveLength(0);
    expect(replayModel.findOneAndUpdate).not.toHaveBeenCalled();
    expect(replayModel.digests.size).toBe(1);
  });

  it.each([
    ['older than 60 seconds', (now: number) => widget({ auth_date: now - 61 })],
    [
      'dated after the request',
      (now: number) => widget({ auth_date: now + 5 }),
    ],
    [
      'signed with the Mini App bot token',
      (now: number) => widget({ auth_date: now }, MINI_APP_BOT_TOKEN),
    ],
    [
      'changed after Telegram signed it',
      (now: number) => ({
        ...widget({ auth_date: now }),
        first_name: 'Someone',
      }),
    ],
  ] as const)(
    'refuses a payload %s, and stores and burns nothing',
    async (_what, make) => {
      const { service, proofModel, replayModel } = makeHarness();
      const now = new Date();

      const error = await refusal(
        service.proveForSignInAdd(
          {
            userId: MEMBER_TG.toHexString(),
            purpose: 'social_link',
            telegram: make(nowSeconds(now)),
          },
          now,
        ),
      );

      expect(error.getResponse()).toMatchObject({
        code: 'FRESH_SIGN_IN_REQUIRED',
      });
      expect(proofModel.rows).toHaveLength(0);
      expect(replayModel.findOneAndUpdate).not.toHaveBeenCalled();
    },
  );

  it('PIN: refuses a fresh widget payload whose hash is upper-cased, and stores and burns nothing', async () => {
    const { service, proofModel, replayModel } = makeHarness();
    const now = new Date();
    const telegram = widget({ auth_date: nowSeconds(now) });

    // Genuine and fresh, but the hash is not the canonical lower-case form.
    const error = await refusal(
      service.proveForSignInAdd(
        {
          userId: MEMBER_TG.toHexString(),
          purpose: 'social_link',
          telegram: { ...telegram, hash: telegram.hash.toUpperCase() },
        },
        now,
      ),
    );

    expect(error.getResponse()).toMatchObject({
      code: 'FRESH_SIGN_IN_REQUIRED',
    });
    expect(proofModel.rows).toHaveLength(0);
    expect(replayModel.findOneAndUpdate).not.toHaveBeenCalled();
    expect(replayModel.digests.size).toBe(0);
  });

  it('accepts a payload exactly 60 seconds old', async () => {
    const { service, proofModel } = makeHarness();
    const now = new Date();

    await telegramProof(
      service,
      MEMBER_TG,
      'social_link',
      widget({ auth_date: nowSeconds(now) - 60 }),
      now,
    );

    expect(proofModel.rows).toHaveLength(1);
  });

  it('refuses a payload signed before the last sign out everywhere', async () => {
    const { service, byId, proofModel } = makeHarness();
    const now = new Date();
    const member = byId(MEMBER_TG);
    if (member) member.sessions_revoked_at = now;

    const error = await refusal(
      service.proveForSignInAdd(
        {
          userId: MEMBER_TG.toHexString(),
          purpose: 'social_link',
          telegram: widget({ auth_date: nowSeconds(now) - 30 }),
        },
        now,
      ),
    );

    expect(error.getResponse()).toMatchObject({
      code: 'FRESH_SIGN_IN_REQUIRED',
    });
    expect(proofModel.rows).toHaveLength(0);
  });

  it('PIN: accepts a payload signed after the last sign out everywhere, inside the 60 seconds', async () => {
    const { service, byId, proofModel } = makeHarness();
    const now = new Date();
    const member = byId(MEMBER_TG);
    if (member) member.sessions_revoked_at = new Date(now.getTime() - 30_000);

    await telegramProof(
      service,
      MEMBER_TG,
      'social_link',
      widget({ auth_date: nowSeconds(now) - 10 }),
      now,
    );

    expect(proofModel.rows).toHaveLength(1);
  });

  it.each([
    ["another member's Telegram account", MEMBER_TG, TG_TWO_ID],
    ['a Telegram login linked from Profile', MEMBER_TG_LINKED, TG_LINKED_ID],
    [
      'the Telegram account a sign-up was created with, once unlinked',
      MEMBER_TG_UNLINKED,
      TG_UNLINKED_ID,
    ],
  ] as const)(
    'refuses %s with SIGN_IN_MISMATCH, and stores and burns nothing',
    async (_what, member, telegramId) => {
      const { service, proofModel, replayModel } = makeHarness();

      const error = await refusal(
        service.proveForSignInAdd({
          userId: member.toHexString(),
          purpose: 'social_link',
          telegram: widget({ id: telegramId }),
        }),
      );

      expect(error.getResponse()).toMatchObject({ code: 'SIGN_IN_MISMATCH' });
      expect(proofModel.rows).toHaveLength(0);
      expect(replayModel.findOneAndUpdate).not.toHaveBeenCalled();
    },
  );

  it('tells a member whose only Telegram login was linked from Profile to contact support, and stores nothing', async () => {
    const { service, proofModel } = makeHarness();

    const error = await refusal(
      service.proveForSignInAdd({
        userId: MEMBER_TG_LINKED_ONLY.toHexString(),
        purpose: 'social_link',
        telegram: widget({ id: TG_LINKED_ONLY_ID }),
      }),
    );

    expect(error.getResponse()).toMatchObject({ code: 'SUPPORT_REQUIRED' });
    expect(proofModel.rows).toHaveLength(0);
  });

  it('asks for exactly one way to prove it', async () => {
    const { service, proofModel } = makeHarness();

    for (const extra of [
      { telegram: widget(), tempToken: 'otp-temp' },
      { telegram: widget(), firebaseIdToken: 'pw-main-stale' },
      { telegram: [widget()] },
    ]) {
      const error = await refusal(
        service.proveForSignInAdd({
          userId: MEMBER_TG.toHexString(),
          purpose: 'social_link',
          ...extra,
        } as never),
      );
      expect(error.getResponse()).toMatchObject({
        code: 'PROOF_METHOD_REQUIRED',
      });
    }
    expect(proofModel.rows).toHaveLength(0);
  });

  it('answers 503 when the Telegram login bot token is not set, and stores and burns nothing', async () => {
    delete process.env.TELEGRAM_LOGIN_BOT_TOKEN;
    const { service, proofModel, replayModel } = makeHarness();

    const error = await refusal(
      service.proveForSignInAdd({
        userId: MEMBER_TG.toHexString(),
        purpose: 'social_link',
        telegram: widget(),
      }),
    );

    expect(error.getStatus()).toBe(503);
    expect(proofModel.rows).toHaveLength(0);
    expect(replayModel.findOneAndUpdate).not.toHaveBeenCalled();
  });

  it('answers 503 when the replay store fails, not FRESH_SIGN_IN_REQUIRED, and stores no proof', async () => {
    const { service, proofModel, replayModel } = makeHarness();
    replayModel.findOneAndUpdate.mockRejectedValueOnce(
      new Error('connection timed out'),
    );

    const error = await refusal(
      service.proveForSignInAdd({
        userId: MEMBER_TG.toHexString(),
        purpose: 'social_link',
        telegram: widget(),
      }),
    );

    // #3670 (the #4772 review F2): an outage is not a used payload.
    expect(error.getStatus()).toBe(503);
    expect(error.getResponse()).not.toHaveProperty('code');
    expect(proofModel.rows).toHaveLength(0);
  });

  it('PIN: with both switches off, GET /auth/social-links lists no Telegram method, as today', async () => {
    delete process.env[ADD_SIGN_IN_STEP_UP_ENABLED_ENV];
    delete process.env[PHONE_ADD_STEP_UP_ENABLED_ENV];
    const { service } = makeHarness();

    await expect(
      service.getSocialLinks(MEMBER_TG.toHexString()),
    ).resolves.toMatchObject({ step_up_methods: [] });
    await expect(
      service.getSocialLinks(MEMBER_TG_EMAIL.toHexString()),
    ).resolves.toMatchObject({ step_up_methods: ['email_code'] });
  });

  it('with both switches off, a Telegram confirmation does not count: PROOF_METHOD_NOT_AVAILABLE, and nothing is stored or burned', async () => {
    delete process.env[ADD_SIGN_IN_STEP_UP_ENABLED_ENV];
    delete process.env[PHONE_ADD_STEP_UP_ENABLED_ENV];
    const { service, proofModel, replayModel } = makeHarness();

    const error = await refusal(
      service.proveForSignInAdd({
        userId: MEMBER_TG_EMAIL.toHexString(),
        purpose: 'social_link',
        telegram: widget({ id: TG_EMAIL_ID }),
      }),
    );

    expect(error.getResponse()).toMatchObject({
      code: 'PROOF_METHOD_NOT_AVAILABLE',
    });
    expect(proofModel.rows).toHaveLength(0);
    expect(replayModel.findOneAndUpdate).not.toHaveBeenCalled();
  });

  it('lists telegram in GET /auth/social-links for the main Telegram login only, while either switch is on', async () => {
    const { service } = makeHarness();

    await expect(
      service.getSocialLinks(MEMBER_TG.toHexString()),
    ).resolves.toMatchObject({ step_up_methods: ['telegram'] });
    await expect(
      service.getSocialLinks(MEMBER_TG_EMAIL.toHexString()),
    ).resolves.toMatchObject({ step_up_methods: ['email_code', 'telegram'] });
    await expect(
      service.getSocialLinks(MEMBER_TG_LINKED.toHexString()),
    ).resolves.toMatchObject({ step_up_methods: ['email_code', 'password'] });

    delete process.env[ADD_SIGN_IN_STEP_UP_ENABLED_ENV];
    process.env[PHONE_ADD_STEP_UP_ENABLED_ENV] = '1';
    await expect(
      service.getSocialLinks(MEMBER_TG.toHexString()),
    ).resolves.toMatchObject({ step_up_methods: ['telegram'] });
  });
});

describe('with both switches off, every Telegram body answers PROOF_METHOD_NOT_AVAILABLE before any work (#3670 slice 2a)', () => {
  beforeEach(() => {
    delete process.env[ADD_SIGN_IN_STEP_UP_ENABLED_ENV];
    delete process.env[PHONE_ADD_STEP_UP_ENABLED_ENV];
  });

  // The switch-off gate in proveForSignInAdd runs before the account is read
  // and before the payload is checked, so every case below, a Telegram-only
  // member included, answers PROOF_METHOD_NOT_AVAILABLE.
  it.each([
    [
      'a payload with a bad signature',
      MEMBER_TG_EMAIL,
      (now: number) => ({
        ...widget({ id: TG_EMAIL_ID, auth_date: now }),
        first_name: 'Someone',
      }),
    ],
    [
      'a stale payload',
      MEMBER_TG_EMAIL,
      (now: number) => widget({ id: TG_EMAIL_ID, auth_date: now - 61 }),
    ],
    [
      'a genuine payload for a Telegram login that is not the main login',
      MEMBER_TG_LINKED,
      (now: number) => widget({ id: TG_LINKED_ID, auth_date: now }),
    ],
    [
      'a genuine payload from a Telegram-only member',
      MEMBER_TG,
      (now: number) => widget({ auth_date: now }),
    ],
  ] as const)(
    'answers %s with PROOF_METHOD_NOT_AVAILABLE, and stores and burns nothing',
    async (_what, member, make) => {
      const { service, proofModel, replayModel } = makeHarness();
      const now = new Date();

      const error = await refusal(
        service.proveForSignInAdd(
          {
            userId: member.toHexString(),
            purpose: 'social_link',
            telegram: make(nowSeconds(now)),
          },
          now,
        ),
      );

      expect(error.getResponse()).toMatchObject({
        code: 'PROOF_METHOD_NOT_AVAILABLE',
      });
      expect(proofModel.rows).toHaveLength(0);
      expect(replayModel.findOneAndUpdate).not.toHaveBeenCalled();
    },
  );

  it.each([
    ['a genuine payload', () => widget({ id: TG_EMAIL_ID })],
    [
      'a payload with a bad signature',
      () => ({ ...widget({ id: TG_EMAIL_ID }), first_name: 'Someone' }),
    ],
  ] as const)(
    'answers %s with PROOF_METHOD_NOT_AVAILABLE, not 503, while TELEGRAM_LOGIN_BOT_TOKEN is not set',
    async (_what, make) => {
      delete process.env.TELEGRAM_LOGIN_BOT_TOKEN;
      const { service, proofModel, replayModel } = makeHarness();

      const error = await refusal(
        service.proveForSignInAdd({
          userId: MEMBER_TG_EMAIL.toHexString(),
          purpose: 'social_link',
          telegram: make(),
        }),
      );

      expect(error.getStatus()).toBe(400);
      expect(error.getResponse()).toMatchObject({
        code: 'PROOF_METHOD_NOT_AVAILABLE',
      });
      expect(proofModel.rows).toHaveLength(0);
      expect(replayModel.findOneAndUpdate).not.toHaveBeenCalled();
    },
  );
});

describe('spending a Telegram-earned proof (#3670 slice 2a)', () => {
  it('adds a first phone with it, spends it, and refuses it a second time', async () => {
    const { service, byId, proofModel } = makeHarness();
    const { reauth_proof } = await service.proveForPhoneAdd({
      userId: MEMBER_TG.toHexString(),
      telegram: widget(),
    });

    await expect(
      service.verifyPhone('new-number', MEMBER_TG.toHexString(), reauth_proof),
    ).resolves.toMatchObject({ user: { verified_phone_e164: NEW_PHONE } });
    expect(proofModel.rows[0]).toMatchObject({
      purpose: 'phone_add',
      status: 'consumed',
    });

    // The phone is removed again, so the next add is a first phone once more.
    const member = byId(MEMBER_TG);
    if (member) {
      delete member.verified_phone_e164;
      delete member.mobile;
    }
    const error = await refusal(
      service.verifyPhone('new-number', MEMBER_TG.toHexString(), reauth_proof),
    );
    expect(error.getResponse()).toMatchObject({
      code: 'ADD_PHONE_PROOF_REQUIRED',
    });
  });

  it('asks a Telegram-only member for a proof instead of sending them to support', async () => {
    const { service, claimVerifiedPhone } = makeHarness();

    const error = await refusal(
      service.verifyPhone('new-number', MEMBER_TG.toHexString()),
    );

    expect(error.getResponse()).toMatchObject({
      code: 'ADD_PHONE_PROOF_REQUIRED',
    });
    expect(claimVerifiedPhone).not.toHaveBeenCalled();
  });

  it("refuses another member's Telegram-earned proof", async () => {
    const { service, claimVerifiedPhone } = makeHarness();
    const { reauth_proof } = await service.proveForPhoneAdd({
      userId: MEMBER_TG_TWO.toHexString(),
      telegram: widget({ id: TG_TWO_ID }),
    });

    const error = await refusal(
      service.verifyPhone('new-number', MEMBER_TG.toHexString(), reauth_proof),
    );

    expect(error.getResponse()).toMatchObject({
      code: 'ADD_PHONE_PROOF_REQUIRED',
    });
    expect(claimVerifiedPhone).not.toHaveBeenCalled();
  });

  it('keeps a social_link proof for its own route: POST /auth/firebase refuses it without burning it, then POST /auth/link/social spends it', async () => {
    const { service, claimVerifiedPhone, claimSocialIdentity } = makeHarness();
    const reauthProof = await telegramProof(
      service,
      MEMBER_TG,
      'social_link',
      widget(),
    );

    const error = await refusal(
      service.verifyPhone('new-number', MEMBER_TG.toHexString(), reauthProof),
    );
    expect(error.getResponse()).toMatchObject({
      code: 'ADD_PHONE_PROOF_REQUIRED',
    });
    expect(claimVerifiedPhone).not.toHaveBeenCalled();

    await expect(
      service.linkFirebaseSocialIdentity(
        'google-new',
        MEMBER_TG.toHexString(),
        reauthProof,
      ),
    ).resolves.toMatchObject({ provider: 'google', already_linked: false });
    expect(claimSocialIdentity).toHaveBeenCalledWith(
      MEMBER_TG,
      'id_google',
      'google-new',
    );
  });

  it('refuses a Telegram-earned proof once its 10 minutes are over', async () => {
    const { service, claimVerifiedPhone } = makeHarness();
    const issuedAt = new Date(Date.now() - REAUTH_PROOF_TTL_MS - 60_000);
    const { reauth_proof } = await service.proveForPhoneAdd(
      {
        userId: MEMBER_TG.toHexString(),
        telegram: widget({ auth_date: nowSeconds(issuedAt) }),
      },
      issuedAt,
    );

    const error = await refusal(
      service.verifyPhone('new-number', MEMBER_TG.toHexString(), reauth_proof),
    );

    expect(error.getResponse()).toMatchObject({
      code: 'ADD_PHONE_PROOF_REQUIRED',
    });
    expect(claimVerifiedPhone).not.toHaveBeenCalled();
  });

  it('lets only one of two concurrent adds spend the same proof', async () => {
    const { service, claimVerifiedPhone } = makeHarness();
    const { reauth_proof } = await service.proveForPhoneAdd({
      userId: MEMBER_TG.toHexString(),
      telegram: widget(),
    });

    const results = await Promise.allSettled([
      service.verifyPhone('new-number', MEMBER_TG.toHexString(), reauth_proof),
      service.verifyPhone('new-number', MEMBER_TG.toHexString(), reauth_proof),
    ]);

    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(claimVerifiedPhone).toHaveBeenCalledTimes(1);
  });
});

describe('the proof store, the request bodies and the routes (#3670 slice 2a)', () => {
  it('stores a proof made by a Telegram confirmation, for every add purpose', async () => {
    const Model = mongoose.model('ReauthProofTelegramSpec', ReauthProofSchema);
    for (const purpose of ADD_SIGN_IN_PURPOSES) {
      const doc = new Model({
        proof_hash: 'a'.repeat(64),
        user_id: MEMBER_TG,
        purpose,
        method: 'telegram',
        subject_hash: 'b'.repeat(64),
        status: 'issued',
        issued_at: new Date(),
        expires_at: new Date(Date.now() + REAUTH_PROOF_TTL_MS),
      });
      await expect(doc.validate()).resolves.toBeUndefined();
    }
  });

  it('takes the Telegram widget result in both bodies', async () => {
    const options = { whitelist: true, forbidNonWhitelisted: true };
    const telegram = {
      ...widget({ username: 'tele' }),
      last_name: 'Gram',
      photo_url: 'https://t.me/i/userpic/320/tele.jpg',
    };

    expect(
      await validate(
        plainToInstance(ProveForSignInAddDto, {
          purpose: 'social_link',
          telegram,
        }),
        options,
      ),
    ).toEqual([]);
    expect(
      await validate(
        plainToInstance(ProveForPhoneAddDto, { telegram }),
        options,
      ),
    ).toEqual([]);
  });

  it('PIN: refuses a malformed Telegram result in the body', async () => {
    const options = { whitelist: true, forbidNonWhitelisted: true };
    const good = widget();

    for (const telegram of [
      'not-an-object',
      [good],
      { ...good, extra: 'field' },
      {
        first_name: good.first_name,
        auth_date: good.auth_date,
        hash: good.hash,
      },
      { ...good, hash: 'h'.repeat(129) },
    ]) {
      const errors = await validate(
        plainToInstance(ProveForSignInAddDto, {
          purpose: 'social_link',
          telegram,
        }),
        options,
      );
      expect(errors.map((error) => error.property)).toContain('telegram');
    }
  });

  it('passes the Telegram result from both routes to the service', async () => {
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
    const req = { user: { sub: MEMBER_TG.toHexString() } } as never;
    const telegram = widget();

    await controller.proveForSignInAdd(req, {
      purpose: 'social_link',
      telegram,
    });
    await controller.proveForPhoneAdd(req, { telegram });

    expect(auth.proveForSignInAdd).toHaveBeenCalledWith({
      userId: MEMBER_TG.toHexString(),
      purpose: 'social_link',
      tempToken: undefined,
      firebaseIdToken: undefined,
      telegram,
    });
    expect(auth.proveForPhoneAdd).toHaveBeenCalledWith({
      userId: MEMBER_TG.toHexString(),
      tempToken: undefined,
      firebaseIdToken: undefined,
      telegram,
    });
  });

  it('PIN: the Firebase re-sign-in keeps its codes and words', async () => {
    const { service } = makeHarness();

    const stale = await refusal(
      service.proveForSignInAdd({
        userId: MEMBER_PW.toHexString(),
        purpose: 'social_link',
        firebaseIdToken: 'pw-main-stale',
      }),
    );
    expect(stale.getResponse()).toEqual({
      code: 'FRESH_SIGN_IN_REQUIRED',
      message: 'Sign in again with your usual method, then try again.',
    });
    const mismatch = await refusal(
      service.proveForSignInAdd({
        userId: MEMBER_PW.toHexString(),
        purpose: 'social_link',
        firebaseIdToken: 'pw-other',
      }),
    );
    expect(mismatch.getResponse()).toEqual({
      code: 'SIGN_IN_MISMATCH',
      message: 'Sign in with the account you use for GoGoCash.',
    });
  });

  it('PIN: every code the Telegram proof answers with reaches the app', () => {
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

  it('never logs the Telegram hash or the Telegram id', async () => {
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
      const fresh = widget();
      const stale = widget({ auth_date: nowSeconds() - 3600 });

      await telegramProof(service, MEMBER_TG, 'social_link', fresh);
      await refusal(
        service.proveForSignInAdd({
          userId: MEMBER_TG.toHexString(),
          purpose: 'social_link',
          telegram: fresh,
        }),
      );
      await refusal(
        service.proveForSignInAdd({
          userId: MEMBER_TG.toHexString(),
          purpose: 'social_link',
          telegram: stale,
        }),
      );

      expect(lines.length).toBeGreaterThan(0);
      for (const line of lines) {
        expect(line).not.toContain(fresh.hash);
        expect(line).not.toContain(stale.hash);
        expect(line).not.toContain(String(TG_ID));
      }
    } finally {
      for (const spy of spies) spy.mockRestore();
    }
  });
});
