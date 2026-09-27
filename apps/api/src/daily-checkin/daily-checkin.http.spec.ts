import {
  ExecutionContext,
  HttpException,
  INestApplication,
  Logger,
  UnauthorizedException,
  ValidationPipe,
} from '@nestjs/common';
import { Test } from '@nestjs/testing';
import type { Request } from 'express';
import request from 'supertest';

import { FirebaseAuthGuard } from 'src/auth/firebase-auth.guard';
import { RateLimitGuard } from 'src/auth/rate-limit.guard';
import { SanitisedExceptionFilter } from 'src/common/sanitised-exception.filter';
import { GLOBAL_VALIDATION_PIPE_OPTIONS } from 'src/common/validation-pipe.options';
import { LegalDocumentService } from 'src/legal-documents/legal-document.service';
import { TermsAcceptanceGuard } from 'src/legal-documents/terms-acceptance.guard';

import { DailyCheckinController } from './daily-checkin.controller';
import { DailyCheckinService } from './daily-checkin.service';

/**
 * The REAL route table, the REAL global ValidationPipe options and the REAL
 * SanitisedExceptionFilter, behind a stand-in FirebaseAuthGuard. Pins the
 * wire-level contract: paths, the `{}` body allowlist, the required
 * Idempotency-Key, and the flag-off 404.
 */
const AUTHORIZATION = 'Bearer fake-member-session';
const MEMBER = '64b000000000000000000001';

describe('Daily Rewards routes (real routing)', () => {
  let app: INestApplication;
  const getStatus = jest.fn();
  const getSchedule = jest.fn();
  const claim = jest.fn();
  // Stand-ins for the Terms and rate-limit guards. Pass-through by default; a
  // case can make them refuse to prove the kill switch answers first.
  const termsGuard = { canActivate: jest.fn() };
  const rateLimitGuard = { canActivate: jest.fn() };
  let previous: string | undefined;
  let errorLog: jest.SpyInstance;

  beforeAll(async () => {
    previous = process.env.DAILY_CHECKIN_ENABLED;
    errorLog = jest
      .spyOn(Logger.prototype, 'error')
      .mockImplementation(() => {});
    const firebaseStandIn = {
      canActivate(context: ExecutionContext) {
        const httpRequest = context.switchToHttp().getRequest<Request>();
        if (httpRequest.headers.authorization !== AUTHORIZATION) {
          throw new UnauthorizedException(
            'Your session has expired. Please sign in again.',
          );
        }
        httpRequest.user = { sub: MEMBER };
        return true;
      },
    };

    const moduleRef = await Test.createTestingModule({
      controllers: [DailyCheckinController],
      providers: [
        {
          provide: DailyCheckinService,
          useValue: { getStatus, getSchedule, claim },
        },
      ],
    })
      .overrideGuard(FirebaseAuthGuard)
      .useValue(firebaseStandIn)
      .overrideGuard(TermsAcceptanceGuard)
      .useValue(termsGuard)
      .overrideGuard(RateLimitGuard)
      .useValue(rateLimitGuard)
      .compile();

    app = moduleRef.createNestApplication();
    app.useGlobalPipes(new ValidationPipe(GLOBAL_VALIDATION_PIPE_OPTIONS));
    app.useGlobalFilters(new SanitisedExceptionFilter());
    await app.init();
  });

  afterAll(async () => {
    await app?.close();
    errorLog.mockRestore();
    if (previous === undefined) delete process.env.DAILY_CHECKIN_ENABLED;
    else process.env.DAILY_CHECKIN_ENABLED = previous;
  });

  beforeEach(() => {
    process.env.DAILY_CHECKIN_ENABLED = '1';
    getStatus.mockReset().mockResolvedValue({ day_key: '2026-09-27' });
    getSchedule.mockReset().mockReturnValue({ days: [], daily_point_cap: 50 });
    claim.mockReset().mockResolvedValue({ replayed: false });
    termsGuard.canActivate.mockReset().mockReturnValue(true);
    rateLimitGuard.canActivate.mockReset().mockReturnValue(true);
  });

  it('serves status to a signed-in member and refuses a guest', async () => {
    await request(app.getHttpServer())
      .get('/rewards/daily-checkin')
      .set('Authorization', AUTHORIZATION)
      .expect('Cache-Control', 'private, no-store')
      .expect(200, { day_key: '2026-09-27' });
    await request(app.getHttpServer())
      .get('/rewards/daily-checkin')
      .expect(401);
    expect(getStatus).toHaveBeenCalledTimes(1);
  });

  it('serves the schedule preview without a session', async () => {
    await request(app.getHttpServer())
      .get('/rewards/daily-checkin/schedule')
      .expect(200, { days: [], daily_point_cap: 50 });
  });

  it('claims with an empty body and an Idempotency-Key, answering 200', async () => {
    await request(app.getHttpServer())
      .post('/rewards/daily-checkin/claim')
      .set('Authorization', AUTHORIZATION)
      .set('Idempotency-Key', 'daily-checkin-2026-09-27-a1')
      .send({})
      .expect('Cache-Control', 'private, no-store')
      .expect(200, { replayed: false });
    expect(claim).toHaveBeenCalledWith(MEMBER);
  });

  it('refuses any body field: the member, day and amount never come from the client', async () => {
    for (const body of [
      { points: 50 },
      { day_key: '2026-09-28' },
      { user_id: '64b000000000000000000002' },
    ]) {
      await request(app.getHttpServer())
        .post('/rewards/daily-checkin/claim')
        .set('Authorization', AUTHORIZATION)
        .set('Idempotency-Key', 'daily-checkin-2026-09-27-a1')
        .send(body)
        .expect(400);
    }
    expect(claim).not.toHaveBeenCalled();
  });

  it('refuses a claim without an Idempotency-Key', async () => {
    await request(app.getHttpServer())
      .post('/rewards/daily-checkin/claim')
      .set('Authorization', AUTHORIZATION)
      .send({})
      .expect(400);
    expect(claim).not.toHaveBeenCalled();
  });

  it('answers 404 on all three routes while the kill switch is off', async () => {
    process.env.DAILY_CHECKIN_ENABLED = '0';
    await request(app.getHttpServer())
      .get('/rewards/daily-checkin')
      .set('Authorization', AUTHORIZATION)
      .expect(404);
    await request(app.getHttpServer())
      .get('/rewards/daily-checkin/schedule')
      .expect(404);
    await request(app.getHttpServer())
      .post('/rewards/daily-checkin/claim')
      .set('Authorization', AUTHORIZATION)
      .set('Idempotency-Key', 'daily-checkin-2026-09-27-a1')
      .send({})
      .expect(404);
    expect(getStatus).not.toHaveBeenCalled();
    expect(claim).not.toHaveBeenCalled();
  });

  // Guards run before the handler, so a switch checked only in the handler
  // would let the auth, Terms and rate-limit guards answer first (401, 428,
  // 429) and reveal the route. The kill switch must win over all of them.
  describe('kill switch runs before every other guard and the body pipe', () => {
    beforeEach(() => {
      process.env.DAILY_CHECKIN_ENABLED = '0';
    });

    it('answers 404 to a request with no session, not 401', async () => {
      const status = await request(app.getHttpServer())
        .get('/rewards/daily-checkin')
        .expect(404);
      // The contract's disabled body, which the app reads to unmount the card.
      expect(status.body).toMatchObject({
        code: 'DAILY_CHECKIN_DISABLED',
        message: 'Not found',
      });
      await request(app.getHttpServer())
        .post('/rewards/daily-checkin/claim')
        .set('Idempotency-Key', 'daily-checkin-2026-09-27-a1')
        .send({})
        .expect(404);
    });

    it('answers 404 to a member with stale Terms, not 428', async () => {
      termsGuard.canActivate.mockImplementation(() => {
        throw new HttpException('Accept the latest Terms to continue.', 428);
      });
      await request(app.getHttpServer())
        .get('/rewards/daily-checkin')
        .set('Authorization', AUTHORIZATION)
        .expect(404);
      await request(app.getHttpServer())
        .post('/rewards/daily-checkin/claim')
        .set('Authorization', AUTHORIZATION)
        .set('Idempotency-Key', 'daily-checkin-2026-09-27-a1')
        .send({})
        .expect(404);
      expect(termsGuard.canActivate).not.toHaveBeenCalled();
    });

    it('answers 404 without spending rate-limit budget, not 429', async () => {
      rateLimitGuard.canActivate.mockImplementation(() => {
        throw new HttpException('Too many requests.', 429);
      });
      for (const path of [
        '/rewards/daily-checkin',
        '/rewards/daily-checkin/schedule',
      ]) {
        await request(app.getHttpServer())
          .get(path)
          .set('Authorization', AUTHORIZATION)
          .expect(404);
      }
      expect(rateLimitGuard.canActivate).not.toHaveBeenCalled();
    });

    it('answers 404 to a claim body the pipe would refuse, not 400', async () => {
      await request(app.getHttpServer())
        .post('/rewards/daily-checkin/claim')
        .set('Authorization', AUTHORIZATION)
        .send({ points: 50 })
        .expect(404);
      expect(claim).not.toHaveBeenCalled();
    });
  });
});

/**
 * Owner decision 2026-09-27: claiming Daily Rewards needs the LATEST Terms.
 * The REAL TermsAcceptanceGuard reads the controller's classification, so a
 * member whose accepted Terms are out of date gets 428 on status and claim
 * (the app answers with its Terms prompt). The guest schedule preview has no
 * session and no Terms check, so it stays open.
 */
describe('Daily Rewards routes (real Terms guard)', () => {
  let app: INestApplication;
  const getStatus = jest.fn();
  const getSchedule = jest.fn();
  const claim = jest.fn();
  const acceptanceStatus = jest.fn();
  const passThrough = { canActivate: () => true };
  let previous: string | undefined;
  let errorLog: jest.SpyInstance;

  beforeAll(async () => {
    previous = process.env.DAILY_CHECKIN_ENABLED;
    errorLog = jest
      .spyOn(Logger.prototype, 'error')
      .mockImplementation(() => {});
    const firebaseStandIn = {
      canActivate(context: ExecutionContext) {
        const httpRequest = context.switchToHttp().getRequest<Request>();
        if (httpRequest.headers.authorization !== AUTHORIZATION) {
          throw new UnauthorizedException(
            'Your session has expired. Please sign in again.',
          );
        }
        httpRequest.user = { sub: MEMBER };
        return true;
      },
    };

    const moduleRef = await Test.createTestingModule({
      controllers: [DailyCheckinController],
      providers: [
        {
          provide: DailyCheckinService,
          useValue: { getStatus, getSchedule, claim },
        },
        { provide: LegalDocumentService, useValue: { acceptanceStatus } },
      ],
    })
      .overrideGuard(FirebaseAuthGuard)
      .useValue(firebaseStandIn)
      .overrideGuard(RateLimitGuard)
      .useValue(passThrough)
      .compile();

    app = moduleRef.createNestApplication();
    app.useGlobalPipes(new ValidationPipe(GLOBAL_VALIDATION_PIPE_OPTIONS));
    app.useGlobalFilters(new SanitisedExceptionFilter());
    await app.init();
  });

  afterAll(async () => {
    await app?.close();
    errorLog.mockRestore();
    if (previous === undefined) delete process.env.DAILY_CHECKIN_ENABLED;
    else process.env.DAILY_CHECKIN_ENABLED = previous;
  });

  beforeEach(() => {
    process.env.DAILY_CHECKIN_ENABLED = '1';
    getStatus.mockReset().mockResolvedValue({ day_key: '2026-09-27' });
    getSchedule.mockReset().mockReturnValue({ days: [], daily_point_cap: 50 });
    claim.mockReset().mockResolvedValue({ replayed: false });
    acceptanceStatus.mockReset();
  });

  describe('a member whose accepted Terms are out of date', () => {
    beforeEach(() => {
      acceptanceStatus.mockResolvedValue({
        required: true,
        current: { version: '2026-09-27' },
      });
    });

    it('gets 428 on status and never reaches the service', async () => {
      await request(app.getHttpServer())
        .get('/rewards/daily-checkin')
        .set('Authorization', AUTHORIZATION)
        .expect(428);
      expect(acceptanceStatus).toHaveBeenCalledWith(MEMBER);
      expect(getStatus).not.toHaveBeenCalled();
    });

    it('gets 428 on claim and is never granted anything', async () => {
      await request(app.getHttpServer())
        .post('/rewards/daily-checkin/claim')
        .set('Authorization', AUTHORIZATION)
        .set('Idempotency-Key', 'daily-checkin-2026-09-27-a1')
        .send({})
        .expect(428);
      expect(acceptanceStatus).toHaveBeenCalledWith(MEMBER);
      expect(claim).not.toHaveBeenCalled();
    });

    it('still sees the public schedule preview, with no Terms check', async () => {
      await request(app.getHttpServer())
        .get('/rewards/daily-checkin/schedule')
        .expect(200, { days: [], daily_point_cap: 50 });
      expect(acceptanceStatus).not.toHaveBeenCalled();
    });
  });

  it('serves status and claim once the member has accepted the latest Terms', async () => {
    acceptanceStatus.mockResolvedValue({ required: false, current: null });
    await request(app.getHttpServer())
      .get('/rewards/daily-checkin')
      .set('Authorization', AUTHORIZATION)
      .expect(200, { day_key: '2026-09-27' });
    await request(app.getHttpServer())
      .post('/rewards/daily-checkin/claim')
      .set('Authorization', AUTHORIZATION)
      .set('Idempotency-Key', 'daily-checkin-2026-09-27-a1')
      .send({})
      .expect(200, { replayed: false });
    expect(claim).toHaveBeenCalledWith(MEMBER);
  });
});
