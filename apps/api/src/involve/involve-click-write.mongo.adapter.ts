import { Injectable, type FactoryProvider } from '@nestjs/common';
import { getModelToken, InjectModel } from '@nestjs/mongoose';
import { type Model, Types } from 'mongoose';
import type { Pool } from 'pg';

import {
  requireObjectId,
  requirePlainString,
  requireStrictFiniteNumber,
  requireValidDate,
} from 'src/common/mongo-query';
import { resolveDataStoreConfig } from 'src/config/data-store.config';
import { POSTGRES_POOL } from 'src/data-access/data-access.module';
import { POSTGRES_POOL_MISSING_MESSAGE } from 'src/data-access/transaction.mongo.adapter';
import {
  GOTOTRACK_ACTIVATION_EVENT_COLLECTION,
  type GototrackActivationEvent,
} from 'src/gototrack/schemas/gototrack-activation-event.schema';

import { unavailableAffiliateSyncPatch } from '../affiliate/affiliate-commercial-sync';
import { partnerHiddenFields } from '../affiliate/catalogue-visibility';
import { ACTIVE_OFFER_FILTER } from '../offer/active-offer-filter';
import { Offer } from '../offer/schemas/offer.schema';
import { User, type UserDocument } from '../user/schemas/user.schema';
import {
  brandMintFailureCircuitInc,
  brandMintSuccessCircuitSet,
} from './brand-mint-circuit';
import {
  InvolveClickWritePort,
  type BrandMintFailureCount,
  type BrandMintHide,
  type DestinationLinkCreated,
  type ManualActivationReceipt,
  type NewDestinationLink,
  type TrackingRelink,
  type XtraClick,
} from './involve-click-write.port';
import { PostgresInvolveClickWriteAdapter } from './involve-click-write.postgres.adapter';
import { cachedDestinationRow, pick } from './involve-read.mongo.adapter';
import type {
  CachedDestinationRow,
  ExactDestinationRead,
} from './involve-read.port';
import { Deeplink, XTRA_CLICK_SOURCE } from './schemas/deeplink.schema';

/**
 * MongoDB's duplicate-key refusal, as `InvolveService` tested the cache
 * insert before the move: code 11000 on the error itself, and nothing else.
 * The older 11001 was never read as a duplicate there, so it is not one here.
 */
function isDuplicateKey(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { code?: unknown }).code === 11000
  );
}

/**
 * `InvolveClickWritePort` on MongoDB (#6465 Part 6). Every method sends the
 * one command `InvolveService` sent before the move: the same filter in the
 * same key order, the same update, the same options, and the same read as a
 * document or as plain rows. A store failure is rethrown unchanged; the one
 * error read here is the duplicate key of `createDestinationLink`. Nothing
 * here logs, opens a transaction or decides which write follows which.
 *
 * - `findMemberIdByEmail`: `findOne({ email })` on the users, read as a
 *   document. The users are another module's records, read here in this
 *   module's own adapter (#6402 question 2, option A).
 * - `createDestinationLink`: `create` on the links. A document is answered as
 *   `toObject()` with its ids as hex, the way the read adapter answers a
 *   link, so the route sends the same JSON for a new link as for a cached
 *   one.
 * - `recordXtraClick`: `updateOne` with `upsert: true`.
 * - `insertManualActivationReceipt`: `insertOne` through the driver, on the
 *   activation events of the links' own connection. No Mongoose model is
 *   involved, so no cast and no default applies.
 * - `touchExactDestination`: `findOneAndUpdate` with `returnDocument:
 *   'after'`, read as a document.
 * - `appendExactTap`, `appendLegacyTap`: `updateOne`. The legacy tap passes
 *   the row's id as the text the read port gave, and Mongoose casts it.
 * - `saveTrackingRelink`, the three hides and `closeBrandMintCircuit`:
 *   `updateOne` on the offers. `countBrandMintFailure`: `findOneAndUpdate`
 *   with a projection, read as plain rows (`lean`).
 *
 * The shared builders are the ones where they live (`ACTIVE_OFFER_FILTER`,
 * `unavailableAffiliateSyncPatch`, `partnerHiddenFields`,
 * `brandMintFailureCircuitInc`, `brandMintSuccessCircuitSet`), spread in the
 * key order the service spread them.
 */
@Injectable()
export class MongoInvolveClickWriteAdapter extends InvolveClickWritePort {
  constructor(
    @InjectModel(Offer.name) private readonly offerModel: Model<Offer>,
    @InjectModel(Deeplink.name)
    private readonly deeplinkModel: Model<Deeplink>,
    @InjectModel(User.name) private readonly userModel: Model<UserDocument>,
  ) {
    super();
  }

  async findMemberIdByEmail(email: string): Promise<string | null> {
    const safeEmail = requirePlainString(email, 'email');
    const user = await this.userModel.findOne({ email: safeEmail });
    return user ? user._id.toString() : null;
  }

  async createDestinationLink(
    link: NewDestinationLink,
  ): Promise<DestinationLinkCreated> {
    const safeOfferId = requireStrictFiniteNumber(link.offerId, 'offer id');
    const safeMerchantId = requireStrictFiniteNumber(
      link.merchantId,
      'merchant id',
    );
    const safeUserId = requireObjectId(link.userId, 'user id');
    const safeDeeplink = requirePlainString(link.deeplink, 'deeplink');
    const safeSource = requirePlainString(link.source, 'source');
    const safeDestinationUrl = requirePlainString(
      link.destinationUrl,
      'destination url',
    );
    const safeDestinationHash = requirePlainString(
      link.destinationHash,
      'destination hash',
    );
    const safeClickedAt = requireValidDate(link.clickedAt, 'clickedAt');
    const document = {
      offer_id: safeOfferId,
      merchant_id: safeMerchantId,
      user_id: safeUserId,
      deeplink: safeDeeplink,
      source: safeSource,
      destination_url: safeDestinationUrl,
      destination_hash: safeDestinationHash,
      click_date: [safeClickedAt],
    };
    let created: unknown;
    try {
      created = await this.deeplinkModel.create(document);
    } catch (error) {
      if (isDuplicateKey(error)) return { outcome: 'duplicate' };
      throw error;
    }
    return { outcome: 'created', row: cachedDestinationRow(created) };
  }

  async recordXtraClick(click: XtraClick): Promise<void> {
    const member = requireObjectId(click.userId, 'user id');
    const safeOfferId = requireStrictFiniteNumber(click.offerId, 'offer id');
    const safeMerchantId = requireStrictFiniteNumber(
      click.merchantId,
      'merchant id',
    );
    const safeDeeplink = requirePlainString(click.deeplink, 'deeplink');
    const safeClickedAt = requireValidDate(click.clickedAt, 'clickedAt');
    await this.deeplinkModel.updateOne(
      {
        source: XTRA_CLICK_SOURCE,
        user_id: member,
        offer_id: safeOfferId,
        merchant_id: safeMerchantId,
      },
      {
        $setOnInsert: {
          source: XTRA_CLICK_SOURCE,
          user_id: member,
          offer_id: safeOfferId,
          merchant_id: safeMerchantId,
          deeplink: safeDeeplink,
        },
        $push: { click_date: safeClickedAt },
      },
      { upsert: true },
    );
  }

  async insertManualActivationReceipt(
    receipt: ManualActivationReceipt,
  ): Promise<void> {
    await this.deeplinkModel.db
      .collection<GototrackActivationEvent>(
        GOTOTRACK_ACTIVATION_EVENT_COLLECTION,
      )
      .insertOne({
        _id: new Types.ObjectId(receipt.id),
        user_id: receipt.user_id,
        merchant_id: receipt.merchant_id,
        offer_id: receipt.offer_id,
        network_merchant_id: receipt.network_merchant_id,
        provider_offer_id: receipt.provider_offer_id,
        provider_merchant_id: receipt.provider_merchant_id,
        catalog_offer_id: receipt.catalog_offer_id,
        catalog_offer_source: receipt.catalog_offer_source,
        catalog_max_cap: receipt.catalog_max_cap,
        catalog_currency: receipt.catalog_currency,
        catalog_policy_version: receipt.catalog_policy_version,
        tracking_days: receipt.tracking_days,
        confirm_days: receipt.confirm_days,
        retention_days: receipt.retention_days,
        source: receipt.source,
        deeplink: receipt.deeplink,
        expires_at: receipt.expires_at,
        createdAt: receipt.createdAt,
        updatedAt: receipt.updatedAt,
      } as GototrackActivationEvent & {
        _id: Types.ObjectId;
        createdAt: Date;
        updatedAt: Date;
      });
  }

  async touchExactDestination(
    read: ExactDestinationRead,
    clickedAt: Date,
  ): Promise<CachedDestinationRow | null> {
    const updated = await this.deeplinkModel.findOneAndUpdate(
      this.exactDestinationFilter(read),
      { $push: { click_date: clickedAt } },
      { returnDocument: 'after' },
    );
    return updated ? cachedDestinationRow(updated) : null;
  }

  async appendExactTap(
    read: ExactDestinationRead,
    clickedAt: Date,
  ): Promise<void> {
    await this.deeplinkModel.updateOne(this.exactDestinationFilter(read), {
      $push: { click_date: clickedAt },
    });
  }

  async appendLegacyTap(linkId: string, clickedAt: Date): Promise<void> {
    await this.deeplinkModel.updateOne(
      { _id: linkId, destination_hash: { $exists: false } },
      { $push: { click_date: clickedAt } },
    );
  }

  async saveTrackingRelink(
    offerId: string,
    relink: TrackingRelink,
  ): Promise<void> {
    await this.offerModel.updateOne(
      { _id: new Types.ObjectId(offerId) },
      {
        $set: {
          tracking_link: relink.tracking_link,
          provider_offer_id: relink.provider_offer_id,
          provider_merchant_id: relink.provider_merchant_id,
          partner_last_sync_state: relink.partner_last_sync_state,
          partner_last_sync_error: relink.partner_last_sync_error,
          partner_last_synced_at: relink.partner_last_synced_at,
        },
      },
    );
  }

  async countBrandMintFailure(
    offerId: string,
    now: Date,
  ): Promise<BrandMintFailureCount | null> {
    const updated = await this.offerModel
      .findOneAndUpdate(
        { _id: new Types.ObjectId(offerId) },
        {
          $inc: { consecutive_mint_failures: 1 },
          $set: brandMintFailureCircuitInc(now),
        },
        {
          returnDocument: 'after',
          projection:
            'consecutive_mint_failures tracking_liveness_skip_auto_hide offer_id offer_name offer_name_display',
        },
      )
      .lean<BrandMintFailureCount | null>();
    return updated
      ? pick(updated, [
          'consecutive_mint_failures',
          'tracking_liveness_skip_auto_hide',
          'offer_id',
          'offer_name',
          'offer_name_display',
        ])
      : null;
  }

  async hideLiveBrandAfterMintFailures(
    offerId: string,
    hide: BrandMintHide,
  ): Promise<boolean> {
    const result = await this.offerModel.updateOne(
      {
        _id: new Types.ObjectId(offerId),
        tracking_liveness_skip_auto_hide: { $ne: true },
        ...ACTIVE_OFFER_FILTER,
      },
      {
        $set: {
          ...unavailableAffiliateSyncPatch(hide.now),
          ...partnerHiddenFields('mint_failures', hide.actor, hide.now, true),
        },
      },
    );
    return result.matchedCount > 0;
  }

  async hideListedBrandAfterMintFailures(
    offerId: string,
    hide: BrandMintHide,
  ): Promise<boolean> {
    const result = await this.offerModel.updateOne(
      {
        _id: new Types.ObjectId(offerId),
        tracking_liveness_skip_auto_hide: { $ne: true },
        partner_availability: { $ne: 'unavailable' },
      },
      {
        $set: {
          ...unavailableAffiliateSyncPatch(hide.now),
          ...partnerHiddenFields('mint_failures', hide.actor, hide.now, false),
        },
      },
    );
    return result.matchedCount > 0;
  }

  async markBrandUnavailableAfterMintFailures(
    offerId: string,
    now: Date,
  ): Promise<void> {
    await this.offerModel.updateOne(
      {
        _id: new Types.ObjectId(offerId),
        tracking_liveness_skip_auto_hide: { $ne: true },
      },
      { $set: unavailableAffiliateSyncPatch(now) },
    );
  }

  async closeBrandMintCircuit(offerId: string, now: Date): Promise<void> {
    await this.offerModel.updateOne(
      { _id: new Types.ObjectId(offerId) },
      { $set: brandMintSuccessCircuitSet(now) },
    );
  }

  /** The five fields that name one member's link for one exact destination. */
  private exactDestinationFilter(read: ExactDestinationRead) {
    return {
      source: read.source,
      user_id: new Types.ObjectId(read.userId),
      offer_id: read.offerId,
      merchant_id: read.merchantId,
      destination_hash: read.destinationHash,
    };
  }
}

/** The click write port, selecting MongoDB or PostgreSQL from `DATA_STORE`. */
export const INVOLVE_CLICK_WRITE_PORT_PROVIDER: FactoryProvider = {
  provide: InvolveClickWritePort,
  inject: [
    { token: POSTGRES_POOL, optional: true },
    { token: getModelToken(Offer.name), optional: true },
    { token: getModelToken(Deeplink.name), optional: true },
    { token: getModelToken(User.name), optional: true },
  ],
  useFactory: (
    pool: Pool | null | undefined,
    offerModel: Model<Offer> | undefined,
    deeplinkModel: Model<Deeplink> | undefined,
    userModel: Model<UserDocument> | undefined,
  ): InvolveClickWritePort => {
    if (resolveDataStoreConfig(process.env).store === 'postgres') {
      if (!pool) {
        throw new Error(POSTGRES_POOL_MISSING_MESSAGE);
      }
      return new PostgresInvolveClickWriteAdapter(pool);
    }
    if (!offerModel || !deeplinkModel || !userModel) {
      throw new Error(
        'Mongo models Offer, Deeplink, and User are required for MongoInvolveClickWriteAdapter',
      );
    }
    return new MongoInvolveClickWriteAdapter(
      offerModel,
      deeplinkModel,
      userModel,
    );
  },
};
