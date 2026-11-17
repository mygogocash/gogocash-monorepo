/**
 * Platform activity (redesign tab 11, #3959): pure labels, day groups and
 * change lines. The page draws against `AdminV2ActivityEvent` (`changes[]`).
 */
import type {
  AdminV2ActivityActorType,
  AdminV2ActivityChange,
  AdminV2ActivityEvent,
  AdminV2ActivityValue,
} from "@gogocash/contracts";

import { BANGKOK_UTC_OFFSET_MS } from "@gogocash/contracts";

import { EMPTY_VALUE, formatBangkokTime } from "../format";

export type ActivityArea =
  | "Money"
  | "Members"
  | "Brands"
  | "Admin access"
  | "Legal"
  | "Settings"
  | "Other";

export type ActivityTab = "changes" | "personal";

/** Actor chip on each row: Admin, Member or System. */
export function actorKindLabel(type: AdminV2ActivityActorType): string {
  switch (type) {
    case "admin":
      return "Admin";
    case "customer":
      return "Member";
    case "system":
      return "System";
    default: {
      const _exhaustive: never = type;
      return _exhaustive;
    }
  }
}

const ACTION_LABELS: Record<string, string> = {
  "fee.rate_updated": "Fee rate changed",
  "withdraw.status_changed": "Withdrawal status changed",
  "withdraw.approved": "Withdrawal approved",
  "withdraw.created": "Withdrawal created",
  "withdraw.marked_paid": "Withdrawal marked paid",
  "withdraw.slip_updated": "Withdrawal slip updated",
  "flash_sale.updated": "Flash sale moved",
  "rejection_reason.note_mapped": "Rejection note mapped",
  "category.created": "Category created",
  "top_brands.saved": "Top brands saved",
  "brand.grouping.applied": "Brands linked to a group",
  "brand.grouping.undone": "Brand group undone",
  "member.activity_viewed": "Viewed a member's activity",
  "member.billing_viewed": "Viewed a member's billing",
  "member.sign_ins_viewed": "Viewed a member's sign-ins",
  "member.messages_viewed": "Viewed a member's messages",
  "member.lookup_viewed": "Looked up a member",
  "gogopass.members_viewed": "Viewed GoGoPass members",
  "gogopass.member_viewed": "Viewed a member's GoGoPass",
  "user.list_viewed": "Viewed the member list",
  "user.balance_viewed": "Viewed a member balance",
  "withdraw.list_viewed": "Viewed withdrawals",
  "withdraw.user_summary_viewed": "Viewed a member's withdrawals",
  "activity.exported": "Exported Platform activity",
  "admin_role.changed": "Admin role changed",
  "admin_user.created": "Admin user created",
  "admin_user.updated": "Admin user updated",
  "admin_user.deleted": "Admin user deleted",
  "admin_user.invited": "Admin user invited",
  "wallet.frozen": "Wallet frozen",
  "wallet.unfrozen": "Wallet unfrozen",
  "wallet.adjusted": "Wallet adjusted",
  "market_availability.launch_changed": "Market launch changed",
  "market_availability.withdrawals_changed": "Market withdrawals changed",
  "market_availability.hold_reason_changed": "Market hold reason changed",
  "search_featured_term.created": "Featured search term added",
  "search_featured_term.updated": "Featured search term updated",
  "search_featured_term.deleted": "Featured search term deleted",
  "search_featured_term.reordered": "Featured search terms reordered",
  "search_blacklist.created": "Search blacklist term added",
  "search_blacklist.deleted": "Search blacklist term deleted",
  "search_blacklist.imported": "Search blacklist imported",
  "search_rule.created": "Search rule created",
  "search_rule.updated": "Search rule updated",
  "search_rule.deleted": "Search rule deleted",
  "banner.home.updated": "Home banners updated",
  "banner.page.updated": "Page banners updated",
  "app_open_popups.replaced": "Pop-ups replaced",
  "category.updated": "Category updated",
  "discover_item.added": "Discover item added",
  "discover_item.updated": "Discover item updated",
  "discover_item.deleted": "Discover item deleted",
  "discover_item.reordered": "Discover items reordered",
  "quest.created": "Quest created",
  "quest.updated": "Quest updated",
  // #4367: written by MembershipService (the delete only when no member is on the tier).
  "membership_tier.created": "Membership tier created",
  "membership_tier.updated": "Membership tier updated",
  "membership_tier.deleted": "Membership tier deleted",
  // Every Referral programme save, page 44's Pause and Resume included; a
  // hold's reason shows as its `hold_reason` change line (#3960).
  "referral_programme.updated": "Referral programme updated",
};

/** Plain name for a raw action code; falls back to the summary or the code. */
export function actionLabel(action: string, summary?: string): string {
  return ACTION_LABELS[action] ?? (summary?.trim() || action);
}

const AREA_BY_PREFIX: { prefix: string; area: ActivityArea }[] = [
  { prefix: "withdraw.", area: "Money" },
  { prefix: "fee.", area: "Money" },
  { prefix: "wallet.", area: "Money" },
  { prefix: "referral", area: "Money" },
  { prefix: "mycashback.", area: "Money" },
  // #5211: page 22's month Apply and IDs box, and partner refresh.
  { prefix: "conversion.partner_refresh", area: "Money" },
  { prefix: "member.", area: "Members" },
  { prefix: "user.", area: "Members" },
  { prefix: "usermycashback.", area: "Members" },
  { prefix: "credit_score.", area: "Members" },
  { prefix: "membership_tier.", area: "Members" },
  { prefix: "brand.", area: "Brands" },
  { prefix: "top_brands.", area: "Brands" },
  { prefix: "flash_sale.", area: "Brands" },
  { prefix: "category.", area: "Brands" },
  { prefix: "offer.", area: "Brands" },
  { prefix: "banner.", area: "Brands" },
  { prefix: "app_open_popups.", area: "Brands" },
  { prefix: "discover_item.", area: "Brands" },
  { prefix: "search_", area: "Brands" },
  { prefix: "quest.", area: "Brands" },
  { prefix: "admin_", area: "Admin access" },
  { prefix: "activity.", area: "Admin access" },
  { prefix: "universal_search.", area: "Admin access" },
  { prefix: "support_inbox.", area: "Admin access" },
  { prefix: "notification.", area: "Admin access" },
  { prefix: "tracking_link.", area: "Admin access" },
  { prefix: "legal.", area: "Legal" },
  { prefix: "rejection_reason.", area: "Settings" },
  { prefix: "market.", area: "Settings" },
  { prefix: "market_availability.", area: "Settings" },
  { prefix: "feature.", area: "Settings" },
];

export function actionArea(action: string): ActivityArea {
  for (const { prefix, area } of AREA_BY_PREFIX) {
    if (action.startsWith(prefix)) return area;
  }
  return "Other";
}

/** Action filter options grouped by area for the redesign filter. */
export const ACTIVITY_ACTION_FILTERS: ReadonlyArray<{
  area: ActivityArea;
  action: string;
  label: string;
}> = [
  {
    area: "Money",
    action: "withdraw.status_changed",
    label: "Withdrawal status changed",
  },
  { area: "Money", action: "withdraw.approved", label: "Withdrawal approved" },
  { area: "Money", action: "fee.rate_updated", label: "Fee rate changed" },
  { area: "Money", action: "wallet.frozen", label: "Wallet frozen" },
  { area: "Money", action: "wallet.unfrozen", label: "Wallet unfrozen" },
  // #5211: each run writes a start entry and a finish entry. No row label in
  // ACTION_LABELS, so a row and its panel keep the entry's own summary (the
  // month or the IDs, and the outcome).
  {
    area: "Money",
    action: "conversion.partner_refresh",
    label: "Refresh from partner",
  },
  {
    area: "Members",
    action: "member.activity_viewed",
    label: "Viewed a member's activity",
  },
  {
    area: "Members",
    action: "user.list_viewed",
    label: "Viewed the member list",
  },
  {
    area: "Members",
    action: "membership_tier.deleted",
    label: "Membership tier deleted",
  },
  { area: "Brands", action: "top_brands.saved", label: "Top brands saved" },
  {
    area: "Brands",
    action: "brand.grouping.applied",
    label: "Brands linked to a group",
  },
  { area: "Brands", action: "flash_sale.updated", label: "Flash sale moved" },
  { area: "Brands", action: "category.created", label: "Category created" },
  {
    area: "Admin access",
    action: "admin_role.changed",
    label: "Admin role changed",
  },
  {
    area: "Admin access",
    action: "activity.exported",
    label: "Exported Platform activity",
  },
  {
    area: "Settings",
    action: "rejection_reason.note_mapped",
    label: "Rejection note mapped",
  },
  {
    area: "Settings",
    action: "market_availability.launch_changed",
    label: "Market launch changed",
  },
  {
    area: "Settings",
    action: "market_availability.withdrawals_changed",
    label: "Market withdrawals changed",
  },
  {
    area: "Settings",
    action: "market_availability.hold_reason_changed",
    label: "Market hold reason changed",
  },
  {
    area: "Brands",
    action: "search_featured_term.created",
    label: "Featured search term added",
  },
  {
    area: "Brands",
    action: "search_blacklist.created",
    label: "Search blacklist term added",
  },
];

function formatValue(value: AdminV2ActivityValue, unit: string | null): string {
  if (value === null) return EMPTY_VALUE;
  const text =
    typeof value === "string"
      ? value
      : typeof value === "boolean"
        ? value
          ? "Yes"
          : "No"
        : String(value);
  return unit ? `${text} ${unit}` : text;
}

/** One "before → after" line for the opened-change panel. */
export function changeLine(change: AdminV2ActivityChange): string {
  const before = formatValue(change.before, change.before_unit);
  const after = formatValue(change.after, change.after_unit);
  const field = change.field?.trim();
  const country = change.country?.trim();
  const head = [field, country].filter(Boolean).join(" · ");
  const body = `${before} → ${after}`;
  return head ? `${head}: ${body}` : body;
}

/** Bangkok calendar day key (YYYY-MM-DD) for day-by-day grouping. */
export function bangkokDayKey(iso: string): string {
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return "unknown";
  const shifted = new Date(ms + 7 * 60 * 60 * 1000);
  return shifted.toISOString().slice(0, 10);
}

function dayHeading(dayKey: string): string {
  if (dayKey === "unknown") return "Unknown day";
  const [y, m, d] = dayKey.split("-").map(Number);
  if (!y || !m || !d) return dayKey;
  const date = new Date(Date.UTC(y, m - 1, d));
  // guard-ok: viewer-zone-date a label for a Bangkok day key, built at UTC midnight and read back in UTC.
  return new Intl.DateTimeFormat("en-GB", {
    weekday: "long",
    day: "numeric",
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  }).format(date);
}

export type ActivityDayGroup = {
  dayKey: string;
  heading: string;
  events: AdminV2ActivityEvent[];
};

/** Newest day first; events inside a day stay in the list's order (newest first). */
export function groupByDay(
  events: readonly AdminV2ActivityEvent[],
): ActivityDayGroup[] {
  const map = new Map<string, AdminV2ActivityEvent[]>();
  for (const event of events) {
    const key = bangkokDayKey(event.occurred_at);
    const list = map.get(key);
    if (list) list.push(event);
    else map.set(key, [event]);
  }
  return [...map.entries()].map(([dayKey, dayEvents]) => ({
    dayKey,
    heading: dayHeading(dayKey),
    events: dayEvents,
  }));
}

export function eventSentence(event: AdminV2ActivityEvent): string {
  return event.summary?.trim() || actionLabel(event.action);
}

/** `21:05` on the Bangkok clock: the day header above the row has the date. */
export function eventTimeLabel(event: AdminV2ActivityEvent): string {
  return formatBangkokTime(event.occurred_at);
}

export function isReadEvent(event: AdminV2ActivityEvent): boolean {
  return event.access_kind === "read";
}

/**
 * #5706 S17: "via browser agent" on a read the admin's in-page WebMCP agent
 * made (the API stores `via: "webmcp"`); null on a page's read, on a change,
 * and on any value this page does not know.
 */
export function viaLabel(event: AdminV2ActivityEvent): string | null {
  return event.via === "webmcp" ? "via browser agent" : null;
}

export function isTopBrandsSaved(event: AdminV2ActivityEvent): boolean {
  return event.action === "top_brands.saved";
}

export function isBrandGroupingApplied(event: AdminV2ActivityEvent): boolean {
  return event.action === "brand.grouping.applied";
}

export function isWithdrawalEvent(event: AdminV2ActivityEvent): boolean {
  return (
    event.entity_type === "withdraw" || event.action.startsWith("withdraw.")
  );
}

export function isApprovedWithdrawal(event: AdminV2ActivityEvent): boolean {
  if (!isWithdrawalEvent(event)) return false;
  if (event.action === "withdraw.approved") return true;
  const after = event.changes?.find((c) => c.field === null)?.after;
  const metaTo = event.metadata?.to;
  return after === "approved" || metaTo === "approved";
}

/** Member User ID for events that involve a member (entity user, or withdraw). */
export function memberUserIdFromEvent(
  event: AdminV2ActivityEvent,
  withdrawUserId?: string | null,
): string | null {
  if (withdrawUserId?.trim()) return withdrawUserId.trim();
  if (event.entity_type === "user" && event.entity_id?.trim()) {
    return event.entity_id.trim();
  }
  const fromMeta = event.metadata?.user_id;
  return typeof fromMeta === "string" && fromMeta.trim()
    ? fromMeta.trim()
    : null;
}

/**
 * #5536: what a `transaction.detail_viewed` entry says an admin opened, as
 * ID rows for the panel: the record it names as its entity (the conversion
 * or the withdrawal), then the people it names as its subjects. A
 * withdrawal's one person is its member. A buyer's conversion names the
 * member a claim gave it, its MyCashback account and the member who linked
 * that account, which the entry does not tell apart, so each is a numbered
 * person. Null for any other entry, and for one written before #5536, whose
 * entity is the member (the Member block shows it).
 */
export function openedRecordRows(
  event: AdminV2ActivityEvent,
): { label: string; id: string; copyLabel: string }[] | null {
  const id = event.entity_id?.trim();
  const kind =
    event.entity_type === "conversion" || event.entity_type === "withdrawal"
      ? event.entity_type
      : null;
  if (event.action !== "transaction.detail_viewed" || !kind || !id) {
    return null;
  }
  const subjects = event.metadata?.subject_ids;
  const people = (Array.isArray(subjects) ? subjects : []).filter(
    (person): person is string =>
      typeof person === "string" && person.trim() !== "",
  );
  const record = kind === "conversion" ? "Conversion" : "Withdrawal";
  const onlyMember = kind === "withdrawal" && people.length === 1;
  return [
    { label: `${record} ID`, id, copyLabel: `Copy ${kind} ID ${id}` },
    ...people.map((person, index) =>
      onlyMember
        ? {
            label: "Member User ID",
            id: person,
            copyLabel: `Copy member User ID ${person}`,
          }
        : {
            label: `Person ${index + 1}`,
            id: person,
            copyLabel: `Copy person ${index + 1} ID ${person}`,
          },
    ),
  ];
}

/**
 * `changes` is NEW on #3960. Absent means the live list has not shipped the
 * field yet — the panel greys that part with "Waiting on the server".
 */
export function changesStatus(
  event: AdminV2ActivityEvent,
): "ready" | "empty" | "waiting" {
  if (!("changes" in event) || event.changes === undefined) return "waiting";
  return event.changes.length === 0 ? "empty" : "ready";
}

export type TopBrandEntry = {
  offer_id: string;
  brand_id?: string;
  name: string;
};

function asBrandList(value: unknown): TopBrandEntry[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((row) => {
    if (!row || typeof row !== "object") return [];
    const offerId = (row as { offer_id?: unknown }).offer_id;
    const name = (row as { name?: unknown }).name;
    const brandId = (row as { brand_id?: unknown }).brand_id;
    if (typeof offerId !== "string" || typeof name !== "string") return [];
    return [
      {
        offer_id: offerId,
        name,
        ...(typeof brandId === "string" ? { brand_id: brandId } : {}),
      },
    ];
  });
}

/** Board 1H: the saved Top brands lists from the activity metadata. */
export function topBrandsFromEvent(event: AdminV2ActivityEvent): {
  desktop: TopBrandEntry[];
  mobile: TopBrandEntry[];
  previousDesktop: TopBrandEntry[];
  previousMobile: TopBrandEntry[];
} {
  const meta = event.metadata ?? {};
  return {
    desktop: asBrandList(meta.brands_desktop),
    mobile: asBrandList(meta.brands_mobile),
    previousDesktop: asBrandList(meta.previous_brands_desktop),
    previousMobile: asBrandList(meta.previous_brands_mobile),
  };
}

export type BrandGroupingMeta = {
  groupingId: string | null;
  country: string | null;
  offerIds: string[];
  brandCreated: boolean;
  brandName: string | null;
};

/** Board 1G: brands linked to a group, from `brand.grouping.applied` metadata. */
export function brandGroupingFromEvent(
  event: AdminV2ActivityEvent,
): BrandGroupingMeta {
  const meta = event.metadata ?? {};
  const offerIds = Array.isArray(meta.offer_ids)
    ? meta.offer_ids.filter((id): id is string => typeof id === "string")
    : [];
  const after = meta.brand_after;
  const brandName =
    after && typeof after === "object" && "name" in after
      ? String((after as { name: unknown }).name ?? "")
      : null;
  return {
    groupingId: typeof meta.grouping_id === "string" ? meta.grouping_id : null,
    country: typeof meta.country === "string" ? meta.country : null,
    offerIds,
    brandCreated: meta.brand_created === true,
    brandName: brandName?.trim() || null,
  };
}

const DAY_MS = 24 * 60 * 60 * 1000;

/** 00:00 Bangkok of a `YYYY-MM-DD` day as epoch ms, or null for no such day. */
function bangkokDayStartMs(day: string): number | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day);
  if (!match) return null;
  const [year, month, date] = match.slice(1).map(Number) as [
    number,
    number,
    number,
  ];
  const utcMidnight = Date.UTC(year, month - 1, date);
  const check = new Date(utcMidnight);
  if (
    check.getUTCFullYear() !== year ||
    check.getUTCMonth() !== month - 1 ||
    check.getUTCDate() !== date
  ) {
    return null;
  }
  return utcMidnight - BANGKOK_UTC_OFFSET_MS;
}

/**
 * The From / To days as the instants the API compares (#6547). The API reads
 * a bare `YYYY-MM-DD` as midnight UTC, 07:00 in Bangkok, so a picked day must
 * go as a full time: From is its first Bangkok moment, To its last, both days
 * included. An empty or impossible day sends nothing.
 */
export function activityRangeQuery(
  from: string,
  to: string,
): { from: string | undefined; to: string | undefined } {
  const start = bangkokDayStartMs(from);
  const end = bangkokDayStartMs(to);
  return {
    from: start === null ? undefined : new Date(start).toISOString(),
    to: end === null ? undefined : new Date(end + DAY_MS - 1).toISOString(),
  };
}
