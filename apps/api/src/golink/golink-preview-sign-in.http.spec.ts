import 'reflect-metadata';
import {
  Global,
  INestApplication,
  Module,
  ValidationPipe,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import request from 'supertest';

import { resetSessionVersionCacheForTests } from 'src/auth/firebase-auth.guard';
import { MemberGuardAccountsModule } from 'src/auth/member-guard-accounts.module';
import { GLOBAL_VALIDATION_PIPE_OPTIONS } from 'src/common/validation-pipe.options';
import { InvolveCampaign } from 'src/involve-xtra/schemas/involve-campaign.schema';
import { InvolveShop } from 'src/involve-xtra/schemas/involve-shop.schema';
import { LegalDocumentService } from 'src/legal-documents/legal-document.service';
import { TermsAcceptanceGuard } from 'src/legal-documents/terms-acceptance.guard';
import { Offer } from 'src/offer/schemas/offer.schema';
import { User } from 'src/user/schemas/user.schema';
import { FeeRate } from 'src/withdraw/schemas/feeRate.schema';

import { GolinkModule } from './golink.module';
import { GolinkPreviewService } from './golink-preview.service';
import { GolinkResolveService } from './golink-resolve.service';

jest.mock('src/auth/firebase-admin.provider', () => ({
  getAdminAuth: jest.fn(),
  // A token that is not a backend JWT falls through to Firebase; refuse it.
  verifyFirebaseIdToken: jest.fn(async () => {
    throw new Error('not a Firebase ID token');
  }),
  verifyFirebaseIdTokenWithProject: jest.fn(async () => {
    throw new Error('not a Firebase ID token');
  }),
}));

/*
 * #2587 — founder decision 2026-10-03: GoGoLink paste-to-resolve requires
 * sign-in. Installed native builds send POST /golink/preview with no token
 * until an OTA that sends one is adopted, so the API enforcement waits behind
 * GOLINK_PREVIEW_REQUIRE_SIGNIN, read per request. Only the literal '1'
 * requires a member; anything else keeps today's public route exactly.
 *
 * This drives the real GolinkModule wiring over HTTP: the real member guard
 * (backend JWT + session_version read) and the real Terms guard, with only the
 * models, the Terms store and the preview walk faked.
 */

const FLAG = 'GOLINK_PREVIEW_REQUIRE_SIGNIN';
const TEST_JWT_SECRET = 'golink-preview-sign-in-test-only';
const MEMBER_ID = '68bf99fed9667685c1637607';
const PREVIEW = {
  title: 'Serum',
  imageUrl: null,
  description: null,
  price: '199 THB',
  resolvedUrl: 'https://shopee.co.th/opaanlp/1/2',
};

const legalDocuments = { acceptanceStatus: jest.fn() };

/** The app's global LegalDocumentModule, reduced to what the guard needs. */
@Global()
@Module({
  providers: [
    TermsAcceptanceGuard,
    { provide: LegalDocumentService, useValue: legalDocuments },
  ],
  exports: [TermsAcceptanceGuard, LegalDocumentService],
})
class FakeLegalDocumentModule {}

describe('POST /golink/preview sign-in gate (HTTP, GOLINK_PREVIEW_REQUIRE_SIGNIN)', () => {
  let app: INestApplication;
  const preview = jest.fn(async () => PREVIEW);
  const userFindOne = jest.fn(() => ({
    lean: () => ({
      exec: () => Promise.resolve({ session_version: 0 }),
    }),
  }));
  const saved = {
    flag: process.env[FLAG],
    jwtSecret: process.env.JWT_SECRET,
  };

  beforeAll(async () => {
    process.env.JWT_SECRET = TEST_JWT_SECRET;
    const moduleRef = await Test.createTestingModule({
      imports: [
        FakeLegalDocumentModule,
        MemberGuardAccountsModule,
        GolinkModule,
      ],
    })
      .overrideProvider(getModelToken(Offer.name))
      .useValue({})
      // #3129 item 4 — GolinkModule registers FeeRate for the Xtra member rate.
      .overrideProvider(getModelToken(FeeRate.name))
      .useValue({})
      .overrideProvider(getModelToken(InvolveShop.name))
      .useValue({})
      .overrideProvider(getModelToken(InvolveCampaign.name))
      .useValue({})
      .overrideProvider(getModelToken(User.name))
      .useValue({ findOne: userFindOne })
      .overrideProvider(GolinkPreviewService)
      .useValue({ preview })
      .overrideProvider(GolinkResolveService)
      .useValue({ resolve: jest.fn() })
      .compile();
    app = moduleRef.createNestApplication();
    app.useGlobalPipes(new ValidationPipe(GLOBAL_VALIDATION_PIPE_OPTIONS));
    await app.init();
  });

  afterAll(async () => {
    await app?.close();
    for (const [key, value] of [
      [FLAG, saved.flag],
      ['JWT_SECRET', saved.jwtSecret],
    ] as const) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  beforeEach(() => {
    preview.mockClear();
    userFindOne.mockClear();
    legalDocuments.acceptanceStatus.mockReset();
    resetSessionVersionCacheForTests();
    delete process.env[FLAG];
  });

  const memberToken = () =>
    new JwtService({ secret: TEST_JWT_SECRET }).sign({ userId: MEMBER_ID });

  const post = (authorization?: string) => {
    const call = request(app.getHttpServer())
      .post('/golink/preview')
      .send({ url: 'https://shopee.co.th/' });
    return authorization ? call.set('Authorization', authorization) : call;
  };

  describe('flag unset (default): the public route, exactly as today', () => {
    it('serves a guest preview with no token', async () => {
      const response = await post();

      expect(response.status).toBe(201);
      expect(response.body).toEqual(PREVIEW);
      expect(preview).toHaveBeenCalledTimes(1);
      // No member lookup and no Terms read on the public path.
      expect(userFindOne).not.toHaveBeenCalled();
      expect(legalDocuments.acceptanceStatus).not.toHaveBeenCalled();
    });

    it('does not refuse a stale or garbage token either', async () => {
      const response = await post('Bearer not-a-real-token');

      expect(response.status).toBe(201);
      expect(preview).toHaveBeenCalledTimes(1);
    });

    it.each(['true', '0', 'yes', ' 1', '1 '])(
      'treats %p as off: only the literal 1 requires sign-in',
      async (value) => {
        process.env[FLAG] = value;

        const response = await post();

        expect(response.status).toBe(201);
        expect(preview).toHaveBeenCalledTimes(1);
      },
    );
  });

  describe("flag '1': a member route", () => {
    beforeEach(() => {
      process.env[FLAG] = '1';
    });

    it('refuses a guest with 401 and never walks the link', async () => {
      const response = await post();

      expect(response.status).toBe(401);
      expect(preview).not.toHaveBeenCalled();
    });

    it('refuses an invalid token with 401', async () => {
      const response = await post('Bearer not-a-real-token');

      expect(response.status).toBe(401);
      expect(preview).not.toHaveBeenCalled();
    });

    it('serves a signed-in member', async () => {
      const response = await post(`Bearer ${memberToken()}`);

      expect(response.status).toBe(201);
      expect(response.body).toEqual(PREVIEW);
      expect(preview).toHaveBeenCalledTimes(1);
      // The real member guard read the session version for this subject.
      expect(userFindOne).toHaveBeenCalledWith(
        { _id: MEMBER_ID },
        expect.anything(),
      );
      // Terms are `essential` here: a member who owes the new Terms can still
      // resolve a link (the mint stays current_required), so no Terms read.
      expect(legalDocuments.acceptanceStatus).not.toHaveBeenCalled();
    });

    it('refuses a revoked member session with 401', async () => {
      userFindOne.mockImplementationOnce(() => ({
        lean: () => ({ exec: () => Promise.resolve({ session_version: 3 }) }),
      }));

      const response = await post(`Bearer ${memberToken()}`);

      expect(response.status).toBe(401);
      expect(preview).not.toHaveBeenCalled();
    });

    it('reads the flag per request, so unsetting it reopens the route without a restart', async () => {
      expect((await post()).status).toBe(401);

      delete process.env[FLAG];

      expect((await post()).status).toBe(201);
    });
  });
});
