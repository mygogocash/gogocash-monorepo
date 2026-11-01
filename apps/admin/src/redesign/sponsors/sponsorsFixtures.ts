/**
 * Fixtures for Sponsors redesign board tests (#4254).
 */

import type {
  SponsorAccountRow,
  SponsorAttributionEventRow,
  SponsorCampaignRow,
  SponsorInvoiceRow,
  SponsoredMissionRow,
} from "@/lib/api/sponsorsApi";

export const FIXTURE_ACCOUNTS: SponsorAccountRow[] = [
  {
    _id: "acc_shopee",
    display_name: "Shopee Thailand",
    legal_name: "Shopee (Thailand) Co., Ltd.",
    tax_id: "0105558000001",
    status: "active",
    contact_email: "billing@shopee.example",
    partner_type: "ecom",
  },
  {
    _id: "acc_lazada",
    display_name: "Lazada",
    legal_name: "Lazada South East Asia Pte. Ltd.",
    tax_id: "0105558000002",
    status: "prospect",
    contact_email: "billing@lazada.example",
    partner_type: "ecom",
  },
];

export const FIXTURE_QUESTS = [
  { _id: "quest_oct", name: "GGQ October 2026" },
  { _id: "quest_nov", name: "GGQ November 2026" },
];

export const FIXTURE_CAMPAIGNS_1A: SponsorCampaignRow[] = [
  {
    _id: "camp_draft",
    account_id: "acc_shopee",
    quest_id: "quest_oct",
    month: "2026-10",
    sku: "spark",
    status: "draft",
    slot_fee_satang: 129_099,
    cpa_type: "fixed_thb",
    cpa_value_satang: 5_000,
  },
  {
    _id: "camp_pending",
    account_id: "acc_lazada",
    quest_id: "quest_nov",
    month: "2026-11",
    sku: "launch",
    status: "pending_payment",
    slot_fee_satang: 250_000,
    cpa_type: "fixed_thb",
    cpa_value_satang: 8_000,
  },
  {
    _id: "camp_live",
    account_id: "acc_shopee",
    quest_id: "quest_oct",
    month: "2026-10",
    sku: "spark",
    status: "paid",
    slot_fee_satang: 129_000,
    cpa_type: "fixed_thb",
    cpa_value_satang: 5_000,
  },
];

export const FIXTURE_MISSIONS_1C: SponsoredMissionRow[] = [
  {
    _id: "mis_ready",
    campaign_id: "camp_live",
    title_th: "ช้อป Shopee",
    title_en: "Shop Shopee",
    status: "approved",
    sponsored_badge_required: true,
    destination_url: "https://shopee.co.th",
  },
  {
    _id: "mis_no_badge",
    campaign_id: "camp_pending",
    title_th: "Lazada without badge",
    title_en: "Lazada without badge",
    status: "approved",
    sponsored_badge_required: false,
    destination_url: "https://lazada.co.th",
  },
  {
    _id: "mis_live",
    campaign_id: "camp_live",
    title_th: "Live mission",
    title_en: "Live mission",
    status: "live",
    sponsored_badge_required: true,
    destination_url: "https://shopee.co.th/live",
  },
];

export const FIXTURE_EVENTS: SponsorAttributionEventRow[] = [
  {
    _id: "evt_1",
    type: "click",
    billable: false,
    billable_reason: "click_only",
    click_id: "clk_abc",
    occurred_at: "2026-10-27T10:15:00.000Z",
  },
  {
    _id: "evt_2",
    type: "confirm",
    billable: true,
    billable_reason: "confirmed_cpa",
    click_id: "clk_def",
    occurred_at: "2026-10-27T11:00:00.000Z",
  },
];

export const FIXTURE_INVOICES_1D: SponsorInvoiceRow[] = [
  {
    _id: "inv_slot",
    campaign_id: "camp_pending",
    kind: "slot",
    status: "draft",
    amount_satang: 129_099,
  },
  {
    _id: "inv_cpa_locked",
    campaign_id: "camp_live",
    kind: "cpa",
    status: "issued",
    amount_satang: 50_050,
  },
];

export const FIXTURE_SERVER_REFUSAL =
  'Forbidden: this action requires the "sponsor:manage" permission.';
