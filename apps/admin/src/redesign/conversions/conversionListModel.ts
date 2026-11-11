/**
 * Conversion lists (redesign tab 20, #4205): the pure rules behind the page.
 * Maps today's `GET /admin/conversion-all` row into board words. Read only:
 * nothing here sets a status.
 */
import {
  ADMIN_V2_CONVERSION_SEARCH_KEYS,
  bangkokDayKey,
  cutMoney2,
  type AdminV2ConversionExportQuery,
  type AdminV2ConversionSearchKey,
  type AdminV2MemberName,
  type AdminV2SummaryQuery,
} from "@gogocash/contracts";

import {
  canonicalConversionStatus,
  conversionStatusOverride,
  isReleasableQuarantineReason,
  type ConversionStatusOverride,
} from "@/lib/conversionStatus";
import { marketDisplayName, parseMarketFilter } from "@/lib/marketFilter";
import { meetsApiRoleFloor, type Permission } from "@/lib/rbac";
import type { DataConversion } from "@/types/api";

import { EMPTY_VALUE, formatMoney } from "../format";
import { DEFAULT_PAGE_SIZE, PAGE_SIZE_OPTIONS } from "../ui/Pager";
import type { StatusName, StatusTone } from "../ui/statusTones";

/**
 * A list row as the API sends it. `payoutNew` (the member's cashback, #2848)
 * is projected today. `GET /admin/conversion-all` does not project `source`,
 * `createdAt` or `updatedAt` yet, so the panel shows those as waiting on the
 * server until it does; `memberName` (#3667) is read only when a row carries it.
 */
export type ConversionRow = Omit<DataConversion, "createdAt" | "updatedAt"> & {
  createdAt?: DataConversion["createdAt"] | string | null;
  updatedAt?: DataConversion["updatedAt"] | string | null;
  payoutNew?: number | string | null;
  source?: string | null;
  memberName?: AdminV2MemberName | null;
};

/** The words for a part the server does not send yet (guideline section 6). */
export const WAITING_ON_SERVER = "Waiting on the server";

/* ---------- Filters ---------- */

/** The Status filter: every live status in words; `approved` also finds legacy `paid` rows. */
export type StatusFilter =
  "" | "pending" | "approved" | "rejected" | "yet to consume" | "invalid";

export const STATUS_FILTER_OPTIONS: readonly {
  value: StatusFilter;
  label: string;
}[] = [
  { value: "", label: "All statuses" },
  { value: "pending", label: "Pending" },
  { value: "approved", label: "Approved" },
  { value: "rejected", label: "Rejected" },
  // #5456: a travel booking whose stay has not happened yet.
  { value: "yet to consume", label: "Waiting for the stay" },
  { value: "invalid", label: "Invalid" },
];

/** The three status frames, in board order. */
export type StatusFrame = "pending" | "approved" | "rejected";

/** The frame a Status filter presses, or null when no frame matches. */
export function pressedFrame(status: StatusFilter): StatusFrame | null {
  return status === "pending" || status === "approved" || status === "rejected"
    ? status
    : null;
}

/** "Search by": the board's order, then today's four order ID fields. */
export const SEARCH_BY_OPTIONS: readonly {
  value: AdminV2ConversionSearchKey;
  label: string;
}[] = [
  { value: "conversion_id", label: "Conversion ID" },
  { value: "aff_sub1", label: "User ID" },
  { value: "adv_sub1", label: "Order ID 1" },
  { value: "adv_sub2", label: "Order ID 2" },
  { value: "adv_sub3", label: "Order ID 3" },
  { value: "adv_sub4", label: "Order ID 4" },
];

/** "Search by" when a link names no field: User ID, as today's page. */
const DEFAULT_SEARCH_KEY: AdminV2ConversionSearchKey = "aff_sub1";

/**
 * The URL's `?key=`, or User ID: links from other pages send `?search=<user id>`
 * alone, as they did to today's page.
 */
export function searchKeyFromUrl(
  value: string | null | undefined,
): AdminV2ConversionSearchKey {
  const keys: readonly string[] = ADMIN_V2_CONVERSION_SEARCH_KEYS;
  return value && keys.includes(value)
    ? (value as AdminV2ConversionSearchKey)
    : DEFAULT_SEARCH_KEY;
}

export type ConversionFilters = {
  search: string;
  key: AdminV2ConversionSearchKey;
  status: StatusFilter;
  /** One ISO-2 market, or "" for every country the admin has. */
  market: string;
};

/* ---------- The address ---------- */

/**
 * The filters a `/conversion` link carries (`?search=&key=&status=&market=`).
 * A value the page does not offer reads as no filter, so an old or mistyped
 * link never filters by something the admin cannot see or clear.
 */
export function filtersFromUrl(
  get: (name: string) => string | null,
): ConversionFilters {
  const status = get("status") ?? "";
  return {
    search: get("search")?.trim() ?? "",
    key: searchKeyFromUrl(get("key")),
    status: STATUS_FILTER_OPTIONS.some((option) => option.value === status)
      ? (status as StatusFilter)
      : "",
    market: parseMarketFilter(get("market")) ?? "",
  };
}

/** The address key for the pager's Show choice. */
export const PAGE_SIZE_KEY = "size";

/** `size`: one of Show's sizes, written exactly; anything else, or none, reads as 25. */
export function parseConversionPageSize(params: URLSearchParams): number {
  const raw = params.get(PAGE_SIZE_KEY);
  return (
    PAGE_SIZE_OPTIONS.find((size) => String(size) === raw) ?? DEFAULT_PAGE_SIZE
  );
}

/** The `size` to write: none for the default 25 or a size Show does not offer. */
export function conversionPageSizeParam(size: number): number | null {
  return size !== DEFAULT_PAGE_SIZE && PAGE_SIZE_OPTIONS.includes(size)
    ? size
    : null;
}

/**
 * The address for these filters, so a Country or Status view is linkable and
 * survives a refresh (#1890). Keeps the tab and the Show size when it is not
 * 25, and leaves out what is not set; the parts are in name order, so one
 * view has one address. The search and "Search by" are never written: a
 * member's User ID or a partner's order ID would reach browser history and
 * the admin host's request logs. A link that carries them (the global search)
 * is still read, by `filtersFromUrl`.
 */
export function conversionListHref(
  tab: string | null,
  filters: ConversionFilters,
  pageSize: number = DEFAULT_PAGE_SIZE,
): string {
  const params = new URLSearchParams();
  if (filters.market) params.set("market", filters.market);
  const size = conversionPageSizeParam(pageSize);
  if (size !== null) params.set(PAGE_SIZE_KEY, String(size));
  if (filters.status) params.set("status", filters.status);
  if (tab) params.set("tab", tab);
  params.sort();
  const query = params.toString();
  return query ? `/conversion?${query}` : "/conversion";
}

/** Two addresses with the same path and the same parts, in any order. */
export function sameAddress(a: string, b: string): boolean {
  const split = (href: string) => {
    const [path, query = ""] = href.split("?");
    const params = new URLSearchParams(query);
    params.sort();
    return `${path}?${params.toString()}`;
  };
  return split(a) === split(b);
}

/** The export takes the list's filters, without page and limit (#4364). */
export function exportQuery(
  filters: ConversionFilters,
): AdminV2ConversionExportQuery {
  const query: AdminV2ConversionExportQuery = {};
  if (filters.search) {
    query.search = filters.search;
    query.key = filters.key;
  }
  if (filters.status) query.status = filters.status;
  if (filters.market) query.market = filters.market;
  return query;
}

/**
 * The counts take every list filter except the status their frames set, so
 * pressing a frame never zeroes the other two (#4361).
 */
export function summaryQuery(filters: ConversionFilters): AdminV2SummaryQuery {
  const query: Record<string, string> = {};
  if (filters.search) {
    query.search = filters.search;
    query.key = filters.key;
  }
  if (filters.market) query.market = filters.market;
  return query;
}

/**
 * `conversions-<yyyy-mm-dd>.csv`, the name the API's export sends, dated by
 * the Bangkok day: an export at 01:30 in Bangkok is that day's, not the UTC
 * day before.
 */
export function exportFileName(now: Date): string {
  return `conversions-${bangkokDayKey(now) ?? "undated"}.csv`;
}

/* ---------- Read again ---------- */

/**
 * A "Read again from the partner" that worked: when the partner's copy was
 * pulled (`at`, epoch ms), and the conversion as read back after it (`row`),
 * or why that read failed (`reason`).
 */
export type Reread = {
  at: number;
  row: ConversionRow | null;
  reason: string | null;
};

/**
 * The copy of the open conversion the panel shows, and why it may be out of
 * date. The list's copy, unless this conversion was read again after that
 * list loaded (a list reload that fails keeps its older rows): then the copy
 * read back. When reading it back failed and no list since has the row, the
 * panel keeps the newest copy it has and says it may be out of date.
 */
export function panelCopy(
  opened: ConversionRow,
  list: { rows: readonly ConversionRow[]; loadedAt: number },
  reread: Reread | undefined,
): { row: ConversionRow; stale: string | null } {
  const listed = list.rows.find(
    (row) => row.conversion_id === opened.conversion_id,
  );
  if (listed && (!reread || list.loadedAt >= reread.at)) {
    return { row: listed, stale: null };
  }
  if (reread?.row) return { row: reread.row, stale: null };
  return { row: listed ?? opened, stale: reread?.reason ?? null };
}

/* ---------- Server gates ---------- */

/**
 * The three status counts (#4361) read `GET /admin/conversion-all/summary`
 * (#5290) on the mock and on a real API alike. Should they prove wrong on
 * preview, making this false again greys them "Waiting on the server" (#5291).
 */
export function conversionCountsReady(): boolean {
  return true;
}

/**
 * The CSV export (#4364) reads `GET /admin/conversion-all/export` (BE-23,
 * #5213) on the mock and on a real API alike. Should it prove wrong on
 * preview, making this false again greys Export "Waiting on the server", and
 * the page then never calls it.
 */
export function conversionExportReady(): boolean {
  return true;
}

/* ---------- Who may act ---------- */

/**
 * "Read again from the partner" (`PATCH /admin/update-conversion/:id`) is
 * `approver` + conversion:manage on the API. It re-pulls the row from the
 * partner; it never sets a status.
 */
export function canReadAgainFromPartner(
  apiRole: unknown,
  can: (permission: Permission) => boolean,
): boolean {
  return (
    meetsApiRoleFloor(apiRole, "approver", () => can("conversion:manage")) &&
    can("conversion:manage")
  );
}

/** The export is `support` and up on the API (#4364). */
export function canExportConversions(apiRole: unknown): boolean {
  return meetsApiRoleFloor(apiRole, "support");
}

/* ---------- Row words ---------- */

export type ConversionStatusPill =
  | { kind: "named"; status: StatusName }
  | { kind: "free"; label: string; tone: StatusTone };

const OVERRIDE_TONE: Record<ConversionStatusOverride["tone"], StatusTone> = {
  positive: "positive",
  pending: "info",
  negative: "danger",
};

/**
 * The status in words. The API's marks come first (#3107: "Taken back", the
 * waiting label); a legacy `paid` reads as Approved; a quarantine reads Held
 * (it is released on Held conversions). Nothing is invented for a blank.
 */
export function conversionStatusPill(row: ConversionRow): ConversionStatusPill {
  const override = conversionStatusOverride(row);
  if (override) {
    return {
      kind: "free",
      label: override.label,
      tone: OVERRIDE_TONE[override.tone],
    };
  }
  return storedStatusPill(row.conversion_status);
}

/**
 * A stored status in this page's words, with no API mark read. Find linked
 * records words its partner records with it too (#5214).
 */
export function storedStatusPill(stored: unknown): ConversionStatusPill {
  const status = canonicalConversionStatus(stored);
  switch (status) {
    case "approved":
      return { kind: "named", status: "Approved" };
    case "pending":
      return { kind: "named", status: "Pending" };
    case "rejected":
      return { kind: "named", status: "Rejected" };
    case "quarantined":
      return { kind: "free", label: "Held", tone: "review" };
    // #5456: Involve's word for a travel booking whose stay has not happened
    // yet. Open money, counted with pending on the dashboard.
    case "yet to consume":
      return { kind: "free", label: "Waiting for the stay", tone: "neutral" };
    case "":
      return { kind: "free", label: EMPTY_VALUE, tone: "neutral" };
    default: {
      const words = status.replace(/_/g, " ");
      return {
        kind: "free",
        label: words.charAt(0).toUpperCase() + words.slice(1),
        tone: "neutral",
      };
    }
  }
}

const USER_ID_PREFIX = /^user_id:/i;

/**
 * The member's bare User ID. Optimise rows store `user_id:<id>` in `aff_sub1`
 * (optimise.mappers.ts); the prefix is not part of the ID. Never invented.
 */
export function conversionMemberId(row: ConversionRow): string | null {
  const stored =
    typeof row.aff_sub1 === "string"
      ? row.aff_sub1.trim().replace(USER_ID_PREFIX, "").trim()
      : "";
  if (stored) return stored;
  const joined = row.user?._id;
  return typeof joined === "string" && joined.trim() ? joined.trim() : null;
}

/** The member's name is the username (D3, #4348): from #3667's `memberName`, else a joined user. */
export function conversionMemberName(row: ConversionRow): string | null {
  const fromServer = row.memberName?.displayName?.trim();
  if (fromServer) return fromServer;
  const username = row.user?.username;
  return typeof username === "string" && username.trim()
    ? username.trim()
    : null;
}

const ORDER_FIELDS = ["adv_sub1", "adv_sub2", "adv_sub3", "adv_sub4"] as const;

function text(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

/** The partner's order IDs that are set, named as "Search by" names them. */
export function conversionOrderIds(
  row: ConversionRow,
): { label: string; value: string }[] {
  return ORDER_FIELDS.flatMap((field, index) => {
    const value = text(row[field]);
    return value ? [{ label: `Order ID ${index + 1}`, value }] : [];
  });
}

export function conversionFirstOrderId(row: ConversionRow): string | null {
  return conversionOrderIds(row)[0]?.value ?? null;
}

/** The partner's category (`adv_sub5`), or null. */
export function conversionCategory(row: ConversionRow): string | null {
  return text(row.adv_sub5) || null;
}

/** The order's own currency; a row with none reads as today's list reads it. */
export function conversionCurrency(row: ConversionRow): string {
  return text(row.currency).toUpperCase() || "USD";
}

const DECIMAL = /^-?\d+(?:\.\d+)?$/;

/** `1,290.00 THB`: cut to 2 decimals, never rounded; unreadable is "—". */
export function conversionMoney(amount: unknown, currency: string): string {
  let value = Number.NaN;
  if (typeof amount === "number") value = amount;
  else if (typeof amount === "string" && DECIMAL.test(amount.trim())) {
    value = Number(amount.trim());
  }
  if (!Number.isFinite(value)) return EMPTY_VALUE;
  return formatMoney(cutMoney2(value), currency);
}

/**
 * The amount in the currency the partner reported, for a second line under
 * the list's amount (founder, 2 Nov 2026: Vietnam and Philippines rows). Only
 * a row ingest converted to USD carries it: #1953's FX receipt
 * (`original_currency`, `original_sale_amount`, `original_payout`), which the
 * list route projects and the classic list's View shows. THB and USD rows take
 * the ledger path and have none, so they get no line. Cut to 2 decimals, never
 * rounded. Null when the row has no receipt for this amount, or when the
 * receipt's currency is the row's own (the line would repeat the one above).
 */
export function conversionOriginalMoney(
  row: ConversionRow,
  amount: "sale" | "commission",
): string | null {
  const currency = text(row.original_currency).toUpperCase();
  if (!currency || currency === conversionCurrency(row)) return null;
  const money = conversionMoney(
    amount === "sale" ? row.original_sale_amount : row.original_payout,
    currency,
  );
  return money === EMPTY_VALUE ? null : `Original: ${money}`;
}

/** Where a held conversion is released (redesign page 17, #4202). */
export const HELD_CONVERSIONS_HREF = "/conversion/held";

/** Where a held untagged Involve order gets a member (Unclaimed, #3108). */
export const UNCLAIMED_CONVERSIONS_HREF = "/conversion/unclaimed";

/** The hold Unclaimed lists: the API's `UNATTRIBUTED_LINK_REASON`. */
const UNATTRIBUTED_LINK_REASON = "unattributed_manual_link";

/** A Held row's way to the page where its hold is worked. */
export type ConversionHoldLink = { href: string; label: string };

/**
 * Where a Held row is worked, or null when no page lists it. The list never
 * releases or attaches anything itself (founder, 2 Nov 2026: a Held row links
 * to Held conversions).
 *
 * The link goes only to a page that lists the row (review round 1, M1), so it
 * matches each page's own query exactly, as the classic Release button does:
 * - Held conversions lists `quarantined` rows held for a releasable reason
 *   (`listHeldConversions`, `RELEASABLE_QUARANTINE_REASONS`).
 * - Unclaimed lists `quarantined` rows held as `unattributed_manual_link`
 *   (`listUnclaimedConversions`), where Attach member gives one a member.
 *
 * Every other hold (a forged reward name, an amount out of range, a
 * compensated order and the rest) guards a different threat and is on
 * neither page, so it gets the Held pill alone. A row the API marks shows its
 * mark, not Held, and gets no link either.
 */
export function conversionHoldLink(
  row: ConversionRow,
): ConversionHoldLink | null {
  if (conversionStatusOverride(row) !== null) return null;
  if (row.conversion_status !== "quarantined") return null;
  if (isReleasableQuarantineReason(row.flag_reason)) {
    return { href: HELD_CONVERSIONS_HREF, label: "Open Held conversions" };
  }
  if (row.flag_reason === UNATTRIBUTED_LINK_REASON) {
    return { href: UNCLAIMED_CONVERSIONS_HREF, label: "Open Unclaimed" };
  }
  return null;
}

const PARTNER_LABELS: Record<string, string> = {
  involve: "Involve Asia",
  accesstrade: "AccessTrade",
  optimise: "Optimise",
  impact: "Impact",
};

/** The partner that reported the order, from the row's `source`; null when the row has none. */
export function conversionPartner(row: ConversionRow): string | null {
  const source = text(row.source).toLowerCase();
  if (!source) return null;
  return PARTNER_LABELS[source] ?? source;
}

/** The order's country from the row's market; null when the row has none. */
export function conversionCountry(row: ConversionRow): string | null {
  const code = parseMarketFilter(row.market);
  return code ? marketDisplayName(code) : null;
}
