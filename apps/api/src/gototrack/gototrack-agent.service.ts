import { Injectable } from '@nestjs/common';
import { activationDetailProperties } from '@gogocash/analytics-schema';
import { AnalyticsService } from 'src/analytics/analytics.service';
import { AgentActivateCashbackDto } from './dto/agent-activate-cashback.dto';
import { AgentMatchMerchantDto } from './dto/agent-match-merchant.dto';
import { DetectionPlatform } from './dto/detection-request.dto';
import { buildGototrackActivateAppDeepLink } from './gototrack-agent-deeplink';
import { assertGototrackEnabled } from './gototrack-gate';
import { GototrackService } from './gototrack.service';
import type { TapClient } from 'src/tracking-tap/tap-client';

type LeanMerchant = {
  merchant_id: string;
  merchant_name: string;
  brand_slug: string;
  cashback_rate?: string;
  supported_platforms?: string[];
};

const ACTIVATION_INSTRUCTIONS =
  'Open the tracked link before checkout. Cashback appears in your GoGoCash wallet after the merchant confirms your order.';

type TimelineRow = Record<string, unknown>;

const idString = (value: unknown): string | undefined =>
  value === undefined || value === null ? undefined : String(value);

/**
 * A detection as the agent timeline shows it: the merchant, when, the outcome,
 * and the ids a follow-up activation needs. What the device observed (URL, app
 * package, notification text, screenshot job) and device details stay out.
 */
function timelineDetection(value: unknown) {
  const row = (value ?? {}) as TimelineRow;
  return {
    id: idString(row._id),
    merchant_id: row.merchant_id,
    merchant_name: row.merchant_name,
    offer_id: row.offer_id,
    network_merchant_id: row.network_merchant_id,
    matched: row.matched,
    recommended_action: row.recommended_action,
    observed_at: row.observed_at,
  };
}

/**
 * An activation as the agent timeline shows it. The tracking link carries
 * per-member parameters, so it is reduced to a status: `pending` while the
 * link is still being minted, `expired` once the window has passed, `active`
 * inside it, and `unknown` when the row records no window (GoGoTrack mints
 * write no `expires_at`), so an old click is never reported as live.
 */
function timelineActivation(value: unknown, now: number) {
  const row = (value ?? {}) as TimelineRow;
  const expiresAt =
    row.expires_at instanceof Date || typeof row.expires_at === 'string'
      ? new Date(row.expires_at).getTime()
      : Number.NaN;
  const status = !row.deeplink
    ? 'pending'
    : !Number.isFinite(expiresAt)
      ? 'unknown'
      : expiresAt <= now
        ? 'expired'
        : 'active';
  return {
    id: idString(row._id),
    detection_event_id: idString(row.detection_event_id),
    merchant_id: row.merchant_id,
    offer_id: row.offer_id,
    status,
    created_at: row.createdAt,
    expires_at: row.expires_at,
  };
}

@Injectable()
export class GototrackAgentService {
  constructor(
    private readonly gototrackService: GototrackService,
    private readonly analytics: AnalyticsService,
  ) {}

  async searchMerchants(query?: string) {
    assertGototrackEnabled();
    const merchants = (await this.gototrackService.searchMerchants(
      query,
    )) as LeanMerchant[];

    return {
      type: 'gototrack_merchant_options' as const,
      options: merchants.map((merchant) => ({
        merchantId: merchant.merchant_id,
        merchantName: merchant.merchant_name,
        brandSlug: merchant.brand_slug,
        cashbackRate: merchant.cashback_rate,
        platforms: merchant.supported_platforms ?? [],
        recommendedAction: 'match' as const,
      })),
      nextAction:
        merchants.length > 0
          ? ('ask_user_to_select_or_continue' as const)
          : ('search_again' as const),
    };
  }

  async matchMerchant(userId: string, request: AgentMatchMerchantDto) {
    const platform: DetectionPlatform = request.platform ?? 'web';
    const match = await this.gototrackService.detect(userId, {
      method: 'manual',
      merchantHint: request.merchantHint,
      url: request.url,
      packageName: request.packageName,
      observedAt: new Date().toISOString(),
      platform,
    });

    await this.analytics.capture(
      'gototrack_agent_merchant_matched',
      { platform: 'api', userId },
      {
        matched: match.matched,
        merchant_id: match.merchantId,
        conversation_id: request.conversationId,
      },
    );

    return {
      type: 'gototrack_merchant_match' as const,
      matched: match.matched,
      detectionEventId: match.detectionEventId,
      option: match.matched
        ? {
            merchantId: match.merchantId,
            merchantName: match.merchantName,
            brandSlug: match.brandSlug,
            offerId: match.offerId,
            networkMerchantId: match.networkMerchantId,
            cashbackRate: match.cashbackRate,
            recommendedAction: match.recommendedAction,
          }
        : undefined,
      nextAction: match.matched
        ? ('ask_user_to_continue' as const)
        : ('search_again' as const),
    };
  }

  async activateCashback(
    userId: string,
    request: AgentActivateCashbackDto,
    /** #3096 — the caller's build header, if any; tap row only. */
    client?: TapClient,
  ) {
    const activation = await this.gototrackService.activate(
      userId,
      {
        detectionEventId: request.detectionEventId,
        merchantId: request.merchantId,
        source: 'gototrack_agent',
      },
      client,
    );

    await this.analytics.capture(
      'gototrack_activation_completed',
      { platform: 'api', userId },
      {
        merchant_id: request.merchantId,
        activation_event_id: activation.activationEventId,
        conversation_id: request.conversationId,
        source: 'gototrack_agent',
        ...activationDetailProperties({
          inventoryKind: 'gototrack',
        }),
      },
    );

    return {
      type: 'gototrack_activation' as const,
      activationEventId: activation.activationEventId,
      deeplink: activation.deeplink,
      appDeepLink: buildGototrackActivateAppDeepLink({
        merchantId: request.merchantId,
        offerId: request.offerId,
        networkMerchantId: request.networkMerchantId,
        detectionEventId: request.detectionEventId,
        merchantName: request.merchantName,
        packageName: request.packageName,
      }),
      instructions: ACTIVATION_INSTRUCTIONS,
      nextAction: 'open_tracked_link_before_checkout' as const,
    };
  }

  async getTimeline(userId: string) {
    assertGototrackEnabled();
    const timeline = await this.gototrackService.getTimeline(userId);
    const now = Date.now();

    return {
      type: 'gototrack_timeline' as const,
      detections: timeline.detections.map((row) => timelineDetection(row)),
      activations: timeline.activations.map((row) =>
        timelineActivation(row, now),
      ),
    };
  }
}
