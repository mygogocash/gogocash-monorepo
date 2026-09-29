import { randomBytes } from 'node:crypto';

import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { InjectConnection, InjectModel } from '@nestjs/mongoose';
import { Connection, Model, Types } from 'mongoose';

import { AdminActivityService } from 'src/admin/activity/admin-activity.service';
import type { AdminActor } from 'src/admin/activity/admin-activity.actor';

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
import {
  AttributionEvent,
  type AttributionEventDocument,
} from './schemas/attribution-event.schema';
import {
  SponsorAccount,
  type SponsorAccountDocument,
} from './schemas/sponsor-account.schema';
import {
  SponsorCampaign,
  type SponsorCampaignAffiliateSource,
  type SponsorCampaignDocument,
} from './schemas/sponsor-campaign.schema';
import {
  SponsorInvoice,
  type SponsorInvoiceDocument,
} from './schemas/sponsor-invoice.schema';
import {
  SponsorLink,
  type SponsorLinkDocument,
} from './schemas/sponsor-link.schema';
import {
  SponsoredMission,
  type SponsoredMissionDocument,
} from './schemas/sponsored-mission.schema';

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

function asObjectId(id: string, label: string): Types.ObjectId {
  if (!Types.ObjectId.isValid(id)) {
    throw new BadRequestException(`Invalid ${label}`);
  }
  return new Types.ObjectId(id);
}

function generateLinkCode(): string {
  return randomBytes(9).toString('base64url');
}

/**
 * Admin CRUD for sponsor objects (#2464). Money is satang integers.
 * Live gate uses assertMissionLiveGate from sponsor.contract.
 *
 * Callers: sponsor.admin.controller.ts, sponsor.service.spec.ts,
 * sponsor.module.ts providers.
 */
@Injectable()
export class SponsorService {
  private readonly logger = new Logger(SponsorService.name);

  constructor(
    @InjectModel(SponsorAccount.name)
    private readonly accountModel: Model<SponsorAccountDocument>,
    @InjectModel(SponsorCampaign.name)
    private readonly campaignModel: Model<SponsorCampaignDocument>,
    @InjectModel(SponsoredMission.name)
    private readonly missionModel: Model<SponsoredMissionDocument>,
    @InjectModel(SponsorLink.name)
    private readonly linkModel: Model<SponsorLinkDocument>,
    @InjectModel(AttributionEvent.name)
    private readonly eventModel: Model<AttributionEventDocument>,
    @InjectModel(SponsorInvoice.name)
    private readonly invoiceModel: Model<SponsorInvoiceDocument>,
    @InjectConnection() private readonly connection: Connection,
    @Optional() private readonly adminActivity?: AdminActivityService,
  ) {}

  async createAccount(
    input: CreateSponsorAccountInput,
  ): Promise<SponsorAccountDocument> {
    return this.accountModel.create({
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

  async listAccounts(): Promise<SponsorAccountDocument[]> {
    return this.accountModel.find().sort({ createdAt: -1 }).exec();
  }

  async updateAccount(
    id: string,
    input: UpdateSponsorAccountInput,
  ): Promise<SponsorAccountDocument> {
    const account = await this.accountModel.findById(
      asObjectId(id, 'account_id'),
    );
    if (!account) throw new NotFoundException('Sponsor account not found');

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
      account.status = input.status;
    }
    if (input.legal_name !== undefined) {
      account.legal_name = input.legal_name.trim();
    }
    if (input.legal_name_th !== undefined) {
      account.legal_name_th = input.legal_name_th.trim();
    }
    if (input.billing_email !== undefined) {
      account.billing_email = input.billing_email.trim().toLowerCase();
    }
    if (input.billing_phone !== undefined) {
      account.billing_phone = input.billing_phone.trim();
    }
    if (input.merchant_catalog_id !== undefined) {
      account.merchant_catalog_id = input.merchant_catalog_id.trim();
    }
    if (input.saas_app_id !== undefined) {
      account.saas_app_id = input.saas_app_id.trim();
    }
    await account.save();
    return account;
  }

  async createCampaign(
    input: CreateSponsorCampaignInput,
  ): Promise<SponsorCampaignDocument> {
    const accountId = asObjectId(input.account_id, 'account_id');
    const account = await this.accountModel.findById(accountId).lean();
    if (!account) throw new NotFoundException('Sponsor account not found');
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

    return this.campaignModel.create({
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

  async listCampaigns(): Promise<SponsorCampaignDocument[]> {
    return this.campaignModel.find().sort({ createdAt: -1 }).exec();
  }

  /** Kong approve: draft → pending_payment. Requires margin_worksheet_url. */
  async approveCampaign(id: string): Promise<SponsorCampaignDocument> {
    const campaign = await this.requireCampaign(id);
    if (!campaign.margin_worksheet_url?.trim()) {
      throw new BadRequestException(
        'margin_worksheet_url required before approve',
      );
    }
    return this.transitionCampaign(campaign, 'pending_payment');
  }

  /**
   * PromptPay mark-slot-paid: pending_payment → paid, and marks the latest slot
   * invoice paid when present.
   *
   * ONE TRANSACTION, CONDITIONAL WRITES. The campaign moving to `paid` and its
   * slot invoice recording the payment commit together or not at all, so a
   * failed invoice write can no longer leave a campaign `paid` with an unpaid
   * invoice (the old code saved the campaign first, then the invoice).
   *
   * The campaign write is conditional on the status this request read, so two
   * operators pressing the button at once cannot both succeed: the second
   * write conflicts, the driver retries its callback, the retry matches
   * nothing and the request answers 409 without touching the invoice. A repeat
   * after success answers 409 from the transition check, as before.
   */
  async markSlotPaid(
    id: string,
    opts?: { promptpay_ref?: string },
  ): Promise<SponsorCampaignDocument> {
    const campaign = await this.requireCampaign(id);
    const from = campaign.status;
    this.assertCampaignTransition(from, 'paid');
    const rawRef = opts?.promptpay_ref;
    const promptpayRef =
      typeof rawRef === 'string' && rawRef.trim() ? rawRef.trim() : undefined;

    const session = await this.connection.startSession();
    try {
      return await session.withTransaction(async () => {
        const updated = await this.campaignModel
          .findOneAndUpdate(
            { _id: campaign._id, status: from },
            { $set: { status: 'paid' } },
            { returnDocument: 'after', session },
          )
          .exec();
        if (!updated) {
          throw new ConflictException({
            code: 'CAMPAIGN_STATUS_CHANGED',
            message: `Campaign is no longer ${from}; refresh and retry`,
          });
        }

        const slotInvoice = await this.invoiceModel
          .findOne({ campaign_id: campaign._id, kind: 'slot' })
          .sort({ createdAt: -1 })
          .session(session)
          .exec();
        if (
          !slotInvoice ||
          slotInvoice.status === 'paid' ||
          !canTransition(
            SPONSOR_INVOICE_TRANSITIONS,
            slotInvoice.status,
            'paid',
          )
        ) {
          return updated;
        }
        const paid = await this.invoiceModel
          .updateOne(
            { _id: slotInvoice._id, status: slotInvoice.status },
            {
              $set: {
                status: 'paid',
                ...(promptpayRef ? { promptpay_ref: promptpayRef } : {}),
              },
            },
            { session },
          )
          .exec();
        if (!paid.modifiedCount) {
          // Rolls the campaign transition back with it.
          throw new ConflictException({
            code: 'SLOT_INVOICE_STATUS_CHANGED',
            message: 'Slot invoice changed while marking paid; retry',
          });
        }
        return updated;
      });
    } finally {
      await session.endSession();
    }
  }

  async createMission(
    input: CreateSponsoredMissionInput,
  ): Promise<SponsoredMissionDocument> {
    const campaign = await this.requireCampaign(input.campaign_id);
    if (input.multiplier > campaign.multiplier_cap) {
      throw new BadRequestException(
        `multiplier ${input.multiplier} exceeds campaign.multiplier_cap ${campaign.multiplier_cap}`,
      );
    }
    return this.missionModel.create({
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

  async listMissions(): Promise<SponsoredMissionDocument[]> {
    return this.missionModel.find().sort({ createdAt: -1 }).exec();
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

    const missions = await this.missionModel
      .find({
        status: 'live',
        placement: 'quest_board',
        sponsored_badge_required: true,
      })
      .sort({ updatedAt: -1 })
      .exec();

    if (missions.length === 0) return [];

    const missionIds = missions.map((m) => m._id);
    const links = await this.linkModel
      .find({
        mission_id: { $in: missionIds },
        is_active: true,
      })
      .exec();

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
  ): Promise<SponsoredMissionDocument> {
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
        campaign.slot_exception_unpaid_live = true;
        await campaign.save();
        await this.auditLiveException(opts.actor, mission, campaign);
      }
    }

    mission.status = to;
    await mission.save();
    return mission;
  }

  async createLink(
    input: CreateSponsorLinkInput,
  ): Promise<SponsorLinkDocument> {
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
    return this.linkModel.create({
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

  async revokeLink(id: string): Promise<SponsorLinkDocument> {
    const link = await this.linkModel.findById(asObjectId(id, 'link_id'));
    if (!link) throw new NotFoundException('Sponsor link not found');
    link.is_active = false;
    await link.save();
    return link;
  }

  async createSlotInvoice(
    input: CreateSlotInvoiceInput,
  ): Promise<SponsorInvoiceDocument> {
    const campaign = await this.requireCampaign(input.campaign_id);
    if (!Number.isInteger(input.amount_satang) || input.amount_satang < 0) {
      throw new BadRequestException(
        'amount_satang must be a non-negative integer',
      );
    }
    return this.invoiceModel.create({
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

  async listInvoices(): Promise<SponsorInvoiceDocument[]> {
    return this.invoiceModel.find().sort({ createdAt: -1 }).exec();
  }

  /**
   * Mark invoice paid — slot only. CPA issued/paid → 409 locked until #2466.
   */
  async markInvoicePaid(id: string): Promise<SponsorInvoiceDocument> {
    const invoice = await this.invoiceModel.findById(
      asObjectId(id, 'invoice_id'),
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
    invoice.status = 'paid';
    await invoice.save();

    const campaign = await this.campaignModel.findById(invoice.campaign_id);
    if (
      campaign &&
      campaign.status === 'pending_payment' &&
      canTransition(SPONSOR_CAMPAIGN_TRANSITIONS, campaign.status, 'paid')
    ) {
      campaign.status = 'paid';
      await campaign.save();
    }
    return invoice;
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
  ): Promise<SponsorInvoiceDocument> {
    const campaign = await this.requireCampaign(input.campaign_id);
    if (!Number.isInteger(input.amount_satang) || input.amount_satang < 0) {
      throw new BadRequestException(
        'amount_satang must be a non-negative integer',
      );
    }
    return this.invoiceModel.create({
      campaign_id: campaign._id,
      kind: 'cpa' satisfies SponsorInvoiceKind,
      amount_satang: input.amount_satang,
      vat_satang: input.vat_satang,
      currency: 'THB',
      status: 'draft',
      prepared_by: input.prepared_by.trim(),
      entity_legal_name: SPONSOR_ENTITY_LEGAL_NAME,
      entity_reg: SPONSOR_ENTITY_REG,
    });
  }

  /**
   * Kong submits CPA draft → pending_signoff and attaches month-close CSV paths.
   */
  async submitInvoiceForSignoff(id: string): Promise<SponsorInvoiceDocument> {
    const invoice = await this.invoiceModel.findById(
      asObjectId(id, 'invoice_id'),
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
    invoice.csv_brand_path = `sponsor/month-close/${campaignId}/brand.csv`;
    invoice.csv_internal_path = `sponsor/month-close/${campaignId}/internal.csv`;
    invoice.status = 'pending_signoff';
    await invoice.save();
    return invoice;
  }

  /**
   * Wut sign-off: pending_signoff → issued. Superadmin-only at controller.
   */
  async signOffInvoice(
    id: string,
    actor: AdminActor,
  ): Promise<SponsorInvoiceDocument> {
    const invoice = await this.invoiceModel.findById(
      asObjectId(id, 'invoice_id'),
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

    invoice.status = 'issued';
    invoice.signed_off_by = actor.id;
    invoice.signed_off_at = new Date();
    await invoice.save();
    return invoice;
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

    const raw = await this.eventModel
      .find({ sponsor_campaign_id: campaign._id })
      .lean()
      .exec();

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
    const rows = await this.eventModel
      .find()
      .sort({ occurred_at: -1 })
      .limit(capped)
      .lean()
      .exec();
    return rows.map((row) =>
      this.stripEventPii(row as unknown as Record<string, unknown>),
    );
  }

  stripEventPii(row: Record<string, unknown>): Record<string, unknown> {
    const { user_id_internal: _uid, user_ref: _ref, ...safe } = row;
    return safe;
  }

  private async requireCampaign(id: string): Promise<SponsorCampaignDocument> {
    const campaign = await this.campaignModel.findById(
      asObjectId(id, 'campaign_id'),
    );
    if (!campaign) throw new NotFoundException('Sponsor campaign not found');
    return campaign;
  }

  private async requireMission(id: string): Promise<SponsoredMissionDocument> {
    const mission = await this.missionModel.findById(
      asObjectId(id, 'mission_id'),
    );
    if (!mission) throw new NotFoundException('Sponsored mission not found');
    return mission;
  }

  private async transitionCampaign(
    campaign: SponsorCampaignDocument,
    to: SponsorCampaignStatus,
  ): Promise<SponsorCampaignDocument> {
    this.assertCampaignTransition(campaign.status, to);
    campaign.status = to;
    await campaign.save();
    return campaign;
  }

  private assertCampaignTransition(
    from: SponsorCampaignStatus,
    to: SponsorCampaignStatus,
  ): void {
    if (!canTransition(SPONSOR_CAMPAIGN_TRANSITIONS, from, to)) {
      throw new ConflictException({
        code: 'INVALID_CAMPAIGN_TRANSITION',
        message: `Cannot transition campaign ${from} → ${to}`,
      });
    }
  }

  private async auditLiveException(
    actor: AdminActor | undefined,
    mission: SponsoredMissionDocument,
    campaign: SponsorCampaignDocument,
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
