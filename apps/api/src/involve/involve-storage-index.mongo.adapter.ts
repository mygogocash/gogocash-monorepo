import { Injectable, type Provider } from '@nestjs/common';
import { getModelToken, InjectModel } from '@nestjs/mongoose';
import type { Collection, Model } from 'mongoose';
import type { Pool } from 'pg';

import { resolveDataStoreConfig } from 'src/config/data-store.config';
import { POSTGRES_POOL } from 'src/data-access/data-access.module';
import { POSTGRES_POOL_MISSING_MESSAGE } from 'src/data-access/transaction.mongo.adapter';

import {
  GOTOTRACK_ACTIVATION_EVENT_COLLECTION,
  MANUAL_OFFER_ACTIVATION_SOURCE,
  MANUAL_OFFER_ACTIVATION_TTL_INDEX,
} from 'src/gototrack/schemas/gototrack-activation-event.schema';
import {
  MANUAL_OFFER_PROVIDER_IDENTITY_INDEX,
  MANUAL_OFFER_PROVIDER_IDENTITY_INDEX_KEYS,
  MANUAL_OFFER_PROVIDER_IDENTITY_PARTIAL_FILTER,
} from 'src/offer/manual-offer-provider-identity';
import { Offer } from '../offer/schemas/offer.schema';
import {
  InvolveStorageIndexPort,
  type DestinationIdentityIndexOutcome,
  type MintReservationRetentionReady,
} from './involve-storage-index.port';
import { PostgresInvolveStorageIndexAdapter } from './involve-storage-index.postgres.adapter';
import {
  AFFILIATE_MINT_RESERVATION_COLLECTION,
  AFFILIATE_MINT_RESERVATION_LEGACY_TTL_INDEX,
  AFFILIATE_MINT_RESERVATION_PREVIOUS_TTL_INDEX,
  AFFILIATE_MINT_RESERVATION_STUCK_SWEEP_INDEX,
  AFFILIATE_MINT_RESERVATION_TTL_INDEX,
  type AffiliateMintReservation,
} from './schemas/affiliate-mint-reservation.schema';
import { Deeplink } from './schemas/deeplink.schema';

const DESTINATION_IDENTITY_INDEX = 'affiliate_destination_identity_unique_v1';

/**
 * `InvolveStorageIndexPort` on MongoDB (#6465 Part 3). The six methods send
 * the commands `InvolveService` sent before the move, with the same keys in
 * the same order and the same options in the same order, on the same
 * collections. Each returns only what the service decided on. A store
 * failure is rethrown unchanged, so the service still logs its own line.
 * Nothing here logs.
 *
 * The two collections that have no model of their own here are reached the
 * way the service reached them, through `deeplinkModel.db.collection(...)`.
 */
@Injectable()
export class MongoInvolveStorageIndexAdapter extends InvolveStorageIndexPort {
  constructor(
    @InjectModel(Offer.name) private readonly offerModel: Model<Offer>,
    @InjectModel(Deeplink.name) private readonly deeplinkModel: Model<Deeplink>,
  ) {
    super();
  }

  async ensureManualProviderIdentityIndex(): Promise<void> {
    await this.offerModel.collection.createIndex(
      MANUAL_OFFER_PROVIDER_IDENTITY_INDEX_KEYS,
      {
        name: MANUAL_OFFER_PROVIDER_IDENTITY_INDEX,
        unique: true,
        partialFilterExpression: MANUAL_OFFER_PROVIDER_IDENTITY_PARTIAL_FILTER,
      },
    );
  }

  async ensureManualActivationRetentionIndex(): Promise<void> {
    await this.deeplinkModel.db
      .collection(GOTOTRACK_ACTIVATION_EVENT_COLLECTION)
      .createIndex(
        { expires_at: 1 },
        {
          name: MANUAL_OFFER_ACTIVATION_TTL_INDEX,
          expireAfterSeconds: 0,
          partialFilterExpression: {
            source: MANUAL_OFFER_ACTIVATION_SOURCE,
          },
        },
      );
  }

  async ensureMintReservationRetentionIndex(): Promise<MintReservationRetentionReady> {
    const collection = this.mintReservationCollection();
    await collection.createIndex(
      { expires_at: 1 },
      {
        name: AFFILIATE_MINT_RESERVATION_TTL_INDEX,
        expireAfterSeconds: 0,
        partialFilterExpression: {
          status: {
            $in: [
              'reserved',
              'committed',
              'pre_mint_failed',
              'provider_rejected',
            ],
          },
        },
      },
    );
    // v1/v2 use the same key with narrower partial filters. Create and
    // confirm v3 first, then remove both predecessors; reversing the order
    // would open a retention gap if createIndex failed on a replica.
    let failedLegacyDrops = 0;
    for (const previousIndex of [
      AFFILIATE_MINT_RESERVATION_PREVIOUS_TTL_INDEX,
      AFFILIATE_MINT_RESERVATION_LEGACY_TTL_INDEX,
    ]) {
      await collection.dropIndex(previousIndex).catch((error: unknown) => {
        const codeName =
          typeof error === 'object' && error !== null && 'codeName' in error
            ? (error as { codeName?: unknown }).codeName
            : undefined;
        if (codeName !== 'IndexNotFound') failedLegacyDrops += 1;
      });
    }
    return { failedLegacyDrops };
  }

  async ensureStuckReservationSweepIndex(): Promise<void> {
    await this.mintReservationCollection().createIndex(
      { status: 1, lease_expires_at: 1, ops_alerted_at: 1 },
      { name: AFFILIATE_MINT_RESERVATION_STUCK_SWEEP_INDEX },
    );
  }

  async ensureDestinationIdentityIndex(): Promise<DestinationIdentityIndexOutcome> {
    const duplicates = await this.deeplinkModel.aggregate([
      {
        $match: {
          destination_hash: { $type: 'string' },
          source: { $type: 'string' },
        },
      },
      {
        $group: {
          _id: {
            source: '$source',
            user_id: '$user_id',
            offer_id: '$offer_id',
            merchant_id: '$merchant_id',
            destination_hash: '$destination_hash',
          },
          count: { $sum: 1 },
        },
      },
      { $match: { count: { $gt: 1 } } },
      { $limit: 1 },
    ]);
    if (duplicates.length > 0) return 'duplicates';

    await this.deeplinkModel.collection.createIndex(
      {
        source: 1,
        user_id: 1,
        offer_id: 1,
        merchant_id: 1,
        destination_hash: 1,
      },
      {
        name: DESTINATION_IDENTITY_INDEX,
        unique: true,
        partialFilterExpression: {
          destination_hash: { $type: 'string' },
          source: { $type: 'string' },
        },
      },
    );
    return 'ready';
  }

  async hasDestinationIdentityIndex(): Promise<boolean> {
    const indexes = await this.deeplinkModel.collection.indexes();
    const index = indexes.find(
      (candidate) => candidate.name === DESTINATION_IDENTITY_INDEX,
    );
    const expectedKeyEntries = [
      ['source', 1],
      ['user_id', 1],
      ['offer_id', 1],
      ['merchant_id', 1],
      ['destination_hash', 1],
    ];
    const actualKeyEntries = Object.entries(index?.key ?? {});
    const exactKey =
      actualKeyEntries.length === expectedKeyEntries.length &&
      actualKeyEntries.every(
        ([field, direction], position) =>
          field === expectedKeyEntries[position][0] &&
          direction === expectedKeyEntries[position][1],
      );
    const partial = index?.partialFilterExpression;
    // No partial filter is stricter and therefore safe. If one exists, it
    // must be our exact source/hash string predicate; an extra predicate can
    // silently exclude a new cache row from uniqueness protection.
    const safePartial =
      partial === undefined ||
      (Object.keys(partial).length === 2 &&
        partial.source?.$type === 'string' &&
        partial.destination_hash?.$type === 'string');
    return Boolean(index?.unique === true && exactKey && safePartial);
  }

  private mintReservationCollection(): Collection<AffiliateMintReservation> {
    return this.deeplinkModel.db.collection<AffiliateMintReservation>(
      AFFILIATE_MINT_RESERVATION_COLLECTION,
    );
  }
}

/** The storage-index port, routed by `DATA_STORE`, for `InvolveModule`'s providers. */
export const INVOLVE_STORAGE_INDEX_PORT_PROVIDER: Provider = {
  provide: InvolveStorageIndexPort,
  useFactory: (
    pool?: Pool | null,
    offerModel?: Model<Offer>,
    deeplinkModel?: Model<Deeplink>,
  ): InvolveStorageIndexPort => {
    if (resolveDataStoreConfig(process.env).store === 'postgres') {
      if (!pool) {
        throw new Error(POSTGRES_POOL_MISSING_MESSAGE);
      }
      return new PostgresInvolveStorageIndexAdapter(pool);
    }
    if (!offerModel || !deeplinkModel) {
      throw new Error(
        'MongoInvolveStorageIndexAdapter requires Offer and Deeplink models when DATA_STORE is mongo.',
      );
    }
    return new MongoInvolveStorageIndexAdapter(offerModel, deeplinkModel);
  },
  inject: [
    { token: POSTGRES_POOL, optional: true },
    { token: getModelToken(Offer.name), optional: true },
    { token: getModelToken(Deeplink.name), optional: true },
  ],
};
