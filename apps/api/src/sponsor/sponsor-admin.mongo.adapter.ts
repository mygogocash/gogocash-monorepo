import { Injectable, type Provider } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Error as MongooseError, Types, type Model } from 'mongoose';

import { AttributionEvent } from './schemas/attribution-event.schema';
import { SponsorAccount } from './schemas/sponsor-account.schema';
import { SponsorCampaign } from './schemas/sponsor-campaign.schema';
import { SponsorInvoice } from './schemas/sponsor-invoice.schema';
import { SponsorLink } from './schemas/sponsor-link.schema';
import { SponsoredMission } from './schemas/sponsored-mission.schema';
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

const objectId = (id: string): Types.ObjectId => new Types.ObjectId(id);

/**
 * `SponsorAdminPort` on MongoDB, the six sponsor collections (#6397 Part 5).
 * Each method sends the query SponsorService sent before the move, call for
 * call: the same filter, sort, limit, lean or hydrated read, and the same
 * `.exec()` or none. A hydrated read answers the document's own `toObject()`
 * with its default options. A write sends one `updateOne` that sets the
 * patch and `updatedAt`, which is the update the save it replaces sent. A
 * store error is rethrown as it is, and nothing is logged.
 */
@Injectable()
export class MongoSponsorAdminAdapter extends SponsorAdminPort {
  constructor(
    @InjectModel(SponsorAccount.name)
    private readonly accounts: Model<SponsorAccount>,
    @InjectModel(SponsorCampaign.name)
    private readonly campaigns: Model<SponsorCampaign>,
    @InjectModel(SponsoredMission.name)
    private readonly missions: Model<SponsoredMission>,
    @InjectModel(SponsorLink.name)
    private readonly links: Model<SponsorLink>,
    @InjectModel(AttributionEvent.name)
    private readonly events: Model<AttributionEvent>,
    @InjectModel(SponsorInvoice.name)
    private readonly invoices: Model<SponsorInvoice>,
  ) {
    super();
  }

  async insertAccount(account: NewSponsorAccount): Promise<SponsorAccountRow> {
    const doc = await this.accounts.create({
      legal_name: account.legal_name,
      legal_name_th: account.legal_name_th,
      tax_id: account.tax_id,
      billing_email: account.billing_email,
      billing_phone: account.billing_phone,
      partner_type: account.partner_type,
      status: account.status,
      merchant_catalog_id: account.merchant_catalog_id,
      saas_app_id: account.saas_app_id,
    });
    return rowOf<SponsorAccountRow>(doc);
  }

  async listAccounts(): Promise<SponsorAccountRow[]> {
    const docs = await this.accounts.find().sort({ createdAt: -1 }).exec();
    return docs.map((doc) => rowOf<SponsorAccountRow>(doc));
  }

  async findAccount(id: string): Promise<SponsorAccountRow | null> {
    const doc = await this.accounts.findById(objectId(id));
    return doc ? rowOf<SponsorAccountRow>(doc) : null;
  }

  async accountExists(id: string): Promise<boolean> {
    const account = await this.accounts.findById(objectId(id)).lean();
    return Boolean(account);
  }

  async updateAccount(
    id: string,
    patch: SponsorAccountPatch,
  ): Promise<SponsorWrite> {
    const _id = objectId(id);
    const set = fieldsOf(patch);
    if (!set) {
      // Nothing to store, and the check the save it replaces sent.
      if (!(await this.accounts.exists({ _id }))) {
        throw notFound(this.accounts.modelName, _id);
      }
      return { updatedAt: null };
    }
    const updatedAt = new Date();
    const result = await this.accounts.updateOne(
      { _id },
      { $set: { ...set, updatedAt } },
      UPDATE_OPTIONS,
    );
    if (result.matchedCount === 0) throw notFound(this.accounts.modelName, _id);
    return { updatedAt };
  }

  async insertCampaign(
    campaign: NewSponsorCampaign,
  ): Promise<SponsorCampaignRow> {
    const doc = await this.campaigns.create({
      account_id: objectId(campaign.account_id),
      quest_id: campaign.quest_id,
      month: campaign.month,
      sku: campaign.sku,
      slot_fee_satang: campaign.slot_fee_satang,
      cpa_type: campaign.cpa_type,
      cpa_value_satang: campaign.cpa_value_satang,
      cpa_percent_bps: campaign.cpa_percent_bps,
      paid_converted_kicker_satang: campaign.paid_converted_kicker_satang,
      attr_window_days: campaign.attr_window_days,
      multiplier_cap: campaign.multiplier_cap,
      activated_definition: campaign.activated_definition,
      margin_worksheet_url: campaign.margin_worksheet_url,
      status: campaign.status,
      slot_exception_unpaid_live: campaign.slot_exception_unpaid_live,
      source: campaign.source,
      offer_id: campaign.offer_id,
      merchant_id: campaign.merchant_id,
      deeplink: campaign.deeplink,
    });
    return rowOf<SponsorCampaignRow>(doc);
  }

  async listCampaigns(): Promise<SponsorCampaignRow[]> {
    const docs = await this.campaigns.find().sort({ createdAt: -1 }).exec();
    return docs.map((doc) => rowOf<SponsorCampaignRow>(doc));
  }

  async findCampaign(id: string): Promise<SponsorCampaignRow | null> {
    const doc = await this.campaigns.findById(objectId(id));
    return doc ? rowOf<SponsorCampaignRow>(doc) : null;
  }

  async updateCampaign(
    id: string,
    patch: SponsorCampaignPatch,
  ): Promise<SponsorWrite> {
    const _id = objectId(id);
    const set = fieldsOf(patch);
    if (!set) {
      // Nothing to store, and the check the save it replaces sent.
      if (!(await this.campaigns.exists({ _id }))) {
        throw notFound(this.campaigns.modelName, _id);
      }
      return { updatedAt: null };
    }
    const updatedAt = new Date();
    const result = await this.campaigns.updateOne(
      { _id },
      { $set: { ...set, updatedAt } },
      UPDATE_OPTIONS,
    );
    if (result.matchedCount === 0)
      throw notFound(this.campaigns.modelName, _id);
    return { updatedAt };
  }

  async insertMission(
    mission: NewSponsoredMission,
  ): Promise<SponsoredMissionRow> {
    const doc = await this.missions.create({
      campaign_id: objectId(mission.campaign_id),
      merchant_id: mission.merchant_id,
      saas_app_id: mission.saas_app_id,
      title_th: mission.title_th,
      title_en: mission.title_en,
      description_th: mission.description_th,
      cta_label_th: mission.cta_label_th,
      creative_url: mission.creative_url,
      destination_url: mission.destination_url,
      multiplier: mission.multiplier,
      sponsored_badge_required: mission.sponsored_badge_required,
      placement: mission.placement,
      status: mission.status,
    });
    return rowOf<SponsoredMissionRow>(doc);
  }

  async listMissions(): Promise<SponsoredMissionRow[]> {
    const docs = await this.missions.find().sort({ createdAt: -1 }).exec();
    return docs.map((doc) => rowOf<SponsoredMissionRow>(doc));
  }

  async findMission(id: string): Promise<SponsoredMissionRow | null> {
    const doc = await this.missions.findById(objectId(id));
    return doc ? rowOf<SponsoredMissionRow>(doc) : null;
  }

  async updateMission(
    id: string,
    patch: SponsoredMissionPatch,
  ): Promise<SponsorWrite> {
    const _id = objectId(id);
    const set = fieldsOf(patch);
    if (!set) {
      // Nothing to store, and the check the save it replaces sent.
      if (!(await this.missions.exists({ _id }))) {
        throw notFound(this.missions.modelName, _id);
      }
      return { updatedAt: null };
    }
    const updatedAt = new Date();
    const result = await this.missions.updateOne(
      { _id },
      { $set: { ...set, updatedAt } },
      UPDATE_OPTIONS,
    );
    if (result.matchedCount === 0) throw notFound(this.missions.modelName, _id);
    return { updatedAt };
  }

  async listLiveBoardMissions(): Promise<SponsoredMissionRow[]> {
    const docs = await this.missions
      .find({
        status: 'live',
        placement: 'quest_board',
        sponsored_badge_required: true,
      })
      .sort({ updatedAt: -1 })
      .exec();
    return docs.map((doc) => rowOf<SponsoredMissionRow>(doc));
  }

  async insertLink(link: NewSponsorLink): Promise<SponsorLinkRow> {
    const doc = await this.links.create({
      mission_id: objectId(link.mission_id),
      code: link.code,
      destination_kind: link.destination_kind,
      affiliate_network: link.affiliate_network,
      subid_map_json: link.subid_map_json,
      is_active: link.is_active,
    });
    return rowOf<SponsorLinkRow>(doc);
  }

  async findLink(id: string): Promise<SponsorLinkRow | null> {
    const doc = await this.links.findById(objectId(id));
    return doc ? rowOf<SponsorLinkRow>(doc) : null;
  }

  async updateLink(id: string, patch: SponsorLinkPatch): Promise<SponsorWrite> {
    const _id = objectId(id);
    const set = fieldsOf(patch);
    if (!set) {
      // Nothing to store, and the check the save it replaces sent.
      if (!(await this.links.exists({ _id }))) {
        throw notFound(this.links.modelName, _id);
      }
      return { updatedAt: null };
    }
    const updatedAt = new Date();
    const result = await this.links.updateOne(
      { _id },
      { $set: { ...set, updatedAt } },
      UPDATE_OPTIONS,
    );
    if (result.matchedCount === 0) throw notFound(this.links.modelName, _id);
    return { updatedAt };
  }

  async listActiveLinks(
    missionIds: readonly string[],
  ): Promise<SponsorLinkRow[]> {
    const docs = await this.links
      .find({
        mission_id: { $in: missionIds.map((id) => objectId(id)) },
        is_active: true,
      })
      .exec();
    return docs.map((doc) => rowOf<SponsorLinkRow>(doc));
  }

  async insertInvoice(invoice: NewSponsorInvoice): Promise<SponsorInvoiceRow> {
    const doc = await this.invoices.create({
      campaign_id: objectId(invoice.campaign_id),
      kind: invoice.kind,
      amount_satang: invoice.amount_satang,
      vat_satang: invoice.vat_satang,
      currency: invoice.currency,
      status: invoice.status,
      promptpay_ref: invoice.promptpay_ref,
      prepared_by: invoice.prepared_by,
      entity_legal_name: invoice.entity_legal_name,
      entity_reg: invoice.entity_reg,
    });
    return rowOf<SponsorInvoiceRow>(doc);
  }

  async listInvoices(): Promise<SponsorInvoiceRow[]> {
    const docs = await this.invoices.find().sort({ createdAt: -1 }).exec();
    return docs.map((doc) => rowOf<SponsorInvoiceRow>(doc));
  }

  async findInvoice(id: string): Promise<SponsorInvoiceRow | null> {
    const doc = await this.invoices.findById(objectId(id));
    return doc ? rowOf<SponsorInvoiceRow>(doc) : null;
  }

  async findNewestSlotInvoice(
    campaignId: string,
  ): Promise<SponsorInvoiceRow | null> {
    const doc = await this.invoices
      .findOne({ campaign_id: objectId(campaignId), kind: 'slot' })
      .sort({ createdAt: -1 })
      .exec();
    return doc ? rowOf<SponsorInvoiceRow>(doc) : null;
  }

  async updateInvoice(
    id: string,
    patch: SponsorInvoicePatch,
  ): Promise<SponsorWrite> {
    const _id = objectId(id);
    const set = fieldsOf(patch);
    if (!set) {
      // Nothing to store, and the check the save it replaces sent.
      if (!(await this.invoices.exists({ _id }))) {
        throw notFound(this.invoices.modelName, _id);
      }
      return { updatedAt: null };
    }
    const updatedAt = new Date();
    const result = await this.invoices.updateOne(
      { _id },
      { $set: { ...set, updatedAt } },
      UPDATE_OPTIONS,
    );
    if (result.matchedCount === 0) throw notFound(this.invoices.modelName, _id);
    return { updatedAt };
  }

  async listCampaignEvents(campaignId: string): Promise<SponsorEventRow[]> {
    const rows = await this.events
      .find({ sponsor_campaign_id: objectId(campaignId) })
      .lean()
      .exec();
    return rows.map((row) =>
      plainRow(row as unknown as Record<string, unknown>),
    );
  }

  async listRecentEvents(limit: number): Promise<SponsorEventRow[]> {
    const rows = await this.events
      .find()
      .sort({ occurred_at: -1 })
      .limit(limit)
      .lean()
      .exec();
    return rows.map((row) =>
      plainRow(row as unknown as Record<string, unknown>),
    );
  }
}

/**
 * The options every write sends. Validators run on the paths of the update, as
 * the save they replace validated what changed. Mongoose stamps `updatedAt`
 * itself unless told not to, and the stamp a write answers has to be the one
 * it stored, so each write sets `updatedAt` and turns Mongoose's own off.
 */
const UPDATE_OPTIONS = { runValidators: true, timestamps: false } as const;

/**
 * The fields of a patch that are set, in the order they were given, or null
 * when there are none. Each write sets them, then `updatedAt`, as the save it
 * replaces did; an empty patch stores nothing.
 */
function fieldsOf(patch: object): Record<string, unknown> | null {
  const set = Object.fromEntries(
    Object.entries(patch).filter(([, value]) => value !== undefined),
  );
  return Object.keys(set).length === 0 ? null : set;
}

/** The error a save threw when its row was gone, with the same text. */
function notFound(modelName: string, _id: Types.ObjectId): Error {
  const NotFound = MongooseError.DocumentNotFoundError as unknown as new (
    filter: unknown,
    modelName: string,
  ) => Error;
  return new NotFound({ _id }, modelName);
}

/** A hydrated document as a plain row, in the order the document holds it. */
function rowOf<Row>(doc: { toObject(): unknown }): Row {
  return plainRow(doc.toObject() as Record<string, unknown>) as Row;
}

function plainRow(row: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(row)) out[key] = plainValue(value);
  return out;
}

/** An ObjectId becomes its hex string; every other value is kept. */
function plainValue(value: unknown): unknown {
  if (value === null || typeof value !== 'object') return value;
  if (value instanceof Date) return value;
  if (
    (value as { _bsontype?: unknown })._bsontype === 'ObjectId' &&
    typeof (value as { toHexString?: unknown }).toHexString === 'function'
  ) {
    return (value as { toHexString(): string }).toHexString();
  }
  if (Array.isArray(value)) return value.map((item) => plainValue(item));
  if (Object.getPrototypeOf(value) === Object.prototype) {
    return plainRow(value as Record<string, unknown>);
  }
  return value;
}

/** The sponsor admin port, on MongoDB, for the sponsor module's providers. */
export const SPONSOR_ADMIN_PORT_PROVIDER: Provider = {
  provide: SponsorAdminPort,
  useClass: MongoSponsorAdminAdapter,
};
