import {
  ExecutionContext,
  INestApplication,
  Logger,
  UnauthorizedException,
} from '@nestjs/common';
import { Test } from '@nestjs/testing';
import type { Request } from 'express';
import request from 'supertest';

import { AdminActivityService } from 'src/admin/activity/admin-activity.service';
import { AuthAdminGuard } from 'src/admin/jwt-auth-admin.guard';
import { RolesGuard } from 'src/admin/roles.guard';
import { FirebaseAuthGuard } from 'src/auth/firebase-auth.guard';
import { RateLimitGuard } from 'src/auth/rate-limit.guard';
import { SanitisedExceptionFilter } from 'src/common/sanitised-exception.filter';
import { TermsAcceptanceGuard } from 'src/legal-documents/terms-acceptance.guard';
import { AdminMemberErasureService } from 'src/withdraw/admin-member-erasure.service';
import { UserContactOtpService } from 'src/withdraw/user-contact-otp.service';
import { WithdrawController } from 'src/withdraw/withdraw.controller';
import { WithdrawService } from 'src/withdraw/withdraw.service';

import { PlayIntegrityChallengeService } from './play-integrity-challenge.service';
import { PlayIntegrityDecoder } from './play-integrity-decoder';
import { PLAY_INTEGRITY_UNVERIFIED_MESSAGE } from './play-integrity-errors';
import { PlayIntegrityVerdictRecorder } from './play-integrity-verdict-recorder';

/**
 * The REAL WithdrawController route table with the REAL PlayIntegrityGuard,
 * behind a stand-in FirebaseAuthGuard, answering through the REAL
 * SanitisedExceptionFilter.
 *
 * The property under test is ordering. The app retries a 401 after refreshing
 * its session and replays the same headers, nonce included. If the nonce were
 * spent on the refused attempt, the retry could never pass — so the nonce may
 * only be consumed once authentication has succeeded.
 */
const AUTHORIZATION = 'Bearer fake-member-session';
const MEMBER = '64b000000000000000000001';
// Obviously fake.
const NONCE = 'H'.repeat(43);
const TOKEN = 'fake.integrity.token';

describe('Play Integrity on POST /withdraw/bank-transfer (real routing)', () => {
  let app: INestApplication;
  const consume = jest.fn();
  const decode = jest.fn();
  const record = jest.fn().mockResolvedValue(undefined);
  const createBankTransfer = jest.fn().mockResolvedValue({ _id: 'w-1' });
  let previousMode: string | undefined;
  let errorLog: jest.SpyInstance;

  beforeAll(async () => {
    previousMode = process.env.PLAY_INTEGRITY_MODE;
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
    const passThrough = { canActivate: () => true };

    const moduleRef = await Test.createTestingModule({
      controllers: [WithdrawController],
      providers: [
        { provide: WithdrawService, useValue: { createBankTransfer } },
        { provide: UserContactOtpService, useValue: {} },
        { provide: AdminMemberErasureService, useValue: {} },
        { provide: AdminActivityService, useValue: {} },
        { provide: PlayIntegrityChallengeService, useValue: { consume } },
        { provide: PlayIntegrityDecoder, useValue: { decode } },
        { provide: PlayIntegrityVerdictRecorder, useValue: { record } },
      ],
    })
      .overrideGuard(FirebaseAuthGuard)
      .useValue(firebaseStandIn)
      .overrideGuard(TermsAcceptanceGuard)
      .useValue(passThrough)
      .overrideGuard(RateLimitGuard)
      .useValue(passThrough)
      .overrideGuard(AuthAdminGuard)
      .useValue(passThrough)
      .overrideGuard(RolesGuard)
      .useValue(passThrough)
      .compile();

    app = moduleRef.createNestApplication();
    app.useGlobalFilters(new SanitisedExceptionFilter());
    await app.init();
  });

  afterAll(async () => {
    await app?.close();
    errorLog.mockRestore();
    if (previousMode === undefined) delete process.env.PLAY_INTEGRITY_MODE;
    else process.env.PLAY_INTEGRITY_MODE = previousMode;
  });

  beforeEach(() => {
    process.env.PLAY_INTEGRITY_MODE = 'enforce';
    consume.mockReset().mockResolvedValue({
      ok: true,
      challengeCreatedAt: new Date(),
    });
    decode.mockReset().mockResolvedValue({
      ok: false,
      failure: 'token_invalid',
      decodeMs: 1,
    });
    record.mockClear();
    createBankTransfer.mockClear();
  });

  const send = (authorization?: string) => {
    const call = request(app.getHttpServer())
      .post('/withdraw/bank-transfer')
      .set('X-Play-Integrity-Token', TOKEN)
      .set('X-Play-Integrity-Nonce', NONCE)
      .set('Idempotency-Key', 'bank-key-0001')
      .send({ amount_net: 50, amount_total: 50, currency: 'THB' });
    return authorization ? call.set('Authorization', authorization) : call;
  };

  it('given a request refused by authentication > then the nonce is NOT consumed and Google is not called', async () => {
    await send().expect(401);
    expect(consume).not.toHaveBeenCalled();
    expect(decode).not.toHaveBeenCalled();
    expect(record).not.toHaveBeenCalled();
    expect(createBankTransfer).not.toHaveBeenCalled();
  });

  it('given the 401-refresh retry replays the same headers > then the nonce is consumed exactly once, on the authenticated attempt', async () => {
    await send().expect(401);
    await send(AUTHORIZATION);
    expect(consume).toHaveBeenCalledTimes(1);
    expect(consume).toHaveBeenCalledWith({
      nonce: NONCE,
      userId: MEMBER,
      action: 'withdraw.bank_transfer',
      idempotencyKey: 'bank-key-0001',
    });
  });

  it('given a refused token in enforce > then the stable code survives the sanitising filter', async () => {
    const response = await send(AUTHORIZATION).expect(403);
    expect(response.body).toEqual({
      statusCode: 403,
      message: PLAY_INTEGRITY_UNVERIFIED_MESSAGE,
      code: 'PLAY_INTEGRITY_FAILED',
      timestamp: expect.any(String),
      path: '/withdraw/bank-transfer',
    });
    expect(createBankTransfer).not.toHaveBeenCalled();
  });

  it('given a failing verdict with a remediation > then the dialog name reaches the client', async () => {
    decode.mockResolvedValue({
      ok: true,
      payload: {
        requestDetails: { nonce: NONCE, timestampMillis: String(Date.now()) },
        appIntegrity: { appRecognitionVerdict: 'UNRECOGNIZED_VERSION' },
        deviceIntegrity: {},
        accountDetails: { appLicensingVerdict: 'UNLICENSED' },
      },
      decodeMs: 1,
    });
    const response = await send(AUTHORIZATION).expect(403);
    expect(response.body).toMatchObject({
      code: 'PLAY_INTEGRITY_FAILED',
      remediation: 'GET_LICENSED',
    });
  });

  it('given mode off > then the money route behaves exactly as before', async () => {
    delete process.env.PLAY_INTEGRITY_MODE;
    await send(AUTHORIZATION).expect(201);
    expect(consume).not.toHaveBeenCalled();
    expect(decode).not.toHaveBeenCalled();
    expect(record).not.toHaveBeenCalled();
    expect(createBankTransfer).toHaveBeenCalledTimes(1);
  });
});
