import { HttpException, Injectable, Logger } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import mongoose, { isValidObjectId, Model, Types } from 'mongoose';

import { Offer } from 'src/offer/schemas/offer.schema';
import {
  TrackingTap,
  TrackingTapFlow,
  TrackingTapResult,
} from './schemas/tracking-tap.schema';
import { TapClient, toTapClient } from './tap-client';
import { parseTapId, tapIdSlotApplies, withTapSubId } from './tap-id';
import {
  nextTapRetention,
  noOrderTapExpiresAt,
  type TapOrderState,
} from './tap-retention';
import {
  buildTapSnapshot,
  TAP_SNAPSHOT_SOURCE_FIELDS,
  type TapSnapshotFields,
  type TapSnapshotSource,
} from './tap-snapshot';
import {
  bangkokDayKey,
  TRACKING_TAP_DROP_COUNTS_COLLECTION,
  type TrackingTapDropCountDocument,
} from './tracking-tap-drop-count';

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
const COUNTRY_CACHE_TTL_MS = 10 * 60 * 1000;
const COUNTRY_CACHE_MAX_ENTRIES = 1_000;
const DROP_WARN_INTERVAL_MS = 60_000;
/**
 * #3109 — dropped taps are counted in memory and written at most this often,
 * one `$inc` per Bangkok day: a saturated database gets no extra write per
 * dropped tap.
 */
const DROP_COUNT_FLUSH_MS = 15_000;
/**
 * #3109 — a poll that finds the member's cached link stamps the tap that
 * started it: the member's latest successful tap on this link this recently.
 */
const POLL_TAP_REUSE_WINDOW_MS = 30 * 60 * 1000;
/** #3109 — compare-and-set attempts on a tap's order list before holding it. */
const RETENTION_WRITE_ATTEMPTS = 4;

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
   * #3109 — the tap row's `_id`, chosen before the mint so the link's
   * `aff_sub3=t_<id>` and the row are one identity. A context without one
   * gets a fresh id when it is recorded. Record each context once.
   */
  tapId?: Types.ObjectId;
};

/** #3109 — what {@link TrackingTapService.linkConversion} needs of an order. */
export type TapLinkConversion = {
  conversion_id?: unknown;
  user_id?: unknown;
};

function objectIdOf(value: unknown): Types.ObjectId | null {
  if (value instanceof Types.ObjectId) return value;
  return typeof value === 'string' && isValidObjectId(value)
    ? new Types.ObjectId(value)
    : null;
}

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
 * rejects into the redirect path. The write happens after the caller has its
 * answer; a Mongo outage costs a log line, not a customer's click-out.
 *
 * Callers: InvolveController (create-affiliate, create-affiliate-ai,
 * xtra-click, manual-click), AffiliateTrackingService (/affiliate/tracking-link),
 * GototrackService.activate, SponsorGoService (/go mint). Each front door
 * passes `readTapClient(req)` as `client` so the row carries the app build.
 *
 * #3109 — the same front doors stamp the tap ID onto the member's link
 * ({@link stampLink}, tap-id.ts), and conversion ingest links an order back to
 * its tap ({@link linkConversion}) and keeps the tap by the order's status
 * ({@link recordOrderState}, tap-retention.ts). Those methods never throw
 * either: a failure leaves the link or the order exactly as it would be
 * without the tap ID.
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
  /** #3109 — dropped taps not yet written, per Bangkok day. */
  private readonly pendingDropCounts = new Map<string, number>();
  private dropFlushTimer: ReturnType<typeof setTimeout> | undefined;
  private dropFlush: Promise<void> | undefined;

  constructor(
    @InjectModel(TrackingTap.name)
    private readonly tapModel: Model<TrackingTap>,
    @InjectModel(Offer.name)
    private readonly offerModel: Model<Offer>,
  ) {}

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
    return Promise.resolve(work).then(
      (value) => {
        this.recordSuccess({ ...context, startedAtMs });
        return value;
      },
      (error: unknown) => {
        this.recordFailure({ ...context, startedAtMs }, error);
        throw error;
      },
    );
  }

  /**
   * #3109 — `deeplink` with this tap's ID in `aff_sub3`, when the slot is on
   * (`TRACKING_TAP_ID_SLOT_ENABLED=1`) and the partner's links use `aff_sub*`;
   * otherwise `deeplink` unchanged. Call it on the link the member receives,
   * after the partner mint, with the context that is (or will be) recorded.
   */
  stampLink(context: TrackingTapContext, deeplink: string): string {
    try {
      if (!context.tapId || !tapIdSlotApplies(context.partner)) {
        return deeplink;
      }
      return withTapSubId(deeplink, context.tapId);
    } catch {
      return deeplink;
    }
  }

  /** {@link stampLink} on the `deeplink` of a mint result; other fields as-is. */
  stampResult<T>(context: TrackingTapContext, value: T): T {
    const record = value as { deeplink?: unknown } | null;
    if (
      !record ||
      typeof record !== 'object' ||
      typeof record.deeplink !== 'string' ||
      !record.deeplink
    ) {
      return value;
    }
    const stamped = this.stampLink(context, record.deeplink);
    return stamped === record.deeplink
      ? value
      : ({ ...record, deeplink: stamped } as T);
  }

  /**
   * #3109 — stamp a cached link handed out by a mint-status poll. The poll's
   * tap was recorded by the request that answered "pending", so the link gets
   * that tap's ID: the member's latest successful tap on this partner link
   * within {@link POLL_TAP_REUSE_WINDOW_MS}. With none (its write has not
   * landed, or was dropped) the link goes out unstamped: a poll never writes
   * a tap row of its own.
   */
  async stampCachedLink(
    context: Pick<
      TrackingTapContext,
      'flow' | 'partner' | 'userId' | 'offerId'
    >,
    deeplink: string,
  ): Promise<string> {
    try {
      if (!deeplink || !tapIdSlotApplies(context.partner)) return deeplink;
      const offerId = finiteNumber(context.offerId);
      if (
        !context.userId ||
        !isValidObjectId(context.userId) ||
        offerId === undefined
      ) {
        return deeplink;
      }
      const recent = (await this.tapModel
        .findOne({
          user_id: new Types.ObjectId(context.userId),
          offer_id: offerId,
          partner: context.partner,
          flow: context.flow,
          result: 'success',
          occurred_at: mongoose.trusted({
            $gte: new Date(Date.now() - POLL_TAP_REUSE_WINDOW_MS),
          }),
        })
        .sort({ occurred_at: -1 })
        .select('_id')
        .maxTimeMS(HISTORY_LOOKUP_MAX_TIME_MS)
        .lean()) as { _id?: unknown } | null;
      const tapId = objectIdOf(recent?._id);
      return tapId ? withTapSubId(deeplink, tapId) : deeplink;
    } catch {
      return deeplink;
    }
  }

  /**
   * #3109 — the tap facts to copy onto an order that came back with
   * `aff_sub3=t_<id>`, or `undefined`.
   *
   * Tracing only: the answer never decides who the order belongs to, whether
   * it is held, or what it pays. It links only a successful tap of the SAME
   * member the order already belongs to (from its member tag); an order with
   * no member, a tap of another member, or a tap with no member links nothing.
   * Never throws.
   */
  async linkConversion(
    affSub3: unknown,
    conversion: TapLinkConversion,
  ): Promise<TapSnapshotFields | undefined> {
    try {
      const hex = parseTapId(affSub3);
      if (!hex) return undefined;
      const owner = objectIdOf(conversion.user_id);
      if (!owner) return undefined;
      const tap = (await this.tapModel
        .findById(hex)
        .select(TAP_SNAPSHOT_SOURCE_FIELDS)
        .maxTimeMS(HISTORY_LOOKUP_MAX_TIME_MS)
        .lean()) as
        (TapSnapshotSource & { result?: unknown; user_id?: unknown }) | null;
      if (!tap || tap.result !== 'success') return undefined;
      const tapOwner = objectIdOf(tap.user_id);
      if (!tapOwner || !tapOwner.equals(owner)) {
        this.logger.warn(
          `tap_link_member_mismatch conversion_id=${String(conversion.conversion_id)}`,
        );
        return undefined;
      }
      return buildTapSnapshot(tap);
    } catch (error: unknown) {
      this.logger.warn(
        `Tap link skipped (conversion_id=${String(conversion.conversion_id)}): ${
          error instanceof Error ? error.name : 'unknown error'
        }`,
      );
      return undefined;
    }
  }

  /**
   * #3109 — record one linked order's state on its tap and set the tap's
   * deadline from all of its orders (tap-retention.ts): kept while any is
   * Pending, else 30 days after Confirmed / 90 days after Rejected.
   *
   * Compare-and-set on `retention_version`, so two orders of one tap written
   * at once cannot lose each other. If the write keeps colliding or fails, the
   * tap is held (kept for good) rather than risk a deadline that ignores an
   * order. Never throws.
   */
  async recordOrderState(
    tapId: unknown,
    key: string,
    state: TapOrderState | null,
    now: Date = new Date(),
  ): Promise<void> {
    const id = objectIdOf(tapId);
    if (!id || !key) return;
    try {
      for (let attempt = 0; attempt < RETENTION_WRITE_ATTEMPTS; attempt += 1) {
        const row = (await this.tapModel
          .findById(id)
          .select('retention_orders retention_hold retention_version')
          .maxTimeMS(HISTORY_LOOKUP_MAX_TIME_MS)
          .lean()) as {
          retention_orders?: unknown;
          retention_hold?: unknown;
          retention_version?: unknown;
        } | null;
        if (!row) return;
        const next = nextTapRetention(
          { orders: row.retention_orders, hold: row.retention_hold },
          { key, state },
          now,
        );
        if (!next.changed) return;
        const version =
          typeof row.retention_version === 'number'
            ? row.retention_version
            : undefined;
        const result = (await this.tapModel.updateOne(
          {
            _id: id,
            retention_version: version ?? mongoose.trusted({ $exists: false }),
          },
          {
            $set: {
              retention_orders: next.orders,
              ...(next.hold ? { retention_hold: true } : {}),
              ...(next.expiresAt ? { expires_at: next.expiresAt } : {}),
            },
            ...(next.expiresAt ? {} : { $unset: { expires_at: 1 } }),
            $inc: { retention_version: 1 },
          },
        )) as { matchedCount?: number };
        if (result.matchedCount !== 0) return;
      }
      await this.holdTap(id);
    } catch (error: unknown) {
      this.logger.warn(
        `Tap retention update failed (tap=${id.toHexString()}): ${
          error instanceof Error ? error.name : 'unknown error'
        }`,
      );
      await this.holdTap(id);
    }
  }

  /** Keep a tap for good: the fail-closed end of {@link recordOrderState}. */
  private async holdTap(id: Types.ObjectId): Promise<void> {
    try {
      await this.tapModel.updateOne(
        { _id: id },
        { $set: { retention_hold: true }, $unset: { expires_at: 1 } },
      );
    } catch (error: unknown) {
      this.logger.error(
        `Tap retention hold failed (tap=${id.toHexString()}): ${
          error instanceof Error ? error.name : 'unknown error'
        }`,
      );
    }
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
          occurred_at: mongoose.trusted({
            $gte: new Date(Date.now() - windowMs),
          }),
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
    await this.flushDropCounts();
  }

  /**
   * #3109 — write the dropped-tap counts held in memory, one `$inc` per day.
   * A failed write puts its counts back for the next flush. Never throws.
   */
  async flushDropCounts(): Promise<void> {
    if (this.dropFlushTimer) {
      clearTimeout(this.dropFlushTimer);
      this.dropFlushTimer = undefined;
    }
    while (this.dropFlush) await this.dropFlush;
    if (this.pendingDropCounts.size === 0) return;
    const batch = [...this.pendingDropCounts.entries()];
    this.pendingDropCounts.clear();
    const write = (async () => {
      try {
        const counts =
          this.tapModel.db.collection<TrackingTapDropCountDocument>(
            TRACKING_TAP_DROP_COUNTS_COLLECTION,
          );
        while (batch.length > 0) {
          const [day, count] = batch[0];
          await counts.updateOne(
            { _id: day },
            { $inc: { count }, $set: { updated_at: new Date() } },
            { upsert: true },
          );
          batch.shift();
        }
      } catch (error: unknown) {
        for (const [day, count] of batch) {
          this.pendingDropCounts.set(
            day,
            (this.pendingDropCounts.get(day) ?? 0) + count,
          );
        }
        this.logger.warn(
          `Dropped-tap count not saved: ${
            error instanceof Error ? error.message : 'unknown error'
          }`,
        );
        this.scheduleDropFlush();
      }
    })();
    this.dropFlush = write;
    try {
      await write;
    } finally {
      this.dropFlush = undefined;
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
    const row: Record<string, unknown> = {
      _id: context.tapId ?? new Types.ObjectId(),
      occurred_at: occurredAt,
      flow: context.flow,
      partner: context.partner || 'unknown',
      result,
      // #3109 — the no-order deadline; an order that links later replaces it.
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
          ? {
              $or: [
                { source: 'involve' },
                { source: mongoose.trusted({ $exists: false }) },
              ],
            }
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
    // #3109 — counted for the daily ops report, written in batches.
    const day = bangkokDayKey();
    this.pendingDropCounts.set(day, (this.pendingDropCounts.get(day) ?? 0) + 1);
    this.scheduleDropFlush();
    const now = Date.now();
    if (now - this.lastDropWarnAt >= DROP_WARN_INTERVAL_MS) {
      this.logger.warn(
        `Tracking tap writes saturated; dropped ${this.droppedSinceWarn} tap record(s) since the last warning.`,
      );
      this.droppedSinceWarn = 0;
      this.lastDropWarnAt = now;
    }
  }

  /** One pending flush at a time; it never keeps the process alive. */
  private scheduleDropFlush(): void {
    if (this.dropFlushTimer) return;
    this.dropFlushTimer = setTimeout(() => {
      this.dropFlushTimer = undefined;
      void this.flushDropCounts();
    }, DROP_COUNT_FLUSH_MS);
    this.dropFlushTimer.unref?.();
  }
}
