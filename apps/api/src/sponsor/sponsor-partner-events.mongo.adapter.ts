import { Injectable, type Provider } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';

import { isMongoDuplicateKey } from 'src/data-access/transaction.mongo.adapter';

import {
  SponsorPartnerEventsPort,
  type PartnerClickJoin,
  type PartnerClickQuery,
  type PartnerEventInsert,
  type PartnerEventSnapshot,
  type PartnerInsertResult,
} from './sponsor-partner-events.port';
import { AttributionEvent } from './schemas/attribution-event.schema';
import { SponsorCampaign } from './schemas/sponsor-campaign.schema';

const SAAS_TYPES = ['trial_started', 'activated', 'paid_converted'] as const;

/**
 * `SponsorPartnerEventsPort` on MongoDB (#6397 Part 4). Each call is the one
 * SponsorPartnerEventsService sent before the move: the idempotency read,
 * the newest click, the campaign window, and the event insert. A duplicate
 * key on the SaaS fence is the named result 'duplicate'. Any other store
 * error is rethrown.
 */
@Injectable()
export class MongoSponsorPartnerEventsAdapter extends SponsorPartnerEventsPort {
  constructor(
    @InjectModel(AttributionEvent.name)
    private readonly eventModel: Model<AttributionEvent>,
    @InjectModel(SponsorCampaign.name)
    private readonly campaignModel: Model<SponsorCampaign>,
  ) {
    super();
  }

  async findByIdempotency(
    idempotencyKey: string,
  ): Promise<PartnerEventSnapshot | null> {
    const existing = await this.eventModel
      .findOne({
        type: { $in: [...SAAS_TYPES] },
        idempotency_key: idempotencyKey,
      })
      .exec();
    if (!existing) return null;
    return {
      id: String(existing._id),
      billable: existing.billable === true,
      billableReason:
        typeof existing.billable_reason === 'string'
          ? existing.billable_reason
          : null,
      sandbox: existing.sandbox === true,
      meta: plainRecord(existing.meta_json),
    };
  }

  async findClick(query: PartnerClickQuery): Promise<PartnerClickJoin | null> {
    const click = await this.eventModel
      .findOne({
        type: 'click',
        click_id: query.clickId,
        quest_id: query.questId,
        mission_id: new Types.ObjectId(query.missionId),
        sponsor_campaign_id: new Types.ObjectId(query.campaignId),
        occurred_at: { $lte: query.occurredAt },
      })
      .sort({ occurred_at: -1 })
      .lean()
      .exec();
    if (!click) return null;
    return {
      linkId: idString(click.link_id),
      userId:
        typeof click.user_id_internal === 'string'
          ? click.user_id_internal
          : null,
      occurredAt: new Date(click.occurred_at),
    };
  }

  async findAttrWindowDays(campaignId: string): Promise<number | null> {
    const campaign = await this.campaignModel
      .findById(campaignId)
      .select('attr_window_days')
      .lean()
      .exec();
    if (!campaign || typeof campaign.attr_window_days !== 'number') return null;
    return campaign.attr_window_days;
  }

  async insertEvent(event: PartnerEventInsert): Promise<PartnerInsertResult> {
    try {
      const created = await this.eventModel.create({
        type: event.type,
        quest_id: event.questId,
        mission_id: new Types.ObjectId(event.missionId),
        sponsor_campaign_id: new Types.ObjectId(event.sponsorCampaignId),
        ...(event.clickId ? { click_id: event.clickId } : {}),
        ...(event.linkId ? { link_id: new Types.ObjectId(event.linkId) } : {}),
        idempotency_key: event.idempotencyKey,
        ...(event.userRef ? { user_ref: event.userRef } : {}),
        ...(event.userId ? { user_id_internal: event.userId } : {}),
        signature_valid: true,
        billable: event.billable,
        billable_reason: event.billableReason,
        occurred_at: event.occurredAt,
        received_at: event.receivedAt,
        meta_json: event.meta,
        sandbox: event.sandbox,
      });
      return { id: String(created._id) };
    } catch (error) {
      if (isMongoDuplicateKey(error)) return 'duplicate';
      throw error;
    }
  }
}

function plainRecord(value: unknown): Record<string, unknown> | null {
  if (value === null || value === undefined || typeof value !== 'object') {
    return null;
  }
  if (Array.isArray(value)) return null;
  return plainCopy(value) as Record<string, unknown>;
}

function plainCopy(value: unknown): unknown {
  if (value instanceof Date) return new Date(value.getTime());
  if (Array.isArray(value)) return value.map((item) => plainCopy(item));
  if (value !== null && typeof value === 'object') {
    if ('_bsontype' in value) return null;
    const out: Record<string, unknown> = {};
    for (const [key, inner] of Object.entries(
      value as Record<string, unknown>,
    )) {
      out[key] = plainCopy(inner);
    }
    return out;
  }
  return value;
}

function idString(value: unknown): string | null {
  if (typeof value === 'string' && value.length > 0) return value;
  if (
    value !== null &&
    typeof value === 'object' &&
    'toHexString' in value &&
    typeof (value as { toHexString: () => string }).toHexString === 'function'
  ) {
    return (value as { toHexString: () => string }).toHexString();
  }
  return null;
}

/** The partner-event port, on MongoDB, for the sponsor module's providers. */
export const SPONSOR_PARTNER_EVENTS_PORT_PROVIDER: Provider = {
  provide: SponsorPartnerEventsPort,
  useClass: MongoSponsorPartnerEventsAdapter,
};
