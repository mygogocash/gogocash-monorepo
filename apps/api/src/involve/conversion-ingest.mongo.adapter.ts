import { Injectable, type Provider } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { type Model, Types } from 'mongoose';

import { Offer } from 'src/offer/schemas/offer.schema';

import {
  type CatalogueIdentity,
  type CatalogueMerchant,
  ConversionIngestPort,
  type FirstMint,
  type MintIdentity,
  type MintNetwork,
} from './conversion-ingest.port';
import { Deeplink, XTRA_CLICK_SOURCE } from './schemas/deeplink.schema';

type StoredRow = Record<string, unknown>;

/** The listed fields a row has. A field it lacks stays absent, and one stored as null stays null. */
function present<K extends string>(
  row: StoredRow,
  fields: readonly K[],
): Partial<Record<K, unknown>> {
  const copy: Partial<Record<K, unknown>> = {};
  for (const field of fields) {
    if (field in row) copy[field] = row[field];
  }
  return copy;
}

/**
 * Which `deeplinks.source` values count as a mint for a network. `source` is
 * matched as "'involve', missing or the Xtra click source" for Involve: links
 * minted before the `source` field existed (c6524b0d, 13 Jul 2026) have no
 * `source` key at all, and a plain equality does not match a missing field.
 * #3111: an Impact mint writes a `source: 'impact'` receipt, so Impact counts
 * like Optimise and AccessTrade. A fresh filter on every call, because
 * Mongoose changes the object it is given.
 */
function mintSourceFilter(network: MintNetwork): Record<string, unknown> {
  if (network === 'involve') {
    return {
      $or: [
        { source: 'involve' },
        { source: { $exists: false } },
        { source: XTRA_CLICK_SOURCE },
      ],
    };
  }
  return { source: network };
}

/**
 * `ConversionIngestPort` on MongoDB (#6466 Part 4). The commands are the ones
 * `ConversionIngestService` sent before the move, call for call: the same
 * filters in the same key order, the same selections, the one sort, `lean`
 * on every read, `exists` where the service used it, no `.exec()`, no
 * `maxTimeMS` and no `hint`. The links read is an unindexed lookup on the
 * postback path, as it was (see `hasIssuedMint` in the service). The member
 * id becomes an ObjectId here, where the service made it, so text that is
 * not one throws before any command. A store error reaches the caller as it
 * came.
 */
@Injectable()
export class MongoConversionIngestAdapter extends ConversionIngestPort {
  constructor(
    @InjectModel(Offer.name) private readonly offerModel: Model<Offer>,
    @InjectModel(Deeplink.name)
    private readonly deeplinkModel: Model<Deeplink>,
  ) {
    super();
  }

  async involveOfferMerchant(
    offerId: number,
  ): Promise<CatalogueMerchant | null> {
    const row = await this.offerModel
      .findOne({ offer_id: offerId, source: 'involve' })
      .select('merchant_id')
      .lean<StoredRow | null>();
    return row ? (present(row, ['merchant_id']) as CatalogueMerchant) : null;
  }

  async relinkedInvolveOfferMerchant(
    partnerId: number,
  ): Promise<CatalogueMerchant | null> {
    const row = await this.offerModel
      .findOne({
        source: 'involve',
        $or: [
          { provider_offer_id: partnerId },
          { provider_merchant_id: partnerId },
        ],
      })
      .select('merchant_id')
      .lean<StoredRow | null>();
    return row ? (present(row, ['merchant_id']) as CatalogueMerchant) : null;
  }

  async legacyOfferMerchant(
    offerId: number,
  ): Promise<CatalogueMerchant | null> {
    const row = await this.offerModel
      .findOne({ offer_id: offerId, source: { $exists: false } })
      .select('merchant_id')
      .lean<StoredRow | null>();
    return row ? (present(row, ['merchant_id']) as CatalogueMerchant) : null;
  }

  async hasManualProviderBinding(
    providerOfferId: number,
    providerMerchantId: number | null,
  ): Promise<boolean> {
    const binding = await this.offerModel
      .findOne({
        source: 'manual',
        provider_offer_id: providerOfferId,
        ...(providerMerchantId !== null
          ? { provider_merchant_id: providerMerchantId }
          : {}),
      })
      .select('_id')
      .lean();
    return binding !== null;
  }

  async relinkedInvolveCatalogueIdentity(
    partnerId: number,
  ): Promise<CatalogueIdentity | null> {
    const row = await this.offerModel
      .findOne({
        source: { $in: ['involve', null] },
        $or: [
          { provider_offer_id: partnerId },
          { provider_merchant_id: partnerId },
        ],
      })
      .select('offer_id merchant_id')
      .lean<StoredRow | null>();
    return row
      ? (present(row, ['offer_id', 'merchant_id']) as CatalogueIdentity)
      : null;
  }

  async hasMint(
    memberId: string,
    network: MintNetwork,
    identity: MintIdentity,
  ): Promise<boolean> {
    const found = await this.deeplinkModel.exists({
      ...mintSourceFilter(network),
      user_id: new Types.ObjectId(memberId),
      offer_id: identity.offer_id,
      merchant_id: identity.merchant_id,
    });
    return found !== null;
  }

  async firstMint(
    memberId: string,
    network: MintNetwork,
    identity: MintIdentity,
  ): Promise<FirstMint | null> {
    const row = await this.deeplinkModel
      .findOne({
        ...mintSourceFilter(network),
        user_id: new Types.ObjectId(memberId),
        offer_id: identity.offer_id,
        merchant_id: identity.merchant_id,
      })
      .sort({ createdAt: 1 })
      .select('createdAt')
      .lean<StoredRow | null>();
    return row ? (present(row, ['createdAt']) as FirstMint) : null;
  }

  async mintIds(
    memberId: string,
    network: MintNetwork,
    identities: readonly MintIdentity[],
  ): Promise<string[]> {
    const links = await this.deeplinkModel
      .find({
        ...mintSourceFilter(network),
        user_id: new Types.ObjectId(memberId),
        $and: [
          {
            $or: identities.map((identity) => ({
              offer_id: identity.offer_id,
              merchant_id: identity.merchant_id,
            })),
          },
        ],
      })
      .select('_id')
      .lean<StoredRow[]>();
    return links.map((link) => String(link._id));
  }
}

/** The conversion ingest's port, on MongoDB, for the involve module. */
export const CONVERSION_INGEST_PORT_PROVIDER: Provider = {
  provide: ConversionIngestPort,
  useClass: MongoConversionIngestAdapter,
};
