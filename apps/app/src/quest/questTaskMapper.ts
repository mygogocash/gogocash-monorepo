import type { Locale } from "@mobile/i18n/locales";
import { resolveOfferMediaUrl } from "@mobile/api/mediaUrl";
import { BRAND_LOGO_IMAGE_WIDTH } from "@mobile/api/optimizedImageUrl";

export const questTaskEndpoint = "/point/quest-progress";

export type QuestTaskIcon = "go" | "glow" | "orbit" | "pixel" | "watchAds";
export type QuestTaskProgressState =
  "not_started" | "in_progress" | "completed" | "compensated";
export type QuestTaskType =
  | "brand_purchase"
  | "friend_referral"
  | "spend_target"
  | "points_threshold_bonus"
  | "partner_action";
type CanonicalQuestTaskType = Exclude<QuestTaskType, "points_threshold_bonus">;
export type QuestTaskProgressUnit =
  "purchase" | "referral" | "thb_minor" | "quest_points" | "partner_event";

export type QuestTaskRow = {
  capLabel?: string;
  /**
   * The referral task's completion rule, when the server states a known one.
   * Decides whether the points arrive whole or in two halves — see
   * `buildReferralRewardCards`. Absent for every other task type, and for an
   * unrecognised value: a server string must not become a rendered promise.
   */
  completionRule?: QuestTaskCompletionRule;
  /**
   * #2586 — `"v2"` while the server runs the referral rules the owner approved
   * (REFERRAL_V2_ENABLED): the join half waits for the friend's verified
   * phone. Absent otherwise, and for any other value.
   */
  referralRules?: "v2";
  /** #2586 — friends that count per inviter in this quest, when stated. */
  maxReferrals?: number;
  /**
   * #2586 D18: when this task's quest started (ISO), on the referral task
   * only, and only while the server runs the approved rules. The invited
   * friend's phone prompt shows only to a member who joined at or after it:
   * the join points answer to the quest that was live on the day the friend
   * joined.
   */
  questStartsAt?: string;
  capReached?: boolean;
  capReason?: "max_awards_per_user" | "max_referrals_per_user";
  current: number;
  href?: string;
  icon: QuestTaskIcon;
  key: string;
  logoUri?: string;
  points: string;
  /** The same points as a number — `points` is display text, not arithmetic. */
  pointsValue: number;
  progressLabel: string;
  questId?: string;
  state: QuestTaskProgressState;
  stateLabel: string;
  target: number | null;
  taskKey?: string;
  taskType: QuestTaskType;
  title: string;
  unit: QuestTaskProgressUnit;
};

type CanonicalQuestProgress = {
  quest_id?: unknown;
  tasks?: unknown;
  window?: unknown;
};

type CanonicalQuestTask = {
  completion_rule?: unknown;
  max_referrals_per_user?: unknown;
  referral_rules?: unknown;
  offer?: unknown;
  points?: unknown;
  progress?: unknown;
  task_key?: unknown;
  task_type?: unknown;
  wording_en?: unknown;
  wording_th?: unknown;
};

type CanonicalTaskProgress = {
  cap_reached?: unknown;
  cap_reason?: unknown;
  current?: unknown;
  state?: unknown;
  target?: unknown;
  unit?: unknown;
};

/** The only two rules the engine implements; anything else is not stated. */
export type QuestTaskCompletionRule =
  | "account_created"
  | "first_earning_conversion";

function readCompletionRule(value: unknown): QuestTaskCompletionRule | undefined {
  return value === "account_created" || value === "first_earning_conversion"
    ? value
    : undefined;
}

/** The quest's `window.start_at` when it is a readable instant, else unstated. */
function readQuestStartsAt(questWindow: unknown): string | undefined {
  const startAt = isRecord(questWindow) ? questWindow.start_at : undefined;
  if (typeof startAt !== "string") return undefined;
  return Number.isFinite(Date.parse(startAt)) ? startAt : undefined;
}

const taskIconByType: Record<CanonicalQuestTaskType, QuestTaskIcon> = {
  brand_purchase: "go",
  friend_referral: "glow",
  spend_target: "orbit",
  partner_action: "pixel",
};

export function mapBackendQuestTasks(
  payload: unknown,
  fallbackRows: QuestTaskRow[] = [],
  locale: Locale = "en",
): QuestTaskRow[] {
  const quests = unwrapQuestProgress(payload);
  if (!quests) return fallbackRows;

  return quests.flatMap((quest) => mapQuestProgress(quest, locale));
}

function unwrapQuestProgress(payload: unknown): unknown[] | null {
  if (Array.isArray(payload)) return payload;
  if (isRecord(payload) && Array.isArray(payload.data)) return payload.data;
  return null;
}

function mapQuestProgress(raw: unknown, locale: Locale): QuestTaskRow[] {
  if (!isRecord(raw)) return [];
  const quest = raw as CanonicalQuestProgress;
  const questId = firstText(quest.quest_id);
  if (!questId || !Array.isArray(quest.tasks)) return [];

  const questStartsAt = readQuestStartsAt(quest.window);
  return quest.tasks
    .map((task) => mapQuestTask(questId, task, locale, questStartsAt))
    .filter((task): task is QuestTaskRow => task !== null);
}

function mapQuestTask(
  questId: string,
  raw: unknown,
  locale: Locale,
  questStartsAt: string | undefined,
): QuestTaskRow | null {
  if (!isRecord(raw)) return null;
  const task = raw as CanonicalQuestTask;
  const taskKey = firstText(task.task_key);
  const taskType = parseTaskType(task.task_type);
  const points = toFiniteNumber(task.points);
  const title = pickLocalizedText(task.wording_en, task.wording_th, locale);
  if (!taskKey || !taskType || points == null || !title) return null;
  if (!isRecord(task.progress)) return null;

  const progress = task.progress as CanonicalTaskProgress;
  const state = parseProgressState(progress.state);
  const unit = parseProgressUnit(progress.unit);
  const current = toFiniteNumber(progress.current);
  const target =
    progress.target == null ? null : toFiniteNumber(progress.target);
  const capReached = progress.cap_reached === true;
  const capReason = parseCapReason(progress.cap_reason);
  if (
    !state ||
    !unit ||
    current == null ||
    (progress.target != null && target == null)
  ) {
    return null;
  }

  const offerId =
    taskType === "brand_purchase" && isRecord(task.offer)
      ? firstText(task.offer.id)
      : undefined;
  const logoUri =
    taskType === "brand_purchase" && isRecord(task.offer)
      ? resolveOfferMediaUrl(firstText(task.offer.logo_url), undefined, {
          width: BRAND_LOGO_IMAGE_WIDTH,
        })
      : undefined;
  const href = resolveProgressTaskHref(taskType, offerId);
  const completionRule = readCompletionRule(task.completion_rule);
  const referralRules =
    taskType === "friend_referral" && task.referral_rules === "v2"
      ? ("v2" as const)
      : undefined;
  const maxReferrals =
    referralRules &&
    typeof task.max_referrals_per_user === "number" &&
    Number.isSafeInteger(task.max_referrals_per_user) &&
    task.max_referrals_per_user > 0
      ? task.max_referrals_per_user
      : undefined;

  return {
    ...(capReached
      ? {
          capLabel:
            locale === "th" ? "ถึงขีดจำกัดรางวัลแล้ว" : "Reward limit reached",
          capReached: true,
          ...(capReason ? { capReason } : {}),
        }
      : {}),
    current,
    ...(href ? { href } : {}),
    icon: taskIconByType[taskType],
    key: `${questId}:${taskKey}`,
    ...(logoUri ? { logoUri } : {}),
    ...(completionRule ? { completionRule } : {}),
    ...(referralRules ? { referralRules } : {}),
    ...(maxReferrals !== undefined ? { maxReferrals } : {}),
    ...(referralRules && questStartsAt ? { questStartsAt } : {}),
    points: formatQuestPoints(points),
    pointsValue: points,
    progressLabel: formatProgress(
      current,
      target,
      unit,
      locale,
      completionRule,
    ),
    questId,
    state,
    stateLabel: progressStateLabel(state, locale),
    target,
    taskKey,
    taskType,
    title,
    unit,
  };
}

/** Whitelisted internal destinations — never interpolate server strings. */
const PROGRESS_TASK_DESTINATION = {
  friend_referral: "/referral",
  spend_target: "/shops",
} as const;

function resolveProgressTaskHref(
  taskType: CanonicalQuestTaskType,
  offerId: string | undefined,
): string | undefined {
  switch (taskType) {
    case "brand_purchase":
      return offerId ? `/shop/${encodeURIComponent(offerId)}` : undefined;
    case "friend_referral":
      return PROGRESS_TASK_DESTINATION.friend_referral;
    case "spend_target":
      return PROGRESS_TASK_DESTINATION.spend_target;
    case "partner_action":
      // Partner deeplinks are minted per-user by the partner app rail (see
      // apps/app partner surface), not by string interpolation here. Returning
      // undefined leaves the widget tappable-but-inert, matching the
      // brand_purchase behavior when an offer id is missing.
      return undefined;
    default: {
      const _exhaustive: never = taskType;
      return _exhaustive;
    }
  }
}

function parseCapReason(
  value: unknown,
): "max_awards_per_user" | "max_referrals_per_user" | null {
  return value === "max_awards_per_user" || value === "max_referrals_per_user"
    ? value
    : null;
}

function pickLocalizedText(
  wordingEn: unknown,
  wordingTh: unknown,
  locale: Locale,
): string | undefined {
  return locale === "th"
    ? firstText(wordingTh, wordingEn)
    : firstText(wordingEn, wordingTh);
}

function formatProgress(
  current: number,
  target: number | null,
  unit: QuestTaskProgressUnit,
  locale: Locale,
  completionRule?: QuestTaskCompletionRule,
): string {
  if (unit === "thb_minor") {
    const currentThb = formatNumber(current / 100, locale);
    const targetThb =
      target == null ? noCapLabel(locale) : formatNumber(target / 100, locale);
    return locale === "th"
      ? `${currentThb} บาท / ${targetThb}${target == null ? "" : " บาท"}`
      : `THB ${currentThb} / ${target == null ? "" : "THB "}${targetThb}`;
  }

  // An uncapped referral has no denominator worth printing: the old string
  // came out as "2 / No cap referrals", which reads like a bug. Referral
  // points carry no ceiling by design, so name the friends instead.
  if (unit === "referral" && target == null) {
    const count = formatNumber(current, locale);
    const invited =
      locale === "th"
        ? `ชวนเพื่อนแล้ว ${count} คน`
        : `${count} ${current === 1 ? "friend" : "friends"} invited`;
    // The points pill shows what the TASK is worth. On the two-stage rule a
    // friend banks only half of that on sign-up, and nothing on the row said
    // so — inviting two friends looked like twice the pill's number earned.
    if (completionRule !== "first_earning_conversion") return invited;
    if (locale === "th") return `${invited} · ครึ่งแรกเมื่อสมัคร ครึ่งหลังเมื่อซื้อ`;
    if (locale === "vi") return `${invited} · một nửa khi đăng ký, một nửa khi mua`;
    return `${invited} · half on sign-up, half when they buy`;
  }

  const targetText =
    target == null ? noCapLabel(locale) : formatNumber(target, locale);
  if (locale === "th") {
    const nounTh =
      unit === "purchase"
        ? "รายการซื้อ"
        : unit === "referral"
          ? "คนที่แนะนำ"
          : unit === "partner_event"
            ? "รายการพาร์ตเนอร์"
            : "คะแนนเควสต์";
    return `${formatNumber(current, locale)} / ${targetText} ${nounTh}`;
  }
  const noun =
    unit === "purchase"
      ? target === 1
        ? "purchase"
        : "purchases"
      : unit === "referral"
        ? target === 1
          ? "referral"
          : "referrals"
        : unit === "partner_event"
          ? target === 1
            ? "event"
            : "events"
          : "quest points";
  return `${formatNumber(current, locale)} / ${targetText} ${noun}`;
}

function progressStateLabel(
  state: QuestTaskProgressState,
  locale: Locale,
): string {
  const labels =
    locale === "th"
      ? {
          not_started: "ยังไม่เริ่ม",
          in_progress: "กำลังดำเนินการ",
          completed: "สำเร็จแล้ว",
          compensated: "ย้อนรายการแล้ว",
        }
      : {
          not_started: "Not started",
          in_progress: "In progress",
          completed: "Completed",
          compensated: "Reversed",
        };
  return labels[state];
}

function noCapLabel(locale: Locale): string {
  return locale === "th" ? "ไม่จำกัด" : "No cap";
}

function formatNumber(value: number, locale: Locale): string {
  return new Intl.NumberFormat(locale === "th" ? "th-TH" : "en-US", {
    maximumFractionDigits: 2,
  }).format(value);
}

function formatQuestPoints(value: number): string {
  return `+${Math.trunc(value)} Points`;
}

function parseTaskType(value: unknown): CanonicalQuestTaskType | null {
  return value === "brand_purchase" ||
    value === "friend_referral" ||
    value === "spend_target" ||
    value === "partner_action"
    ? value
    : null;
}

function parseProgressState(value: unknown): QuestTaskProgressState | null {
  return value === "not_started" ||
    value === "in_progress" ||
    value === "completed" ||
    value === "compensated"
    ? value
    : null;
}

function parseProgressUnit(value: unknown): QuestTaskProgressUnit | null {
  return value === "purchase" ||
    value === "referral" ||
    value === "thb_minor" ||
    value === "partner_event"
    ? value
    : null;
}

function firstText(...values: unknown[]): string | undefined {
  for (const value of values) {
    if (typeof value === "string" && value.trim()) return value.trim();
    if (typeof value === "number" && Number.isFinite(value))
      return String(value);
  }
  return undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function toFiniteNumber(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim()) {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}
