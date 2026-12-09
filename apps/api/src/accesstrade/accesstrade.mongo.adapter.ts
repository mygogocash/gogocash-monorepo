import { type FactoryProvider, Injectable, Optional } from '@nestjs/common';
import { getModelToken, InjectModel } from '@nestjs/mongoose';
import { type Model, Types } from 'mongoose';
import type { Pool } from 'pg';

import { AffiliateCataloguePort } from 'src/affiliate/affiliate-catalogue.port';
import {
  reportHeldCapCurrencies,
  settleCapCurrency,
  type CapCurrencyPlan,
  type HeldCapCurrency,
} from 'src/affiliate/cap-currency-guard';
import {
  hideProgrammesMissingFromFeed,
  type CatalogueActivityWriter,
  type CatalogueActor,
} from 'src/affiliate/catalogue-visibility';
import { resolveDataStoreConfig } from 'src/config/data-store.config';
import { POSTGRES_POOL } from 'src/data-access/data-access.module';
import {
  isMongoDuplicateKey,
  POSTGRES_POOL_MISSING_MESSAGE,
} from 'src/data-access/transaction.mongo.adapter';
import { Deeplink } from 'src/involve/schemas/deeplink.schema';
import { ACTIVE_OFFER_FILTER } from 'src/offer/active-offer-filter';
import { manualFeeFlagPercent } from 'src/offer/program-fee-mode';
import { Offer } from 'src/offer/schemas/offer.schema';
import type { OpsAlertService } from 'src/ops-alert/ops-alert.service';
import { FeeRate } from 'src/withdraw/schemas/feeRate.schema';

import {
  AccesstradePort,
  type AccesstradeCachedLink,
  type AccesstradeDeeplinkIdentity,
  type AccesstradeDeeplinkInsert,
  type AccesstradeDeeplinkInsertResult,
  type AccesstradeOfferRow,
  type AccesstradeSyncUpdate,
} from './accesstrade.port';
import { PostgresAccesstradeAdapter } from './accesstrade.postgres.adapter';

/**
 * `AccesstradePort` on MongoDB (#6398 Part 4). The queries are the ones
 * `AccesstradeService` sent before the move. The AccessTrade HTTP calls stay
 * in the service. A store error is rethrown as the driver raised it, except
 * the fee percent, which already logs and fails closed. Duplicate-key errors
 * on deeplink insertion are returned as `{ result: 'duplicate' }` so
 * `AccesstradeService.createTrackingLink` can reuse the winning receipt
 * (#6709). The hide sweep and the cap-currency guard's writes go through the
 * injected catalogue port (#6398 Part 7a), which AccesstradeModule provides.
 */
@Injectable()
export class MongoAccesstradeAdapter extends AccesstradePort {
  constructor(
    @InjectModel(Offer.name) private readonly offerModel: Model<Offer>,
    @InjectModel(Deeplink.name) private readonly deeplinkModel: Model<Deeplink>,
    private readonly affiliateCatalogue: AffiliateCataloguePort,
    // #4969: Fee Structure's fee for the Manual fee flag. Optional only for
    // hand-built specs; accesstrade.module.spec asserts the model is registered.
    @Optional()
    @InjectModel(FeeRate.name)
    private readonly feeRateModel?: Model<FeeRate>,
  ) {
    super();
  }

  manualFeePercent(): Promise<number | undefined> {
    return manualFeeFlagPercent(this.feeRateModel);
  }

  async readManualFeeBefore(
    offerId: number,
    select: string,
  ): Promise<AccesstradeOfferRow | null> {
    const row = await this.offerModel
      .findOne({ source: 'accesstrade', offer_id: offerId, fee_mode: 'manual' })
      .select(select)
      .lean()
      .exec();
    if (!row) return null;
    return projectOffer(row as unknown as Record<string, unknown>, select);
  }

  async readOfferForSync(
    offerId: number,
    select: string,
  ): Promise<AccesstradeOfferRow | null> {
    const row = await this.offerModel
      .findOne({ source: 'accesstrade', offer_id: offerId })
      .select(select)
      .lean()
      .exec();
    if (!row) return null;
    return projectOffer(row as unknown as Record<string, unknown>, select);
  }

  async upsertProgramme(
    offerId: number,
    update: AccesstradeSyncUpdate,
    insert: boolean,
  ): Promise<{ inserted: boolean }> {
    const written = await this.offerModel.updateOne(
      { source: 'accesstrade', offer_id: offerId },
      update,
      { upsert: insert },
    );
    return { inserted: written?.upsertedId != null };
  }

  settleHeldCurrency(
    plan: CapCurrencyPlan,
    before: Record<string, unknown> | null,
    held: HeldCapCurrency[],
  ): Promise<Record<string, unknown>> {
    return settleCapCurrency(this.affiliateCatalogue, plan, before, held);
  }

  reportHeldCurrencies(
    activity: CatalogueActivityWriter | undefined,
    alerts: OpsAlertService | undefined,
    input: {
      actor: CatalogueActor;
      held: readonly HeldCapCurrency[];
      now: Date;
    },
  ): Promise<void> {
    return reportHeldCapCurrencies(activity, alerts, {
      source: 'accesstrade',
      actor: input.actor,
      held: input.held,
      now: input.now,
      catalogue: this.affiliateCatalogue,
    });
  }

  async readEndedCandidates(
    feedIds: readonly number[],
    limit: number,
  ): Promise<Array<{ offer_id?: number }>> {
    const rows = (await this.offerModel
      .find(
        {
          source: 'accesstrade',
          ...ACTIVE_OFFER_FILTER,
          tracking_liveness_skip_auto_hide: { $ne: true },
          offer_id: { $nin: [...feedIds] },
        },
        'offer_id',
      )
      .limit(limit)
      .lean()) as Array<{ offer_id?: number }> | undefined;
    return (Array.isArray(rows) ? rows : []).map((row) =>
      row.offer_id === undefined ? {} : { offer_id: row.offer_id },
    );
  }

  async hideEnded(
    ids: readonly number[],
    patch: Record<string, unknown>,
    actor: CatalogueActor,
    now: Date,
  ): Promise<Array<{ _id: string }>> {
    const rows = await hideProgrammesMissingFromFeed({
      catalogue: this.affiliateCatalogue,
      filter: {
        source: 'accesstrade',
        offer_id: { $in: [...ids] },
        tracking_liveness_skip_auto_hide: { $ne: true },
      },
      patch,
      actor,
      now,
    });
    return rows.map((row) => ({ _id: plainId(row._id) }));
  }

  async findDeeplink(
    identity: AccesstradeDeeplinkIdentity,
  ): Promise<AccesstradeCachedLink | null> {
    const row = await this.deeplinkModel
      .findOne({
        source: 'accesstrade',
        user_id: new Types.ObjectId(identity.userId),
        offer_id: identity.offerId,
        merchant_id: identity.merchantId,
        destination_hash: identity.destinationHash,
      })
      .lean()
      .exec();
    if (!row?.deeplink) return null;
    // A row with no id is still a hit. The tap is skipped, as a missing `_id`
    // was skipped before the move.
    const rawId: unknown = row._id;
    const id = rawId == null || rawId === '' ? '' : plainId(rawId);
    return {
      id,
      deeplink: String(row.deeplink),
      ...(row.destination_url === undefined
        ? {}
        : { destinationUrl: row.destination_url }),
    };
  }

  async insertDeeplink(
    doc: AccesstradeDeeplinkInsert,
    tappedAt: Date,
  ): Promise<AccesstradeDeeplinkInsertResult> {
    try {
      const created = await this.deeplinkModel.create({
        source: 'accesstrade',
        user_id: new Types.ObjectId(doc.userId),
        offer_id: doc.offerId,
        merchant_id: doc.merchantId,
        destination_hash: doc.destinationHash,
        deeplink: doc.deeplink,
        destination_url: doc.destinationUrl,
        click_date: [tappedAt],
      });
      return { result: 'stored', deeplink: created.deeplink };
    } catch (error: unknown) {
      if (isMongoDuplicateKey(error)) {
        return { result: 'duplicate' };
      }
      throw error;
    }
  }

  async appendTap(id: string, tappedAt: Date): Promise<void> {
    await this.deeplinkModel.updateOne(
      { _id: id },
      { $push: { click_date: tappedAt } },
    );
  }
}

/**
 * The accesstrade port provider for AccesstradeModule, selecting MongoDB or
 * PostgreSQL from `DATA_STORE` (failing closed when `DATA_STORE=postgres`
 * lacks `POSTGRES_POOL` or when Mongo mode lacks required dependencies).
 */
export const ACCESSTRADE_PORT_PROVIDER: FactoryProvider = {
  provide: AccesstradePort,
  inject: [
    { token: POSTGRES_POOL, optional: true },
    { token: getModelToken(Offer.name), optional: true },
    { token: getModelToken(Deeplink.name), optional: true },
    { token: AffiliateCataloguePort, optional: true },
    { token: getModelToken(FeeRate.name), optional: true },
  ],
  useFactory: (
    pool: Pool | null | undefined,
    offerModel: Model<Offer> | undefined,
    deeplinkModel: Model<Deeplink> | undefined,
    affiliateCatalogue: AffiliateCataloguePort | undefined,
    feeRateModel?: Model<FeeRate>,
  ): AccesstradePort => {
    if (resolveDataStoreConfig(process.env).store === 'postgres') {
      if (!pool) {
        throw new Error(POSTGRES_POOL_MISSING_MESSAGE);
      }
      return new PostgresAccesstradeAdapter(pool);
    }
    if (!affiliateCatalogue) {
      throw new Error(
        `${AffiliateCataloguePort.name} is required for MongoAccesstradeAdapter`,
      );
    }
    if (!offerModel || !deeplinkModel) {
      throw new Error(
        'Mongo models Offer and Deeplink are required for MongoAccesstradeAdapter',
      );
    }
    return new MongoAccesstradeAdapter(
      offerModel,
      deeplinkModel,
      affiliateCatalogue,
      feeRateModel,
    );
  },
};

function plainId(id: unknown): string {
  if (
    id !== null &&
    typeof id === 'object' &&
    typeof (id as { toHexString?: unknown }).toHexString === 'function'
  ) {
    return (id as { toHexString: () => string }).toHexString();
  }
  return String(id);
}

/** The named fields only, so a lean row cannot carry bson or an extra key. */
function projectOffer(
  row: Record<string, unknown>,
  select: string,
): AccesstradeOfferRow {
  const plain: Record<string, unknown> = {};
  for (const key of select.split(/\s+/)) {
    if (!key) continue;
    if (key === '_id') {
      plain._id = plainId(row._id);
      continue;
    }
    if (Object.prototype.hasOwnProperty.call(row, key)) plain[key] = row[key];
  }
  return plain as AccesstradeOfferRow;
}
