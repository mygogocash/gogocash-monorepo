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

export type NotificationCampaignScheduleReviewReason =
  "audience_drift" | "missing_approval" | "scheduler_error";

/** Title and body for one locale. Both are already display-ready strings. */
export type NotificationCampaignCopy = {
  title: string;
  body: string;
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
 */
export const NOTIFICATION_CAMPAIGN_CHANNELS = ["push", "email"] as const;

export type NotificationCampaignChannel =
  (typeof NOTIFICATION_CAMPAIGN_CHANNELS)[number];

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
  scheduled_at?: string | null;
  /**
   * Required when `scheduled_at` is set: the fresh preview count the operator
   * approved. The scheduler refuses any drift.
   */
  expected_recipient_count?: number;
};

export type NotificationCampaignListResponse = {
  campaigns: NotificationCampaign[];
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

export type AdminEmailCatalogEvent = {
  key: string;
  label: string;
  category: string;
  channels: string[];
  always_send: boolean;
};

export type AdminEmailCatalogResponse = {
  events: AdminEmailCatalogEvent[];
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
