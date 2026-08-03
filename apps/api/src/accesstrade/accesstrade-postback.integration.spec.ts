import { INestApplication } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Test, TestingModule } from '@nestjs/testing';
import request from 'supertest';
import { RateLimitGuard } from 'src/auth/rate-limit.guard';
import { ConversionIngestService } from 'src/involve/conversion-ingest.service';
import { AccesstradePostbackTokenGuard } from './accesstrade-postback-token.guard';
import { AccesstradeController } from './accesstrade.controller';

describe('GET /accesstrade/postback (integration)', () => {
  let app: INestApplication;
  const ORIGINAL_SECRET = process.env.ACCESSTRADE_POSTBACK_SECRET;

  const conversionIngestService = {
    upsertFromNetworkPostback: jest.fn().mockResolvedValue(undefined),
  };

  beforeEach(async () => {
    jest.clearAllMocks();
    const moduleRef: TestingModule = await Test.createTestingModule({
      controllers: [AccesstradeController],
      providers: [
        AccesstradePostbackTokenGuard,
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
      delete process.env.ACCESSTRADE_POSTBACK_SECRET;
    else process.env.ACCESSTRADE_POSTBACK_SECRET = ORIGINAL_SECRET;
  });

  it('AccesstradeController > given an unauthenticated postback > then rejects', async () => {
    delete process.env.ACCESSTRADE_POSTBACK_SECRET;

    const res = await request(app.getHttpServer()).get(
      '/accesstrade/postback?token=anything&conversionId=AT-1&campaignId=1&reward=1',
    );

    expect(res.status).toBe(401);
    expect(res.body.message).toMatch(/temporarily unavailable/i);
    expect(res.body.message).not.toMatch(/postback secret|not configured/i);
    expect(
      conversionIngestService.upsertFromNetworkPostback,
    ).not.toHaveBeenCalled();
  });

  it('returns 401 when token query param does not match', async () => {
    process.env.ACCESSTRADE_POSTBACK_SECRET = 'expected-postback-secret';

    const res = await request(app.getHttpServer()).get(
      '/accesstrade/postback?token=wrong-token&conversionId=AT-1&campaignId=1',
    );

    expect(res.status).toBe(401);
    expect(res.body.message).toMatch(/invalid postback token/i);
    expect(
      conversionIngestService.upsertFromNetworkPostback,
    ).not.toHaveBeenCalled();
  });

  it('returns 200 OK when token matches ACCESSTRADE_POSTBACK_SECRET', async () => {
    process.env.ACCESSTRADE_POSTBACK_SECRET = 'expected-postback-secret';

    const res = await request(app.getHttpServer()).get(
      '/accesstrade/postback?token=expected-postback-secret&conversionId=AT-1&campaignId=1&status=success&reward=5',
    );

    expect(res.status).toBe(200);
    expect(res.text).toBe('OK');
    expect(
      conversionIngestService.upsertFromNetworkPostback,
    ).toHaveBeenCalledWith(
      expect.objectContaining({
        provider_conversion_id: 'AT-1',
        source: 'accesstrade',
        raw: expect.not.objectContaining({ token: expect.anything() }),
      }),
      'accesstrade',
    );
  });
});
