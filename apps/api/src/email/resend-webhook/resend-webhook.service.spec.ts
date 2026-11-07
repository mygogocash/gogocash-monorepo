import {
  BadRequestException,
  HttpException,
  Logger,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { Resend } from 'resend';

import type { ResendLike } from '../resend.provider';
import { ResendWebhookService } from './resend-webhook.service';
import {
  FIXTURE_ADDRESS,
  FIXTURE_EMAIL_ID,
  TEST_RESEND_WEBHOOK_SECRET,
  fixtureSignedAtMs,
  resendEmailEventBody,
  signResendWebhook,
  signedBounceFixture,
  type SignedResendWebhook,
} from './resend-webhook.test-support';

/**
 * #5724 slice 3.1: POST /webhooks/resend.
 *
 * Every signature here is checked by the REAL `resend.webhooks.verify` (a
 * `Resend` client built the way `resendClientProvider` builds it), never a
 * fake, so the spec proves the SDK accepts what Resend sends and refuses the
 * rest. The models are fakes; the real-Mongo spec proves the writes.
 */

const NOW_SECONDS = Math.floor(Date.UTC(2026, 10, 7, 2, 0, 0) / 1000);

type UpdateResult = { matchedCount: number };

function fakeLedger(matched = false) {
  return {
    updateOne: jest.fn(
      (_filter: unknown, _update: unknown): Promise<UpdateResult> =>
        Promise.resolve({ matchedCount: matched ? 1 : 0 }),
    ),
    collection: {
      createIndex: jest.fn().mockResolvedValue('provider_message_id_1'),
    },
  };
}

function fakeInbox(existing: Record<string, unknown> | null = null) {
  return {
    createIndexes: jest.fn().mockResolvedValue(undefined),
    findOne: jest.fn(() => ({
      lean: () => Promise.resolve(existing),
    })),
    create: jest.fn().mockResolvedValue({}),
  };
}

function build(
  options: {
    notificationMatches?: boolean;
    opsMatches?: boolean;
    existing?: Record<string, unknown> | null;
    resend?: ResendLike;
  } = {},
) {
  const notification = fakeLedger(options.notificationMatches);
  const ops = fakeLedger(options.opsMatches);
  const inbox = fakeInbox(options.existing ?? null);
  const resend =
    options.resend ??
    (new Resend('re_test_local_key') as unknown as ResendLike);
  const service = new ResendWebhookService(
    notification as never,
    ops as never,
    inbox as never,
    resend,
  );
  return { service, notification, ops, inbox };
}

function handleSigned(
  service: ResendWebhookService,
  signed: SignedResendWebhook,
) {
  return service.handle({
    rawBody: Buffer.from(signed.body, 'utf8'),
    headers: {
      id: signed.headers['svix-id'],
      timestamp: signed.headers['svix-timestamp'],
      signature: signed.headers['svix-signature'],
    },
  });
}

function signedEvent(
  type: string,
  options: Parameters<typeof resendEmailEventBody>[1] & { id?: string } = {},
) {
  return signResendWebhook(resendEmailEventBody(type, options), {
    id: options.id ?? `msg_${type.replace(/\W/g, '_')}`,
    timestampSeconds: NOW_SECONDS,
  });
}

async function statusOf(promise: Promise<unknown>): Promise<number> {
  try {
    await promise;
    return 200;
  } catch (error) {
    if (error instanceof HttpException) return error.getStatus();
    throw error;
  }
}

function nothingTouched(h: ReturnType<typeof build>) {
  expect(h.notification.updateOne).not.toHaveBeenCalled();
  expect(h.ops.updateOne).not.toHaveBeenCalled();
  expect(h.inbox.findOne).not.toHaveBeenCalled();
  expect(h.inbox.create).not.toHaveBeenCalled();
  expect(h.inbox.createIndexes).not.toHaveBeenCalled();
  expect(h.notification.collection.createIndex).not.toHaveBeenCalled();
}

describe('ResendWebhookService (#5724 slice 3.1)', () => {
  const saved = {
    enabled: process.env.RESEND_WEBHOOK_ENABLED,
    secret: process.env.RESEND_WEBHOOK_SECRET,
  };
  let logged: string[];

  beforeEach(() => {
    process.env.RESEND_WEBHOOK_ENABLED = '1';
    process.env.RESEND_WEBHOOK_SECRET = TEST_RESEND_WEBHOOK_SECRET;
    jest.spyOn(Date, 'now').mockReturnValue(NOW_SECONDS * 1000 + 30_000);
    logged = [];
    for (const method of [
      'log',
      'warn',
      'error',
      'debug',
      'verbose',
    ] as const) {
      jest
        .spyOn(Logger.prototype, method)
        .mockImplementation((...args: unknown[]) => {
          logged.push(args.map((arg) => String(arg)).join(' '));
        });
    }
  });

  afterEach(() => {
    jest.restoreAllMocks();
    if (saved.enabled === undefined) delete process.env.RESEND_WEBHOOK_ENABLED;
    else process.env.RESEND_WEBHOOK_ENABLED = saved.enabled;
    if (saved.secret === undefined) delete process.env.RESEND_WEBHOOK_SECRET;
    else process.env.RESEND_WEBHOOK_SECRET = saved.secret;
  });

  describe('the switch fails closed', () => {
    it.each([[undefined], ['0'], ['true'], [' 1 '], ['yes'], ['']])(
      'RESEND_WEBHOOK_ENABLED=%p > 503 before the signature, the body or the database is read',
      async (value) => {
        if (value === undefined) delete process.env.RESEND_WEBHOOK_ENABLED;
        else process.env.RESEND_WEBHOOK_ENABLED = value;
        const h = build();
        const verify = jest.spyOn(
          (h.service as unknown as { resend: Resend }).resend.webhooks,
          'verify',
        );

        await expect(
          handleSigned(h.service, signedEvent('email.delivered')),
        ).rejects.toBeInstanceOf(ServiceUnavailableException);
        expect(verify).not.toHaveBeenCalled();
        nothingTouched(h);
      },
    );

    it('switched on without RESEND_WEBHOOK_SECRET > 503, nothing read or written, and the log names the missing secret', async () => {
      delete process.env.RESEND_WEBHOOK_SECRET;
      const h = build();

      await expect(
        handleSigned(h.service, signedEvent('email.delivered')),
      ).rejects.toBeInstanceOf(ServiceUnavailableException);
      nothingTouched(h);
      // The operator's clue is which setting is missing, not an SDK error.
      expect(logged.join('\n')).toContain(
        'resend_webhook_not_configured secret=missing client=set',
      );
    });

    it('switched on without RESEND_API_KEY (the unavailable client has no verifier) > 503', async () => {
      const h = build({
        resend: { emails: { send: jest.fn() } } as unknown as ResendLike,
      });

      await expect(
        handleSigned(h.service, signedEvent('email.delivered')),
      ).rejects.toBeInstanceOf(ServiceUnavailableException);
      nothingTouched(h);
    });

    it('a secret the SDK cannot read > 503, not 401, and the secret is not logged', async () => {
      process.env.RESEND_WEBHOOK_SECRET = 'whsec_***not base64***';
      const h = build();

      await expect(
        handleSigned(h.service, signedEvent('email.delivered')),
      ).rejects.toBeInstanceOf(ServiceUnavailableException);
      nothingTouched(h);
      expect(logged.join('\n')).not.toContain('not base64');
    });
  });

  describe('the signature', () => {
    it('a bad signature > 401 and nothing written', async () => {
      const h = build();
      const signed = signResendWebhook(resendEmailEventBody('email.bounced'), {
        id: 'msg_forged',
        timestampSeconds: NOW_SECONDS,
        secret: `whsec_${Buffer.from('someone else').toString('base64')}`,
      });

      const error = await handleSigned(h.service, signed).catch(
        (caught: unknown) => caught,
      );

      expect(error).toBeInstanceOf(UnauthorizedException);
      expect((error as HttpException).getStatus()).toBe(401);
      nothingTouched(h);
    });

    it('a body changed after signing > 401', async () => {
      const h = build();
      const signed = signedEvent('email.delivered');

      await expect(
        handleSigned(h.service, {
          ...signed,
          body: signed.body.replace('email.delivered', 'email.complained'),
        }),
      ).rejects.toBeInstanceOf(UnauthorizedException);
      nothingTouched(h);
    });

    it.each(['svix-id', 'svix-timestamp', 'svix-signature'] as const)(
      'a missing %s header > 401',
      async (header) => {
        const h = build();
        const signed = signedEvent('email.delivered');

        await expect(
          handleSigned(h.service, {
            ...signed,
            headers: { ...signed.headers, [header]: '' },
          }),
        ).rejects.toBeInstanceOf(UnauthorizedException);
        nothingTouched(h);
      },
    );

    it('a signature more than five minutes old > 401 (a replay outside the window)', async () => {
      const h = build();
      const signed = signResendWebhook(resendEmailEventBody('email.bounced'), {
        id: 'msg_stale',
        timestampSeconds: NOW_SECONDS - 6 * 60,
      });

      await expect(handleSigned(h.service, signed)).rejects.toBeInstanceOf(
        UnauthorizedException,
      );
      nothingTouched(h);
    });

    it('no raw body > 400 and nothing written', async () => {
      const h = build();

      await expect(
        h.service.handle({
          rawBody: undefined,
          headers: { id: 'a', timestamp: '1', signature: 'v1,x' },
        }),
      ).rejects.toBeInstanceOf(BadRequestException);
      nothingTouched(h);
    });

    it('a signed body that is not an event > 400 and nothing written', async () => {
      const h = build();

      await expect(
        handleSigned(
          h.service,
          signResendWebhook('[1, 2, 3]', {
            id: 'msg_not_an_event',
            timestampSeconds: NOW_SECONDS,
          }),
        ),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(h.notification.updateOne).not.toHaveBeenCalled();
      expect(h.inbox.create).not.toHaveBeenCalled();
    });
  });

  describe('the signed fixture', () => {
    it('stores the bounce against provider_message_id on the member ledger and keeps no address', async () => {
      const fixture = signedBounceFixture();
      (Date.now as jest.Mock).mockReturnValue(
        fixtureSignedAtMs(fixture) + 1_000,
      );
      const h = build({ notificationMatches: true });

      await expect(handleSigned(h.service, fixture)).resolves.toEqual({
        received: true,
        outcome: 'notification',
      });

      expect(h.notification.updateOne).toHaveBeenCalledTimes(1);
      expect(h.notification.updateOne).toHaveBeenCalledWith(
        { provider_message_id: FIXTURE_EMAIL_ID, channel: 'email' },
        {
          $min: {
            'provider_outcome.bounced_at': new Date('2026-11-07T01:02:00.000Z'),
          },
          $set: {
            'provider_outcome.bounce_type': 'Permanent',
            'provider_outcome.bounce_sub_type': 'General',
          },
        },
      );
      expect(h.ops.updateOne).not.toHaveBeenCalled();
      expect(h.inbox.create).toHaveBeenCalledWith({
        webhook_id: 'msg_fixture5724bounced0001',
        event_type: 'email.bounced',
        provider_message_id: FIXTURE_EMAIL_ID,
        occurred_at: new Date('2026-11-07T01:02:00.000Z'),
        outcome: 'notification',
        tag_event: 'withdrawal-paid',
        tag_category: 'money',
      });

      const stored = JSON.stringify([
        h.notification.updateOne.mock.calls,
        h.inbox.create.mock.calls,
      ]);
      expect(stored).not.toContain(FIXTURE_ADDRESS);
      expect(stored).not.toContain('does not exist');
      expect(stored).not.toContain('550 5.1.1');
      expect(stored).not.toContain('We paid out');
      expect(logged.join('\n')).not.toContain(FIXTURE_ADDRESS);
    });

    it('the same fixture, its body re-serialised, no longer verifies (the raw body is what is checked)', async () => {
      const fixture = signedBounceFixture();
      (Date.now as jest.Mock).mockReturnValue(
        fixtureSignedAtMs(fixture) + 1_000,
      );
      const h = build({ notificationMatches: true });

      await expect(
        handleSigned(h.service, {
          ...fixture,
          body: JSON.stringify(JSON.parse(fixture.body)),
        }),
      ).rejects.toBeInstanceOf(UnauthorizedException);
      nothingTouched(h);
    });
  });

  describe('each tracked event', () => {
    it.each([
      ['email.delivered', 'delivered_at'],
      ['email.delivery_delayed', 'delivery_delayed_at'],
      ['email.bounced', 'bounced_at'],
      ['email.complained', 'complained_at'],
      ['email.failed', 'failed_at'],
      ['email.suppressed', 'suppressed_at'],
    ])(
      '%s > keeps the first time it happened in provider_outcome.%s',
      async (type, field) => {
        const h = build({ notificationMatches: true });

        await expect(
          handleSigned(h.service, signedEvent(type)),
        ).resolves.toMatchObject({ outcome: 'notification' });

        const [, update] = h.notification.updateOne.mock.calls[0] as [
          unknown,
          { $min: Record<string, Date> },
        ];
        expect(update.$min).toEqual({
          [`provider_outcome.${field}`]: new Date('2026-11-07T01:02:00.000Z'),
        });
      },
    );

    it('email.failed and email.suppressed keep a plain-word reason and type only', async () => {
      const h = build({ notificationMatches: true });

      await handleSigned(
        h.service,
        signedEvent('email.failed', {
          id: 'msg_failed_reason',
          data: { failed: { reason: 'reached_daily_quota' } },
        }),
      );
      await handleSigned(
        h.service,
        signedEvent('email.suppressed', {
          id: 'msg_suppressed_type',
          data: {
            suppressed: {
              type: 'OnAccountSuppressionList',
              message: `${FIXTURE_ADDRESS} is on the suppression list`,
            },
          },
        }),
      );

      expect(h.notification.updateOne.mock.calls[0][1]).toMatchObject({
        $set: { 'provider_outcome.failed_reason': 'reached_daily_quota' },
      });
      expect(h.notification.updateOne.mock.calls[1][1]).toMatchObject({
        $set: {
          'provider_outcome.suppressed_type': 'OnAccountSuppressionList',
        },
      });
      expect(JSON.stringify(h.notification.updateOne.mock.calls)).not.toContain(
        FIXTURE_ADDRESS,
      );
    });

    it('a reason or bounce type that is not a plain word (an address in it) is dropped', async () => {
      const h = build({ notificationMatches: true });

      await handleSigned(
        h.service,
        signedEvent('email.bounced', {
          data: {
            bounce: {
              type: `Permanent ${FIXTURE_ADDRESS}`,
              subType: 'General',
              message: 'x',
            },
          },
        }),
      );
      await handleSigned(
        h.service,
        signedEvent('email.failed', {
          id: 'msg_failed_address',
          data: { failed: { reason: `Invalid recipient ${FIXTURE_ADDRESS}` } },
        }),
      );

      const updates = JSON.stringify(h.notification.updateOne.mock.calls);
      expect(updates).not.toContain(FIXTURE_ADDRESS);
      expect(h.notification.updateOne.mock.calls[0][1]).toEqual({
        $min: {
          'provider_outcome.bounced_at': new Date('2026-11-07T01:02:00.000Z'),
        },
        $set: { 'provider_outcome.bounce_sub_type': 'General' },
      });
      expect(h.notification.updateOne.mock.calls[1][1]).toEqual({
        $min: {
          'provider_outcome.failed_at': new Date('2026-11-07T01:02:00.000Z'),
        },
      });
    });

    it('an event time that does not parse > the time it was received', async () => {
      const h = build({ notificationMatches: true });

      await handleSigned(
        h.service,
        signedEvent('email.delivered', { createdAt: 'not a date' }),
      );

      expect(h.notification.updateOne.mock.calls[0][1]).toEqual({
        $min: {
          'provider_outcome.delivered_at': new Date(
            NOW_SECONDS * 1000 + 30_000,
          ),
        },
      });
    });

    it.each(['email.sent', 'email.opened', 'email.clicked', 'contact.created'])(
      'an event it does not track (%s) > 200 and nothing written',
      async (type) => {
        const h = build({ notificationMatches: true });

        await expect(
          handleSigned(h.service, signedEvent(type)),
        ).resolves.toEqual({ received: true, outcome: 'ignored' });
        expect(h.notification.updateOne).not.toHaveBeenCalled();
        expect(h.inbox.create).not.toHaveBeenCalled();
      },
    );
  });

  describe('both ledgers', () => {
    it('a message id only the ops-alert ledger holds > stored there', async () => {
      const h = build({ opsMatches: true });

      await expect(
        handleSigned(h.service, signedEvent('email.complained')),
      ).resolves.toEqual({ received: true, outcome: 'ops_alert' });

      expect(h.notification.updateOne).toHaveBeenCalledTimes(1);
      expect(h.ops.updateOne).toHaveBeenCalledWith(
        { provider_message_id: FIXTURE_EMAIL_ID, channel: 'email' },
        {
          $min: {
            'provider_outcome.complained_at': new Date(
              '2026-11-07T01:02:00.000Z',
            ),
          },
        },
      );
      expect(h.inbox.create).toHaveBeenCalledWith(
        expect.objectContaining({ outcome: 'ops_alert' }),
      );
    });

    it('a member-ledger match is not written to the ops ledger as well', async () => {
      const h = build({ notificationMatches: true, opsMatches: true });

      await handleSigned(h.service, signedEvent('email.delivered'));

      expect(h.ops.updateOne).not.toHaveBeenCalled();
    });
  });

  describe('an unknown message id', () => {
    it('is ignored (no ledger row changes) and counted once as an unmatched row, with no address logged', async () => {
      const h = build();

      await expect(
        handleSigned(h.service, signedEvent('email.delivered')),
      ).resolves.toEqual({ received: true, outcome: 'unmatched' });

      expect(h.inbox.create).toHaveBeenCalledTimes(1);
      expect(h.inbox.create).toHaveBeenCalledWith(
        expect.objectContaining({
          event_type: 'email.delivered',
          provider_message_id: FIXTURE_EMAIL_ID,
          outcome: 'unmatched',
          tag_event: 'withdrawal-paid',
          tag_category: 'money',
        }),
      );
      expect(logged.join('\n')).toContain('resend_webhook_unmatched');
      expect(logged.join('\n')).not.toContain(FIXTURE_ADDRESS);
    });

    it('an event with no message id is unmatched without a ledger query', async () => {
      const h = build({ notificationMatches: true });

      await expect(
        handleSigned(h.service, signedEvent('email.failed', { emailId: null })),
      ).resolves.toEqual({ received: true, outcome: 'unmatched' });
      expect(h.notification.updateOne).not.toHaveBeenCalled();
      expect(h.ops.updateOne).not.toHaveBeenCalled();
      expect(h.inbox.create).toHaveBeenCalledWith(
        expect.objectContaining({ outcome: 'unmatched' }),
      );
      expect(h.inbox.create.mock.calls[0][0]).not.toHaveProperty(
        'provider_message_id',
      );
    });
  });

  describe('a replayed event', () => {
    it('one already recorded (same svix-id) > answers duplicate and writes nothing again', async () => {
      const h = build({
        notificationMatches: true,
        existing: { webhook_id: 'msg_email_bounced', outcome: 'notification' },
      });

      await expect(
        handleSigned(h.service, signedEvent('email.bounced')),
      ).resolves.toEqual({
        received: true,
        duplicate: true,
        outcome: 'notification',
      });
      expect(h.inbox.findOne).toHaveBeenCalledWith({
        webhook_id: 'msg_email_bounced',
      });
      expect(h.notification.updateOne).not.toHaveBeenCalled();
      expect(h.ops.updateOne).not.toHaveBeenCalled();
      expect(h.inbox.create).not.toHaveBeenCalled();
    });

    it('two deliveries of one event at once > the losing insert answers duplicate, not 500', async () => {
      const h = build({ notificationMatches: true });
      h.inbox.create.mockRejectedValueOnce(
        Object.assign(new Error('E11000 duplicate key'), { code: 11000 }),
      );

      await expect(
        handleSigned(h.service, signedEvent('email.bounced')),
      ).resolves.toEqual({
        received: true,
        duplicate: true,
        outcome: 'notification',
      });
    });

    it('any other inbox write failure > throws, so Resend retries', async () => {
      const h = build({ notificationMatches: true });
      h.inbox.create.mockRejectedValueOnce(new Error('connection reset'));

      await expect(
        handleSigned(h.service, signedEvent('email.bounced')),
      ).rejects.toThrow('connection reset');
    });
  });

  describe('the index fence', () => {
    it('builds the inbox indexes and a provider_message_id index on both ledgers, once', async () => {
      const h = build({ notificationMatches: true });

      await handleSigned(
        h.service,
        signedEvent('email.delivered', { id: 'a' }),
      );
      await handleSigned(
        h.service,
        signedEvent('email.delivered', { id: 'b' }),
      );

      expect(h.inbox.createIndexes).toHaveBeenCalledTimes(1);
      expect(h.notification.collection.createIndex).toHaveBeenCalledTimes(1);
      expect(h.notification.collection.createIndex).toHaveBeenCalledWith(
        { provider_message_id: 1 },
        { sparse: true },
      );
      expect(h.ops.collection.createIndex).toHaveBeenCalledWith(
        { provider_message_id: 1 },
        { sparse: true },
      );
    });

    it('a failed build > 503 with nothing written, and the next request tries again', async () => {
      const h = build({ notificationMatches: true });
      h.inbox.createIndexes.mockRejectedValueOnce(
        Object.assign(new Error('not primary'), { code: 10107 }),
      );

      expect(
        await statusOf(handleSigned(h.service, signedEvent('email.delivered'))),
      ).toBe(503);
      expect(h.notification.updateOne).not.toHaveBeenCalled();
      expect(h.inbox.create).not.toHaveBeenCalled();

      expect(
        await statusOf(handleSigned(h.service, signedEvent('email.delivered'))),
      ).toBe(200);
      expect(h.inbox.createIndexes).toHaveBeenCalledTimes(2);
    });
  });

  it('nothing it logs, on any path, carries an address or a subject', async () => {
    const paths: Array<() => Promise<unknown>> = [
      () => handleSigned(build().service, signedEvent('email.delivered')),
      () =>
        handleSigned(
          build({ notificationMatches: true }).service,
          signedEvent('email.complained'),
        ),
      () =>
        handleSigned(
          build().service,
          signResendWebhook(resendEmailEventBody('email.bounced'), {
            id: 'x',
            timestampSeconds: NOW_SECONDS,
            secret: `whsec_${Buffer.from('wrong').toString('base64')}`,
          }),
        ),
    ];
    for (const run of paths) await run().catch(() => undefined);
    delete process.env.RESEND_WEBHOOK_SECRET;
    await handleSigned(build().service, signedEvent('email.delivered')).catch(
      () => undefined,
    );

    const all = logged.join('\n');
    expect(all).not.toContain(FIXTURE_ADDRESS);
    expect(all).not.toContain('We paid out');
    expect(all).not.toContain('noreply@gogocash.co');
  });
});
