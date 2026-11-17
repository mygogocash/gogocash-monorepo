import { Injectable, type Provider } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';

import { isMongoDuplicateKey } from 'src/data-access/transaction.mongo.adapter';

import {
  SponsorAttributionPort,
  type AttributionCampaignMatch,
  type AttributionClickRow,
  type AttributionUpsertResult,
  type AttributionWriteFields,
  type ConfirmTouch,
} from './sponsor-attribution.port';
import { AttributionEvent } from './schemas/attribution-event.schema';
import { SponsorCampaign } from './schemas/sponsor-campaign.schema';

/**
 * `SponsorAttributionPort` on MongoDB (#6397 Part 4). Each call is the one
 * SponsorAttributionService sent before the move: the newest click, the
 * campaign's window and match fields, the confirm upsert, the billable
 * patch after a duplicate key, and the track or reject upsert. The confirm
 * upsert's `$setOnInsert` no longer holds the paths its `$set` names, which
 * MongoDB refused (#6714). A duplicate key on the confirm fence is the named
 * result 'raced'. Any other store error is rethrown.
 */
@Injectable()
export class MongoSponsorAttributionAdapter extends SponsorAttributionPort {
  constructor(
    @InjectModel(AttributionEvent.name)
    private readonly eventModel: Model<AttributionEvent>,
    @InjectModel(SponsorCampaign.name)
    private readonly campaignModel: Model<SponsorCampaign>,
  ) {
    super();
  }

  async findLastClick(
    userId: string,
    occurredAt: Date,
  ): Promise<AttributionClickRow | null> {
    const click = await this.eventModel
      .findOne({
        type: 'click',
        user_id_internal: userId,
        billable_reason: 'click',
        occurred_at: { $lte: occurredAt },
      })
      .sort({ occurred_at: -1 })
      .lean()
      .exec();
    if (!click) return null;
    return {
      linkId: idString(click.link_id),
      clickId: typeof click.click_id === 'string' ? click.click_id : null,
      questId: typeof click.quest_id === 'string' ? click.quest_id : '',
      missionId: idString(click.mission_id) ?? '',
      sponsorCampaignId: idString(click.sponsor_campaign_id) ?? '',
      occurredAt: new Date(click.occurred_at),
    };
  }

  async findCampaignMatch(
    campaignId: string,
  ): Promise<AttributionCampaignMatch | null> {
    const campaign = await this.campaignModel
      .findById(campaignId)
      .select('attr_window_days offer_id merchant_id')
      .lean()
      .exec();
    if (!campaign) return null;
    return {
      attrWindowDays:
        typeof campaign.attr_window_days === 'number'
          ? campaign.attr_window_days
          : null,
      offerId: typeof campaign.offer_id === 'number' ? campaign.offer_id : null,
      merchantId:
        typeof campaign.merchant_id === 'number' ? campaign.merchant_id : null,
    };
  }

  async upsertConfirm(
    fields: AttributionWriteFields,
    touch: ConfirmTouch,
  ): Promise<AttributionUpsertResult> {
    const set = confirmTouch(touch);
    try {
      await this.eventModel.findOneAndUpdate(
        { type: 'confirm', conversion_id: fields.conversionId },
        {
          $setOnInsert: insertOnly(storedFields(fields), set),
          $set: set,
        },
        { upsert: true, returnDocument: 'after' },
      );
      return 'stored';
    } catch (error) {
      if (isMongoDuplicateKey(error)) return 'raced';
      throw error;
    }
  }

  async patchConfirm(conversionId: string, touch: ConfirmTouch): Promise<void> {
    await this.eventModel.updateOne(
      { type: 'confirm', conversion_id: conversionId },
      {
        $set: {
          billable: true,
          billable_reason: 'confirmed',
          occurred_at: touch.occurredAt,
          received_at: touch.receivedAt,
        },
      },
    );
  }

  async upsertOpen(fields: AttributionWriteFields): Promise<void> {
    await this.eventModel.findOneAndUpdate(
      { type: fields.type, conversion_id: fields.conversionId },
      { $set: { ...storedFields(fields), billable: false } },
      { upsert: true, returnDocument: 'after' },
    );
  }
}

function confirmTouch(touch: ConfirmTouch): Record<string, unknown> {
  return {
    ...(touch.billable ? { billable: true, billable_reason: 'confirmed' } : {}),
    occurred_at: touch.occurredAt,
    received_at: touch.receivedAt,
  };
}

/**
 * The confirm insert's own fields: every stored field that `$set` does not
 * name. MongoDB refuses an update that names one path in both `$setOnInsert`
 * and `$set` (code 40, ConflictingUpdateOperators), so a path `$set` writes is
 * written by `$set` alone, on the insert and on a match (#6714).
 */
function insertOnly(
  stored: Record<string, unknown>,
  set: Record<string, unknown>,
): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(stored).filter(
      ([path]) => !Object.prototype.hasOwnProperty.call(set, path),
    ),
  );
}

function storedFields(fields: AttributionWriteFields): Record<string, unknown> {
  return {
    type: fields.type,
    conversion_id: fields.conversionId,
    billable: fields.billable,
    billable_reason: fields.billableReason,
    occurred_at: fields.occurredAt,
    received_at: fields.receivedAt,
    user_id_internal: fields.userId,
    sandbox: false,
    ...(fields.linkId ? { link_id: new Types.ObjectId(fields.linkId) } : {}),
    ...(fields.clickId ? { click_id: fields.clickId } : {}),
    quest_id: fields.questId,
    mission_id: new Types.ObjectId(fields.missionId),
    sponsor_campaign_id: new Types.ObjectId(fields.sponsorCampaignId),
    ...(fields.gmvSatang === null ? {} : { gmv_satang: fields.gmvSatang }),
  };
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

/** The attribution port, on MongoDB, for the attribution module's providers. */
export const SPONSOR_ATTRIBUTION_PORT_PROVIDER: Provider = {
  provide: SponsorAttributionPort,
  useClass: MongoSponsorAttributionAdapter,
};
