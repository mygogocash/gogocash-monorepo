import { ServiceUnavailableException } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { ConfigService } from '@nestjs/config';
import { EmailService } from './email.service';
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
    send.mockRejectedValueOnce(
      new Error('network failed for private-recipient@example.com'),
    );

    const error = await service
      .sendEmail({
        to: 'private-recipient@example.com',
        subject: 'Hi',
        tags: TEST_TAGS,
      })
      .catch((caught: unknown) => caught);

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
