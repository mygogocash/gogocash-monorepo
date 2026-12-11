import { Injectable, Logger, type FactoryProvider } from '@nestjs/common';
import { getModelToken, InjectModel } from '@nestjs/mongoose';
import type { Pool } from 'pg';

import { resolveDataStoreConfig } from 'src/config/data-store.config';
import { POSTGRES_POOL } from 'src/data-access/data-access.module';
import {
  isMongoDuplicateKey,
  POSTGRES_POOL_MISSING_MESSAGE,
} from 'src/data-access/transaction.mongo.adapter';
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
import { PostgresInvolveTrackingLivenessAdapter } from './involve-tracking-liveness.postgres.adapter';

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
  private readonly logger = new Logger(
    MongoInvolveTrackingLivenessAdapter.name,
  );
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
        this.logger.error(
          `Tracking liveness run index setup failed: ${error instanceof Error ? error.message : String(error)}`,
        );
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

  listHealthPage(
    filter: Record<string, unknown>,
    page: number,
    limit: number,
  ): Promise<Record<string, unknown>[]> {
    return this.offerModel.aggregate<Record<string, unknown>>([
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

  findOfferById(id: Types.ObjectId): Promise<Record<string, unknown> | null> {
    return this.offerModel.findById(id).lean() as unknown as Promise<Record<
      string,
      unknown
    > | null>;
  }

  findRunById(runId: Types.ObjectId): Promise<Record<string, unknown> | null> {
    if (!isValidObjectId(runId)) return Promise.resolve(null);
    return this.runModel.findById(runId).lean() as unknown as Promise<Record<
      string,
      unknown
    > | null>;
  }

  patchOfferById(
    offerId: Types.ObjectId,
    $set: Record<string, unknown>,
  ): Promise<void> {
    return this.offerModel
      .updateOne({ _id: offerId }, { $set })
      .then(() => undefined);
  }

  offerUpdateOne(
    filter: Record<string, unknown>,
    update: Record<string, unknown>,
    options?: { session?: ClientSession },
  ): Promise<OfferUpdateResult> {
    return this.offerModel
      .updateOne(filter, update, options)
      .then(updateResult);
  }

  findOffersForProbe(
    filter: Record<string, unknown>,
    select: string,
  ): Promise<Record<string, unknown>[]> {
    return this.offerModel
      .find(filter)
      .select(select)
      .lean() as unknown as Promise<Record<string, unknown>[]>;
  }

  claimNextQueuedRun(now: Date): Promise<TrackingLivenessRunRow | null> {
    return this.runModel
      .findOneAndUpdate(
        { status: 'queued' },
        { $set: { status: 'running', started_at: now, progressed_at: now } },
        { sort: { createdAt: 1 }, returnDocument: 'after' },
      )
      .then((claimed) =>
        claimed ? (plainRunRow(claimed) as TrackingLivenessRunRow) : null,
      );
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

  findInflightRun(
    kind: InvolveTrackingLivenessRunDocument['kind'],
  ): Promise<Record<string, unknown> | null> {
    return this.runModel
      .findOne({ kind, status: { $in: ['queued', 'running'] } })
      .lean() as unknown as Promise<Record<string, unknown> | null>;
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

  findLastSucceededCatalogProbe(): Promise<Record<string, unknown> | null> {
    return this.runModel
      .findOne({ kind: 'catalog_probe', status: 'succeeded' })
      .sort({ finished_at: -1 })
      .select('finished_at')
      .lean() as unknown as Promise<Record<string, unknown> | null>;
  }

  persistHopFieldsOnly(
    offerId: Types.ObjectId,
    hopFields: Record<string, unknown>,
  ): Promise<void> {
    return this.offerModel
      .updateOne({ _id: offerId }, { $set: hopFields })
      .then(() => undefined);
  }

  tryHideLiveOnPausedHop(
    offerId: Types.ObjectId,
    hideSet: Record<string, unknown>,
    partnerHidden: Record<string, unknown>,
  ): Promise<OfferUpdateResult> {
    return this.offerModel
      .updateOne(
        {
          _id: offerId,
          tracking_liveness_skip_auto_hide: { $ne: true },
          ...ACTIVE_OFFER_FILTER,
        },
        { $set: { ...hideSet, ...partnerHidden } },
      )
      .then(updateResult);
  }

  tryHideNotYetUnavailableOnPausedHop(
    offerId: Types.ObjectId,
    hideSet: Record<string, unknown>,
    partnerHidden: Record<string, unknown>,
  ): Promise<OfferUpdateResult> {
    return this.offerModel
      .updateOne(
        {
          _id: offerId,
          tracking_liveness_skip_auto_hide: { $ne: true },
          partner_availability: { $ne: 'unavailable' },
        },
        { $set: { ...hideSet, ...partnerHidden } },
      )
      .then(updateResult);
  }

  tryHideWhenAutoHideAllowed(
    offerId: Types.ObjectId,
    hideSet: Record<string, unknown>,
  ): Promise<OfferUpdateResult> {
    return this.offerModel
      .updateOne(
        {
          _id: offerId,
          tracking_liveness_skip_auto_hide: { $ne: true },
        },
        { $set: hideSet },
      )
      .then(updateResult);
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

/** The tracking-liveness port, selecting MongoDB or PostgreSQL from `DATA_STORE`. */
export const INVOLVE_TRACKING_LIVENESS_PORT_PROVIDER: FactoryProvider = {
  provide: InvolveTrackingLivenessPort,
  inject: [
    { token: POSTGRES_POOL, optional: true },
    { token: getModelToken(Offer.name), optional: true },
    { token: getModelToken(InvolveTrackingLivenessRun.name), optional: true },
  ],
  useFactory: (
    pool: Pool | null | undefined,
    offerModel: Model<Offer> | undefined,
    runModel: Model<InvolveTrackingLivenessRunDocument> | undefined,
  ): InvolveTrackingLivenessPort => {
    if (resolveDataStoreConfig(process.env).store === 'postgres') {
      if (!pool) {
        throw new Error(POSTGRES_POOL_MISSING_MESSAGE);
      }
      return new PostgresInvolveTrackingLivenessAdapter(pool);
    }
    if (!offerModel || !runModel) {
      throw new Error(
        'Mongo models Offer and InvolveTrackingLivenessRun are required for MongoInvolveTrackingLivenessAdapter',
      );
    }
    return new MongoInvolveTrackingLivenessAdapter(offerModel, runModel);
  },
};

/**
 * Offer-only hop persist over a given Offer model, for tests and test support.
 * Since #6465 Part 11 no production code calls it: InvolveService takes
 * InvolveTrackingLivenessPort from InvolveModule.
 */
export function offerHopPersistPort(
  offerModel: Model<Offer>,
): InvolveTrackingLivenessPort {
  return new MongoInvolveTrackingLivenessAdapter(offerModel, {
    createIndexes: async () => undefined,
  } as never);
}
