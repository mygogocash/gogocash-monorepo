import type {
  EvidenceBucket,
  HeldClickProof,
  HeldConversionList,
  HeldConversionPreview,
  HeldConversionRow,
  HeldKeepRefusal,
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
  // #5185 (founder decision, 7 Nov 2026): Release waits for a re-read.
  click_proof_unread:
    "Click proof could not be read. Try again before releasing",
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

export function releaseRefusalWords(
  refusal: HeldReleaseRefusal | null,
): string {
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
    return {
      text: "Cannot release",
      sub: releaseRefusalWords(row.release.refusal),
    };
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

/** A row that names a member the server could not read as an account (#5185). */
export const MEMBER_NOT_READABLE = "Member ID not readable";

const INVOLVE_NOTE =
  "Involve sends this time with no time zone (or none at all), so it can be hours or days late.";

const INVOLVE_COUNTS_NOTE =
  "Involve's order time can be hours or days late, so these counts can include clicks made after the order.";

const FIRST_LINK_AFTER_ORDER =
  "These lines disagree: clicks on this shop were counted, but its first link is dated after the order.";

const FIRST_LINK_AFTER_HELD =
  "These lines disagree: clicks on this shop were counted, but its first link is dated after Held since, when the order had already reached us.";

const OTHER_OFFERS_COUNTED =
  "These lines disagree: the sentence above checks this offer only, while the counts also take this shop's other offers.";

const NOT_COUNTED = "Not counted: the order date could not be read";

/**
 * True when the order time is Involve's (#5185): Involve, or a row stored
 * with no network (null, the schema's default). Involve sends it with no
 * time zone, read in the API's own zone, and a missing one is stored as the
 * time the order came in, so it can be hours or days late.
 */
function isInvolveTime(source: string | null | undefined): boolean {
  return (source ?? "involve") === "involve";
}

/**
 * Board 1B's Ordered fact (#5185): the order date the partner sent, on the
 * kit's clock like Held since. An Involve time carries a note. No readable
 * date is "Not recorded", in muted ink.
 */
export function orderedFact(
  orderedAt: string | null | undefined,
  source: string | null | undefined,
): { text: string; note: string | null; muted: boolean } {
  const text = formatDateTimeLine(orderedAt);
  if (text === EMPTY_VALUE) {
    return { text: "Not recorded", note: null, muted: true };
  }
  const involve = isInvolveTime(source);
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
 * A member the server named whose click proof it could not read this time
 * (a failed read, #5185 follow-up): each proof line, in muted ink.
 */
const CLICK_PROOF_NOT_READ = "Could not be read this time";

/**
 * Board 1B's click proof (#5185), from the server's `click_proof`: both
 * counts cover the server's window, which ends at the earlier of the stored
 * order time and the row's first ingest (Held since). For an Involve time
 * (M1) the lines say so ("up to the order time above (or Held since, if
 * earlier)"), since that time can be late; board 1B's "before the order"
 * stays for a network that sends its zone. A count the server could not make
 * (no readable order date) and a missing first link say why, in muted ink,
 * never 0 or a dash. A null proof says why on each line: the row names no
 * member (no `userId`), or the server named one but could not read its
 * proof.
 */
export function clickProofItems(
  proof: HeldClickProof | null,
  source: string | null | undefined,
  userId?: string | null,
): KeyValueItem[] {
  if (proof === null) {
    const words = userId ? CLICK_PROOF_NOT_READ : NO_MEMBER;
    return CLICK_PROOF_LABELS.map((label): KeyValueItem => ({
      label,
      value: words,
      tone: "muted",
    }));
  }
  const days = `${proof.window_days} ${proof.window_days === 1 ? "day" : "days"}`;
  const window = isInvolveTime(source)
    ? `in the ${days} up to the order time above (or Held since, if earlier)`
    : `in the ${days} before the order`;
  const firstLink = formatDateTimeLine(proof.first_link_at);
  return [
    countItem(
      "Clicks on this shop",
      proof.this_shop_clicks,
      (count) => `${count} ${window}`,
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

/**
 * What the click-proof lines cannot show on their own (#5185), said right
 * under them, where the approver reads them before ticking "I read the click
 * proof above". M1: an Involve order time can be late, so its counts can
 * take in clicks made after the order. L2: lines that disagree are said to:
 * clicks counted on this shop although its first link is dated after the
 * end of the counted window (an Involve card that was relinked), or clicks
 * counted on this shop although the sentence above, which checks this offer
 * only, found none. The window ends where the server's does (#5696 review
 * L3): at the earlier of the order time and Held since, and the note names
 * Held since when that is the end.
 */
export function clickProofNotes(
  row: Pick<
    HeldConversionRow,
    "click_proof" | "source" | "ordered_at" | "held_since" | "evidence"
  >,
): string[] {
  const proof = row.click_proof;
  if (!proof) return [];
  const notes: string[] = [];
  const counted =
    proof.this_shop_clicks !== null || proof.other_clicks !== null;
  if (counted && isInvolveTime(row.source)) notes.push(INVOLVE_COUNTS_NOTE);
  if ((proof.this_shop_clicks ?? 0) > 0) {
    const ordered = Date.parse(row.ordered_at ?? "");
    const held = Date.parse(row.held_since ?? "");
    const heldEnds = held < ordered;
    const windowEnd = heldEnds ? held : ordered;
    const firstLink = Date.parse(proof.first_link_at ?? "");
    if (firstLink > windowEnd) {
      notes.push(heldEnds ? FIRST_LINK_AFTER_HELD : FIRST_LINK_AFTER_ORDER);
    }
    if (row.evidence !== "same_offer") notes.push(OTHER_OFFERS_COUNTED);
  }
  return notes;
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
  /** The Keep card on a kept row: it changes only the note (#5218 round 3). */
  noteOnly: boolean;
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

/** Why Keep is off, from the server's refusal (#5218); a missing one reads as a closed hold. */
function keepOffWords(refusal: HeldKeepRefusal | null | undefined): string {
  return refusal === "already_kept"
    ? "It is already kept on hold."
    : "It is no longer an open hold.";
}

/**
 * True when the server's preview could not read the click proof (#5185,
 * founder decision 7 Nov 2026): Release stays off until a re-read works, so
 * the panel offers Try again, which reads the preview again.
 */
export function waitsForClickProofReread(
  summary: Pick<HeldConversionPreview, "release">,
): boolean {
  return summary.release.refusal === "click_proof_unread";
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
      noteOnly: false,
    },
    keepOption(summary),
  ];
}

/**
 * The Keep card (#5218): on a row already kept, Update note, which changes
 * only the note and shows the current one (founder option B, round 3).
 */
function keepOption(summary: HeldConversionPreview): DecisionOption {
  if (summary.keep.possible && summary.keep.note_only === true) {
    const note = summary.keep.current_note?.trim() || "none on file";
    return {
      key: "keep",
      label: "Update note",
      help: `${summary.keep.effect} Current note: ${note}.`,
      disabled: false,
      noteOnly: true,
    };
  }
  return {
    key: "keep",
    label: "Keep on hold",
    help: summary.keep.possible
      ? summary.keep.effect
      : keepOffWords(summary.keep.refusal),
    disabled: !summary.keep.possible,
    noteOnly: false,
  };
}

/**
 * True when `typed` is the note the kept row already has, after trimming
 * (#5218 round 3): Update note stays off, as the server would refuse it.
 */
export function sameKeepNote(
  summary: HeldConversionPreview,
  typed: string,
): boolean {
  const current = summary.keep.current_note;
  return (
    summary.keep.note_only === true &&
    typeof current === "string" &&
    current.trim() === typed.trim()
  );
}

/** The line in place of the form when the server allows neither card (#5218). */
export function nothingToDecideWords(summary: HeldConversionPreview): string {
  return summary.keep.refusal === "already_kept"
    ? "Nothing to decide: it is already kept on hold, and Release is off."
    : "Nothing to decide: this conversion is no longer an open hold.";
}

/**
 * The decision the panel shows as chosen (#5218 r2, M1): the admin's own pick
 * while the server allows it; with no pick, a first Keep while the server
 * allows it, since it moves no money; otherwise none. A pick the server has
 * since turned off is dropped, never swapped for the other card, and Release,
 * which pays, is only ever the admin's own pick. Update note on a kept row is
 * never chosen for the admin either (#5218 round 3).
 */
export function chosenDecision(
  picked: HeldDecisionKind | null,
  options: readonly DecisionOption[],
): HeldDecisionKind | null {
  const open = options
    .filter((option) => !option.disabled)
    .map((option) => option.key);
  if (picked) return open.includes(picked) ? picked : null;
  const keep = options.find((option) => option.key === "keep");
  return keep && !keep.disabled && !keep.noteOnly ? "keep" : null;
}

/** In place of the reason and the tick while a card is open but none is chosen (#5218 r2). */
export const PICK_A_DECISION = "Pick a decision above to go on.";

/**
 * Said when the panel emptied a reason the admin typed because a fresh read of
 * the conversion changed the cards (#5218 round 3 delta, L2). The cause it
 * names holds on every such path: the chosen card turned off, or a Release
 * pick dropped when the Keep card turned into Update note while Release stays
 * open (round 4, L1). Never said when the admin switched cards themselves.
 */
export const REASON_CLEARED =
  "The reason you typed was cleared, because this conversion changed after you opened it. Pick a decision above to go on.";

/** A decision that got no clear answer: which one, and the note it sent (#5218). */
export type UnknownDecision = { decision: HeldDecisionKind; note: string };

/**
 * Whether a fresh preview settles a decision that got no clear answer
 * (#5218 r2, L2): nothing is open any more, or the unknown decision was a
 * Keep (a first Keep or a note change) and the row is now kept on the note it
 * sent (#5218 round 3). A Release is not settled by "kept": the row may be
 * kept from before and the Release still open; and a kept row on another note
 * does not settle a Keep, which may still be the one that lands.
 */
export function unknownSettledBy(
  sent: UnknownDecision,
  summary: HeldConversionPreview,
): boolean {
  if (decisionOptions(summary).every((option) => option.disabled)) return true;
  return (
    sent.decision === "keep" &&
    summary.keep.note_only === true &&
    sameKeepNote(summary, sent.note)
  );
}

/** The final button names the decision. */
export function decisionButtonLabel(
  choice: HeldDecisionKind,
  summary: HeldConversionPreview,
): string {
  if (choice === "release") {
    return `Release to ${partnerStatusWords(summary.release.restores_to)}`;
  }
  return summary.keep.note_only === true ? "Update note" : "Keep on hold";
}

/** The decide's 200 refusal codes beyond the release refusals above. */
const DECIDE_REFUSAL_WORDS: Record<string, string> = {
  not_an_open_hold: "It is no longer an open hold",
  // #5218 round 3 (founder option B): a second Keep changes only the note;
  // the same note again is refused, and so is one changed since the preview.
  already_kept:
    "The note is the same as the one already saved, so nothing changed",
  note_changed:
    "Someone changed the note after you opened it, so yours was not saved. Read the new note and try again",
  // #5218 round 3 delta (L2): the row was not kept when the admin opened it.
  kept_since_preview:
    "Another admin kept it on hold after you opened it, so your reason was not saved. Their note is under Update note; pick it to change the note",
  lifecycle_quarantined:
    "Another check held the order again, and the release is recorded as refused",
  // #6358 Part 2 A1b: also the answer to a lost race (the update guard's, or
  // #5185's), which records nothing, so the words claim neither a recorded
  // refusal nor a final one. A refusal that was recorded is no longer offered.
  lifecycle_rejected:
    "The release did not go through. If Release is still offered, you can try again",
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
  return (
    DECIDE_REFUSAL_WORDS[text] ??
    releaseRefusalWords(text as HeldReleaseRefusal)
  );
}

/** The green confirmation once a decision went through: past tense, says who. */
export function decisionDoneWords(
  id: string,
  choice: HeldDecisionKind,
  result: Record<string, unknown>,
): string {
  if (choice === "keep") {
    // #5218 round 3: a note change says so; it never says "kept" again.
    return result.note_updated === true
      ? `You updated the note on conversion ${id}. It stays on hold, and nothing else changed. Saved in Platform activity.`
      : `You kept conversion ${id} on hold. Saved in Platform activity.`;
  }
  const status =
    typeof result.restored_status === "string" ? result.restored_status : null;
  return status
    ? `You released conversion ${id}. It now shows the partner's status: ${partnerStatusWords(status)}. Saved in Platform activity.`
    : `You released conversion ${id}. Saved in Platform activity.`;
}

/**
 * What a decide's 200 says (#5218): `completed` went through, `refused` was
 * refused with a code, and anything else (no `operation_status`, an empty
 * body, a status the page does not know) is no answer. A 200 that does not
 * say what happened may come from a proxy, not the API, so the decision may
 * have been saved: the page keeps the request for a retry, as after a 5xx.
 */
export function decisionOutcome(
  result: unknown,
): "done" | "refused" | "unknown" {
  if (!result || typeof result !== "object") return "unknown";
  const status = (result as { operation_status?: unknown }).operation_status;
  if (status === "completed") return "done";
  if (status === "refused") return "refused";
  return "unknown";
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
