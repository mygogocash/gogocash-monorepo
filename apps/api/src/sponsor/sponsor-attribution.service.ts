import { Injectable, Logger } from '@nestjs/common';

import { parseUserIdFromAffSub1 } from 'src/withdraw/conversion-user-id.util';
import { cutMoneyToMinor } from 'src/withdraw/cut-money';

import {
  DEFAULT_SPONSOR_ATTR_WINDOW_DAYS,
  isEcomAttributionBillable,
  mapWalletStatusToAttributionType,
} from './sponsor.contract';
import {
  SponsorAttributionPort,
  type AttributionWriteFields,
  type ConfirmTouch,
} from './sponsor-attribution.port';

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

  constructor(private readonly attribution: SponsorAttributionPort) {}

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

    const gmvSatang =
      typeof priced.sale_amount === 'number'
        ? cutMoneyToMinor(priced.sale_amount)
        : typeof priced.gmv_satang === 'number'
          ? priced.gmv_satang
          : null;

    const fields: AttributionWriteFields = {
      type,
      conversionId,
      billable,
      billableReason,
      occurredAt,
      receivedAt,
      userId,
      linkId: lastClick.linkId,
      clickId: lastClick.clickId,
      questId: lastClick.questId,
      missionId: lastClick.missionId,
      sponsorCampaignId: lastClick.sponsorCampaignId,
      gmvSatang,
    };
    const touch: ConfirmTouch = { billable, occurredAt, receivedAt };

    if (type === 'confirm') {
      const result = await this.attribution.upsertConfirm(fields, touch);
      if (result === 'raced' && billable) {
        await this.attribution.patchConfirm(conversionId, touch);
      }
      return;
    }

    await this.attribution.upsertOpen(fields);
  }

  private async findLastClick(
    userId: string,
    conversionAt: Date,
    priced: Record<string, unknown>,
  ): Promise<{
    linkId: string | null;
    clickId: string | null;
    questId: string;
    missionId: string;
    sponsorCampaignId: string;
  } | null> {
    const click = await this.attribution.findLastClick(userId, conversionAt);
    if (!click) return null;

    let windowDays = DEFAULT_SPONSOR_ATTR_WINDOW_DAYS;
    const campaign = click.sponsorCampaignId
      ? await this.attribution.findCampaignMatch(click.sponsorCampaignId)
      : null;
    if (
      campaign &&
      typeof campaign.attrWindowDays === 'number' &&
      campaign.attrWindowDays >= 1
    ) {
      windowDays = campaign.attrWindowDays;
    }

    if (
      !campaignMatchesConversion(
        campaign
          ? {
              offer_id: campaign.offerId ?? undefined,
              merchant_id: campaign.merchantId ?? undefined,
            }
          : null,
        priced,
      )
    ) {
      return null;
    }

    const windowMs = windowDays * 24 * 60 * 60 * 1000;
    const clickAt = new Date(click.occurredAt).getTime();
    if (conversionAt.getTime() - clickAt > windowMs) {
      return null;
    }

    return {
      linkId: click.linkId,
      clickId: click.clickId,
      questId: click.questId,
      missionId: click.missionId,
      sponsorCampaignId: click.sponsorCampaignId,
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
