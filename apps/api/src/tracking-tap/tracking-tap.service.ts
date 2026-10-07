import { HttpException, Injectable, Logger } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { isValidObjectId, Model, Types } from 'mongoose';

import { Offer } from 'src/offer/schemas/offer.schema';
import {
  TrackingTap,
  TrackingTapFlow,
  TrackingTapResult,
} from './schemas/tracking-tap.schema';
import { TapClient, toTapClient } from './tap-client';
import { stampTapIdInResult } from './tap-id';
import {
  TapOrderRetentionStatus,
  tapExpiresAtForOrderStatus,
} from './tap-retention';
import { TapSnapshot, tapSnapshotFromRow } from './tap-snapshot';

/**
 * Upper bound on tap writes waiting on Mongo at once. Beyond it a tap is
 * dropped (and counted in a throttled warn) rather than queued: a slow or
 * disconnected database must never grow memory in proportion to member
 * traffic. Sized well above the mint rate limits (20/min/member).
 */
export const TRACKING_TAP_MAX_IN_FLIGHT = 200;

/** #3109 — durable counter for drops when the in-flight queue is full. */
export const TRACKING_TAP_DROP_COUNTS_COLLECTION = 'tracking_tap_drop_counts';

/** Day-keyed counter rows (`_id` = Bangkok YYYY-MM-DD). */
type TrackingTapDropCountRow = { _id: string; count: number };

/** Country lookups are an indexed findOne on `{source, offer_id}`; cap them. */
const COUNTRY_LOOKUP_MAX_TIME_MS = 1_500;
/** The member-history read sits on a status poll; it uses the member index. */
const HISTORY_LOOKUP_MAX_TIME_MS = 500;
const COUNTRY_CACHE_TTL_MS = 10 * 60 * 1000;
const COUNTRY_CACHE_MAX_ENTRIES = 1_000;
const DROP_WARN_INTERVAL_MS = 60_000;
const TAP_LOOKUP_MAX_TIME_MS = 1_500;

/** A code is stored only when it is a plain machine token (no URL, no text). */
const SAFE_CODE = /^[A-Za-z0-9_.-]{1,64}$/;

export type TrackingTapContext = {
  flow: TrackingTapFlow;
  partner: string;
  userId?: string | null;
  offerId?: number | null;
  merchantId?: number | null;
  /** Xtra shop id; stored as a string. */
  shopId?: string | number | null;
  /** `Date.now()` when the tap started; defaults to the moment of recording. */
  startedAtMs?: number;
  /**
   * #3096 — the app build that made the tap, from {@link readTapClient}.
   * Absent for older builds and for callers that send no build header.
   */
  client?: TapClient | null;
  /**
   * #3109 — pre-allocated tap ObjectId (hex). When set, the row uses this `_id`
   * so the same id can be stamped into `aff_sub3` on the link.
   */
  tapId?: string | Types.ObjectId | null;
};

export type TapFailureDescription = {
  failure_code: string;
  http_status: number;
  upstream_status?: number;
};

function finiteNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value)
    ? value
    : undefined;
}

function resolveTapObjectId(
  value: TrackingTapContext['tapId'],
): Types.ObjectId | undefined {
  if (!value) return undefined;
  if (value instanceof Types.ObjectId) return value;
  if (typeof value === 'string' && isValidObjectId(value)) {
    return new Types.ObjectId(value);
  }
  return undefined;
}

/** Bangkok calendar day `YYYY-MM-DD` for drop counters (#3109). */
export function bangkokDropDayKey(at: Date = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Bangkok',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(at);
}

/**
 * Reduce an error to what the tap record may keep: a stable code and the HTTP
 * statuses. The message is deliberately dropped — provider and validation
 * messages can quote the member's product URL.
 */
export function describeTapFailure(error: unknown): TapFailureDescription {
  if (error instanceof HttpException) {
    const status = error.getStatus();
    const body = error.getResponse();
    const record =
      typeof body === 'object' && body !== null
        ? (body as Record<string, unknown>)
        : {};
    const code =
      typeof record.code === 'string' && SAFE_CODE.test(record.code)
        ? record.code
        : `HTTP_${status}`;
    const upstream = finiteNumber(record.upstreamStatusCode);
    return {
      failure_code: code,
      http_status: status,
      ...(upstream !== undefined ? { upstream_status: upstream } : {}),
    };
  }
  const upstream = finiteNumber(
    (error as { response?: { status?: unknown } } | null)?.response?.status,
  );
  return {
    failure_code: 'UNEXPECTED_ERROR',
    http_status: 500,
    ...(upstream !== undefined ? { upstream_status: upstream } : {}),
  };
}

/**
 * #2873 — records every tracking-link tap (success or failure) into the
 * append-only `tracking_taps` collection.
 *
 * #3109 — every successful deeplink answer is stamped with `aff_sub3=t_<id>`
 * via {@link observe} / {@link deliverDeeplink}, and retention follows order
 * status through {@link applyOrderRetention}.
 *
 * Contract for callers: every method is fire-and-forget and NEVER throws or
 * rejects into the redirect path. The write happens after the caller has its
 * answer; a Mongo outage costs a log line, not a customer's click-out.
 *
 * Callers: InvolveController (create-affiliate, create-affiliate-ai,
 * xtra-click, manual-click), AffiliateTrackingService (/affiliate/tracking-link),
 * GototrackService.activate, SponsorGoService (/go mint). Each front door
 * passes `readTapClient(req)` as `client` so the row carries the app build.
 */
@Injectable()
export class TrackingTapService {
  private readonly logger = new Logger(TrackingTapService.name);
  private readonly inFlight = new Set<Promise<void>>();
  private readonly countryCache = new Map<
    string,
    { at: number; countries: string[] | undefined }
  >();
  private droppedSinceWarn = 0;
  private lastDropWarnAt = 0;

  constructor(
    @InjectModel(TrackingTap.name)
    private readonly tapModel: Model<TrackingTap>,
    @InjectModel(Offer.name)
    private readonly offerModel: Model<Offer>,
  ) {}

  /** Fresh ObjectId for a tap that will be stamped onto the link. */
  allocateTapId(): Types.ObjectId {
    return new Types.ObjectId();
  }

  recordSuccess(context: TrackingTapContext): void {
    this.enqueue(context, 'success', undefined);
  }

  recordFailure(context: TrackingTapContext, error: unknown): void {
    this.enqueue(context, 'failure', error);
  }

  /**
   * Record the outcome of `work` and, on success, stamp `aff_sub3=t_<id>` onto
   * any deeplink in the answer. Hands back the SAME settlement (stamped).
   */
  observe<T>(
    context: TrackingTapContext,
    work: PromiseLike<T> | T,
  ): Promise<T> {
    const startedAtMs = context.startedAtMs ?? Date.now();
    const tapId = resolveTapObjectId(context.tapId) ?? this.allocateTapId();
    return Promise.resolve(work).then(
      (value) => {
        const stamped = stampTapIdInResult(value, tapId);
        this.recordSuccess({ ...context, startedAtMs, tapId });
        return stamped;
      },
      (error: unknown) => {
        this.recordFailure({ ...context, startedAtMs, tapId }, error);
        throw error;
      },
    );
  }

  /**
   * #3109 — stamp + record a deeplink we are handing to the client (cache hit,
   * poll ready, or a path that did not go through {@link observe}).
   */
  deliverDeeplink(context: TrackingTapContext, deeplink: string): string {
    const tapId = resolveTapObjectId(context.tapId) ?? this.allocateTapId();
    const stamped = stampTapIdInResult(deeplink, tapId);
    this.recordSuccess({
      ...context,
      tapId,
      startedAtMs: context.startedAtMs ?? Date.now(),
    });
    return stamped;
  }

  /**
   * #2880 — whether this member's latest `/affiliate/tracking-link` tap on
   * this link, within `windowMs`, failed. The backup-partner status poll uses
   * it (shared across instances) to know the backup was started for this tap.
   *
   * Never throws: an unreadable history answers `false`, which keeps the poll
   * on the primary link, exactly as without the backup feature.
   */
  async hasRecentFailure(
    userId: string,
    partner: string,
    offerId: number,
    windowMs: number,
  ): Promise<boolean> {
    try {
      if (!isValidObjectId(userId)) return false;
      const latest = (await this.tapModel
        .findOne({
          user_id: new Types.ObjectId(userId),
          offer_id: offerId,
          partner,
          flow: 'affiliate_tracking_link',
          occurred_at: { $gte: new Date(Date.now() - windowMs) },
        })
        .sort({ occurred_at: -1 })
        .select('result')
        .maxTimeMS(HISTORY_LOOKUP_MAX_TIME_MS)
        .lean()) as { result?: unknown } | null;
      return latest?.result === 'failure';
    } catch {
      return false;
    }
  }

  /** Load tap facts for ingest / claim copy. Never throws. */
  async loadTapSnapshot(
    tapId: Types.ObjectId,
  ): Promise<TapSnapshot | undefined> {
    try {
      const row = await this.tapModel
        .findById(tapId)
        .select(
          '_id occurred_at partner flow offer_id client_platform client_version',
        )
        .maxTimeMS(TAP_LOOKUP_MAX_TIME_MS)
        .lean();
      return tapSnapshotFromRow(
        row as Parameters<typeof tapSnapshotFromRow>[0],
      );
    } catch {
      return undefined;
    }
  }

  /**
   * Latest successful tap for this member on a provider offer (claim copy).
   * Never throws.
   */
  async findLatestSuccessTapForOffer(
    userId: string,
    partner: string,
    offerId: number,
  ): Promise<TapSnapshot | undefined> {
    try {
      if (!isValidObjectId(userId)) return undefined;
      const row = await this.tapModel
        .findOne({
          user_id: new Types.ObjectId(userId),
          offer_id: offerId,
          partner,
          result: 'success',
        })
        .sort({ occurred_at: -1 })
        .select(
          '_id occurred_at partner flow offer_id client_platform client_version',
        )
        .maxTimeMS(TAP_LOOKUP_MAX_TIME_MS)
        .lean();
      return tapSnapshotFromRow(
        row as Parameters<typeof tapSnapshotFromRow>[0],
      );
    } catch {
      return undefined;
    }
  }

  /**
   * #3109 — set / clear `expires_at` from order status. Pending unsets (keep
   * always). Never throws into the money path.
   */
  applyOrderRetention(
    tapId: Types.ObjectId,
    status: TapOrderRetentionStatus,
    at: Date = new Date(),
    linked?: { conversionId?: Types.ObjectId; claimId?: Types.ObjectId },
  ): void {
    const expiresAt = tapExpiresAtForOrderStatus(status, at);
    const write = (async () => {
      const update: Record<string, unknown> = {};
      const set: Record<string, unknown> = {};
      const unset: Record<string, unknown> = {};
      if (expiresAt === null) {
        unset.expires_at = '';
      } else {
        set.expires_at = expiresAt;
      }
      if (linked?.conversionId) set.linked_conversion_id = linked.conversionId;
      if (linked?.claimId) set.linked_claim_id = linked.claimId;
      if (Object.keys(set).length) update.$set = set;
      if (Object.keys(unset).length) update.$unset = unset;
      if (!update.$set && !update.$unset) return;
      await this.tapModel
        .updateOne({ _id: tapId }, update)
        .maxTimeMS(TAP_LOOKUP_MAX_TIME_MS);
    })()
      .catch((error: unknown) => {
        this.logger.warn(
          `Tap retention not updated (tap=${tapId.toHexString()}, status=${status}): ${
            error instanceof Error ? error.message : 'unknown error'
          }`,
        );
      })
      .finally(() => {
        this.inFlight.delete(write);
      });
    this.inFlight.add(write);
  }

  /** Yesterday's dropped-tap count for the daily ops email. Never throws. */
  async droppedTapCount(dayKey: string): Promise<number> {
    try {
      const row = await this.tapModel.db
        .collection<TrackingTapDropCountRow>(
          TRACKING_TAP_DROP_COUNTS_COLLECTION,
        )
        .findOne({ _id: dayKey });
      const count = Number(row?.count);
      return Number.isFinite(count) && count > 0 ? count : 0;
    } catch {
      return 0;
    }
  }

  /** Resolves once every accepted write has settled. For tests and shutdown. */
  async flush(): Promise<void> {
    while (this.inFlight.size > 0) {
      await Promise.all(this.inFlight);
    }
  }

  private enqueue(
    context: TrackingTapContext,
    result: TrackingTapResult,
    error: unknown,
  ): void {
    try {
      if (this.inFlight.size >= TRACKING_TAP_MAX_IN_FLIGHT) {
        this.noteDropped();
        return;
      }
      const now = Date.now();
      const occurredAt = new Date(context.startedAtMs ?? now);
      const latency = context.startedAtMs
        ? Math.max(0, now - context.startedAtMs)
        : undefined;
      const failure =
        result === 'failure' ? describeTapFailure(error) : undefined;
      const write = this.write(context, result, occurredAt, latency, failure)
        .catch((writeError: unknown) => {
          this.logger.warn(
            `Tracking tap not recorded (flow=${context.flow}, partner=${context.partner}, result=${result}): ${
              writeError instanceof Error ? writeError.message : 'unknown error'
            }`,
          );
        })
        .finally(() => {
          this.inFlight.delete(write);
        });
      this.inFlight.add(write);
    } catch (unexpected) {
      // Belt and braces: building the row must not throw into a redirect.
      this.logger.warn(
        `Tracking tap skipped (flow=${context.flow}): ${
          unexpected instanceof Error ? unexpected.message : 'unknown error'
        }`,
      );
    }
  }

  private async write(
    context: TrackingTapContext,
    result: TrackingTapResult,
    occurredAt: Date,
    latencyMs: number | undefined,
    failure: TapFailureDescription | undefined,
  ): Promise<void> {
    const offerId = finiteNumber(context.offerId);
    const merchantId = finiteNumber(context.merchantId);
    const countries =
      offerId !== undefined
        ? await this.countriesFor(context.partner, offerId)
        : undefined;
    const tapId = resolveTapObjectId(context.tapId) ?? this.allocateTapId();
    const row: Record<string, unknown> = {
      _id: tapId,
      occurred_at: occurredAt,
      // #3109 — default no-order claim window; Pending orders unset this later.
      expires_at: tapExpiresAtForOrderStatus('none', occurredAt),
      flow: context.flow,
      partner: context.partner || 'unknown',
      result,
    };
    if (context.userId && isValidObjectId(context.userId)) {
      row.user_id = new Types.ObjectId(context.userId);
    }
    if (offerId !== undefined) row.offer_id = offerId;
    if (merchantId !== undefined) row.merchant_id = merchantId;
    const shopId =
      context.shopId === null || context.shopId === undefined
        ? ''
        : String(context.shopId).trim();
    if (shopId) row.shop_id = shopId.slice(0, 128);
    if (countries?.length) row.countries = countries;
    if (latencyMs !== undefined) row.latency_ms = latencyMs;
    // #3096 — re-checked here so a value that skipped readTapClient can never
    // fail schema validation and cost the whole tap row.
    const client = toTapClient(
      context.client?.platform,
      context.client?.version,
    );
    if (client) {
      row.client_platform = client.platform;
      row.client_version = client.version;
    }
    if (failure) Object.assign(row, failure);
    await this.tapModel.create(row);
  }

  private async countriesFor(
    partner: string,
    offerId: number,
  ): Promise<string[] | undefined> {
    const key = `${partner}:${offerId}`;
    const cached = this.countryCache.get(key);
    if (cached && Date.now() - cached.at < COUNTRY_CACHE_TTL_MS) {
      return cached.countries;
    }
    try {
      const sourceFilter: Record<string, unknown> =
        partner === 'involve'
          ? { $or: [{ source: 'involve' }, { source: { $exists: false } }] }
          : { source: partner };
      const offer = (await this.offerModel
        .findOne({ ...sourceFilter, offer_id: offerId })
        .select('countries_iso')
        .maxTimeMS(COUNTRY_LOOKUP_MAX_TIME_MS)
        .lean()) as { countries_iso?: unknown } | null;
      const countries = Array.isArray(offer?.countries_iso)
        ? offer.countries_iso.filter(
            (c): c is string => typeof c === 'string' && /^[A-Z]{2}$/.test(c),
          )
        : undefined;
      if (this.countryCache.size >= COUNTRY_CACHE_MAX_ENTRIES) {
        this.countryCache.clear();
      }
      this.countryCache.set(key, { at: Date.now(), countries });
      return countries;
    } catch {
      // Country is enrichment. A failed lookup still records the tap.
      return undefined;
    }
  }

  private noteDropped(): void {
    this.droppedSinceWarn += 1;
    void this.persistDropCount();
    const now = Date.now();
    if (now - this.lastDropWarnAt >= DROP_WARN_INTERVAL_MS) {
      this.logger.warn(
        `Tracking tap writes saturated; dropped ${this.droppedSinceWarn} tap record(s) since the last warning.`,
      );
      this.droppedSinceWarn = 0;
      this.lastDropWarnAt = now;
    }
  }

  private async persistDropCount(): Promise<void> {
    try {
      const day = bangkokDropDayKey();
      await this.tapModel.db
        .collection<TrackingTapDropCountRow>(
          TRACKING_TAP_DROP_COUNTS_COLLECTION,
        )
        .updateOne({ _id: day }, { $inc: { count: 1 } }, { upsert: true });
    } catch (error) {
      this.logger.warn(
        `Dropped-tap counter not persisted: ${
          error instanceof Error ? error.message : 'unknown error'
        }`,
      );
    }
  }
}
