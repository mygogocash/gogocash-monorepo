/**
 * Words and request shapes for the GoGoPass page (#4214). Pure: no React, no
 * requests. The page shows every number as the API sends it.
 */
import {
  ADMIN_V2_GOGOPASS_DEFAULT_LIMIT,
  ADMIN_V2_GOGOPASS_MEMBER_STATUSES,
  type AdminV2GoGoPassBenefits,
  type AdminV2GoGoPassMemberResponse,
  type AdminV2GoGoPassMemberStatus,
  type AdminV2GoGoPassMembersQuery,
} from "@gogocash/contracts";

import type { AdminFeatureKey, AdminFeatureStatus } from "@/types/adminModules";

import { formatDateTimeLine, formatMoney } from "../format";
import type { FilterBarOption } from "../ui/FilterBar";
import type { StatusTone } from "../ui/statusTones";

/** The feature-status key (#4362). Not in `AdminFeatureKey` yet, so cast as FloatingWidgetPage does. */
const GOGOPASS_FEATURE = "gogopass" as AdminFeatureKey;

/** React Query keys for the three GoGoPass reads. */
export const GOGOPASS_QUERY_ROOT = ["admin", "gogopass"] as const;

/** The server's label for the switch, used when an older API does not report the key. */
const GOGOPASS_SWITCH_LABEL = "GoGoPass purchases";

/** The pager asks for 20 rows a page; the admin cannot change it. */
export const GOGOPASS_PAGE_SIZE = ADMIN_V2_GOGOPASS_DEFAULT_LIMIT;

export type GoGoPassStatusFilter = "" | AdminV2GoGoPassMemberStatus;

/** A kit pill by its words, or free words with a tone the kit does not name. */
export type GoGoPassStatusPill =
  | { status: "Active" | "Expired" | "Payment failed" }
  | { label: string; tone: StatusTone };

const STATUS_PILL: Record<AdminV2GoGoPassMemberStatus, GoGoPassStatusPill> = {
  active: { status: "Active" },
  expired: { status: "Expired" },
  billing_issue: { status: "Payment failed" },
  // A cancelled member keeps the benefits to the period end: neutral, not danger.
  cancelled: { label: "Cancelled", tone: "neutral" },
  grace_period: { label: "Grace period", tone: "warning" },
};

const UNKNOWN_PILL: GoGoPassStatusPill = { label: "Unknown", tone: "neutral" };

function isMemberStatus(value: string): value is AdminV2GoGoPassMemberStatus {
  return (ADMIN_V2_GOGOPASS_MEMBER_STATUSES as readonly string[]).includes(
    value,
  );
}

export function gogopassStatusPill(status: string): GoGoPassStatusPill {
  return isMemberStatus(status) ? STATUS_PILL[status] : UNKNOWN_PILL;
}

export function gogopassStatusWords(status: string): string {
  const pill = gogopassStatusPill(status);
  return "status" in pill ? pill.status : pill.label;
}

/** The contract comment's words; the rest follow page 3's `STORE_LABEL`. */
const STORE_WORDS = new Map<string, string>([
  ["app_store", "App Store"],
  ["mac_app_store", "App Store"],
  ["play_store", "Google Play"],
  ["stripe", "Stripe"],
  ["rc_billing", "Web"],
  ["amazon", "Amazon"],
  ["promotional", "Promotional"],
  ["unknown", "Unknown"],
]);

export function gogopassStoreWords(store: string): string {
  return STORE_WORDS.get(store) ?? "Unknown";
}

/** The Status filter: All statuses first, then the contract's order. */
export const GOGOPASS_STATUS_OPTIONS: readonly FilterBarOption[] = [
  { value: "", label: "All statuses" },
  ...ADMIN_V2_GOGOPASS_MEMBER_STATUSES.map((status) => ({
    value: status,
    label: gogopassStatusWords(status),
  })),
];

export function parseStatusFilter(value: string): GoGoPassStatusFilter {
  return isMemberStatus(value) ? value : "";
}

export type GoGoPassSwitch =
  | { state: "loading" }
  | { state: "error" }
  | { state: "off"; label: string }
  | { state: "on" };

/**
 * Board 1C decides on the switch read alone. Only `enabled: true` turns the
 * page on: a key that is off or missing (an older API) is off. This is not
 * `featureReportedOff`, which answers null for a missing key.
 */
export function gogopassSwitch(input: {
  isPending: boolean;
  isError: boolean;
  data?: readonly AdminFeatureStatus[];
}): GoGoPassSwitch {
  if (input.data === undefined) {
    if (input.isError) return { state: "error" };
    return { state: "loading" };
  }
  const row = input.data.find((feature) => feature.key === GOGOPASS_FEATURE);
  if (row?.enabled === true) return { state: "on" };
  return { state: "off", label: row?.label.trim() || GOGOPASS_SWITCH_LABEL };
}

/** `q` trimmed and left out when empty; `status` left out for All statuses. */
export function gogopassMembersQuery(input: {
  search: string;
  status: GoGoPassStatusFilter;
  page: number;
}): AdminV2GoGoPassMembersQuery {
  const q = input.search.trim();
  return {
    ...(q ? { q } : {}),
    ...(input.status ? { status: input.status } : {}),
    page: input.page,
    limit: GOGOPASS_PAGE_SIZE,
  };
}

export function gogopassRenewsWords(
  member: Pick<AdminV2GoGoPassMemberResponse, "renewalsRecorded" | "renewsAt">,
): string {
  if (!member.renewalsRecorded) return "Not recorded yet";
  return member.renewsAt
    ? formatDateTimeLine(member.renewsAt)
    : "Will not renew";
}

export function gogopassBenefitLines(benefits: AdminV2GoGoPassBenefits): {
  quest: string;
  withdrawals: string;
} {
  const count = benefits.freeWithdrawalsPerMonth;
  const cap = formatMoney(
    benefits.waiverCap.amount,
    benefits.waiverCap.currency,
  );
  return {
    quest: `${benefits.questBoostPercent}% more Quest points`,
    withdrawals:
      count === 1
        ? `1 free withdrawal a month, up to ${cap}`
        : `${count} free withdrawals a month, up to ${cap} each`,
  };
}

/** A 404 on a GoGoPass read means its route is not live yet (#4209), not "none". */
export function isRouteNotLive(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    (error as { status?: unknown }).status === 404
  );
}

/** The member's username, or null when the account has none (D3). */
export function gogopassMemberName(member: {
  memberName: { displayName: string | null };
}): string | null {
  return member.memberName.displayName?.trim() || null;
}
