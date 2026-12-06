import {
  BadGatewayException,
  BadRequestException,
  ConflictException,
  ForbiddenException,
  InternalServerErrorException,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { createHash, createHmac } from 'crypto';

// --- Module-level mocks for external SDKs / network / firebase ---------------
// AuthService talks to three things we must never hit for real in a unit test:
//   - axios   (LINE verification HTTP)
//   - ethers  (SIWE signature recovery)
//   - firebase-admin + getAdminAuth (ID-token verification)
// crypto stays REAL: the Telegram HMAC check and SIWE nonce generation are
// security logic worth exercising for real.
jest.mock('axios', () => ({
  __esModule: true,
  default: { post: jest.fn(), get: jest.fn() },
  post: jest.fn(),
  get: jest.fn(),
}));

const verifyMessageMock = jest.fn();
jest.mock('ethers', () => ({
  __esModule: true,
  ethers: { verifyMessage: (...args: unknown[]) => verifyMessageMock(...args) },
}));

const verifyIdTokenMock = jest.fn();
jest.mock('firebase-admin', () => ({
  __esModule: true,
  auth: () => ({ verifyIdToken: verifyIdTokenMock }),
}));

jest.mock('./firebase-admin.provider', () => ({
  __esModule: true,
  // firebase-admin 14 is modular-only; the service now calls
  // getAdminAuth().verifyIdToken(...) instead of the removed admin.auth().
  getAdminAuth: jest.fn(() => ({ verifyIdToken: verifyIdTokenMock })),
  // Cutover dual-project wrapper: same underlying verification mock, so
  // existing token fixtures drive both the direct and wrapped paths.
  verifyFirebaseIdToken: jest.fn((token: string) => verifyIdTokenMock(token)),
  verifyFirebaseIdTokenWithProject: jest.fn(async (token: string) => ({
    decoded: await verifyIdTokenMock(token),
    project: 'primary',
  })),
  // No cutover secondary project unless a test configures one.
  getSecondaryAdminAuth: jest.fn(() => null),
}));

// The registration-source guard stays REAL by default: every existing test —
// and the "telegram registration disabled" mini-app case below — relies on the
// genuine throw-on-disabled behavior. Only the NEW-user happy-path test flips
// it on or off for a single call, letting us exercise both the create + session
// envelope path and the fail-closed guard without coupling either assertion to
// the manifest's current policy value for telegram.
jest.mock('src/quest-task-engine/registration-source.manifest', () => {
  const actual = jest.requireActual(
    'src/quest-task-engine/registration-source.manifest',
  );
  return {
    __esModule: true,
    ...actual,
    assertRegistrationSourceEnabled: jest.fn(
      actual.assertRegistrationSourceEnabled,
    ),
  };
});

import axios from 'axios';
import { assertRegistrationSourceEnabled } from 'src/quest-task-engine/registration-source.manifest';
import { ADD_SIGN_IN_STEP_UP_ENABLED_ENV, AuthService } from './auth.service';
import { firebaseLoginPredatesRevocation } from './firebase-session-revocation';
import { MongoUserAccountAdapter } from 'src/user/user-account.mongo.adapter';
import { UserService } from 'src/user/user.service';
import { rowMatches } from 'src/test-support/row-matches';
import {
  getAdminAuth,
  getSecondaryAdminAuth,
  verifyFirebaseIdTokenWithProject,
} from './firebase-admin.provider';
import { FIREBASE_LOGIN_FIELDS } from './social-link-policy';
import { TelegramAuthDto } from './dto/auth.dto';
import { MongoMobileAuthHandoffAdapter } from './mobile-auth-handoff.mongo.adapter';
import { MongoSiweNonceAdapter } from './siwe-nonce.mongo.adapter';
import { MongoTelegramAuthReplayAdapter } from './telegram-auth-replay.mongo.adapter';

// Mongo ObjectId-ish strings the service feeds into `new Types.ObjectId(...)`.
const REF_ID = '507f1f77bcf86cd799439011';
const USER_ID = '507f191e810c19729de860ea';

type MockUser = {
  _id: { toString: () => string };
  id_firebase?: string;
  id_line?: string;
  id_password?: string;
  id_google?: string;
  retired_password_uids?: string[];
  disabled?: boolean;
  email?: string;
  email_verified?: boolean;
  mobile?: string;
  username?: string;
  provider?: string;
  id_telegram?: string;
  address?: string;
  avatar_url?: string;
};

function makeUser(overrides: Partial<MockUser> = {}): MockUser {
  return {
    _id: { toString: () => USER_ID },
    id_firebase: 'fb-uid-1',
    disabled: false,
    email: 'member@gogocash.co',
    ...overrides,
  };
}

/**
 * Build an AuthService with every injected dependency mocked. Tests override
 * the specific jest.fn()s they care about. The real class logic runs against
 * these fakes — nothing reaches Mongo, the network, or Firebase.
 */
function makeService(
  overrides: {
    userService?: Partial<Record<string, jest.Mock>>;
    config?: Record<string, string>;
    accountRegistration?: { registerVerified: jest.Mock };
    userIdentityService?: Partial<Record<string, jest.Mock>>;
    legalDocumentService?: {
      registrationTermsAcceptance: jest.Mock;
    };
    reauthProofs?: { issue: jest.Mock; consume: jest.Mock };
  } = {},
) {
  const userService = {
    findOne: jest.fn(),
    // #4336 review round 1 F2: the raw merge-link read every sign-in,
    // refresh and hand-off makes. Default: never merged.
    findMergeLink: jest.fn(async (id: unknown) => ({ _id: id })),
    update: jest.fn(),
    claimVerifiedPhone: jest.fn(),
    claimVerifiedEmail: jest.fn(),
    createFromFirebase: jest.fn(),
    // Duplicate-binding preflight (#620B). 0 and 1 both mean "not ambiguous";
    // the tests that need the ambiguous state override this with 2.
    countBy: jest.fn().mockResolvedValue(0),
    // #2804 — "does another account already sign in with this Firebase login".
    firebaseLoginHeldByAnotherAccount: jest.fn().mockResolvedValue(false),
    // #4430 - "does any account already sign in with this Firebase login".
    firebaseLoginHeldByAnyAccount: jest.fn().mockResolvedValue(false),
    // #1880 — default to "account exists, now at version 1" so only the
    // revocation tests need to care.
    incrementSessionVersion: jest.fn().mockResolvedValue(1),
    ...overrides.userService,
  };

  const jwtService = {
    sign: jest
      .fn()
      .mockImplementation((payload: { typ?: string }) =>
        payload?.typ === 'refresh'
          ? 'signed.refresh.token'
          : 'signed.jwt.token',
      ),
    verify: jest.fn(),
  };

  // Mongoose model mock: callable as a constructor (`new this.pointModel(...)`)
  // AND exposes static query helpers used by updatePoint / SIWE flows.
  const savedPoints: unknown[] = [];
  const pointModel: any = jest.fn().mockImplementation((doc: unknown) => ({
    ...(doc as object),
    save: jest.fn().mockImplementation(async () => {
      savedPoints.push(doc);
      return doc;
    }),
  }));
  pointModel.findOne = jest.fn();
  pointModel.__saved = savedPoints;

  const siweNonceModel = {
    create: jest.fn().mockResolvedValue({}),
    findOneAndDelete: jest.fn(),
  };

  // Faithful stand-in for the real single-use ledger: `findOneAndUpdate` with
  // `upsert: true` + `returnDocument: 'before'` returns the PRE-IMAGE, so `null` means this
  // call inserted (first redemption) and a document means it was already there
  // (replay). Backed by a real Set so redeeming the same payload twice in one
  // test genuinely goes down the second branch.
  const telegramReplayStore = new Set<string>();
  const telegramAuthReplayModel = {
    findOneAndUpdate: jest.fn(
      async (
        filter: { signature_digest?: string },
        _update?: unknown,
        _options?: unknown,
      ) => {
        const digest = String(filter?.signature_digest ?? '');
        if (telegramReplayStore.has(digest)) {
          return { signature_digest: digest };
        }
        telegramReplayStore.add(digest);
        return null;
      },
    ),
    __store: telegramReplayStore,
  };

  const mobileAuthHandoffModel = {
    create: jest.fn().mockResolvedValue({}),
    findOneAndDelete: jest.fn(),
  };

  const configStore: Record<string, string> = {
    'env.JWT_SECRET': 'test-jwt-secret',
    'env.LINE_CHANNEL_ID': 'channel',
    ...overrides.config,
  };
  const config = {
    get: jest.fn((key: string) => configStore[key]),
  };

  const accountRegistration = overrides.accountRegistration ?? {
    registerVerified: jest.fn(async (input: { user: unknown }) => ({
      user: await userService.createFromFirebase(input.user),
      created: true,
    })),
  };

  // Phase 4 (#1060) dual-write hook. Default identity service is a spyable
  // stub so any success path can assert whether `link` was called; tests can
  // override with their own mock to inject failures.
  const userIdentityService = {
    link: jest.fn().mockResolvedValue({}),
    release: jest.fn().mockResolvedValue(undefined),
    findByProviderExternal: jest.fn().mockResolvedValue(null),
    listForUser: jest.fn().mockResolvedValue([]),
    dualWriteFromUserColumns: jest.fn().mockResolvedValue(undefined),
    ...overrides.userIdentityService,
  };
  const legalDocumentService = overrides.legalDocumentService ?? {
    registrationTermsAcceptance: jest.fn().mockResolvedValue({
      terms_version_accepted: '2.2',
      terms_content_sha256_accepted: 'a'.repeat(64),
      terms_accepted_at: new Date('2026-08-02T00:00:00.000Z'),
    }),
  };

  const service = new AuthService(
    config as any,
    userService as any,
    jwtService as any,
    new MongoSiweNonceAdapter(siweNonceModel as any),
    new MongoTelegramAuthReplayAdapter(telegramAuthReplayModel as any),
    new MongoMobileAuthHandoffAdapter(mobileAuthHandoffModel as any),
    accountRegistration as any,
    legalDocumentService as any,
    userIdentityService as any,
    overrides.reauthProofs as any,
  );

  return {
    service,
    userService,
    jwtService,
    pointModel,
    siweNonceModel,
    telegramAuthReplayModel,
    config,
    accountRegistration,
    userIdentityService,
  };
}

beforeEach(() => {
  jest.clearAllMocks();
  verifyMessageMock.mockReset();
  verifyIdTokenMock.mockReset();
  // Flush leftover mockImplementationOnce queues from Telegram new-user cases
  // so MiniPay/email guards still hit the real manifest.
  (assertRegistrationSourceEnabled as jest.Mock).mockReset();
  (assertRegistrationSourceEnabled as jest.Mock).mockImplementation(
    jest.requireActual('src/quest-task-engine/registration-source.manifest')
      .assertRegistrationSourceEnabled,
  );
  delete process.env.TELEGRAM_LOGIN_BOT_TOKEN;
  delete process.env.TELEGRAM_BOT_TOKEN;
  delete process.env.SIWE_EXPECTED_DOMAIN;
  delete process.env.QUEST_TASK_V2_ENABLED;
  process.env.MINIPAY_ENABLED = 'true';
  process.env.CHAIN_ID_WITHDRAW_CELO = '42220';
  process.env.JWT_SECRET = 'test-jwt-secret';
});

describe('AuthService', () => {
  it('should be defined', () => {
    const { service } = makeService();
    expect(service).toBeDefined();
  });

  // --- signIn (retired legacy provider) -------------------------------------
  describe('signIn', () => {
    // The legacy path is intentionally dead. It must hard-fail generically and
    // perform no user lookup or provider HTTP call.
    it('signIn > given any payload > then it rejects before provider or user access', async () => {
      const { service, userService } = makeService();

      await expect(
        service.signIn({
          address: '0xabc',
          id_crossmint: 'cm-1',
          email: 'x@y.co',
        } as any),
      ).rejects.toThrow(
        'This sign-in method is no longer available. Please sign in with your usual method.',
      );
      expect(axios.post).not.toHaveBeenCalled();
      expect(userService.findOne).not.toHaveBeenCalled();
    });
  });

  // --- signInFirebase -------------------------------------------------------
  describe('signInFirebase', () => {
    it('signInFirebase > given login intent and an unknown phone identity > then it refuses to create a shadow account', async () => {
      const { service, userService, jwtService } = makeService({
        userService: {
          findOne: jest.fn().mockResolvedValue(null),
        },
      });
      verifyIdTokenMock.mockResolvedValue({
        uid: 'phone-new',
        phone_number: '+66812345678',
        firebase: { sign_in_provider: 'phone' },
      });

      await expect(
        service.signInFirebase('id-token', { country: 'TH' } as any, {
          allowPhoneRegistration: false,
        }),
      ).rejects.toBeInstanceOf(UnauthorizedException);

      expect(userService.createFromFirebase).not.toHaveBeenCalled();
      expect(jwtService.sign).not.toHaveBeenCalled();
    });

    it('signInFirebase > given a provider with no phone_number > then it OMITS mobile instead of writing the empty string', async () => {
      // Regression: `users` has a UNIQUE index `mobile_1`, and '' is a real
      // value to it. Writing mobile:'' let the FIRST phone-less account claim
      // the empty string; every later signup then died with
      //   E11000 duplicate key ... index: mobile_1 dup key: { mobile: "" }
      // observed live as POST /auth/register -> 500 for Google/Facebook/LINE/
      // email/Telegram. Asserting ABSENCE (not '') is the whole point: an
      // absent field does not participate in a unique index.
      const created = makeUser({ id_firebase: 'google-no-phone' });
      const accountRegistration = {
        registerVerified: jest.fn().mockResolvedValue({
          user: created,
          created: true,
        }),
      };
      const { service } = makeService({
        userService: { findOne: jest.fn().mockResolvedValue(null) },
        accountRegistration,
      });
      verifyIdTokenMock.mockResolvedValue({
        uid: 'google-no-phone',
        email: 'nophone@example.com',
        firebase: { sign_in_provider: 'google.com' },
      });

      await expect(
        service.signInFirebase('id-token', {
          referral_id: REF_ID,
          country: 'TH',
          age_attested: true,
        } as any),
      ).resolves.toMatchObject({ is_new_user: true });

      // Guard the assertion below against going vacuous: if registration was
      // never reached, an absent `mobile` would "pass" while proving nothing.
      expect(accountRegistration.registerVerified).toHaveBeenCalledTimes(1);
      const written =
        accountRegistration.registerVerified.mock.calls[0][0].user;
      expect(written).not.toHaveProperty('mobile');
    });

    it('signInFirebase > given a linked Thai legacy phone > then login resolves the same account accepted by eligibility', async () => {
      const linked = makeUser({
        id_firebase: 'original-line-identity',
        mobile: '0812345678',
        provider: 'line',
      });
      const updated = makeUser({
        id_firebase: 'original-line-identity',
        mobile: '+66812345678',
        provider: 'line',
      });
      const { service, userService } = makeService({
        userService: {
          findOne: jest
            .fn()
            .mockResolvedValueOnce(null)
            .mockResolvedValueOnce(null)
            .mockResolvedValueOnce(null)
            .mockResolvedValueOnce(linked),
          claimVerifiedPhone: jest.fn().mockResolvedValue(updated),
          update: jest.fn().mockResolvedValue(updated),
        },
      });
      verifyIdTokenMock.mockResolvedValue({
        uid: 'phone-existing',
        phone_number: '+66812345678',
        firebase: { sign_in_provider: 'phone' },
        // #2816: a phone-number match needs a sign-in made in the last few minutes.
        auth_time: Math.floor(Date.now() / 1000) - 60,
      });

      const result = await service.signInFirebase(
        'id-token',
        { country: 'TH' } as any,
        { allowPhoneRegistration: false },
      );

      expect(result.auth_flow).toBe('login');
      expect(userService.findOne).toHaveBeenNthCalledWith(4, {
        mobile: '0812345678',
      });
      // #2803 — `id_firebase` keeps the LINE identity, so the phone login is
      // kept beside it. Otherwise erasure cannot remove it from Google.
      expect(userService.claimVerifiedPhone).toHaveBeenCalledWith(
        linked._id,
        '+66812345678',
        'phone-existing',
      );
      expect(userService.update).toHaveBeenCalledWith(
        updated._id,
        expect.objectContaining({
          id_firebase: 'original-line-identity',
          provider: 'line',
        }),
      );
      expect(userService.createFromFirebase).not.toHaveBeenCalled();
    });

    it('signInFirebase > given an account that signed up with this phone login > then its id is not kept a second time', async () => {
      // `id_firebase` already is the phone login, and erasure removes it.
      const phoneAccount = makeUser({
        id_firebase: 'phone-uid-main',
        provider: 'phone',
      });
      const { service, userService } = makeService({
        userService: {
          findOne: jest.fn().mockResolvedValueOnce(phoneAccount),
          claimVerifiedPhone: jest.fn().mockResolvedValue(phoneAccount),
          update: jest.fn().mockResolvedValue(phoneAccount),
        },
      });
      verifyIdTokenMock.mockResolvedValue({
        uid: 'phone-uid-main',
        phone_number: '+66812345678',
        firebase: { sign_in_provider: 'phone' },
      });

      await service.signInFirebase('id-token', { country: 'TH' } as any, {
        allowPhoneRegistration: false,
      });

      expect(userService.claimVerifiedPhone).toHaveBeenCalledWith(
        phoneAccount._id,
        '+66812345678',
        undefined,
      );
    });

    it('signInFirebase > given a phone login whose number is not the verified phone > then it refuses it like an unlinked number and writes nothing (#2816)', async () => {
      // The member moved to +66899999999. Their sign-up phone login still
      // holds +66812345678 at Google, so whoever is given that number next
      // signs in as this login. Both sign-in routes must refuse it.
      const phoneAccount = {
        ...makeUser({ id_firebase: 'phone-uid-main', provider: 'phone' }),
        verified_phone_e164: '+66899999999',
        mobile: '+66899999999',
      };
      const findOne = jest.fn(async (query: Record<string, unknown>) =>
        query.id_firebase === 'phone-uid-main' ? phoneAccount : null,
      );
      const { service, userService, jwtService, accountRegistration } =
        makeService({
          userService: {
            findOne,
            update: jest.fn().mockResolvedValue(phoneAccount),
          },
        });
      verifyIdTokenMock.mockResolvedValue({
        uid: 'phone-uid-main',
        phone_number: '+66812345678',
        firebase: { sign_in_provider: 'phone' },
      });

      for (const allowPhoneRegistration of [true, false]) {
        const error = await service
          .signInFirebase('id-token', { country: 'TH' } as any, {
            allowPhoneRegistration,
          })
          .then(
            () => null,
            (rejection: unknown) => rejection,
          );
        expect(error).toBeInstanceOf(UnauthorizedException);
        expect((error as UnauthorizedException).getResponse()).toEqual({
          code: 'PHONE_LINK_REQUIRED',
          message:
            'This phone number is not linked to your GoGoCash account. Sign in with your original method, then link it from Profile.',
        });
      }
      expect(userService.update).not.toHaveBeenCalled();
      expect(userService.claimVerifiedPhone).not.toHaveBeenCalled();
      expect(jwtService.sign).not.toHaveBeenCalled();
      expect(accountRegistration.registerVerified).not.toHaveBeenCalled();
    });

    // P-L3 (#5862): logs leave the API (Railway, the PostHog log export) and
    // outlive the account, so a refusal names the account by the last 6
    // characters of its id, never the whole id.
    it('signInFirebase > given a phone login whose number is not the verified phone > then the refusal is logged with the last 6 characters of the account id, never the whole id (P-L3)', async () => {
      const phoneAccount = {
        ...makeUser({ id_firebase: 'phone-uid-main', provider: 'phone' }),
        verified_phone_e164: '+66899999999',
        mobile: '+66899999999',
      };
      const findOne = jest.fn(async (query: Record<string, unknown>) =>
        query.id_firebase === 'phone-uid-main' ? phoneAccount : null,
      );
      const { service } = makeService({ userService: { findOne } });
      const warn = jest
        .spyOn((service as any).logger, 'warn')
        .mockImplementation(() => undefined);
      verifyIdTokenMock.mockResolvedValue({
        uid: 'phone-uid-main',
        phone_number: '+66812345678',
        firebase: { sign_in_provider: 'phone' },
      });

      await expect(
        service.signInFirebase('id-token', { country: 'TH' } as any, {
          allowPhoneRegistration: true,
        }),
      ).rejects.toBeInstanceOf(UnauthorizedException);

      const logged = JSON.stringify(warn.mock.calls);
      expect(logged).toContain(
        `Phone sign-in refused for userRef=${USER_ID.slice(-6)}:`,
      );
      expect(logged).not.toContain(USER_ID);
    });

    it('signInFirebase > given the new number of a member who moved off their sign-up number > then it still signs in through the phone lookup (#2816)', async () => {
      const phoneAccount = {
        ...makeUser({ id_firebase: 'phone-uid-main', provider: 'phone' }),
        verified_phone_e164: '+66899999999',
        mobile: '+66899999999',
      };
      const findOne = jest.fn(async (query: Record<string, unknown>) =>
        query.verified_phone_e164 === '+66899999999' ? phoneAccount : null,
      );
      const { service, userService, jwtService } = makeService({
        userService: {
          findOne,
          claimVerifiedPhone: jest.fn().mockResolvedValue(phoneAccount),
          update: jest.fn().mockResolvedValue(phoneAccount),
        },
      });
      verifyIdTokenMock.mockResolvedValue({
        uid: 'phone-uid-new',
        phone_number: '+66899999999',
        firebase: { sign_in_provider: 'phone' },
        // #2816: a phone-number match needs a sign-in made in the last few minutes.
        auth_time: Math.floor(Date.now() / 1000) - 60,
      });

      const result = await service.signInFirebase(
        'id-token',
        { country: 'TH' } as any,
        { allowPhoneRegistration: true },
      );

      expect(result.auth_flow).toBe('login');
      expect(userService.claimVerifiedPhone).toHaveBeenCalledWith(
        phoneAccount._id,
        '+66899999999',
        'phone-uid-new',
      );
      expect(userService.update).toHaveBeenCalledWith(
        phoneAccount._id,
        expect.objectContaining({
          id_firebase: 'phone-uid-main',
          provider: 'phone',
        }),
      );
      expect(jwtService.sign).toHaveBeenCalled();
    });

    it('signInFirebase > given a phone login whose number another member holds as verified > then signs in as that member and writes nothing (#2816)', async () => {
      // The member moved from +66812345678 to +66899999999. The carrier gave the
      // old number to another member, who verified it on their own account. The
      // member's old phone login still holds that number at Google.
      const HOLDER_ID = '507f191e810c19729de860eb';
      const movedAccount = {
        ...makeUser({ id_firebase: 'phone-uid-moved', provider: 'phone' }),
        verified_phone_e164: '+66899999999',
        mobile: '+66899999999',
      };
      const holder = {
        ...makeUser({
          _id: { toString: () => HOLDER_ID },
          id_firebase: 'holder-uid',
          provider: 'phone',
        }),
        verified_phone_e164: '+66812345678',
        mobile: '+66812345678',
      };
      const findOne = jest.fn(async (query: Record<string, unknown>) => {
        if (query.id_firebase === 'phone-uid-moved') return movedAccount;
        if (query.verified_phone_e164 === '+66812345678') return holder;
        return null;
      });
      const { service, userService, jwtService, accountRegistration } =
        makeService({ userService: { findOne } });
      const issue = jest.spyOn(service, 'issueSessionTokens');
      jest
        .spyOn((service as any).logger, 'warn')
        .mockImplementation(() => undefined);
      verifyIdTokenMock.mockResolvedValue({
        uid: 'phone-uid-moved',
        phone_number: '+66812345678',
        firebase: { sign_in_provider: 'phone' },
        // A sign-in made a minute ago. Firebase sends auth_time in seconds.
        auth_time: Math.floor(Date.now() / 1000) - 60,
      });

      const result = await service.signInFirebase(
        'id-token',
        { country: 'TH' } as any,
        { allowPhoneRegistration: true },
      );

      expect(result).toMatchObject({
        user: holder,
        is_new_user: false,
        auth_flow: 'login',
        token: 'signed.jwt.token',
      });
      expect(findOne).toHaveBeenCalledWith({
        verified_phone_e164: '+66812345678',
      });
      expect(issue).toHaveBeenCalledWith(
        expect.objectContaining({
          userId: HOLDER_ID,
          firebaseId: 'holder-uid',
        }),
      );
      expect(jwtService.sign).not.toHaveBeenCalledWith(
        expect.objectContaining({ userId: USER_ID }),
        expect.anything(),
      );
      expect(userService.update).not.toHaveBeenCalled();
      expect(userService.claimVerifiedPhone).not.toHaveBeenCalled();
      expect(userService.createFromFirebase).not.toHaveBeenCalled();
      expect(accountRegistration.registerVerified).not.toHaveBeenCalled();
    });

    it('signInFirebase > given a phone login whose number no account holds as verified > then refuses it and registers nothing (#2816)', async () => {
      const movedAccount = {
        ...makeUser({ id_firebase: 'phone-uid-moved', provider: 'phone' }),
        verified_phone_e164: '+66899999999',
        mobile: '+66899999999',
      };
      const findOne = jest.fn(async (query: Record<string, unknown>) =>
        query.id_firebase === 'phone-uid-moved' ? movedAccount : null,
      );
      const { service, userService, jwtService, accountRegistration } =
        makeService({ userService: { findOne } });
      jest
        .spyOn((service as any).logger, 'warn')
        .mockImplementation(() => undefined);
      verifyIdTokenMock.mockResolvedValue({
        uid: 'phone-uid-moved',
        phone_number: '+66812345678',
        firebase: { sign_in_provider: 'phone' },
      });

      const error = await service
        .signInFirebase('id-token', { country: 'TH' } as any, {
          allowPhoneRegistration: true,
        })
        .then(
          () => null,
          (rejection: unknown) => rejection,
        );

      expect(error).toBeInstanceOf(UnauthorizedException);
      expect((error as UnauthorizedException).getResponse()).toEqual({
        code: 'PHONE_LINK_REQUIRED',
        message:
          'This phone number is not linked to your GoGoCash account. Sign in with your original method, then link it from Profile.',
      });
      expect(userService.update).not.toHaveBeenCalled();
      expect(userService.claimVerifiedPhone).not.toHaveBeenCalled();
      expect(accountRegistration.registerVerified).not.toHaveBeenCalled();
      expect(jwtService.sign).not.toHaveBeenCalled();
    });

    it('signInFirebase > given the account that holds the number is disabled > then forbids the sign-in and writes nothing (#2816)', async () => {
      const movedAccount = {
        ...makeUser({ id_firebase: 'phone-uid-moved', provider: 'phone' }),
        verified_phone_e164: '+66899999999',
        mobile: '+66899999999',
      };
      const holder = {
        ...makeUser({
          _id: { toString: () => '507f191e810c19729de860eb' },
          id_firebase: 'holder-uid',
          provider: 'phone',
          disabled: true,
        }),
        verified_phone_e164: '+66812345678',
        mobile: '+66812345678',
      };
      const findOne = jest.fn(async (query: Record<string, unknown>) => {
        if (query.id_firebase === 'phone-uid-moved') return movedAccount;
        if (query.verified_phone_e164 === '+66812345678') return holder;
        return null;
      });
      const { service, userService, jwtService, accountRegistration } =
        makeService({ userService: { findOne } });
      jest
        .spyOn((service as any).logger, 'warn')
        .mockImplementation(() => undefined);
      verifyIdTokenMock.mockResolvedValue({
        uid: 'phone-uid-moved',
        phone_number: '+66812345678',
        firebase: { sign_in_provider: 'phone' },
        auth_time: Math.floor(Date.now() / 1000) - 60,
      });

      await expect(
        service.signInFirebase('id-token', { country: 'TH' } as any, {
          allowPhoneRegistration: true,
        }),
      ).rejects.toBeInstanceOf(ForbiddenException);

      expect(jwtService.sign).not.toHaveBeenCalled();
      expect(userService.update).not.toHaveBeenCalled();
      expect(userService.claimVerifiedPhone).not.toHaveBeenCalled();
      expect(accountRegistration.registerVerified).not.toHaveBeenCalled();
    });

    it('signInFirebase > given a phone login for a number another member holds as verified, signed in an hour ago > then refuses it and issues no session for the holder (#2816)', async () => {
      // The old owner still holds a Firebase session for this login, and that
      // session can mint fresh tokens carrying the old number with no SMS. Only
      // a recent sign-in proves the signer holds the number now.
      const HOLDER_ID = '507f191e810c19729de860eb';
      const movedAccount = {
        ...makeUser({ id_firebase: 'phone-uid-moved', provider: 'phone' }),
        verified_phone_e164: '+66899999999',
        mobile: '+66899999999',
      };
      const holder = {
        ...makeUser({
          _id: { toString: () => HOLDER_ID },
          id_firebase: 'holder-uid',
          provider: 'phone',
        }),
        verified_phone_e164: '+66812345678',
        mobile: '+66812345678',
      };
      const findOne = jest.fn(async (query: Record<string, unknown>) => {
        if (query.id_firebase === 'phone-uid-moved') return movedAccount;
        if (query.verified_phone_e164 === '+66812345678') return holder;
        return null;
      });
      const { service, userService, jwtService, accountRegistration } =
        makeService({ userService: { findOne } });
      const issue = jest.spyOn(service, 'issueSessionTokens');
      jest
        .spyOn((service as any).logger, 'warn')
        .mockImplementation(() => undefined);
      verifyIdTokenMock.mockResolvedValue({
        uid: 'phone-uid-moved',
        phone_number: '+66812345678',
        firebase: { sign_in_provider: 'phone' },
        auth_time: Math.floor(Date.now() / 1000) - 60 * 60,
      });

      const error = await service
        .signInFirebase('id-token', { country: 'TH' } as any, {
          allowPhoneRegistration: true,
        })
        .then(
          () => null,
          (rejection: unknown) => rejection,
        );

      expect(error).toBeInstanceOf(UnauthorizedException);
      expect((error as UnauthorizedException).getResponse()).toEqual({
        code: 'PHONE_SIGN_IN_STALE',
        message:
          'Your phone sign-in has expired. Request a new code and try again.',
      });
      expect(issue).not.toHaveBeenCalledWith(
        expect.objectContaining({ userId: HOLDER_ID }),
      );
      expect(jwtService.sign).not.toHaveBeenCalled();
      expect(userService.update).not.toHaveBeenCalled();
      expect(userService.claimVerifiedPhone).not.toHaveBeenCalled();
      expect(userService.createFromFirebase).not.toHaveBeenCalled();
      expect(accountRegistration.registerVerified).not.toHaveBeenCalled();
    });

    it('signInFirebase > given a phone login for a number another member holds as verified, with no auth_time > then refuses it and issues no session for the holder (#2816)', async () => {
      // Same setup as the test above, with a token that carries no auth_time.
      // Without it there is no proof of a recent sign-in, so it is refused.
      const HOLDER_ID = '507f191e810c19729de860eb';
      const movedAccount = {
        ...makeUser({ id_firebase: 'phone-uid-moved', provider: 'phone' }),
        verified_phone_e164: '+66899999999',
        mobile: '+66899999999',
      };
      const holder = {
        ...makeUser({
          _id: { toString: () => HOLDER_ID },
          id_firebase: 'holder-uid',
          provider: 'phone',
        }),
        verified_phone_e164: '+66812345678',
        mobile: '+66812345678',
      };
      const findOne = jest.fn(async (query: Record<string, unknown>) => {
        if (query.id_firebase === 'phone-uid-moved') return movedAccount;
        if (query.verified_phone_e164 === '+66812345678') return holder;
        return null;
      });
      const { service, userService, jwtService, accountRegistration } =
        makeService({ userService: { findOne } });
      const issue = jest.spyOn(service, 'issueSessionTokens');
      jest
        .spyOn((service as any).logger, 'warn')
        .mockImplementation(() => undefined);
      verifyIdTokenMock.mockResolvedValue({
        uid: 'phone-uid-moved',
        phone_number: '+66812345678',
        firebase: { sign_in_provider: 'phone' },
      });

      const error = await service
        .signInFirebase('id-token', { country: 'TH' } as any, {
          allowPhoneRegistration: true,
        })
        .then(
          () => null,
          (rejection: unknown) => rejection,
        );

      expect(error).toBeInstanceOf(UnauthorizedException);
      expect((error as UnauthorizedException).getResponse()).toEqual({
        code: 'PHONE_SIGN_IN_STALE',
        message:
          'Your phone sign-in has expired. Request a new code and try again.',
      });
      expect(issue).not.toHaveBeenCalledWith(
        expect.objectContaining({ userId: HOLDER_ID }),
      );
      expect(jwtService.sign).not.toHaveBeenCalled();
      expect(userService.update).not.toHaveBeenCalled();
      expect(userService.claimVerifiedPhone).not.toHaveBeenCalled();
      expect(userService.createFromFirebase).not.toHaveBeenCalled();
      expect(accountRegistration.registerVerified).not.toHaveBeenCalled();
    });

    it('signInFirebase > given a phone login of a Google account that moved to another number, for a number another account now holds, signed in an hour ago > then refuses it and issues no session to that account (#2816)', async () => {
      // B signed up with Google and verified +66899999999 by phone in Profile.
      // Its phone login P is kept in firebase_phone_uids, not in id_firebase,
      // and still holds +66812345678 at Google. C verified that number later.
      // A Firebase session for P can mint tokens carrying C's number with no
      // SMS, so an hour-old sign-in must not reach C.
      const HOLDER_ID = '507f191e810c19729de860eb';
      const googleAccount = {
        ...makeUser({ id_firebase: 'google-uid-b', provider: 'google.com' }),
        verified_phone_e164: '+66899999999',
        mobile: '+66899999999',
        firebase_phone_uids: ['phone-uid-moved'],
      };
      const holder = {
        ...makeUser({
          _id: { toString: () => HOLDER_ID },
          id_firebase: 'holder-uid',
          provider: 'phone',
        }),
        verified_phone_e164: '+66812345678',
        mobile: '+66812345678',
      };
      const findOne = jest.fn(async (query: Record<string, unknown>) => {
        if (query.verified_phone_e164 === '+66899999999') return googleAccount;
        if (query.verified_phone_e164 === '+66812345678') return holder;
        return null;
      });
      const { service, userService, jwtService, accountRegistration } =
        makeService({
          userService: {
            findOne,
            claimVerifiedPhone: jest.fn().mockResolvedValue(holder),
            update: jest.fn().mockResolvedValue(holder),
          },
        });
      const issue = jest.spyOn(service, 'issueSessionTokens');
      jest
        .spyOn((service as any).logger, 'warn')
        .mockImplementation(() => undefined);
      verifyIdTokenMock.mockResolvedValue({
        uid: 'phone-uid-moved',
        phone_number: '+66812345678',
        firebase: { sign_in_provider: 'phone' },
        auth_time: Math.floor(Date.now() / 1000) - 60 * 60,
      });

      const error = await service
        .signInFirebase('id-token', { country: 'TH' } as any, {
          allowPhoneRegistration: true,
        })
        .then(
          () => null,
          (rejection: unknown) => rejection,
        );

      expect(error).toBeInstanceOf(UnauthorizedException);
      expect((error as UnauthorizedException).getResponse()).toEqual({
        code: 'PHONE_SIGN_IN_STALE',
        message:
          'Your phone sign-in has expired. Request a new code and try again.',
      });
      expect(issue).not.toHaveBeenCalled();
      expect(jwtService.sign).not.toHaveBeenCalled();
      expect(userService.update).not.toHaveBeenCalled();
      expect(userService.claimVerifiedPhone).not.toHaveBeenCalled();
      expect(accountRegistration.registerVerified).not.toHaveBeenCalled();
    });

    it('signInFirebase > given that same phone login for the number another account holds, signed in a minute ago > then signs in as that account (#2816)', async () => {
      const HOLDER_ID = '507f191e810c19729de860eb';
      const holder = {
        ...makeUser({
          _id: { toString: () => HOLDER_ID },
          id_firebase: 'holder-uid',
          provider: 'phone',
        }),
        verified_phone_e164: '+66812345678',
        mobile: '+66812345678',
      };
      const findOne = jest.fn(async (query: Record<string, unknown>) =>
        query.verified_phone_e164 === '+66812345678' ? holder : null,
      );
      const { service, userService, jwtService } = makeService({
        userService: {
          findOne,
          claimVerifiedPhone: jest.fn().mockResolvedValue(holder),
          update: jest.fn().mockResolvedValue(holder),
        },
      });
      const issue = jest.spyOn(service, 'issueSessionTokens');
      verifyIdTokenMock.mockResolvedValue({
        uid: 'phone-uid-moved',
        phone_number: '+66812345678',
        firebase: { sign_in_provider: 'phone' },
        auth_time: Math.floor(Date.now() / 1000) - 60,
      });

      const result = await service.signInFirebase(
        'id-token',
        { country: 'TH' } as any,
        { allowPhoneRegistration: true },
      );

      expect(result).toMatchObject({
        user: holder,
        is_new_user: false,
        auth_flow: 'login',
        token: 'signed.jwt.token',
      });
      expect(findOne).toHaveBeenCalledWith({
        verified_phone_e164: '+66812345678',
      });
      expect(userService.claimVerifiedPhone).toHaveBeenCalledWith(
        holder._id,
        '+66812345678',
        'phone-uid-moved',
      );
      expect(issue).toHaveBeenCalledWith(
        expect.objectContaining({
          userId: HOLDER_ID,
          firebaseId: 'holder-uid',
        }),
      );
      expect(jwtService.sign).toHaveBeenCalled();
    });

    it('signInFirebase > given a phone sign-up whose login is its id_firebase, signed in an hour ago > then still signs in through that login (#2816)', async () => {
      // A phone sign-up keeps its phone login as id_firebase, so the account is
      // found by uid and never by a phone-number match. The freshness rule for
      // phone-number matches does not apply.
      const ACCOUNT_ID = '507f191e810c19729de860ec';
      const signUp = {
        ...makeUser({
          _id: { toString: () => ACCOUNT_ID },
          id_firebase: 'phone-uid-signup',
          provider: 'phone',
        }),
        verified_phone_e164: '+66812345678',
        mobile: '+66812345678',
      };
      const findOne = jest.fn(async (query: Record<string, unknown>) =>
        query.id_firebase === 'phone-uid-signup' ? signUp : null,
      );
      const { service, jwtService } = makeService({
        userService: {
          findOne,
          claimVerifiedPhone: jest.fn().mockResolvedValue(signUp),
          update: jest.fn().mockResolvedValue(signUp),
        },
      });
      const issue = jest.spyOn(service, 'issueSessionTokens');
      verifyIdTokenMock.mockResolvedValue({
        uid: 'phone-uid-signup',
        phone_number: '+66812345678',
        firebase: { sign_in_provider: 'phone' },
        auth_time: Math.floor(Date.now() / 1000) - 60 * 60,
      });

      const result = await service.signInFirebase('id-token', {
        country: 'TH',
      } as any);

      expect(result).toMatchObject({
        user: signUp,
        is_new_user: false,
        auth_flow: 'login',
        token: 'signed.jwt.token',
      });
      expect(findOne).not.toHaveBeenCalledWith({
        verified_phone_e164: '+66812345678',
      });
      expect(issue).toHaveBeenCalledWith(
        expect.objectContaining({
          userId: ACCOUNT_ID,
          firebaseId: 'phone-uid-signup',
        }),
      );
      expect(jwtService.sign).toHaveBeenCalled();
    });

    it('signInFirebase > given a password sign-in that carries the number another member verified > then the number is never looked up and nothing is written (#2816)', async () => {
      // Whoever still holds a session for a recycled number's old login can add
      // a password to it at Firebase with no SMS, and its tokens then carry the
      // number. Only a phone sign-in may find an account by its number.
      const member = {
        ...makeUser({ id_firebase: 'member-uid', provider: 'phone' }),
        verified_phone_e164: '+66812345678',
        mobile: '+66812345678',
      };
      const findOne = jest.fn(async (query: Record<string, unknown>) =>
        query.verified_phone_e164 === '+66812345678' ||
        query.mobile === '+66812345678'
          ? member
          : null,
      );
      const { service, userService, jwtService } = makeService({
        userService: { findOne, update: jest.fn().mockResolvedValue(member) },
      });
      verifyIdTokenMock.mockResolvedValue({
        uid: 'old-phone-login',
        email: 'old.owner@example.com',
        email_verified: true,
        phone_number: '+66812345678',
        firebase: { sign_in_provider: 'password' },
        auth_time: Math.floor(Date.now() / 1000) - 10,
      });

      const error = await service
        .signInFirebase('id-token', { country: 'TH' } as any, {
          allowPhoneRegistration: false,
        })
        .then(
          () => null,
          (rejection: unknown) => rejection,
        );

      expect(error).toBeInstanceOf(UnauthorizedException);
      expect((error as UnauthorizedException).getResponse()).toEqual({
        code: 'EMAIL_LINK_REQUIRED',
        message:
          'This email is not linked to your GoGoCash account. Sign in with your original method, then link email and password from Profile.',
      });
      expect(findOne).not.toHaveBeenCalledWith({
        verified_phone_e164: '+66812345678',
      });
      expect(userService.update).not.toHaveBeenCalled();
      expect(jwtService.sign).not.toHaveBeenCalled();
    });

    it('signInFirebase > given a registration from a password or Google sign-in whose login holds a phone number > then registers nothing (#2816)', async () => {
      // Such a login is a phone login with another method added outside the
      // app. A new account on it is what the number's next holder would reach.
      const accountRegistration = {
        registerVerified: jest.fn().mockResolvedValue({
          user: makeUser({
            id_firebase: 'old-phone-login',
            provider: 'password',
          }),
          created: true,
        }),
      };
      const { service, jwtService } = makeService({
        userService: { findOne: jest.fn().mockResolvedValue(null) },
        accountRegistration,
      });
      for (const provider of ['password', 'google.com']) {
        verifyIdTokenMock.mockResolvedValueOnce({
          uid: 'old-phone-login',
          email: 'old.owner@example.com',
          email_verified: true,
          phone_number: '+66812345678',
          firebase: { sign_in_provider: provider },
        });

        const error = await service
          .signInFirebase(
            'id-token',
            { country: 'TH', age_attested: true } as any,
            { allowPhoneRegistration: true, allowPasswordRegistration: true },
          )
          .then(
            () => null,
            (rejection: unknown) => rejection,
          );

        expect(error).toBeInstanceOf(UnauthorizedException);
        expect((error as UnauthorizedException).message).toBe(
          "Your sign-in couldn't be verified. Please sign in again.",
        );
      }
      expect(accountRegistration.registerVerified).not.toHaveBeenCalled();
      expect(jwtService.sign).not.toHaveBeenCalled();
    });

    it('signInFirebase > given a password, Google or Facebook sign-in on a phone sign-up own login > then refuses it and writes nothing (#2816)', async () => {
      // A phone sign-up's id_firebase is its phone login. If the number was
      // recycled, its previous holder may still hold a session for that login
      // and add a password or Google to it at Firebase. Those sign-ins carry a
      // fresh auth_time, so the sign-up's revocation stamp cannot stop them.
      const signUp = {
        ...makeUser({ id_firebase: 'phone-uid-signup', provider: 'phone' }),
        verified_phone_e164: '+66812345678',
        mobile: '+66812345678',
      };
      const findOne = jest.fn(async (query: Record<string, unknown>) =>
        query.id_firebase === 'phone-uid-signup' ? signUp : null,
      );
      const { service, userService, jwtService } = makeService({
        userService: { findOne, update: jest.fn().mockResolvedValue(signUp) },
      });
      jest
        .spyOn((service as any).logger, 'warn')
        .mockImplementation(() => undefined);
      for (const provider of ['password', 'google.com', 'facebook.com']) {
        verifyIdTokenMock.mockResolvedValueOnce({
          uid: 'phone-uid-signup',
          email: 'old.owner@example.com',
          email_verified: true,
          phone_number: '+66812345678',
          firebase: { sign_in_provider: provider },
          auth_time: Math.floor(Date.now() / 1000) - 10,
        });

        const error = await service
          .signInFirebase('id-token', { country: 'TH' } as any, {
            allowPhoneRegistration: true,
            allowPasswordRegistration: true,
          })
          .then(
            () => null,
            (rejection: unknown) => rejection,
          );

        expect(error).toBeInstanceOf(UnauthorizedException);
        expect((error as UnauthorizedException).message).toBe(
          "Your sign-in couldn't be verified. Please sign in again.",
        );
      }
      expect(userService.update).not.toHaveBeenCalled();
      expect(jwtService.sign).not.toHaveBeenCalled();
    });

    it('signInFirebase > given a custom-token sign-in on a phone sign-up own login > then it still signs in (#2816)', async () => {
      // Only the service account can mint a custom token (the QA login check).
      const signUp = {
        ...makeUser({ id_firebase: 'phone-uid-signup', provider: 'phone' }),
        verified_phone_e164: '+66812345678',
        mobile: '+66812345678',
      };
      const findOne = jest.fn(async (query: Record<string, unknown>) =>
        query.id_firebase === 'phone-uid-signup' ? signUp : null,
      );
      const { service, jwtService } = makeService({
        userService: { findOne, update: jest.fn().mockResolvedValue(signUp) },
      });
      verifyIdTokenMock.mockResolvedValue({
        uid: 'phone-uid-signup',
        phone_number: '+66812345678',
        firebase: { sign_in_provider: 'custom' },
      });

      await expect(
        service.signInFirebase('id-token', { country: 'TH' } as any),
      ).resolves.toMatchObject({ auth_flow: 'login' });
      expect(jwtService.sign).toHaveBeenCalled();
    });

    it('signInFirebase > given a phone sign-up > then its own sign-in time becomes the floor for older sessions of its login (#2816)', async () => {
      // The login may be a recycled number's old login, and the number's
      // previous holder may still hold a session for it. SEC-7 refuses every
      // session made before sessions_revoked_at, and the comparison is strict,
      // so this sign-in itself still passes.
      const AUTH_TIME = Math.floor(Date.now() / 1000) - 30;
      const created = {
        ...makeUser({ id_firebase: 'phone-uid-new', provider: 'phone' }),
        verified_phone_e164: '+66812345678',
      };
      const accountRegistration = {
        registerVerified: jest
          .fn()
          .mockResolvedValue({ user: created, created: true }),
      };
      const { service } = makeService({
        userService: { findOne: jest.fn().mockResolvedValue(null) },
        accountRegistration,
      });
      verifyIdTokenMock.mockResolvedValue({
        uid: 'phone-uid-new',
        phone_number: '+66812345678',
        firebase: { sign_in_provider: 'phone' },
        auth_time: AUTH_TIME,
      });

      await expect(
        service.signInFirebase(
          'id-token',
          { country: 'TH', age_attested: true } as any,
          { allowPhoneRegistration: true },
        ),
      ).resolves.toMatchObject({ is_new_user: true, auth_flow: 'register' });

      expect(accountRegistration.registerVerified).toHaveBeenCalledTimes(1);
      const written =
        accountRegistration.registerVerified.mock.calls[0][0].user;
      expect(written.sessions_revoked_at).toEqual(new Date(AUTH_TIME * 1000));
      expect(
        firebaseLoginPredatesRevocation(AUTH_TIME, written.sessions_revoked_at),
      ).toBe(false);
      expect(
        firebaseLoginPredatesRevocation(
          AUTH_TIME - 1,
          written.sessions_revoked_at,
        ),
      ).toBe(true);
    });

    it('signInFirebase > given a Google sign-up > then it stores no revocation stamp (#2816)', async () => {
      const created = makeUser({
        id_firebase: 'google-uid-new',
        provider: 'google.com',
      });
      const accountRegistration = {
        registerVerified: jest
          .fn()
          .mockResolvedValue({ user: created, created: true }),
      };
      const { service } = makeService({
        userService: { findOne: jest.fn().mockResolvedValue(null) },
        accountRegistration,
      });
      verifyIdTokenMock.mockResolvedValue({
        uid: 'google-uid-new',
        email: 'new.member@example.com',
        email_verified: true,
        firebase: { sign_in_provider: 'google.com' },
        auth_time: Math.floor(Date.now() / 1000) - 30,
      });

      await expect(
        service.signInFirebase('id-token', {
          country: 'TH',
          age_attested: true,
        } as any),
      ).resolves.toMatchObject({ is_new_user: true });

      const written =
        accountRegistration.registerVerified.mock.calls[0][0].user;
      expect(written).not.toHaveProperty('sessions_revoked_at');
    });

    it('signInFirebase > given a phone sign-up stamped at its registration > then the registering sign-in and later ones sign in, and an older session of the login is refused (#2816)', async () => {
      const AUTH_TIME = Math.floor(Date.now() / 1000) - 600;
      const signUp = {
        ...makeUser({ id_firebase: 'phone-uid-new', provider: 'phone' }),
        verified_phone_e164: '+66812345678',
        mobile: '+66812345678',
        sessions_revoked_at: new Date(AUTH_TIME * 1000),
      };
      const findOne = jest.fn(async (query: Record<string, unknown>) =>
        query.id_firebase === 'phone-uid-new' ? signUp : null,
      );
      const { service, jwtService } = makeService({
        userService: {
          findOne,
          claimVerifiedPhone: jest.fn().mockResolvedValue(signUp),
          update: jest.fn().mockResolvedValue(signUp),
        },
      });
      const phoneToken = (authTime: number) => ({
        uid: 'phone-uid-new',
        phone_number: '+66812345678',
        firebase: { sign_in_provider: 'phone' },
        auth_time: authTime,
      });

      for (const authTime of [AUTH_TIME, AUTH_TIME + 300]) {
        verifyIdTokenMock.mockResolvedValueOnce(phoneToken(authTime));
        await expect(
          service.signInFirebase('id-token', { country: 'TH' } as any),
        ).resolves.toMatchObject({ auth_flow: 'login' });
      }

      jwtService.sign.mockClear();
      verifyIdTokenMock.mockResolvedValueOnce(phoneToken(AUTH_TIME - 1));
      await expect(
        service.signInFirebase('id-token', { country: 'TH' } as any),
      ).rejects.toMatchObject({
        response: expect.objectContaining({ code: 'SESSION_REVOKED' }),
      });
      expect(jwtService.sign).not.toHaveBeenCalled();
    });

    it('signInFirebase > given a phone sign-up that lost a registration race to an account stamped after this sign-in > then refuses it (#2816)', async () => {
      // registerVerified returns the account the other request created,
      // unchanged (created: false). Its stamp must still apply.
      const AUTH_TIME = Math.floor(Date.now() / 1000) - 120;
      const winner = {
        ...makeUser({ id_firebase: 'phone-uid-new', provider: 'phone' }),
        verified_phone_e164: '+66812345678',
        sessions_revoked_at: new Date((AUTH_TIME + 60) * 1000),
      };
      const accountRegistration = {
        registerVerified: jest
          .fn()
          .mockResolvedValue({ user: winner, created: false }),
      };
      const { service, jwtService } = makeService({
        userService: { findOne: jest.fn().mockResolvedValue(null) },
        accountRegistration,
      });
      verifyIdTokenMock.mockResolvedValue({
        uid: 'phone-uid-new',
        phone_number: '+66812345678',
        firebase: { sign_in_provider: 'phone' },
        auth_time: AUTH_TIME,
      });

      await expect(
        service.signInFirebase(
          'id-token',
          { country: 'TH', age_attested: true } as any,
          { allowPhoneRegistration: true },
        ),
      ).rejects.toMatchObject({
        response: expect.objectContaining({ code: 'SESSION_REVOKED' }),
      });
      expect(jwtService.sign).not.toHaveBeenCalled();
    });

    // #2816 (founder decision 15): Firebase keeps one login per number. A
    // member who once held the number can keep a session for its login and
    // mint new ID tokens with no SMS; auth_time stays at the old sign-in. A
    // phone registration therefore needs a sign-in made in the last 5 minutes.
    const PHONE_SIGN_IN_STALE_RESPONSE = {
      code: 'PHONE_SIGN_IN_STALE',
      message:
        'Your phone sign-in has expired. Request a new code and try again.',
    };

    function makePhoneRegistration() {
      const created = {
        ...makeUser({ id_firebase: 'recycled-phone-login', provider: 'phone' }),
        verified_phone_e164: '+66812345678',
      };
      const accountRegistration = {
        registerVerified: jest
          .fn()
          .mockResolvedValue({ user: created, created: true }),
      };
      const made = makeService({
        userService: {
          findOne: jest.fn().mockResolvedValue(null),
          update: jest.fn(),
          claimVerifiedPhone: jest.fn(),
        },
        accountRegistration,
      });
      jest
        .spyOn((made.service as any).logger, 'warn')
        .mockImplementation(() => undefined);
      const register = () =>
        made.service.signInFirebase(
          'id-token',
          { country: 'TH', age_attested: true } as any,
          { allowPhoneRegistration: true },
        );
      const refusal = () =>
        register().then(
          () => null,
          (rejection: unknown) => rejection,
        );
      return { ...made, accountRegistration, created, register, refusal };
    }

    it('signInFirebase > given a phone registration whose sign-in was made 6 minutes ago > then refuses it with PHONE_SIGN_IN_STALE and creates no account (#2816)', async () => {
      const { refusal, accountRegistration, userService, jwtService } =
        makePhoneRegistration();
      verifyIdTokenMock.mockResolvedValue({
        uid: 'recycled-phone-login',
        phone_number: '+66812345678',
        firebase: { sign_in_provider: 'phone' },
        auth_time: Math.floor(Date.now() / 1000) - 6 * 60,
      });

      const error = await refusal();

      expect(error).toBeInstanceOf(UnauthorizedException);
      expect((error as UnauthorizedException).getStatus()).toBe(401);
      expect((error as UnauthorizedException).getResponse()).toEqual(
        PHONE_SIGN_IN_STALE_RESPONSE,
      );
      expect(accountRegistration.registerVerified).not.toHaveBeenCalled();
      expect(userService.createFromFirebase).not.toHaveBeenCalled();
      expect(userService.update).not.toHaveBeenCalled();
      expect(userService.claimVerifiedPhone).not.toHaveBeenCalled();
      expect(jwtService.sign).not.toHaveBeenCalled();
    });

    it('signInFirebase > given a phone registration with a missing, null, NaN or string auth_time > then refuses it with PHONE_SIGN_IN_STALE and creates no account (#2816)', async () => {
      const { refusal, accountRegistration, userService, jwtService } =
        makePhoneRegistration();
      const freshSeconds = Math.floor(Date.now() / 1000) - 30;
      const unreadable: Array<{ auth_time?: unknown }> = [
        {},
        { auth_time: undefined },
        { auth_time: null },
        { auth_time: Number.NaN },
        { auth_time: String(freshSeconds) },
      ];
      for (const authTime of unreadable) {
        verifyIdTokenMock.mockResolvedValueOnce({
          uid: 'recycled-phone-login',
          phone_number: '+66812345678',
          firebase: { sign_in_provider: 'phone' },
          ...authTime,
        });

        const error = await refusal();

        expect(error).toBeInstanceOf(UnauthorizedException);
        expect((error as UnauthorizedException).getResponse()).toEqual(
          PHONE_SIGN_IN_STALE_RESPONSE,
        );
      }
      expect(accountRegistration.registerVerified).not.toHaveBeenCalled();
      expect(userService.createFromFirebase).not.toHaveBeenCalled();
      expect(userService.update).not.toHaveBeenCalled();
      expect(jwtService.sign).not.toHaveBeenCalled();
    });

    it('signInFirebase > given a stale phone registration with or without age_attested > then PHONE_SIGN_IN_STALE comes before the age check, the registration-source check and the Terms read (#2816)', async () => {
      // Review round 1 F2: the PR body promises this order. A stale token sent
      // without age_attested gets PHONE_SIGN_IN_STALE, not
      // AGE_ATTESTATION_REQUIRED, and no Terms document is read for it.
      const legalDocumentService = {
        registrationTermsAcceptance: jest.fn(),
      };
      const accountRegistration = { registerVerified: jest.fn() };
      const { service } = makeService({
        userService: { findOne: jest.fn().mockResolvedValue(null) },
        accountRegistration,
        legalDocumentService,
      });
      jest
        .spyOn((service as any).logger, 'warn')
        .mockImplementation(() => undefined);
      for (const payload of [
        { country: 'TH' },
        { country: 'TH', age_attested: true },
      ]) {
        verifyIdTokenMock.mockResolvedValueOnce({
          uid: 'recycled-phone-login',
          phone_number: '+66812345678',
          firebase: { sign_in_provider: 'phone' },
          auth_time: Math.floor(Date.now() / 1000) - 6 * 60,
        });

        const error = await service
          .signInFirebase('id-token', payload as any, {
            allowPhoneRegistration: true,
          })
          .then(
            () => null,
            (rejection: unknown) => rejection,
          );

        expect(error).toBeInstanceOf(UnauthorizedException);
        expect((error as UnauthorizedException).getResponse()).toEqual(
          PHONE_SIGN_IN_STALE_RESPONSE,
        );
      }
      expect(assertRegistrationSourceEnabled).not.toHaveBeenCalled();
      expect(
        legalDocumentService.registrationTermsAcceptance,
      ).not.toHaveBeenCalled();
      expect(accountRegistration.registerVerified).not.toHaveBeenCalled();
    });

    it('signInFirebase > given a phone registration whose sign-in was made 30 seconds ago > then still registers and stamps sessions_revoked_at (#2816)', async () => {
      const { register, accountRegistration, jwtService } =
        makePhoneRegistration();
      const AUTH_TIME = Math.floor(Date.now() / 1000) - 30;
      verifyIdTokenMock.mockResolvedValue({
        uid: 'recycled-phone-login',
        phone_number: '+66812345678',
        firebase: { sign_in_provider: 'phone' },
        auth_time: AUTH_TIME,
      });

      await expect(register()).resolves.toMatchObject({
        is_new_user: true,
        auth_flow: 'register',
      });
      expect(accountRegistration.registerVerified).toHaveBeenCalledTimes(1);
      const written =
        accountRegistration.registerVerified.mock.calls[0][0].user;
      expect(written).toMatchObject({
        id_firebase: 'recycled-phone-login',
        verified_phone_e164: '+66812345678',
        sessions_revoked_at: new Date(AUTH_TIME * 1000),
      });
      expect(jwtService.sign).toHaveBeenCalled();
    });

    it('signInFirebase > given a password or Google registration whose sign-in was made an hour ago > then it still registers (#2816)', async () => {
      // Only a phone login can be a recycled number's old login.
      for (const provider of ['password', 'google.com']) {
        const created = makeUser({
          id_firebase: `${provider}-uid-new`,
          provider,
        });
        const accountRegistration = {
          registerVerified: jest
            .fn()
            .mockResolvedValue({ user: created, created: true }),
        };
        const { service } = makeService({
          userService: { findOne: jest.fn().mockResolvedValue(null) },
          accountRegistration,
        });
        verifyIdTokenMock.mockResolvedValueOnce({
          uid: `${provider}-uid-new`,
          email: 'new.member@example.com',
          email_verified: true,
          firebase: { sign_in_provider: provider },
          auth_time: Math.floor(Date.now() / 1000) - 60 * 60,
        });

        await expect(
          service.signInFirebase(
            'id-token',
            { country: 'TH', age_attested: true } as any,
            { allowPhoneRegistration: true, allowPasswordRegistration: true },
          ),
        ).resolves.toMatchObject({ is_new_user: true, auth_flow: 'register' });
        expect(accountRegistration.registerVerified).toHaveBeenCalledTimes(1);
      }
    });

    it('signInFirebase > given an existing phone account found by its own login, on the register path, signed in an hour ago > then it still signs in and registers nothing (#2816)', async () => {
      // Only a registration is gated. An account found by its own uid keeps
      // the SEC-7 floor its sign-up stamped.
      const signUp = {
        ...makeUser({ id_firebase: 'phone-uid-signup', provider: 'phone' }),
        verified_phone_e164: '+66812345678',
        mobile: '+66812345678',
      };
      const findOne = jest.fn(async (query: Record<string, unknown>) =>
        query.id_firebase === 'phone-uid-signup' ? signUp : null,
      );
      const accountRegistration = { registerVerified: jest.fn() };
      const { service, jwtService } = makeService({
        userService: {
          findOne,
          claimVerifiedPhone: jest.fn().mockResolvedValue(signUp),
          update: jest.fn().mockResolvedValue(signUp),
        },
        accountRegistration,
      });
      verifyIdTokenMock.mockResolvedValue({
        uid: 'phone-uid-signup',
        phone_number: '+66812345678',
        firebase: { sign_in_provider: 'phone' },
        auth_time: Math.floor(Date.now() / 1000) - 60 * 60,
      });

      await expect(
        service.signInFirebase(
          'id-token',
          { country: 'TH', age_attested: true } as any,
          { allowPhoneRegistration: true },
        ),
      ).resolves.toMatchObject({
        user: signUp,
        is_new_user: false,
        auth_flow: 'login',
      });
      expect(accountRegistration.registerVerified).not.toHaveBeenCalled();
      expect(jwtService.sign).toHaveBeenCalled();
    });

    it('signInFirebase > given the holder of the number signed out everywhere after this sign-in > then refuses it and issues no session (#2816)', async () => {
      // The sign-in is fresh (a minute old) but older than the holder's own
      // sign out everywhere, 30 seconds ago.
      const HOLDER_ID = '507f191e810c19729de860eb';
      const nowSeconds = Math.floor(Date.now() / 1000);
      const movedAccount = {
        ...makeUser({ id_firebase: 'phone-uid-moved', provider: 'phone' }),
        verified_phone_e164: '+66899999999',
        mobile: '+66899999999',
      };
      const holder = {
        ...makeUser({
          _id: { toString: () => HOLDER_ID },
          id_firebase: 'holder-uid',
          provider: 'phone',
        }),
        verified_phone_e164: '+66812345678',
        mobile: '+66812345678',
        sessions_revoked_at: new Date((nowSeconds - 30) * 1000),
      };
      const findOne = jest.fn(async (query: Record<string, unknown>) => {
        if (query.id_firebase === 'phone-uid-moved') return movedAccount;
        if (query.verified_phone_e164 === '+66812345678') return holder;
        return null;
      });
      const { service, jwtService } = makeService({
        userService: { findOne },
      });
      const issue = jest.spyOn(service, 'issueSessionTokens');
      jest
        .spyOn((service as any).logger, 'warn')
        .mockImplementation(() => undefined);
      verifyIdTokenMock.mockResolvedValue({
        uid: 'phone-uid-moved',
        phone_number: '+66812345678',
        firebase: { sign_in_provider: 'phone' },
        auth_time: nowSeconds - 60,
      });

      await expect(
        service.signInFirebase('id-token', { country: 'TH' } as any, {
          allowPhoneRegistration: true,
        }),
      ).rejects.toMatchObject({
        response: expect.objectContaining({ code: 'SESSION_REVOKED' }),
      });
      expect(issue).not.toHaveBeenCalledWith(
        expect.objectContaining({ userId: HOLDER_ID }),
      );
      expect(jwtService.sign).not.toHaveBeenCalled();
    });

    it('signInFirebase > given an unlinked phone login > then it returns an actionable recovery path', async () => {
      const { service } = makeService({
        userService: { findOne: jest.fn().mockResolvedValue(null) },
      });
      verifyIdTokenMock.mockResolvedValue({
        uid: 'unlinked-phone',
        phone_number: '+66812345678',
        firebase: { sign_in_provider: 'phone' },
      });

      await expect(
        service.signInFirebase('id-token', { country: 'TH' } as any, {
          allowPhoneRegistration: false,
        }),
      ).rejects.toThrow(
        'This phone number is not linked to your GoGoCash account. Sign in with your original method, then link it from Profile.',
      );
    });

    it('signInFirebase > given a verified email but no id_password on log-in > then it refuses to mint a second account', async () => {
      const { service, userService } = makeService({
        userService: {
          findOne: jest.fn().mockResolvedValue(null),
        },
      });
      verifyIdTokenMock.mockResolvedValue({
        uid: 'password-uid',
        email: 'member@gogocash.co',
        email_verified: true,
        firebase: { sign_in_provider: 'password' },
      });

      await expect(
        service.signInFirebase('id-token', {
          country: 'TH',
          age_attested: true,
        } as any),
      ).rejects.toMatchObject({
        response: expect.objectContaining({
          code: 'EMAIL_LINK_REQUIRED',
        }),
      });
      expect(userService.createFromFirebase).not.toHaveBeenCalled();
    });

    it('signInFirebase > given a LINE account resolved by id_password > then it keeps the original LINE identity even when Firebase email is unverified', async () => {
      const linked = makeUser({
        id_firebase: 'line_U123',
        id_password: 'password-uid',
        email: 'member@gogocash.co',
        email_verified: true,
        provider: 'line',
      });
      const { service, userService } = makeService({
        userService: {
          findOne: jest
            .fn()
            .mockResolvedValueOnce(null)
            .mockResolvedValueOnce(linked),
          update: jest.fn().mockResolvedValue(linked),
        },
      });
      verifyIdTokenMock.mockResolvedValue({
        uid: 'password-uid',
        email: 'member@gogocash.co',
        email_verified: false,
        firebase: { sign_in_provider: 'password' },
      });

      const result = await service.signInFirebase('id-token', {
        country: 'TH',
      } as any);

      expect(result.auth_flow).toBe('login');
      expect(userService.findOne).toHaveBeenNthCalledWith(2, {
        id_password: 'password-uid',
      });
      expect(userService.findOne).toHaveBeenCalledTimes(2);
      expect(userService.update).toHaveBeenCalledWith(
        linked._id,
        expect.objectContaining({
          id_firebase: 'line_U123',
          provider: 'line',
        }),
      );
      expect(userService.createFromFirebase).not.toHaveBeenCalled();
    });

    it('signInFirebase > given an unknown phone identity and omitted options > then it fails closed', async () => {
      const { service, userService } = makeService({
        userService: {
          findOne: jest.fn().mockResolvedValue(null),
        },
      });
      verifyIdTokenMock.mockResolvedValue({
        uid: 'phone-new',
        phone_number: '+66812345678',
        firebase: { sign_in_provider: 'phone' },
      });

      await expect(
        service.signInFirebase('id-token', { country: 'TH' } as any),
      ).rejects.toBeInstanceOf(UnauthorizedException);
      expect(userService.createFromFirebase).not.toHaveBeenCalled();
    });

    it('signInFirebase > given registration intent and an unknown phone identity > then it creates the explicit new account', async () => {
      const created = makeUser({ id_firebase: 'phone-new' });
      const { service, userService } = makeService({
        userService: {
          findOne: jest.fn().mockResolvedValue(null),
          createFromFirebase: jest.fn().mockResolvedValue(created),
        },
      });
      verifyIdTokenMock.mockResolvedValue({
        uid: 'phone-new',
        phone_number: '+66812345678',
        firebase: { sign_in_provider: 'phone' },
        // #2816: a phone registration needs a sign-in from the last 5 minutes.
        auth_time: Math.floor(Date.now() / 1000) - 10,
      });

      const result = await service.signInFirebase(
        'id-token',
        { country: 'TH', age_attested: true } as any,
        { allowPhoneRegistration: true },
      );

      expect(result.auth_flow).toBe('register');
      expect(userService.createFromFirebase).toHaveBeenCalledTimes(1);
      expect(userService.createFromFirebase).toHaveBeenCalledWith(
        expect.objectContaining({
          mobile: '+66812345678',
          verified_phone_e164: '+66812345678',
          age_attested_at: expect.any(Date),
          terms_version_accepted: '2.2',
        }),
      );
    });

    it('signInFirebase > given a new registration without age attestation > then it rejects before account creation', async () => {
      const { service, userService } = makeService({
        userService: {
          findOne: jest.fn().mockResolvedValue(null),
        },
      });
      verifyIdTokenMock.mockResolvedValue({
        uid: 'fb-no-attest',
        email: 'no-attest@gogocash.co',
        firebase: { sign_in_provider: 'password' },
      });

      await expect(
        service.signInFirebase('id-token', { country: 'TH' } as any, {
          allowPasswordRegistration: true,
        }),
      ).rejects.toMatchObject({
        response: expect.objectContaining({
          code: 'AGE_ATTESTATION_REQUIRED',
        }),
      });
      expect(userService.createFromFirebase).not.toHaveBeenCalled();
    });

    it('signInFirebase > given a new registration with age_attested false > then it rejects', async () => {
      const { service, userService } = makeService({
        userService: {
          findOne: jest.fn().mockResolvedValue(null),
        },
      });
      verifyIdTokenMock.mockResolvedValue({
        uid: 'fb-false-attest',
        email: 'false-attest@gogocash.co',
        firebase: { sign_in_provider: 'password' },
      });

      await expect(
        service.signInFirebase(
          'id-token',
          {
            country: 'TH',
            age_attested: false,
          } as any,
          { allowPasswordRegistration: true },
        ),
      ).rejects.toMatchObject({
        response: expect.objectContaining({
          code: 'AGE_ATTESTATION_REQUIRED',
        }),
      });
      expect(userService.createFromFirebase).not.toHaveBeenCalled();
    });

    it('signInFirebase > given an existing user without age attestation > then login still succeeds', async () => {
      const existing = makeUser({ id_firebase: 'fb-legacy' });
      const updated = makeUser({ id_firebase: 'fb-legacy' });
      const { service, userService } = makeService({
        userService: {
          findOne: jest.fn().mockResolvedValue(existing),
          update: jest.fn().mockResolvedValue(updated),
        },
      });
      verifyIdTokenMock.mockResolvedValue({
        uid: 'fb-legacy',
        email: 'legacy@gogocash.co',
        firebase: { sign_in_provider: 'google.com' },
      });

      const result = await service.signInFirebase('id-token', {
        country: 'TH',
      } as any);

      expect(result.auth_flow).toBe('login');
      expect(result.is_new_user).toBe(false);
      expect(userService.createFromFirebase).not.toHaveBeenCalled();
    });

    it('signInFirebase > given a new user > then it registers and returns the register envelope with a token', async () => {
      const created = makeUser({ id_firebase: 'fb-new' });
      const { service, userService, jwtService } = makeService({
        userService: {
          findOne: jest.fn().mockResolvedValue(null),
          createFromFirebase: jest.fn().mockResolvedValue(created),
        },
      });
      verifyIdTokenMock.mockResolvedValue({
        uid: 'fb-new',
        email: 'new@gogocash.co',
        firebase: { sign_in_provider: 'password' },
      });

      const result = await service.signInFirebase(
        'id-token',
        {
          address: '',
          referral_id: '',
          age_attested: true,
        } as any,
        { allowPasswordRegistration: true },
      );

      expect(result.is_new_user).toBe(true);
      expect(result.auth_flow).toBe('register');
      expect(result.token).toBe('signed.jwt.token');
      expect(result.refresh_token).toBe('signed.refresh.token');
      expect(result.user).toBe(created);
      expect(userService.createFromFirebase).toHaveBeenCalledTimes(1);
      expect(jwtService.sign).toHaveBeenCalledTimes(2);
    });

    /*
     * SEC-4 — email squatting. Firebase lets anyone create a password account
     * for any address without proving the inbox. Storing that address claimed
     * the UNIQUE `email_1` slot, so the real owner's later Google sign-up hit
     * E11000, and the guard's email fallback could route the owner's verified
     * token into the squatter's account. Only a token that proves the address
     * may write it.
     */
    it('signInFirebase > given a password sign-up whose email Firebase has not verified > then the new account does not claim that email (SEC-4)', async () => {
      const created = makeUser({ id_firebase: 'squatter-password-uid' });
      const accountRegistration = {
        registerVerified: jest.fn().mockResolvedValue({
          user: created,
          created: true,
        }),
      };
      const { service } = makeService({
        userService: { findOne: jest.fn().mockResolvedValue(null) },
        accountRegistration,
      });
      verifyIdTokenMock.mockResolvedValue({
        uid: 'squatter-password-uid',
        email: 'victim@gmail.com',
        email_verified: false,
        firebase: { sign_in_provider: 'password' },
      });

      await expect(
        service.signInFirebase(
          'id-token',
          { country: 'TH', age_attested: true } as any,
          { allowPasswordRegistration: true },
        ),
      ).resolves.toMatchObject({ is_new_user: true });

      expect(accountRegistration.registerVerified).toHaveBeenCalledTimes(1);
      const written =
        accountRegistration.registerVerified.mock.calls[0][0].user;
      expect(written).not.toHaveProperty('email');
      expect(written).not.toHaveProperty('email_verified');
    });

    it('signInFirebase > given a sign-up whose token verifies the email > then the new account stores it (SEC-4)', async () => {
      const created = makeUser({ id_firebase: 'owner-google-uid' });
      const accountRegistration = {
        registerVerified: jest.fn().mockResolvedValue({
          user: created,
          created: true,
        }),
      };
      const { service } = makeService({
        userService: { findOne: jest.fn().mockResolvedValue(null) },
        accountRegistration,
      });
      verifyIdTokenMock.mockResolvedValue({
        uid: 'owner-google-uid',
        email: 'owner@gmail.com',
        email_verified: true,
        firebase: { sign_in_provider: 'google.com' },
      });

      await service.signInFirebase('id-token', {
        country: 'TH',
        age_attested: true,
      } as any);

      const written =
        accountRegistration.registerVerified.mock.calls[0][0].user;
      expect(written.email).toBe('owner@gmail.com');
      // The guard's email fallback now requires a stored email_verified, so a
      // proven address must be marked proven at birth, not only on a later
      // sign-in a refresh-token client may never make.
      expect(written.email_verified).toBe(true);
    });

    describe('registration on a Firebase login an account already holds (#4430)', () => {
      const MEMBER = '6560a1b2c3d4e5f6a7b8c9d0';
      const NEWCOMER = '6560a1b2c3d4e5f6a7b8c9d1';
      type Row = Record<string, unknown> & { _id: { toString: () => string } };
      const LOGIN_FIELDS = [
        'id_firebase',
        'id_google',
        'id_facebook',
        'id_password',
      ];

      /**
       * A users collection the mocked UserService reads and the mocked
       * registration writes, so a test can follow the capture from the
       * registration to the member's next sign-in.
       */
      function world(member: Record<string, unknown>) {
        const rows: Row[] = [
          { _id: { toString: () => MEMBER }, disabled: false, ...member },
        ];
        const matches = (row: Row, selector: Record<string, unknown>) =>
          Object.entries(selector).every(
            ([field, value]) => row[field] === value,
          );
        const made = makeService({
          userService: {
            findOne: jest.fn(
              async (selector: Record<string, unknown>) =>
                rows.find((row) => matches(row, selector)) ?? null,
            ),
            update: jest.fn(
              async (
                id: { toString: () => string },
                patch: Record<string, unknown>,
              ) => {
                const row = rows.find(
                  (candidate) => candidate._id.toString() === id.toString(),
                );
                return row ? { ...row, ...patch } : null;
              },
            ),
            firebaseLoginHeldByAnyAccount: jest.fn(async (uid: string) =>
              rows.some((row) =>
                LOGIN_FIELDS.some((field) => row[field] === uid),
              ),
            ),
          },
          accountRegistration: {
            registerVerified: jest.fn(
              async (input: { user: Record<string, unknown> }) => {
                const created: Row = {
                  _id: { toString: () => NEWCOMER },
                  disabled: false,
                  ...input.user,
                };
                rows.push(created);
                return { user: created, created: true };
              },
            ),
          },
        });
        return { ...made, rows };
      }

      const SHARED_GOOGLE_MEMBER = {
        id_firebase: 'line_U1',
        provider: 'line',
        id_google: 'shared-uid',
        email: 'new.address@gogocash.co',
        email_verified: true,
        retired_password_uids: ['shared-uid'],
      };

      const oldPasswordToken = {
        uid: 'shared-uid',
        email: 'old.address@gogocash.co',
        email_verified: false,
        firebase: { sign_in_provider: 'password' },
      };

      it("signInFirebase > given a password token whose uid is a member's linked Google login (an email change retired it) > then registration is refused like an unlinked address, and no account is made", async () => {
        const { service, accountRegistration, jwtService, rows } =
          world(SHARED_GOOGLE_MEMBER);
        verifyIdTokenMock.mockResolvedValue(oldPasswordToken);

        const error = await service
          .signInFirebase(
            'id-token',
            { country: 'TH', age_attested: true } as any,
            { allowPasswordRegistration: true },
          )
          .catch((caught: unknown) => caught);

        expect(error).toBeInstanceOf(UnauthorizedException);
        expect((error as UnauthorizedException).getResponse()).toMatchObject({
          code: 'EMAIL_LINK_REQUIRED',
        });
        expect(accountRegistration.registerVerified).not.toHaveBeenCalled();
        expect(jwtService.sign).not.toHaveBeenCalled();
        expect(rows).toHaveLength(1);
      });

      it("signInFirebase > given that registration attempt > then the member's next Google sign-in still lands in the member's own account", async () => {
        const { service } = world(SHARED_GOOGLE_MEMBER);
        verifyIdTokenMock.mockResolvedValueOnce(oldPasswordToken);
        await service
          .signInFirebase(
            'id-token',
            { country: 'TH', age_attested: true } as any,
            { allowPasswordRegistration: true },
          )
          .catch(() => undefined);

        verifyIdTokenMock.mockResolvedValueOnce({
          uid: 'shared-uid',
          email: 'member@gmail.com',
          email_verified: true,
          firebase: { sign_in_provider: 'google.com' },
        });
        const google = await service.signInFirebase('id-token', {
          country: 'TH',
        } as any);

        expect(google.auth_flow).toBe('login');
        expect(String((google.user as { _id: unknown })._id)).toBe(MEMBER);
      });

      it.each(['id_google', 'id_facebook'])(
        'signInFirebase > given a password token whose uid is a member %s > then registration is refused',
        async (field) => {
          const { service, accountRegistration } = world({
            id_firebase: 'line_U2',
            provider: 'line',
            [field]: 'shared-social',
          });
          verifyIdTokenMock.mockResolvedValue({
            uid: 'shared-social',
            email: 'someone@example.com',
            email_verified: false,
            firebase: { sign_in_provider: 'password' },
          });

          await expect(
            service.signInFirebase(
              'id-token',
              { country: 'TH', age_attested: true } as any,
              { allowPasswordRegistration: true },
            ),
          ).rejects.toMatchObject({
            response: expect.objectContaining({ code: 'EMAIL_LINK_REQUIRED' }),
          });
          expect(accountRegistration.registerVerified).not.toHaveBeenCalled();
        },
      );

      it("signInFirebase > given a Google token whose uid is another member's password login > then no second account is made on it", async () => {
        const { service, accountRegistration } = world({
          id_firebase: 'line_U3',
          provider: 'line',
          id_password: 'pw-shared',
          email: 'member@gogocash.co',
          email_verified: true,
        });
        verifyIdTokenMock.mockResolvedValue({
          uid: 'pw-shared',
          email: 'member@gogocash.co',
          email_verified: true,
          firebase: { sign_in_provider: 'google.com' },
        });

        await expect(
          service.signInFirebase('id-token', {
            country: 'TH',
            age_attested: true,
          } as any),
        ).rejects.toBeInstanceOf(UnauthorizedException);
        expect(accountRegistration.registerVerified).not.toHaveBeenCalled();
      });

      it('PIN: signInFirebase > given a uid no account holds > then it registers as before', async () => {
        const { service, accountRegistration } = world(SHARED_GOOGLE_MEMBER);
        verifyIdTokenMock.mockResolvedValue({
          uid: 'fresh-uid',
          email: 'fresh@example.com',
          email_verified: false,
          firebase: { sign_in_provider: 'password' },
        });

        await expect(
          service.signInFirebase(
            'id-token',
            { country: 'TH', age_attested: true } as any,
            { allowPasswordRegistration: true },
          ),
        ).resolves.toMatchObject({ is_new_user: true, auth_flow: 'register' });
        expect(accountRegistration.registerVerified).toHaveBeenCalledTimes(1);
      });

      it('signInFirebase > given a phone token whose uid is a linked Google login of a member > then registration is refused like the other providers', async () => {
        const { service, accountRegistration, jwtService, rows } = world({
          id_firebase: 'line_U4',
          provider: 'line',
          id_google: 'shared-phone-uid',
        });
        verifyIdTokenMock.mockResolvedValue({
          uid: 'shared-phone-uid',
          phone_number: '+66812345678',
          firebase: { sign_in_provider: 'phone' },
        });

        await expect(
          service.signInFirebase(
            'id-token',
            { country: 'TH', age_attested: true } as any,
            { allowPhoneRegistration: true },
          ),
        ).rejects.toMatchObject({
          response: expect.objectContaining({ code: 'EMAIL_LINK_REQUIRED' }),
        });
        expect(accountRegistration.registerVerified).not.toHaveBeenCalled();
        expect(jwtService.sign).not.toHaveBeenCalled();
        expect(rows).toHaveLength(1);
      });

      it('signInFirebase > given the held-login lookup fails > then registration rejects and no account is made', async () => {
        const { service, accountRegistration, jwtService, userService, rows } =
          world({ id_firebase: 'line_U5', provider: 'line' });
        userService.firebaseLoginHeldByAnyAccount.mockRejectedValueOnce(
          new Error('mongo timeout'),
        );
        verifyIdTokenMock.mockResolvedValue({
          uid: 'fresh-uid',
          email: 'fresh@example.com',
          email_verified: false,
          firebase: { sign_in_provider: 'password' },
        });

        await expect(
          service.signInFirebase(
            'id-token',
            { country: 'TH', age_attested: true } as any,
            { allowPasswordRegistration: true },
          ),
        ).rejects.toBeInstanceOf(InternalServerErrorException);
        expect(accountRegistration.registerVerified).not.toHaveBeenCalled();
        expect(jwtService.sign).not.toHaveBeenCalled();
        expect(rows).toHaveLength(1);
      });

      it('signInFirebase > given a held login > then the refusal has the exact code and message of the password gate', async () => {
        const { service } = world(SHARED_GOOGLE_MEMBER);
        verifyIdTokenMock.mockResolvedValue(oldPasswordToken);

        const error = await service
          .signInFirebase(
            'id-token',
            { country: 'TH', age_attested: true } as any,
            { allowPasswordRegistration: true },
          )
          .catch((caught: unknown) => caught);

        expect(error).toBeInstanceOf(UnauthorizedException);
        expect((error as UnauthorizedException).getResponse()).toEqual({
          code: 'EMAIL_LINK_REQUIRED',
          message:
            'This email is not linked to your GoGoCash account. Sign in with your original method, then link email and password from Profile.',
        });
      });

      // An email change retired the old address's password on a uid that was
      // also the member's Google login; unlinking Google then removed only
      // `id_google`, so the uid is left only in `retired_password_uids`.
      describe('a uid left only in retired_password_uids', () => {
        const READY = 'RETIRED_PASSWORD_UIDS_INDEX_READY';
        const priorReady = process.env[READY];

        afterEach(() => {
          if (priorReady === undefined) delete process.env[READY];
          else process.env[READY] = priorReady;
        });

        const UNLINKED_MEMBER = {
          id_firebase: 'line_U6',
          provider: 'line',
          email: 'new.address@gogocash.co',
          email_verified: true,
          id_password: 'pw-new',
          retired_password_uids: ['shared-uid'],
        };

        /**
         * `world`, with registration's held-login check run by the real
         * UserService code over the same rows, so the test follows the whole
         * path from the token to the refusal.
         */
        function worldWithRealLookup(member: Record<string, unknown>) {
          const made = world(member);
          const userModel = {
            exists: (filter: Record<string, unknown>) => {
              const row = made.rows.find((candidate) =>
                rowMatches(candidate, filter),
              );
              const result = Promise.resolve(row ? { _id: row._id } : null);
              return Object.assign(result, { hint: () => result });
            },
          };
          made.userService.firebaseLoginHeldByAnyAccount.mockImplementation(
            (uid: string) =>
              UserService.prototype.firebaseLoginHeldByAnyAccount.call(
                {
                  userAccountPort: new MongoUserAccountAdapter(
                    userModel as never,
                  ),
                  logger: { error: jest.fn() },
                } as unknown as UserService,
                uid,
              ),
          );
          return made;
        }

        it("signInFirebase > given the old address's password token and the retired-uid index attested ready > then registration is refused like an unlinked address, and no account is made", async () => {
          process.env[READY] = 'true';
          const { service, accountRegistration, jwtService, rows } =
            worldWithRealLookup(UNLINKED_MEMBER);
          verifyIdTokenMock.mockResolvedValue(oldPasswordToken);

          const error = await service
            .signInFirebase(
              'id-token',
              { country: 'TH', age_attested: true } as any,
              { allowPasswordRegistration: true },
            )
            .catch((caught: unknown) => caught);

          expect(error).toBeInstanceOf(UnauthorizedException);
          expect((error as UnauthorizedException).getResponse()).toEqual({
            code: 'EMAIL_LINK_REQUIRED',
            message:
              'This email is not linked to your GoGoCash account. Sign in with your original method, then link email and password from Profile.',
          });
          expect(accountRegistration.registerVerified).not.toHaveBeenCalled();
          expect(jwtService.sign).not.toHaveBeenCalled();
          expect(rows).toHaveLength(1);
        });
      });
    });

    it('signInFirebase > given an account with no email signing in with an unverified-email token > then the email is not filled in (SEC-4)', async () => {
      // The account an unverified password sign-up now creates has no email.
      // Signing in again must not write the unproven address back.
      const existing = makeUser({
        id_firebase: 'squatter-password-uid',
        email: undefined,
        provider: 'password',
      });
      const { service, userService } = makeService({
        userService: {
          findOne: jest.fn().mockResolvedValue(existing),
          update: jest.fn().mockResolvedValue(existing),
        },
      });
      verifyIdTokenMock.mockResolvedValue({
        uid: 'squatter-password-uid',
        email: 'victim@gmail.com',
        email_verified: false,
        firebase: { sign_in_provider: 'password' },
      });

      await expect(
        service.signInFirebase('id-token', { country: 'TH' } as any),
      ).resolves.toMatchObject({ auth_flow: 'login' });

      expect(userService.update).toHaveBeenCalledTimes(1);
      expect(userService.update.mock.calls[0][1]).not.toHaveProperty('email');
    });

    it('signInFirebase > given an account with no email signing in with a verified-email token > then the email is filled in and marked verified (SEC-4)', async () => {
      const existing = makeUser({
        id_firebase: 'google-uid',
        email: undefined,
        provider: 'google.com',
      });
      const { service, userService } = makeService({
        userService: {
          findOne: jest.fn().mockResolvedValue(existing),
          update: jest.fn().mockResolvedValue(existing),
        },
      });
      verifyIdTokenMock.mockResolvedValue({
        uid: 'google-uid',
        email: 'owner@gmail.com',
        email_verified: true,
        firebase: { sign_in_provider: 'google.com' },
      });

      await service.signInFirebase('id-token', { country: 'TH' } as any);

      expect(userService.update).toHaveBeenCalledWith(
        existing._id,
        expect.objectContaining({
          email: 'owner@gmail.com',
          email_verified: true,
        }),
      );
    });

    it('signInFirebase > given task-v2 and a verified new provider > then it uses the central transaction only', async () => {
      process.env.QUEST_TASK_V2_ENABLED = 'true';
      const created = makeUser({ id_firebase: 'fb-central' });
      const accountRegistration = {
        registerVerified: jest.fn().mockResolvedValue({
          user: created,
          created: true,
        }),
      };
      const { service, userService } = makeService({
        userService: { findOne: jest.fn().mockResolvedValue(null) },
        accountRegistration,
      });
      verifyIdTokenMock.mockResolvedValue({
        uid: 'fb-central',
        email: 'central@gogocash.co',
        firebase: { sign_in_provider: 'google.com' },
      });

      await expect(
        service.signInFirebase('id-token', {
          referral_id: REF_ID,
          country: 'TH',
          age_attested: true,
        } as any),
      ).resolves.toMatchObject({ is_new_user: true, user: created });
      expect(accountRegistration.registerVerified).toHaveBeenCalledWith(
        expect.objectContaining({
          source: 'firebase:google.com',
          referral_id: REF_ID,
          user: expect.objectContaining({
            id_firebase: 'fb-central',
            age_attested_at: expect.any(Date),
            terms_version_accepted: '2.2',
          }),
        }),
      );
      expect(userService.createFromFirebase).not.toHaveBeenCalled();
    });

    it('signInFirebase > given evaluation flag-off after rollout > then it still uses durable registration', async () => {
      process.env.QUEST_TASK_V2_ENABLED = 'false';
      const created = makeUser({ id_firebase: 'fb-rollback' });
      const accountRegistration = {
        registerVerified: jest.fn().mockResolvedValue({
          user: created,
          created: true,
          source_event_id: `account:${USER_ID}:created:v1`,
        }),
      };
      const { service, userService, pointModel } = makeService({
        userService: {
          findOne: jest.fn().mockResolvedValue(null),
          createFromFirebase: jest.fn().mockResolvedValue(created),
        },
        accountRegistration,
      });
      verifyIdTokenMock.mockResolvedValue({
        uid: 'fb-rollback',
        email: 'rollback@gogocash.co',
        firebase: { sign_in_provider: 'google.com' },
      });

      await expect(
        service.signInFirebase('id-token', {
          country: 'TH',
          age_attested: true,
        } as any),
      ).resolves.toMatchObject({ is_new_user: true, user: created });

      expect(accountRegistration.registerVerified).toHaveBeenCalledWith(
        expect.objectContaining({
          source: 'firebase:google.com',
          user: expect.objectContaining({ id_firebase: 'fb-rollback' }),
        }),
      );
      expect(userService.createFromFirebase).not.toHaveBeenCalled();
      expect(pointModel.__saved).toHaveLength(0);
    });

    it('signInFirebase > given flag-off and an unlisted verified provider > then it fails closed before account creation', async () => {
      const { service, userService } = makeService({
        userService: { findOne: jest.fn().mockResolvedValue(null) },
      });
      verifyIdTokenMock.mockResolvedValue({
        uid: 'fb-unknown-provider',
        email: 'unknown@gogocash.co',
        firebase: { sign_in_provider: 'oidc.unlisted' },
      });

      await expect(
        service.signInFirebase('id-token', {
          country: 'TH',
          age_attested: true,
        } as any),
      ).rejects.toMatchObject({
        response: expect.objectContaining({
          code: 'REGISTRATION_SOURCE_DISABLED',
          source: 'firebase_unknown',
        }),
      });
      expect(userService.createFromFirebase).not.toHaveBeenCalled();
    });

    it('signInFirebase > given an existing user > then it logs in and returns the login envelope', async () => {
      const existing = makeUser({ id_firebase: 'fb-old' });
      const updated = makeUser({ id_firebase: 'fb-old', username: 'member' });
      const { service, userService } = makeService({
        userService: {
          findOne: jest.fn().mockResolvedValue(existing),
          update: jest.fn().mockResolvedValue(updated),
        },
      });
      verifyIdTokenMock.mockResolvedValue({
        uid: 'fb-old',
        email: 'member@gogocash.co',
        firebase: { sign_in_provider: 'google.com' },
      });

      const result = await service.signInFirebase('id-token', {
        address: '',
        referral_id: '',
      } as any);

      expect(result.is_new_user).toBe(false);
      expect(result.auth_flow).toBe('login');
      expect(userService.createFromFirebase).not.toHaveBeenCalled();
      expect(userService.update).toHaveBeenCalledTimes(1);
    });

    describe('the payout wallet in the sign-in body (#4655)', () => {
      const BODY_WALLET = `0x${'b'.repeat(40)}`;

      it('signInFirebase > given an existing account and an address in the body > then it never writes that address', async () => {
        const existing = makeUser({ id_firebase: 'fb-old' });
        const { service, userService } = makeService({
          userService: {
            findOne: jest.fn().mockResolvedValue(existing),
            update: jest.fn().mockResolvedValue(existing),
          },
        });
        verifyIdTokenMock.mockResolvedValue({
          uid: 'fb-old',
          email: 'member@gogocash.co',
          firebase: { sign_in_provider: 'google.com' },
        });

        await service.signInFirebase('id-token', {
          address: BODY_WALLET,
          referral_id: '',
        } as any);

        expect(userService.update).toHaveBeenCalledTimes(1);
        // A Firebase sign-in still clears the column, as it does today for
        // every first-party client (none sends an address).
        expect(userService.update.mock.calls[0][1]).toMatchObject({
          address: '',
        });
      });

      it('signInFirebase > given a new account and an address in the register body > then the account starts with no payout wallet', async () => {
        const created = makeUser({ id_firebase: 'fb-new' });
        const { service, userService } = makeService({
          userService: {
            findOne: jest.fn().mockResolvedValue(null),
            createFromFirebase: jest.fn().mockResolvedValue(created),
          },
        });
        verifyIdTokenMock.mockResolvedValue({
          uid: 'fb-new',
          email: 'new@gogocash.co',
          firebase: { sign_in_provider: 'password' },
        });

        await service.signInFirebase(
          'id-token',
          {
            address: BODY_WALLET,
            referral_id: '',
            age_attested: true,
          } as any,
          { allowPasswordRegistration: true },
        );

        expect(userService.createFromFirebase).toHaveBeenCalledTimes(1);
        expect(userService.createFromFirebase.mock.calls[0][0]).toMatchObject({
          address: '',
        });
      });
    });

    it('signInFirebase > given an unverified email identity > then it cannot relink an existing account by email', async () => {
      const attacker = makeUser({
        id_firebase: 'attacker-password-id',
        email: 'member@gogocash.co',
      });
      const { service, userService } = makeService({
        userService: {
          findOne: jest
            .fn()
            .mockResolvedValueOnce(null)
            .mockResolvedValueOnce(null),
          createFromFirebase: jest.fn().mockResolvedValue(attacker),
        },
      });
      verifyIdTokenMock.mockResolvedValue({
        uid: 'attacker-password-id',
        email: 'member@gogocash.co',
        email_verified: false,
        firebase: { sign_in_provider: 'password' },
      });

      await expect(
        service.signInFirebase(
          'id-token',
          { country: 'TH', age_attested: true } as any,
          { allowPhoneRegistration: false },
        ),
      ).rejects.toMatchObject({
        response: expect.objectContaining({
          code: 'EMAIL_LINK_REQUIRED',
        }),
      });
      expect(userService.createFromFirebase).not.toHaveBeenCalled();
    });

    it('signInFirebase > given a verified email identity > then it may link the matching account', async () => {
      const existing = makeUser({ id_firebase: 'line-existing' });
      const updated = makeUser({ id_firebase: 'verified-google-id' });
      const { service, userService } = makeService({
        userService: {
          findOne: jest
            .fn()
            .mockResolvedValueOnce(null)
            .mockResolvedValueOnce(existing),
          update: jest.fn().mockResolvedValue(updated),
        },
      });
      verifyIdTokenMock.mockResolvedValue({
        uid: 'verified-google-id',
        email: 'member@gogocash.co',
        email_verified: true,
        firebase: { sign_in_provider: 'google.com' },
      });

      const result = await service.signInFirebase('id-token', {
        country: 'TH',
      } as any);

      expect(result.auth_flow).toBe('login');
      expect(userService.update).toHaveBeenCalledTimes(1);
      expect(userService.createFromFirebase).not.toHaveBeenCalled();
    });

    // --- email_verified write-back on login ---------------------------------
    // Firebase proves email ownership in the token claim, but the User doc was
    // never updated, so `email_verified` stayed permanently stale for Firebase
    // accounts. These four pin the write-back contract: upgrade when the claim
    // proves it, never downgrade, never rewrite redundantly, and never mark an
    // email the claim wasn't about.
    it('signInFirebase > given a verified claim and a stale doc > then it persists email_verified true', async () => {
      const existing = makeUser({
        id_firebase: 'fb-old',
        email: 'member@gogocash.co',
        email_verified: false,
      });
      const { service, userService } = makeService({
        userService: {
          findOne: jest.fn().mockResolvedValue(existing),
          update: jest.fn().mockResolvedValue(existing),
        },
      });
      verifyIdTokenMock.mockResolvedValue({
        uid: 'fb-old',
        email: 'member@gogocash.co',
        email_verified: true,
        firebase: { sign_in_provider: 'google.com' },
      });

      const result = await service.signInFirebase('id-token', {
        country: 'TH',
      } as any);

      expect(result.auth_flow).toBe('login');
      expect(userService.update).toHaveBeenCalledWith(
        existing._id,
        expect.objectContaining({ email_verified: true }),
      );
    });

    it('signInFirebase > given a false claim and an OTP-verified doc > then it never downgrades email_verified', async () => {
      // The member may have proven this address through the OTP flow, which
      // Firebase knows nothing about. A false/absent claim is "no information
      // here", not a revocation — the update must not carry the field at all.
      const existing = makeUser({
        id_firebase: 'fb-old',
        email: 'member@gogocash.co',
        email_verified: true,
      });
      const { service, userService } = makeService({
        userService: {
          findOne: jest.fn().mockResolvedValue(existing),
          update: jest.fn().mockResolvedValue(existing),
        },
      });
      verifyIdTokenMock.mockResolvedValue({
        uid: 'fb-old',
        email: 'member@gogocash.co',
        email_verified: false,
        firebase: { sign_in_provider: 'password' },
      });

      await service.signInFirebase('id-token', { country: 'TH' } as any);

      expect(userService.update).toHaveBeenCalledWith(
        existing._id,
        expect.not.objectContaining({ email_verified: expect.anything() }),
      );
    });

    it('signInFirebase > given claim and doc both verified > then it does not rewrite the unchanged flag', async () => {
      const existing = makeUser({
        id_firebase: 'fb-old',
        email: 'member@gogocash.co',
        email_verified: true,
      });
      const { service, userService } = makeService({
        userService: {
          findOne: jest.fn().mockResolvedValue(existing),
          update: jest.fn().mockResolvedValue(existing),
        },
      });
      verifyIdTokenMock.mockResolvedValue({
        uid: 'fb-old',
        email: 'member@gogocash.co',
        email_verified: true,
        firebase: { sign_in_provider: 'google.com' },
      });

      await service.signInFirebase('id-token', { country: 'TH' } as any);

      expect(userService.update).toHaveBeenCalledWith(
        existing._id,
        expect.not.objectContaining({ email_verified: expect.anything() }),
      );
    });

    it('signInFirebase > given a verified claim that fills a blank email > then it stamps email_linked_at (#3670)', async () => {
      // A blank email filled from a login is not a registration email: it waits
      // 7 days before it can prove a first phone (option A).
      const existing = makeUser({
        id_firebase: 'fb-old',
        email: undefined,
        email_verified: false,
      });
      const { service, userService } = makeService({
        userService: {
          findOne: jest.fn().mockResolvedValue(existing),
          update: jest.fn().mockResolvedValue(existing),
        },
      });
      verifyIdTokenMock.mockResolvedValue({
        uid: 'fb-old',
        email: 'member@gogocash.co',
        email_verified: true,
        firebase: { sign_in_provider: 'google.com' },
      });

      await service.signInFirebase('id-token', { country: 'TH' } as any);

      expect(userService.update).toHaveBeenCalledWith(
        existing._id,
        expect.objectContaining({
          email: 'member@gogocash.co',
          email_linked_at: expect.any(Date),
        }),
      );
    });

    it('signInFirebase > given a verified claim for the email already stored > then it does not stamp email_linked_at (#3670)', async () => {
      const existing = makeUser({
        id_firebase: 'fb-old',
        email: 'member@gogocash.co',
        email_verified: false,
      });
      const { service, userService } = makeService({
        userService: {
          findOne: jest.fn().mockResolvedValue(existing),
          update: jest.fn().mockResolvedValue(existing),
        },
      });
      verifyIdTokenMock.mockResolvedValue({
        uid: 'fb-old',
        email: 'member@gogocash.co',
        email_verified: true,
        firebase: { sign_in_provider: 'google.com' },
      });

      await service.signInFirebase('id-token', { country: 'TH' } as any);

      expect(userService.update).toHaveBeenCalledWith(
        existing._id,
        expect.not.objectContaining({ email_linked_at: expect.anything() }),
      );
    });

    it('signInFirebase > given a verified claim for a DIFFERENT email than the doc holds > then it does not mark the doc email verified', async () => {
      // The claim proves ownership of the TOKEN's email. When the doc carries
      // another address (member changed email at the provider), marking the
      // doc's address verified would certify an email nobody ever proved.
      const existing = makeUser({
        id_firebase: 'fb-old',
        email: 'original@gogocash.co',
        email_verified: false,
      });
      const { service, userService } = makeService({
        userService: {
          findOne: jest.fn().mockResolvedValue(existing),
          update: jest.fn().mockResolvedValue(existing),
        },
      });
      verifyIdTokenMock.mockResolvedValue({
        uid: 'fb-old',
        email: 'changed-at-provider@gogocash.co',
        email_verified: true,
        firebase: { sign_in_provider: 'google.com' },
      });

      await service.signInFirebase('id-token', { country: 'TH' } as any);

      expect(userService.update).toHaveBeenCalledWith(
        existing._id,
        expect.not.objectContaining({ email_verified: expect.anything() }),
      );
    });

    // A disabled account must never receive a session token, even with a valid
    // Firebase ID token — this is the account-suspension kill switch.
    it('signInFirebase > given a disabled existing account > then it throws ForbiddenException and issues no token', async () => {
      const existing = makeUser({ disabled: true });
      const { service, jwtService, userService } = makeService({
        userService: {
          findOne: jest.fn().mockResolvedValue(existing),
        },
      });
      verifyIdTokenMock.mockResolvedValue({
        uid: 'fb-old',
        email: 'member@gogocash.co',
        firebase: { sign_in_provider: 'password' },
      });

      await expect(
        service.signInFirebase('id-token', {
          address: '',
          referral_id: '',
        } as any),
      ).rejects.toBeInstanceOf(ForbiddenException);
      expect(userService.update).not.toHaveBeenCalled();
      expect(jwtService.sign).not.toHaveBeenCalled();
    });

    // An invalid/forged ID token must not leak SDK internals — the catch wraps
    // everything in a 401.
    it('signInFirebase > given verifyIdToken rejects > then it throws UnauthorizedException', async () => {
      const { service } = makeService();
      verifyIdTokenMock.mockRejectedValue(new Error('token expired'));

      await expect(
        service.signInFirebase('bad-token', {
          address: '',
          referral_id: '',
        } as any),
      ).rejects.toBeInstanceOf(UnauthorizedException);
    });

    it("signInFirebase > given a new user and referral_id is the string 'null' > then it registers without attempting referral credit", async () => {
      const created = makeUser({ id_firebase: 'fb-new' });
      const { service, userService, jwtService } = makeService({
        userService: {
          findOne: jest.fn().mockResolvedValue(null),
          createFromFirebase: jest.fn().mockResolvedValue(created),
        },
      });
      verifyIdTokenMock.mockResolvedValue({
        uid: 'fb-new',
        email: 'new@gogocash.co',
        firebase: { sign_in_provider: 'password' },
      });

      const result = await service.signInFirebase(
        'id-token',
        {
          address: '',
          referral_id: 'null',
          age_attested: true,
        } as any,
        { allowPasswordRegistration: true },
      );

      expect(result.is_new_user).toBe(true);
      expect(result.auth_flow).toBe('register');
      expect(result.token).toBe('signed.jwt.token');
      expect(result.refresh_token).toBe('signed.refresh.token');
      expect(userService.createFromFirebase).toHaveBeenCalledTimes(1);
      expect(userService.findOne).toHaveBeenCalledTimes(2);
      expect(userService.findOne).toHaveBeenNthCalledWith(1, {
        id_firebase: 'fb-new',
      });
      expect(userService.findOne).toHaveBeenNthCalledWith(2, {
        id_password: 'fb-new',
      });
      expect(jwtService.sign).toHaveBeenCalledTimes(2);
    });

    it('signInFirebase > given a new password sign-up > then both tokens carry its password login as passwordLoginId (#3664)', async () => {
      const created = makeUser({ id_firebase: 'fb-new', provider: 'password' });
      const { service, userService, jwtService } = makeService({
        userService: {
          findOne: jest.fn().mockResolvedValue(null),
          createFromFirebase: jest.fn().mockResolvedValue(created),
        },
      });
      verifyIdTokenMock.mockResolvedValue({
        uid: 'fb-new',
        email: 'new@gogocash.co',
        firebase: { sign_in_provider: 'password' },
      });

      const result = await service.signInFirebase(
        'id-token',
        { address: '', age_attested: true } as any,
        { allowPasswordRegistration: true },
      );

      expect(result.is_new_user).toBe(true);
      expect(userService.createFromFirebase).toHaveBeenCalledTimes(1);
      const claims = jwtService.sign.mock.calls.map(([payload]) => payload);
      expect(claims).toHaveLength(2);
      for (const claim of claims) {
        expect(claim).toMatchObject({
          firebaseId: 'fb-new',
          passwordLoginId: 'fb-new',
        });
      }
    });

    it('signInFirebase > given a new user and referral_id is not a valid ObjectId > then it registers without attempting referral credit', async () => {
      const created = makeUser({ id_firebase: 'fb-new' });
      const { service, userService } = makeService({
        userService: {
          findOne: jest.fn().mockResolvedValue(null),
          createFromFirebase: jest.fn().mockResolvedValue(created),
        },
      });
      verifyIdTokenMock.mockResolvedValue({
        uid: 'fb-new',
        email: 'new@gogocash.co',
        firebase: { sign_in_provider: 'password' },
      });

      const result = await service.signInFirebase(
        'id-token',
        {
          address: '',
          referral_id: 'not-an-object-id',
          age_attested: true,
        } as any,
        { allowPasswordRegistration: true },
      );

      expect(result.is_new_user).toBe(true);
      expect(result.auth_flow).toBe('register');
      expect(userService.findOne).toHaveBeenCalledTimes(2);
      expect(userService.findOne).toHaveBeenNthCalledWith(1, {
        id_firebase: 'fb-new',
      });
      expect(userService.findOne).toHaveBeenNthCalledWith(2, {
        id_password: 'fb-new',
      });
    });

    it('signInFirebase > given referral award throws > then registration still succeeds', async () => {
      const created = makeUser({ id_firebase: 'fb-new' });
      const referrer = makeUser({ _id: { toString: () => REF_ID } });
      const { service, pointModel } = makeService({
        userService: {
          findOne: jest
            .fn()
            .mockResolvedValueOnce(null)
            .mockResolvedValueOnce(null)
            .mockResolvedValueOnce(referrer),
          createFromFirebase: jest.fn().mockResolvedValue(created),
        },
      });
      pointModel.findOne.mockRejectedValue(new Error('db down'));
      verifyIdTokenMock.mockResolvedValue({
        uid: 'fb-new',
        email: 'new@gogocash.co',
        firebase: { sign_in_provider: 'password' },
      });

      const result = await service.signInFirebase(
        'id-token',
        {
          address: '',
          referral_id: REF_ID,
          age_attested: true,
        } as any,
        { allowPasswordRegistration: true },
      );

      expect(result.is_new_user).toBe(true);
      expect(result.auth_flow).toBe('register');
      expect(result.token).toBe('signed.jwt.token');
    });

    describe('after an email change (#3664)', () => {
      const changed = () =>
        makeUser({
          id_firebase: 'pw-old',
          provider: 'password',
          id_password: 'pw-new',
          email: 'new.address@gogocash.co',
          email_verified: true,
          retired_password_uids: ['pw-old'],
        });

      it('signInFirebase > given the old address password login of a password sign-up > then refuses it like an address that is not on the account', async () => {
        const account = changed();
        const { service, userService, jwtService } = makeService({
          userService: {
            findOne: jest.fn().mockResolvedValueOnce(account),
            update: jest.fn().mockResolvedValue(account),
          },
        });
        verifyIdTokenMock.mockResolvedValue({
          uid: 'pw-old',
          email: 'old.address@gogocash.co',
          email_verified: true,
          firebase: { sign_in_provider: 'password' },
        });

        const error = await service
          .signInFirebase('id-token', { country: 'TH' } as any)
          .catch((caught: unknown) => caught);

        expect(error).toBeInstanceOf(UnauthorizedException);
        expect((error as UnauthorizedException).getResponse()).toMatchObject({
          code: 'EMAIL_LINK_REQUIRED',
        });
        expect(userService.update).not.toHaveBeenCalled();
        expect(jwtService.sign).not.toHaveBeenCalled();
      });

      it('signInFirebase > given a Google sign-in on that same uid > then still signs in', async () => {
        const account = changed();
        const { service } = makeService({
          userService: {
            findOne: jest.fn().mockResolvedValueOnce(account),
            update: jest.fn().mockResolvedValue(account),
          },
        });
        verifyIdTokenMock.mockResolvedValue({
          uid: 'pw-old',
          email: 'old.address@gogocash.co',
          email_verified: true,
          firebase: { sign_in_provider: 'google.com' },
        });

        await expect(
          service.signInFirebase('id-token', { country: 'TH' } as any),
        ).resolves.toMatchObject({ auth_flow: 'login' });
      });

      it('signInFirebase > given the new address password login > then signs in through id_password', async () => {
        const account = changed();
        const { service, userService } = makeService({
          userService: {
            findOne: jest
              .fn()
              .mockResolvedValueOnce(null)
              .mockResolvedValueOnce(account),
            update: jest.fn().mockResolvedValue(account),
          },
        });
        verifyIdTokenMock.mockResolvedValue({
          uid: 'pw-new',
          email: 'new.address@gogocash.co',
          email_verified: false,
          firebase: { sign_in_provider: 'password' },
        });

        await expect(
          service.signInFirebase('id-token', { country: 'TH' } as any),
        ).resolves.toMatchObject({ auth_flow: 'login' });
        expect(userService.findOne).toHaveBeenNthCalledWith(2, {
          id_password: 'pw-new',
        });
      });

      it('signInFirebase > given the new address password login > then both tokens carry the current password login (#3664)', async () => {
        const account = changed();
        const { service, jwtService } = makeService({
          userService: {
            findOne: jest
              .fn()
              .mockResolvedValueOnce(null)
              .mockResolvedValueOnce(account),
            update: jest.fn().mockResolvedValue(account),
          },
        });
        verifyIdTokenMock.mockResolvedValue({
          uid: 'pw-new',
          email: 'new.address@gogocash.co',
          email_verified: false,
          firebase: { sign_in_provider: 'password' },
        });

        await service.signInFirebase('id-token', { country: 'TH' } as any);

        const claims = jwtService.sign.mock.calls.map(([payload]) => payload);
        expect(claims).toHaveLength(2);
        for (const claim of claims) {
          expect(claim).toMatchObject({
            firebaseId: 'pw-old',
            passwordLoginId: 'pw-new',
            userId: USER_ID,
          });
        }
      });

      it('signInFirebase > given a Google sign-in on the retired uid > then the tokens still carry the current password login (#3664)', async () => {
        const account = changed();
        const { service, jwtService } = makeService({
          userService: {
            findOne: jest.fn().mockResolvedValueOnce(account),
            update: jest.fn().mockResolvedValue(account),
          },
        });
        verifyIdTokenMock.mockResolvedValue({
          uid: 'pw-old',
          email: 'old.address@gogocash.co',
          email_verified: true,
          firebase: { sign_in_provider: 'google.com' },
        });

        await service.signInFirebase('id-token', { country: 'TH' } as any);

        const claims = jwtService.sign.mock.calls.map(([payload]) => payload);
        expect(claims).toHaveLength(2);
        for (const claim of claims) {
          expect(claim).toMatchObject({
            firebaseId: 'pw-old',
            passwordLoginId: 'pw-new',
          });
        }
      });

      it('signInFirebase > given a Google-only account > then the tokens carry an empty passwordLoginId (#3664)', async () => {
        const account = makeUser({
          id_firebase: 'g-1',
          provider: 'google.com',
        });
        const { service, jwtService } = makeService({
          userService: {
            findOne: jest.fn().mockResolvedValueOnce(account),
            update: jest.fn().mockResolvedValue(account),
          },
        });
        verifyIdTokenMock.mockResolvedValue({
          uid: 'g-1',
          email: 'member@gogocash.co',
          email_verified: true,
          firebase: { sign_in_provider: 'google.com' },
        });

        await service.signInFirebase('id-token', { country: 'TH' } as any);

        const claims = jwtService.sign.mock.calls.map(([payload]) => payload);
        expect(claims).toHaveLength(2);
        for (const claim of claims) {
          expect(claim).toHaveProperty('passwordLoginId', '');
        }
      });

      it('signInFirebase > given a retired uid that is the account password login again > then signs in', async () => {
        const account = makeUser({
          id_firebase: 'line_U1',
          provider: 'line',
          id_password: 'pw-back',
          email: 'member@gogocash.co',
          email_verified: true,
          retired_password_uids: ['pw-back'],
        });
        const { service } = makeService({
          userService: {
            findOne: jest
              .fn()
              .mockResolvedValueOnce(null)
              .mockResolvedValueOnce(account),
            update: jest.fn().mockResolvedValue(account),
          },
        });
        verifyIdTokenMock.mockResolvedValue({
          uid: 'pw-back',
          email: 'member@gogocash.co',
          email_verified: false,
          firebase: { sign_in_provider: 'password' },
        });

        await expect(
          service.signInFirebase('id-token', { country: 'TH' } as any),
        ).resolves.toMatchObject({ auth_flow: 'login' });
      });

      it('PIN: signInFirebase > given the old password login of a member who linked email from Profile > then it reaches no account', async () => {
        const { service, userService } = makeService({
          userService: { findOne: jest.fn().mockResolvedValue(null) },
        });
        verifyIdTokenMock.mockResolvedValue({
          uid: 'pw-old-linked',
          email: 'old.address@gogocash.co',
          email_verified: true,
          firebase: { sign_in_provider: 'password' },
        });

        const error = await service
          .signInFirebase('id-token', { country: 'TH' } as any)
          .catch((caught: unknown) => caught);

        expect((error as UnauthorizedException).getResponse()).toMatchObject({
          code: 'EMAIL_LINK_REQUIRED',
        });
        expect(userService.findOne).toHaveBeenNthCalledWith(2, {
          id_password: 'pw-old-linked',
        });
      });
    });
  });

  describe('signInFirebase with a staging-project token', () => {
    // The staging Firebase project is accepted as a secondary login only. A
    // token it verified signs in as the account that already holds that exact
    // uid and nothing else: it never matches by phone, never creates an
    // account and never writes to the account it signs in.
    const STAGING_UID = 'stagingUid' + '0'.repeat(18);

    beforeEach(() => {
      const withProject = verifyFirebaseIdTokenWithProject as jest.Mock;
      withProject.mockReset();
      withProject.mockImplementation(async (token: string) => ({
        decoded: await verifyIdTokenMock(token),
        project: 'primary',
      }));
    });

    const stagingToken = (decoded: Record<string, unknown>) => {
      // The primary verifier is primed with the same token too, so a service
      // that ignores the project still reaches its lookups.
      verifyIdTokenMock.mockResolvedValue(decoded);
      (verifyFirebaseIdTokenWithProject as jest.Mock).mockResolvedValueOnce({
        decoded,
        project: 'secondary',
      });
    };

    it('signInFirebase > given a staging token whose uid is already the account uid > then signs in without writing to the account', async () => {
      const victim = makeUser({ id_firebase: STAGING_UID });
      const { service, userService, accountRegistration } = makeService({
        userService: { findOne: jest.fn().mockResolvedValue(victim) },
      });
      const warn = jest
        .spyOn((service as any).logger, 'warn')
        .mockImplementation(() => undefined);
      stagingToken({
        uid: STAGING_UID,
        firebase: { sign_in_provider: 'phone' },
      });

      const result = await service.signInFirebase('id-token', {
        country: 'TH',
      } as any);

      expect(result).toMatchObject({
        auth_flow: 'login',
        is_new_user: false,
        token: 'signed.jwt.token',
      });
      expect(userService.update).not.toHaveBeenCalled();
      expect(userService.claimVerifiedPhone).not.toHaveBeenCalled();
      expect(accountRegistration.registerVerified).not.toHaveBeenCalled();
      expect(warn).toHaveBeenCalledWith(
        `firebase_secondary_login path=sign_in outcome=allowed reason=- provider=phone user=${USER_ID}`,
      );
    });

    it('signInFirebase > given a staging token that matches an account only by verified phone > then refuses it and signs nothing in', async () => {
      const victim = makeUser({
        id_firebase: 'fb-uid-1',
        mobile: '+66812345678',
      });
      const findOne = jest.fn(async (query: Record<string, unknown>) =>
        'verified_phone_e164' in query || 'mobile' in query ? victim : null,
      );
      const { service, userService, jwtService } = makeService({
        userService: { findOne },
      });
      const warn = jest
        .spyOn((service as any).logger, 'warn')
        .mockImplementation(() => undefined);
      stagingToken({
        uid: STAGING_UID,
        phone_number: '+66812345678',
        firebase: { sign_in_provider: 'phone' },
      });

      await expect(
        service.signInFirebase('id-token', { country: 'TH' } as any, {
          allowPhoneRegistration: true,
        }),
      ).rejects.toMatchObject({
        response: expect.objectContaining({ code: 'APP_UPDATE_REQUIRED' }),
      });

      expect(userService.update).not.toHaveBeenCalled();
      expect(jwtService.sign).not.toHaveBeenCalled();
      expect(warn).toHaveBeenCalledWith(
        'firebase_secondary_login path=sign_in outcome=refused reason=unlinked provider=phone user=-',
      );
      const logged = warn.mock.calls.map((call) => String(call[0])).join('\n');
      expect(logged).not.toContain('+66812345678');
      expect(logged).not.toContain(STAGING_UID);
    });

    it('signInFirebase > given a staging phone token whose number is not the verified phone of its account > then refuses it and never looks up a holder by phone (#2816)', async () => {
      const victim = makeUser({ id_firebase: STAGING_UID, provider: 'phone' });
      const holder = makeUser({
        _id: { toString: () => '507f191e810c19729de860eb' },
        id_firebase: 'holder-uid',
        provider: 'phone',
      });
      const findOne = jest.fn(async (query: Record<string, unknown>) => {
        if (query.id_firebase === STAGING_UID) {
          return { ...victim, verified_phone_e164: '+66899999999' };
        }
        if (query.verified_phone_e164 === '+66812345678') {
          return { ...holder, verified_phone_e164: '+66812345678' };
        }
        return null;
      });
      const { service, userService, jwtService } = makeService({
        userService: { findOne },
      });
      jest
        .spyOn((service as any).logger, 'warn')
        .mockImplementation(() => undefined);
      stagingToken({
        uid: STAGING_UID,
        phone_number: '+66812345678',
        firebase: { sign_in_provider: 'phone' },
      });

      await expect(
        service.signInFirebase('id-token', { country: 'TH' } as any, {
          allowPhoneRegistration: true,
        }),
      ).rejects.toMatchObject({
        response: expect.objectContaining({ code: 'PHONE_LINK_REQUIRED' }),
      });

      expect(findOne).not.toHaveBeenCalledWith(
        expect.objectContaining({ verified_phone_e164: expect.anything() }),
      );
      expect(jwtService.sign).not.toHaveBeenCalled();
      expect(userService.update).not.toHaveBeenCalled();
    });

    it('signInFirebase > given a staging google token whose verified email matches an account > then refuses it', async () => {
      const victim = makeUser({
        id_firebase: 'fb-uid-1',
        email: 'member@gogocash.co',
        email_verified: true,
      });
      const findOne = jest.fn(async (query: Record<string, unknown>) =>
        'email' in query ? victim : null,
      );
      const accountRegistration = {
        registerVerified: jest.fn().mockResolvedValue({
          user: makeUser({ id_firebase: STAGING_UID }),
          created: true,
        }),
      };
      const { service, userService } = makeService({
        userService: { findOne },
        accountRegistration,
      });
      stagingToken({
        uid: STAGING_UID,
        email: 'member@gogocash.co',
        email_verified: true,
        firebase: { sign_in_provider: 'google.com' },
      });

      await expect(
        service.signInFirebase('id-token', {
          country: 'TH',
          age_attested: true,
        } as any),
      ).rejects.toMatchObject({
        response: expect.objectContaining({ code: 'APP_UPDATE_REQUIRED' }),
      });

      expect(userService.update).not.toHaveBeenCalled();
      expect(accountRegistration.registerVerified).not.toHaveBeenCalled();
    });

    it('signInFirebase > given a staging token with no matching account on the register path > then refuses it and creates nothing', async () => {
      const accountRegistration = {
        registerVerified: jest.fn().mockResolvedValue({
          user: makeUser({ id_firebase: STAGING_UID }),
          created: true,
        }),
      };
      const { service, userService } = makeService({
        userService: { findOne: jest.fn().mockResolvedValue(null) },
        accountRegistration,
      });
      stagingToken({
        uid: STAGING_UID,
        phone_number: '+66812345678',
        firebase: { sign_in_provider: 'phone' },
      });

      await expect(
        service.signInFirebase(
          'id-token',
          { country: 'TH', age_attested: true } as any,
          { allowPhoneRegistration: true, allowPasswordRegistration: true },
        ),
      ).rejects.toMatchObject({
        response: expect.objectContaining({ code: 'APP_UPDATE_REQUIRED' }),
      });

      expect(accountRegistration.registerVerified).not.toHaveBeenCalled();
      expect(userService.createFromFirebase).not.toHaveBeenCalled();
    });

    it.each([
      ['email_victim@x.com'],
      ['telegram_123456'],
      ['minipay:0xabc'],
      ['line_U123'],
      ['deleted:abc'],
      ['a'.repeat(29)],
    ])(
      'signInFirebase > given a staging token with the made-up uid %s that an account holds > then refuses it before any lookup',
      async (uid) => {
        const victim = makeUser({ id_firebase: uid });
        const { service, userService } = makeService({
          userService: { findOne: jest.fn().mockResolvedValue(victim) },
        });
        stagingToken({ uid, firebase: { sign_in_provider: 'google.com' } });

        await expect(
          service.signInFirebase('id-token', { country: 'TH' } as any),
        ).rejects.toMatchObject({
          response: expect.objectContaining({ code: 'APP_UPDATE_REQUIRED' }),
        });

        expect(userService.findOne).not.toHaveBeenCalled();
        expect(userService.update).not.toHaveBeenCalled();
      },
    );
  });

  describe('verifyPhone', () => {
    it('given a verified Thai phone > stores one canonical E.164 identity', async () => {
      const currentUser = makeUser({ mobile: '' });
      const updatedUser = makeUser({ mobile: '+66812345678' });
      const { service, userService } = makeService({
        userService: {
          findOne: jest
            .fn()
            .mockResolvedValueOnce(currentUser)
            .mockResolvedValueOnce(null)
            .mockResolvedValueOnce(null)
            .mockResolvedValueOnce(null),
          claimVerifiedPhone: jest.fn().mockResolvedValue(updatedUser),
        },
      });
      verifyIdTokenMock.mockResolvedValue({
        uid: 'phone-uid',
        phone_number: '+66812345678',
        firebase: { sign_in_provider: 'phone' },
        // #2816: a link needs a sign-in from the last 5 minutes.
        auth_time: Math.floor(Date.now() / 1000) - 10,
      });

      await expect(
        service.verifyPhone('phone-token', USER_ID),
      ).resolves.toEqual({ uid: 'phone-uid', user: updatedUser });
      // #2803 — the check made a Firebase login of its own. Its id is kept so
      // account erasure can remove it from Google.
      expect(userService.claimVerifiedPhone).toHaveBeenCalledWith(
        currentUser._id,
        '+66812345678',
        'phone-uid',
      );
    });

    it('given the account signed up with this same phone login > then its id is not kept a second time', async () => {
      const currentUser = makeUser({ id_firebase: 'phone-uid', mobile: '' });
      const { service, userService } = makeService({
        userService: {
          findOne: jest
            .fn()
            .mockResolvedValueOnce(currentUser)
            .mockResolvedValue(null),
          claimVerifiedPhone: jest.fn().mockResolvedValue(currentUser),
        },
      });
      verifyIdTokenMock.mockResolvedValue({
        uid: 'phone-uid',
        phone_number: '+66812345678',
        firebase: { sign_in_provider: 'phone' },
        // #2816: a link needs a sign-in from the last 5 minutes.
        auth_time: Math.floor(Date.now() / 1000) - 10,
      });

      await service.verifyPhone('phone-token', USER_ID);

      expect(userService.claimVerifiedPhone).toHaveBeenCalledWith(
        currentUser._id,
        '+66812345678',
        undefined,
      );
    });

    it('given the canonical or legacy phone belongs to another account > refuses the link', async () => {
      const currentUser = makeUser({ mobile: '' });
      const otherUser = makeUser({
        _id: { toString: () => REF_ID },
        mobile: '0812345678',
      });
      const { service, userService } = makeService({
        userService: {
          findOne: jest
            .fn()
            .mockResolvedValueOnce(currentUser)
            .mockResolvedValueOnce(null)
            .mockResolvedValueOnce(null)
            .mockResolvedValueOnce(otherUser),
        },
      });
      verifyIdTokenMock.mockResolvedValue({
        uid: 'phone-uid',
        phone_number: '+66812345678',
        firebase: { sign_in_provider: 'phone' },
        // #2816: a link needs a sign-in from the last 5 minutes.
        auth_time: Math.floor(Date.now() / 1000) - 10,
      });

      await expect(
        service.verifyPhone('phone-token', USER_ID),
      ).rejects.toBeInstanceOf(ConflictException);
      expect(userService.claimVerifiedPhone).not.toHaveBeenCalled();
    });

    it('given a non-phone identity token > refuses to link it as a phone', async () => {
      const { service } = makeService({
        userService: { findOne: jest.fn().mockResolvedValue(makeUser()) },
      });
      verifyIdTokenMock.mockResolvedValue({
        uid: 'google-uid',
        email: 'member@gogocash.co',
        firebase: { sign_in_provider: 'google.com' },
      });

      await expect(
        service.verifyPhone('google-token', USER_ID),
      ).rejects.toBeInstanceOf(BadRequestException);
    });

    it('given an invalid or expired verification token > requests a fresh code', async () => {
      const { service, userService } = makeService();
      verifyIdTokenMock.mockRejectedValue(new Error('provider token details'));

      await expect(
        service.verifyPhone('expired-token', USER_ID),
      ).rejects.toThrow(
        'Your phone verification expired. Request a new code and try again.',
      );
      expect(userService.findOne).not.toHaveBeenCalled();
      expect(userService.update).not.toHaveBeenCalled();
    });

    // #2816 review round 1 F1: POST /auth/firebase binds a phone login and its
    // number to the signed-in account. Firebase keeps one login per number, and
    // a member who once held the number can keep a session for its login and
    // mint tokens with no SMS (auth_time stays at the old sign-in). Linking
    // such a token to any account they control would make that account the
    // number's holder, so the number's next holder, whose SMS sign-in returns
    // the same login, would land in it. A link therefore needs a sign-in made
    // in the last 5 minutes, checked before any read, proof or write.
    const FRESH_PHONE_CODE_RESPONSE = {
      code: 'FRESH_PHONE_CODE_REQUIRED',
      message:
        'Your phone verification expired. Request a new code and try again.',
    };

    function makePhoneLink(
      currentUser: MockUser & { verified_phone_e164?: string },
    ) {
      const reauthProofs = {
        issue: jest.fn(),
        consume: jest.fn().mockResolvedValue({ ok: true }),
      };
      const made = makeService({
        userService: {
          findOne: jest.fn(async (query: Record<string, unknown>) =>
            query._id ? currentUser : null,
          ),
          claimVerifiedPhone: jest.fn().mockResolvedValue(currentUser),
        },
        reauthProofs,
      });
      jest
        .spyOn((made.service as any).logger, 'warn')
        .mockImplementation(() => undefined);
      const link = (reauthProof?: string) =>
        made.service.verifyPhone('phone-token', USER_ID, reauthProof).then(
          () => null,
          (rejection: unknown) => rejection,
        );
      return { ...made, reauthProofs, link };
    }

    function expectFreshCodeRefusal(error: unknown) {
      expect(error).toBeInstanceOf(BadRequestException);
      expect((error as BadRequestException).getStatus()).toBe(400);
      expect((error as BadRequestException).getResponse()).toEqual(
        FRESH_PHONE_CODE_RESPONSE,
      );
    }

    it('given the previous holder of a recycled number posts its year-old phone login for a Google account > then refuses it with FRESH_PHONE_CODE_REQUIRED before any read or write (#2816)', async () => {
      const googleAccount = makeUser({
        id_firebase: 'google-uid-x',
        provider: 'google.com',
        mobile: '',
      });
      const { link, userService, reauthProofs } = makePhoneLink(googleAccount);
      verifyIdTokenMock.mockResolvedValue({
        uid: 'recycled-phone-login',
        phone_number: '+66812345678',
        firebase: { sign_in_provider: 'phone' },
        auth_time: Math.floor(Date.now() / 1000) - 365 * 24 * 60 * 60,
      });

      expectFreshCodeRefusal(await link());
      expect(userService.findOne).not.toHaveBeenCalled();
      expect(userService.claimVerifiedPhone).not.toHaveBeenCalled();
      expect(userService.update).not.toHaveBeenCalled();
      expect(reauthProofs.consume).not.toHaveBeenCalled();
    });

    it('given a phone change whose new-number sign-in was made 6 minutes ago > then refuses it and does not spend the current-number proof (#2816)', async () => {
      const member = {
        ...makeUser({ mobile: '+66899999999' }),
        verified_phone_e164: '+66899999999',
      };
      const { link, userService, reauthProofs } = makePhoneLink(member);
      verifyIdTokenMock.mockResolvedValue({
        uid: 'phone-uid',
        phone_number: '+66812345678',
        firebase: { sign_in_provider: 'phone' },
        auth_time: Math.floor(Date.now() / 1000) - 6 * 60,
      });

      expectFreshCodeRefusal(await link('p'.repeat(43)));
      expect(reauthProofs.consume).not.toHaveBeenCalled();
      expect(userService.claimVerifiedPhone).not.toHaveBeenCalled();
    });

    it('given a first phone while ADD_SIGN_IN_STEP_UP_ENABLED=1 and a sign-in made 6 minutes ago > then refuses it and does not spend the phone_add proof (#2816)', async () => {
      const previous = process.env[ADD_SIGN_IN_STEP_UP_ENABLED_ENV];
      process.env[ADD_SIGN_IN_STEP_UP_ENABLED_ENV] = '1';
      try {
        const { link, userService, reauthProofs } = makePhoneLink(
          makeUser({ mobile: '' }),
        );
        verifyIdTokenMock.mockResolvedValue({
          uid: 'phone-uid',
          phone_number: '+66812345678',
          firebase: { sign_in_provider: 'phone' },
          auth_time: Math.floor(Date.now() / 1000) - 6 * 60,
        });

        expectFreshCodeRefusal(await link('p'.repeat(43)));
        expect(reauthProofs.consume).not.toHaveBeenCalled();
        expect(userService.claimVerifiedPhone).not.toHaveBeenCalled();
      } finally {
        if (previous === undefined) {
          delete process.env[ADD_SIGN_IN_STEP_UP_ENABLED_ENV];
        } else {
          process.env[ADD_SIGN_IN_STEP_UP_ENABLED_ENV] = previous;
        }
      }
    });

    it('given a phone link with a missing, null, NaN or string auth_time > then refuses it with FRESH_PHONE_CODE_REQUIRED and links nothing (#2816)', async () => {
      const { link, userService, reauthProofs } = makePhoneLink(
        makeUser({ mobile: '' }),
      );
      const freshSeconds = Math.floor(Date.now() / 1000) - 30;
      const unreadable: Array<{ auth_time?: unknown }> = [
        {},
        { auth_time: undefined },
        { auth_time: null },
        { auth_time: Number.NaN },
        { auth_time: String(freshSeconds) },
      ];
      for (const authTime of unreadable) {
        verifyIdTokenMock.mockResolvedValueOnce({
          uid: 'phone-uid',
          phone_number: '+66812345678',
          firebase: { sign_in_provider: 'phone' },
          ...authTime,
        });

        expectFreshCodeRefusal(await link());
      }
      expect(userService.findOne).not.toHaveBeenCalled();
      expect(userService.claimVerifiedPhone).not.toHaveBeenCalled();
      expect(reauthProofs.consume).not.toHaveBeenCalled();
    });

    it('given a phone link whose sign-in was made 4 minutes ago > then links it (#2816)', async () => {
      const member = makeUser({ mobile: '' });
      const { link, userService } = makePhoneLink(member);
      verifyIdTokenMock.mockResolvedValue({
        uid: 'phone-uid',
        phone_number: '+66812345678',
        firebase: { sign_in_provider: 'phone' },
        auth_time: Math.floor(Date.now() / 1000) - 4 * 60,
      });

      expect(await link()).toBeNull();
      expect(userService.claimVerifiedPhone).toHaveBeenCalledWith(
        member._id,
        '+66812345678',
        'phone-uid',
      );
    });
  });

  describe('linkEmailPassword', () => {
    // #5726 slice 5.6: the welcome email is sent only when THIS link is what
    // verified the address. A member whose email was verified long ago (Google,
    // an earlier code) who now adds a password must not get a "welcome", so the
    // service says whether the account's address was verified before the link.
    describe('whether the link newly verified the email (the welcome email)', () => {
      async function link(current: ReturnType<typeof makeUser>) {
        const { service, jwtService } = makeService({
          userService: {
            findOne: jest.fn().mockResolvedValue(current),
            claimVerifiedEmail: jest.fn().mockResolvedValue({
              ...current,
              email: 'member@gogocash.co',
              email_verified: true,
            }),
          },
        });
        jwtService.verify.mockReturnValue({
          type: 'otp_verified',
          email: 'member@gogocash.co',
        });
        verifyIdTokenMock.mockResolvedValue({
          uid: 'password-uid',
          email: 'member@gogocash.co',
          firebase: { sign_in_provider: 'password' },
        });
        return service.linkEmailPassword('fb-token', USER_ID, 'otp-token');
      }

      it('given an account with no email > then the answer says the link newly verified it', async () => {
        const answer = await link(
          makeUser({ email: '', email_verified: false, provider: 'line' }),
        );

        expect(answer.email_newly_verified).toBe(true);
      });

      it('given the same address already on the account but not verified > then it still counts as newly verified', async () => {
        const answer = await link(
          makeUser({
            email: 'member@gogocash.co',
            email_verified: false,
            provider: 'line',
          }),
        );

        expect(answer.email_newly_verified).toBe(true);
      });

      it('given the same address already verified > then the answer says it was not newly verified', async () => {
        const answer = await link(
          makeUser({
            email: 'member@gogocash.co',
            email_verified: true,
            provider: 'google.com',
          }),
        );

        expect(answer.email_newly_verified).toBe(false);
        // Still the same answer as before for everything else.
        expect(answer).toMatchObject({ uid: 'password-uid' });
      });
    });

    it('given a verified email and password credential > claims the email and keeps the LINE identity', async () => {
      const currentUser = makeUser({
        id_firebase: 'line_U123',
        email: '',
        email_verified: false,
        provider: 'line',
      });
      const updatedUser = makeUser({
        id_firebase: 'line_U123',
        email: 'member@gogocash.co',
        email_verified: true,
        provider: 'line',
      });
      const { service, userService, jwtService } = makeService({
        userService: {
          findOne: jest.fn().mockResolvedValue(currentUser),
          claimVerifiedEmail: jest.fn().mockResolvedValue(updatedUser),
        },
      });
      jwtService.verify.mockReturnValue({
        type: 'otp_verified',
        email: 'Member@GoGoCash.co',
      });
      verifyIdTokenMock.mockResolvedValue({
        uid: 'password-uid',
        email: 'member@gogocash.co',
        firebase: { sign_in_provider: 'password' },
      });

      await expect(
        service.linkEmailPassword('fb-token', USER_ID, 'otp-token'),
      ).resolves.toMatchObject({
        uid: 'password-uid',
        user: updatedUser,
      });
      expect(userService.claimVerifiedEmail).toHaveBeenCalledWith(
        currentUser._id,
        'member@gogocash.co',
        'password-uid',
      );
      expect(
        userService.firebaseLoginHeldByAnotherAccount,
      ).toHaveBeenCalledWith(
        currentUser._id,
        'password-uid',
        FIREBASE_LOGIN_FIELDS,
      );
      expect(userService.update).not.toHaveBeenCalled();
    });

    // Sign-in matches id_firebase first, so the account whose main login this
    // is owns it; a stale Google/Facebook link elsewhere cannot block it.
    it('given the password uid is already the main login of this account > then other link fields are skipped', async () => {
      const currentUser = makeUser({
        id_firebase: 'password-uid',
        email: '',
        email_verified: false,
        provider: 'google.com',
      });
      const { service, userService, jwtService } = makeService({
        userService: {
          findOne: jest.fn().mockResolvedValue(currentUser),
          claimVerifiedEmail: jest.fn().mockResolvedValue(currentUser),
        },
      });
      jwtService.verify.mockReturnValue({
        type: 'otp_verified',
        email: 'member@gogocash.co',
      });
      verifyIdTokenMock.mockResolvedValue({
        uid: 'password-uid',
        email: 'member@gogocash.co',
        firebase: { sign_in_provider: 'password' },
      });

      await expect(
        service.linkEmailPassword('fb-token', USER_ID, 'otp-token'),
      ).resolves.toMatchObject({ uid: 'password-uid' });
      expect(
        userService.firebaseLoginHeldByAnotherAccount,
      ).toHaveBeenCalledWith(currentUser._id, 'password-uid', [
        'id_firebase',
        'id_password',
      ]);
    });

    /**
     * #2804 — the password uid can already be another account's main login,
     * its email-password login, or its Google/Facebook link (one Firebase
     * login can carry a password and a social provider). Checking only
     * `id_firebase` and `id_password` missed the last two.
     */
    it('given a password uid that another account already signs in with > then refuses before claiming', async () => {
      const currentUser = makeUser({
        id_firebase: 'line_U123',
        email: '',
        provider: 'line',
      });
      const { service, userService, jwtService } = makeService({
        userService: {
          findOne: jest.fn().mockResolvedValue(currentUser),
          firebaseLoginHeldByAnotherAccount: jest.fn().mockResolvedValue(true),
        },
      });
      jwtService.verify.mockReturnValue({
        type: 'otp_verified',
        email: 'member@gogocash.co',
      });
      verifyIdTokenMock.mockResolvedValue({
        uid: 'password-uid',
        email: 'member@gogocash.co',
        firebase: { sign_in_provider: 'password' },
      });

      await expect(
        service.linkEmailPassword('fb-token', USER_ID, 'otp-token'),
      ).rejects.toEqual(
        expect.objectContaining({
          constructor: ConflictException,
          message:
            'This email is already linked to another account. Sign in with that account or use a different email.',
        }),
      );
      expect(
        userService.firebaseLoginHeldByAnotherAccount,
      ).toHaveBeenCalledWith(
        currentUser._id,
        'password-uid',
        FIREBASE_LOGIN_FIELDS,
      );
      expect(userService.claimVerifiedEmail).not.toHaveBeenCalled();
    });

    it('given who else signs in with the password uid cannot be checked > then fails without claiming', async () => {
      const currentUser = makeUser({
        id_firebase: 'line_U123',
        email: '',
        provider: 'line',
      });
      const { service, userService, jwtService } = makeService({
        userService: {
          findOne: jest.fn().mockResolvedValue(currentUser),
          firebaseLoginHeldByAnotherAccount: jest
            .fn()
            .mockRejectedValue(new Error('mongo timeout')),
        },
      });
      jwtService.verify.mockReturnValue({
        type: 'otp_verified',
        email: 'member@gogocash.co',
      });
      verifyIdTokenMock.mockResolvedValue({
        uid: 'password-uid',
        email: 'member@gogocash.co',
        firebase: { sign_in_provider: 'password' },
      });

      await expect(
        service.linkEmailPassword('fb-token', USER_ID, 'otp-token'),
      ).rejects.toThrow('mongo timeout');
      expect(userService.claimVerifiedEmail).not.toHaveBeenCalled();
    });

    it('given a password for a different email than the OTP > refuses before claiming', async () => {
      const { service, userService, jwtService } = makeService();
      jwtService.verify.mockReturnValue({
        type: 'otp_verified',
        email: 'member@gogocash.co',
      });
      verifyIdTokenMock.mockResolvedValue({
        uid: 'password-uid',
        email: 'other@gogocash.co',
        firebase: { sign_in_provider: 'password' },
      });

      await expect(
        service.linkEmailPassword('fb-token', USER_ID, 'otp-token'),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(userService.findOne).not.toHaveBeenCalled();
      expect(userService.claimVerifiedEmail).not.toHaveBeenCalled();
    });
  });

  describe('signInLine', () => {
    const payload = {
      id_line: 'U123456789',
      username: 'LINE Member',
      country: 'TH',
    } as any;

    it('given no access token > returns a safe session error before user access', async () => {
      const { service, userService } = makeService();

      await expect(service.signInLine(payload)).rejects.toBeInstanceOf(
        UnauthorizedException,
      );
      expect(userService.findOne).not.toHaveBeenCalled();
    });

    it('given LINE rejects an expired token > returns an actionable 401', async () => {
      const { service } = makeService();
      (axios.get as jest.Mock).mockRejectedValueOnce({
        response: { status: 401 },
      });

      await expect(service.signInLine(payload, 'expired')).rejects.toThrow(
        'Your LINE sign-in session expired. Start LINE sign-in again.',
      );
    });

    it('given LINE is unavailable > returns a retryable provider failure', async () => {
      const { service } = makeService();
      (axios.get as jest.Mock).mockRejectedValueOnce(new Error('network down'));

      await expect(service.signInLine(payload, 'token')).rejects.toBeInstanceOf(
        BadGatewayException,
      );
    });

    it('given LINE stalls > both LINE calls are bounded by a timeout', async () => {
      // axios has no default timeout: a hung LINE endpoint held the sign-in
      // request open indefinitely instead of failing retryably.
      const { service } = makeService();
      (axios.get as jest.Mock)
        .mockResolvedValueOnce({ data: { client_id: 'channel' } })
        .mockRejectedValueOnce(
          Object.assign(new Error('timeout of 10000ms exceeded'), {
            code: 'ECONNABORTED',
          }),
        );

      await expect(service.signInLine(payload, 'token')).rejects.toBeInstanceOf(
        BadGatewayException,
      );
      const calls = (axios.get as jest.Mock).mock.calls;
      expect(calls).toHaveLength(2);
      for (const [, config] of calls) {
        expect(config?.timeout).toBeGreaterThan(0);
      }
    });

    it('given the expected LINE channel is not configured > fails closed before profile or user access', async () => {
      const { service, userService } = makeService({
        config: { 'env.LINE_CHANNEL_ID': '' },
      });
      (axios.get as jest.Mock).mockResolvedValueOnce({
        data: { client_id: 'channel' },
      });

      await expect(service.signInLine(payload, 'token')).rejects.toBeInstanceOf(
        ServiceUnavailableException,
      );
      expect(axios.get).toHaveBeenCalledTimes(1);
      expect(userService.findOne).not.toHaveBeenCalled();
    });

    it('given a valid token issued for another LINE channel > refuses it before profile or user access', async () => {
      const { service, userService } = makeService();
      (axios.get as jest.Mock).mockResolvedValueOnce({
        data: { client_id: 'attacker-channel' },
      });

      await expect(service.signInLine(payload, 'token')).rejects.toBeInstanceOf(
        UnauthorizedException,
      );
      expect(axios.get).toHaveBeenCalledTimes(1);
      expect(userService.findOne).not.toHaveBeenCalled();
    });

    it('given a native Android LINE Login token > accepts it alongside the mini-app channel', async () => {
      const existing = makeUser({ id_line: payload.id_line });
      const updated = makeUser({ id_line: payload.id_line });
      const { service, userService } = makeService({
        config: {
          'env.LINE_CHANNEL_ID': '2008237918',
          'env.LINE_NATIVE_CHANNEL_ID': '2009098578',
        },
        userService: {
          findOne: jest.fn().mockResolvedValue(existing),
          update: jest.fn().mockResolvedValue(updated),
        },
      });
      (axios.get as jest.Mock)
        .mockResolvedValueOnce({ data: { client_id: '2009098578' } })
        .mockResolvedValueOnce({ data: { userId: payload.id_line } });

      await expect(service.signInLine(payload, 'token')).resolves.toMatchObject(
        {
          is_new_user: false,
          auth_flow: 'login',
        },
      );
      expect(userService.findOne).toHaveBeenCalled();
    });

    it('given a mini-app LIFF token > still accepts it when native channel is also configured', async () => {
      const existing = makeUser({ id_line: payload.id_line });
      const updated = makeUser({ id_line: payload.id_line });
      const { service, userService } = makeService({
        config: {
          'env.LINE_CHANNEL_ID': '2008237918',
          'env.LINE_NATIVE_CHANNEL_ID': '2009098578',
        },
        userService: {
          findOne: jest.fn().mockResolvedValue(existing),
          update: jest.fn().mockResolvedValue(updated),
        },
      });
      (axios.get as jest.Mock)
        .mockResolvedValueOnce({ data: { client_id: '2008237918' } })
        .mockResolvedValueOnce({ data: { userId: payload.id_line } });

      await expect(service.signInLine(payload, 'token')).resolves.toMatchObject(
        {
          is_new_user: false,
          auth_flow: 'login',
        },
      );
      expect(userService.findOne).toHaveBeenCalled();
    });

    it('given the verified profile does not match the claimed LINE user > refuses the identity', async () => {
      const { service } = makeService();
      (axios.get as jest.Mock)
        .mockResolvedValueOnce({ data: { client_id: 'channel' } })
        .mockResolvedValueOnce({ data: { userId: 'U-other' } });

      await expect(service.signInLine(payload, 'token')).rejects.toBeInstanceOf(
        UnauthorizedException,
      );
    });

    it('given the LINE account is disabled > does not mutate it or issue a token', async () => {
      const disabled = makeUser({ disabled: true, id_line: payload.id_line });
      const { service, userService, jwtService } = makeService({
        userService: { findOne: jest.fn().mockResolvedValue(disabled) },
      });
      (axios.get as jest.Mock)
        .mockResolvedValueOnce({ data: { client_id: 'channel' } })
        .mockResolvedValueOnce({ data: { userId: payload.id_line } });

      await expect(service.signInLine(payload, 'token')).rejects.toBeInstanceOf(
        ForbiddenException,
      );
      expect(userService.update).not.toHaveBeenCalled();
      expect(jwtService.sign).not.toHaveBeenCalled();
    });

    it('given email linking lacks its OTP token > preserves the specific 400 error', async () => {
      const { service } = makeService();
      (axios.get as jest.Mock)
        .mockResolvedValueOnce({ data: { client_id: 'channel' } })
        .mockResolvedValueOnce({ data: { userId: payload.id_line } });

      await expect(
        service.signInLine(
          { ...payload, email: 'member@gogocash.co' },
          'token',
        ),
      ).rejects.toBeInstanceOf(BadRequestException);
    });

    it('given account persistence fails > returns a safe system error', async () => {
      const existing = makeUser({ id_line: payload.id_line });
      const { service } = makeService({
        userService: {
          findOne: jest.fn().mockResolvedValue(existing),
          update: jest.fn().mockRejectedValue(new Error('mongo host details')),
        },
      });
      (axios.get as jest.Mock)
        .mockResolvedValueOnce({ data: { client_id: 'channel' } })
        .mockResolvedValueOnce({ data: { userId: payload.id_line } });

      await expect(service.signInLine(payload, 'token')).rejects.toBeInstanceOf(
        InternalServerErrorException,
      );
    });

    it('given a valid token for an existing account > returns a backend session', async () => {
      const existing = makeUser({ id_line: payload.id_line });
      const updated = makeUser({ id_line: payload.id_line });
      const { service } = makeService({
        userService: {
          findOne: jest.fn().mockResolvedValue(existing),
          update: jest.fn().mockResolvedValue(updated),
        },
      });
      (axios.get as jest.Mock)
        .mockResolvedValueOnce({ data: { client_id: 'channel' } })
        .mockResolvedValueOnce({ data: { userId: payload.id_line } });

      await expect(service.signInLine(payload, 'token')).resolves.toEqual({
        user: updated,
        token: 'signed.jwt.token',
        refresh_token: 'signed.refresh.token',
        // Every other provider returns these; LINE did not, so the caller could
        // not tell a returning member from a brand-new registration. The
        // security.new_sign_in alert needs exactly that distinction, and
        // mobileSessionFields already expects both keys on the session envelope.
        is_new_user: false,
        auth_flow: 'login',
      });
    });

    it('signInLine > given a new identity without age_attested > then it rejects', async () => {
      const { service, userService } = makeService({
        userService: { findOne: jest.fn().mockResolvedValue(null) },
      });
      (axios.get as jest.Mock)
        .mockResolvedValueOnce({ data: { client_id: 'channel' } })
        .mockResolvedValueOnce({ data: { userId: payload.id_line } });

      await expect(service.signInLine(payload, 'token')).rejects.toMatchObject({
        response: expect.objectContaining({ code: 'AGE_ATTESTATION_REQUIRED' }),
      });
      expect(userService.createFromFirebase).not.toHaveBeenCalled();
    });

    it('given task-v2 and a verified new LINE identity > uses the central transaction only', async () => {
      process.env.QUEST_TASK_V2_ENABLED = 'true';
      const created = makeUser({
        id_firebase: `line_${payload.id_line}`,
        id_line: payload.id_line,
      });
      const accountRegistration = {
        registerVerified: jest.fn().mockResolvedValue({
          user: created,
          created: true,
        }),
      };
      const { service, userService } = makeService({
        userService: { findOne: jest.fn().mockResolvedValue(null) },
        accountRegistration,
      });
      (axios.get as jest.Mock)
        .mockResolvedValueOnce({ data: { client_id: 'channel' } })
        .mockResolvedValueOnce({ data: { userId: payload.id_line } });

      await expect(
        service.signInLine({ ...payload, age_attested: true }, 'token'),
      ).resolves.toEqual({
        user: created,
        token: 'signed.jwt.token',
        refresh_token: 'signed.refresh.token',
        // A fresh LINE registration. security.new_sign_in must NOT fire here —
        // the member is looking at the screen that created the account.
        is_new_user: true,
        auth_flow: 'register',
      });
      expect(accountRegistration.registerVerified).toHaveBeenCalledWith(
        expect.objectContaining({
          source: 'line',
          user: expect.objectContaining({
            id_firebase: `line_${payload.id_line}`,
            age_attested_at: expect.any(Date),
            terms_version_accepted: '2.2',
          }),
        }),
      );
      expect(userService.createFromFirebase).not.toHaveBeenCalled();
    });

    it('given a new LINE identity whose verified LINE profile has a picture > persists it as avatar_url on the created user', async () => {
      const created = makeUser({
        id_firebase: `line_${payload.id_line}`,
        id_line: payload.id_line,
        avatar_url: 'https://profile.line-scdn.net/avatar.png',
      });
      const accountRegistration = {
        registerVerified: jest.fn().mockResolvedValue({
          user: created,
          created: true,
        }),
      };
      const { service, userService } = makeService({
        userService: { findOne: jest.fn().mockResolvedValue(null) },
        accountRegistration,
      });
      (axios.get as jest.Mock)
        .mockResolvedValueOnce({ data: { client_id: 'channel' } })
        .mockResolvedValueOnce({
          data: {
            userId: payload.id_line,
            pictureUrl: 'https://profile.line-scdn.net/avatar.png',
          },
        });

      await expect(
        service.signInLine(
          {
            ...payload,
            age_attested: true,
          },
          'token',
        ),
      ).resolves.toEqual({
        user: created,
        token: 'signed.jwt.token',
        refresh_token: 'signed.refresh.token',
        is_new_user: true,
        auth_flow: 'register',
      });
      expect(accountRegistration.registerVerified).toHaveBeenCalledWith(
        expect.objectContaining({
          user: expect.objectContaining({
            avatar_url: 'https://profile.line-scdn.net/avatar.png',
          }),
        }),
      );
      expect(userService.createFromFirebase).not.toHaveBeenCalled();
    });

    it('given a new LINE identity whose request body carries a picture_url > ignores it so a client cannot point avatar_url at stored media', async () => {
      const accountRegistration = {
        registerVerified: jest.fn().mockResolvedValue({
          user: makeUser({ id_line: payload.id_line }),
          created: true,
        }),
      };
      const { service } = makeService({
        userService: { findOne: jest.fn().mockResolvedValue(null) },
        accountRegistration,
      });
      (axios.get as jest.Mock)
        .mockResolvedValueOnce({ data: { client_id: 'channel' } })
        .mockResolvedValueOnce({ data: { userId: payload.id_line } });

      await service.signInLine(
        {
          ...payload,
          age_attested: true,
          picture_url:
            'https://media.gogocash.co/withdraw-slips/1700000000000-slip.png',
        },
        'token',
      );

      const registered = accountRegistration.registerVerified.mock.calls[0][0]
        .user as Record<string, unknown>;
      expect(registered).not.toHaveProperty('avatar_url');
    });

    it('given a verified LINE profile picture outside the LINE image host > drops it', async () => {
      const accountRegistration = {
        registerVerified: jest.fn().mockResolvedValue({
          user: makeUser({ id_line: payload.id_line }),
          created: true,
        }),
      };
      const { service } = makeService({
        userService: { findOne: jest.fn().mockResolvedValue(null) },
        accountRegistration,
      });
      (axios.get as jest.Mock)
        .mockResolvedValueOnce({ data: { client_id: 'channel' } })
        .mockResolvedValueOnce({
          data: {
            userId: payload.id_line,
            pictureUrl: 'http://profile.line-scdn.net/avatar.png',
          },
        });

      await service.signInLine({ ...payload, age_attested: true }, 'token');

      const registered = accountRegistration.registerVerified.mock.calls[0][0]
        .user as Record<string, unknown>;
      expect(registered).not.toHaveProperty('avatar_url');
    });

    it('given an existing LINE member without an avatar > links the verified profile picture and ignores the body picture_url', async () => {
      const existing = makeUser({ id_line: payload.id_line, avatar_url: '' });
      const updated = makeUser({ id_line: payload.id_line });
      const { service, userService } = makeService({
        userService: {
          findOne: jest.fn().mockResolvedValue(existing),
          update: jest.fn().mockResolvedValue(updated),
        },
      });
      (axios.get as jest.Mock)
        .mockResolvedValueOnce({ data: { client_id: 'channel' } })
        .mockResolvedValueOnce({
          data: {
            userId: payload.id_line,
            pictureUrl: 'https://profile.line-scdn.net/real.png',
          },
        });

      await service.signInLine(
        {
          ...payload,
          picture_url:
            'https://media.gogocash.co/withdraw-slips/1700000000000-slip.png',
        },
        'token',
      );

      expect(userService.update).toHaveBeenCalledWith(
        existing._id,
        expect.objectContaining({
          avatar_url: 'https://profile.line-scdn.net/real.png',
        }),
      );
    });

    it('given a legacy LINE account without a stored Firebase id > persists the synthetic session identity used by the auth guard', async () => {
      const existing = makeUser({
        id_firebase: '',
        id_line: payload.id_line,
        provider: 'line',
      });
      const updated = makeUser({
        id_firebase: `line_${payload.id_line}`,
        id_line: payload.id_line,
        provider: 'line',
      });
      const { service, userService, jwtService } = makeService({
        userService: {
          findOne: jest.fn().mockResolvedValue(existing),
          update: jest.fn().mockResolvedValue(updated),
        },
      });
      (axios.get as jest.Mock)
        .mockResolvedValueOnce({ data: { client_id: 'channel' } })
        .mockResolvedValueOnce({ data: { userId: payload.id_line } });

      await service.signInLine(payload, 'token');

      expect(userService.update).toHaveBeenCalledWith(
        existing._id,
        expect.objectContaining({ id_firebase: `line_${payload.id_line}` }),
      );
      expect(jwtService.sign).toHaveBeenCalledWith(
        expect.objectContaining({ firebaseId: `line_${payload.id_line}` }),
        expect.any(Object),
      );
    });

    // --- verified-email gate on the LINE email match -------------------------
    // The bare-email match let a LINE sign-in attach to ANY account whose email
    // string matched — including accounts whose email was pre-filled and never
    // proven. OTP proves the LINE user controls the inbox TODAY; only
    // `email_verified === true` proves the account owner ever demonstrated the
    // address is theirs. These three pin the new matching rule.
    it('signInLine > given a matching account whose email was never verified > then it refuses to attach and creates nothing', async () => {
      const victim = makeUser({
        id_firebase: 'victim-password-id',
        email: 'member@gogocash.co',
        email_verified: false,
        provider: 'password',
      });
      const { service, userService, jwtService } = makeService({
        userService: {
          findOne: jest
            .fn()
            .mockResolvedValueOnce(null) // by id_line
            .mockResolvedValueOnce(victim), // by email
        },
      });
      jwtService.verify.mockReturnValue({
        type: 'otp_verified',
        email: 'member@gogocash.co',
      });
      (axios.get as jest.Mock)
        .mockResolvedValueOnce({ data: { client_id: 'channel' } })
        .mockResolvedValueOnce({ data: { userId: payload.id_line } });

      await expect(
        service.signInLine(
          { ...payload, email: 'member@gogocash.co', age_attested: true },
          'token',
          'temp-token',
        ),
      ).rejects.toBeInstanceOf(UnauthorizedException);

      // No attach, no silent duplicate (prod's unique sparse email_1 would
      // E11000 on a duplicate insert anyway), no session.
      expect(userService.update).not.toHaveBeenCalled();
      expect(userService.createFromFirebase).not.toHaveBeenCalled();
      expect(jwtService.sign).not.toHaveBeenCalled();
    });

    it('signInLine > given a matching account with a verified email > then it attaches the LINE identity and logs in', async () => {
      const existing = makeUser({
        id_firebase: 'fb-original',
        email: 'member@gogocash.co',
        email_verified: true,
        provider: 'google.com',
      });
      const updated = makeUser({
        id_firebase: 'fb-original',
        email: 'member@gogocash.co',
        email_verified: true,
        id_line: payload.id_line,
      });
      const { service, userService, jwtService } = makeService({
        userService: {
          findOne: jest
            .fn()
            .mockResolvedValueOnce(null) // by id_line
            .mockResolvedValueOnce(existing), // by email
          update: jest.fn().mockResolvedValue(updated),
        },
      });
      jwtService.verify.mockReturnValue({
        type: 'otp_verified',
        email: 'member@gogocash.co',
      });
      (axios.get as jest.Mock)
        .mockResolvedValueOnce({ data: { client_id: 'channel' } })
        .mockResolvedValueOnce({ data: { userId: payload.id_line } });

      await expect(
        service.signInLine(
          { ...payload, email: 'member@gogocash.co' },
          'token',
          'temp-token',
        ),
      ).resolves.toMatchObject({
        is_new_user: false,
        auth_flow: 'login',
      });
      expect(userService.update).toHaveBeenCalledWith(
        existing._id,
        expect.objectContaining({ id_line: payload.id_line }),
      );
      expect(userService.createFromFirebase).not.toHaveBeenCalled();
    });

    it('signInLine > given an existing id_line link > then it signs in regardless of the doc email state', async () => {
      const existing = makeUser({
        id_line: payload.id_line,
        email: 'member@gogocash.co',
        email_verified: false,
        provider: 'line',
      });
      const updated = makeUser({
        id_line: payload.id_line,
        email: 'member@gogocash.co',
        email_verified: true,
      });
      const { service, userService, jwtService } = makeService({
        userService: {
          findOne: jest.fn().mockResolvedValue(existing),
          update: jest.fn().mockResolvedValue(updated),
        },
      });
      jwtService.verify.mockReturnValue({
        type: 'otp_verified',
        email: 'member@gogocash.co',
      });
      (axios.get as jest.Mock)
        .mockResolvedValueOnce({ data: { client_id: 'channel' } })
        .mockResolvedValueOnce({ data: { userId: payload.id_line } });

      await expect(
        service.signInLine(
          { ...payload, email: 'member@gogocash.co' },
          'token',
          'temp-token',
        ),
      ).resolves.toMatchObject({ is_new_user: false, auth_flow: 'login' });

      // Resolved by the (provider, external) link alone — the email matcher
      // and its verified gate were never consulted.
      expect(userService.findOne).toHaveBeenCalledTimes(1);
      expect(userService.findOne).toHaveBeenCalledWith({
        id_line: payload.id_line,
      });
    });

    // --- #4417: a code proves one address, never another ---------------------
    // The sign-in never stores the address the code proved, so only that same
    // stored address may become verified (security fix, any switch state).
    it('signInLine > given an id_line link whose stored email differs from the code > then the stored email stays unverified (#4417 security fix)', async () => {
      const existing = makeUser({
        id_line: payload.id_line,
        email: 'typo.address@gogocash.co',
        email_verified: false,
        provider: 'line',
      });
      const { service, userService, jwtService } = makeService({
        userService: {
          findOne: jest.fn().mockResolvedValue(existing),
          update: jest.fn().mockResolvedValue(existing),
        },
      });
      jwtService.verify.mockReturnValue({
        type: 'otp_verified',
        email: 'member@gogocash.co',
      });
      (axios.get as jest.Mock)
        .mockResolvedValueOnce({ data: { client_id: 'channel' } })
        .mockResolvedValueOnce({ data: { userId: payload.id_line } });

      await service.signInLine(
        { ...payload, email: 'member@gogocash.co' },
        'token',
        'temp-token',
      );

      expect(userService.update).toHaveBeenCalledWith(
        existing._id,
        expect.objectContaining({ email_verified: false }),
      );
    });

    it('signInLine > given an id_line link with no stored email > then a code for any address marks nothing verified (#4417 security fix)', async () => {
      const existing = makeUser({
        id_line: payload.id_line,
        email: undefined,
        email_verified: undefined,
        provider: 'line',
      });
      const { service, userService, jwtService } = makeService({
        userService: {
          findOne: jest.fn().mockResolvedValue(existing),
          update: jest.fn().mockResolvedValue(existing),
        },
      });
      jwtService.verify.mockReturnValue({
        type: 'otp_verified',
        email: 'member@gogocash.co',
      });
      (axios.get as jest.Mock)
        .mockResolvedValueOnce({ data: { client_id: 'channel' } })
        .mockResolvedValueOnce({ data: { userId: payload.id_line } });

      await service.signInLine(
        { ...payload, email: 'member@gogocash.co' },
        'token',
        'temp-token',
      );

      expect(userService.update.mock.calls[0][1].email_verified).not.toBe(true);
    });

    it('PIN: signInLine > given a code for the stored address > then it still marks that address verified', async () => {
      const existing = makeUser({
        id_line: payload.id_line,
        email: 'Member@GoGoCash.co',
        email_verified: false,
        provider: 'line',
      });
      const { service, userService, jwtService } = makeService({
        userService: {
          findOne: jest.fn().mockResolvedValue(existing),
          update: jest.fn().mockResolvedValue(existing),
        },
      });
      jwtService.verify.mockReturnValue({
        type: 'otp_verified',
        email: 'member@gogocash.co',
      });
      (axios.get as jest.Mock)
        .mockResolvedValueOnce({ data: { client_id: 'channel' } })
        .mockResolvedValueOnce({ data: { userId: payload.id_line } });

      await service.signInLine(
        { ...payload, email: 'member@gogocash.co' },
        'token',
        'temp-token',
      );

      expect(userService.update).toHaveBeenCalledWith(
        existing._id,
        expect.objectContaining({ email_verified: true }),
      );
    });

    it('PIN: signInLine > given a stored verified email and a sign-in with no email > then the stored email stays verified (#4417)', async () => {
      const existing = makeUser({
        id_line: payload.id_line,
        email: 'member@gogocash.co',
        email_verified: true,
        provider: 'line',
      });
      const { service, userService } = makeService({
        userService: {
          findOne: jest.fn().mockResolvedValue(existing),
          update: jest.fn().mockResolvedValue(existing),
        },
      });
      (axios.get as jest.Mock)
        .mockResolvedValueOnce({ data: { client_id: 'channel' } })
        .mockResolvedValueOnce({ data: { userId: payload.id_line } });

      await service.signInLine(payload, 'token');

      expect(userService.update).toHaveBeenCalledWith(
        existing._id,
        expect.objectContaining({ email_verified: true }),
      );
    });

    it('PIN: signInLine > given a stored verified email and a code for another address > then the stored email stays verified (#4417)', async () => {
      const existing = makeUser({
        id_line: payload.id_line,
        email: 'member@gogocash.co',
        email_verified: true,
        provider: 'line',
      });
      const { service, userService, jwtService } = makeService({
        userService: {
          findOne: jest.fn().mockResolvedValue(existing),
          update: jest.fn().mockResolvedValue(existing),
        },
      });
      jwtService.verify.mockReturnValue({
        type: 'otp_verified',
        email: 'other.address@gogocash.co',
      });
      (axios.get as jest.Mock)
        .mockResolvedValueOnce({ data: { client_id: 'channel' } })
        .mockResolvedValueOnce({ data: { userId: payload.id_line } });

      await service.signInLine(
        { ...payload, email: 'other.address@gogocash.co' },
        'token',
        'temp-token',
      );

      expect(userService.update).toHaveBeenCalledWith(
        existing._id,
        expect.objectContaining({ email_verified: true }),
      );
    });

    describe('while ADD_SIGN_IN_STEP_UP_ENABLED=1 (#4417)', () => {
      let previous: string | undefined;

      beforeEach(() => {
        previous = process.env[ADD_SIGN_IN_STEP_UP_ENABLED_ENV];
        process.env[ADD_SIGN_IN_STEP_UP_ENABLED_ENV] = '1';
      });

      afterEach(() => {
        if (previous === undefined) {
          delete process.env[ADD_SIGN_IN_STEP_UP_ENABLED_ENV];
        } else {
          process.env[ADD_SIGN_IN_STEP_UP_ENABLED_ENV] = previous;
        }
      });

      it('signInLine > given a verified-email match > then it attaches no LINE login, writes nothing and mints no session (#4417)', async () => {
        const existing = makeUser({
          id_firebase: 'fb-original',
          email: 'member@gogocash.co',
          email_verified: true,
          provider: 'google.com',
          id_line: 'U-other',
        });
        const { service, userService, jwtService } = makeService({
          userService: {
            findOne: jest
              .fn()
              .mockResolvedValueOnce(null) // by id_line
              .mockResolvedValueOnce(existing), // by email
            update: jest.fn(),
          },
        });
        jwtService.verify.mockReturnValue({
          type: 'otp_verified',
          email: 'member@gogocash.co',
        });
        (axios.get as jest.Mock)
          .mockResolvedValueOnce({ data: { client_id: 'channel' } })
          .mockResolvedValueOnce({ data: { userId: payload.id_line } });

        const error = await service
          .signInLine(
            { ...payload, email: 'member@gogocash.co' },
            'token',
            'temp-token',
          )
          .catch((caught: unknown) => caught);

        expect(error).toBeInstanceOf(ConflictException);
        expect((error as ConflictException).getResponse()).toMatchObject({
          code: 'LINE_ACCOUNT_CONFLICT',
        });
        expect(userService.update).not.toHaveBeenCalled();
        expect(userService.createFromFirebase).not.toHaveBeenCalled();
        expect(jwtService.sign).not.toHaveBeenCalled();
      });

      it('PIN: signInLine > given a verified-email match with no LINE login > then it refuses with LINE_ACCOUNT_CONFLICT and writes nothing (#4417)', async () => {
        // No id_line: the member never linked LINE, so this is still a new
        // sign-in method and the door must refuse it.
        const existing = makeUser({
          id_firebase: 'fb-original',
          email: 'member@gogocash.co',
          email_verified: true,
          provider: 'google.com',
        });
        const { service, userService, jwtService } = makeService({
          userService: {
            findOne: jest
              .fn()
              .mockResolvedValueOnce(null) // by id_line
              .mockResolvedValueOnce(existing), // by email
            update: jest.fn().mockResolvedValue(existing),
          },
        });
        jwtService.verify.mockReturnValue({
          type: 'otp_verified',
          email: 'member@gogocash.co',
        });
        (axios.get as jest.Mock)
          .mockResolvedValueOnce({ data: { client_id: 'channel' } })
          .mockResolvedValueOnce({ data: { userId: payload.id_line } });

        const error = await service
          .signInLine(
            { ...payload, email: 'member@gogocash.co' },
            'token',
            'temp-token',
          )
          .catch((caught: unknown) => caught);

        expect(error).toBeInstanceOf(ConflictException);
        expect((error as ConflictException).getResponse()).toMatchObject({
          code: 'LINE_ACCOUNT_CONFLICT',
        });
        expect(userService.update).not.toHaveBeenCalled();
        expect(userService.createFromFirebase).not.toHaveBeenCalled();
        expect(jwtService.sign).not.toHaveBeenCalled();
      });

      it('PIN: signInLine > given an existing id_line link > then it still signs in (#4417)', async () => {
        const existing = makeUser({
          id_line: payload.id_line,
          provider: 'line',
        });
        const { service, userService } = makeService({
          userService: {
            findOne: jest.fn().mockResolvedValue(existing),
            update: jest.fn().mockResolvedValue(existing),
          },
        });
        (axios.get as jest.Mock)
          .mockResolvedValueOnce({ data: { client_id: 'channel' } })
          .mockResolvedValueOnce({ data: { userId: payload.id_line } });

        await expect(
          service.signInLine(payload, 'token'),
        ).resolves.toMatchObject({ is_new_user: false, auth_flow: 'login' });
        expect(userService.update).toHaveBeenCalledWith(
          existing._id,
          expect.objectContaining({ id_line: payload.id_line }),
        );
      });
    });
  });

  // --- signInTelegram -------------------------------------------------------
  describe('signInTelegram', () => {
    // Without the bot token configured, the HMAC cannot be verified, so login
    // MUST be refused rather than trusting the unverified payload.
    it('signInTelegram > given TELEGRAM_LOGIN_BOT_TOKEN is not set > then it throws UnauthorizedException', async () => {
      const { service, userService } = makeService();

      await expect(
        service.signInTelegram({
          id: 123,
          first_name: 'A',
          auth_date: Math.floor(Date.now() / 1000),
          hash: 'deadbeef',
        } as any),
      ).rejects.toBeInstanceOf(UnauthorizedException);
      expect(userService.findOne).not.toHaveBeenCalled();
    });

    it('signInTelegram > given only the poller token > then Widget login stays disabled', async () => {
      process.env.TELEGRAM_BOT_TOKEN = 'poller-only-secret';
      const { service, userService } = makeService();
      const payload = signedTelegramAuthDto('poller-only-secret', {
        auth_date: Math.floor(Date.now() / 1000),
      });

      await expect(service.signInTelegram(payload)).rejects.toBeInstanceOf(
        UnauthorizedException,
      );
      expect(userService.findOne).not.toHaveBeenCalled();
    });

    it('signInTelegram > given a verified unknown identity > then disabled registration fails before user mutation', async () => {
      process.env.TELEGRAM_LOGIN_BOT_TOKEN = 'test-login-bot-token';
      const { service, userService } = makeService({
        userService: { findOne: jest.fn().mockResolvedValue(null) },
      });
      jest.spyOn(service, 'verifyTelegramAuth').mockResolvedValue(true);
      // Force the source DISABLED for this call. telegram is enabled in the
      // manifest now (Mini App launch), so the fail-closed guard is asserted
      // explicitly here instead of relying on the manifest's current policy.
      (assertRegistrationSourceEnabled as jest.Mock).mockImplementationOnce(
        (source: string) => {
          throw new ForbiddenException(
            `Registration source ${source} is disabled.`,
          );
        },
      );

      await expect(
        service.signInTelegram({
          id: 123,
          first_name: 'A',
          auth_date: Math.floor(Date.now() / 1000),
          hash: 'verified-by-spy',
          age_attested: true,
        } as any),
      ).rejects.toBeInstanceOf(UnauthorizedException);
      expect(userService.findOne).toHaveBeenCalledWith({
        id_telegram: '123',
      });
      expect(assertRegistrationSourceEnabled).toHaveBeenCalledWith('telegram');
      expect(userService.createFromFirebase).not.toHaveBeenCalled();
    });

    // A forged HMAC must be rejected: this is the anti-impersonation control.
    it('signInTelegram > given an invalid HMAC hash > then it throws UnauthorizedException', async () => {
      process.env.TELEGRAM_LOGIN_BOT_TOKEN = 'login-bot-secret';
      const { service, userService } = makeService();

      await expect(
        service.signInTelegram({
          id: 123,
          first_name: 'A',
          auth_date: Math.floor(Date.now() / 1000),
          hash: 'ffffffffffffffffffffffffffffffff',
        } as any),
      ).rejects.toBeInstanceOf(UnauthorizedException);
      expect(userService.findOne).not.toHaveBeenCalled();
    });

    // Even a correctly-signed but stale (>60s) payload must be rejected to stop
    // replay of a captured legitimate login.
    it('signInTelegram > given a valid signature but expired auth_date > then it throws UnauthorizedException', async () => {
      process.env.TELEGRAM_LOGIN_BOT_TOKEN = 'login-bot-secret';
      const { service } = makeService();
      const payload = signedTelegramAuthDto('login-bot-secret', {
        auth_date: Math.floor(Date.now() / 1000) - 600, // 10 min old
      });

      await expect(service.signInTelegram(payload)).rejects.toBeInstanceOf(
        UnauthorizedException,
      );
    });

    it('signInTelegram > given a valid dedicated-token signature for an existing identity > then it returns a login session', async () => {
      process.env.TELEGRAM_LOGIN_BOT_TOKEN = 'login-bot-secret';
      const existing = makeUser({
        id_telegram: '999',
        provider: 'telegram',
      });
      const updated = makeUser({
        id_telegram: '999',
        provider: 'telegram',
        username: 'ada_l',
      });
      const { service, userService } = makeService({
        userService: {
          findOne: jest.fn().mockResolvedValue(existing),
          update: jest.fn().mockResolvedValue(updated),
        },
      });
      const payload = signedTelegramAuthDto('login-bot-secret', {
        id: 999,
        username: 'ada_l',
        auth_date: Math.floor(Date.now() / 1000),
      });

      await expect(service.signInTelegram(payload)).resolves.toMatchObject({
        user: updated,
        token: 'signed.jwt.token',
        is_new_user: false,
        auth_flow: 'login',
      });
      expect(userService.findOne).toHaveBeenCalledWith({
        id_telegram: '999',
      });
      expect(userService.createFromFirebase).not.toHaveBeenCalled();
    });

    // SEC-7, as for the Mini App: a widget payload is redeemable for
    // TELEGRAM_WIDGET_MAX_AGE_SECONDS, so one signed just before a sign out
    // everywhere must not mint a session inside that window.
    describe('given the account signed out everywhere', () => {
      const nowSeconds = () => Math.floor(Date.now() / 1000);

      const serviceWithRevokedAccount = (revokedAt: Date) => {
        const existing = {
          ...makeUser({ id_telegram: '999', provider: 'telegram' }),
          sessions_revoked_at: revokedAt,
        };
        return makeService({
          userService: {
            findOne: jest.fn().mockResolvedValue(existing),
            update: jest.fn().mockResolvedValue(existing),
          },
        });
      };

      it('signInTelegram > given a payload signed before the revocation > then it cannot mint a session and is refused before any write', async () => {
        process.env.TELEGRAM_LOGIN_BOT_TOKEN = 'login-bot-secret';
        const { service, userService, jwtService, telegramAuthReplayModel } =
          serviceWithRevokedAccount(new Date((nowSeconds() - 10) * 1000));
        const payload = signedTelegramAuthDto('login-bot-secret', {
          id: 999,
          auth_date: nowSeconds() - 30,
        });

        await expect(service.signInTelegram(payload)).rejects.toMatchObject({
          response: expect.objectContaining({ code: 'SESSION_REVOKED' }),
        });
        expect(jwtService.sign).not.toHaveBeenCalled();
        expect(userService.update).not.toHaveBeenCalled();
        expect(telegramAuthReplayModel.findOneAndUpdate).not.toHaveBeenCalled();
      });

      it('signInTelegram > given a payload signed after the revocation > then it signs in', async () => {
        process.env.TELEGRAM_LOGIN_BOT_TOKEN = 'login-bot-secret';
        const { service } = serviceWithRevokedAccount(
          new Date((nowSeconds() - 3600) * 1000),
        );
        const payload = signedTelegramAuthDto('login-bot-secret', {
          id: 999,
          auth_date: nowSeconds() - 5,
        });

        await expect(service.signInTelegram(payload)).resolves.toMatchObject({
          token: 'signed.jwt.token',
          auth_flow: 'login',
        });
      });
    });

    it('signInTelegram > given a disabled existing identity > then it rejects before mutation or token issuance', async () => {
      process.env.TELEGRAM_LOGIN_BOT_TOKEN = 'login-bot-secret';
      const disabledUser = makeUser({
        disabled: true,
        id_telegram: '999',
        provider: 'telegram',
      });
      const { service, userService, jwtService } = makeService({
        userService: {
          findOne: jest.fn().mockResolvedValue(disabledUser),
          update: jest.fn(),
        },
      });
      const payload = signedTelegramAuthDto('login-bot-secret', {
        id: 999,
        auth_date: Math.floor(Date.now() / 1000),
      });

      await expect(service.signInTelegram(payload)).rejects.toBeInstanceOf(
        UnauthorizedException,
      );
      expect(userService.update).not.toHaveBeenCalled();
      expect(jwtService.sign).not.toHaveBeenCalled();
    });

    // --- single-use replay protection (#620B) -------------------------------
    // The HMAC proves the payload is GENUINE and `auth_date` proves it is
    // RECENT. Neither makes it ONE-TIME: the exact same signed bytes replayed
    // inside the 60s window used to mint a second session for whoever captured
    // them. These pin the atomic burn that closes it.

    it('signInTelegram > given the same signed payload replayed > then the second redemption is rejected', async () => {
      process.env.TELEGRAM_LOGIN_BOT_TOKEN = 'login-bot-secret';
      const existing = makeUser({ id_telegram: '999', provider: 'telegram' });
      const { service, userService, jwtService } = makeService({
        userService: {
          findOne: jest.fn().mockResolvedValue(existing),
          update: jest.fn().mockResolvedValue(existing),
          countBy: jest.fn().mockResolvedValue(1),
        },
      });
      const payload = signedTelegramAuthDto('login-bot-secret', {
        id: 999,
        auth_date: Math.floor(Date.now() / 1000),
      });

      // First redemption is a normal, successful login.
      await expect(service.signInTelegram(payload)).resolves.toMatchObject({
        token: 'signed.jwt.token',
        refresh_token: 'signed.refresh.token',
      });
      expect(jwtService.sign).toHaveBeenCalledTimes(2);

      // Identical bytes, still inside the freshness window, still a valid HMAC.
      await expect(service.signInTelegram(payload)).rejects.toBeInstanceOf(
        UnauthorizedException,
      );
      // No second session, and no second write to the account.
      expect(jwtService.sign).toHaveBeenCalledTimes(2);
      expect(userService.update).toHaveBeenCalledTimes(1);
    });

    it('signInTelegram > given a payload already redeemed, then its upper-cased hash > then the second redemption is refused', async () => {
      process.env.TELEGRAM_LOGIN_BOT_TOKEN = 'login-bot-secret';
      const existing = makeUser({ id_telegram: '999', provider: 'telegram' });
      const { service, userService, jwtService } = makeService({
        userService: {
          findOne: jest.fn().mockResolvedValue(existing),
          update: jest.fn().mockResolvedValue(existing),
          countBy: jest.fn().mockResolvedValue(1),
        },
      });
      const payload = signedTelegramAuthDto('login-bot-secret', {
        id: 999,
        auth_date: Math.floor(Date.now() / 1000),
      });

      await expect(service.signInTelegram(payload)).resolves.toMatchObject({
        token: 'signed.jwt.token',
      });
      expect(jwtService.sign).toHaveBeenCalledTimes(2);

      // Same HMAC and same signed bytes, a different string. Its upper-cased
      // form decoded to the same 32 bytes and burned under a new key.
      await expect(
        service.signInTelegram({
          ...payload,
          hash: payload.hash.toUpperCase(),
        }),
      ).rejects.toBeInstanceOf(UnauthorizedException);
      expect(jwtService.sign).toHaveBeenCalledTimes(2);
      expect(userService.update).toHaveBeenCalledTimes(1);
    });

    // A genuine payload has one canonical hash string. These variants used to
    // pass the HMAC compare, and a 64-character non-hex hash threw a RangeError.
    // Each must be refused as a bad signature, before any account lookup.
    it.each([
      ['upper-cased', (hash: string) => hash.toUpperCase()],
      ["with 'zz' appended", (hash: string) => `${hash}zz`],
      ["with '0' appended", (hash: string) => `${hash}0`],
      ['64 non-hex characters', () => 'z'.repeat(64)],
    ] as Array<[string, (hash: string) => string]>)(
      'signInTelegram > given a hash %s > then it is refused as an invalid signature',
      async (_label, mutate) => {
        process.env.TELEGRAM_LOGIN_BOT_TOKEN = 'login-bot-secret';
        const existing = makeUser({ id_telegram: '999', provider: 'telegram' });
        const { service, userService, jwtService } = makeService({
          userService: {
            findOne: jest.fn().mockResolvedValue(existing),
            update: jest.fn().mockResolvedValue(existing),
            countBy: jest.fn().mockResolvedValue(1),
          },
        });
        const genuine = signedTelegramAuthDto('login-bot-secret', {
          id: 999,
          auth_date: Math.floor(Date.now() / 1000),
        });
        const attempt = service.signInTelegram({
          ...genuine,
          hash: mutate(genuine.hash),
        });

        await expect(attempt).rejects.toBeInstanceOf(UnauthorizedException);
        await expect(attempt).rejects.toThrow('Invalid Telegram signature');
        expect(userService.findOne).not.toHaveBeenCalled();
        expect(jwtService.sign).not.toHaveBeenCalled();
      },
    );

    it('signInTelegram > given a fresh signature after an earlier login > then it still succeeds', async () => {
      // The burn must key on the payload, not the user: a genuine second login
      // (new auth_date → new hash) has to keep working.
      process.env.TELEGRAM_LOGIN_BOT_TOKEN = 'login-bot-secret';
      const existing = makeUser({ id_telegram: '999', provider: 'telegram' });
      const { service, jwtService } = makeService({
        userService: {
          findOne: jest.fn().mockResolvedValue(existing),
          update: jest.fn().mockResolvedValue(existing),
          countBy: jest.fn().mockResolvedValue(1),
        },
      });
      const nowSec = Math.floor(Date.now() / 1000);

      await expect(
        service.signInTelegram(
          signedTelegramAuthDto('login-bot-secret', {
            id: 999,
            auth_date: nowSec - 30,
          }),
        ),
      ).resolves.toMatchObject({
        token: 'signed.jwt.token',
        refresh_token: 'signed.refresh.token',
      });
      await expect(
        service.signInTelegram(
          signedTelegramAuthDto('login-bot-secret', {
            id: 999,
            auth_date: nowSec,
          }),
        ),
      ).resolves.toMatchObject({
        token: 'signed.jwt.token',
        refresh_token: 'signed.refresh.token',
      });
      expect(jwtService.sign).toHaveBeenCalledTimes(4);
    });

    it('signInTelegram > given the burn is a single conditional write > then it never reads before writing', async () => {
      // A read-then-write guard races: two concurrent submissions of the same
      // captured payload both see "unused" and both mint a session. Assert the
      // shape of the write instead of hoping — upsert + $setOnInsert + the
      // pre-image return is the whole atomicity argument.
      process.env.TELEGRAM_LOGIN_BOT_TOKEN = 'login-bot-secret';
      const existing = makeUser({ id_telegram: '999', provider: 'telegram' });
      const { service, telegramAuthReplayModel } = makeService({
        userService: {
          findOne: jest.fn().mockResolvedValue(existing),
          update: jest.fn().mockResolvedValue(existing),
          countBy: jest.fn().mockResolvedValue(1),
        },
      });

      await service.signInTelegram(
        signedTelegramAuthDto('login-bot-secret', {
          id: 999,
          auth_date: Math.floor(Date.now() / 1000),
        }),
      );

      expect(telegramAuthReplayModel.findOneAndUpdate).toHaveBeenCalledTimes(1);
      const [filter, update, options] =
        telegramAuthReplayModel.findOneAndUpdate.mock.calls[0];
      expect(options).toEqual({ upsert: true, returnDocument: 'before' });
      expect(update).toMatchObject({
        $setOnInsert: expect.objectContaining({
          signature_digest: expect.any(String),
          expires_at: expect.any(Date),
        }),
      });
      // The Telegram hash is a live credential for the freshness window; only a
      // scoped digest of it is persisted.
      const digest = (filter as { signature_digest: string }).signature_digest;
      expect(digest).toMatch(/^[0-9a-f]{64}$/);
    });

    it('signInTelegram > given a successful Widget sign-in > then it burns the payload under the widget digest and no other scope', async () => {
      // The Widget burn is namespaced 'widget:', so the Mini App scope can never
      // stand in for it. telegram-reauth-proof.spec.ts pins the same digest for
      // the add-sign-in proof.
      process.env.TELEGRAM_LOGIN_BOT_TOKEN = 'login-bot-secret';
      const existing = makeUser({ id_telegram: '999', provider: 'telegram' });
      const { service, telegramAuthReplayModel } = makeService({
        userService: {
          findOne: jest.fn().mockResolvedValue(existing),
          update: jest.fn().mockResolvedValue(existing),
          countBy: jest.fn().mockResolvedValue(1),
        },
      });
      const payload = signedTelegramAuthDto('login-bot-secret', {
        id: 999,
        auth_date: Math.floor(Date.now() / 1000),
      });

      await expect(service.signInTelegram(payload)).resolves.toMatchObject({
        token: 'signed.jwt.token',
      });

      expect(telegramAuthReplayModel.findOneAndUpdate).toHaveBeenCalledTimes(1);
      const [filter] = telegramAuthReplayModel.findOneAndUpdate.mock.calls[0];
      expect(filter).toEqual({
        signature_digest: createHash('sha256')
          .update(`widget:${payload.hash}`)
          .digest('hex'),
      });
    });

    it('signInTelegram > given a concurrent duplicate-key insert > then this request loses and no session is minted', async () => {
      // The unique index arbitrates the one race an upsert alone cannot: two
      // inserts for a digest neither snapshot contains. The loser must be
      // treated as the replay, not as an internal error that retries open.
      process.env.TELEGRAM_LOGIN_BOT_TOKEN = 'login-bot-secret';
      const { service, jwtService, telegramAuthReplayModel, userService } =
        makeService();
      telegramAuthReplayModel.findOneAndUpdate.mockRejectedValueOnce(
        Object.assign(new Error('E11000 duplicate key'), { code: 11000 }),
      );

      await expect(
        service.signInTelegram(
          signedTelegramAuthDto('login-bot-secret', {
            id: 999,
            auth_date: Math.floor(Date.now() / 1000),
            age_attested: true,
          }),
        ),
      ).rejects.toBeInstanceOf(UnauthorizedException);
      // Age gate looks up the identity before burn; burn then fails closed.
      expect(userService.findOne).toHaveBeenCalledWith({
        id_telegram: '999',
      });
      expect(jwtService.sign).not.toHaveBeenCalled();
    });

    it('signInTelegram > given the replay store is unreachable > then it fails closed', async () => {
      // Without the ledger we cannot prove single use. An auth path must refuse
      // rather than fall back to freshness-only.
      process.env.TELEGRAM_LOGIN_BOT_TOKEN = 'login-bot-secret';
      const { service, jwtService, telegramAuthReplayModel, userService } =
        makeService();
      telegramAuthReplayModel.findOneAndUpdate.mockRejectedValueOnce(
        new Error('connection timed out'),
      );

      await expect(
        service.signInTelegram(
          signedTelegramAuthDto('login-bot-secret', {
            id: 999,
            auth_date: Math.floor(Date.now() / 1000),
            age_attested: true,
          }),
        ),
      ).rejects.toBeInstanceOf(UnauthorizedException);
      expect(userService.findOne).toHaveBeenCalledWith({
        id_telegram: '999',
      });
      expect(jwtService.sign).not.toHaveBeenCalled();
    });

    it('signInTelegram > given a forged signature > then nothing is written to the replay ledger', async () => {
      // Burning before verification would let anyone flood the collection with
      // guessed digests (and pre-burn a victim's pending login).
      process.env.TELEGRAM_LOGIN_BOT_TOKEN = 'login-bot-secret';
      const { service, telegramAuthReplayModel } = makeService();

      await expect(
        service.signInTelegram({
          id: 123,
          first_name: 'A',
          auth_date: Math.floor(Date.now() / 1000),
          hash: 'ffffffffffffffffffffffffffffffff',
        } as any),
      ).rejects.toBeInstanceOf(UnauthorizedException);
      expect(telegramAuthReplayModel.findOneAndUpdate).not.toHaveBeenCalled();
    });

    // --- duplicate-account preflight (#620B) --------------------------------
    it('signInTelegram > given the Telegram id is bound to two accounts > then it refuses to pick one', async () => {
      // `findOne` returns an ARBITRARY match, so signing in here would land in
      // whichever document Mongo happened to return — takeover with no forgery.
      process.env.TELEGRAM_LOGIN_BOT_TOKEN = 'login-bot-secret';
      const { service, userService, jwtService } = makeService({
        userService: {
          countBy: jest.fn().mockResolvedValue(2),
          findOne: jest.fn(),
          update: jest.fn(),
        },
      });

      await expect(
        service.signInTelegram(
          signedTelegramAuthDto('login-bot-secret', {
            id: 999,
            auth_date: Math.floor(Date.now() / 1000),
            age_attested: true,
          }),
        ),
      ).rejects.toBeInstanceOf(UnauthorizedException);
      expect(userService.countBy).toHaveBeenCalledWith({
        id_telegram: '999',
      });
      // Age gate calls findOne before burn; finalize refuses before update.
      expect(userService.findOne).toHaveBeenCalledWith({
        id_telegram: '999',
      });
      expect(userService.update).not.toHaveBeenCalled();
      expect(jwtService.sign).not.toHaveBeenCalled();
    });

    it('signInTelegram > given the preflight cannot answer > then it fails closed', async () => {
      process.env.TELEGRAM_LOGIN_BOT_TOKEN = 'login-bot-secret';
      const { service, userService, jwtService } = makeService({
        userService: {
          countBy: jest.fn().mockResolvedValue(undefined),
          findOne: jest.fn(),
        },
      });

      await expect(
        service.signInTelegram(
          signedTelegramAuthDto('login-bot-secret', {
            id: 999,
            auth_date: Math.floor(Date.now() / 1000),
            age_attested: true,
          }),
        ),
      ).rejects.toBeInstanceOf(UnauthorizedException);
      expect(userService.findOne).toHaveBeenCalledWith({
        id_telegram: '999',
      });
      expect(jwtService.sign).not.toHaveBeenCalled();
    });

    it('signInTelegram > given a new identity and referral_id > then registerVerified receives it', async () => {
      process.env.TELEGRAM_LOGIN_BOT_TOKEN = 'login-bot-secret';
      const created = makeUser({
        id_telegram: '1',
        provider: 'telegram',
      });
      const accountRegistration = {
        registerVerified: jest.fn().mockResolvedValue({
          created: true,
          user: created,
        }),
      };
      const { service, userService } = makeService({
        accountRegistration,
        userService: { findOne: jest.fn().mockResolvedValue(null) },
      });
      const payload = signedTelegramAuthDto('login-bot-secret', {
        age_attested: true,
        auth_date: Math.floor(Date.now() / 1000),
        referral_id: 'K7M2QX',
      });

      await expect(service.signInTelegram(payload)).resolves.toMatchObject({
        auth_flow: 'register',
        is_new_user: true,
      });
      expect(accountRegistration.registerVerified).toHaveBeenCalledWith(
        expect.objectContaining({
          referral_id: 'K7M2QX',
          source: 'telegram',
        }),
      );
      expect(userService.createFromFirebase).not.toHaveBeenCalled();
    });

    // A raw `Error` for a disabled account only became a 401 by accident of
    // the catch-all wrapper. It is now an explicit 401 matching the
    // pre-update disabled check, so no token is ever minted for it.
    it('signInTelegram > given the account is disabled during the login update > then it rejects with 401 and issues no token', async () => {
      process.env.TELEGRAM_LOGIN_BOT_TOKEN = 'login-bot-secret';
      const existing = makeUser({ id_telegram: '999', provider: 'telegram' });
      const disabledAfterUpdate = makeUser({
        id_telegram: '999',
        provider: 'telegram',
        disabled: true,
      });
      const { service, jwtService } = makeService({
        userService: {
          findOne: jest.fn().mockResolvedValue(existing),
          update: jest.fn().mockResolvedValue(disabledAfterUpdate),
        },
      });
      const payload = signedTelegramAuthDto('login-bot-secret', {
        id: 999,
        auth_date: Math.floor(Date.now() / 1000),
      });

      const rejection = service.signInTelegram(payload);
      await expect(rejection).rejects.toBeInstanceOf(UnauthorizedException);
      await expect(rejection).rejects.toMatchObject({
        status: 401,
        message: 'Telegram login failed',
      });
      expect(jwtService.sign).not.toHaveBeenCalled();
    });

    it('signInTelegram > given registration returns a disabled account > then it rejects with 401 and issues no token', async () => {
      process.env.TELEGRAM_LOGIN_BOT_TOKEN = 'login-bot-secret';
      const accountRegistration = {
        registerVerified: jest.fn().mockResolvedValue({
          created: true,
          user: makeUser({
            id_telegram: '1',
            provider: 'telegram',
            disabled: true,
          }),
        }),
      };
      const { service, jwtService } = makeService({
        accountRegistration,
        userService: { findOne: jest.fn().mockResolvedValue(null) },
      });
      const payload = signedTelegramAuthDto('login-bot-secret', {
        age_attested: true,
        auth_date: Math.floor(Date.now() / 1000),
      });

      await expect(service.signInTelegram(payload)).rejects.toMatchObject({
        status: 401,
        message: 'Telegram login failed',
      });
      expect(jwtService.sign).not.toHaveBeenCalled();
    });
  });

  // --- signInWithEmailOtp ---------------------------------------------------
  // The whole body used to sit in a catch that rewrapped every failure as a
  // raw `Error`, so disabled accounts and HTTP refusals all surfaced as 500s.
  describe('signInWithEmailOtp', () => {
    it('signInWithEmailOtp > given an existing disabled account > then it rejects with 403 and issues no token', async () => {
      const existing = makeUser({ email: 'otp@gogocash.co' });
      const { service, jwtService } = makeService({
        userService: {
          findOne: jest.fn().mockResolvedValue(existing),
          update: jest
            .fn()
            .mockResolvedValue(
              makeUser({ email: 'otp@gogocash.co', disabled: true }),
            ),
        },
      });

      const rejection = service.signInWithEmailOtp('otp@gogocash.co');
      await expect(rejection).rejects.toBeInstanceOf(ForbiddenException);
      await expect(rejection).rejects.toMatchObject({
        status: 403,
        message: 'This account is disabled. Contact support.',
      });
      expect(jwtService.sign).not.toHaveBeenCalled();
    });

    it('signInWithEmailOtp > given a new registration comes back disabled > then it rejects with 403', async () => {
      (assertRegistrationSourceEnabled as jest.Mock).mockImplementationOnce(
        () => undefined,
      );
      const accountRegistration = {
        registerVerified: jest.fn().mockResolvedValue({
          created: true,
          user: makeUser({ email: 'new@gogocash.co', disabled: true }),
        }),
      };
      const { service, jwtService } = makeService({
        accountRegistration,
        userService: { findOne: jest.fn().mockResolvedValue(null) },
      });

      await expect(
        service.signInWithEmailOtp('new@gogocash.co', true),
      ).rejects.toMatchObject({
        status: 403,
        message: 'This account is disabled. Contact support.',
      });
      expect(jwtService.sign).not.toHaveBeenCalled();
    });

    it('signInWithEmailOtp > given the email_otp registration source is off > then the 403 refusal passes through unchanged', async () => {
      const { service, accountRegistration } = makeService({
        userService: { findOne: jest.fn().mockResolvedValue(null) },
      });

      await expect(
        service.signInWithEmailOtp('new@gogocash.co', true),
      ).rejects.toMatchObject({
        status: 403,
        response: expect.objectContaining({
          code: 'REGISTRATION_SOURCE_DISABLED',
        }),
      });
      expect(accountRegistration.registerVerified).not.toHaveBeenCalled();
    });

    it('signInWithEmailOtp > given an unexpected failure > then it is a 500 without the internal message', async () => {
      const { service } = makeService({
        userService: {
          findOne: jest
            .fn()
            .mockRejectedValue(new Error('MongoServerError: connection reset')),
        },
      });

      const rejection = service.signInWithEmailOtp('otp@gogocash.co');
      await expect(rejection).rejects.toBeInstanceOf(
        InternalServerErrorException,
      );
      await expect(rejection).rejects.toMatchObject({
        status: 500,
        message: 'Email OTP login failed',
      });
    });
  });

  // --- signInTelegramMiniApp ------------------------------------------------
  // Mirrors the widget signInTelegram tests, but for the Mini App auto-login
  // path that verifies the raw initData query string via the WebAppData-keyed
  // HMAC (verifyTelegramInitData) and then reuses finalizeTelegramLogin.
  describe('signInTelegramMiniApp', () => {
    const MINI_BOT_TOKEN = 'mini-bot-token';
    const TG_ID = 987654321;
    const TG_USER_JSON = JSON.stringify({ id: TG_ID, username: 'ada_l' });

    /** initData carrying a fresh (now-10s) auth_date and a well-formed user. */
    function freshMiniAppInitData(botToken = MINI_BOT_TOKEN): string {
      return signMiniAppInitData(
        {
          query_id: 'AAETEST',
          user: TG_USER_JSON,
          auth_date: String(Math.floor(Date.now() / 1000) - 10),
        },
        botToken,
      );
    }

    // (a) Without the bot token, the WebAppData HMAC cannot be verified, so the
    // login MUST be refused before any account lookup or creation.
    it('signInTelegramMiniApp > given TELEGRAM_BOT_TOKEN is not set > then it throws UnauthorizedException and creates no account', async () => {
      const { service, userService } = makeService();

      await expect(
        service.signInTelegramMiniApp(freshMiniAppInitData()),
      ).rejects.toBeInstanceOf(UnauthorizedException);
      expect(userService.findOne).not.toHaveBeenCalled();
      expect(userService.createFromFirebase).not.toHaveBeenCalled();
    });

    it('signInTelegramMiniApp > given a placeholder poller token > then it rejects before account lookup', async () => {
      process.env.TELEGRAM_BOT_TOKEN = 'PLACEHOLDER';
      const { service, userService } = makeService();

      await expect(
        service.signInTelegramMiniApp(freshMiniAppInitData('PLACEHOLDER')),
      ).rejects.toBeInstanceOf(UnauthorizedException);
      expect(userService.findOne).not.toHaveBeenCalled();
      expect(userService.createFromFirebase).not.toHaveBeenCalled();
    });

    // (b) A payload whose HMAC does not match the configured bot token (here:
    // signed with a DIFFERENT token) is a forgery and must be rejected before
    // any account lookup.
    it('signInTelegramMiniApp > given initData with an invalid HMAC > then it throws UnauthorizedException', async () => {
      process.env.TELEGRAM_BOT_TOKEN = MINI_BOT_TOKEN;
      const { service, userService } = makeService();
      const forged = freshMiniAppInitData('a-different-bot-token');

      await expect(
        service.signInTelegramMiniApp(forged),
      ).rejects.toBeInstanceOf(UnauthorizedException);
      expect(userService.findOne).not.toHaveBeenCalled();
      expect(userService.createFromFirebase).not.toHaveBeenCalled();
    });

    // (c) A genuinely-signed payload for an UNKNOWN telegram id must be refused
    // WHEN the telegram registration source is disabled — and it must reject
    // BEFORE creating a user. telegram is enabled in the manifest now (Mini App
    // launch), so the disabled state is forced explicitly: this asserts the
    // fail-closed guard itself, not the manifest's current policy value.
    it('signInTelegramMiniApp > given a valid initData for a new id but disabled telegram registration > then it rejects before creating a user', async () => {
      process.env.TELEGRAM_BOT_TOKEN = MINI_BOT_TOKEN;
      const { service, userService } = makeService({
        userService: { findOne: jest.fn().mockResolvedValue(null) },
      });
      (assertRegistrationSourceEnabled as jest.Mock).mockImplementationOnce(
        (source: string) => {
          throw new ForbiddenException(
            `Registration source ${source} is disabled.`,
          );
        },
      );

      await expect(
        service.signInTelegramMiniApp(freshMiniAppInitData(), true),
      ).rejects.toBeInstanceOf(UnauthorizedException);
      // Reached the find-or-create path (looked up by telegram id)...
      expect(userService.findOne).toHaveBeenCalledWith({
        id_telegram: String(TG_ID),
      });
      // ...hit the disabled-source guard for telegram...
      expect(assertRegistrationSourceEnabled).toHaveBeenCalledWith('telegram');
      // ...and refused to create the account.
      expect(userService.createFromFirebase).not.toHaveBeenCalled();
    });

    // (d) A genuinely-signed payload for a NEW telegram id, with the telegram
    // registration source enabled, must create the account keyed by id_telegram
    // and return a register session envelope.
    it('signInTelegramMiniApp > given a new id without age attestation > then it rejects before create', async () => {
      process.env.TELEGRAM_BOT_TOKEN = MINI_BOT_TOKEN;
      const { service, userService } = makeService({
        userService: {
          findOne: jest.fn().mockResolvedValue(null),
          createFromFirebase: jest.fn(),
        },
      });
      // Do not mock assertRegistrationSourceEnabled here — the age gate rejects
      // before that call. A leftover mockImplementationOnce would leak into
      // later new-user cases (e.g. disabled MiniPay registration).

      await expect(
        service.signInTelegramMiniApp(freshMiniAppInitData()),
      ).rejects.toMatchObject({
        response: expect.objectContaining({ code: 'AGE_ATTESTATION_REQUIRED' }),
      });
      expect(assertRegistrationSourceEnabled).not.toHaveBeenCalled();
      expect(userService.createFromFirebase).not.toHaveBeenCalled();
    });

    it('signInTelegramMiniApp > given a valid initData for a new id and enabled registration > then it creates by id_telegram and returns a register envelope', async () => {
      process.env.TELEGRAM_BOT_TOKEN = MINI_BOT_TOKEN;
      const created = makeUser({
        id_telegram: String(TG_ID),
        provider: 'telegram',
        username: 'ada_l',
      });
      const { service, userService } = makeService({
        userService: {
          findOne: jest.fn().mockResolvedValue(null),
          createFromFirebase: jest.fn().mockResolvedValue(created),
        },
      });
      // Enable telegram registration for THIS call only.
      (assertRegistrationSourceEnabled as jest.Mock).mockImplementationOnce(
        () => ({
          source: 'telegram',
          enabled: true,
          central_transaction_required: true,
          reason: 'test-enabled',
        }),
      );

      const result = await service.signInTelegramMiniApp(
        freshMiniAppInitData(),
        true,
      );

      expect(result).toMatchObject({
        user: created,
        token: 'signed.jwt.token',
        is_new_user: true,
        auth_flow: 'register',
      });
      expect(userService.createFromFirebase).toHaveBeenCalledTimes(1);
      expect(userService.createFromFirebase).toHaveBeenCalledWith(
        expect.objectContaining({
          id_telegram: String(TG_ID),
          age_attested_at: expect.any(Date),
          terms_version_accepted: '2.2',
        }),
      );
    });

    it('signInTelegramMiniApp > given a new id and referral_id > then registerVerified receives it', async () => {
      process.env.TELEGRAM_BOT_TOKEN = MINI_BOT_TOKEN;
      const created = makeUser({
        id_telegram: String(TG_ID),
        provider: 'telegram',
      });
      const accountRegistration = {
        registerVerified: jest.fn().mockResolvedValue({
          created: true,
          user: created,
        }),
      };
      const { service } = makeService({
        accountRegistration,
        userService: { findOne: jest.fn().mockResolvedValue(null) },
      });
      (assertRegistrationSourceEnabled as jest.Mock).mockImplementationOnce(
        () => ({
          source: 'telegram',
          enabled: true,
          central_transaction_required: true,
          reason: 'test-enabled',
        }),
      );

      await expect(
        service.signInTelegramMiniApp(
          freshMiniAppInitData(),
          true,
          {},
          undefined,
          'K7M2QX',
        ),
      ).resolves.toMatchObject({
        auth_flow: 'register',
        is_new_user: true,
      });
      expect(accountRegistration.registerVerified).toHaveBeenCalledWith(
        expect.objectContaining({
          referral_id: 'K7M2QX',
          source: 'telegram',
        }),
      );
    });

    // (e) A genuinely-signed payload for an EXISTING telegram user resolves to a
    // login session envelope WITHOUT creating a duplicate account.
    it('signInTelegramMiniApp > given a valid initData for an existing telegram user > then it returns a login envelope without duplicate creation', async () => {
      process.env.TELEGRAM_BOT_TOKEN = MINI_BOT_TOKEN;
      const existing = makeUser({
        id_telegram: String(TG_ID),
        provider: 'telegram',
      });
      const updated = makeUser({
        id_telegram: String(TG_ID),
        provider: 'telegram',
        username: 'ada_l',
      });
      const { service, userService } = makeService({
        userService: {
          findOne: jest.fn().mockResolvedValue(existing),
          update: jest.fn().mockResolvedValue(updated),
        },
      });

      const result = await service.signInTelegramMiniApp(
        freshMiniAppInitData(),
      );

      expect(result).toMatchObject({
        user: updated,
        token: 'signed.jwt.token',
        is_new_user: false,
        auth_flow: 'login',
      });
      expect(userService.findOne).toHaveBeenCalledWith({
        id_telegram: String(TG_ID),
      });
      expect(userService.createFromFirebase).not.toHaveBeenCalled();
    });

    it('signInTelegramMiniApp > given only a Login Widget token > then Mini App login stays disabled', async () => {
      process.env.TELEGRAM_LOGIN_BOT_TOKEN = MINI_BOT_TOKEN;
      const { service, userService } = makeService();

      await expect(
        service.signInTelegramMiniApp(freshMiniAppInitData()),
      ).rejects.toBeInstanceOf(UnauthorizedException);
      expect(userService.findOne).not.toHaveBeenCalled();
      expect(userService.createFromFirebase).not.toHaveBeenCalled();
    });

    it('signInTelegramMiniApp > given distinct Widget and poller tokens > then it verifies only with the poller token', async () => {
      process.env.TELEGRAM_LOGIN_BOT_TOKEN = 'widget-bot-token';
      process.env.TELEGRAM_BOT_TOKEN = MINI_BOT_TOKEN;
      const existing = makeUser({
        id_telegram: String(TG_ID),
        provider: 'telegram',
      });
      const { service, userService } = makeService({
        userService: {
          findOne: jest.fn().mockResolvedValue(existing),
          update: jest.fn().mockResolvedValue(existing),
        },
      });

      await expect(
        service.signInTelegramMiniApp(freshMiniAppInitData()),
      ).resolves.toMatchObject({
        user: existing,
        is_new_user: false,
        auth_flow: 'login',
      });
      expect(userService.createFromFirebase).not.toHaveBeenCalled();
    });

    // --- sign out everywhere (SEC-7) -----------------------------------------
    // initData stays acceptable for TELEGRAM_INITDATA_MAX_AGE_SECONDS (24 h by
    // default), and the app skips the exchange when a session is already
    // stored, so a launch's initData can sit unredeemed past a sign out
    // everywhere. Its auth_date is compared with sessions_revoked_at the same
    // way a Firebase auth_time is.
    describe('given the account signed out everywhere', () => {
      const nowSeconds = () => Math.floor(Date.now() / 1000);

      const initDataSignedAt = (authDate: number) =>
        signMiniAppInitData(
          {
            query_id: 'AAETEST',
            user: TG_USER_JSON,
            auth_date: String(authDate),
          },
          MINI_BOT_TOKEN,
        );

      const serviceWithRevokedAccount = (revokedAt: Date) => {
        const existing = {
          ...makeUser({ id_telegram: String(TG_ID), provider: 'telegram' }),
          sessions_revoked_at: revokedAt,
        };
        return makeService({
          userService: {
            findOne: jest.fn().mockResolvedValue(existing),
            update: jest.fn().mockResolvedValue(existing),
            countBy: jest.fn().mockResolvedValue(1),
          },
        });
      };

      it('signInTelegramMiniApp > given initData signed before the revocation > then it cannot mint a session and is refused before any write', async () => {
        process.env.TELEGRAM_BOT_TOKEN = MINI_BOT_TOKEN;
        const { service, userService, jwtService, telegramAuthReplayModel } =
          serviceWithRevokedAccount(new Date((nowSeconds() - 60) * 1000));

        await expect(
          service.signInTelegramMiniApp(initDataSignedAt(nowSeconds() - 3600)),
        ).rejects.toMatchObject({
          response: expect.objectContaining({ code: 'SESSION_REVOKED' }),
        });
        expect(jwtService.sign).not.toHaveBeenCalled();
        expect(userService.update).not.toHaveBeenCalled();
        expect(telegramAuthReplayModel.findOneAndUpdate).not.toHaveBeenCalled();
      });

      it('signInTelegramMiniApp > given initData signed after the revocation > then it signs in', async () => {
        process.env.TELEGRAM_BOT_TOKEN = MINI_BOT_TOKEN;
        const { service, jwtService } = serviceWithRevokedAccount(
          new Date((nowSeconds() - 3600) * 1000),
        );

        await expect(
          service.signInTelegramMiniApp(initDataSignedAt(nowSeconds() - 10)),
        ).resolves.toMatchObject({
          token: 'signed.jwt.token',
          auth_flow: 'login',
        });
        expect(jwtService.sign).toHaveBeenCalledTimes(2);
      });
    });

    // --- single-use replay protection (#620B) -------------------------------
    // initData's default acceptance window is 24 HOURS, so a captured launch
    // payload stayed redeemable all day. Replay protection matters more here
    // than on the widget, not less.

    it('signInTelegramMiniApp > given the same initData replayed > then the second redemption is rejected', async () => {
      process.env.TELEGRAM_BOT_TOKEN = MINI_BOT_TOKEN;
      const existing = makeUser({
        id_telegram: String(TG_ID),
        provider: 'telegram',
      });
      const { service, userService, jwtService } = makeService({
        userService: {
          findOne: jest.fn().mockResolvedValue(existing),
          update: jest.fn().mockResolvedValue(existing),
          countBy: jest.fn().mockResolvedValue(1),
        },
      });
      const initData = freshMiniAppInitData();

      await expect(
        service.signInTelegramMiniApp(initData),
      ).resolves.toMatchObject({
        token: 'signed.jwt.token',
        refresh_token: 'signed.refresh.token',
      });
      expect(jwtService.sign).toHaveBeenCalledTimes(2);

      await expect(
        service.signInTelegramMiniApp(initData),
      ).rejects.toBeInstanceOf(UnauthorizedException);
      expect(jwtService.sign).toHaveBeenCalledTimes(2);
      expect(userService.update).toHaveBeenCalledTimes(1);
    });

    it('signInTelegramMiniApp > given the same initData replayed with zz appended to its hash > then the padded replay is refused', async () => {
      process.env.TELEGRAM_BOT_TOKEN = MINI_BOT_TOKEN;
      const existing = makeUser({
        id_telegram: String(TG_ID),
        provider: 'telegram',
      });
      const { service, userService, jwtService } = makeService({
        userService: {
          findOne: jest.fn().mockResolvedValue(existing),
          update: jest.fn().mockResolvedValue(existing),
          countBy: jest.fn().mockResolvedValue(1),
        },
      });
      const initData = freshMiniAppInitData();
      const genuineHash = new URLSearchParams(initData).get('hash') ?? '';
      const padded = new URLSearchParams(initData);
      padded.set('hash', `${genuineHash}zz`);

      await expect(
        service.signInTelegramMiniApp(initData),
      ).resolves.toMatchObject({
        token: 'signed.jwt.token',
        refresh_token: 'signed.refresh.token',
      });
      expect(jwtService.sign).toHaveBeenCalledTimes(2);

      // The padded hash decodes to the genuine 32 bytes, so it passed the
      // compare and burned under a new key.
      await expect(
        service.signInTelegramMiniApp(padded.toString()),
      ).rejects.toBeInstanceOf(UnauthorizedException);
      expect(jwtService.sign).toHaveBeenCalledTimes(2);
      expect(userService.update).toHaveBeenCalledTimes(1);
    });

    it('signInTelegramMiniApp > given a Mini App launch after a widget login > then the scopes do not collide', async () => {
      // The two paths key their HMAC differently, so the same hex could in
      // principle appear on both. Namespacing the digest keeps one from burning
      // the other's slot.
      process.env.TELEGRAM_BOT_TOKEN = MINI_BOT_TOKEN;
      const existing = makeUser({
        id_telegram: String(TG_ID),
        provider: 'telegram',
      });
      const { service, telegramAuthReplayModel } = makeService({
        userService: {
          findOne: jest.fn().mockResolvedValue(existing),
          update: jest.fn().mockResolvedValue(existing),
          countBy: jest.fn().mockResolvedValue(1),
        },
      });

      const initData = freshMiniAppInitData();
      await service.signInTelegramMiniApp(initData);

      const digests = telegramAuthReplayModel.findOneAndUpdate.mock.calls.map(
        (call) => (call[0] as { signature_digest: string }).signature_digest,
      );
      const rawHash = new URLSearchParams(initData).get('hash');
      expect(digests).toHaveLength(1);
      // Never the raw Telegram hash, and never the un-namespaced digest either.
      expect(digests[0]).not.toBe(rawHash);
      expect(digests[0]).toBe(
        createHash('sha256').update(`miniapp:${rawHash}`).digest('hex'),
      );
    });

    it('signInTelegramMiniApp > given the replay store is unreachable > then it fails closed', async () => {
      process.env.TELEGRAM_BOT_TOKEN = MINI_BOT_TOKEN;
      const { service, userService, jwtService, telegramAuthReplayModel } =
        makeService();
      telegramAuthReplayModel.findOneAndUpdate.mockRejectedValueOnce(
        new Error('connection timed out'),
      );

      await expect(
        service.signInTelegramMiniApp(freshMiniAppInitData(), true),
      ).rejects.toBeInstanceOf(UnauthorizedException);
      // Age gate looks up before burn; burn then fails closed.
      expect(userService.findOne).toHaveBeenCalledWith({
        id_telegram: String(TG_ID),
      });
      expect(jwtService.sign).not.toHaveBeenCalled();
    });

    it('signInTelegramMiniApp > given forged initData > then nothing is written to the replay ledger', async () => {
      process.env.TELEGRAM_BOT_TOKEN = MINI_BOT_TOKEN;
      const { service, telegramAuthReplayModel } = makeService();

      await expect(
        service.signInTelegramMiniApp(
          freshMiniAppInitData('a-different-bot-token'),
        ),
      ).rejects.toBeInstanceOf(UnauthorizedException);
      expect(telegramAuthReplayModel.findOneAndUpdate).not.toHaveBeenCalled();
    });
  });

  // --- verifyTelegramAuth ---------------------------------------------------
  describe('verifyTelegramAuth', () => {
    it('verifyTelegramAuth > given the dedicated login token > then it returns true without a poller token', async () => {
      process.env.TELEGRAM_LOGIN_BOT_TOKEN = 'login-only-secret';
      const { service } = makeService();
      const payload = signedTelegramAuthDto('login-only-secret');

      await expect(service.verifyTelegramAuth(payload)).resolves.toBe(true);
    });

    it('verifyTelegramAuth > given only the poller token > then it returns false', async () => {
      process.env.TELEGRAM_BOT_TOKEN = 'poller-only-secret';
      const { service } = makeService();
      const payload = signedTelegramAuthDto('poller-only-secret');

      await expect(service.verifyTelegramAuth(payload)).resolves.toBe(false);
    });

    it('verifyTelegramAuth > given both tokens > then it accepts only the dedicated-token signature', async () => {
      process.env.TELEGRAM_LOGIN_BOT_TOKEN = 'login-secret';
      process.env.TELEGRAM_BOT_TOKEN = 'poller-secret';
      const { service } = makeService();

      await expect(
        service.verifyTelegramAuth(signedTelegramAuthDto('login-secret')),
      ).resolves.toBe(true);
      await expect(
        service.verifyTelegramAuth(signedTelegramAuthDto('poller-secret')),
      ).resolves.toBe(false);
    });

    it('verifyTelegramAuth > given transformed optional fields with undefined values > then it verifies only the fields Telegram sent', async () => {
      process.env.TELEGRAM_LOGIN_BOT_TOKEN = 'login-secret';
      const { service } = makeService();
      const signedPayload = signedTelegramAuthDto('login-secret');
      const transformedPayload = Object.assign(new TelegramAuthDto(), {
        ...signedPayload,
        last_name: undefined,
        photo_url: undefined,
        username: undefined,
      });

      expect(Object.keys(transformedPayload)).toEqual(
        expect.arrayContaining(['last_name', 'photo_url', 'username']),
      );
      await expect(
        service.verifyTelegramAuth(transformedPayload),
      ).resolves.toBe(true);
    });

    it('verifyTelegramAuth > given a sibling referral_id > then HMAC still verifies', async () => {
      process.env.TELEGRAM_LOGIN_BOT_TOKEN = 'login-secret';
      const { service } = makeService();
      const payload = signedTelegramAuthDto('login-secret', {
        referral_id: 'K7M2QX',
      });

      await expect(service.verifyTelegramAuth(payload)).resolves.toBe(true);
    });

    it('verifyTelegramAuth > given a tampered hash > then it returns false', async () => {
      process.env.TELEGRAM_LOGIN_BOT_TOKEN = 'login-secret';
      const { service } = makeService();

      await expect(
        service.verifyTelegramAuth({
          id: 1,
          first_name: 'A',
          auth_date: 1700000000,
          hash: 'aa',
        }),
      ).resolves.toBe(false);
    });
  });

  // --- signInMiniPaySiwe ----------------------------------------------------
  describe('signInMiniPaySiwe', () => {
    const ADDRESS = '0x' + 'a'.repeat(40);

    // Domain binding now FAILS CLOSED: an unset SIWE_EXPECTED_DOMAIN is a
    // misconfiguration (503), not a silent bypass. Every test below previously
    // ran with the variable deleted, i.e. against the disabled path.
    beforeEach(() => {
      process.env.SIWE_EXPECTED_DOMAIN = 'example.com';
    });

    function freshSiweMessage(domain = 'example.com'): string {
      const issuedAt = new Date().toISOString();
      return [
        `${domain} wants you to sign in with your Ethereum account:`,
        ADDRESS,
        '',
        'Sign in',
        '',
        `URI: https://${domain}`,
        'Version: 1',
        'Chain ID: 42220',
        'Nonce: abc123nonce',
        `Issued At: ${issuedAt}`,
      ].join('\n');
    }

    it('signInMiniPaySiwe > given SIWE_EXPECTED_DOMAIN is unset > then it fails closed with 503 instead of skipping domain binding', async () => {
      // Fail-open here means a signature the wallet produced for ANY other site
      // can be replayed to authenticate that wallet. A deploy checklist is not
      // an acceptable control for that.
      delete process.env.SIWE_EXPECTED_DOMAIN;
      const { service } = makeService();
      verifyMessageMock.mockReturnValue(ADDRESS);

      await expect(
        service.signInMiniPaySiwe({
          address: ADDRESS,
          message: freshSiweMessage(),
          signature: '0x' + 'c'.repeat(130),
        } as never),
      ).rejects.toBeInstanceOf(ServiceUnavailableException);
    });

    it('signInMiniPaySiwe > given MINIPAY_ENABLED is unset > then it fails closed before signature or nonce work', async () => {
      delete process.env.MINIPAY_ENABLED;
      const { service, siweNonceModel } = makeService();

      await expect(
        service.signInMiniPaySiwe({
          address: ADDRESS,
          message: freshSiweMessage(),
          signature: '0x' + 'c'.repeat(130),
        } as never),
      ).rejects.toBeInstanceOf(ServiceUnavailableException);
      expect(verifyMessageMock).not.toHaveBeenCalled();
      expect(siweNonceModel.findOneAndDelete).not.toHaveBeenCalled();
    });

    it('signInMiniPaySiwe > given a message bound to a different site > then it rejects the replay', async () => {
      const { service } = makeService();
      verifyMessageMock.mockReturnValue(ADDRESS);

      await expect(
        service.signInMiniPaySiwe({
          address: ADDRESS,
          message: freshSiweMessage('evil.example'),
          signature: '0x' + 'c'.repeat(130),
        } as never),
      ).rejects.toBeInstanceOf(UnauthorizedException);
    });

    it('signInMiniPaySiwe > given a comma-separated allow-list > then an alias host is accepted', async () => {
      // One Railway service answers on app / beta / apex / www, the client binds
      // to location.host, and the canonical redirect does not cover the routes
      // MiniPay auto-login runs on. A single exact host would 401 those users.
      process.env.SIWE_EXPECTED_DOMAIN =
        'app.gogocash.co, beta.gogocash.co ,gogocash.co';
      const { service } = makeService();
      verifyMessageMock.mockReturnValue(ADDRESS);

      const outcome = await service
        .signInMiniPaySiwe({
          address: ADDRESS,
          message: freshSiweMessage('beta.gogocash.co'),
          signature: '0x' + 'c'.repeat(130),
        } as never)
        .then(
          () => 'resolved',
          (err: Error) => err.message,
        );

      // It must get PAST domain binding. Whatever happens later (nonce, user
      // lookup) is not what this test pins.
      expect(outcome).not.toMatch(/SIWE URI mismatch/);
      expect(outcome).not.toMatch(/couldn't verify your wallet sign-in/);
      expect(outcome).not.toMatch(/not configured on this environment/);
    });

    it('signInMiniPaySiwe > given a signature that does not recover the claimed address > then it throws UnauthorizedException', async () => {
      const { service, siweNonceModel } = makeService();
      verifyMessageMock.mockReturnValue('0x' + 'b'.repeat(40)); // different address

      await expect(
        service.signInMiniPaySiwe({
          address: ADDRESS,
          age_attested: true,
          message: freshSiweMessage(),
          signature: '0x' + '1'.repeat(130),
        } as any),
      ).rejects.toBeInstanceOf(UnauthorizedException);
      // Address mismatch is rejected BEFORE the nonce is consumed.
      expect(siweNonceModel.findOneAndDelete).not.toHaveBeenCalled();
    });

    it('signInMiniPaySiwe > given ethers.verifyMessage throws > then it throws UnauthorizedException', async () => {
      const { service } = makeService();
      verifyMessageMock.mockImplementation(() => {
        throw new Error('bad signature bytes');
      });

      await expect(
        service.signInMiniPaySiwe({
          address: ADDRESS,
          message: freshSiweMessage(),
          signature: '0xdead',
        } as any),
      ).rejects.toBeInstanceOf(UnauthorizedException);
    });

    // Replay defence: a message whose nonce is already consumed must fail the
    // second time even though the signature is otherwise valid and fresh.
    it('signInMiniPaySiwe > given the nonce was already used > then it throws UnauthorizedException', async () => {
      const { service, siweNonceModel } = makeService();
      verifyMessageMock.mockReturnValue(ADDRESS);
      siweNonceModel.findOneAndDelete.mockResolvedValue(null); // nonce gone

      await expect(
        service.signInMiniPaySiwe({
          address: ADDRESS,
          age_attested: true,
          message: freshSiweMessage(),
          signature: '0x' + '1'.repeat(130),
        } as any),
      ).rejects.toMatchObject({
        message: 'Your wallet sign-in request expired.',
      });
      expect(siweNonceModel.findOneAndDelete).toHaveBeenCalledWith({
        nonce: 'abc123nonce',
        address: ADDRESS.toLowerCase(),
        createdAt: { $gte: expect.any(Date) },
        purpose: { $exists: false },
      });
      const nonceFilter = siweNonceModel.findOneAndDelete.mock.calls[0][0] as {
        createdAt: { $gte: Date };
      };
      expect(
        Date.now() - nonceFilter.createdAt.$gte.getTime(),
      ).toBeLessThanOrEqual(5 * 60_000 + 1_000);
    });

    it('issueSiweNonce > given a nonce issued for address A > then consuming it with address B rejects', async () => {
      const ADDRESS_B = '0x' + 'b'.repeat(40);
      const { service, siweNonceModel } = makeService();
      verifyMessageMock.mockReturnValue(ADDRESS_B);
      // Consume is address-bound: a row for ADDRESS will not match ADDRESS_B.
      siweNonceModel.findOneAndDelete.mockResolvedValue(null);

      const message = [
        'example.com wants you to sign in with your Ethereum account:',
        ADDRESS_B,
        '',
        'Sign in',
        '',
        'URI: https://example.com',
        'Version: 1',
        'Chain ID: 42220',
        'Nonce: abc123nonce',
        `Issued At: ${new Date().toISOString()}`,
      ].join('\n');

      await expect(
        service.signInMiniPaySiwe({
          address: ADDRESS_B,
          age_attested: true,
          message,
          signature: '0x' + '1'.repeat(130),
        } as any),
      ).rejects.toMatchObject({
        message: 'Your wallet sign-in request expired.',
      });
      expect(siweNonceModel.findOneAndDelete).toHaveBeenCalledWith({
        nonce: 'abc123nonce',
        address: ADDRESS_B.toLowerCase(),
        createdAt: { $gte: expect.any(Date) },
        purpose: { $exists: false },
      });
    });

    // Freshness window: a message issued well outside the 5-min window must be
    // rejected, again before the nonce is touched.
    it('signInMiniPaySiwe > given an Issued At older than the freshness window > then it throws UnauthorizedException', async () => {
      const { service, siweNonceModel } = makeService();
      verifyMessageMock.mockReturnValue(ADDRESS);
      const stale = new Date(Date.now() - 10 * 60_000).toISOString();
      const message = freshSiweMessage().replace(
        /Issued At: .*/,
        `Issued At: ${stale}`,
      );

      await expect(
        service.signInMiniPaySiwe({
          address: ADDRESS,
          message,
          signature: '0x' + '1'.repeat(130),
        } as any),
      ).rejects.toBeInstanceOf(UnauthorizedException);
      expect(siweNonceModel.findOneAndDelete).not.toHaveBeenCalled();
    });

    it('signInMiniPaySiwe > given a new wallet without age attestation > then it stops before consuming the nonce or creating an account', async () => {
      const { accountRegistration, service, siweNonceModel } = makeService({
        userService: {
          findOne: jest.fn().mockResolvedValue(null),
        },
      });
      verifyMessageMock.mockReturnValue(ADDRESS);

      await expect(
        service.signInMiniPaySiwe({
          address: ADDRESS,
          message: freshSiweMessage(),
          signature: '0x' + '1'.repeat(130),
        } as any),
      ).rejects.toMatchObject({
        response: expect.objectContaining({
          code: 'AGE_ATTESTATION_REQUIRED',
        }),
      });
      expect(siweNonceModel.findOneAndDelete).not.toHaveBeenCalled();
      expect(accountRegistration.registerVerified).not.toHaveBeenCalled();
    });

    it('signInMiniPaySiwe > given an existing wallet without age attestation > then it remains a frictionless login', async () => {
      const existing = makeUser({
        id_firebase: `minipay:${ADDRESS.toLowerCase()}`,
        address: ADDRESS.toLowerCase(),
        provider: 'minipay',
      });
      const { accountRegistration, service, siweNonceModel, userService } =
        makeService({
          userService: {
            findOne: jest.fn().mockResolvedValue(existing),
            update: jest.fn().mockResolvedValue(existing),
          },
        });
      verifyMessageMock.mockReturnValue(ADDRESS);
      siweNonceModel.findOneAndDelete.mockResolvedValue({
        nonce: 'abc123nonce',
      });

      await expect(
        service.signInMiniPaySiwe({
          address: ADDRESS,
          message: freshSiweMessage(),
          signature: '0x' + '1'.repeat(130),
        } as any),
      ).resolves.toMatchObject({
        auth_flow: 'login',
        is_new_user: false,
        user: existing,
      });
      expect(userService.update).toHaveBeenCalled();
      expect(accountRegistration.registerVerified).not.toHaveBeenCalled();
    });

    it('signInMiniPaySiwe > given an age-attested new wallet > then it registers transactionally and returns the register envelope', async () => {
      // #951: minipay_siwe registration is enabled; a fresh wallet must provision.
      const created = makeUser({
        id_firebase: `minipay:${ADDRESS.toLowerCase()}`,
        address: ADDRESS.toLowerCase(),
        provider: 'minipay',
      });
      const registerVerified = jest.fn().mockResolvedValue({
        created: true,
        user: created,
      });
      const {
        accountRegistration,
        service,
        siweNonceModel,
        jwtService,
        userService,
      } = makeService({
        accountRegistration: { registerVerified },
        userService: {
          findOne: jest.fn().mockResolvedValue(null),
        },
      });
      verifyMessageMock.mockReturnValue(ADDRESS);
      siweNonceModel.findOneAndDelete.mockResolvedValue({
        nonce: 'abc123nonce',
      });

      const result = await service.signInMiniPaySiwe({
        address: ADDRESS,
        age_attested: true,
        message: freshSiweMessage(),
        signature: '0x' + '1'.repeat(130),
      } as any);

      expect(result).toMatchObject({
        auth_flow: 'register',
        is_new_user: true,
        token: 'signed.jwt.token',
        user: created,
      });
      expect(accountRegistration.registerVerified).toHaveBeenCalledWith(
        expect.objectContaining({
          referral_id: undefined,
          source: 'minipay_siwe',
          user: expect.objectContaining({
            address: ADDRESS.toLowerCase(),
            age_attested_at: expect.any(Date),
            id_firebase: `minipay:${ADDRESS.toLowerCase()}`,
            provider: 'minipay',
            terms_version_accepted: '2.2',
          }),
        }),
      );
      expect(userService.createFromFirebase).not.toHaveBeenCalled();
      expect(jwtService.sign).toHaveBeenCalled();
    });

    it('signInMiniPaySiwe > given a new wallet > then it OMITS email instead of writing the empty string', async () => {
      // #2801: a wallet carries no email. `users` has a UNIQUE sparse index
      // `email_1`, and '' is a real value to it: the first MiniPay account
      // claimed the empty string and every later MiniPay signup died with
      //   E11000 duplicate key ... index: email_1 dup key: { email: "" }
      // Same trap as mobile_1 above. Asserting ABSENCE (not '') is the point.
      const created = makeUser({
        id_firebase: `minipay:${ADDRESS.toLowerCase()}`,
        address: ADDRESS.toLowerCase(),
        provider: 'minipay',
      });
      const registerVerified = jest.fn().mockResolvedValue({
        created: true,
        user: created,
      });
      const { service, siweNonceModel } = makeService({
        accountRegistration: { registerVerified },
        userService: { findOne: jest.fn().mockResolvedValue(null) },
      });
      verifyMessageMock.mockReturnValue(ADDRESS);
      siweNonceModel.findOneAndDelete.mockResolvedValue({
        nonce: 'abc123nonce',
      });

      await expect(
        service.signInMiniPaySiwe({
          address: ADDRESS,
          age_attested: true,
          message: freshSiweMessage(),
          signature: '0x' + '1'.repeat(130),
        } as any),
      ).resolves.toMatchObject({ is_new_user: true });

      // Guard the assertion below against going vacuous: if registration was
      // never reached, an absent `email` would "pass" while proving nothing.
      expect(registerVerified).toHaveBeenCalledTimes(1);
      const written = registerVerified.mock.calls[0][0].user;
      expect(written).not.toHaveProperty('email');
    });

    // #1060 Phase 4 dual-write. The mirror row must be written AFTER the
    // account upsert so it always points at a committed user, and it must
    // never fail a session that already passed SIWE.
    it('signInMiniPaySiwe > given a new wallet > then it dual-writes a minipay identity with verified_by=siwe', async () => {
      const created = makeUser({
        id_firebase: `minipay:${ADDRESS.toLowerCase()}`,
        address: ADDRESS.toLowerCase(),
        provider: 'minipay',
      });
      const registerVerified = jest.fn().mockResolvedValue({
        created: true,
        user: created,
      });
      const { service, siweNonceModel, userIdentityService } = makeService({
        accountRegistration: { registerVerified },
        userService: { findOne: jest.fn().mockResolvedValue(null) },
      });
      verifyMessageMock.mockReturnValue(ADDRESS);
      siweNonceModel.findOneAndDelete.mockResolvedValue({
        nonce: 'abc123nonce',
      });

      await service.signInMiniPaySiwe({
        address: ADDRESS,
        age_attested: true,
        message: freshSiweMessage(),
        signature: '0x' + '1'.repeat(130),
      } as any);

      expect(userIdentityService.link).toHaveBeenCalledWith(
        expect.objectContaining({
          provider: 'minipay',
          external_user_id: ADDRESS.toLowerCase(),
          verified_by: 'siwe',
        }),
      );
    });

    it('signInMiniPaySiwe > given an existing wallet > then it also dual-writes the identity mirror row', async () => {
      const existing = makeUser({
        id_firebase: `minipay:${ADDRESS.toLowerCase()}`,
        address: ADDRESS.toLowerCase(),
        provider: 'minipay',
      });
      const { service, siweNonceModel, userIdentityService } = makeService({
        userService: {
          findOne: jest.fn().mockResolvedValue(existing),
          update: jest.fn().mockResolvedValue(existing),
        },
      });
      verifyMessageMock.mockReturnValue(ADDRESS);
      siweNonceModel.findOneAndDelete.mockResolvedValue({
        nonce: 'abc123nonce',
      });

      await service.signInMiniPaySiwe({
        address: ADDRESS,
        message: freshSiweMessage(),
        signature: '0x' + '1'.repeat(130),
      } as any);

      expect(userIdentityService.link).toHaveBeenCalledWith(
        expect.objectContaining({
          provider: 'minipay',
          external_user_id: ADDRESS.toLowerCase(),
          verified_by: 'siwe',
        }),
      );
    });

    it('signInMiniPaySiwe > given the dual-write fails > then the session still succeeds (mirror is best-effort)', async () => {
      const existing = makeUser({
        id_firebase: `minipay:${ADDRESS.toLowerCase()}`,
        address: ADDRESS.toLowerCase(),
        provider: 'minipay',
      });
      const linkFailure = jest.fn().mockRejectedValue(new Error('mirror down'));
      const { service, siweNonceModel } = makeService({
        userService: {
          findOne: jest.fn().mockResolvedValue(existing),
          update: jest.fn().mockResolvedValue(existing),
        },
        userIdentityService: { link: linkFailure },
      });
      verifyMessageMock.mockReturnValue(ADDRESS);
      siweNonceModel.findOneAndDelete.mockResolvedValue({
        nonce: 'abc123nonce',
      });

      await expect(
        service.signInMiniPaySiwe({
          address: ADDRESS,
          message: freshSiweMessage(),
          signature: '0x' + '1'.repeat(130),
        } as any),
      ).resolves.toMatchObject({ auth_flow: 'login', user: existing });
      expect(linkFailure).toHaveBeenCalled();
    });

    // P-L3 (#5862), pinned by review round 1 (R1-L5): a duplicate-key
    // message carries the key's value (the wallet) and can carry the account
    // id, so the warning names only the error and the account by the last 6
    // characters of its id.
    it('signInMiniPaySiwe > given the dual-write fails with a duplicate key > then the warning names the error and the last 6 characters of the account id, never the message, the wallet or the whole id', async () => {
      const existing = makeUser({
        id_firebase: `minipay:${ADDRESS.toLowerCase()}`,
        address: ADDRESS.toLowerCase(),
        provider: 'minipay',
      });
      const duplicate = Object.assign(
        new Error(
          `E11000 duplicate key error collection: gogocash.user_identities index: provider_1_external_user_id_1 dup key: { provider: "minipay", external_user_id: "${ADDRESS.toLowerCase()}" } user_id: ${USER_ID}`,
        ),
        { name: 'MongoServerError', code: 11000 },
      );
      const { service, siweNonceModel } = makeService({
        userService: {
          findOne: jest.fn().mockResolvedValue(existing),
          update: jest.fn().mockResolvedValue(existing),
        },
        userIdentityService: {
          link: jest.fn().mockRejectedValue(duplicate),
        },
      });
      const warn = jest
        .spyOn((service as any).logger, 'warn')
        .mockImplementation(() => undefined);
      verifyMessageMock.mockReturnValue(ADDRESS);
      siweNonceModel.findOneAndDelete.mockResolvedValue({
        nonce: 'abc123nonce',
      });

      await service.signInMiniPaySiwe({
        address: ADDRESS,
        message: freshSiweMessage(),
        signature: '0x' + '1'.repeat(130),
      } as any);

      const lines = warn.mock.calls
        .map(([message]) => String(message))
        .filter((message) => message.includes('identity dual-write failed'));
      expect(lines).toEqual([
        `MiniPay SIWE identity dual-write failed for userRef=${USER_ID.slice(-6)}: MongoServerError`,
      ]);
      const logged = JSON.stringify(warn.mock.calls);
      expect(logged).not.toContain('E11000');
      expect(logged).not.toContain(ADDRESS.toLowerCase());
      expect(logged).not.toContain(USER_ID);
    });

    // #1060 Phase 11 canary. Default OFF must keep column-authoritative
    // resolution — flipping the primary read path silently would defeat the
    // canary's whole point.
    it('signInMiniPaySiwe > given USER_IDENTITIES_READ_PRIMARY is unset > then it does NOT query user_identities', async () => {
      const existing = makeUser({
        id_firebase: `minipay:${ADDRESS.toLowerCase()}`,
        address: ADDRESS.toLowerCase(),
      });
      const { service, siweNonceModel, userIdentityService, userService } =
        makeService({
          userService: {
            findOne: jest.fn().mockResolvedValue(existing),
            update: jest.fn().mockResolvedValue(existing),
          },
        });
      verifyMessageMock.mockReturnValue(ADDRESS);
      siweNonceModel.findOneAndDelete.mockResolvedValue({
        nonce: 'abc123nonce',
      });

      await service.signInMiniPaySiwe({
        address: ADDRESS,
        message: freshSiweMessage(),
        signature: '0x' + '1'.repeat(130),
      } as any);

      expect(userIdentityService.findByProviderExternal).not.toHaveBeenCalled();
      // Column-authoritative lookup ran.
      expect(userService.findOne).toHaveBeenCalledWith(
        expect.objectContaining({
          id_firebase: `minipay:${ADDRESS.toLowerCase()}`,
        }),
      );
    });

    it("signInMiniPaySiwe > given USER_IDENTITIES_READ_PRIMARY='true' > then it resolves via user_identities and skips the column lookup", async () => {
      process.env.USER_IDENTITIES_READ_PRIMARY = 'true';
      try {
        const existing = makeUser({
          id_firebase: 'real-firebase-uid',
          address: ADDRESS.toLowerCase(),
        });
        const identityOwner = { user_id: existing._id };
        const findByProviderExternal = jest
          .fn()
          .mockResolvedValue(identityOwner);
        const findOne = jest.fn().mockResolvedValue(existing);
        const { service, siweNonceModel, userService } = makeService({
          userService: {
            findOne,
            update: jest.fn().mockResolvedValue(existing),
          },
          userIdentityService: { findByProviderExternal },
        });
        verifyMessageMock.mockReturnValue(ADDRESS);
        siweNonceModel.findOneAndDelete.mockResolvedValue({
          nonce: 'abc123nonce',
        });

        await service.signInMiniPaySiwe({
          address: ADDRESS,
          message: freshSiweMessage(),
          signature: '0x' + '1'.repeat(130),
        } as any);

        expect(findByProviderExternal).toHaveBeenCalledWith(
          'minipay',
          ADDRESS.toLowerCase(),
        );
        // The user was resolved by _id from the registry — the synthetic
        // id_firebase lookup must not have run.
        expect(userService.findOne).toHaveBeenCalledWith({
          _id: existing._id,
        });
        expect(userService.findOne).not.toHaveBeenCalledWith(
          expect.objectContaining({
            id_firebase: `minipay:${ADDRESS.toLowerCase()}`,
          }),
        );
      } finally {
        delete process.env.USER_IDENTITIES_READ_PRIMARY;
      }
    });

    it('signInMiniPaySiwe > given the canary is on but the identity row is missing > then it falls back to the id_firebase column', async () => {
      process.env.USER_IDENTITIES_READ_PRIMARY = 'true';
      try {
        const existing = makeUser({
          id_firebase: `minipay:${ADDRESS.toLowerCase()}`,
          address: ADDRESS.toLowerCase(),
        });
        const findByProviderExternal = jest.fn().mockResolvedValue(null);
        const findOne = jest
          .fn()
          .mockImplementation(async (filter: Record<string, unknown>) =>
            filter.id_firebase === `minipay:${ADDRESS.toLowerCase()}`
              ? existing
              : null,
          );
        const { service, siweNonceModel, userService } = makeService({
          userService: {
            findOne,
            update: jest.fn().mockResolvedValue(existing),
          },
          userIdentityService: { findByProviderExternal },
        });
        verifyMessageMock.mockReturnValue(ADDRESS);
        siweNonceModel.findOneAndDelete.mockResolvedValue({
          nonce: 'abc123nonce',
        });

        const result = await service.signInMiniPaySiwe({
          address: ADDRESS,
          message: freshSiweMessage(),
          signature: '0x' + '1'.repeat(130),
        } as any);

        expect(result.auth_flow).toBe('login');
        expect(findByProviderExternal).toHaveBeenCalled();
        expect(userService.findOne).toHaveBeenCalledWith(
          expect.objectContaining({
            id_firebase: `minipay:${ADDRESS.toLowerCase()}`,
          }),
        );
      } finally {
        delete process.env.USER_IDENTITIES_READ_PRIMARY;
      }
    });

    // #5169: with the canary on, a wallet linked from Profile finds an EXISTING
    // account through the identity registry. That account signs in another way
    // (its main Firebase login) and its `provider` says how: overwriting it
    // with 'minipay' made a later email change retire a password sign-up's
    // main login without asking for a new password, and left the member with
    // no way in.
    describe('the provider of an existing account found through a linked wallet (#5169)', () => {
      /** The `provider` the account holds once the sign-in has written. */
      async function providerAfterSignIn(provider: string | undefined) {
        process.env.USER_IDENTITIES_READ_PRIMARY = 'true';
        try {
          const existing = makeUser({
            id_firebase: 'real-firebase-uid',
            address: ADDRESS.toLowerCase(),
            ...(provider === undefined ? {} : { provider }),
          });
          const update = jest.fn().mockResolvedValue(existing);
          const { service, siweNonceModel } = makeService({
            userService: {
              findOne: jest.fn().mockResolvedValue(existing),
              update,
            },
            userIdentityService: {
              findByProviderExternal: jest
                .fn()
                .mockResolvedValue({ user_id: existing._id }),
            },
          });
          verifyMessageMock.mockReturnValue(ADDRESS);
          siweNonceModel.findOneAndDelete.mockResolvedValue({
            nonce: 'abc123nonce',
          });

          await service.signInMiniPaySiwe({
            address: ADDRESS,
            message: freshSiweMessage(),
            signature: '0x' + '1'.repeat(130),
          } as any);

          expect(update).toHaveBeenCalledTimes(1);
          const patch = update.mock.calls[0][1];
          expect(patch.address).toBe(ADDRESS.toLowerCase());
          return ({ ...existing, ...patch } as { provider?: string }).provider;
        } finally {
          delete process.env.USER_IDENTITIES_READ_PRIMARY;
        }
      }

      it.each(['password', 'google.com', 'facebook.com', 'phone', 'line'])(
        'signInMiniPaySiwe > given an existing account whose provider is %s > then the sign-in keeps it',
        async (provider) => {
          await expect(providerAfterSignIn(provider)).resolves.toBe(provider);
        },
      );

      it('signInMiniPaySiwe > given an existing legacy account with no provider > then the sign-in fills it with minipay, as LINE and Telegram do', async () => {
        await expect(providerAfterSignIn(undefined)).resolves.toBe('minipay');
      });

      it('signInMiniPaySiwe > given an existing account whose provider is already minipay > then it stays minipay', async () => {
        await expect(providerAfterSignIn('minipay')).resolves.toBe('minipay');
      });
    });
  });

  // --- linkMiniPayIdentity (#1060 Phase 11) ---------------------------------
  describe('linkMiniPayIdentity', () => {
    const ADDRESS = '0x' + 'e'.repeat(40);

    beforeEach(() => {
      process.env.SIWE_EXPECTED_DOMAIN = 'example.com';
    });

    function freshSiweMessage(domain = 'example.com', address = ADDRESS) {
      return [
        `${domain} wants you to sign in with your Ethereum account:`,
        address,
        '',
        'Sign in',
        '',
        `URI: https://${domain}`,
        'Version: 1',
        'Chain ID: 42220',
        'Nonce: linknonce',
        `Issued At: ${new Date().toISOString()}`,
      ].join('\n');
    }

    it('linkMiniPayIdentity > given MINIPAY_ENABLED is unset > then it fails closed', async () => {
      delete process.env.MINIPAY_ENABLED;
      const { service } = makeService();

      await expect(
        service.linkMiniPayIdentity(USER_ID, {
          address: ADDRESS,
          message: freshSiweMessage(),
          signature: '0x' + '1'.repeat(130),
        }),
      ).rejects.toBeInstanceOf(ServiceUnavailableException);
    });

    it('linkMiniPayIdentity > given a valid SIWE and no prior owner > then it links and dual-writes the address column', async () => {
      const user = makeUser({
        id_firebase: 'real-uid',
        provider: 'google.com',
      });
      const updated = { ...user, address: ADDRESS.toLowerCase() };
      const findByProviderExternal = jest.fn().mockResolvedValue(null);
      const link = jest.fn().mockResolvedValue({});
      const { service, siweNonceModel, userService } = makeService({
        userService: {
          findOne: jest.fn().mockResolvedValue(user),
          update: jest.fn().mockResolvedValue(updated),
        },
        userIdentityService: { findByProviderExternal, link },
      });
      verifyMessageMock.mockReturnValue(ADDRESS);
      siweNonceModel.findOneAndDelete.mockResolvedValue({ nonce: 'linknonce' });

      const result = await service.linkMiniPayIdentity(USER_ID, {
        address: ADDRESS,
        message: freshSiweMessage(),
        signature: '0x' + '1'.repeat(130),
      });

      expect(result).toMatchObject({
        already_linked: false,
        linked: true,
        can_unlink: true,
      });
      expect(link).toHaveBeenCalledWith(
        expect.objectContaining({
          provider: 'minipay',
          external_user_id: ADDRESS.toLowerCase(),
          verified_by: 'siwe',
        }),
      );
      // Column dual-write happens after the registry row lands.
      expect(userService.update).toHaveBeenCalledWith(
        user._id,
        expect.objectContaining({ address: ADDRESS.toLowerCase() }),
      );
    });

    it('linkMiniPayIdentity > given the wallet is already owned by another user > then it throws Conflict without burning the nonce', async () => {
      const user = makeUser({
        id_firebase: 'real-uid',
        provider: 'google.com',
      });
      const findByProviderExternal = jest.fn().mockResolvedValue({
        user_id: 'other-user-id-42',
      });
      const link = jest.fn();
      const { service, siweNonceModel } = makeService({
        userService: { findOne: jest.fn().mockResolvedValue(user) },
        userIdentityService: { findByProviderExternal, link },
      });
      verifyMessageMock.mockReturnValue(ADDRESS);
      siweNonceModel.findOneAndDelete.mockResolvedValue({ nonce: 'linknonce' });

      await expect(
        service.linkMiniPayIdentity(USER_ID, {
          address: ADDRESS,
          message: freshSiweMessage(),
          signature: '0x' + '1'.repeat(130),
        }),
      ).rejects.toMatchObject({
        response: expect.objectContaining({ code: 'PARTNER_IDENTITY_TAKEN' }),
      });
      expect(link).not.toHaveBeenCalled();
    });

    it('linkMiniPayIdentity > given the caller already owns the wallet > then it is idempotent (no fresh link write, no error)', async () => {
      const user = makeUser({
        id_firebase: 'real-uid',
        provider: 'google.com',
        address: ADDRESS.toLowerCase(),
      });
      const findByProviderExternal = jest
        .fn()
        .mockResolvedValue({ user_id: user._id });
      const link = jest.fn();
      const { service, siweNonceModel } = makeService({
        userService: {
          findOne: jest.fn().mockResolvedValue(user),
          update: jest.fn().mockResolvedValue(user),
        },
        userIdentityService: { findByProviderExternal, link },
      });
      verifyMessageMock.mockReturnValue(ADDRESS);
      siweNonceModel.findOneAndDelete.mockResolvedValue({ nonce: 'linknonce' });

      const result = await service.linkMiniPayIdentity(USER_ID, {
        address: ADDRESS,
        message: freshSiweMessage(),
        signature: '0x' + '1'.repeat(130),
      });

      expect(result).toMatchObject({ already_linked: true, linked: true });
      expect(link).not.toHaveBeenCalled();
    });

    it('linkMiniPayIdentity > given the signature does not recover the claimed address > then it throws Unauthorized before consuming the nonce', async () => {
      const { service, siweNonceModel } = makeService({
        userService: {
          findOne: jest.fn().mockResolvedValue(makeUser()),
        },
      });
      verifyMessageMock.mockReturnValue('0x' + 'f'.repeat(40));

      await expect(
        service.linkMiniPayIdentity(USER_ID, {
          address: ADDRESS,
          message: freshSiweMessage(),
          signature: '0x' + '1'.repeat(130),
        }),
      ).rejects.toBeInstanceOf(UnauthorizedException);
      expect(siweNonceModel.findOneAndDelete).not.toHaveBeenCalled();
    });

    it('linkMiniPayIdentity > given no identity service is wired > then it fails closed', async () => {
      // Absence is a deployment error, not a silent no-op — a caller must not
      // be told "linked" while partner ingestion still quarantines everything.
      const { service } = makeService({
        userService: { findOne: jest.fn().mockResolvedValue(makeUser()) },
      });
      // Rebuild without the identity service.
      const bare = new AuthService(
        { get: jest.fn(() => 'test-jwt-secret') } as any,
        { findOne: jest.fn().mockResolvedValue(makeUser()) } as any,
        { sign: jest.fn().mockReturnValue('t') } as any,
        new MongoSiweNonceAdapter({
          create: jest.fn(),
          findOneAndDelete: jest.fn(),
        } as any),
        new MongoTelegramAuthReplayAdapter({
          findOneAndUpdate: jest.fn(),
        } as any),
        new MongoMobileAuthHandoffAdapter({
          create: jest.fn(),
          findOneAndDelete: jest.fn(),
        } as any),
        { registerVerified: jest.fn() } as any,
        { currentTermsTarget: jest.fn() } as any,
        undefined,
      );
      void service;
      await expect(
        bare.linkMiniPayIdentity(USER_ID, {
          address: ADDRESS,
          message: freshSiweMessage(),
          signature: '0x' + '1'.repeat(130),
        }),
      ).rejects.toBeInstanceOf(ServiceUnavailableException);
    });

    describe('while ADD_SIGN_IN_STEP_UP_ENABLED=1 (#4417)', () => {
      let previous: string | undefined;

      beforeEach(() => {
        previous = process.env[ADD_SIGN_IN_STEP_UP_ENABLED_ENV];
        process.env[ADD_SIGN_IN_STEP_UP_ENABLED_ENV] = '1';
      });

      afterEach(() => {
        if (previous === undefined) {
          delete process.env[ADD_SIGN_IN_STEP_UP_ENABLED_ENV];
        } else {
          process.env[ADD_SIGN_IN_STEP_UP_ENABLED_ENV] = previous;
        }
      });

      function walletHarness(
        options: {
          consumeResult?: unknown;
          ownedByCaller?: boolean;
          ownedByOther?: boolean;
        } = {},
      ) {
        // A Google member with a verified email: it can prove it is them.
        const user = makeUser({
          id_firebase: 'real-uid',
          provider: 'google.com',
          email_verified: true,
        });
        // The wallet's identity row: held by the caller, by another member, or by nobody.
        const callerHolds = options.ownedByCaller
          ? { user_id: user._id }
          : null;
        const otherMemberHolds = options.ownedByOther
          ? { user_id: 'other-user-id-42' }
          : null;
        const link = jest.fn().mockResolvedValue({});
        const reauthProofs = {
          issue: jest.fn(),
          consume: jest
            .fn()
            .mockResolvedValue(
              options.consumeResult ?? { ok: true, method: 'email_code' },
            ),
        };
        const harness = makeService({
          userService: {
            findOne: jest.fn().mockResolvedValue(user),
            update: jest
              .fn()
              .mockResolvedValue({ ...user, address: ADDRESS.toLowerCase() }),
          },
          userIdentityService: {
            findByProviderExternal: jest
              .fn()
              .mockResolvedValue(callerHolds ?? otherMemberHolds),
            link,
          },
          reauthProofs,
        });
        verifyMessageMock.mockReturnValue(ADDRESS);
        harness.siweNonceModel.findOneAndDelete.mockResolvedValue({
          nonce: 'linknonce',
        });
        return { ...harness, link, reauthProofs };
      }

      const siwe = () => ({
        address: ADDRESS,
        message: freshSiweMessage(),
        signature: '0x' + '1'.repeat(130),
      });

      it('linkMiniPayIdentity > given no proof > then it refuses and writes no identity (#4417)', async () => {
        const { service, link } = walletHarness();

        const error = await service
          .linkMiniPayIdentity(USER_ID, siwe())
          .catch((caught: unknown) => caught);

        expect((error as BadRequestException).getResponse()).toMatchObject({
          code: 'ADD_SIGN_IN_PROOF_REQUIRED',
        });
        expect(link).not.toHaveBeenCalled();
      });

      it('linkMiniPayIdentity > given a minipay_link proof > then it spends it and links (#4417)', async () => {
        const { service, link, reauthProofs } = walletHarness();

        await expect(
          service.linkMiniPayIdentity(USER_ID, {
            ...siwe(),
            reauth_proof: 'proof-m',
          }),
        ).resolves.toMatchObject({ already_linked: false });
        expect(reauthProofs.consume).toHaveBeenCalledWith(
          expect.objectContaining({
            proof: 'proof-m',
            purpose: 'minipay_link',
            userId: USER_ID,
            subject: USER_ID,
          }),
        );
        expect(link).toHaveBeenCalledTimes(1);
      });

      it('linkMiniPayIdentity > given a proof the store rejects > then it refuses and writes no identity (#4417)', async () => {
        const { service, link } = walletHarness({
          consumeResult: { ok: false, reason: 'PROOF_INVALID' },
        });

        const error = await service
          .linkMiniPayIdentity(USER_ID, { ...siwe(), reauth_proof: 'proof-x' })
          .catch((caught: unknown) => caught);

        expect((error as BadRequestException).getResponse()).toMatchObject({
          code: 'ADD_SIGN_IN_PROOF_REQUIRED',
        });
        expect(link).not.toHaveBeenCalled();
      });

      it('PIN: linkMiniPayIdentity > given the caller already owns the wallet > then it needs no proof (#4417)', async () => {
        const { service, link, reauthProofs } = walletHarness({
          ownedByCaller: true,
        });

        await expect(
          service.linkMiniPayIdentity(USER_ID, siwe()),
        ).resolves.toMatchObject({ already_linked: true });
        expect(reauthProofs.consume).not.toHaveBeenCalled();
        expect(link).not.toHaveBeenCalled();
      });

      it('PIN: linkMiniPayIdentity > given a valid minipay_link proof and a wallet another member owns > then it refuses with PARTNER_IDENTITY_TAKEN and spends no proof (#4417)', async () => {
        const { service, link, reauthProofs } = walletHarness({
          ownedByOther: true,
        });

        const error = await service
          .linkMiniPayIdentity(USER_ID, { ...siwe(), reauth_proof: 'proof-m' })
          .catch((caught: unknown) => caught);

        expect(error).toBeInstanceOf(ConflictException);
        expect((error as ConflictException).getResponse()).toMatchObject({
          code: 'PARTNER_IDENTITY_TAKEN',
        });
        expect(reauthProofs.consume).not.toHaveBeenCalled();
        expect(link).not.toHaveBeenCalled();
      });
    });
  });

  // --- unlinkMiniPayIdentity (#1060 Phase 11) -------------------------------
  describe('unlinkMiniPayIdentity', () => {
    const ADDRESS = '0x' + 'd'.repeat(40);

    it('unlinkMiniPayIdentity > given the user has no wallet > then it throws PARTNER_UNLINK_NOT_LINKED', async () => {
      const user = makeUser({
        id_firebase: 'real-uid',
        provider: 'google.com',
      });
      const { service } = makeService({
        userService: { findOne: jest.fn().mockResolvedValue(user) },
        userIdentityService: {
          findByProviderExternal: jest.fn().mockResolvedValue(null),
        },
      });

      await expect(
        service.unlinkMiniPayIdentity(USER_ID),
      ).rejects.toMatchObject({
        response: expect.objectContaining({
          code: 'PARTNER_UNLINK_NOT_LINKED',
        }),
      });
    });

    // Lockout guard: a MiniPay-registered user with no other sign-in method
    // MUST NOT be able to strip their wallet. #4617: it is refused as the main
    // login, like every MiniPay-primary account.
    it('unlinkMiniPayIdentity > given MiniPay is the only sign-in method > then it throws PARTNER_UNLINK_PRIMARY_METHOD', async () => {
      const user = makeUser({
        id_firebase: `minipay:${ADDRESS.toLowerCase()}`,
        provider: 'minipay',
        address: ADDRESS.toLowerCase(),
      });
      const release = jest.fn();
      const { service, userService } = makeService({
        userService: {
          findOne: jest.fn().mockResolvedValue(user),
          update: jest.fn(),
        },
        userIdentityService: {
          findByProviderExternal: jest
            .fn()
            .mockResolvedValue({ user_id: user._id }),
          release,
        },
      });

      await expect(
        service.unlinkMiniPayIdentity(USER_ID),
      ).rejects.toMatchObject({
        response: expect.objectContaining({
          code: 'PARTNER_UNLINK_PRIMARY_METHOD',
        }),
      });
      // Guard runs BEFORE we touch state — no release, no address clear.
      expect(release).not.toHaveBeenCalled();
      expect(userService.update).not.toHaveBeenCalled();
    });

    // #4617: MiniPay sign-in finds this account by its id_firebase, which
    // unlink never changes, so "unlinked" would be false. Refused, untouched.
    it('unlinkMiniPayIdentity > given MiniPay-primary account with a linked google > then it refuses with PARTNER_UNLINK_PRIMARY_METHOD and touches nothing', async () => {
      const user = makeUser({
        id_firebase: `minipay:${ADDRESS.toLowerCase()}`,
        provider: 'minipay',
        address: ADDRESS.toLowerCase(),
        id_google: 'g-uid',
      } as any);
      const release = jest.fn().mockResolvedValue(undefined);
      const { service, userService } = makeService({
        userService: {
          findOne: jest.fn().mockResolvedValue(user),
          update: jest.fn(),
        },
        userIdentityService: {
          findByProviderExternal: jest
            .fn()
            .mockResolvedValue({ user_id: user._id }),
          release,
        },
      });

      await expect(
        service.unlinkMiniPayIdentity(USER_ID),
      ).rejects.toMatchObject({
        response: expect.objectContaining({
          code: 'PARTNER_UNLINK_PRIMARY_METHOD',
        }),
      });
      expect(release).not.toHaveBeenCalled();
      expect(userService.update).not.toHaveBeenCalled();
    });

    it('unlinkMiniPayIdentity > given a firebase-primary account with a linked wallet > then unlink succeeds', async () => {
      const user = makeUser({
        id_firebase: 'real-uid',
        provider: 'google.com',
        address: ADDRESS.toLowerCase(),
      });
      const release = jest.fn().mockResolvedValue(undefined);
      const { service } = makeService({
        userService: {
          findOne: jest.fn().mockResolvedValue(user),
          update: jest.fn().mockResolvedValue({ ...user, address: '' }),
        },
        userIdentityService: {
          findByProviderExternal: jest
            .fn()
            .mockResolvedValue({ user_id: user._id }),
          // #4617: the unlink finds the member's own rows by account.
          listForUser: jest.fn().mockResolvedValue([
            {
              user_id: user._id,
              provider: 'minipay',
              external_user_id: ADDRESS.toLowerCase(),
              released: false,
            },
          ]),
          release,
        },
      });

      await expect(
        service.unlinkMiniPayIdentity(USER_ID),
      ).resolves.toMatchObject({
        unlinked: true,
        linked: false,
      });
      expect(release).toHaveBeenCalledWith({
        user_id: user._id,
        provider: 'minipay',
        external_user_id: ADDRESS.toLowerCase(),
      });
    });
  });

  // --- signInAi -------------------------------------------------------------
  describe('signInAi', () => {
    it('signInAi > given an empty email > then it returns null without querying', async () => {
      const { service, userService } = makeService();

      await expect(service.signInAi('')).resolves.toBeNull();
      expect(userService.findOne).not.toHaveBeenCalled();
    });

    it('signInAi > given a known email > then it returns the matched user', async () => {
      const user = makeUser();
      const { service } = makeService({
        userService: { findOne: jest.fn().mockResolvedValue(user) },
      });

      await expect(service.signInAi('member@gogocash.co')).resolves.toBe(user);
    });

    // The admin caller only checks Boolean(user); a DB error must degrade to
    // null, never leak the upstream error.
    it('signInAi > given the lookup throws > then it returns null', async () => {
      const { service } = makeService({
        userService: {
          findOne: jest.fn().mockRejectedValue(new Error('db down')),
        },
      });

      await expect(service.signInAi('member@gogocash.co')).resolves.toBeNull();
    });
  });

  // --- generateToken / refresh / verifyTempToken ---------------------------
  describe('generateToken', () => {
    // Sessions must be signed with the configured secret and expire — a missing
    // secret or non-expiring token is an auth defect.
    it('generateToken > given a payload > then it signs with JWT_SECRET and a 1d expiry', async () => {
      const { service, jwtService } = makeService();

      const token = await service.generateToken({
        userId: USER_ID,
        firebaseId: 'fb-uid-1',
      });

      expect(token).toBe('signed.jwt.token');
      expect(jwtService.sign).toHaveBeenCalledWith(
        { userId: USER_ID, firebaseId: 'fb-uid-1' },
        expect.objectContaining({ secret: 'test-jwt-secret', expiresIn: '1d' }),
      );
    });
  });

  describe('issueSessionTokens', () => {
    it('issueSessionTokens > given a user payload > then it returns access + refresh tokens', async () => {
      const { service, jwtService } = makeService();

      const tokens = await service.issueSessionTokens({
        userId: USER_ID,
        firebaseId: 'fb-uid-1',
      });

      expect(tokens).toEqual({
        token: 'signed.jwt.token',
        refresh_token: 'signed.refresh.token',
      });
      expect(jwtService.sign).toHaveBeenCalledWith(
        {
          userId: USER_ID,
          firebaseId: 'fb-uid-1',
          session_version: 0,
          typ: 'refresh',
        },
        expect.objectContaining({
          secret: 'test-jwt-secret',
          expiresIn: '30d',
        }),
      );
    });
  });

  /*
   * #1880 — customer session revocation. Before this, `refreshSession` accepted
   * any correctly-signed `typ: 'refresh'` token for a non-disabled user: no
   * `jti`, no denylist, no version, no device binding. A stolen 30-day refresh
   * token could not be revoked by any means short of disabling the account.
   */
  describe('session_version revocation', () => {
    it('given a login > then both tokens carry the account session version', async () => {
      const { service, jwtService } = makeService();

      await service.issueSessionTokens({
        firebaseId: 'fb-uid-1',
        session_version: 7,
        userId: USER_ID,
      });

      for (const call of jwtService.sign.mock.calls) {
        expect(call[0]).toMatchObject({ session_version: 7 });
      }
      expect(jwtService.sign).toHaveBeenCalledTimes(2);
    });

    it('given no version supplied > then it is read from the account rather than assumed', async () => {
      const { service, jwtService } = makeService({
        userService: {
          findOne: jest
            .fn()
            .mockResolvedValue({ ...makeUser(), session_version: 4 }),
        },
      });

      await service.issueSessionTokens({
        firebaseId: 'fb-uid-1',
        userId: USER_ID,
      });

      for (const call of jwtService.sign.mock.calls) {
        expect(call[0]).toMatchObject({ session_version: 4 });
      }
    });

    it('given a refresh token from before a revocation > then it is refused', async () => {
      const { service, jwtService } = makeService({
        userService: {
          findOne: jest
            .fn()
            .mockResolvedValue({ ...makeUser(), session_version: 5 }),
        },
      });
      jwtService.verify.mockReturnValue({
        firebaseId: 'fb-uid-1',
        session_version: 4,
        typ: 'refresh',
        userId: USER_ID,
      });

      await expect(service.refreshSession('stale.refresh')).rejects.toThrow(
        'Invalid or expired refresh token',
      );
    });

    it('given a legacy refresh token and an unrevoked account > then it still works', async () => {
      // Expand/migrate/contract: tokens already in the wild carry no version,
      // and rows predating the field have none. Both read 0, so deploying this
      // signs nobody out.
      const { service, jwtService } = makeService({
        userService: { findOne: jest.fn().mockResolvedValue(makeUser()) },
      });
      jwtService.verify.mockReturnValue({
        firebaseId: 'fb-uid-1',
        typ: 'refresh',
        userId: USER_ID,
      });

      await expect(
        service.refreshSession('legacy.refresh'),
      ).resolves.toMatchObject({ userId: USER_ID });
    });

    it('given sign out everywhere > then the account version is incremented atomically', async () => {
      const incrementSessionVersion = jest.fn().mockResolvedValue(3);
      const { service } = makeService({
        userService: { incrementSessionVersion },
      });

      await expect(service.revokeAllSessions(USER_ID)).resolves.toEqual({
        session_version: 3,
      });

      // $inc, never read-then-write: two concurrent revocations that both read
      // the same version would leave one caller believing it had revoked.
      expect(incrementSessionVersion).toHaveBeenCalledTimes(1);
      // SEC-7 — the same write records WHEN, for the Firebase-token half.
      expect(incrementSessionVersion).toHaveBeenCalledWith(
        expect.anything(),
        expect.any(Date),
      );
    });

    /*
     * SEC-7 — a Firebase ID token carries no session_version, and gogocash-api
     * holds no Firebase Admin credential, so Firebase-side revocation is a
     * no-op here. A device that still held a Firebase login after "sign out
     * everywhere" could therefore exchange it for a brand-new backend session.
     * `auth_time` is when that login was made and survives token refresh, so
     * comparing it with the stored revocation time ends those logins.
     */
    describe('Firebase logins made before sign out everywhere (SEC-7)', () => {
      const REVOKED_AT = new Date('2026-10-17T03:00:00.500Z');
      const epochSeconds = (iso: string) =>
        Math.floor(new Date(iso).getTime() / 1000);

      const serviceWithRevokedAccount = () => {
        const existing = {
          ...makeUser({ id_firebase: 'fb-uid-1', provider: 'google.com' }),
          sessions_revoked_at: REVOKED_AT,
        };
        return makeService({
          userService: {
            findOne: jest.fn().mockResolvedValue(existing),
            update: jest.fn().mockResolvedValue(existing),
          },
        });
      };

      it('given a login made before the revocation > then it cannot mint a new session', async () => {
        const { service, userService, jwtService } =
          serviceWithRevokedAccount();
        verifyIdTokenMock.mockResolvedValue({
          uid: 'fb-uid-1',
          auth_time: epochSeconds('2026-10-17T02:59:59.000Z'),
          firebase: { sign_in_provider: 'google.com' },
        });

        await expect(
          service.signInFirebase('stale-device-token', {
            country: 'TH',
          } as any),
        ).rejects.toMatchObject({
          response: expect.objectContaining({ code: 'SESSION_REVOKED' }),
        });
        expect(jwtService.sign).not.toHaveBeenCalled();
        expect(userService.update).not.toHaveBeenCalled();
      });

      it('given a login with no auth_time on a revoked account > then it fails closed', async () => {
        const { service, jwtService } = serviceWithRevokedAccount();
        verifyIdTokenMock.mockResolvedValue({
          uid: 'fb-uid-1',
          firebase: { sign_in_provider: 'google.com' },
        });

        await expect(
          service.signInFirebase('no-auth-time', { country: 'TH' } as any),
        ).rejects.toBeInstanceOf(UnauthorizedException);
        expect(jwtService.sign).not.toHaveBeenCalled();
      });

      it('given a login made in the same second as the revocation > then it signs in', async () => {
        // Whole-second comparison, as Firebase's own checkRevoked does: the
        // member who signs straight back in must not be bounced by sub-second
        // skew between Google's clock and ours.
        const { service } = serviceWithRevokedAccount();
        verifyIdTokenMock.mockResolvedValue({
          uid: 'fb-uid-1',
          auth_time: epochSeconds('2026-10-17T03:00:00.000Z'),
          firebase: { sign_in_provider: 'google.com' },
        });

        await expect(
          service.signInFirebase('fresh-login', { country: 'TH' } as any),
        ).resolves.toMatchObject({ auth_flow: 'login' });
      });

      it('given a login made after the revocation > then it signs in', async () => {
        const { service } = serviceWithRevokedAccount();
        verifyIdTokenMock.mockResolvedValue({
          uid: 'fb-uid-1',
          auth_time: epochSeconds('2026-10-17T03:05:00.000Z'),
          firebase: { sign_in_provider: 'google.com' },
        });

        await expect(
          service.signInFirebase('fresh-login', { country: 'TH' } as any),
        ).resolves.toMatchObject({ auth_flow: 'login' });
      });
    });

    it('given sign out everywhere for an unknown account > then it refuses rather than creating state', async () => {
      const { service } = makeService({
        userService: {
          incrementSessionVersion: jest.fn().mockResolvedValue(null),
        },
      });

      await expect(service.revokeAllSessions(USER_ID)).rejects.toBeTruthy();
    });

    /*
     * Sign out everywhere also ends the account's Firebase sessions, so a
     * device still holding a Firebase login cannot mint a new backend session
     * from it. Best effort: the session_version bump is the authoritative
     * revocation and must never wait on, or fail because of, Google.
     */
    describe('Firebase session revocation', () => {
      const revokeRefreshTokens = jest.fn();
      const CREDENTIAL_ENV = 'FIREBASE_SERVICE_ACCOUNT_JSON';
      let savedCredential: string | undefined;

      beforeEach(() => {
        revokeRefreshTokens.mockReset().mockResolvedValue(undefined);
        (getAdminAuth as jest.Mock).mockImplementation(() => ({
          verifyIdToken: verifyIdTokenMock,
          revokeRefreshTokens,
        }));
        savedCredential = process.env[CREDENTIAL_ENV];
        // Presence is all the service checks; the provider itself is mocked.
        process.env[CREDENTIAL_ENV] = 'configured-in-test';
      });

      afterEach(() => {
        (getAdminAuth as jest.Mock).mockImplementation(() => ({
          verifyIdToken: verifyIdTokenMock,
        }));
        if (savedCredential === undefined) delete process.env[CREDENTIAL_ENV];
        else process.env[CREDENTIAL_ENV] = savedCredential;
      });

      const linkedAccount = () => ({
        ...makeUser({ id_firebase: 'fb-main', id_password: 'fb-password' }),
        id_google: 'fb-google',
        id_facebook: ' fb-facebook ',
        // A phone login that is also the main login must be revoked once.
        firebase_phone_uids: ['fb-phone', 'fb-main'],
      });

      it('given linked Firebase logins > then revokes each one once, after the version bump', async () => {
        const order: string[] = [];
        const incrementSessionVersion = jest.fn(async () => {
          order.push('increment');
          return 4;
        });
        revokeRefreshTokens.mockImplementation(async (uid: string) => {
          order.push(`revoke:${uid}`);
        });
        const { service } = makeService({
          userService: {
            incrementSessionVersion,
            findOne: jest.fn().mockResolvedValue(linkedAccount()),
          },
        });

        await expect(service.revokeAllSessions(USER_ID)).resolves.toEqual({
          session_version: 4,
        });

        expect(
          revokeRefreshTokens.mock.calls.map(([uid]) => uid).sort(),
        ).toEqual(
          [
            'fb-facebook',
            'fb-google',
            'fb-main',
            'fb-password',
            'fb-phone',
          ].sort(),
        );
        expect(order[0]).toBe('increment');
      });

      it('given stand-in ids from logins that never touch Firebase > then none is sent to Firebase', async () => {
        const { service } = makeService({
          userService: {
            findOne: jest.fn().mockResolvedValue({
              ...makeUser({ id_firebase: `line_${USER_ID}` }),
              id_google: 'fb-google',
              id_password: 'email_member@gogocash.co',
            }),
          },
        });

        await service.revokeAllSessions(USER_ID);

        expect(revokeRefreshTokens.mock.calls.map(([uid]) => uid)).toEqual([
          'fb-google',
        ]);
      });

      it('given Firebase refuses a revocation > then the local revocation still succeeds and the failure is logged', async () => {
        revokeRefreshTokens.mockImplementation(async (uid: string) => {
          if (uid === 'fb-google') {
            throw Object.assign(new Error('upstream unavailable'), {
              code: 'auth/internal-error',
            });
          }
        });
        const { service } = makeService({
          userService: {
            incrementSessionVersion: jest.fn().mockResolvedValue(9),
            findOne: jest.fn().mockResolvedValue(linkedAccount()),
          },
        });
        const logError = jest
          .spyOn((service as any).logger, 'error')
          .mockImplementation(() => undefined);

        await expect(service.revokeAllSessions(USER_ID)).resolves.toEqual({
          session_version: 9,
        });

        // The other logins are still revoked.
        expect(revokeRefreshTokens).toHaveBeenCalledTimes(5);
        expect(logError).toHaveBeenCalledTimes(1);
        const [message] = logError.mock.calls[0] as [string];
        // P-L3 (#5862): the account by the last 6 characters of its id.
        expect(message).toContain(`userRef=${USER_ID.slice(-6)}`);
        expect(message).not.toContain(USER_ID);
        expect(message).toContain('auth/internal-error');
        // The Firebase uid is an identifier; the account reference is enough.
        expect(message).not.toContain('fb-google');
      });

      it('given a login Firebase no longer has > then it is not reported as a failure', async () => {
        revokeRefreshTokens.mockImplementation(async (uid: string) => {
          if (uid === 'fb-phone') {
            throw Object.assign(new Error('no such user'), {
              code: 'auth/user-not-found',
            });
          }
        });
        const { service } = makeService({
          userService: {
            findOne: jest.fn().mockResolvedValue(linkedAccount()),
          },
        });
        const logError = jest
          .spyOn((service as any).logger, 'error')
          .mockImplementation(() => undefined);

        await expect(service.revokeAllSessions(USER_ID)).resolves.toEqual({
          session_version: 1,
        });
        expect(logError).not.toHaveBeenCalled();
      });

      it('given a login only the cutover secondary project has > then it is revoked there', async () => {
        const secondaryRevoke = jest.fn().mockResolvedValue(undefined);
        (getSecondaryAdminAuth as jest.Mock).mockReturnValue({
          revokeRefreshTokens: secondaryRevoke,
        });
        revokeRefreshTokens.mockImplementation(async (uid: string) => {
          if (uid === 'fb-phone') {
            throw Object.assign(new Error('no such user'), {
              code: 'auth/user-not-found',
            });
          }
        });
        const { service } = makeService({
          userService: {
            findOne: jest.fn().mockResolvedValue(linkedAccount()),
          },
        });
        const logError = jest
          .spyOn((service as any).logger, 'error')
          .mockImplementation(() => undefined);

        try {
          await service.revokeAllSessions(USER_ID);
        } finally {
          (getSecondaryAdminAuth as jest.Mock).mockReturnValue(null);
        }
        expect(secondaryRevoke.mock.calls.map(([uid]) => uid)).toEqual([
          'fb-phone',
        ]);
        expect(logError).not.toHaveBeenCalled();
      });

      it('given Google never answers > then sign out everywhere still returns', async () => {
        jest.useFakeTimers();
        try {
          revokeRefreshTokens.mockImplementation(
            () => new Promise<void>(() => undefined),
          );
          const { service } = makeService({
            userService: {
              incrementSessionVersion: jest.fn().mockResolvedValue(3),
              findOne: jest.fn().mockResolvedValue(linkedAccount()),
            },
          });
          const logError = jest
            .spyOn((service as any).logger, 'error')
            .mockImplementation(() => undefined);

          const pending = service.revokeAllSessions(USER_ID);
          await jest.advanceTimersByTimeAsync(10_000);
          await expect(pending).resolves.toEqual({ session_version: 3 });
          expect(logError).toHaveBeenCalled();
          expect(String(logError.mock.calls[0]?.[0])).toContain('timeout');
        } finally {
          jest.useRealTimers();
        }
      });

      it('given the account read fails > then the local revocation still succeeds', async () => {
        const { service } = makeService({
          userService: {
            incrementSessionVersion: jest.fn().mockResolvedValue(2),
            findOne: jest.fn().mockRejectedValue(new Error('db down')),
          },
        });
        jest
          .spyOn((service as any).logger, 'error')
          .mockImplementation(() => undefined);

        await expect(service.revokeAllSessions(USER_ID)).resolves.toEqual({
          session_version: 2,
        });
        expect(revokeRefreshTokens).not.toHaveBeenCalled();
      });

      it('given no Firebase Admin credential on this process > then it skips the privileged call instead of failing', async () => {
        delete process.env[CREDENTIAL_ENV];
        const savedAdc = process.env.GOOGLE_APPLICATION_CREDENTIALS;
        delete process.env.GOOGLE_APPLICATION_CREDENTIALS;
        const { service } = makeService({
          userService: {
            incrementSessionVersion: jest.fn().mockResolvedValue(5),
            findOne: jest.fn().mockResolvedValue(linkedAccount()),
          },
        });
        const logWarn = jest
          .spyOn((service as any).logger, 'warn')
          .mockImplementation(() => undefined);

        try {
          await expect(service.revokeAllSessions(USER_ID)).resolves.toEqual({
            session_version: 5,
          });
        } finally {
          if (savedAdc !== undefined) {
            process.env.GOOGLE_APPLICATION_CREDENTIALS = savedAdc;
          }
        }
        expect(revokeRefreshTokens).not.toHaveBeenCalled();
        expect(logWarn).toHaveBeenCalledWith(
          expect.stringContaining('Firebase Admin credential'),
        );
      });

      it('given an unknown account > then Firebase is never called', async () => {
        const findOne = jest.fn();
        const { service } = makeService({
          userService: {
            incrementSessionVersion: jest.fn().mockResolvedValue(null),
            findOne,
          },
        });

        await expect(service.revokeAllSessions(USER_ID)).rejects.toBeTruthy();
        expect(findOne).not.toHaveBeenCalled();
        expect(revokeRefreshTokens).not.toHaveBeenCalled();
      });
    });
  });

  describe('refreshSession', () => {
    it('refreshSession > given a valid refresh token > then it returns a new access + refresh pair', async () => {
      const existing = makeUser();
      const { service, jwtService, userService } = makeService({
        userService: {
          findOne: jest.fn().mockResolvedValue(existing),
        },
      });
      jwtService.verify.mockReturnValue({
        userId: USER_ID,
        firebaseId: 'fb-uid-1',
        typ: 'refresh',
      });

      await expect(service.refreshSession('old.refresh')).resolves.toEqual({
        // #1496 — the controller consumes userId for the consent link and
        // strips it before the response; the controller spec pins that.
        userId: USER_ID,
        token: 'signed.jwt.token',
        refresh_token: 'signed.refresh.token',
      });
      expect(userService.findOne).toHaveBeenCalled();
    });

    it('refreshSession > given an access token (wrong typ) > then it throws UnauthorizedException', async () => {
      const { service, jwtService } = makeService();
      jwtService.verify.mockReturnValue({
        userId: USER_ID,
        firebaseId: 'fb-uid-1',
      });

      await expect(service.refreshSession('access.jwt')).rejects.toBeInstanceOf(
        UnauthorizedException,
      );
    });

    it('refreshSession > given an expired/forged refresh token > then it throws UnauthorizedException', async () => {
      const { service, jwtService } = makeService();
      jwtService.verify.mockImplementation(() => {
        throw new Error('jwt expired');
      });

      await expect(
        service.refreshSession('expired.refresh'),
      ).rejects.toBeInstanceOf(UnauthorizedException);
    });

    it('refreshSession > given a disabled user > then it throws UnauthorizedException', async () => {
      const { service, jwtService } = makeService({
        userService: {
          findOne: jest.fn().mockResolvedValue(makeUser({ disabled: true })),
        },
      });
      jwtService.verify.mockReturnValue({
        userId: USER_ID,
        firebaseId: 'fb-uid-1',
        typ: 'refresh',
      });

      await expect(
        service.refreshSession('refresh.for.disabled'),
      ).rejects.toBeInstanceOf(UnauthorizedException);
    });

    it('refreshSession > given an account whose password login moved on an email change > then the new pair carries the current password login (#3664)', async () => {
      const existing = makeUser({
        id_firebase: 'pw-old',
        provider: 'password',
        id_password: 'pw-new',
        retired_password_uids: ['pw-old'],
      });
      const { service, jwtService } = makeService({
        userService: { findOne: jest.fn().mockResolvedValue(existing) },
      });
      jwtService.verify.mockReturnValue({
        userId: USER_ID,
        firebaseId: 'pw-old',
        passwordLoginId: 'pw-stale',
        typ: 'refresh',
      });

      await service.refreshSession('old.refresh');

      const claims = jwtService.sign.mock.calls.map(([payload]) => payload);
      expect(claims).toHaveLength(2);
      for (const claim of claims) {
        expect(claim).toMatchObject({
          firebaseId: 'pw-old',
          passwordLoginId: 'pw-new',
        });
      }
    });

    it('refreshSession > given a retired password login with no replacement (#3664) > then the new pair carries an empty passwordLoginId', async () => {
      const existing = makeUser({
        id_firebase: 'pw-old',
        provider: 'password',
        retired_password_uids: ['pw-old'],
      });
      const { service, jwtService } = makeService({
        userService: { findOne: jest.fn().mockResolvedValue(existing) },
      });
      jwtService.verify.mockReturnValue({
        userId: USER_ID,
        firebaseId: 'pw-old',
        passwordLoginId: 'pw-stale',
        typ: 'refresh',
      });

      await service.refreshSession('old.refresh');

      const claims = jwtService.sign.mock.calls.map(([payload]) => payload);
      expect(claims).toHaveLength(2);
      for (const claim of claims) {
        expect(claim).toHaveProperty('passwordLoginId', '');
      }
    });
  });

  describe('verifyTempToken', () => {
    it('verifyTempToken > given a valid otp_verified token > then it returns the email', async () => {
      const { service, jwtService } = makeService();
      jwtService.verify.mockReturnValue({
        type: 'otp_verified',
        email: 'otp@gogocash.co',
      });

      await expect(service.verifyTempToken('temp')).resolves.toEqual({
        email: 'otp@gogocash.co',
      });
    });

    // A token of the wrong type must be rejected so a non-OTP token can't be
    // replayed into the LINE email-linking flow.
    it('verifyTempToken > given a token with the wrong type > then it throws UnauthorizedException', async () => {
      const { service, jwtService } = makeService();
      jwtService.verify.mockReturnValue({ type: 'access', email: 'x@y.co' });

      const rejection = service.verifyTempToken('temp');
      await expect(rejection).rejects.toBeInstanceOf(UnauthorizedException);
      await expect(rejection).rejects.toMatchObject({
        status: 401,
        message: 'Invalid or expired temporary token',
      });
    });

    it('verifyTempToken > given verify throws (expired/forged) > then it throws UnauthorizedException', async () => {
      const { service, jwtService } = makeService();
      jwtService.verify.mockImplementation(() => {
        throw new Error('jwt expired');
      });

      await expect(service.verifyTempToken('temp')).rejects.toBeInstanceOf(
        UnauthorizedException,
      );
    });
  });

  // --- issueSiweNonce -------------------------------------------------------
  describe('issueSiweNonce', () => {
    const ADDRESS = '0x' + 'a'.repeat(40);

    // The issued nonce must be a non-trivial random hex string AND be persisted
    // bound to the requesting address, otherwise the single-use + address-bound
    // replay defence has nothing to consume.
    it('issueSiweNonce > when called with an address > then it persists a random hex nonce bound to that address', async () => {
      const { service, siweNonceModel } = makeService();

      const { nonce } = await service.issueSiweNonce(ADDRESS);

      expect(nonce).toMatch(/^[0-9a-f]{32}$/);
      expect(siweNonceModel.create).toHaveBeenCalledWith({
        address: ADDRESS.toLowerCase(),
        nonce,
      });
    });

    it('issueSiweNonce > given a mixed-case address > then it stores the lowercase form', async () => {
      const { service, siweNonceModel } = makeService();
      const mixed = '0x' + 'Ab'.repeat(20);

      await service.issueSiweNonce(mixed);

      expect(siweNonceModel.create).toHaveBeenCalledWith({
        address: mixed.toLowerCase(),
        nonce: expect.stringMatching(/^[0-9a-f]{32}$/),
      });
    });

    it('issueSiweNonce > given a missing/invalid address > then it rejects with BadRequestException', async () => {
      const { service, siweNonceModel } = makeService();

      await expect(service.issueSiweNonce('')).rejects.toBeInstanceOf(
        BadRequestException,
      );
      await expect(
        service.issueSiweNonce('not-an-address'),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(siweNonceModel.create).not.toHaveBeenCalled();
    });

    it('issueSiweNonce > given MiniPay is disabled > then it fails before persisting a nonce', async () => {
      process.env.MINIPAY_ENABLED = 'false';
      const { service, siweNonceModel } = makeService();

      await expect(service.issueSiweNonce(ADDRESS)).rejects.toBeInstanceOf(
        ServiceUnavailableException,
      );
      expect(siweNonceModel.create).not.toHaveBeenCalled();
    });
  });
});

// --- helpers ----------------------------------------------------------------
// Recreate the exact HMAC the service computes so a "valid signature" fixture
// is genuinely valid against the real crypto path (no mocking of crypto).
function signTelegram(
  payload: Record<string, unknown>,
  botToken: string,
): string {
  // Strip the `hash` field (it is what we are recomputing) without binding an
  // unused variable.
  const rest: Record<string, unknown> = { ...payload };
  delete rest.hash;
  const dataCheckString = Object.keys(rest)
    .sort()
    .map((key) => `${key}=${rest[key]}`)
    .join('\n');
  const secretKey = createHash('sha256').update(botToken).digest();
  return createHmac('sha256', secretKey).update(dataCheckString).digest('hex');
}

function signedTelegramAuthDto(
  botToken: string,
  overrides: Partial<Omit<TelegramAuthDto, 'hash'>> = {},
): TelegramAuthDto {
  // GoGoCash sibling fields are never part of Telegram's HMAC.
  const {
    age_attested,
    market,
    referral_id,
    terms_content_sha256,
    terms_version,
    ...telegramFields
  } = overrides;
  const unsignedPayload = {
    id: 1,
    first_name: 'A',
    auth_date: 1_700_000_000,
    ...telegramFields,
  } satisfies Omit<TelegramAuthDto, 'hash'>;

  return {
    ...unsignedPayload,
    ...(age_attested !== undefined ? { age_attested } : {}),
    ...(market !== undefined ? { market } : {}),
    ...(referral_id !== undefined ? { referral_id } : {}),
    ...(terms_content_sha256 !== undefined ? { terms_content_sha256 } : {}),
    ...(terms_version !== undefined ? { terms_version } : {}),
    hash: signTelegram(unsignedPayload, botToken),
  };
}

// Build a signed Telegram Mini App initData query string using the CORRECT
// WebAppData-keyed HMAC (secret = HMAC_SHA256(key="WebAppData", msg=botToken)),
// which is a DIFFERENT algorithm from the widget's SHA256(botToken) above. This
// mirrors the fixture builder in telegram-initdata.spec.ts so the service's real
// verifyTelegramInitData path is exercised against a genuinely valid signature.
function signMiniAppInitData(
  params: Record<string, string>,
  botToken: string,
): string {
  const dataCheckString = Object.keys(params)
    .filter((k) => k !== 'hash' && k !== 'signature')
    .sort()
    .map((k) => `${k}=${params[k]}`)
    .join('\n');
  const secretKey = createHmac('sha256', 'WebAppData')
    .update(botToken)
    .digest();
  const hash = createHmac('sha256', secretKey)
    .update(dataCheckString)
    .digest('hex');
  const usp = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) usp.set(k, v);
  usp.set('hash', hash);
  return usp.toString();
}
