import {
  ADMIN_V2_LOOKUP_QUERY_PATTERN,
  type AdminV2LookupMember,
  type AdminV2LookupRecord,
  type AdminV2LookupRecordKind,
  type AdminV2LookupResponse,
} from "@gogocash/contracts";

import {
  claimSearchHref,
  conversionSearchHref,
} from "@/lib/globalDashboardSearch";

import { EMPTY_VALUE, formatDateTimeLine } from "../format";
import { memberLinks } from "../member/memberLinks";
import type { FrameIconName } from "./frameIcons";
import type { FrameNavSection } from "./frameNav";

/**
 * The command palette's lookup rules (#5796, slice 2b): which typed text is
 * worth a request, which menus may ask, and how the server's rows become
 * palette rows. The server's rows are drawn as they come: the email and the
 * phone are masked by the API and are never unmasked, and no field is added.
 */

/**
 * How long the typed text rests before one lookup. A change every 250 ms is
 * 240 requests a minute, the per-client ceiling on POST /admin/lookup. The
 * per-admin cap is 60 a minute, which this rest does not stay under; a long
 * search meets that cap and the palette waits it out.
 */
export const PALETTE_LOOKUP_DEBOUNCE_MS = 250;

/**
 * The typed text that is worth a request, trimmed, or null. The rule is the
 * server's own (`ADMIN_V2_LOOKUP_QUERY_PATTERN`: 3 to 120 code points, no
 * control character, on the trimmed text), so the palette never sends what
 * the API would answer with a 400.
 */
export function lookupQuery(typed: string): string | null {
  const q = typed.trim();
  return ADMIN_V2_LOOKUP_QUERY_PATTERN.test(q) ? q : null;
}

/**
 * The screens a result opens, by the menu path that holds each: Members
 * (`/users`, the member hub's list), Conversions, Withdrawals and Missing
 * conversions. The API admits a custom role only when it holds the read
 * permission of every one of them, so the palette never shows a role a
 * result it could not open; a built-in role is admitted on rank alone and
 * holds all four.
 */
const LOOKUP_SCREENS = [
  "/users",
  "/conversion",
  "/withdraw",
  "/missing-orders",
] as const;

/**
 * Whether this admin's menu holds every screen a lookup result opens. The
 * menu hides each of those screens from a role without its permission, so
 * the menu's own sections (`visibleFrameSections`) answer for the role and
 * no copy of the role rule lives here (`paletteLookupModel.test.ts` pins each
 * permission against the real menu). A role the answer is no for sends no
 * request at all.
 */
export function mayLookUp(sections: readonly FrameNavSection[]): boolean {
  const offered = new Set<string>();
  for (const section of sections) {
    for (const group of section.groups) {
      for (const item of group.items) offered.add(item.path);
    }
  }
  return LOOKUP_SCREENS.every((path) => offered.has(path));
}

/** One piece of a row's second line; `personal` marks text "Copy for AI" must remove. */
export type DescriptionPart = { text: string; personal?: boolean };

/** One server row, ready to draw and to open. Nothing here is personal but what is marked. */
export type LookupRow = {
  /** Unique in the list; ids only. */
  key: string;
  group: "member" | "record";
  /** The member's name, the record's order number, or the id when it has neither. */
  label: string;
  /** The label is a name or an order number, not an id. */
  labelPersonal: boolean;
  /** The kind first, then what the server sent, masked as it came. */
  description: readonly DescriptionPart[];
  icon: FrameIconName;
  /** Where Enter goes: the member hub or the record's screen, by id alone. */
  href: string;
  /** The id this browser may remember (recent records keep ids only). */
  rememberId: string;
};

const RECORD_WORDS: Record<AdminV2LookupRecordKind, string> = {
  partner_record: "Conversion",
  payout: "Withdrawal",
  claim: "Missing conversion",
};

const RECORD_ICONS: Record<AdminV2LookupRecordKind, FrameIconName> = {
  partner_record: "receipt",
  payout: "wallet",
  claim: "flag",
};

const MEMBER_STATUS_WORDS: Readonly<Record<string, string>> = {
  active: "Active",
  disabled: "Disabled",
};

/** The text, trimmed, or null when it is missing or blank. */
function clean(value: unknown): string | null {
  const text = typeof value === "string" ? value.trim() : "";
  return text === "" ? null : text;
}

function parts(list: readonly (DescriptionPart | null)[]): DescriptionPart[] {
  return list.filter((part): part is DescriptionPart => part !== null);
}

function plain(text: string | null): DescriptionPart | null {
  return text === null ? null : { text };
}

function personal(text: string | null): DescriptionPart | null {
  return text === null ? null : { text, personal: true };
}

function memberRow(member: AdminV2LookupMember): LookupRow | null {
  const userId = clean(member.userId);
  if (userId === null) return null;
  const name = clean(member.name?.displayName);
  const status = clean(member.status);
  return {
    key: `member:${userId}`,
    group: "member",
    label: name ?? userId,
    labelPersonal: name !== null,
    description: parts([
      { text: "Member" },
      personal(clean(member.maskedEmail)),
      personal(clean(member.maskedPhone)),
      plain(clean(member.market)),
      plain(status === null ? null : (MEMBER_STATUS_WORDS[status] ?? status)),
    ]),
    icon: "user",
    // The hub's own builder, with no list to return to and no personal data.
    href: memberLinks(userId, null, false).hub,
    rememberId: userId,
  };
}

/** The Withdrawals list: where a payout goes when its owner is not known. */
const WITHDRAWALS_LIST = "/withdraw";

/**
 * The record's own screen, by ids alone. A kind this build does not know has
 * none.
 *
 * A payout opens its owner's Withdrawals in the member hub, not
 * `payoutHref` (`/withdraw/<payout id>`): that route is the hub, which reads a
 * user id (or a MyCashback id) and answers any other id "User not found", and
 * the Withdraw list opens a request only when its row is on the page loaded.
 * The hub's Withdrawals section lists the member's every withdrawal. A payout
 * with no owner opens the list.
 */
function recordHref(record: AdminV2LookupRecord): string | null {
  switch (record.kind) {
    case "partner_record":
      return conversionSearchHref({ conversion_id: record.id });
    case "payout": {
      const owner = clean(record.userId);
      return owner === null
        ? WITHDRAWALS_LIST
        : memberLinks(owner, null, false).withdrawals;
    }
    case "claim":
      return claimSearchHref({ _id: record.id });
    default:
      return null;
  }
}

function recordRow(record: AdminV2LookupRecord): LookupRow | null {
  const id = clean(record.id);
  const href = id === null ? null : recordHref({ ...record, id });
  if (id === null || href === null) return null;
  const order = clean(record.orderNumber);
  const when = record.occurredAt ? formatDateTimeLine(record.occurredAt) : null;
  return {
    key: `record:${record.kind}:${id}`,
    group: "record",
    label: order ?? id,
    labelPersonal: order !== null,
    description: parts([
      { text: RECORD_WORDS[record.kind] },
      plain(clean(record.shopName)),
      plain(clean(record.status)),
      plain(clean(record.market)),
      plain(when === null || when === EMPTY_VALUE ? null : when),
    ]),
    icon: RECORD_ICONS[record.kind],
    href,
    rememberId: id,
  };
}

/**
 * The palette rows for a server answer: members first, then records, each
 * group in the order the server sent. A row the build cannot open (a record
 * of an unknown kind) is left out, not guessed at; a repeated row is listed
 * once.
 */
export function lookupRows(answer: AdminV2LookupResponse): LookupRow[] {
  const rows: LookupRow[] = [];
  const seen = new Set<string>();
  const add = (row: LookupRow | null) => {
    if (row === null || seen.has(row.key)) return;
    seen.add(row.key);
    rows.push(row);
  };
  for (const member of answer.members) add(memberRow(member));
  for (const record of answer.records) add(recordRow(record));
  return rows;
}

/** What a screen reader hears, and the notes drawn under the list. */
export type LookupSummary = { words: string; notes: readonly string[] };

const MORE_NOTE = "More match than are shown. Type more to narrow the list.";
const ORDER_NUMBERS_NOTE = "Order numbers cannot be searched right now.";

function count(n: number, noun: string): string | null {
  return n === 0 ? null : `${n} ${noun}${n === 1 ? "" : "s"}`;
}

/**
 * The count sentence for the live region ("2 members and 1 record found."),
 * and the notes the server's flags call for. A missing order-number read is
 * said only when no record was found, since a record found by its ID is not
 * touched by it.
 */
export function lookupSummary(
  rows: readonly LookupRow[],
  answer: AdminV2LookupResponse,
): LookupSummary {
  const members = rows.filter((row) => row.group === "member").length;
  const records = rows.length - members;
  const found = [count(members, "member"), count(records, "record")].filter(
    (part): part is string => part !== null,
  );
  const notes: string[] = [];
  if (answer.membersMore || answer.recordsMore) notes.push(MORE_NOTE);
  if (answer.orderNumbersUnavailable && records === 0) {
    notes.push(ORDER_NUMBERS_NOTE);
  }
  return {
    words:
      found.length === 0
        ? "No members or records match."
        : `${found.join(" and ")} found.`,
    notes,
  };
}
