import { INestApplication, Logger } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Test, TestingModule } from '@nestjs/testing';
import request from 'supertest';
import { RateLimitGuard } from 'src/auth/rate-limit.guard';
import { ConversionIngestService } from 'src/involve/conversion-ingest.service';
import { ImpactPostbackTokenGuard } from './impact-postback-token.guard';
import { ImpactController } from './impact.controller';

const MEMBER = '64b7f0c2a1b2c3d4e5f60718';
const SECRET = 'expected-impact-secret';
const ENV_KEYS = [
  'IMPACT_POSTBACK_SECRET',
  'ENABLE_IMPACT_CONVERSION_INGESTION',
  'IMPACT_ACCOUNT_SID',
  'IMPACT_AUTH_TOKEN',
  'IMPACT_ACTIVE_CONTRACT_GATE',
] as const;

function openRoute(): void {
  process.env.IMPACT_POSTBACK_SECRET = SECRET;
  process.env.ENABLE_IMPACT_CONVERSION_INGESTION = 'true';
  process.env.IMPACT_ACCOUNT_SID = 'sid-test';
  process.env.IMPACT_AUTH_TOKEN = 'token-test';
  process.env.IMPACT_ACTIVE_CONTRACT_GATE = '1';
}

function notice(extra: Record<string, string> = {}): string {
  return new URLSearchParams({
    Id: 'A-1',
    CampaignId: '50251',
    State: 'APPROVED',
    Payout: '61.73',
    Amount: '1234.50',
    Currency: 'THB',
    EventDate: '2026-09-14T10:30:01-07:00',
    SubId1: MEMBER,
    ...extra,
  }).toString();
}

describe('GET and POST /impact/postback (#3111 slice 2)', () => {
  let app: INestApplication;
  const saved: Partial<Record<(typeof ENV_KEYS)[number], string>> = {};
  const conversionIngestService = {
    upsertFromNetworkPostback: jest.fn().mockResolvedValue({}),
  };

  beforeEach(async () => {
    jest.clearAllMocks();
    for (const key of ENV_KEYS) {
      saved[key] = process.env[key];
      delete process.env[key];
    }
    const moduleRef: TestingModule = await Test.createTestingModule({
      controllers: [ImpactController],
      providers: [
        ImpactPostbackTokenGuard,
        RateLimitGuard,
        Reflector,
        { provide: ConversionIngestService, useValue: conversionIngestService },
      ],
    }).compile();
    app = moduleRef.createNestApplication();
    await app.init();
  });

  afterEach(async () => {
    await app?.close();
    for (const key of ENV_KEYS) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    }
  });

  it('given no IMPACT_POSTBACK_SECRET > then refuses with the generic answer and stores nothing', async () => {
    openRoute();
    delete process.env.IMPACT_POSTBACK_SECRET;
    const res = await request(app.getHttpServer()).get(
      `/impact/postback?token=anything&${notice()}`,
    );
    expect(res.status).toBe(401);
    expect(res.body.message).toMatch(/temporarily unavailable/i);
    expect(res.body.message).not.toMatch(
      /IMPACT_POSTBACK_SECRET|not configured/i,
    );
    expect(
      conversionIngestService.upsertFromNetworkPostback,
    ).not.toHaveBeenCalled();
  });

  it('given a wrong token > then refuses and stores nothing', async () => {
    openRoute();
    const res = await request(app.getHttpServer()).get(
      `/impact/postback?token=wrong-token&${notice()}`,
    );
    expect(res.status).toBe(401);
    expect(res.body.message).toMatch(/invalid postback token/i);
    expect(
      conversionIngestService.upsertFromNetworkPostback,
    ).not.toHaveBeenCalled();
  });

  it('given the right token while Impact intake or the contract gate is off > then answers 503 and stores nothing', async () => {
    openRoute();
    delete process.env.ENABLE_IMPACT_CONVERSION_INGESTION;
    const off = await request(app.getHttpServer()).get(
      `/impact/postback?token=${SECRET}&${notice()}`,
    );
    openRoute();
    process.env.IMPACT_ACTIVE_CONTRACT_GATE = '0';
    const gated = await request(app.getHttpServer()).get(
      `/impact/postback?token=${SECRET}&${notice()}`,
    );
    expect(off.status).toBe(503);
    expect(gated.status).toBe(503);
    expect(
      conversionIngestService.upsertFromNetworkPostback,
    ).not.toHaveBeenCalled();
  });

  // #5862 W-2: the switch runs before the token guard, so a closed route
  // answers as closed whatever token, or none, a caller sends.
  it('given the route switched off > then answers 503 for a wrong or missing token too, and stores nothing', async () => {
    openRoute();
    delete process.env.ENABLE_IMPACT_CONVERSION_INGESTION;
    const wrong = await request(app.getHttpServer()).get(
      `/impact/postback?token=wrong-token&${notice()}`,
    );
    const none = await request(app.getHttpServer())
      .post(`/impact/postback?${notice()}`)
      .send({});
    delete process.env.IMPACT_POSTBACK_SECRET;
    const unset = await request(app.getHttpServer()).get(
      `/impact/postback?token=anything&${notice()}`,
    );
    for (const res of [wrong, none, unset]) {
      expect(res.status).toBe(503);
      expect(res.body.message).toMatch(/temporarily unavailable/i);
    }
    expect(
      conversionIngestService.upsertFromNetworkPostback,
    ).not.toHaveBeenCalled();
  });

  it('given an APPROVED notice > then the network ingest gets it as pending, never approved (D36)', async () => {
    openRoute();
    const res = await request(app.getHttpServer()).get(
      `/impact/postback?token=${SECRET}&${notice()}`,
    );
    expect(res.status).toBe(200);
    expect(res.text).toBe('OK');
    expect(
      conversionIngestService.upsertFromNetworkPostback,
    ).toHaveBeenCalledTimes(1);
    const [payload, source] =
      conversionIngestService.upsertFromNetworkPostback.mock.calls[0];
    expect(source).toBe('impact');
    expect(payload).toMatchObject({
      provider_conversion_id: 'A-1',
      source: 'impact',
      conversion_status: 'pending',
      aff_sub1: `user_id:${MEMBER}`,
      offer_id: 50251,
    });
    expect(payload.raw).toMatchObject({
      State: 'APPROVED',
      source: 'impact_notice',
    });
    expect(payload.raw).not.toHaveProperty('token');
  });

  it('given a REVERSED notice by POST > then the ingest gets it as rejected', async () => {
    openRoute();
    const res = await request(app.getHttpServer())
      .post(`/impact/postback?token=${SECRET}`)
      .send({
        Id: 'A-2',
        CampaignId: 50251,
        State: 'REVERSED',
        Payout: '0',
        Amount: '10',
        Currency: 'THB',
        EventDate: '2026-09-14T10:30:01-07:00',
        SubId1: MEMBER,
      });
    expect(res.status).toBe(201);
    expect(res.text).toBe('OK');
    expect(
      conversionIngestService.upsertFromNetworkPostback.mock.calls[0][0],
    ).toMatchObject({
      provider_conversion_id: 'A-2',
      conversion_status: 'rejected',
    });
  });

  it('given a notice it cannot map > then answers SKIPPED, stores nothing and logs one count-only warning', async () => {
    openRoute();
    const warn = jest
      .spyOn(Logger.prototype, 'warn')
      .mockImplementation(() => undefined);
    try {
      const res = await request(app.getHttpServer()).get(
        `/impact/postback?token=${SECRET}&${notice({ Currency: '' })}`,
      );
      expect(res.status).toBe(200);
      expect(res.text).toBe('SKIPPED');
      expect(
        conversionIngestService.upsertFromNetworkPostback,
      ).not.toHaveBeenCalled();
      expect(warn).toHaveBeenCalledTimes(1);
      expect(warn).toHaveBeenCalledWith('impact_notice_skipped');
    } finally {
      warn.mockRestore();
    }
  });

  it('given ingest returns null (no mint receipt) > then answers SKIPPED and logs impact_notice_skipped_no_mint', async () => {
    openRoute();
    conversionIngestService.upsertFromNetworkPostback.mockResolvedValueOnce(
      null,
    );
    const warn = jest
      .spyOn(Logger.prototype, 'warn')
      .mockImplementation(() => undefined);
    try {
      const res = await request(app.getHttpServer()).get(
        `/impact/postback?token=${SECRET}&${notice()}`,
      );
      expect(res.status).toBe(200);
      expect(res.text).toBe('SKIPPED');
      expect(
        conversionIngestService.upsertFromNetworkPostback,
      ).toHaveBeenCalledTimes(1);
      expect(warn).toHaveBeenCalledWith('impact_notice_skipped_no_mint');
      expect(warn).not.toHaveBeenCalledWith('impact_notice_skipped');
    } finally {
      warn.mockRestore();
    }
  });

  it.each(['false', '1', 'TRUE'])(
    'given ENABLE_IMPACT_CONVERSION_INGESTION=%s (not the literal true) > then answers 503 and stores nothing',
    async (value) => {
      openRoute();
      process.env.ENABLE_IMPACT_CONVERSION_INGESTION = value;
      const res = await request(app.getHttpServer()).get(
        `/impact/postback?token=${SECRET}&${notice()}`,
      );
      expect(res.status).toBe(503);
      expect(
        conversionIngestService.upsertFromNetworkPostback,
      ).not.toHaveBeenCalled();
    },
  );

  it('given a POST whose query and body both carry Id > then the body Id is stored', async () => {
    openRoute();
    const res = await request(app.getHttpServer())
      .post(`/impact/postback?token=${SECRET}&${notice({ Id: 'QUERY-1' })}`)
      .send({
        Id: 'BODY-1',
        CampaignId: 50251,
        State: 'APPROVED',
        Payout: '61.73',
        Amount: '1234.50',
        Currency: 'THB',
        EventDate: '2026-09-14T10:30:01-07:00',
        SubId1: MEMBER,
      });
    expect(res.status).toBe(201);
    expect(
      conversionIngestService.upsertFromNetworkPostback.mock.calls[0][0],
    ).toMatchObject({ provider_conversion_id: 'BODY-1' });
  });

  it('given a token repeated with the right value second > then refuses with 401 and stores nothing', async () => {
    openRoute();
    const res = await request(app.getHttpServer()).get(
      `/impact/postback?token=wrong-token&token=${SECRET}&${notice()}`,
    );
    expect(res.status).toBe(401);
    expect(res.body.message).toMatch(/invalid postback token/i);
    expect(
      conversionIngestService.upsertFromNetworkPostback,
    ).not.toHaveBeenCalled();
  });
});
