import { Logger, ServiceUnavailableException } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { ConfigService } from '@nestjs/config';
import { EmailService } from './email.service';
import {
  emailFailureKind,
  emailMayHaveBeenDelivered,
} from './email-delivery-error';
import { RESEND_CLIENT } from './resend.provider';
import { BrandedEmailRenderer } from './branded-email.renderer';

/**
 * EmailService must send through Resend (not Gmail/SMTP). These tests inject a
 * fake Resend client so we assert the outbound payload without hitting network.
 */
describe('EmailService (Resend)', () => {
  const FROM = 'GoGoCash <noreply@gogocash.co>';
  const TEST_TAGS = { event: 'test.event', category: 'test' };
  let service: EmailService;
  let send: jest.Mock;

  beforeEach(async () => {
    send = jest
      .fn()
      .mockResolvedValue({ data: { id: 'email_123' }, error: null });
    const moduleRef = await Test.createTestingModule({
      providers: [
        EmailService,
        { provide: RESEND_CLIENT, useValue: { emails: { send } } },
        {
          provide: ConfigService,
          useValue: {
            get: (k: string) => (k === 'env.MAIL_FROM' ? FROM : undefined),
          },
        },
        {
          provide: BrandedEmailRenderer,
          useValue: new BrandedEmailRenderer({
            get: () => 'https://logo.test/gogocash-logo.png',
          } as never),
        },
      ],
    }).compile();
    service = moduleRef.get(EmailService);
  });

  it('sendMyCashbackLinkOtp > does not reuse the LINE signup copy', async () => {
    await service.sendMyCashbackLinkOtp({
      to: 'owner@example.com',
      otp: '123456',
      userHint: '…9011',
      validForMinutes: 10,
    });

    expect(send).toHaveBeenCalledTimes(1);
    const payload = send.mock.calls[0][0];
    expect(payload.to).toBe('owner@example.com');
    expect(payload.subject).toMatch(/MyCashback/i);
    expect(`${payload.html ?? ''} ${payload.text ?? ''}`).toContain('123456');
    expect(`${payload.html ?? ''} ${payload.text ?? ''}`).toContain('…9011');
    expect(`${payload.html ?? ''} ${payload.text ?? ''}`).not.toContain(
      'not even GoGoCash staff',
    );
  });

  it('sendOtp > given an email+code > sends via Resend from the configured address', async () => {
    await service.sendOtp('user@example.com', '123456', 5);

    expect(send).toHaveBeenCalledTimes(1);
    const payload = send.mock.calls[0][0];
    expect(payload.from).toBe(FROM);
    expect(payload.to).toBe('user@example.com');
    expect(payload.subject).toMatch(/verification/i);
    expect(`${payload.html ?? ''} ${payload.text ?? ''}`).toContain('123456');
  });

  /**
   * #5722 slice 1.1: one template serves three flows. The sign-up code lives
   * 5 minutes; the MyCashback claim code (M2) and the approver's contact-change
   * code (M3) live 10. The email said 5 for all three.
   */
  it.each([5, 10])(
    'sendOtp > given a code that lives %i minutes > then the HTML and the text both say so',
    async (minutes) => {
      await service.sendOtp('user@example.com', '123456', minutes);

      const payload = send.mock.calls[0][0];
      const other = minutes === 5 ? 10 : 5;
      expect(payload.html).toContain(`expires in ${minutes} minutes`);
      expect(payload.text).toContain(`expires in ${minutes} minutes`);
      expect(payload.html).not.toContain(`${other} minutes`);
      expect(payload.text).not.toContain(`${other} minutes`);
    },
  );

  /**
   * #5722 review round 1 (L3): the operator's MyCashback link code states the
   * minutes its sender stores as the expiry, not a literal "10 minutes" that
   * would stay behind if the expiry changed.
   */
  it.each([10, 7])(
    'sendMyCashbackLinkOtp > given a code that lives %i minutes > then the HTML and the text both say so',
    async (minutes) => {
      await service.sendMyCashbackLinkOtp({
        to: 'owner@example.com',
        otp: '123456',
        userHint: '…9011',
        validForMinutes: minutes,
      });

      const payload = send.mock.calls[0][0];
      const other = minutes === 10 ? 7 : 10;
      expect(payload.html).toContain(`valid for ${minutes} minutes`);
      expect(payload.text).toContain(`expires in ${minutes} minutes`);
      expect(payload.html).not.toContain(`${other} minutes`);
      expect(payload.text).not.toContain(`${other} minutes`);
    },
  );

  it('sendBetaInvite > sends the localized invite with join URL + traceability chips in the payload', async () => {
    await service.sendBetaInvite({
      to: 'tester@example.com',
      locale: 'en',
      url: 'https://play.google.com/apps/testing/co.gogocash.app',
      userId: 'usr_9f3a21',
      appVersion: '0.3.1',
    });

    expect(send).toHaveBeenCalledTimes(1);
    const payload = send.mock.calls[0][0];
    expect(payload.from).toBe(FROM);
    expect(payload.to).toBe('tester@example.com');
    expect(payload.subject).toMatch(/closed beta/i);
    expect(payload.html).toContain('Join on Google Play');
    expect(payload.html).toContain('usr_9f3a21');
    // Plain-text fallback repeats the join link and traceability chips.
    expect(payload.text).toContain(
      'https://play.google.com/apps/testing/co.gogocash.app',
    );
    expect(payload.text).toContain('usr_9f3a21');
    expect(payload.text).toContain('0.3.1');
  });

  it('sendBetaInvite > given the th locale > sends the Thai subject and body', async () => {
    await service.sendBetaInvite({
      to: 'tester@example.com',
      locale: 'th',
      url: 'https://play.google.com/apps/testing/co.gogocash.app',
      userId: 'usr_2',
      appVersion: '0.3.1',
    });

    const payload = send.mock.calls[0][0];
    expect(payload.subject).toContain('GoGoCash แบบปิด');
    expect(payload.html).toContain('เข้าร่วมบน Google Play');
  });

  it('sendEmail > forwards to/subject/html to Resend and defaults the from address', async () => {
    await expect(
      service.sendEmail({
        to: 'a@b.co',
        subject: 'Hi',
        html: '<p>x</p>',
        tags: TEST_TAGS,
      }),
    ).resolves.toEqual({ providerMessageId: 'email_123' });

    expect(send).toHaveBeenCalledWith(
      expect.objectContaining({
        from: FROM,
        to: 'a@b.co',
        subject: 'Hi',
        html: '<p>x</p>',
      }),
      // #5722 slice 1.3: every send carries a Resend idempotency key, and
      // (review round 1) a signal that cuts the attempt off at its limit.
      { idempotencyKey: expect.any(String), signal: expect.any(AbortSignal) },
    );
  });

  it('sendEmail > given attachments > forwards filename+content to Resend', async () => {
    const content = Buffer.from('zip-bytes');
    await service.sendEmail({
      to: 'a@b.co',
      subject: 'Your data export',
      html: '<p>export</p>',
      attachments: [{ filename: 'gogocash-data-export.zip', content }],
      tags: TEST_TAGS,
    });

    expect(send).toHaveBeenCalledWith(
      expect.objectContaining({
        to: 'a@b.co',
        attachments: [{ filename: 'gogocash-data-export.zip', content }],
      }),
      { idempotencyKey: expect.any(String), signal: expect.any(AbortSignal) },
    );
  });

  it('sendOtp > when Resend returns an error > throws an actionable 503 without exposing provider details', async () => {
    send.mockResolvedValueOnce({
      data: null,
      error: { message: 'domain not verified' },
    });

    const error = await service
      .sendOtp('user@example.com', '123456', 5)
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(ServiceUnavailableException);
    expect((error as ServiceUnavailableException).getStatus()).toBe(503);
    expect((error as Error).message).toMatch(/temporarily unavailable/i);
    expect((error as Error).message).not.toContain('domain not verified');
  });

  it('sendEmail > when the provider returns no error and no message id > rejects instead of reporting success', async () => {
    send.mockResolvedValueOnce({ data: null, error: null });

    await expect(
      service.sendEmail({ to: 'a@b.co', subject: 'Hi', tags: TEST_TAGS }),
    ).rejects.toBeInstanceOf(ServiceUnavailableException);
  });

  it('sendEmail > when the SDK throws before acknowledgement > returns the same retryable 503', async () => {
    // Every attempt throws: #5722 slice 1.3 retries a network failure inside
    // the one send, so a single throw would now be followed by a success.
    send.mockRejectedValue(
      new Error('network failed for private-recipient@example.com'),
    );

    jest.useFakeTimers();
    const pending = service
      .sendEmail({
        to: 'private-recipient@example.com',
        subject: 'Hi',
        tags: TEST_TAGS,
      })
      .catch((caught: unknown) => caught);
    await jest.runAllTimersAsync();
    const error = await pending;
    jest.useRealTimers();

    expect(error).toBeInstanceOf(ServiceUnavailableException);
    expect((error as ServiceUnavailableException).getStatus()).toBe(503);
    expect((error as Error).message).not.toContain(
      'private-recipient@example.com',
    );
  });

  // #5724 slice 3.1: every send carries tags, so a Resend webhook event (and
  // the Resend dashboard) can say which email it was about even when no ledger
  // row holds its message id (OTP, campaign, PDPA, invites).
  it('sendEmail > tags the send with its event and category in the characters Resend accepts', async () => {
    await service.sendEmail({
      to: 'a@b.co',
      subject: 'Hi',
      tags: {
        event: 'withdrawal.payout_details_requested',
        category: 'money',
      },
    });

    expect(send.mock.calls[0][0].tags).toEqual([
      { name: 'event', value: 'withdrawal-payout_details_requested' },
      { name: 'category', value: 'money' },
    ]);
  });

  it('sendEmail > a tag value Resend would refuse is rewritten, capped at 256 and never empty', async () => {
    await service.sendEmail({
      to: 'a@b.co',
      subject: 'Hi',
      tags: { event: `ops.${'x'.repeat(300)} é@`, category: '   ' },
    });

    const [event, category] = send.mock.calls[0][0].tags as Array<{
      name: string;
      value: string;
    }>;
    expect(event.value).toMatch(/^[A-Za-z0-9_-]{1,256}$/);
    expect(event.value).toHaveLength(256);
    expect(event.value.startsWith('ops-xxx')).toBe(true);
    expect(category).toEqual({ name: 'category', value: 'unknown' });
  });

  it.each([
    [
      'sendOtp',
      (s: EmailService) => s.sendOtp('user@example.com', '123456', 5),
      'auth-email_code',
      'otp',
    ],
    [
      'sendMyCashbackLinkOtp',
      (s: EmailService) =>
        s.sendMyCashbackLinkOtp({
          to: 'owner@example.com',
          otp: '123456',
          userHint: '…9011',
          validForMinutes: 10,
        }),
      'mycashback-link_code',
      'otp',
    ],
    [
      'sendBetaInvite',
      (s: EmailService) =>
        s.sendBetaInvite({
          to: 'tester@example.com',
          locale: 'en',
          url: 'https://play.google.com/apps/testing/co.gogocash.app',
          userId: 'usr_1',
          appVersion: '0.3.1',
        }),
      'beta-invite',
      'invite',
    ],
  ])(
    '%s > tags its own event and category',
    async (_name, run, event, category) => {
      await run(service);

      expect(send.mock.calls[0][0].tags).toEqual([
        { name: 'event', value: event },
        { name: 'category', value: category },
      ]);
    },
  );
});

/**
 * #5722 slice 1.3: a safe transport. One send retries what Resend says is
 * temporary (429 rate limit, 5xx, no answer at all) a few times with a capped,
 * jittered wait, and never retries a refusal (400 and the other 4xx). Every
 * attempt of one send carries the same Resend idempotency key, so a retry
 * after a lost answer cannot email twice. A failure says what kind it was, for
 * the delivery ledgers, and no log line names the recipient.
 */
describe('EmailService transport (Resend retries and idempotency)', () => {
  const RECIPIENT = 'private-recipient@example.com';
  const TAGS = { event: 'withdrawal.paid', category: 'money' };
  const LEDGER_KEY = 'withdrawal.paid:email:withdraw-1';

  type FakeAnswer = {
    data: { id: string } | null;
    error: { message: string; statusCode: number | null; name: string } | null;
    headers: Record<string, string> | null;
  };
  const accepted = (id = 'email_ok'): FakeAnswer => ({
    data: { id },
    error: null,
    headers: {},
  });
  const refused = (
    statusCode: number | null,
    name: string,
    headers: Record<string, string> = {},
    message = `Resend refused the email to ${RECIPIENT}`,
  ): FakeAnswer => ({
    data: null,
    error: { statusCode, name, message },
    headers,
  });
  /**
   * #5722 review round 1: an error body with a name and no `statusCode`.
   * Resend's errors page lists names and statuses but not the body's fields,
   * and the SDK passes the body through as `error` without adding the status.
   */
  const namedOnly = (name: string): FakeAnswer =>
    ({
      data: null,
      error: { name, message: `Resend refused the email to ${RECIPIENT}` },
      headers: {},
    }) as unknown as FakeAnswer;

  let service: EmailService;
  let send: jest.Mock;

  beforeEach(async () => {
    send = jest.fn().mockResolvedValue(accepted());
    const moduleRef = await Test.createTestingModule({
      providers: [
        EmailService,
        { provide: RESEND_CLIENT, useValue: { emails: { send } } },
        { provide: ConfigService, useValue: { get: () => undefined } },
        {
          provide: BrandedEmailRenderer,
          useValue: new BrandedEmailRenderer({
            get: () => 'https://logo.test/gogocash-logo.png',
          } as never),
        },
      ],
    }).compile();
    service = moduleRef.get(EmailService);
    jest.useFakeTimers();
  });

  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  /** Run a send to the end, waits included, and return what it settled to. */
  async function settle(
    promise: Promise<unknown>,
  ): Promise<{ value?: unknown; error?: unknown }> {
    const outcome = promise.then(
      (value) => ({ value }),
      (error: unknown) => ({ error }),
    );
    await jest.runAllTimersAsync();
    return outcome;
  }

  const sendOne = (
    overrides: Partial<Parameters<EmailService['sendEmail']>[0]> = {},
  ) =>
    service.sendEmail({
      to: RECIPIENT,
      subject: 'Your withdrawal was paid',
      html: '<p>paid</p>',
      text: 'paid',
      tags: TAGS,
      idempotencyKey: LEDGER_KEY,
      ...overrides,
    });

  const keyOf = (call: number): string =>
    (send.mock.calls[call][1] as { idempotencyKey: string }).idempotencyKey;

  describe('idempotency key', () => {
    it('given a ledger key > then every attempt sends the same Resend idempotency key, within Resend limits', async () => {
      send
        .mockResolvedValueOnce(refused(429, 'rate_limit_exceeded'))
        .mockResolvedValueOnce(accepted());

      await settle(sendOne());

      expect(send).toHaveBeenCalledTimes(2);
      expect(keyOf(0)).toBe(keyOf(1));
      // Resend accepts 1 to 256 characters.
      expect(keyOf(0).length).toBeGreaterThan(0);
      expect(keyOf(0).length).toBeLessThanOrEqual(256);
    });

    it('given the same ledger key and the same email > then the key is the same on every call', async () => {
      await settle(sendOne());
      await settle(sendOne());

      expect(keyOf(0)).toBe(keyOf(1));
    });

    it('given two occurrences with the same words > then their keys differ, so the second is still sent', async () => {
      await settle(sendOne({ idempotencyKey: 'withdrawal.paid:email:w-1' }));
      await settle(sendOne({ idempotencyKey: 'withdrawal.paid:email:w-2' }));

      expect(keyOf(0)).not.toBe(keyOf(1));
    });

    it('given the same ledger key with a different email body > then the key differs, so another environment on the same Resend team cannot collide with it', async () => {
      // Day-keyed ops alerts (`ops-daily-report:2026-11-07`) carry the same
      // ledger key in preview and production. Resend answers 409 to a reused
      // key with a different payload, which would drop the second email.
      await settle(sendOne({ html: '<p>production report</p>' }));
      await settle(sendOne({ html: '<p>preview report</p>' }));

      expect(keyOf(0)).not.toBe(keyOf(1));
    });

    /**
     * #5722 (#5747 review L2): every field of the request is in the hash, so
     * one key always means one email. A field left out would let two
     * different emails with one ledger key share a key: Resend would answer
     * the second with the first one's result (or a 409) and never send it.
     */
    const ZIP = {
      filename: 'gogocash-data-export.zip',
      content: Buffer.from('zip-bytes-1'),
      contentType: 'application/zip',
    };
    it.each([
      ['the recipient', { to: 'someone-else@example.com' }],
      [
        'the recipients of a role alert',
        { to: [RECIPIENT, 'ops@example.com'] },
      ],
      ['the subject', { subject: 'Your withdrawal was refunded' }],
      ['the plain text', { text: 'refunded' }],
      [
        'the event tag',
        { tags: { event: 'withdrawal.refunded', category: 'money' } },
      ],
      [
        'the category tag',
        { tags: { event: 'withdrawal.paid', category: 'security' } },
      ],
      [
        'the attachment bytes',
        { attachments: [{ ...ZIP, content: Buffer.from('zip-bytes-2') }] },
      ],
      [
        'the attachment file name',
        { attachments: [{ ...ZIP, filename: 'export.zip' }] },
      ],
      [
        'the attachment type',
        { attachments: [{ ...ZIP, contentType: 'application/octet-stream' }] },
      ],
    ] as const)(
      'given the same ledger key with a different %s > then the key differs',
      async (_label, change) => {
        await settle(sendOne({ attachments: [ZIP] }));
        await settle(
          sendOne({
            attachments: [ZIP],
            ...(change as Partial<Parameters<EmailService['sendEmail']>[0]>),
          }),
        );

        expect(send).toHaveBeenCalledTimes(2);
        expect(keyOf(0)).not.toBe(keyOf(1));
      },
    );

    it('given the same ledger key from a different sending address > then the key differs', async () => {
      const otherSender = new EmailService(
        { emails: { send } },
        {
          get: (key: string) =>
            key === 'env.MAIL_FROM'
              ? 'GoGoCash Alerts <alerts@gogocash.co>'
              : undefined,
        } as never,
        new BrandedEmailRenderer({
          get: () => 'https://logo.test/gogocash-logo.png',
        } as never),
      );

      await settle(sendOne());
      await settle(
        otherSender.sendEmail({
          to: RECIPIENT,
          subject: 'Your withdrawal was paid',
          html: '<p>paid</p>',
          text: 'paid',
          tags: TAGS,
          idempotencyKey: LEDGER_KEY,
        }),
      );

      expect(send.mock.calls[1][0]).toMatchObject({
        from: 'GoGoCash Alerts <alerts@gogocash.co>',
      });
      expect(keyOf(0)).not.toBe(keyOf(1));
    });

    it('given the same ledger key and the same attachment > then the key is the same', async () => {
      await settle(sendOne({ attachments: [ZIP] }));
      await settle(
        sendOne({
          attachments: [{ ...ZIP, content: Buffer.from('zip-bytes-1') }],
        }),
      );

      expect(keyOf(0)).toBe(keyOf(1));
    });

    it('given a ledger key that holds an address and runs past 256 characters > then the Resend key holds neither', async () => {
      const longKey = `account.email_changed:email:email:u1:${RECIPIENT}:${'x'.repeat(300)}`;

      await settle(sendOne({ idempotencyKey: longKey }));

      expect(keyOf(0)).not.toContain(RECIPIENT);
      expect(keyOf(0)).not.toContain('@');
      expect(keyOf(0).length).toBeLessThanOrEqual(256);
    });

    it('given no ledger key (OTP, invite, export) > then each send gets its own key, kept across its retries', async () => {
      send
        .mockResolvedValueOnce(refused(503, 'service_unavailable'))
        .mockResolvedValueOnce(accepted())
        .mockResolvedValueOnce(accepted());

      await settle(sendOne({ idempotencyKey: undefined }));
      await settle(sendOne({ idempotencyKey: undefined }));

      expect(send).toHaveBeenCalledTimes(3);
      expect(keyOf(0)).toBe(keyOf(1));
      expect(keyOf(2)).not.toBe(keyOf(0));
    });
  });

  describe('retries', () => {
    it('given a 429 then a 200 > then it sends once and returns the message id', async () => {
      send
        .mockResolvedValueOnce(refused(429, 'rate_limit_exceeded'))
        .mockResolvedValueOnce(accepted('email_after_429'));

      const outcome = await settle(sendOne());

      expect(outcome).toEqual({
        value: { providerMessageId: 'email_after_429' },
      });
      expect(send).toHaveBeenCalledTimes(2);
      // The same email both times: a retry never changes what is sent.
      expect(send.mock.calls[1][0]).toEqual(send.mock.calls[0][0]);
    });

    it.each([
      ['500', refused(500, 'application_error')],
      ['502', refused(502, 'application_error')],
      ['503', refused(503, 'service_unavailable')],
      [
        'no answer (the SDK reports it as a null status)',
        refused(null, 'application_error'),
      ],
      [
        'a request with the same key still in progress (409)',
        refused(409, 'concurrent_idempotent_requests'),
      ],
      // #5722 review round 1: retried by status alone, and by name alone.
      ['a 429 with no error name', refused(429, '')],
      [
        '503 service_unavailable with no status',
        namedOnly('service_unavailable'),
      ],
      [
        'internal_server_error with no status',
        namedOnly('internal_server_error'),
      ],
      ['500 application_error with no status', namedOnly('application_error')],
      // #5722 (#5747 review L2): any other 5xx, whatever its name, is retried.
      ['502 with a name the send does not know', refused(502, 'bad_gateway')],
      ['500 with no name', refused(500, '')],
    ])(
      'given %s then a 200 > then it retries and succeeds',
      async (_label, first) => {
        send.mockResolvedValueOnce(first).mockResolvedValueOnce(accepted());

        const outcome = await settle(sendOne());

        expect(outcome).toEqual({ value: { providerMessageId: 'email_ok' } });
        expect(send).toHaveBeenCalledTimes(2);
      },
    );

    it('given the client throws then answers 200 > then it retries and succeeds', async () => {
      send
        .mockRejectedValueOnce(new Error(`socket hang up for ${RECIPIENT}`))
        .mockResolvedValueOnce(accepted());

      const outcome = await settle(sendOne());

      expect(outcome).toEqual({ value: { providerMessageId: 'email_ok' } });
      expect(send).toHaveBeenCalledTimes(2);
    });

    it.each([
      ['400 validation_error', 'rejected', refused(400, 'validation_error')],
      [
        '401 missing_api_key',
        'not_configured',
        refused(401, 'missing_api_key'),
      ],
      ['403 validation_error', 'rejected', refused(403, 'validation_error')],
      [
        '422 missing_required_field',
        'rejected',
        refused(422, 'missing_required_field'),
      ],
      [
        '409 invalid_idempotent_request',
        'rejected',
        refused(409, 'invalid_idempotent_request'),
      ],
      [
        '429 daily_quota_exceeded',
        'quota_exceeded',
        refused(429, 'daily_quota_exceeded'),
      ],
      [
        '429 monthly_quota_exceeded',
        'quota_exceeded',
        refused(429, 'monthly_quota_exceeded'),
      ],
      [
        'the unconfigured client (no RESEND_API_KEY)',
        'not_configured',
        refused(null, 'missing_api_key'),
      ],
      // #5722 review round 1: the SDK labels an answer it could not read
      // (a proxy's HTML 413, say) `application_error` with that answer's
      // status. A 4xx refusal stays a refusal whatever its label.
      [
        '413 application_error (an answer the SDK could not read)',
        'rejected',
        refused(413, 'application_error'),
      ],
      [
        '403 email_above_quota',
        'quota_exceeded',
        refused(403, 'email_above_quota'),
      ],
      [
        'an error with no status and no name',
        'rejected',
        {
          data: null,
          error: { message: 'domain not verified' },
          headers: null,
        } as unknown as FakeAnswer,
      ],
      [
        'a 200 with no message id',
        'no_message_id',
        { data: null, error: null, headers: {} } as FakeAnswer,
      ],
    ])(
      'given %s > then it is not retried, and fails with kind %s',
      async (_label, kind, answer) => {
        send.mockResolvedValue(answer);

        const outcome = await settle(sendOne());

        expect(send).toHaveBeenCalledTimes(1);
        expect(outcome.error).toBeInstanceOf(ServiceUnavailableException);
        expect((outcome.error as ServiceUnavailableException).getStatus()).toBe(
          503,
        );
        expect(emailFailureKind(outcome.error)).toBe(kind);
      },
    );

    it.each([
      [
        'rate limited every time',
        'rate_limited',
        refused(429, 'rate_limit_exceeded'),
      ],
      ['5xx every time', 'provider_error', refused(503, 'service_unavailable')],
      ['no answer every time', 'network', refused(null, 'application_error')],
      [
        'service_unavailable with no status every time',
        'provider_error',
        namedOnly('service_unavailable'),
      ],
      // #5722 (#5747 review L2): a 5xx the SDK labels application_error is a
      // provider error (Resend answered), not a lost answer.
      [
        '502 application_error every time',
        'provider_error',
        refused(502, 'application_error'),
      ],
      [
        '502 with a name the send does not know every time',
        'provider_error',
        refused(502, 'bad_gateway'),
      ],
    ])(
      'given %s > then it stops after 3 attempts and fails with kind %s',
      async (_label, kind, answer) => {
        send.mockResolvedValue(answer);

        const outcome = await settle(sendOne());

        expect(send).toHaveBeenCalledTimes(3);
        expect(outcome.error).toBeInstanceOf(ServiceUnavailableException);
        expect(emailFailureKind(outcome.error)).toBe(kind);
      },
    );

    it('given the client throws every time > then it stops after 3 attempts with kind network', async () => {
      send.mockRejectedValue(new Error('ECONNRESET'));

      const outcome = await settle(sendOne());

      expect(send).toHaveBeenCalledTimes(3);
      expect(emailFailureKind(outcome.error)).toBe('network');
    });

    it('given a failure the send did not classify > then the kind is internal', () => {
      expect(emailFailureKind(new Error('render broke'))).toBe('internal');
      expect(emailFailureKind('a string')).toBe('internal');
    });
  });

  describe('waits', () => {
    /** Fake-clock gaps between the attempts of one send. */
    async function gapsFor(answers: FakeAnswer[]): Promise<number[]> {
      const at: number[] = [];
      let call = 0;
      send.mockImplementation(async () => {
        at.push(Date.now());
        const answer = answers[Math.min(call, answers.length - 1)];
        call += 1;
        return answer;
      });
      await settle(sendOne());
      return at.slice(1).map((time, index) => time - at[index]);
    }

    it('waits 250 to 500 ms before the 2nd attempt and 500 to 1000 ms before the 3rd, jittered', async () => {
      const seen: number[][] = [];
      // The wait is random within its band, so one send proves little; 25 do.
      for (let run = 0; run < 25; run += 1) {
        seen.push(await gapsFor([refused(503, 'service_unavailable')]));
      }

      for (const gaps of seen) {
        expect(gaps).toHaveLength(2);
        expect(gaps[0]).toBeGreaterThanOrEqual(250);
        expect(gaps[0]).toBeLessThanOrEqual(500);
        expect(gaps[1]).toBeGreaterThanOrEqual(500);
        expect(gaps[1]).toBeLessThanOrEqual(1000);
      }
      // Jittered: not every send waits the same.
      expect(new Set(seen.map((gaps) => gaps[0])).size).toBeGreaterThan(1);
    });

    it('given a retry-after of 1 second > then it waits at least that long', async () => {
      const gaps = await gapsFor([
        refused(429, 'rate_limit_exceeded', { 'retry-after': '1' }),
        accepted(),
      ]);

      expect(gaps).toHaveLength(1);
      expect(gaps[0]).toBeGreaterThanOrEqual(1000);
      expect(gaps[0]).toBeLessThanOrEqual(2000);
    });

    it('given a retry-after longer than the cap > then it waits no more than 2 seconds', async () => {
      const gaps = await gapsFor([
        refused(429, 'rate_limit_exceeded', { 'retry-after': '3600' }),
        accepted(),
      ]);

      expect(gaps).toEqual([2000]);
    });

    it('given a retry-after that is not a number of seconds > then it keeps its own wait', async () => {
      const gaps = await gapsFor([
        refused(429, 'rate_limit_exceeded', {
          'retry-after': 'Wed, 21 Oct 2026 07:28:00 GMT',
        }),
        accepted(),
      ]);

      expect(gaps[0]).toBeGreaterThanOrEqual(250);
      expect(gaps[0]).toBeLessThanOrEqual(500);
    });
  });

  /**
   * #5722 review round 1 (Medium): a slow or hung Resend must not hold a send,
   * and the sign-in, OTP, withdrawal and outbox paths that wait on it, three
   * times as long as one request. Each attempt is cut off after 5 seconds
   * (60 with an attachment) and the whole send after 10 (120), waits included.
   */
  describe('time limits', () => {
    const neverAnswers = () => new Promise<FakeAnswer>(() => undefined);
    const answersAfter = (ms: number, answer: FakeAnswer) => () =>
      new Promise<FakeAnswer>((resolve) => {
        setTimeout(() => resolve(answer), ms);
      });
    const withAttachment = {
      attachments: [
        {
          filename: 'gogocash-data-export.zip',
          content: Buffer.from('zip-bytes'),
          contentType: 'application/zip',
        },
      ],
    };

    /** Move the fake clock on by `ms`; what the send settled to, if it did. */
    async function settledWithin(
      promise: Promise<unknown>,
      ms: number,
    ): Promise<{ value?: unknown; error?: unknown } | undefined> {
      let settled: { value?: unknown; error?: unknown } | undefined;
      void promise.then(
        (value) => {
          settled = { value };
        },
        (error: unknown) => {
          settled = { error };
        },
      );
      await jest.advanceTimersByTimeAsync(ms);
      await jest.advanceTimersByTimeAsync(0);
      return settled;
    }

    /** Run a send to the end; what it settled to and how long it took. */
    async function timed(promise: Promise<unknown>) {
      const startedAt = Date.now();
      const outcome = await settle(promise);
      return { ...outcome, tookMs: Date.now() - startedAt };
    }

    it('given Resend never answers > then the send fails with kind network within 10 seconds, not at the socket timeout', async () => {
      send.mockImplementation(neverAnswers);

      const outcome = await settledWithin(sendOne(), 10_000);

      expect(outcome).toBeDefined();
      expect(outcome?.error).toBeInstanceOf(ServiceUnavailableException);
      expect(emailFailureKind(outcome?.error)).toBe('network');
      // The 2nd attempt gets what is left of the 10 seconds; no 3rd fits.
      expect(send).toHaveBeenCalledTimes(2);
    });

    it('given Resend never answers > then the attempt is aborted after 5 seconds, so the SDK drops the request', async () => {
      send.mockImplementation(neverAnswers);
      const pending = sendOne().catch(() => undefined);
      await jest.advanceTimersByTimeAsync(0);

      const { signal } = send.mock.calls[0][1] as { signal: AbortSignal };
      expect(signal).toBeInstanceOf(AbortSignal);
      await jest.advanceTimersByTimeAsync(4_999);
      expect(signal.aborted).toBe(false);
      await jest.advanceTimersByTimeAsync(1);
      expect(signal.aborted).toBe(true);

      await jest.runAllTimersAsync();
      await pending;
    });

    it('given a client that ignores the signal and never answers > then the send still ends within 10 seconds', async () => {
      // The fake never looks at the signal: the limit holds on its own.
      send.mockImplementation(neverAnswers);

      const outcome = await settledWithin(
        sendOne({ idempotencyKey: undefined }),
        10_000,
      );

      expect(emailFailureKind(outcome?.error)).toBe('network');
    });

    it('given a 503 after 2 seconds on every attempt > then all 3 attempts fit, and the send ends within 10 seconds', async () => {
      // The reviewer's probe: 7.2 s with the real SDK against a slow server.
      send.mockImplementation(
        answersAfter(2_000, refused(503, 'service_unavailable')),
      );

      const outcome = await timed(sendOne());

      expect(send).toHaveBeenCalledTimes(3);
      expect(emailFailureKind(outcome.error)).toBe('provider_error');
      expect(outcome.tookMs).toBeLessThanOrEqual(10_000);
    });

    it('given a 503 after 4.5 seconds on every attempt > then no 3rd attempt starts that would run past 10 seconds', async () => {
      send.mockImplementation(
        answersAfter(4_500, refused(503, 'service_unavailable')),
      );

      const outcome = await timed(sendOne());

      expect(send).toHaveBeenCalledTimes(2);
      expect(emailFailureKind(outcome.error)).toBe('provider_error');
      expect(outcome.tookMs).toBeLessThanOrEqual(10_000);
    });

    /**
     * #5722 (#5747 review L1): a retry starts only when at least 1 second of
     * the send's 10 is left after its wait. A `retry-after` of 2 makes each
     * wait exactly 2 s, so the fake clock lands on the boundary: the 1st 429
     * comes at 4 s, the wait ends at 6 s, and the 2nd 429 comes after 1 s
     * (3 s left, minus a 2 s wait, leaves exactly 1 s) or after 1.001 s.
     */
    const rateLimitedFor2s = refused(429, 'rate_limit_exceeded', {
      'retry-after': '2',
    });

    it('given exactly 1 second left after the wait > then the 3rd attempt starts, with that second as its limit', async () => {
      send
        .mockImplementationOnce(answersAfter(4_000, rateLimitedFor2s))
        .mockImplementationOnce(answersAfter(1_000, rateLimitedFor2s))
        .mockImplementationOnce(answersAfter(900, accepted('email_last')));

      const outcome = await timed(sendOne());

      expect(send).toHaveBeenCalledTimes(3);
      expect(outcome.value).toEqual({ providerMessageId: 'email_last' });
      expect(outcome.tookMs).toBe(9_900);
    });

    it('given 1 ms less than 1 second left after the wait > then no 3rd attempt starts, and the send fails out of time', async () => {
      const lines: string[] = [];
      jest
        .spyOn(Logger.prototype, 'error')
        .mockImplementation((message: unknown) => {
          lines.push(String(message));
        });
      jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
      send
        .mockImplementationOnce(answersAfter(4_000, rateLimitedFor2s))
        .mockImplementationOnce(answersAfter(1_001, rateLimitedFor2s))
        .mockImplementationOnce(answersAfter(0, accepted('email_last')));

      const outcome = await timed(sendOne());

      expect(send).toHaveBeenCalledTimes(2);
      expect(emailFailureKind(outcome.error)).toBe('rate_limited');
      expect(outcome.tookMs).toBe(7_001);
      expect(lines.join('\n')).toContain('out of time');
    });

    it('given a slow 200 inside the attempt limit > then it is used, with no retry', async () => {
      send.mockImplementation(answersAfter(4_900, accepted('email_slow')));

      const outcome = await timed(sendOne());

      expect(outcome.value).toEqual({ providerMessageId: 'email_slow' });
      expect(send).toHaveBeenCalledTimes(1);
    });

    it('given an attachment (the PDPA export) answering after 30 seconds > then it is not cut off', async () => {
      send.mockImplementation(answersAfter(30_000, accepted('email_zip')));

      const outcome = await timed(sendOne(withAttachment));

      expect(outcome.value).toEqual({ providerMessageId: 'email_zip' });
      expect(send).toHaveBeenCalledTimes(1);
    });

    it('given an attachment and Resend never answers > then the send still ends within 2 minutes', async () => {
      send.mockImplementation(neverAnswers);

      const outcome = await settledWithin(sendOne(withAttachment), 120_000);

      expect(emailFailureKind(outcome?.error)).toBe('network');
      expect(send).toHaveBeenCalledTimes(2);
    });

    it('given a time-limited failure > then the log says the send ran out of time, and names no recipient', async () => {
      const lines: string[] = [];
      jest
        .spyOn(Logger.prototype, 'error')
        .mockImplementation((message: unknown) => {
          lines.push(String(message));
        });
      jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
      send.mockImplementation(neverAnswers);

      await settledWithin(sendOne(), 10_000);

      expect(lines.join('\n')).toContain('out of time');
      expect(lines.join('\n')).not.toContain(RECIPIENT);
    });
  });

  /**
   * #5722 slice 1.3b (#5747 review L3): a failed send says whether Resend may
   * still have delivered the email, so a site that emailed a code or a link
   * keeps it valid instead of deleting what the reader probably holds. Read
   * across every attempt, not only the last: an attempt cut off at its time
   * limit may have been taken even when a later attempt was refused.
   */
  describe('may have been delivered', () => {
    const neverAnswers = () => new Promise<FakeAnswer>(() => undefined);
    const mayHaveBeenDelivered = (error: unknown): unknown =>
      (error as { mayHaveBeenDelivered?: unknown } | undefined)
        ?.mayHaveBeenDelivered;

    it('given Resend never answers (it took the request, the answer was lost) > then the failure may have been delivered', async () => {
      send.mockImplementation(neverAnswers);

      const outcome = await settle(sendOne());

      expect(emailFailureKind(outcome.error)).toBe('network');
      expect(mayHaveBeenDelivered(outcome.error)).toBe(true);
      expect(emailMayHaveBeenDelivered(outcome.error)).toBe(true);
    });

    it.each([
      ['a 5xx on every attempt', refused(503, 'service_unavailable')],
      ['no answer on every attempt', refused(null, 'application_error')],
      ['a 200 without a message id', { data: null, error: null, headers: {} }],
    ])('given %s > then the failure may have been delivered', async (_l, a) => {
      send.mockResolvedValue(a);

      const outcome = await settle(sendOne());

      expect(outcome.error).toBeInstanceOf(ServiceUnavailableException);
      expect(mayHaveBeenDelivered(outcome.error)).toBe(true);
    });

    it.each([
      ['400 validation_error', refused(400, 'validation_error')],
      ['422 invalid_parameter', refused(422, 'invalid_parameter')],
      ['429 daily_quota_exceeded', refused(429, 'daily_quota_exceeded')],
      ['403 email_above_quota', refused(403, 'email_above_quota')],
      ['401 missing_api_key', refused(401, 'missing_api_key')],
      [
        '429 rate_limit_exceeded on every attempt',
        refused(429, 'rate_limit_exceeded'),
      ],
    ])(
      'given %s > then the email was certainly not sent',
      async (_l, answer) => {
        send.mockResolvedValue(answer);

        const outcome = await settle(sendOne());

        expect(outcome.error).toBeInstanceOf(ServiceUnavailableException);
        expect(mayHaveBeenDelivered(outcome.error)).toBe(false);
        expect(emailMayHaveBeenDelivered(outcome.error)).toBe(false);
      },
    );

    it('given the 1st attempt went unanswered and the later ones were rate limited > then it may have been delivered, though the last kind is rate_limited', async () => {
      send
        .mockImplementationOnce(neverAnswers)
        .mockResolvedValue(refused(429, 'rate_limit_exceeded'));

      const outcome = await settle(sendOne());

      expect(send).toHaveBeenCalledTimes(3);
      expect(emailFailureKind(outcome.error)).toBe('rate_limited');
      expect(mayHaveBeenDelivered(outcome.error)).toBe(true);
    });

    it('given a 503 and then a 400 > then it may have been delivered, though the last kind is rejected', async () => {
      send
        .mockResolvedValueOnce(refused(503, 'service_unavailable'))
        .mockResolvedValueOnce(refused(400, 'validation_error'));

      const outcome = await settle(sendOne());

      expect(emailFailureKind(outcome.error)).toBe('rejected');
      expect(mayHaveBeenDelivered(outcome.error)).toBe(true);
    });

    it('given a failure before the send (not an EmailDeliveryError) > then it was certainly not sent', () => {
      expect(emailMayHaveBeenDelivered(new Error('render failed'))).toBe(false);
      expect(emailMayHaveBeenDelivered(undefined)).toBe(false);
    });

    it('given a send that may have been delivered > then the HTTP answer is still the same 503 with the same message', async () => {
      send.mockImplementation(neverAnswers);

      const outcome = await settle(sendOne());

      const error = outcome.error as ServiceUnavailableException;
      expect(error.getStatus()).toBe(503);
      expect(error.message).toBe(
        'Email delivery is temporarily unavailable. Please try again, or contact an administrator if it continues.',
      );
    });
  });

  describe('no recipient in any log line', () => {
    function captureLogs(): () => string {
      const spies = [
        ...(['error', 'warn', 'log', 'debug', 'verbose', 'fatal'] as const).map(
          (level) =>
            jest
              .spyOn(Logger.prototype, level)
              .mockImplementation(() => undefined),
        ),
        ...(['error', 'warn', 'log', 'info', 'debug'] as const).map((level) =>
          jest.spyOn(console, level).mockImplementation(() => undefined),
        ),
      ];
      return () =>
        spies
          .flatMap((spy) => spy.mock.calls.flat() as unknown[])
          .map((arg) =>
            typeof arg === 'string'
              ? arg
              : arg instanceof Error
                ? `${arg.name} ${arg.message}`
                : JSON.stringify(arg),
          )
          .join('\n');
    }

    it.each([
      [
        'a 400 that echoes the address',
        () => send.mockResolvedValue(refused(400, 'validation_error')),
      ],
      [
        '429 on every attempt',
        () => send.mockResolvedValue(refused(429, 'rate_limit_exceeded')),
      ],
      [
        '5xx on every attempt',
        () => send.mockResolvedValue(refused(503, 'service_unavailable')),
      ],
      [
        'a thrown error that names the address',
        () =>
          send.mockRejectedValue(new Error(`connect failed for ${RECIPIENT}`)),
      ],
      [
        'a 200 with no message id',
        () => send.mockResolvedValue({ data: null, error: null, headers: {} }),
      ],
      [
        'a 429 then a 200',
        () =>
          send
            .mockResolvedValueOnce(refused(429, 'rate_limit_exceeded'))
            .mockResolvedValueOnce(accepted()),
      ],
    ])(
      'given %s > then no log line names the recipient',
      async (_label, arrange) => {
        const logs = captureLogs();
        arrange();

        await settle(sendOne());

        expect(logs()).not.toContain(RECIPIENT);
        expect(logs()).not.toContain('private-recipient');
      },
    );

    it('given a retry > then the log names the event and the kind, so the ledger row can be found without the address', async () => {
      const logs = captureLogs();
      send
        .mockResolvedValueOnce(refused(429, 'rate_limit_exceeded'))
        .mockResolvedValueOnce(accepted());

      await settle(sendOne());

      expect(logs()).toContain('withdrawal-paid');
      expect(logs()).toContain('rate_limited');
    });
  });
});
