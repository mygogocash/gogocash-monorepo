import type {
  AttachAffiliateIntegrationInput,
  CanonicalBrand,
} from "@/lib/api";
import {
  ADMIN_V2_FIND_CAMPAIGN_PARTNERS,
  type AdminV2FindCampaignFound,
  type AdminV2FindCampaignPartner,
} from "@gogocash/contracts";

/** List filter labels (board 1A segmented control). */
export const NO_OFFER_FILTERS = ["No program yet", "All brands"] as const;
export type NoOfferFilter = (typeof NO_OFFER_FILTERS)[number];

export const LINK_PARTNERS = ADMIN_V2_FIND_CAMPAIGN_PARTNERS;
export type LinkPartner = AdminV2FindCampaignPartner;

export const LINK_PARTNER_LABELS: Record<LinkPartner, string> = {
  involve: "Involve Asia",
  accesstrade: "Accesstrade",
  optimise: "Optimise",
  impact: "Impact",
};

/** Country routes the attach API accepts today (classic AttachTrackingUrlPanel). */
export const LINK_COUNTRIES = [
  "Thailand",
  "Indonesia",
  "Vietnam",
  "Philippines",
  "Laos",
  "Malaysia",
  "Singapore",
] as const;
export type LinkCountry = (typeof LINK_COUNTRIES)[number];

const ISO_TO_COUNTRY: Record<string, LinkCountry> = {
  TH: "Thailand",
  ID: "Indonesia",
  VN: "Vietnam",
  PH: "Philippines",
  LA: "Laos",
  MY: "Malaysia",
  SG: "Singapore",
};

export type NoOfferListRow = {
  id: string;
  name: string;
  letter: string;
  country: string;
  shopAddress: string;
  offerCount: number;
};

/** One list row for the No-offer brands table. */
export function buildNoOfferRow(brand: CanonicalBrand): NoOfferListRow {
  const name = brand.brand_name?.trim() || "Untitled brand";
  const letter = name.slice(0, 1).toUpperCase() || "?";
  const shop = brand.shop_slug?.trim();
  return {
    id: brand._id,
    name,
    letter,
    country: brand.default_country?.trim() || "—",
    shopAddress: shop ? `/shop/${shop}` : "No shop page yet",
    offerCount: brand.variants?.length ?? 0,
  };
}

export function withoutOfferParam(filter: NoOfferFilter): true | undefined {
  return filter === "No program yet" ? true : undefined;
}

export function isSuperAdminRole(apiRole: string | undefined | null): boolean {
  return apiRole === "superadmin" || apiRole === "super_admin";
}

/** Pick a country route from the brand default or a Find answer. */
export function defaultLinkCountry(
  brandCountry?: string | null,
  foundCountries?: readonly string[],
): LinkCountry {
  const fromBrand = LINK_COUNTRIES.find((c) => c === brandCountry);
  if (fromBrand) return fromBrand;
  for (const raw of foundCountries ?? []) {
    const trimmed = raw.trim();
    const byName = LINK_COUNTRIES.find(
      (c) => c.toLowerCase() === trimmed.toLowerCase(),
    );
    if (byName) return byName;
    const byIso = ISO_TO_COUNTRY[trimmed.toUpperCase()];
    if (byIso) return byIso;
  }
  return "Thailand";
}

/** Lines on the green found-program card (board 1B). */
export function foundProgramLines(
  found: AdminV2FindCampaignFound,
  partner: LinkPartner,
): { label: string; value: string }[] {
  return [
    { label: "Name", value: found.name || "—" },
    { label: "Partner", value: LINK_PARTNER_LABELS[partner] },
    { label: "Offer ID", value: found.campaign_id || "—" },
    {
      label: "Countries",
      value: found.countries.length > 0 ? found.countries.join(", ") : "—",
    },
    {
      label: "Approved",
      value: found.approved === null ? "—" : found.approved ? "Yes" : "No",
    },
    { label: "Max rate", value: found.rate?.trim() || "—" },
  ];
}

/**
 * Body for `POST /brand/:id/integrations` from a pasted link (and optional
 * Find). Impact paste stays `source: impact`; other partners stay `manual`
 * with a display network id — same as classic AttachTrackingUrlPanel.
 */
export function attachBodyFromPaste(input: {
  partner: LinkPartner;
  trackingLink: string;
  country: LinkCountry;
  priority?: number;
}): AttachAffiliateIntegrationInput {
  const pasteSource = input.partner === "impact" ? "impact" : "manual";
  return {
    source: pasteSource,
    sync_mode: "manual",
    tracking_link: input.trackingLink.trim(),
    affiliate_network_id:
      input.partner === "involve" ? "involve_asia" : input.partner,
    countries: [input.country],
    priority: input.priority ?? 100,
    route_enabled: true,
  };
}

export function listSubtitle(total: number, filter: NoOfferFilter): string {
  if (filter === "No program yet") {
    if (total === 0) return "Every brand already has a program.";
    return `${total.toLocaleString("en-US")} ${
      total === 1 ? "brand" : "brands"
    } with no program yet`;
  }
  return `${total.toLocaleString("en-US")} ${total === 1 ? "brand" : "brands"}`;
}
