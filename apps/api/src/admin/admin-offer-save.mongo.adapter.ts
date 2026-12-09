import { Injectable, Optional, type Provider } from '@nestjs/common';
import { getModelToken, InjectModel } from '@nestjs/mongoose';
import { Types, type Model } from 'mongoose';

import { mongoSetUpdate } from 'src/common/mongo-query';
import { resolveDataStoreConfig } from 'src/config/data-store.config';
import { POSTGRES_POOL } from 'src/data-access/data-access.module';
import type { PgPoolConnection } from 'src/data-access/postgres/pg-sql';
import { POSTGRES_POOL_MISSING_MESSAGE } from 'src/data-access/transaction.mongo.adapter';
import {
  duplicateIn,
  isMongoDuplicateKey,
  mongoSessionOf,
} from 'src/data-access/transaction.mongo.adapter';
import type { TransactionToken } from 'src/data-access/transaction.port';
import { Offer } from 'src/offer/schemas/offer.schema';
import { BrandTermsVersion } from 'src/withdraw/schemas/brand-terms-version.schema';

import { OFFER_PROGRAMME_AUDIT_FIELDS } from './activity/offer-programme-activity';
import {
  AdminOfferSavePort,
  type OfferTermsVersionRecord,
  type PartnerCurrencyAccept,
  type ProgrammeEdit,
  type ProgrammeRow,
} from './admin-offer-save.port';
import { PostgresAdminOfferSaveAdapter } from './admin-offer-save.postgres.adapter';
import { writePartnerCurrencyAccept } from './offer-partner-currency-accept';

/** `checkCashbackAnswerForSave`'s field list. */
const GO_LIVE_SELECT =
  'status disabled extra_store partner_availability cashback_allowed countries countries_iso commission_store product_type source tracking_link';
/** `checkMemberRateCeilingForSave`'s field list. */
const MEMBER_RATES_SELECT =
  'source offer_id commission_store commissions product_type upsize_special_commission upsize_product_types';

/**
 * A document as a plain row: its `toObject()` with the options given (the
 * row of a stand-in that is plain already stays as it is).
 */
function rowOf(
  found: unknown,
  options?: { minimize: boolean },
): ProgrammeRow | null {
  if (!found) return null;
  const document = found as {
    toObject?: (options?: { minimize: boolean }) => unknown;
  };
  if (typeof document.toObject !== 'function') return found as ProgrammeRow;
  return (
    options ? document.toObject(options) : document.toObject()
  ) as ProgrammeRow;
}

/**
 * A write's failure: inside a run a duplicate key ends the run as
 * `DuplicateKeyError` and spoils its token (#6557); everything else, and any
 * failure outside a run, leaves as the store threw it, as it did before.
 */
function writeFailure(error: unknown, tx: TransactionToken | null): unknown {
  return tx && isMongoDuplicateKey(error) ? duplicateIn(tx, error) : error;
}

/**
 * `AdminOfferSavePort` on MongoDB (#6402 Part 43): the reads and writes of
 * `offers` and `brand_terms_versions` that the offer save methods of
 * `AdminService` made. Each method sends the call the service sent before
 * the move, call for call (main's methods in `admin.service.ts`):
 * - `programmeForMarkets`: `findById(id)` with the admin's text, lean,
 *   `.exec()` (`updateOffer`'s market check);
 * - `programmeSource`, `programmeCaps`, `programmeUpsizeCap`,
 *   `programmeShopNowFields`, `programmeGoLiveFields` and
 *   `programmeMemberRates`: `findById(ObjectId)`, the check's field list,
 *   lean, `.exec()` (`updateOffer`'s AccessTrade check,
 *   `withCheckedCapCurrency`, `withCheckedUpsizeMaxCapCurrency`,
 *   `withCheckedShopNowUrl`, `checkCashbackAnswerForSave`,
 *   `checkMemberRateCeilingForSave`);
 * - `programmeToAccept`: `findById(ObjectId)`, lean, `.exec()`
 *   (`acceptOfferPartnerCurrency`'s read);
 * - `programmeHistoryFields`: `findById(ObjectId)`, `.session(session)`
 *   only with a token, the history's field list, lean, `.exec()`
 *   (`offerProgrammeBefore`);
 * - `programmeToEdit`: `findById(ObjectId)`, hydrated, `.exec()`
 *   (`updateOfferLegacy`'s and `updateOfferWithIntegrity`'s read);
 * - `programmeInRun`: `findById(ObjectId).session(session).lean()`, awaited
 *   as the query it is (the images' cleanup read in the write's run);
 * - `programmeCategories`: `findById(ObjectId).session(session)
 *   .select('categories').lean()`, awaited as the query it is (the raw
 *   category of the policy category assignment, in both branches);
 * - `committedProgramme`: `findById(ObjectId).read('primary')`, hydrated,
 *   `.exec()` (the durable image write's committed owner);
 * - `editProgramme`: `findByIdAndUpdate(ObjectId, { $set[, $unset:
 *   { policy_category_id: 1 }] }, { returnDocument: 'after'[, session] })`,
 *   hydrated, `.exec()` (the legacy write, and the integrity write in its
 *   run);
 * - `acceptPartnerCurrency`: `writePartnerCurrencyAccept` on this model
 *   (`offer-partner-currency-accept.ts`), with the session only with a
 *   token;
 * - `addOfferTermsVersion`: `create([record], { session })` with a token,
 *   `create([record])` without one (`recordOfferTermsVersion`).
 *
 * An id goes to Mongoose as main sent it: the admin's text for the market
 * check, an ObjectId built from the 24 hex characters everywhere else (main
 * built it with `requireObjectId`). Mongoose casts the rest and adds
 * `updatedAt` to each programme write, as it did. Rows keep their BSON
 * values. A lean row leaves as the store answered it. A document leaves as
 * `toObject()`: the edit read with `{ minimize: false }`, so an empty object
 * the save writes back reads as the document read it; the write's answer
 * and the committed owner with the schema's own options, which are what
 * their JSON was. The terms history model stays optional, as it was on the
 * service: without it a terms version is not written and nothing is read.
 * Nothing else is caught; each method is `async`, so a call that cannot
 * even be built rejects.
 */
@Injectable()
export class MongoAdminOfferSaveAdapter extends AdminOfferSavePort {
  constructor(
    @InjectModel(Offer.name) private readonly offerModel: Model<Offer>,
    // #3106: the brand-terms history. Optional, as it was on the service;
    // AdminModule registers it.
    @Optional()
    @InjectModel(BrandTermsVersion.name)
    private readonly termsModel?: Model<BrandTermsVersion>,
  ) {
    super();
  }

  async programmeForMarkets(id: string): Promise<ProgrammeRow | null> {
    const row = await this.offerModel.findById(id).lean().exec();
    return row as unknown as ProgrammeRow | null;
  }

  async programmeSource(offerId: string): Promise<ProgrammeRow | null> {
    const row = await this.offerModel
      .findById(new Types.ObjectId(offerId))
      .select('source')
      .lean()
      .exec();
    return row as unknown as ProgrammeRow | null;
  }

  async programmeCaps(offerId: string): Promise<ProgrammeRow | null> {
    const row = await this.offerModel
      .findById(new Types.ObjectId(offerId))
      .select('currency cap_currency max_cap upsize_max_cap')
      .lean()
      .exec();
    return row as unknown as ProgrammeRow | null;
  }

  async programmeUpsizeCap(offerId: string): Promise<ProgrammeRow | null> {
    const row = await this.offerModel
      .findById(new Types.ObjectId(offerId))
      .select('upsize_max_cap currency')
      .lean()
      .exec();
    return row as unknown as ProgrammeRow | null;
  }

  async programmeToAccept(offerId: string): Promise<ProgrammeRow | null> {
    const row = await this.offerModel
      .findById(new Types.ObjectId(offerId))
      .lean()
      .exec();
    return row as unknown as ProgrammeRow | null;
  }

  async programmeHistoryFields(
    offerId: string,
    tx?: TransactionToken,
  ): Promise<ProgrammeRow | null> {
    const query = this.offerModel.findById(new Types.ObjectId(offerId));
    if (tx) query.session(mongoSessionOf(tx));
    const row = await query
      .select(
        [
          '_id',
          'brand_id',
          'offer_name',
          'offer_name_display',
          'currency',
          'countries',
          'countries_iso',
          ...OFFER_PROGRAMME_AUDIT_FIELDS,
        ].join(' '),
      )
      .lean()
      .exec();
    return row as unknown as ProgrammeRow | null;
  }

  async programmeShopNowFields(offerId: string): Promise<ProgrammeRow | null> {
    const row = await this.offerModel
      .findById(new Types.ObjectId(offerId))
      .select('source offer_id merchant_id tracking_link merchant_domains')
      .lean()
      .exec();
    return row as unknown as ProgrammeRow | null;
  }

  async programmeGoLiveFields(offerId: string): Promise<ProgrammeRow | null> {
    const row = await this.offerModel
      .findById(new Types.ObjectId(offerId))
      .select(GO_LIVE_SELECT)
      .lean()
      .exec();
    return row as unknown as ProgrammeRow | null;
  }

  async programmeMemberRates(offerId: string): Promise<ProgrammeRow | null> {
    const row = await this.offerModel
      .findById(new Types.ObjectId(offerId))
      .select(MEMBER_RATES_SELECT)
      .lean()
      .exec();
    return row as unknown as ProgrammeRow | null;
  }

  async programmeToEdit(offerId: string): Promise<ProgrammeRow | null> {
    const document = await this.offerModel
      .findById(new Types.ObjectId(offerId))
      .exec();
    return rowOf(document, { minimize: false });
  }

  async programmeInRun(
    offerId: string,
    tx: TransactionToken,
  ): Promise<ProgrammeRow | null> {
    const row = await this.offerModel
      .findById(new Types.ObjectId(offerId))
      .session(mongoSessionOf(tx))
      .lean();
    return row as unknown as ProgrammeRow | null;
  }

  async programmeCategories(
    offerId: string,
    tx: TransactionToken,
  ): Promise<ProgrammeRow | null> {
    const row = await this.offerModel
      .findById(new Types.ObjectId(offerId))
      .session(mongoSessionOf(tx))
      .select('categories')
      .lean();
    return row as unknown as ProgrammeRow | null;
  }

  async committedProgramme(offerId: string): Promise<ProgrammeRow | null> {
    const document = await this.offerModel
      .findById(new Types.ObjectId(offerId))
      .read('primary')
      .exec();
    return rowOf(document);
  }

  async editProgramme(
    offerId: string,
    edit: ProgrammeEdit,
    tx: TransactionToken | null,
  ): Promise<ProgrammeRow | null> {
    const update = mongoSetUpdate({ ...edit.set }) as Record<string, unknown>;
    if (edit.unsetPolicyCategory === true) {
      update.$unset = { policy_category_id: 1 };
    }
    try {
      const written = await this.offerModel
        .findByIdAndUpdate(new Types.ObjectId(offerId), update, {
          returnDocument: 'after',
          ...(tx ? { session: mongoSessionOf(tx) } : {}),
        })
        .exec();
      return rowOf(written);
    } catch (error) {
      throw writeFailure(error, tx);
    }
  }

  async acceptPartnerCurrency(
    accept: PartnerCurrencyAccept,
    tx: TransactionToken | null,
  ): Promise<ProgrammeRow> {
    try {
      const after = await writePartnerCurrencyAccept(
        this.offerModel as never,
        {
          programId: new Types.ObjectId(accept.programId),
          storedCurrency: accept.storedCurrency,
          storedCaps: {
            max_cap: accept.storedCaps.max_cap,
            upsize_max_cap: accept.storedCaps.upsize_max_cap,
          },
          held: accept.held,
          write: accept.write,
        },
        tx ? mongoSessionOf(tx) : undefined,
      );
      return after as ProgrammeRow;
    } catch (error) {
      throw writeFailure(error, tx);
    }
  }

  async addOfferTermsVersion(
    record: OfferTermsVersionRecord,
    tx: TransactionToken | null,
  ): Promise<void> {
    if (!this.termsModel) return;
    try {
      if (tx) {
        await this.termsModel.create([record], {
          session: mongoSessionOf(tx),
        });
        return;
      }
      await this.termsModel.create([record]);
    } catch (error) {
      throw writeFailure(error, tx);
    }
  }
}

export const ADMIN_OFFER_SAVE_PORT_PROVIDER: Provider = {
  provide: AdminOfferSavePort,
  inject: [
    { token: POSTGRES_POOL, optional: true },
    { token: getModelToken(Offer.name), optional: true },
    { token: getModelToken(BrandTermsVersion.name), optional: true },
  ],
  useFactory: (
    pgPool?: PgPoolConnection,
    offerModel?: Model<Offer>,
    termsModel?: Model<BrandTermsVersion>,
  ): AdminOfferSavePort => {
    if (resolveDataStoreConfig(process.env).store === 'postgres') {
      if (!pgPool) throw new Error(POSTGRES_POOL_MISSING_MESSAGE);
      return new PostgresAdminOfferSaveAdapter(pgPool);
    }
    return new MongoAdminOfferSaveAdapter(
      offerModel as Model<Offer>,
      termsModel,
    );
  },
};
