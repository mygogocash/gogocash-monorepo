import { Injectable, type Provider } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import type { ClientSession, Model } from 'mongoose';

import { Brand } from 'src/brand/schemas/brand.schema';
import {
  duplicateIn,
  isMongoDuplicateKey,
  mongoSessionOf,
} from 'src/data-access/transaction.mongo.adapter';
import type { TransactionToken } from 'src/data-access/transaction.port';
import { Category } from 'src/offer/schemas/category.schema';
import { Offer } from 'src/offer/schemas/offer.schema';

import {
  PolicyMediaAssetRegistryPort,
  type PolicyMediaDeleteClaimSpec,
  type PolicyMediaRegistryIdentity,
} from './policy-media-asset-registry.port';
import { PolicyMediaRegistryCallerSession } from './policy-media-asset-registry.session';
import type { PolicyMediaRegistryRow } from './policy-media-asset-registry.types';
import { PolicyMediaAssetRegistry } from './schemas/policy-media-asset-registry.schema';

const CATEGORY_MEDIA_REFERENCE_FIELDS = [
  'image',
  'banner',
  'image_asset.url',
  'banner_asset.url',
] as const;
const OFFER_MEDIA_REFERENCE_FIELDS = [
  'logo',
  'logo_desktop',
  'logo_mobile',
  'logo_circle',
  'banner',
  'banner_mobile',
  'logo_asset.url',
  'banner_asset.url',
] as const;
const BRAND_MEDIA_REFERENCE_FIELDS = [
  'logo',
  'logo_circle',
  'banner',
  'logo_asset.url',
  'logo_circle_asset.url',
  'banner_asset.url',
] as const;

function exactReferences(fields: readonly string[], url: string) {
  return { $or: fields.map((field) => ({ [field]: url })) };
}

function plainRow(value: unknown): PolicyMediaRegistryRow {
  const record = value as PolicyMediaRegistryRow & {
    toObject?: () => PolicyMediaRegistryRow;
  };
  if (typeof record.toObject === 'function') return record.toObject();
  return { ...record };
}

/**
 * `PolicyMediaAssetRegistryPort` on MongoDB (#6462 Part 3). The ten queries
 * are the ones `PolicyMediaAssetRegistryService` ran itself: the active
 * upsert, the active touch, the two hash reads, the three reference counts,
 * the delete claim, and the finalize and fail updates.
 */
@Injectable()
export class MongoPolicyMediaAssetRegistryAdapter
  extends PolicyMediaAssetRegistryPort
  implements PolicyMediaRegistryCallerSession
{
  constructor(
    @InjectModel(PolicyMediaAssetRegistry.name)
    private readonly registryModel: Model<PolicyMediaAssetRegistry>,
    @InjectModel(Category.name)
    private readonly categoryModel: Model<Category>,
    @InjectModel(Offer.name) private readonly offerModel: Model<Offer>,
    @InjectModel(Brand.name) private readonly brandModel: Model<Brand>,
  ) {
    super();
  }

  registerActive(
    identity: PolicyMediaRegistryIdentity,
    tx: TransactionToken,
  ): Promise<PolicyMediaRegistryRow | null> {
    return this.register(mongoSessionOf(tx), identity, tx);
  }

  async registerActiveInSession(
    identity: PolicyMediaRegistryIdentity,
    session: ClientSession,
  ): Promise<PolicyMediaRegistryRow | null | 'duplicate'> {
    try {
      return await this.register(session, identity, null);
    } catch (error) {
      if (isMongoDuplicateKey(error)) return 'duplicate';
      throw error;
    }
  }

  touchActive(
    urlHash: string,
    url: string,
    tx: TransactionToken,
  ): Promise<PolicyMediaRegistryRow | null> {
    return this.touch(mongoSessionOf(tx), urlHash, url);
  }

  touchActiveInSession(
    urlHash: string,
    url: string,
    session: ClientSession,
  ): Promise<PolicyMediaRegistryRow | null> {
    return this.touch(session, urlHash, url);
  }

  findForTouch(
    urlHash: string,
    tx: TransactionToken,
  ): Promise<PolicyMediaRegistryRow | null> {
    return this.findTouch(mongoSessionOf(tx), urlHash);
  }

  findForTouchInSession(
    urlHash: string,
    session: ClientSession,
  ): Promise<PolicyMediaRegistryRow | null> {
    return this.findTouch(session, urlHash);
  }

  findForDelete(
    urlHash: string,
    tx: TransactionToken,
  ): Promise<PolicyMediaRegistryRow | null> {
    return this.findDelete(mongoSessionOf(tx), urlHash);
  }

  findForDeleteInSession(
    urlHash: string,
    session: ClientSession,
  ): Promise<PolicyMediaRegistryRow | null> {
    return this.findDelete(session, urlHash);
  }

  countCategories(url: string, tx: TransactionToken): Promise<number> {
    return this.countCategory(mongoSessionOf(tx), url);
  }

  countCategoriesInSession(
    url: string,
    session: ClientSession,
  ): Promise<number> {
    return this.countCategory(session, url);
  }

  countOffers(url: string, tx: TransactionToken): Promise<number> {
    return this.countOffer(mongoSessionOf(tx), url);
  }

  countOffersInSession(url: string, session: ClientSession): Promise<number> {
    return this.countOffer(session, url);
  }

  countBrands(url: string, tx: TransactionToken): Promise<number> {
    return this.countBrand(mongoSessionOf(tx), url);
  }

  countBrandsInSession(url: string, session: ClientSession): Promise<number> {
    return this.countBrand(session, url);
  }

  claimDelete(
    spec: PolicyMediaDeleteClaimSpec,
    tx: TransactionToken,
  ): Promise<PolicyMediaRegistryRow | null> {
    return this.claim(mongoSessionOf(tx), spec);
  }

  claimDeleteInSession(
    spec: PolicyMediaDeleteClaimSpec,
    session: ClientSession,
  ): Promise<PolicyMediaRegistryRow | null> {
    return this.claim(session, spec);
  }

  finalizeDeleted(
    url: string,
    urlHash: string,
    deleteToken: string,
    deletedAt: Date,
    tx: TransactionToken | null,
  ): Promise<boolean> {
    return this.finalize(
      tx ? mongoSessionOf(tx) : undefined,
      url,
      urlHash,
      deleteToken,
      deletedAt,
    );
  }

  finalizeDeletedInSession(
    url: string,
    urlHash: string,
    deleteToken: string,
    deletedAt: Date,
    session: ClientSession | undefined,
  ): Promise<boolean> {
    return this.finalize(session, url, urlHash, deleteToken, deletedAt);
  }

  failDelete(
    url: string,
    urlHash: string,
    deleteToken: string,
    lastError: string,
    failedAt: Date,
    tx: TransactionToken | null,
  ): Promise<boolean> {
    return this.fail(
      tx ? mongoSessionOf(tx) : undefined,
      url,
      urlHash,
      deleteToken,
      lastError,
      failedAt,
    );
  }

  failDeleteInSession(
    url: string,
    urlHash: string,
    deleteToken: string,
    lastError: string,
    failedAt: Date,
    session: ClientSession | undefined,
  ): Promise<boolean> {
    return this.fail(session, url, urlHash, deleteToken, lastError, failedAt);
  }

  /** The one active upsert both entry points send. */
  private async register(
    session: ClientSession,
    identity: PolicyMediaRegistryIdentity,
    tx: TransactionToken | null,
  ): Promise<PolicyMediaRegistryRow | null> {
    try {
      const registered = await this.registryModel
        .findOneAndUpdate(
          { ...identity, state: 'active' },
          {
            $setOnInsert: { ...identity, state: 'active' },
            $inc: { revision: 1 },
          },
          {
            upsert: true,
            returnDocument: 'after',
            session,
            setDefaultsOnInsert: false,
          },
        )
        .lean();
      return registered ? plainRow(registered) : null;
    } catch (error) {
      if (isMongoDuplicateKey(error)) {
        if (tx) throw duplicateIn(tx, error);
        throw error;
      }
      throw error;
    }
  }

  /** The one active touch both entry points send. */
  private async touch(
    session: ClientSession,
    urlHash: string,
    url: string,
  ): Promise<PolicyMediaRegistryRow | null> {
    const active = await this.registryModel
      .findOneAndUpdate(
        { url_hash: urlHash, url, state: 'active' },
        { $inc: { revision: 1 } },
        { upsert: false, returnDocument: 'after', session },
      )
      .lean();
    return active ? plainRow(active) : null;
  }

  /** The hash read after a missed touch. Its own call, same filter as delete. */
  private async findTouch(
    session: ClientSession,
    urlHash: string,
  ): Promise<PolicyMediaRegistryRow | null> {
    const current = await this.registryModel
      .findOne({ url_hash: urlHash })
      .session(session)
      .lean();
    return current ? plainRow(current) : null;
  }

  /** The hash read before a delete claim. Its own call, same filter as touch. */
  private async findDelete(
    session: ClientSession,
    urlHash: string,
  ): Promise<PolicyMediaRegistryRow | null> {
    const current = await this.registryModel
      .findOne({ url_hash: urlHash })
      .session(session)
      .lean();
    return current ? plainRow(current) : null;
  }

  private countCategory(session: ClientSession, url: string): Promise<number> {
    return this.categoryModel
      .countDocuments(exactReferences(CATEGORY_MEDIA_REFERENCE_FIELDS, url))
      .session(session)
      .exec();
  }

  private countOffer(session: ClientSession, url: string): Promise<number> {
    return this.offerModel
      .countDocuments(exactReferences(OFFER_MEDIA_REFERENCE_FIELDS, url))
      .session(session)
      .exec();
  }

  private countBrand(session: ClientSession, url: string): Promise<number> {
    return this.brandModel
      .countDocuments(exactReferences(BRAND_MEDIA_REFERENCE_FIELDS, url))
      .session(session)
      .exec();
  }

  /** The one delete claim both entry points send. */
  private async claim(
    session: ClientSession,
    spec: PolicyMediaDeleteClaimSpec,
  ): Promise<PolicyMediaRegistryRow | null> {
    const claimed = await this.registryModel
      .findOneAndUpdate(
        {
          _id: spec.id,
          url_hash: spec.urlHash,
          url: spec.url,
          revision: spec.revision,
          $or: [
            { state: 'active' },
            {
              state: 'deleting',
              $or: [
                { delete_token: { $exists: false } },
                { delete_lease_expires_at: { $exists: false } },
                { delete_lease_expires_at: { $lte: spec.now } },
              ],
            },
          ],
        },
        {
          $set: {
            state: 'deleting',
            delete_token: spec.deleteToken,
            delete_lease_expires_at: spec.deleteLeaseExpiresAt,
            deleting_at: spec.now,
          },
          $unset: { deleted_at: 1, last_error: 1, last_failure_at: 1 },
          $inc: { revision: 1 },
        },
        { returnDocument: 'after', session },
      )
      .lean();
    return claimed ? plainRow(claimed) : null;
  }

  /** The one finalize both entry points send. */
  private async finalize(
    session: ClientSession | undefined,
    url: string,
    urlHash: string,
    deleteToken: string,
    deletedAt: Date,
  ): Promise<boolean> {
    const completed = await this.registryModel
      .findOneAndUpdate(
        {
          url_hash: urlHash,
          url,
          state: 'deleting',
          delete_token: deleteToken,
        },
        {
          $set: { state: 'deleted', deleted_at: deletedAt },
          $unset: {
            delete_token: 1,
            delete_lease_expires_at: 1,
            last_error: 1,
            last_failure_at: 1,
          },
          $inc: { revision: 1 },
        },
        { returnDocument: 'after', ...(session ? { session } : {}) },
      )
      .lean();
    return Boolean(completed);
  }

  /** The one failure mark both entry points send. */
  private async fail(
    session: ClientSession | undefined,
    url: string,
    urlHash: string,
    deleteToken: string,
    lastError: string,
    failedAt: Date,
  ): Promise<boolean> {
    const failed = await this.registryModel
      .findOneAndUpdate(
        {
          url_hash: urlHash,
          url,
          state: 'deleting',
          delete_token: deleteToken,
        },
        {
          $set: {
            state: 'deleting',
            last_error: lastError,
            last_failure_at: failedAt,
          },
          $unset: { delete_token: 1, delete_lease_expires_at: 1 },
          $inc: { revision: 1 },
        },
        { returnDocument: 'after', ...(session ? { session } : {}) },
      )
      .lean();
    return Boolean(failed);
  }
}

export const POLICY_MEDIA_ASSET_REGISTRY_PORT_PROVIDER: Provider = {
  provide: PolicyMediaAssetRegistryPort,
  useExisting: MongoPolicyMediaAssetRegistryAdapter,
};

export const POLICY_MEDIA_REGISTRY_CALLER_SESSION_PROVIDER: Provider = {
  provide: PolicyMediaRegistryCallerSession,
  useExisting: MongoPolicyMediaAssetRegistryAdapter,
};
