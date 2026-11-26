import { Injectable, Logger } from '@nestjs/common';
import type { MissingOrderPartnerTracking } from '@gogocash/contracts';
import { Types } from 'mongoose';

import { XTRA_CLICK_SOURCE } from 'src/involve/schemas/deeplink.schema';
import { resolveTrackingPeriod } from 'src/offer/tracking-period.util';
import { TRACKING_TAP_RETENTION_SECONDS } from 'src/tracking-tap/schemas/tracking-tap.schema';

import {
  claimTapWindow,
  fillFromCustomerPick,
  resolvePartnerTracking,
  shopKey,
  summariseFailedTaps,
  type ClaimFailedTap,
  type ClaimTap,
  type TapOffer,
} from './missing-order-partner-tracking';
import {
  MissingOrdersPort,
  type MissingOrderFailedTapRow,
  type MissingOrderWindow,
} from './missing-orders.port';

type OfferRow = TapOffer & {
  _id?: unknown;
  brand_id?: unknown;
};

interface ClaimRow {
  user_id?: unknown;
  offer_id?: unknown;
  purchase_date?: unknown;
  purchaseDate?: unknown;
  offer_snapshot?: {
    source?: string;
    provider_offer_id?: number;
    name?: string;
  } | null;
}

/**
 * #3096 — bounds on the failed-tap read, one per claim on the list. It is
 * pinned to the `{user_id, offer_id, occurred_at}` member index, so the
 * planner never scans every member's failures through the
 * `{result, occurred_at}` index. That index is partial (rows with a
 * `user_id`), and a hinted partial index returns only the rows it holds, so
 * the read must keep its `user_id` equality (proven against a real planner in
 * missing-order-partner-tracer.mongo.spec.ts). The cap keeps a member with a
 * burst of failures from slowing the whole list; it applies before the
 * same-shop filter, so a read that fills the cap marks the count as a lower
 * bound (`failedTapCountCapped`). The read's time box and its index hint are
 * the adapter's (`MongoMissingOrdersAdapter.findMemberFailedTaps`); the cap is
 * passed in, because the lower bound is read against the same number.
 */
const FAILED_TAP_READ_LIMIT = 200;
/** One unreadable-tap-log warning a minute, like TrackingTapService. */
const FAILED_TAP_WARN_INTERVAL_MS = 60_000;

/**
 * Finds the customer's own taps that can have tracked a claimed purchase:
 * every tracking-link tap (deeplinks, Involve Xtra clicks) and every activation
 * receipt (GoGoTrack, manual shop links) inside the claimed programme's
 * tracking window, on any programme of the same shop. With no tap, the
 * programme the customer picked in the claim form names the partner instead,
 * so admin always has what the partner's claim tool asks for.
 *
 * #3096 — also counts the customer's FAILED Shop Now taps on the same shop in
 * the same window (`tracking_taps`), so admin can tell a customer whose link
 * failed from one who never tapped. Failed taps never make `found` true. A
 * failed tap counts only when its offer resolves: rows with no `offer_id`
 * (the tap failed before an offer was known) and rows whose offer is gone or
 * whose partner no longer matches the offer's source are left out, because
 * nothing ties them to the claimed shop. When the tap log cannot cover the
 * whole window (it keeps 90 days and starts when tap recording did), a found
 * failure is reported as a lower bound and no failure as "not known". A
 * failed tap never leads to an order, so the status-based retention of #3109
 * keeps every failed tap exactly 90 days.
 */
@Injectable()
export class MissingOrderPartnerTracer {
  private readonly logger = new Logger(MissingOrderPartnerTracer.name);

  constructor(private readonly store: MissingOrdersPort) {}

  /** When this environment's tap log starts; see tapLogStart. */
  private tapLogStartRead: Promise<Date | null> | null = null;
  private failedTapReadErrorsSinceWarn = 0;
  private lastFailedTapWarnAt = 0;

  async traceClaim(claimInput: unknown): Promise<MissingOrderPartnerTracking> {
    const claim = (claimInput ?? {}) as ClaimRow;
    const claimOffer = claim.offer_id
      ? ((await this.store.findOfferForTrace(
          claim.offer_id,
        )) as unknown as OfferRow | null)
      : null;
    const traced = await this.traceTaps(claim, claimOffer);
    return fillFromCustomerPick(
      traced,
      claimOffer ?? snapshotAsOffer(claim.offer_snapshot),
    );
  }

  private async traceTaps(
    claim: ClaimRow,
    claimOffer: OfferRow | null,
  ): Promise<MissingOrderPartnerTracking> {
    const purchaseDate = toDate(claim.purchase_date ?? claim.purchaseDate);
    const userId = toObjectId(claim.user_id);
    if (!purchaseDate || !userId) return resolvePartnerTracking([]);

    const lookbackDays = resolveTrackingPeriod(
      (claimOffer ?? {}) as Parameters<typeof resolveTrackingPeriod>[0],
    ).tracking_days;
    const window = claimTapWindow(purchaseDate, lookbackDays);
    const inWindow = (at: Date | undefined): at is Date =>
      at instanceof Date && at >= window.from && at < window.to;

    // The four reads go out together, in this order: each port method calls
    // the store before it awaits anything of its own.
    const memberId = userId.toHexString();
    const [deeplinks, activations, failedRows, logStart] = await Promise.all([
      this.store.findMemberLinkTaps(memberId, window),
      this.store.findMemberActivations(memberId, window),
      this.readFailedTaps(memberId, window),
      this.tapLogStart(),
    ]);

    const rawTaps: Array<{ source: string; offerId: number; at: Date }> = [];
    for (const row of deeplinks) {
      if (!Number.isFinite(row.offer_id)) continue;
      const source = deeplinkOfferSource(row.source);
      const clicks = row.click_date?.length ? row.click_date : [row.createdAt];
      for (const at of clicks) {
        if (inWindow(at)) {
          rawTaps.push({ source, offerId: Number(row.offer_id), at });
        }
      }
    }
    for (const row of activations) {
      const manual = row.catalog_offer_source === 'manual';
      const offerId = manual
        ? (row.catalog_offer_id ?? row.offer_id)
        : row.offer_id;
      if (!Number.isFinite(offerId) || !inWindow(row.createdAt)) continue;
      rawTaps.push({
        source: manual ? 'manual' : 'involve',
        offerId: Number(offerId),
        at: row.createdAt,
      });
    }
    const rawFailed: Array<{
      source: string;
      offerId: number;
      at: Date;
      code: string | null;
    }> = [];
    for (const row of failedRows ?? []) {
      if (!Number.isFinite(row.offer_id) || !inWindow(row.occurred_at)) {
        continue;
      }
      rawFailed.push({
        source: tapPartnerSource(row.partner),
        offerId: Number(row.offer_id),
        at: row.occurred_at,
        code: typeof row.failure_code === 'string' ? row.failure_code : null,
      });
    }
    // The count is a lower bound when the read filled its cap (older
    // same-shop failures may be unread) or when the tap log does not reach
    // back to the window's start: rows expire after the retention period, and
    // none exist from before tap recording started.
    const retentionFloor = Date.now() - TRACKING_TAP_RETENTION_SECONDS * 1000;
    const logCoversWindow =
      logStart !== null &&
      window.from.getTime() >= Math.max(retentionFloor, logStart.getTime());
    const lowerBound =
      failedRows !== null &&
      (failedRows.length >= FAILED_TAP_READ_LIMIT || !logCoversWindow);
    // An unreadable failed-tap record, or a lower bound of zero, leaves the
    // fields out: "not known", never a zero admin would read as "the customer
    // did not try".
    const withFailed = (
      tracking: MissingOrderPartnerTracking,
      failed: readonly ClaimFailedTap[],
    ): MissingOrderPartnerTracking => {
      if (failedRows === null) return tracking;
      if (lowerBound && failed.length === 0) return tracking;
      return {
        ...tracking,
        ...summariseFailedTaps(failed),
        ...(lowerBound ? { failedTapCountCapped: true } : {}),
      };
    };
    if (rawTaps.length === 0 && rawFailed.length === 0) {
      return withFailed(resolvePartnerTracking([]), []);
    }

    const offerIds = [...rawTaps, ...rawFailed].map((tap) => tap.offerId);
    const offers = (await this.store.findOffersByProviderIds(
      offerIds,
    )) as unknown as OfferRow[];
    const offerFor = (source: string, offerId: number) =>
      offers.find(
        (offer) =>
          offer.offer_id === offerId && (offer.source ?? 'involve') === source,
      );

    const claimShopKey = claimOffer
      ? shopKey(claimOffer)
      : shopKey({ offer_name: claim.offer_snapshot?.name });
    const sameShop = (offer: OfferRow) => {
      if (claimOffer?._id && String(offer._id) === String(claimOffer._id)) {
        return true;
      }
      if (claimOffer?.brand_id && offer.brand_id) {
        return String(offer.brand_id) === String(claimOffer.brand_id);
      }
      return claimShopKey !== '' && shopKey(offer) === claimShopKey;
    };

    const taps: ClaimTap[] = [];
    for (const tap of rawTaps) {
      const offer = offerFor(tap.source, tap.offerId);
      if (offer && sameShop(offer)) taps.push({ at: tap.at, offer });
    }
    const failed: ClaimFailedTap[] = [];
    for (const tap of rawFailed) {
      const offer = offerFor(tap.source, tap.offerId);
      if (offer && sameShop(offer)) failed.push({ at: tap.at, code: tap.code });
    }
    return withFailed(resolvePartnerTracking(taps), failed);
  }

  /**
   * The member's failed taps in the window, newest first. Reads codes and
   * times only (the record holds no link or error text). Null when the read
   * fails, so a slow `tracking_taps` never blocks the claim list.
   */
  private async readFailedTaps(
    memberId: string,
    window: MissingOrderWindow,
  ): Promise<readonly MissingOrderFailedTapRow[] | null> {
    try {
      return await this.store.findMemberFailedTaps(
        memberId,
        window,
        FAILED_TAP_READ_LIMIT,
      );
    } catch (error) {
      this.noteFailedTapReadError(error);
      return null;
    }
  }

  /**
   * The oldest moment this environment's tap log can answer for: its oldest
   * row. It is the data, not a release date, because tap recording (#2873,
   * #2925) reaches each environment on a different day, and no tap is
   * recorded before the code that records it, so the oldest row is never
   * earlier than the real start. Rows past the retention period are expired
   * by the TTL; the caller takes the later of the two.
   *
   * Read once per process (concurrent traces share the read): the start only
   * moves forward through expiry, which the retention floor already covers.
   * Null when the log is empty or unreadable, and then read again next time.
   *
   * #3109 — planned on the `{ result, occurred_at }` index (both results, a
   * merge of two index ranges), because the TTL index now keys on
   * `expires_at` and the old `occurred_at` TTL is dropped by the migration.
   */
  private tapLogStart(): Promise<Date | null> {
    this.tapLogStartRead ??= this.readTapLogStart().then((start) => {
      if (start === null) this.tapLogStartRead = null;
      return start;
    });
    return this.tapLogStartRead;
  }

  private async readTapLogStart(): Promise<Date | null> {
    try {
      const oldest = await this.store.findOldestTap();
      return oldest?.occurred_at instanceof Date ? oldest.occurred_at : null;
    } catch (error) {
      this.noteFailedTapReadError(error);
      return null;
    }
  }

  /**
   * One warning a minute at most, with how many reads failed since the last
   * one: a slow `tracking_taps` fails one read per claim on the list.
   */
  private noteFailedTapReadError(error: unknown): void {
    this.failedTapReadErrorsSinceWarn += 1;
    const now = Date.now();
    if (now - this.lastFailedTapWarnAt < FAILED_TAP_WARN_INTERVAL_MS) return;
    this.logger.warn(
      `Claim trace could not read failed taps ${this.failedTapReadErrorsSinceWarn} time(s) since the last warning: ${
        error instanceof Error ? error.message : 'unknown error'
      }`,
    );
    this.failedTapReadErrorsSinceWarn = 0;
    this.lastFailedTapWarnAt = now;
  }
}

/**
 * What the claim saved about the picked programme, for when that programme has
 * since been deleted. The snapshot keeps the partner's offer id and our display
 * name, not the partner's own programme name.
 */
function snapshotAsOffer(
  snapshot: ClaimRow['offer_snapshot'],
): TapOffer | null {
  if (!snapshot?.source) return null;
  return {
    source: snapshot.source,
    offer_id: snapshot.provider_offer_id,
    offer_name: snapshot.name,
  };
}

/** Tap rows name the partner as the offer `source` (`involve_asia` is Involve). */
function tapPartnerSource(partner: string | undefined): string {
  const source = partner?.trim().toLowerCase() ?? '';
  return source === 'involve_asia' ? 'involve' : source;
}

/** Deeplink rows predating `source`, and Xtra click rows, are Involve taps. */
function deeplinkOfferSource(source: string | undefined): string {
  if (!source || source === XTRA_CLICK_SOURCE) return 'involve';
  return source;
}

function toDate(value: unknown): Date | null {
  if (!value) return null;
  const date = value instanceof Date ? value : new Date(String(value));
  return Number.isNaN(date.getTime()) ? null : date;
}

function toObjectId(value: unknown): Types.ObjectId | null {
  if (value instanceof Types.ObjectId) return value;
  return typeof value === 'string' && Types.ObjectId.isValid(value)
    ? new Types.ObjectId(value)
    : null;
}
