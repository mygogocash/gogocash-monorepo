import { Injectable, type Provider } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { isMongoDuplicateKey } from 'src/data-access/transaction.mongo.adapter';
import {
  type ClientSession,
  type Model,
  type Types,
  isValidObjectId,
} from 'mongoose';

import { ACTIVE_OFFER_FILTER } from 'src/offer/active-offer-filter';
import { Offer } from 'src/offer/schemas/offer.schema';

import { TrackingLivenessInflightJobError } from './involve-tracking-liveness-errors';
import {
  InvolveTrackingLivenessPort,
  type OfferUpdateResult,
  type TrackingLivenessRunRow,
} from './involve-tracking-liveness.port';
import {
  InvolveTrackingLivenessRun,
  type InvolveTrackingLivenessRunDocument,
} from './schemas/involve-tracking-liveness-run.schema';

function plainRunRow(
  row: unknown,
): TrackingLivenessRunRow | Record<string, unknown> {
  if (
    row !== null &&
    typeof row === 'object' &&
    typeof (row as { toObject?: unknown }).toObject === 'function'
  ) {
    return (
      row as { toObject: () => Record<string, unknown> }
    ).toObject() as TrackingLivenessRunRow;
  }
  return row as TrackingLivenessRunRow;
}

function updateResult(result: unknown): OfferUpdateResult {
  const r = result as OfferUpdateResult;
  return {
    matchedCount: r.matchedCount ?? r.n,
    n: r.n ?? r.matchedCount,
    modifiedCount: r.modifiedCount,
  };
}

/**
 * `InvolveTrackingLivenessPort` on MongoDB (#6398 Part 4 PR B). The queries
 * are the ones the service and persist helper sent before the move.
 */
@Injectable()
export class MongoInvolveTrackingLivenessAdapter extends InvolveTrackingLivenessPort {
  private indexSetup?: Promise<void>;
  private indexSetupError?: unknown;

  constructor(
    @InjectModel(Offer.name) private readonly offerModel: Model<Offer>,
    @InjectModel(InvolveTrackingLivenessRun.name)
    private readonly runModel: Model<InvolveTrackingLivenessRunDocument>,
  ) {
    super();
  }

  startRunIndexSetup(): Promise<void> {
    if (this.indexSetup) return this.indexSetup;
    this.indexSetupError = undefined;
    this.indexSetup = this.runModel.createIndexes().then(
      () => undefined,
      (error: unknown) => {
        this.indexSetupError = error;
      },
    );
    return this.indexSetup;
  }

  async ensureRunIndexesOrThrow(): Promise<void> {
    const attempt = this.indexSetup ?? this.startRunIndexSetup();
    try {
      await attempt;
    } catch (error) {
      if (this.indexSetup === attempt) this.indexSetup = undefined;
      throw error;
    }
    if (this.indexSetupError) {
      if (this.indexSetup === attempt) this.indexSetup = undefined;
      throw this.indexSetupError;
    }
  }

  countCatalogOffers(filter: Record<string, unknown>): Promise<number> {
    return this.offerModel.countDocuments(filter);
  }

  async listHealthPage(
    filter: Record<string, unknown>,
    page: number,
    limit: number,
  ): Promise<Record<string, unknown>[]> {
    return this.offerModel.aggregate([
      { $match: filter },
      {
        $addFields: {
          _hop_rank: {
            $switch: {
              branches: [
                {
                  case: {
                    $eq: ['$tracking_hop_class', 'paused_interstitial'],
                  },
                  then: 0,
                },
                {
                  case: { $eq: ['$tracking_hop_class', 'identity_remap'] },
                  then: 1,
                },
                {
                  case: { $eq: ['$tracking_hop_class', 'unknown'] },
                  then: 2,
                },
                {
                  case: {
                    $eq: [{ $ifNull: ['$tracking_hop_class', false] }, false],
                  },
                  then: 3,
                },
                {
                  case: { $eq: ['$tracking_hop_class', 'merchant'] },
                  then: 4,
                },
              ],
              default: 5,
            },
          },
        },
      },
      { $sort: { _hop_rank: 1, tracking_hop_probed_at: -1 } },
      { $skip: (page - 1) * limit },
      { $limit: limit },
    ]);
  }

  async findOfferById(
    id: Types.ObjectId,
  ): Promise<Record<string, unknown> | null> {
    return (await this.offerModel.findById(id).lean()) as unknown as Record<
      string,
      unknown
    > | null;
  }

  async findRunById(
    runId: Types.ObjectId,
  ): Promise<Record<string, unknown> | null> {
    if (!isValidObjectId(runId)) return null;
    return (await this.runModel.findById(runId).lean()) as unknown as Record<
      string,
      unknown
    > | null;
  }

  async patchOfferById(
    offerId: Types.ObjectId,
    $set: Record<string, unknown>,
  ): Promise<void> {
    await this.offerModel.updateOne({ _id: offerId }, { $set });
  }

  async offerUpdateOne(
    filter: Record<string, unknown>,
    update: Record<string, unknown>,
    options?: { session?: ClientSession },
  ): Promise<OfferUpdateResult> {
    const result = await this.offerModel.updateOne(filter, update, options);
    return updateResult(result);
  }

  async findOffersForProbe(
    filter: Record<string, unknown>,
    select: string,
  ): Promise<Record<string, unknown>[]> {
    return (await this.offerModel
      .find(filter)
      .select(select)
      .lean()) as unknown as Record<string, unknown>[];
  }

  async claimNextQueuedRun(now: Date): Promise<TrackingLivenessRunRow | null> {
    const claimed = await this.runModel.findOneAndUpdate(
      { status: 'queued' },
      { $set: { status: 'running', started_at: now, progressed_at: now } },
      { sort: { createdAt: 1 }, returnDocument: 'after' },
    );
    if (!claimed) return null;
    return plainRunRow(claimed) as TrackingLivenessRunRow;
  }

  patchRunById(
    runId: Types.ObjectId,
    $set: Record<string, unknown>,
  ): Promise<void> {
    return this.runModel
      .updateOne({ _id: runId }, { $set })
      .then(() => undefined);
  }

  async createQueuedRun(
    doc: Record<string, unknown>,
  ): Promise<TrackingLivenessRunRow> {
    try {
      const created = await this.runModel.create(doc);
      return plainRunRow(created) as TrackingLivenessRunRow;
    } catch (error) {
      if (isMongoDuplicateKey(error)) {
        throw new TrackingLivenessInflightJobError(error);
      }
      throw error;
    }
  }

  async findInflightRun(
    kind: InvolveTrackingLivenessRunDocument['kind'],
  ): Promise<Record<string, unknown> | null> {
    return (await this.runModel
      .findOne({ kind, status: { $in: ['queued', 'running'] } })
      .lean()) as unknown as Record<string, unknown> | null;
  }

  reapStaleRuns(
    filter: Record<string, unknown>,
    $set: Record<string, unknown>,
  ): Promise<void> {
    return this.runModel.updateMany(filter, { $set }).then(() => undefined);
  }

  groupHopClassCounts(
    filter: Record<string, unknown>,
  ): Promise<Array<{ _id: string | null; count: number }>> {
    return this.offerModel.aggregate<{ _id: string | null; count: number }>([
      { $match: filter },
      { $group: { _id: '$tracking_hop_class', count: { $sum: 1 } } },
    ]);
  }

  async findLastSucceededCatalogProbe(): Promise<Record<
    string,
    unknown
  > | null> {
    return (await this.runModel
      .findOne({ kind: 'catalog_probe', status: 'succeeded' })
      .sort({ finished_at: -1 })
      .select('finished_at')
      .lean()) as unknown as Record<string, unknown> | null;
  }

  persistHopFieldsOnly(
    offerId: Types.ObjectId,
    hopFields: Record<string, unknown>,
  ): Promise<void> {
    return this.offerModel
      .updateOne({ _id: offerId }, { $set: hopFields })
      .then(() => undefined);
  }

  async tryHideLiveOnPausedHop(
    offerId: Types.ObjectId,
    hideSet: Record<string, unknown>,
    partnerHidden: Record<string, unknown>,
  ): Promise<OfferUpdateResult> {
    const result = await this.offerModel.updateOne(
      {
        _id: offerId,
        tracking_liveness_skip_auto_hide: { $ne: true },
        ...ACTIVE_OFFER_FILTER,
      },
      { $set: { ...hideSet, ...partnerHidden } },
    );
    return updateResult(result);
  }

  async tryHideNotYetUnavailableOnPausedHop(
    offerId: Types.ObjectId,
    hideSet: Record<string, unknown>,
    partnerHidden: Record<string, unknown>,
  ): Promise<OfferUpdateResult> {
    const result = await this.offerModel.updateOne(
      {
        _id: offerId,
        tracking_liveness_skip_auto_hide: { $ne: true },
        partner_availability: { $ne: 'unavailable' },
      },
      { $set: { ...hideSet, ...partnerHidden } },
    );
    return updateResult(result);
  }

  async tryHideWhenAutoHideAllowed(
    offerId: Types.ObjectId,
    hideSet: Record<string, unknown>,
  ): Promise<OfferUpdateResult> {
    const result = await this.offerModel.updateOne(
      {
        _id: offerId,
        tracking_liveness_skip_auto_hide: { $ne: true },
      },
      { $set: hideSet },
    );
    return updateResult(result);
  }

  persistHopFieldsFallback(
    offerId: Types.ObjectId,
    hopFields: Record<string, unknown>,
  ): Promise<void> {
    return this.offerModel
      .updateOne({ _id: offerId }, { $set: hopFields })
      .then(() => undefined);
  }
}

/** The tracking-liveness port on MongoDB for `InvolveModule`'s providers. */
export const INVOLVE_TRACKING_LIVENESS_PORT_PROVIDER: Provider = {
  provide: InvolveTrackingLivenessPort,
  useClass: MongoInvolveTrackingLivenessAdapter,
};

/** Offer-only hop persist for callers that still hold the Offer model (e.g. InvolveService sync). */
export function offerHopPersistPort(
  offerModel: Model<Offer>,
): InvolveTrackingLivenessPort {
  return new MongoInvolveTrackingLivenessAdapter(offerModel, {
    createIndexes: async () => undefined,
  } as never);
}
