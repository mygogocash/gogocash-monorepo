import {
  NOTIFICATION_CAMPAIGN_CHANNELS,
  type CampaignCategory,
  type NotificationCampaign,
  type NotificationCampaignAudience,
  type NotificationCampaignChannel,
  type NotificationCampaignCopy,
  type NotificationCampaignInput,
  type NotificationCampaignStatus,
} from "@gogocash/contracts";

import {
  ictInputToIso,
  isoToIctInput,
  olderApiSendWords,
} from "@/components/notification/campaignComposerModel";
import { getApiErrorMessage } from "@/lib/getApiErrorMessage";
import { marketDisplayName } from "@/lib/marketFilter";
import { readNotificationCampaignError } from "@/lib/notificationCampaignApi";
import {
  isSuperadminApiRole,
  meetsApiRoleFloor,
  type Permission,
} from "@/lib/rbac";

import { EMPTY_VALUE } from "../format";
import type { BilingualBox, BilingualValue } from "../ui/BilingualFields";
import type { ChartColor, SummaryType } from "../ui/SummaryFrames";
import type { StatusTone } from "../ui/statusTones";

/**
 * Campaigns and email, redesign page 50 (#4239): the pure rules the page
 * draws from. The API decides every one of them; the page mirrors them only
 * so an admin is never offered a control the server would refuse.
 */

/** Statuses a save, a send and an approval may start from (notification-campaign.service.ts). */
const EDITABLE: readonly NotificationCampaignStatus[] = [
  "draft",
  "scheduled",
  "review_required",
];
/** Statuses a cancel may act on, a running send included. */
const CANCELLABLE: readonly NotificationCampaignStatus[] = [
  ...EDITABLE,
  "sending",
];

/** The API lists the newest 200 campaigns in a market. */
export const CAMPAIGN_LIST_CAP = 200;

const NUMBER = new Intl.NumberFormat("en-US");

/** The server's words for a refusal or a failed read, as they came. */
export function serverWords(error: unknown): string {
  return getApiErrorMessage(error, "The server did not answer.");
}

/**
 * True when a failed write got the server's own answer, so nothing was
 * written and its words say why: an answer that carries one of the API's
 * contract codes, at any status (`readNotificationCampaignError`), such as the
 * send's 503s `CAMPAIGN_INBOX_DISABLED`, `CAMPAIGN_SENDING_DISABLED` and
 * `CAMPAIGN_INDEXES_NOT_READY` (#5265), or any 4xx. On send, approve and
 * cancel every coded answer comes from a gate or a version that did not
 * match, before any write; on a save, from the field rules, before the write.
 * Anything else is no clear answer, so the write may have landed: an uncoded
 * 5xx (it can come after the write), an edge page, a timeout or no answer at
 * all (the page checklist's rule 9).
 */
export function isWriteRefused(error: unknown): boolean {
  const { status, code } = readNotificationCampaignError(error);
  return code !== null || (status !== null && status >= 400 && status < 500);
}

/**
 * What the panel says for a refusal (`isWriteRefused`): the server's words, except
 * an older API's 400 for the send's version, which says in plain words that
 * this send did not start (#5265). Approve has carried its version since
 * 18 Oct 2026 (c1c92403c), so every API in service takes it there, and a
 * cancel sends no body: their words stay as they came.
 */
export function writeRefusalWords(
  kind: "approve" | "send" | "cancel",
  error: unknown,
): string {
  return (
    (kind === "send" ? olderApiSendWords(error) : null) ?? serverWords(error)
  );
}

/**
 * A save with no clear answer may have landed (#5265). A new campaign saved
 * again would be a second campaign, so the line says so; the list beside the
 * panel is read again.
 */
export function unconfirmedSaveLine(name: string, isNew: boolean): string {
  const lead = "We could not confirm the result, so";
  return isNew
    ? `${lead} ${name} may have been saved. The list is read again: check it for ${name} before you save again, or it may be saved twice.`
    : `${lead} your changes to ${name} may have been saved. The list is read again: open it to check them before you save again.`;
}

/** A write on one campaign with no clear answer may have landed: the panel says so. */
export function unconfirmedLine(
  kind: "approve" | "send" | "cancel",
  name: string,
): string {
  const lead = "We could not confirm the result, so";
  if (kind === "approve") {
    return `${lead} your approval of ${name} may have been saved. The list is read again: check the Second admin section before you approve it again.`;
  }
  if (kind === "send") {
    return `${lead} ${name} may have started sending. The list is read again: check its status before you send it again.`;
  }
  return `${lead} ${name} may have been cancelled. The list is read again: check its status before you cancel it again.`;
}

/** "1 member", "1,420 members". */
export function membersLine(count: number): string {
  return `${NUMBER.format(count)} ${count === 1 ? "member" : "members"}`;
}

/* ---------- Bangkok time (UTC+7, no daylight saving) ---------- */

/** `dd/mm/yyyy` and `hh:mm` in Bangkok, or null. */
export function bangkokParts(
  iso: string | null | undefined,
): { date: string; time: string } | null {
  if (!iso) return null;
  const local = isoToIctInput(iso);
  if (!local) return null;
  const [date = "", time = ""] = local.split("T");
  const [year, month, day] = date.split("-");
  return { date: `${day}/${month}/${year}`, time };
}

/** `20/11/2026 · 10:00` in Bangkok, or the kit's empty value. */
export function bangkokLine(iso: string | null | undefined): string {
  const parts = bangkokParts(iso);
  return parts ? `${parts.date} · ${parts.time}` : EMPTY_VALUE;
}

/**
 * A campaign's card heading below 768px (#5707): its name and when it was
 * made, in Bangkok, so two campaigns with one name read apart. A legacy row
 * with no creation time is told apart by its ID. It also names the card's
 * action group and More details.
 */
export function campaignCardTitle(
  campaign: Pick<NotificationCampaign, "id" | "name" | "created_at">,
): string {
  const name = campaign.name.trim() || "with no name";
  const created = bangkokParts(campaign.created_at);
  return created
    ? `Campaign ${name}, created ${created.date} · ${created.time}`
    : `Campaign ${name}, ID ${campaign.id}`;
}

function sameBangkokMonth(
  iso: string | null | undefined,
  nowMs: number,
): boolean {
  if (!iso) return false;
  const month = isoToIctInput(iso).slice(0, 7);
  return (
    month !== "" &&
    month === isoToIctInput(new Date(nowMs).toISOString()).slice(0, 7)
  );
}

/* ---------- The second admin (D5): the API's answer per campaign ---------- */

/** True only while the API says this campaign needs a second admin and none has approved it. */
export function isWaitingForSecondAdmin(
  campaign: NotificationCampaign,
): boolean {
  return (
    campaign.approval_required === true &&
    !campaign.approved_by &&
    EDITABLE.includes(campaign.status)
  );
}

/** The writer is `created_by`; the API refuses the last editor (`updated_by`) as well. */
export function isWriterOrLastEditor(
  campaign: NotificationCampaign,
  adminId: string | null,
): boolean {
  return (
    adminId !== null &&
    (campaign.created_by === adminId || campaign.updated_by === adminId)
  );
}

/* ---------- Who may do what ---------- */

export type Viewer = {
  /** `session.user.id`, the signed-in admin's `_id`; null when unknown. */
  id: string | null;
  apiRole: string | undefined;
  can: (permission: Permission) => boolean;
  /** False for a country team: the API refuses every campaign write. */
  canMutateGlobal: boolean;
};

/** New campaign, Edit, Count, Send and Cancel: @Roles('support') + notification:manage, head office. */
export function canWriteCampaigns(viewer: Viewer): boolean {
  return (
    viewer.canMutateGlobal &&
    meetsApiRoleFloor(viewer.apiRole, "support", () =>
      viewer.can("notification:manage"),
    )
  );
}

/** Approve: @Roles('approver') + notification:approve, head office. */
function canApproveCampaigns(viewer: Viewer): boolean {
  return (
    viewer.canMutateGlobal &&
    meetsApiRoleFloor(viewer.apiRole, "approver", () =>
      viewer.can("notification:approve"),
    )
  );
}

/** Approve is drawn only when every part holds. An unknown admin never sees it. */
export function mayApprove(
  campaign: NotificationCampaign,
  viewer: Viewer,
): boolean {
  return (
    viewer.id !== null &&
    isWaitingForSecondAdmin(campaign) &&
    !isWriterOrLastEditor(campaign, viewer.id) &&
    canApproveCampaigns(viewer)
  );
}

export function mayEdit(
  campaign: NotificationCampaign,
  viewer: Viewer,
): boolean {
  return canWriteCampaigns(viewer) && EDITABLE.includes(campaign.status);
}

export function mayCancel(
  campaign: NotificationCampaign,
  viewer: Viewer,
): boolean {
  return canWriteCampaigns(viewer) && CANCELLABLE.includes(campaign.status);
}

/** `hidden`: no Send at all. `off`: drawn but off, the environment cannot send (1D). */
export function maySend(
  campaign: NotificationCampaign,
  viewer: Viewer,
  sendingEnabled: boolean,
): "hidden" | "off" | "on" {
  if (
    !canWriteCampaigns(viewer) ||
    !EDITABLE.includes(campaign.status) ||
    isWaitingForSecondAdmin(campaign)
  ) {
    return "hidden";
  }
  return sendingEnabled ? "on" : "off";
}

/**
 * True while the API says In-app is off and the campaign goes by In-app: the
 * API would refuse its send (503 `CAMPAIGN_INBOX_DISABLED`), so Send now waits
 * and says why (#5265). The page learns In-app's state from the campaign list
 * (`inbox_enabled`), read on every visit and again after every write. A
 * campaign with no channels saved goes by push.
 */
export function inAppHoldsSend(
  campaign: NotificationCampaign,
  inboxEnabled: boolean,
): boolean {
  return !inboxEnabled && (campaign.channels ?? []).includes("inbox");
}

/**
 * True while the API says Promotional is locked (`promo_updates_enabled`) and
 * the campaign is promotional: the API refuses its send (409
 * `PROMO_UPDATES_LOCKED`), reading the category whatever the channels, so
 * Send now waits and says why (#5265). Read from the same list as
 * `inAppHoldsSend`.
 */
export function promoHoldsSend(
  campaign: NotificationCampaign,
  promoUpdatesEnabled: boolean,
): boolean {
  return !promoUpdatesEnabled && campaign.category === "promotional";
}

/* ---------- Status in words, the frames and the filters ---------- */

export const STATUS_FILTER_OPTIONS = [
  { value: "all", label: "All statuses" },
  { value: "waiting", label: "Waiting for a second admin" },
  { value: "approved", label: "Approved" },
  { value: "draft", label: "Draft" },
  { value: "scheduled", label: "Scheduled" },
  { value: "review_required", label: "Needs review" },
  { value: "sending", label: "Sending" },
  { value: "sent", label: "Sent" },
  { value: "cancelled", label: "Cancelled" },
] as const;

export type StatusFilter = (typeof STATUS_FILTER_OPTIONS)[number]["value"];
type StatusKey = Exclude<StatusFilter, "all">;

const STATUS_TONES: Record<StatusKey, StatusTone> = {
  waiting: "warning",
  approved: "positive",
  draft: "neutral",
  scheduled: "info",
  review_required: "review",
  sending: "info",
  sent: "positive",
  cancelled: "neutral",
};

export function isStatusFilter(value: string): value is StatusFilter {
  return STATUS_FILTER_OPTIONS.some((option) => option.value === value);
}

function statusKey(campaign: NotificationCampaign): StatusKey {
  if (isWaitingForSecondAdmin(campaign)) return "waiting";
  if (campaign.status === "draft" && campaign.approved_by) return "approved";
  return campaign.status;
}

/** The pill: the state in words on its tone. */
export function campaignPill(campaign: NotificationCampaign): {
  label: string;
  tone: StatusTone;
} {
  const key = statusKey(campaign);
  const label =
    STATUS_FILTER_OPTIONS.find((option) => option.value === key)?.label ?? key;
  return { label, tone: STATUS_TONES[key] };
}

const FRAME_KEYS = ["drafts", "scheduled", "waiting", "sent-month"] as const;
export type CampaignFrameKey = (typeof FRAME_KEYS)[number];

export function isCampaignFrameKey(key: string): key is CampaignFrameKey {
  return (FRAME_KEYS as readonly string[]).includes(key);
}

const FRAME_TEXT: Record<
  CampaignFrameKey,
  { label: string; color: ChartColor; title: string }
> = {
  drafts: { label: "Drafts", color: "grey", title: "Show only drafts" },
  scheduled: {
    label: "Scheduled",
    color: "blue",
    title: "Show only scheduled campaigns",
  },
  waiting: {
    label: "Needs a second admin",
    color: "gold",
    title: "Show only campaigns that need a second admin",
  },
  "sent-month": {
    label: "Sent this month",
    color: "green",
    title: "Show only campaigns sent this month",
  },
};

function inFrame(
  campaign: NotificationCampaign,
  frame: CampaignFrameKey,
  nowMs: number,
): boolean {
  if (frame === "drafts") return campaign.status === "draft";
  if (frame === "scheduled") return campaign.status === "scheduled";
  if (frame === "waiting") return isWaitingForSecondAdmin(campaign);
  return (
    campaign.status === "sent" && sameBangkokMonth(campaign.sent_at, nowMs)
  );
}

/** The four frames of board 1A, counted from the campaigns the API sent. */
export function campaignFrames(
  campaigns: readonly NotificationCampaign[],
  nowMs: number,
): SummaryType[] {
  return FRAME_KEYS.map((key) => {
    const count = campaigns.filter((campaign) =>
      inFrame(campaign, key, nowMs),
    ).length;
    const text = FRAME_TEXT[key];
    return {
      key,
      label: text.label,
      color: text.color,
      value: NUMBER.format(count),
      unit: count === 1 ? "campaign" : "campaigns",
      title: text.title,
      pressedTitle: "Show every campaign",
    };
  });
}

export function filterCampaigns(
  campaigns: readonly NotificationCampaign[],
  options: {
    frame: CampaignFrameKey | null;
    status: StatusFilter;
    search: string;
    nowMs: number;
  },
): NotificationCampaign[] {
  const needle = options.search.trim().toLowerCase();
  return campaigns.filter((campaign) => {
    if (options.frame && !inFrame(campaign, options.frame, options.nowMs)) {
      return false;
    }
    if (options.status !== "all" && statusKey(campaign) !== options.status) {
      return false;
    }
    if (!needle) return true;
    if (campaign.id.toLowerCase() === needle) return true;
    return [
      campaign.name,
      campaign.copy?.en?.title,
      campaign.copy?.th?.title,
      campaign.copy?.vi?.title,
    ].some(
      (text) => typeof text === "string" && text.toLowerCase().includes(needle),
    );
  });
}

/* ---------- Words for the list and the panel ---------- */

const CHANNEL_WORDS: Record<NotificationCampaignChannel, string> = {
  push: "Push",
  email: "Email",
  inbox: "In-app",
};

/** "Push · Email". Absent or empty means push only (the contract). */
export function channelWords(
  channels: readonly NotificationCampaignChannel[] | undefined,
): string {
  const list: readonly NotificationCampaignChannel[] =
    channels && channels.length > 0 ? channels : ["push"];
  return list.map((channel) => CHANNEL_WORDS[channel]).join(" · ");
}

/** "Every member in Thailand", or the countries, then the tiers after a dot. */
export function audienceWords(
  audience: NotificationCampaignAudience,
  market: string,
): string {
  const countries = audience.countries ?? [];
  const tiers = audience.membership_tiers ?? [];
  const where =
    countries.length > 0
      ? countries.map((code) => marketDisplayName(code)).join(", ")
      : `Every member in ${marketDisplayName(market)}`;
  return tiers.length > 0 ? `${where} · ${tiers.join(", ")}` : where;
}

/** The moment the When column shows: sent, or due. */
export function whenIso(campaign: NotificationCampaign): string | null {
  if (campaign.status === "sent") return campaign.sent_at ?? null;
  if (
    campaign.status === "scheduled" ||
    campaign.status === "review_required"
  ) {
    return campaign.scheduled_at ?? null;
  }
  return null;
}

/** The When words when there is no moment to show. */
export function whenWords(campaign: NotificationCampaign): string {
  if (campaign.status === "sending") return "Sending now";
  if (campaign.status === "cancelled") return "Not sent";
  if (campaign.status === "sent") return "Sent";
  return "Not scheduled";
}

/** Admin ids only come back, so the page says who in words. */
export function writerWords(
  campaign: NotificationCampaign,
  adminId: string | null,
): string {
  if (!campaign.created_by) return "Not recorded";
  return adminId !== null && campaign.created_by === adminId
    ? "You"
    : "Another admin";
}

type Language = "en" | "th" | "vi";

const LANGUAGE_NAMES: Record<Language, string> = {
  en: "English",
  th: "Thai",
  vi: "Vietnamese",
};

/** The boxes of 1B's Title and Message (F26): English required. */
export const CAMPAIGN_LANGUAGES: readonly BilingualBox[] = [
  { code: "en" },
  { code: "th", optional: true },
  { code: "vi", optional: true },
];

/** What members read, per language written, English first. */
export function readableCopies(campaign: NotificationCampaign): {
  code: Language;
  language: string;
  title: string;
  body: string;
  button: string | null;
}[] {
  return (["en", "th", "vi"] as const).flatMap((code) => {
    const entry = campaign.copy?.[code];
    if (!entry || (!entry.title && !entry.body)) return [];
    return [
      {
        code,
        language: LANGUAGE_NAMES[code],
        title: entry.title,
        body: entry.body,
        button:
          entry.cta_label && entry.cta_label.trim() ? entry.cta_label : null,
      },
    ];
  });
}

/* ---------- 1B: the draft and the body the API takes ---------- */

export type ChannelKey = NotificationCampaignChannel;

export type CampaignDraft = {
  name: string;
  channels: Record<ChannelKey, boolean>;
  title: BilingualValue;
  message: BilingualValue;
  countries: string[];
  tiers: string[];
  path: string;
  /** Bangkok wall clock `YYYY-MM-DDTHH:mm`, or "" for no send time. */
  sendAt: string;
  /** In-app fields the board does not draw, carried unchanged from the campaign being edited. */
  kept: {
    category: CampaignCategory | null;
    expiresAt: string | null;
    buttons: BilingualValue;
  };
};

/** A new in-app campaign is a service update: Promotional is behind the legal lock (D-i). */
const SERVICE: CampaignCategory = "service";

export const EMPTY_CAMPAIGN_DRAFT: CampaignDraft = {
  name: "",
  channels: { push: true, email: false, inbox: false },
  title: {},
  message: {},
  countries: [],
  tiers: [],
  path: "",
  sendAt: "",
  kept: { category: null, expiresAt: null, buttons: {} },
};

export function draftOf(campaign: NotificationCampaign): CampaignDraft {
  const channels: readonly ChannelKey[] =
    campaign.channels && campaign.channels.length > 0
      ? campaign.channels
      : ["push"];
  const copy = campaign.copy ?? {};
  return {
    name: campaign.name,
    channels: {
      push: channels.includes("push"),
      email: channels.includes("email"),
      inbox: channels.includes("inbox"),
    },
    title: {
      en: copy.en?.title ?? "",
      th: copy.th?.title ?? "",
      vi: copy.vi?.title ?? "",
    },
    message: {
      en: copy.en?.body ?? "",
      th: copy.th?.body ?? "",
      vi: copy.vi?.body ?? "",
    },
    countries: [...(campaign.audience.countries ?? [])],
    tiers: [...(campaign.audience.membership_tiers ?? [])],
    path: campaign.path ?? "",
    sendAt: campaign.scheduled_at ? isoToIctInput(campaign.scheduled_at) : "",
    kept: {
      category: campaign.category ?? null,
      expiresAt: campaign.expires_at ?? null,
      buttons: {
        en: copy.en?.cta_label ?? "",
        th: copy.th?.cta_label ?? "",
        vi: copy.vi?.cta_label ?? "",
      },
    },
  };
}

/** Countries upper case and tiers trimmed, as the API normalises them; empty means everyone. */
export function draftAudience(
  draft: CampaignDraft,
): NotificationCampaignAudience {
  return {
    countries: [
      ...new Set(
        draft.countries
          .map((code) => code.trim().toUpperCase())
          .filter(Boolean),
      ),
    ],
    membership_tiers: [
      ...new Set(draft.tiers.map((tier) => tier.trim()).filter(Boolean)),
    ],
  };
}

/** What a count counted: the market and the audience, in any order. */
export function audienceKey(
  audience: NotificationCampaignAudience,
  market: string,
): string {
  const sorted = (values: readonly string[] | undefined) =>
    [...(values ?? [])].sort();
  return JSON.stringify([
    market,
    sorted(audience.countries),
    sorted(audience.membership_tiers),
  ]);
}

/** The draft's send time as UTC ISO, or null when there is none or it is not a real time. */
export function sendAtIso(draft: CampaignDraft): string | null {
  return draft.sendAt ? ictInputToIso(draft.sendAt) : null;
}

/**
 * The body of a save. `schedule: false` (Save draft) keeps no send time;
 * `schedule: true` (Send for approval) keeps it, with the count shown. A
 * Thai or Vietnamese entry goes only with both a title and a message; the
 * in-app fields go only with In-app, and a new in-app campaign is a service
 * update (D-i).
 */
export function campaignInput(
  draft: CampaignDraft,
  options: { schedule: boolean; count?: number },
): NotificationCampaignInput {
  const inbox = draft.channels.inbox;
  const entry = (code: Language): NotificationCampaignCopy => {
    const button = inbox ? (draft.kept.buttons[code] ?? "").trim() : "";
    return {
      title: (draft.title[code] ?? "").trim(),
      body: (draft.message[code] ?? "").trim(),
      ...(button ? { cta_label: button } : {}),
    };
  };
  const optional = (code: "th" | "vi") =>
    (draft.title[code] ?? "").trim() && (draft.message[code] ?? "").trim()
      ? entry(code)
      : undefined;
  const th = optional("th");
  const vi = optional("vi");
  const scheduledAt = options.schedule ? sendAtIso(draft) : null;
  return {
    name: draft.name.trim(),
    copy: { en: entry("en"), ...(th ? { th } : {}), ...(vi ? { vi } : {}) },
    audience: draftAudience(draft),
    channels: NOTIFICATION_CAMPAIGN_CHANNELS.filter(
      (channel) => draft.channels[channel],
    ),
    ...(draft.path.trim() ? { path: draft.path.trim() } : {}),
    ...(inbox ? { category: draft.kept.category ?? SERVICE } : {}),
    ...(inbox && draft.kept.expiresAt
      ? { expires_at: draft.kept.expiresAt }
      : {}),
    scheduled_at: scheduledAt,
    ...(scheduledAt && options.count !== undefined
      ? { expected_recipient_count: options.count }
      : {}),
  };
}

/** Why a save cannot go yet, in the order the panel lists them; empty when it can. */
export function draftProblems(
  draft: CampaignDraft,
  options: { nowMs: number; schedule: boolean; counted: boolean },
): string[] {
  const problems: string[] = [];
  if (!draft.name.trim()) problems.push("Give the campaign an internal name.");
  if (!draft.channels.push && !draft.channels.email && !draft.channels.inbox) {
    problems.push("Pick at least one way to send it.");
  }
  if (!(draft.title.en ?? "").trim() || !(draft.message.en ?? "").trim()) {
    problems.push("Write the English title and message.");
  }
  for (const code of ["th", "vi"] as const) {
    const hasTitle = Boolean((draft.title[code] ?? "").trim());
    const hasMessage = Boolean((draft.message[code] ?? "").trim());
    if (hasTitle !== hasMessage) {
      problems.push(
        `Write both the ${LANGUAGE_NAMES[code]} title and message, or leave both empty.`,
      );
    }
  }
  if (options.schedule && draft.sendAt) {
    const iso = sendAtIso(draft);
    if (!iso) {
      problems.push("The send time is not a real date and time.");
    } else if (Date.parse(iso) <= options.nowMs) {
      // A past time would send at the scheduler's next tick.
      problems.push("Pick a send time after now.");
    } else if (!options.counted) {
      problems.push(
        "Count who gets it first: the count is saved with the send time.",
      );
    }
  }
  return problems;
}

/* ---------- Words for each result and each question ---------- */

/** The green confirmation after a save, from the API's answer for the saved campaign (D-g). */
export function savedLine(
  saved: NotificationCampaign,
  mode: "draft" | "approval",
): string {
  if (mode === "draft") {
    return `You saved ${saved.name} as a draft. Nothing was sent.`;
  }
  if (isWaitingForSecondAdmin(saved)) {
    return `You sent ${saved.name} for approval. A second admin must approve it before it goes.`;
  }
  if (saved.status === "scheduled" && saved.scheduled_at) {
    return `You scheduled ${saved.name} for ${bangkokLine(saved.scheduled_at)}. This server does not ask a second admin to approve it, so it sends then.`;
  }
  return `You saved ${saved.name}. This server does not ask a second admin to approve it; open it to send it.`;
}

export function approvedLine(saved: NotificationCampaign): string {
  return saved.status === "scheduled" && saved.scheduled_at
    ? `You approved ${saved.name}. It sends on ${bangkokLine(saved.scheduled_at)}.`
    : `You approved ${saved.name}. It can now be sent.`;
}

export type ConfirmText = {
  title: string;
  consequence: string;
  confirmLabel: string;
  tone: "primary" | "danger";
  check?: string;
};

export function approveDialog(name: string): ConfirmText {
  return {
    title: `Approve ${name}?`,
    consequence:
      "You sign off what members read, who gets it and when it goes, exactly as saved now. Any later edit clears your approval.",
    confirmLabel: "Approve",
    tone: "primary",
  };
}

export function sendDialog(name: string, count: number): ConfirmText {
  return {
    title: `Send ${name} now?`,
    consequence: `${membersLine(count)} get it now. It cannot be taken back from anyone it reaches.`,
    confirmLabel: `Send to ${membersLine(count)}`,
    tone: "primary",
    check: "I checked what members read and who gets it.",
  };
}

export function cancelDialog(
  name: string,
  status: NotificationCampaignStatus,
): ConfirmText {
  return {
    title: `Cancel ${name}?`,
    consequence:
      status === "sending"
        ? "It stops within the next batch. Members it already reached keep it."
        : "It will not be sent, and a cancelled campaign cannot be sent again.",
    confirmLabel: "Cancel campaign",
    tone: "danger",
  };
}

/**
 * The question before a dated Send for approval. It states the server's
 * default and works out no rule of its own, so it stays true once #4232 asks
 * a second admin for every campaign; the message after saving says which.
 */
export function scheduleDialog(
  name: string,
  count: number,
  iso: string | null,
): ConfirmText {
  return {
    title: `Schedule ${name}?`,
    consequence: `It will go to ${membersLine(count)} at ${bangkokLine(iso)}, Bangkok time. If the server does not ask a second admin to approve it, it sends then, without one. The message after saving says which. You can cancel it before it sends.`,
    confirmLabel: "Send for approval",
    tone: "primary",
  };
}

/* ---------- 1E Member emails (slice 2) ---------- */

/** The API's default page of deliverable member emails (admin-emails.service.ts). */
export const MEMBER_EMAILS_PAGE_SIZE = 50;

/** Board 1E is Super Admin only on this page; the API still serves every role until #4232. */
export function canSeeMemberEmails(apiRole: string | undefined): boolean {
  return isSuperadminApiRole(apiRole);
}

/** "a***@example.test": the first character of the name and the domain, never the whole address. */
export function maskEmail(email: string): string {
  const at = email.lastIndexOf("@");
  if (at <= 0 || at === email.length - 1) return "Hidden address";
  const first = Array.from(email.slice(0, at))[0] ?? "";
  return `${first}***${email.slice(at)}`;
}
