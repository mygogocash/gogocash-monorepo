import { createHash } from 'node:crypto';
import { Logger } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { ConfigService } from '@nestjs/config';
import { getModelToken } from '@nestjs/mongoose';
import { Types } from 'mongoose';

import { EmailService } from 'src/email/email.service';
import { EmailDeliveryError } from 'src/email/email-delivery-error';
import { RESEND_CLIENT } from 'src/email/resend.provider';
import { BrandedEmailRenderer } from 'src/email/branded-email.renderer';
import { projectFields } from 'src/test-support/project-fields';
import { User } from 'src/user/schemas/user.schema';
import { renderNotificationCopy } from './notification-copy.catalog';
import { NotificationDeliveryPort } from './notification-delivery.port';
import { NotificationPreferencePort } from './notification-preference.port';
import {
  fakeDeliveryPort,
  fakePreferencePort,
} from './notification-ports.fake';
import { NotificationService } from './notification.service';
import {
  NotificationDeliverySchema,
  NotificationDeliveryVarsSchema,
} from './schemas/notification-delivery.schema';
import { NOTIFICATION_MEMBER_READ_PORT_PROVIDER } from './notification-member-read.mongo.adapter';

const USER_ID = new Types.ObjectId().toHexString();

/**
 * The claim payloads written for ONE channel.
 *
 * Every dispatch now writes an `in_app` row before the outbound channels run,
 * so a bare `toHaveBeenCalledTimes` no longer says WHICH channel claimed —
 * which is what these assertions always meant. Reading per channel also makes
 * the in-app row's independence from the email gates directly assertable.
 */
function claimsFor(
  write: jest.Mock,
  channel: string,
): Record<string, unknown>[] {
  return write.mock.calls
    .map((call) => call[0] as Record<string, unknown>)
    .filter((payload) => payload?.channel === channel);
}

/**
 * Every ledger row one channel was written, whichever port method wrote it:
 * the claim, the in-app activity row or the undeliverable skip row. The same
 * rows the old `create` mock saw.
 */
function rowsFor(h: Harness, channel: string): Record<string, unknown>[] {
  return [
    h.deliveries.claimOccurrence,
    h.deliveries.recordActivity,
    h.deliveries.recordUndeliverableSkip,
  ].flatMap((write) => claimsFor(write, channel));
}

interface Harness {
  service: NotificationService;
  userModel: { findById: jest.Mock };
  preferences: { findByUser: jest.Mock };
  deliveries: ReturnType<typeof fakeDeliveryPort>;
  emailService: { sendEmail: jest.Mock };
}

const leanOnce = <T>(value: T) => ({
  lean: jest.fn().mockResolvedValue(value),
});

async function buildHarness(overrides?: {
  user?: Record<string, unknown> | null;
  preference?: Record<string, unknown> | null;
  /**
   * #5722 slice 1.3: a fake Resend client behind the REAL EmailService, so a
   * test can follow one dispatch through the transport's retries to the row.
   */
  resend?: { emails: { send: jest.Mock } };
}): Promise<Harness> {
  const user =
    overrides && 'user' in overrides
      ? overrides.user
      : { _id: USER_ID, email: 'member@example.com', email_verified: true };
  const preference =
    overrides && 'preference' in overrides
      ? overrides.preference
      : { user_id: USER_ID, email_enabled: true, line_enabled: false };

  // `findById(id).select(fields).lean()`, the one read dispatch makes. The
  // double answers with only the fields the projection asks for, as Mongo
  // does, so a field dropped from it reaches the channel as `undefined`
  // (#5862 review round 2, R2-M1).
  const userModel = {
    findById: jest.fn(() => ({
      ...leanOnce(user),
      select: jest.fn((fields: unknown) =>
        leanOnce(projectFields(user, fields)),
      ),
    })),
  };
  const preferences = fakePreferencePort(preference as never);
  const deliveries = fakeDeliveryPort();
  const emailService = {
    sendEmail: jest.fn().mockResolvedValue({ providerMessageId: 'msg-1' }),
  };

  const moduleRef: TestingModule = await Test.createTestingModule({
    providers: [
      NotificationService,
      // #6400 Part 24a: the member reads, over the same User stand-in.
      NOTIFICATION_MEMBER_READ_PORT_PROVIDER,
      { provide: getModelToken(User.name), useValue: userModel },
      { provide: NotificationPreferencePort, useValue: preferences },
      { provide: NotificationDeliveryPort, useValue: deliveries },
      ...(overrides?.resend
        ? [
            EmailService,
            { provide: RESEND_CLIENT, useValue: overrides.resend },
            { provide: ConfigService, useValue: { get: () => undefined } },
          ]
        : [{ provide: EmailService, useValue: emailService }]),
      {
        // Real renderer so payload.html is the actual branded body (asserted
        // below); a fake config supplies the logo URL.
        provide: BrandedEmailRenderer,
        useValue: new BrandedEmailRenderer({
          get: () => 'https://logo.test/gogocash-logo.png',
        } as never),
      },
    ],
  }).compile();

  return {
    service: moduleRef.get(NotificationService),
    userModel,
    preferences,
    deliveries,
    emailService,
  };
}

describe('NotificationService.dispatch', () => {
  it('given an opted-in member with a verified email > then it sends and records the delivery', async () => {
    const h = await buildHarness();

    const result = await h.service.dispatch({
      userId: USER_ID,
      event: 'withdrawal.paid',
      occurrenceId: 'withdraw-1',
      vars: { amount: '25.00', currency: 'USDT', method: 'minipay_manual' },
    });

    expect(result.status).toBe('sent');
    expect(h.emailService.sendEmail).toHaveBeenCalledTimes(1);
    const payload = h.emailService.sendEmail.mock.calls[0][0];
    expect(payload.to).toBe('member@example.com');
    expect(payload.subject).toContain('25.00 USDT');
    expect(payload.text).toContain('25.00 USDT');
    expect(payload.html).toContain('25.00 USDT');
    // #5724 slice 3.1: the send is tagged with its event and category.
    expect(payload.tags).toEqual({
      event: 'withdrawal.paid',
      category: 'money',
    });
    // The claim is written before the provider call, keyed on the occurrence.
    const emailClaims = claimsFor(h.deliveries.claimOccurrence, 'email');
    expect(emailClaims).toHaveLength(1);
    expect(emailClaims[0]).toMatchObject({
      eventKey: 'withdrawal.paid',
      channel: 'email',
      idempotencyKey: 'withdrawal.paid:email:withdraw-1',
    });
    // The member's own record of the same occurrence, written alongside it and
    // carrying the vars the list will re-render from.
    expect(claimsFor(h.deliveries.recordActivity, 'in_app')).toEqual([
      expect.objectContaining({
        eventKey: 'withdrawal.paid',
        channel: 'in_app',
        idempotencyKey: 'withdrawal.paid:in_app:withdraw-1',
        vars: { amount: '25.00', currency: 'USDT', method: 'minipay_manual' },
      }),
    ]);
    expect(h.deliveries.settleAfterSend).toHaveBeenCalledWith(
      'withdrawal.paid:email:withdraw-1',
      expect.objectContaining({
        status: 'sent',
        providerMessageId: 'msg-1',
      }),
    );
  });

  // #5862 review round 2, R2-M1: the member's language comes from the one
  // member read, so a projection without `locale` would write every Thai
  // member's email in English.
  it('given a member whose language is Thai > then the email is written in Thai', async () => {
    const h = await buildHarness({
      user: {
        _id: USER_ID,
        email: 'member@example.com',
        email_verified: true,
        locale: 'th',
      },
    });
    const vars = { amount: '25.00', currency: 'THB', method: 'bank_transfer' };

    const result = await h.service.dispatch({
      userId: USER_ID,
      event: 'withdrawal.paid',
      occurrenceId: 'withdraw-th-1',
      vars,
    });

    expect(result.status).toBe('sent');
    const thai = renderNotificationCopy('withdrawal.paid', vars, 'th');
    expect(thai.locale).toBe('th');
    expect(thai.subject).not.toBe(
      renderNotificationCopy('withdrawal.paid', vars, 'en').subject,
    );
    const payload = h.emailService.sendEmail.mock.calls[0][0];
    expect(payload.subject).toBe(thai.subject);
    expect(payload.text).toBe(thai.text);
  });

  // #3473: the deadline notice carries the one instant the copy formats as a
  // day. The record keeps it as stored, and the ledger schema declares it, or
  // Mongoose would strip it before the Activity row re-renders the date.
  it('given a payout-details deadline notice > then the record keeps dueAt, and the ledger schema declares it', async () => {
    const h = await buildHarness();
    const dueAt = '2026-11-16T03:10:00.000Z';

    await h.service.dispatch({
      userId: USER_ID,
      event: 'withdrawal.payout_details_requested',
      occurrenceId: `withdraw-1:${dueAt}`,
      vars: {
        amount: '25.00',
        currency: 'THB',
        method: 'bank_transfer',
        reference: 'withdraw-1',
        dueAt,
      },
    });

    expect(claimsFor(h.deliveries.recordActivity, 'in_app')).toEqual([
      expect.objectContaining({
        eventKey: 'withdrawal.payout_details_requested',
        vars: expect.objectContaining({ dueAt }),
      }),
    ]);
    expect(NotificationDeliveryVarsSchema.path('dueAt')).toBeDefined();
  });

  it('given no preference document > then it sends nothing (absence is not consent)', async () => {
    const h = await buildHarness({ preference: null });

    const result = await h.service.dispatch({
      userId: USER_ID,
      event: 'withdrawal.paid',
      occurrenceId: 'withdraw-1',
    });

    expect(result.status).toBe('skipped_opted_out');
    expect(h.emailService.sendEmail).not.toHaveBeenCalled();
    expect(rowsFor(h, 'email')).toHaveLength(0);
    // ...but the member still gets their own record. This is the case the
    // Activity screen exists for: email opt-in defaults to false, so a list
    // built on outbound rows alone would be empty for almost everyone.
    expect(claimsFor(h.deliveries.recordActivity, 'in_app')).toHaveLength(1);
  });

  it('given the member opted out > then it sends nothing', async () => {
    const h = await buildHarness({
      preference: { user_id: USER_ID, email_enabled: false },
    });

    const result = await h.service.dispatch({
      userId: USER_ID,
      event: 'cashback.confirmed',
      occurrenceId: 'conv-9',
    });

    expect(result.status).toBe('skipped_opted_out');
    expect(h.emailService.sendEmail).not.toHaveBeenCalled();
  });

  it('given an unverified email > then it sends nothing even when opted in', async () => {
    const h = await buildHarness({
      user: {
        _id: USER_ID,
        email: 'member@example.com',
        email_verified: false,
      },
    });

    const result = await h.service.dispatch({
      userId: USER_ID,
      event: 'withdrawal.paid',
      occurrenceId: 'withdraw-1',
    });

    expect(result.status).toBe('skipped_no_verified_email');
    expect(h.emailService.sendEmail).not.toHaveBeenCalled();
  });

  it('given an empty email > then it sends nothing', async () => {
    const h = await buildHarness({
      user: { _id: USER_ID, email: '   ', email_verified: true },
    });

    const result = await h.service.dispatch({
      userId: USER_ID,
      event: 'withdrawal.paid',
      occurrenceId: 'withdraw-1',
    });

    expect(result.status).toBe('skipped_no_verified_email');
    expect(h.emailService.sendEmail).not.toHaveBeenCalled();
  });

  it('given an unknown user > then it sends nothing', async () => {
    const h = await buildHarness({ user: null });

    const result = await h.service.dispatch({
      userId: USER_ID,
      event: 'withdrawal.paid',
      occurrenceId: 'withdraw-1',
    });

    expect(result.status).toBe('skipped_unknown_user');
    expect(h.emailService.sendEmail).not.toHaveBeenCalled();
  });

  it('given an invalid user id > then it sends nothing and does not throw', async () => {
    const h = await buildHarness();

    const result = await h.service.dispatch({
      userId: 'not-an-object-id',
      event: 'withdrawal.paid',
      occurrenceId: 'withdraw-1',
    });

    expect(result.status).toBe('skipped_unknown_user');
    expect(h.userModel.findById).not.toHaveBeenCalled();
    expect(h.emailService.sendEmail).not.toHaveBeenCalled();
  });

  it('given the same occurrence twice > then the duplicate-key claim suppresses the second email', async () => {
    const h = await buildHarness();
    // Model the unique index itself rather than a call ordinal: the second
    // insert of a given idempotency key loses, whichever channel writes it.
    // `persisted` is therefore the rows that actually EXIST, which is what the
    // at-most-once claim is about — the mock's calls count attempts, and an
    // attempt the port answers `duplicate` is the fence working, not a row.
    const persisted: { channel: string; idempotencyKey: string }[] = [];
    const persistOnce = (row: { channel: string; idempotencyKey: string }) => {
      if (persisted.some((r) => r.idempotencyKey === row.idempotencyKey)) {
        return false;
      }
      persisted.push(row);
      return true;
    };
    h.deliveries.claimOccurrence.mockImplementation(async (row) =>
      persistOnce(row) ? 'claimed' : 'duplicate',
    );
    h.deliveries.recordActivity.mockImplementation(async (row) =>
      persistOnce(row) ? 'written' : 'duplicate',
    );

    const first = await h.service.dispatch({
      userId: USER_ID,
      event: 'withdrawal.approved',
      occurrenceId: 'withdraw-7',
    });
    const second = await h.service.dispatch({
      userId: USER_ID,
      event: 'withdrawal.approved',
      occurrenceId: 'withdraw-7',
    });

    expect(first.status).toBe('sent');
    expect(second.status).toBe('skipped_duplicate');
    expect(h.emailService.sendEmail).toHaveBeenCalledTimes(1);
    // And the member's Activity list gets ONE row for the occurrence, not two:
    // the second in-app insert lost the same E11000 race the email claim did.
    expect(persisted.filter((row) => row.channel === 'in_app')).toEqual(
      [{ idempotencyKey: 'withdrawal.approved:in_app:withdraw-7' }].map(
        expect.objectContaining,
      ),
    );
  });

  it('given a security event and an opted-out member > then it still sends', async () => {
    const h = await buildHarness({
      preference: { user_id: USER_ID, email_enabled: false },
    });

    const result = await h.service.dispatch({
      userId: USER_ID,
      event: 'security.email_changed',
      occurrenceId: 'contact-change-1',
    });

    expect(result.status).toBe('sent');
    expect(h.emailService.sendEmail).toHaveBeenCalledTimes(1);
  });

  it('given the transport throws > then it resolves failed instead of propagating', async () => {
    const h = await buildHarness();
    h.emailService.sendEmail.mockRejectedValue(new Error('provider 503'));

    const result = await h.service.dispatch({
      userId: USER_ID,
      event: 'withdrawal.paid',
      occurrenceId: 'withdraw-1',
    });

    expect(result.status).toBe('failed');
    // The claim is marked failed and NOT released: a duplicate money email is
    // worse than a missing one. A failure the transport did not classify is
    // `internal` (#5722 slice 1.3).
    expect(h.deliveries.settleAfterSend).toHaveBeenCalledWith(
      'withdrawal.paid:email:withdraw-1',
      { status: 'failed', providerErrorKind: 'internal' },
    );
  });

  // #5722 slice 1.3: the row says what kind of failure it was, so a replay
  // decision (wait out a rate limit, fix a refusal) needs no log digging.
  it.each(['rate_limited', 'provider_error', 'network', 'rejected'] as const)(
    'given the transport fails with kind %s > then the failed row records that kind',
    async (kind) => {
      const h = await buildHarness();
      h.emailService.sendEmail.mockRejectedValue(new EmailDeliveryError(kind));

      const result = await h.service.dispatch({
        userId: USER_ID,
        event: 'withdrawal.paid',
        occurrenceId: 'withdraw-1',
      });

      expect(result.status).toBe('failed');
      expect(h.deliveries.settleAfterSend).toHaveBeenCalledWith(
        'withdrawal.paid:email:withdraw-1',
        { status: 'failed', providerErrorKind: kind },
      );
    },
  );

  it('given a send > then the ledger key goes to the transport as the idempotency key, and the schema keeps the failure kind', async () => {
    const h = await buildHarness();

    await h.service.dispatch({
      userId: USER_ID,
      event: 'withdrawal.paid',
      occurrenceId: 'withdraw-1',
    });

    expect(h.emailService.sendEmail).toHaveBeenCalledWith(
      expect.objectContaining({
        idempotencyKey: 'withdrawal.paid:email:withdraw-1',
      }),
    );
    // Declared, or Mongoose strips it from the `$set` before it is written.
    expect(
      NotificationDeliverySchema.path('provider_error_kind'),
    ).toBeDefined();
  });

  // #5722 review round 1: `failed` rows are the manual-replay signal, so an
  // email Resend took must never be recorded as one. A failed `sent` write
  // leaves the row claimed (nothing replays a claimed row) and is logged.
  it('given Resend took the email but the sent write fails > then the row is not marked failed, and the dispatch reports sent', async () => {
    const h = await buildHarness();
    const errors = jest
      .spyOn(Logger.prototype, 'error')
      .mockImplementation(() => undefined);
    h.deliveries.settleAfterSend.mockImplementation(
      async (key: string, settlement: { status?: string }) => {
        if (
          key === 'withdrawal.paid:email:withdraw-1' &&
          settlement.status === 'sent'
        ) {
          throw new Error('mongo blip');
        }
        return 'applied';
      },
    );

    const result = await h.service.dispatch({
      userId: USER_ID,
      event: 'withdrawal.paid',
      occurrenceId: 'withdraw-1',
    });

    expect(h.emailService.sendEmail).toHaveBeenCalledTimes(1);
    expect(result.status).toBe('sent');
    expect(h.deliveries.settleAfterSend).not.toHaveBeenCalledWith(
      'withdrawal.paid:email:withdraw-1',
      expect.objectContaining({ status: 'failed' }),
    );
    const logged = errors.mock.calls.flat().join('\n');
    expect(logged).toContain('sent but not recorded');
    expect(logged).not.toContain('member@example.com');
    errors.mockRestore();
  });

  it('given an opted-in member > then consent is read once, for that member', async () => {
    const h = await buildHarness();

    await h.service.dispatch({
      userId: USER_ID,
      event: 'withdrawal.paid',
      occurrenceId: 'withdraw-1',
    });

    expect(h.preferences.findByUser).toHaveBeenCalledTimes(1);
    const asked = h.preferences.findByUser.mock.calls[0][0];
    expect(asked).toBeInstanceOf(Types.ObjectId);
    expect(String(asked)).toBe(USER_ID);
  });

  it('given the store fails on the email claim with an error that is not a duplicate > then it resolves failed, nothing is sent and no row is settled', async () => {
    const h = await buildHarness();
    h.deliveries.claimOccurrence.mockImplementation(
      async (claim: { channel?: string }) => {
        if (claim?.channel === 'email') throw new Error('down');
        return 'claimed';
      },
    );

    await expect(
      h.service.dispatch({
        userId: USER_ID,
        event: 'withdrawal.paid',
        occurrenceId: 'withdraw-1',
      }),
    ).resolves.toEqual({ status: 'failed' });
    expect(h.emailService.sendEmail).not.toHaveBeenCalled();
    expect(h.deliveries.settleAfterSend).not.toHaveBeenCalled();
  });

  it('given the store fails on the in-app row > then dispatch does not throw and the email still goes out', async () => {
    const h = await buildHarness();
    h.deliveries.recordActivity.mockRejectedValue(new Error('down'));

    await expect(
      h.service.dispatch({
        userId: USER_ID,
        event: 'withdrawal.paid',
        occurrenceId: 'withdraw-1',
      }),
    ).resolves.toEqual({ status: 'sent' });
    expect(h.emailService.sendEmail).toHaveBeenCalledTimes(1);
  });

  it('given the user lookup throws > then it resolves failed instead of propagating', async () => {
    const h = await buildHarness();
    h.userModel.findById.mockImplementation(() => {
      throw new Error('mongo down');
    });

    await expect(
      h.service.dispatch({
        userId: USER_ID,
        event: 'withdrawal.paid',
        occurrenceId: 'withdraw-1',
      }),
    ).resolves.toEqual({ status: 'failed' });
  });

  it('given an empty occurrenceId > then it refuses to send (no idempotency fence)', async () => {
    const h = await buildHarness();

    const result = await h.service.dispatch({
      userId: USER_ID,
      event: 'withdrawal.paid',
      occurrenceId: '   ',
    });

    expect(result.status).toBe('failed');
    expect(h.emailService.sendEmail).not.toHaveBeenCalled();
  });
});

/**
 * #5722 slice 1.3, end to end through the real EmailService: what the member
 * ledger records when Resend answers with a rate limit or a refusal.
 */
describe('NotificationService.dispatch over a fake Resend client', () => {
  const answer = {
    accepted: (id: string) => ({ data: { id }, error: null, headers: {} }),
    refused: (statusCode: number, name: string) => ({
      data: null,
      error: { statusCode, name, message: `refused for member@example.com` },
      headers: {},
    }),
  };

  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  async function dispatchSettled(h: Harness) {
    const pending = h.service.dispatch({
      userId: USER_ID,
      event: 'withdrawal.paid',
      occurrenceId: 'withdraw-1',
      vars: { amount: '25.00', currency: 'USDT', method: 'minipay_manual' },
    });
    await jest.runAllTimersAsync();
    return pending;
  }

  it('given Resend answers 429 then 200 > then the member gets one email and the row records sent', async () => {
    const send = jest
      .fn()
      .mockResolvedValueOnce(answer.refused(429, 'rate_limit_exceeded'))
      .mockResolvedValueOnce(answer.accepted('re_after_429'));
    const h = await buildHarness({ resend: { emails: { send } } });

    const result = await dispatchSettled(h);

    expect(result.status).toBe('sent');
    // Two requests, one email: both carry the same idempotency key, so Resend
    // would answer a duplicate with the first result instead of sending again.
    expect(send).toHaveBeenCalledTimes(2);
    const optionsOf = (call: number) =>
      send.mock.calls[call][1] as {
        idempotencyKey: string;
        signal: AbortSignal;
      };
    expect(optionsOf(1).idempotencyKey).toBe(optionsOf(0).idempotencyKey);
    // Review round 1: each attempt has its own signal, cut off at its limit.
    expect(optionsOf(0)).toEqual({
      idempotencyKey: expect.any(String),
      signal: expect.any(AbortSignal),
    });
    expect(optionsOf(1).signal).not.toBe(optionsOf(0).signal);
    expect(claimsFor(h.deliveries.claimOccurrence, 'email')).toHaveLength(1);
    const emailWrites = h.deliveries.settleAfterSend.mock.calls.filter(
      ([key]) => key === 'withdrawal.paid:email:withdraw-1',
    );
    expect(emailWrites).toEqual([
      [
        'withdrawal.paid:email:withdraw-1',
        expect.objectContaining({
          status: 'sent',
          providerMessageId: 're_after_429',
        }),
      ],
    ]);
  });

  it('given Resend refuses with a 400 > then it is not retried and the row records failed with kind rejected', async () => {
    const send = jest
      .fn()
      .mockResolvedValue(answer.refused(400, 'validation_error'));
    const h = await buildHarness({ resend: { emails: { send } } });

    const result = await dispatchSettled(h);

    expect(result.status).toBe('failed');
    expect(send).toHaveBeenCalledTimes(1);
    expect(h.deliveries.settleAfterSend).toHaveBeenCalledWith(
      'withdrawal.paid:email:withdraw-1',
      { status: 'failed', providerErrorKind: 'rejected' },
    );
  });
});

/**
 * #5724 slice 3.2: a hard bounce or a complaint marked the member's address
 * undeliverable (`email_undeliverable_at`, a reason, and the fingerprint of
 * the address it names). Member notices to that address resolve
 * `skipped_undeliverable` with no provider call, the email ledger records the
 * skip and why, and the mark is per address: a changed address sends.
 */
describe('NotificationService.dispatch > an undeliverable address (#5724 slice 3.2)', () => {
  const ADDRESS = 'member@example.com';
  const fingerprintOf = (address: string) =>
    createHash('sha256').update(address.trim().toLowerCase()).digest('hex');
  const markedMember = (overrides: Record<string, unknown> = {}) => ({
    _id: USER_ID,
    email: ADDRESS,
    email_verified: true,
    email_undeliverable_at: new Date('2026-11-07T01:02:00.000Z'),
    email_undeliverable_reason: 'hard_bounce',
    email_undeliverable_fingerprint: fingerprintOf(ADDRESS),
    ...overrides,
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('given a bounced member > then it is skipped without a provider call, and the ledger records the skip and its reason', async () => {
    const h = await buildHarness({ user: markedMember() });

    const result = await h.service.dispatch({
      userId: USER_ID,
      event: 'withdrawal.paid',
      occurrenceId: 'withdraw-1',
    });

    expect(result.status).toBe('skipped_undeliverable');
    expect(h.emailService.sendEmail).not.toHaveBeenCalled();
    expect(rowsFor(h, 'email')).toEqual([
      {
        userId: new Types.ObjectId(USER_ID),
        eventKey: 'withdrawal.paid',
        channel: 'email',
        // Not the occurrence's own claim: once the mark is cleared, a retry
        // of the same occurrence still sends.
        idempotencyKey: 'withdrawal.paid:email:withdraw-1:undeliverable',
        undeliverableReason: 'hard_bounce',
      },
    ]);
    // The only email row is the skip row, written by its own method, and no
    // claim was made.
    expect(
      claimsFor(h.deliveries.recordUndeliverableSkip, 'email'),
    ).toHaveLength(1);
    expect(h.deliveries.settleAfterSend).not.toHaveBeenCalled();
    // The member's own Activity record is not about email and still lands.
    expect(claimsFor(h.deliveries.recordActivity, 'in_app')).toHaveLength(1);
  });

  it('given a complaint > then the skip names the complaint', async () => {
    const h = await buildHarness({
      user: markedMember({ email_undeliverable_reason: 'complaint' }),
    });

    await expect(
      h.service.dispatch({
        userId: USER_ID,
        event: 'withdrawal.paid',
        occurrenceId: 'withdraw-1',
      }),
    ).resolves.toEqual({ status: 'skipped_undeliverable' });
    expect(
      claimsFor(h.deliveries.recordUndeliverableSkip, 'email')[0],
    ).toMatchObject({
      undeliverableReason: 'complaint',
    });
  });

  it('given a notice sent whatever the preference (alwaysSend) > then it is skipped too', async () => {
    const h = await buildHarness({ user: markedMember(), preference: null });

    const result = await h.service.dispatch({
      userId: USER_ID,
      event: 'withdrawal.payout_details_requested',
      occurrenceId: 'withdraw-1:2026-11-16T03:10:00.000Z',
    });

    expect(result.status).toBe('skipped_undeliverable');
    expect(h.emailService.sendEmail).not.toHaveBeenCalled();
  });

  it('given the member changed address after the mark > then the new address sends (the mark is per address, not per member)', async () => {
    const h = await buildHarness({
      user: markedMember({ email: 'new.address@example.com' }),
    });

    const result = await h.service.dispatch({
      userId: USER_ID,
      event: 'withdrawal.paid',
      occurrenceId: 'withdraw-1',
    });

    expect(result.status).toBe('sent');
    expect(h.emailService.sendEmail).toHaveBeenCalledTimes(1);
    expect(h.emailService.sendEmail.mock.calls[0][0].to).toBe(
      'new.address@example.com',
    );
    expect(claimsFor(h.deliveries.claimOccurrence, 'email')[0]).toMatchObject({
      idempotencyKey: 'withdrawal.paid:email:withdraw-1',
    });
  });

  // #5724 review round 2, F2: the member's code clears a mark by the stored
  // address as typed or lower-cased (the app sends it lower-cased), so a mark
  // on a stored address with capitals or spaces could never be cleared. It
  // does not apply: the notice fails open and sends.
  it('given the stored address has capitals or spaces > then the mark does not apply and it sends', async () => {
    const h = await buildHarness({
      user: markedMember({ email: ' Member@Example.com ' }),
    });

    await expect(
      h.service.dispatch({
        userId: USER_ID,
        event: 'withdrawal.paid',
        occurrenceId: 'withdraw-1',
      }),
    ).resolves.toEqual({ status: 'sent' });
    expect(h.emailService.sendEmail).toHaveBeenCalledTimes(1);
  });

  it('given a cleared mark (no mark time) > then it sends', async () => {
    const h = await buildHarness({
      user: {
        _id: USER_ID,
        email: ADDRESS,
        email_verified: true,
        email_undeliverable_cleared_at: new Date('2026-11-08T03:00:00.000Z'),
      },
    });

    await expect(
      h.service.dispatch({
        userId: USER_ID,
        event: 'withdrawal.paid',
        occurrenceId: 'withdraw-1',
      }),
    ).resolves.toEqual({ status: 'sent' });
  });

  it('given a member who opted out as well > then opted out wins and no skip row is written', async () => {
    const h = await buildHarness({
      user: markedMember(),
      preference: { user_id: USER_ID, email_enabled: false },
    });

    const result = await h.service.dispatch({
      userId: USER_ID,
      event: 'cashback.confirmed',
      occurrenceId: 'conv-9',
    });

    expect(result.status).toBe('skipped_opted_out');
    expect(rowsFor(h, 'email')).toHaveLength(0);
  });

  it('given the same occurrence again while marked > then the skip row is not written twice and it is still skipped', async () => {
    const h = await buildHarness({ user: markedMember() });
    h.deliveries.recordUndeliverableSkip.mockResolvedValue('duplicate');

    await expect(
      h.service.dispatch({
        userId: USER_ID,
        event: 'withdrawal.paid',
        occurrenceId: 'withdraw-1',
      }),
    ).resolves.toEqual({ status: 'skipped_undeliverable' });
    expect(h.emailService.sendEmail).not.toHaveBeenCalled();
  });

  it('given the skip row cannot be written > then it is still skipped (never failed, the replay signal) and the log names no address', async () => {
    const logged: string[] = [];
    for (const method of ['log', 'warn', 'error'] as const) {
      jest
        .spyOn(Logger.prototype, method)
        .mockImplementation((...args: unknown[]) => {
          logged.push(args.map(String).join(' '));
        });
    }
    const h = await buildHarness({ user: markedMember() });
    h.deliveries.recordUndeliverableSkip.mockRejectedValue(
      Object.assign(new Error(`write failed for ${ADDRESS}`), {
        name: 'MongoNetworkError',
      }),
    );

    await expect(
      h.service.dispatch({
        userId: USER_ID,
        event: 'withdrawal.paid',
        occurrenceId: 'withdraw-1',
      }),
    ).resolves.toEqual({ status: 'skipped_undeliverable' });
    expect(h.emailService.sendEmail).not.toHaveBeenCalled();
    expect(logged.join('\n')).toContain('withdrawal.paid');
    expect(logged.join('\n')).not.toContain(ADDRESS);
  });

  describe('the read switch EMAIL_UNDELIVERABLE_SKIP_ENABLED (#5724 review round 1, L1)', () => {
    const saved = process.env.EMAIL_UNDELIVERABLE_SKIP_ENABLED;
    afterEach(() => {
      if (saved === undefined) {
        delete process.env.EMAIL_UNDELIVERABLE_SKIP_ENABLED;
      } else {
        process.env.EMAIL_UNDELIVERABLE_SKIP_ENABLED = saved;
      }
    });

    it('given it is 0 > then a marked address is sent to again, with no skip row, and the mark is not read as a refusal', async () => {
      process.env.EMAIL_UNDELIVERABLE_SKIP_ENABLED = '0';
      const h = await buildHarness({ user: markedMember() });

      const result = await h.service.dispatch({
        userId: USER_ID,
        event: 'withdrawal.paid',
        occurrenceId: 'withdraw-1',
      });

      expect(result.status).toBe('sent');
      expect(h.emailService.sendEmail).toHaveBeenCalledTimes(1);
      expect(h.emailService.sendEmail.mock.calls[0][0].to).toBe(ADDRESS);
      expect(rowsFor(h, 'email')).toEqual([
        expect.objectContaining({
          idempotencyKey: 'withdrawal.paid:email:withdraw-1',
        }),
      ]);
      expect(claimsFor(h.deliveries.claimOccurrence, 'email')).toHaveLength(1);
    });

    it('given it is 0 > then an alwaysSend security notice to a marked address sends too', async () => {
      process.env.EMAIL_UNDELIVERABLE_SKIP_ENABLED = '0';
      const h = await buildHarness({ user: markedMember(), preference: null });

      const result = await h.service.dispatch({
        userId: USER_ID,
        event: 'withdrawal.payout_details_requested',
        occurrenceId: 'withdraw-1:2026-11-16T03:10:00.000Z',
      });

      expect(result.status).toBe('sent');
      expect(h.emailService.sendEmail).toHaveBeenCalledTimes(1);
    });

    it.each(['1', 'false', 'off', ''])(
      'given it is %p > then the mark still applies',
      async (value) => {
        process.env.EMAIL_UNDELIVERABLE_SKIP_ENABLED = value;
        const h = await buildHarness({ user: markedMember() });

        await expect(
          h.service.dispatch({
            userId: USER_ID,
            event: 'withdrawal.paid',
            occurrenceId: 'withdraw-1',
          }),
        ).resolves.toEqual({ status: 'skipped_undeliverable' });
        expect(h.emailService.sendEmail).not.toHaveBeenCalled();
      },
    );
  });

  it('PIN: the ledger schema declares the skip fields, or Mongoose would strip them', () => {
    expect(NotificationDeliverySchema.path('skip_reason')).toBeDefined();
    expect(
      NotificationDeliverySchema.path('undeliverable_reason'),
    ).toBeDefined();
  });
});

/**
 * #5862 review round 1, follow-up A (covers R1-L6): erasure deletes the
 * member's ledger rows, and with them the duplicate-send check. A late money
 * event for an erased member wrote a new in-app row with its amounts and shop
 * name, and pushed again. The member is read once at the top of dispatch and
 * every channel is skipped for an erased account; the channels reuse that
 * read, so a live member's notice costs no extra read.
 */
describe('NotificationService.dispatch > an erased member (#5862 follow-up A)', () => {
  const withdrawalPaid = {
    userId: USER_ID,
    event: 'withdrawal.paid' as const,
    occurrenceId: 'withdraw-erased-1',
    vars: { amount: '25.00', currency: 'USDT', method: 'minipay_manual' },
  };

  it('given an erased account > then no in-app row, no email claim and no email, and the log names the member by the last 6 characters', async () => {
    // A verified address left on the document on purpose: the gate, not the
    // missing address, must stop the email.
    const h = await buildHarness({
      user: {
        _id: USER_ID,
        email: 'member@example.com',
        email_verified: true,
        anonymized_at: new Date('2026-08-11T00:00:00Z'),
      },
    });
    const logs = jest
      .spyOn(Logger.prototype, 'log')
      .mockImplementation(() => undefined);

    let result: { status: string };
    let logged: string;
    try {
      result = await h.service.dispatch(withdrawalPaid);
      logged = logs.mock.calls.flat().join('\n');
    } finally {
      logs.mockRestore();
    }

    expect(result.status).toBe('skipped_unknown_user');
    expect(h.deliveries.claimOccurrence).not.toHaveBeenCalled();
    expect(h.deliveries.recordActivity).not.toHaveBeenCalled();
    expect(h.deliveries.recordUndeliverableSkip).not.toHaveBeenCalled();
    expect(h.emailService.sendEmail).not.toHaveBeenCalled();
    expect(h.preferences.findByUser).not.toHaveBeenCalled();
    expect(h.userModel.findById).toHaveBeenCalledTimes(1);
    expect(logged).toContain(`userRef=${USER_ID.slice(-6)}`);
    expect(logged).not.toContain(USER_ID);
  });

  it('given a live member > then the notice goes out as before, on one read of the member that includes anonymized_at', async () => {
    const h = await buildHarness({
      user: {
        _id: USER_ID,
        email: 'member@example.com',
        email_verified: true,
        anonymized_at: null,
      },
    });

    const result = await h.service.dispatch(withdrawalPaid);

    expect(result.status).toBe('sent');
    expect(claimsFor(h.deliveries.recordActivity, 'in_app')).toHaveLength(1);
    expect(h.emailService.sendEmail).toHaveBeenCalledTimes(1);
    expect(h.userModel.findById).toHaveBeenCalledTimes(1);
    // Exactly the fields the channels read (#5862 review round 2, R2-M1): a
    // field dropped here reaches its channel as `undefined`.
    const projection = h.userModel.findById.mock.results[0].value.select.mock
      .calls[0][0] as Record<string, unknown>;
    expect(projection).toEqual({
      anonymized_at: 1,
      email: 1,
      email_verified: 1,
      locale: 1,
      email_undeliverable_at: 1,
      email_undeliverable_reason: 1,
      email_undeliverable_fingerprint: 1,
      market: 1,
      id_line: 1,
    });
  });

  it('given the member read fails > then a live notice is not blocked: the in-app row is still written', async () => {
    const h = await buildHarness();
    h.userModel.findById.mockImplementation(() => {
      throw new Error('mongo down');
    });
    const errors = jest
      .spyOn(Logger.prototype, 'error')
      .mockImplementation(() => undefined);

    let result: { status: string };
    try {
      result = await h.service.dispatch(withdrawalPaid);
    } finally {
      errors.mockRestore();
    }

    expect(claimsFor(h.deliveries.recordActivity, 'in_app')).toHaveLength(1);
    // The email channel cannot read the address either: failed, as before.
    expect(result.status).toBe('failed');
  });

  // #5862 review round 2, R2-L3: the in-app channel reads the member again
  // too, so an erased member gets no row that nothing would purge later.
  it('given the first member read fails and the next read finds an erased account > then no in-app row, no email claim and no email', async () => {
    const h = await buildHarness({
      user: {
        _id: USER_ID,
        email: 'member@example.com',
        email_verified: true,
        anonymized_at: new Date('2026-08-11T00:00:00Z'),
      },
    });
    h.userModel.findById.mockImplementationOnce(() => {
      throw new Error('mongo blip');
    });
    const errors = jest
      .spyOn(Logger.prototype, 'error')
      .mockImplementation(() => undefined);

    let result: { status: string };
    try {
      result = await h.service.dispatch(withdrawalPaid);
    } finally {
      errors.mockRestore();
    }

    expect(result.status).toBe('skipped_unknown_user');
    expect(claimsFor(h.deliveries.recordActivity, 'in_app')).toHaveLength(0);
    expect(rowsFor(h, 'email')).toHaveLength(0);
    expect(h.emailService.sendEmail).not.toHaveBeenCalled();
  });

  it('given the first member read fails and the next read finds a live member > then the in-app row and the email go out', async () => {
    const h = await buildHarness({
      user: {
        _id: USER_ID,
        email: 'member@example.com',
        email_verified: true,
        anonymized_at: null,
      },
    });
    h.userModel.findById.mockImplementationOnce(() => {
      throw new Error('mongo blip');
    });
    const errors = jest
      .spyOn(Logger.prototype, 'error')
      .mockImplementation(() => undefined);

    let result: { status: string };
    try {
      result = await h.service.dispatch(withdrawalPaid);
    } finally {
      errors.mockRestore();
    }

    expect(result.status).toBe('sent');
    expect(claimsFor(h.deliveries.recordActivity, 'in_app')).toHaveLength(1);
    expect(h.emailService.sendEmail).toHaveBeenCalledTimes(1);
  });
});
