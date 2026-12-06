import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { createHash, createHmac } from 'crypto';

// Same isolation contract as auth.service.spec.ts: axios (LINE HTTP) and
// Firebase token verification are mocked, crypto stays REAL so the Telegram HMAC
// check is exercised for real.
jest.mock('axios', () => ({
  __esModule: true,
  default: { post: jest.fn(), get: jest.fn() },
  post: jest.fn(),
  get: jest.fn(),
}));

const verifyIdTokenMock = jest.fn();
jest.mock('firebase-admin', () => ({
  __esModule: true,
  auth: () => ({ verifyIdToken: verifyIdTokenMock }),
}));
jest.mock('./firebase-admin.provider', () => ({
  __esModule: true,
  getAdminAuth: jest.fn(() => ({ verifyIdToken: verifyIdTokenMock })),
  verifyFirebaseIdToken: jest.fn((token: string) => verifyIdTokenMock(token)),
  verifyFirebaseIdTokenWithProject: jest.fn(async (token: string) => ({
    decoded: await verifyIdTokenMock(token),
    project: 'primary',
  })),
}));

import axios from 'axios';
import { ADD_SIGN_IN_STEP_UP_ENABLED_ENV, AuthService } from './auth.service';
import { TelegramAuthDto } from './dto/auth.dto';
import { FIREBASE_LOGIN_FIELDS } from './social-link-policy';
import { MongoMobileAuthHandoffAdapter } from './mobile-auth-handoff.mongo.adapter';
import { MongoSiweNonceAdapter } from './siwe-nonce.mongo.adapter';
import { MongoTelegramAuthReplayAdapter } from './telegram-auth-replay.mongo.adapter';

const USER_ID = '507f191e810c19729de860ea';

type MockUser = Record<string, unknown> & {
  _id: unknown;
  disabled?: boolean;
};

function makeUser(overrides: Partial<MockUser> = {}): MockUser {
  return {
    _id: USER_ID,
    id_firebase: 'line_U123',
    provider: 'line',
    id_line: 'U123',
    disabled: false,
    ...overrides,
  };
}

function makeService(
  overrides: {
    userService?: Partial<Record<string, jest.Mock>>;
    config?: Record<string, string>;
    reauthProofs?: { issue: jest.Mock; consume: jest.Mock };
  } = {},
) {
  const userService = {
    findOne: jest.fn(),
    // #4336 review round 1 F2: the raw merge-link read every sign-in,
    // refresh and hand-off makes. Default: never merged.
    findMergeLink: jest.fn(async (id: unknown) => ({ _id: id })),
    update: jest.fn(),
    countBy: jest.fn().mockResolvedValue(0),
    firebaseLoginHeldByAnotherAccount: jest.fn().mockResolvedValue(false),
    claimVerifiedPhone: jest.fn(),
    claimSocialIdentity: jest.fn(),
    releaseSocialIdentity: jest.fn(),
    createFromFirebase: jest.fn(),
    ...overrides.userService,
  };

  const jwtService = {
    sign: jest.fn().mockReturnValue('jwt'),
    verify: jest.fn(),
  };
  const pointModel: any = jest.fn();
  pointModel.findOne = jest.fn();
  const siweNonceModel = { create: jest.fn(), findOneAndDelete: jest.fn() };

  // Faithful single-use ledger: `null` pre-image means this call inserted (first
  // redemption); a document means the signature was already burned.
  const telegramReplayStore = new Set<string>();
  const telegramAuthReplayModel = {
    findOneAndUpdate: jest.fn(async (filter: { signature_digest?: string }) => {
      const digest = String(filter?.signature_digest ?? '');
      if (telegramReplayStore.has(digest)) return { signature_digest: digest };
      telegramReplayStore.add(digest);
      return null;
    }),
  };

  const configStore: Record<string, string> = {
    'env.JWT_SECRET': 'test-jwt-secret',
    'env.LINE_CHANNEL_ID': 'channel',
    ...overrides.config,
  };

  const mobileAuthHandoffModel = {
    create: jest.fn(),
    findOneAndDelete: jest.fn(),
  };

  const service = new AuthService(
    { get: jest.fn((key: string) => configStore[key]) } as any,
    userService as any,
    jwtService as any,
    new MongoSiweNonceAdapter(siweNonceModel as any),
    new MongoTelegramAuthReplayAdapter(telegramAuthReplayModel as any),
    new MongoMobileAuthHandoffAdapter(mobileAuthHandoffModel as any),
    { registerVerified: jest.fn() } as any,
    {
      currentTermsTarget: jest.fn().mockResolvedValue({
        version: '2.2',
        contentSha256: 'a'.repeat(64),
        effectiveAt: '2026-08-02T00:00:00.000Z',
      }),
    } as any,
    undefined,
    overrides.reauthProofs as any,
  );

  return { service, userService, telegramAuthReplayModel };
}

function signTelegram(
  payload: Record<string, unknown>,
  botToken: string,
): string {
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
  const unsigned = {
    id: 77,
    first_name: 'A',
    auth_date: Math.floor(Date.now() / 1000),
    ...overrides,
  } satisfies Omit<TelegramAuthDto, 'hash'>;
  return { ...unsigned, hash: signTelegram(unsigned, botToken) };
}

/** LINE verify + profile responses keyed by URL. */
function mockLineHttp({
  clientId = 'channel',
  profileUserId = 'U999',
}: { clientId?: string; profileUserId?: string } = {}) {
  (axios.get as jest.Mock).mockImplementation(async (url: string) => {
    if (url.includes('oauth2/v2.1/verify')) {
      return { data: { client_id: clientId, expires_in: 3600 } };
    }
    if (url.includes('v2/profile')) {
      return { data: { userId: profileUserId, displayName: 'LINE User' } };
    }
    throw new Error(`unexpected URL ${url}`);
  });
}

beforeEach(() => {
  jest.clearAllMocks();
  verifyIdTokenMock.mockReset();
  delete process.env.TELEGRAM_LOGIN_BOT_TOKEN;
  process.env.JWT_SECRET = 'test-jwt-secret';
});

describe('AuthService social linking', () => {
  describe('linkFirebaseSocialIdentity', () => {
    it('given a Google token on a LINE account > then it claims id_google and leaves id_firebase alone', async () => {
      const user = makeUser();
      const { service, userService } = makeService();
      userService.findOne.mockResolvedValue(user);
      userService.claimSocialIdentity.mockResolvedValue({
        ...user,
        id_google: 'g-uid',
      });
      verifyIdTokenMock.mockResolvedValue({
        uid: 'g-uid',
        firebase: { sign_in_provider: 'google.com' },
      });

      const result = await service.linkFirebaseSocialIdentity('tok', USER_ID);

      expect(userService.claimSocialIdentity).toHaveBeenCalledWith(
        USER_ID,
        'id_google',
        'g-uid',
      );
      // The primary credential must survive: it is what the JWT identity binds to.
      expect(userService.update).not.toHaveBeenCalled();
      expect(result).toMatchObject({
        provider: 'google',
        already_linked: false,
        links: { google: true, line: true, facebook: false, telegram: false },
      });
    });

    it('given a phone credential > then it refuses with 400', async () => {
      const { service, userService } = makeService();
      verifyIdTokenMock.mockResolvedValue({
        uid: 'p-uid',
        firebase: { sign_in_provider: 'phone' },
      });

      await expect(
        service.linkFirebaseSocialIdentity('tok', USER_ID),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(userService.claimSocialIdentity).not.toHaveBeenCalled();
    });

    it('given an unverifiable token > then it refuses with 401', async () => {
      const { service } = makeService();
      verifyIdTokenMock.mockRejectedValue(new Error('bad token'));

      await expect(
        service.linkFirebaseSocialIdentity('tok', USER_ID),
      ).rejects.toBeInstanceOf(UnauthorizedException);
    });

    it('given the identity belongs to another member > then it refuses with 409', async () => {
      const { service, userService } = makeService();
      userService.findOne.mockResolvedValue(makeUser());
      userService.firebaseLoginHeldByAnotherAccount.mockResolvedValue(true);
      verifyIdTokenMock.mockResolvedValue({
        uid: 'taken-uid',
        firebase: { sign_in_provider: 'facebook.com' },
      });

      await expect(
        service.linkFirebaseSocialIdentity('tok', USER_ID),
      ).rejects.toMatchObject({
        response: { code: 'SOCIAL_LINK_IDENTITY_TAKEN' },
      });
      await expect(
        service.linkFirebaseSocialIdentity('tok', USER_ID),
      ).rejects.toBeInstanceOf(ConflictException);
      expect(userService.claimSocialIdentity).not.toHaveBeenCalled();
    });

    /**
     * #2804 — the uid is another member's MAIN login (`id_firebase`), their
     * email-password login, or their link under the other provider. None of
     * those is the same field, so a same-field check waved it through and one
     * Google login ended up on two accounts.
     */
    it.each(['google.com', 'facebook.com'])(
      'given a %s uid that another member signs in with > then it searches every Firebase login field, refuses with 409 and never claims',
      async (signInProvider) => {
        const { service, userService } = makeService();
        const user = makeUser();
        userService.findOne.mockResolvedValue(user);
        userService.firebaseLoginHeldByAnotherAccount.mockResolvedValue(true);
        verifyIdTokenMock.mockResolvedValue({
          uid: 'other-members-main-uid',
          firebase: { sign_in_provider: signInProvider },
        });

        await expect(
          service.linkFirebaseSocialIdentity('tok', USER_ID),
        ).rejects.toMatchObject({
          response: { code: 'SOCIAL_LINK_IDENTITY_TAKEN' },
        });
        // Not only the same field: the uid may be the other member's
        // id_firebase or id_password, which a same-field check never saw.
        expect(
          userService.firebaseLoginHeldByAnotherAccount,
        ).toHaveBeenCalledWith(
          user._id,
          'other-members-main-uid',
          FIREBASE_LOGIN_FIELDS,
        );
        expect(userService.countBy).not.toHaveBeenCalled();
        expect(userService.claimSocialIdentity).not.toHaveBeenCalled();
      },
    );

    /**
     * Sign-in matches id_firebase before any other field, so this account
     * already owns the login. A stale copy of the uid in another account's
     * link field (the state #2804 let links create) must not block its owner;
     * only other accounts' id_firebase and the field being written are
     * searched.
     */
    it("given the uid is this member's own main login under another provider > then it skips other link fields and links", async () => {
      // Registered with Facebook; the same Firebase login also carries Google,
      // so the Google token has the uid already in this account's id_firebase.
      const user = makeUser({
        id_firebase: 'shared-uid',
        provider: 'facebook.com',
        id_line: undefined,
      });
      const { service, userService } = makeService();
      userService.findOne.mockResolvedValue(user);
      userService.claimSocialIdentity.mockResolvedValue({
        ...user,
        id_google: 'shared-uid',
      });
      verifyIdTokenMock.mockResolvedValue({
        uid: 'shared-uid',
        firebase: { sign_in_provider: 'google.com' },
      });

      await expect(
        service.linkFirebaseSocialIdentity('tok', USER_ID),
      ).resolves.toMatchObject({ provider: 'google', already_linked: false });
      expect(
        userService.firebaseLoginHeldByAnotherAccount,
      ).toHaveBeenCalledWith(user._id, 'shared-uid', [
        'id_firebase',
        'id_google',
      ]);
      expect(userService.claimSocialIdentity).toHaveBeenCalledWith(
        USER_ID,
        'id_google',
        'shared-uid',
      );
    });

    it('given who else holds the uid cannot be checked > then it fails without claiming', async () => {
      const { service, userService } = makeService();
      userService.findOne.mockResolvedValue(makeUser());
      userService.firebaseLoginHeldByAnotherAccount.mockRejectedValue(
        new Error('mongo timeout'),
      );
      verifyIdTokenMock.mockResolvedValue({
        uid: 'g-uid',
        firebase: { sign_in_provider: 'google.com' },
      });

      await expect(
        service.linkFirebaseSocialIdentity('tok', USER_ID),
      ).rejects.toThrow('mongo timeout');
      expect(userService.claimSocialIdentity).not.toHaveBeenCalled();
    });

    it('given the same identity is already linked > then it succeeds without a write', async () => {
      const { service, userService } = makeService();
      userService.findOne.mockResolvedValue(makeUser({ id_google: 'g-uid' }));
      verifyIdTokenMock.mockResolvedValue({
        uid: 'g-uid',
        firebase: { sign_in_provider: 'google.com' },
      });

      const result = await service.linkFirebaseSocialIdentity('tok', USER_ID);

      expect(result).toMatchObject({ already_linked: true });
      expect(userService.claimSocialIdentity).not.toHaveBeenCalled();
      expect(
        userService.firebaseLoginHeldByAnotherAccount,
      ).not.toHaveBeenCalled();
    });

    it('given Google is the primary credential with no mirror field > then linking the same uid is idempotent', async () => {
      const { service, userService } = makeService();
      userService.findOne.mockResolvedValue(
        makeUser({
          id_firebase: 'g-uid',
          provider: 'google.com',
          id_google: undefined,
          id_line: undefined,
        }),
      );
      verifyIdTokenMock.mockResolvedValue({
        uid: 'g-uid',
        firebase: { sign_in_provider: 'google.com' },
      });

      await expect(
        service.linkFirebaseSocialIdentity('tok', USER_ID),
      ).resolves.toMatchObject({
        already_linked: true,
        links: { google: true },
      });
      expect(userService.claimSocialIdentity).not.toHaveBeenCalled();
    });

    it('given Google is the primary credential > then a different Google uid cannot be added as a second identity', async () => {
      const { service, userService } = makeService();
      userService.findOne.mockResolvedValue(
        makeUser({
          id_firebase: 'primary-google-uid',
          provider: 'google.com',
          id_google: undefined,
          id_line: undefined,
        }),
      );
      verifyIdTokenMock.mockResolvedValue({
        uid: 'different-google-uid',
        firebase: { sign_in_provider: 'google.com' },
      });

      await expect(
        service.linkFirebaseSocialIdentity('tok', USER_ID),
      ).rejects.toMatchObject({
        response: { code: 'SOCIAL_LINK_DIFFERENT_ACCOUNT_LINKED' },
      });
      expect(userService.claimSocialIdentity).not.toHaveBeenCalled();
    });

    it('given a DIFFERENT google account is already linked > then it refuses with 409', async () => {
      const { service, userService } = makeService();
      userService.findOne.mockResolvedValue(makeUser({ id_google: 'old-uid' }));
      verifyIdTokenMock.mockResolvedValue({
        uid: 'new-uid',
        firebase: { sign_in_provider: 'google.com' },
      });

      await expect(
        service.linkFirebaseSocialIdentity('tok', USER_ID),
      ).rejects.toBeInstanceOf(ConflictException);
    });

    it('given a disabled account > then it refuses with 403', async () => {
      const { service, userService } = makeService();
      userService.findOne.mockResolvedValue(makeUser({ disabled: true }));
      verifyIdTokenMock.mockResolvedValue({
        uid: 'g-uid',
        firebase: { sign_in_provider: 'google.com' },
      });

      await expect(
        service.linkFirebaseSocialIdentity('tok', USER_ID),
      ).rejects.toBeInstanceOf(ForbiddenException);
    });

    it('given a malformed user id > then it refuses with 401 before any lookup', async () => {
      const { service, userService } = makeService();
      verifyIdTokenMock.mockResolvedValue({
        uid: 'g-uid',
        firebase: { sign_in_provider: 'google.com' },
      });

      await expect(
        service.linkFirebaseSocialIdentity('tok', 'not-an-object-id'),
      ).rejects.toBeInstanceOf(UnauthorizedException);
      expect(userService.findOne).not.toHaveBeenCalled();
    });
  });

  describe('linkLineIdentity', () => {
    it('given a channel-scoped token matching the claimed id > then it claims id_line', async () => {
      const user = makeUser({
        id_firebase: 'real-uid',
        provider: 'password',
        id_line: '',
      });
      const { service, userService } = makeService();
      userService.findOne.mockResolvedValue(user);
      userService.claimSocialIdentity.mockResolvedValue({
        ...user,
        id_line: 'U999',
      });
      mockLineHttp();

      const result = await service.linkLineIdentity({
        accessToken: 'line-token',
        idLine: 'U999',
        userId: USER_ID,
      });

      expect(userService.claimSocialIdentity).toHaveBeenCalledWith(
        USER_ID,
        'id_line',
        'U999',
      );
      // A LINE user id is not a Firebase login, so only its own field matters.
      expect(userService.countBy).toHaveBeenCalledWith({ id_line: 'U999' });
      expect(
        userService.firebaseLoginHeldByAnotherAccount,
      ).not.toHaveBeenCalled();
      expect(result).toMatchObject({ provider: 'line' });
    });

    it('given another member already linked this LINE user > then it refuses with 409', async () => {
      const { service, userService } = makeService();
      userService.findOne.mockResolvedValue(
        makeUser({
          id_firebase: 'real-uid',
          provider: 'password',
          id_line: '',
        }),
      );
      userService.countBy.mockResolvedValue(1);
      mockLineHttp();

      await expect(
        service.linkLineIdentity({
          accessToken: 'line-token',
          idLine: 'U999',
          userId: USER_ID,
        }),
      ).rejects.toMatchObject({
        response: { code: 'SOCIAL_LINK_IDENTITY_TAKEN' },
      });
      expect(userService.claimSocialIdentity).not.toHaveBeenCalled();
    });

    it('given no LINE token > then it refuses with 401', async () => {
      const { service } = makeService();
      await expect(
        service.linkLineIdentity({ idLine: 'U999', userId: USER_ID }),
      ).rejects.toBeInstanceOf(UnauthorizedException);
    });

    // A token from another LINE channel is valid LINE identity but not valid
    // GoGoCash identity.
    it('given a token from another LINE channel > then it refuses with 401', async () => {
      const { service, userService } = makeService();
      mockLineHttp({ clientId: 'someone-elses-channel' });

      await expect(
        service.linkLineIdentity({
          accessToken: 'line-token',
          idLine: 'U999',
          userId: USER_ID,
        }),
      ).rejects.toBeInstanceOf(UnauthorizedException);
      expect(userService.claimSocialIdentity).not.toHaveBeenCalled();
    });

    // The impersonation guard: a valid token for account A cannot link id B.
    it('given the token belongs to a different LINE user > then it refuses with 401', async () => {
      const { service, userService } = makeService();
      mockLineHttp({ profileUserId: 'U-someone-else' });

      await expect(
        service.linkLineIdentity({
          accessToken: 'line-token',
          idLine: 'U999',
          userId: USER_ID,
        }),
      ).rejects.toBeInstanceOf(UnauthorizedException);
      expect(userService.claimSocialIdentity).not.toHaveBeenCalled();
    });
  });

  describe('linkTelegramIdentity', () => {
    it('given a valid fresh signature > then it claims id_telegram', async () => {
      process.env.TELEGRAM_LOGIN_BOT_TOKEN = 'bot-secret';
      const user = makeUser({
        id_firebase: 'real-uid',
        provider: 'password',
        id_line: '',
      });
      const { service, userService } = makeService();
      userService.findOne.mockResolvedValue(user);
      userService.claimSocialIdentity.mockResolvedValue({
        ...user,
        id_telegram: '77',
      });

      const result = await service.linkTelegramIdentity({
        telegram: signedTelegramAuthDto('bot-secret'),
        userId: USER_ID,
      });

      expect(userService.claimSocialIdentity).toHaveBeenCalledWith(
        USER_ID,
        'id_telegram',
        '77',
      );
      expect(userService.countBy).toHaveBeenCalledWith({ id_telegram: '77' });
      expect(
        userService.firebaseLoginHeldByAnotherAccount,
      ).not.toHaveBeenCalled();
      expect(result).toMatchObject({ provider: 'telegram' });
    });

    it('given a forged signature > then it refuses with 401', async () => {
      process.env.TELEGRAM_LOGIN_BOT_TOKEN = 'bot-secret';
      const { service, userService } = makeService();

      await expect(
        service.linkTelegramIdentity({
          telegram: {
            id: 77,
            first_name: 'A',
            auth_date: Math.floor(Date.now() / 1000),
            hash: 'f'.repeat(64),
          } as TelegramAuthDto,
          userId: USER_ID,
        }),
      ).rejects.toBeInstanceOf(UnauthorizedException);
      expect(userService.claimSocialIdentity).not.toHaveBeenCalled();
    });

    it('given a stale but correctly signed payload > then it refuses with 401', async () => {
      process.env.TELEGRAM_LOGIN_BOT_TOKEN = 'bot-secret';
      const { service } = makeService();

      await expect(
        service.linkTelegramIdentity({
          telegram: signedTelegramAuthDto('bot-secret', {
            auth_date: Math.floor(Date.now() / 1000) - 600,
          }),
          userId: USER_ID,
        }),
      ).rejects.toBeInstanceOf(UnauthorizedException);
    });

    // #3670 (the #4772 review F2): a replay store outage is not a used
    // payload. It answers 503, which the app reads as "unavailable, try
    // again", instead of the 401 it read as "your session expired".
    it('given the replay store fails > then it answers 503 and claims nothing', async () => {
      process.env.TELEGRAM_LOGIN_BOT_TOKEN = 'bot-secret';
      const user = makeUser({
        id_firebase: 'real-uid',
        provider: 'password',
        id_line: '',
      });
      const { service, userService, telegramAuthReplayModel } = makeService();
      userService.findOne.mockResolvedValue(user);
      telegramAuthReplayModel.findOneAndUpdate.mockRejectedValueOnce(
        new Error('connection timed out'),
      );

      await expect(
        service.linkTelegramIdentity({
          telegram: signedTelegramAuthDto('bot-secret'),
          userId: USER_ID,
        }),
      ).rejects.toBeInstanceOf(ServiceUnavailableException);
      expect(userService.claimSocialIdentity).not.toHaveBeenCalled();
    });

    // One captured callback must not be redeemable twice, as a login and then
    // again as a link, or as two links. The member releases the id between the
    // two calls, so the second link is not already linked and reaches the burn.
    it('given the same signature twice > then the second is refused', async () => {
      process.env.TELEGRAM_LOGIN_BOT_TOKEN = 'bot-secret';
      const user = makeUser({
        id_firebase: 'real-uid',
        provider: 'password',
        id_line: '',
      });
      const { service, userService } = makeService();
      userService.findOne.mockResolvedValue(user);
      userService.claimSocialIdentity.mockResolvedValue({
        ...user,
        id_telegram: '77',
      });
      userService.releaseSocialIdentity.mockResolvedValue(user);
      const payload = signedTelegramAuthDto('bot-secret');

      await service.linkTelegramIdentity({
        telegram: payload,
        userId: USER_ID,
      });

      // The unlink reads the member as linked. Every later read shows the id
      // free again, as the database does after a release.
      userService.findOne.mockResolvedValueOnce({ ...user, id_telegram: '77' });
      await service.unlinkSocialIdentity(USER_ID, 'telegram');
      expect(userService.releaseSocialIdentity).toHaveBeenCalledWith(
        USER_ID,
        'id_telegram',
      );

      await expect(
        service.linkTelegramIdentity({ telegram: payload, userId: USER_ID }),
      ).rejects.toBeInstanceOf(UnauthorizedException);
    });

    // Same canonical-hash rule as sign-in. A variant of a genuine signature is
    // refused as a bad signature (401), never as a RangeError (500), and claims
    // nothing.
    it.each([
      ['upper-cased', (hash: string) => hash.toUpperCase()],
      ["with 'zz' appended", (hash: string) => `${hash}zz`],
      ["with '0' appended", (hash: string) => `${hash}0`],
      ['64 non-hex characters', () => 'z'.repeat(64)],
    ] as Array<[string, (hash: string) => string]>)(
      'linkTelegramIdentity > given a hash %s > then it refuses with 401 and claims nothing',
      async (_label, mutate) => {
        process.env.TELEGRAM_LOGIN_BOT_TOKEN = 'bot-secret';
        const user = makeUser({
          id_firebase: 'real-uid',
          provider: 'password',
          id_line: '',
        });
        const { service, userService } = makeService();
        userService.findOne.mockResolvedValue(user);
        userService.claimSocialIdentity.mockResolvedValue({
          ...user,
          id_telegram: '77',
        });
        const genuine = signedTelegramAuthDto('bot-secret');

        await expect(
          service.linkTelegramIdentity({
            telegram: { ...genuine, hash: mutate(genuine.hash) },
            userId: USER_ID,
          }),
        ).rejects.toBeInstanceOf(UnauthorizedException);
        expect(userService.claimSocialIdentity).not.toHaveBeenCalled();
      },
    );
  });

  describe('unlinkSocialIdentity', () => {
    // The lockout guard. LINE is the only way in; `line_U123` is filler.
    it('given LINE is the only sign-in method > then it refuses with 409 and a machine code', async () => {
      const { service, userService } = makeService();
      userService.findOne.mockResolvedValue(makeUser());

      // The code — not the prose — is what the client branches its copy on.
      await expect(
        service.unlinkSocialIdentity(USER_ID, 'line'),
      ).rejects.toMatchObject({
        response: { code: 'SOCIAL_UNLINK_LAST_METHOD' },
      });
      await expect(
        service.unlinkSocialIdentity(USER_ID, 'line'),
      ).rejects.toBeInstanceOf(ConflictException);
      expect(userService.releaseSocialIdentity).not.toHaveBeenCalled();
    });

    it('given another method remains > then it releases the identity', async () => {
      const user = makeUser({ id_telegram: '77' });
      const { service, userService } = makeService();
      userService.findOne.mockResolvedValue(user);
      userService.releaseSocialIdentity.mockResolvedValue({
        ...user,
        id_telegram: undefined,
      });

      const result = await service.unlinkSocialIdentity(USER_ID, 'telegram');

      expect(userService.releaseSocialIdentity).toHaveBeenCalledWith(
        USER_ID,
        'id_telegram',
      );
      expect(result).toMatchObject({ provider: 'telegram', unlinked: true });
    });

    it('given nothing is linked for that provider > then it refuses with 400', async () => {
      const { service, userService } = makeService();
      userService.findOne.mockResolvedValue(makeUser());

      await expect(
        service.unlinkSocialIdentity(USER_ID, 'facebook'),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(userService.releaseSocialIdentity).not.toHaveBeenCalled();
    });

    // Clearing the field would report success while Google sign-in kept working,
    // because signInFirebase matches id_firebase first.
    it('given the provider IS the primary credential > then it refuses with 409', async () => {
      const { service, userService } = makeService();
      userService.findOne.mockResolvedValue(
        makeUser({
          id_firebase: 'g-uid',
          provider: 'google.com',
          id_google: 'g-uid',
        }),
      );

      await expect(
        service.unlinkSocialIdentity(USER_ID, 'google'),
      ).rejects.toBeInstanceOf(ConflictException);
    });
  });

  describe('getSocialLinks', () => {
    it('given a LINE account with telegram linked > then it reports booleans and unlink availability', async () => {
      const { service, userService } = makeService();
      userService.findOne.mockResolvedValue(makeUser({ id_telegram: '77' }));

      await expect(service.getSocialLinks(USER_ID)).resolves.toEqual({
        links: {
          google: false,
          facebook: false,
          line: true,
          telegram: true,
        },
        can_unlink: {
          google: false,
          facebook: false,
          line: true,
          telegram: true,
        },
        sign_in_methods: ['line', 'telegram'],
        step_up_methods: [],
      });
    });

    it.each([
      ['google', 'google.com', 'id_google'],
      ['facebook', 'facebook.com', 'id_facebook'],
    ] as const)(
      'given %s is the primary Firebase provider without a mirror field > then it reports Linked and cannot unlink',
      async (provider, providerString, mirrorField) => {
        const { service, userService } = makeService();
        userService.findOne.mockResolvedValue(
          makeUser({
            id_firebase: `${provider}-primary-uid`,
            provider: providerString,
            id_line: undefined,
            [mirrorField]: undefined,
          }),
        );

        const result = await service.getSocialLinks(USER_ID);

        expect(result.links[provider]).toBe(true);
        expect(result.can_unlink[provider]).toBe(false);
      },
    );
  });

  describe('signInFirebase resolution by a linked identity', () => {
    it('given a Google token whose uid is only in id_google > then it signs in without clobbering id_firebase', async () => {
      const linked = makeUser({ id_google: 'g-uid' });
      const { service, userService } = makeService();
      userService.findOne.mockImplementation(
        async (selector: Record<string, unknown>) => {
          if (selector.id_google === 'g-uid') return linked;
          return null;
        },
      );
      userService.update.mockResolvedValue(linked);
      verifyIdTokenMock.mockResolvedValue({
        uid: 'g-uid',
        email: 'member@gogocash.co',
        email_verified: true,
        firebase: { sign_in_provider: 'google.com' },
      });

      const result = await service.signInFirebase('tok', {} as any);

      expect(userService.findOne).toHaveBeenCalledWith({ id_google: 'g-uid' });
      expect(userService.update).toHaveBeenCalledWith(
        USER_ID,
        expect.objectContaining({
          // Preserved, NOT replaced with the Google uid.
          id_firebase: 'line_U123',
          provider: 'line',
        }),
      );
      expect(result).toMatchObject({ is_new_user: false, auth_flow: 'login' });
    });

    it('given the uid matches id_firebase directly > then the identity is refreshed as before', async () => {
      const primary = makeUser({
        id_firebase: 'g-uid',
        provider: 'google.com',
      });
      const { service, userService } = makeService();
      userService.findOne.mockImplementation(
        async (selector: Record<string, unknown>) => {
          if (selector.id_firebase === 'g-uid') return primary;
          return null;
        },
      );
      userService.update.mockResolvedValue(primary);
      verifyIdTokenMock.mockResolvedValue({
        uid: 'g-uid',
        firebase: { sign_in_provider: 'google.com' },
      });

      await service.signInFirebase('tok', {} as any);

      expect(userService.findOne).not.toHaveBeenCalledWith({
        id_google: 'g-uid',
      });
      expect(userService.update).toHaveBeenCalledWith(
        USER_ID,
        expect.objectContaining({
          id_firebase: 'g-uid',
          provider: 'google.com',
        }),
      );
    });
  });
});

async function refusalCode(promise: Promise<unknown>) {
  const error = await promise.then(
    () => undefined,
    (caught: unknown) => caught,
  );
  expect(error).toBeInstanceOf(HttpException);
  return ((error as HttpException).getResponse() as { code?: string }).code;
}

describe('LINE and Telegram links spend their own proof while ADD_SIGN_IN_STEP_UP_ENABLED=1 (#4417)', () => {
  let previous: string | undefined;

  beforeEach(() => {
    previous = process.env[ADD_SIGN_IN_STEP_UP_ENABLED_ENV];
    process.env[ADD_SIGN_IN_STEP_UP_ENABLED_ENV] = '1';
    process.env.TELEGRAM_LOGIN_BOT_TOKEN = 'bot-secret';
  });

  afterEach(() => {
    if (previous === undefined)
      delete process.env[ADD_SIGN_IN_STEP_UP_ENABLED_ENV];
    else process.env[ADD_SIGN_IN_STEP_UP_ENABLED_ENV] = previous;
  });

  // A password sign-up: it can prove it is them, so a missing proof is not
  // SUPPORT_REQUIRED.
  const member = () =>
    makeUser({ id_firebase: 'real-uid', provider: 'password', id_line: '' });

  function withProofs(
    consumeResult: unknown = { ok: true, method: 'password' },
  ) {
    const reauthProofs = {
      issue: jest.fn(),
      consume: jest.fn().mockResolvedValue(consumeResult),
    };
    const harness = makeService({ reauthProofs });
    harness.userService.findOne.mockResolvedValue(member());
    harness.userService.claimSocialIdentity.mockImplementation(
      async (_id: unknown, field: string, value: string) => ({
        ...member(),
        [field]: value,
      }),
    );
    return { ...harness, reauthProofs };
  }

  it('refuses a LINE link without a proof and claims nothing', async () => {
    const { service, userService, reauthProofs } = withProofs();
    mockLineHttp();

    expect(
      await refusalCode(
        service.linkLineIdentity({
          accessToken: 'line-token',
          idLine: 'U999',
          userId: USER_ID,
        }),
      ),
    ).toBe('ADD_SIGN_IN_PROOF_REQUIRED');
    expect(reauthProofs.consume).not.toHaveBeenCalled();
    expect(userService.claimSocialIdentity).not.toHaveBeenCalled();
  });

  it('links LINE with a line_link proof and spends it for this member', async () => {
    const { service, userService, reauthProofs } = withProofs();
    mockLineHttp();

    await service.linkLineIdentity({
      accessToken: 'line-token',
      idLine: 'U999',
      userId: USER_ID,
      reauthProof: 'proof-l',
    });

    expect(reauthProofs.consume).toHaveBeenCalledWith(
      expect.objectContaining({
        proof: 'proof-l',
        userId: USER_ID,
        purpose: 'line_link',
        subject: USER_ID,
      }),
    );
    expect(userService.claimSocialIdentity).toHaveBeenCalledWith(
      USER_ID,
      'id_line',
      'U999',
    );
  });

  it('refuses a LINE link whose proof the store rejects', async () => {
    const { service, userService } = withProofs({
      ok: false,
      reason: 'PROOF_INVALID',
    });
    mockLineHttp();

    expect(
      await refusalCode(
        service.linkLineIdentity({
          accessToken: 'line-token',
          idLine: 'U999',
          userId: USER_ID,
          reauthProof: 'proof-other-route',
        }),
      ),
    ).toBe('ADD_SIGN_IN_PROOF_REQUIRED');
    expect(userService.claimSocialIdentity).not.toHaveBeenCalled();
  });

  it('refuses a Telegram link without a proof and claims nothing', async () => {
    const { service, userService } = withProofs();

    expect(
      await refusalCode(
        service.linkTelegramIdentity({
          telegram: signedTelegramAuthDto('bot-secret'),
          userId: USER_ID,
        }),
      ),
    ).toBe('ADD_SIGN_IN_PROOF_REQUIRED');
    expect(userService.claimSocialIdentity).not.toHaveBeenCalled();
  });

  it('links Telegram with reauth_proof in the body: the widget signature still verifies', async () => {
    const { service, userService, reauthProofs } = withProofs();
    const telegram = {
      ...signedTelegramAuthDto('bot-secret'),
      reauth_proof: 'proof-t',
    };

    await service.linkTelegramIdentity({
      telegram,
      userId: USER_ID,
      reauthProof: 'proof-t',
    });

    expect(reauthProofs.consume).toHaveBeenCalledWith(
      expect.objectContaining({ proof: 'proof-t', purpose: 'telegram_link' }),
    );
    expect(userService.claimSocialIdentity).toHaveBeenCalledWith(
      USER_ID,
      'id_telegram',
      '77',
    );
  });

  it('tells a member with no proof that counts to contact support', async () => {
    const reauthProofs = { issue: jest.fn(), consume: jest.fn() };
    const { service, userService } = makeService({ reauthProofs });
    // A legacy LINE row with no LINE id on file: no email, phone or password,
    // and no main LINE, Telegram or MiniPay login (#3670 slices 2b and 2c
    // gave LINE- and MiniPay-only members a proof).
    userService.findOne.mockResolvedValue(
      makeUser({ id_firebase: 'line_Ulegacy', id_line: '' }),
    );

    expect(
      await refusalCode(
        service.linkTelegramIdentity({
          telegram: signedTelegramAuthDto('bot-secret'),
          userId: USER_ID,
        }),
      ),
    ).toBe('SUPPORT_REQUIRED');
    expect(userService.claimSocialIdentity).not.toHaveBeenCalled();
  });

  it('asks a MiniPay-only member for a proof instead of sending them to support (#3670 slice 2c)', async () => {
    const previousMiniPay = process.env.MINIPAY_ENABLED;
    process.env.MINIPAY_ENABLED = 'true';
    try {
      const reauthProofs = { issue: jest.fn(), consume: jest.fn() };
      const { service, userService } = makeService({ reauthProofs });
      // MiniPay only, created with MiniPay: its wallet can now prove it is them.
      userService.findOne.mockResolvedValue(
        makeUser({
          id_firebase: `minipay:0x${'a'.repeat(40)}`,
          provider: 'minipay',
          id_line: '',
        }),
      );

      expect(
        await refusalCode(
          service.linkTelegramIdentity({
            telegram: signedTelegramAuthDto('bot-secret'),
            userId: USER_ID,
          }),
        ),
      ).toBe('ADD_SIGN_IN_PROOF_REQUIRED');
      expect(reauthProofs.consume).not.toHaveBeenCalled();
      expect(userService.claimSocialIdentity).not.toHaveBeenCalled();
    } finally {
      if (previousMiniPay === undefined) delete process.env.MINIPAY_ENABLED;
      else process.env.MINIPAY_ENABLED = previousMiniPay;
    }
  });

  it('asks a LINE-only member for a proof instead of sending them to support (#3670 slice 2b)', async () => {
    const reauthProofs = { issue: jest.fn(), consume: jest.fn() };
    const { service, userService } = makeService({ reauthProofs });
    // LINE only, created with LINE: its LINE login can now prove it is them.
    userService.findOne.mockResolvedValue(makeUser());

    expect(
      await refusalCode(
        service.linkTelegramIdentity({
          telegram: signedTelegramAuthDto('bot-secret'),
          userId: USER_ID,
        }),
      ),
    ).toBe('ADD_SIGN_IN_PROOF_REQUIRED');
    expect(reauthProofs.consume).not.toHaveBeenCalled();
    expect(userService.claimSocialIdentity).not.toHaveBeenCalled();
  });

  it('PIN: with the switch off, a LINE link needs no proof, as today', async () => {
    delete process.env[ADD_SIGN_IN_STEP_UP_ENABLED_ENV];
    const { service, userService, reauthProofs } = withProofs();
    mockLineHttp();

    await service.linkLineIdentity({
      accessToken: 'line-token',
      idLine: 'U999',
      userId: USER_ID,
    });

    expect(reauthProofs.consume).not.toHaveBeenCalled();
    expect(userService.claimSocialIdentity).toHaveBeenCalled();
  });

  describe('the Telegram burn comes after every refusal and the proof (#4417)', () => {
    it('given no proof > then it refuses without burning the payload', async () => {
      const { service, userService, telegramAuthReplayModel, reauthProofs } =
        withProofs();

      expect(
        await refusalCode(
          service.linkTelegramIdentity({
            telegram: signedTelegramAuthDto('bot-secret'),
            userId: USER_ID,
          }),
        ),
      ).toBe('ADD_SIGN_IN_PROOF_REQUIRED');
      expect(telegramAuthReplayModel.findOneAndUpdate).not.toHaveBeenCalled();
      expect(reauthProofs.consume).not.toHaveBeenCalled();
      expect(userService.claimSocialIdentity).not.toHaveBeenCalled();
    });

    // A refused link must leave its payload usable for the retry with a proof.
    it('given the same payload retried with a proof > then it links and burns once', async () => {
      const { service, userService, telegramAuthReplayModel } = withProofs();
      const telegram = signedTelegramAuthDto('bot-secret');

      expect(
        await refusalCode(
          service.linkTelegramIdentity({ telegram, userId: USER_ID }),
        ),
      ).toBe('ADD_SIGN_IN_PROOF_REQUIRED');

      await expect(
        service.linkTelegramIdentity({
          telegram,
          userId: USER_ID,
          reauthProof: 'proof-t',
        }),
      ).resolves.toMatchObject({ provider: 'telegram' });
      expect(telegramAuthReplayModel.findOneAndUpdate).toHaveBeenCalledTimes(1);
      expect(telegramAuthReplayModel.findOneAndUpdate).toHaveBeenCalledWith(
        expect.objectContaining({
          signature_digest: createHash('sha256')
            .update(`widget:${telegram.hash}`)
            .digest('hex'),
        }),
        expect.anything(),
        expect.anything(),
      );
      expect(userService.claimSocialIdentity).toHaveBeenCalledTimes(1);
      expect(userService.claimSocialIdentity).toHaveBeenCalledWith(
        USER_ID,
        'id_telegram',
        '77',
      );
    });

    it.each([
      [
        'a different Telegram is already linked',
        { id_telegram: '99' },
        0,
        'SOCIAL_LINK_DIFFERENT_ACCOUNT_LINKED',
      ],
      [
        'the identity is held by another member',
        {},
        1,
        'SOCIAL_LINK_IDENTITY_TAKEN',
      ],
    ])(
      'given %s > then it refuses without burning the payload or spending the proof',
      async (_label, overrides, holders, code) => {
        const { service, userService, telegramAuthReplayModel, reauthProofs } =
          withProofs();
        userService.findOne.mockResolvedValue({ ...member(), ...overrides });
        userService.countBy.mockResolvedValue(holders);

        expect(
          await refusalCode(
            service.linkTelegramIdentity({
              telegram: signedTelegramAuthDto('bot-secret'),
              userId: USER_ID,
              reauthProof: 'proof-t',
            }),
          ),
        ).toBe(code);
        expect(telegramAuthReplayModel.findOneAndUpdate).not.toHaveBeenCalled();
        expect(reauthProofs.consume).not.toHaveBeenCalled();
        expect(userService.claimSocialIdentity).not.toHaveBeenCalled();
      },
    );

    it('given a Telegram link that already landed > then a re-tap burns nothing and spends no proof', async () => {
      const { service, userService, telegramAuthReplayModel, reauthProofs } =
        withProofs();
      const linked = { ...member(), id_telegram: '77' };
      userService.findOne.mockResolvedValue(linked);

      await expect(
        service.linkTelegramIdentity({
          telegram: signedTelegramAuthDto('bot-secret'),
          userId: USER_ID,
        }),
      ).resolves.toMatchObject({ already_linked: true });
      expect(telegramAuthReplayModel.findOneAndUpdate).not.toHaveBeenCalled();
      expect(reauthProofs.consume).not.toHaveBeenCalled();
      expect(userService.claimSocialIdentity).not.toHaveBeenCalled();
    });

    // The burn gates the write: a payload already burned must not write.
    it('given a valid proof and a payload already burned > then it writes nothing', async () => {
      const { service, userService, telegramAuthReplayModel } = withProofs();
      telegramAuthReplayModel.findOneAndUpdate.mockResolvedValueOnce({
        signature_digest: 'burned-earlier',
      });

      await expect(
        service.linkTelegramIdentity({
          telegram: signedTelegramAuthDto('bot-secret'),
          userId: USER_ID,
          reauthProof: 'proof-t',
        }),
      ).rejects.toBeInstanceOf(UnauthorizedException);
      expect(userService.claimSocialIdentity).not.toHaveBeenCalled();
    });

    it('PIN: with the switch off, a Telegram link burns the payload once and writes once', async () => {
      delete process.env[ADD_SIGN_IN_STEP_UP_ENABLED_ENV];
      const { service, userService, telegramAuthReplayModel, reauthProofs } =
        withProofs();

      await service.linkTelegramIdentity({
        telegram: signedTelegramAuthDto('bot-secret'),
        userId: USER_ID,
      });

      expect(telegramAuthReplayModel.findOneAndUpdate).toHaveBeenCalledTimes(1);
      expect(reauthProofs.consume).not.toHaveBeenCalled();
      expect(userService.claimSocialIdentity).toHaveBeenCalledTimes(1);
    });
  });
});

describe('GET /auth/social-links: step_up_methods (#4417)', () => {
  it('lists the proofs that count: email code and own password for a password sign-up', async () => {
    const { service, userService } = makeService();
    userService.findOne.mockResolvedValue(
      makeUser({
        id_firebase: 'pw-uid',
        provider: 'password',
        email: 'member@gogocash.co',
        email_verified: true,
        id_line: undefined,
      }),
    );

    await expect(service.getSocialLinks(USER_ID)).resolves.toMatchObject({
      step_up_methods: ['email_code', 'password'],
    });
  });

  it("lists a phone sign-up's own phone login", async () => {
    const { service, userService } = makeService();
    userService.findOne.mockResolvedValue(
      makeUser({
        id_firebase: 'phone-uid',
        provider: 'phone',
        verified_phone_e164: '+66844444444',
        id_line: undefined,
      }),
    );

    await expect(service.getSocialLinks(USER_ID)).resolves.toMatchObject({
      step_up_methods: ['phone_code'],
    });
  });

  it('lists nothing for an email the session linked an hour ago', async () => {
    const { service, userService } = makeService();
    userService.findOne.mockResolvedValue(
      makeUser({
        email: 'member@gogocash.co',
        email_verified: true,
        email_linked_at: new Date(Date.now() - 60 * 60_000),
      }),
    );

    await expect(service.getSocialLinks(USER_ID)).resolves.toMatchObject({
      step_up_methods: [],
    });
  });
});
