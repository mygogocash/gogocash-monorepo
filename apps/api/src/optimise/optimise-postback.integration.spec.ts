import { INestApplication } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Test, TestingModule } from '@nestjs/testing';
import request from 'supertest';
import { RateLimitGuard } from 'src/auth/rate-limit.guard';
import { ConversionIngestService } from 'src/involve/conversion-ingest.service';
import { OptimisePostbackTokenGuard } from './optimise-postback-token.guard';
import { OptimiseController } from './optimise.controller';

describe('GET /optimise/postback (integration)', () => {
  let app: INestApplication;
  const ORIGINAL_SECRET = process.env.OPTIMISE_POSTBACK_SECRET;

  const conversionIngestService = {
    upsertFromNetworkPostback: jest.fn().mockResolvedValue(undefined),
  };

  beforeEach(async () => {
    jest.clearAllMocks();
    const moduleRef: TestingModule = await Test.createTestingModule({
      controllers: [OptimiseController],
      providers: [
        OptimisePostbackTokenGuard,
        RateLimitGuard,
        Reflector,
        {
          provide: ConversionIngestService,
          useValue: conversionIngestService,
        },
      ],
    }).compile();

    app = moduleRef.createNestApplication();
    await app.init();
  });

  afterEach(async () => {
    await app?.close();
    if (ORIGINAL_SECRET === undefined)
      delete process.env.OPTIMISE_POSTBACK_SECRET;
    else process.env.OPTIMISE_POSTBACK_SECRET = ORIGINAL_SECRET;
  });

  it('OptimiseController > given an unauthenticated postback > then rejects', async () => {
    delete process.env.OPTIMISE_POSTBACK_SECRET;

    const res = await request(app.getHttpServer()).get(
      '/optimise/postback?token=anything&conversionId=OPT-1&productId=1&commission=1',
    );

    expect(res.status).toBe(401);
    expect(res.body.message).toMatch(/temporarily unavailable/i);
    expect(res.body.message).not.toMatch(/postback secret|not configured/i);
    expect(
      conversionIngestService.upsertFromNetworkPostback,
    ).not.toHaveBeenCalled();
  });

  it('returns 401 when token query param does not match', async () => {
    process.env.OPTIMISE_POSTBACK_SECRET = 'expected-postback-secret';

    const res = await request(app.getHttpServer()).get(
      '/optimise/postback?token=wrong-token&conversionId=OPT-1&productId=1',
    );

    expect(res.status).toBe(401);
    expect(res.body.message).toMatch(/invalid postback token/i);
    expect(
      conversionIngestService.upsertFromNetworkPostback,
    ).not.toHaveBeenCalled();
  });

  it('returns 200 OK when token matches OPTIMISE_POSTBACK_SECRET', async () => {
    process.env.OPTIMISE_POSTBACK_SECRET = 'expected-postback-secret';

    const res = await request(app.getHttpServer()).get(
      '/optimise/postback?token=expected-postback-secret&conversionId=OPT-1&productId=1&status=approved&commission=5',
    );

    expect(res.status).toBe(200);
    expect(res.text).toBe('OK');
    expect(
      conversionIngestService.upsertFromNetworkPostback,
    ).toHaveBeenCalledWith(
      expect.objectContaining({
        provider_conversion_id: 'OPT-1',
        source: 'optimise',
        raw: expect.not.objectContaining({ token: expect.anything() }),
      }),
      'optimise',
    );
  });
});
