/**
 * The sponsor admin port (#6397 Part 5).
 * SponsorService reads and writes the six sponsor collections (accounts,
 * campaigns, missions, links, invoices and attribution events) only through
 * it. MongoSponsorAdminAdapter is the MongoDB side, and every adapter runs
 * the shared contract in sponsor-admin.port.contract.ts.
 *
 * A row is a plain object under the names the HTTP bodies show: `_id` and
 * every reference to another row are strings, a timestamp is a Date, and
 * `createdAt`, `updatedAt` and `__v` stay as they are on the wire. A read
 * that was hydrated keeps the schema's defaults (a stored row without a
 * status reads as the default status). The two event reads are lean: a row
 * has exactly the fields that were stored.
 *
 * A write is one intent method that sends one update. It sets only the
 * fields of the patch, moves `updatedAt`, and leaves `__v` and every other
 * row alone. An empty patch stores nothing and still checks that the row
 * exists, as the save it replaces did. A row that is gone rejects, whether
 * or not there was anything to store: the service has just read it, so a
 * missing row is a race and not an answer. A value the store refuses
 * rejects and stores nothing. A store failure rejects; no method answers
 * empty, zero or false because the database failed.
 *
 * Nothing here is a transaction, a lock or a balance write.
 */
import type {
  SponsorAccountStatus,
  SponsorCampaignStatus,
  SponsorCpaType,
  SponsorInvoiceKind,
  SponsorInvoiceStatus,
  SponsorLinkDestinationKind,
  SponsorPartnerType,
  SponsorPlacement,
  SponsorSku,
  SponsoredMissionStatus,
} from './sponsor.contract';
import type { SponsorCampaignAffiliateSource } from './schemas/sponsor-campaign.schema';

/** The timestamps and the version every stored row carries. */
type Stored = { createdAt: Date; updatedAt: Date; __v?: number };

export type SponsorAccountRow = Stored & {
  _id: string;
  legal_name: string;
  legal_name_th?: string;
  tax_id: string;
  billing_email: string;
  billing_phone?: string;
  partner_type: SponsorPartnerType;
  status: SponsorAccountStatus;
  merchant_catalog_id?: string;
  saas_app_id?: string;
  dpa_accepted_at?: Date;
};

export type SponsorCampaignRow = Stored & {
  _id: string;
  account_id: string;
  quest_id: string;
  month: string;
  sku: SponsorSku;
  slot_fee_satang: number;
  cpa_type: SponsorCpaType;
  cpa_value_satang?: number;
  cpa_percent_bps?: number;
  paid_converted_kicker_satang?: number;
  attr_window_days: number;
  multiplier_cap: number;
  activated_definition?: string;
  margin_worksheet_url: string;
  status: SponsorCampaignStatus;
  slot_exception_unpaid_live: boolean;
  source?: SponsorCampaignAffiliateSource;
  offer_id?: number;
  merchant_id?: number;
  deeplink?: string;
};

export type SponsoredMissionRow = Stored & {
  _id: string;
  campaign_id: string;
  merchant_id?: string;
  saas_app_id?: string;
  title_th: string;
  title_en?: string;
  description_th?: string;
  cta_label_th: string;
  creative_url: string;
  destination_url: string;
  multiplier: number;
  sponsored_badge_required: boolean;
  placement: SponsorPlacement;
  status: SponsoredMissionStatus;
};

export type SponsorLinkRow = Stored & {
  _id: string;
  mission_id: string;
  code: string;
  destination_kind: SponsorLinkDestinationKind;
  affiliate_network?: string;
  /** Free-form: whatever was stored comes back, nested keys included. */
  subid_map_json?: Record<string, unknown>;
  is_active: boolean;
};

export type SponsorInvoiceRow = Stored & {
  _id: string;
  campaign_id: string;
  kind: SponsorInvoiceKind;
  amount_satang: number;
  vat_satang?: number;
  currency: string;
  status: SponsorInvoiceStatus;
  promptpay_ref?: string;
  prepared_by: string;
  signed_off_by?: string;
  signed_off_at?: Date;
  entity_legal_name: string;
  entity_reg: string;
  csv_brand_path?: string;
  csv_internal_path?: string;
  due_at?: Date;
};

/**
 * An attribution event as it was stored: every stored field, references as
 * strings. The two event reads are lean, so a field that was never stored is
 * absent and no default is added.
 */
export type SponsorEventRow = Record<string, unknown>;

/** Every field is passed, in this order. `undefined` is stored as absent. */
export type NewSponsorAccount = {
  legal_name: string;
  legal_name_th: string | undefined;
  tax_id: string;
  billing_email: string;
  billing_phone: string | undefined;
  partner_type: SponsorPartnerType;
  status: SponsorAccountStatus;
  merchant_catalog_id: string | undefined;
  saas_app_id: string | undefined;
};

export type NewSponsorCampaign = {
  account_id: string;
  quest_id: string;
  month: string;
  sku: SponsorSku;
  slot_fee_satang: number;
  cpa_type: SponsorCpaType;
  cpa_value_satang: number | undefined;
  cpa_percent_bps: number | undefined;
  paid_converted_kicker_satang: number | undefined;
  attr_window_days: number | undefined;
  multiplier_cap: number;
  activated_definition: string | undefined;
  margin_worksheet_url: string;
  status: SponsorCampaignStatus;
  slot_exception_unpaid_live: boolean;
  source: SponsorCampaignAffiliateSource | undefined;
  offer_id: number | undefined;
  merchant_id: number | undefined;
  deeplink: string | undefined;
};

export type NewSponsoredMission = {
  campaign_id: string;
  merchant_id: string | undefined;
  saas_app_id: string | undefined;
  title_th: string;
  title_en: string | undefined;
  description_th: string | undefined;
  cta_label_th: string;
  creative_url: string;
  destination_url: string;
  multiplier: number;
  sponsored_badge_required: boolean;
  placement: SponsorPlacement;
  status: SponsoredMissionStatus;
};

export type NewSponsorLink = {
  mission_id: string;
  code: string;
  destination_kind: SponsorLinkDestinationKind;
  affiliate_network: string | undefined;
  subid_map_json: Record<string, unknown> | undefined;
  is_active: boolean;
};

export type NewSponsorInvoice = {
  campaign_id: string;
  kind: SponsorInvoiceKind;
  amount_satang: number;
  vat_satang: number | undefined;
  currency: string;
  status: SponsorInvoiceStatus;
  /** A slot invoice carries it; a CPA invoice passes `undefined`. */
  promptpay_ref: string | undefined;
  prepared_by: string;
  entity_legal_name: string;
  entity_reg: string;
};

/**
 * The fields a write sets. A key left out is not touched. The keys of a patch
 * are written in the order they are given.
 */
export type SponsorAccountPatch = {
  status?: SponsorAccountStatus;
  legal_name?: string;
  legal_name_th?: string;
  billing_email?: string;
  billing_phone?: string;
  merchant_catalog_id?: string;
  saas_app_id?: string;
};

export type SponsorCampaignPatch = {
  status?: SponsorCampaignStatus;
  slot_exception_unpaid_live?: boolean;
};

export type SponsoredMissionPatch = {
  status?: SponsoredMissionStatus;
};

export type SponsorLinkPatch = {
  is_active?: boolean;
};

export type SponsorInvoicePatch = {
  status?: SponsorInvoiceStatus;
  promptpay_ref?: string;
  csv_brand_path?: string;
  csv_internal_path?: string;
  signed_off_by?: string;
  signed_off_at?: Date;
};

/**
 * What a write stored. `updatedAt` is the stamp the write put on the row, or
 * null when the patch was empty and nothing was stored.
 */
export type SponsorWrite = { updatedAt: Date | null };

export abstract class SponsorAdminPort {
  /** Stores one account and answers the row as stored. A refused value rejects. */
  abstract insertAccount(
    account: NewSponsorAccount,
  ): Promise<SponsorAccountRow>;

  /** Every account, newest `createdAt` first. No cap. */
  abstract listAccounts(): Promise<SponsorAccountRow[]>;

  /** The account with this id, or null. */
  abstract findAccount(id: string): Promise<SponsorAccountRow | null>;

  /** Whether an account with this id exists. */
  abstract accountExists(id: string): Promise<boolean>;

  /** Sets the patch on this account. See the notes at the top of the file. */
  abstract updateAccount(
    id: string,
    patch: SponsorAccountPatch,
  ): Promise<SponsorWrite>;

  /** Stores one campaign and answers the row as stored. A refused value rejects. */
  abstract insertCampaign(
    campaign: NewSponsorCampaign,
  ): Promise<SponsorCampaignRow>;

  /** Every campaign, newest `createdAt` first. No cap. */
  abstract listCampaigns(): Promise<SponsorCampaignRow[]>;

  /** The campaign with this id, or null. */
  abstract findCampaign(id: string): Promise<SponsorCampaignRow | null>;

  /** Sets the patch on this campaign. */
  abstract updateCampaign(
    id: string,
    patch: SponsorCampaignPatch,
  ): Promise<SponsorWrite>;

  /** Stores one mission and answers the row as stored. A refused value rejects. */
  abstract insertMission(
    mission: NewSponsoredMission,
  ): Promise<SponsoredMissionRow>;

  /** Every mission, newest `createdAt` first. No cap. */
  abstract listMissions(): Promise<SponsoredMissionRow[]>;

  /** The mission with this id, or null. */
  abstract findMission(id: string): Promise<SponsoredMissionRow | null>;

  /** Sets the patch on this mission. */
  abstract updateMission(
    id: string,
    patch: SponsoredMissionPatch,
  ): Promise<SponsorWrite>;

  /**
   * The missions that are live, placed on the Quest board and need the
   * Sponsored badge, newest `updatedAt` first. A mission that differs in any
   * one of the three is not here. No cap.
   */
  abstract listLiveBoardMissions(): Promise<SponsoredMissionRow[]>;

  /**
   * Stores one link and answers the row as stored. A code that is taken
   * rejects with the store's own error and stores nothing.
   */
  abstract insertLink(link: NewSponsorLink): Promise<SponsorLinkRow>;

  /** The link with this id, or null. */
  abstract findLink(id: string): Promise<SponsorLinkRow | null>;

  /** Sets the patch on this link. */
  abstract updateLink(
    id: string,
    patch: SponsorLinkPatch,
  ): Promise<SponsorWrite>;

  /**
   * Every active link of any of these missions, in the order the store gives
   * them (no sort), so the caller keeps the first of a mission. An inactive
   * link and a link of another mission are not here.
   */
  abstract listActiveLinks(
    missionIds: readonly string[],
  ): Promise<SponsorLinkRow[]>;

  /**
   * Stores one invoice and answers the row as stored. A refused value
   * rejects.
   */
  abstract insertInvoice(
    invoice: NewSponsorInvoice,
  ): Promise<SponsorInvoiceRow>;

  /** Every invoice, newest `createdAt` first. No cap. */
  abstract listInvoices(): Promise<SponsorInvoiceRow[]>;

  /** The invoice with this id, or null. */
  abstract findInvoice(id: string): Promise<SponsorInvoiceRow | null>;

  /**
   * The newest slot invoice of this campaign by `createdAt`, or null. A CPA
   * invoice of the campaign and a slot invoice of another campaign are not
   * it.
   */
  abstract findNewestSlotInvoice(
    campaignId: string,
  ): Promise<SponsorInvoiceRow | null>;

  /** Sets the patch on this invoice. */
  abstract updateInvoice(
    id: string,
    patch: SponsorInvoicePatch,
  ): Promise<SponsorWrite>;

  /**
   * Every stored event of this campaign, as stored, in no order. No cap.
   * The rows still carry the member fields; the service strips them.
   */
  abstract listCampaignEvents(campaignId: string): Promise<SponsorEventRow[]>;

  /**
   * The `limit` newest events by `occurred_at`, newest first, as stored. The
   * caller has already clamped `limit`.
   */
  abstract listRecentEvents(limit: number): Promise<SponsorEventRow[]>;
}
