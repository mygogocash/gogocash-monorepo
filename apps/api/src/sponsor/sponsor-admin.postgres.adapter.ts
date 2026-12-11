import {
  pgJoin,
  pgRaw,
  pgSql,
  pgTable,
  toPgExecutor,
  type PgConnection,
  type PgQueryExecutor,
  type PgRawSql,
  type PgSqlFragment,
} from 'src/data-access/postgres/pg-sql';

import {
  DEFAULT_SPONSOR_ATTR_WINDOW_DAYS,
  SPONSORED_MISSION_STATUSES,
  SPONSOR_ACCOUNT_STATUSES,
  SPONSOR_CAMPAIGN_STATUSES,
  SPONSOR_CPA_TYPES,
  SPONSOR_ENTITY_LEGAL_NAME,
  SPONSOR_ENTITY_REG,
  SPONSOR_INVOICE_KINDS,
  SPONSOR_INVOICE_STATUSES,
  SPONSOR_LINK_DESTINATION_KINDS,
  SPONSOR_PARTNER_TYPES,
  SPONSOR_PLACEMENTS,
  SPONSOR_SKUS,
  type SponsorAccountStatus,
  type SponsorCampaignStatus,
  type SponsorCpaType,
  type SponsorInvoiceKind,
  type SponsorInvoiceStatus,
  type SponsorLinkDestinationKind,
  type SponsorPartnerType,
  type SponsorPlacement,
  type SponsorSku,
  type SponsoredMissionStatus,
} from './sponsor.contract';
import {
  SPONSOR_CAMPAIGN_AFFILIATE_SOURCES,
  type SponsorCampaignAffiliateSource,
} from './schemas/sponsor-campaign.schema';
import {
  SponsorAdminPort,
  type NewSponsorAccount,
  type NewSponsorCampaign,
  type NewSponsorInvoice,
  type NewSponsorLink,
  type NewSponsoredMission,
  type SponsorAccountPatch,
  type SponsorAccountRow,
  type SponsorCampaignPatch,
  type SponsorCampaignRow,
  type SponsorEventRow,
  type SponsorInvoicePatch,
  type SponsorInvoiceRow,
  type SponsorLinkPatch,
  type SponsorLinkRow,
  type SponsoredMissionPatch,
  type SponsoredMissionRow,
  type SponsorWrite,
} from './sponsor-admin.port';
import {
  UTC_FORMAT,
  newSponsorId,
  normalizeSponsorId,
  parseExactNumber,
  plainJsonRecord,
  toUtcDate,
} from './sponsor-postgres.shared';

const tsCol = (col: string): string =>
  `to_char(${col} AT TIME ZONE 'UTC', '${UTC_FORMAT}') AS ${col}`;

const ACCOUNT_SELECT = pgRaw(
  `id, legal_name, legal_name_th, tax_id, billing_email, billing_phone,
   partner_type, status, merchant_catalog_id, saas_app_id,
   ${tsCol('dpa_accepted_at')}, version, ${tsCol('created_at')}, ${tsCol('updated_at')}`,
);

const CAMPAIGN_SELECT = pgRaw(
  `id, account_id, quest_id, month, sku,
   slot_fee_satang::text AS slot_fee_satang,
   cpa_type,
   cpa_value_satang::text AS cpa_value_satang,
   cpa_percent_bps::text AS cpa_percent_bps,
   paid_converted_kicker_satang::text AS paid_converted_kicker_satang,
   attr_window_days::text AS attr_window_days,
   multiplier_cap::text AS multiplier_cap,
   activated_definition, margin_worksheet_url, status,
   slot_exception_unpaid_live, source,
   offer_id::text AS offer_id,
   merchant_id::text AS merchant_id,
   deeplink, version, ${tsCol('created_at')}, ${tsCol('updated_at')}`,
);

const MISSION_SELECT = pgRaw(
  `id, campaign_id, merchant_id, saas_app_id, title_th, title_en,
   description_th, cta_label_th, creative_url, destination_url,
   multiplier::text AS multiplier,
   sponsored_badge_required, placement, status, version,
   ${tsCol('created_at')}, ${tsCol('updated_at')}`,
);

const LINK_SELECT = pgRaw(
  `id, mission_id, code, destination_kind, affiliate_network,
   subid_map_json, is_active, version,
   ${tsCol('created_at')}, ${tsCol('updated_at')}`,
);

const INVOICE_SELECT = pgRaw(
  `id, campaign_id, kind,
   amount_satang::text AS amount_satang,
   vat_satang::text AS vat_satang,
   currency, status, promptpay_ref, prepared_by, signed_off_by,
   ${tsCol('signed_off_at')}, entity_legal_name, entity_reg,
   csv_brand_path, csv_internal_path, ${tsCol('due_at')},
   version, ${tsCol('created_at')}, ${tsCol('updated_at')}`,
);

const EVENT_SELECT = pgRaw(
  `id, link_id, type, quest_id, mission_id, sponsor_campaign_id,
   click_id, conversion_id,
   gmv_satang::text AS gmv_satang, gmv_satang_text, gmv_satang_kind,
   idempotency_key, user_id_internal, user_ref, signature_valid,
   billable, billable_reason,
   ${tsCol('occurred_at')}, ${tsCol('received_at')},
   meta_json, sandbox, version,
   ${tsCol('created_at')}, ${tsCol('updated_at')}`,
);

type AccountSqlRow = {
  id: string;
  legal_name: string | null;
  legal_name_th: string | null;
  tax_id: string | null;
  billing_email: string | null;
  billing_phone: string | null;
  partner_type: string | null;
  status: string | null;
  merchant_catalog_id: string | null;
  saas_app_id: string | null;
  dpa_accepted_at: string | null;
  version: number | null;
  created_at: string | null;
  updated_at: string | null;
};

type CampaignSqlRow = {
  id: string;
  account_id: string | null;
  quest_id: string | null;
  month: string | null;
  sku: string | null;
  slot_fee_satang: string | null;
  cpa_type: string | null;
  cpa_value_satang: string | null;
  cpa_percent_bps: string | null;
  paid_converted_kicker_satang: string | null;
  attr_window_days: string | null;
  multiplier_cap: string | null;
  activated_definition: string | null;
  margin_worksheet_url: string | null;
  status: string | null;
  slot_exception_unpaid_live: boolean | null;
  source: string | null;
  offer_id: string | null;
  merchant_id: string | null;
  deeplink: string | null;
  version: number | null;
  created_at: string | null;
  updated_at: string | null;
};

type MissionSqlRow = {
  id: string;
  campaign_id: string | null;
  merchant_id: string | null;
  saas_app_id: string | null;
  title_th: string | null;
  title_en: string | null;
  description_th: string | null;
  cta_label_th: string | null;
  creative_url: string | null;
  destination_url: string | null;
  multiplier: string | null;
  sponsored_badge_required: boolean | null;
  placement: string | null;
  status: string | null;
  version: number | null;
  created_at: string | null;
  updated_at: string | null;
};

type LinkSqlRow = {
  id: string;
  mission_id: string | null;
  code: string | null;
  destination_kind: string | null;
  affiliate_network: string | null;
  subid_map_json: unknown;
  is_active: boolean | null;
  version: number | null;
  created_at: string | null;
  updated_at: string | null;
};

type InvoiceSqlRow = {
  id: string;
  campaign_id: string | null;
  kind: string | null;
  amount_satang: string | null;
  vat_satang: string | null;
  currency: string | null;
  status: string | null;
  promptpay_ref: string | null;
  prepared_by: string | null;
  signed_off_by: string | null;
  signed_off_at: string | null;
  entity_legal_name: string | null;
  entity_reg: string | null;
  csv_brand_path: string | null;
  csv_internal_path: string | null;
  due_at: string | null;
  version: number | null;
  created_at: string | null;
  updated_at: string | null;
};

type EventSqlRow = {
  id: string;
  link_id: string | null;
  type: string | null;
  quest_id: string | null;
  mission_id: string | null;
  sponsor_campaign_id: string | null;
  click_id: string | null;
  conversion_id: string | null;
  gmv_satang: string | null;
  gmv_satang_text: string | null;
  gmv_satang_kind: string | null;
  idempotency_key: string | null;
  user_id_internal: string | null;
  user_ref: string | null;
  signature_valid: boolean | null;
  billable: boolean | null;
  billable_reason: string | null;
  occurred_at: string | null;
  received_at: string | null;
  meta_json: unknown;
  sandbox: boolean | null;
  version: number | null;
  created_at: string | null;
  updated_at: string | null;
};

/**
 * `SponsorAdminPort` on PostgreSQL through direct `pg` (`pg-sql.ts`,
 * migration `0035_sponsor.sql`).
 */
export class PostgresSponsorAdminAdapter extends SponsorAdminPort {
  private readonly db: PgQueryExecutor;
  private readonly accounts: PgRawSql;
  private readonly campaigns: PgRawSql;
  private readonly missions: PgRawSql;
  private readonly links: PgRawSql;
  private readonly invoices: PgRawSql;
  private readonly events: PgRawSql;

  constructor(connection: PgConnection, schema?: string) {
    super();
    this.db = toPgExecutor(connection);
    this.accounts = pgTable('sponsor_accounts', schema);
    this.campaigns = pgTable('sponsor_campaigns', schema);
    this.missions = pgTable('sponsored_missions', schema);
    this.links = pgTable('sponsor_links', schema);
    this.invoices = pgTable('sponsor_invoices', schema);
    this.events = pgTable('attribution_events', schema);
  }

  async insertAccount(account: NewSponsorAccount): Promise<SponsorAccountRow> {
    const legalName = requireTrimmed(account.legal_name, 'legal_name');
    const legalNameTh = optionalTrimmed(account.legal_name_th, 'legal_name_th');
    const taxId = requireTrimmed(account.tax_id, 'tax_id');
    const billingEmail = requireTrimmed(
      account.billing_email,
      'billing_email',
    ).toLowerCase();
    const billingPhone = optionalTrimmed(
      account.billing_phone,
      'billing_phone',
    );
    const partnerType = requireEnum(
      account.partner_type,
      SPONSOR_PARTNER_TYPES,
      'partner_type',
    );
    const status =
      account.status === undefined
        ? 'prospect'
        : requireEnum(account.status, SPONSOR_ACCOUNT_STATUSES, 'status');
    const merchantCatalogId = optionalTrimmed(
      account.merchant_catalog_id,
      'merchant_catalog_id',
    );
    const saasAppId = optionalTrimmed(account.saas_app_id, 'saas_app_id');

    const now = new Date().toISOString();
    const row = await this.db.queryOne<AccountSqlRow>(
      pgSql`INSERT INTO ${this.accounts} (
              id, legal_name, legal_name_th, tax_id, billing_email, billing_phone,
              partner_type, status, merchant_catalog_id, saas_app_id,
              version, created_at, updated_at
            ) VALUES (
              ${newSponsorId()},
              ${legalName},
              ${legalNameTh},
              ${taxId},
              ${billingEmail},
              ${billingPhone},
              ${partnerType},
              ${status},
              ${merchantCatalogId},
              ${saasAppId},
              0,
              ${now}::timestamptz,
              ${now}::timestamptz
            )
            RETURNING ${ACCOUNT_SELECT}`,
    );
    if (row === null) throw new Error('insertAccount returned no row');
    return toAccountRow(row);
  }

  async listAccounts(): Promise<SponsorAccountRow[]> {
    const rows = await this.db.query<AccountSqlRow>(
      pgSql`SELECT ${ACCOUNT_SELECT}
            FROM ${this.accounts}
            ORDER BY created_at DESC NULLS LAST`,
    );
    return rows.map(toAccountRow);
  }

  async findAccount(id: string): Promise<SponsorAccountRow | null> {
    const key = normalizeSponsorId(id, '_id');
    const row = await this.db.queryOne<AccountSqlRow>(
      pgSql`SELECT ${ACCOUNT_SELECT} FROM ${this.accounts} WHERE id = ${key}`,
    );
    return row === null ? null : toAccountRow(row);
  }

  async accountExists(id: string): Promise<boolean> {
    const key = normalizeSponsorId(id, '_id');
    const row = await this.db.queryOne<{ found: number }>(
      pgSql`SELECT 1 AS found FROM ${this.accounts} WHERE id = ${key} LIMIT 1`,
    );
    return row !== null;
  }

  async updateAccount(
    id: string,
    patch: SponsorAccountPatch,
  ): Promise<SponsorWrite> {
    const key = normalizeSponsorId(id, '_id');
    const assigns: PgSqlFragment[] = [];
    if (patch.status !== undefined) {
      assigns.push(
        pgSql`status = ${requireEnum(patch.status, SPONSOR_ACCOUNT_STATUSES, 'status')}`,
      );
    }
    if (patch.legal_name !== undefined) {
      assigns.push(
        pgSql`legal_name = ${requireTrimmed(patch.legal_name, 'legal_name')}`,
      );
    }
    if (patch.legal_name_th !== undefined) {
      assigns.push(
        pgSql`legal_name_th = ${requireTrimmed(patch.legal_name_th, 'legal_name_th')}`,
      );
    }
    if (patch.billing_email !== undefined) {
      assigns.push(
        pgSql`billing_email = ${requireTrimmed(patch.billing_email, 'billing_email').toLowerCase()}`,
      );
    }
    if (patch.billing_phone !== undefined) {
      assigns.push(
        pgSql`billing_phone = ${requireTrimmed(patch.billing_phone, 'billing_phone')}`,
      );
    }
    if (patch.merchant_catalog_id !== undefined) {
      assigns.push(
        pgSql`merchant_catalog_id = ${requireTrimmed(patch.merchant_catalog_id, 'merchant_catalog_id')}`,
      );
    }
    if (patch.saas_app_id !== undefined) {
      assigns.push(
        pgSql`saas_app_id = ${requireTrimmed(patch.saas_app_id, 'saas_app_id')}`,
      );
    }
    return this.applyUpdate(this.accounts, 'SponsorAccount', key, assigns);
  }

  async insertCampaign(
    campaign: NewSponsorCampaign,
  ): Promise<SponsorCampaignRow> {
    const accountId = normalizeSponsorId(campaign.account_id, 'account_id');
    const questId = requireTrimmed(campaign.quest_id, 'quest_id');
    const month = requireTrimmed(campaign.month, 'month');
    if (!/^\d{4}-\d{2}$/.test(month)) {
      throw new Error('Path `month` is invalid');
    }
    const sku =
      campaign.sku === undefined
        ? 'spark'
        : requireEnum(campaign.sku, SPONSOR_SKUS, 'sku');
    const slotFeeSatang = requireFiniteMin(
      campaign.slot_fee_satang,
      0,
      'slot_fee_satang',
    );
    const cpaType = requireEnum(
      campaign.cpa_type,
      SPONSOR_CPA_TYPES,
      'cpa_type',
    );
    const cpaValueSatang = optionalFiniteMin(
      campaign.cpa_value_satang,
      0,
      'cpa_value_satang',
    );
    const cpaPercentBps = optionalFiniteMin(
      campaign.cpa_percent_bps,
      0,
      'cpa_percent_bps',
    );
    const kickerSatang = optionalFiniteMin(
      campaign.paid_converted_kicker_satang,
      0,
      'paid_converted_kicker_satang',
    );
    const attrWindowDays =
      campaign.attr_window_days === undefined
        ? DEFAULT_SPONSOR_ATTR_WINDOW_DAYS
        : requireFiniteMin(campaign.attr_window_days, 1, 'attr_window_days');
    const multiplierCap = requireFiniteMin(
      campaign.multiplier_cap,
      0,
      'multiplier_cap',
    );
    const activatedDefinition = optionalTrimmed(
      campaign.activated_definition,
      'activated_definition',
    );
    const marginWorksheetUrl = requireTrimmed(
      campaign.margin_worksheet_url,
      'margin_worksheet_url',
    );
    const status =
      campaign.status === undefined
        ? 'draft'
        : requireEnum(campaign.status, SPONSOR_CAMPAIGN_STATUSES, 'status');
    const slotException =
      campaign.slot_exception_unpaid_live === undefined
        ? false
        : requireBoolean(
            campaign.slot_exception_unpaid_live,
            'slot_exception_unpaid_live',
          );
    const source =
      campaign.source === undefined
        ? null
        : requireEnum(
            campaign.source,
            SPONSOR_CAMPAIGN_AFFILIATE_SOURCES,
            'source',
          );
    const offerId = optionalFiniteNumber(campaign.offer_id, 'offer_id');
    const merchantId = optionalFiniteNumber(
      campaign.merchant_id,
      'merchant_id',
    );
    const deeplink = optionalTrimmed(campaign.deeplink, 'deeplink');

    const now = new Date().toISOString();
    const row = await this.db.queryOne<CampaignSqlRow>(
      pgSql`INSERT INTO ${this.campaigns} (
              id, account_id, quest_id, month, sku,
              slot_fee_satang, cpa_type, cpa_value_satang, cpa_percent_bps,
              paid_converted_kicker_satang, attr_window_days, multiplier_cap,
              activated_definition, margin_worksheet_url, status,
              slot_exception_unpaid_live, source, offer_id, merchant_id, deeplink,
              version, created_at, updated_at
            ) VALUES (
              ${newSponsorId()},
              ${accountId},
              ${questId},
              ${month},
              ${sku},
              ${String(slotFeeSatang)}::numeric,
              ${cpaType},
              ${cpaValueSatang === null ? null : String(cpaValueSatang)}::numeric,
              ${cpaPercentBps === null ? null : String(cpaPercentBps)}::numeric,
              ${kickerSatang === null ? null : String(kickerSatang)}::numeric,
              ${String(attrWindowDays)}::numeric,
              ${String(multiplierCap)}::numeric,
              ${activatedDefinition},
              ${marginWorksheetUrl},
              ${status},
              ${slotException},
              ${source},
              ${offerId === null ? null : String(offerId)}::numeric,
              ${merchantId === null ? null : String(merchantId)}::numeric,
              ${deeplink},
              0,
              ${now}::timestamptz,
              ${now}::timestamptz
            )
            RETURNING ${CAMPAIGN_SELECT}`,
    );
    if (row === null) throw new Error('insertCampaign returned no row');
    return toCampaignRow(row);
  }

  async listCampaigns(): Promise<SponsorCampaignRow[]> {
    const rows = await this.db.query<CampaignSqlRow>(
      pgSql`SELECT ${CAMPAIGN_SELECT}
            FROM ${this.campaigns}
            ORDER BY created_at DESC NULLS LAST`,
    );
    return rows.map(toCampaignRow);
  }

  async findCampaign(id: string): Promise<SponsorCampaignRow | null> {
    const key = normalizeSponsorId(id, '_id');
    const row = await this.db.queryOne<CampaignSqlRow>(
      pgSql`SELECT ${CAMPAIGN_SELECT} FROM ${this.campaigns} WHERE id = ${key}`,
    );
    return row === null ? null : toCampaignRow(row);
  }

  async updateCampaign(
    id: string,
    patch: SponsorCampaignPatch,
  ): Promise<SponsorWrite> {
    const key = normalizeSponsorId(id, '_id');
    const assigns: PgSqlFragment[] = [];
    if (patch.status !== undefined) {
      assigns.push(
        pgSql`status = ${requireEnum(patch.status, SPONSOR_CAMPAIGN_STATUSES, 'status')}`,
      );
    }
    if (patch.slot_exception_unpaid_live !== undefined) {
      assigns.push(
        pgSql`slot_exception_unpaid_live = ${requireBoolean(patch.slot_exception_unpaid_live, 'slot_exception_unpaid_live')}`,
      );
    }
    return this.applyUpdate(this.campaigns, 'SponsorCampaign', key, assigns);
  }

  async insertMission(
    mission: NewSponsoredMission,
  ): Promise<SponsoredMissionRow> {
    const campaignId = normalizeSponsorId(mission.campaign_id, 'campaign_id');
    const merchantId = optionalTrimmed(mission.merchant_id, 'merchant_id');
    const saasAppId = optionalTrimmed(mission.saas_app_id, 'saas_app_id');
    const titleTh = requireTrimmed(mission.title_th, 'title_th');
    const titleEn = optionalTrimmed(mission.title_en, 'title_en');
    const descriptionTh = optionalTrimmed(
      mission.description_th,
      'description_th',
    );
    const ctaLabelTh = requireTrimmed(mission.cta_label_th, 'cta_label_th');
    const creativeUrl = requireTrimmed(mission.creative_url, 'creative_url');
    const destinationUrl = requireTrimmed(
      mission.destination_url,
      'destination_url',
    );
    const multiplier = requireFiniteMin(mission.multiplier, 0, 'multiplier');
    const badgeRequired =
      mission.sponsored_badge_required === undefined
        ? true
        : requireBoolean(
            mission.sponsored_badge_required,
            'sponsored_badge_required',
          );
    const placement =
      mission.placement === undefined
        ? 'quest_board'
        : requireEnum(mission.placement, SPONSOR_PLACEMENTS, 'placement');
    const status =
      mission.status === undefined
        ? 'draft'
        : requireEnum(mission.status, SPONSORED_MISSION_STATUSES, 'status');

    const now = new Date().toISOString();
    const row = await this.db.queryOne<MissionSqlRow>(
      pgSql`INSERT INTO ${this.missions} (
              id, campaign_id, merchant_id, saas_app_id,
              title_th, title_en, description_th, cta_label_th,
              creative_url, destination_url, multiplier,
              sponsored_badge_required, placement, status,
              version, created_at, updated_at
            ) VALUES (
              ${newSponsorId()},
              ${campaignId},
              ${merchantId},
              ${saasAppId},
              ${titleTh},
              ${titleEn},
              ${descriptionTh},
              ${ctaLabelTh},
              ${creativeUrl},
              ${destinationUrl},
              ${String(multiplier)}::numeric,
              ${badgeRequired},
              ${placement},
              ${status},
              0,
              ${now}::timestamptz,
              ${now}::timestamptz
            )
            RETURNING ${MISSION_SELECT}`,
    );
    if (row === null) throw new Error('insertMission returned no row');
    return toMissionRow(row);
  }

  async listMissions(): Promise<SponsoredMissionRow[]> {
    const rows = await this.db.query<MissionSqlRow>(
      pgSql`SELECT ${MISSION_SELECT}
            FROM ${this.missions}
            ORDER BY created_at DESC NULLS LAST`,
    );
    return rows.map(toMissionRow);
  }

  async findMission(id: string): Promise<SponsoredMissionRow | null> {
    const key = normalizeSponsorId(id, '_id');
    const row = await this.db.queryOne<MissionSqlRow>(
      pgSql`SELECT ${MISSION_SELECT} FROM ${this.missions} WHERE id = ${key}`,
    );
    return row === null ? null : toMissionRow(row);
  }

  async updateMission(
    id: string,
    patch: SponsoredMissionPatch,
  ): Promise<SponsorWrite> {
    const key = normalizeSponsorId(id, '_id');
    const assigns: PgSqlFragment[] = [];
    if (patch.status !== undefined) {
      assigns.push(
        pgSql`status = ${requireEnum(patch.status, SPONSORED_MISSION_STATUSES, 'status')}`,
      );
    }
    return this.applyUpdate(this.missions, 'SponsoredMission', key, assigns);
  }

  async listLiveBoardMissions(): Promise<SponsoredMissionRow[]> {
    const rows = await this.db.query<MissionSqlRow>(
      pgSql`SELECT ${MISSION_SELECT}
            FROM ${this.missions}
            WHERE status = 'live'
              AND placement = 'quest_board'
              AND sponsored_badge_required = true
            ORDER BY updated_at DESC NULLS LAST`,
    );
    return rows.map(toMissionRow);
  }

  async insertLink(link: NewSponsorLink): Promise<SponsorLinkRow> {
    const missionId = normalizeSponsorId(link.mission_id, 'mission_id');
    const code = requireTrimmed(link.code, 'code');
    const destinationKind = requireEnum(
      link.destination_kind,
      SPONSOR_LINK_DESTINATION_KINDS,
      'destination_kind',
    );
    const affiliateNetwork = optionalTrimmed(
      link.affiliate_network,
      'affiliate_network',
    );
    const subidMapJson =
      link.subid_map_json === undefined
        ? null
        : JSON.stringify(link.subid_map_json);
    const isActive =
      link.is_active === undefined
        ? true
        : requireBoolean(link.is_active, 'is_active');

    const now = new Date().toISOString();
    const row = await this.db.queryOne<LinkSqlRow>(
      pgSql`INSERT INTO ${this.links} (
              id, mission_id, code, destination_kind, affiliate_network,
              subid_map_json, is_active, version, created_at, updated_at
            ) VALUES (
              ${newSponsorId()},
              ${missionId},
              ${code},
              ${destinationKind},
              ${affiliateNetwork},
              ${subidMapJson}::jsonb,
              ${isActive},
              0,
              ${now}::timestamptz,
              ${now}::timestamptz
            )
            RETURNING ${LINK_SELECT}`,
    );
    if (row === null) throw new Error('insertLink returned no row');
    return toLinkRow(row);
  }

  async findLink(id: string): Promise<SponsorLinkRow | null> {
    const key = normalizeSponsorId(id, '_id');
    const row = await this.db.queryOne<LinkSqlRow>(
      pgSql`SELECT ${LINK_SELECT} FROM ${this.links} WHERE id = ${key}`,
    );
    return row === null ? null : toLinkRow(row);
  }

  async updateLink(id: string, patch: SponsorLinkPatch): Promise<SponsorWrite> {
    const key = normalizeSponsorId(id, '_id');
    const assigns: PgSqlFragment[] = [];
    if (patch.is_active !== undefined) {
      assigns.push(
        pgSql`is_active = ${requireBoolean(patch.is_active, 'is_active')}`,
      );
    }
    return this.applyUpdate(this.links, 'SponsorLink', key, assigns);
  }

  async listActiveLinks(
    missionIds: readonly string[],
  ): Promise<SponsorLinkRow[]> {
    if (missionIds.length === 0) return [];
    const ids = missionIds.map((id) => normalizeSponsorId(id, 'mission_id'));
    const rows = await this.db.query<LinkSqlRow>(
      pgSql`SELECT ${LINK_SELECT}
            FROM ${this.links}
            WHERE mission_id = ANY(${ids}::text[])
              AND is_active = true
            ORDER BY row_id ASC`,
    );
    return rows.map(toLinkRow);
  }

  async insertInvoice(invoice: NewSponsorInvoice): Promise<SponsorInvoiceRow> {
    const campaignId = normalizeSponsorId(invoice.campaign_id, 'campaign_id');
    const kind = requireEnum(invoice.kind, SPONSOR_INVOICE_KINDS, 'kind');
    const amountSatang = requireFiniteMin(
      invoice.amount_satang,
      0,
      'amount_satang',
    );
    const vatSatang = optionalFiniteMin(invoice.vat_satang, 0, 'vat_satang');
    const currency =
      invoice.currency === undefined
        ? 'THB'
        : requireTrimmed(invoice.currency, 'currency');
    const status =
      invoice.status === undefined
        ? 'draft'
        : requireEnum(invoice.status, SPONSOR_INVOICE_STATUSES, 'status');
    const promptpayRef = optionalTrimmed(
      invoice.promptpay_ref,
      'promptpay_ref',
    );
    const preparedBy = requireTrimmed(invoice.prepared_by, 'prepared_by');
    const entityLegalName =
      invoice.entity_legal_name === undefined
        ? SPONSOR_ENTITY_LEGAL_NAME
        : requireTrimmed(invoice.entity_legal_name, 'entity_legal_name');
    const entityReg =
      invoice.entity_reg === undefined
        ? SPONSOR_ENTITY_REG
        : requireTrimmed(invoice.entity_reg, 'entity_reg');

    const now = new Date().toISOString();
    const row = await this.db.queryOne<InvoiceSqlRow>(
      pgSql`INSERT INTO ${this.invoices} (
              id, campaign_id, kind, amount_satang, vat_satang,
              currency, status, promptpay_ref, prepared_by,
              entity_legal_name, entity_reg,
              version, created_at, updated_at
            ) VALUES (
              ${newSponsorId()},
              ${campaignId},
              ${kind},
              ${String(amountSatang)}::numeric,
              ${vatSatang === null ? null : String(vatSatang)}::numeric,
              ${currency},
              ${status},
              ${promptpayRef},
              ${preparedBy},
              ${entityLegalName},
              ${entityReg},
              0,
              ${now}::timestamptz,
              ${now}::timestamptz
            )
            RETURNING ${INVOICE_SELECT}`,
    );
    if (row === null) throw new Error('insertInvoice returned no row');
    return toInvoiceRow(row);
  }

  async listInvoices(): Promise<SponsorInvoiceRow[]> {
    const rows = await this.db.query<InvoiceSqlRow>(
      pgSql`SELECT ${INVOICE_SELECT}
            FROM ${this.invoices}
            ORDER BY created_at DESC NULLS LAST`,
    );
    return rows.map(toInvoiceRow);
  }

  async findInvoice(id: string): Promise<SponsorInvoiceRow | null> {
    const key = normalizeSponsorId(id, '_id');
    const row = await this.db.queryOne<InvoiceSqlRow>(
      pgSql`SELECT ${INVOICE_SELECT} FROM ${this.invoices} WHERE id = ${key}`,
    );
    return row === null ? null : toInvoiceRow(row);
  }

  async findNewestSlotInvoice(
    campaignId: string,
  ): Promise<SponsorInvoiceRow | null> {
    const key = normalizeSponsorId(campaignId, 'campaign_id');
    const row = await this.db.queryOne<InvoiceSqlRow>(
      pgSql`SELECT ${INVOICE_SELECT}
            FROM ${this.invoices}
            WHERE campaign_id = ${key} AND kind = 'slot'
            ORDER BY created_at DESC NULLS LAST
            LIMIT 1`,
    );
    return row === null ? null : toInvoiceRow(row);
  }

  async updateInvoice(
    id: string,
    patch: SponsorInvoicePatch,
  ): Promise<SponsorWrite> {
    const key = normalizeSponsorId(id, '_id');
    const assigns: PgSqlFragment[] = [];
    if (patch.status !== undefined) {
      assigns.push(
        pgSql`status = ${requireEnum(patch.status, SPONSOR_INVOICE_STATUSES, 'status')}`,
      );
    }
    if (patch.promptpay_ref !== undefined) {
      assigns.push(
        pgSql`promptpay_ref = ${requireTrimmed(patch.promptpay_ref, 'promptpay_ref')}`,
      );
    }
    if (patch.csv_brand_path !== undefined) {
      assigns.push(
        pgSql`csv_brand_path = ${requireTrimmed(patch.csv_brand_path, 'csv_brand_path')}`,
      );
    }
    if (patch.csv_internal_path !== undefined) {
      assigns.push(
        pgSql`csv_internal_path = ${requireTrimmed(patch.csv_internal_path, 'csv_internal_path')}`,
      );
    }
    if (patch.signed_off_by !== undefined) {
      assigns.push(
        pgSql`signed_off_by = ${requireTrimmed(patch.signed_off_by, 'signed_off_by')}`,
      );
    }
    if (patch.signed_off_at !== undefined) {
      if (
        !(patch.signed_off_at instanceof Date) ||
        Number.isNaN(patch.signed_off_at.getTime())
      ) {
        throw new Error('Path `signed_off_at` must be a valid Date');
      }
      assigns.push(
        pgSql`signed_off_at = ${patch.signed_off_at.toISOString()}::timestamptz`,
      );
    }
    return this.applyUpdate(this.invoices, 'SponsorInvoice', key, assigns);
  }

  async listCampaignEvents(campaignId: string): Promise<SponsorEventRow[]> {
    const key = normalizeSponsorId(campaignId, 'sponsor_campaign_id');
    const rows = await this.db.query<EventSqlRow>(
      pgSql`SELECT ${EVENT_SELECT}
            FROM ${this.events}
            WHERE sponsor_campaign_id = ${key}
            ORDER BY row_id ASC`,
    );
    return rows.map(toEventRow);
  }

  async listRecentEvents(limit: number): Promise<SponsorEventRow[]> {
    const rows = await this.db.query<EventSqlRow>(
      pgSql`SELECT ${EVENT_SELECT}
            FROM ${this.events}
            ORDER BY occurred_at DESC NULLS LAST
            LIMIT ${limit}`,
    );
    return rows.map(toEventRow);
  }

  private async applyUpdate(
    table: PgRawSql,
    modelName: string,
    id: string,
    assigns: PgSqlFragment[],
  ): Promise<SponsorWrite> {
    if (assigns.length === 0) {
      const exists = await this.db.queryOne<{ found: number }>(
        pgSql`SELECT 1 AS found FROM ${table} WHERE id = ${id} LIMIT 1`,
      );
      if (exists === null) {
        throw new Error(
          `No document found for query "{ _id: ${id} }" on model "${modelName}"`,
        );
      }
      return { updatedAt: null };
    }
    const updatedAt = new Date();
    assigns.push(pgSql`updated_at = ${updatedAt.toISOString()}::timestamptz`);
    const row = await this.db.queryOne<{ id: string }>(
      pgSql`UPDATE ${table}
            SET ${pgJoin(assigns, ', ')}
            WHERE id = ${id}
            RETURNING id`,
    );
    if (row === null) {
      throw new Error(
        `No document found for query "{ _id: ${id} }" on model "${modelName}"`,
      );
    }
    return { updatedAt };
  }
}

function toAccountRow(row: AccountSqlRow): SponsorAccountRow {
  const out: SponsorAccountRow = {
    _id: row.id,
    legal_name: row.legal_name ?? '',
    tax_id: row.tax_id ?? '',
    billing_email: row.billing_email ?? '',
    partner_type: (row.partner_type ?? 'ecom') as SponsorPartnerType,
    status: (row.status ?? 'prospect') as SponsorAccountStatus,
    createdAt: row.created_at ? toUtcDate(row.created_at) : new Date(0),
    updatedAt: row.updated_at ? toUtcDate(row.updated_at) : new Date(0),
  };
  if (row.legal_name_th !== null) out.legal_name_th = row.legal_name_th;
  if (row.billing_phone !== null) out.billing_phone = row.billing_phone;
  if (row.merchant_catalog_id !== null) {
    out.merchant_catalog_id = row.merchant_catalog_id;
  }
  if (row.saas_app_id !== null) out.saas_app_id = row.saas_app_id;
  if (row.dpa_accepted_at !== null) {
    out.dpa_accepted_at = toUtcDate(row.dpa_accepted_at);
  }
  if (row.version !== null) out.__v = Number(row.version);
  return out;
}

function toCampaignRow(row: CampaignSqlRow): SponsorCampaignRow {
  const attrWindow = parseExactNumber(row.attr_window_days);
  const out: SponsorCampaignRow = {
    _id: row.id,
    account_id: row.account_id ?? '',
    quest_id: row.quest_id ?? '',
    month: row.month ?? '',
    sku: (row.sku ?? 'spark') as SponsorSku,
    slot_fee_satang: parseExactNumber(row.slot_fee_satang) ?? 0,
    cpa_type: (row.cpa_type ?? 'fixed_thb') as SponsorCpaType,
    attr_window_days:
      attrWindow === null ? DEFAULT_SPONSOR_ATTR_WINDOW_DAYS : attrWindow,
    multiplier_cap: parseExactNumber(row.multiplier_cap) ?? 0,
    margin_worksheet_url: row.margin_worksheet_url ?? '',
    status: (row.status ?? 'draft') as SponsorCampaignStatus,
    slot_exception_unpaid_live: row.slot_exception_unpaid_live ?? false,
    createdAt: row.created_at ? toUtcDate(row.created_at) : new Date(0),
    updatedAt: row.updated_at ? toUtcDate(row.updated_at) : new Date(0),
  };
  const cpaValue = parseExactNumber(row.cpa_value_satang);
  if (cpaValue !== null) out.cpa_value_satang = cpaValue;
  const cpaPercent = parseExactNumber(row.cpa_percent_bps);
  if (cpaPercent !== null) out.cpa_percent_bps = cpaPercent;
  const kicker = parseExactNumber(row.paid_converted_kicker_satang);
  if (kicker !== null) out.paid_converted_kicker_satang = kicker;
  if (row.activated_definition !== null) {
    out.activated_definition = row.activated_definition;
  }
  if (row.source !== null) {
    out.source = row.source as SponsorCampaignAffiliateSource;
  }
  const offerId = parseExactNumber(row.offer_id);
  if (offerId !== null) out.offer_id = offerId;
  const merchantId = parseExactNumber(row.merchant_id);
  if (merchantId !== null) out.merchant_id = merchantId;
  if (row.deeplink !== null) out.deeplink = row.deeplink;
  if (row.version !== null) out.__v = Number(row.version);
  return out;
}

function toMissionRow(row: MissionSqlRow): SponsoredMissionRow {
  const out: SponsoredMissionRow = {
    _id: row.id,
    campaign_id: row.campaign_id ?? '',
    title_th: row.title_th ?? '',
    cta_label_th: row.cta_label_th ?? '',
    creative_url: row.creative_url ?? '',
    destination_url: row.destination_url ?? '',
    multiplier: parseExactNumber(row.multiplier) ?? 0,
    sponsored_badge_required: row.sponsored_badge_required ?? true,
    placement: (row.placement ?? 'quest_board') as SponsorPlacement,
    status: (row.status ?? 'draft') as SponsoredMissionStatus,
    createdAt: row.created_at ? toUtcDate(row.created_at) : new Date(0),
    updatedAt: row.updated_at ? toUtcDate(row.updated_at) : new Date(0),
  };
  if (row.merchant_id !== null) out.merchant_id = row.merchant_id;
  if (row.saas_app_id !== null) out.saas_app_id = row.saas_app_id;
  if (row.title_en !== null) out.title_en = row.title_en;
  if (row.description_th !== null) out.description_th = row.description_th;
  if (row.version !== null) out.__v = Number(row.version);
  return out;
}

function toLinkRow(row: LinkSqlRow): SponsorLinkRow {
  const out: SponsorLinkRow = {
    _id: row.id,
    mission_id: row.mission_id ?? '',
    code: row.code ?? '',
    destination_kind: (row.destination_kind ??
      'saas_redirect') as SponsorLinkDestinationKind,
    is_active: row.is_active ?? true,
    createdAt: row.created_at ? toUtcDate(row.created_at) : new Date(0),
    updatedAt: row.updated_at ? toUtcDate(row.updated_at) : new Date(0),
  };
  if (row.affiliate_network !== null) {
    out.affiliate_network = row.affiliate_network;
  }
  const subidMap = plainJsonRecord(row.subid_map_json);
  if (subidMap !== null) out.subid_map_json = subidMap;
  if (row.version !== null) out.__v = Number(row.version);
  return out;
}

function toInvoiceRow(row: InvoiceSqlRow): SponsorInvoiceRow {
  const out: SponsorInvoiceRow = {
    _id: row.id,
    campaign_id: row.campaign_id ?? '',
    kind: (row.kind ?? 'slot') as SponsorInvoiceKind,
    amount_satang: parseExactNumber(row.amount_satang) ?? 0,
    currency: row.currency ?? 'THB',
    status: (row.status ?? 'draft') as SponsorInvoiceStatus,
    prepared_by: row.prepared_by ?? '',
    entity_legal_name: row.entity_legal_name ?? SPONSOR_ENTITY_LEGAL_NAME,
    entity_reg: row.entity_reg ?? SPONSOR_ENTITY_REG,
    createdAt: row.created_at ? toUtcDate(row.created_at) : new Date(0),
    updatedAt: row.updated_at ? toUtcDate(row.updated_at) : new Date(0),
  };
  const vat = parseExactNumber(row.vat_satang);
  if (vat !== null) out.vat_satang = vat;
  if (row.promptpay_ref !== null) out.promptpay_ref = row.promptpay_ref;
  if (row.signed_off_by !== null) out.signed_off_by = row.signed_off_by;
  if (row.signed_off_at !== null) {
    out.signed_off_at = toUtcDate(row.signed_off_at);
  }
  if (row.csv_brand_path !== null) out.csv_brand_path = row.csv_brand_path;
  if (row.csv_internal_path !== null) {
    out.csv_internal_path = row.csv_internal_path;
  }
  if (row.due_at !== null) out.due_at = toUtcDate(row.due_at);
  if (row.version !== null) out.__v = Number(row.version);
  return out;
}

function toEventRow(row: EventSqlRow): SponsorEventRow {
  const out: SponsorEventRow = { _id: row.id };
  if (row.link_id !== null) out.link_id = row.link_id;
  if (row.type !== null) out.type = row.type;
  if (row.quest_id !== null) out.quest_id = row.quest_id;
  if (row.mission_id !== null) out.mission_id = row.mission_id;
  if (row.sponsor_campaign_id !== null) {
    out.sponsor_campaign_id = row.sponsor_campaign_id;
  }
  if (row.click_id !== null) out.click_id = row.click_id;
  if (row.conversion_id !== null) out.conversion_id = row.conversion_id;
  if (row.gmv_satang_kind === 'number' && row.gmv_satang !== null) {
    out.gmv_satang = Number(row.gmv_satang);
  } else if (row.gmv_satang_kind === 'text' && row.gmv_satang_text !== null) {
    out.gmv_satang = row.gmv_satang_text;
  }
  if (row.idempotency_key !== null) out.idempotency_key = row.idempotency_key;
  if (row.user_id_internal !== null) {
    out.user_id_internal = row.user_id_internal;
  }
  if (row.user_ref !== null) out.user_ref = row.user_ref;
  if (row.signature_valid !== null) out.signature_valid = row.signature_valid;
  if (row.billable !== null) out.billable = row.billable;
  if (row.billable_reason !== null) out.billable_reason = row.billable_reason;
  if (row.occurred_at !== null) out.occurred_at = toUtcDate(row.occurred_at);
  if (row.received_at !== null) out.received_at = toUtcDate(row.received_at);
  const metaJson = plainJsonRecord(row.meta_json);
  if (metaJson !== null) out.meta_json = metaJson;
  if (row.sandbox !== null) out.sandbox = row.sandbox;
  if (row.version !== null) out.__v = Number(row.version);
  if (row.created_at !== null) out.createdAt = toUtcDate(row.created_at);
  if (row.updated_at !== null) out.updatedAt = toUtcDate(row.updated_at);
  return out;
}

function requireTrimmed(value: unknown, field: string): string {
  if (typeof value !== 'string') {
    throw new Error(`Path \`${field}\` is required.`);
  }
  const trimmed = value.trim();
  if (trimmed.length === 0) {
    throw new Error(`Path \`${field}\` is required.`);
  }
  return trimmed;
}

function optionalTrimmed(value: unknown, field: string): string | null {
  if (value === undefined) return null;
  if (typeof value !== 'string') {
    throw new Error(`Path \`${field}\` must be a string.`);
  }
  return value.trim();
}

function requireEnum<T extends string>(
  value: unknown,
  allowed: readonly T[],
  field: string,
): T {
  if (
    typeof value !== 'string' ||
    !(allowed as readonly string[]).includes(value)
  ) {
    throw new Error(
      `\`${String(value)}\` is not a valid enum value for path \`${field}\`.`,
    );
  }
  return value as T;
}

function requireBoolean(value: unknown, field: string): boolean {
  if (typeof value !== 'boolean') {
    throw new Error(`Cast to Boolean failed for path \`${field}\``);
  }
  return value;
}

function requireFiniteMin(value: unknown, min: number, field: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min) {
    throw new Error(`Path \`${field}\` failed validation.`);
  }
  return value;
}

function optionalFiniteMin(
  value: unknown,
  min: number,
  field: string,
): number | null {
  if (value === undefined) return null;
  return requireFiniteMin(value, min, field);
}

function optionalFiniteNumber(value: unknown, field: string): number | null {
  if (value === undefined) return null;
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new Error(`Path \`${field}\` must be a finite number.`);
  }
  return value;
}
