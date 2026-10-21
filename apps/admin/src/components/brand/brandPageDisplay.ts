import { cutMoney2 } from "@gogocash/contracts";
import type { BrandListRow, ProgrammeState } from "@/types/brandPages";

type AdminCountrySet = "all" | readonly string[];

const COUNTRY_TABS = [
  { code: "TH", label: "TH", name: "Thailand" },
  { code: "SG", label: "SG", name: "Singapore" },
  { code: "MY", label: "MY", name: "Malaysia" },
  { code: "ID", label: "ID", name: "Indonesia" },
  { code: "PH", label: "PH", name: "Philippines" },
  { code: "VN", label: "VN", name: "Vietnam" },
  { code: "GLOBAL", label: "Global", name: "Global" },
] as const;

export type BrandCountryTab = (typeof COUNTRY_TABS)[number];

/**
 * The country tabs an admin may open. Worldwide brands (Global) are HQ-level,
 * so a country- or region-scoped admin sees only their own countries.
 */
export function brandCountryTabs(
  countrySet: AdminCountrySet,
): BrandCountryTab[] {
  if (countrySet === "all") return [...COUNTRY_TABS];
  return COUNTRY_TABS.filter(
    (tab) => tab.code !== "GLOBAL" && countrySet.includes(tab.code),
  );
}

/** The brand page's own tab that shows every link of the brand. */
export const ALL_TAB = "ALL";

export function countryLabel(code: string): string {
  if (code === ALL_TAB) return "All countries";
  return COUNTRY_TABS.find((t) => t.code === code)?.name ?? code;
}

/** A brand page opens on the country you came from; Global has no page tab. */
export function brandPageHref(row: BrandListRow, country: string): string {
  if (row.kind === "brand" && row.brand_id) {
    const tab = country === "GLOBAL" ? ALL_TAB : country;
    return `/brands/brand/${row.brand_id}/${tab}`;
  }
  return `/brands/${row.offer_id}`;
}

/** #3106: a shown rate is cut to 2 decimals, never rounded. */
export function formatRate(value: number | null | undefined): string {
  return typeof value === "number" && Number.isFinite(value)
    ? `${cutMoney2(value).toFixed(2)}%`
    : "—";
}

const STATE_LABELS: Record<ProgrammeState, string> = {
  live: "Live",
  inactive: "Inactive",
  hidden_by_partner: "Hidden by partner",
  pending_review: "Waiting for review",
  rejected: "Rejected",
  cashback_not_allowed: "Cashback not allowed",
};

export function programmeStateLabel(state: ProgrammeState): string {
  return STATE_LABELS[state];
}

const PARTNER_LABELS: Record<string, string> = {
  involve: "Involve Asia",
  accesstrade: "AccessTrade",
  optimise: "Optimise",
  impact: "Impact",
  manual: "Manual link",
};

/** Same names the brand page API uses for partners. */
export function partnerLabel(source: string | null | undefined): string {
  const key = (source ?? "").trim().toLowerCase();
  if (!key) return PARTNER_LABELS.manual;
  return PARTNER_LABELS[key] ?? (source ?? "").trim();
}
