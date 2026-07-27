import { Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import { PostHog } from 'posthog-node';
import {
  DESTINATION_CONSENT_PURPOSE,
  EVENT_ROUTING_POLICY,
  LEGITIMATE_INTEREST_EVENTS,
  type ConsentPurpose,
  type EventDestination,
  type EventName,
  type EventPayloadMap,
} from '@gogocash/analytics-schema';
import {
  PdpaConsentService,
  type ConsentDenyReason,
} from 'src/pdpa/pdpa-consent.service';
import { AnalyticsContext, getAnalyticsDistinctId } from './analytics-context';
import { createPostHogClient } from './create-posthog-client';
import { GA4MeasurementProtocolDestination } from './destinations/ga4-measurement-protocol';

type AnalyticsProperties = Record<string, unknown>;

/** PostHog specials allowed alongside a typed event payload — not a free bag. */
export type AnalyticsExtras = {
  $set?: Record<string, unknown>;
  $set_once?: Record<string, unknown>;
};

export type ConsentGateMode = 'off' | 'shadow' | 'enforce';

type DestinationDenyReason = ConsentDenyReason | 'purpose_denied';

/**
 * SERVER_ANALYTICS_CONSENT_GATE ∈ off | shadow | enforce.
 * Default `shadow`: capture still sends; log what would be dropped.
 */
function resolveConsentGateMode(): ConsentGateMode {
  const raw = process.env.SERVER_ANALYTICS_CONSENT_GATE?.trim();
  if (raw === 'off' || raw === 'shadow' || raw === 'enforce') {
    return raw;
  }
  return 'shadow';
}

const compactValue = (value: unknown): unknown => {
  if (Array.isArray(value)) {
    return value
      .map((item) => compactValue(item))
      .filter((item) => item !== undefined);
  }

  if (value && typeof value === 'object') {
    const entries = Object.entries(value as AnalyticsProperties)
      .map(([key, entry]) => [key, compactValue(entry)] as const)
      .filter(([, entry]) => entry !== undefined);

    return entries.length > 0 ? Object.fromEntries(entries) : undefined;
  }

  if (value === undefined || value === null || value === '') {
    return undefined;
  }

  return value;
};

@Injectable()
export class AnalyticsService implements OnModuleDestroy {
  private readonly logger = new Logger(AnalyticsService.name);
  private readonly debug = process.env.POSTHOG_DEBUG === 'true';
  private readonly client: PostHog | null;
  private readonly ga4Destination = new GA4MeasurementProtocolDestination();
  private readonly consentGateMode = resolveConsentGateMode();

  constructor(private readonly consentService: PdpaConsentService) {
    if (!process.env.POSTHOG_KEY) {
      this.logger.warn(
        'POSTHOG_KEY is missing; PostHog server capture is disabled',
      );
    }

    this.logger.log(
      `PostHog analytics consent-gate mode=${this.consentGateMode}`,
    );

    this.client = createPostHogClient({
      onError: (error) => {
        this.logger.warn(
          `PostHog SDK error: ${
            error instanceof Error ? error.message : 'Unknown error'
          }`,
        );
      },
    });
  }

  async capture<TName extends EventName>(
    event: TName,
    context: AnalyticsContext,
    properties?: EventPayloadMap[TName] & AnalyticsExtras,
  ) {
    const distinctId = getAnalyticsDistinctId(context);

    if (!distinctId) return;

    const payload = compactValue({
      ...(properties as AnalyticsProperties | undefined),
      env:
        process.env.RAILWAY_ENVIRONMENT_NAME ||
        process.env.NODE_ENV ||
        'unknown',
      locale: context.locale,
      region: context.region,
      platform: context.platform,
      authenticated_user_id: context.userId,
      request_distinct_id: context.requestDistinctId,
      anonymous_id: context.anonymousId,
    }) as AnalyticsProperties;

    // Widen away from the per-event tuple so `.includes('GA'|'Ads')` typechecks
    // under a generic EventName index.
    const destinations: EventDestination[] = EVENT_ROUTING_POLICY[event] ?? [
      'PH',
    ];

    const allowedDestinations = await this.resolveAllowedDestinations(
      event,
      destinations,
      context,
    );

    // 1. PostHog — capture() returns void in posthog-node v5 (D13); do not await.
    if (this.client && allowedDestinations.includes('PH')) {
      try {
        if (this.debug) {
          this.logger.debug(`capture:${event} distinct_id=${distinctId}`);
        }

        this.client.capture({
          distinctId,
          event,
          properties: payload,
        });
      } catch (error) {
        this.logger.warn(
          `Failed to capture ${event} in PostHog: ${
            error instanceof Error ? error.message : 'Unknown error'
          }`,
        );
      }
    }

    // 2. GA4 Measurement Protocol (server-side money/conversion events).
    // Deliberately NOT awaited: outbound Google must not add latency.
    // Consent already resolved once above (shared with PH).
    if (
      allowedDestinations.includes('GA') ||
      allowedDestinations.includes('Ads')
    ) {
      void this.sendMarketingEvent(distinctId, event, payload);
    }
  }

  /**
   * C1/C3/C4: one purpose resolution per capture, gated by mode.
   * - off: ungated (pre-gate PH behavior)
   * - shadow: still send; log would_deny + deny_reason
   * - enforce: drop non-consented destinations (except allowlist)
   */
  private async resolveAllowedDestinations(
    event: EventName,
    destinations: EventDestination[],
    context: AnalyticsContext,
  ): Promise<EventDestination[]> {
    if (LEGITIMATE_INTEREST_EVENTS.has(event)) {
      return destinations;
    }

    if (this.consentGateMode === 'off') {
      return destinations;
    }

    const resolution = await this.consentService.getGrantedPurposes({
      consentId: context.consentId,
      userId: context.userId,
    });

    // TS 7: narrow via `ok === false` / `in` — boolean property checks on
    // discriminated unions do not always eliminate the opposite arm.
    const granted: ReadonlySet<ConsentPurpose> =
      'purposes' in resolution ? resolution.purposes : new Set();
    const resolutionDenyReason: DestinationDenyReason | null =
      'deny_reason' in resolution ? resolution.deny_reason : null;

    const allowed: EventDestination[] = [];

    for (const destination of destinations) {
      const required = DESTINATION_CONSENT_PURPOSE[destination];
      const permitted = granted.has(required);
      if (permitted) {
        allowed.push(destination);
        continue;
      }

      const denyReason: DestinationDenyReason =
        resolutionDenyReason ?? 'purpose_denied';
      this.logConsentGateDecision(event, destination, denyReason);

      if (this.consentGateMode === 'shadow') {
        allowed.push(destination);
      }
    }

    return allowed;
  }

  private logConsentGateDecision(
    event: EventName,
    destination: EventDestination,
    denyReason: DestinationDenyReason,
  ): void {
    const verb = this.consentGateMode === 'shadow' ? 'would_deny' : 'deny';
    this.logger.log(
      `analytics consent gate ${verb} event=${event} destination=${destination} deny_reason=${denyReason}`,
    );
  }

  private async sendMarketingEvent(
    distinctId: string,
    event: string,
    payload: AnalyticsProperties,
  ): Promise<void> {
    if (!this.ga4Destination.configured) {
      return;
    }

    try {
      await this.ga4Destination.sendEvent(distinctId, event, payload);
    } catch (error) {
      this.logger.warn(
        `Failed to send consented ${event} to GA4 Measurement Protocol: ${
          error instanceof Error ? error.message : 'Unknown error'
        }`,
      );
    }
  }

  async identify(
    context: AnalyticsContext,
    properties: AnalyticsProperties = {},
  ) {
    const distinctId = context.userId || getAnalyticsDistinctId(context);

    if (!this.client || !distinctId) return;

    try {
      if (this.debug) {
        this.logger.debug(`identify:${distinctId}`);
      }

      // identify() returns void in posthog-node v5 — do not await.
      this.client.identify({
        distinctId,
        properties: compactValue({
          ...properties,
          locale: context.locale,
          region: context.region,
          platform: context.platform,
        }) as AnalyticsProperties,
      });
    } catch (error) {
      this.logger.warn(
        `Failed to identify ${distinctId}: ${
          error instanceof Error ? error.message : 'Unknown error'
        }`,
      );
    }
  }

  async onModuleDestroy() {
    if (!this.client) {
      return;
    }

    // Default shutdown waits 30s and can eat Railway's whole SIGTERM window.
    try {
      await this.client.shutdown(3_000);
    } catch (error) {
      this.logger.warn(
        `PostHog shutdown failed: ${
          error instanceof Error ? error.message : 'Unknown error'
        }`,
      );
    }
  }
}
