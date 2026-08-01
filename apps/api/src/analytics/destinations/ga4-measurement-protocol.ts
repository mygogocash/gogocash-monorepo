import { Logger } from '@nestjs/common';

const GA4_ENDPOINT = 'https://www.google-analytics.com/mp/collect';

/** Cap the outbound POST so a stalled Google connection cannot pile up. */
const SEND_TIMEOUT_MS = 2_000;

/** GA4 event names: <=40 chars, alphanumeric + underscore. */
const MAX_EVENT_NAME_LENGTH = 40;

/** GA4 caps params per event at 25; leave room for engagement_time_msec. */
const MAX_EVENT_PARAMS = 24;

/** GA4 MP rejects a payload carrying more than 25 entries in `events[]`. */
const MAX_EVENTS_PER_REQUEST = 25;

/**
 * How long an event may sit in the buffer waiting for company. Short enough that
 * an ungraceful exit loses almost nothing, long enough that a burst of
 * conversions on one endpoint collapses into a single POST.
 */
const DEFAULT_BATCH_WINDOW_MS = 250;

/** Ceiling on the configurable window: telemetry must never lag by seconds. */
const MAX_BATCH_WINDOW_MS = 2_000;

/**
 * Hard ceiling on buffered events across every group. A traffic spike must cost
 * egress, not unbounded heap.
 */
const MAX_BUFFERED_EVENTS = 500;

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

/**
 * `0` is a deliberate, supported value: it turns batching off and restores
 * send-per-call, which is the kill switch if buffering ever needs to go away
 * without a deploy. Anything unparseable falls back to the default rather than
 * silently disabling or unboundedly delaying telemetry.
 */
export function resolveGa4BatchWindowMs(raw: string | undefined): number {
  if (raw === undefined || raw.trim() === '') {
    return DEFAULT_BATCH_WINDOW_MS;
  }
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed < 0) {
    return DEFAULT_BATCH_WINDOW_MS;
  }
  return Math.min(Math.floor(parsed), MAX_BATCH_WINDOW_MS);
}

type Ga4Event = {
  name: string;
  params: Record<string, string | number | boolean>;
};

/**
 * GA4 MP carries `client_id`/`user_id` at the payload root, not per event, so a
 * batch may only ever hold events belonging to one identity pair.
 */
type Ga4Batch = {
  clientId: string;
  userId: string;
  events: Ga4Event[];
};

function describeBatch(events: Ga4Event[]): string {
  return events.length === 1
    ? events[0].name
    : `${events.length} batched events (${events[0].name}, ...)`;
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
  private readonly batchWindowMs = resolveGa4BatchWindowMs(
    process.env.GA4_BATCH_WINDOW_MS,
  );

  /** Buffered events, keyed by the identity pair a GA4 payload is scoped to. */
  private readonly buffer = new Map<string, Ga4Batch>();
  private bufferedCount = 0;
  private flushTimer: ReturnType<typeof setTimeout> | null = null;
  /** Posts already handed to `fetch`, so `flush()` can wait for them too. */
  private readonly inFlight = new Set<Promise<void>>();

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
   * Queue a single conversion event. Never throws — telemetry must not fail a user
   * request. Callers must NOT await this on a request path; see AnalyticsService.
   *
   * Unless the window is disabled, this resolves once the event is buffered, not
   * once Google has it. `flush()` is the only way to await delivery.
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

    const ga4Event: Ga4Event = {
      name: normalizeGa4EventName(event),
      params: {
        ...sanitizeGa4Params(properties),
        engagement_time_msec: 100,
      },
    };

    if (this.batchWindowMs === 0) {
      await this.post({ clientId, userId: distinctId, events: [ga4Event] });
      return;
    }

    this.enqueue(clientId, distinctId, ga4Event);
  }

  /**
   * Post everything buffered and wait for it — plus anything already in flight —
   * to settle. Called on shutdown so a SIGTERM does not drop the open window.
   * Never throws, for the same reason `sendEvent` does not.
   */
  async flush(): Promise<void> {
    this.drain();
    // `post` resolves on every path, so this settles rather than rejecting. The
    // drain above is what populates `inFlight`, hence the ordering. `Promise.all`
    // materializes the set synchronously, so the later `finally` deletions cannot
    // race this.
    await Promise.all(this.inFlight);
  }

  private enqueue(clientId: string, userId: string, event: Ga4Event): void {
    // `client_id` arrives unsanitized from properties, so the separator must be a
    // character a caller cannot smuggle in to collide two identities into a single
    // payload. A space or a colon would be forgeable; NUL is not. Written as an
    // escape so the source file stays plain text for grep-based tooling.
    const key = `${clientId}\u0000${userId}`;
    let batch = this.buffer.get(key);
    if (!batch) {
      batch = { clientId, userId, events: [] };
      this.buffer.set(key, batch);
    }
    batch.events.push(event);
    this.bufferedCount += 1;

    // A full group gains nothing by waiting — GA4 will not take a 26th event.
    if (batch.events.length >= MAX_EVENTS_PER_REQUEST) {
      this.takeBatch(key);
    }
    if (this.bufferedCount >= MAX_BUFFERED_EVENTS) {
      this.drain();
    }
    this.scheduleFlush();
  }

  /** Detach one group from the buffer and start its post. */
  private takeBatch(key: string): void {
    const batch = this.buffer.get(key);
    if (!batch) {
      return;
    }
    this.buffer.delete(key);
    this.bufferedCount -= batch.events.length;
    this.track(this.post(batch));
  }

  private drain(): void {
    // Snapshot the keys first — `takeBatch` deletes from the buffer as it goes.
    const keys = Array.from(this.buffer.keys());
    for (const key of keys) {
      this.takeBatch(key);
    }
    // Nothing left to flush, so a timer still armed would only wake to no-op.
    // (When drain runs *from* that timer the handle is already cleared.)
    if (this.flushTimer) {
      clearTimeout(this.flushTimer);
      this.flushTimer = null;
    }
  }

  private scheduleFlush(): void {
    if (this.flushTimer || this.buffer.size === 0) {
      return;
    }
    this.flushTimer = setTimeout(() => {
      this.flushTimer = null;
      this.drain();
    }, this.batchWindowMs);
    // An open telemetry window must never hold the process past SIGTERM.
    this.flushTimer.unref();
  }

  private track(send: Promise<void>): void {
    this.inFlight.add(send);
    void send.finally(() => this.inFlight.delete(send));
  }

  private async post(batch: Ga4Batch): Promise<void> {
    // The api_secret has to travel as a query param (GA4 MP has no header form), so
    // the URL is built locally and never logged.
    const endpoint = `${GA4_ENDPOINT}?measurement_id=${encodeURIComponent(
      this.measurementId,
    )}&api_secret=${encodeURIComponent(this.apiSecret)}`;

    const payload = {
      client_id: batch.clientId,
      user_id: batch.userId,
      events: batch.events,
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
          `GA4 Measurement Protocol error for ${describeBatch(
            batch.events,
          )}: HTTP ${response.status}`,
        );
      }
    } catch (error) {
      // Deliberately excludes the endpoint: it carries the api_secret.
      this.logger.warn(
        `Failed to send GA4 Measurement Protocol event ${describeBatch(
          batch.events,
        )}: ${error instanceof Error ? error.message : 'Unknown error'}`,
      );
    }
  }
}
