/**
 * Wire contract for admin-composed notification campaigns.
 *
 * Types and closed vocabularies only. The collection, the outbox, the fan-out
 * consumer, and the admin composer land in a later phase — this file exists now
 * so the API and admin build against one shape from the first commit instead of
 * reconciling two later.
 *
 * A campaign is a SOURCE of `NotificationService.dispatch` calls, never a
 * bypass of it: recipients still have to pass the per-user preference check, so
 * a campaign can no more reach an opted-out member than a transactional event
 * can.
 */

import type { UserLocale } from "./user-locale.ts";

/**
 * Campaign lifecycle.
 *
 * `sending` is distinct from `sent` because fan-out is batched through a leased
 * outbox: a campaign is mid-flight for as long as batches remain, and an
 * operator looking at the list needs to see that rather than a status that
 * flips straight from draft to done.
 *
 * Sending is an explicit action separate from saving, so `draft` and
 * `scheduled` are the only states a save may produce.
 */
export const NOTIFICATION_CAMPAIGN_STATUSES = [
  "draft",
  "scheduled",
  "review_required",
  "sending",
  "sent",
  "cancelled",
] as const;

export type NotificationCampaignStatus =
  (typeof NOTIFICATION_CAMPAIGN_STATUSES)[number];

/**
 * Why a due schedule was parked for an operator instead of sending.
 *
 * The last four are the "GoGoCash updates" gates re-checked at due time, so a
 * schedule cannot slip past a check that an explicit send would have refused:
 * the in-app channel switched off, promotional updates still locked, a claim
 * without a second-admin approval, or update fields that are no longer valid
 * (for example an expiry that has already passed).
 */
export type NotificationCampaignScheduleReviewReason =
  | "audience_drift"
  | "missing_approval"
  | "scheduler_error"
  | "inbox_disabled"
  | "promo_locked"
  | "approval_required"
  | "update_invalid";

/** Title and body for one locale. Both are already display-ready strings. */
export type NotificationCampaignCopy = {
  title: string;
  body: string;
  /**
   * Button label for the in-app update card, at most
   * `CAMPAIGN_CTA_LABEL_MAX` characters. Needs the campaign `path`. Ignored by
   * push and email.
   */
  cta_label?: string;
};

/**
 * Per-locale copy. Partial on purpose: an operator writing English only is a
 * valid campaign, and the renderer falls back to `DEFAULT_USER_LOCALE` for any
 * locale left blank. A required record would force fake translations into the
 * money-adjacent inbox.
 */
export type NotificationCampaignCopyByLocale = Partial<
  Record<UserLocale, NotificationCampaignCopy>
>;

/**
 * Who receives the campaign.
 *
 * Deliberately limited to the three PERSISTED targeting fields on `User`:
 * `market`, `country`, and `membership_tier`. Behavioural targeting is not
 * offered because it would need a query the audience-count preview cannot
 * reproduce exactly, and an operator must be able to verify the recipient count
 * before sending.
 *
 * An empty or absent array means "no constraint on this dimension", so an
 * entirely empty audience is EVERY member — the composer must show the resolved
 * count and require an explicit confirmation before such a send.
 */
export type NotificationCampaignAudience = {
  /** Uppercase launch market codes, e.g. `["TH", "VN"]`. */
  markets?: string[];
  /** Uppercase ISO-3166-1 alpha-2 codes, e.g. `["TH"]`. */
  countries?: string[];
  /** `User.membership_tier` values, e.g. `["gogopass"]`. */
  membership_tiers?: string[];
};

/**
 * Delivery channels an operator-composed campaign may use.
 *
 * Default when omitted is `["push"]`, so drafts saved before email existed keep
 * sending only push. `email` is consent-gated at fan-out (verified address +
 * `email_enabled`); it never BCC's two members on one provider call.
 *
 * `inbox` is the in-app "GoGoCash updates" feed: one row per member in
 * `campaign_inbox_items`, read from `GET /notifications/updates`. It costs
 * nothing per message, needs no opt-in for `service` updates, and is gated by
 * the API flag `CAMPAIGN_INBOX_ENABLED`. Named `inbox` rather than `in_app`
 * because `in_app` already names the Activity ledger channel.
 */
export const NOTIFICATION_CAMPAIGN_CHANNELS = [
  "push",
  "email",
  "inbox",
] as const;

export type NotificationCampaignChannel =
  (typeof NOTIFICATION_CAMPAIGN_CHANNELS)[number];

/**
 * What kind of update a campaign is.
 *
 * `service` covers account and product news and can ship. `promotional` covers
 * offers and needs an expiry, a second-admin approval, and the API flag
 * `PROMO_UPDATES_ENABLED` (locked until the consent basis is confirmed).
 * Required when the campaign uses the `inbox` channel.
 */
export const CAMPAIGN_CATEGORIES = ["service", "promotional"] as const;

export type CampaignCategory = (typeof CAMPAIGN_CATEGORIES)[number];

/**
 * In-app paths an update card button may open.
 *
 * A prefix ending in `/` needs something after it (`/shop/` needs a shop).
 * Any other prefix matches itself, or itself followed by `/` or `?`, so
 * `/brand` allows `/brand?id=1` but not `/brandnew`.
 *
 * There is no `/chat/` entry: the owner merged chat into the Activity tab on
 * 2026-09-27, so the updates feed and the support thread live at
 * `/wallet/updates` and `/wallet/support`, which `/wallet` already allows.
 */
export const CAMPAIGN_CTA_PATH_PREFIXES = [
  "/shop/",
  "/brand",
  "/quest",
  "/coupons",
  "/wallet",
  "/missing-orders",
] as const;

/** Longest update card button label, per locale. */
export const CAMPAIGN_CTA_LABEL_MAX = 24;

/** Latest an update may expire, counted from when it starts sending. */
export const CAMPAIGN_EXPIRY_MAX_DAYS = 90;

/** How long an expired update stays in the feed, dimmed and without a button. */
export const CAMPAIGN_EXPIRED_VISIBLE_DAYS = 7;

/** Longest retract reason an operator may record. */
export const CAMPAIGN_RETRACT_REASON_MAX = 200;

/** Page size bounds for `GET /notifications/updates`. */
export const CAMPAIGN_UPDATES_PAGE_DEFAULT = 20;
export const CAMPAIGN_UPDATES_PAGE_MAX = 50;

/** Highest unread count the summary reports; beyond it `has_more_unread` is set. */
export const CAMPAIGN_UPDATES_UNREAD_CAP = 99;

/**
 * Words and symbols that make copy a claim needing a second-admin approval:
 * any digit, `%`, `฿`, `THB`, `บาท`, or "up to" (see
 * `knowledge/cashback/rate-display.md`).
 */
export const CAMPAIGN_CLAIM_TOKEN_PATTERN = /\d|%|฿|THB|บาท|up to/i;

/**
 * Stable `code` values in the `{ statusCode, code, message }` error body of the
 * campaign admin routes and the member updates routes. Clients map these to
 * their own copy and never show `message` to a member.
 *
 * Every code on a send means this request wrote nothing, so this send did
 * not start: `CAMPAIGN_SENDING_DISABLED` (503, `NOTIFICATION_CAMPAIGNS_ENABLED`
 * is off) and `CAMPAIGN_INDEXES_NOT_READY` (503, the unique indexes that make
 * a replayed batch safe could not be built) included (#5265). It says nothing
 * about an earlier send: a campaign already sending answers 409 first. An
 * uncoded 5xx on a send is no clear answer: the send may have started.
 */
export const NOTIFICATION_CAMPAIGN_ERROR_CODES = [
  "CATEGORY_REQUIRED",
  "EXPIRY_REQUIRED",
  "EXPIRY_OUT_OF_RANGE",
  "CTA_PATH_REQUIRED",
  "CTA_PATH_NOT_ALLOWED",
  "CTA_LABEL_REQUIRED",
  "CAMPAIGN_SENDING_DISABLED",
  "CAMPAIGN_INDEXES_NOT_READY",
  "CAMPAIGN_INBOX_DISABLED",
  "PROMO_UPDATES_LOCKED",
  "APPROVAL_REQUIRED",
  "APPROVAL_NOT_ALLOWED",
  "SELF_APPROVAL_FORBIDDEN",
  "RETRACT_NOT_ALLOWED",
  "RETRACT_REASON_REQUIRED",
  "CAMPAIGN_CHANGED",
  "UPDATES_DISABLED",
  "UPDATE_NOT_FOUND",
  "INVALID_CURSOR",
] as const;

export type NotificationCampaignErrorCode =
  (typeof NOTIFICATION_CAMPAIGN_ERROR_CODES)[number];

/**
 * True when `path` is a relative in-app path under one of
 * `CAMPAIGN_CTA_PATH_PREFIXES`. Rejects absolute and protocol-relative URLs,
 * backslashes, dot segments (also percent-encoded) and whitespace before
 * checking the prefix.
 */
export function isCampaignCtaPathAllowed(path: unknown): path is string {
  if (typeof path !== "string") return false;
  if (path.length === 0 || path.length > 512) return false;
  if (!path.startsWith("/") || path.startsWith("//")) return false;
  // eslint-disable-next-line no-control-regex -- refusing a path with a control character is the point
  if (/[\s\\]/.test(path) || /[\u0000-\u001f\u007f]/.test(path)) return false;
  const pathname = path.split(/[?#]/, 1)[0] ?? "";
  // `%2e` is a dot to a WHATWG URL parser, so `/shop/%2e%2e/x` is `/x`.
  const dotSegment = (segment: string) => {
    const decoded = segment.replace(/%2e/gi, ".");
    return decoded === "." || decoded === "..";
  };
  if (pathname.split("/").some(dotSegment)) return false;
  return CAMPAIGN_CTA_PATH_PREFIXES.some((prefix) => {
    if (prefix.endsWith("/")) {
      return path.startsWith(prefix) && path.length > prefix.length;
    }
    return (
      path === prefix ||
      path.startsWith(`${prefix}/`) ||
      path.startsWith(`${prefix}?`)
    );
  });
}

/**
 * True when any locale's title, body or button label contains a claim token
 * (`CAMPAIGN_CLAIM_TOKEN_PATTERN`). Such a campaign needs `approved_by` from a
 * different admin before it can send to the `inbox` channel.
 */
export function campaignCopyHasClaimToken(
  copy: NotificationCampaignCopyByLocale | undefined,
): boolean {
  for (const entry of Object.values(copy ?? {})) {
    if (!entry) continue;
    for (const text of [entry.title, entry.body, entry.cta_label]) {
      if (typeof text === "string" && CAMPAIGN_CLAIM_TOKEN_PATTERN.test(text)) {
        return true;
      }
    }
  }
  return false;
}

/**
 * Counts from `auditNotificationCampaignAudience`, stored on the campaign when
 * its send starts. Counts and targeting values only — never member data.
 */
export type NotificationCampaignAudienceAudit = {
  audience_count: number;
  cross_check_count: number;
  counts_match: boolean;
  by_market: Array<{ value: string; count: number }>;
  by_country: Array<{ value: string; count: number }>;
  by_membership_tier: Array<{ value: string; count: number }>;
  /** ISO-8601 UTC. */
  audited_at: string;
};

/** A campaign as the admin list and detail views read it. */
export type NotificationCampaign = {
  id: string;
  /** Operator-facing name. Never rendered to a member. */
  name: string;
  status: NotificationCampaignStatus;
  copy: NotificationCampaignCopyByLocale;
  audience: NotificationCampaignAudience;
  /** Absent or empty on legacy rows means push only. */
  channels?: NotificationCampaignChannel[];
  /** In-app deep-link path applied to every recipient, e.g. `/wallet`. */
  path?: string;
  /** ISO-8601 UTC. Absent on an unscheduled draft. */
  scheduled_at?: string | null;
  /** ISO-8601 UTC, set when fan-out completed. */
  sent_at?: string | null;
  /** Recipients resolved at send time; the audit number, not a live count. */
  recipient_count?: number;
  /** Preview count explicitly approved when the schedule was saved. */
  scheduled_recipient_count?: number;
  /** Fresh count observed when a due schedule was blocked for review. */
  schedule_actual_recipient_count?: number;
  schedule_review_reason?: NotificationCampaignScheduleReviewReason;
  /** Required with the `inbox` channel. */
  category?: CampaignCategory;
  /** ISO-8601 UTC. Required for `promotional`. */
  expires_at?: string | null;
  /**
   * True when the send needs `approved_by` from an admin other than the
   * author and the last editor. Since D5 (#4232) the API answers true for
   * every campaign that can still send (draft, scheduled, review_required)
   * and for every campaign that started sending, or was cancelled before it
   * started sending, under D5. A campaign that started sending before D5
   * (then sent, or was cancelled mid-send), or was cancelled before D5,
   * answers the earlier rule: true only for promotional, or `inbox` copy with
   * a claim token.
   */
  approval_required?: boolean;
  /** Admin id of the second admin who approved the current copy. */
  approved_by?: string;
  /** ISO-8601 UTC. */
  approved_at?: string | null;
  /**
   * Set when a second admin sent the campaign back to draft (#4377 / BE-18).
   * Cleared by a later edit or a fresh approval. Shape owned by
   * `admin-v2-brands-marketing.ts` (`AdminV2CampaignSendBackRecord`).
   */
  send_back?: {
    note: string;
    by: string;
    at: string;
  } | null;
  /** ISO-8601 UTC. Set once; a retracted update is hidden from every member. */
  retracted_at?: string | null;
  retracted_by?: string;
  retract_reason?: string;
  /** Admin ids. `updated_by` is the last editor. */
  created_by?: string;
  updated_by?: string;
  /** Admin id that started the send. */
  sent_by?: string;
  /** Audience counts stored when the send started. */
  audience_audit?: NotificationCampaignAudienceAudit;
  created_at?: string;
  updated_at?: string;
};

/** Body for creating or updating a campaign. Status transitions are separate. */
export type NotificationCampaignInput = {
  name: string;
  copy: NotificationCampaignCopyByLocale;
  audience: NotificationCampaignAudience;
  /** Omit to keep the legacy push-only default. */
  channels?: NotificationCampaignChannel[];
  path?: string;
  /** Required when `channels` includes `inbox`. */
  category?: CampaignCategory;
  /**
   * ISO-8601 UTC. Optional for `service`, required for `promotional`. Must be
   * after the send starts and at most `CAMPAIGN_EXPIRY_MAX_DAYS` later.
   */
  expires_at?: string | null;
  scheduled_at?: string | null;
  /**
   * Required when `scheduled_at` is set: the fresh preview count the operator
   * approved. The scheduler refuses any drift.
   */
  expected_recipient_count?: number;
};

/** Body of `POST /admin/notification-campaigns/:id/retract`. */
export type NotificationCampaignRetractInput = {
  /** 1 to `CAMPAIGN_RETRACT_REASON_MAX` characters. Staff-only. */
  reason: string;
};

export type NotificationCampaignListResponse = {
  campaigns: NotificationCampaign[];
  /**
   * `NOTIFICATION_CAMPAIGNS_ENABLED` on this API. The composer disables Send
   * with a reason when false, instead of letting the send answer 503 (#2886).
   */
  sending_enabled?: boolean;
  /** `CAMPAIGN_INBOX_ENABLED` on this API. The composer locks In-app when false. */
  inbox_enabled?: boolean;
  /** `PROMO_UPDATES_ENABLED` on this API. The composer locks Promotional when false. */
  promo_updates_enabled?: boolean;
};

/** Single-campaign envelope, used by create, update, send, and cancel. */
export type NotificationCampaignResponse = {
  campaign: NotificationCampaign;
};

/**
 * How many members one leased `campaign_outbox` job claims and dispatches.
 *
 * Shared between the API and the composer so the operator-facing batch estimate
 * cannot drift from what the consumer does. Small on purpose: the batch is the
 * unit at which a cancellation takes effect, so a large batch is a large window
 * in which `cancelled` does nothing.
 */
export const NOTIFICATION_CAMPAIGN_BATCH_SIZE = 200;

/**
 * Cap on values per audience dimension.
 *
 * Bounds the Mongo `$in` a campaign can build from operator input; a targeting
 * list longer than this is a sign the operator meant "everyone" and should say
 * so explicitly.
 */
export const MAX_NOTIFICATION_CAMPAIGN_AUDIENCE_VALUES = 25;

/** Length caps for admin-authored copy, matched by the API DTO. */
export const MAX_NOTIFICATION_CAMPAIGN_NAME_LENGTH = 120;
export const MAX_NOTIFICATION_CAMPAIGN_TITLE_LENGTH = 120;
export const MAX_NOTIFICATION_CAMPAIGN_BODY_LENGTH = 400;

/**
 * Dry-run result: how many members the audience currently resolves to.
 *
 * Required before a send is enabled. The count must be reproducible by an
 * independent query — that comparison is the gate on turning campaigns on at
 * all.
 */
export type NotificationCampaignAudiencePreview = {
  recipient_count: number;
  /** Of those recipients, how many have push actually enabled and reachable. */
  reachable_count: number;
  /**
   * Of those recipients, how many have a verified email and `email_enabled`.
   * Advisory, like `reachable_count` — the send gate remains `recipient_count`.
   */
  email_reachable_count: number;
  /**
   * Of those recipients, how many would get a "GoGoCash updates" item. Equal to
   * `recipient_count` for service updates (no opt-in needed). For a preview
   * with `category: "promotional"` it follows the promotional consent mode.
   */
  inbox_reachable_count?: number;
  /** Present only when the operator asked to list emails (paginated). */
  emails?: NotificationCampaignEmailRow[];
  emails_next_cursor?: string | null;
};

/** One deliverable member email in a campaign preview or the Emails hub list. */
export type NotificationCampaignEmailRow = {
  id: string;
  email: string;
  market?: string;
  country?: string;
  membership_tier?: string;
};

export type AdminEmailMemberListResponse = {
  members: NotificationCampaignEmailRow[];
  pagination: {
    page: number;
    limit: number;
    total: number;
  };
};

/** One locale's rendered sample words (#4262 / BE-21). */
export type AdminEmailCatalogWords = {
  /** Locale the copy actually resolved in (`"en"` in the Thai slot = missing translation). */
  locale: string;
  subject: string;
  lines: string[];
  push: { title: string; body: string };
};

export type AdminEmailCatalogEvent = {
  key: string;
  label: string;
  category: string;
  channels: string[];
  always_send: boolean;
  /**
   * #5723: true when code in the API sends this event today. False means the
   * event and its words exist but nothing fires it yet (`cashback.confirmed`),
   * so the admin reads "Not sent yet".
   */
  sent_by_code: boolean;
  /**
   * #4262: sample words from `renderNotificationCopy` (never member data).
   * #5723 added Vietnamese.
   */
  words: {
    en: AdminEmailCatalogWords;
    th: AdminEmailCatalogWords;
    vi: AdminEmailCatalogWords;
  };
};

/** #5723: who receives an email that is not a member notification event. */
export type AdminEmailSystemAudience = "member" | "admin";

/**
 * #5723: one email the API sends outside the member notification events and
 * the ops alerts: verification and claim codes, campaign email, the personal data
 * export, the closed-beta invite, and the admin invite and password reset.
 */
export type AdminEmailSystemEmail = {
  key: string;
  label: string;
  audience: AdminEmailSystemAudience;
  /** One sentence: what makes the API send it. */
  when: string;
  /** The languages the sending code can write it in today. */
  languages: UserLocale[];
  /** True when code in the API sends it today. */
  sent_by_code: boolean;
};

export type AdminEmailCatalogResponse = {
  events: AdminEmailCatalogEvent[];
  /** #5723: every other email the API sends, in a fixed order. */
  system_emails: AdminEmailSystemEmail[];
  /** #5723: how many kinds of ops alert email exist; Alert routing lists them. */
  ops_alert_count: number;
};

export type AdminOpsRoutingEvent = {
  key: string;
  roles: string[];
};

export type AdminOpsRoutingAdminEmail = {
  email: string;
  role: string;
};

export type AdminOpsRoutingResponse = {
  /** True when OPS_ALERT_EMAIL is a usable address. The address is never returned. */
  shared_mailbox_configured: boolean;
  events: AdminOpsRoutingEvent[];
  admin_emails: AdminOpsRoutingAdminEmail[];
};

/* ------------------------------------------------------------------------ */
/* Member feed: "GoGoCash updates" (`/notifications/updates`)               */
/* ------------------------------------------------------------------------ */

/** `active` shows the button; `expired` is dimmed with no button. */
export type CampaignUpdateState = "active" | "expired";

/**
 * One update in a member's feed. Copy is already resolved to the requested
 * locale (whole-message English fallback) and the button path has been
 * re-checked against `CAMPAIGN_CTA_PATH_PREFIXES`.
 */
export type CampaignUpdateItem = {
  /** The campaign id. Also the `focus` value in `/wallet/updates?focus=<id>`. */
  id: string;
  category: CampaignCategory;
  title: string;
  body: string;
  /** Null when there is no button, the path failed the allowlist, or it expired. */
  cta: { label: string; path: string } | null;
  /** ISO-8601 UTC: when this member's item was delivered. */
  sent_at: string;
  /** ISO-8601 UTC, or null when the update does not expire. */
  expires_at: string | null;
  state: CampaignUpdateState;
  unread: boolean;
};

/** `GET /notifications/updates`. Newest first. */
export type CampaignUpdatesListResponse = {
  items: CampaignUpdateItem[];
  /** Opaque cursor for the next (older) page, or null at the end. */
  next_cursor: string | null;
};

/** `GET /notifications/updates/summary`, served with an `ETag`. */
export type CampaignUpdatesSummary = {
  /** 0 to `CAMPAIGN_UPDATES_UNREAD_CAP`. */
  unread_count: number;
  has_more_unread: boolean;
  latest: { id: string; title: string; sent_at: string } | null;
};

/** Body of `POST /notifications/updates/read`. Idempotent and monotonic. */
export type CampaignUpdatesReadRequest = {
  /** ISO-8601: the newest `sent_at` the member has seen. */
  through_sent_at: string;
};
