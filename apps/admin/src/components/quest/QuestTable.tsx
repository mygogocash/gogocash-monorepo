"use client";

import { ADMIN_TABLE_SCROLL_CLASS } from "@/lib/adminResponsive";
import { cryptoRandomHex } from "@/lib/securityPrimitives";
import RowActionsMenu from "@/components/ui/table/RowActionsMenu";
import { AdminListCard } from "@/components/common/AdminListCard";
import { useAdminCardList } from "@/hooks/useAdminCardList";
import React, {
  useCallback,
  useMemo,
  useRef,
  useState,
  type Dispatch,
  type SetStateAction,
} from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import {
  Table,
  TableBody,
  TableCell,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import Badge from "@/components/ui/badge/Badge";
import { ControlButton, ControlLink } from "@/components/ui/control/Control";
import Label from "@/components/form/Label";
import Input from "@/components/form/input/InputField";
import DatePicker from "@/components/form/date-picker";
import {
  ADMIN_DATETIME_ALT_FORMAT,
  ADMIN_DATETIME_VALUE_FORMAT,
} from "@/lib/adminDateTimeFormat";
import { Modal } from "@/components/ui/modal";
import NoData from "@/components/common/NoData";
import CopyButton from "@/components/ui/CopyButton";
import { RemoteOrBlobImage } from "@/components/common/RemoteOrBlobImage";
import { appLinks } from "@/lib/appLinks";
import { formatDate } from "@/lib/dateFormat";
import { getApiErrorMessage } from "@/lib/getApiErrorMessage";
import { pathImage } from "@/utils/helper";
import { getMembershipTiers } from "@/lib/api/adminModulesApi";
import {
  defaultQuestTaskWording,
  normalizeQuestTaskWordingDraft,
  resolveQuestTaskWording,
  shouldReplaceQuestWording,
} from "@/lib/questTaskWording";
import {
  deriveQuestStatus,
  questStatusBadgeColor,
  questStatusLabel,
} from "@/lib/questStatus";
import { usePermissions } from "@/hooks/usePermissions";
import Switch from "@/components/form/switch/Switch";
import SearchBar from "@/components/ui/button/SearchBar";
import SortByDropdown from "@/components/ui/button/SortByDropdown";
import { TablePagination } from "@/components/common/TablePagination";
import {
  filterQuestList,
  paginateQuestList,
  questListName,
  type QuestListStatusFilter,
} from "./questListFilter";
import { MediaSlotInput } from "./MediaSlotInput";
import { defaultQuestName } from "./questDefaultName";
import {
  QUEST_BANNER_SURFACE_LABEL,
  questBannerFieldsForSurface,
} from "./questBannerFields";
import {
  adoptTouchedBackupDrafts,
  backupTaskNotice,
  hiddenAfterRemoving,
  makeBackupTaskDrafts,
  ownTaskDrafts,
} from "./questBackupTasks";
import { QUEST_BANNER_FIELDS } from "./questBannerFields";
import { QUEST_MEDIA_MAX_UPLOAD_BYTES } from "@gogocash/contracts";
import { fetchOffersList, offersListQueryKey } from "@/lib/query/offersQueries";
import {
  createQuestRevision,
  fetchAdminQuests,
  fetchQuestEffectiveTasks,
  fetchQuestLeaderboard,
  fetchQuestManagementCapabilities,
  fetchQuestTaskDeeplinkSummary,
  fetchQuestTaskInsights,
  questEffectiveTasksQueryKey,
  questLeaderboardQueryKey,
  questListQueryKey,
  questManagementCapabilitiesQueryKey,
  questTaskDeeplinkSummaryQueryKey,
  questTaskInsightsQueryKey,
  publishQuestRevision,
  saveQuestCampaign,
  saveQuestRewards,
  saveQuestTasks,
} from "@/lib/query/questQueries";
import QuestWinnerPayoutCell from "@/components/quest/QuestWinnerPayoutCell";
import type { Offer, OffersQuery } from "@/types/api";
import type { MembershipTier } from "@/types/adminModules";
import type {
  QuestAudience,
  QuestConfigWarning,
  QuestEffectiveTask,
  QuestReward,
  QuestRewardModel,
  QuestRevisionResponse,
  QuestTask,
  QuestTaskConfigSavePayload,
  QuestTaskDeeplinkSummary,
  QuestTaskInsightRow,
  QuestTaskType,
  ResponseQuestDate,
} from "@/types/quest";
import {
  insightsForTask,
  QuestTaskInsightsStrip,
} from "@/components/quest/QuestTaskInsightsStrip";
import {
  buildQuestRewardSavePayload,
  type RewardDistributionDraft,
  type RewardDraft,
  validateQuestRewardDistribution,
  validateQuestRewards,
} from "./questRewardEditor";
import {
  bangkokDateTimeInputToISOString,
  BANGKOK_TIMEZONE_LABEL,
  formatBangkokDateTime,
  toBangkokDateTimeInput,
} from "./questDateTime";
import {
  adoptCommittedQuestTaskKeys,
  adoptSavedQuestTaskKeys,
  buildQuestTaskPayloads,
  sameJson,
  type TaskDraft,
  questTaskErrors,
  defaultQuestTaskPoints,
  normalizeQuestTaskPoints,
  switchQuestTaskType,
} from "./questTaskEditor";
import { QuestTaskBrandSelect } from "./QuestTaskBrandSelect";
import { QuestTaskPartnerActionFields } from "./QuestTaskPartnerActionFields";
import { QuestTaskTypeSelect } from "./QuestTaskTypeSelect";
import { QuestReferralEarningsPanel } from "./QuestReferralEarningsPanel";
import { QuestTaskWordingFields } from "./QuestTaskWordingFields";
import QuestStepRail from "./QuestStepRail";
import { isQuestStepperEnabled } from "./questStepperFlag";
import {
  questRewardLockNotice,
  questScheduleAdvisory,
} from "./questScheduleAdvisory";
import { lockedRewardRanks } from "./questRewardLock";
import QuestWinnerEntry from "./QuestWinnerEntry";
import {
  DEFAULT_REWARD_DELAY_DAYS,
  questWinnerGate,
  type QuestWinnerGate,
  questHasReferralPurchaseTask,
} from "./questWinnerGate";
import { questStepStates, type QuestStepId } from "./questStepState";
import { resolveQuestRewardModel } from "./questRewardModel";
import { referralSplitNotice } from "./questReferralSplit";
import {
  buildQuestCampaignFormData,
  hasCompleteQuestBannerSet,
  nextQuestCampaignRequest,
  questCampaignFingerprint,
  questRequiredBannerPresence,
  sanitizeQuestCampaignText,
  validateQuestCreateSchedule,
  type QuestCampaignRequest,
} from "./questCampaignFormData";

type CampaignDraft = {
  /** Operator label. Suggested from the start date, never forced. */
  name: string;
  /**
   * GoGoQuest or a sponsor quest. Fixed at creation on the server, so this is
   * only editable while creating — see `quest-type.ts` in the API.
   */
  questType: "ggq" | "sponsor";
  /** One line for the customer's quest card, per language. */
  descriptionEn: string;
  descriptionTh: string;
  startDate: string;
  endDate: string;
  facebookPage: string;
  facebookPost: string;
  line: string;
  bannerEn: File | null;
  bannerTh: File | null;
  subBannerEn: File | null;
  subBannerTh: File | null;
  subBannerRightEn: File | null;
  subBannerRightTh: File | null;
  /** The quest card on the list screen. Facebook cover ratio. */
  cardBannerEn: File | null;
  cardBannerTh: File | null;
};

type TaskConfigDraft = {
  audienceKind: QuestAudience["kind"];
  tierIds: string[];
  maxAwardsPerUser: string;
  maxReferralsPerUser: string;
};

const QUEST_BANNERS_REQUIRED_MESSAGE =
  "Upload Banner EN, Banner TH, Sub banner EN, and Sub banner TH before creating the quest.";

const OFFERS_QUERY: OffersQuery = {
  search: "",
  limit: 300,
  page: 1,
  country: "",
};
const EMPTY_QUESTS: ResponseQuestDate[] = [];
const EMPTY_OFFERS: Offer[] = [];
const EMPTY_MEMBERSHIP_TIERS: MembershipTier[] = [];

/**
 * "general" is the campaign block (dates, banners, links) that used to sit
 * permanently above the tabs. Under the three-step editor it becomes a pane
 * like the others, so the operator meets one decision at a time.
 */
type QuestDetailTab = "general" | "tasks" | "leaderboard" | "rewards";

/** Flow order for Go back / Next. Leaderboard is not a setup step. */
const STEPPER_ORDER: QuestStepId[] = ["general", "rewards", "tasks"];

/** Column headers, matching the Brands table. */
const QUEST_LIST_HEADER_CLASS =
  "px-4 py-3 text-left text-xs font-medium tracking-wider text-gray-500 uppercase sm:px-6 dark:text-gray-400";

/** Banner surfaces in the order they appear to a customer. */
const QUEST_BANNER_SURFACES = [
  ...new Set(QUEST_BANNER_FIELDS.map((field) => field.surface)),
];

const QUEST_DETAIL_TABS: {
  key: QuestDetailTab;
  label: string;
  description: string;
}[] = [
  {
    key: "tasks",
    label: "Quest tasks",
    description: "Manage brands, points, wording, and deeplink checks.",
  },
  {
    key: "leaderboard",
    label: "Winners",
    description:
      "Who won this round, and whether that answer can be trusted yet.",
  },
  {
    key: "rewards",
    label: "Rewards",
    description: "Configure the payout amount for each winning rank.",
  },
];

/**
 * Header for a step's panel: what this step is for, and its live status.
 *
 * Each step is its own screen now, so it needs to say what it is. The one-line
 * explanation also carries the rule an operator most needs at that moment —
 * that the campaign window locks once entrants join, for instance — instead of
 * leaving it to be discovered when a save is refused.
 */
type QuestPillTone = "info" | "ok" | "warn";

/**
 * The status tag used across the quest editor.
 *
 * Extracted so the step header and the distribution card share one element
 * rather than two copies of the same class string that drift the first time
 * one of them is touched.
 */
function QuestStatusPill({
  label,
  tone = "info",
}: {
  label: string;
  tone?: QuestPillTone;
}) {
  const toneClass =
    tone === "ok"
      ? "bg-success-50 text-success-700 dark:bg-success-500/15 dark:text-success-400"
      : tone === "warn"
        ? "bg-warning-50 text-warning-700 dark:bg-warning-500/15 dark:text-warning-400"
        : "bg-brand-50 text-brand-700 dark:bg-brand-500/15 dark:text-brand-300";
  return (
    <span
      className={`rounded-full px-2.5 py-1 text-[11px] font-semibold tracking-wide uppercase ${toneClass}`}
    >
      {label}
    </span>
  );
}

function QuestStepHeader({
  title,
  blurb,
  pill,
}: {
  title: string;
  blurb: string;
  pill?: { label: string; tone: "info" | "ok" | "warn" } | null;
}) {
  return (
    <div className="mb-6 flex flex-wrap items-start justify-between gap-4 border-b border-gray-100 pb-5 dark:border-gray-800">
      <div className="min-w-0">
        <h5 className="text-base font-semibold text-gray-900 dark:text-white">
          {title}
        </h5>
        <p className="mt-1 max-w-prose text-sm text-gray-500 dark:text-gray-400">
          {blurb}
        </p>
      </div>
      {pill ? <QuestStatusPill label={pill.label} tone={pill.tone} /> : null}
    </div>
  );
}

function detailTabButtonClass(active: boolean): string {
  return `min-w-[150px] rounded-lg px-4 py-3 text-left text-sm font-semibold transition ${
    active
      ? "bg-white text-gray-900 shadow-theme-xs dark:bg-white/[0.03] dark:text-white"
      : "text-gray-500 hover:bg-white/70 hover:text-gray-900 dark:text-gray-400 dark:hover:bg-gray-800/70 dark:hover:text-white"
  }`;
}

function getTaskOfferId(task: QuestTask): string {
  if (!task.offer) return "";
  return typeof task.offer === "string" ? task.offer : task.offer._id;
}

function getTaskOffer(task: QuestTask): Offer | null {
  if (!task.offer) return null;
  return typeof task.offer === "string" ? null : task.offer;
}

function offerLabel(offer: Offer | null | undefined): string {
  if (!offer) return "Unknown brand";
  return (
    offer.offer_name_display || offer.offer_name || `Offer ${offer.offer_id}`
  );
}

function offerLogo(offer: Offer | null | undefined): string {
  return (
    offer?.logo_circle ||
    offer?.logo_mobile ||
    offer?.logo_desktop ||
    offer?.logo ||
    ""
  );
}

function customerTaskWording(
  task: Pick<TaskDraft, "wording" | "wording_en" | "wording_th">,
  offer: Offer | null | undefined,
  locale: "en" | "th" = "en",
) {
  return resolveQuestTaskWording(task, offer, locale);
}

function makeCampaignDraft(quest?: ResponseQuestDate | null): CampaignDraft {
  return {
    name: quest?.name ?? "",
    questType: quest?.quest_type === "sponsor" ? "sponsor" : "ggq",
    descriptionEn: quest?.description_en ?? "",
    descriptionTh: quest?.description_th ?? "",
    startDate: toBangkokDateTimeInput(quest?.start_date),
    endDate: toBangkokDateTimeInput(quest?.end_date),
    facebookPage: sanitizeQuestCampaignText(quest?.facebook_page),
    facebookPost: sanitizeQuestCampaignText(quest?.facebook_post),
    line: sanitizeQuestCampaignText(quest?.line),
    bannerEn: null,
    bannerTh: null,
    subBannerEn: null,
    subBannerTh: null,
    subBannerRightEn: null,
    subBannerRightTh: null,
    cardBannerEn: null,
    cardBannerTh: null,
  };
}

/** Exported for the round-trip guard in QuestTable.referralCap.test.ts. */
export function makeTaskConfigDraft(
  quest?: ResponseQuestDate | null,
): TaskConfigDraft {
  return {
    audienceKind: quest?.audience?.kind ?? "all",
    tierIds:
      quest?.audience?.kind === "membership_tiers"
        ? [...new Set(quest.audience.tier_ids)].sort()
        : [],
    maxAwardsPerUser:
      quest?.reward_caps?.max_awards_per_user == null
        ? ""
        : String(quest.reward_caps.max_awards_per_user),
    maxReferralsPerUser:
      quest?.reward_caps?.max_referrals_per_user == null
        ? ""
        : String(quest.reward_caps.max_referrals_per_user),
  };
}

/**
 * #2586 rule 6 — the per-inviter referral cap is 10 friends per quest unless
 * an operator types another number. Applied when a task becomes a friend
 * referral and the cap is still empty; a typed value is never replaced.
 */
export const DEFAULT_MAX_REFERRALS_PER_USER = 10;

export function withDefaultReferralCap(
  draft: TaskConfigDraft,
  taskType: QuestTaskType,
): TaskConfigDraft {
  if (taskType !== "friend_referral") return draft;
  if (draft.maxReferralsPerUser.trim() !== "") return draft;
  return {
    ...draft,
    maxReferralsPerUser: String(DEFAULT_MAX_REFERRALS_PER_USER),
  };
}

/**
 * Keep the auto-filled referral cap in sync with the task list (#7323):
 * - Switching a task to `friend_referral` fills the default `10` when empty
 *   and marks it auto-filled.
 * - Removing or changing away from the last `friend_referral` task clears an
 *   auto-filled `10` so the next save does not silently switch to `task_v2`.
 * - An operator-typed cap stays intact while any `friend_referral` task
 *   remains (and if left behind without one, `validateTaskConfig` warns).
 */
export function syncReferralCapForTasks(
  draft: TaskConfigDraft,
  autoFilled: boolean,
  tasks: readonly Pick<TaskDraft, "task_type">[],
  switchedToType?: QuestTaskType,
): { draft: TaskConfigDraft; autoFilled: boolean } {
  const hasReferralTask = tasks.some(
    (task) => task.task_type === "friend_referral",
  );
  if (switchedToType === "friend_referral" || hasReferralTask) {
    if (
      switchedToType === "friend_referral" &&
      draft.maxReferralsPerUser.trim() === ""
    ) {
      return {
        draft: withDefaultReferralCap(draft, "friend_referral"),
        autoFilled: true,
      };
    }
    return { draft, autoFilled };
  }
  if (autoFilled) {
    return {
      draft: { ...draft, maxReferralsPerUser: "" },
      autoFilled: false,
    };
  }
  return { draft, autoFilled };
}

function optionalPositiveInteger(value: string): number | null {
  if (!value.trim()) return null;
  return Number(value);
}

/** Exported alongside makeTaskConfigDraft, for the same guard. */
export function buildTaskConfigPayload(
  draft: TaskConfigDraft,
): Pick<QuestTaskConfigSavePayload, "audience" | "reward_caps"> {
  const tierIds = [...new Set(draft.tierIds.map((value) => value.trim()))]
    .filter(Boolean)
    .sort();
  return {
    audience:
      draft.audienceKind === "membership_tiers"
        ? { kind: "membership_tiers", tier_ids: tierIds }
        : { kind: "all" },
    reward_caps: {
      max_awards_per_user: optionalPositiveInteger(draft.maxAwardsPerUser),
      max_referrals_per_user: optionalPositiveInteger(
        draft.maxReferralsPerUser,
      ),
    },
  };
}

/**
 * Whether any referral task can pay. A switched-off task pays nothing, so it
 * needs no cap and is no duplicate — the rule the API applies too
 * (`enabledReferralTaskCount` in apps/api quest-revision-readiness.ts).
 */
function enabledReferralTaskCount(
  tasks: readonly Pick<TaskDraft, "task_type" | "enabled">[],
): number {
  return tasks.filter(
    (task) => task.enabled !== false && task.task_type === "friend_referral",
  ).length;
}

function isPositiveWholeNumber(value: string): boolean {
  const trimmed = value.trim();
  return (
    Boolean(trimmed) &&
    Number.isSafeInteger(Number(trimmed)) &&
    Number(trimmed) >= 1
  );
}

const REFERRAL_CAP_REQUIRED_MESSAGE =
  "Set Max referrals per user to 1 or more. A friend referral task needs a limit on how many friends each member can score points for.";
const REFERRAL_TASK_DUPLICATE_MESSAGE =
  "A quest can have only one friend referral task. Remove the extra one.";

/**
 * Audience and the per-user caps, checked against the tasks they govern.
 *
 * #2819 (owner decision D1): an enabled friend referral task needs a positive
 * `max_referrals_per_user`. The API refuses the save without one
 * (QUEST_REFERRAL_CAP_REQUIRED), so the form refuses it first and names the
 * field. `capLocked` is true once the quest has started: the cap is a
 * campaign term and freezes then, so the fix is no longer on this screen.
 *
 * Exported for QuestTable.referralCap.test.ts.
 */
type ReferralTermsTask = Pick<TaskDraft, "task_type" | "enabled"> &
  Partial<Pick<TaskDraft, "task_key" | "points" | "completion_rule">>;

/**
 * True when every enabled referral task in the form is an enabled stored one
 * with the same key, points and completion rule. Mirrors the server's
 * `addsOrChangesReferralTerms`: on a locked quest it refuses only a save that
 * adds or reprices referral terms, so banner and wording edits still save.
 */
function referralTermsUnchanged(
  tasks: readonly ReferralTermsTask[],
  storedTasks: readonly ReferralTermsTask[],
): boolean {
  const ruleOf = (task: ReferralTermsTask) =>
    task.completion_rule ?? "account_created";
  return tasks
    .filter((task) => task.enabled && task.task_type === "friend_referral")
    .every((task) =>
      storedTasks.some(
        (stored) =>
          stored.enabled &&
          stored.task_type === "friend_referral" &&
          Boolean(task.task_key) &&
          stored.task_key === task.task_key &&
          stored.points === task.points &&
          ruleOf(stored) === ruleOf(task),
      ),
    );
}

export function validateTaskConfig(
  draft: TaskConfigDraft,
  tasks: readonly ReferralTermsTask[] = [],
  options: {
    capLocked?: boolean;
    storedTasks?: readonly ReferralTermsTask[];
    /** The server's revision workflow switch; off unless it says otherwise. */
    revisionsEnabled?: boolean;
  } = {},
): string | null {
  const { audience } = buildTaskConfigPayload(draft);
  if (
    draft.audienceKind === "membership_tiers" &&
    audience.kind === "membership_tiers" &&
    audience.tier_ids.length === 0
  ) {
    return "Add at least one membership tier for the selected audience.";
  }
  if (
    enabledReferralTaskCount(tasks) > 0 &&
    !isPositiveWholeNumber(draft.maxReferralsPerUser)
  ) {
    if (
      options.capLocked &&
      referralTermsUnchanged(tasks, options.storedTasks ?? [])
    ) {
      return null;
    }
    return options.capLocked
      ? options.revisionsEnabled
        ? "This quest started without a referral cap, and the cap can't change after the quest starts. Remove the friend referral task, or create a future revision that sets Max referrals per user."
        : "This quest started without a referral cap, and the cap can't change after the quest starts. Remove the friend referral task, or create a new quest that sets Max referrals per user."
      : REFERRAL_CAP_REQUIRED_MESSAGE;
  }
  for (const [label, value] of [
    ["Max awards per user", draft.maxAwardsPerUser],
    ["Max referrals per user", draft.maxReferralsPerUser],
  ] as const) {
    if (
      value.trim() &&
      (!Number.isSafeInteger(Number(value)) || Number(value) < 1)
    ) {
      return `${label} must be a positive whole number or left blank.`;
    }
  }
  if (
    !options.capLocked &&
    draft.maxReferralsPerUser.trim() &&
    !tasks.some((task) => task.task_type === "friend_referral")
  ) {
    return "Clear Max referrals per user when no friend referral task remains, or add a friend referral task before saving.";
  }
  return null;
}

/**
 * The shared axios client rejects with the AxiosResponse itself, so a refusal
 * body sits at `data`; an AxiosError keeps it at `response.data`. Read in the
 * same order as PolicyTable's lifecycleErrorBody (#4558).
 */
function questTaskErrorBody(error: unknown): { code?: unknown } | undefined {
  if (!error || typeof error !== "object") return undefined;
  if ("response" in error) {
    const response = (error as { response?: { data?: unknown } }).response;
    if (response?.data && typeof response.data === "object") {
      return response.data as { code?: unknown };
    }
  }
  if ("data" in error) {
    const data = (error as { data?: unknown }).data;
    if (data && typeof data === "object") {
      return data as { code?: unknown };
    }
  }
  return error as { code?: unknown };
}

/** Exported for QuestTable.referralCap.test.ts. */
/**
 * `revisionsEnabled` is the server's revision workflow switch. While it is off
 * a future revision cannot be created, so the copy must not send the operator
 * there (#2886); a new quest is the route that exists.
 */
export function questTaskSaveErrorMessage(
  error: unknown,
  revisionsEnabled = false,
): string {
  const responseData = questTaskErrorBody(error);
  if (responseData?.code === "QUEST_TASK_CONFIG_FROZEN") {
    return revisionsEnabled
      ? "Quest economics are frozen because the campaign started or progress exists. Only customer wording and notes can be edited; create a future quest revision for economic changes."
      : "Quest economics are frozen because the campaign started or progress exists. Only customer wording and notes can be edited; create a new quest for economic changes.";
  }
  if (
    responseData?.code === "QUEST_CONFIG_REVISION_CONFLICT" ||
    responseData?.code === "QUEST_TASK_CONFIG_REVISION_CONFLICT"
  ) {
    return "Quest task settings changed in another session. Reload the quest, review the latest settings, and retry.";
  }
  if (responseData?.code === "QUEST_TASK_V2_UNAVAILABLE") {
    return "Referral and spend tasks are not available in this environment. Save a brand-only legacy quest, or enable the task-v2 worker and replica-set transaction topology first.";
  }
  if (responseData?.code === "QUEST_REFERRAL_CAP_REQUIRED") {
    return "A friend referral task needs Max referrals per user set to 1 or more. Set it above the task list, or remove the referral task. The cap can't change after the quest starts, so a running quest without one needs a future revision.";
  }
  if (responseData?.code === "QUEST_REFERRAL_TASK_DUPLICATE") {
    return `${REFERRAL_TASK_DUPLICATE_MESSAGE} Then save again.`;
  }
  return getApiErrorMessage(
    error,
    "Couldn't save the complete quest. The campaign may have been created, so review the settings and retry to finish it.",
  );
}

function makeTaskDrafts(quest?: ResponseQuestDate | null): TaskDraft[] {
  return [...(quest?.tasks ?? [])]
    .sort((a, b) => Number(a.sort_order ?? 0) - Number(b.sort_order ?? 0))
    .map((task, index) => {
      const offer = getTaskOffer(task);
      const wording = normalizeQuestTaskWordingDraft(task);
      return {
        clientId: task.task_key || `${task.task_type}-${index}`,
        task_key: task.task_key,
        task_type: task.task_type ?? "brand_purchase",
        points: normalizeQuestTaskPoints(
          Number(task.points ?? task.extra_point),
          offer,
        ),
        sort_order: index,
        enabled: task.enabled !== false,
        wording_en: wording.wording_en,
        wording_th: wording.wording_th,
        notes: task.notes ?? "",
        ...(task.task_type === "friend_referral"
          ? { completion_rule: task.completion_rule ?? "account_created" }
          : {}),
        ...(task.task_type === "spend_target"
          ? {
              spend_scope: "any_shop_via_ggc" as const,
              target_thb_minor: Number(task.target_thb_minor ?? 0),
            }
          : {}),
        ...(task.task_type === "partner_action"
          ? {
              partner_key: task.partner_key ?? "",
              action_key: task.action_key ?? "",
            }
          : {}),
        ...(task.task_type === "brand_purchase" || !task.task_type
          ? {
              offer: getTaskOfferId(task),
              offer_id: Number(task.offer_id),
              merchant_id: Number(task.merchant_id),
            }
          : {}),
      };
    });
}

function makeRewardDrafts(quest?: ResponseQuestDate | null): RewardDraft[] {
  return [...(quest?.rewards ?? [])]
    .sort((a, b) => Number(a.rank ?? 0) - Number(b.rank ?? 0))
    .map((reward, index) => ({
      clientId: `reward-${reward.rank}-${index}`,
      rank: Number(reward.rank),
      reward: Number(reward.reward),
      currency: reward.currency || "THB",
    }));
}

/*
 * A new quest defaults to paying seven days after it ends. The constant lives
 * with the winner gate now, because the same seven days decide both when the
 * money moves and when the winner list may be read as final — see
 * `questWinnerGate.ts` for why that number is the month-end rhythm rather than
 * a round number.
 */

function makeRewardDistributionDraft(
  quest?: ResponseQuestDate | null,
): RewardDistributionDraft {
  if (!quest) {
    return {
      mode: "after_days",
      delayDays: DEFAULT_REWARD_DELAY_DAYS,
    };
  }
  const mode = quest.reward_distribution_mode ?? "campaign_end";
  return {
    mode,
    delayDays:
      mode === "after_days"
        ? Math.max(
            1,
            Number(
              quest.reward_distribution_delay_days ?? DEFAULT_REWARD_DELAY_DAYS,
            ),
          )
        : 0,
  };
}

/**
 * The payout instant, split into the date and the time an operator reads
 * separately.
 *
 * Both are derived, never entered. The server computes the instant as
 * `end_date + N days` and the time component comes from the campaign's own end
 * time — there is no field for an arbitrary one. A typed time would therefore
 * display a promise the payout cron does not keep, which on a prize is the one
 * disagreement that must never exist.
 */
function rewardDistributionParts(
  endDateInput: string,
  distribution: RewardDistributionDraft,
): { date: string; time: string; note: string | null } {
  if (distribution.mode === "manual") {
    return { date: "—", time: "—", note: "No schedule: you distribute these." };
  }
  const endDateIso = bangkokDateTimeInputToISOString(endDateInput);
  const endTime = new Date(endDateIso).getTime();
  if (!endDateIso || Number.isNaN(endTime)) {
    return {
      date: "—",
      time: "—",
      note: "Set the campaign end date first.",
    };
  }
  const delayDays =
    distribution.mode === "after_days" ? Number(distribution.delayDays) : 0;
  const at = new Date(endTime + delayDays * 86_400_000);
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Bangkok",
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).formatToParts(at);
  const get = (type: string) =>
    parts.find((part) => part.type === type)?.value ?? "";
  return {
    date: `${get("day")}/${get("month")}/${get("year")}`,
    time: `${get("hour")}:${get("minute")}`,
    note: null,
  };
}

function rewardForRank(
  rewards: QuestReward[] | undefined,
  rank: number,
): QuestReward {
  return (
    rewards?.find((reward) => Number(reward.rank) === rank) ?? {
      rank,
      reward: 0,
      currency: "THB",
    }
  );
}

function formatReward(amount: number, currency: string): string {
  return `${Number(amount || 0).toLocaleString()} ${currency || "THB"}`;
}

function summaryForTask(
  summaries: QuestTaskDeeplinkSummary[],
  task: TaskDraft,
): QuestTaskDeeplinkSummary | undefined {
  if (task.task_type !== "brand_purchase") return undefined;
  return summaries.find(
    (s) => s.offer_id === task.offer_id && s.merchant_id === task.merchant_id,
  );
}

function effectiveTaskLabel(task: QuestEffectiveTask): string {
  if (task.offer?.name.trim()) return task.offer.name.trim();
  if (task.source === "legacy_system_rule") {
    return task.wording_en.trim() || "Legacy bonus rule";
  }
  if (task.task_kind === "friend_referral") return "Invite a friend";
  if (
    task.task_kind === "spend_target" &&
    task.target?.kind === "spend_thb_minor"
  ) {
    const target = Number(task.target.target_thb_minor ?? 0) / 100;
    return target > 0
      ? `Spend ${target.toLocaleString()} THB through GoGoCash`
      : "Spend through GoGoCash";
  }
  return task.task_key;
}

/** Prize pool across every rank, in the currency the tiers already carry. */
function sumRewardTotal(
  rewards: readonly { reward: number; currency: string }[],
): string {
  if (rewards.length === 0) return "—";
  const total = rewards.reduce(
    (sum, entry) => sum + Number(entry.reward ?? 0),
    0,
  );
  return `${total.toLocaleString()} ${rewards[0]?.currency ?? "THB"}`;
}

function formatQuestFreezeReason(reason: string | null | undefined): string {
  if (!reason) {
    return "Quest economics are frozen by the server for this campaign.";
  }
  if (reason === "QUEST_ECONOMICS_WINDOW_CLOSED") {
    return "Quest economics are frozen because the earning window has closed. Rank prizes are paid from the final standings.";
  }
  if (reason === "QUEST_ALREADY_STARTED") {
    return "Quest economics are frozen because the campaign has started.";
  }
  if (reason === "QUEST_HAS_EFFECTS") {
    return "Quest economics are frozen because the campaign started or participant progress exists.";
  }
  if (reason === "QUEST_REVISION_PUBLISHED") {
    return "Quest economics are frozen because this revision is published. Create a new future revision to make economic changes.";
  }
  return reason;
}

type QuestRevisionDraftInput = {
  startDate: string;
  endDate: string;
  reason: string;
};

type IdempotentQuestCommand = {
  fingerprint: string;
  requestKey: string;
};

const EMPTY_QUEST_REVISION_DRAFT: QuestRevisionDraftInput = {
  startDate: "",
  endDate: "",
  reason: "",
};

const QUEST_REVISION_BLOCKER_LABELS: Record<string, string> = {
  QUEST_REVISION_WORKFLOW_DISABLED:
    "Future revision creation is disabled by the server rollout gate.",
  QUEST_TASK_V2_UNAVAILABLE:
    "Quest task-v2 must be enabled before this revision can publish.",
  QUEST_REVISION_PUBLISH_NOT_READY:
    "Publishing remains disabled until the server publication lock is ready.",
  QUEST_REVISION_PREFLIGHT_REQUIRED:
    "Publishing remains disabled until the server verifies the future window, source revision, offers, and campaign overlap.",
  QUEST_REVISION_WINDOW_INVALID:
    "Choose a valid future campaign window before publishing.",
  QUEST_REVISION_SOURCE_STALE:
    "The source Quest changed or its revision lineage is incomplete. Create a fresh revision.",
  QUEST_REVISION_OFFERS_UNAVAILABLE:
    "One or more brand tasks reference a missing, disabled, or unapproved offer.",
  QUEST_REVISION_WINDOW_OVERLAP:
    "This campaign window overlaps another published Quest.",
  QUEST_REVISION_NOT_DRAFT: "Only a future revision draft can be published.",
  QUEST_REVISION_TASKS_REQUIRED:
    "Add at least one enabled canonical Quest task.",
  QUEST_REVISION_REWARDS_REQUIRED: "Configure at least one rank reward.",
  QUEST_REVISION_MEDIA_REQUIRED:
    "Provide all four required Quest banner assets.",
  QUEST_REVISION_REFERRAL_SPLIT_UNEVEN:
    "Use an even number of points. An account + purchase referral splits its points in half, so an odd value cannot divide.",
  QUEST_REVISION_REFERRAL_CAP_REQUIRED: REFERRAL_CAP_REQUIRED_MESSAGE,
  QUEST_REVISION_REFERRAL_TASK_DUPLICATE: REFERRAL_TASK_DUPLICATE_MESSAGE,
  QUEST_REVISION_DECISION_REQUIRED:
    "Resolve the listed product decisions before publishing.",
};

/** Exported for QuestTable.referralCap.test.ts. */
export function revisionBlockerLabel(blocker: string): string {
  return QUEST_REVISION_BLOCKER_LABELS[blocker] ?? blocker;
}

function questRevisionSourceId(quest: ResponseQuestDate): string | null {
  if (!quest.revision_of) return null;
  return typeof quest.revision_of === "string"
    ? quest.revision_of
    : quest.revision_of._id;
}

function nextIdempotentQuestCommand(
  current: IdempotentQuestCommand | null,
  fingerprint: string,
  prefix: "quest-revision" | "quest-publish",
): IdempotentQuestCommand {
  if (current?.fingerprint === fingerprint) return current;
  return {
    fingerprint,
    requestKey: `${prefix}:${uniqueDraftId()}`,
  };
}

/**
 * A collision-proof id for a draft row's React key.
 *
 * Date.now() was not one: two clicks of Add task inside the same millisecond
 * produced the same key, and React responds by duplicating or dropping a row.
 * Easy to hit now that adding is a single wide button rather than a small one
 * in the panel header.
 */
function uniqueDraftId(): string {
  return typeof globalThis.crypto?.randomUUID === "function"
    ? globalThis.crypto.randomUUID()
    : `${Date.now()}-${cryptoRandomHex(8)}`;
}

function validateQuestRevisionDraft(
  draft: QuestRevisionDraftInput,
): string | null {
  const reason = draft.reason.trim();
  if (reason.length < 4) {
    return "Add a revision reason with at least 4 characters.";
  }
  if (!draft.startDate || !draft.endDate) {
    return "Choose a future start and end time in Bangkok time.";
  }
  const start = new Date(
    bangkokDateTimeInputToISOString(draft.startDate),
  ).getTime();
  const end = new Date(
    bangkokDateTimeInputToISOString(draft.endDate),
  ).getTime();
  if (!Number.isFinite(start) || !Number.isFinite(end)) {
    return "Choose valid revision dates.";
  }
  if (start <= Date.now()) {
    return "The revision start time must be in the future.";
  }
  if (end <= start) {
    return "The revision end time must be after its start time.";
  }
  return null;
}

export type QuestTableView = "list" | "create" | "edit";

export default function QuestTable({
  view = "list",
  questId,
}: {
  view?: QuestTableView;
  questId?: string;
}) {
  const cardList = useAdminCardList();
  const queryClient = useQueryClient();
  const { role } = usePermissions();
  const canEditCampaign = role === "super_admin";
  const canEditTasks = role === "super_admin";
  const canInspectEffectiveTasks = role === "super_admin";

  // Consent for a live reward change, held in a ref so the value the mutation
  // reads is the one the operator just confirmed rather than a re-render away.
  const liveRewardChangeConfirmedRef = useRef(false);
  const [liveRewardPromptOpen, setLiveRewardPromptOpen] = useState(false);
  const [selectedQuestId, setSelectedQuestId] = useState<string | null>(
    questId ?? null,
  );
  const [creatingNew, setCreatingNew] = useState(view === "create");
  const [campaignDraft, setCampaignDraft] = useState<CampaignDraft>(
    makeCampaignDraft(null),
  );
  const [taskDrafts, setRawTaskDrafts] = useState<TaskDraft[]>([]);
  /**
   * Every write to the task list passes through here.
   *
   * A BACKUP row the operator edits becomes their own task — their rule: a
   * task they wrote is core, backup is secondary, core replaces backup. Doing
   * that here rather than in each of the two dozen field handlers means a
   * handler added later cannot leave a row marked BACKUP while showing what
   * the operator typed, which would drop their work at save time.
   */
  const setTaskDrafts = useCallback<Dispatch<SetStateAction<TaskDraft[]>>>(
    (update) =>
      setRawTaskDrafts((current) =>
        adoptTouchedBackupDrafts(
          current,
          typeof update === "function"
            ? (update as (previous: TaskDraft[]) => TaskDraft[])(current)
            : update,
        ),
      ),
    [],
  );
  /**
   * Backup brands this quest switches off. Not a delete — a backup row is not
   * stored on the quest — so the list travels to the server, which drops those
   * brands from BOTH the customer catalogue and the score.
   */
  const [hiddenBackupOfferIds, setHiddenBackupOfferIds] = useState<string[]>(
    [],
  );
  const [taskConfigDraft, setTaskConfigDraft] = useState<TaskConfigDraft>(
    makeTaskConfigDraft(null),
  );
  const [referralCapAutoFilled, setReferralCapAutoFilled] = useState(false);
  const [rewardDrafts, setRewardDrafts] = useState<RewardDraft[]>([]);
  const [rewardDistributionDraft, setRewardDistributionDraft] =
    useState<RewardDistributionDraft>(makeRewardDistributionDraft(null));
  const [detailsOpen, setDetailsOpen] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [revisionDraft, setRevisionDraft] = useState<QuestRevisionDraftInput>(
    EMPTY_QUEST_REVISION_DRAFT,
  );
  const [revisionFeedbackByQuest, setRevisionFeedbackByQuest] = useState<
    Record<string, QuestRevisionResponse>
  >({});
  const [revisionError, setRevisionError] = useState<string | null>(null);
  const [publishError, setPublishError] = useState<string | null>(null);
  const [hasIncompleteSettingsSave, setHasIncompleteSettingsSave] =
    useState(false);
  const [offerLookup, setOfferLookup] = useState<Record<string, Offer>>({});
  // Flag off keeps the historical landing tab so the old layout is
  // byte-identical; on, the flow starts at step 1 as an operator expects.
  const stepperEnabled = isQuestStepperEnabled();
  const [launchReviewOpen, setLaunchReviewOpen] = useState(false);
  /** Quest list toolbar: search text, status filter, and the page shown. */
  const [listSearch, setListSearch] = useState("");
  const [listStatus, setListStatus] = useState<QuestListStatusFilter>("");
  const [listPage, setListPage] = useState(1);
  /** Which task is being dragged, and which row it is hovering over. */
  const [taskDragFrom, setTaskDragFrom] = useState<number | null>(null);
  const [taskDragOver, setTaskDragOver] = useState<number | null>(null);
  /*
   * `?panel=winners` is the quest list's shortcut landing here. Without it the
   * shortcut would drop the operator on step 1 of the editor and make them
   * find the winner list themselves, which is the click it exists to save.
   */
  const searchParams = useSearchParams();
  const [activeDetailTab, setActiveDetailTab] = useState<QuestDetailTab>(
    searchParams?.get("panel") === "winners"
      ? "leaderboard"
      : stepperEnabled
        ? "general"
        : "tasks",
  );
  const campaignRequestRef = useRef<QuestCampaignRequest | null>(null);
  const revisionRequestRef = useRef<IdempotentQuestCommand | null>(null);
  const publishRequestRef = useRef<IdempotentQuestCommand | null>(null);
  const committedCampaignRef = useRef<{
    draftFingerprint: string;
    quest: ResponseQuestDate;
    taskKeySourceTasks?: QuestTask[];
    campaignTasks?: QuestTask[];
    taskFingerprint?: string;
    taskQuest?: ResponseQuestDate;
    taskRewardModel?: QuestRewardModel;
  } | null>(null);

  const questsQuery = useQuery({
    queryKey: questListQueryKey,
    queryFn: fetchAdminQuests,
  });
  const quests = questsQuery.data ?? EMPTY_QUESTS;
  const managementCapabilitiesQuery = useQuery({
    queryKey: questManagementCapabilitiesQueryKey,
    queryFn: fetchQuestManagementCapabilities,
  });
  const directCreateEnabled =
    managementCapabilitiesQuery.data?.direct_create_enabled === true;

  const selectedQuest = useMemo(() => {
    if (view === "list") return null;
    if (creatingNew) return null;
    if (selectedQuestId) {
      return quests.find((quest) => quest._id === selectedQuestId) ?? null;
    }
    return null;
  }, [creatingNew, quests, selectedQuestId, view]);

  /**
   * Advisory problems the API reports on an already-running quest.
   *
   * Defensive on purpose: a server that predates `config_warnings` simply omits
   * it, and "missing" must read as "no warnings" rather than putting a box on
   * every quest. Entries without a message are dropped for the same reason —
   * an empty bullet tells the operator nothing and costs them trust in the
   * whole strip.
   */
  const questConfigWarnings = useMemo<QuestConfigWarning[]>(() => {
    const raw = selectedQuest?.config_warnings;
    if (!Array.isArray(raw)) return [];
    return raw.filter(
      (warning): warning is QuestConfigWarning =>
        typeof warning?.message === "string" && warning.message.trim() !== "",
    );
  }, [selectedQuest]);

  const offersQuery = useQuery({
    queryKey: offersListQueryKey(OFFERS_QUERY),
    queryFn: () => fetchOffersList(OFFERS_QUERY),
    enabled: view !== "list",
    staleTime: 30_000,
  });
  const offers = offersQuery.data?.data ?? EMPTY_OFFERS;
  const membershipTiersQuery = useQuery({
    queryKey: ["admin", "membership", "tiers", "quest-audience"],
    queryFn: getMembershipTiers,
    enabled: view !== "list",
    staleTime: 30_000,
  });
  const membershipTiers = membershipTiersQuery.data ?? EMPTY_MEMBERSHIP_TIERS;
  const offersById = useMemo(() => {
    const map = new Map<string, Offer>();
    for (const offer of offers) {
      map.set(offer._id, offer);
    }
    for (const offer of Object.values(offerLookup)) {
      map.set(offer._id, offer);
    }
    for (const task of selectedQuest?.tasks ?? []) {
      const embedded = getTaskOffer(task);
      if (embedded) {
        map.set(embedded._id, embedded);
      }
    }
    return map;
  }, [offerLookup, offers, selectedQuest]);

  const deeplinkSummaryQuery = useQuery({
    queryKey: questTaskDeeplinkSummaryQueryKey(selectedQuest?._id ?? ""),
    queryFn: () => fetchQuestTaskDeeplinkSummary(selectedQuest?._id ?? ""),
    enabled: view !== "list" && Boolean(selectedQuest?._id),
  });
  const deeplinkSummaries = deeplinkSummaryQuery.data?.data ?? [];

  const taskInsightsQuery = useQuery({
    queryKey: questTaskInsightsQueryKey(selectedQuest?._id ?? ""),
    queryFn: () => fetchQuestTaskInsights(selectedQuest?._id ?? ""),
    enabled: view !== "list" && !creatingNew && Boolean(selectedQuest?._id),
  });
  const taskInsights: QuestTaskInsightRow[] =
    taskInsightsQuery.data?.tasks ?? [];
  const taskInsightsUnavailable = taskInsightsQuery.isError;

  const effectiveTasksQuery = useQuery({
    queryKey: questEffectiveTasksQueryKey(selectedQuest?._id ?? ""),
    queryFn: () => fetchQuestEffectiveTasks(selectedQuest?._id ?? ""),
    enabled:
      canInspectEffectiveTasks &&
      view !== "list" &&
      !creatingNew &&
      Boolean(selectedQuest?._id),
  });
  // Never authorize writes from stale capabilities after a failed refresh.
  const effectiveTaskCatalog = effectiveTasksQuery.isError
    ? undefined
    : effectiveTasksQuery.data;

  const leaderboardQuery = useQuery({
    queryKey: questLeaderboardQueryKey(selectedQuest?._id ?? ""),
    queryFn: () => fetchQuestLeaderboard(selectedQuest?._id ?? ""),
    enabled: view === "edit" && Boolean(selectedQuest?._id),
  });
  const leaderboardRows = leaderboardQuery.data?.data ?? [];
  const leaderboardRewards = leaderboardQuery.data?.rewards ?? [];
  const isLatestAvailableLeaderboard =
    leaderboardQuery.data?.data_source === "latest_available";

  /*
   * Whether this round's winner list may be read as an answer. Derived from
   * the quest's own dates, so it needs no extra request and cannot drift out
   * of step with what the payout job will do.
   */
  const winnerGate = useMemo<QuestWinnerGate>(
    () =>
      questWinnerGate({
        startDate: selectedQuest?.start_date ?? "",
        endDate: selectedQuest?.end_date ?? "",
        rewardDistributionDelayDays:
          selectedQuest?.reward_distribution_delay_days,
        rewardDistributionScheduledAt:
          selectedQuest?.reward_distribution_scheduled_at,
        rewardStatus: selectedQuest?.reward_status,
        hasReferralPurchaseTask: questHasReferralPurchaseTask(selectedQuest),
      }),
    [selectedQuest],
  );

  const activeQuestId = selectedQuest?._id ?? null;
  const [draftSourceQuestId, setDraftSourceQuestId] = useState<string | null>(
    null,
  );
  if (!creatingNew && activeQuestId && activeQuestId !== draftSourceQuestId) {
    setDraftSourceQuestId(activeQuestId);
    setCampaignDraft(makeCampaignDraft(selectedQuest));
    setTaskDrafts(makeTaskDrafts(selectedQuest));
    setHiddenBackupOfferIds(selectedQuest?.hidden_backup_offer_ids ?? []);
    setTaskConfigDraft(makeTaskConfigDraft(selectedQuest));
    setReferralCapAutoFilled(false);
    setRewardDrafts(makeRewardDrafts(selectedQuest));
    setRewardDistributionDraft(makeRewardDistributionDraft(selectedQuest));
    setSaveError(null);
  }

  /**
   * Fold the BACKUP set into the one task list.
   *
   * The server's catalogue is the merged customer view — the operator's stored
   * tasks AND the brands standing in for the ones they have not written. Only
   * the second kind is added here; the first is already in the editor.
   *
   * Render-phase rather than an effect, matching the draft hydration above,
   * and guarded by a signature so it runs when the catalogue or the hidden
   * list actually moves rather than on every render. A backup row the operator
   * has since adopted is dropped: it is their task now, and the catalogue only
   * learns that after the next save.
   */
  const backupCatalogTasks = useMemo(
    () =>
      (effectiveTaskCatalog?.tasks ?? []).filter(
        (task) => task.source !== "quest_task",
      ),
    [effectiveTaskCatalog],
  );
  const backupSourceSignature = effectiveTaskCatalog
    ? JSON.stringify([
        backupCatalogTasks.map((task) => task.task_key),
        hiddenBackupOfferIds,
      ])
    : null;
  const [loadedBackupSignature, setLoadedBackupSignature] = useState<
    string | null
  >(null);
  if (
    !creatingNew &&
    backupSourceSignature &&
    backupSourceSignature !== loadedBackupSignature
  ) {
    setLoadedBackupSignature(backupSourceSignature);
    setRawTaskDrafts((current) => {
      const own = ownTaskDrafts(current);
      const covered = new Set(
        own.map((task) => task.offer).filter(Boolean) as string[],
      );
      return [
        ...own,
        ...makeBackupTaskDrafts(backupCatalogTasks, own.length).filter(
          (draft) =>
            !hiddenBackupOfferIds.includes(draft.backup?.offer ?? "") &&
            !covered.has(draft.backup?.offer ?? ""),
        ),
      ];
    });
  }

  const campaignBaseline = useMemo(
    () => makeCampaignDraft(selectedQuest),
    [selectedQuest],
  );
  const tasksBaseline = useMemo(
    () => ({
      ...buildTaskConfigPayload(makeTaskConfigDraft(selectedQuest)),
      tasks: buildQuestTaskPayloads(makeTaskDrafts(selectedQuest), offersById),
      hidden_backup_offer_ids: selectedQuest?.hidden_backup_offer_ids ?? [],
    }),
    [selectedQuest, offersById],
  );
  const taskConfigPayload = useMemo(
    () => buildTaskConfigPayload(taskConfigDraft),
    [taskConfigDraft],
  );
  /**
   * The rows that are actually saved. Backup rows are the server's, not the
   * operator's — saving one would turn every brand in the shop catalogue into
   * a task they never wrote.
   */
  const ownDrafts = useMemo(() => ownTaskDrafts(taskDrafts), [taskDrafts]);
  const currentTaskPayloads = useMemo(
    () =>
      ownDrafts.every((task) => task.task_type)
        ? buildQuestTaskPayloads(ownDrafts, offersById)
        : null,
    [ownDrafts, offersById],
  );
  const rewardsBaseline = useMemo(
    () =>
      buildQuestRewardSavePayload(
        makeRewardDrafts(selectedQuest),
        makeRewardDistributionDraft(selectedQuest),
      ),
    [selectedQuest],
  );
  const rewardsPayload = useMemo(
    () => buildQuestRewardSavePayload(rewardDrafts, rewardDistributionDraft),
    [rewardDrafts, rewardDistributionDraft],
  );
  const campaignDirty =
    creatingNew || !sameJson(campaignDraft, campaignBaseline);
  const tasksDirty = !sameJson(
    currentTaskPayloads
      ? {
          ...taskConfigPayload,
          tasks: currentTaskPayloads,
          hidden_backup_offer_ids: hiddenBackupOfferIds,
        }
      : {
          ...taskConfigPayload,
          drafts: ownDrafts,
          hidden_backup_offer_ids: hiddenBackupOfferIds,
        },
    tasksBaseline,
  );
  const rewardsDirty = !sameJson(rewardsPayload, rewardsBaseline);
  /*
    The name box shows the suggestion as its value rather than as a
    placeholder, so what an operator reads is what gets saved. No "touched"
    flag and no effect: the draft holds only what was actually typed, and the
    suggestion fills in whenever that is empty. A quest created before this
    field existed therefore picks up a name the next time it is saved.
  */
  const suggestedQuestName = defaultQuestName(campaignDraft.startDate);
  const questNameValue = campaignDraft.name || suggestedQuestName;
  const questNameForSave = questNameValue.trim();

  /*
    One message per task, so a frame can state its own problem. The save gate
    still needs a single answer, and takes the first of them — the same message
    validateQuestTasks would have returned.
  */
  // Own rows only: a backup row is the server's, and holding it to the
  // editor's rules would show "needs a brand" on a brand the operator never
  // chose. Own rows come first, so `taskErrors[index]` still lines up.
  const taskErrors = questTaskErrors(ownDrafts, offersById);
  /*
    Audience and the per-user caps belong to no single task, so they keep a
    message of their own next to the frame that sets them. Everything else
    now reads inside the task it is about.
  */
  // The referral cap is a campaign term: it freezes when the quest starts,
  // exactly when `can_edit_task_economics` turns false (the live flag reaches
  // task rows only). Same signal that disables the input below.
  const referralCapLocked =
    !creatingNew &&
    effectiveTaskCatalog?.capabilities?.can_edit_task_economics === false;
  const hasEnabledReferralTask = enabledReferralTaskCount(ownDrafts) > 0;
  const revisionsEnabled =
    effectiveTaskCatalog?.revision_workflow?.workflow_enabled === true;
  const taskConfigError = validateTaskConfig(taskConfigDraft, ownDrafts, {
    capLocked: referralCapLocked,
    revisionsEnabled,
    // What the quest has stored now: the server compares against the same.
    storedTasks: selectedQuest?.tasks ?? [],
  });
  const taskValidationError = taskErrors.find(Boolean) ?? taskConfigError;
  const rewardValidationError =
    validateQuestRewards(rewardDrafts) ??
    validateQuestRewardDistribution(rewardDistributionDraft);
  const bannerValidationError =
    creatingNew && !hasCompleteQuestBannerSet(campaignDraft)
      ? QUEST_BANNERS_REQUIRED_MESSAGE
      : null;
  const scheduleValidationError =
    creatingNew && campaignDraft.startDate && campaignDraft.endDate
      ? validateQuestCreateSchedule(
          bangkokDateTimeInputToISOString(campaignDraft.startDate),
          bangkokDateTimeInputToISOString(campaignDraft.endDate),
        )
      : null;
  /**
   * Readiness for the three-step rail. Derived from the same drafts the save
   * chain reads, so an amber step always reflects what would actually be sent.
   *
   * Banners count only while creating: on an existing quest the artwork is
   * already stored and is not a browser File, so requiring one would leave
   * every edit permanently amber.
   */
  const stepperStepId: QuestStepId =
    activeDetailTab === "leaderboard"
      ? "tasks"
      : (activeDetailTab as QuestStepId);

  const runSaveAll = () => {
    if (rewardsNeedLiveAcknowledgement && rewardsDirty) {
      setLiveRewardPromptOpen(true);
      return;
    }
    liveRewardChangeConfirmedRef.current = false;
    saveAllMutation.mutate();
  };

  const derivedCampaignStatus =
    campaignDraft.startDate && campaignDraft.endDate
      ? deriveQuestStatus(
          bangkokDateTimeInputToISOString(campaignDraft.startDate),
          bangkokDateTimeInputToISOString(campaignDraft.endDate),
        )
      : "scheduled";
  const questStepperStates = useMemo(
    () =>
      questStepStates({
        startDate: campaignDraft.startDate,
        endDate: campaignDraft.endDate,
        // Creating asks whether files have been picked; editing asks whether
        // the quest will have artwork once saved. Passing `true` on edit — the
        // shape this replaced — meant step 1 reported artwork it never read,
        // which is how GGQ June 2026 shows "Dates and artwork set" above four
        // empty slots.
        banners: creatingNew
          ? {
              mainEn: hasCompleteQuestBannerSet(campaignDraft),
              mainTh: hasCompleteQuestBannerSet(campaignDraft),
              subLeftEn: hasCompleteQuestBannerSet(campaignDraft),
              subLeftTh: hasCompleteQuestBannerSet(campaignDraft),
            }
          : questRequiredBannerPresence(selectedQuest, campaignDraft),
        rewardTierCount: rewardDrafts.length,
        // sumRewardTotal formats for display; readiness needs the number.
        rewardTotalTHB: rewardsPayload.rewards.reduce(
          (total, tier) => total + Number(tier.reward ?? 0),
          0,
        ),
        taskCount: taskDrafts.length,
        // The five-task bar is the server's PRE-START rule. A running quest
        // only has to keep one, and an ended one has no rule at all, so the
        // rail is told where the quest is rather than assuming it is being
        // created. Saying "needs at least 5" beside a Save that succeeds is
        // how an operator learns to disbelieve the colour.
        questStatus: creatingNew ? undefined : derivedCampaignStatus,
      }),
    [
      campaignDraft,
      creatingNew,
      derivedCampaignStatus,
      rewardDrafts,
      rewardsPayload,
      selectedQuest,
      taskDrafts,
    ],
  );
  const combinedDirty =
    campaignDirty || tasksDirty || rewardsDirty || hasIncompleteSettingsSave;
  const scheduleAdvisory = questScheduleAdvisory({
    status: derivedCampaignStatus,
    creatingNew,
  });

  const saveAllMutation = useMutation({
    mutationFn: async () => {
      const committedCampaign = committedCampaignRef.current;
      const campaignIdentity = committedCampaign?.quest ?? selectedQuest;
      const isInitialCreate = creatingNew && !committedCampaign;
      const questIdForSave = isInitialCreate
        ? null
        : (campaignIdentity?._id ?? selectedQuestId);
      const campaignInput = {
        campaignRevision: isInitialCreate
          ? 0
          : (campaignIdentity?.campaign_revision ?? 0),
        configRevision: isInitialCreate
          ? 0
          : (campaignIdentity?.config_revision ?? 0),
        questId: questIdForSave,
        name: questNameForSave,
        startDate: bangkokDateTimeInputToISOString(campaignDraft.startDate),
        endDate: bangkokDateTimeInputToISOString(campaignDraft.endDate),
        questType: campaignDraft.questType,
        descriptionEn: campaignDraft.descriptionEn,
        descriptionTh: campaignDraft.descriptionTh,
        facebookPage: campaignDraft.facebookPage,
        facebookPost: campaignDraft.facebookPost,
        line: campaignDraft.line,
        bannerEn: campaignDraft.bannerEn,
        bannerTh: campaignDraft.bannerTh,
        subBannerEn: campaignDraft.subBannerEn,
        subBannerTh: campaignDraft.subBannerTh,
        subBannerRightEn: campaignDraft.subBannerRightEn,
        subBannerRightTh: campaignDraft.subBannerRightTh,
        cardBannerEn: campaignDraft.cardBannerEn,
        cardBannerTh: campaignDraft.cardBannerTh,
      };
      const draftFingerprint = questCampaignFingerprint({
        ...campaignInput,
        campaignRevision: 0,
        configRevision: 0,
        questId: null,
      });
      let campaign =
        committedCampaign?.draftFingerprint === draftFingerprint
          ? committedCampaign.quest
          : null;
      const didSaveCampaignStage = !campaign;
      const taskKeySourceTasks = didSaveCampaignStage
        ? campaignIdentity?.tasks
        : (committedCampaign?.taskKeySourceTasks ?? campaignIdentity?.tasks);
      if (!campaign) {
        const fingerprint = questCampaignFingerprint(campaignInput);
        campaignRequestRef.current = nextQuestCampaignRequest(
          campaignRequestRef.current,
          fingerprint,
        );
        const fd = buildQuestCampaignFormData({
          ...campaignInput,
          requestKey: campaignRequestRef.current.requestKey,
        });
        campaign = await saveQuestCampaign(fd);
        committedCampaignRef.current = {
          draftFingerprint,
          quest: campaign,
          taskKeySourceTasks,
          campaignTasks: campaign.tasks,
        };

        // Adopt a committed create before saving its settings. Pinning both the
        // draft source and id preserves in-progress task/reward drafts, while a
        // later campaign change becomes an id+revision CAS update instead of a
        // second deterministic create.
        queryClient.setQueryData<ResponseQuestDate[]>(
          questListQueryKey,
          (current = []) => [
            campaign!,
            ...current.filter((item) => item._id !== campaign!._id),
          ],
        );
        setSelectedQuestId(campaign._id);
        setDraftSourceQuestId(campaign._id);
        setCreatingNew(false);
        setHasIncompleteSettingsSave(true);
      }
      const campaignTasks = didSaveCampaignStage
        ? campaign.tasks
        : (committedCampaign?.campaignTasks ?? campaign.tasks);

      const draftTaskPayloads =
        currentTaskPayloads ?? buildQuestTaskPayloads(ownDrafts, offersById);
      const campaignTaskPayloads = adoptCommittedQuestTaskKeys(
        draftTaskPayloads,
        taskKeySourceTasks,
        campaignTasks,
      );
      const taskRewardModel: QuestRewardModel = resolveQuestRewardModel({
        questType: campaignDraft.questType,
        hasAdvancedTasks: ownDrafts.some(
          (task) =>
            task.task_type === "friend_referral" ||
            task.task_type === "spend_target",
        ),
        hasNarrowAudience: taskConfigPayload.audience.kind !== "all",
        hasRewardCaps:
          taskConfigPayload.reward_caps.max_awards_per_user !== null ||
          taskConfigPayload.reward_caps.max_referrals_per_user !== null,
        isInitialCreate,
        committedRewardModel: committedCampaign?.taskRewardModel,
        campaignRewardModel: campaign.reward_model,
      });
      const taskPayload: QuestTaskConfigSavePayload = {
        reward_model: taskRewardModel,
        expected_config_revision: Number(campaign.config_revision ?? 0),
        timezone: "Asia/Bangkok",
        audience: taskConfigPayload.audience,
        reward_caps: taskConfigPayload.reward_caps,
        // A schedule revision rotates task identities atomically in the
        // campaign endpoint. Adopt those committed keys before the task save
        // so its config CAS continues from the server's new identity set.
        tasks: campaignTaskPayloads,
        hidden_backup_offer_ids: hiddenBackupOfferIds,
      };
      const taskFingerprint = JSON.stringify({
        ...taskPayload,
        expected_config_revision: 0,
      });
      const hasCommittedTaskStage = Boolean(
        committedCampaign?.taskFingerprint === taskFingerprint &&
        committedCampaign.taskQuest,
      );
      const mustSaveTaskStage =
        isInitialCreate ||
        tasksDirty ||
        Boolean(committedCampaign && !committedCampaign.taskFingerprint);
      const didSaveTaskStage = !hasCommittedTaskStage && mustSaveTaskStage;
      const taskQuest = hasCommittedTaskStage
        ? (committedCampaign?.taskQuest ?? campaign)
        : didSaveTaskStage
          ? await saveQuestTasks(campaign._id, taskPayload)
          : campaign;
      const committedTaskPayloads = didSaveTaskStage
        ? adoptSavedQuestTaskKeys(campaignTaskPayloads, taskQuest.tasks)
        : campaignTaskPayloads;
      const committedTaskFingerprint = JSON.stringify({
        ...taskPayload,
        expected_config_revision: 0,
        tasks: committedTaskPayloads,
      });
      if (didSaveTaskStage && taskQuest.tasks?.length === ownDrafts.length) {
        const savedTaskKeys = taskQuest.tasks.map((task) => task.task_key);
        // Positional, over the operator's OWN rows only: backup rows are not
        // in the saved list, so counting them would shift every key by one.
        setRawTaskDrafts((current) => {
          let own = -1;
          return ownTaskDrafts(current).length === savedTaskKeys.length
            ? current.map((task) =>
                task.backup
                  ? task
                  : {
                      ...task,
                      task_key: savedTaskKeys[++own] ?? task.task_key,
                    },
              )
            : current;
        });
      }
      committedCampaignRef.current = {
        draftFingerprint,
        quest: {
          ...taskQuest,
          ...campaign,
          config_revision: Math.max(
            Number(taskQuest.config_revision ?? 0),
            Number(campaign.config_revision ?? 0),
          ),
          tasks: taskQuest.tasks ?? campaign.tasks,
        },
        taskKeySourceTasks,
        campaignTasks,
        taskFingerprint: committedTaskFingerprint,
        taskQuest,
        taskRewardModel,
      };
      const rewardQuest = await saveQuestRewards(campaign._id, {
        ...rewardsPayload,
        expected_config_revision: Number(
          taskQuest.config_revision ?? campaign.config_revision ?? 0,
        ),
        // Only ever true once the operator has confirmed the live-change
        // dialog. Defaulting this to the campaign being live would have the
        // client grant its own consent, which is the opposite of the point.
        ...(liveRewardChangeConfirmedRef.current
          ? { acknowledge_live_reward_change: true }
          : {}),
      });
      return {
        ...campaign,
        ...taskQuest,
        ...rewardQuest,
        tasks: taskQuest.tasks ?? campaign.tasks,
        rewards: rewardQuest.rewards ?? campaign.rewards,
      };
    },
    onSuccess: (quest) => {
      queryClient.setQueryData<ResponseQuestDate[]>(
        questListQueryKey,
        (current = []) => [
          quest,
          ...current.filter((item) => item._id !== quest._id),
        ],
      );
      setCreatingNew(false);
      setSelectedQuestId(quest._id);
      setDraftSourceQuestId(null);
      setHasIncompleteSettingsSave(false);
      committedCampaignRef.current = null;
      setSaveError(null);
      void queryClient.invalidateQueries({ queryKey: questListQueryKey });
      void queryClient.invalidateQueries({
        queryKey: questTaskDeeplinkSummaryQueryKey(quest._id),
      });
      void queryClient.invalidateQueries({
        queryKey: questEffectiveTasksQueryKey(quest._id),
      });
      void queryClient.invalidateQueries({
        queryKey: questLeaderboardQueryKey(quest._id),
      });
    },
    onError: (error) => {
      setSaveError(questTaskSaveErrorMessage(error, revisionsEnabled));
    },
  });

  const createRevisionMutation = useMutation({
    mutationFn: async () => {
      if (!selectedQuest) {
        throw new Error("Select a source Quest before creating a revision.");
      }
      const validationError = validateQuestRevisionDraft(revisionDraft);
      if (validationError) throw new Error(validationError);
      const commandInput = {
        sourceQuestId: selectedQuest._id,
        expectedCampaignRevision: Number(selectedQuest.campaign_revision ?? 0),
        expectedConfigRevision: Number(selectedQuest.config_revision ?? 0),
        startDate: bangkokDateTimeInputToISOString(revisionDraft.startDate),
        endDate: bangkokDateTimeInputToISOString(revisionDraft.endDate),
        reason: revisionDraft.reason.trim(),
      };
      const fingerprint = JSON.stringify(commandInput);
      revisionRequestRef.current = nextIdempotentQuestCommand(
        revisionRequestRef.current,
        fingerprint,
        "quest-revision",
      );
      return createQuestRevision(selectedQuest._id, {
        request_key: revisionRequestRef.current.requestKey,
        expected_campaign_revision: commandInput.expectedCampaignRevision,
        expected_config_revision: commandInput.expectedConfigRevision,
        start_date: commandInput.startDate,
        end_date: commandInput.endDate,
        reason: commandInput.reason,
      });
    },
    onSuccess: (response) => {
      const draft = response.quest;
      setRevisionFeedbackByQuest((current) => ({
        ...current,
        [draft._id]: response,
      }));
      queryClient.setQueryData<ResponseQuestDate[]>(
        questListQueryKey,
        (current = []) => [
          draft,
          ...current.filter((item) => item._id !== draft._id),
        ],
      );
      setRevisionError(null);
      setSelectedQuestId(draft._id);
      setDraftSourceQuestId(null);
      void queryClient.invalidateQueries({ queryKey: questListQueryKey });
      void queryClient.invalidateQueries({
        queryKey: questEffectiveTasksQueryKey(draft._id),
      });
    },
    onError: (error) => {
      setRevisionError(
        getApiErrorMessage(
          error,
          "Couldn't create the future Quest revision. Review the schedule and retry.",
        ),
      );
    },
  });

  const publishRevisionMutation = useMutation({
    mutationFn: async () => {
      if (!selectedQuest || selectedQuest.publication_status !== "draft") {
        throw new Error("Only a selected Quest revision draft can publish.");
      }
      const commandInput = {
        questId: selectedQuest._id,
        expectedCampaignRevision: Number(selectedQuest.campaign_revision ?? 0),
        expectedConfigRevision: Number(selectedQuest.config_revision ?? 0),
      };
      const fingerprint = JSON.stringify(commandInput);
      publishRequestRef.current = nextIdempotentQuestCommand(
        publishRequestRef.current,
        fingerprint,
        "quest-publish",
      );
      return publishQuestRevision(selectedQuest._id, {
        request_key: publishRequestRef.current.requestKey,
        expected_campaign_revision: commandInput.expectedCampaignRevision,
        expected_config_revision: commandInput.expectedConfigRevision,
      });
    },
    onSuccess: (response) => {
      const published = response.quest;
      queryClient.setQueryData<ResponseQuestDate[]>(
        questListQueryKey,
        (current = []) =>
          current.map((item) =>
            item._id === published._id ? published : item,
          ),
      );
      setRevisionFeedbackByQuest((current) => {
        const next = { ...current };
        delete next[published._id];
        return next;
      });
      setPublishError(null);
      setDraftSourceQuestId(null);
      void queryClient.invalidateQueries({ queryKey: questListQueryKey });
      void queryClient.invalidateQueries({
        queryKey: questEffectiveTasksQueryKey(published._id),
      });
    },
    onError: (error) => {
      setPublishError(
        getApiErrorMessage(
          error,
          "Couldn't publish the Quest revision. Reload readiness and retry.",
        ),
      );
    },
  });

  const addTask = () => {
    setTaskDrafts((current) => [
      ...current,
      {
        clientId: `new-task-${uniqueDraftId()}`,
        task_type: null,
        points: 50,
        sort_order: current.length,
        enabled: true,
        wording_en: "",
        wording_th: "",
        notes: "",
      },
    ]);
  };

  const updateTaskType = (index: number, taskType: QuestTaskType) => {
    const nextTasks = taskDrafts.map((task, i) =>
      i === index ? switchQuestTaskType(task, taskType) : task,
    );
    setTaskDrafts(nextTasks);
    if (canEditQuestEligibility) {
      const synced = syncReferralCapForTasks(
        taskConfigDraft,
        referralCapAutoFilled,
        nextTasks,
        taskType,
      );
      setTaskConfigDraft(synced.draft);
      setReferralCapAutoFilled(synced.autoFilled);
    }
  };

  const updateTaskOffer = (index: number, offer: Offer) => {
    setOfferLookup((current) => ({ ...current, [offer._id]: offer }));
    setTaskDrafts((current) =>
      current.map((task, i) => {
        if (i !== index) return task;
        const previousOffer = task.offer
          ? offersById.get(task.offer)
          : undefined;
        const previousEnDefault = defaultQuestTaskWording(previousOffer, "en");
        const previousThDefault = defaultQuestTaskWording(previousOffer, "th");
        const replaceEn = shouldReplaceQuestWording(
          task.wording_en,
          previousEnDefault,
        );
        const replaceTh = shouldReplaceQuestWording(
          task.wording_th,
          previousThDefault,
        );
        return {
          ...task,
          task_type: "brand_purchase" as const,
          offer: offer._id,
          offer_id: offer.offer_id,
          merchant_id: offer.merchant_id,
          points:
            Number(task.points) >= 2 && Number(task.points) <= 10000
              ? Number(task.points)
              : defaultQuestTaskPoints(offer),
          wording_en: replaceEn ? "" : (task.wording_en ?? ""),
          wording_th: replaceTh ? "" : (task.wording_th ?? ""),
        };
      }),
    );
  };

  /**
   * Lift the dragged task out and insert it at the drop position.
   *
   * Not a swap. The Up/Down buttons this replaces swapped neighbours, which is
   * indistinguishable from a move over one place — but dragging row 1 onto
   * row 5 has to leave rows 2–5 in their existing order, and a swap would
   * fling row 5 to the top instead.
   */
  const reorderTask = (from: number, to: number) => {
    setTaskDrafts((current) => {
      if (
        from === to ||
        from < 0 ||
        to < 0 ||
        from >= current.length ||
        to >= current.length
      ) {
        return current;
      }
      const next = [...current];
      const [lifted] = next.splice(from, 1);
      next.splice(to, 0, lifted);
      return next.map((task, i) => ({ ...task, sort_order: i }));
    });
  };

  /**
   * Remove a row.
   *
   * One of the operator's own tasks simply leaves the list. A BACKUP row has
   * nothing to delete — it is computed from the shop catalogue, not stored on
   * the quest — so it joins the quest's suppression list instead, which stops
   * the brand both showing to customers and paying into their score.
   */
  const removeTask = (index: number) => {
    const removed = taskDrafts[index];
    if (removed?.backup) {
      setHiddenBackupOfferIds((current) =>
        hiddenAfterRemoving(current, removed),
      );
    }
    const nextTasks = taskDrafts
      .filter((_, i) => i !== index)
      .map((task, i) => ({ ...task, sort_order: i }));
    setRawTaskDrafts((current) =>
      current
        .filter((_, i) => i !== index)
        .map((task, i) => ({ ...task, sort_order: i })),
    );
    if (canEditQuestEligibility) {
      const synced = syncReferralCapForTasks(
        taskConfigDraft,
        referralCapAutoFilled,
        nextTasks,
      );
      setTaskConfigDraft(synced.draft);
      setReferralCapAutoFilled(synced.autoFilled);
    }
  };

  /**
   * Rank is the row's position, not a typed value.
   *
   * A prize ladder is ordered by definition, so letting the number be edited
   * only created ways to break it — two rank 1s, or a gap at 3 — which the API
   * then rejected at save time with "a reward rank can only appear once".
   * Renumbering on every change means the field can be read-only and the
   * saved payload always matches what is on screen.
   */
  const renumberRewards = (rewards: RewardDraft[]): RewardDraft[] =>
    rewards.map((reward, index) => ({ ...reward, rank: index + 1 }));

  const addReward = () => {
    setRewardDrafts((current) =>
      renumberRewards([
        ...current,
        {
          clientId: `reward-new-${uniqueDraftId()}`,
          rank: current.length + 1,
          reward: 0,
          currency: "THB",
        },
      ]),
    );
  };

  const updateReward = (
    index: number,
    patch: Partial<Omit<RewardDraft, "clientId">>,
  ) => {
    setRewardDrafts((current) =>
      current.map((reward, i) =>
        i === index ? { ...reward, ...patch } : reward,
      ),
    );
  };

  const removeReward = (index: number) => {
    // Closing the gap keeps the ladder contiguous: removing 2nd place must
    // promote 3rd, not leave rank 3 with nothing above it.
    setRewardDrafts((current) =>
      renumberRewards(current.filter((_, i) => i !== index)),
    );
  };

  if (view === "list") {
    /*
      Laid out like the Brands table so the two lists in this admin read the
      same way: totals and page position in the header, a filter toolbar, a
      grey column header, and paging underneath.
    */
    const filteredQuests = filterQuestList(quests, listSearch, listStatus);
    const questPage = paginateQuestList(filteredQuests, listPage);

    return (
      <div className="min-w-0 overflow-hidden rounded-2xl border border-gray-200 bg-white dark:border-gray-800 dark:bg-white/[0.03]">
        <div className="border-b border-gray-100 px-4 py-5 sm:px-6 dark:border-gray-800">
          <div className="flex flex-col gap-6">
            <div className="flex flex-col gap-6 lg:flex-row lg:items-start lg:justify-between lg:gap-10">
              <div className="min-w-0 shrink-0 lg:max-w-md">
                <h3 className="text-base font-medium text-gray-800 dark:text-white/90">
                  Quest Management
                </h3>
                <p className="mt-1 text-sm text-gray-500 dark:text-gray-400">
                  Total: {questPage.total.toLocaleString()} quest
                  {questPage.total === 1 ? "" : "s"}
                  {questPage.totalPages > 1
                    ? ` · Page ${questPage.page} of ${questPage.totalPages}`
                    : ""}
                </p>
                <p className="text-theme-xs mt-1 text-gray-500 dark:text-gray-400">
                  One quest runs per month. Open a row to edit its schedule,
                  prize table, and brand tasks.
                </p>
              </div>
              <Link
                href="/quest/create"
                aria-disabled={!canEditCampaign || !directCreateEnabled}
                title={
                  !directCreateEnabled
                    ? "Direct creation is unavailable. Open a Quest and create a future revision."
                    : undefined
                }
                className={`bg-brand-500 shadow-theme-xs hover:bg-brand-600 inline-flex h-9 shrink-0 items-center justify-center rounded-lg px-4 text-sm font-medium text-white transition ${
                  canEditCampaign && directCreateEnabled
                    ? ""
                    : "pointer-events-none opacity-50"
                }`}
              >
                Create quest
              </Link>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <SearchBar
                id="quest-toolbar-search"
                type="search"
                autoComplete="off"
                placeholder="Search quest name or ID…"
                value={listSearch}
                onChange={(event) => {
                  // Back to page 1: a narrowed search otherwise leaves an
                  // operator on a page that no longer has anything on it.
                  setListSearch(event.target.value);
                  setListPage(1);
                }}
                className="w-[300px] max-w-full"
              />
              <SortByDropdown
                id="quest-toolbar-status"
                aria-label="Filter by status"
                value={listStatus}
                onChange={(event) => {
                  setListStatus(event.target.value as QuestListStatusFilter);
                  setListPage(1);
                }}
              >
                <option value="">All statuses</option>
                <option value="open">Active</option>
                <option value="scheduled">Scheduled</option>
                <option value="close">Closed</option>
              </SortByDropdown>
            </div>
          </div>
        </div>

        <div className={ADMIN_TABLE_SCROLL_CLASS}>
          {questsQuery.isLoading ? (
            <div className="p-6 text-sm text-gray-500">Loading quests...</div>
          ) : questsQuery.isError ? (
            <div role="alert" className="p-6 text-sm text-red-600">
              {getApiErrorMessage(
                questsQuery.error,
                "Couldn't load quests. Please retry or contact an administrator.",
              )}
            </div>
          ) : questPage.total === 0 ? (
            <NoData>
              {quests.length === 0
                ? "No quests found."
                : "No quests match this search."}
            </NoData>
          ) : cardList ? (
            <div className="flex flex-col gap-3 p-4">
              {questPage.rows.map((quest) => {
                const status = deriveQuestStatus(
                  quest.start_date,
                  quest.end_date,
                );
                const name = questListName(quest);
                return (
                  <AdminListCard
                    key={quest._id}
                    title={name}
                    status={
                      <span className="text-sm text-gray-800 dark:text-gray-200">
                        {questStatusLabel(status)}
                      </span>
                    }
                    facts={[
                      {
                        label: "Schedule",
                        value: `${formatBangkokDateTime(quest.start_date)} - ${formatBangkokDateTime(quest.end_date)}`,
                      },
                      {
                        label: "Tasks",
                        value: String(quest.tasks?.length ?? 0),
                      },
                    ]}
                    actions={
                      <Link
                        href={`/quest/${quest._id}/edit`}
                        className="text-brand-600 hover:text-brand-700 dark:text-brand-400 text-sm font-medium hover:underline"
                      >
                        Edit
                      </Link>
                    }
                  />
                );
              })}
              <div className="px-4 pb-5 sm:px-6">
                <TablePagination
                  page={questPage.page}
                  totalPages={questPage.totalPages}
                  firstShown={questPage.firstShown}
                  lastShown={questPage.lastShown}
                  total={questPage.total}
                  noun="quests"
                  onPageChange={setListPage}
                />
              </div>
            </div>
          ) : (
            <>
              <Table className="min-w-[760px]">
                <TableHeader className="bg-gray-50 dark:bg-white/[0.02]">
                  <TableRow>
                    <TableCell isHeader className={QUEST_LIST_HEADER_CLASS}>
                      #
                    </TableCell>
                    <TableCell isHeader className={QUEST_LIST_HEADER_CLASS}>
                      Campaign
                    </TableCell>
                    <TableCell isHeader className={QUEST_LIST_HEADER_CLASS}>
                      Schedule
                    </TableCell>
                    <TableCell isHeader className={QUEST_LIST_HEADER_CLASS}>
                      Status
                    </TableCell>
                    <TableCell
                      isHeader
                      className={`${QUEST_LIST_HEADER_CLASS} text-right`}
                    >
                      Tasks
                    </TableCell>
                    <TableCell
                      isHeader
                      className={`${QUEST_LIST_HEADER_CLASS} text-right`}
                    >
                      Actions
                    </TableCell>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {questPage.rows.map((quest, index) => {
                    const status = deriveQuestStatus(
                      quest.start_date,
                      quest.end_date,
                    );
                    const name = questListName(quest);
                    const rowWinnerGate = questWinnerGate({
                      startDate: quest.start_date,
                      endDate: quest.end_date,
                      rewardDistributionDelayDays:
                        quest.reward_distribution_delay_days,
                      rewardDistributionScheduledAt:
                        quest.reward_distribution_scheduled_at,
                      rewardStatus: quest.reward_status,
                      hasReferralPurchaseTask:
                        questHasReferralPurchaseTask(quest),
                    });
                    return (
                      <TableRow key={quest._id}>
                        <TableCell className="px-4 py-4 text-sm text-gray-500 tabular-nums sm:px-6 dark:text-gray-400">
                          {questPage.firstShown + index}
                        </TableCell>
                        <TableCell className="px-4 py-4 sm:px-6">
                          {/*
                            The name an operator gave the quest. This column
                            used to print the tail of the Mongo id, which told
                            nobody which campaign they were looking at.
                          */}
                          <span
                            className={`block text-sm font-medium ${
                              quest.name?.trim()
                                ? "text-gray-800 dark:text-white/90"
                                : "text-gray-400 italic dark:text-gray-500"
                            }`}
                          >
                            {name}
                          </span>
                          {quest.revision_number ? (
                            <span className="mt-0.5 block text-[11px] font-medium text-gray-500 dark:text-gray-400">
                              Revision {quest.revision_number} ·{" "}
                              {quest.publication_status ?? "legacy"}
                            </span>
                          ) : null}
                        </TableCell>
                        <TableCell className="px-4 py-4 text-sm text-gray-700 sm:px-6 dark:text-gray-300">
                          {formatBangkokDateTime(quest.start_date)} -{" "}
                          {formatBangkokDateTime(quest.end_date)}
                        </TableCell>
                        <TableCell className="px-4 py-4 sm:px-6">
                          <Badge
                            size="sm"
                            color={questStatusBadgeColor(status)}
                          >
                            {questStatusLabel(status)}
                          </Badge>
                        </TableCell>
                        <TableCell className="px-4 py-4 text-right text-sm text-gray-700 tabular-nums sm:px-6 dark:text-gray-300">
                          {quest.tasks?.length ?? 0}
                        </TableCell>
                        {/*
                          One Actions button per row, matching every other
                          admin table. A line of inline links grows wider each
                          time a destination is added; a menu does not, and the
                          gate wording has room to sit on the item itself.
                        */}
                        <TableCell className="relative px-4 py-4 text-right sm:px-6">
                          <RowActionsMenu
                            actions={[
                              {
                                key: "edit",
                                label: "Edit",
                                href: `/quest/${quest._id}/edit`,
                              },
                              {
                                /*
                                  The same gate the editor shows, one row per
                                  round, and stated on the item rather than in
                                  a tooltip — a hover-only answer is no answer
                                  on a touch screen.
                                */
                                key: "winners",
                                label: `${rowWinnerGate.open ? "🏆" : "⏳"} ${rowWinnerGate.title}`,
                                href: `/quest/${quest._id}/edit?panel=winners`,
                              },
                            ]}
                          />
                        </TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>

              <div className="px-4 pb-5 sm:px-6">
                <TablePagination
                  page={questPage.page}
                  totalPages={questPage.totalPages}
                  firstShown={questPage.firstShown}
                  lastShown={questPage.lastShown}
                  total={questPage.total}
                  noun="quests"
                  onPageChange={setListPage}
                />
              </div>
            </>
          )}
        </div>
      </div>
    );
  }

  if (
    creatingNew &&
    managementCapabilitiesQuery.isSuccess &&
    !directCreateEnabled
  ) {
    return (
      <div className="rounded-2xl border border-amber-300 bg-amber-50 p-6 text-sm text-amber-900 dark:border-amber-700 dark:bg-amber-950/30 dark:text-amber-200">
        <p>
          Direct Quest creation is disabled while revision workflow is active.
          Open an existing Quest and create a future revision instead.
        </p>
        <Link
          href="/quest"
          className="mt-4 inline-block font-medium underline underline-offset-2"
        >
          Back to quest list
        </Link>
      </div>
    );
  }

  if (view === "edit" && (questsQuery.isLoading || !selectedQuest)) {
    return (
      <div className="rounded-2xl border border-gray-200 bg-white p-8 text-center dark:border-gray-800 dark:bg-white/[0.03]">
        <p
          role={!questsQuery.isLoading ? "alert" : undefined}
          className="text-sm text-gray-600 dark:text-gray-300"
        >
          {questsQuery.isLoading
            ? "Loading quest…"
            : questsQuery.isError
              ? getApiErrorMessage(
                  questsQuery.error,
                  "Couldn't load this quest. Please retry or return to the quest list.",
                )
              : "Quest not found. It may have been removed."}
        </p>
        {!questsQuery.isLoading && (
          <Link
            href="/quest"
            className="text-brand-600 dark:text-brand-400 mt-4 inline-block text-sm font-medium hover:underline"
          >
            Back to quest list
          </Link>
        )}
      </div>
    );
  }

  const selectedQuestLabel = selectedQuest
    ? `${formatBangkokDateTime(selectedQuest.start_date)} - ${formatBangkokDateTime(selectedQuest.end_date)}`
    : "New Quest";
  const mutationCapabilities = effectiveTaskCatalog?.capabilities;
  const capabilityContractUnavailable =
    canInspectEffectiveTasks &&
    !creatingNew &&
    Boolean(selectedQuest) &&
    !mutationCapabilities;
  const canEditCampaignEconomics =
    canEditCampaign &&
    (creatingNew || mutationCapabilities?.can_edit_campaign_economics === true);
  // A running campaign no longer freezes task or reward economics — only a
  // closed earning window does. `*_live` is optional on the wire, so an older
  // server that omits it falls back to the stricter flag rather than opening
  // an editor the API would refuse.
  const canEditTaskEconomics =
    canEditTasks &&
    (creatingNew ||
      mutationCapabilities?.can_edit_task_economics === true ||
      mutationCapabilities?.can_edit_task_economics_live === true);
  const canEditRewards =
    canEditTasks &&
    (creatingNew ||
      mutationCapabilities?.can_edit_rewards === true ||
      mutationCapabilities?.can_edit_rewards_live === true);
  // Audience and per-user caps are NOT task economics. They are the terms an
  // entrant joined under, so the live unfreeze must not reach them — raising a
  // cap mid-campaign retroactively changes how much anyone could have earned.
  const canEditQuestEligibility =
    canEditTasks &&
    (creatingNew || mutationCapabilities?.can_edit_task_economics === true);
  // True only while the campaign is running, i.e. the edit is permitted but
  // changes terms entrants are already competing under. On its own this is
  // NOT consent — it only means consent has to be asked for.
  const rewardsNeedLiveAcknowledgement =
    !creatingNew &&
    mutationCapabilities?.can_edit_rewards === false &&
    mutationCapabilities?.can_edit_rewards_live === true;
  const canEditPresentation =
    canEditCampaign &&
    (creatingNew || mutationCapabilities?.can_edit_presentation === true);
  const canEditTaskPresentation =
    canEditTasks &&
    (creatingNew || mutationCapabilities?.can_edit_presentation === true);
  const revisionFeedback = selectedQuest
    ? revisionFeedbackByQuest[selectedQuest._id]
    : undefined;
  const revisionWorkflow = effectiveTasksQuery.isFetching
    ? undefined
    : effectiveTaskCatalog?.revision_workflow;
  const isRevisionDraft =
    !creatingNew && selectedQuest?.publication_status === "draft";
  /**
   * Whether the revision panel is worth any space in the editor.
   *
   * Direct create is the default route and now carries the same guards the
   * revision preflight had, so a panel whose every control is inert is pure
   * noise on the one screen an operator uses monthly.
   *
   * Driven by the SERVER's readiness rather than a hardcoded false: if the
   * rollout gate is switched back on the panel returns with no code change.
   * An existing draft keeps it regardless — hiding the only publish control
   * for a draft that already exists would strand it with no way to finish.
   */
  /**
   * One warning, rendered inside the step it is about.
   *
   * These used to share a combined box above the steps. A prize problem
   * announced above the General fields is announced in the wrong room: the
   * operator reads it, then has to work out where to go. The step rail already
   * turns that step amber, so the box was repeating the signal while burying
   * the location.
   */
  /**
   * Prize ranks the server will refuse to change, mirrored so the screen does
   * not offer an edit that cannot be saved. `derivedCampaignStatus` is the
   * same window the server judges by.
   */
  const lockedRanks = lockedRewardRanks(
    selectedQuest?.rewards,
    derivedCampaignStatus,
  );
  // Keyed on SAVED prizes, not the draft list: the lock protects amounts
  // entrants have seen, and a row added in this session has no entrant behind
  // it. Same input `lockedRewardRanks` reads, so the notice and the greyed-out
  // rows can never disagree.
  const rewardLockNotice = questRewardLockNotice({
    status: derivedCampaignStatus,
    savedRewardCount: selectedQuest?.rewards?.length ?? 0,
  });

  const questConfigWarningFor = (code: QuestConfigWarning["code"]) => {
    const warning = questConfigWarnings.find((entry) => entry.code === code);
    if (!warning) return null;
    return (
      <p
        role="status"
        className="mb-4 rounded-lg border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-800 dark:border-amber-800/60 dark:bg-amber-950/30 dark:text-amber-200"
      >
        {warning.message}
      </p>
    );
  };

  const showRevisionWorkflow =
    isRevisionDraft || revisionWorkflow?.workflow_enabled === true;
  const revisionBlockedDecisions = Array.from(
    new Set([
      ...(selectedQuest?.blocked_decisions ?? []),
      ...(revisionFeedback?.blocked_decisions ?? []),
    ]),
  );
  const revisionValidationError =
    !creatingNew && selectedQuest && !isRevisionDraft
      ? validateQuestRevisionDraft(revisionDraft)
      : null;
  const revisionCreationAvailable =
    canEditCampaign &&
    !isRevisionDraft &&
    revisionWorkflow?.can_create_revision === true;
  const canCreateRevision =
    revisionCreationAvailable && !revisionValidationError;
  const canPublishRevision =
    canEditCampaign &&
    isRevisionDraft &&
    revisionWorkflow?.can_publish === true &&
    revisionBlockedDecisions.length === 0 &&
    !combinedDirty &&
    !capabilityContractUnavailable;
  // Frozen means genuinely unwritable, not merely "started" — a running
  // campaign is editable now, so showing the freeze banner there would tell
  // the operator the opposite of the truth.
  // This banner sits in the CAMPAIGN section, so it must speak for campaign
  // economics — window, audience, caps — not for tasks. A freeze_reason alone
  // no longer implies frozen: QUEST_ALREADY_STARTED is set for every running
  // campaign, which is now the editable case for task and reward economics.
  const campaignEconomicsFrozen =
    mutationCapabilities?.can_edit_campaign_economics === false;
  const taskEconomicsFrozen =
    !creatingNew &&
    Boolean(mutationCapabilities) &&
    mutationCapabilities?.can_edit_task_economics === false &&
    mutationCapabilities?.can_edit_task_economics_live !== true;

  /*
    One button, rendered wherever the flow expects to commit.

    Creating under the stepper: the Next slot on the final step, so the last
    thing an operator clicks sits where every earlier step trained them to
    look. Editing under the stepper: the header action cluster and the foot of
    the open step, because an edit is an errand that can finish on any step and
    tucking the only save behind two Next clicks is what sent an operator
    hunting for it. With the flag off: its own block below the panel, exactly
    as before.
  */
  const launchButton = (
    <ControlButton
      disabled={
        !canEditCampaign ||
        !canEditTasks ||
        (creatingNew && !directCreateEnabled) ||
        (!creatingNew && capabilityContractUnavailable) ||
        !combinedDirty ||
        !campaignDraft.startDate ||
        !campaignDraft.endDate ||
        Boolean(bannerValidationError) ||
        Boolean(scheduleValidationError) ||
        Boolean(taskValidationError) ||
        Boolean(rewardValidationError) ||
        saveAllMutation.isPending
      }
      onClick={() => {
        // Creating goes through a review first: the artwork, the prize total
        // and the task count are what an operator is actually committing to,
        // and none of them are visible from step 3. Editing saves straight
        // through — asking someone to sit through a launch summary to change
        // one prize would be noise.
        if (stepperEnabled && creatingNew) {
          setLaunchReviewOpen(true);
          return;
        }
        runSaveAll();
      }}
    >
      {saveAllMutation.isPending
        ? "Saving complete quest…"
        : creatingNew
          ? stepperEnabled
            ? "Launch quest"
            : "Save and create quest"
          : "Save quest changes"}
    </ControlButton>
  );

  return (
    <div className="min-w-0 overflow-hidden rounded-2xl border border-gray-200 bg-white dark:border-gray-800 dark:bg-white/[0.03]">
      <div className="border-t border-gray-100 dark:border-gray-800">
        <div data-testid="quest-detail-editor" className="min-w-0 p-4 sm:p-6">
          <div className="mb-5 flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
            {/*
              The heading block takes the leftover width and the action cluster
              keeps its natural one. Without `min-w-0 flex-1` here and
              `shrink-0` opposite, flex splits the row by content and the
              shorter side loses: "Back to quest list" was wrapping onto three
              lines against a subtitle that had room to spare.
            */}
            <div className="min-w-0 flex-1">
              <h4 className="text-lg font-semibold text-gray-900 dark:text-white">
                {creatingNew ? "Create quest" : selectedQuestLabel}
              </h4>
              {/*
                Creating is a setup job and editing is an errand, so they do
                not get the same sentence. "Configure the campaign, tasks and
                rewards" describes building one from nothing; someone here to
                move a date needs to know where the change goes and what will
                refuse it.
              */}
              <p className="mt-1 text-sm text-gray-500 dark:text-gray-400">
                {creatingNew
                  ? "Configure the campaign, tasks, and rewards. Server capabilities lock economic fields when a Quest is no longer safe to change."
                  : "Pick a step to change it, then save — every step saves together. Server capabilities lock economic fields when a Quest is no longer safe to change."}
              </p>
            </div>
            <div className="flex shrink-0 items-center gap-2">
              <ControlLink href="/quest">Back to quest list</ControlLink>
              {selectedQuest && (
                <ControlButton
                  role="secondary"
                  onClick={() => setDetailsOpen(true)}
                >
                  Preview
                </ControlButton>
              )}
            </div>
          </div>

          {saveError && (
            <div className="mb-4 rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700 dark:border-red-900/50 dark:bg-red-950/30 dark:text-red-200">
              {saveError}
            </div>
          )}

          {/*
            The step rail leads the editor: an operator picks a step, then
            fills it. Rendering it below the fields (where the old tab strip
            sat) put the navigation after the thing it navigates.
          */}
          {stepperEnabled ? (
            <>
              <QuestStepRail
                steps={questStepperStates}
                /*
                 * Null on the winner list. It used to say "tasks" there, which
                 * lit step 3 while the screen showed something that is not a
                 * step at all.
                 */
                activeId={
                  activeDetailTab === "leaderboard"
                    ? null
                    : (activeDetailTab as QuestStepId)
                }
                onSelect={setActiveDetailTab}
                /*
                  In the group, under the three, spanning its full width — but
                  outside the <ol>, because it is a result to read rather than
                  a step to complete. It carries the gate too: "who won" and
                  "can I trust this yet" are the same question, and answering
                  only the first is how the wrong name gets announced.
                */
                footer={
                  !creatingNew ? (
                    <QuestWinnerEntry
                      gate={winnerGate}
                      active={activeDetailTab === "leaderboard"}
                      onOpen={() => setActiveDetailTab("leaderboard")}
                    />
                  ) : null
                }
              />
            </>
          ) : null}

          {/*
            Step 1 of the three-step editor. This block used to render
            permanently above the tabs; it is the same JSX, only now shown
            when its step is active. With the flag off the left side of the
            || is always true, so the old layout is unchanged.
          */}
          {(!stepperEnabled || activeDetailTab === "general") && (
            <>
              {stepperEnabled ? (
                <QuestStepHeader
                  title="General"
                  blurb="When the quest runs, and what customers see. These are the terms people enter under, so they lock once it starts."
                  pill={{
                    label:
                      derivedCampaignStatus === "scheduled"
                        ? "Scheduled"
                        : derivedCampaignStatus === "open"
                          ? "Running"
                          : "Ended",
                    tone: derivedCampaignStatus === "open" ? "ok" : "info",
                  }}
                />
              ) : null}
              {/*
                Quests had no name at all until now — the list read as a column
                of date ranges, and the founder was writing "GGQ August" by hand
                in announcements. Deliberately not gated on
                canEditCampaignEconomics: renaming is a label change, and the
                API keeps it out of the economic-change check, so a running
                quest can still be relabelled.
              */}
              <section className="mb-6">
                <label
                  htmlFor="quest-campaign-name"
                  className="mb-1 block text-xs font-medium text-gray-500 dark:text-gray-400"
                >
                  Quest name
                </label>
                <Input
                  id="quest-campaign-name"
                  name="quest-campaign-name"
                  type="text"
                  maxLength={120}
                  value={questNameValue}
                  placeholder="GGQ August 2026"
                  onChange={(event) =>
                    setCampaignDraft((draft) => ({
                      ...draft,
                      name: event.target.value,
                    }))
                  }
                />
                <p className="mt-1 text-xs text-gray-500 dark:text-gray-400">
                  Only your team sees this — customers never do. Filled in from
                  the start date; change it to anything you like.
                </p>
              </section>

              {/*
                GoGoQuest runs one at a time; sponsor quests run alongside it
                and alongside each other. The server fixes the kind when the
                quest is created — relabelling a live GoGoQuest would exempt it
                from the one-at-a-time rule — so this is a plain read-out once
                the quest exists.

                Deliberately unstyled beyond the surrounding form: the design
                for this belongs to the UX round, not to the rule that makes it
                possible.
              */}
              <section className="mb-6">
                <label
                  htmlFor="quest-campaign-type"
                  className="mb-1 block text-xs font-medium text-gray-500 dark:text-gray-400"
                >
                  Quest kind
                </label>
                {creatingNew ? (
                  <select
                    id="quest-campaign-type"
                    aria-label="Quest kind"
                    value={campaignDraft.questType}
                    onChange={(event) =>
                      setCampaignDraft((draft) => ({
                        ...draft,
                        questType:
                          event.target.value === "sponsor" ? "sponsor" : "ggq",
                      }))
                    }
                    className="h-11 w-full rounded-lg border border-gray-300 bg-white px-3 text-sm disabled:cursor-not-allowed disabled:opacity-60 dark:border-gray-600 dark:bg-gray-900 dark:text-white/90"
                  >
                    <option value="ggq">
                      GoGoQuest — the monthly campaign
                    </option>
                    <option value="sponsor">Sponsor quest</option>
                  </select>
                ) : (
                  <p
                    data-testid="quest-campaign-type"
                    className="flex h-11 items-center text-sm text-gray-700 dark:text-gray-300"
                  >
                    {campaignDraft.questType === "sponsor"
                      ? "Sponsor quest"
                      : "GoGoQuest — the monthly campaign"}
                  </p>
                )}
                <p className="mt-1 text-xs text-gray-500 dark:text-gray-400">
                  {creatingNew
                    ? "Only one GoGoQuest can run at a time. Sponsor quests can run alongside it, and alongside each other."
                    : "Set when the quest was created and cannot be changed."}
                </p>
              </section>

              {/*
                The line the customer reads on the quest card.
                Unlike Quest name, which never leaves this screen, this is
                customer copy — with two quests live at once, "GoGoQuest" and
                "Sponsor quest" is not enough to choose between them.

                Not gated on canEditCampaignEconomics: this is presentation,
                like the social links, so a running quest can still fix a typo
                its customers are reading.
              */}
              <section className="mb-6">
                <div className="grid gap-4 md:grid-cols-2">
                  <div>
                    <label
                      htmlFor="quest-campaign-description-th"
                      className="mb-1 block text-xs font-medium text-gray-500 dark:text-gray-400"
                    >
                      Card line (Thai)
                    </label>
                    <Input
                      id="quest-campaign-description-th"
                      name="quest-campaign-description-th"
                      type="text"
                      maxLength={160}
                      value={campaignDraft.descriptionTh}
                      placeholder="ช้อปที่โลตัสแล้วลุ้นรางวัล"
                      onChange={(event) =>
                        setCampaignDraft((draft) => ({
                          ...draft,
                          descriptionTh: event.target.value,
                        }))
                      }
                    />
                  </div>
                  <div>
                    <label
                      htmlFor="quest-campaign-description-en"
                      className="mb-1 block text-xs font-medium text-gray-500 dark:text-gray-400"
                    >
                      Card line (English)
                    </label>
                    <Input
                      id="quest-campaign-description-en"
                      name="quest-campaign-description-en"
                      type="text"
                      maxLength={160}
                      value={campaignDraft.descriptionEn}
                      placeholder="Shop at Lotus's and win"
                      onChange={(event) =>
                        setCampaignDraft((draft) => ({
                          ...draft,
                          descriptionEn: event.target.value,
                        }))
                      }
                    />
                  </div>
                </div>
                <p className="mt-1 text-xs text-gray-500 dark:text-gray-400">
                  One line customers read on the quest card, so they can tell
                  this quest from the others running at the same time. Up to 160
                  characters each.
                </p>
              </section>

              <section className="mb-6">
                <div className="grid gap-4 md:grid-cols-2">
                  <div>
                    <DatePicker
                      id="quest-campaign-start-date"
                      label="Start date and time"
                      required
                      ariaLabel="Quest start date and time"
                      hint={BANGKOK_TIMEZONE_LABEL}
                      enableTime
                      altInput
                      dateFormat={ADMIN_DATETIME_VALUE_FORMAT}
                      altFormat={ADMIN_DATETIME_ALT_FORMAT}
                      minuteIncrement={1}
                      value={campaignDraft.startDate}
                      disabled={!canEditCampaignEconomics}
                      onValueChange={(value) =>
                        setCampaignDraft((draft) => ({
                          ...draft,
                          startDate: value,
                        }))
                      }
                    />
                  </div>
                  <div>
                    <DatePicker
                      id="quest-campaign-end-date"
                      label="End date and time"
                      required
                      ariaLabel="Quest end date and time"
                      hint={BANGKOK_TIMEZONE_LABEL}
                      enableTime
                      altInput
                      dateFormat={ADMIN_DATETIME_VALUE_FORMAT}
                      altFormat={ADMIN_DATETIME_ALT_FORMAT}
                      minuteIncrement={1}
                      value={campaignDraft.endDate}
                      disabled={!canEditCampaignEconomics}
                      onValueChange={(value) =>
                        setCampaignDraft((draft) => ({
                          ...draft,
                          endDate: value,
                        }))
                      }
                    />
                  </div>
                  {scheduleValidationError ? (
                    <p
                      className="text-xs text-red-600 md:col-span-2 dark:text-red-400"
                      role="alert"
                    >
                      {scheduleValidationError}
                    </p>
                  ) : null}
                  {/*
                    GGQ August 2026 was created 1h41m AFTER its own start
                    instant, so it was born already-running and locked its own
                    setup on the spot. The server guard that now refuses that is
                    silent until you hit it; saying so here turns a refused save
                    into something visible while there is still time to fix it.

                    What is worth saying depends on whether the operator can
                    still act on it, so the wording lives in
                    `questScheduleAdvisory` — a finished quest gets nothing
                    rather than being told to pick a later start.
                  */}
                  {stepperEnabled &&
                  !scheduleValidationError &&
                  campaignDraft.startDate &&
                  campaignDraft.endDate &&
                  scheduleAdvisory ? (
                    <div className="md:col-span-2">
                      {scheduleAdvisory.tone === "success" ? (
                        <div className="border-success-200 border-l-success-500 bg-success-50 dark:border-success-800 dark:border-l-success-500 dark:bg-success-500/10 rounded-lg border border-l-4 px-4 py-3 text-sm">
                          <p className="text-success-800 dark:text-success-300 font-semibold">
                            {scheduleAdvisory.title}
                          </p>
                          <p className="text-success-700 dark:text-success-400 mt-0.5">
                            {scheduleAdvisory.body}
                          </p>
                        </div>
                      ) : (
                        <div className="border-warning-200 border-l-warning-500 bg-warning-50 dark:border-warning-800 dark:border-l-warning-500 dark:bg-warning-500/10 rounded-lg border border-l-4 px-4 py-3 text-sm">
                          <p className="text-warning-800 dark:text-warning-300 font-semibold">
                            {scheduleAdvisory.title}
                          </p>
                          <p className="text-warning-700 dark:text-warning-400 mt-0.5">
                            {scheduleAdvisory.body}
                          </p>
                        </div>
                      )}
                    </div>
                  ) : null}
                  <div>
                    <Label>Status derived from schedule</Label>
                    <div
                      aria-label="Derived quest status"
                      className="flex h-11 items-center rounded-lg border border-gray-200 bg-gray-50 px-4 dark:border-gray-800 dark:bg-gray-900"
                    >
                      <Badge
                        size="sm"
                        color={questStatusBadgeColor(derivedCampaignStatus)}
                      >
                        {questStatusLabel(derivedCampaignStatus)}
                      </Badge>
                    </div>
                  </div>
                  <div>
                    <Label htmlFor="quest-campaign-facebook-page" optional>
                      Facebook page
                    </Label>
                    <Input
                      id="quest-campaign-facebook-page"
                      name="facebook_page"
                      value={campaignDraft.facebookPage}
                      disabled={!canEditCampaignEconomics}
                      onChange={(e) =>
                        setCampaignDraft((draft) => ({
                          ...draft,
                          facebookPage: e.target.value,
                        }))
                      }
                    />
                  </div>
                  <div>
                    <Label htmlFor="quest-campaign-facebook-post" optional>
                      Facebook post
                    </Label>
                    <Input
                      id="quest-campaign-facebook-post"
                      name="facebook_post"
                      value={campaignDraft.facebookPost}
                      disabled={!canEditCampaignEconomics}
                      onChange={(e) =>
                        setCampaignDraft((draft) => ({
                          ...draft,
                          facebookPost: e.target.value,
                        }))
                      }
                    />
                  </div>
                  <div>
                    <Label htmlFor="quest-campaign-line-link" optional>
                      LINE link
                    </Label>
                    <Input
                      id="quest-campaign-line-link"
                      name="line"
                      value={campaignDraft.line}
                      disabled={!canEditCampaignEconomics}
                      onChange={(e) =>
                        setCampaignDraft((draft) => ({
                          ...draft,
                          line: e.target.value,
                        }))
                      }
                    />
                  </div>
                </div>

                {/*
                  The artwork is the only part of a quest a customer actually
                  sees, and it was presented as six identical file rows reading
                  "No image set". Naming the section and how many are required
                  makes the outstanding work countable at a glance.
                */}
                {stepperEnabled ? (
                  <div className="mt-8 mb-3 flex flex-wrap items-baseline justify-between gap-3">
                    <p className="text-[11px] font-semibold tracking-wider text-gray-500 uppercase dark:text-gray-400">
                      Banners ·{" "}
                      {QUEST_BANNER_FIELDS.filter((f) => f.required).length}{" "}
                      required
                    </p>
                    {/*
                      The rule the server will judge these files by, stated
                      before a file is chosen. An operator who only learns the
                      shape rule from a rejection has already exported the
                      wrong file — and the size on each slot alone reads as
                      "exactly this", which would stop someone shipping a
                      perfectly good 2x export.
                    */}
                    <p className="text-xs text-gray-500 dark:text-gray-400">
                      Bigger is fine · under{" "}
                      {Math.floor(QUEST_MEDIA_MAX_UPLOAD_BYTES / (1024 * 1024))}{" "}
                      MB each
                    </p>
                  </div>
                ) : null}

                {/*
                  Grouped by the surface a customer sees, with English and Thai
                  side by side, because the realistic mistake is uploading one
                  language and forgetting the other. Six independent slots gave
                  that away only by counting; a half-filled pair now reads amber
                  from across the room.
                */}
                <div className="mt-4 flex flex-col gap-3">
                  {QUEST_BANNER_SURFACES.map((surface) => {
                    const surfaceFields = questBannerFieldsForSurface(surface);
                    if (surfaceFields.length === 0) return null;
                    const spec = surfaceFields[0];
                    const isRequired = surfaceFields.some((f) => f.required);
                    const filled = surfaceFields.filter((f) => {
                      const resolved = pathImage(
                        selectedQuest?.[f.slotKey],
                        "banner",
                      );
                      const saved =
                        !creatingNew &&
                        resolved &&
                        !resolved.includes("placehold.co");
                      return Boolean(campaignDraft[f.draftKey] || saved);
                    }).length;
                    const tone = !isRequired
                      ? "req"
                      : filled === surfaceFields.length
                        ? "ok"
                        : "warn";
                    const pillLabel = !isRequired
                      ? "Optional"
                      : filled === surfaceFields.length
                        ? "Both set"
                        : filled === 0
                          ? "Not set"
                          : `${filled} of ${surfaceFields.length}`;
                    const pillClass =
                      tone === "ok"
                        ? "bg-success-50 text-success-700 dark:bg-success-500/15 dark:text-success-400"
                        : tone === "warn"
                          ? "bg-warning-50 text-warning-700 dark:bg-warning-500/15 dark:text-warning-400"
                          : "bg-brand-50 text-brand-700 dark:bg-brand-500/15 dark:text-brand-300";

                    return (
                      <div
                        key={surface}
                        className="rounded-xl border border-gray-200 bg-gray-50 p-4 dark:border-gray-800 dark:bg-white/[0.02]"
                      >
                        <div className="mb-3 flex flex-wrap items-baseline justify-between gap-3">
                          <span>
                            <span className="text-sm font-semibold text-gray-900 dark:text-white">
                              {QUEST_BANNER_SURFACE_LABEL[surface]}
                            </span>
                            <span className="ml-2 text-xs text-gray-500 dark:text-gray-400">
                              {/*
                                A fixed frame states its exact size; a card
                                states only the width it needs, because its
                                height follows the picture. Printing an exact
                                size on a card would read as a demand and stop
                                someone shipping a taller graphic the API
                                accepts perfectly well.
                              */}
                              {spec.heightFlexible
                                ? `${spec.width} wide · any height`
                                : `${spec.width}×${spec.height}`}{" "}
                              · {isRequired ? "required" : "optional"}
                            </span>
                          </span>
                          <span
                            className={`rounded-full px-2 py-0.5 text-[10px] font-bold tracking-wide uppercase ${pillClass}`}
                          >
                            {pillLabel}
                          </span>
                        </div>
                        <div className="flex flex-wrap gap-4">
                          {surfaceFields.map((field) => {
                            const resolvedBanner = pathImage(
                              selectedQuest?.[field.slotKey],
                              "banner",
                            );
                            // `pathImage` substitutes a placeholder rather than returning
                            // nothing, so an unset slot arrives here looking like an image.
                            const currentUrl =
                              !creatingNew &&
                              resolvedBanner &&
                              !resolvedBanner.includes("placehold.co")
                                ? resolvedBanner
                                : null;
                            return (
                              <div
                                key={field.draftKey}
                                className="w-full min-w-0 sm:w-[260px]"
                              >
                                <MediaSlotInput
                                  field={field}
                                  currentUrl={currentUrl}
                                  provenance={
                                    creatingNew
                                      ? undefined
                                      : selectedQuest
                                          ?.banner_asset_provenance?.[
                                          field.slotKey
                                        ]
                                  }
                                  file={campaignDraft[field.draftKey]}
                                  creatingNew={creatingNew}
                                  disabled={!canEditPresentation}
                                  onSelect={(file) =>
                                    setCampaignDraft((draft) => ({
                                      ...draft,
                                      [field.draftKey]: file,
                                    }))
                                  }
                                />
                              </div>
                            );
                          })}
                        </div>
                      </div>
                    );
                  })}
                </div>
                {bannerValidationError ? (
                  <p
                    className="mt-2 text-xs text-red-600 dark:text-red-400"
                    role="alert"
                  >
                    {bannerValidationError}
                  </p>
                ) : null}
              </section>

              {!creatingNew &&
              selectedQuest &&
              canInspectEffectiveTasks &&
              showRevisionWorkflow ? (
                <section
                  aria-labelledby="quest-revision-heading"
                  className="mb-5 rounded-xl border border-gray-200 bg-white p-4 dark:border-gray-800 dark:bg-white/[0.03]"
                >
                  <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
                    <div>
                      <h5
                        id="quest-revision-heading"
                        className="text-sm font-semibold text-gray-900 dark:text-white"
                      >
                        Quest revision workflow
                      </h5>
                      <p className="mt-1 text-xs text-gray-500 dark:text-gray-400">
                        Prepare future economics in an isolated draft. The
                        source Quest remains unchanged until a separately
                        validated draft is published.
                      </p>
                    </div>
                    <Badge
                      size="sm"
                      color={isRevisionDraft ? "warning" : "light"}
                    >
                      {isRevisionDraft
                        ? "Draft"
                        : selectedQuest.publication_status === "published"
                          ? "Published"
                          : "Legacy source"}
                    </Badge>
                  </div>

                  {isRevisionDraft ? (
                    <div className="mt-4 space-y-4">
                      <dl className="grid gap-3 rounded-lg border border-gray-200 bg-gray-50 p-3 text-xs sm:grid-cols-2 dark:border-gray-800 dark:bg-gray-900">
                        <div>
                          <dt className="text-gray-500 dark:text-gray-400">
                            Revision
                          </dt>
                          <dd className="mt-1 font-semibold text-gray-900 dark:text-white">
                            #{selectedQuest.revision_number ?? "—"} ·{" "}
                            {selectedQuest.publication_status}
                          </dd>
                        </div>
                        <div>
                          <dt className="text-gray-500 dark:text-gray-400">
                            Source Quest
                          </dt>
                          <dd className="mt-1 font-mono text-gray-900 dark:text-white">
                            {questRevisionSourceId(selectedQuest)?.slice(-8) ??
                              "—"}
                          </dd>
                        </div>
                        <div className="sm:col-span-2">
                          <dt className="text-gray-500 dark:text-gray-400">
                            Revision reason
                          </dt>
                          <dd className="mt-1 text-gray-900 dark:text-white">
                            {selectedQuest.revision_reason ||
                              "No reason recorded."}
                          </dd>
                        </div>
                      </dl>

                      {revisionFeedback?.warnings.map((warning) => (
                        <div
                          key={warning.code}
                          role="status"
                          className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-800 dark:border-amber-800 dark:bg-amber-950/30 dark:text-amber-200"
                        >
                          <span className="font-semibold">{warning.code}:</span>{" "}
                          {warning.message}
                        </div>
                      ))}

                      {revisionBlockedDecisions.length > 0 ? (
                        <div
                          role="alert"
                          className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-800 dark:border-amber-800 dark:bg-amber-950/30 dark:text-amber-200"
                        >
                          <p className="font-semibold">
                            Product decisions required before publication
                          </p>
                          <ul className="mt-1 list-disc pl-5">
                            {revisionBlockedDecisions.map((decision) => (
                              <li key={decision}>
                                <code>{decision}</code>
                              </li>
                            ))}
                          </ul>
                        </div>
                      ) : null}

                      {revisionWorkflow ? (
                        revisionWorkflow.blockers.length > 0 ? (
                          <div
                            role="status"
                            className="rounded-lg border border-gray-200 bg-gray-50 px-3 py-2 text-sm text-gray-700 dark:border-gray-800 dark:bg-gray-900 dark:text-gray-200"
                          >
                            <p className="font-semibold">
                              Publication readiness
                            </p>
                            <ul className="mt-1 list-disc pl-5">
                              {revisionWorkflow.blockers.map((blocker) => (
                                <li key={blocker}>
                                  {revisionBlockerLabel(blocker)}
                                </li>
                              ))}
                            </ul>
                          </div>
                        ) : (
                          <p
                            role="status"
                            className="rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-sm text-emerald-800 dark:border-emerald-800 dark:bg-emerald-950/30 dark:text-emerald-200"
                          >
                            Snapshot preflight passed. Publishing will
                            revalidate the draft before committing.
                          </p>
                        )
                      ) : (
                        <p role="status" className="text-sm text-gray-500">
                          Publication remains disabled until server readiness is
                          available.
                        </p>
                      )}

                      {combinedDirty ? (
                        <p className="text-xs text-amber-700 dark:text-amber-300">
                          Save all draft changes before publishing.
                        </p>
                      ) : null}
                      {publishError ? (
                        <p
                          role="alert"
                          className="text-sm text-red-600 dark:text-red-400"
                        >
                          {publishError}
                        </p>
                      ) : null}
                      <ControlButton
                        disabled={
                          !canPublishRevision ||
                          publishRevisionMutation.isPending ||
                          saveAllMutation.isPending
                        }
                        onClick={() => publishRevisionMutation.mutate()}
                      >
                        {publishRevisionMutation.isPending
                          ? "Publishing revision…"
                          : "Publish revision"}
                      </ControlButton>
                    </div>
                  ) : (
                    <div className="mt-4">
                      <div className="grid gap-4 md:grid-cols-2">
                        <DatePicker
                          id="quest-revision-start-date"
                          label="Future start date and time"
                          required
                          ariaLabel="Revision start date and time"
                          hint={BANGKOK_TIMEZONE_LABEL}
                          enableTime
                          altInput
                          dateFormat={ADMIN_DATETIME_VALUE_FORMAT}
                          altFormat={ADMIN_DATETIME_ALT_FORMAT}
                          minuteIncrement={1}
                          value={revisionDraft.startDate}
                          disabled={!revisionCreationAvailable}
                          onValueChange={(value) =>
                            setRevisionDraft((draft) => ({
                              ...draft,
                              startDate: value,
                            }))
                          }
                        />
                        <DatePicker
                          id="quest-revision-end-date"
                          label="Future end date and time"
                          required
                          ariaLabel="Revision end date and time"
                          hint={BANGKOK_TIMEZONE_LABEL}
                          enableTime
                          altInput
                          dateFormat={ADMIN_DATETIME_VALUE_FORMAT}
                          altFormat={ADMIN_DATETIME_ALT_FORMAT}
                          minuteIncrement={1}
                          value={revisionDraft.endDate}
                          disabled={!revisionCreationAvailable}
                          onValueChange={(value) =>
                            setRevisionDraft((draft) => ({
                              ...draft,
                              endDate: value,
                            }))
                          }
                        />
                        <div className="md:col-span-2">
                          <Label htmlFor="quest-revision-reason">
                            Revision reason
                          </Label>
                          <textarea
                            id="quest-revision-reason"
                            aria-label="Revision reason"
                            rows={3}
                            maxLength={500}
                            value={revisionDraft.reason}
                            disabled={!revisionCreationAvailable}
                            onChange={(event) => {
                              const value = event.currentTarget.value;
                              setRevisionDraft((draft) => ({
                                ...draft,
                                reason: value,
                              }));
                            }}
                            className="focus:border-brand-300 focus:ring-brand-500/10 dark:focus:border-brand-800 w-full rounded-lg border border-gray-300 bg-transparent px-4 py-2.5 text-sm text-gray-800 outline-none focus:ring-3 disabled:cursor-not-allowed disabled:opacity-60 dark:border-gray-600 dark:text-white/90"
                          />
                          <p className="mt-1 text-xs text-gray-500 dark:text-gray-400">
                            Explain why this future revision is needed. The
                            reason becomes part of its lineage record.
                          </p>
                        </div>
                      </div>

                      {!revisionWorkflow ? (
                        <p role="status" className="mt-3 text-sm text-gray-500">
                          Revision creation remains disabled until server
                          capabilities are available.
                        </p>
                      ) : !revisionWorkflow.workflow_enabled ? (
                        <p
                          role="status"
                          className="mt-3 rounded-lg border border-gray-200 bg-gray-50 px-3 py-2 text-sm text-gray-700 dark:border-gray-800 dark:bg-gray-900 dark:text-gray-200"
                        >
                          {revisionBlockerLabel(
                            "QUEST_REVISION_WORKFLOW_DISABLED",
                          )}
                        </p>
                      ) : revisionValidationError ? (
                        <p className="mt-3 text-xs text-gray-500 dark:text-gray-400">
                          {revisionValidationError}
                        </p>
                      ) : null}

                      {revisionError ? (
                        <p
                          role="alert"
                          className="mt-3 text-sm text-red-600 dark:text-red-400"
                        >
                          {revisionError}
                        </p>
                      ) : null}

                      <ControlButton
                        role="secondary"
                        className="mt-4"
                        disabled={
                          !canCreateRevision || createRevisionMutation.isPending
                        }
                        onClick={() => createRevisionMutation.mutate()}
                      >
                        {createRevisionMutation.isPending
                          ? "Creating future revision…"
                          : "Create future revision"}
                      </ControlButton>
                    </div>
                  )}
                </section>
              ) : null}
            </>
          )}

          {!stepperEnabled ? (
            <div
              role="tablist"
              aria-label="Quest campaign management"
              className={`mb-5 grid gap-2 rounded-xl bg-gray-100 p-1 dark:bg-gray-900 ${
                view === "create" ? "sm:grid-cols-2" : "sm:grid-cols-3"
              }`}
            >
              {QUEST_DETAIL_TABS.filter(
                (tab) => view !== "create" || tab.key !== "leaderboard",
              ).map((tab) => {
                const active = activeDetailTab === tab.key;
                const count =
                  tab.key === "tasks"
                    ? (effectiveTaskCatalog?.effective_task_count ??
                      taskDrafts.length)
                    : tab.key === "leaderboard"
                      ? leaderboardRows.length
                      : rewardDrafts.length;
                return (
                  <button
                    key={tab.key}
                    id={`quest-detail-tab-${tab.key}`}
                    type="button"
                    role="tab"
                    aria-selected={active}
                    aria-controls={`quest-detail-panel-${tab.key}`}
                    className={detailTabButtonClass(active)}
                    onClick={() => setActiveDetailTab(tab.key)}
                  >
                    <span className="flex items-center justify-between gap-3">
                      <span>{tab.label}</span>
                      <span className="rounded-full bg-gray-200 px-2 py-0.5 text-xs text-gray-600 dark:bg-white/[0.03] dark:text-gray-300">
                        {count}
                      </span>
                    </span>
                    <span className="mt-1 block text-xs font-normal text-gray-500 dark:text-gray-400">
                      {tab.description}
                    </span>
                  </button>
                );
              })}
            </div>
          ) : null}

          {activeDetailTab === "tasks" && stepperEnabled ? (
            <QuestStepHeader
              title="Tasks"
              blurb="Which brands earn quest points, and how many. Editable all month — swap out an offer whenever a merchant pauses one."
              pill={
                taskDrafts.length > 0
                  ? { label: `${taskDrafts.length} tasks`, tone: "ok" }
                  : { label: "No tasks yet", tone: "warn" }
              }
            />
          ) : null}
          {activeDetailTab === "tasks" && (
            <section
              id="quest-detail-panel-tasks"
              role="tabpanel"
              aria-labelledby="quest-detail-tab-tasks"
            >
              {questConfigWarningFor("QUEST_LIVE_WITHOUT_TASKS")}
              <div className="mb-3 flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                <div>
                  {/* Named by the step header already. */}
                  {stepperEnabled ? null : (
                    <h5 className="text-base font-semibold text-gray-900 dark:text-white">
                      Quest tasks
                    </h5>
                  )}
                </div>
                {/*
                  Yours versus what the customer actually sees. The two used to
                  head a separate panel below this one, which is what made the
                  backup set read as a different kind of thing; the rows now sit
                  in this list, so the count belongs on this list too.
                */}
                {effectiveTaskCatalog && !creatingNew ? (
                  <div className="flex shrink-0 flex-wrap gap-2 text-xs">
                    <span className="rounded-full bg-gray-100 px-2.5 py-1 font-medium text-gray-700 dark:bg-white/[0.06] dark:text-gray-200">
                      Yours: {effectiveTaskCatalog.stored_task_count}
                    </span>
                    <span className="bg-brand-50 text-brand-700 dark:bg-brand-500/10 dark:text-brand-300 rounded-full px-2.5 py-1 font-medium">
                      Customers see: {effectiveTaskCatalog.effective_task_count}
                    </span>
                  </div>
                ) : null}
              </div>

              {/*
                The catalogue decides which rows are backup and whether the
                economic controls may be trusted, so its failure has to be
                visible in this panel rather than in one the operator can no
                longer see.
              */}
              {!creatingNew && effectiveTasksQuery.isError ? (
                <div
                  role="alert"
                  className="mb-4 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700 dark:border-red-900/50 dark:bg-red-950/30 dark:text-red-200"
                >
                  <p>
                    {getApiErrorMessage(
                      effectiveTasksQuery.error,
                      "Couldn't load what customers currently see. Economic controls stay disabled until the server answers.",
                    )}
                  </p>
                  <button
                    type="button"
                    className="mt-1 font-medium underline"
                    onClick={() => void effectiveTasksQuery.refetch()}
                  >
                    Try again
                  </button>
                </div>
              ) : null}

              {taskEconomicsFrozen && (
                <p
                  role="status"
                  className="mb-4 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-800 dark:border-amber-800 dark:bg-amber-950/30 dark:text-amber-200"
                >
                  {formatQuestFreezeReason(mutationCapabilities?.freeze_reason)}{" "}
                  {canEditTaskPresentation
                    ? "Customer wording and notes remain editable."
                    : "Presentation changes are also disabled."}
                </p>
              )}
              {/*
                Sitting above the task list, "Quest economics are frozen" read
                as "your tasks are frozen": a merchant paused an offer on GGQ
                August 2026 and it stayed on the board all month because the
                operator believed the list was locked. When task economics are
                still live, say so in the same breath.
              */}
              {!taskEconomicsFrozen &&
              campaignEconomicsFrozen &&
              mutationCapabilities?.freeze_reason ? (
                <p
                  role="status"
                  className="mb-4 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-800 dark:border-amber-800 dark:bg-amber-950/30 dark:text-amber-200"
                >
                  {formatQuestFreezeReason(mutationCapabilities.freeze_reason)}{" "}
                  The task list below is still editable — you can add, remove or
                  reprice tasks while the campaign runs.
                </p>
              ) : null}
              {capabilityContractUnavailable &&
              !effectiveTasksQuery.isLoading ? (
                <p
                  role="status"
                  className="mb-4 rounded-lg border border-gray-200 bg-gray-50 px-3 py-2 text-sm text-gray-600 dark:border-gray-800 dark:bg-gray-900 dark:text-gray-300"
                >
                  Economic controls remain disabled until the server confirms
                  this Quest&rsquo;s mutation capabilities.
                </p>
              ) : null}

              <div className="mb-4 grid gap-4 rounded-xl border border-gray-100 bg-gray-50 p-4 md:grid-cols-2 xl:grid-cols-4 dark:border-gray-800 dark:bg-white/[0.02]">
                <div>
                  <label
                    htmlFor="quest-task-audience"
                    className="mb-1 block text-xs font-medium text-gray-500 dark:text-gray-400"
                  >
                    Audience
                  </label>
                  <select
                    id="quest-task-audience"
                    aria-label="Quest audience"
                    value={taskConfigDraft.audienceKind}
                    disabled={!canEditQuestEligibility}
                    onChange={(event) => {
                      const audienceKind = event.currentTarget
                        .value as QuestAudience["kind"];
                      setTaskConfigDraft((current) => ({
                        ...current,
                        audienceKind,
                      }));
                    }}
                    className="h-11 w-full rounded-lg border border-gray-300 bg-white px-3 text-sm disabled:cursor-not-allowed disabled:opacity-60 dark:border-gray-600 dark:bg-gray-900 dark:text-white/90"
                  >
                    <option value="all">All customers</option>
                    <option value="membership_tiers">Membership tiers</option>
                  </select>
                </div>
                {taskConfigDraft.audienceKind === "membership_tiers" && (
                  <fieldset
                    className="rounded-lg border border-gray-200 bg-white p-3 md:col-span-2 dark:border-gray-800 dark:bg-gray-900"
                    aria-describedby="quest-task-tier-help"
                  >
                    <legend className="px-1 text-xs font-medium text-gray-500 dark:text-gray-400">
                      Membership tiers
                    </legend>
                    <p
                      id="quest-task-tier-help"
                      className="mb-2 text-xs text-gray-500 dark:text-gray-400"
                    >
                      Select active tiers. Saved inactive tiers remain visible
                      but cannot be newly selected.
                    </p>
                    {membershipTiersQuery.isLoading ? (
                      <p role="status" className="text-sm text-gray-500">
                        Loading membership tiers…
                      </p>
                    ) : membershipTiersQuery.isError ? (
                      <div role="alert" className="text-sm text-red-600">
                        <p>Could not load membership tiers.</p>
                        <button
                          type="button"
                          className="mt-1 underline"
                          onClick={() => void membershipTiersQuery.refetch()}
                        >
                          Retry tier loading
                        </button>
                      </div>
                    ) : membershipTiers.length === 0 &&
                      taskConfigDraft.tierIds.length === 0 ? (
                      <p role="status" className="text-sm text-gray-500">
                        No active membership tiers are available.
                      </p>
                    ) : (
                      <div className="grid gap-2 sm:grid-cols-2">
                        {[
                          ...membershipTiers,
                          ...taskConfigDraft.tierIds
                            .filter(
                              (tierId) =>
                                !membershipTiers.some(
                                  (tier) => tier.id === tierId,
                                ),
                            )
                            .map((tierId): MembershipTier => ({
                              id: tierId,
                              name: `Unavailable tier (${tierId})`,
                              description: "",
                              monthlyPrice: 0,
                              annualPrice: 0,
                              color: "#64748b",
                              icon: "star",
                              benefits: [],
                              cashbackRate: 0,
                              maxCashbackPerMonth: 0,
                              isActive: false,
                              memberCount: 0,
                            })),
                        ].map((tier) => {
                          const checked = taskConfigDraft.tierIds.includes(
                            tier.id,
                          );
                          const inactive = !tier.isActive;
                          return (
                            <label
                              key={tier.id}
                              className="flex items-start gap-2 rounded-md border border-gray-100 px-2 py-2 text-sm dark:border-gray-800"
                            >
                              <input
                                type="checkbox"
                                name="quest-membership-tier"
                                value={tier.id}
                                checked={checked}
                                disabled={
                                  !canEditQuestEligibility ||
                                  (inactive && !checked)
                                }
                                onChange={(event) => {
                                  const checked = event.currentTarget.checked;
                                  setTaskConfigDraft((current) => ({
                                    ...current,
                                    tierIds: checked
                                      ? [...current.tierIds, tier.id]
                                      : current.tierIds.filter(
                                          (tierId) => tierId !== tier.id,
                                        ),
                                  }));
                                }}
                              />
                              <span>
                                {tier.name}
                                {inactive ? " (inactive)" : ""}
                              </span>
                            </label>
                          );
                        })}
                      </div>
                    )}
                  </fieldset>
                )}
                <div>
                  <label
                    htmlFor="quest-task-max-awards"
                    className="mb-1 block text-xs font-medium text-gray-500 dark:text-gray-400"
                  >
                    Max awards per user
                  </label>
                  <p className="mb-1 text-xs text-gray-400 dark:text-gray-500">
                    Does not apply to friend referral tasks — they use Max
                    referrals per user.
                  </p>
                  <Input
                    id="quest-task-max-awards"
                    name="quest-task-max-awards"
                    type="number"
                    min="1"
                    value={taskConfigDraft.maxAwardsPerUser}
                    disabled={!canEditQuestEligibility}
                    placeholder="No cap"
                    onChange={(event) =>
                      setTaskConfigDraft((current) => ({
                        ...current,
                        maxAwardsPerUser: event.target.value,
                      }))
                    }
                  />
                </div>
                {/*
                  #2819: back after #2565 removed it. The engine caps referral
                  points per inviter again, and the API refuses a friend
                  referral task without this number — so without the input no
                  quest with a referral task could save at all.
                */}
                <div>
                  <label
                    htmlFor="quest-task-max-referrals"
                    className="text-head-sm mb-1 block font-medium text-gray-600 dark:text-gray-400"
                  >
                    Max referrals per user
                  </label>
                  <p className="text-head-sm-desc mb-1 text-gray-600 dark:text-gray-400">
                    {referralCapLocked
                      ? revisionsEnabled
                        ? "Locked: the cap can’t change after the quest starts. Create a future revision to use a different cap."
                        : "Locked: the cap can’t change after the quest starts. Create a new quest to use a different cap."
                      : "Friends each member can score points for. Required with a friend referral task; locks when the quest starts."}
                  </p>
                  <Input
                    id="quest-task-max-referrals"
                    name="quest-task-max-referrals"
                    type="number"
                    min="1"
                    step="1"
                    value={taskConfigDraft.maxReferralsPerUser}
                    disabled={!canEditQuestEligibility}
                    required={hasEnabledReferralTask}
                    error={
                      hasEnabledReferralTask &&
                      canEditQuestEligibility &&
                      !isPositiveWholeNumber(
                        taskConfigDraft.maxReferralsPerUser,
                      )
                    }
                    placeholder={hasEnabledReferralTask ? "Required" : "No cap"}
                    onChange={(event) => {
                      setReferralCapAutoFilled(false);
                      setTaskConfigDraft((current) => ({
                        ...current,
                        maxReferralsPerUser: event.target.value,
                      }));
                    }}
                  />
                </div>
              </div>

              {/*
                #2586 — the referral rules this quest runs and who earned what.
                Renders nothing unless the API reports REFERRAL_V2_ENABLED on.
              */}
              {!creatingNew && selectedQuest?._id && hasEnabledReferralTask ? (
                <div className="mb-4">
                  <QuestReferralEarningsPanel questId={selectedQuest._id} />
                </div>
              ) : null}

              {/* Belongs to the audience frame above, not to any one task. */}
              {taskConfigError ? (
                <p className="mb-4 flex items-start gap-1.5 text-sm text-red-600 dark:text-red-300">
                  <span aria-hidden>⚠</span>
                  <span>{taskConfigError}</span>
                </p>
              ) : null}

              <div className="space-y-4">
                {taskDrafts.map((task, index) => {
                  const offer = task.offer
                    ? offersById.get(task.offer)
                    : undefined;
                  const serverTask = effectiveTaskCatalog?.tasks.find(
                    (effectiveTask) =>
                      Boolean(task.task_key) &&
                      effectiveTask.task_key === task.task_key,
                  );
                  const canEditTaskWording =
                    canEditTaskPresentation &&
                    (creatingNew ||
                      !task.task_key ||
                      Boolean(
                        serverTask?.editable_fields.includes("wording_en") &&
                        serverTask.editable_fields.includes("wording_th"),
                      ));
                  const canEditTaskNotes =
                    canEditTaskPresentation &&
                    (creatingNew ||
                      !task.task_key ||
                      serverTask?.editable_fields.includes("notes") === true);
                  const summary = summaryForTask(deeplinkSummaries, task);
                  const insight = insightsForTask(taskInsights, task.task_key);
                  /**
                   * A BACKUP row: a brand customers see because this quest has
                   * no task of its own for it. Same frame and same fields as
                   * the operator's own tasks — they read as one kind of thing
                   * now — separated by a dashed edge and a warning inside.
                   * Typing in one makes it theirs.
                   */
                  const isBackup = Boolean(task.backup);
                  const taskFieldPrefix = `quest-task-${index}`;
                  const typeFieldId = `${taskFieldPrefix}-type`;
                  const brandFieldId = `${taskFieldPrefix}-brand`;
                  const pointsFieldId = `${taskFieldPrefix}-points`;
                  const notesFieldId = `${taskFieldPrefix}-notes`;
                  return (
                    <article
                      key={task.clientId}
                      onDragOver={(event) => {
                        if (taskDragFrom === null) return;
                        event.preventDefault();
                        event.dataTransfer.dropEffect = "move";
                        if (taskDragOver !== index) setTaskDragOver(index);
                      }}
                      onDrop={(event) => {
                        event.preventDefault();
                        if (taskDragFrom !== null) {
                          reorderTask(taskDragFrom, index);
                        }
                        setTaskDragFrom(null);
                        setTaskDragOver(null);
                      }}
                      data-testid={isBackup ? "quest-backup-task" : undefined}
                      className={`shadow-theme-xs rounded-xl border p-4 transition-colors ${
                        isBackup
                          ? "border-dashed border-amber-300 bg-amber-50/40 dark:border-amber-800/60 dark:bg-amber-950/10"
                          : "bg-white dark:bg-white/[0.03]"
                      } ${
                        taskDragFrom === index
                          ? "border-gray-100 opacity-50 dark:border-gray-800"
                          : taskDragFrom !== null && taskDragOver === index
                            ? "border-brand-400 bg-brand-50 dark:bg-brand-500/10"
                            : isBackup
                              ? ""
                              : "border-gray-100 dark:border-gray-800"
                      }`}
                    >
                      {/*
                        Grip, number, task type and Remove share one line and
                        align on the input, so Remove reads as part of the row
                        rather than floating against the label above it.
                      */}
                      <div className="flex flex-wrap items-end gap-3">
                        {/*
                          Drag replaces the Up / Down pair. Same handle and the
                          same native drag the product-type table uses, so the
                          two reorderable lists in the back office behave alike.
                        */}
                        <button
                          type="button"
                          aria-label={`Drag to reorder task ${index + 1}`}
                          title="Drag to reorder"
                          // A backup row has no position of its own to keep:
                          // the server rebuilds the set and its order on every
                          // load, so a drag here would not survive a reload.
                          draggable={canEditTaskEconomics && !isBackup}
                          disabled={!canEditTaskEconomics || isBackup}
                          onDragStart={(event) => {
                            setTaskDragFrom(index);
                            event.dataTransfer.effectAllowed = "move";
                            event.dataTransfer.setData(
                              "text/plain",
                              String(index),
                            );
                          }}
                          onDragEnd={() => {
                            setTaskDragFrom(null);
                            setTaskDragOver(null);
                          }}
                          className="flex h-11 w-6 shrink-0 cursor-grab items-center justify-center text-gray-400 select-none hover:text-gray-600 active:cursor-grabbing disabled:cursor-not-allowed disabled:opacity-40 dark:text-gray-500 dark:hover:text-gray-300"
                        >
                          <span aria-hidden>⠿</span>
                        </button>
                        <div className="bg-brand-50 text-brand-600 dark:bg-brand-500/10 dark:text-brand-300 flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-sm font-semibold tabular-nums">
                          {index + 1}
                        </div>
                        <div className="min-w-[200px] flex-1">
                          {/*
                            The points bonus is not one of the task types an
                            operator can choose, so an empty "Choose task type"
                            box would invite them to pick one for a rule they
                            cannot touch. It says what it is instead.
                          */}
                          {task.backup?.system_rule ? (
                            <>
                              <p className="mb-1 text-xs font-medium text-gray-500 dark:text-gray-400">
                                Task type
                              </p>
                              <p className="flex h-11 items-center text-sm text-gray-700 dark:text-gray-300">
                                Automatic bonus
                              </p>
                            </>
                          ) : (
                            <QuestTaskTypeSelect
                              id={typeFieldId}
                              value={task.task_type}
                              disabled={!canEditTaskEconomics}
                              referralTaken={taskDrafts.some(
                                (other, otherIndex) =>
                                  otherIndex !== index &&
                                  other.enabled !== false &&
                                  other.task_type === "friend_referral",
                              )}
                              onChange={(taskType) =>
                                updateTaskType(index, taskType)
                              }
                            />
                          )}
                        </div>
                        {task.backup?.system_rule ? (
                          <>
                            <div className="w-[110px]">
                              <p className="mb-1 text-xs font-medium text-gray-500 dark:text-gray-400">
                                Points
                              </p>
                              <p className="flex h-11 items-center text-sm text-gray-700 dark:text-gray-300">
                                {Number(task.points)}
                              </p>
                            </div>
                            <div className="min-w-[220px] flex-1">
                              <p className="mb-1 text-xs font-medium text-gray-500 dark:text-gray-400">
                                What customers see
                              </p>
                              <p className="flex h-11 items-center text-sm text-gray-700 dark:text-gray-300">
                                {task.wording_en?.trim() || "—"}
                              </p>
                            </div>
                          </>
                        ) : null}
                        {task.task_type === "brand_purchase" && (
                          <div className="min-w-[180px] flex-1">
                            <label
                              htmlFor={brandFieldId}
                              className="mb-1 block text-xs font-medium text-gray-500 dark:text-gray-400"
                            >
                              Brand
                            </label>
                            <div className="flex items-center gap-3">
                              <div className="min-w-0 flex-1">
                                <QuestTaskBrandSelect
                                  id={brandFieldId}
                                  disabled={!canEditTaskEconomics}
                                  valueOfferId={task.offer ?? ""}
                                  selectedOffer={offer}
                                  onSelect={(nextOffer) =>
                                    updateTaskOffer(index, nextOffer)
                                  }
                                />
                              </div>
                            </div>
                          </div>
                        )}
                        {task.task_type === "friend_referral" && (
                          <div className="min-w-[180px] flex-1">
                            <label
                              htmlFor={`${taskFieldPrefix}-completion-rule`}
                              className="mb-1 block text-xs font-medium text-gray-500 dark:text-gray-400"
                            >
                              Complete invitation rule
                            </label>
                            <select
                              id={`${taskFieldPrefix}-completion-rule`}
                              aria-label="Complete invitation rule"
                              value={task.completion_rule ?? "account_created"}
                              disabled={!canEditTaskEconomics}
                              onChange={(event) => {
                                // Capture synchronously — same currentTarget-nulled
                                // crash as the spend-target field (React clears
                                // event.currentTarget before the updater runs).
                                const nextRule = event.target
                                  .value as NonNullable<
                                  TaskDraft["completion_rule"]
                                >;
                                setTaskDrafts((current) =>
                                  current.map((row, i) =>
                                    i === index
                                      ? {
                                          ...row,
                                          completion_rule: nextRule,
                                        }
                                      : row,
                                  ),
                                );
                              }}
                              className="h-11 w-full rounded-lg border border-gray-300 bg-white px-3 text-sm disabled:cursor-not-allowed disabled:opacity-60 dark:border-gray-600 dark:bg-gray-900 dark:text-white/90"
                            >
                              <option value="account_created">
                                Friend creates an account
                              </option>
                              <option value="first_earning_conversion">
                                Friend creates an account and buys something
                              </option>
                            </select>
                            {(() => {
                              // The operator types one number; this says what
                              // actually reaches the referrer, and refuses an
                              // odd value before publish does.
                              const split = referralSplitNotice(task);
                              if (!split) return null;
                              return (
                                <p
                                  role="note"
                                  className={`text-head-sm-desc mt-1.5 ${
                                    split.even
                                      ? "text-gray-600 dark:text-gray-400"
                                      : "font-medium text-red-600 dark:text-red-500"
                                  }`}
                                >
                                  {split.message}
                                </p>
                              );
                            })()}
                          </div>
                        )}
                        {task.task_type === "partner_action" && (
                          // Self-contained field group so the partner
                          // surface can evolve independently — see
                          // QuestTaskPartnerActionFields for the
                          // click ≠ mint completion-rule copy.
                          <div className="flex min-w-[220px] flex-[2] flex-wrap items-end gap-3 [&>*]:min-w-[150px] [&>*]:flex-1">
                            <QuestTaskPartnerActionFields
                              idPrefix={taskFieldPrefix}
                              disabled={!canEditTaskEconomics}
                              value={{
                                partner_key: task.partner_key ?? "",
                                action_key: task.action_key ?? "",
                              }}
                              onChange={(next) =>
                                setTaskDrafts((current) =>
                                  current.map((row, i) =>
                                    i === index
                                      ? {
                                          ...row,
                                          partner_key: next.partner_key,
                                          action_key: next.action_key,
                                        }
                                      : row,
                                  ),
                                )
                              }
                            />
                          </div>
                        )}
                        {task.task_type === "spend_target" && (
                          <div className="min-w-[180px] flex-1">
                            <label
                              htmlFor={`${taskFieldPrefix}-spend-target`}
                              className="mb-1 block text-xs font-medium text-gray-500 dark:text-gray-400"
                            >
                              Spend target (THB)
                            </label>
                            <input
                              id={`${taskFieldPrefix}-spend-target`}
                              aria-label="Spend target (THB)"
                              type="number"
                              min={0.01}
                              step={0.01}
                              value={Number(task.target_thb_minor ?? 0) / 100}
                              disabled={!canEditTaskEconomics}
                              onChange={(event) => {
                                // Capture the value SYNCHRONOUSLY. React nulls
                                // event.currentTarget after the handler returns, and
                                // the setTaskDrafts functional updater runs later (in
                                // the reducer) — reading event.currentTarget.value
                                // there threw "Cannot read properties of null" and
                                // crashed the editor. Guard NaN so a mid-edit value
                                // never poisons the draft.
                                const nextThb = Number(event.target.value);
                                const nextMinor = Number.isFinite(nextThb)
                                  ? Math.round(nextThb * 100)
                                  : 0;
                                setTaskDrafts((current) =>
                                  current.map((row, i) =>
                                    i === index
                                      ? {
                                          ...row,
                                          target_thb_minor: nextMinor,
                                        }
                                      : row,
                                  ),
                                );
                              }}
                              className="h-11 w-full rounded-lg border border-gray-300 bg-white px-3 text-sm disabled:cursor-not-allowed disabled:opacity-60 dark:border-gray-600 dark:bg-gray-900 dark:text-white/90"
                            />
                          </div>
                        )}
                        {task.task_type ? (
                          <div className="w-[110px] shrink-0">
                            <label
                              htmlFor={pointsFieldId}
                              className="mb-1 block text-xs font-medium text-gray-500 dark:text-gray-400"
                            >
                              Points
                            </label>
                            <input
                              id={pointsFieldId}
                              name={pointsFieldId}
                              type="number"
                              min={2}
                              max={10000}
                              value={task.points}
                              disabled={!canEditTaskEconomics}
                              onChange={(e) =>
                                setTaskDrafts((current) =>
                                  current.map((row, i) =>
                                    i === index
                                      ? {
                                          ...row,
                                          points: Number(e.target.value),
                                        }
                                      : row,
                                  ),
                                )
                              }
                              className="h-11 w-full rounded-lg border border-gray-300 bg-white px-3 text-center text-sm disabled:cursor-not-allowed disabled:opacity-60 dark:border-gray-600 dark:bg-gray-900 dark:text-white/90"
                            />
                          </div>
                        ) : null}
                        <ControlButton
                          role="secondary"
                          // The points bonus is paid by separate code nothing
                          // on this screen reaches, so removing its row would
                          // hide a rule that keeps paying. Every other backup
                          // row can go: it stops showing AND stops paying.
                          disabled={
                            !canEditTaskEconomics ||
                            task.backup?.system_rule === true
                          }
                          title={
                            task.backup?.system_rule
                              ? "This is an automatic system rule, not a brand — it cannot be removed here."
                              : undefined
                          }
                          onClick={() => removeTask(index)}
                        >
                          Remove
                        </ControlButton>
                      </div>

                      {/*
                        Each frame states its own problem. The panel used to
                        carry one message for the whole list, which named the
                        fault without naming the task.
                      */}
                      {taskErrors[index] ? (
                        <p className="mt-2 flex items-start gap-1.5 text-sm text-red-600 dark:text-red-300">
                          <span aria-hidden>⚠</span>
                          <span>{taskErrors[index]}</span>
                        </p>
                      ) : null}

                      {/*
                        The question the operator could not answer from the old
                        screen: "if admin creates a task, what happens to the
                        backup set?" The answer is per-row, so it is stated on
                        the row it is true of rather than in a paragraph above
                        a list.
                      */}
                      {isBackup ? (
                        <p
                          data-testid="quest-backup-task-note"
                          className="mt-2 flex items-start gap-1.5 text-sm text-amber-700 dark:text-amber-300"
                        >
                          <span aria-hidden>⚠</span>
                          <span>
                            {backupTaskNotice(
                              task,
                              offer?.offer_name_display || offer?.offer_name,
                            )}
                          </span>
                        </p>
                      ) : null}

                      {/*
                        A row adopted from the backup set carries no offer or
                        brand number yet — the server resolves those when it
                        stores the task — so the line would print two bare
                        labels with nothing after them.
                      */}
                      {task.task_type === "brand_purchase" &&
                      offer &&
                      Number.isFinite(Number(task.offer_id)) &&
                      Number.isFinite(Number(task.merchant_id)) ? (
                        <div className="mt-2 flex flex-wrap gap-x-3 gap-y-1 text-xs text-gray-500 dark:text-gray-400">
                          <span>Offer {task.offer_id}</span>
                          <span>Brand {task.merchant_id}</span>
                        </div>
                      ) : null}

                      {task.task_type && (
                        <>
                          <div className="mt-4">
                            <div>
                              <QuestTaskWordingFields
                                idPrefix={taskFieldPrefix}
                                disabled={!canEditTaskWording}
                                offer={offer}
                                logo={offer ? offerLogo(offer) : undefined}
                                value={{
                                  wording_en: task.wording_en ?? "",
                                  wording_th: task.wording_th ?? "",
                                }}
                                onChange={(next) =>
                                  setTaskDrafts((current) =>
                                    current.map((row, i) =>
                                      i === index
                                        ? {
                                            ...row,
                                            wording_en: next.wording_en,
                                            wording_th: next.wording_th,
                                          }
                                        : row,
                                    ),
                                  )
                                }
                              />
                            </div>

                            {/*
                              How the task is actually doing, as a footnote
                              rather than a panel competing with the fields.
                              The Enabled toggle that used to head this box is
                              gone — it belongs with the winner table, and a
                              task's saved enabled value rides through the
                              draft untouched in the meantime.
                            */}
                            <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-1 border-t border-dashed border-gray-200 pt-3 text-xs text-gray-500 dark:border-gray-800 dark:text-gray-400">
                              <span>
                                Generated{" "}
                                <span className="font-semibold text-gray-700 tabular-nums dark:text-gray-300">
                                  {summary?.generated_count ?? 0}
                                </span>
                              </span>
                              <span>
                                Latest click{" "}
                                <span className="font-semibold text-gray-700 dark:text-gray-300">
                                  {summary?.latest_click
                                    ? formatDate(summary.latest_click)
                                    : "—"}
                                </span>
                              </span>
                              <QuestTaskInsightsStrip
                                insight={insight}
                                unavailable={taskInsightsUnavailable}
                              />
                              {task.task_type === "brand_purchase" &&
                                task.offer && (
                                  <a
                                    href={
                                      summary?.customer_path
                                        ? appLinks.path(summary.customer_path)
                                        : appLinks.offer(task.offer)
                                    }
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    className="text-brand-600 dark:text-brand-400 hover:underline"
                                  >
                                    Customer page ↗
                                  </a>
                                )}
                            </div>
                          </div>

                          <div className="mt-4">
                            <label
                              htmlFor={notesFieldId}
                              className="mb-1 block text-xs font-medium text-gray-500 dark:text-gray-400"
                            >
                              Notes
                            </label>
                            <Input
                              id={notesFieldId}
                              name={notesFieldId}
                              value={task.notes ?? ""}
                              disabled={!canEditTaskNotes}
                              onChange={(e) =>
                                setTaskDrafts((current) =>
                                  current.map((row, i) =>
                                    i === index
                                      ? { ...row, notes: e.target.value }
                                      : row,
                                  ),
                                )
                              }
                            />
                          </div>
                        </>
                      )}
                    </article>
                  );
                })}
              </div>

              {/* Same placement rule as Add rank reward on step 2. */}
              <ControlButton
                role="secondary"
                disabled={!canEditTaskEconomics}
                onClick={addTask}
                className="mt-3 w-full border-dashed"
              >
                Add task
              </ControlButton>

              {taskDrafts.length === 0 && (
                <div className="mt-3 rounded-xl border border-gray-100 dark:border-gray-800">
                  <NoData>No quest tasks configured for this campaign.</NoData>
                </div>
              )}

              {/*
                Mirrors the prize total on step 2: the number an operator is
                committing to, stated once, rather than left to be counted off
                a list. The five-task minimum is the founder's, and it is the
                line the rail turns amber on.
              */}
              {stepperEnabled && taskDrafts.length > 0 ? (
                <div className="mt-4 flex items-baseline justify-between gap-4 border-t border-dashed border-gray-200 pt-4 dark:border-gray-800">
                  <span className="text-sm text-gray-500 dark:text-gray-400">
                    Brands earning points
                  </span>
                  <span className="text-2xl font-semibold text-gray-900 tabular-nums dark:text-white">
                    {taskDrafts.length}
                    {taskDrafts.length < 5 ? (
                      <span className="text-warning-600 dark:text-warning-500 ml-2 text-sm font-medium">
                        needs at least 5
                      </span>
                    ) : null}
                  </span>
                </div>
              ) : null}
            </section>
          )}

          {activeDetailTab === "leaderboard" && (
            <section
              id="quest-detail-panel-leaderboard"
              role="tabpanel"
              aria-labelledby="quest-detail-tab-leaderboard"
            >
              {questConfigWarningFor("QUEST_LIVE_WITHOUT_PROVISIONAL_SCORING")}
              <div className="mb-3 flex flex-col gap-2 xl:flex-row xl:items-center xl:justify-between">
                {/*
                  No heading here. The entry block directly above already names
                  this section and carries the gate; repeating "Winners" a third
                  time between them read as three separate things.
                */}
                <p className="text-sm text-gray-500 dark:text-gray-400">
                  {winnerGate.open
                    ? "Review campaign ranking, point totals, bonuses, and matched rewards."
                    : "Ranking so far. Contact details stay hidden until this round has finished settling."}
                </p>
                <ControlButton
                  role="secondary"
                  disabled={!selectedQuest || leaderboardQuery.isFetching}
                  onClick={() => leaderboardQuery.refetch()}
                >
                  Refresh
                </ControlButton>
              </div>

              {isLatestAvailableLeaderboard && (
                <div className="mb-3 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800 dark:border-amber-900/50 dark:bg-amber-950/30 dark:text-amber-200">
                  No points were found for{" "}
                  {formatDate(leaderboardQuery.data?.empty_range_start_date)} -{" "}
                  {formatDate(leaderboardQuery.data?.empty_range_end_date)}.
                  Showing latest available leaderboard from{" "}
                  {formatDate(leaderboardQuery.data?.source_start_date)} -{" "}
                  {formatDate(leaderboardQuery.data?.source_end_date)} for local
                  QA.
                </div>
              )}

              <div
                className={`${ADMIN_TABLE_SCROLL_CLASS} rounded-xl border border-gray-100 dark:border-gray-800`}
              >
                {leaderboardQuery.isLoading ? (
                  <div className="p-6 text-sm text-gray-500">
                    Loading winners...
                  </div>
                ) : leaderboardRows.length === 0 ? (
                  <NoData>No points for this round yet.</NoData>
                ) : (
                  <Table className="min-w-[820px]">
                    <TableHeader>
                      <TableRow>
                        <TableCell isHeader className="px-4 py-3 text-center">
                          Rank
                        </TableCell>
                        <TableCell isHeader className="px-4 py-3">
                          User
                        </TableCell>
                        <TableCell isHeader className="px-4 py-3 text-right">
                          Points
                        </TableCell>
                        <TableCell isHeader className="px-4 py-3 text-right">
                          Reward
                        </TableCell>
                        <TableCell isHeader className="px-4 py-3 text-right">
                          Payout
                        </TableCell>
                        <TableCell isHeader className="px-4 py-3 text-right">
                          Bonuses
                        </TableCell>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {leaderboardRows.map((row) => {
                        const configuredReward = rewardForRank(
                          leaderboardRewards,
                          row.rank,
                        );
                        return (
                          <TableRow key={`${row.rank}-${row.user_id}`}>
                            <TableCell className="px-4 py-3 text-center text-sm font-semibold text-gray-800 dark:text-white/90">
                              {row.rank}
                            </TableCell>
                            <TableCell className="px-4 py-3">
                              {/*
                                Copy sits beside the value rather than in a
                                column of its own. These three are what gets
                                retyped into the announcement, and a Thai
                                display name retyped by hand is where the
                                wrong-winner typo comes from.
                              */}
                              <div className="flex items-center">
                                <span className="max-w-[280px] truncate text-sm font-medium text-gray-900 dark:text-white">
                                  {row.username || "Unknown user"}
                                </span>
                                <CopyButton
                                  value={row.username}
                                  title="Copy username"
                                />
                              </div>
                              {/*
                                The gate withholds the contact detail, not the
                                row. A settling round still shows who is ahead;
                                it just refuses to hand over the means to write
                                to them, because the order can still change.
                              */}
                              <div className="flex items-center">
                                <span className="max-w-[280px] truncate text-xs text-gray-500 dark:text-gray-400">
                                  {winnerGate.open
                                    ? row.email || row.user_id
                                    : "Email locked until final"}
                                </span>
                                {winnerGate.open ? (
                                  <CopyButton
                                    value={row.email || row.user_id}
                                    title="Copy email"
                                  />
                                ) : null}
                              </div>
                            </TableCell>
                            <TableCell className="px-4 py-3 text-right text-sm text-gray-700 dark:text-gray-300">
                              <span className="inline-flex items-center justify-end">
                                {Number(row.point || 0).toLocaleString()}
                                <CopyButton
                                  value={String(row.point ?? 0)}
                                  title="Copy points"
                                />
                              </span>
                            </TableCell>
                            <TableCell className="px-4 py-3 text-right text-sm font-semibold text-gray-900 dark:text-white">
                              {formatReward(
                                row.reward ?? configuredReward.reward,
                                row.currency ?? configuredReward.currency,
                              )}
                            </TableCell>
                            <TableCell className="px-4 py-3 text-right">
                              <QuestWinnerPayoutCell
                                questId={selectedQuest?._id ?? ""}
                                row={{
                                  ...row,
                                  reward: row.reward ?? configuredReward.reward,
                                  currency:
                                    row.currency ?? configuredReward.currency,
                                }}
                                canPay={
                                  winnerGate.open &&
                                  role === "super_admin" &&
                                  !isLatestAvailableLeaderboard
                                }
                                onPaid={() => {
                                  void leaderboardQuery.refetch();
                                }}
                              />
                            </TableCell>
                            <TableCell className="px-4 py-3 text-right text-xs text-gray-500 dark:text-gray-400">
                              <div>
                                Quest:{" "}
                                {Number(
                                  row.extra_point_received || 0,
                                ).toLocaleString()}
                              </div>
                              <div>
                                Referral:{" "}
                                {Number(
                                  row.extra_point_referral || 0,
                                ).toLocaleString()}
                              </div>
                              <div>
                                Social:{" "}
                                {Number(
                                  row.point_social_reward || 0,
                                ).toLocaleString()}
                              </div>
                            </TableCell>
                          </TableRow>
                        );
                      })}
                    </TableBody>
                  </Table>
                )}
              </div>
            </section>
          )}

          {activeDetailTab === "rewards" && stepperEnabled ? (
            <QuestStepHeader
              title="Rewards"
              blurb="What each rank wins when the month ends. Paid into the winner's wallet on the 7th of the following month."
              pill={
                rewardDrafts.length > 0
                  ? { label: `${rewardDrafts.length} ranks`, tone: "ok" }
                  : { label: "No prizes yet", tone: "warn" }
              }
            />
          ) : null}
          {activeDetailTab === "rewards" && (
            <section
              id="quest-detail-panel-rewards"
              role="tabpanel"
              aria-labelledby="quest-detail-tab-rewards"
            >
              {questConfigWarningFor("QUEST_LIVE_WITHOUT_REWARDS")}
              {/*
                One notice, at the top of the step. There used to be a second,
                hardcoded green box under the prize total saying the opposite
                on a live quest — and still promising the confirmation prompt
                that the outright lock replaced.
              */}
              {rewardLockNotice.tone === "success" ? (
                <div className="border-success-200 border-l-success-500 bg-success-50 dark:border-success-800 dark:border-l-success-500 dark:bg-success-500/10 mb-4 rounded-lg border border-l-4 px-4 py-3 text-sm">
                  <p className="text-success-800 dark:text-success-300 font-semibold">
                    {rewardLockNotice.title}
                  </p>
                  <p className="text-success-700 dark:text-success-400 mt-0.5">
                    {rewardLockNotice.body}
                  </p>
                </div>
              ) : (
                <div className="border-warning-200 border-l-warning-500 bg-warning-50 dark:border-warning-800 dark:border-l-warning-500 dark:bg-warning-500/10 mb-4 rounded-lg border border-l-4 px-4 py-3 text-sm">
                  <p className="text-warning-800 dark:text-warning-300 font-semibold">
                    {rewardLockNotice.title}
                  </p>
                  <p className="text-warning-700 dark:text-warning-400 mt-0.5">
                    {rewardLockNotice.body}
                  </p>
                </div>
              )}
              {/*
                Distribution leads the step: how the prizes get paid is the
                decision that gates setting the amounts, so it reads before
                the Add button rather than after it.
              */}
              <article className="mb-4 rounded-xl border border-gray-100 bg-white p-4 dark:border-gray-800 dark:bg-white/[0.03]">
                <div className="grid gap-4">
                  <div>
                    {/*
                      The saved schedule is a state, not a field, so it reads as
                      the card's tag rather than a boxed value competing with
                      the controls that set it. Same pill the step header uses.
                    */}
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <h6 className="text-sm font-semibold text-gray-900 dark:text-white">
                        Reward distribution
                      </h6>
                      {/*
                        Reads the draft, not the saved value. It previously
                        showed "Not scheduled" while a payout date and time sat
                        directly beneath it — the tag describing the quest as
                        unscheduled and the fields describing when it pays.
                      */}
                      <QuestStatusPill
                        label={
                          rewardDistributionDraft.mode === "manual"
                            ? "Manual"
                            : rewardDistributionParts(
                                  campaignDraft.endDate,
                                  rewardDistributionDraft,
                                ).note === null
                              ? "Scheduled"
                              : "Not scheduled"
                        }
                        tone={
                          rewardDistributionDraft.mode === "manual"
                            ? "info"
                            : rewardDistributionParts(
                                  campaignDraft.endDate,
                                  rewardDistributionDraft,
                                ).note === null
                              ? "ok"
                              : "warn"
                        }
                      />
                    </div>
                    {/*
                      One decision — do you hand the prizes out yourself, or
                      does the system — instead of a three-way enum an operator
                      had to decode. The API stores the payout instant as
                      "campaign end + N days", so the resulting date is shown
                      computed and read-only: editable text here could disagree
                      with what actually fires, which on a payout is the one
                      thing that must never happen.
                    */}
                    <div className="mt-3 flex flex-col gap-4">
                      {/*
                        The shared Switch, laid out the way the Offers editor
                        lays out "All product types": control, then title, then
                        the sentence explaining what the current position means.
                        A bare checkbox read as a form field rather than a mode
                        chooser, and this is a mode chooser.
                      */}
                      <div className="flex min-w-0 items-start gap-3 sm:max-w-md">
                        <Switch
                          label=""
                          /* The visible "Manual distribution" title sits in a
                             sibling <p>, so without this the control announced
                             as an unnamed checkbox. */
                          ariaLabel="Manual distribution"
                          checked={rewardDistributionDraft.mode === "manual"}
                          disabled={!canEditRewards}
                          onChange={(checked) => {
                            // Flipping the switch IS the decision, so it opens
                            // the prize editor the same way entering a delay
                            // does.
                            setRewardDistributionDraft((draft) => {
                              if (checked) {
                                // Keep the delay so switching back restores the
                                // operator's schedule rather than dropping to 0.
                                return {
                                  mode: "manual",
                                  delayDays: draft.delayDays,
                                };
                              }
                              const days =
                                draft.delayDays > 0
                                  ? draft.delayDays
                                  : DEFAULT_REWARD_DELAY_DAYS;
                              return {
                                mode:
                                  days === 0 ? "campaign_end" : "after_days",
                                delayDays: days,
                              };
                            });
                          }}
                        />
                        <div className="min-w-0">
                          <p className="text-sm font-medium text-gray-800 dark:text-gray-200">
                            Manual distribution
                          </p>
                          <p className="text-theme-xs text-gray-500 dark:text-gray-400">
                            {rewardDistributionDraft.mode === "manual" ? (
                              <>
                                On — you hand these out yourself from the
                                Winners list after the round settles. Create
                                Reward stays the backstop for a one-off grant.
                              </>
                            ) : (
                              "Off — the system pays the winners automatically at the scheduled time."
                            )}
                          </p>
                        </div>
                      </div>

                      {rewardDistributionDraft.mode !== "manual" ? (
                        <div className="grid gap-3 md:grid-cols-2">
                          <div>
                            <label
                              htmlFor="quest-reward-distribution-delay-days"
                              className="mb-1 block text-xs font-medium text-gray-500 dark:text-gray-400"
                            >
                              Days after the quest ends
                            </label>
                            <input
                              id="quest-reward-distribution-delay-days"
                              name="quest-reward-distribution-delay-days"
                              type="number"
                              min={0}
                              max={365}
                              aria-label="Reward distribution delay days"
                              value={rewardDistributionDraft.delayDays}
                              disabled={!canEditRewards}
                              onChange={(e) => {
                                // Setting the delay is itself the decision, so
                                // it satisfies the gate the same way the switch
                                // does — otherwise an operator who goes straight
                                // for the days box stays locked out of prizes.
                                const days = Math.max(
                                  0,
                                  Math.min(365, Number(e.target.value) || 0),
                                );
                                setRewardDistributionDraft(() => ({
                                  // 0 days is "the moment it ends", which the
                                  // API models as campaign_end rather than
                                  // after_days — that rejects a delay below 1.
                                  mode:
                                    days === 0 ? "campaign_end" : "after_days",
                                  delayDays: days,
                                }));
                              }}
                              className="h-11 w-full rounded-lg border border-gray-300 bg-white px-3 text-sm disabled:cursor-not-allowed disabled:opacity-60 dark:border-gray-600 dark:bg-gray-900 dark:text-white/90"
                            />
                            <p className="mt-1 text-xs text-gray-500 dark:text-gray-400">
                              0 pays the moment the quest closes
                            </p>
                          </div>
                          <div className="grid grid-cols-2 gap-3">
                            <div>
                              <span className="mb-1 block text-xs font-medium text-gray-500 dark:text-gray-400">
                                Payout date
                              </span>
                              <input
                                type="text"
                                readOnly
                                aria-label="Computed payout date"
                                value={
                                  rewardDistributionParts(
                                    campaignDraft.endDate,
                                    rewardDistributionDraft,
                                  ).date
                                }
                                className="h-11 w-full cursor-not-allowed rounded-lg border border-gray-200 bg-gray-100 px-3 text-sm text-gray-600 tabular-nums dark:border-gray-800 dark:bg-white/[0.02] dark:text-gray-300"
                              />
                            </div>
                            <div>
                              <span className="mb-1 block text-xs font-medium text-gray-500 dark:text-gray-400">
                                Payout time
                              </span>
                              <input
                                type="text"
                                readOnly
                                aria-label="Computed payout time"
                                value={
                                  rewardDistributionParts(
                                    campaignDraft.endDate,
                                    rewardDistributionDraft,
                                  ).time
                                }
                                className="h-11 w-full cursor-not-allowed rounded-lg border border-gray-200 bg-gray-100 px-3 text-sm text-gray-600 tabular-nums dark:border-gray-800 dark:bg-white/[0.02] dark:text-gray-300"
                              />
                            </div>
                            <p className="col-span-2 mt-1 text-xs text-gray-500 dark:text-gray-400">
                              {rewardDistributionParts(
                                campaignDraft.endDate,
                                rewardDistributionDraft,
                              ).note ??
                                "Calculated from the end date — Bangkok time, not editable"}
                            </p>
                          </div>
                        </div>
                      ) : null}
                    </div>
                  </div>
                </div>
              </article>
              <div className="mb-3 flex flex-col gap-2 xl:flex-row xl:items-center xl:justify-between">
                <div>
                  {/* The step header already names this pane; repeating it
                      here printed "Rewards" twice under the stepper. */}
                  {stepperEnabled ? null : (
                    <>
                      <h5 className="text-base font-semibold text-gray-900 dark:text-white">
                        Rewards
                      </h5>
                      <p className="mt-1 text-sm text-gray-500 dark:text-gray-400">
                        Configure the reward amount for each leaderboard rank in
                        this Quest campaign.
                      </p>
                    </>
                  )}
                  {rewardValidationError && (
                    <p className="mt-1 text-sm text-red-600 dark:text-red-300">
                      {rewardValidationError}
                    </p>
                  )}
                </div>
              </div>

              <div className="space-y-3">
                {rewardDrafts.map((reward, index) => {
                  const rewardFieldPrefix = `quest-reward-${index}`;
                  const rewardFieldId = `${rewardFieldPrefix}-amount`;
                  const currencyFieldId = `${rewardFieldPrefix}-currency`;
                  // Saved on a started quest: entrants are competing for this
                  // exact amount, so it is read-only rather than confirmable.
                  const rewardLocked = lockedRanks.has(Number(reward.rank));
                  const rewardEditable = canEditRewards && !rewardLocked;
                  return (
                    /*
                      A locked prize is drawn as a closed row, not as an open
                      one with a note beside it: sunken instead of raised, a
                      dashed edge instead of a solid one, and the rank badge
                      off its brand colour. A greyed word next to a card that
                      still looks like every other card reads as a comment ON
                      the card rather than as the card being shut.
                    */
                    <article
                      key={reward.clientId}
                      data-testid={
                        rewardLocked ? "quest-reward-row-locked" : undefined
                      }
                      aria-disabled={rewardLocked || undefined}
                      className={
                        rewardLocked
                          ? "rounded-xl border border-dashed border-gray-300 bg-gray-50 p-4 dark:border-gray-800 dark:bg-white/[0.02]"
                          : "shadow-theme-xs rounded-xl border border-gray-100 bg-white p-4 dark:border-gray-800 dark:bg-white/[0.03]"
                      }
                    >
                      <div className="flex flex-wrap items-end gap-3">
                        {/*
                          The rank IS the row's position, kept in step by
                          renumberRewards, so it reads as the same numbered
                          badge the task rows use rather than as a disabled
                          text box an operator would try to type into.
                        */}
                        <span
                          aria-label={`Rank ${reward.rank}`}
                          className={`flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-sm font-semibold tabular-nums ${
                            rewardLocked
                              ? "bg-gray-200 text-gray-500 dark:bg-white/[0.06] dark:text-gray-400"
                              : "bg-brand-50 text-brand-600 dark:bg-brand-500/10 dark:text-brand-300"
                          }`}
                        >
                          {reward.rank}
                        </span>
                        {rewardLocked ? (
                          /*
                            Read, not operated. A disabled input is still a box
                            an operator will click into and wonder about; the
                            rank badge in this same row was written the same
                            way, "rather than as a disabled text box an
                            operator would try to type into".
                          */
                          <div className="flex flex-1 flex-wrap items-baseline gap-x-2 gap-y-1">
                            <span className="text-lg font-semibold text-gray-700 tabular-nums dark:text-gray-300">
                              {Number(reward.reward).toLocaleString()}
                            </span>
                            <span className="text-sm text-gray-500 dark:text-gray-400">
                              {reward.currency}
                            </span>
                          </div>
                        ) : (
                          <>
                            <div className="min-w-[150px] flex-1">
                              <label
                                htmlFor={rewardFieldId}
                                className="mb-1 block text-xs font-medium text-gray-500 dark:text-gray-400"
                              >
                                Reward
                              </label>
                              <input
                                id={rewardFieldId}
                                name={rewardFieldId}
                                type="number"
                                min={0}
                                max={1000000}
                                value={reward.reward}
                                disabled={!rewardEditable}
                                onChange={(e) =>
                                  updateReward(index, {
                                    reward: Number(e.target.value),
                                  })
                                }
                                className={`h-11 w-full rounded-lg border px-3 text-right text-sm disabled:cursor-not-allowed ${
                                  rewardLocked
                                    ? "border-transparent bg-gray-100 text-gray-500 dark:bg-white/[0.04] dark:text-gray-400"
                                    : "border-gray-300 bg-white disabled:opacity-60 dark:border-gray-600 dark:bg-gray-900 dark:text-white/90"
                                }`}
                              />
                            </div>
                            <div className="w-[110px]">
                              <label
                                htmlFor={currencyFieldId}
                                className="mb-1 block text-xs font-medium text-gray-500 dark:text-gray-400"
                              >
                                Currency
                              </label>
                              <Input
                                id={currencyFieldId}
                                name={currencyFieldId}
                                value={reward.currency}
                                disabled={!rewardEditable}
                                onChange={(e) =>
                                  updateReward(index, {
                                    currency: e.target.value.toUpperCase(),
                                  })
                                }
                              />
                            </div>
                          </>
                        )}
                        {rewardLocked ? (
                          <span className="rounded bg-gray-200 px-1.5 py-0.5 text-[10px] font-medium tracking-wide text-gray-600 uppercase dark:bg-white/[0.06] dark:text-gray-400">
                            Locked
                          </span>
                        ) : (
                          <ControlButton
                            role="secondary"
                            disabled={!canEditRewards}
                            onClick={() => removeReward(index)}
                          >
                            Remove
                          </ControlButton>
                        )}
                      </div>
                    </article>
                  );
                })}
              </div>

              {/*
                The add control sits directly under the rows it appends to, so
                the button is next to its own result. With nothing added yet it
                still reads before the empty state — there is no list for it to
                sit under, and an empty panel should lead with the action.
              */}
              <ControlButton
                role="secondary"
                disabled={!canEditRewards}
                onClick={addReward}
                className="mt-3 w-full border-dashed"
              >
                Add rank reward
              </ControlButton>

              {rewardDrafts.length === 0 && (
                <div className="mt-3 rounded-xl border border-gray-100 dark:border-gray-800">
                  <NoData>No rank rewards configured for this campaign.</NoData>
                </div>
              )}

              {/*
                The prize pool as one number, and when it stops being editable.
                A rank list answers "what does 3rd get"; it does not answer
                "what is this month costing me", which is the figure an
                operator is actually approving.
              */}
              {stepperEnabled ? (
                <>
                  {rewardDrafts.length > 0 ? (
                    <div className="mt-4 flex items-baseline justify-between gap-4 border-t border-dashed border-gray-200 pt-4 dark:border-gray-800">
                      <span className="text-sm text-gray-500 dark:text-gray-400">
                        Total prize pool
                      </span>
                      <span className="text-2xl font-semibold text-gray-900 tabular-nums dark:text-white">
                        {sumRewardTotal(rewardsPayload.rewards)}
                      </span>
                    </div>
                  ) : null}
                </>
              ) : null}
            </section>
          )}

          {/*
            Go back / Next. The rail already allows jumping anywhere, so this
            exists for the operator who just wants to be walked through it —
            the guided path the founder asked for, without blocking the
            unguided one. Neither control is ever disabled on the strength of
            an incomplete step; only "back" from step 1 has nowhere to go.
          */}
          {stepperEnabled && creatingNew ? (
            <div className="mt-8 flex flex-wrap items-center gap-3 border-t border-gray-200 pt-6 dark:border-gray-800">
              <p className="text-xs text-gray-500 dark:text-gray-400">
                {STEPPER_ORDER.indexOf(stepperStepId) + 1 > 0
                  ? `Step ${STEPPER_ORDER.indexOf(stepperStepId) + 1} of 3`
                  : "Leaderboard"}
                {" · nothing is live yet"}
              </p>
              <div className="ml-auto flex gap-2">
                <ControlButton
                  role="secondary"
                  disabled={STEPPER_ORDER.indexOf(stepperStepId) <= 0}
                  onClick={() =>
                    setActiveDetailTab(
                      STEPPER_ORDER[
                        Math.max(0, STEPPER_ORDER.indexOf(stepperStepId) - 1)
                      ],
                    )
                  }
                >
                  Go back
                </ControlButton>
                {STEPPER_ORDER.indexOf(stepperStepId) <
                STEPPER_ORDER.length - 1 ? (
                  <ControlButton
                    onClick={() =>
                      setActiveDetailTab(
                        STEPPER_ORDER[STEPPER_ORDER.indexOf(stepperStepId) + 1],
                      )
                    }
                  >
                    Next
                  </ControlButton>
                ) : (
                  launchButton
                )}
              </div>
            </div>
          ) : null}

          {/*
            Editing ends every step the same way: Go back, Next, Save. Creating
            commits once at the end, but an edit is an errand that can finish
            wherever the operator happens to be, so the commit sits beside the
            navigation on all three steps rather than only under the last one.

            Back and Next stay present at the ends and go disabled instead of
            disappearing, so the row does not reshuffle under the pointer.
          */}
          {stepperEnabled && !creatingNew ? (
            <div className="mt-8 flex flex-wrap items-center gap-3 border-t border-gray-200 pt-6 dark:border-gray-800">
              <p className="text-xs text-gray-500 dark:text-gray-400">
                One action saves the campaign, tasks, and rewards together. If a
                stage fails, review the error before retrying.
              </p>
              <div className="ml-auto flex gap-2">
                <ControlButton
                  role="secondary"
                  disabled={STEPPER_ORDER.indexOf(stepperStepId) <= 0}
                  onClick={() =>
                    setActiveDetailTab(
                      STEPPER_ORDER[
                        Math.max(0, STEPPER_ORDER.indexOf(stepperStepId) - 1)
                      ],
                    )
                  }
                >
                  Go back
                </ControlButton>
                <ControlButton
                  role="secondary"
                  disabled={
                    STEPPER_ORDER.indexOf(stepperStepId) >=
                    STEPPER_ORDER.length - 1
                  }
                  onClick={() =>
                    setActiveDetailTab(
                      STEPPER_ORDER[
                        Math.min(
                          STEPPER_ORDER.length - 1,
                          STEPPER_ORDER.indexOf(stepperStepId) + 1,
                        )
                      ],
                    )
                  }
                >
                  Next
                </ControlButton>
                {launchButton}
              </div>
            </div>
          ) : null}

          {/*
            The flag-off layout keeps its own save block. Under the stepper the
            same button lives in the header and step foot above, so this renders
            nothing rather than showing it a third time.
          */}
          {stepperEnabled ? null : (
            <div className="mt-8 flex flex-col items-end gap-2 border-t border-gray-200 pt-6 dark:border-gray-800">
              {launchButton}
              <p className="text-xs text-gray-500 dark:text-gray-400">
                One action coordinates campaign, task, and reward settings. If a
                stage fails, review the error before retrying.
              </p>
            </div>
          )}
        </div>
      </div>

      {/*
        The live reward-change confirmation. The API refuses a reward edit on a
        running campaign without `acknowledge_live_reward_change`; this is where
        that acknowledgement is actually earned. Sending it automatically would
        make the client grant its own consent and reduce the API gate to
        ceremony.
      */}
      <Modal
        isOpen={liveRewardPromptOpen}
        onClose={() => setLiveRewardPromptOpen(false)}
      >
        <div className="p-4">
          <h4 className="text-lg font-semibold text-gray-900 dark:text-white">
            This campaign is already running
          </h4>
          <p className="mt-2 text-sm text-gray-600 dark:text-gray-300">
            Entrants are competing for the current prize tiers. Changing them
            now changes what they are playing for.
          </p>
          <dl className="mt-4 space-y-2 text-sm">
            <div className="flex items-center justify-between gap-4">
              <dt className="text-gray-500 dark:text-gray-400">
                Current total
              </dt>
              <dd
                data-testid="live-reward-current-total"
                className="font-medium text-gray-900 dark:text-white"
              >
                {sumRewardTotal(rewardsBaseline.rewards)}
              </dd>
            </div>
            <div className="flex items-center justify-between gap-4">
              <dt className="text-gray-500 dark:text-gray-400">New total</dt>
              <dd
                data-testid="live-reward-next-total"
                className="font-medium text-gray-900 dark:text-white"
              >
                {sumRewardTotal(rewardsPayload.rewards)}
              </dd>
            </div>
          </dl>
          <p className="mt-4 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-800 dark:border-amber-800 dark:bg-amber-950/30 dark:text-amber-200">
            The banner artwork still shows the previous amounts. Re-upload it
            separately if the figures are printed on the image.
          </p>
          <div className="mt-5 flex justify-end gap-3">
            <ControlButton
              role="secondary"
              onClick={() => setLiveRewardPromptOpen(false)}
            >
              Cancel
            </ControlButton>
            <ControlButton
              onClick={() => {
                liveRewardChangeConfirmedRef.current = true;
                setLiveRewardPromptOpen(false);
                saveAllMutation.mutate();
              }}
            >
              Change prize tiers
            </ControlButton>
          </div>
        </div>
      </Modal>

      {/*
        Launch review. Everything below is on a different step from the button
        that commits it, so an operator would otherwise confirm a month's
        campaign without seeing its dates, prize pool or task count together.
        GGQ August launched with an empty prize table; a summary is the cheapest
        place to notice that.
      */}
      <Modal
        isOpen={launchReviewOpen}
        onClose={() => setLaunchReviewOpen(false)}
      >
        <div className="p-5">
          <h4 className="mb-1 text-lg font-semibold text-gray-900 dark:text-white">
            Ready to launch?
          </h4>
          <p className="mb-4 text-sm text-gray-500 dark:text-gray-400">
            The quest opens by itself at the start time, and closes by itself at
            the end time. You do not need to come back.
          </p>
          <dl className="mb-4 divide-y divide-gray-200 text-sm dark:divide-gray-700">
            <div className="flex justify-between gap-4 py-2">
              <dt className="text-gray-500 dark:text-gray-400">Runs</dt>
              <dd className="font-medium text-gray-900 tabular-nums dark:text-white">
                {campaignDraft.startDate || "—"} →{" "}
                {campaignDraft.endDate || "—"}
              </dd>
            </div>
            <div className="flex justify-between gap-4 py-2">
              <dt className="text-gray-500 dark:text-gray-400">Prize pool</dt>
              <dd className="font-medium text-gray-900 tabular-nums dark:text-white">
                {sumRewardTotal(rewardsPayload.rewards)} across{" "}
                {rewardDrafts.length} rank
                {rewardDrafts.length === 1 ? "" : "s"}
              </dd>
            </div>
            <div className="flex justify-between gap-4 py-2">
              <dt className="text-gray-500 dark:text-gray-400">Tasks</dt>
              <dd className="font-medium text-gray-900 tabular-nums dark:text-white">
                {taskDrafts.length} brand
                {taskDrafts.length === 1 ? "" : "s"}
              </dd>
            </div>
          </dl>
          {questStepperStates.some((step) => step.status === "incomplete") ? (
            <div className="mb-4 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-800 dark:border-amber-800 dark:bg-amber-950/30 dark:text-amber-200">
              Some steps are still marked as needing attention:{" "}
              {questStepperStates
                .filter((step) => step.status === "incomplete")
                .map((step) => step.label)
                .join(" · ")}
            </div>
          ) : null}
          <p className="mb-4 text-xs text-gray-500 dark:text-gray-400">
            Once it starts, the dates and audience lock. Prizes and tasks stay
            editable while it runs.
          </p>
          <div className="flex justify-end gap-2">
            <ControlButton
              role="secondary"
              onClick={() => setLaunchReviewOpen(false)}
            >
              Keep editing
            </ControlButton>
            <ControlButton
              onClick={() => {
                setLaunchReviewOpen(false);
                runSaveAll();
              }}
            >
              Launch quest
            </ControlButton>
          </div>
        </div>
      </Modal>

      <Modal isOpen={detailsOpen} onClose={() => setDetailsOpen(false)}>
        <div className="p-4">
          <h4 className="text-lg font-semibold text-gray-900 dark:text-white">
            Customer Quest task preview
          </h4>
          <div className="mt-4 space-y-3">
            {!creatingNew && effectiveTaskCatalog
              ? effectiveTaskCatalog.tasks.map((task) => (
                  <div
                    key={`preview-effective-${task.task_key}`}
                    className="flex items-center justify-between gap-4 border-b border-gray-100 pb-3 dark:border-gray-800"
                  >
                    <div className="flex min-w-0 items-center gap-3">
                      {task.offer?.logo_uri ? (
                        <RemoteOrBlobImage
                          src={task.offer.logo_uri}
                          alt={task.offer.name}
                          width={40}
                          height={40}
                          className="h-10 w-10 rounded-full object-cover"
                        />
                      ) : null}
                      <span className="truncate text-sm text-gray-900 dark:text-white">
                        {task.wording_en || effectiveTaskLabel(task)}
                      </span>
                    </div>
                    <span className="shrink-0 rounded-full bg-emerald-500 px-3 py-1 text-sm font-semibold text-white">
                      +{task.points} Points
                    </span>
                  </div>
                ))
              : taskDrafts
                  .filter((task) => task.enabled !== false)
                  .map((task) => {
                    const offer = task.offer
                      ? offersById.get(task.offer)
                      : undefined;
                    return (
                      <div
                        key={`preview-${task.clientId}`}
                        className="flex items-center justify-between gap-4 border-b border-gray-100 pb-3 dark:border-gray-800"
                      >
                        <div className="flex min-w-0 items-center gap-3">
                          {task.task_type === "brand_purchase" && offer && (
                            <RemoteOrBlobImage
                              src={offerLogo(offer)}
                              alt={offerLabel(offer)}
                              width={40}
                              height={40}
                              className="h-10 w-10 rounded-full object-cover"
                            />
                          )}
                          <span className="truncate text-sm text-gray-900 dark:text-white">
                            {customerTaskWording(task, offer)}
                          </span>
                        </div>
                        <span className="shrink-0 rounded-full bg-emerald-500 px-3 py-1 text-sm font-semibold text-white">
                          +{task.points} Points
                        </span>
                      </div>
                    );
                  })}
          </div>
        </div>
      </Modal>
    </div>
  );
}
