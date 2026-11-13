import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';

// mongoose 9 does not root-export FilterQuery; the codebase types query filters
// as plain objects and casts at the model call sites (see involve-xtra/explore.service.ts).
type QueryFilter = Record<string, unknown>;

import {
  NOTIFICATION_ACTIVITY_CATEGORIES,
  NOTIFICATION_ACTIVITY_CHANNEL,
  isNotificationActivityEventKey,
  isUserLocale,
  normalizeUserLocale,
  resolveNotificationActivityPath,
  type NotificationActivityCategory,
  type NotificationActivityItem,
  type NotificationActivityListResponse,
} from '@gogocash/contracts';
import { User } from 'src/user/schemas/user.schema';
import {
  NOTIFICATION_EVENT_CATALOG,
  type NotificationEventVars,
} from './notification-event.catalog';
import { renderNotificationCopy } from './notification-copy.catalog';
import { NotificationDelivery } from './schemas/notification-delivery.schema';

export const NOTIFICATION_ACTIVITY_DEFAULT_LIMIT = 20;
export const NOTIFICATION_ACTIVITY_MAX_LIMIT = 50;

const EXACT_OBJECT_ID_HEX = /^[0-9a-f]{24}$/i;

export interface ListNotificationActivityInput {
  readonly page?: number;
  readonly limit?: number;
  /**
   * The language the CLIENT is rendering in, when it knows.
   *
   * Preferred over the stored `User.locale` because the two can disagree:
   * `localeSync` pushes the app's choice to the server best-effort and silently
   * (see apps/app/src/i18n/localeSync.ts), so a failed or not-yet-run sync
   * leaves the stored value stale. For an email, stale means one English
   * message. Here it would mean an English row inside an otherwise Thai screen,
   * with both on the member's display at once.
   *
   * Untrusted input, so it is narrowed to a known locale and otherwise ignored;
   * it can only ever select a language, never inject one.
   */
  readonly locale?: string;
}

/** The lean projection this service reads. Everything optional: legacy rows. */
interface StoredActivityRow {
  _id: Types.ObjectId;
  event_key?: string;
  createdAt?: Date;
  sent_at?: Date;
  vars?: NotificationEventVars;
}

const EMPTY_PAGE: NotificationActivityListResponse = {
  page: 1,
  limit: NOTIFICATION_ACTIVITY_DEFAULT_LIMIT,
  total: 0,
  totalPages: 0,
  data: [],
};

/**
 * Reads one member's own money and account events back out of the notification
 * delivery ledger.
 *
 * The copy is RE-RENDERED here rather than stored: `renderNotificationCopy` is
 * pure and takes `(key, vars, locale)`, so replaying a row through it produces
 * the sentence the member's email said — but in the language they read in today,
 * and with any later copy fix applied. Storing rendered strings instead would
 * freeze both at the moment of the send.
 *
 * Nothing about DELIVERY is exposed. `idempotency_key` is never returned: two of
 * the occurrence ids embedded in it contain member data (`email:<id>:<address>`
 * from the contact-change flow, and the sign-in key's auth method), so the field
 * is a leak waiting for someone to "just pass the row through". `channel`,
 * `status` and `provider_message_id` are withheld for a product reason instead —
 * `sent` on an email row means a provider accepted it, which is not a claim this
 * screen is entitled to make on the member's behalf.
 */
@Injectable()
export class NotificationActivityService {
  constructor(
    @InjectModel(User.name) private readonly userModel: Model<User>,
    @InjectModel(NotificationDelivery.name)
    private readonly deliveryModel: Model<NotificationDelivery>,
  ) {}

  async list(
    userId: string,
    input: ListNotificationActivityInput = {},
  ): Promise<NotificationActivityListResponse> {
    const limit = clampLimit(input.limit);
    const page = clampPage(input.page);

    const subject = String(userId ?? '').trim();
    // An unparseable subject is not an error the member can act on, and casting
    // it would throw a 500 out of a read. An empty page is the honest answer.
    if (!EXACT_OBJECT_ID_HEX.test(subject)) {
      return { ...EMPTY_PAGE, limit };
    }
    const userObjectId = new Types.ObjectId(subject);

    const filter: QueryFilter = {
      user_id: userObjectId,
      channel: NOTIFICATION_ACTIVITY_CHANNEL,
      // Belt and braces. In-app rows are written `sent` and never updated, so
      // this excludes nothing today — but it means a future write path that
      // marks a row failed cannot surface a broken row on a member's screen.
      status: { $ne: 'failed' },
    };

    const [total, rows, user] = await Promise.all([
      this.deliveryModel.countDocuments(filter as never),
      this.deliveryModel
        .find(filter as never)
        .sort({ createdAt: -1 })
        .skip((page - 1) * limit)
        .limit(limit)
        .lean(),
      this.userModel.findById(userObjectId).select({ locale: 1 }).lean(),
    ]);

    // Legacy documents predate `User.locale`; an absent or unrecognised value
    // renders English rather than a blank language.
    const locale = isUserLocale(input.locale)
      ? input.locale
      : normalizeUserLocale((user as { locale?: string } | null)?.locale);

    return {
      page,
      limit,
      total,
      totalPages: Math.ceil(total / limit),
      data: (rows as unknown as StoredActivityRow[])
        .map((row) => toActivityItem(row, locale))
        .filter((item): item is NotificationActivityItem => item !== null),
    };
  }
}

function clampLimit(value: number | undefined): number {
  if (!Number.isFinite(value)) return NOTIFICATION_ACTIVITY_DEFAULT_LIMIT;
  const limit = Math.floor(value as number);
  if (limit < 1) return NOTIFICATION_ACTIVITY_DEFAULT_LIMIT;
  return Math.min(limit, NOTIFICATION_ACTIVITY_MAX_LIMIT);
}

function clampPage(value: number | undefined): number {
  if (!Number.isFinite(value)) return 1;
  return Math.max(1, Math.floor(value as number));
}

/**
 * One ledger row as the member sees it, or `null` for a row this build cannot
 * render.
 *
 * A row whose `event_key` is not an Activity event is dropped rather than
 * rendered as its raw key: the only way to hold one is to roll back a deploy
 * that added an event, and showing "cashback.disputed" to a member is worse
 * than showing them one fewer row for the minutes that lasts. The same goes for
 * a catalog event with no Activity row (the welcome, #5726 slice 5.6): none is
 * ever written, and the contract does not know its key or its category.
 */
function toActivityItem(
  row: StoredActivityRow,
  locale: string,
): NotificationActivityItem | null {
  const eventKey = String(row.event_key ?? '');
  if (!isNotificationActivityEventKey(eventKey)) return null;
  const category = NOTIFICATION_EVENT_CATALOG[eventKey].category;
  if (!isActivityCategory(category)) return null;

  const rendered = renderNotificationCopy(eventKey, row.vars ?? {}, locale);
  const occurredAt = row.createdAt ?? row.sent_at ?? null;

  return {
    id: String(row._id),
    eventKey,
    category,
    title: rendered.subject,
    // The push shape, not the email shape: a push body is already written to be
    // one line next to a title, which is exactly a list row. Using it is how
    // "same copy as email/push" stays literally true instead of approximately.
    body: rendered.push.body,
    locale: rendered.locale,
    occurredAt: (occurredAt ?? new Date(0)).toISOString(),
    path: resolveNotificationActivityPath(eventKey),
  };
}

/** The catalog's category, when it is one the Activity contract declares. */
function isActivityCategory(
  category: string,
): category is NotificationActivityCategory {
  return (NOTIFICATION_ACTIVITY_CATEGORIES as readonly string[]).includes(
    category,
  );
}
