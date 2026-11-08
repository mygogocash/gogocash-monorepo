import 'reflect-metadata';
import { Logger } from '@nestjs/common';
import { getModelToken } from '@nestjs/mongoose';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import { Resend } from 'resend';
import request from 'supertest';

import { registerApiBodyParsers } from '../../common/register-api-body-parsers';
import { SanitisedExceptionFilter } from '../../common/sanitised-exception.filter';
import { NotificationDelivery } from '../../notification/schemas/notification-delivery.schema';
import { OpsAlertDelivery } from '../../ops-alert/schemas/ops-alert-delivery.schema';
import { User } from '../../user/schemas/user.schema';
import { RESEND_CLIENT } from '../resend.provider';
import { ResendWebhookController } from './resend-webhook.controller';
import { ResendWebhookService } from './resend-webhook.service';
import {
  FIXTURE_EMAIL_ID,
  TEST_RESEND_WEBHOOK_SECRET,
  fixtureSignedAtMs,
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
});
