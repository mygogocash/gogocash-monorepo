import {
  CAMPAIGN_CATEGORIES,
  CAMPAIGN_EXPIRED_VISIBLE_DAYS,
  CAMPAIGN_EXPIRY_MAX_DAYS,
  campaignCopyHasClaimToken,
  DEFAULT_USER_LOCALE,
  isCampaignCtaPathAllowed,
  type CampaignCategory,
  type CampaignUpdateItem,
  type NotificationCampaignCopy,
  type NotificationCampaignCopyByLocale,
  type NotificationCampaignErrorCode,
  type UserLocale,
} from '@gogocash/contracts';
import { createHash } from 'node:crypto';

import { Types } from 'mongoose';

const DAY_MS = 24 * 60 * 60_000;

/** Campaign statuses whose inbox items a member may see. */
const MEMBER_VISIBLE_STATUSES = new Set(['sending', 'sent']);

export type CampaignUpdateFieldsInput = {
  channels: readonly string[] | undefined;
  category?: string | null;
  expires_at?: Date | string | null;
  scheduled_at?: Date | string | null;
  path?: string | null;
  copy?: NotificationCampaignCopyByLocale;
};

export type CampaignRuleError = {
  code: NotificationCampaignErrorCode;
  message: string;
};

function toDate(value: Date | string | null | undefined): Date | null {
  if (value === null || value === undefined || value === '') return null;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

function wantsInbox(channels: readonly string[] | undefined): boolean {
  return (channels ?? []).includes('inbox');
}

function copyEntries(
  copy: NotificationCampaignCopyByLocale | undefined,
): NotificationCampaignCopy[] {
  return Object.values(copy ?? {}).filter(
    (entry): entry is NotificationCampaignCopy => Boolean(entry),
  );
}

function hasText(value: unknown): boolean {
  return typeof value === 'string' && value.trim().length > 0;
}

/**
 * The first rule a campaign breaks, or null.
 *
 * Checked at save, at send, and when a schedule comes due, so a campaign saved
 * under older rules (or before a date passed) cannot send without passing them.
 * Push-only and email-only campaigns without the new fields pass unchanged.
 * Messages are for staff and never echo copy text.
 */
export function campaignUpdateFieldsError(
  fields: CampaignUpdateFieldsInput,
  now: Date = new Date(),
): CampaignRuleError | null {
  const inbox = wantsInbox(fields.channels);
  const category = fields.category ?? null;
  const path = String(fields.path ?? '').trim();
  const entries = copyEntries(fields.copy);

  if (entries.some((entry) => hasText(entry.cta_label)) && !path) {
    return {
      code: 'CTA_PATH_REQUIRED',
      message: 'A button label needs a destination path.',
    };
  }

  if (inbox && !category) {
    return {
      code: 'CATEGORY_REQUIRED',
      message: 'Choose Service or Promotional for an in-app update.',
    };
  }
  if (
    category !== null &&
    !(CAMPAIGN_CATEGORIES as readonly string[]).includes(category)
  ) {
    return {
      code: 'CATEGORY_REQUIRED',
      message: 'Choose Service or Promotional for an in-app update.',
    };
  }

  const expiresAt = toDate(fields.expires_at);
  if (category === 'promotional' && !expiresAt) {
    return {
      code: 'EXPIRY_REQUIRED',
      message: 'A promotional update needs an end date.',
    };
  }
  if (expiresAt) {
    const scheduledAt = toDate(fields.scheduled_at);
    const start =
      scheduledAt && scheduledAt.getTime() > now.getTime() ? scheduledAt : now;
    const latest = start.getTime() + CAMPAIGN_EXPIRY_MAX_DAYS * DAY_MS;
    if (
      expiresAt.getTime() <= start.getTime() ||
      expiresAt.getTime() > latest
    ) {
      return {
        code: 'EXPIRY_OUT_OF_RANGE',
        message: `The end date must be after the send starts and at most ${CAMPAIGN_EXPIRY_MAX_DAYS} days later.`,
      };
    }
  }

  if (inbox && path) {
    if (!isCampaignCtaPathAllowed(path)) {
      return {
        code: 'CTA_PATH_NOT_ALLOWED',
        message:
          'That destination is not allowed for an in-app update. Pick a shop, brand, quest, coupons, wallet, missing orders or chat page.',
      };
    }
    if (!entries.every((entry) => hasText(entry.cta_label))) {
      return {
        code: 'CTA_LABEL_REQUIRED',
        message:
          'Add a button label in every language the update is written in.',
      };
    }
  }

  return null;
}

/**
 * The approval rule before D5 (#4232): every promotional campaign, and in-app
 * copy that makes a claim (a number, `%`, a currency, or "up to"). Push-only
 * and email-only campaigns needed no second admin. Since D5 every campaign
 * does; this only answers `approval_required` for a campaign that left draft
 * before the D5 stamp existed.
 */
export function campaignRequiredApprovalBeforeD5(args: {
  channels: readonly string[] | undefined;
  category?: string | null;
  copy?: NotificationCampaignCopyByLocale;
}): boolean {
  if (args.category === 'promotional') return true;
  return wantsInbox(args.channels) && campaignCopyHasClaimToken(args.copy);
}

/** Everything a second-admin approval signs off: what is sent, where, to whom. */
type ApprovalContent = {
  market?: string | null;
  copy?: NotificationCampaignCopyByLocale | Record<string, unknown> | null;
  channels?: readonly string[] | null;
  category?: string | null;
  path?: string | null;
  expires_at?: Date | string | null;
  audience?: unknown;
};

/** JSON with sorted object keys and ISO dates, so equal content hashes equally. */
function canonicalJson(value: unknown): string {
  if (value instanceof Date) return JSON.stringify(value.toISOString());
  if (value instanceof Types.ObjectId) return JSON.stringify(String(value));
  if (Array.isArray(value)) {
    return `[${value.map((entry) => canonicalJson(entry)).join(',')}]`;
  }
  if (value && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, entry]) => entry !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries
      .map(([key, entry]) => `${JSON.stringify(key)}:${canonicalJson(entry)}`)
      .join(',')}}`;
  }
  return JSON.stringify(value ?? null);
}

/**
 * SHA-256 of the content an approval covers: copy (every locale), channels,
 * category, button path, expiry, market and audience. Stored as
 * `approved_content_hash` when a second admin approves, and re-derived at send
 * time, so content that changed after sign-off — through any path — no longer
 * matches. Key order, locale order and channel order do not matter.
 */
export function campaignApprovalHash(content: ApprovalContent): string {
  const channels = [...(content.channels ?? [])].map(String).sort();
  const expires =
    content.expires_at instanceof Date
      ? content.expires_at.toISOString()
      : content.expires_at
        ? new Date(content.expires_at).toISOString()
        : null;
  return createHash('sha256')
    .update(
      canonicalJson({
        v: 1,
        market: content.market ?? null,
        copy: content.copy ?? {},
        channels,
        category: content.category ?? null,
        path: String(content.path ?? '').trim(),
        expires_at: expires,
        audience: content.audience ?? {},
      }),
    )
    .digest('hex');
}

/**
 * The approver must be a different admin from both the author and the last
 * editor (the person who last changed the copy cannot sign it off), and the
 * approval must cover the content as it is NOW: `approved_content_hash` has to
 * equal `campaignApprovalHash` of the current fields. An approval without a
 * hash is refused (fail closed; no pre-hash approvals exist in production).
 */
export function hasValidApproval(
  args: ApprovalContent & {
    approved_by?: string | null;
    approved_content_hash?: string | null;
    created_by?: string | null;
    updated_by?: string | null;
  },
): boolean {
  const approver = String(args.approved_by ?? '').trim();
  if (!approver) return false;
  if (approver === args.created_by || approver === args.updated_by) {
    return false;
  }
  const hash = String(args.approved_content_hash ?? '');
  return hash.length > 0 && hash === campaignApprovalHash(args);
}

/**
 * Push path for a campaign that also posts an in-app update: the tap opens the
 * update card, so an expired offer lands on the dimmed card rather than the
 * destination.
 *
 * `/wallet/updates` because the owner merged chat into the Activity tab
 * (`/wallet`) on 2026-09-27. Rollout: the app's tap handler
 * (`safeNotificationPath` → `router.push`) accepts any in-app path, and the
 * app has no not-found route, so a build without `/wallet/updates` shows
 * expo-router's "Unmatched Route" screen (no crash; Back returns). Only push
 * inbox campaigns to builds that carry the route or its fallback (plan §9).
 */
export function updatesFocusPath(campaignId: string): string {
  return `/wallet/updates?focus=${encodeURIComponent(campaignId)}`;
}

/**
 * One locale's title, body and button label, with the same whole-message
 * English fallback as push: a member reads a complete update in one language.
 */
export function resolveCampaignUpdateCopy(
  copy: NotificationCampaignCopyByLocale | undefined,
  locale: UserLocale,
): { title: string; body: string; cta_label: string | null } | null {
  const pick = (entry: NotificationCampaignCopy | undefined) => {
    const title = String(entry?.title ?? '').trim();
    const body = String(entry?.body ?? '').trim();
    if (!title || !body) return null;
    const label = String(entry?.cta_label ?? '').trim();
    return { title, body, cta_label: label || null };
  };
  return pick(copy?.[locale]) ?? pick(copy?.[DEFAULT_USER_LOCALE]);
}

/** The campaign fields a member read needs. Nothing operator-only. */
export type MemberCampaignProjection = {
  _id: Types.ObjectId;
  status?: string;
  channels?: string[];
  category?: string;
  copy?: NotificationCampaignCopyByLocale;
  path?: string;
  expires_at?: Date | null;
  retracted_at?: Date | null;
};

/** Mongo projection matching `MemberCampaignProjection`. */
export const MEMBER_CAMPAIGN_FIELDS = {
  status: 1,
  channels: 1,
  category: 1,
  copy: 1,
  path: 1,
  expires_at: 1,
  retracted_at: 1,
} as const;

/**
 * A member's view of one delivered update, or null when it must be hidden.
 *
 * Hidden: a campaign that is not `sending`/`sent` (draft, cancelled mid-send),
 * a retracted one, one without the inbox channel, one more than
 * `CAMPAIGN_EXPIRED_VISIBLE_DAYS` past its expiry, or one with no usable copy.
 * An expired update inside that window is `expired` with no button. The button
 * path is re-checked against the allowlist on every read.
 */
export function toCampaignUpdateItem(args: {
  campaign: MemberCampaignProjection;
  deliveredAt: Date;
  readThrough: Date | null;
  locale: UserLocale;
  now: Date;
}): CampaignUpdateItem | null {
  const { campaign, deliveredAt, readThrough, locale, now } = args;
  if (!MEMBER_VISIBLE_STATUSES.has(String(campaign.status ?? ''))) return null;
  if (campaign.retracted_at) return null;
  if (!wantsInbox(campaign.channels)) return null;

  const expiresAt =
    campaign.expires_at instanceof Date ? campaign.expires_at : null;
  if (
    expiresAt &&
    now.getTime() > expiresAt.getTime() + CAMPAIGN_EXPIRED_VISIBLE_DAYS * DAY_MS
  ) {
    return null;
  }
  const expired = expiresAt ? now.getTime() >= expiresAt.getTime() : false;

  const copy = resolveCampaignUpdateCopy(campaign.copy, locale);
  if (!copy) return null;

  const path = String(campaign.path ?? '').trim();
  const cta =
    !expired && copy.cta_label && isCampaignCtaPathAllowed(path)
      ? { label: copy.cta_label, path }
      : null;

  const category: CampaignCategory =
    campaign.category === 'promotional' ? 'promotional' : 'service';

  return {
    id: String(campaign._id),
    category,
    title: copy.title,
    body: copy.body,
    cta,
    sent_at: deliveredAt.toISOString(),
    expires_at: expiresAt ? expiresAt.toISOString() : null,
    state: expired ? 'expired' : 'active',
    unread: !readThrough || deliveredAt.getTime() > readThrough.getTime(),
  };
}

/* ------------------------------------------------------------------------ */
/* Feed cursor: base64url("<createdAtMs>:<objectId>")                        */
/* ------------------------------------------------------------------------ */

const CURSOR_MAX_LENGTH = 64;
const CURSOR_BODY = /^(\d{1,15}):([0-9a-f]{24})$/;

export function encodeUpdatesCursor(
  createdAt: Date,
  id: Types.ObjectId | string,
): string {
  return Buffer.from(`${createdAt.getTime()}:${String(id)}`, 'utf8').toString(
    'base64url',
  );
}

/** Strict decode: anything that does not round-trip exactly is refused. */
export function decodeUpdatesCursor(
  cursor: string,
): { createdAt: Date; id: Types.ObjectId } | null {
  if (
    typeof cursor !== 'string' ||
    cursor.length === 0 ||
    cursor.length > CURSOR_MAX_LENGTH ||
    !/^[A-Za-z0-9_-]+$/.test(cursor)
  ) {
    return null;
  }
  const decoded = Buffer.from(cursor, 'base64url').toString('utf8');
  const match = CURSOR_BODY.exec(decoded);
  if (!match) return null;
  const createdAt = new Date(Number(match[1]));
  if (Number.isNaN(createdAt.getTime())) return null;
  if (encodeUpdatesCursor(createdAt, match[2]) !== cursor) return null;
  return { createdAt, id: new Types.ObjectId(match[2]) };
}
