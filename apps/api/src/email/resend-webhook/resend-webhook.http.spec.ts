import 'reflect-metadata';
import { HttpException, Logger, type ExecutionContext } from '@nestjs/common';
import { GUARDS_METADATA } from '@nestjs/common/constants';
import { Reflector } from '@nestjs/core';
import { getModelToken } from '@nestjs/mongoose';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import { Resend } from 'resend';
import request from 'supertest';

import {
  RATE_LIMIT_KEY,
  RateLimitGuard,
  type RateLimitOptions,
} from '../../auth/rate-limit.guard';
import {
  RESEND_WEBHOOK_BODY_LIMIT_BYTES,
  registerApiBodyParsers,
} from '../../common/register-api-body-parsers';
import { SanitisedExceptionFilter } from '../../common/sanitised-exception.filter';
import { NotificationDelivery } from '../../notification/schemas/notification-delivery.schema';
import { OpsAlertDelivery } from '../../ops-alert/schemas/ops-alert-delivery.schema';
import { User } from '../../user/schemas/user.schema';
import { RESEND_CLIENT } from '../resend.provider';
import { ResendWebhookController } from './resend-webhook.controller';
import { RESEND_WEBHOOK_PORT_PROVIDER } from './resend-webhook.mongo.adapter';
import { ResendWebhookService } from './resend-webhook.service';
import {
  FIXTURE_EMAIL_ID,
  TEST_RESEND_WEBHOOK_SECRET,
  fixtureSignedAtMs,
  resendEmailEventBody,
  signResendWebhook,
  signedBounceFixture,
} from './resend-webhook.test-support';
import { ResendWebhookEvent } from './schemas/resend-webhook-event.schema';

/**
 * #5724 slice 3.1 over HTTP: the real Nest wiring main.ts uses (raw body
 * kept by `rawBody: true`, the API body parsers, the sanitised error filter),
 * so the route proves Resend's exact bytes reach `resend.webhooks.verify`.
 */
describe('POST /webhooks/resend (#5724 slice 3.1)', () => {
  const saved = {
    enabled: process.env.RESEND_WEBHOOK_ENABLED,
    secret: process.env.RESEND_WEBHOOK_SECRET,
  };
  const fixture = signedBounceFixture();
  let app: NestExpressApplication;
  let notificationUpdate: jest.Mock;
  let inboxCreate: jest.Mock;

  beforeEach(async () => {
    process.env.RESEND_WEBHOOK_ENABLED = '1';
    process.env.RESEND_WEBHOOK_SECRET = TEST_RESEND_WEBHOOK_SECRET;
    jest.spyOn(Date, 'now').mockReturnValue(fixtureSignedAtMs(fixture) + 1_000);
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    notificationUpdate = jest.fn().mockResolvedValue({ matchedCount: 1 });
    inboxCreate = jest.fn().mockResolvedValue({});
    const ledger = (updateOne: jest.Mock) => ({
      updateOne,
      // #5724 slice 3.2: the fixture is a hard bounce, so the member row is
      // read for its member; none here, so no address is marked.
      findOne: jest.fn(() => ({
        select: () => ({ lean: () => Promise.resolve(null) }),
      })),
      collection: { createIndex: jest.fn().mockResolvedValue('ok') },
    });
    const moduleRef = await Test.createTestingModule({
      controllers: [ResendWebhookController],
      providers: [
        ResendWebhookService,
        RESEND_WEBHOOK_PORT_PROVIDER,
        RateLimitGuard,
        {
          provide: RESEND_CLIENT,
          useValue: new Resend('re_test_local_key'),
        },
        {
          provide: getModelToken(NotificationDelivery.name),
          useValue: ledger(notificationUpdate),
        },
        {
          provide: getModelToken(OpsAlertDelivery.name),
          useValue: ledger(jest.fn().mockResolvedValue({ matchedCount: 0 })),
        },
        {
          provide: getModelToken(ResendWebhookEvent.name),
          useValue: {
            createIndexes: jest.fn().mockResolvedValue(undefined),
            findOne: jest.fn(() => ({ lean: () => Promise.resolve(null) })),
            create: inboxCreate,
          },
        },
        {
          provide: getModelToken(User.name),
          useValue: { findById: jest.fn(), updateOne: jest.fn() },
        },
      ],
    }).compile();
    app = moduleRef.createNestApplication<NestExpressApplication>({
      rawBody: true,
      logger: false,
    });
    registerApiBodyParsers(app);
    app.useGlobalFilters(new SanitisedExceptionFilter());
    await app.init();
  });

  afterEach(async () => {
    if (app) await app.close();
    jest.restoreAllMocks();
    if (saved.enabled === undefined) delete process.env.RESEND_WEBHOOK_ENABLED;
    else process.env.RESEND_WEBHOOK_ENABLED = saved.enabled;
    if (saved.secret === undefined) delete process.env.RESEND_WEBHOOK_SECRET;
    else process.env.RESEND_WEBHOOK_SECRET = saved.secret;
  });

  const post = (body: string, headers: Record<string, string>) =>
    request(app.getHttpServer())
      .post('/webhooks/resend')
      .set('content-type', 'application/json')
      .set(headers)
      .send(body);

  it('the signed fixture, byte for byte > 200 and the bounce is stored', async () => {
    const response = await post(fixture.body, fixture.headers).expect(200);

    expect(response.body).toEqual({ received: true, outcome: 'notification' });
    expect(notificationUpdate).toHaveBeenCalledWith(
      { provider_message_id: FIXTURE_EMAIL_ID, channel: 'email' },
      expect.objectContaining({
        $min: {
          'provider_outcome.bounced_at': new Date('2026-11-07T01:02:00.000Z'),
        },
      }),
    );
  });

  it('a bad signature > 401 and nothing written', async () => {
    await post(fixture.body, {
      ...fixture.headers,
      'svix-signature': 'v1,AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=',
    }).expect(401);

    expect(notificationUpdate).not.toHaveBeenCalled();
    expect(inboxCreate).not.toHaveBeenCalled();
  });

  it('the fixture re-serialised (what a parsed body would give) > 401', async () => {
    await post(
      JSON.stringify(JSON.parse(fixture.body)),
      fixture.headers,
    ).expect(401);

    expect(notificationUpdate).not.toHaveBeenCalled();
  });

  it('switched off > 503 and nothing written, even for a good signature', async () => {
    delete process.env.RESEND_WEBHOOK_ENABLED;

    await post(fixture.body, fixture.headers).expect(503);

    expect(notificationUpdate).not.toHaveBeenCalled();
    expect(inboxCreate).not.toHaveBeenCalled();
  });
  /*
   * #5862 W-4: the route reads at most 64 KiB, whatever its content type, and
   * still hands the signature check the exact bytes Resend signed.
   */
  describe('the body cap (#5862 W-4)', () => {
    const signedAtSeconds = Math.floor(fixtureSignedAtMs(fixture) / 1000);

    /** A signed delivery event padded to exactly `bytes` bytes. */
    const signedOfSize = (bytes: number) => {
      const bare = resendEmailEventBody('email.delivered', {
        data: { pad: '' },
      });
      const body = resendEmailEventBody('email.delivered', {
        data: { pad: 'x'.repeat(bytes - Buffer.byteLength(bare)) },
      });
      expect(Buffer.byteLength(body)).toBe(bytes);
      return signResendWebhook(body, {
        id: `msg_size_${bytes}`,
        timestampSeconds: signedAtSeconds,
      });
    };

    it('a signed event of exactly 64 KiB > 200: the exact raw body reaches the signature check', async () => {
      const signed = signedOfSize(RESEND_WEBHOOK_BODY_LIMIT_BYTES);

      const response = await post(signed.body, signed.headers).expect(200);

      expect(response.body).toEqual({
        received: true,
        outcome: 'notification',
      });
      expect(inboxCreate).toHaveBeenCalledTimes(1);
    });

    it('a signed event one byte over 64 KiB > 413 and nothing read or written', async () => {
      const signed = signedOfSize(RESEND_WEBHOOK_BODY_LIMIT_BYTES + 1);

      await post(signed.body, signed.headers).expect(413);

      expect(notificationUpdate).not.toHaveBeenCalled();
      expect(inboxCreate).not.toHaveBeenCalled();
    });

    it.each([
      ['another case', '/Webhooks/Resend'],
      ['a trailing slash', '/webhooks/resend/'],
    ])(
      'over 64 KiB on the route written with %s > 413',
      async (_label, path) => {
        const signed = signedOfSize(RESEND_WEBHOOK_BODY_LIMIT_BYTES + 1);

        await request(app.getHttpServer())
          .post(path)
          .set('content-type', 'application/json')
          .set(signed.headers)
          .send(signed.body)
          .expect(413);

        expect(notificationUpdate).not.toHaveBeenCalled();
      },
    );

    it.each(['application/x-www-form-urlencoded', 'text/plain'])(
      'a %s body over 64 KiB > 413, not read by the 256 KB parsers',
      async (type) => {
        await request(app.getHttpServer())
          .post('/webhooks/resend')
          .set('content-type', type)
          .set(fixture.headers)
          .send(`a=${'x'.repeat(RESEND_WEBHOOK_BODY_LIMIT_BYTES)}`)
          .expect(413);

        expect(notificationUpdate).not.toHaveBeenCalled();
      },
    );
  });

  /*
   * #5862 W-4: a per-client budget, so one caller cannot make the API check
   * signatures without end; generous enough that Svix's own bursts (a few
   * sending addresses, retried on 429) never reach it.
   */
  describe('the rate limit (#5862 W-4)', () => {
    const handler = ResendWebhookController.prototype.receive;

    it('runs RateLimitGuard on the route with a generous per-client budget', () => {
      expect(Reflect.getMetadata(GUARDS_METADATA, handler)).toEqual([
        RateLimitGuard,
      ]);
      const budget = Reflect.getMetadata(RATE_LIMIT_KEY, handler) as
        RateLimitOptions | undefined;
      expect(budget).toEqual({ windowMs: 60_000, max: 1_200 });
    });

    it('answers 429 to one client past the budget, and another client is not affected', async () => {
      const guard = new RateLimitGuard(new Reflector());
      const contextFor = (ip: string) =>
        ({
          getHandler: () => handler,
          getClass: () => ResendWebhookController,
          switchToHttp: () => ({
            getRequest: () => ({
              ip,
              route: { path: '/webhooks/resend' },
              headers: {},
              socket: { remoteAddress: ip },
            }),
          }),
        }) as unknown as ExecutionContext;

      for (let i = 0; i < 1_200; i += 1) {
        await expect(
          Promise.resolve(guard.canActivate(contextFor('203.0.113.7'))),
        ).resolves.toBe(true);
      }
      let refused: unknown;
      try {
        await guard.canActivate(contextFor('203.0.113.7'));
      } catch (error) {
        refused = error;
      }
      expect(refused).toBeInstanceOf(HttpException);
      expect((refused as HttpException).getStatus()).toBe(429);
      await expect(
        Promise.resolve(guard.canActivate(contextFor('198.51.100.9'))),
      ).resolves.toBe(true);
    });

    it('the signed fixture still passes through the guard over HTTP', async () => {
      const spy = jest.spyOn(RateLimitGuard.prototype, 'canActivate');

      await post(fixture.body, fixture.headers).expect(200);

      expect(spy).toHaveBeenCalledTimes(1);
    });
  });
});
