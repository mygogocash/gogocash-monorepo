import {
  ADMIN_V2_EMAIL_PREVIEW_FORMATS,
  ADMIN_V2_EMAIL_WORD_LOCALES,
  type AdminV2EmailPreview,
  type AdminV2EmailPreviewFormat,
  type AdminV2EmailWordLocale,
} from '@gogocash/contracts';
import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';

import { BrandedEmailRenderer } from 'src/email/branded-email.renderer';
import { renderNotificationCopy } from 'src/notification/notification-copy.catalog';
import {
  NOTIFICATION_EVENT_CATALOG,
  isNotificationEventKey,
} from 'src/notification/notification-event.catalog';

import { CATALOG_SAMPLE_VARS } from './admin-emails.service';

const DEFAULT_LOCALE: AdminV2EmailWordLocale = 'en';
const DEFAULT_FORMAT: AdminV2EmailPreviewFormat = 'html';

function isWordLocale(value: unknown): value is AdminV2EmailWordLocale {
  return (
    typeof value === 'string' &&
    (ADMIN_V2_EMAIL_WORD_LOCALES as readonly string[]).includes(value)
  );
}

function isPreviewFormat(value: unknown): value is AdminV2EmailPreviewFormat {
  return (
    typeof value === 'string' &&
    (ADMIN_V2_EMAIL_PREVIEW_FORMATS as readonly string[]).includes(value)
  );
}

/**
 * #5723 (email slice 2.2): one catalog message rendered the way a send
 * renders it, for the Transactional emails page. It takes the renderer only,
 * so it cannot read a member: the words come from the copy catalog with the
 * fixed sample values the catalog words use (`CATALOG_SAMPLE_VARS`).
 *
 * The steps are the send path's (`NotificationService.dispatchEmail`): the
 * copy catalog renders the subject, lines and plain text in the asked
 * language, and `renderNotification` builds the HTML from them with the
 * event's category and the language the words really came out in.
 * `admin-email-preview.service.spec.ts` sends every event in every language
 * through that path and checks the strings are the same, so a change to
 * either side that makes them differ fails there.
 */
@Injectable()
export class AdminEmailPreviewService {
  constructor(private readonly branded: BrandedEmailRenderer) {}

  async preview(
    key: string,
    locale: unknown,
    format: unknown,
  ): Promise<AdminV2EmailPreview> {
    if (!isNotificationEventKey(key)) {
      throw new NotFoundException({
        code: 'EMAIL_TEMPLATE_NOT_FOUND',
        message: 'There is no email with that key.',
      });
    }
    const asked = locale === undefined ? DEFAULT_LOCALE : locale;
    if (!isWordLocale(asked)) {
      throw new BadRequestException({
        code: 'EMAIL_PREVIEW_LOCALE_INVALID',
        message: 'Choose a language: en, th or vi.',
      });
    }
    const shape = format === undefined ? DEFAULT_FORMAT : format;
    if (!isPreviewFormat(shape)) {
      throw new BadRequestException({
        code: 'EMAIL_PREVIEW_FORMAT_INVALID',
        message: 'Choose a format: html or text.',
      });
    }

    const rendered = renderNotificationCopy(key, CATALOG_SAMPLE_VARS, asked);
    const body =
      shape === 'text'
        ? rendered.text
        : await this.branded.renderNotification({
            subject: rendered.subject,
            lines: rendered.lines,
            category: NOTIFICATION_EVENT_CATALOG[key].category,
            locale: rendered.locale,
            // As in a send: an event with its own fine print shows it, not the
            // shared opt-out line (the welcome, #5726 slice 5.6).
            finePrint: rendered.finePrint,
          });
    return {
      key,
      locale: asked,
      rendered_locale: rendered.locale,
      format: shape,
      subject: rendered.subject,
      body,
    };
  }
}
