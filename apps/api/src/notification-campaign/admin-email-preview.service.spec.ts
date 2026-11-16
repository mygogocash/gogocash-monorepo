import { MongoNotificationDeliveryAdapter } from 'src/notification/notification-delivery.mongo.adapter';
import { NotificationDeliveryPort } from 'src/notification/notification-delivery.port';
import { MongoNotificationPreferenceAdapter } from 'src/notification/notification-preference.mongo.adapter';
import { NotificationPreferencePort } from 'src/notification/notification-preference.port';
import { BadRequestException, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import { Types } from 'mongoose';

import { BrandedEmailRenderer } from 'src/email/branded-email.renderer';
import { EmailService } from 'src/email/email.service';
import {
  NOTIFICATION_EVENT_KEYS,
  type NotificationEventKey,
} from 'src/notification/notification-event.catalog';
import { NotificationService } from 'src/notification/notification.service';
import { NotificationDelivery } from 'src/notification/schemas/notification-delivery.schema';
import { NotificationPreference } from 'src/notification/schemas/notification-preference.schema';
import { User } from 'src/user/schemas/user.schema';

import { AdminEmailPreviewService } from './admin-email-preview.service';
import { CATALOG_SAMPLE_VARS } from './admin-emails.service';

/**
 * #5723 (email slice 2.2): the preview is the email a send renders. Each case
 * sends the same event with the same sample values through the REAL
 * NotificationService email path (a fake transport keeps what it was handed)
 * and asks the preview for the same language: the subject, the HTML and the
 * plain text must be the same strings. Both sides share one real renderer
 * with one logo URL, as the running API does.
 */
const LOGO_URL = 'https://logo.test/gogocash-logo.png';
const USER_ID = new Types.ObjectId().toHexString();
const LOCALES = ['en', 'th', 'vi'] as const;

function renderer(): BrandedEmailRenderer {
  return new BrandedEmailRenderer({ get: () => LOGO_URL } as never);
}

type Sent = { subject: string; html: string; text: string };

/** What the send path hands the transport for one event in one language. */
async function sentEmail(
  event: NotificationEventKey,
  locale: string,
): Promise<Sent> {
  const sendEmail = jest.fn().mockResolvedValue({ providerMessageId: 'm-1' });
  const lean = <T>(value: T) => ({ lean: jest.fn().mockResolvedValue(value) });
  // #5862 review round 1: dispatch reads the member once with a projection,
  // `findById(id).select(fields).lean()`.
  const selectLean = <T>(value: T) => ({
    ...lean(value),
    select: jest.fn(() => lean(value)),
  });
  const moduleRef = await Test.createTestingModule({
    providers: [
      NotificationService,
      {
        provide: getModelToken(User.name),
        useValue: {
          findById: jest.fn(() =>
            selectLean({
              _id: USER_ID,
              email: 'member@example.com',
              email_verified: true,
              locale,
            }),
          ),
        },
      },
      {
        provide: NotificationPreferencePort,
        useValue: new MongoNotificationPreferenceAdapter({
          findOne: jest.fn(() =>
            lean({
              user_id: USER_ID,
              email_enabled: true,
              line_enabled: false,
            }),
          ),
        } as never),
      },
      {
        provide: NotificationDeliveryPort,
        useValue: new MongoNotificationDeliveryAdapter({
          create: jest.fn().mockResolvedValue([{ _id: new Types.ObjectId() }]),
          updateOne: jest.fn().mockResolvedValue({ modifiedCount: 1 }),
        } as never),
      },
      { provide: EmailService, useValue: { sendEmail } },
      { provide: BrandedEmailRenderer, useValue: renderer() },
      { provide: ConfigService, useValue: { get: () => undefined } },
    ],
  }).compile();
  const result = await moduleRef.get(NotificationService).dispatch({
    userId: USER_ID,
    event,
    occurrenceId: `preview-parity-${event}-${locale}`,
    vars: CATALOG_SAMPLE_VARS,
  });
  expect(result.status).toBe('sent');
  expect(sendEmail).toHaveBeenCalledTimes(1);
  const payload = sendEmail.mock.calls[0][0] as Sent;
  return { subject: payload.subject, html: payload.html, text: payload.text };
}

async function caught(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error('expected the preview to be refused');
}

describe('AdminEmailPreviewService', () => {
  const service = new AdminEmailPreviewService(renderer());

  describe('equals what a send renders for the same values', () => {
    const cases = NOTIFICATION_EVENT_KEYS.flatMap((key) =>
      LOCALES.map((locale) => [key, locale] as const),
    );

    it('covers every catalog event in English, Thai and Vietnamese', () => {
      expect(cases).toHaveLength(NOTIFICATION_EVENT_KEYS.length * 3);
      expect(NOTIFICATION_EVENT_KEYS.length).toBeGreaterThanOrEqual(17);
    });

    it.each(cases)('%s in %s: subject, HTML and text', async (key, locale) => {
      const sent = await sentEmail(key, locale);
      const html = await service.preview(key, locale, 'html');
      const text = await service.preview(key, locale, 'text');

      expect(html.body).toBe(sent.html);
      expect(html.subject).toBe(sent.subject);
      expect(text.body).toBe(sent.text);
      expect(text.subject).toBe(sent.subject);
      // A real email document, not a fragment and not the plain text.
      expect(html.body.startsWith('<!DOCTYPE html')).toBe(true);
      expect(text.body).not.toContain('<');
    });
  });

  it('answers the key, the language asked for, the language rendered and the format', async () => {
    await expect(
      service.preview('withdrawal.paid', 'th', 'text'),
    ).resolves.toEqual({
      key: 'withdrawal.paid',
      locale: 'th',
      rendered_locale: 'th',
      format: 'text',
      subject: expect.any(String),
      body: expect.any(String),
    });
  });

  it('defaults to English HTML when locale and format are left out', async () => {
    const preview = await service.preview(
      'withdrawal.paid',
      undefined,
      undefined,
    );
    const english = await service.preview('withdrawal.paid', 'en', 'html');
    expect(preview).toEqual(english);
    expect(preview).toMatchObject({ locale: 'en', format: 'html' });
  });

  it('renders the fixed sample values, never a member: no model is injected', async () => {
    // The constructor takes the renderer only, so no member read is possible.
    expect(AdminEmailPreviewService.length).toBe(1);
    const preview = await service.preview('withdrawal.paid', 'en', 'html');
    expect(preview.body).toContain('1,290.00 THB');
    expect(preview.body).toContain(LOGO_URL);
  });

  it('puts the words of the asked language in the Thai and Vietnamese bodies', async () => {
    const en = await service.preview('withdrawal.paid', 'en', 'text');
    const th = await service.preview('withdrawal.paid', 'th', 'text');
    const vi = await service.preview('withdrawal.paid', 'vi', 'text');
    expect(new Set([en.body, th.body, vi.body]).size).toBe(3);
    expect(th.rendered_locale).toBe('th');
    expect(vi.rendered_locale).toBe('vi');
  });

  describe('refusals', () => {
    it.each([
      'not.a.key',
      '',
      '__proto__',
      'constructor',
      'toString',
      'otp.email_verification',
      'WITHDRAWAL.PAID',
    ])('answers 404 EMAIL_TEMPLATE_NOT_FOUND for the key %p', async (key) => {
      const error = await caught(service.preview(key, 'en', 'html'));
      expect(error).toBeInstanceOf(NotFoundException);
      expect((error as NotFoundException).getResponse()).toEqual({
        code: 'EMAIL_TEMPLATE_NOT_FOUND',
        message: 'There is no email with that key.',
      });
    });

    it.each([['fr'], ['EN'], [''], [' th'], [['en', 'th']], [{ en: 1 }]])(
      'answers 400 EMAIL_PREVIEW_LOCALE_INVALID for the locale %p',
      async (locale) => {
        const error = await caught(
          service.preview('withdrawal.paid', locale, 'html'),
        );
        expect(error).toBeInstanceOf(BadRequestException);
        expect((error as BadRequestException).getResponse()).toEqual({
          code: 'EMAIL_PREVIEW_LOCALE_INVALID',
          message: 'Choose a language: en, th or vi.',
        });
      },
    );

    it.each([['pdf'], ['HTML'], [''], [['html', 'text']]])(
      'answers 400 EMAIL_PREVIEW_FORMAT_INVALID for the format %p',
      async (format) => {
        const error = await caught(
          service.preview('withdrawal.paid', 'en', format),
        );
        expect(error).toBeInstanceOf(BadRequestException);
        expect((error as BadRequestException).getResponse()).toEqual({
          code: 'EMAIL_PREVIEW_FORMAT_INVALID',
          message: 'Choose a format: html or text.',
        });
      },
    );

    it('checks the key before the language', async () => {
      const error = await caught(service.preview('nope', 'fr', 'pdf'));
      expect(error).toBeInstanceOf(NotFoundException);
    });
  });
});
