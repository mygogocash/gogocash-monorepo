import { Injectable, Logger } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import type { MissingOrderPartnerTracking } from '@gogocash/contracts';
import { Model, Types } from 'mongoose';

import { GototrackActivationEvent } from 'src/gototrack/schemas/gototrack-activation-event.schema';
import { XTRA_CLICK_SOURCE } from 'src/involve/schemas/deeplink.schema';
import { Deeplink } from 'src/involve/schemas/deeplink.schema';
import { Offer } from 'src/offer/schemas/offer.schema';
import { resolveTrackingPeriod } from 'src/offer/tracking-period.util';
import {
  TRACKING_TAP_MEMBER_OFFER_TIME_INDEX,
  TrackingTap,
} from 'src/tracking-tap/schemas/tracking-tap.schema';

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

interface DeeplinkRow {
  source?: string;
  offer_id?: number;
  click_date?: Date[];
  createdAt?: Date;
}

interface ActivationRow {
  offer_id?: number;
  catalog_offer_id?: number;
  catalog_offer_source?: string;
  createdAt?: Date;
}

interface FailedTapRow {
  partner?: string;
  offer_id?: number;
  failure_code?: string;
  occurred_at?: Date;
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
 * bound (`failedTapCountCapped`).
 */
const FAILED_TAP_READ_LIMIT = 200;
const FAILED_TAP_READ_MAX_TIME_MS = 2_000;

const OFFER_FIELDS =
  '_id offer_id source offer_name offer_name_display provider_offer_id affiliate_network_id brand_id tracking_period_mode tracking_mode tracking_days validation_terms';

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
 * nothing ties them to the claimed shop.
 */
@Injectable()
export class MissingOrderPartnerTracer {
  private readonly logger = new Logger(MissingOrderPartnerTracer.name);

  constructor(
    @InjectModel(Offer.name) private readonly offerModel: Model<Offer>,
    @InjectModel(Deeplink.name) private readonly deeplinkModel: Model<Deeplink>,
    @InjectModel(GototrackActivationEvent.name)
    private readonly activationModel: Model<GototrackActivationEvent>,
    @InjectModel(TrackingTap.name)
    private readonly trackingTapModel: Model<TrackingTap>,
  ) {}

  async traceClaim(claimInput: unknown): Promise<MissingOrderPartnerTracking> {
    const claim = (claimInput ?? {}) as ClaimRow;
    const claimOffer = claim.offer_id
      ? ((await this.offerModel
          .findById(claim.offer_id)
          .select(OFFER_FIELDS)
          .lean()
          .exec()) as OfferRow | null)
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

    const [deeplinks, activations, failedRows] = await Promise.all([
      this.deeplinkModel
        .find({
          user_id: userId,
          $or: [
            {
              click_date: { $elemMatch: { $gte: window.from, $lt: window.to } },
            },
            { createdAt: { $gte: window.from, $lt: window.to } },
          ],
        })
        .select('source offer_id click_date createdAt')
        .lean()
        .exec() as Promise<DeeplinkRow[]>,
      this.activationModel
        .find({
          user_id: userId.toHexString(),
          createdAt: { $gte: window.from, $lt: window.to },
        })
        .select('offer_id catalog_offer_id catalog_offer_source createdAt')
        .lean()
        .exec() as Promise<ActivationRow[]>,
      this.readFailedTaps(userId, window),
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
    // An unreadable failed-tap record leaves the fields out: "not known",
    // never a zero admin would read as "the customer did not try". A read
    // that filled the cap may have missed older same-shop failures.
    const withFailed = (
      tracking: MissingOrderPartnerTracking,
      failed: readonly ClaimFailedTap[],
    ): MissingOrderPartnerTracking =>
      failedRows === null
        ? tracking
        : {
            ...tracking,
            ...summariseFailedTaps(failed),
            ...(failedRows.length >= FAILED_TAP_READ_LIMIT
              ? { failedTapCountCapped: true }
              : {}),
          };
    if (rawTaps.length === 0 && rawFailed.length === 0) {
      return withFailed(resolvePartnerTracking([]), []);
    }

    const offerIds = [...rawTaps, ...rawFailed].map((tap) => tap.offerId);
    const offers = (await this.offerModel
      .find({
        offer_id: { $in: [...new Set(offerIds)] },
      })
      .select(OFFER_FIELDS)
      .lean()
      .exec()) as OfferRow[];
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
    userId: Types.ObjectId,
    window: { from: Date; to: Date },
  ): Promise<FailedTapRow[] | null> {
    try {
      return (await this.trackingTapModel
        .find({
          user_id: userId,
          result: 'failure',
          occurred_at: { $gte: window.from, $lt: window.to },
        })
        .select('partner offer_id failure_code occurred_at')
        .sort({ occurred_at: -1 })
        .limit(FAILED_TAP_READ_LIMIT)
        .maxTimeMS(FAILED_TAP_READ_MAX_TIME_MS)
        .hint(TRACKING_TAP_MEMBER_OFFER_TIME_INDEX)
        .lean()
        .exec()) as FailedTapRow[];
    } catch (error) {
      this.logger.warn(
        `Claim trace skipped failed taps: ${
          error instanceof Error ? error.message : 'unknown error'
        }`,
      );
      return null;
    }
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
