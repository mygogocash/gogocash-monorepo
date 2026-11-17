import { randomBytes } from 'node:crypto';

import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { Types } from 'mongoose';

import { AdminActivityService } from 'src/admin/activity/admin-activity.service';
import type { AdminActor } from 'src/admin/activity/admin-activity.actor';
import {
  isPartnerTrackingUrl,
  partnerTrackingUrlRefusal,
} from 'src/affiliate/partner-tracking-url';

import {
  assertMissionLiveGate,
  assertSponsoredBadgeGate,
  campaignStatusImpliesSlotPaid,
  canTransition,
  SPONSOR_ACCOUNT_TRANSITIONS,
  SPONSOR_CAMPAIGN_TRANSITIONS,
  SPONSOR_ENTITY_LEGAL_NAME,
  SPONSOR_ENTITY_REG,
  SPONSOR_INVOICE_TRANSITIONS,
  SPONSORED_MISSION_TRANSITIONS,
  SponsorBadgeGateError,
  SponsorLiveGateError,
  type SponsorAccountStatus,
  type SponsorCampaignStatus,
  type SponsorCpaType,
  type SponsorInvoiceKind,
  type SponsorLinkDestinationKind,
  type SponsorPartnerType,
  type SponsorSku,
  type SponsoredMissionStatus,
} from './sponsor.contract';
import { resolveSubidMap } from './sponsor-subid-map';
import {
  isSponsorKillAllEnabled,
  isSponsorQuestBoardPlacementEnabled,
} from './sponsor-flags';
import {
  renderBrandMonthCloseCsv,
  renderInternalMonthCloseCsv,
  SponsorCsvPiiError,
  type MonthCloseCampaignTerms,
  type MonthCloseEventRow,
} from './sponsor-month-close';
import type { SponsorCampaignAffiliateSource } from './schemas/sponsor-campaign.schema';
import {
  SponsorAdminPort,
  type SponsorAccountPatch,
  type SponsorAccountRow,
  type SponsorCampaignRow,
  type SponsorInvoicePatch,
  type SponsorInvoiceRow,
  type SponsorLinkPatch,
  type SponsorLinkRow,
  type SponsoredMissionRow,
  type SponsorWrite,
} from './sponsor-admin.port';

export type CreateSponsorAccountInput = {
  legal_name: string;
  legal_name_th?: string;
  tax_id: string;
  billing_email: string;
  billing_phone?: string;
  partner_type: SponsorPartnerType;
  merchant_catalog_id?: string;
  saas_app_id?: string;
};

export type UpdateSponsorAccountInput = {
  legal_name?: string;
  legal_name_th?: string;
  billing_email?: string;
  billing_phone?: string;
  status?: SponsorAccountStatus;
  merchant_catalog_id?: string;
  saas_app_id?: string;
};

export type CreateSponsorCampaignInput = {
  account_id: string;
  quest_id: string;
  month: string;
  sku?: SponsorSku;
  slot_fee_satang: number;
  cpa_type: SponsorCpaType;
  cpa_value_satang?: number;
  cpa_percent_bps?: number;
  paid_converted_kicker_satang?: number;
  attr_window_days?: number;
  multiplier_cap: number;
  activated_definition?: string;
  margin_worksheet_url: string;
  source?: SponsorCampaignAffiliateSource;
  offer_id?: number;
  merchant_id?: number;
  deeplink?: string;
};

export type CreateSponsoredMissionInput = {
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
  sponsored_badge_required?: boolean;
};

export type CreateSponsorLinkInput = {
  mission_id: string;
  destination_kind: SponsorLinkDestinationKind;
  affiliate_network?: string;
};

export type CreateSlotInvoiceInput = {
  campaign_id: string;
  amount_satang: number;
  vat_satang?: number;
  prepared_by: string;
  promptpay_ref?: string;
};

export type CreateCpaInvoiceInput = {
  campaign_id: string;
  amount_satang: number;
  vat_satang?: number;
  prepared_by: string;
};

/** The id as given, once it has the shape of an id. The port reads by it. */
function assertObjectId(id: string, label: string): string {
  if (!Types.ObjectId.isValid(id)) {
    throw new BadRequestException(`Invalid ${label}`);
  }
  return id;
}

/**
 * The row a save would have answered: the row as read, the fields that were
 * written, and the stamp the write put on `updatedAt`. A write that stored
 * nothing answers the row as read.
 */
function written<Row extends { updatedAt: Date }>(
  row: Row,
  patch: object,
  write: SponsorWrite,
): Row {
  if (write.updatedAt === null) return row;
  return { ...row, ...patch, updatedAt: write.updatedAt };
}

/** Whether two dates are the same instant, as a document compares them. */
function sameInstant(left: unknown, right: Date): boolean {
  return left instanceof Date && left.getTime() === right.getTime();
}

function generateLinkCode(): string {
  return randomBytes(9).toString('base64url');
}

/**
 * Admin CRUD for sponsor objects (#2464). Money is satang integers.
 * Live gate uses assertMissionLiveGate from sponsor.contract.
 *
 * The six sponsor collections are read and written through SponsorAdminPort
 * (#6397 Part 5). A write sets only the fields that changed, as the save it
 * replaces did, and a change that leaves a field as it was writes nothing.
 *
 * Callers: sponsor.admin.controller.ts, sponsor-missions.controller.ts,
 * sponsor.service.spec.ts, sponsor.module.ts providers.
 */
@Injectable()
export class SponsorService {
  private readonly logger = new Logger(SponsorService.name);

  constructor(
    private readonly port: SponsorAdminPort,
    @Optional() private readonly adminActivity?: AdminActivityService,
  ) {}

  async createAccount(
    input: CreateSponsorAccountInput,
  ): Promise<SponsorAccountRow> {
    return this.port.insertAccount({
      legal_name: input.legal_name.trim(),
      legal_name_th: input.legal_name_th?.trim(),
      tax_id: input.tax_id.trim(),
      billing_email: input.billing_email.trim().toLowerCase(),
      billing_phone: input.billing_phone?.trim(),
      partner_type: input.partner_type,
      status: 'prospect',
      merchant_catalog_id: input.merchant_catalog_id?.trim(),
      saas_app_id: input.saas_app_id?.trim(),
    });
  }

  async listAccounts(): Promise<SponsorAccountRow[]> {
    return this.port.listAccounts();
  }

  async updateAccount(
    id: string,
    input: UpdateSponsorAccountInput,
  ): Promise<SponsorAccountRow> {
    const account = await this.port.findAccount(
      assertObjectId(id, 'account_id'),
    );
    if (!account) throw new NotFoundException('Sponsor account not found');

    const patch: SponsorAccountPatch = {};
    if (input.status !== undefined && input.status !== account.status) {
      if (
        !canTransition(
          SPONSOR_ACCOUNT_TRANSITIONS,
          account.status,
          input.status,
        )
      ) {
        throw new ConflictException({
          code: 'INVALID_ACCOUNT_TRANSITION',
          message: `Cannot transition account ${account.status} → ${input.status}`,
        });
      }
      patch.status = input.status;
    }
    if (input.legal_name !== undefined) {
      const legalName = input.legal_name.trim();
      if (legalName !== account.legal_name) patch.legal_name = legalName;
    }
    if (input.legal_name_th !== undefined) {
      const legalNameTh = input.legal_name_th.trim();
      if (legalNameTh !== account.legal_name_th) {
        patch.legal_name_th = legalNameTh;
      }
    }
    if (input.billing_email !== undefined) {
      const billingEmail = input.billing_email.trim().toLowerCase();
      if (billingEmail !== account.billing_email) {
        patch.billing_email = billingEmail;
      }
    }
    if (input.billing_phone !== undefined) {
      const billingPhone = input.billing_phone.trim();
      if (billingPhone !== account.billing_phone) {
        patch.billing_phone = billingPhone;
      }
    }
    if (input.merchant_catalog_id !== undefined) {
      const merchantCatalogId = input.merchant_catalog_id.trim();
      if (merchantCatalogId !== account.merchant_catalog_id) {
        patch.merchant_catalog_id = merchantCatalogId;
      }
    }
    if (input.saas_app_id !== undefined) {
      const saasAppId = input.saas_app_id.trim();
      if (saasAppId !== account.saas_app_id) patch.saas_app_id = saasAppId;
    }
    const write = await this.port.updateAccount(account._id, patch);
    return written(account, patch, write);
  }

  async createCampaign(
    input: CreateSponsorCampaignInput,
  ): Promise<SponsorCampaignRow> {
    const accountId = assertObjectId(input.account_id, 'account_id');
    if (!(await this.port.accountExists(accountId))) {
      throw new NotFoundException('Sponsor account not found');
    }
    if (!/^\d{4}-\d{2}$/.test(input.month)) {
      throw new BadRequestException('month must be YYYY-MM');
    }
    if (!Number.isInteger(input.slot_fee_satang) || input.slot_fee_satang < 0) {
      throw new BadRequestException(
        'slot_fee_satang must be a non-negative integer',
      );
    }

    if (input.cpa_type === 'fixed_thb') {
      if (
        !Number.isInteger(input.cpa_value_satang) ||
        (input.cpa_value_satang as number) < 0
      ) {
        throw new BadRequestException(
          'cpa_value_satang must be a non-negative integer for fixed_thb',
        );
      }
    } else if (input.cpa_type === 'percent_gmv') {
      if (
        !Number.isInteger(input.cpa_percent_bps) ||
        (input.cpa_percent_bps as number) < 0
      ) {
        throw new BadRequestException(
          'cpa_percent_bps must be a non-negative integer for percent_gmv',
        );
      }
    }

    return this.port.insertCampaign({
      account_id: accountId,
      quest_id: input.quest_id.trim(),
      month: input.month,
      sku: input.sku ?? 'spark',
      slot_fee_satang: input.slot_fee_satang,
      cpa_type: input.cpa_type,
      cpa_value_satang: input.cpa_value_satang,
      cpa_percent_bps: input.cpa_percent_bps,
      paid_converted_kicker_satang: input.paid_converted_kicker_satang,
      attr_window_days: input.attr_window_days,
      multiplier_cap: input.multiplier_cap,
      activated_definition: input.activated_definition?.trim(),
      margin_worksheet_url: input.margin_worksheet_url.trim(),
      status: 'draft',
      slot_exception_unpaid_live: false,
      source: input.source,
      offer_id: input.offer_id,
      merchant_id: input.merchant_id,
      deeplink: input.deeplink?.trim(),
    });
  }

  async listCampaigns(): Promise<SponsorCampaignRow[]> {
    return this.port.listCampaigns();
  }

  /** Kong approve: draft → pending_payment. Requires margin_worksheet_url. */
  async approveCampaign(id: string): Promise<SponsorCampaignRow> {
    const campaign = await this.requireCampaign(id);
    if (!campaign.margin_worksheet_url?.trim()) {
      throw new BadRequestException(
        'margin_worksheet_url required before approve',
      );
    }
    return this.transitionCampaign(campaign, 'pending_payment');
  }

  /**
   * PromptPay mark-slot-paid: pending_payment → paid, and marks the slot
   * invoice paid when present.
   */
  async markSlotPaid(
    id: string,
    opts?: { promptpay_ref?: string },
  ): Promise<SponsorCampaignRow> {
    const campaign = await this.requireCampaign(id);
    const updated = await this.transitionCampaign(campaign, 'paid');

    const slotInvoice = await this.port.findNewestSlotInvoice(campaign._id);
    if (slotInvoice && slotInvoice.status !== 'paid') {
      if (
        canTransition(SPONSOR_INVOICE_TRANSITIONS, slotInvoice.status, 'paid')
      ) {
        const patch: SponsorInvoicePatch = { status: 'paid' };
        if (opts?.promptpay_ref) {
          const promptpayRef = opts.promptpay_ref.trim();
          if (promptpayRef !== slotInvoice.promptpay_ref) {
            patch.promptpay_ref = promptpayRef;
          }
        }
        await this.port.updateInvoice(slotInvoice._id, patch);
      }
    }
    return updated;
  }

  async createMission(
    input: CreateSponsoredMissionInput,
  ): Promise<SponsoredMissionRow> {
    // #4938 (founder decision D12): members open this link through GET /go/:code
    // for a SaaS (`saas_redirect`) link, so a partner tracking link here would
    // bypass our own minting. It is refused when the mission is created, before
    // any link kind is attached. An affiliate mission that needs the offer's
    // own tracking link puts it in the campaign's `deeplink` (set when the
    // campaign is created), which the affiliate mint reads before this field
    // (sponsor-go.service.ts mintAndOverlay).
    if (isPartnerTrackingUrl(input.destination_url)) {
      throw new BadRequestException(
        `destination_url ${partnerTrackingUrlRefusal(input.destination_url)}`,
      );
    }
    const campaign = await this.requireCampaign(input.campaign_id);
    if (input.multiplier > campaign.multiplier_cap) {
      throw new BadRequestException(
        `multiplier ${input.multiplier} exceeds campaign.multiplier_cap ${campaign.multiplier_cap}`,
      );
    }
    return this.port.insertMission({
      campaign_id: campaign._id,
      merchant_id: input.merchant_id?.trim(),
      saas_app_id: input.saas_app_id?.trim(),
      title_th: input.title_th.trim(),
      title_en: input.title_en?.trim(),
      description_th: input.description_th?.trim(),
      cta_label_th: input.cta_label_th.trim(),
      creative_url: input.creative_url.trim(),
      destination_url: input.destination_url.trim(),
      multiplier: input.multiplier,
      sponsored_badge_required: input.sponsored_badge_required ?? true,
      placement: 'quest_board',
      status: 'draft',
    });
  }

  async listMissions(): Promise<SponsoredMissionRow[]> {
    return this.port.listMissions();
  }

  /**
   * Public Quest-board feed (#2465). Only `live` + `quest_board` missions with
   * an active link and badge requirement satisfied. Strips destination_url so
   * shoppers must hop through `/go/{code}` (Week A mint path).
   */
  async listLiveBoardMissions(): Promise<
    Array<{
      id: string;
      title_th: string;
      title_en?: string;
      cta_label_th: string;
      creative_url: string;
      multiplier: number;
      link_code: string;
      placement: 'quest_board';
    }>
  > {
    if (isSponsorKillAllEnabled() || !isSponsorQuestBoardPlacementEnabled()) {
      return [];
    }

    const missions = await this.port.listLiveBoardMissions();

    if (missions.length === 0) return [];

    const links = await this.port.listActiveLinks(missions.map((m) => m._id));

    const linkByMission = new Map<string, string>();
    for (const link of links) {
      const key = String(link.mission_id);
      if (!linkByMission.has(key)) {
        linkByMission.set(key, link.code);
      }
    }

    const rows: Array<{
      id: string;
      title_th: string;
      title_en?: string;
      cta_label_th: string;
      creative_url: string;
      multiplier: number;
      link_code: string;
      placement: 'quest_board';
    }> = [];

    for (const mission of missions) {
      const linkCode = linkByMission.get(String(mission._id));
      if (!linkCode) continue;
      rows.push({
        id: String(mission._id),
        title_th: mission.title_th,
        title_en: mission.title_en,
        cta_label_th: mission.cta_label_th,
        creative_url: mission.creative_url,
        multiplier: mission.multiplier,
        link_code: linkCode,
        placement: 'quest_board',
      });
    }

    return rows;
  }

  /**
   * Transition mission status. Live requires paid slot or exception, and
   * Sponsored badge requirement (#2465 AD-8).
   * `exception: true` sets campaign.slot_exception_unpaid_live (superadmin
   * only — enforced at controller) and writes an audit line.
   */
  async transitionMission(
    id: string,
    to: SponsoredMissionStatus,
    opts?: {
      exception?: boolean;
      actor?: AdminActor;
    },
  ): Promise<SponsoredMissionRow> {
    const mission = await this.requireMission(id);
    if (!canTransition(SPONSORED_MISSION_TRANSITIONS, mission.status, to)) {
      throw new ConflictException({
        code: 'INVALID_MISSION_TRANSITION',
        message: `Cannot transition mission ${mission.status} → ${to}`,
      });
    }

    if (to === 'live') {
      try {
        assertSponsoredBadgeGate({
          sponsoredBadgeRequired: mission.sponsored_badge_required === true,
        });
      } catch (error) {
        if (error instanceof SponsorBadgeGateError) {
          throw new ConflictException({
            code: error.code,
            message: error.message,
          });
        }
        throw error;
      }

      const campaign = await this.requireCampaign(String(mission.campaign_id));
      const exception =
        opts?.exception === true ||
        campaign.slot_exception_unpaid_live === true;
      try {
        assertMissionLiveGate({
          campaignSlotPaid: campaignStatusImpliesSlotPaid(campaign.status),
          slotExceptionUnpaidLive: exception,
        });
      } catch (error) {
        if (error instanceof SponsorLiveGateError) {
          throw new ConflictException({
            code: error.code,
            message: error.message,
          });
        }
        throw error;
      }

      if (opts?.exception === true && !campaign.slot_exception_unpaid_live) {
        await this.port.updateCampaign(campaign._id, {
          slot_exception_unpaid_live: true,
        });
        await this.auditLiveException(opts.actor, mission, campaign);
      }
    }

    const patch = { status: to };
    const write = await this.port.updateMission(mission._id, patch);
    return written(mission, patch, write);
  }

  async createLink(input: CreateSponsorLinkInput): Promise<SponsorLinkRow> {
    const mission = await this.requireMission(input.mission_id);
    const campaign = await this.requireCampaign(String(mission.campaign_id));

    const network =
      input.affiliate_network?.trim().toLowerCase() ||
      campaign.source ||
      undefined;
    const map = resolveSubidMap(network);
    if (input.destination_kind === 'affiliate_wrap' && !map) {
      throw new BadRequestException(
        'affiliate_wrap requires a known affiliate_network (involve|optimise|accesstrade|impact)',
      );
    }

    const code = generateLinkCode();
    return this.port.insertLink({
      mission_id: mission._id,
      code,
      destination_kind: input.destination_kind,
      affiliate_network: network,
      subid_map_json: map
        ? {
            network: map.network,
            click_id_param: map.click_id_param,
            protected_params: [...map.protected_params],
            notes: map.notes,
          }
        : undefined,
      is_active: true,
    });
  }

  async revokeLink(id: string): Promise<SponsorLinkRow> {
    const link = await this.port.findLink(assertObjectId(id, 'link_id'));
    if (!link) throw new NotFoundException('Sponsor link not found');
    const patch: SponsorLinkPatch = {};
    if (link.is_active !== false) patch.is_active = false;
    const write = await this.port.updateLink(link._id, patch);
    return written(link, patch, write);
  }

  async createSlotInvoice(
    input: CreateSlotInvoiceInput,
  ): Promise<SponsorInvoiceRow> {
    const campaign = await this.requireCampaign(input.campaign_id);
    if (!Number.isInteger(input.amount_satang) || input.amount_satang < 0) {
      throw new BadRequestException(
        'amount_satang must be a non-negative integer',
      );
    }
    return this.port.insertInvoice({
      campaign_id: campaign._id,
      kind: 'slot' satisfies SponsorInvoiceKind,
      amount_satang: input.amount_satang,
      vat_satang: input.vat_satang,
      currency: 'THB',
      status: 'draft',
      promptpay_ref: input.promptpay_ref?.trim(),
      prepared_by: input.prepared_by.trim(),
      entity_legal_name: SPONSOR_ENTITY_LEGAL_NAME,
      entity_reg: SPONSOR_ENTITY_REG,
    });
  }

  async listInvoices(): Promise<SponsorInvoiceRow[]> {
    return this.port.listInvoices();
  }

  /**
   * Mark invoice paid — slot only. CPA issued/paid → 409 locked until #2466.
   */
  async markInvoicePaid(id: string): Promise<SponsorInvoiceRow> {
    const invoice = await this.port.findInvoice(
      assertObjectId(id, 'invoice_id'),
    );
    if (!invoice) throw new NotFoundException('Sponsor invoice not found');

    if (invoice.kind === 'cpa' && invoice.status !== 'issued') {
      throw new ConflictException({
        code: 'CPA_INVOICE_REQUIRES_ISSUED',
        message:
          'CPA invoice must be Wut-signed (issued) before mark-paid (#2466)',
      });
    }

    if (invoice.status === 'paid') return invoice;
    if (!canTransition(SPONSOR_INVOICE_TRANSITIONS, invoice.status, 'paid')) {
      throw new ConflictException({
        code: 'INVALID_INVOICE_TRANSITION',
        message: `Cannot mark invoice ${invoice.status} → paid`,
      });
    }
    const patch: SponsorInvoicePatch = { status: 'paid' };
    const write = await this.port.updateInvoice(invoice._id, patch);
    const paid = written(invoice, patch, write);

    const campaign = await this.port.findCampaign(invoice.campaign_id);
    if (
      campaign &&
      campaign.status === 'pending_payment' &&
      canTransition(SPONSOR_CAMPAIGN_TRANSITIONS, campaign.status, 'paid')
    ) {
      await this.port.updateCampaign(campaign._id, { status: 'paid' });
    }
    return paid;
  }

  /**
   * Kong brand month-close CSV (#2466). Aggregates only; PII columns fail closed.
   */
  async buildBrandMonthCloseCsv(campaignId: string): Promise<string> {
    const { terms, events } = await this.loadMonthCloseSource(campaignId);
    try {
      return renderBrandMonthCloseCsv(terms, events);
    } catch (error) {
      if (error instanceof SponsorCsvPiiError) {
        throw new ConflictException({
          code: error.code,
          message: error.message,
          columns: error.columns,
        });
      }
      throw error;
    }
  }

  /**
   * Internal Kong→Wut month-close CSV (#2466). Still aggregates; never PII.
   */
  async buildInternalMonthCloseCsv(campaignId: string): Promise<string> {
    const { terms, events } = await this.loadMonthCloseSource(campaignId);
    try {
      return renderInternalMonthCloseCsv(terms, events);
    } catch (error) {
      if (error instanceof SponsorCsvPiiError) {
        throw new ConflictException({
          code: error.code,
          message: error.message,
          columns: error.columns,
        });
      }
      throw error;
    }
  }

  async createCpaInvoice(
    input: CreateCpaInvoiceInput,
  ): Promise<SponsorInvoiceRow> {
    const campaign = await this.requireCampaign(input.campaign_id);
    if (!Number.isInteger(input.amount_satang) || input.amount_satang < 0) {
      throw new BadRequestException(
        'amount_satang must be a non-negative integer',
      );
    }
    return this.port.insertInvoice({
      campaign_id: campaign._id,
      kind: 'cpa' satisfies SponsorInvoiceKind,
      amount_satang: input.amount_satang,
      vat_satang: input.vat_satang,
      currency: 'THB',
      status: 'draft',
      promptpay_ref: undefined,
      prepared_by: input.prepared_by.trim(),
      entity_legal_name: SPONSOR_ENTITY_LEGAL_NAME,
      entity_reg: SPONSOR_ENTITY_REG,
    });
  }

  /**
   * Kong submits CPA draft → pending_signoff and attaches month-close CSV paths.
   */
  async submitInvoiceForSignoff(id: string): Promise<SponsorInvoiceRow> {
    const invoice = await this.port.findInvoice(
      assertObjectId(id, 'invoice_id'),
    );
    if (!invoice) throw new NotFoundException('Sponsor invoice not found');
    if (invoice.kind !== 'cpa') {
      throw new BadRequestException('Only CPA invoices require Wut sign-off');
    }
    if (
      !canTransition(
        SPONSOR_INVOICE_TRANSITIONS,
        invoice.status,
        'pending_signoff',
      )
    ) {
      throw new ConflictException({
        code: 'INVALID_INVOICE_TRANSITION',
        message: `Cannot submit invoice ${invoice.status} → pending_signoff`,
      });
    }

    const campaignId = String(invoice.campaign_id);
    await this.buildBrandMonthCloseCsv(campaignId);
    await this.buildInternalMonthCloseCsv(campaignId);
    const patch: SponsorInvoicePatch = {};
    const brandPath = `sponsor/month-close/${campaignId}/brand.csv`;
    if (brandPath !== invoice.csv_brand_path) patch.csv_brand_path = brandPath;
    const internalPath = `sponsor/month-close/${campaignId}/internal.csv`;
    if (internalPath !== invoice.csv_internal_path) {
      patch.csv_internal_path = internalPath;
    }
    patch.status = 'pending_signoff';
    const write = await this.port.updateInvoice(invoice._id, patch);
    return written(invoice, patch, write);
  }

  /**
   * Wut sign-off: pending_signoff → issued. Superadmin-only at controller.
   */
  async signOffInvoice(
    id: string,
    actor: AdminActor,
  ): Promise<SponsorInvoiceRow> {
    const invoice = await this.port.findInvoice(
      assertObjectId(id, 'invoice_id'),
    );
    if (!invoice) throw new NotFoundException('Sponsor invoice not found');
    if (invoice.kind !== 'cpa') {
      throw new BadRequestException('Only CPA invoices use Wut sign-off');
    }
    if (!canTransition(SPONSOR_INVOICE_TRANSITIONS, invoice.status, 'issued')) {
      throw new ConflictException({
        code: 'INVALID_INVOICE_TRANSITION',
        message: `Cannot sign off invoice ${invoice.status} → issued`,
      });
    }
    if (!invoice.csv_brand_path || !invoice.csv_internal_path) {
      throw new ConflictException({
        code: 'CPA_INVOICE_CSV_REQUIRED',
        message: 'Kong must submit month-close CSV before Wut sign-off',
      });
    }

    const patch: SponsorInvoicePatch = { status: 'issued' };
    if (actor.id !== invoice.signed_off_by) patch.signed_off_by = actor.id;
    const signedOffAt = new Date();
    if (!sameInstant(invoice.signed_off_at, signedOffAt)) {
      patch.signed_off_at = signedOffAt;
    }
    const write = await this.port.updateInvoice(invoice._id, patch);
    return written(invoice, patch, write);
  }

  private async loadMonthCloseSource(campaignId: string): Promise<{
    terms: MonthCloseCampaignTerms;
    events: MonthCloseEventRow[];
  }> {
    const campaign = await this.requireCampaign(campaignId);
    const cpaType =
      campaign.cpa_type === 'percent_gmv' ? 'percent_gmv' : 'fixed_thb';
    const terms: MonthCloseCampaignTerms = {
      month: campaign.month,
      quest_id: campaign.quest_id,
      campaign_id: String(campaign._id),
      cpa_type: cpaType,
      cpa_value_satang: campaign.cpa_value_satang,
      cpa_percent_bps: campaign.cpa_percent_bps,
      slot_fee_satang: campaign.slot_fee_satang,
    };

    const raw = await this.port.listCampaignEvents(campaign._id);

    const events: MonthCloseEventRow[] = raw.map((row) => ({
      type: String(row.type),
      mission_id: String(row.mission_id),
      quest_id: String(row.quest_id ?? campaign.quest_id),
      sponsor_campaign_id: String(row.sponsor_campaign_id ?? campaign._id),
      gmv_satang:
        typeof row.gmv_satang === 'number' ? row.gmv_satang : undefined,
      billable: row.billable === true,
      sandbox: row.sandbox === true,
    }));

    return { terms, events };
  }

  /**
   * Partner/admin list — strips user_id_internal and user_ref (PII fence).
   */
  async listEvents(limit = 100): Promise<Record<string, unknown>[]> {
    const capped = Math.min(Math.max(1, limit), 500);
    const rows = await this.port.listRecentEvents(capped);
    return rows.map((row) => this.stripEventPii(row));
  }

  stripEventPii(row: Record<string, unknown>): Record<string, unknown> {
    const { user_id_internal: _uid, user_ref: _ref, ...safe } = row;
    return safe;
  }

  private async requireCampaign(id: string): Promise<SponsorCampaignRow> {
    const campaign = await this.port.findCampaign(
      assertObjectId(id, 'campaign_id'),
    );
    if (!campaign) throw new NotFoundException('Sponsor campaign not found');
    return campaign;
  }

  private async requireMission(id: string): Promise<SponsoredMissionRow> {
    const mission = await this.port.findMission(
      assertObjectId(id, 'mission_id'),
    );
    if (!mission) throw new NotFoundException('Sponsored mission not found');
    return mission;
  }

  private async transitionCampaign(
    campaign: SponsorCampaignRow,
    to: SponsorCampaignStatus,
  ): Promise<SponsorCampaignRow> {
    if (!canTransition(SPONSOR_CAMPAIGN_TRANSITIONS, campaign.status, to)) {
      throw new ConflictException({
        code: 'INVALID_CAMPAIGN_TRANSITION',
        message: `Cannot transition campaign ${campaign.status} → ${to}`,
      });
    }
    const patch = { status: to };
    const write = await this.port.updateCampaign(campaign._id, patch);
    return written(campaign, patch, write);
  }

  private async auditLiveException(
    actor: AdminActor | undefined,
    mission: SponsoredMissionRow,
    campaign: SponsorCampaignRow,
  ): Promise<void> {
    const summary = `sponsor_live_unpaid_exception actor=${actor?.id ?? 'unknown'} mission=${String(mission._id)} campaign=${String(campaign._id)}`;
    this.logger.warn(summary);
    if (!this.adminActivity || !actor) return;
    try {
      await this.adminActivity.append({
        actor_type: 'admin',
        actor_id: actor.id,
        actor_label: actor.label,
        action: 'sponsor_live_unpaid_exception',
        entity_type: 'sponsored_mission',
        entity_id: String(mission._id),
        summary,
        metadata: {
          campaign_id: String(campaign._id),
          slot_exception_unpaid_live: true,
        },
      });
    } catch (error) {
      this.logger.error(
        `Failed to append sponsor live-exception audit: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
      throw error;
    }
  }
}
