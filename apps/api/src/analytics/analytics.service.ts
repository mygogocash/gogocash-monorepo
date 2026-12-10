import { Injectable, Logger, OnModuleDestroy, Optional } from '@nestjs/common';
import { PostHog } from 'posthog-node';
import {
  DESTINATION_CONSENT_PURPOSE,
  EVENT_ROUTING_POLICY,
  LEGITIMATE_INTEREST_EVENTS,
  projectEventPayload,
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
import { AnalyticsOutboxService } from './analytics-outbox.service';
import { ErasedMemberRegistry } from './erased-member-registry';
import {
  readTrustedDeploymentEnvironment,
  readTrustedDeploymentRevision,
} from '../customer-billing/revenuecat-deployment-environment';
import { ANALYTICS_SYSTEM_DISTINCT_ID } from 'src/withdraw/withdraw-analytics';

type AnalyticsProperties = Record<string, unknown>;

/** PostHog specials allowed alongside a typed event payload — not a free bag. */
export type AnalyticsExtras = {
  $set?: Record<string, unknown>;
  $set_once?: Record<string, unknown>;
  /**
   * Deterministic idempotency key (PH-1.4). Only consulted for
   * `MONEY_AUTHORITATIVE_EVENTS` when `ANALYTICS_OUTBOX_ENABLED=true` — every
   * other event ignores it. Never sent on to PostHog as an event property.
   */
  insertId?: string;
};

/**
 * Events whose PostHog delivery is money-authoritative enough to warrant the
 * durable outbox instead of fire-and-forget — a dropped `capture()` here
 * (SDK crash, process kill before flush) silently loses a funnel/finance
 * metric with no way to reconstruct it after the fact.
 */
const MONEY_AUTHORITATIVE_EVENTS = new Set<EventName>([
  'conversion_recorded',
  'conversion_status_changed',
  'withdraw_requested',
  'cashback_withdraw_success',
  'withdraw_failed',
  'points_granted',
]);

function isAnalyticsOutboxEnabled(): boolean {
  return process.env.ANALYTICS_OUTBOX_ENABLED === 'true';
}

export type ConsentGateMode = 'off' | 'shadow' | 'enforce';

type DestinationDenyReason = ConsentDenyReason | 'purpose_denied';

/**
 * Production is Railway or Cloudflare Containers environment name `production`
 * (canonical), or NODE_ENV=production when platform environment is unset.
 * Staging/preview/dev keep soak modes.
 */
function isProductionAnalyticsRuntime(): boolean {
  const platformEnv = readTrustedDeploymentEnvironment(process.env);
  if (platformEnv) {
    return platformEnv === 'production';
  }
  return process.env.NODE_ENV === 'production';
}

/**
 * SERVER_ANALYTICS_CONSENT_GATE ∈ off | shadow | enforce.
 * Non-prod default `shadow`: capture still sends; log what would be dropped.
 * Production rejects missing / shadow / unknown — silent fallback is forbidden.
 */
function resolveConsentGateMode(): ConsentGateMode {
  const raw = process.env.SERVER_ANALYTICS_CONSENT_GATE?.trim();
  const production = isProductionAnalyticsRuntime();

  if (production) {
    if (raw !== 'enforce') {
      throw new Error(
        `SERVER_ANALYTICS_CONSENT_GATE must be "enforce" in production (received ${
          raw === undefined || raw === '' ? 'missing' : JSON.stringify(raw)
        }). Production cannot fall back to shadow.`,
      );
    }
    return 'enforce';
  }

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

  constructor(
    private readonly consentService: PdpaConsentService,
    @Optional() private readonly outbox?: AnalyticsOutboxService,
    @Optional() private readonly erased?: ErasedMemberRegistry,
  ) {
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

  /**
   * CAN REJECT — deliberately. Two paths below are outside the PostHog
   * try/catch:
   *  - `projectEventPayload` throws on catalog drift (an event fired before its
   *    lifecycle flips to "active"). That is a programmer error and must stay
   *    loud, so tests and CI catch an unreviewed event before it ships.
   *  - `resolveAllowedDestinations` awaits `consentService.getGrantedPurposes`,
   *    a database call, so a Mongo blip surfaces here too.
   *
   * Because of that, EVERY call site must attach a `.catch()` and must never use
   * a bare `void`: `void` on a rejecting promise is an unhandled rejection, and
   * on Node 26 that TERMINATES the process. Enforced by
   * `analytics-fire-and-forget.spec.ts`.
   */
  async capture<TName extends EventName>(
    event: TName,
    context: AnalyticsContext,
    properties?: EventPayloadMap[TName] & AnalyticsExtras,
  ) {
    const distinctId = getAnalyticsDistinctId(context);

    if (!distinctId) return;

    // #6645: a member who asked to be erased is not sent, to the provider or to
    // the outbox. Memory only: this is a hot, fire-and-forget path, so there is
    // no awaited database read here. The limit, stated plainly: before the
    // registry's first successful load on this instance, for an id past its
    // 50,000-id limit, and for a member erased on another instance within the
    // last refresh interval (5 minutes), `holds` is false and the event is sent
    // as before. If the erasure's own `enqueueDeletion` call fails, no row
    // exists and nothing is guarded. The outbox consumer reads the database for
    // any id the set does not hold before it delivers a queued row. The check is
    // repeated, in memory, right before each real send below, because awaited
    // steps run in between and an erasure can land during them.
    const erased = () => this.erased?.holds(distinctId) === true;
    if (erased()) return;

    // Never forward the outbox routing key to a destination as an event
    // property — it exists only to dedupe the outbox row.
    const { insertId, ...eventProperties } = (properties ??
      {}) as AnalyticsProperties & { insertId?: string };

    // Deployment environment — mirrors the client `env` super property.
    // Kept alongside `env` (rather than replacing it) since existing
    // dashboards/destinations already key off `env`.
    const environmentValue =
      readTrustedDeploymentEnvironment(process.env) ||
      process.env.NODE_ENV ||
      'unknown';

    const rawPayload = compactValue({
      ...eventProperties,
      env: environmentValue,
      environment: environmentValue,
      surface: context.surface,
      release: readTrustedDeploymentRevision(process.env),
      locale: context.locale,
      region: context.region,
      platform: context.platform,
      authenticated_user_id: context.userId,
      request_distinct_id: context.requestDistinctId,
      anonymous_id: context.anonymousId,
    }) as AnalyticsProperties;

    // Runtime payload safety (PH-1.2): reject planned-lifecycle events,
    // strip anything outside the event's declared schema/allowlist, and
    // scrub forbidden PII (e.g. `consent_id`) before it ever reaches a
    // vendor SDK. Every call site above is a known-active event, so this
    // never returns null on the server path — it only throws for a genuine
    // catalog drift (an event fired before its lifecycle flips to "active").
    const payload = (projectEventPayload(event, rawPayload, {
      side: 'server',
    }) ?? rawPayload) as AnalyticsProperties;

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
      // Re-check: the consent lookup above was awaited.
      if (erased()) return;
      const routedThroughOutbox =
        this.outbox &&
        isAnalyticsOutboxEnabled() &&
        MONEY_AUTHORITATIVE_EVENTS.has(event) &&
        (await this.tryEnqueueOutbox(event, distinctId, insertId, payload));

      // Re-check: the outbox enqueue was awaited.
      if (!routedThroughOutbox && !erased()) {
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
    }

    // 2. GA4 Measurement Protocol (server-side money/conversion events).
    // Deliberately NOT awaited: outbound Google must not add latency.
    // Consent already resolved once above (shared with PH).
    if (
      !erased() &&
      (allowedDestinations.includes('GA') ||
        allowedDestinations.includes('Ads'))
    ) {
      // Explicit `.catch()`, not a bare `void`: this promise escapes the
      // enclosing await chain, so no call site could ever catch it, and an
      // unhandled rejection would terminate the process.
      this.sendMarketingEvent(distinctId, event, payload).catch((error) => {
        this.logger.warn(
          `Marketing destination dispatch failed for ${event}: ${
            error instanceof Error ? error.name : 'unknown error'
          }`,
        );
      });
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

    /*
     * #1465 — count the drop, do not just log it.
     *
     * A log line cannot be alerted on and does not survive into PostHog, so a
     * denied money-path event left a zero that reads identically to "the
     * product had no conversions". This makes suppression a first-class,
     * countable signal.
     *
     * Only in enforce mode: `shadow` still sends the event, so nothing is lost
     * and a counter there would overstate the damage.
     *
     * NO member identity is forwarded — the context is the system distinct id
     * and nothing else. This reports THAT an event was dropped, never whose.
     *
     * Safe from recursion by construction: `analytics_consent_suppressed` is in
     * LEGITIMATE_INTEREST_EVENTS, so resolveAllowedDestinations returns before
     * it can reach this method again. That allowlist entry is load-bearing.
     *
     * Fire-and-forget with a swallow: telemetry about a dropped event must
     * never itself break the capture path.
     */
    if (this.consentGateMode !== 'enforce') {
      return;
    }

    void this.capture(
      'analytics_consent_suppressed',
      {
        requestDistinctId: ANALYTICS_SYSTEM_DISTINCT_ID,
        platform: 'api',
      },
      {
        suppressed_event: event,
        destination,
        deny_reason: denyReason,
      },
    ).catch(() => undefined);
  }

  /**
   * PH-1.4: route a money-authoritative event through the durable outbox
   * instead of the SDK's in-memory queue. Requires the caller to have passed
   * a real `insertId` — a fabricated fallback would give the outbox's unique
   * index false confidence about dedup, which is worse than no outbox at all.
   * Returns false (falls through to the direct SDK path) when no `insertId`
   * was supplied, so a not-yet-migrated call site keeps working exactly as
   * it does today rather than silently losing the event.
   */
  private async tryEnqueueOutbox(
    event: EventName,
    distinctId: string,
    insertId: string | undefined,
    payload: AnalyticsProperties,
  ): Promise<boolean> {
    if (!insertId) {
      this.logger.warn(
        `${event} is money-authoritative and ANALYTICS_OUTBOX_ENABLED=true, but no insertId was supplied — falling back to direct capture for this call site.`,
      );
      return false;
    }

    try {
      await this.outbox!.enqueueMoneyEvent({
        insertId,
        eventName: event,
        distinctId,
        payload,
        occurredAt: new Date(),
      });
      return true;
    } catch (error) {
      this.logger.warn(
        `Failed to enqueue ${event} to the analytics outbox, falling back to direct capture: ${
          error instanceof Error ? error.message : 'Unknown error'
        }`,
      );
      return false;
    }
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

    // #6645: as in `capture`, memory only, with the same remaining gap.
    if (this.erased?.holds(distinctId)) return;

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
    // GA4 holds events behind a short batch window; drain it before the process
    // exits, and do it before the early return so a PostHog-less boot still
    // delivers the open window. Never rejects.
    await this.ga4Destination.flush();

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
