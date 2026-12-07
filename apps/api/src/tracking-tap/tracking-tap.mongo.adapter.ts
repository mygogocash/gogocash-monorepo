import { BadRequestException, Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Types, type Model } from 'mongoose';

import {
  mongoFilter,
  mongoUpdate,
  requireFiniteNumber,
  requireObjectId,
  requireObjectIdHex,
  requireOneOf,
  requireTrimmedString,
} from 'src/common/mongo-query';
import { Offer } from 'src/offer/schemas/offer.schema';

import { TRACKING_TAP_FLOWS, TrackingTap } from './schemas/tracking-tap.schema';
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

function requireObjectIdValue(value: unknown, label: string): Types.ObjectId {
  if (value instanceof Types.ObjectId) {
    return value;
  }
  return requireObjectId(value, label);
}

function requireNumberValue(value: unknown, label: string): number {
  if (typeof value !== 'number') {
    throw new BadRequestException(`The ${label} you provided is not valid.`);
  }
  return requireFiniteNumber(value, label);
}

function requireDateValue(value: unknown, label: string): Date {
  if (!(value instanceof Date) || Number.isNaN(value.getTime())) {
    throw new BadRequestException(`The ${label} you provided is not valid.`);
  }
  return value;
}

function assertSafeOrders(orders: unknown): void {
  if (!Array.isArray(orders)) {
    throw new BadRequestException(
      'The retention orders you provided are not valid.',
    );
  }
  for (const item of orders) {
    if (
      !item ||
      typeof item !== 'object' ||
      typeof (item as { key?: unknown }).key !== 'string' ||
      typeof (item as { state?: unknown }).state !== 'string' ||
      !((item as { at?: unknown }).at instanceof Date) ||
      Number.isNaN((item as { at: Date }).at.getTime())
    ) {
      throw new BadRequestException(
        'The retention orders you provided are not valid.',
      );
    }
  }
}

function buildMemberWindowFilter(window: MemberTapWindow) {
  if (!window || typeof window !== 'object') {
    throw new BadRequestException('The tap window you provided is not valid.');
  }
  return {
    user_id: requireObjectIdValue(window.userId, 'user id'),
    offer_id: requireNumberValue(window.offerId, 'offer id'),
    partner: requireTrimmedString(window.partner, 120, 'partner'),
    flow: requireOneOf(
      requireTrimmedString(window.flow, 120, 'flow'),
      TRACKING_TAP_FLOWS,
      'flow',
    ),
    since: requireDateValue(window.since, 'since'),
  };
}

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
    const safePartner = requireTrimmedString(partner, 120, 'partner');
    const safeOfferId = requireNumberValue(offerId, 'offer id');
    const sourceFilter: Record<string, unknown> =
      safePartner === 'involve'
        ? { $or: [{ source: 'involve' }, { source: { $exists: false } }] }
        : { source: safePartner };
    const offer = (await this.offerModel
      .findOne(mongoFilter({ ...sourceFilter, offer_id: safeOfferId }))
      .select('countries_iso')
      .maxTimeMS(COUNTRY_LOOKUP_MAX_TIME_MS)
      .lean()) as { countries_iso?: unknown } | null;
    return offer ? offer.countries_iso : null;
  }

  async recordTap(row: NewTrackingTap): Promise<void> {
    requireObjectIdValue(row._id, 'tap id');
    await this.tapModel.create(row);
  }

  async latestSuccessfulTapId(window: MemberTapWindow): Promise<unknown> {
    const validated = buildMemberWindowFilter(window);
    const recent = (await this.tapModel
      .findOne(
        mongoFilter({
          user_id: validated.user_id,
          offer_id: validated.offer_id,
          partner: validated.partner,
          flow: validated.flow,
          result: 'success',
          occurred_at: { $gte: validated.since },
        }),
      )
      .sort({ occurred_at: -1 })
      .select('_id')
      .maxTimeMS(HISTORY_LOOKUP_MAX_TIME_MS)
      .lean()) as { _id?: unknown } | null;
    return recent ? recent._id : null;
  }

  async latestTapResult(window: MemberTapWindow): Promise<unknown> {
    const validated = buildMemberWindowFilter(window);
    const latest = (await this.tapModel
      .findOne(
        mongoFilter({
          user_id: validated.user_id,
          offer_id: validated.offer_id,
          partner: validated.partner,
          flow: validated.flow,
          occurred_at: { $gte: validated.since },
        }),
      )
      .sort({ occurred_at: -1 })
      .select('result')
      .maxTimeMS(HISTORY_LOOKUP_MAX_TIME_MS)
      .lean()) as { result?: unknown } | null;
    return latest ? latest.result : null;
  }

  async findTapForLink(tapId: string): Promise<LinkableTap | null> {
    const safeTapId = requireObjectIdHex(tapId, 'tap id');
    return (await this.tapModel
      .findById(safeTapId)
      .select(TAP_SNAPSHOT_SOURCE_FIELDS)
      .maxTimeMS(HISTORY_LOOKUP_MAX_TIME_MS)
      .lean()) as LinkableTap | null;
  }

  async findRetentionState(
    tapId: Types.ObjectId,
  ): Promise<TapRetentionState | null> {
    const safeTapId = requireObjectIdValue(tapId, 'tap id');
    const row = (await this.tapModel
      .findById(safeTapId)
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
    const safeTapId = requireObjectIdValue(write.tapId, 'tap id');
    const safeVersion =
      write.version === undefined
        ? { $exists: false }
        : requireNumberValue(write.version, 'retention version');
    const safeExpiresAt =
      write.expiresAt === null
        ? null
        : requireDateValue(write.expiresAt, 'expires at');
    if (typeof write.hold !== 'boolean') {
      throw new BadRequestException(
        'The retention hold flag you provided is not valid.',
      );
    }
    assertSafeOrders(write.orders);
    const result = (await this.tapModel.updateOne(
      mongoFilter({
        _id: safeTapId,
        retention_version: safeVersion,
        retention_hold: { $ne: true },
      }),
      mongoUpdate({
        $set: {
          retention_orders: write.orders,
          ...(write.hold ? { retention_hold: true } : {}),
          ...(safeExpiresAt ? { expires_at: safeExpiresAt } : {}),
        },
        ...(safeExpiresAt ? {} : { $unset: { expires_at: 1 } }),
        $inc: { retention_version: 1 },
      }),
    )) as { matchedCount?: number };
    return result.matchedCount === 0 ? 'stale' : 'written';
  }

  async holdTap(tapId: Types.ObjectId): Promise<void> {
    const safeTapId = requireObjectIdValue(tapId, 'tap id');
    await this.tapModel.updateOne(
      mongoFilter({ _id: safeTapId }),
      mongoUpdate({
        $set: { retention_hold: true },
        $unset: { expires_at: 1 },
      }),
    );
  }

  async listForMember(
    userId: Types.ObjectId,
  ): Promise<Array<Record<string, unknown>>> {
    const safeUserId = requireObjectIdValue(userId, 'user id');
    const rows = await this.tapModel
      .find(mongoFilter({ user_id: safeUserId }))
      .sort({ occurred_at: 1 })
      .lean();
    return rows as unknown as Array<Record<string, unknown>>;
  }

  async deleteAllForMember(userId: Types.ObjectId): Promise<number> {
    const safeUserId = requireObjectIdValue(userId, 'user id');
    const result = await this.tapModel.deleteMany(
      mongoFilter({ user_id: safeUserId }),
    );
    return result.deletedCount ?? 0;
  }
}
