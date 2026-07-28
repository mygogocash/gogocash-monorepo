import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { Reflector } from '@nestjs/core';
import request from 'supertest';

import { RateLimitGuard } from 'src/auth/rate-limit.guard';

import { PartnerCredentialGuard } from './partner-credential.guard';
import { PartnerIngestController } from './partner-ingest.controller';
import { PartnerIngestService } from './partner-ingest.service';

/**
 * Controller-level test: the guards themselves are exercised in their own
 * specs; here we assert the controller returns 200 with the outcomes shape
 * the service produced, and that the request body is validated by the DTO
 * (missing `events` → 400 batch-level, per DTO contract, not per-event).
 */
describe('PartnerIngestController > POST /partner/v1/events', () => {
  let app: INestApplication;
  let ingest: { ingestBatch: jest.Mock };

  beforeEach(async () => {
    ingest = {
      ingestBatch: jest.fn().mockResolvedValue({
        outcomes: [
          {
            event_id: 'evt-1',
            outcome: 'accepted',
            would_match_tasks: ['signup'],
          },
        ],
      }),
    };

    const moduleRef: TestingModule = await Test.createTestingModule({
      controllers: [PartnerIngestController],
      providers: [
        { provide: PartnerIngestService, useValue: ingest },
        Reflector,
      ],
    })
      // Bypass the credential guard for this spec — the guard's own tests
      // cover 403/503 shapes — but stamp the request so the controller can
      // read `req.partner` as if we'd authenticated.
      .overrideGuard(PartnerCredentialGuard)
      .useValue({
        canActivate: (ctx: {
          switchToHttp: () => { getRequest: () => Record<string, unknown> };
        }) => {
          const req = ctx.switchToHttp().getRequest();
          req.partner = {
            partner_key: 'minipay',
            credential_id: 'pk_test',
            env: 'sandbox',
          };
          return true;
        },
      })
      .overrideGuard(RateLimitGuard)
      .useValue({ canActivate: () => true })
      .compile();

    app = moduleRef.createNestApplication();
    app.useGlobalPipes(
      new ValidationPipe({ transform: true, whitelist: true }),
    );
    await app.init();
  });

  afterEach(async () => {
    await app.close();
  });

  it('returns 200 with per-event outcomes for a well-formed batch', async () => {
    const res = await request(app.getHttpServer())
      .post('/partner/v1/events')
      .send({
        events: [
          {
            event_id: 'evt-1',
            action_key: 'signup',
            occurred_at: new Date().toISOString(),
            wallet: '0xabc0000000000000000000000000000000000042',
          },
        ],
      });
    expect(res.status).toBe(200);
    expect(res.body.outcomes).toHaveLength(1);
    expect(res.body.outcomes[0].outcome).toBe('accepted');
    expect(ingest.ingestBatch).toHaveBeenCalledTimes(1);
    expect(ingest.ingestBatch.mock.calls[0]![0].partner.env).toBe('sandbox');
  });

  it('rejects an empty batch at the DTO layer with 400 (whole-request shape violation)', async () => {
    const res = await request(app.getHttpServer())
      .post('/partner/v1/events')
      .send({ events: [] });
    expect(res.status).toBe(400);
    // The batch-level 400 is the ONE place a request-shape violation
    // legitimately fails the whole batch — a missing events array cannot
    // be reported per-event.
    expect(ingest.ingestBatch).not.toHaveBeenCalled();
  });
});
