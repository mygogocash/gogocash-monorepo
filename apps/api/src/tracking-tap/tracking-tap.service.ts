import { HttpException, Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { isValidObjectId, Model, Types } from 'mongoose';

import { Offer } from 'src/offer/schemas/offer.schema';
import { TrackingTapDropCount } from './schemas/tracking-tap-drop-count.schema';
import {
  TrackingTap,
  TrackingTapFlow,
  TrackingTapResult,
  TRACKING_TAP_LEGACY_TTL_INDEX,
  TRACKING_TAP_TTL_INDEX,
} from './schemas/tracking-tap.schema';
import { TapClient, toTapClient } from './tap-client';
import { parseTapId, withTapSubId } from './tap-id';
import {
  noOrderTapExpiresAt,
  retentionForOrderStatus,
} from './tap-retention';
import { buildTapSnapshot, type TapSnapshotFields } from './tap-snapshot';

/**
 * Upper bound on tap writes waiting on Mongo at once. Beyond it a tap is
 * dropped (and counted in a throttled warn) rather than queued: a slow or
 * disconnected database must never grow memory in proportion to member
 * traffic. Sized well above the mint rate limits (20/min/member).
 */
export const TRACKING_TAP_MAX_IN_FLIGHT = 200;

/** Country lookups are an indexed findOne on `{source, offer_id}`; cap them. */
const COUNTRY_LOOKUP_MAX_TIME_MS = 1_500;
/** The member-history read sits on a status poll; it uses the member index. */
const HISTORY_LOOKUP_MAX_TIME_MS = 500;
/** Poll settle reuses a recent success tap for the same member/offer/partner. */
const POLL_REUSE_WINDOW_MS = 30 * 60 * 1000;
const COUNTRY_CACHE_TTL_MS = 10 * 60 * 1000;
const COUNTRY_CACHE_MAX_ENTRIES = 1_000;
const DROP_WARN_INTERVAL_MS = 60_000;
/** Bangkok is UTC+7 all year. */
const BANGKOK_OFFSET_MS = 7 * 60 * 60 * 1000;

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
   * #3109 — pre-allocated tap `_id` so the secured `aff_sub3` stamp and the
   * written row share one identity. Allocated by {@link allocateTapId}.
   */
  tapId?: Types.ObjectId;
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

function bangkokDayKey(now: Date = new Date()): string {
  const shifted = new Date(now.getTime() + BANGKOK_OFFSET_MS);
  return shifted.toISOString().slice(0, 10);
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
 * Contract for callers: every method is fire-and-forget and NEVER throws or
 * rejects into the redirect path (except {@link deliverDeeplink}, which
 * rethrows the original mint error unchanged after recording). The write
 * happens after the caller has its answer; a Mongo outage costs a log line,
 * not a customer's click-out.
 *
 * Callers: InvolveController (create-affiliate, create-affiliate-ai,
 * xtra-click, manual-click), AffiliateTrackingService (/affiliate/tracking-link),
 * GototrackService.activate, SponsorGoService (/go mint). Each front door
 * passes `readTapClient(req)` as `client` so the row carries the app build.
 *
 * #3109 — secured `aff_sub3=t_<id>` stamp + status-based `expires_at` retention.
 */
@Injectable()
export class TrackingTapService implements OnModuleInit {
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
    @InjectModel(TrackingTapDropCount.name)
    private readonly dropCountModel: Model<TrackingTapDropCount>,
  ) {}

  async onModuleInit(): Promise<void> {
    try {
      const indexes = await this.tapModel.collection.indexes();
      const hasNew = indexes.some((idx) => idx.name === TRACKING_TAP_TTL_INDEX);
      const hasLegacy = indexes.some(
        (idx) => idx.name === TRACKING_TAP_LEGACY_TTL_INDEX,
      );
      if (hasNew && hasLegacy) {
        await this.tapModel.collection.dropIndex(TRACKING_TAP_LEGACY_TTL_INDEX);
        this.logger.log(
          `Dropped legacy tap TTL index ${TRACKING_TAP_LEGACY_TTL_INDEX}.`,
        );
      }
    } catch (error) {
      this.logger.warn(
        `Could not drop legacy tap TTL index: ${
          error instanceof Error ? error.message : 'unknown error'
        }`,
      );
    }
  }

  /** Pre-allocate the tap `_id` that will ride on `aff_sub3`. */
  allocateTapId(): Types.ObjectId {
    return new Types.ObjectId();
  }

  /**
   * #3109 B1 — await a minted deeplink, stamp `aff_sub3=t_<id>` AFTER the
   * partner mint (cache reuse included), then record the tap with that `_id`.
   * Rethrows the original mint error unchanged after recording failure.
   */
  async deliverDeeplink(
    context: TrackingTapContext,
    work: PromiseLike<string> | string,
  ): Promise<string> {
    const tapId = context.tapId ?? this.allocateTapId();
    const startedAtMs = context.startedAtMs ?? Date.now();
    const ctx: TrackingTapContext = { ...context, tapId, startedAtMs };
    try {
      const deeplink = await Promise.resolve(work);
      const stamped = withTapSubId(deeplink, tapId);
      this.recordSuccess(ctx);
      return stamped;
    } catch (error: unknown) {
      this.recordFailure(ctx, error);
      throw error;
    }
  }

  /**
   * #3109 B1 — same as {@link deliverDeeplink} for `{ deeplink }` mint results
   * (Xtra / manual click). Stamps only `deeplink`; other fields pass through.
   */
  async deliverDeeplinkResult<T extends { deeplink: string }>(
    context: TrackingTapContext,
    work: PromiseLike<T> | T,
  ): Promise<T> {
    const tapId = context.tapId ?? this.allocateTapId();
    const startedAtMs = context.startedAtMs ?? Date.now();
    const ctx: TrackingTapContext = { ...context, tapId, startedAtMs };
    try {
      const result = await Promise.resolve(work);
      this.recordSuccess(ctx);
      return { ...result, deeplink: withTapSubId(result.deeplink, tapId) };
    } catch (error: unknown) {
      this.recordFailure(ctx, error);
      throw error;
    }
  }

  /**
   * #3109 — stamp a poll-settled cached deeplink. Reuses the member's latest
   * success tap on this offer/partner within {@link POLL_REUSE_WINDOW_MS} so
   * the client-facing URL carries the same `t_<id>` the background mint
   * already recorded. When none exists, allocates and records a new row.
   * Never throws into the poll path.
   */
  async stampForPollSettle(
    context: TrackingTapContext,
    deeplink: string,
  ): Promise<string> {
    try {
      if (!deeplink) return deeplink;
      let tapId = context.tapId;
      let reused = false;
      if (
        !tapId &&
        context.userId &&
        isValidObjectId(context.userId) &&
        finiteNumber(context.offerId) !== undefined
      ) {
        const recent = (await this.tapModel
          .findOne({
            user_id: new Types.ObjectId(context.userId),
            offer_id: context.offerId,
            partner: context.partner,
            result: 'success',
            occurred_at: { $gte: new Date(Date.now() - POLL_REUSE_WINDOW_MS) },
          })
          .sort({ occurred_at: -1 })
          .select('_id')
          .maxTimeMS(HISTORY_LOOKUP_MAX_TIME_MS)
          .lean()) as { _id?: Types.ObjectId } | null;
        if (recent?._id) {
          tapId = recent._id;
          reused = true;
        }
      }
      tapId = tapId ?? this.allocateTapId();
      const stamped = withTapSubId(deeplink, tapId);
      if (!reused) {
        this.recordSuccess({
          ...context,
          tapId,
          startedAtMs: context.startedAtMs ?? Date.now(),
        });
      }
      return stamped;
    } catch (error: unknown) {
      this.logger.warn(
        `Tap poll stamp skipped (flow=${context.flow}): ${
          error instanceof Error ? error.message : 'unknown error'
        }`,
      );
      return deeplink;
    }
  }

  /**
   * #3109 — copy tap facts onto a conversion from `aff_sub3=t_<id>`, link the
   * tap, and set retention from the conversion status. Never throws.
   */
  async applyTapLinkage(
    affSub3: unknown,
    conversion: {
      _id?: Types.ObjectId | string;
      conversion_status?: string;
    },
  ): Promise<TapSnapshotFields | undefined> {
    try {
      const hex = parseTapId(affSub3);
      if (!hex) return undefined;
      const tap = (await this.tapModel
        .findById(hex)
        .select(
          '_id occurred_at partner flow client_platform client_version',
        )
        .maxTimeMS(HISTORY_LOOKUP_MAX_TIME_MS)
        .lean()) as
        | {
            _id: Types.ObjectId;
            occurred_at: Date;
            partner: string;
            flow: string;
            client_platform?: string;
            client_version?: string;
          }
        | null;
      if (!tap) return undefined;
      const snapshot = buildTapSnapshot(tap);
      if (!snapshot) return undefined;

      const conversionId =
        conversion._id === undefined || conversion._id === null
          ? undefined
          : typeof conversion._id === 'string'
            ? Types.ObjectId.isValid(conversion._id)
              ? new Types.ObjectId(conversion._id)
              : undefined
            : conversion._id;

      const retention = retentionForOrderStatus(
        String(conversion.conversion_status ?? 'pending'),
      );
      const set: Record<string, unknown> = {};
      if (conversionId) set.linked_conversion_id = conversionId;
      if (retention.kind === 'expire_at') set.expires_at = retention.at;
      const update: Record<string, unknown> = {};
      if (Object.keys(set).length > 0) update.$set = set;
      if (retention.kind === 'keep') update.$unset = { expires_at: 1 };
      if (Object.keys(update).length > 0) {
        await this.tapModel
          .updateOne({ _id: tap._id }, update)
          .catch(() => undefined);
      }
      return snapshot;
    } catch (error: unknown) {
      this.logger.warn(
        `Tap linkage skipped: ${
          error instanceof Error ? error.message : 'unknown error'
        }`,
      );
      return undefined;
    }
  }

  /**
   * #3109 B2 — update a tap's `expires_at` from a later order/claim status.
   * Pending unsets; Confirmed/Rejected set absolute expiry. Never throws.
   */
  async finalizeTapRetention(
    tapId: Types.ObjectId | string,
    status: string,
    at: Date = new Date(),
  ): Promise<void> {
    try {
      const id =
        typeof tapId === 'string'
          ? Types.ObjectId.isValid(tapId)
            ? new Types.ObjectId(tapId)
            : null
          : tapId;
      if (!id) return;
      const retention = retentionForOrderStatus(status, at);
      if (retention.kind === 'keep') {
        await this.tapModel.updateOne(
          { _id: id },
          { $unset: { expires_at: 1 } },
        );
        return;
      }
      await this.tapModel.updateOne(
        { _id: id },
        { $set: { expires_at: retention.at } },
      );
    } catch (error: unknown) {
      this.logger.warn(
        `Tap retention update skipped: ${
          error instanceof Error ? error.message : 'unknown error'
        }`,
      );
    }
  }

  /**
   * #3109 — latest success tap for this member (optional offer filter), for
   * missing-order claim snapshots. Never throws.
   */
  async latestTapSnapshot(
    userId: string,
    offerId?: number,
  ): Promise<TapSnapshotFields | undefined> {
    try {
      if (!isValidObjectId(userId)) return undefined;
      const filter: Record<string, unknown> = {
        user_id: new Types.ObjectId(userId),
        result: 'success',
      };
      if (finiteNumber(offerId) !== undefined) filter.offer_id = offerId;
      const tap = (await this.tapModel
        .findOne(filter)
        .sort({ occurred_at: -1 })
        .select(
          '_id occurred_at partner flow client_platform client_version',
        )
        .maxTimeMS(HISTORY_LOOKUP_MAX_TIME_MS)
        .lean()) as
        | {
            _id: Types.ObjectId;
            occurred_at: Date;
            partner: string;
            flow: string;
            client_platform?: string;
            client_version?: string;
          }
        | null;
      if (!tap) return undefined;
      return buildTapSnapshot(tap);
    } catch {
      return undefined;
    }
  }

  /**
   * Mark a claim as linked on the tap row (best-effort). Never throws.
   */
  async linkClaim(
    tapId: Types.ObjectId | string,
    claimId: Types.ObjectId | string,
  ): Promise<void> {
    try {
      const tid =
        typeof tapId === 'string'
          ? Types.ObjectId.isValid(tapId)
            ? new Types.ObjectId(tapId)
            : null
          : tapId;
      const cid =
        typeof claimId === 'string'
          ? Types.ObjectId.isValid(claimId)
            ? new Types.ObjectId(claimId)
            : null
          : claimId;
      if (!tid || !cid) return;
      await this.tapModel.updateOne(
        { _id: tid },
        { $set: { linked_claim_id: cid } },
      );
    } catch {
      // Telemetry only.
    }
  }

  /** Yesterday's Bangkok-day drop count for the ops email. Never throws. */
  async droppedCountForDay(day: string): Promise<number> {
    try {
      const row = (await this.dropCountModel
        .findOne({ day })
        .select('count')
        .lean()) as { count?: number } | null;
      return typeof row?.count === 'number' && Number.isFinite(row.count)
        ? row.count
        : 0;
    } catch {
      return 0;
    }
  }

  recordSuccess(context: TrackingTapContext): void {
    this.enqueue(context, 'success', undefined);
  }

  recordFailure(context: TrackingTapContext, error: unknown): void {
    this.enqueue(context, 'failure', error);
  }

  /**
   * Record the outcome of `work` and hand back the SAME settlement: the value
   * on success, the original error (unchanged) on failure.
   */
  observe<T>(
    context: TrackingTapContext,
    work: PromiseLike<T> | T,
  ): Promise<T> {
    const startedAtMs = context.startedAtMs ?? Date.now();
    const tapId = context.tapId ?? this.allocateTapId();
    const ctx = { ...context, startedAtMs, tapId };
    return Promise.resolve(work).then(
      (value) => {
        this.recordSuccess(ctx);
        return value;
      },
      (error: unknown) => {
        this.recordFailure(ctx, error);
        throw error;
      },
    );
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
    const tapId = context.tapId ?? this.allocateTapId();
    const row: Record<string, unknown> = {
      _id: tapId,
      occurred_at: occurredAt,
      flow: context.flow,
      partner: context.partner || 'unknown',
      result,
      // #3109 B2 — no-order default; Pending-linked later unsets this.
      expires_at: noOrderTapExpiresAt(occurredAt),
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
    const day = bangkokDayKey();
    void this.dropCountModel
      .updateOne(
        { day },
        {
          $inc: { count: 1 },
          $set: { updated_at: new Date() },
          $setOnInsert: { day },
        },
        { upsert: true },
      )
      .catch(() => undefined);
    const now = Date.now();
    if (now - this.lastDropWarnAt >= DROP_WARN_INTERVAL_MS) {
      this.logger.warn(
        `Tracking tap writes saturated; dropped ${this.droppedSinceWarn} tap record(s) since the last warning.`,
      );
      this.droppedSinceWarn = 0;
      this.lastDropWarnAt = now;
    }
  }
}
