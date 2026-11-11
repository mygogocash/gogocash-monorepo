import {
  BadRequestException,
  ConflictException,
  Injectable,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { createHash, timingSafeEqual } from 'node:crypto';
import mongoose, { Model, Types } from 'mongoose';
import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';

import { SponsorPartnerEventDto } from './dto/sponsor-partner-event.dto';
import {
  AttributionEvent,
  type AttributionEventDocument,
} from './schemas/attribution-event.schema';
import {
  SponsorCampaign,
  type SponsorCampaignDocument,
} from './schemas/sponsor-campaign.schema';
import {
  SPONSOR_PARTNER_BEARER_TOKEN_ENV,
  SPONSOR_PARTNER_BEARER_TOKEN_SANDBOX_ENV,
  SPONSOR_PARTNER_HMAC_SECRET_ENV,
  SPONSOR_PARTNER_HMAC_SECRET_SANDBOX_ENV,
  isSponsorPartnerEventsIngressEnabled,
} from './sponsor-flags';
import {
  DEFAULT_SPONSOR_ATTR_WINDOW_DAYS,
  isSaasAttributionBillable,
  saasEventRequiresSy7,
  type SaasAttributionEventType,
} from './sponsor.contract';
import {
  SponsorPartnerSignatureError,
  verifySponsorPartnerSignature,
} from './sponsor-partner-events-signature';

const BODY_SHA256_META_KEY = 'body_sha256';

export type SponsorPartnerEventResult = {
  event_id: string;
  billable: boolean;
  reason: string;
  sandbox: boolean;
  duplicate?: boolean;
};

type PartnerCredential = {
  hmacSecret: string;
  sandbox: boolean;
};

function secureStringEqual(expected: string, actual: string): boolean {
  const expectedDigest = createHash('sha256').update(expected).digest();
  const actualDigest = createHash('sha256').update(actual).digest();
  return timingSafeEqual(expectedDigest, actualDigest);
}

function bearerTokenEquals(
  expectedToken: string,
  authorization: string,
): boolean {
  const expected = `Bearer ${expectedToken.trim()}`;
  return secureStringEqual(expected, authorization.trim());
}

function isDuplicateKey(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { code: unknown }).code === 11000
  );
}

function asObjectId(value: string, field: string): Types.ObjectId {
  const trimmed = value.trim();
  if (!Types.ObjectId.isValid(trimmed)) {
    throw new BadRequestException({ error: `invalid_${field}` });
  }
  return new Types.ObjectId(trimmed);
}

/**
 * Concierge OpenQuok webhook ingest (#2467).
 *
 * Auth: Bearer partner key + X-Gogo-Signature HMAC over raw body.
 * SY-7: activated/paid_converted require click join in attr_window_days.
 * Idempotency: same key+body → 200 replay; same key different body → 409.
 */
@Injectable()
export class SponsorPartnerEventsService {
  constructor(
    @InjectModel(AttributionEvent.name)
    private readonly eventModel: Model<AttributionEventDocument>,
    @InjectModel(SponsorCampaign.name)
    private readonly campaignModel: Model<SponsorCampaignDocument>,
  ) {}

  async handle(input: {
    authorization?: string;
    signature?: string;
    payload: unknown;
    rawBody: Buffer;
  }): Promise<SponsorPartnerEventResult> {
    if (!isSponsorPartnerEventsIngressEnabled()) {
      throw new ServiceUnavailableException(
        'Partner events API is temporarily unavailable.',
      );
    }

    const credential = this.resolveCredential(input.authorization);
    try {
      verifySponsorPartnerSignature({
        rawBody: input.rawBody,
        secret: credential.hmacSecret,
        signature: input.signature,
      });
    } catch (error) {
      if (error instanceof SponsorPartnerSignatureError) {
        throw new UnauthorizedException({ error: 'unauthorized' });
      }
      throw error;
    }

    const dto = this.parsePayload(input.payload);
    const bodyHash = createHash('sha256').update(input.rawBody).digest('hex');
    const existing = await this.eventModel
      .findOne({
        type: mongoose.trusted({
          $in: ['trial_started', 'activated', 'paid_converted'],
        }),
        idempotency_key: dto.idempotency_key,
      })
      .exec();
    if (existing) {
      return this.replayOrConflict(existing, bodyHash);
    }

    const occurredAt = new Date(dto.occurred_at);
    if (Number.isNaN(occurredAt.getTime())) {
      throw new BadRequestException({ error: 'invalid_occurred_at' });
    }

    const missionId = asObjectId(dto.mission_id, 'mission_id');
    const campaignId = asObjectId(
      dto.sponsor_campaign_id,
      'sponsor_campaign_id',
    );
    const eventType = dto.event as SaasAttributionEventType;

    const clickJoin = await this.findClickJoin({
      clickId: dto.click_id,
      questId: dto.quest_id.trim(),
      missionId,
      campaignId,
      occurredAt,
    });

    if (saasEventRequiresSy7(eventType) && !clickJoin) {
      throw new BadRequestException({
        error: 'sy7_click_join_failed',
        message:
          'activated/paid_converted require a matching AttributionEvent click within the campaign attribution window',
      });
    }

    const billable = isSaasAttributionBillable({
      type: eventType,
      signatureValid: true,
      clickJoinedWithinWindow: clickJoin !== null,
    });

    const billableReason = billable
      ? eventType
      : eventType === 'trial_started'
        ? 'funnel_trial'
        : 'not_billable';

    const metaJson: Record<string, unknown> = {
      [BODY_SHA256_META_KEY]: bodyHash,
    };
    if (dto.meta && typeof dto.meta === 'object') {
      const { key_action, plan, source } = dto.meta;
      if (typeof key_action === 'string') metaJson.key_action = key_action;
      if (typeof plan === 'string') metaJson.plan = plan;
      if (typeof source === 'string') metaJson.source = source;
    }

    const receivedAt = new Date();
    const doc = {
      type: eventType,
      quest_id: dto.quest_id.trim(),
      mission_id: missionId,
      sponsor_campaign_id: campaignId,
      ...(dto.click_id ? { click_id: dto.click_id.trim() } : {}),
      ...(clickJoin?.link_id ? { link_id: clickJoin.link_id } : {}),
      idempotency_key: dto.idempotency_key,
      ...(dto.user_ref ? { user_ref: dto.user_ref } : {}),
      ...(clickJoin?.user_id_internal
        ? { user_id_internal: clickJoin.user_id_internal }
        : {}),
      signature_valid: true,
      billable,
      billable_reason: billableReason,
      occurred_at: occurredAt,
      received_at: receivedAt,
      meta_json: metaJson,
      sandbox: credential.sandbox,
      // Never invent GMV for SaaS partner events.
    };

    try {
      const created = await this.eventModel.create(doc);
      return {
        event_id: String(created._id),
        billable,
        reason: billableReason,
        sandbox: credential.sandbox,
      };
    } catch (error) {
      if (!isDuplicateKey(error)) throw error;
      const raced = await this.eventModel
        .findOne({
          type: mongoose.trusted({
            $in: ['trial_started', 'activated', 'paid_converted'],
          }),
          idempotency_key: dto.idempotency_key,
        })
        .exec();
      if (!raced) throw error;
      return this.replayOrConflict(raced, bodyHash);
    }
  }

  private resolveCredential(
    authorization: string | undefined,
  ): PartnerCredential {
    if (!authorization?.trim()) {
      throw new UnauthorizedException({ error: 'unauthorized' });
    }

    const liveToken =
      process.env[SPONSOR_PARTNER_BEARER_TOKEN_ENV]?.trim() ?? '';
    const liveSecret =
      process.env[SPONSOR_PARTNER_HMAC_SECRET_ENV]?.trim() ?? '';
    const sandboxToken =
      process.env[SPONSOR_PARTNER_BEARER_TOKEN_SANDBOX_ENV]?.trim() ?? '';
    const sandboxSecret =
      process.env[SPONSOR_PARTNER_HMAC_SECRET_SANDBOX_ENV]?.trim() ?? '';

    if (
      liveToken &&
      liveSecret &&
      bearerTokenEquals(liveToken, authorization)
    ) {
      return { hmacSecret: liveSecret, sandbox: false };
    }
    if (
      sandboxToken &&
      sandboxSecret &&
      bearerTokenEquals(sandboxToken, authorization)
    ) {
      return { hmacSecret: sandboxSecret, sandbox: true };
    }

    throw new UnauthorizedException({ error: 'unauthorized' });
  }

  private parsePayload(payload: unknown): SponsorPartnerEventDto {
    if (
      payload === null ||
      typeof payload !== 'object' ||
      Array.isArray(payload)
    ) {
      throw new BadRequestException({ error: 'invalid_payload' });
    }
    const allowed = new Set([
      'event',
      'occurred_at',
      'idempotency_key',
      'quest_id',
      'mission_id',
      'sponsor_campaign_id',
      'click_id',
      'user_ref',
      'meta',
    ]);
    for (const key of Object.keys(payload as Record<string, unknown>)) {
      if (!allowed.has(key)) {
        throw new BadRequestException({
          error: 'unexpected_field',
          field: key,
        });
      }
    }

    const dto = plainToInstance(SponsorPartnerEventDto, payload, {
      enableImplicitConversion: false,
    });
    const errors = validateSync(dto, {
      whitelist: true,
      forbidNonWhitelisted: true,
    });
    if (errors.length > 0) {
      throw new BadRequestException({ error: 'invalid_payload' });
    }
    return dto;
  }

  private replayOrConflict(
    existing: AttributionEventDocument,
    bodyHash: string,
  ): SponsorPartnerEventResult {
    const prior =
      existing.meta_json &&
      typeof existing.meta_json === 'object' &&
      typeof (existing.meta_json as Record<string, unknown>)[
        BODY_SHA256_META_KEY
      ] === 'string'
        ? String(
            (existing.meta_json as Record<string, unknown>)[
              BODY_SHA256_META_KEY
            ],
          )
        : '';
    if (!prior || prior !== bodyHash) {
      throw new ConflictException({ error: 'idempotency_conflict' });
    }
    return {
      event_id: String(existing._id),
      billable: existing.billable === true,
      reason: existing.billable_reason ?? 'replay',
      sandbox: existing.sandbox === true,
      duplicate: true,
    };
  }

  private async findClickJoin(input: {
    clickId?: string;
    questId: string;
    missionId: Types.ObjectId;
    campaignId: Types.ObjectId;
    occurredAt: Date;
  }): Promise<{
    link_id?: Types.ObjectId;
    user_id_internal?: string;
  } | null> {
    const clickId = input.clickId?.trim();
    if (!clickId) return null;

    const click = await this.eventModel
      .findOne({
        type: 'click',
        click_id: clickId,
        quest_id: input.questId,
        mission_id: input.missionId,
        sponsor_campaign_id: input.campaignId,
        occurred_at: mongoose.trusted({ $lte: input.occurredAt }),
      })
      .sort({ occurred_at: -1 })
      .lean()
      .exec();
    if (!click) return null;

    let windowDays = DEFAULT_SPONSOR_ATTR_WINDOW_DAYS;
    const campaign = await this.campaignModel
      .findById(input.campaignId)
      .select('attr_window_days')
      .lean()
      .exec();
    if (
      campaign &&
      typeof campaign.attr_window_days === 'number' &&
      campaign.attr_window_days >= 1
    ) {
      windowDays = campaign.attr_window_days;
    }

    const windowMs = windowDays * 24 * 60 * 60 * 1000;
    const clickAt = new Date(click.occurred_at).getTime();
    if (input.occurredAt.getTime() - clickAt > windowMs) {
      return null;
    }

    return {
      link_id: click.link_id,
      user_id_internal: click.user_id_internal,
    };
  }
}
