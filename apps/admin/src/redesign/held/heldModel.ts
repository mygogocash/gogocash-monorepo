import type {
  EvidenceBucket,
  HeldConversionList,
  HeldConversionRow,
  HeldReason,
  HeldReleaseRefusal,
} from "@/lib/api/moneyOperationsApi";

import { EMPTY_VALUE, formatDateTimeLine, formatMoney } from "../format";
import type { ChartColor, SummaryType } from "../ui/SummaryFrames";

/*
 * Page 17's rules (#4202), kept out of the components so each is tested on
 * its own. Amounts stay the server's exact decimal strings: they are compared
 * as text and printed by the kit's formatMoney, never turned into a float or
 * added up here.
 */

/** The three holds the reviewed release accepts, in the frames' order. */
const HELD_REASONS: readonly HeldReason[] = [
  "unmatched_attribution",
  "predates_mint",
  "unconfirmed_first_approval",
];

const REASON_FRAME: Record<
  HeldReason,
  { label: string; title: string; color: ChartColor }
> = {
  unmatched_attribution: {
    label: "No recorded click",
    title: "Show only conversions with no recorded click",
    color: "gold",
  },
  predates_mint: {
    label: "Order before the first link",
    title: "Show only orders dated before the member's first link",
    color: "blue",
  },
  unconfirmed_first_approval: {
    label: "Approved on first sight",
    title: "Show only conversions approved on first sight",
    color: "violet",
  },
};

const REASON_WORDS: Record<HeldReason, string> = {
  unmatched_attribution: "No recorded click for the member",
  predates_mint: "Order dated before the member's first link",
  unconfirmed_first_approval: "Approved on first sight, not yet confirmed",
};

const EVIDENCE_WORDS: Record<EvidenceBucket, string> = {
  same_offer: "Clicked this shop",
  same_brand_other_offer: "Clicked another link of this brand",
  other_brand_only: "Clicked other brands only",
  no_deeplink: "No recorded click",
  no_user: "No member on the row",
};

/** Why Release is off, in board 1C's words. */
const REFUSAL_WORDS: Record<HeldReleaseRefusal, string> = {
  already_released: "Already released",
  not_quarantined: "No longer held",
  fx_pending: "Waiting for the day's exchange rate",
  wrong_flag_reason: "This hold cannot be released here",
  original_status_missing: "The partner's status was not kept",
  original_status_not_releasable: "The partner rejected it",
  integrity_hold: "Failed the integrity check",
  programme_hold: "The partner does not allow cashback",
  refused_earlier: "An earlier release was refused",
};

const PARTNER_STATUS_WORDS: Record<string, string> = {
  approved: "Approved",
  pending: "Pending",
  rejected: "Rejected",
};

/** Decision 1 of #4202: the two holds with no rule yet. */
const PARTNER_CHECK = "Check the order with the partner before releasing.";

export function isHeldReason(value: unknown): value is HeldReason {
  return HELD_REASONS.some((reason) => reason === value);
}

/** One toggle frame per reason, with the server's count for it. */
export function heldFrames(byReason: Record<string, number>): SummaryType[] {
  return HELD_REASONS.map((reason) => {
    const count = byReason[reason] ?? 0;
    const frame = REASON_FRAME[reason];
    return {
      key: reason,
      label: frame.label,
      color: frame.color,
      value: String(count),
      unit: count === 1 ? "conversion" : "conversions",
      title: frame.title,
      pressedTitle: "Show every held conversion",
    };
  });
}

export function reasonWords(reason: string | null): string {
  if (isHeldReason(reason)) return REASON_WORDS[reason];
  return reason ?? EMPTY_VALUE;
}

export function evidenceWords(bucket: EvidenceBucket): string {
  return (
    (EVIDENCE_WORDS as Record<string, string | undefined>)[bucket] ?? bucket
  );
}

export function refusalWords(refusal: HeldReleaseRefusal | null): string {
  if (!refusal) return "The server gave no reason";
  return (
    (REFUSAL_WORDS as Record<string, string | undefined>)[refusal] ?? refusal
  );
}

export function partnerStatusWords(status: string | null): string {
  if (!status) return EMPTY_VALUE;
  return PARTNER_STATUS_WORDS[status] ?? status;
}

export function shopName(row: HeldConversionRow): string {
  const name = row.offer_name?.trim();
  if (name) return name;
  return row.offer_id !== null ? `Offer ${row.offer_id}` : EMPTY_VALUE;
}

/** "1,290.00 THB" from the kit; the amount alone when the row has no currency. */
export function payoutText(row: HeldConversionRow): string {
  return formatMoney(row.payout, row.currency ?? "").trim();
}

/** What Release would do to this row: the restored status, or why it cannot. */
export function releaseLine(row: HeldConversionRow): {
  text: string;
  sub: string;
} {
  if (!row.release.possible) {
    return { text: "Cannot release", sub: refusalWords(row.release.refusal) };
  }
  return {
    text: `Becomes ${partnerStatusWords(row.release.restores_to)}`,
    sub:
      row.release.restores_to === "approved"
        ? "The member can withdraw it at once"
        : "Still waits for the partner to approve",
  };
}

export function keptLine(kept: HeldConversionRow["kept"]): string | null {
  if (!kept) return null;
  return `Kept by ${kept.by?.trim() || "an admin"} · ${formatDateTimeLine(kept.at)}`;
}

export function partnerCheckLine(reason: string | null): string | null {
  return reason === "predates_mint" || reason === "unconfirmed_first_approval"
    ? PARTNER_CHECK
    : null;
}

const DECIMAL = /^(-?)(\d+)(?:\.(\d+))?$/;

type Magnitude = { int: string; frac: string };

function parseDecimal(
  value: string | null,
): { negative: boolean; magnitude: Magnitude } | null {
  if (value === null) return null;
  const match = DECIMAL.exec(value.trim());
  if (!match) return null;
  const int = match[2].replace(/^0+(?=\d)/, "");
  const frac = (match[3] ?? "").replace(/0+$/, "");
  const zero = int === "0" && frac === "";
  return { negative: match[1] === "-" && !zero, magnitude: { int, frac } };
}

function compareMagnitude(a: Magnitude, b: Magnitude): number {
  if (a.int.length !== b.int.length) return a.int.length - b.int.length;
  if (a.int !== b.int) return a.int < b.int ? -1 : 1;
  const width = Math.max(a.frac.length, b.frac.length);
  const left = a.frac.padEnd(width, "0");
  const right = b.frac.padEnd(width, "0");
  if (left === right) return 0;
  return left < right ? -1 : 1;
}

/**
 * The exact order of two decimal strings, with no float: below 0 when a < b.
 * Anything that is not a decimal sorts below every decimal.
 */
export function compareDecimal(a: string | null, b: string | null): number {
  const left = parseDecimal(a);
  const right = parseDecimal(b);
  if (!left || !right) return (left ? 1 : 0) - (right ? 1 : 0);
  if (left.negative !== right.negative) return left.negative ? -1 : 1;
  const order = compareMagnitude(left.magnitude, right.magnitude);
  return left.negative ? -order : order;
}

function currencyRank(currency: string | null): number {
  if (currency === "THB") return 0;
  return currency ? 1 : 2;
}

/**
 * Board 1A's "biggest payout first": THB first, then other currencies A to Z,
 * a row with no currency last; inside each currency the biggest payout first.
 * No exchange rate is applied in the browser. Ties keep the server's order
 * (oldest held first), because the sort is stable.
 */
export function sortBiggestPayoutFirst(
  rows: readonly HeldConversionRow[],
): HeldConversionRow[] {
  return [...rows].sort((a, b) => {
    const rank = currencyRank(a.currency) - currencyRank(b.currency);
    if (rank !== 0) return rank;
    const left = a.currency ?? "";
    const right = b.currency ?? "";
    if (left !== right) return left < right ? -1 : 1;
    return compareDecimal(b.payout, a.payout);
  });
}

/** The pressed reason frame and the search on the conversion ID or the shop. */
export function filterHeld(
  rows: readonly HeldConversionRow[],
  filter: { reason: HeldReason | null; search: string },
): HeldConversionRow[] {
  const query = filter.search.trim().toLowerCase();
  return rows.filter((row) => {
    if (filter.reason && row.flag_reason !== filter.reason) return false;
    if (!query) return true;
    return (
      String(row.conversion_id).toLowerCase().includes(query) ||
      (row.offer_name ?? "").toLowerCase().includes(query)
    );
  });
}

function payoutTotals(amounts: Record<string, string>): string {
  return Object.entries(amounts)
    .sort(
      ([a], [b]) =>
        currencyRank(a) - currencyRank(b) || (a < b ? -1 : a > b ? 1 : 0),
    )
    .map(([currency, amount]) => formatMoney(amount, currency))
    .join(" · ");
}

/** The line under the list title: its order, the payout held, the 500-row cut. */
export function listLine(
  list: Pick<HeldConversionList, "payout_by_currency" | "truncated">,
): string {
  const totals = payoutTotals(list.payout_by_currency ?? {});
  return [
    "Biggest payout first, in each currency.",
    totals ? `Payout held: ${totals}.` : null,
    list.truncated ? "Only the first 500 held conversions are listed." : null,
  ]
    .filter(Boolean)
    .join(" ");
}
