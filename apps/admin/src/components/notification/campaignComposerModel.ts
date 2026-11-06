/**
 * Pure state for the notification campaign composer: the editable draft, how
 * it maps to the API body, the "GoGoCash updates" (in-app) rules the composer
 * mirrors before a save, and staff copy for every API error code.
 *
 * The API is the authority for every rule here. The composer mirrors them only
 * so an operator sees a problem while typing instead of after a round trip;
 * nothing in this file is stricter than `campaignUpdateFieldsError` in
 * `apps/api/src/notification-campaign/campaign-inbox-rules.ts`.
 */

import {
  CAMPAIGN_CTA_PATH_PREFIXES,
  CAMPAIGN_EXPIRY_MAX_DAYS,
  CAMPAIGN_RETRACT_REASON_MAX,
  NOTIFICATION_CAMPAIGN_CHANNELS,
  campaignCopyHasClaimToken,
  isCampaignCtaPathAllowed,
  type CampaignCategory,
  type NotificationCampaign,
  type NotificationCampaignAudience,
  type NotificationCampaignChannel,
  type NotificationCampaignCopy,
  type NotificationCampaignErrorCode,
  type NotificationCampaignInput,
  type NotificationCampaignScheduleReviewReason,
} from "@gogocash/contracts";

import { getApiErrorMessage } from "@/lib/getApiErrorMessage";
import { readNotificationCampaignError } from "@/lib/notificationCampaignApi";

export type ChannelSet = Record<NotificationCampaignChannel, boolean>;

export type Draft = {
  name: string;
  titleEn: string;
  bodyEn: string;
  ctaEn: string;
  titleTh: string;
  bodyTh: string;
  ctaTh: string;
  titleVi: string;
  bodyVi: string;
  ctaVi: string;
  countries: string;
  tiers: string;
  path: string;
  /** Browser-local `YYYY-MM-DDTHH:mm`, as the schedule picker has always used. */
  scheduledAt: string;
  channels: ChannelSet;
  /** In-app only. "" until the operator picks one. */
  category: CampaignCategory | "";
  /** In-app only. Asia/Bangkok wall-clock `YYYY-MM-DDTHH:mm`, or "". */
  expiresAt: string;
};

export const EMPTY_DRAFT: Draft = {
  name: "",
  titleEn: "",
  bodyEn: "",
  ctaEn: "",
  titleTh: "",
  bodyTh: "",
  ctaTh: "",
  titleVi: "",
  bodyVi: "",
  ctaVi: "",
  countries: "",
  tiers: "",
  path: "",
  scheduledAt: "",
  channels: { push: true, email: false, inbox: false },
  category: "",
  expiresAt: "",
};

/* ------------------------------------------------------------------------ */
/* Asia/Bangkok time                                                         */
/* ------------------------------------------------------------------------ */

/** Thailand has no daylight saving, so ICT is always UTC+7. */
const ICT_OFFSET_MS = 7 * 60 * 60_000;
const DAY_MS = 24 * 60 * 60_000;
const ICT_INPUT = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/;

/**
 * Reads a picker value (`YYYY-MM-DDTHH:mm`) as Asia/Bangkok wall-clock time
 * and returns the UTC ISO instant, or null when it is not a real date and
 * time. The browser's own time zone plays no part.
 */
export function ictInputToIso(value: string): string | null {
  const match = ICT_INPUT.exec(value.trim());
  if (!match) return null;
  const [year, month, day, hour, minute] = match.slice(1).map(Number) as [
    number,
    number,
    number,
    number,
    number,
  ];
  const wallClock = Date.UTC(year, month - 1, day, hour, minute);
  const check = new Date(wallClock);
  if (
    check.getUTCFullYear() !== year ||
    check.getUTCMonth() !== month - 1 ||
    check.getUTCDate() !== day ||
    check.getUTCHours() !== hour ||
    check.getUTCMinutes() !== minute
  ) {
    return null;
  }
  return new Date(wallClock - ICT_OFFSET_MS).toISOString();
}

/** A stored instant as an ICT picker value, or "" when it is not a date. */
export function isoToIctInput(iso: string): string {
  const time = Date.parse(iso);
  if (Number.isNaN(time)) return "";
  return new Date(time + ICT_OFFSET_MS).toISOString().slice(0, 16);
}

/** `dd/mm/yyyy, HH:mm ICT`, matching the admin picker display. */
export function formatIct(iso: string | null | undefined): string {
  if (!iso) return "";
  const local = isoToIctInput(iso);
  if (!local) return "";
  const [date = "", time = ""] = local.split("T");
  const [year, month, day] = date.split("-");
  return `${day}/${month}/${year}, ${time} ICT`;
}

/* ------------------------------------------------------------------------ */
/* Button destination                                                        */
/* ------------------------------------------------------------------------ */

export type CtaPrefix = (typeof CAMPAIGN_CTA_PATH_PREFIXES)[number];

/**
 * Operator-facing names for each allowlisted destination. A `Record` over the
 * contract's prefixes, so a prefix added to the contract fails the admin
 * typecheck until it has a label here.
 */
export const CTA_DESTINATIONS: Record<
  CtaPrefix,
  { label: string; restHint: string }
> = {
  "/shop/": {
    label: "A shop page (/shop/…)",
    restHint: "Required: the shop id or slug, e.g. lazada",
  },
  "/brand": {
    label: "Brands (/brand)",
    restHint: "Optional, starting with / or ?, e.g. ?id=…",
  },
  "/quest": {
    label: "Quests (/quest)",
    restHint: "Optional, starting with / or ?",
  },
  "/coupons": {
    label: "Coupons (/coupons)",
    restHint: "Optional, starting with / or ?",
  },
  "/wallet": {
    label: "Activity (/wallet)",
    restHint: "Optional: /updates, /support or ?tab=messages",
  },
  "/missing-orders": {
    label: "Missing orders (/missing-orders)",
    restHint: "Optional, starting with / or ?",
  },
};

const PREFIXES_LONGEST_FIRST = [...CAMPAIGN_CTA_PATH_PREFIXES].sort(
  (a, b) => b.length - a.length,
);

/**
 * The allowlisted destination a path starts with, and the rest of it. Null
 * when no destination matches (`/brandnew` is not `/brand`). Whether the whole
 * path is allowed is still `isCampaignCtaPathAllowed`'s call.
 */
export function splitCtaPath(
  path: string,
): { prefix: CtaPrefix; rest: string } | null {
  const value = path.trim();
  for (const prefix of PREFIXES_LONGEST_FIRST) {
    if (!value.startsWith(prefix)) continue;
    const rest = value.slice(prefix.length);
    if (
      prefix.endsWith("/") ||
      rest === "" ||
      rest.startsWith("/") ||
      rest.startsWith("?")
    ) {
      return { prefix, rest };
    }
  }
  return null;
}

/* ------------------------------------------------------------------------ */
/* Draft <-> API                                                             */
/* ------------------------------------------------------------------------ */

function csv(value: string): string[] {
  return value
    .split(",")
    .map((part) => part.trim())
    .filter(Boolean);
}

function channelSetOf(
  channels: NotificationCampaign["channels"] | undefined,
): ChannelSet {
  // Absent or empty is the legacy push-only default, exactly as the API reads it.
  const list = channels && channels.length > 0 ? channels : ["push"];
  return {
    push: list.includes("push"),
    email: list.includes("email"),
    inbox: list.includes("inbox"),
  };
}

function channelsOf(set: ChannelSet): NotificationCampaignChannel[] {
  return NOTIFICATION_CAMPAIGN_CHANNELS.filter((channel) => set[channel]);
}

/** "push", "push and email", "push, email and in-app update". */
export function channelsLabel(set: ChannelSet): string {
  const names = channelsOf(set).map((channel) =>
    channel === "inbox" ? "in-app update" : channel,
  );
  if (names.length <= 1) return names[0] ?? "";
  return `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}

export function draftFrom(campaign: NotificationCampaign): Draft {
  const copy = campaign.copy ?? {};
  return {
    name: campaign.name,
    titleEn: copy.en?.title ?? "",
    bodyEn: copy.en?.body ?? "",
    ctaEn: copy.en?.cta_label ?? "",
    titleTh: copy.th?.title ?? "",
    bodyTh: copy.th?.body ?? "",
    ctaTh: copy.th?.cta_label ?? "",
    titleVi: copy.vi?.title ?? "",
    bodyVi: copy.vi?.body ?? "",
    ctaVi: copy.vi?.cta_label ?? "",
    countries: (campaign.audience.countries ?? []).join(", "),
    tiers: (campaign.audience.membership_tiers ?? []).join(", "),
    path: campaign.path ?? "",
    scheduledAt: campaign.scheduled_at?.slice(0, 16) ?? "",
    channels: channelSetOf(campaign.channels),
    category: campaign.category ?? "",
    expiresAt: campaign.expires_at ? isoToIctInput(campaign.expires_at) : "",
  };
}

export function audienceOf(draft: Draft): NotificationCampaignAudience {
  return {
    countries: csv(draft.countries),
    membership_tiers: csv(draft.tiers),
  };
}

/**
 * The API body for this draft.
 *
 * Category, end date and button labels are in-app fields: they are sent only
 * while In-app is ticked, so unticking In-app can never leave a hidden
 * promotional category (and its lock) on a push campaign. A Thai or Vietnamese
 * entry is sent only with both a title and a body, as before.
 */
export function inputOf(
  draft: Draft,
  expectedRecipientCount?: number,
): NotificationCampaignInput {
  const inbox = draft.channels.inbox;
  const entry = (
    title: string,
    body: string,
    cta: string,
  ): NotificationCampaignCopy => {
    const label = inbox ? cta.trim() : "";
    return {
      title: title.trim(),
      body: body.trim(),
      ...(label ? { cta_label: label } : {}),
    };
  };
  const optional = (title: string, body: string, cta: string) =>
    title.trim() && body.trim() ? entry(title, body, cta) : undefined;

  const th = optional(draft.titleTh, draft.bodyTh, draft.ctaTh);
  const vi = optional(draft.titleVi, draft.bodyVi, draft.ctaVi);
  const expiresAt = inbox ? ictInputToIso(draft.expiresAt) : null;

  return {
    name: draft.name.trim(),
    copy: {
      en: entry(draft.titleEn, draft.bodyEn, draft.ctaEn),
      ...(th ? { th } : {}),
      ...(vi ? { vi } : {}),
    },
    audience: audienceOf(draft),
    channels: channelsOf(draft.channels),
    ...(draft.path.trim() ? { path: draft.path.trim() } : {}),
    ...(inbox && draft.category ? { category: draft.category } : {}),
    ...(expiresAt ? { expires_at: expiresAt } : {}),
    scheduled_at: draft.scheduledAt
      ? new Date(draft.scheduledAt).toISOString()
      : null,
    ...(draft.scheduledAt && expectedRecipientCount !== undefined
      ? { expected_recipient_count: expectedRecipientCount }
      : {}),
  };
}

/**
 * Identity of what a save would persist, schedule excluded. Built from
 * `inputOf`, so a hidden in-app field or trailing whitespace does not make a
 * saved campaign look edited.
 */
export function persistedDraftKey(draft: Draft): string {
  return JSON.stringify(inputOf({ ...draft, scheduledAt: "" }));
}

/* ------------------------------------------------------------------------ */
/* Staff copy for API error codes                                            */
/* ------------------------------------------------------------------------ */

/**
 * Staff copy for every contract error code, each with a next step. A `Record`
 * over the contract list, so a new code fails the typecheck until it has copy.
 * The member-feed codes never come from the admin routes but are named so the
 * map stays total.
 */
const CAMPAIGN_ERROR_COPY: Record<NotificationCampaignErrorCode, string> = {
  CATEGORY_REQUIRED: "Choose Service or Promotional for an in-app update.",
  EXPIRY_REQUIRED: "A promotional update needs an end date.",
  EXPIRY_OUT_OF_RANGE: `The end date must be after the send starts and at most ${CAMPAIGN_EXPIRY_MAX_DAYS} days later.`,
  CTA_PATH_REQUIRED:
    "A button label needs a destination. Pick one, or remove the label.",
  CTA_PATH_NOT_ALLOWED:
    "That destination is not allowed for in-app updates. Pick one from the list.",
  CTA_LABEL_REQUIRED:
    "Add a button label in every language the update is written in.",
  CAMPAIGN_SENDING_DISABLED:
    "Campaign sending was switched off on this environment, so this send did not start. Engineering turns it back on; see Feature status for the current state.",
  CAMPAIGN_INDEXES_NOT_READY:
    "The campaign indexes are not ready on this environment, so this send did not start. Ask engineering to check them before you send again.",
  CAMPAIGN_INBOX_DISABLED:
    "In-app updates are switched off on this environment, so nothing was sent. Untick In-app to send by push or email only, or keep the draft until in-app updates are switched on.",
  PROMO_UPDATES_LOCKED:
    "Promotional updates are locked until the legal review is complete, so nothing was sent. Switch the category to Service, or keep the draft.",
  APPROVAL_REQUIRED:
    "A second admin must approve this campaign's current content before it can be sent. Saving an edit clears an approval.",
  APPROVAL_NOT_ALLOWED:
    "Only a draft, scheduled or review-required campaign can be approved.",
  SELF_APPROVAL_FORBIDDEN:
    "You wrote or last edited this campaign, so another admin must approve it.",
  RETRACT_NOT_ALLOWED:
    "Only a sent campaign can be retracted. A campaign still sending is stopped with Cancel, which also hides it from members.",
  RETRACT_REASON_REQUIRED: `Give a reason of 1 to ${CAMPAIGN_RETRACT_REASON_MAX} characters.`,
  CAMPAIGN_CHANGED:
    "This campaign changed since you opened it. It has been reloaded; check it and try again.",
  UPDATES_DISABLED: "In-app updates are switched off on this environment.",
  UPDATE_NOT_FOUND: "That update was not found. Reload and try again.",
  INVALID_CURSOR: "The list position was not valid. Reload and try again.",
};

/**
 * What to tell the operator about a failed campaign request: the mapped copy
 * for a known `code`, otherwise the API's own message (`getApiErrorMessage`),
 * never a generic "something went wrong" when the API gave a reason.
 */
export function describeCampaignError(error: unknown): {
  message: string;
  code: NotificationCampaignErrorCode | null;
  status: number | null;
} {
  const { status, code } = readNotificationCampaignError(error);
  return {
    message: code ? CAMPAIGN_ERROR_COPY[code] : getApiErrorMessage(error),
    code,
    status,
  };
}

/** A `CAMPAIGN_CHANGED` refusal once the composer has re-opened the newer save. */
export const CAMPAIGN_REOPENED_COPY = CAMPAIGN_ERROR_COPY.CAMPAIGN_CHANGED;

/**
 * An API from before #5413 has no `expected_updated_at` on the send, and its
 * global pipe (`forbidNonWhitelisted`) answers 400 with exactly this, before
 * the handler runs. It is seen only while the admin is deployed ahead of the
 * API.
 */
const OLDER_API_SEND_REFUSAL = "property expected_updated_at should not exist";

/**
 * Plain words for an older API's refusal of the send's version, or null for
 * any other answer: a 400 whose words, as Nest joins them, include
 * `OLDER_API_SEND_REFUSAL`. Nothing was sent. Page 50 and the classic
 * composer both say it this way (#5265).
 */
export function olderApiSendWords(error: unknown): string | null {
  const { status } = readNotificationCampaignError(error);
  return status === 400 &&
    getApiErrorMessage(error, "").split(", ").includes(OLDER_API_SEND_REFUSAL)
    ? "The server is older than this page, so this send did not start. Try again after the update."
    : null;
}

/**
 * What to tell the operator about a refused send (#5265): as
 * `describeCampaignError`, except that a `CAMPAIGN_CHANGED` refusal shows the
 * server's own words (the API says which check failed: a save made since this
 * screen read the campaign, or another request that started the send first),
 * and an older API's refusal of the version says so in plain words.
 */
export function describeSendError(
  error: unknown,
): ReturnType<typeof describeCampaignError> {
  const described = describeCampaignError(error);
  if (described.code === "CAMPAIGN_CHANGED") {
    return {
      ...described,
      message: getApiErrorMessage(error, described.message),
    };
  }
  const older = olderApiSendWords(error);
  if (older) return { ...described, message: older };
  return described;
}

/* ------------------------------------------------------------------------ */
/* In-app rules mirrored before a save                                       */
/* ------------------------------------------------------------------------ */

function hasText(value: string | undefined): boolean {
  return typeof value === "string" && value.trim().length > 0;
}

/**
 * Problems that would make a save fail, in the API's own words. An empty list
 * means the save may go. `now` is the send start the API assumes for a save
 * without a schedule.
 */
export function draftIssues(draft: Draft, now: Date): string[] {
  const issues: string[] = [];
  if (channelsOf(draft.channels).length === 0) {
    issues.push("Pick at least one channel.");
  }
  if (!draft.channels.inbox) return issues;

  if (!draft.category) issues.push(CAMPAIGN_ERROR_COPY.CATEGORY_REQUIRED);

  const rawExpiry = draft.expiresAt.trim();
  const expiresAt = rawExpiry ? ictInputToIso(rawExpiry) : null;
  if (rawExpiry && !expiresAt) {
    issues.push("The end date is not a valid date and time.");
  }
  if (draft.category === "promotional" && !rawExpiry) {
    issues.push(CAMPAIGN_ERROR_COPY.EXPIRY_REQUIRED);
  }
  if (expiresAt) {
    const time = Date.parse(expiresAt);
    const start = now.getTime();
    if (time <= start || time > start + CAMPAIGN_EXPIRY_MAX_DAYS * DAY_MS) {
      issues.push(CAMPAIGN_ERROR_COPY.EXPIRY_OUT_OF_RANGE);
    }
  }

  const path = draft.path.trim();
  const entries = Object.values(
    inputOf({ ...draft, scheduledAt: "" }).copy,
  ).filter((entry): entry is NotificationCampaignCopy => Boolean(entry));
  if (entries.some((entry) => hasText(entry.cta_label)) && !path) {
    issues.push(CAMPAIGN_ERROR_COPY.CTA_PATH_REQUIRED);
  }
  if (path && !isCampaignCtaPathAllowed(path)) {
    issues.push(CAMPAIGN_ERROR_COPY.CTA_PATH_NOT_ALLOWED);
  } else if (path && !entries.every((entry) => hasText(entry.cta_label))) {
    issues.push(CAMPAIGN_ERROR_COPY.CTA_LABEL_REQUIRED);
  }
  return issues;
}

/* ------------------------------------------------------------------------ */
/* Claims checklist and approval                                             */
/* ------------------------------------------------------------------------ */

export type ChecklistItem = {
  id: "claim" | "up_to" | "promotional" | "shop_rate";
  tone: "ok" | "attention";
  text: string;
};

/**
 * The claims checklist shown with an in-app update (plan §9 truthfulness
 * rules). Computed from the copy the save would send, so it never disagrees
 * with the approval rule the API applies.
 */
export function claimChecklist(draft: Draft): ChecklistItem[] {
  const copy = inputOf({ ...draft, scheduledAt: "" }).copy;
  const texts = Object.values(copy).flatMap((entry) =>
    entry ? [entry.title, entry.body, entry.cta_label ?? ""] : [],
  );
  const items: ChecklistItem[] = [
    campaignCopyHasClaimToken(copy)
      ? {
          id: "claim",
          tone: "attention",
          text: "Makes a claim (a number, %, ฿/THB/บาท or “up to”), so an admin other than the author and the last editor must approve it before it is sent.",
        }
      : {
          id: "claim",
          tone: "ok",
          text: "No numbers, %, currency or “up to” in the copy.",
        },
  ];
  if (texts.some((text) => /up to/i.test(text))) {
    items.push({
      id: "up_to",
      tone: "attention",
      text: "“Up to” is flagged: members read it as the rate they will get. Customer rates are shown compact (2.02%), never “Up to 2.02%”.",
    });
  }
  if (draft.category === "promotional") {
    items.push({
      id: "promotional",
      tone: "attention",
      text: "Promotional: needs an end date and a second admin’s approval, and stays locked until the legal review is complete.",
    });
  }
  if (splitCtaPath(draft.path)?.prefix === "/shop/") {
    items.push({
      id: "shop_rate",
      tone: "ok",
      text: "The button opens the live shop page, so members see today’s rate there. Do not quote a rate that page will not show.",
    });
  }
  return items;
}

/**
 * Whether a send needs a second admin's approval. The API's
 * `approval_required` wins; an older API without it falls back to the same
 * rule (promotional, or in-app copy with a claim token).
 */
export function needsApproval(campaign: NotificationCampaign): boolean {
  if (typeof campaign.approval_required === "boolean") {
    return campaign.approval_required;
  }
  if (campaign.category === "promotional") return true;
  return (
    (campaign.channels ?? []).includes("inbox") &&
    campaignCopyHasClaimToken(campaign.copy)
  );
}

/* ------------------------------------------------------------------------ */
/* Parked schedules                                                          */
/* ------------------------------------------------------------------------ */

const SCHEDULE_REVIEW_COPY: Record<
  Exclude<NotificationCampaignScheduleReviewReason, "audience_drift">,
  string
> = {
  missing_approval:
    "The scheduled send was blocked. Check the recipient count and save the schedule again before it can run.",
  scheduler_error:
    "The scheduled send hit an error and did not run. Check the recipient count, then save a new schedule or send manually.",
  inbox_disabled:
    "The scheduled send was held: In-app updates are switched off on this environment. Untick In-app, or wait until in-app updates are switched on, then save a new schedule or send manually.",
  promo_locked:
    "The scheduled send was held: Promotional updates are locked until the legal review is complete. Switch the category to Service, or keep the draft.",
  approval_required:
    "The scheduled send was held: it needs a second admin’s approval of its current content. Save a new schedule, then have another admin approve it before it is due (saving clears an approval).",
  update_invalid:
    "The scheduled send was held: its in-app fields are no longer valid, for example the end date has passed. Fix them and save again.",
};

/** Why a due schedule was parked, with the next step. */
export function scheduleReviewCopy(
  campaign: Pick<
    NotificationCampaign,
    | "schedule_review_reason"
    | "scheduled_recipient_count"
    | "schedule_actual_recipient_count"
  >,
): string {
  const reason = campaign.schedule_review_reason;
  if (reason === "audience_drift") {
    return `The scheduled audience changed from ${campaign.scheduled_recipient_count ?? 0} to ${campaign.schedule_actual_recipient_count ?? 0} members. Check the count and save a new schedule or send manually.`;
  }
  return reason
    ? SCHEDULE_REVIEW_COPY[reason]
    : SCHEDULE_REVIEW_COPY.missing_approval;
}
