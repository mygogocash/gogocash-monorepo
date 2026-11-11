/**
 * Find linked records (redesign page 23, #4208): what one search shows, read
 * from `POST /admin/universal-search` (#5862) through the classic page's client
 * (`@/lib/api/universalSearchApi`). Pure functions, so the page and its tests
 * agree on one reading. Read only: nothing here changes a record.
 *
 * Words: "click" everywhere, never "tap" (#4208). A member's name is the
 * username, else the user ID, never the email (D3, #3667).
 */
import { formatWithdrawAmount } from "@/components/withdraw/withdrawAmountBreakdown";
import type {
  UniversalSearchChain,
  UniversalSearchMatchKind,
  UniversalSearchQueryKind,
  UniversalSearchResult,
} from "@/lib/api/universalSearchApi";
import {
  claimSearchHref,
  conversionSearchHref,
  payoutHref,
} from "@/lib/globalDashboardSearch";
import { marketDisplayName } from "@/lib/marketFilter";
import { trackingLinkSourceLabel } from "@/lib/trackingLinkSource";

import { storedStatusPill } from "../conversions/conversionListModel";
import { EMPTY_VALUE, formatDateTimeLine } from "../format";
import type { KeyValueItem } from "../ui/KeyValueList";
import { memberWords } from "../ui/memberWords";
import type { StatusName } from "../ui/statusTones";
import { withdrawDisplayStatus, withdrawPill } from "../withdraw/withdrawModel";
import type { WithdrawPill } from "../withdraw/withdrawModel";

/** Linked records per kind and member, as the classic page asks (UniversalSearchResults.tsx:20). */
export const RESULTS_LIMIT = 10;

export const KINDS_LINE =
  "Takes a member's ID, email or phone number; a partner record ID; a claim ID; an order number; a click ID (t_…); or a payout ID. Matches are exact.";

/** On a phone the top bar's box is behind its search icon (#5707 review round 1 L7). */
export const SHORTCUT_LINE =
  "Also opens from the search at the top of every page: the box (⌘K), or the search icon on a phone.";

export const ORDER_RULE =
  "Order numbers match exactly, on partner records and on claims. An older order may show only by its partner record ID or its member.";

/**
 * The order-number line when the server could not read partner records by
 * order number (`order_key_unavailable`). That lasts until the server's
 * order-number index is built, so it promises no retry (#5214).
 */
export const ORDER_CLAIMS_ONLY =
  "Order numbers were matched on claims only: partner records cannot be searched by order number yet. To find an order nobody claimed, search its partner record ID or its member.";

/** The server's longest search, counted as it counts it: the trimmed text (universal-search.service.ts:49). */
export const SEARCH_MAX_LENGTH = 120;

/** Said for a longer search from the address; nothing is sent (#5214). */
export const SEARCH_TOO_LONG =
  "A search can be up to 120 characters, so nothing was sent. Shorten it and press Find.";

/** The classic page's words when the server sends none (UniversalSearchResults.tsx:73). */
export const SEARCH_FAILED = "Search failed. Try again.";

const MATCH_RULE =
  "The search matches a whole ID, email, phone number or order number, never a name or part of one.";

const NOT_SEARCHABLE = `${MATCH_RULE} Check what you typed.`;

/** The ID kinds the server reads a search as: a 24-hex ID is all four of the first, `t_…` a click, digits a partner record. */
const ID_KINDS: ReadonlySet<UniversalSearchQueryKind> = new Set([
  "member_id",
  "claim_id",
  "tap_id",
  "payout_id",
  "partner_record",
]);

/**
 * "Nothing found" names what to check from what the server read the search
 * as, so an email is never asked for "the number" (#5707 review round 1 L2).
 * A search read as two things (digits that are a phone and a partner record
 * ID) says "what you typed".
 */
function nothingFoundCheck(kinds: readonly UniversalSearchQueryKind[]): string {
  if (kinds.every((kind) => kind === "email")) {
    return "Check the email you typed.";
  }
  if (kinds.every((kind) => kind === "phone")) {
    return "Check the phone number you typed.";
  }
  if (kinds.every((kind) => ID_KINDS.has(kind))) {
    return "Check the ID you typed.";
  }
  return "Check what you typed.";
}

const MATCH_WORDS: Record<UniversalSearchMatchKind, string> = {
  member: "member",
  partner_record: "partner record",
  claim: "claim",
  order_number: "order number on a claim",
  order_key: "order number on a partner record",
  tap: "click",
  payout: "payout",
};

/**
 * D3 (#3667): the member's name is the username, trimmed; the API masks one
 * that is the email's local part. Null when the account has none: the card
 * then shows the user ID alone with "Copy user ID", as the kit's MemberCell.
 */
export function chainMemberName(chain: UniversalSearchChain): string | null {
  return chain.member?.username?.trim() || null;
}

/**
 * The card's heading, and the words its links use: the username, else the
 * user ID (`memberWords`), never the email or a placeholder name (D3). A
 * chain with no member says what is missing.
 */
export function chainTitle(chain: UniversalSearchChain): string {
  if (chain.member) {
    return memberWords(chain.member.username, chain.member._id);
  }
  return chain.member_missing
    ? "Member record not found"
    : "Records with no linked member";
}

/** The member's facts as the API sends them: email and phone arrive masked. */
export function memberFacts(chain: UniversalSearchChain): KeyValueItem[] {
  const matched: KeyValueItem = {
    label: "Matched by",
    value:
      chain.matched_by.length > 0
        ? chain.matched_by.map((kind) => MATCH_WORDS[kind]).join(", ")
        : EMPTY_VALUE,
  };
  const member = chain.member;
  if (!member) return [matched];
  const market = member.market?.trim().toUpperCase();
  return [
    { label: "Email", value: member.email ?? EMPTY_VALUE },
    { label: "Phone", value: member.mobile ?? EMPTY_VALUE },
    {
      label: "Country",
      value: market ? marketDisplayName(market) : EMPTY_VALUE,
    },
    matched,
  ];
}

/** "1 member found", with any chain that has no member counted apart. */
export function foundLine(chains: readonly UniversalSearchChain[]): string {
  const members = chains.filter((chain) => chain.member !== null).length;
  const others = chains.length - members;
  const head = `${members} ${members === 1 ? "member" : "members"} found`;
  return others > 0 ? `${head} · ${others} with no member record` : head;
}

/**
 * The order-number line, for a search read as an order number: the rule, or
 * the claims-only words when `order_key_unavailable` is set (#5214).
 */
export function orderNumberLine(result: UniversalSearchResult): string | null {
  if (!result.searched_as.includes("order_number")) return null;
  return result.order_key_unavailable ? ORDER_CLAIMS_ONLY : ORDER_RULE;
}

/** The second sentence of "Nothing found". */
export function nothingFoundText(result: UniversalSearchResult): string {
  const order = orderNumberLine(result);
  if (order) return order;
  if (result.searched_as.length === 0) return NOT_SEARCHABLE;
  return `${MATCH_RULE} ${nothingFoundCheck(result.searched_as)}`;
}

/**
 * The parts of the chain the server could not read just now, in chain order.
 * Each is unknown, not none (universal-search.service.ts:189-201), so the page
 * names them and still shows everything that was read. The order-number read
 * is not one of them: it fails until the server's order-number index is
 * built, so the order-number line says so instead (orderNumberLine, #5214).
 */
function unreadableParts(result: UniversalSearchResult): string[] {
  const parts: string[] = [];
  if (result.taps_unavailable) parts.push("clicks");
  if (result.claims_unavailable) parts.push("claims");
  if (result.compensations_unavailable) parts.push("compensations");
  return parts;
}

/** "clicks", "clicks and claims", "clicks, claims and compensations". */
function joinWords(words: readonly string[]): string {
  if (words.length <= 1) return words.join("");
  return `${words.slice(0, -1).join(", ")} and ${words[words.length - 1]}`;
}

/** Board 1E: what could not be read, for StateBlock's "Could not load {what}". */
export function partialFailure(
  result: UniversalSearchResult,
): { what: string; reason: string } | null {
  const what = joinWords(unreadableParts(result));
  if (!what) return null;
  const subject = `${what.charAt(0).toUpperCase()}${what.slice(1)}`;
  return {
    what,
    reason:
      result.chains.length > 0
        ? `${subject} could not be read just now, so the chain below is missing them. Try again in a moment.`
        : `${subject} could not be read just now, so the search may have missed records. Try again in a moment.`,
  };
}

/** A member card with no linked rows; under a partial read it names what could not be read (#5214). */
export function emptyChainText(result: UniversalSearchResult): string {
  const what = joinWords(unreadableParts(result));
  if (!what) {
    return "No clicks, partner records, claims or payouts are linked yet.";
  }
  return `No linked records were found. ${what.charAt(0).toUpperCase()}${what.slice(1)} could not be read just now, so some may be missing.`;
}

/** Notes that are not failures, in the classic page's words (UniversalSearchResults.tsx:122-136). */
export function resultNotes(result: UniversalSearchResult): string[] {
  const notes: string[] = [];
  if (result.compensations_hidden) {
    notes.push(
      "Compensations are not shown: your role cannot open the Rewards and compensation history.",
    );
  }
  if (result.truncated) {
    notes.push(
      "Only the most recent linked records are shown. Open a record's screen for the full list.",
    );
  }
  return notes;
}

type ChainKind =
  "click" | "partner_record" | "claim" | "compensation" | "payout";

export type ChainEntry = {
  key: string;
  kind: ChainKind;
  label: string;
  id: string;
  copyLabel: string;
  openLabel: string;
  pill: WithdrawPill | null;
  facts: string;
  at: string | undefined;
  when: string;
  href: string | null;
};

const KIND_LABEL: Record<ChainKind, string> = {
  click: "Click",
  partner_record: "Partner record",
  claim: "Claim",
  compensation: "Compensation",
  payout: "Payout",
};

const KIND_ORDER: Record<ChainKind, number> = {
  click: 0,
  partner_record: 1,
  claim: 2,
  compensation: 3,
  payout: 4,
};

/**
 * A partner record's status in the Conversions page's words (#5214):
 * approved, pending and rejected by name, a quarantine Held, and any other
 * status (processing, reversed, cancelled, declined) in its own words. No
 * status, no pill: a read never invents one.
 */
function recordPill(status: string | undefined): WithdrawPill | null {
  if (!status) return null;
  const pill = storedStatusPill(status);
  return pill.kind === "named"
    ? { status: pill.status }
    : { label: pill.label, tone: pill.tone };
}

/** A claim's stored status in the Missing conversions words (missing/claimView.ts:32-56). */
const CLAIM_PILL = new Map<string, StatusName>([
  ["pending", "New"],
  ["under_review", "Submitted"],
  ["approved", "Approved"],
  ["rejected", "Rejected"],
]);

/** An unknown status keeps its own words on the neutral pill (withdrawModel.ts:61-70). */
function ownWords(raw: string): WithdrawPill {
  const text = raw.trim().replace(/_/g, " ");
  return {
    label: `${text.charAt(0).toUpperCase()}${text.slice(1)}`,
    tone: "neutral",
  };
}

function claimPill(status: string | undefined): WithdrawPill | null {
  if (!status) return null;
  const name = CLAIM_PILL.get(status);
  return name ? { status: name } : ownWords(status);
}

/** A click ends in `success` or `failure` (tracking-tap.schema.ts:139-140). */
function clickPill(result: string | undefined): WithdrawPill | null {
  if (result === "success") return { label: "Link made", tone: "positive" };
  if (result === "failure") return { label: "Link failed", tone: "danger" };
  return null;
}

/** "1,290.00 THB": cut, never rounded (#3106), as the member page shows a payout (memberModel.ts:420-428). */
function money(
  amount: number | undefined,
  currency: string | undefined,
): string {
  if (typeof amount !== "number" || !Number.isFinite(amount)) return "";
  const code = currency?.trim() || "THB";
  return `${formatWithdrawAmount(amount, code)} ${code}`;
}

function factLine(parts: ReadonlyArray<string | false | undefined>): string {
  return parts.filter(Boolean).join(" · ");
}

function timeOf(at: string | undefined): number {
  const ms = at ? Date.parse(at) : Number.NaN;
  return Number.isNaN(ms) ? Number.POSITIVE_INFINITY : ms;
}

function entry(
  kind: ChainKind,
  id: string,
  rest: Pick<ChainEntry, "pill" | "facts" | "at" | "href">,
): ChainEntry {
  const label = KIND_LABEL[kind];
  const lower = label.toLowerCase();
  return {
    key: `${kind}-${id}`,
    kind,
    label,
    id,
    copyLabel: `Copy ${lower} ID ${id}`,
    openLabel: `Open ${lower} ${id}`,
    when: formatDateTimeLine(rest.at),
    ...rest,
  };
}

/**
 * One chain as a timeline, oldest first. Equal or missing times keep the
 * chain's order (click, partner record, claim, compensation, payout); rows
 * with no date go last. A click and a compensation have no screen of their
 * own, so they carry no Open link (UniversalSearchResults.tsx:39-44).
 */
export function chainEntries(chain: UniversalSearchChain): ChainEntry[] {
  const entries: ChainEntry[] = [
    ...chain.taps.map((tap) =>
      entry("click", `t_${tap._id}`, {
        pill: clickPill(tap.result),
        facts: factLine([
          tap.partner && trackingLinkSourceLabel(tap.partner),
          tap.flow && `flow ${tap.flow.trim().replace(/_/g, " ")}`,
          tap.offer_id !== undefined && `offer ${tap.offer_id}`,
        ]),
        at: tap.occurred_at,
        href: null,
      }),
    ),
    ...chain.conversions.map((record) =>
      entry("partner_record", record.conversion_id, {
        pill: recordPill(record.status),
        facts: factLine([
          record.offer_name,
          record.order_number && `order ${record.order_number}`,
          record.tap_id && `from click t_${record.tap_id}`,
        ]),
        at: record.datetime_conversion,
        href: conversionSearchHref(record),
      }),
    ),
    ...chain.claims.map((claim) =>
      entry("claim", claim._id, {
        pill: claimPill(claim.status),
        facts: factLine([
          claim.offer_name,
          claim.order_id && `order ${claim.order_id}`,
          claim.partner_record_status &&
            `partner record ${claim.partner_record_status}`,
        ]),
        at: claim.created_at,
        href: claimSearchHref(claim),
      }),
    ),
    ...chain.compensations.map((compensation) =>
      entry("compensation", compensation._id, {
        pill: null,
        facts: factLine([
          money(compensation.amount, compensation.currency),
          compensation.order_number && `order ${compensation.order_number}`,
          compensation.shop_name,
          compensation.order_partner &&
            trackingLinkSourceLabel(compensation.order_partner),
        ]),
        at: compensation.created_at,
        href: null,
      }),
    ),
    ...chain.payouts.map((payout) =>
      entry("payout", payout._id, {
        pill: withdrawPill(
          withdrawDisplayStatus({
            status: payout.status,
            rejection_code: payout.rejection_code,
          }),
        ),
        facts: factLine([
          payout.amount_net !== undefined &&
            `Net ${money(payout.amount_net, payout.currency)}`,
        ]),
        at: payout.created_at,
        href: payoutHref(payout),
      }),
    ),
  ];
  return entries.sort(
    (a, b) =>
      timeOf(a.at) - timeOf(b.at) ||
      KIND_ORDER[a.kind] - KIND_ORDER[b.kind] ||
      a.id.localeCompare(b.id),
  );
}
