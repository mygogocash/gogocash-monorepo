import client from "@/lib/axios/client";

/**
 * Client for GoGoQuest Sponsor admin API (#2464).
 * Paths: /admin/sponsors/*. Money fields are integer satang.
 */

export type SponsorAccountRow = {
  _id: string;
  /** Classic mock / older clients; live API uses legal_name. */
  display_name?: string;
  legal_name?: string;
  legal_name_th?: string;
  tax_id?: string;
  status: string;
  contact_email?: string;
  billing_email?: string;
  partner_type?: string;
};

export type SponsorCampaignRow = {
  _id: string;
  account_id: string;
  quest_id: string;
  month: string;
  sku: string;
  status: string;
  slot_fee_satang?: number;
  cpa_type?: string;
  cpa_value_satang?: number;
  cpa_percent_bps?: number;
  attr_window_days?: number;
  slot_exception_unpaid_live?: boolean;
};

export type SponsoredMissionRow = {
  _id: string;
  campaign_id: string;
  title_th?: string;
  title_en?: string;
  status: string;
  destination_url?: string;
  destination_kind?: string;
  sponsored_badge_required?: boolean;
};

export type SponsorAttributionEventRow = {
  _id: string;
  type: string;
  click_id?: string;
  billable?: boolean;
  billable_reason?: string;
  occurred_at?: string;
  sandbox?: boolean;
};

export type SponsorInvoiceRow = {
  _id: string;
  campaign_id: string;
  kind: string;
  status: string;
  amount_satang?: number;
};

export type CreateSponsorAccountBody = {
  legal_name: string;
  tax_id: string;
  billing_email: string;
  partner_type: "ecom" | "saas";
  legal_name_th?: string;
  billing_phone?: string;
};

export type CreateSponsorCampaignBody = {
  account_id: string;
  quest_id: string;
  month: string;
  sku?: "spark" | "launch";
  slot_fee_satang: number;
  cpa_type: "fixed_thb" | "percent_gmv";
  cpa_value_satang?: number;
  cpa_percent_bps?: number;
  multiplier_cap: number;
  margin_worksheet_url: string;
};

export type CreateSponsoredMissionBody = {
  campaign_id: string;
  title_th: string;
  title_en?: string;
  cta_label_th: string;
  creative_url: string;
  destination_url: string;
  multiplier: number;
  sponsored_badge_required?: boolean;
};

export async function listSponsorAccounts(): Promise<SponsorAccountRow[]> {
  const { data } = await client.get<SponsorAccountRow[]>(
    "/admin/sponsors/accounts",
  );
  return data;
}

export async function listSponsorCampaigns(): Promise<SponsorCampaignRow[]> {
  const { data } = await client.get<SponsorCampaignRow[]>(
    "/admin/sponsors/campaigns",
  );
  return data;
}

export async function listSponsoredMissions(): Promise<SponsoredMissionRow[]> {
  const { data } = await client.get<SponsoredMissionRow[]>(
    "/admin/sponsors/missions",
  );
  return data;
}

export async function listSponsorEvents(
  limit = 100,
): Promise<SponsorAttributionEventRow[]> {
  const { data } = await client.get<SponsorAttributionEventRow[]>(
    "/admin/sponsors/events",
    { params: { limit } },
  );
  return data;
}

export async function listSponsorInvoices(): Promise<SponsorInvoiceRow[]> {
  const { data } = await client.get<SponsorInvoiceRow[]>(
    "/admin/sponsors/invoices",
  );
  return data;
}

export async function createSponsorAccount(body: CreateSponsorAccountBody) {
  const { data } = await client.post("/admin/sponsors/accounts", body);
  return data;
}

export async function createSponsorCampaign(body: CreateSponsorCampaignBody) {
  const { data } = await client.post("/admin/sponsors/campaigns", body);
  return data;
}

export async function createSponsoredMission(body: CreateSponsoredMissionBody) {
  const { data } = await client.post("/admin/sponsors/missions", body);
  return data;
}

export async function approveSponsorCampaign(id: string) {
  const { data } = await client.post(`/admin/sponsors/campaigns/${id}/approve`);
  return data;
}

export async function markSponsorCampaignSlotPaid(
  id: string,
  body?: { promptpay_ref?: string },
) {
  const { data } = await client.post(
    `/admin/sponsors/campaigns/${id}/mark-slot-paid`,
    body ?? {},
  );
  return data;
}

export async function goLiveSponsoredMission(
  id: string,
  body?: { exception?: boolean },
) {
  const { data } = await client.post(
    `/admin/sponsors/missions/${id}/live`,
    body ?? {},
  );
  return data;
}

export async function pauseSponsoredMission(id: string) {
  const { data } = await client.post(`/admin/sponsors/missions/${id}/pause`);
  return data;
}

export async function approveSponsoredMission(id: string) {
  const { data } = await client.post(`/admin/sponsors/missions/${id}/approve`);
  return data;
}
