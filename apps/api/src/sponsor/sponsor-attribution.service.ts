import { Injectable, Logger } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import mongoose, { Model, Types } from 'mongoose';

import { parseUserIdFromAffSub1 } from 'src/withdraw/conversion-user-id.util';
import { cutMoneyToMinor } from 'src/withdraw/cut-money';

import {
  DEFAULT_SPONSOR_ATTR_WINDOW_DAYS,
  isEcomAttributionBillable,
  mapWalletStatusToAttributionType,
} from './sponsor.contract';
import {
  AttributionEvent,
  type AttributionEventDocument,
} from './schemas/attribution-event.schema';
import {
  SponsorCampaign,
  type SponsorCampaignDocument,
} from './schemas/sponsor-campaign.schema';

/**
 * Ecom confirmed-CPA observer (#2464).
 *
 * Importers: conversion-ingest.service.ts (@Optional), sponsor.module.ts.
 * Affected API: none (observer). Schemas: attribution_events, sponsor_campaigns.
 * User instruction: "sponsor-attribution.service.ts observeConversion(priced)".
 */
@Injectable()
export class SponsorAttributionService {
  private readonly logger = new Logger(SponsorAttributionService.name);

  constructor(
    @InjectModel(AttributionEvent.name)
    private readonly eventModel: Model<AttributionEventDocument>,
    @InjectModel(SponsorCampaign.name)
    private readonly campaignModel: Model<SponsorCampaignDocument>,
  ) {}

  async observeConversion(priced: Record<string, unknown>): Promise<void> {
    try {
      await this.observeConversionInner(priced);
    } catch (error) {
      this.logger.error(
        `sponsor observeConversion failed: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
  }

  private async observeConversionInner(
    priced: Record<string, unknown>,
  ): Promise<void> {
    if (priced.quest_synthetic_reward === true) return;

    const conversionIdRaw = priced.conversion_id;
    const conversionId =
      conversionIdRaw === undefined || conversionIdRaw === null
        ? ''
        : String(conversionIdRaw).trim();
    if (!conversionId) return;

    const type = mapWalletStatusToAttributionType(priced.conversion_status);
    const affSub =
      typeof priced.aff_sub1 === 'string' ? priced.aff_sub1 : undefined;
    const userId =
      priced.user_id !== undefined && priced.user_id !== null
        ? String(priced.user_id)
        : parseUserIdFromAffSub1(affSub);
    if (!userId) return;

    const occurredAt = coerceDate(
      priced.datetime_conversion ?? priced.updated_at ?? priced.created_at,
    );
    const receivedAt = new Date();

    const lastClick = await this.findLastClick(userId, occurredAt, priced);
    if (!lastClick) {
      if (type === 'confirm') {
        this.logger.debug(
          `sponsor confirm skipped (no click join) conversion_id=${conversionId}`,
        );
      }
      return;
    }

    const clickJoined = true;
    const billable = isEcomAttributionBillable({
      type,
      clickJoinedWithinWindow: clickJoined,
    });

    const billableReason = billable
      ? 'confirmed'
      : type === 'reject'
        ? 'rejected'
        : 'pending_track';

    const base = {
      type,
      conversion_id: conversionId,
      billable,
      billable_reason: billableReason,
      occurred_at: occurredAt,
      received_at: receivedAt,
      user_id_internal: userId,
      sandbox: false,
      link_id: lastClick.link_id,
      click_id: lastClick.click_id,
      quest_id: lastClick.quest_id,
      mission_id: lastClick.mission_id,
      sponsor_campaign_id: lastClick.sponsor_campaign_id,
      // #3106: the order value in whole satang, cut, never rounded.
      ...(typeof priced.sale_amount === 'number'
        ? { gmv_satang: cutMoneyToMinor(priced.sale_amount) }
        : typeof priced.gmv_satang === 'number'
          ? { gmv_satang: priced.gmv_satang }
          : {}),
    };

    if (type === 'confirm') {
      try {
        await this.eventModel.findOneAndUpdate(
          { type: 'confirm', conversion_id: conversionId },
          {
            $setOnInsert: base,
            $set: {
              ...(billable
                ? { billable: true, billable_reason: 'confirmed' }
                : {}),
              occurred_at: occurredAt,
              received_at: receivedAt,
            },
          },
          { upsert: true, returnDocument: 'after' },
        );
      } catch (error) {
        if (isDuplicateKey(error)) {
          if (billable) {
            await this.eventModel.updateOne(
              { type: 'confirm', conversion_id: conversionId },
              {
                $set: {
                  billable: true,
                  billable_reason: 'confirmed',
                  occurred_at: occurredAt,
                  received_at: receivedAt,
                },
              },
            );
          }
          return;
        }
        throw error;
      }
      return;
    }

    await this.eventModel.findOneAndUpdate(
      { type, conversion_id: conversionId },
      { $set: { ...base, billable: false } },
      { upsert: true, returnDocument: 'after' },
    );
  }

  private async findLastClick(
    userId: string,
    conversionAt: Date,
    priced: Record<string, unknown>,
  ): Promise<{
    link_id?: Types.ObjectId;
    click_id?: string;
    quest_id: string;
    mission_id: Types.ObjectId;
    sponsor_campaign_id: Types.ObjectId;
    occurred_at: Date;
  } | null> {
    const click = await this.eventModel
      .findOne({
        type: 'click',
        user_id_internal: userId,
        billable_reason: 'click',
        occurred_at: mongoose.trusted({ $lte: conversionAt }),
      })
      .sort({ occurred_at: -1 })
      .lean()
      .exec();
    if (!click) return null;

    let windowDays = DEFAULT_SPONSOR_ATTR_WINDOW_DAYS;
    let campaign: {
      attr_window_days?: number;
      offer_id?: number;
      merchant_id?: number;
    } | null = null;
    if (click.sponsor_campaign_id) {
      campaign = await this.campaignModel
        .findById(click.sponsor_campaign_id)
        .select('attr_window_days offer_id merchant_id')
        .lean()
        .exec();
      if (
        campaign &&
        typeof campaign.attr_window_days === 'number' &&
        campaign.attr_window_days >= 1
      ) {
        windowDays = campaign.attr_window_days;
      }
    }

    if (!campaignMatchesConversion(campaign, priced)) {
      return null;
    }

    const windowMs = windowDays * 24 * 60 * 60 * 1000;
    const clickAt = new Date(click.occurred_at).getTime();
    if (conversionAt.getTime() - clickAt > windowMs) {
      return null;
    }

    return {
      link_id: click.link_id,
      click_id: click.click_id,
      quest_id: click.quest_id,
      mission_id: click.mission_id,
      sponsor_campaign_id: click.sponsor_campaign_id,
      occurred_at: click.occurred_at,
    };
  }
}

/**
 * Fail closed: campaign must declare offer_id and/or merchant_id; every
 * declared field must match the conversion. Prevents cross-merchant CPA.
 */
function campaignMatchesConversion(
  campaign: { offer_id?: number; merchant_id?: number } | null,
  priced: Record<string, unknown>,
): boolean {
  if (!campaign) return false;
  const hasOffer = typeof campaign.offer_id === 'number';
  const hasMerchant = typeof campaign.merchant_id === 'number';
  if (!hasOffer && !hasMerchant) return false;

  if (hasOffer) {
    const convOffer = coerceOptionalInt(priced.offer_id);
    if (convOffer !== campaign.offer_id) return false;
  }
  if (hasMerchant) {
    const convMerchant = coerceOptionalInt(priced.merchant_id);
    if (convMerchant !== campaign.merchant_id) return false;
  }
  return true;
}

function coerceOptionalInt(value: unknown): number | null {
  if (typeof value === 'number' && Number.isSafeInteger(value)) return value;
  if (typeof value === 'string' && value.trim() !== '') {
    const n = Number(value);
    if (Number.isSafeInteger(n)) return n;
  }
  return null;
}

function coerceDate(value: unknown): Date {
  if (value instanceof Date && !Number.isNaN(value.getTime())) return value;
  if (typeof value === 'string' || typeof value === 'number') {
    const d = new Date(value);
    if (!Number.isNaN(d.getTime())) return d;
  }
  return new Date();
}

function isDuplicateKey(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { code: unknown }).code === 11000
  );
}
