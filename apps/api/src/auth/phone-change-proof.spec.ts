import 'reflect-metadata';

import {
  BadRequestException,
  ConflictException,
  ExecutionContext,
  ForbiddenException,
  HttpException,
  UnauthorizedException,
} from '@nestjs/common';
import { GUARDS_METADATA, MODULE_METADATA } from '@nestjs/common/constants';
import { Reflector } from '@nestjs/core';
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
import { AuthModule } from './auth.module';
import { AuthService, CURRENT_PHONE_CODE_MAX_AGE_MS } from './auth.service';
import { FirebaseAuthGuard } from './firebase-auth.guard';
import { RATE_LIMIT_KEY, RateLimitGuard } from './rate-limit.guard';
import { setSharedRateLimitStore } from './rate-limit.store';
import { ReauthProofService } from './reauth-proof.service';
import { MongoReauthProofAdapter } from './reauth-proof.mongo.adapter';
import { REAUTH_PROOF_TTL_MS } from './schemas/reauth-proof.schema';
import { thrownBy } from 'src/test-support/thrown-by';

/**
 * #3665 — changing a phone number needs a fresh code to the CURRENT number
 * first. These run the real AuthService against the real ReauthProofService
 * (over an in-memory model that evaluates the filters it sends), so "wrong",
 * "expired", "reused" and "another member's" proofs are refused by the actual
 * spend query, not by a stubbed result.
 */

const MEMBER_A = new Types.ObjectId('64b0000000000000000000a1');
const MEMBER_B = new Types.ObjectId('64b0000000000000000000b2');
/** Legacy verified phone stored only as Thai local `mobile` (pre mid-2026). */
const MEMBER_LEGACY_MOBILE = new Types.ObjectId('64b0000000000000000000c3');
/** Truly no phone: add-phone path. */
const MEMBER_NO_PHONE = new Types.ObjectId('64b0000000000000000000d4');
const PHONE_A = '+66811111111';
const PHONE_B = '+66822222222';
const NEW_PHONE = '+66833333333';
const LEGACY_LOCAL = '0899999999';
const LEGACY_E164 = '+66899999999';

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
  verified_phone_e164?: string;
  mobile?: string;
  disabled?: boolean;
  sessions_revoked_at?: Date;
};

function makeHarness(options: { wireProofs?: boolean } = {}) {
  const members: Member[] = [
    {
      _id: MEMBER_A,
      id_firebase: 'line_a',
      verified_phone_e164: PHONE_A,
      mobile: PHONE_A,
    },
    {
      _id: MEMBER_B,
      id_firebase: 'line_b',
      verified_phone_e164: PHONE_B,
      mobile: PHONE_B,
    },
    // #3665: phone verified before verified_phone_e164 existed — only `mobile`.
    { _id: MEMBER_LEGACY_MOBILE, id_firebase: 'line_c', mobile: LEGACY_LOCAL },
    // No phone at all: still the add-phone path.
    { _id: MEMBER_NO_PHONE, id_firebase: 'line_d' },
  ];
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
      const member = members.find((candidate) => candidate._id.equals(id));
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
  const unused = {} as never;
  const service = new AuthService(
    unused,
    { findOne, claimVerifiedPhone } as never,
    unused,
    unused,
    unused,
    unused,
    unused,
    unused,
    unused,
    undefined,
    options.wireProofs === false ? undefined : proofs,
  );
  return { service, members, claimVerifiedPhone, proofModel };
}

const nowSeconds = () => Math.floor(Date.now() / 1000);

/** A Firebase phone sign-in made `ageMs` ago with a code to `phone`. */
function phoneLogin(phone: string, ageMs = 0) {
  return {
    uid: `phone-uid-${phone}`,
    phone_number: phone,
    auth_time: Math.floor((Date.now() - ageMs) / 1000),
    firebase: { sign_in_provider: 'phone' },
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

beforeEach(() => {
  jest.useRealTimers();
  verifyIdTokenMock.mockReset();
  useTokens({
    'current-a': phoneLogin(PHONE_A),
    'current-b': phoneLogin(PHONE_B),
    'legacy-mobile': phoneLogin(LEGACY_E164),
    'new-number': phoneLogin(NEW_PHONE),
    'same-a': phoneLogin(PHONE_A),
  });
});

afterEach(() => {
  jest.useRealTimers();
});

describe('POST /auth/firebase: replacing a verified phone (#3665)', () => {
  it('refuses a different number without a proof and leaves the phone as it was', async () => {
    const { service, members, claimVerifiedPhone } = makeHarness();

    const error = await refusal(
      service.verifyPhone('new-number', MEMBER_A.toHexString()),
    );

    expect(error).toBeInstanceOf(BadRequestException);
    expect(error.getResponse()).toMatchObject({
      code: 'CURRENT_PHONE_PROOF_REQUIRED',
    });
    expect(claimVerifiedPhone).not.toHaveBeenCalled();
    expect(members[0].verified_phone_e164).toBe(PHONE_A);
  });

  it('replaces the number on the same account with a proof of the current one', async () => {
    const { service, members } = makeHarness();
    const { reauth_proof } = await service.proveCurrentPhone(
      'current-a',
      MEMBER_A.toHexString(),
    );

    const result = await service.verifyPhone(
      'new-number',
      MEMBER_A.toHexString(),
      reauth_proof,
    );

    expect(result.user).toMatchObject({
      _id: MEMBER_A,
      verified_phone_e164: NEW_PHONE,
    });
    expect(members[0].verified_phone_e164).toBe(NEW_PHONE);
  });

  it('refuses a wrong proof', async () => {
    const { service, claimVerifiedPhone } = makeHarness();
    await service.proveCurrentPhone('current-a', MEMBER_A.toHexString());

    const error = await refusal(
      service.verifyPhone(
        'new-number',
        MEMBER_A.toHexString(),
        'not-the-proof-the-server-issued-xxxxxxxxxxx',
      ),
    );

    expect(error.getResponse()).toMatchObject({
      code: 'CURRENT_PHONE_PROOF_REQUIRED',
    });
    expect(claimVerifiedPhone).not.toHaveBeenCalled();
  });

  it('refuses an expired proof', async () => {
    const { service, claimVerifiedPhone } = makeHarness();
    const start = new Date('2026-10-20T10:00:00.000Z');
    jest.useFakeTimers({ now: start, doNotFake: ['nextTick', 'setImmediate'] });
    useTokens({
      'current-a': phoneLogin(PHONE_A),
      'new-number': phoneLogin(NEW_PHONE),
    });
    const { reauth_proof } = await service.proveCurrentPhone(
      'current-a',
      MEMBER_A.toHexString(),
    );

    jest.setSystemTime(new Date(start.getTime() + REAUTH_PROOF_TTL_MS + 1));
    useTokens({ 'new-number': phoneLogin(NEW_PHONE) });
    const error = await refusal(
      service.verifyPhone('new-number', MEMBER_A.toHexString(), reauth_proof),
    );

    expect(error.getResponse()).toMatchObject({
      code: 'CURRENT_PHONE_PROOF_REQUIRED',
    });
    expect(claimVerifiedPhone).not.toHaveBeenCalled();
  });

  it('refuses a reused proof', async () => {
    const { service, members } = makeHarness();
    const { reauth_proof } = await service.proveCurrentPhone(
      'current-a',
      MEMBER_A.toHexString(),
    );
    await service.verifyPhone(
      'new-number',
      MEMBER_A.toHexString(),
      reauth_proof,
    );
    // Back to the original number with the spent proof.
    useTokens({ 'old-number': phoneLogin(PHONE_A) });

    const error = await refusal(
      service.verifyPhone('old-number', MEMBER_A.toHexString(), reauth_proof),
    );

    expect(error.getResponse()).toMatchObject({
      code: 'CURRENT_PHONE_PROOF_REQUIRED',
    });
    expect(members[0].verified_phone_e164).toBe(NEW_PHONE);
  });

  it("refuses another member's proof, and the owner can still spend it", async () => {
    const { service, members } = makeHarness();
    const { reauth_proof } = await service.proveCurrentPhone(
      'current-a',
      MEMBER_A.toHexString(),
    );

    const error = await refusal(
      service.verifyPhone('new-number', MEMBER_B.toHexString(), reauth_proof),
    );
    expect(error.getResponse()).toMatchObject({
      code: 'CURRENT_PHONE_PROOF_REQUIRED',
    });
    expect(members[1].verified_phone_e164).toBe(PHONE_B);

    await expect(
      service.verifyPhone('new-number', MEMBER_A.toHexString(), reauth_proof),
    ).resolves.toMatchObject({ user: { verified_phone_e164: NEW_PHONE } });
  });

  it('refuses a proof issued before the last sign out everywhere', async () => {
    const { service, members } = makeHarness();
    const { reauth_proof } = await service.proveCurrentPhone(
      'current-a',
      MEMBER_A.toHexString(),
    );
    members[0].sessions_revoked_at = new Date(Date.now() + 1_000);

    const error = await refusal(
      service.verifyPhone('new-number', MEMBER_A.toHexString(), reauth_proof),
    );

    expect(error.getResponse()).toMatchObject({
      code: 'CURRENT_PHONE_PROOF_REQUIRED',
    });
    expect(members[0].verified_phone_e164).toBe(PHONE_A);
  });

  it('does not spend the proof when the new number belongs to another account', async () => {
    const { service, members } = makeHarness();
    const { reauth_proof } = await service.proveCurrentPhone(
      'current-a',
      MEMBER_A.toHexString(),
    );

    await expect(
      service.verifyPhone('current-b', MEMBER_A.toHexString(), reauth_proof),
    ).rejects.toBeInstanceOf(ConflictException);
    await expect(
      service.verifyPhone('new-number', MEMBER_A.toHexString(), reauth_proof),
    ).resolves.toBeDefined();
    expect(members[0].verified_phone_e164).toBe(NEW_PHONE);
  });

  it('fails closed when the proof store is not wired', async () => {
    const { service, claimVerifiedPhone } = makeHarness({ wireProofs: false });

    const error = await refusal(
      service.verifyPhone('new-number', MEMBER_A.toHexString(), 'p'.repeat(43)),
    );

    expect(error.getResponse()).toMatchObject({
      code: 'CURRENT_PHONE_PROOF_REQUIRED',
    });
    expect(claimVerifiedPhone).not.toHaveBeenCalled();
  });
});

describe('POST /auth/firebase: members who need no proof (#3665)', () => {
  it('adds a first phone with no proof when the account has no mobile either', async () => {
    const { service, members, proofModel } = makeHarness();

    await expect(
      service.verifyPhone('new-number', MEMBER_NO_PHONE.toHexString()),
    ).resolves.toMatchObject({ user: { verified_phone_e164: NEW_PHONE } });
    expect(members[3].verified_phone_e164).toBe(NEW_PHONE);
    expect(proofModel.findOneAndUpdate).not.toHaveBeenCalled();
  });

  it('re-confirms the number the account already has with no proof', async () => {
    const { service, claimVerifiedPhone, proofModel } = makeHarness();

    await service.verifyPhone('same-a', MEMBER_A.toHexString());

    expect(claimVerifiedPhone).toHaveBeenCalledWith(
      MEMBER_A,
      PHONE_A,
      `phone-uid-${PHONE_A}`,
    );
    expect(proofModel.findOneAndUpdate).not.toHaveBeenCalled();
  });

  it('backfills verified_phone_e164 from a legacy mobile with no proof when the code is for that number', async () => {
    const { service, members, proofModel } = makeHarness();

    await expect(
      service.verifyPhone('legacy-mobile', MEMBER_LEGACY_MOBILE.toHexString()),
    ).resolves.toMatchObject({ user: { verified_phone_e164: LEGACY_E164 } });
    expect(members[2].verified_phone_e164).toBe(LEGACY_E164);
    expect(proofModel.findOneAndUpdate).not.toHaveBeenCalled();
  });
});

describe('legacy mobile-only phone change (#3665)', () => {
  it('issues a proof when the code is for the normalised legacy mobile', async () => {
    const { service, proofModel } = makeHarness();

    const result = await service.proveCurrentPhone(
      'legacy-mobile',
      MEMBER_LEGACY_MOBILE.toHexString(),
    );

    expect(result).toEqual({
      reauth_proof: expect.stringMatching(/^[A-Za-z0-9_-]{43}$/),
      purpose: 'phone_change',
      expires_at: expect.any(String),
    });
    expect(proofModel.rows).toHaveLength(1);
  });

  it('refuses a different number without a proof of the legacy mobile', async () => {
    const { service, members, claimVerifiedPhone } = makeHarness();

    const error = await refusal(
      service.verifyPhone('new-number', MEMBER_LEGACY_MOBILE.toHexString()),
    );

    expect(error.getResponse()).toMatchObject({
      code: 'CURRENT_PHONE_PROOF_REQUIRED',
    });
    expect(claimVerifiedPhone).not.toHaveBeenCalled();
    expect(members[2].verified_phone_e164).toBeUndefined();
    expect(members[2].mobile).toBe(LEGACY_LOCAL);
  });

  it('replaces the legacy mobile on the same account with a proof of it', async () => {
    const { service, members } = makeHarness();
    const { reauth_proof } = await service.proveCurrentPhone(
      'legacy-mobile',
      MEMBER_LEGACY_MOBILE.toHexString(),
    );

    await expect(
      service.verifyPhone(
        'new-number',
        MEMBER_LEGACY_MOBILE.toHexString(),
        reauth_proof,
      ),
    ).resolves.toMatchObject({ user: { verified_phone_e164: NEW_PHONE } });
    expect(members[2].verified_phone_e164).toBe(NEW_PHONE);
    expect(members[2].mobile).toBe(NEW_PHONE);
  });
});

describe('POST /auth/reauth/phone: proving the current number (#3665)', () => {
  it('issues a single-use proof bound to the member and the current number', async () => {
    const { service, proofModel } = makeHarness();

    const result = await service.proveCurrentPhone(
      'current-a',
      MEMBER_A.toHexString(),
    );

    expect(result).toEqual({
      reauth_proof: expect.stringMatching(/^[A-Za-z0-9_-]{43}$/),
      purpose: 'phone_change',
      expires_at: expect.any(String),
    });
    expect(proofModel.rows).toHaveLength(1);
    expect(JSON.stringify(proofModel.rows)).not.toContain(result.reauth_proof);
    expect(JSON.stringify(proofModel.rows)).not.toContain(PHONE_A);
  });

  it('refuses a code to a number that is not the one on the account', async () => {
    const { service, proofModel } = makeHarness();

    const error = await refusal(
      service.proveCurrentPhone('new-number', MEMBER_A.toHexString()),
    );

    expect(error).toBeInstanceOf(BadRequestException);
    expect(error.getResponse()).toMatchObject({
      code: 'CURRENT_PHONE_MISMATCH',
    });
    expect(proofModel.create).not.toHaveBeenCalled();
  });

  it('refuses a phone login older than the freshness window', async () => {
    const { service, proofModel } = makeHarness();
    useTokens({
      'stale-a': phoneLogin(PHONE_A, CURRENT_PHONE_CODE_MAX_AGE_MS + 60_000),
    });

    const error = await refusal(
      service.proveCurrentPhone('stale-a', MEMBER_A.toHexString()),
    );

    expect(error.getResponse()).toMatchObject({
      code: 'FRESH_PHONE_CODE_REQUIRED',
    });
    expect(proofModel.create).not.toHaveBeenCalled();
  });

  it('refuses a member with no verified phone and no normalisable mobile', async () => {
    const { service } = makeHarness();

    const error = await refusal(
      service.proveCurrentPhone('new-number', MEMBER_NO_PHONE.toHexString()),
    );

    expect(error.getResponse()).toMatchObject({ code: 'NO_CURRENT_PHONE' });
  });

  it('refuses a code that is not the normalised legacy mobile', async () => {
    const { service, proofModel } = makeHarness();

    const error = await refusal(
      service.proveCurrentPhone(
        'new-number',
        MEMBER_LEGACY_MOBILE.toHexString(),
      ),
    );

    expect(error.getResponse()).toMatchObject({
      code: 'CURRENT_PHONE_MISMATCH',
    });
    expect(proofModel.create).not.toHaveBeenCalled();
  });

  it('refuses a phone login made before the last sign out everywhere', async () => {
    const { service, members } = makeHarness();
    members[0].sessions_revoked_at = new Date((nowSeconds() + 2) * 1000);

    const error = await refusal(
      service.proveCurrentPhone('current-a', MEMBER_A.toHexString()),
    );

    expect(error).toBeInstanceOf(UnauthorizedException);
    expect(error.getResponse()).toMatchObject({ code: 'SESSION_REVOKED' });
  });

  it('refuses a disabled account, a non-phone token and an invalid token', async () => {
    const { service, members } = makeHarness();
    useTokens({
      google: {
        uid: 'google-uid',
        email: 'member@gogocash.co',
        auth_time: nowSeconds(),
        firebase: { sign_in_provider: 'google.com' },
      },
      'current-a': phoneLogin(PHONE_A),
    });

    await expect(
      service.proveCurrentPhone('google', MEMBER_A.toHexString()),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      service.proveCurrentPhone('forged', MEMBER_A.toHexString()),
    ).rejects.toBeInstanceOf(UnauthorizedException);
    members[0].disabled = true;
    await expect(
      service.proveCurrentPhone('current-a', MEMBER_A.toHexString()),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });
});

describe('route wiring and rate limits (#3665)', () => {
  const proto = AuthController.prototype as unknown as Record<
    string,
    (...args: unknown[]) => unknown
  >;

  // Cloud / e2e shells export E2E_DISABLE_RATE_LIMIT=1; the pin asserts the
  // real budget, so clear it for this describe only (same pattern as
  // member-lookup.http.spec).
  const savedE2eDisable = process.env.E2E_DISABLE_RATE_LIMIT;

  beforeAll(() => {
    delete process.env.E2E_DISABLE_RATE_LIMIT;
  });

  afterAll(() => {
    if (savedE2eDisable === undefined) {
      delete process.env.E2E_DISABLE_RATE_LIMIT;
    } else {
      process.env.E2E_DISABLE_RATE_LIMIT = savedE2eDisable;
    }
  });

  it('AuthModule provides the proof store, so production never fails closed', () => {
    expect(
      Reflect.getMetadata(MODULE_METADATA.PROVIDERS, AuthModule) as unknown[],
    ).toContain(ReauthProofService);
  });

  it.each(['proveCurrentPhone', 'authWithFirebase'])(
    '%s runs Firebase auth, then Terms, then the rate limit',
    (handler) => {
      expect(Reflect.getMetadata(GUARDS_METADATA, proto[handler])).toEqual([
        FirebaseAuthGuard,
        TermsAcceptanceGuard,
        RateLimitGuard,
      ]);
    },
  );

  it.each([
    ['proveCurrentPhone', 5],
    ['authWithFirebase', 10],
  ] as const)(
    '%s allows %d calls a minute per member, then answers 429',
    (handler, max) => {
      // Fresh memory store; mirror rate-limit.guard.spec's Reflector mock so the
      // pin does not depend on Nest metadata wiring in this harness (#2068).
      setSharedRateLimitStore(undefined);
      expect(Reflect.getMetadata(RATE_LIMIT_KEY, proto[handler])).toMatchObject(
        { windowMs: 60_000, max },
      );
      const guard = new RateLimitGuard({
        getAllAndOverride: jest.fn().mockReturnValue({
          windowMs: 60_000,
          max,
          authenticatedPrincipal: { maxPerClient: 30 },
        }),
      } as unknown as Reflector);
      const context = (sub: string) =>
        ({
          switchToHttp: () => ({
            getRequest: () => ({
              route: { path: `/auth/${handler}` },
              headers: {},
              socket: { remoteAddress: '203.0.113.7' },
              user: { sub },
            }),
            getResponse: () => ({ setHeader: jest.fn() }),
          }),
          getHandler: () => proto[handler],
          getClass: () => AuthController,
        }) as unknown as ExecutionContext;

      for (let call = 0; call < max; call += 1) {
        expect(guard.canActivate(context(MEMBER_A.toHexString()))).toBe(true);
      }
      expect(() => guard.canActivate(context(MEMBER_A.toHexString()))).toThrow(
        HttpException,
      );
      const limited = thrownBy(() =>
        guard.canActivate(context(MEMBER_A.toHexString())),
      );
      expect((limited as HttpException).getStatus()).toBe(429);
      // Another member behind the same address keeps their own budget.
      expect(guard.canActivate(context(MEMBER_B.toHexString()))).toBe(true);
    },
  );

  it('passes the proof from the body to the phone link', async () => {
    const verifyPhone = jest.fn().mockResolvedValue({});
    const controller = new AuthController(
      { verifyPhone } as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
    );

    await controller.authWithFirebase(
      { user: { sub: MEMBER_A.toHexString() } } as never,
      { idToken: 'new-number', reauth_proof: 'proof-value' },
    );

    expect(verifyPhone).toHaveBeenCalledWith(
      'new-number',
      MEMBER_A.toHexString(),
      'proof-value',
    );
  });
});
