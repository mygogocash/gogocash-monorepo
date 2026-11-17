import { createHash, timingSafeEqual } from 'node:crypto';

import {
  BadRequestException,
  ConflictException,
  Injectable,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import { Types } from 'mongoose';

import { SponsorPartnerEventDto } from './dto/sponsor-partner-event.dto';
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
  SponsorPartnerEventsPort,
  type PartnerEventSnapshot,
} from './sponsor-partner-events.port';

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

function requireObjectId(value: string, field: string): string {
  const trimmed = value.trim();
  if (!Types.ObjectId.isValid(trimmed)) {
    throw new BadRequestException({ error: `invalid_${field}` });
  }
  return trimmed;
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
  constructor(private readonly events: SponsorPartnerEventsPort) {}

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
    const existing = await this.events.findByIdempotency(dto.idempotency_key);
    if (existing) {
      return this.replayOrConflict(existing, bodyHash);
    }

    const occurredAt = new Date(dto.occurred_at);
    if (Number.isNaN(occurredAt.getTime())) {
      throw new BadRequestException({ error: 'invalid_occurred_at' });
    }

    const missionId = requireObjectId(dto.mission_id, 'mission_id');
    const campaignId = requireObjectId(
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

    const meta: Record<string, unknown> = {
      [BODY_SHA256_META_KEY]: bodyHash,
    };
    if (dto.meta && typeof dto.meta === 'object') {
      const { key_action, plan, source } = dto.meta;
      if (typeof key_action === 'string') meta.key_action = key_action;
      if (typeof plan === 'string') meta.plan = plan;
      if (typeof source === 'string') meta.source = source;
    }

    const receivedAt = new Date();
    const created = await this.events.insertEvent({
      type: eventType,
      questId: dto.quest_id.trim(),
      missionId,
      sponsorCampaignId: campaignId,
      clickId: dto.click_id ? dto.click_id.trim() : null,
      linkId: clickJoin?.linkId ?? null,
      idempotencyKey: dto.idempotency_key,
      userRef: dto.user_ref ? dto.user_ref : null,
      userId: clickJoin?.userId ?? null,
      billable,
      billableReason,
      occurredAt,
      receivedAt,
      meta,
      sandbox: credential.sandbox,
    });
    if (created === 'duplicate') {
      const raced = await this.events.findByIdempotency(dto.idempotency_key);
      if (!raced) {
        throw new Error('partner event duplicate key had no row');
      }
      return this.replayOrConflict(raced, bodyHash);
    }
    return {
      event_id: created.id,
      billable,
      reason: billableReason,
      sandbox: credential.sandbox,
    };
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
    existing: PartnerEventSnapshot,
    bodyHash: string,
  ): SponsorPartnerEventResult {
    const prior =
      existing.meta && typeof existing.meta[BODY_SHA256_META_KEY] === 'string'
        ? String(existing.meta[BODY_SHA256_META_KEY])
        : '';
    if (!prior || prior !== bodyHash) {
      throw new ConflictException({ error: 'idempotency_conflict' });
    }
    return {
      event_id: existing.id,
      billable: existing.billable === true,
      reason: existing.billableReason ?? 'replay',
      sandbox: existing.sandbox === true,
      duplicate: true,
    };
  }

  private async findClickJoin(input: {
    clickId?: string;
    questId: string;
    missionId: string;
    campaignId: string;
    occurredAt: Date;
  }): Promise<{
    linkId: string | null;
    userId: string | null;
  } | null> {
    const clickId = input.clickId?.trim();
    if (!clickId) return null;

    const click = await this.events.findClick({
      clickId,
      questId: input.questId,
      missionId: input.missionId,
      campaignId: input.campaignId,
      occurredAt: input.occurredAt,
    });
    if (!click) return null;

    let windowDays = DEFAULT_SPONSOR_ATTR_WINDOW_DAYS;
    const days = await this.events.findAttrWindowDays(input.campaignId);
    if (typeof days === 'number' && days >= 1) {
      windowDays = days;
    }

    const windowMs = windowDays * 24 * 60 * 60 * 1000;
    const clickAt = new Date(click.occurredAt).getTime();
    if (input.occurredAt.getTime() - clickAt > windowMs) {
      return null;
    }

    return {
      linkId: click.linkId,
      userId: click.userId,
    };
  }
}
