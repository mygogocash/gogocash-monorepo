import { Test, TestingModule } from '@nestjs/testing';
import { getModelToken } from '@nestjs/mongoose';
import { Types } from 'mongoose';

import { EmailService } from 'src/email/email.service';
import { BrandedEmailRenderer } from 'src/email/branded-email.renderer';
import { User } from 'src/user/schemas/user.schema';
import { NotificationService } from './notification.service';
import { NotificationDelivery } from './schemas/notification-delivery.schema';
import { NotificationPreference } from './schemas/notification-preference.schema';

const USER_ID = new Types.ObjectId().toHexString();

interface Harness {
  service: NotificationService;
  userModel: { findById: jest.Mock };
  preferenceModel: { findOne: jest.Mock };
  deliveryModel: { create: jest.Mock; updateOne: jest.Mock };
  emailService: { sendEmail: jest.Mock };
}

const leanOnce = <T>(value: T) => ({
  lean: jest.fn().mockResolvedValue(value),
});

async function buildHarness(overrides?: {
  user?: Record<string, unknown> | null;
  preference?: Record<string, unknown> | null;
}): Promise<Harness> {
  const user =
    overrides && 'user' in overrides
      ? overrides.user
      : { _id: USER_ID, email: 'member@example.com', email_verified: true };
  const preference =
    overrides && 'preference' in overrides
      ? overrides.preference
      : { user_id: USER_ID, email_enabled: true, line_enabled: false };

  const userModel = { findById: jest.fn(() => leanOnce(user)) };
  const preferenceModel = { findOne: jest.fn(() => leanOnce(preference)) };
  const deliveryModel = {
    create: jest.fn().mockResolvedValue([{ _id: new Types.ObjectId() }]),
    updateOne: jest.fn().mockResolvedValue({ modifiedCount: 1 }),
  };
  const emailService = {
    sendEmail: jest.fn().mockResolvedValue({ providerMessageId: 'msg-1' }),
  };

  const moduleRef: TestingModule = await Test.createTestingModule({
    providers: [
      NotificationService,
      { provide: getModelToken(User.name), useValue: userModel },
      {
        provide: getModelToken(NotificationPreference.name),
        useValue: preferenceModel,
      },
      {
        provide: getModelToken(NotificationDelivery.name),
        useValue: deliveryModel,
      },
      { provide: EmailService, useValue: emailService },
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
    preferenceModel,
    deliveryModel,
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
    // The claim is written before the provider call, keyed on the occurrence.
    expect(h.deliveryModel.create).toHaveBeenCalledTimes(1);
    expect(h.deliveryModel.create.mock.calls[0][0]).toMatchObject({
      event_key: 'withdrawal.paid',
      channel: 'email',
      idempotency_key: 'withdrawal.paid:email:withdraw-1',
      status: 'claimed',
    });
    expect(h.deliveryModel.updateOne).toHaveBeenCalledWith(
      { idempotency_key: 'withdrawal.paid:email:withdraw-1' },
      {
        $set: expect.objectContaining({
          status: 'sent',
          provider_message_id: 'msg-1',
        }),
      },
    );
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
    expect(h.deliveryModel.create).not.toHaveBeenCalled();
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
    h.deliveryModel.create
      .mockResolvedValueOnce([{ _id: new Types.ObjectId() }])
      .mockRejectedValueOnce(
        Object.assign(new Error('E11000 duplicate key'), { code: 11000 }),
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
    // worse than a missing one.
    expect(h.deliveryModel.updateOne).toHaveBeenCalledWith(
      { idempotency_key: 'withdrawal.paid:email:withdraw-1' },
      { $set: expect.objectContaining({ status: 'failed' }) },
    );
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
