import { Injectable, Optional, type Provider } from '@nestjs/common';
import { getModelToken, InjectModel } from '@nestjs/mongoose';
import { type ClientSession, type Model, Types } from 'mongoose';
import type { Pool } from 'pg';

import {
  ORDER_NUMBER_KEY_FIELDS,
  orderCompensationKeysFilter,
} from 'src/admin/rewards/compensation-order';
import { WalletAdjustment } from 'src/admin/wallets/schemas/wallet-adjustment.schema';
import {
  approvedConversionStatusMongoMatch,
  RELEASABLE_QUARANTINE_REASONS,
} from 'src/common/conversion-status';
import { resolveDataStoreConfig } from 'src/config/data-store.config';
import { POSTGRES_POOL } from 'src/data-access/data-access.module';
import {
  mongoSessionOf,
  POSTGRES_POOL_MISSING_MESSAGE,
} from 'src/data-access/transaction.mongo.adapter';
import type { TransactionToken } from 'src/data-access/transaction.port';
import {
  GototrackActivationEvent,
  MANUAL_OFFER_ACTIVATION_SOURCE,
} from 'src/gototrack/schemas/gototrack-activation-event.schema';
import { Offer } from 'src/offer/schemas/offer.schema';
import { User } from 'src/user/schemas/user.schema';
import {
  type CashbackLockStage,
  lockConfirmedCashbackAndLog,
} from 'src/withdraw/cashback-lock';
import { MongoConversionTermsStoreAdapter } from 'src/withdraw/conversion-terms-store.mongo.adapter';
import {
  applyPartnerReversal,
  type PartnerReversalVerdict,
} from 'src/withdraw/partner-reversal-line';
import {
  type PurchaseTermsOutcome,
  stampPurchaseTermsSnapshot,
} from 'src/withdraw/purchase-terms-snapshot';
import { BrandTermsVersion } from 'src/withdraw/schemas/brand-terms-version.schema';
import { Conversion } from 'src/withdraw/schemas/conversion.schema';
import { FeeRate } from 'src/withdraw/schemas/feeRate.schema';
import {
  stampUpsizeMaxCapSnapshot,
  type UpsizeSnapshotOutcome,
} from 'src/withdraw/upsize-max-cap-snapshot';

import { CLAIM_ATTACH_RAW_FIELDS } from './claim-attach-unattributed';
import {
  type CashbackLockLogger,
  type CatalogueIdentity,
  type CatalogueMerchant,
  ConversionIngestPort,
  type FirstMint,
  type HoldKeepNoteWrite,
  type HoldKeepWrite,
  type MintIdentity,
  type MintNetwork,
  type OrderCompensation,
  type PartnerReversalNotice,
  type ProviderShopOutcome,
  RELEASE_RECORD_FIELDS,
  type ReleaseRefusalStamp,
  type StoredActivationRow,
  type StoredConversionRow,
} from './conversion-ingest.port';
import {
  HOLD_KEEP_FIELD,
  type HoldKeepNoteChange,
  type HoldKeepRecord,
  NOT_KEPT_FILTER,
} from './hold-keep-record';
import { HOLD_RELEASE_FIELD } from './hold-release-receipt';
import { providerShopFieldsOf } from './involve-shopee-shop';
import { PostgresConversionIngestAdapter } from './conversion-ingest.postgres.adapter';
import {
  CAP_CURRENCY_HOLD_FIELD,
  PROGRAMME_HOLD_FIELD,
  QUARANTINE_STATUS,
} from './postback-attribution';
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
 * What the postback's trust checks read of a stored row: the status and flag
 * reason, the member and tag, the release receipt and the keep record, the
 * programme and cap-currency hold times, the members of `raw` the holds read,
 * and the order fields the order-number key builder reads (#3114 round 3).
 * The lists are the ones the hold code owns, so the selection and the readers
 * cannot drift apart.
 */
const POSTBACK_PREDECESSOR_SELECTION = `conversion_status flag_reason user_id aff_sub1 ${HOLD_RELEASE_FIELD} ${HOLD_KEEP_FIELD} raw.hold_kept_at ${PROGRAMME_HOLD_FIELD} ${CAP_CURRENCY_HOLD_FIELD} ${RELEASE_RECORD_FIELDS.map((field) => `raw.${field}`).join(' ')} raw.compensation_adjustment_id raw.compensated_at ${ORDER_NUMBER_KEY_FIELDS.join(' ')}`;

/** What a manual-offer order's stored attribution reads: the member and tag, the activation, and the catalogue policy the order was stored under. */
const MANUAL_ATTRIBUTION_SELECTION =
  'offer_id merchant_id user_id aff_sub1 activation_event_id attribution_source catalog_offer_id catalog_offer_source catalog_max_cap catalog_currency catalog_policy_version';

/** What a claim-attach reads of a stored row: who it is attributed to, and the forensic copy of the attach on `raw`. */
const CLAIM_ATTACH_SELECTION = `attribution_source user_id ${CLAIM_ATTACH_RAW_FIELDS.map((field) => `raw.${field}`).join(' ')}`;

/**
 * `ConversionIngestPort` on MongoDB (#6466 Parts 4 to 7). The commands are the ones
 * `ConversionIngestService` sent before the move, call for call: the same
 * filters in the same key order, the same selections, the one sort, `lean`
 * on every read, `exists` where the service used it, no `.exec()` on those
 * reads, no `maxTimeMS` and no `hint`. The links read is an unindexed lookup on the
 * postback path, as it was (see `hasIssuedMint` in the service). The member
 * id becomes an ObjectId here, where the service made it, so text that is
 * not one throws before any command. A store error reaches the caller as it
 * came.
 *
 * The conversion reads (Part 5) are the same: `lean` on every one, `.exec()`
 * on the pinned-rate read alone, no sort, no `maxTimeMS`, no `hint`, and the
 * stored row handed back as the read gave it. The conversion id goes to the
 * store as the caller held it, never cast here, so a numeric text still reads
 * as the number Mongoose casts it to and a text that is no number rejects, as
 * it did in the service. The count is `countDocuments`, which the driver sends
 * as an `aggregate`.
 *
 * The stamps (Part 6) are the four `updateOne` calls the service sent: the
 * same filters in the same key order, the same `$set`, no options, and no
 * `.exec()`; the answer is not read, as the service did not read it. Each
 * filter is built fresh on every call, because Mongoose changes the object it
 * is given. The model's timestamps add `updatedAt` to each `$set`, as they did.
 * The release refusal still has no guard but the conversion id (#6466 Plan:
 * kept as found, not fixed in a move).
 *
 * The activation and compensation reads (Part 7) are the three `findOne`s the
 * service sent: the same filters in the same key order, the compensation's
 * oldest-first sort and its `_id createdAt` selection, `lean` on each, no
 * `.exec()`, no `maxTimeMS` and no `hint`. The compensation filter is the
 * rewards module's own `orderCompensationKeysFilter`, as it was. The
 * activation id and the compensation's member id become ObjectIds here, where
 * the service made them, so text that is not one throws before any command.
 * The time a receipt is judged at comes in from the service, which reads the
 * clock where it did. An activation comes back as the read gave it; a
 * compensation comes back as its id's text and its stored creation time.
 *
 * The helper-wrapped writes (Part 9) call the withdraw/ rules unchanged, with
 * the models the service handed them and in the same shape: the Conversion and Offer models, the Fee Structure, the
 * brand-terms history and the line store each `?? null` when this adapter was
 * built without it, the User model always, and never a session (the forms in
 * the write fence's transaction stay in the service until #6466 Part 11). So
 * each rule sends the commands it sent from the service, call for call, and
 * logs through the logger or the warning the service passes in. The legacy
 * upsert is the service's one `findOneAndUpdate`: the same filter, the payload
 * as the update (Mongoose wraps it in a `$set`, adds the timestamps and, on an
 * insert, the schema defaults), `upsert: true` and `returnDocument: 'after'`,
 * no `.exec()`, and the answer not read; no duplicate key is caught.
 *
 * The Keep writes (Part 10) are the service's two `updateOne` calls: the same
 * filters in the same key order, the same `$set`, no `.exec()`, and the
 * answer read as the service read it (`matchedCount === 1`). The options are
 * the token's session, else the caller's idle session, else none (`{}`), as
 * the service sent its own session or none. The token is read before
 * anything else, so a dead one throws before any command. The conversion id
 * goes to the store as the caller held it, as for the reads.
 */
@Injectable()
export class MongoConversionIngestAdapter extends ConversionIngestPort {
  constructor(
    @InjectModel(Offer.name) private readonly offerModel: Model<Offer>,
    @InjectModel(Deeplink.name)
    private readonly deeplinkModel: Model<Deeplink>,
    @InjectModel(Conversion.name)
    private readonly conversionModel: Model<Conversion>,
    @InjectModel(GototrackActivationEvent.name)
    private readonly activationEventModel: Model<GototrackActivationEvent>,
    @InjectModel(WalletAdjustment.name)
    private readonly walletAdjustmentModel: Model<WalletAdjustment>,
    // #6466 Part 9: the three models the helper-wrapped writes hand to the
    // withdraw/ rules, as the service handed them. Optional, after the five
    // the reads need, so a module or a spec that only reads builds the
    // adapter as before. The member collection follows a line's owner
    // through a merge; the service requires it, so a reversal judged here
    // without it throws (`applyPartnerReversal`).
    @Optional()
    @InjectModel(User.name)
    private readonly userModel?: Model<User>,
    @Optional()
    @InjectModel(FeeRate.name)
    private readonly feeRateModel?: Model<FeeRate>,
    @Optional()
    @InjectModel(BrandTermsVersion.name)
    private readonly brandTermsVersionModel?: Model<BrandTermsVersion>,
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

  async networkOrderRow(
    source: string,
    providerConversionId: string,
    candidateIds: readonly number[],
  ): Promise<StoredConversionRow | null> {
    return this.conversionModel
      .findOne({
        conversion_id: { $in: [...candidateIds] },
        source,
        provider_conversion_id: providerConversionId,
      } as never)
      .select('conversion_id')
      .lean<StoredConversionRow | null>();
  }

  async postbackPredecessor(
    conversionId: unknown,
    source: string,
    providerConversionId: string | null,
  ): Promise<StoredConversionRow | null> {
    return this.conversionModel
      .findOne({
        conversion_id: conversionId,
        source: source === 'involve' ? { $in: ['involve', null] } : source,
        ...(providerConversionId !== null
          ? { provider_conversion_id: providerConversionId }
          : {}),
      } as never)
      .select(POSTBACK_PREDECESSOR_SELECTION)
      .lean<StoredConversionRow | null>();
  }

  async pinnedFxRow(
    conversionId: unknown,
  ): Promise<StoredConversionRow | null> {
    return (await this.conversionModel
      .findOne({ conversion_id: conversionId } as never, {
        ingest_fx_rate: 1,
        original_currency: 1,
        ingest_fx_pending: 1,
        flagged: 1,
        flag_reason: 1,
        // #3106: the stored USD amounts, so a re-pull at the pinned rate keeps
        // what an earlier ingest stored (no re-pricing).
        payout: 1,
        sale_amount: 1,
        base_payout: 1,
        bonus_payout: 1,
      })
      .lean()
      .exec()) as StoredConversionRow | null;
  }

  async manualAttributionRow(
    conversionId: unknown,
  ): Promise<StoredConversionRow | null> {
    return this.conversionModel
      .findOne({
        conversion_id: conversionId,
        $or: [{ source: 'involve' }, { source: { $exists: false } }],
      } as never)
      .select(MANUAL_ATTRIBUTION_SELECTION)
      .lean<StoredConversionRow | null>();
  }

  async conversionRow(
    conversionId: unknown,
  ): Promise<StoredConversionRow | null> {
    return this.conversionModel
      .findOne({ conversion_id: conversionId } as never)
      .lean<StoredConversionRow | null>();
  }

  async involveConversionRow(
    conversionId: unknown,
  ): Promise<StoredConversionRow | null> {
    return this.conversionModel
      .findOne({
        conversion_id: conversionId,
        source: { $in: ['involve', null] },
      } as never)
      .lean<StoredConversionRow | null>();
  }

  async conversionRowCount(conversionId: unknown): Promise<number> {
    return this.conversionModel.countDocuments({
      conversion_id: conversionId,
    } as never);
  }

  async claimAttachRow(
    conversionId: unknown,
  ): Promise<StoredConversionRow | null> {
    return this.conversionModel
      .findOne({
        conversion_id: conversionId,
        source: { $in: ['involve', null] },
      } as never)
      .select(CLAIM_ATTACH_SELECTION)
      .lean<StoredConversionRow | null>();
  }

  async stampPartnerStatus(
    conversionId: unknown,
    network: string,
    word: string,
  ): Promise<void> {
    await this.conversionModel.updateOne(
      {
        conversion_id: conversionId,
        source: network === 'involve' ? { $in: ['involve', null] } : network,
        conversion_status: { $ne: QUARANTINE_STATUS },
        partner_status: { $ne: word },
      } as never,
      { $set: { partner_status: word } },
    );
  }

  async stampPartnerPaidTime(conversionId: unknown, at: Date): Promise<void> {
    await this.conversionModel.updateOne(
      {
        conversion_id: conversionId,
        source: { $in: ['involve', null] },
        conversion_status: { $ne: QUARANTINE_STATUS },
        partner_paid_at: null,
      } as never,
      { $set: { partner_paid_at: at } },
    );
  }

  async stampApprovedTime(
    conversionId: unknown,
    network: string,
    at: Date,
    createdFrom: Date | null,
  ): Promise<void> {
    await this.conversionModel.updateOne(
      {
        conversion_id: conversionId,
        source: network === 'involve' ? { $in: ['involve', null] } : network,
        conversion_status: approvedConversionStatusMongoMatch(),
        partner_approved_at: null,
        ...(createdFrom ? { createdAt: { $gte: createdFrom } } : {}),
      } as never,
      { $set: { partner_approved_at: at } },
    );
  }

  async stampReleaseRefusal(
    conversionId: unknown,
    refusal: ReleaseRefusalStamp,
  ): Promise<void> {
    await this.conversionModel.updateOne(
      { conversion_id: conversionId } as never,
      {
        $set: {
          'raw.release_refused_at': refusal.at.toISOString(),
          'raw.release_refused_reason': refusal.reason,
          'raw.release_refused_by': refusal.by,
        },
      } as never,
    );
  }

  async orderCompensation(
    memberId: string,
    orderNumberKeys: readonly string[],
  ): Promise<OrderCompensation | null> {
    if (!this.walletAdjustmentModel) return null;
    const row = await this.walletAdjustmentModel
      .findOne(
        orderCompensationKeysFilter(
          new Types.ObjectId(memberId),
          orderNumberKeys,
        ) as never,
      )
      .sort({ createdAt: 1 })
      .select('_id createdAt')
      .lean<StoredRow | null>();
    return row
      ? { _id: String(row._id), ...present(row, ['createdAt']) }
      : null;
  }

  hasActivationEvents(): boolean {
    return Boolean(this.activationEventModel);
  }

  async ownedManualOfferActivation(
    activationId: string,
    memberId: string,
    providerOfferId: number,
    now: Date,
  ): Promise<StoredActivationRow | null> {
    if (!this.activationEventModel) return null;
    return this.activationEventModel
      .findOne({
        _id: new Types.ObjectId(activationId),
        user_id: memberId,
        source: MANUAL_OFFER_ACTIVATION_SOURCE,
        provider_offer_id: providerOfferId,
        expires_at: { $gt: now },
      })
      .lean<StoredActivationRow | null>();
  }

  async activationEvent(
    activationId: string,
  ): Promise<StoredActivationRow | null> {
    if (!this.activationEventModel) return null;
    return this.activationEventModel
      .findOne({ _id: new Types.ObjectId(activationId) })
      .lean<StoredActivationRow | null>();
  }

  async upsertLegacyConversion(
    conversionId: unknown,
    row: StoredConversionRow,
  ): Promise<void> {
    await this.conversionModel.findOneAndUpdate(
      { conversion_id: conversionId } as never,
      row as never,
      { upsert: true, returnDocument: 'after' },
    );
  }

  /**
   * #6405 Part 34a, PR B: the two stamps' conversion, Fee Structure and
   * member-rate calls, over the models this adapter holds. Without a FeeRate
   * model the terms stamp reads no Fee Structure, as before.
   */
  private termsStore(): MongoConversionTermsStoreAdapter {
    return new MongoConversionTermsStoreAdapter(
      this.conversionModel,
      this.offerModel,
      this.feeRateModel ?? null,
    );
  }

  async stampUpsizeSnapshot(
    conversion: StoredConversionRow,
    enforceFrom: Date | null,
  ): Promise<UpsizeSnapshotOutcome> {
    return stampUpsizeMaxCapSnapshot(
      {
        store: this.termsStore(),
        offerModel: this.offerModel as never,
        enforceFrom,
      },
      conversion,
    );
  }

  async stampPurchaseTerms(
    conversion: StoredConversionRow,
    firstStoredFrom: Date,
    warn: (message: string) => void,
  ): Promise<PurchaseTermsOutcome> {
    return stampPurchaseTermsSnapshot(
      {
        store: this.termsStore(),
        offerModel: this.offerModel as never,
        termsVersionModel: (this.brandTermsVersionModel ?? null) as never,
        warn,
      },
      conversion,
      { firstStoredFrom },
    );
  }

  /**
   * The Shopee shop stamp (#2835), sent here since #6398 Part 10a; it was the
   * one store call of `involve-shopee-shop.ts`, which keeps the parser. The
   * same `updateOne` as there: the conversion id, an Involve source (`null`
   * matches a missing one too) and a shop id that is null or missing, so a
   * re-read, a retry or a racing writer never changes or clears what was
   * written; a `$set` of the parsed fields; and `timestamps: false`, so
   * `updatedAt` stays and a stamp on a settled order cannot reopen the #3110
   * re-read windows. Nothing is read or written for a payload the parser
   * refuses or one with no conversion id. No session: it never ran in a
   * transaction. A store failure reaches the caller as it came.
   */
  async stampProviderShop(
    conversion: StoredConversionRow,
  ): Promise<ProviderShopOutcome> {
    const fields = providerShopFieldsOf(conversion);
    const conversionId = conversion.conversion_id;
    if (!fields || conversionId === undefined || conversionId === null) {
      return 'skipped';
    }
    const result = (await this.conversionModel.updateOne(
      {
        conversion_id: conversionId,
        source: { $in: ['involve', null] },
        provider_shop_id: null,
      } as never,
      { $set: fields },
      { timestamps: false },
    )) as { modifiedCount?: number } | null;
    return (result?.modifiedCount ?? 0) > 0 ? 'stamped' : 'already_set';
  }

  async lockConfirmedCashback(
    conversion: StoredConversionRow,
    stage: CashbackLockStage,
    logger: CashbackLockLogger,
    failClosed: boolean,
    tx?: TransactionToken | null,
  ): Promise<void> {
    await lockConfirmedCashbackAndLog(
      {
        conversionModel: this.conversionModel as never,
        feeRateModel: (this.feeRateModel ?? null) as never,
        ...(tx ? { session: mongoSessionOf(tx) } : {}),
      },
      conversion,
      stage,
      logger,
      { failClosed },
    );
  }

  async applyPartnerReversal(
    priced: StoredConversionRow,
    notice: PartnerReversalNotice,
    tx?: TransactionToken | null,
  ): Promise<PartnerReversalVerdict> {
    if (!this.userModel) {
      throw new Error(
        'MongoConversionIngestAdapter.applyPartnerReversal needs the User model: build the adapter with it (the ingest service requires it).',
      );
    }
    return applyPartnerReversal(
      {
        conversionModel: this.conversionModel as never,
        offerModel: this.offerModel as never,
        feeRateModel: (this.feeRateModel ?? null) as never,
        walletAdjustmentModel: (this.walletAdjustmentModel ?? null) as never,
        // #5862 X2: a line follows the order's owner through a merge.
        userModel: this.userModel as never,
        ...(tx ? { session: mongoSessionOf(tx) } : {}),
      },
      priced,
      notice,
    );
  }

  async recordHoldKeep(
    conversionId: unknown,
    keep: HoldKeepWrite,
    tx: TransactionToken | null,
    idleSession?: ClientSession,
  ): Promise<boolean> {
    const options = keepWriteOptions(tx, idleSession);
    const result = await this.conversionModel.updateOne(
      {
        ...openHoldFilter(conversionId),
        ...NOT_KEPT_FILTER,
      } as never,
      {
        $set: {
          [HOLD_KEEP_FIELD]: {
            at: keep.now,
            by: keep.keptBy,
            note: keep.note,
          } satisfies HoldKeepRecord,
          'raw.hold_kept_at': keep.now.toISOString(),
          'raw.hold_kept_by': keep.keptBy,
          'raw.hold_kept_note': keep.note,
        },
      } as never,
      options,
    );
    return result.matchedCount === 1;
  }

  async recordHoldKeepNote(
    conversionId: unknown,
    change: HoldKeepNoteWrite,
    tx: TransactionToken | null,
    idleSession?: ClientSession,
  ): Promise<boolean> {
    const options = keepWriteOptions(tx, idleSession);
    const noteChange: HoldKeepNoteChange = {
      note: change.note,
      by: change.by,
      at: change.now,
    };
    const openHold = openHoldFilter(conversionId);
    const write = change.legacy
      ? {
          filter: {
            ...openHold,
            [HOLD_KEEP_FIELD]: { $exists: false },
            'raw.hold_kept_at': { $exists: true },
          },
          update: {
            $set: {
              [HOLD_KEEP_FIELD]: {
                ...change.legacy,
                note_change: noteChange,
                version: 1,
              },
            },
          },
        }
      : {
          filter: {
            ...openHold,
            [HOLD_KEEP_FIELD]: { $type: 'object' },
            [`${HOLD_KEEP_FIELD}.version`]:
              change.version === 0 ? { $exists: false } : change.version,
          },
          update: {
            $set: {
              [`${HOLD_KEEP_FIELD}.note_change`]: noteChange,
              [`${HOLD_KEEP_FIELD}.version`]: change.version + 1,
            },
          },
        };
    const result = await this.conversionModel.updateOne(
      write.filter as never,
      write.update as never,
      options,
    );
    return result.matchedCount === 1;
  }
}

/**
 * The guard both Keep writes start from: the row is an open hold of
 * `conversionId` (held, a reason the reviewed release accepts, no release
 * receipt), in the service's key order. Built fresh on every call, because
 * Mongoose changes the object it is given.
 */
function openHoldFilter(conversionId: unknown): Record<string, unknown> {
  return {
    conversion_id: conversionId,
    conversion_status: QUARANTINE_STATUS,
    flag_reason: { $in: [...RELEASABLE_QUARANTINE_REASONS] },
    [HOLD_RELEASE_FIELD]: { $exists: false },
  };
}

/**
 * The options of a Keep write: the token's session (read first, so a dead
 * token throws before any command), else the caller's idle session, else
 * none.
 */
function keepWriteOptions(
  tx: TransactionToken | null,
  idleSession: ClientSession | undefined,
): { session?: ClientSession } {
  if (tx) return { session: mongoSessionOf(tx) };
  return idleSession ? { session: idleSession } : {};
}

/** The conversion ingest's port, switching between MongoDB and Postgres via DATA_STORE. */
export const CONVERSION_INGEST_PORT_PROVIDER: Provider = {
  provide: ConversionIngestPort,
  useFactory: (
    pool?: Pool | null,
    offerModel?: Model<Offer>,
    deeplinkModel?: Model<Deeplink>,
    conversionModel?: Model<Conversion>,
    activationEventModel?: Model<GototrackActivationEvent>,
    walletAdjustmentModel?: Model<WalletAdjustment>,
    userModel?: Model<User>,
    feeRateModel?: Model<FeeRate>,
    brandTermsVersionModel?: Model<BrandTermsVersion>,
  ): ConversionIngestPort => {
    if (resolveDataStoreConfig(process.env).store === 'postgres') {
      if (!pool) throw new Error(POSTGRES_POOL_MISSING_MESSAGE);
      return new PostgresConversionIngestAdapter(pool);
    }
    // Offer, Deeplink, and Conversion are required on every adapter instance;
    // existing hold/lock unit specs intentionally provide GototrackActivationEvent
    // and WalletAdjustment as `undefined` to disable activation/compensation reads.
    if (!offerModel || !deeplinkModel || !conversionModel) {
      throw new Error('Mongoose models are missing for ConversionIngestPort');
    }
    return new MongoConversionIngestAdapter(
      offerModel,
      deeplinkModel,
      conversionModel,
      activationEventModel as Model<GototrackActivationEvent>,
      walletAdjustmentModel as Model<WalletAdjustment>,
      userModel,
      feeRateModel,
      brandTermsVersionModel,
    );
  },
  inject: [
    { token: POSTGRES_POOL, optional: true },
    { token: getModelToken(Offer.name), optional: true },
    { token: getModelToken(Deeplink.name), optional: true },
    { token: getModelToken(Conversion.name), optional: true },
    { token: getModelToken(GototrackActivationEvent.name), optional: true },
    { token: getModelToken(WalletAdjustment.name), optional: true },
    { token: getModelToken(User.name), optional: true },
    { token: getModelToken(FeeRate.name), optional: true },
    { token: getModelToken(BrandTermsVersion.name), optional: true },
  ],
};
