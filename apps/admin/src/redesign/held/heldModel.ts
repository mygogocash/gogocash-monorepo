import type {
  EvidenceBucket,
  HeldClickProof,
  HeldConversionList,
  HeldConversionPreview,
  HeldConversionRow,
  HeldReason,
  HeldReleaseRefusal,
} from "@/lib/api/moneyOperationsApi";
import type { Permission } from "@/lib/rbac";
import { meetsApiRoleFloor } from "@/lib/rbac/roles";

import { EMPTY_VALUE, formatDateTimeLine, formatMoney } from "../format";
import type { KeyValueItem } from "../ui/KeyValueList";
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

/**
 * The classic Held panel's list key (`HeldConversionsPanel`, #2889). Since
 * #5185 page 17 keeps its own list under a longer key that starts with this
 * one (`useHeldConversions`), so the classic panel's cached list never holds
 * usernames; a decision on page 17 re-reads both lists.
 */
export const CLASSIC_HELD_LIST_KEY = [
  "money-operations",
  "held-conversions",
] as const;

/** A row that names no member (#5185): its Member fact and each proof line. */
export const NO_MEMBER = "No member on the row";

/** Board 1B's three click-proof lines, in its order (#5185). */
export const CLICK_PROOF_LABELS = [
  "Clicks on this shop",
  "Other clicks",
  "First link",
] as const;

const INVOLVE_NOTE =
  "Involve sends this time with no time zone, so it can be a few hours off.";

const NOT_COUNTED = "Not counted: the order date could not be read";

/**
 * Board 1B's Ordered fact (#5185): the order date the partner sent, on the
 * kit's clock like Held since. Involve's time, and a row stored with no
 * network (Involve, the schema's default), came with no time zone and the
 * API read it in its own zone, so it carries a note. No readable date is
 * "Not recorded", in muted ink.
 */
export function orderedFact(
  orderedAt: string | null | undefined,
  source: string | null | undefined,
): { text: string; note: string | null; muted: boolean } {
  const text = formatDateTimeLine(orderedAt);
  if (text === EMPTY_VALUE) {
    return { text: "Not recorded", note: null, muted: true };
  }
  const involve = (source ?? "involve") === "involve";
  return { text, note: involve ? INVOLVE_NOTE : null, muted: false };
}

function countItem(
  label: string,
  count: number | null,
  words: (count: number) => string,
): KeyValueItem {
  return count === null
    ? { label, value: NOT_COUNTED, tone: "muted" }
    : { label, value: words(count) };
}

/**
 * Board 1B's click proof (#5185), from the server's `click_proof`: both
 * counts cover the server's window up to the order. A count the server could
 * not make (no readable order date) and a missing first link say why, in
 * muted ink, never 0 or a dash. A row that names no member (null) says so on
 * each line.
 */
export function clickProofItems(proof: HeldClickProof | null): KeyValueItem[] {
  if (proof === null) {
    return CLICK_PROOF_LABELS.map((label): KeyValueItem => ({
      label,
      value: NO_MEMBER,
      tone: "muted",
    }));
  }
  const days = `${proof.window_days} ${proof.window_days === 1 ? "day" : "days"}`;
  const firstLink = formatDateTimeLine(proof.first_link_at);
  return [
    countItem(
      "Clicks on this shop",
      proof.this_shop_clicks,
      (count) => `${count} in the ${days} before the order`,
    ),
    countItem(
      "Other clicks",
      proof.other_clicks,
      (count) =>
        `${count} on ${count === 1 ? "another shop" : "other shops"} in the same ${days}`,
    ),
    firstLink === EMPTY_VALUE
      ? { label: "First link", value: "No link for this shop", tone: "muted" }
      : { label: "First link", value: firstLink },
  ];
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

/** The pressed reason frame and the search on the conversion ID or the shop as shown (its name, or "Offer <id>"). */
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
      shopName(row).toLowerCase().includes(query)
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
    list.truncated
      ? "Only the 500 oldest held conversions are listed; the reason counts and the payout held cover only those."
      : null,
  ]
    .filter(Boolean)
    .join(" ");
}

/**
 * The count beside the list title. The server keeps the oldest 500
 * (`sort({ createdAt: 1 })`), so a cut list says the rows are the oldest.
 */
export function countLine(
  shown: number,
  list: Pick<HeldConversionList, "total" | "truncated">,
): string {
  return list.truncated
    ? `${shown} of the ${list.total} oldest`
    : `${shown} of ${list.total}`;
}

/** Release or Keep, the two decisions board 1B draws. */
export type HeldDecisionKind = "release" | "keep";

/** One of the two cards: its words and whether the server allows it now. */
type DecisionOption = {
  key: HeldDecisionKind;
  label: string;
  help: string;
  disabled: boolean;
};

/**
 * Who gets Release and Keep: the API's own gate. Preview and decide are
 * `@Roles('approver')` with `@RequirePermission('conversion:manage')`, and the
 * service answers head office only. A built-in role passes on rank alone; a
 * custom role passes only with conversion:manage (`meetsApiRoleFloor`, the
 * mirror of the API's RolesGuard). An editor holds conversion:manage but
 * ranks as support, so the API refuses it and it gets no cards.
 */
export function canDecideHeld(
  isHq: boolean,
  apiRole: unknown,
  can: (permission: Permission) => boolean,
): boolean {
  return (
    isHq &&
    meetsApiRoleFloor(apiRole, "approver", () => can("conversion:manage"))
  );
}

/** The two cards from the preview: board 1B, and 1C when Release is off. */
export function decisionOptions(
  summary: HeldConversionPreview,
): DecisionOption[] {
  const release = releaseLine(summary);
  return [
    {
      key: "release",
      label: "Release",
      help: summary.release.possible
        ? `Gives back the status the partner reported: ${partnerStatusWords(summary.release.restores_to)}. ${release.sub}.`
        : `Cannot release. ${release.sub}.`,
      disabled: !summary.release.possible,
    },
    {
      key: "keep",
      label: "Keep on hold",
      help: summary.keep.possible
        ? summary.keep.effect
        : "It is no longer an open hold.",
      disabled: !summary.keep.possible,
    },
  ];
}

/** The admin's pick while the server allows it; otherwise Keep, else Release, else none. */
export function chosenDecision(
  picked: HeldDecisionKind | null,
  options: readonly DecisionOption[],
): HeldDecisionKind | null {
  const open = options
    .filter((option) => !option.disabled)
    .map((option) => option.key);
  if (picked && open.includes(picked)) return picked;
  if (open.includes("keep")) return "keep";
  return open[0] ?? null;
}

/** The final button names the decision. */
export function decisionButtonLabel(
  choice: HeldDecisionKind,
  summary: HeldConversionPreview,
): string {
  return choice === "release"
    ? `Release to ${partnerStatusWords(summary.release.restores_to)}`
    : "Keep on hold";
}

/** The decide's 200 refusal codes beyond the release refusals above. */
const DECIDE_REFUSAL_WORDS: Record<string, string> = {
  not_an_open_hold: "It is no longer an open hold",
  lifecycle_quarantined:
    "Another check held the order again, and the release is recorded as refused",
  lifecycle_rejected:
    "The order's history refused the change, and the release is recorded as refused",
  lifecycle_unavailable:
    "The server could not run the release. The conversion did not change, and the refusal is saved in Platform activity",
  reviewer_required:
    "Your admin account has no name for Platform activity. The conversion did not change, and the refusal is saved in Platform activity",
};

/**
 * A decide answer with `operation_status: "refused"` carries a code, not a
 * sentence. Known codes read as words; an unknown one shows as sent.
 */
export function decisionRefusalWords(code: unknown): string {
  const text = typeof code === "string" ? code.trim() : "";
  if (!text) return "The server gave no reason";
  return DECIDE_REFUSAL_WORDS[text] ?? refusalWords(text as HeldReleaseRefusal);
}

/** The green confirmation once a decision went through: past tense, says who. */
export function decisionDoneWords(
  id: string,
  choice: HeldDecisionKind,
  result: Record<string, unknown>,
): string {
  if (choice === "keep") {
    return `You kept conversion ${id} on hold. Saved in Platform activity.`;
  }
  const status =
    typeof result.restored_status === "string" ? result.restored_status : null;
  return status
    ? `You released conversion ${id}. It now shows the partner's status: ${partnerStatusWords(status)}. Saved in Platform activity.`
    : `You released conversion ${id}. Saved in Platform activity.`;
}

/**
 * True when the API itself answered (#5218): a 4xx only. Any 5xx is no
 * answer, even one in the API's own error shape: the API can send that 500
 * after the decision has committed, so the decision may have been saved (the
 * page checklist's rule 9). An edge 502 or 504, or a network failure, is no
 * answer either. The admin axios client
 * rejects with the response itself, which carries `status` and `data`
 * (client.ts); a raw AxiosError carries `response`. After an answer the next
 * press is a new attempt with a new idempotency key; after no answer the retry
 * keeps the key, so the server replays the first run instead of acting twice.
 * The classic panel's check looks only for `response`, which this client
 * never sends.
 */
export function hasServerAnswer(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const reply = (
    typeof (error as { status?: unknown }).status === "number"
      ? error
      : (error as { response?: unknown }).response
  ) as { status?: unknown; data?: unknown } | null | undefined;
  if (typeof reply?.status !== "number") return false;
  return reply.status >= 400 && reply.status < 500;
}

/** No clear answer to a decide, in the panel: the same request can go again (#5218). */
export const DECISION_UNKNOWN =
  "We could not confirm the result, so the decision may have been saved. Tick the box and press the button again: it repeats the same decision, which is never applied twice.";

/** The same, on the page: closing the panel starts over, so it points back to the conversion. */
export const DECISION_UNKNOWN_CLOSED =
  "We could not confirm the result, so the decision may have been saved. Open the conversion again to see where it stands.";

/** The page's line for a decision whose panel is not showing it (#5218). */
export function decisionPageLine(id: string, words: string): string {
  return `Conversion ${id}. ${words}`;
}
