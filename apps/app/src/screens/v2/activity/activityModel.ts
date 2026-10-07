import type { CustomerAccountResourceStatus } from "@mobile/account/customerAccountResource";
import { isWithdrawableGoGoCashMetric } from "@mobile/account/walletMetricIdentity";
import { isWalletSummaryShellBlocking } from "@mobile/account/walletSummaryGate";
import {
  mapCheckWithdrawToWalletMetrics,
  resolveWalletListCheckMetricExtras,
  type WalletMetricExtras,
  type WalletMetricId,
  type WalletMetricView,
} from "@mobile/api/walletMapper";
import {
  isListCheckResponse,
  mapListCheckToWalletTxRows,
  type ListCheckResponse,
  type WalletTxRow,
  type WalletTxStatus,
} from "@mobile/api/walletTransactions";
import { isCheckWithdrawResponse } from "@mobile/api/walletTypes";
import type { AccountDataSource } from "@mobile/auth/routeGuard";
import { webWalletCashbackSummary } from "@mobile/design/webDesignParity";
import { dateLocaleFor } from "@mobile/i18n/dateLocale";
import type { StatusToneId } from "@mobile/theme/v2Tokens";
import {
  getDateWindowStartMs,
  isTxInDateWindow,
  WALLET_REPORTING_TIMEZONE,
} from "@mobile/wallet/transactionDateFilter";

/*
 * Activity (v2 /wallet) view model. Pure and React-free so the money and
 * truth rules are testable without mounting the screen.
 *
 * Every figure comes from the SAME mappers the legacy wallet uses
 * (mapCheckWithdrawToWalletMetrics, resolveWalletListCheckMetricExtras,
 * mapListCheckToWalletTxRows). Nothing here formats or sums money.
 */

// ── Wallet state ─────────────────────────────────────────────────────────

type ResourceSnapshot = {
  readonly data: unknown;
  readonly source: AccountDataSource;
  readonly status: CustomerAccountResourceStatus;
};

/** A member with no conversions and no withdrawals yet. */
const ZERO_HISTORY_LIST_CHECK: ListCheckResponse = {
  allConversions: [],
  withdrawList: [],
};

/**
 * The backend list-check payload, or null when there is none to trust.
 *
 * A brand-new member's `/withdraw/list-check` returns `data: {}`, which the
 * shared resource layer classifies as status "empty" with data null. That is a
 * real, backend-confirmed zero history, not a failure: treating it as
 * "unavailable" showed the first-shop audience a permanent load error instead
 * of their 0.00 balance. Only a BACKEND "empty" counts — fixtures, disabled and
 * error states still refuse.
 */
export function resolveBackendListCheck(
  transactions: ResourceSnapshot,
): ListCheckResponse | null {
  if (transactions.source !== "backend") return null;
  if (transactions.status === "empty") return ZERO_HISTORY_LIST_CHECK;
  return isListCheckResponse(transactions.data) ? transactions.data : null;
}

export type ActivityWalletState =
  | { readonly kind: "loading" }
  | { readonly kind: "unavailable" }
  | {
      readonly kind: "ready";
      readonly metrics: readonly WalletMetricView[];
      readonly extras: WalletMetricExtras;
      readonly rows: readonly WalletTxRow[];
    };

/**
 * Money rule (v2): the Activity tab shows balances and history only from a
 * backend `/withdraw/check` + `/withdraw/list-check` pair. While either is in
 * flight it is `loading` (skeleton, never 0.00); anything else that is not a
 * recognised backend payload — error, offline, fixtures, disabled, malformed —
 * is `unavailable` with a retry. The Home cashback card uses the same rule.
 */
export function resolveActivityWalletState({
  myCashbackWithdrawableTHB,
  transactions,
  wallet,
}: {
  readonly myCashbackWithdrawableTHB: number | null;
  readonly transactions: ResourceSnapshot;
  readonly wallet: ResourceSnapshot;
}): ActivityWalletState {
  if (wallet.status === "loading" || transactions.status === "loading") {
    return { kind: "loading" };
  }
  const blocking = isWalletSummaryShellBlocking({
    accountDataSource: wallet.source,
    walletStatus: wallet.status,
    txStatus: transactions.status,
  });
  const listCheck = resolveBackendListCheck(transactions);
  if (
    blocking ||
    wallet.source !== "backend" ||
    !isCheckWithdrawResponse(wallet.data) ||
    listCheck === null
  ) {
    return { kind: "unavailable" };
  }
  const extras: WalletMetricExtras = {
    ...resolveWalletListCheckMetricExtras(listCheck),
    ...(myCashbackWithdrawableTHB != null && myCashbackWithdrawableTHB > 0
      ? { myCashbackWithdrawableTHB }
      : {}),
  };
  return {
    kind: "ready",
    extras,
    metrics: mapCheckWithdrawToWalletMetrics(
      wallet.data,
      webWalletCashbackSummary.metrics,
      extras,
    ),
    rows: mapListCheckToWalletTxRows(listCheck),
  };
}

// ── Balance card ─────────────────────────────────────────────────────────

export type ActivityBalance = {
  /** Hero: the withdrawable GoGoCash balance, alone. */
  readonly available: WalletMetricView | undefined;
  /** Labelled secondaries, in display order. Never summed with the hero. */
  readonly secondaries: readonly WalletMetricView[];
  /** Shown only after the backend proves a MyCashback link. */
  readonly myCashback: WalletMetricView | undefined;
};

const SECONDARY_ORDER: readonly WalletMetricId[] = [
  "pending",
  "totalWithdrawn",
  "totalEarned",
];

export function selectActivityBalance(
  metrics: readonly WalletMetricView[],
  myCashbackLinked: boolean | null,
): ActivityBalance {
  const byId = (id: WalletMetricId) =>
    metrics.find((metric) => metric.metricId === id);
  return {
    available: byId("gogocashWithdrawable"),
    secondaries: SECONDARY_ORDER.map(byId).filter(
      (metric): metric is WalletMetricView => metric !== undefined,
    ),
    myCashback: myCashbackLinked === true ? byId("myCashback") : undefined,
  };
}

/**
 * The legacy wallet's Withdraw gate (WalletMetricCard `showWithdrawCta`):
 * only the GoGoCash withdrawable row, and never on a balance the backend said
 * is zero. The minimum-withdraw rule stays on /withdraw, where the fee doc is.
 */
export function canOfferWithdraw(metric: WalletMetricView | undefined): boolean {
  return (
    metric !== undefined &&
    isWithdrawableGoGoCashMetric(metric.metricId) &&
    (metric.amountTHB === undefined || metric.amountTHB > 0)
  );
}

/** The pending strip shows only a real, positive pending figure. */
export function shouldShowPendingStrip(
  pending: WalletMetricView | undefined,
): pending is WalletMetricView {
  return (
    pending !== undefined &&
    typeof pending.amountTHB === "number" &&
    pending.amountTHB > 0
  );
}

// ── Status ───────────────────────────────────────────────────────────────

export type ActivityStatusId =
  | "pending"
  | "confirmed"
  | "failed"
  | "onHold"
  | "updateBankDetails"
  | "returned";

/**
 * Status -> chip. A total Record: a new status id fails the typecheck here
 * instead of rendering an unstyled chip. Pending review is neutral, not red —
 * it is our attribution hold, not a store refusal (#3095).
 */
export const ACTIVITY_STATUS: Record<
  ActivityStatusId,
  { readonly label: string; readonly tone: StatusToneId }
> = {
  pending: { label: "Pending", tone: "pending" },
  confirmed: { label: "Confirmed", tone: "success" },
  failed: { label: "Failed", tone: "danger" },
  onHold: { label: "Pending review", tone: "neutral" },
  updateBankDetails: { label: "Update bank details", tone: "info" },
  // #3113: the bank sent a paid-out withdrawal back and the full amount is in
  // the balance again. Info, not danger: the member lost nothing.
  returned: { label: "Returned", tone: "info" },
};

const STATUS_BY_WALLET_STATUS: Record<WalletTxStatus, ActivityStatusId> = {
  success: "confirmed",
  pending: "pending",
  pending_review: "onHold",
  failed: "failed",
};

/** The mapper's own labels carry the states its status enum folds away. */
export function resolveActivityStatus(
  row: Pick<WalletTxRow, "status" | "statusLabel">,
): ActivityStatusId {
  if (row.status === "pending_review") return "onHold";
  // Legacy label from before #3095; keep recognising it so cached rows still chip.
  if (row.statusLabel === "On hold" || row.statusLabel === "Pending review") {
    return "onHold";
  }
  if (row.statusLabel === "Update bank details") return "updateBankDetails";
  if (row.statusLabel === "Returned") return "returned";
  return STATUS_BY_WALLET_STATUS[row.status];
}

// ── Filters ──────────────────────────────────────────────────────────────

export type ActivityTabId = "all" | "earning" | "withdraw";

export const ACTIVITY_TAB_IDS = [
  "all",
  "earning",
  "withdraw",
] as const satisfies readonly ActivityTabId[];

export type ActivityFilters = {
  readonly tab: ActivityTabId;
  readonly search: string;
  readonly status: "all" | WalletTxStatus;
  readonly dateDays: number;
};

export const DEFAULT_ACTIVITY_FILTERS: ActivityFilters = {
  tab: "all",
  search: "",
  status: "all",
  dateDays: 0,
};

/** The pending strip's destination: pending cashback only. */
export const PENDING_CASHBACK_FILTERS: ActivityFilters = {
  ...DEFAULT_ACTIVITY_FILTERS,
  tab: "earning",
  status: "pending",
};

/** Same predicate as the legacy wallet list (tab, status, day window, search). */
export function filterActivityRows(
  rows: readonly WalletTxRow[],
  filters: ActivityFilters,
  nowMs: number,
  visibleBrand: (row: WalletTxRow) => string,
): WalletTxRow[] {
  const query = filters.search.trim().toLowerCase();
  return rows.filter((row) => {
    if (filters.tab === "earning" && row.kind !== "earn") return false;
    if (filters.tab === "withdraw" && row.kind !== "withdraw") return false;
    if (filters.status !== "all" && row.status !== filters.status) return false;
    if (!isTxInDateWindow(row.ts, filters.dateDays, nowMs)) return false;
    if (query) {
      const ids = row.identifiers.map((id) => id.value).join(" ");
      const blob =
        `${visibleBrand(row)} ${row.info} ${ids} ${row.statusLabel} ${row.amount} ${row.currency}`.toLowerCase();
      if (!blob.includes(query)) return false;
    }
    return true;
  });
}

/** Any narrowing control counts, the tab included (legacy #1864). */
export function isActivityFiltered(filters: ActivityFilters): boolean {
  return (
    filters.tab !== "all" ||
    filters.status !== "all" ||
    filters.dateDays > 0 ||
    filters.search.trim() !== ""
  );
}

export type ActivityEmptyKind = "cashback" | "withdraw" | "filtered";

/** Why the list is empty: a zero state per tab, or a no-results answer. */
export function resolveActivityEmptyKind(
  filters: ActivityFilters,
): ActivityEmptyKind {
  const onlyTab =
    filters.status === "all" &&
    filters.dateDays <= 0 &&
    filters.search.trim() === "";
  if (!onlyTab) return "filtered";
  return filters.tab === "withdraw" ? "withdraw" : "cashback";
}

// ── Date groups ──────────────────────────────────────────────────────────

const DAY_MS = 86_400_000;

export type ActivityDayKey = "today" | "yesterday" | "none" | number;

/** Calendar day in the wallet's reporting timezone (Asia/Bangkok). */
export function activityDayKey(ts: number, nowMs: number): ActivityDayKey {
  if (!Number.isFinite(ts) || ts <= 0) return "none";
  const todayStart = getDateWindowStartMs(nowMs, 1);
  if (ts >= todayStart) return "today";
  if (ts >= todayStart - DAY_MS) return "yesterday";
  return todayStart - Math.ceil((todayStart - ts) / DAY_MS) * DAY_MS;
}

export type ActivitySection = {
  readonly key: ActivityDayKey;
  readonly rows: readonly WalletTxRow[];
};

/**
 * Consecutive rows sharing a day. The mapper sorts newest first, so this is
 * one pass. No per-day money subtotal: a day mixes pending, confirmed and
 * failed rows, and a sum would misstate money.
 */
export function groupActivityRows(
  rows: readonly WalletTxRow[],
  nowMs: number,
): ActivitySection[] {
  const sections: { key: ActivityDayKey; rows: WalletTxRow[] }[] = [];
  for (const row of rows) {
    const key = activityDayKey(row.ts, nowMs);
    const last = sections[sections.length - 1];
    if (last && last.key === key) {
      last.rows.push(row);
    } else {
      sections.push({ key, rows: [row] });
    }
  }
  return sections;
}

export function formatActivityDay(dayStartMs: number, locale: string): string {
  try {
    return new Date(dayStartMs).toLocaleDateString(dateLocaleFor(locale), {
      day: "numeric",
      month: "short",
      timeZone: WALLET_REPORTING_TIMEZONE,
      weekday: "short",
      year: "numeric",
    });
  } catch {
    return new Date(dayStartMs + 7 * 3_600_000).toISOString().slice(0, 10);
  }
}

export function formatActivityTime(ts: number, locale: string): string {
  if (!Number.isFinite(ts) || ts <= 0) return "";
  try {
    return new Date(ts).toLocaleTimeString(dateLocaleFor(locale), {
      hour: "2-digit",
      hour12: false,
      minute: "2-digit",
      timeZone: WALLET_REPORTING_TIMEZONE,
    });
  } catch {
    return "";
  }
}

/** Full date + time for the detail sheet; "" when the row has no date. */
export function formatActivityDateTime(ts: number, locale: string): string {
  if (!Number.isFinite(ts) || ts <= 0) return "";
  const time = formatActivityTime(ts, locale);
  const day = formatActivityDay(ts, locale);
  return time ? `${day} · ${time}` : day;
}

// ── Timeline ─────────────────────────────────────────────────────────────

export type ActivityStepState =
  | "done"
  | "current"
  | "action"
  | "failed"
  | "hold"
  | "future";

export type ActivityStepMeta =
  /** The row's own timestamp — the only date the API gives us. */
  | { readonly type: "date" }
  /** Where a paid-out withdrawal went (row data, never translated). */
  | { readonly type: "destination" }
  /** Explanatory copy (English, translated at render). */
  | { readonly type: "copy"; readonly english: string };

export type ActivityStep = {
  readonly id: string;
  /**
   * English, translated at render. A `future` step's title names the step and
   * never claims it happened ("Cashback approval", not "Cashback approved").
   */
  readonly title: string;
  readonly state: ActivityStepState;
  readonly meta?: ActivityStepMeta;
};

/**
 * What a screen reader says after each step's title (English, translated at
 * render). A total Record: a new step state fails the typecheck here instead of
 * reaching VoiceOver / TalkBack with no state at all. "Complete" rather than
 * "Completed": the latter is already the referral-invite key, whose Thai means
 * "count reached".
 */
export const ACTIVITY_STEP_STATE_LABEL: Record<ActivityStepState, string> = {
  done: "Complete",
  current: "In progress",
  action: "Action needed",
  failed: "Failed",
  hold: "Pending review",
  future: "Not yet",
};

/**
 * One spoken label per timeline step: "<title>, <state>", then the step's
 * date / destination / explanation so grouping the row loses nothing. All parts
 * arrive already translated. A step whose title IS its state (the earn
 * "Pending review" step) says it once.
 */
export function activityStepAccessibilityLabel({
  meta,
  state,
  title,
}: {
  readonly title: string;
  readonly state: string;
  readonly meta: string;
}): string {
  return [title, state === title ? "" : state, meta].filter(Boolean).join(", ");
}

const PAYOUT_CORRECTION_BODY =
  "This withdrawal is waiting because the bank details look wrong. Your cash stays reserved.";

/** #3113: the API refunds a returned transfer in full, fee included. */
const RETURNED_REFUND_COPY =
  "The full amount, including the fee, is back in your balance.";

/**
 * Brand labels the wallet mapper gives the payouts GoGoCash mints itself — a
 * quest prize and a referral bonus (walletTransactions `payoutBrand`). Only a
 * brand WE wrote (`brandIsLabel`) counts, so a merchant that happens to share
 * the name keeps its purchase timeline.
 */
const MINTED_REWARD_BRANDS: ReadonlySet<string> = new Set([
  "GoGoQuest prize",
  "Referral bonus",
]);

function isMintedReward(
  row: Pick<WalletTxRow, "kind" | "brand" | "brandIsLabel">,
): boolean {
  return row.kind === "earn" && row.brandIsLabel && MINTED_REWARD_BRANDS.has(row.brand);
}

const REWARD_STEP_STATE: Record<ActivityStatusId, ActivityStepState> = {
  confirmed: "done",
  pending: "current",
  failed: "failed",
  onHold: "hold",
  updateBankDetails: "action",
  returned: "failed",
};

/**
 * Truthful lifecycle for a row. Only the first step is dated (row.ts); later
 * steps carry no date because WalletTxRow has none, and there are no ETAs,
 * countdowns or "returned to your balance" claims the API does not make. The
 * one such claim is a transfer the bank sent back (#3113): the API refunds it
 * in full, fee included, when it records the return.
 */
export function buildActivityTimeline(
  row: Pick<
    WalletTxRow,
    "brand" | "brandIsLabel" | "failureReason" | "kind" | "status" | "statusLabel" | "ts"
  >,
): ActivityStep[] {
  const status = resolveActivityStatus(row);
  const dated: ActivityStepMeta | undefined =
    Number.isFinite(row.ts) && row.ts > 0 ? { type: "date" } : undefined;

  if (isMintedReward(row)) {
    // A quest prize or referral bonus was never a purchase: one dated step.
    // The API mints these approved; any other status is named as-is rather
    // than claiming the reward was added.
    return [
      {
        id: "reward",
        title: status === "confirmed" ? "Reward added" : ACTIVITY_STATUS[status].label,
        state: REWARD_STEP_STATE[status],
        ...(dated ? { meta: dated } : {}),
      },
    ];
  }

  if (row.kind === "earn") {
    const first: ActivityStep = {
      id: "tracked",
      title: "Purchase tracked",
      state: "done",
      ...(dated ? { meta: dated } : {}),
    };
    switch (status) {
      case "confirmed":
        return [first, { id: "approved", title: "Cashback approved", state: "done" }];
      case "failed":
        // The reason, when the store gave one, rides on the step it explains
        // and is never cut short there (#3052).
        return [
          first,
          {
            id: "not-approved",
            title: "Cashback not approved",
            state: "failed",
            ...(row.failureReason
              ? { meta: { type: "copy", english: row.failureReason } }
              : {}),
          },
        ];
      case "onHold":
        return [
          first,
          {
            id: "on-hold",
            title: "Pending review",
            state: "hold",
            meta: { type: "copy", english: "Cashback under review" },
          },
        ];
      default:
        return [
          first,
          { id: "awaiting", title: "Waiting for approval", state: "current" },
          { id: "approved", title: "Cashback approval", state: "future" },
        ];
    }
  }

  const requested: ActivityStep = {
    id: "requested",
    title: "Withdrawal requested",
    state: "done",
    ...(dated ? { meta: dated } : {}),
  };
  switch (status) {
    case "confirmed":
      return [
        requested,
        {
          id: "paid",
          title: "Paid out",
          state: "done",
          meta: { type: "destination" },
        },
      ];
    case "failed":
    case "onHold":
      return [
        requested,
        { id: "failed", title: "Withdrawal failed", state: "failed" },
      ];
    case "returned":
      // It was paid out, then the bank sent it back (#3113).
      return [
        requested,
        {
          id: "paid",
          title: "Paid out",
          state: "done",
          meta: { type: "destination" },
        },
        {
          id: "returned",
          title: "Returned by your bank",
          state: "failed",
          meta: { type: "copy", english: RETURNED_REFUND_COPY },
        },
      ];
    case "updateBankDetails":
      return [
        requested,
        {
          id: "update-bank",
          title: "Update bank details",
          state: "action",
          meta: { type: "copy", english: PAYOUT_CORRECTION_BODY },
        },
        { id: "paid", title: "Transfer to your account", state: "future" },
      ];
    default:
      return [
        requested,
        { id: "processing", title: "Processing your withdrawal", state: "current" },
        { id: "paid", title: "Transfer to your account", state: "future" },
      ];
  }
}

/** Pending or ended earn rows may point at the missing-orders claim. */
export function rowOffersMissingOrders(
  row: Pick<WalletTxRow, "kind" | "status">,
): boolean {
  return row.kind === "earn" && row.status !== "success";
}
