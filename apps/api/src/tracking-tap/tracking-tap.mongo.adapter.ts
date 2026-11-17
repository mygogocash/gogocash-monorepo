import { Injectable, type Provider } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import type { Model, Types } from 'mongoose';

import { Offer } from 'src/offer/schemas/offer.schema';

import { TrackingTap } from './schemas/tracking-tap.schema';
import { TAP_SNAPSHOT_SOURCE_FIELDS } from './tap-snapshot';
import {
  TrackingTapPort,
  type LinkableTap,
  type MemberTapWindow,
  type NewTrackingTap,
  type TapRetentionState,
  type TapRetentionWrite,
} from './tracking-tap.port';

/** Country lookups are an indexed findOne on `{source, offer_id}`; cap them. */
const COUNTRY_LOOKUP_MAX_TIME_MS = 1_500;

/** The member-history reads sit on a status poll; they use the member index. */
const HISTORY_LOOKUP_MAX_TIME_MS = 500;

/**
 * `TrackingTapPort` on MongoDB, the `tracking_taps` collection (#6398
 * Part 1) and, for a tap's countries, the `offers` collection the offer
 * module owns (Part 5): the adapter injects every model it uses. The queries are the ones `TrackingTapService` and
 * `TrackingTapMemberDataService` sent themselves before the move, argument
 * for argument. A Mongoose query is awaited as it was, with no `.exec()`. The
 * clock is never read here: the window's start comes in as an argument.
 */
@Injectable()
export class MongoTrackingTapAdapter extends TrackingTapPort {
  constructor(
    @InjectModel(TrackingTap.name)
    private readonly tapModel: Model<TrackingTap>,
    @InjectModel(Offer.name)
    private readonly offerModel: Model<Offer>,
  ) {
    super();
  }

  async readOfferCountries(partner: string, offerId: number): Promise<unknown> {
    const sourceFilter: Record<string, unknown> =
      partner === 'involve'
        ? { $or: [{ source: 'involve' }, { source: { $exists: false } }] }
        : { source: partner };
    const offer = (await this.offerModel
      .findOne({ ...sourceFilter, offer_id: offerId })
      .select('countries_iso')
      .maxTimeMS(COUNTRY_LOOKUP_MAX_TIME_MS)
      .lean()) as { countries_iso?: unknown } | null;
    return offer ? offer.countries_iso : null;
  }

  async recordTap(row: NewTrackingTap): Promise<void> {
    await this.tapModel.create(row);
  }

  async latestSuccessfulTapId(window: MemberTapWindow): Promise<unknown> {
    const recent = (await this.tapModel
      .findOne({
        user_id: window.userId,
        offer_id: window.offerId,
        partner: window.partner,
        flow: window.flow,
        result: 'success',
        occurred_at: { $gte: window.since },
      })
      .sort({ occurred_at: -1 })
      .select('_id')
      .maxTimeMS(HISTORY_LOOKUP_MAX_TIME_MS)
      .lean()) as { _id?: unknown } | null;
    return recent ? recent._id : null;
  }

  async latestTapResult(window: MemberTapWindow): Promise<unknown> {
    const latest = (await this.tapModel
      .findOne({
        user_id: window.userId,
        offer_id: window.offerId,
        partner: window.partner,
        flow: window.flow,
        occurred_at: { $gte: window.since },
      })
      .sort({ occurred_at: -1 })
      .select('result')
      .maxTimeMS(HISTORY_LOOKUP_MAX_TIME_MS)
      .lean()) as { result?: unknown } | null;
    return latest ? latest.result : null;
  }

  async findTapForLink(tapId: string): Promise<LinkableTap | null> {
    return (await this.tapModel
      .findById(tapId)
      .select(TAP_SNAPSHOT_SOURCE_FIELDS)
      .maxTimeMS(HISTORY_LOOKUP_MAX_TIME_MS)
      .lean()) as LinkableTap | null;
  }

  async findRetentionState(
    tapId: Types.ObjectId,
  ): Promise<TapRetentionState | null> {
    const row = (await this.tapModel
      .findById(tapId)
      .select('retention_orders retention_hold retention_version')
      .maxTimeMS(HISTORY_LOOKUP_MAX_TIME_MS)
      .lean()) as {
      retention_orders?: unknown;
      retention_hold?: unknown;
      retention_version?: unknown;
    } | null;
    return row
      ? {
          orders: row.retention_orders,
          hold: row.retention_hold,
          version: row.retention_version,
        }
      : null;
  }

  async replaceRetention(
    write: TapRetentionWrite,
  ): Promise<'written' | 'stale'> {
    const result = (await this.tapModel.updateOne(
      {
        _id: write.tapId,
        retention_version: write.version ?? { $exists: false },
      },
      {
        $set: {
          retention_orders: write.orders,
          ...(write.hold ? { retention_hold: true } : {}),
          ...(write.expiresAt ? { expires_at: write.expiresAt } : {}),
        },
        ...(write.expiresAt ? {} : { $unset: { expires_at: 1 } }),
        $inc: { retention_version: 1 },
      },
    )) as { matchedCount?: number };
    return result.matchedCount === 0 ? 'stale' : 'written';
  }

  async holdTap(tapId: Types.ObjectId): Promise<void> {
    await this.tapModel.updateOne(
      { _id: tapId },
      { $set: { retention_hold: true }, $unset: { expires_at: 1 } },
    );
  }

  async listForMember(
    userId: Types.ObjectId,
  ): Promise<Array<Record<string, unknown>>> {
    const rows = await this.tapModel
      .find({ user_id: userId })
      .sort({ occurred_at: 1 })
      .lean();
    return rows as unknown as Array<Record<string, unknown>>;
  }

  async deleteAllForMember(userId: Types.ObjectId): Promise<number> {
    const result = await this.tapModel.deleteMany({ user_id: userId });
    return result.deletedCount ?? 0;
  }
}

export const TRACKING_TAP_PORT_PROVIDER: Provider = {
  provide: TrackingTapPort,
  useClass: MongoTrackingTapAdapter,
};
