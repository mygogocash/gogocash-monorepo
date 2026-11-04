import { cutMoney2 } from "@gogocash/contracts";

import type { WalletMetricView } from "@mobile/api/walletMapper";
import type { WalletTxRow } from "@mobile/api/walletTransactions";
import { GUIDE, type GuidePalette } from "@mobile/design/guide/guideTokens";

/**
 * Wallet page from the design guide (owner, Wallet "flow 1", 2026-10-08):
 * one month pill, tabs All / Cashback / Withdraw, search, five rows then
 * "View more", a detail sheet per row. Months are 0-based.
 *
 * The pill opens on "All time" (owner, 2026-10-22): `month` and `year` are
 * both null until the member picks a month, so every transaction shows.
 */
export type WalletGuideTab = "all" | "earn" | "withdraw";
export type WalletGuideFilter = { month: number | null; query: string; tab: WalletGuideTab; year: number | null };
export type WalletRowKind = "shop" | "referral" | "quest" | "withdraw" | "adjustment";
export type WalletGuideLocale = "th" | "en" | "vi";

/** How many rows the Wallet page shows before "View more". */
export const WALLET_GUIDE_PREVIEW_ROWS = 5;

export function filterWalletRows(rows: readonly WalletTxRow[], filter: WalletGuideFilter): WalletTxRow[] {
  const query = filter.query.trim().toLowerCase();
  return rows.filter((row) => {
    const date = new Date(row.ts);
    if (isWalletMonthPicked(filter) && (date.getFullYear() !== filter.year || date.getMonth() !== filter.month)) return false;
    if (filter.tab !== "all" && row.kind !== filter.tab) return false;
    if (!query) return true;
    const haystack = [row.brand, row.info, ...row.identifiers.map((slot) => slot.value)].join(" ").toLowerCase();
    return haystack.includes(query);
  });
}

/** True once the member has picked a month; false means All time. */
export function isWalletMonthPicked(
  filter: Pick<WalletGuideFilter, "month" | "year">,
): filter is { month: number; year: number } {
  return filter.month !== null && filter.year !== null;
}

export function isFutureMonth(year: number, month: number, now: Date): boolean {
  return year > now.getFullYear() || (year === now.getFullYear() && month > now.getMonth());
}

/** The year chips in the month sheet: this year and the two before. */
export function walletPickerYears(now: Date): number[] {
  const year = now.getFullYear();
  return [year, year - 1, year - 2];
}

const MONTHS_LONG: Record<WalletGuideLocale, readonly string[]> = {
  en: ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"],
  th: ["มกราคม", "กุมภาพันธ์", "มีนาคม", "เมษายน", "พฤษภาคม", "มิถุนายน", "กรกฎาคม", "สิงหาคม", "กันยายน", "ตุลาคม", "พฤศจิกายน", "ธันวาคม"],
  vi: ["Tháng 1", "Tháng 2", "Tháng 3", "Tháng 4", "Tháng 5", "Tháng 6", "Tháng 7", "Tháng 8", "Tháng 9", "Tháng 10", "Tháng 11", "Tháng 12"],
};
const MONTHS_SHORT: Record<WalletGuideLocale, readonly string[]> = {
  en: ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"],
  th: ["ม.ค.", "ก.พ.", "มี.ค.", "เม.ย.", "พ.ค.", "มิ.ย.", "ก.ค.", "ส.ค.", "ก.ย.", "ต.ค.", "พ.ย.", "ธ.ค."],
  vi: ["Th1", "Th2", "Th3", "Th4", "Th5", "Th6", "Th7", "Th8", "Th9", "Th10", "Th11", "Th12"],
};

export function walletLocale(locale: string): WalletGuideLocale {
  return locale.startsWith("th") ? "th" : locale.startsWith("vi") ? "vi" : "en";
}

export function walletMonthLabel(year: number, month: number, locale: WalletGuideLocale): string {
  return `${MONTHS_LONG[locale][month]} ${year}`;
}

/** "กุมภาพันธ์" / "February" — also the age check's month wheel. */
export function walletMonthLong(month: number, locale: WalletGuideLocale): string {
  return MONTHS_LONG[locale][month] ?? "";
}

export function walletMonthShort(month: number, locale: WalletGuideLocale): string {
  return MONTHS_SHORT[locale][month] ?? "";
}

/** Row date: "8 ต.ค." / "Oct 8". */
export function walletShortDate(ts: number, locale: WalletGuideLocale): string {
  const date = new Date(ts);
  const month = MONTHS_SHORT[locale][date.getMonth()];
  return locale === "en" ? `${month} ${date.getDate()}` : `${date.getDate()} ${month}`;
}

/** Sheet date: "8 ต.ค. 2026" / "Oct 8, 2026". */
export function walletLongDate(ts: number, locale: WalletGuideLocale): string {
  const year = new Date(ts).getFullYear();
  return locale === "en" ? `${walletShortDate(ts, locale)}, ${year}` : `${walletShortDate(ts, locale)} ${year}`;
}

export function walletRowKind(row: WalletTxRow): WalletRowKind {
  if (row.kind === "withdraw") return "withdraw";
  if (row.kind === "adjustment") return "adjustment";
  if (row.brandIsLabel && row.brand === "Referral bonus") return "referral";
  if (row.brandIsLabel && row.brand === "GoGoQuest prize") return "quest";
  return "shop";
}

/** Amount colour (guide): paid in = Green text; waiting, on hold or failed = Ink 3, failed crossed out; a paid withdrawal = Ink. */
export function walletAmountTone(row: WalletTxRow, g: GuidePalette = GUIDE): { color: string; struck: boolean } {
  if (row.status === "failed") return { color: g.ink3, struck: true };
  // gogocash-v2 also maps a "pending_review" status here; production's wallet API
  // has no such status, so it is left out until it does.
  if (row.status === "pending") return { color: g.ink3, struck: false };
  return { color: row.amount.trim().startsWith("+") ? g.greenText : g.ink, struck: false };
}

/** Pending review (#3095) is an on-hold check, not a refusal: neutral Ink 2, never Failed's red. */
export function walletStatusColor(status: WalletTxRow["status"], g: GuidePalette = GUIDE): string {
  return { failed: g.red, pending: g.amber, success: g.greenText }[status];
}

export const WALLET_STATUS_WORD: Record<WalletTxRow["status"], string> = {
  failed: "Failed",
  pending: "Pending",
  success: "Success",
};

/**
 * The rows that make the Wallet add up (2026-10-24). The page showed Total
 * earned ฿406.36, Withdrawable ฿306.36 and Withdrawn ฿80.00: the ฿20 fee on the
 * one withdrawal came off the balance and showed nowhere. With these,
 * Total earned − Total withdrawn − Withdrawal fees − Withdrawals in progress
 * ± Balance adjustments = Withdrawable.
 *
 * Keyed rows for `mapCheckWithdrawToWalletMetrics` (#1347), read by the guide
 * page only; the older summary keeps its six. The amounts are placeholders and
 * never render as live money: the mapper replaces them with list-check figures
 * or 0.
 */
export const WALLET_GUIDE_LEDGER_METRICS = [
  {
    amount: "0.00",
    currency: "THB",
    hint: "The fee taken on each withdrawal already sent.",
    label: "Withdrawal fees",
    metricId: "withdrawalFees",
    primary: false,
  },
  {
    amount: "0.00",
    currency: "THB",
    hint: "Withdrawals requested and not yet sent, fee included.",
    label: "Withdrawals in progress",
    metricId: "withdrawalsInProgress",
    primary: false,
  },
  {
    amount: "0.00",
    currency: "THB",
    hint: "Credits and debits made to your balance by our team.",
    label: "Balance adjustments",
    metricId: "walletAdjustments",
    primary: false,
  },
] as const;

export type WalletGuideLedgerMoney = {
  /** Always shown, ฿0.00 when there are none. */
  fees: string;
  /** null hides the tile: nothing in progress. */
  inProgress: string | null;
  /** Signed ("-฿6.36", "+฿15.00"); null hides the tile: no adjustment. */
  adjustments: string | null;
};

/** Below one satang once cut to 2 decimals (#3106) is nothing to show. */
function hasMoney(amountTHB: number): boolean {
  return Number.isFinite(amountTHB) && cutMoney2(Math.abs(amountTHB)) > 0;
}

/**
 * The status grid's three balance tiles from the mapped metrics. A row that is
 * missing (a fixture build, which has no live figures) reads as zero, never as
 * the placeholder amount.
 */
export function walletGuideLedgerMoney(metrics: readonly Pick<WalletMetricView, "amount" | "amountTHB" | "metricId">[]): WalletGuideLedgerMoney {
  const pick = (id: WalletMetricView["metricId"]) => metrics.find((metric) => metric.metricId === id);
  const fees = pick("withdrawalFees");
  const inProgress = pick("withdrawalsInProgress");
  const adjustments = pick("walletAdjustments");
  const inProgressTHB = inProgress?.amountTHB ?? 0;
  const adjustmentsTHB = adjustments?.amountTHB ?? 0;
  return {
    adjustments: adjustments && hasMoney(adjustmentsTHB) ? `${adjustmentsTHB < 0 ? "-" : "+"}฿${adjustments.amount}` : null,
    fees: fees?.amountTHB !== undefined ? `฿${fees.amount}` : "฿0.00",
    inProgress: inProgress && hasMoney(inProgressTHB) ? `฿${inProgress.amount}` : null,
  };
}

const DAY_MS = 86_400_000;

/**
 * Fixture builds only: the drawing's rows, dated back from today so "this
 * month" — the pill's first answer — has something in it. Real builds read
 * the member's own list.
 */
export function guideWalletSampleRows(now: Date): WalletTxRow[] {
  const at = (daysBack: number) => now.getTime() - daysBack * DAY_MS;
  const base = { brandIsLabel: false, currency: "THB", dateLabel: "", infoIsOrderId: false, infoIsStatusFallback: false } as const;
  return [
    { ...base, amount: "+120.00", brand: "Glow Theory", id: "g-1", identifiers: [{ title: "Conversion ID", value: "799865501" }], info: "Vitamin C Serum 30ml", kind: "earn", status: "success", statusLabel: "Success", ts: at(0) },
    { ...base, amount: "+10.00", brand: "Referral bonus", brandIsLabel: true, id: "g-2", identifiers: [{ title: "Friend's Conversion ID", value: "802451196" }], info: "From a friend's purchase", infoIsStatusFallback: true, kind: "earn", status: "success", statusLabel: "Success", ts: at(1) },
    { ...base, accountName: "Somchai Jaidee", amount: "-500.00", brand: "Withdraw", brandIsLabel: true, id: "g-3", identifiers: [], info: "SCB ***7890", kind: "withdraw", status: "pending", statusLabel: "Pending", ts: at(2) },
    { ...base, amount: "+45.50", brand: "Grocery Galaxy", id: "g-4", identifiers: [{ title: "Conversion ID", value: "796470530" }], info: "Organic Rice 5kg", kind: "earn", status: "success", statusLabel: "Success", ts: at(4) },
    { ...base, amount: "+88.00", brand: "Orbit Airways", id: "g-5", identifiers: [{ title: "Conversion ID", value: "771733281" }], info: "Bangkok → Chiang Mai", kind: "earn", status: "pending", statusLabel: "Pending", ts: at(5) },
    { ...base, accountName: "Somchai Jaidee", amount: "-1,000.00", brand: "Withdraw", brandIsLabel: true, id: "g-6", identifiers: [], info: "PromptPay ***5678", kind: "withdraw", status: "success", statusLabel: "Success", ts: at(6) },
    { ...base, amount: "+1,200.00", brand: "GoGoQuest prize", brandIsLabel: true, id: "g-7", identifiers: [], info: "{month} · {rank}{suffix} place", infoIsStatusFallback: true, infoValues: { month: "September 2026", rank: 1, suffix: "st" }, kind: "earn", status: "success", statusLabel: "Success", ts: at(7) },
    { ...base, amount: "+30.00", brand: "Pocket Pantry", id: "g-8", identifiers: [{ title: "Conversion ID", value: "769382029" }], info: "Snack Box Assorted", kind: "earn", status: "failed", statusLabel: "Failed", ts: at(7) - 60_000 },
    { ...base, accountName: "Somchai Jaidee", amount: "-250.00", brand: "Withdraw", brandIsLabel: true, id: "g-9", identifiers: [], info: "SCB ***7890", kind: "withdraw", status: "failed", statusLabel: "Failed", ts: at(12) },
    { ...base, amount: "+210.00", brand: "Bloom & Beam", id: "g-10", identifiers: [{ title: "Conversion ID", value: "769382025" }], info: "Ceramic Vase Set", kind: "earn", status: "success", statusLabel: "Success", ts: at(26) },
  ];
}
