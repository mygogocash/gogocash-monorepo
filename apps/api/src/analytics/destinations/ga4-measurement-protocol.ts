import { Logger } from '@nestjs/common';

const GA4_ENDPOINT = 'https://www.google-analytics.com/mp/collect';

/** Cap the outbound POST so a stalled Google connection cannot pile up. */
const SEND_TIMEOUT_MS = 2_000;

/** GA4 event names: <=40 chars, alphanumeric + underscore. */
const MAX_EVENT_NAME_LENGTH = 40;

/** GA4 caps params per event at 25; leave room for engagement_time_msec. */
const MAX_EVENT_PARAMS = 24;

/**
 * Property keys that must never leave our infrastructure for Google. The event
 * dictionary already models money as bucketed `*_band` values, but properties arrive
 * here as a loose bag, so strip direct identifiers defensively rather than trusting
 * every call site to have done so.
 */
const BLOCKED_PARAM_KEYS = new Set([
  'email',
  'email_sha256',
  'phone',
  'phone_e164',
  'phone_sha256',
  'full_name',
  'national_id',
  'id_card',
  'bank_account',
  'promptpay',
  'address',
  'ip',
  'ip_address',
  'password',
  'token',
  'otp',
  'balance',
  'amount',
  'amount_thb',
  'withdraw_amount',
]);

function isScalar(value: unknown): boolean {
  return (
    typeof value === 'string' ||
    typeof value === 'number' ||
    typeof value === 'boolean'
  );
}

/**
 * GA4 only stores scalar params, so anything else is dropped rather than silently
 * stringified into a useless `[object Object]` dimension.
 */
export function sanitizeGa4Params(
  properties: Record<string, unknown>,
): Record<string, string | number | boolean> {
  const out: Record<string, string | number | boolean> = {};
  for (const [key, value] of Object.entries(properties)) {
    if (Object.keys(out).length >= MAX_EVENT_PARAMS) break;
    if (BLOCKED_PARAM_KEYS.has(key.toLowerCase())) continue;
    if (value === null || value === undefined) continue;
    if (!isScalar(value)) continue;
    out[key] = value as string | number | boolean;
  }
  return out;
}

export function normalizeGa4EventName(event: string): string {
  return event.slice(0, MAX_EVENT_NAME_LENGTH).replace(/[^a-zA-Z0-9_]/g, '_');
}

export class GA4MeasurementProtocolDestination {
  private readonly logger = new Logger(GA4MeasurementProtocolDestination.name);
  private readonly measurementId = process.env.GA4_MEASUREMENT_ID?.trim() ?? '';
  private readonly apiSecret = process.env.GA4_API_SECRET?.trim() ?? '';
  /**
   * Explicit opt-in so a staging box that inherits production credentials does not
   * write into the production GA4 property.
   */
  private readonly enabled =
    process.env.GA4_MEASUREMENT_PROTOCOL_ENABLED === 'true';

  constructor() {
    // Startup validation: a misconfigured destination must be loud once at boot
    // rather than silently discarding every event for the life of the process.
    if (!this.enabled) {
      this.logger.log(
        'GA4 Measurement Protocol disabled (GA4_MEASUREMENT_PROTOCOL_ENABLED is not "true").',
      );
      return;
    }
    const missing = [
      !this.measurementId && 'GA4_MEASUREMENT_ID',
      !this.apiSecret && 'GA4_API_SECRET',
    ].filter(Boolean);
    if (missing.length) {
      this.logger.error(
        `GA4 Measurement Protocol is enabled but ${missing.join(' and ')} ${
          missing.length > 1 ? 'are' : 'is'
        } not set — server-side conversion events will be dropped.`,
      );
    }
  }

  get configured(): boolean {
    return this.enabled && Boolean(this.measurementId && this.apiSecret);
  }

  /**
   * Fire a single conversion event. Never throws — telemetry must not fail a user
   * request. Callers must NOT await this on a request path; see AnalyticsService.
   *
   * TODO(#894-followup): GA4 MP accepts up to 25 events per request. Batching behind
   * a short flush window would cut egress on high-traffic conversion endpoints.
   */
  async sendEvent(
    distinctId: string,
    event: string,
    properties: Record<string, unknown> = {},
  ): Promise<void> {
    if (!this.configured) {
      return;
    }

    const clientId = properties.client_id
      ? String(properties.client_id)
      : distinctId.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 36);
    if (!clientId) {
      // A constant fallback ('anonymous') would collapse every id-less caller into a
      // single GA4 user and corrupt user counts, so drop the event instead.
      this.logger.warn(
        `Skipping GA4 event ${event}: no usable client_id from distinct id.`,
      );
      return;
    }

    // The api_secret has to travel as a query param (GA4 MP has no header form), so
    // the URL is built locally and never logged.
    const endpoint = `${GA4_ENDPOINT}?measurement_id=${encodeURIComponent(
      this.measurementId,
    )}&api_secret=${encodeURIComponent(this.apiSecret)}`;

    const payload = {
      client_id: clientId,
      user_id: distinctId,
      events: [
        {
          name: normalizeGa4EventName(event),
          params: {
            ...sanitizeGa4Params(properties),
            engagement_time_msec: 100,
          },
        },
      ],
    };

    try {
      const response = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
      });

      if (!response.ok) {
        this.logger.warn(
          `GA4 Measurement Protocol error for ${event}: HTTP ${response.status}`,
        );
      }
    } catch (error) {
      // Deliberately excludes the endpoint: it carries the api_secret.
      this.logger.warn(
        `Failed to send GA4 Measurement Protocol event ${event}: ${
          error instanceof Error ? error.message : 'Unknown error'
        }`,
      );
    }
  }
}
