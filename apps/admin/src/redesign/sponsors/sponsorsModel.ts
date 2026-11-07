/**
 * Sponsors redesign model (#4254 / tab 64).
 * Money: satang ints → THB cut to 2 decimals (never rounded).
 */

import type { StatusName } from "../ui/statusTones";
import type {
  SponsorAccountRow,
  SponsorCampaignRow,
  SponsorInvoiceRow,
  SponsoredMissionRow,
} from "@/lib/api/sponsorsApi";

export type SponsorsTabId =
  "sponsors" | "campaigns" | "missions" | "taps" | "invoices";

export const SPONSORS_TABS: readonly {
  id: SponsorsTabId;
  label: string;
}[] = [
  { id: "sponsors", label: "Sponsors" },
  { id: "campaigns", label: "Campaigns" },
  { id: "missions", label: "Missions" },
  { id: "taps", label: "Taps and sign-ups" },
  { id: "invoices", label: "Invoices" },
] as const;

export type CampaignStatusWord =
  | "Waiting for approval"
  | "Waiting for payment"
  | "Live"
  | "Closed"
  | "Reconciled";

export type MissionStatusWord =
  "Draft" | "Approved" | "Live" | "Paused" | "Ended";

export type AccountStatusWord = "Prospect" | "Active" | "Suspended" | "Closed";

/**
 * Satang → `1,290.00 THB`, cut to 2 decimals (never rounded).
 * Integer satang only; fractional satang is truncated first.
 */
export function formatSatangMoney(satang: number, currency = "THB"): string {
  if (!Number.isFinite(satang)) return "—";
  const negative = satang < 0;
  const abs = Math.trunc(Math.abs(satang));
  const whole = Math.trunc(abs / 100);
  const fraction = String(abs % 100).padStart(2, "0");
  const grouped = whole.toLocaleString("en-US");
  return `${negative ? "-" : ""}${grouped}.${fraction} ${currency}`;
}

/** THB typed text → satang (cut). Empty / invalid → null. */
export function thbToSatang(text: string): number | null {
  const trimmed = text.trim().replace(/,/g, "");
  if (!trimmed) return null;
  if (!/^-?\d+(?:\.\d+)?$/.test(trimmed)) return null;
  const negative = trimmed.startsWith("-");
  const [wholePart = "0", fracPart = ""] = trimmed.replace(/^-/, "").split(".");
  const whole = Number(wholePart);
  if (!Number.isFinite(whole)) return null;
  const frac = (fracPart + "00").slice(0, 2);
  const satang = whole * 100 + Number(frac);
  return negative ? -satang : satang;
}

export function parseSponsorsTab(
  raw: string | null | undefined,
): SponsorsTabId {
  switch (raw) {
    case "sponsors":
    case "campaigns":
    case "missions":
    case "taps":
    case "invoices":
      return raw;
    default:
      return "campaigns";
  }
}

export function sponsorsTabHref(tab: SponsorsTabId): string {
  return tab === "campaigns" ? "/sponsors" : `/sponsors?tab=${tab}`;
}

/** Sponsor display name — never the bare id. */
export function sponsorAccountName(row: SponsorAccountRow): string {
  const name =
    row.display_name?.trim() ||
    row.legal_name_th?.trim() ||
    row.legal_name?.trim() ||
    "";
  return name || "—";
}

export function campaignStatusWord(status: string): CampaignStatusWord {
  switch (status) {
    case "draft":
      return "Waiting for approval";
    case "pending_payment":
      return "Waiting for payment";
    case "paid":
    case "live":
      return "Live";
    case "closed":
      return "Closed";
    case "reconciled":
      return "Reconciled";
    default:
      return "Waiting for approval";
  }
}

export function campaignStatusPill(
  status: string,
):
  | StatusName
  | { label: string; tone: "neutral" | "info" | "warning" | "positive" } {
  const word = campaignStatusWord(status);
  if (
    word === "Waiting for approval" ||
    word === "Waiting for payment" ||
    word === "Live"
  ) {
    return word;
  }
  return { label: word, tone: "neutral" };
}

export function missionStatusWord(status: string): MissionStatusWord {
  switch (status) {
    case "draft":
      return "Draft";
    case "approved":
      return "Approved";
    case "live":
      return "Live";
    case "paused":
      return "Paused";
    case "ended":
      return "Ended";
    default:
      return "Draft";
  }
}

export function accountStatusWord(status: string): AccountStatusWord {
  switch (status) {
    case "prospect":
      return "Prospect";
    case "active":
      return "Active";
    case "suspended":
      return "Suspended";
    case "closed":
      return "Closed";
    default:
      return "Prospect";
  }
}

function skuLabel(sku: string): string {
  switch (sku) {
    case "spark":
      return "Spark";
    case "launch":
      return "Launch";
    default:
      return sku || "—";
  }
}

export function packageUnderMonth(
  month: string,
  sku: string,
): {
  month: string;
  packageLabel: string;
} {
  return { month: month || "—", packageLabel: skuLabel(sku) };
}

export function questDisplayName(
  questId: string,
  questNames: ReadonlyMap<string, string>,
): string {
  const named = questNames.get(questId)?.trim();
  return named || "—";
}

export function idString(value: unknown): string {
  if (typeof value === "string") return value;
  if (value && typeof value === "object" && "toString" in value) {
    return String(value);
  }
  return "";
}

/** CPA issued/paid mark-paid stays locked until #2466. */
export function isCpaInvoiceLocked(row: SponsorInvoiceRow): boolean {
  if (row.kind !== "cpa") return false;
  return row.status === "issued" || row.status === "paid";
}

export function missionTitle(row: SponsoredMissionRow): string {
  return row.title_th?.trim() || row.title_en?.trim() || "—";
}

export function canGoLive(row: SponsoredMissionRow): boolean {
  return (
    (row.status === "approved" || row.status === "paused") &&
    row.sponsored_badge_required !== false
  );
}

export function campaignAction(status: string): "approve" | "mark_paid" | null {
  if (status === "draft") return "approve";
  if (status === "pending_payment") return "mark_paid";
  return null;
}

export type SponsorDraft = {
  legal_name: string;
  tax_id: string;
  billing_email: string;
  partner_type: "ecom" | "saas";
};

export type CampaignDraft = {
  account_id: string;
  quest_id: string;
  month: string;
  sku: "spark" | "launch";
  slot_fee_thb: string;
  cpa_type: "fixed_thb" | "percent_gmv";
  cpa_value_thb: string;
  cpa_percent_bps: string;
  multiplier_cap: string;
  margin_worksheet_url: string;
};

export type MissionDraft = {
  campaign_id: string;
  title_th: string;
  title_en: string;
  cta_label_th: string;
  creative_url: string;
  destination_url: string;
  multiplier: string;
  sponsored_badge_required: boolean;
};

export function emptySponsorDraft(): SponsorDraft {
  return {
    legal_name: "",
    tax_id: "",
    billing_email: "",
    partner_type: "ecom",
  };
}

export function emptyCampaignDraft(): CampaignDraft {
  return {
    account_id: "",
    quest_id: "",
    month: "",
    sku: "spark",
    slot_fee_thb: "",
    cpa_type: "fixed_thb",
    cpa_value_thb: "",
    cpa_percent_bps: "",
    multiplier_cap: "1",
    margin_worksheet_url: "",
  };
}

export function emptyMissionDraft(): MissionDraft {
  return {
    campaign_id: "",
    title_th: "",
    title_en: "",
    cta_label_th: "Shop now",
    creative_url: "",
    destination_url: "",
    multiplier: "1",
    sponsored_badge_required: true,
  };
}

export function sponsorDraftProblems(draft: SponsorDraft): string | null {
  if (!draft.legal_name.trim()) return "Legal name is required.";
  if (!draft.tax_id.trim()) return "Tax ID is required.";
  if (!draft.billing_email.trim()) return "Billing email is required.";
  return null;
}

export function campaignDraftProblems(draft: CampaignDraft): string | null {
  if (!draft.account_id.trim()) return "Pick a sponsor.";
  if (!draft.quest_id.trim()) return "Pick a quest.";
  if (!/^\d{4}-\d{2}$/.test(draft.month.trim())) {
    return "Month must be YYYY-MM.";
  }
  const fee = thbToSatang(draft.slot_fee_thb);
  if (fee === null || fee < 0) return "Slot fee must be a THB amount.";
  if (!draft.margin_worksheet_url.trim()) {
    return "Margin worksheet URL is required.";
  }
  const cap = Number(draft.multiplier_cap);
  if (!Number.isFinite(cap) || cap <= 0) {
    return "Multiplier cap must be a positive number.";
  }
  if (draft.cpa_type === "fixed_thb") {
    const cpa = thbToSatang(draft.cpa_value_thb);
    if (cpa === null || cpa < 0) return "CPA value must be a THB amount.";
  } else {
    const bps = Number(draft.cpa_percent_bps);
    if (!Number.isInteger(bps) || bps < 0) {
      return "CPA percent must be whole basis points.";
    }
  }
  return null;
}

export function missionDraftProblems(draft: MissionDraft): string | null {
  if (!draft.campaign_id.trim()) return "Pick a campaign.";
  if (!draft.title_th.trim()) return "Thai title is required.";
  if (!draft.cta_label_th.trim()) return "CTA label is required.";
  if (!draft.creative_url.trim()) return "Creative URL is required.";
  if (!draft.destination_url.trim()) return "Destination URL is required.";
  const mult = Number(draft.multiplier);
  if (!Number.isFinite(mult) || mult <= 0) {
    return "Multiplier must be a positive number.";
  }
  return null;
}

export function buildAccountNameMap(
  accounts: readonly SponsorAccountRow[],
): Map<string, string> {
  const map = new Map<string, string>();
  for (const row of accounts) {
    map.set(idString(row._id), sponsorAccountName(row));
  }
  return map;
}

export function buildQuestNameMap(
  quests: readonly { _id: string; name?: string }[],
): Map<string, string> {
  const map = new Map<string, string>();
  for (const quest of quests) {
    const label = quest.name?.trim() || "";
    if (label) map.set(quest._id, label);
  }
  return map;
}

export function resolveCampaignSponsorName(
  campaign: SponsorCampaignRow,
  names: ReadonlyMap<string, string>,
): string {
  return names.get(idString(campaign.account_id)) || "—";
}

/**
 * A campaign card's name below 768px (#5707 S12): the sponsor, the month and
 * the package, "Shopee Thailand, 2026-10 Spark", never the sponsor alone, as
 * a sponsor books many months.
 */
export function campaignCardTitle(
  campaign: SponsorCampaignRow,
  names: ReadonlyMap<string, string>,
): string {
  const pkg = packageUnderMonth(campaign.month, campaign.sku);
  return `${resolveCampaignSponsorName(campaign, names)}, ${pkg.month} ${pkg.packageLabel}`;
}
