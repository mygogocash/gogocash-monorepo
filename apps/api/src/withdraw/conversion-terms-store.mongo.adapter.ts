import type { Model } from 'mongoose';

import { Offer } from 'src/offer/schemas/offer.schema';

import { CONVERSION_CAP_IDENTITY_FIELDS } from './conversion-offer-identity.util';
import {
  ConversionTermsStorePort,
  type FeeStructureRow,
  type MemberRateOfferRow,
  type StoredConversionAddress,
  type TermsStampRow,
  type TermsStampSnapshot,
  type UpsizeStampRow,
  type UpsizeStampSnapshot,
} from './conversion-terms-store.port';
import { PURCHASE_TERMS_SNAPSHOT_FIELDS } from './purchase-terms-snapshot';
import { Conversion } from './schemas/conversion.schema';
import { FeeRate } from './schemas/feeRate.schema';
import { UPSIZE_SNAPSHOT_FIELDS } from './upsize-max-cap';

/**
 * #6405 Part 34a, PR B: the six calls of the two stamps, moved here call for
 * call from `upsize-max-cap-snapshot.ts` (U1, U2) and
 * `purchase-terms-snapshot.ts` (P1 to P4). Each sends the command main sent:
 * the same filter and projection keys in the same order, the same `$set`, no
 * options object and no session, then `.lean()`. Not a Nest provider: the
 * ingest adapter builds it from the models it holds. Without a FeeRate model
 * the Fee Structure read sends nothing and answers undefined, as
 * `feeRateModel?.findOne()` did. A store error rejects unchanged.
 */
export class MongoConversionTermsStoreAdapter extends ConversionTermsStorePort {
  constructor(
    private readonly conversionModel: Model<Conversion>,
    private readonly offerModel: Model<Offer>,
    private readonly feeRateModel?: Model<FeeRate> | null,
  ) {
    super();
  }

  async readUpsizeRow(
    address: StoredConversionAddress,
  ): Promise<UpsizeStampRow | null> {
    return (await this.conversionModel
      .findOne(address as never, {
        _id: 1,
        ...Object.fromEntries(
          [...CONVERSION_CAP_IDENTITY_FIELDS, ...UPSIZE_SNAPSHOT_FIELDS].map(
            (field) => [field, 1 as const],
          ),
        ),
      })
      .lean()) as UpsizeStampRow | null;
  }

  async stampUpsizeOnce(
    id: unknown,
    snapshot: UpsizeStampSnapshot,
  ): Promise<boolean> {
    const result = (await this.conversionModel.updateOne(
      { _id: id, upsize_window_matched: { $exists: false } } as never,
      { $set: snapshot },
    )) as { modifiedCount?: number } | null;
    return (result?.modifiedCount ?? 0) > 0;
  }

  async readTermsRow(
    address: StoredConversionAddress,
  ): Promise<TermsStampRow | null> {
    return (await this.conversionModel
      .findOne(address as never, {
        _id: 1,
        createdAt: 1,
        offer_name: 1,
        quest_synthetic_reward: 1,
        catalog_currency: 1,
        catalog_policy_version: 1,
        original_currency: 1,
        currency: 1,
        ...Object.fromEntries(
          [
            ...CONVERSION_CAP_IDENTITY_FIELDS,
            ...PURCHASE_TERMS_SNAPSHOT_FIELDS,
          ].map((field) => [field, 1 as const]),
        ),
      })
      .lean()) as TermsStampRow | null;
  }

  async feeStructure(): Promise<FeeStructureRow | null | undefined> {
    if (!this.feeRateModel) return undefined;
    return this.feeRateModel.findOne().lean<FeeStructureRow | null>();
  }

  async memberRateRows(offerId: number): Promise<MemberRateOfferRow[]> {
    return (await this.offerModel
      .find(
        { offer_id: offerId },
        { offer_id: 1, source: 1, commission_store: 1 },
      )
      .lean()) as MemberRateOfferRow[];
  }

  async stampTermsOnce(
    id: unknown,
    snapshot: TermsStampSnapshot,
  ): Promise<boolean> {
    const result = (await this.conversionModel.updateOne(
      { _id: id, terms_fee_percent: { $exists: false } } as never,
      { $set: snapshot },
    )) as { modifiedCount?: number } | null;
    return (result?.modifiedCount ?? 0) > 0;
  }
}
