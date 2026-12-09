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
  readFeedBaseline,
  recordFeedVerdict,
  type CatalogueActivityWriter,
  type CatalogueActor,
  type FeedVerdict,
} from 'src/affiliate/catalogue-visibility';
import { resolveDataStoreConfig } from 'src/config/data-store.config';
import { POSTGRES_POOL } from 'src/data-access/data-access.module';
import { POSTGRES_POOL_MISSING_MESSAGE } from 'src/data-access/transaction.mongo.adapter';
import { Deeplink } from 'src/involve/schemas/deeplink.schema';
import { manualFeeFlagPercent } from 'src/offer/program-fee-mode';
import { Offer } from 'src/offer/schemas/offer.schema';
import type { OpsAlertService } from 'src/ops-alert/ops-alert.service';
import { FeeRate } from 'src/withdraw/schemas/feeRate.schema';

import {
  OptimisePort,
  type OptimiseCachedLink,
  type OptimiseDeeplinkIdentity,
  type OptimiseDeeplinkInsert,
  type OptimiseFeedBaseline,
  type OptimiseHideRow,
  type OptimiseOfferRow,
  type OptimiseSyncUpdate,
} from './optimise.port';
import { PostgresOptimiseAdapter } from './optimise.postgres.adapter';

/**
 * `OptimisePort` on MongoDB (#6397 Part 3). The queries are the ones
 * `OptimiseService` sent before the move. The Optimise HTTP calls stay in
 * the service. A store error is rethrown, except the fee percent and the
 * feed baseline, which already log and fail closed. The feed baseline, the
 * hide sweep and the cap-currency guard's writes go through the injected
 * catalogue port (#6398 Part 7a), which OptimiseModule provides.
 */
@Injectable()
export class MongoOptimiseAdapter extends OptimisePort {
  constructor(
    @InjectModel(Offer.name) private readonly offerModel: Model<Offer>,
    @InjectModel(Deeplink.name) private readonly deeplinkModel: Model<Deeplink>,
    private readonly affiliateCatalogue: AffiliateCataloguePort,
    @Optional()
    @InjectModel(FeeRate.name)
    private readonly feeRateModel?: Model<FeeRate>,
  ) {
    super();
  }

  manualFeePercent(): Promise<number | undefined> {
    return manualFeeFlagPercent(this.feeRateModel);
  }

  async readOfferForSync(
    offerId: number,
    select: string,
  ): Promise<OptimiseOfferRow | null> {
    const row = await this.offerModel
      .findOne({ source: 'optimise', offer_id: offerId })
      .select(select)
      .lean()
      .exec();
    if (!row) return null;
    return projectOffer(row as unknown as Record<string, unknown>, select);
  }

  async upsertCampaign(
    offerId: number,
    update: OptimiseSyncUpdate,
  ): Promise<{ inserted: boolean }> {
    const written = await this.offerModel.updateOne(
      { source: 'optimise', offer_id: offerId },
      update,
      { upsert: true },
    );
    return { inserted: written?.upsertedId != null };
  }

  settleHeldCurrency(
    plan: CapCurrencyPlan,
    before: Record<string, unknown>,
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
      source: 'optimise',
      actor: input.actor,
      held: input.held,
      now: input.now,
      catalogue: this.affiliateCatalogue,
    });
  }

  readFeedBaseline(): Promise<OptimiseFeedBaseline> {
    return readFeedBaseline(this.affiliateCatalogue, 'optimise');
  }

  recordFeedVerdict(verdict: FeedVerdict, now: Date): Promise<void> {
    return recordFeedVerdict(this.affiliateCatalogue, 'optimise', verdict, now);
  }

  async hideMissing(
    ids: readonly number[],
    patch: Record<string, unknown>,
    actor: CatalogueActor,
    now: Date,
  ): Promise<OptimiseHideRow[]> {
    const rows = await hideProgrammesMissingFromFeed({
      catalogue: this.affiliateCatalogue,
      filter: { source: 'optimise', offer_id: { $nin: [...ids] } },
      patch,
      actor,
      now,
    });
    return rows.map((row) => ({
      _id: plainId(row._id),
      offer_id: row.offer_id,
      source: row.source ?? null,
      brand_id: row.brand_id ?? null,
      name: row.name,
      live: row.live === true,
    }));
  }

  async findDeeplink(
    identity: OptimiseDeeplinkIdentity,
  ): Promise<OptimiseCachedLink | null> {
    const userId = new Types.ObjectId(identity.userId);
    const row = await this.deeplinkModel
      .findOne({
        source: 'optimise',
        user_id: userId,
        offer_id: identity.offerId,
        merchant_id: identity.merchantId,
        destination_hash: identity.destinationHash,
      })
      .lean()
      .exec();
    if (!row?.deeplink) return null;
    // A row with no id is still a cache hit. The tap is skipped, as a missing
    // `_id` was skipped before the move.
    const rawId: unknown = row._id;
    const id = rawId == null || rawId === '' ? '' : plainId(rawId);
    return { id, deeplink: String(row.deeplink) };
  }

  async insertDeeplink(
    doc: OptimiseDeeplinkInsert,
  ): Promise<{ deeplink: string }> {
    const userId = new Types.ObjectId(doc.userId);
    const created = await this.deeplinkModel.create({
      source: 'optimise',
      user_id: userId,
      offer_id: doc.offerId,
      merchant_id: doc.merchantId,
      destination_hash: doc.destinationHash,
      deeplink: doc.deeplink,
      ...(doc.destinationUrl ? { destination_url: doc.destinationUrl } : {}),
      click_date: [new Date()],
    });
    return { deeplink: created.deeplink };
  }

  async appendTap(id: string): Promise<void> {
    await this.deeplinkModel.updateOne(
      { _id: id },
      { $push: { click_date: new Date() } },
    );
  }
}

/**
 * The optimise port provider for OptimiseModule, selecting MongoDB or
 * PostgreSQL from `DATA_STORE` (failing closed when `DATA_STORE=postgres`
 * lacks `POSTGRES_POOL` or when Mongo mode lacks required dependencies).
 */
export const OPTIMISE_PORT_PROVIDER: FactoryProvider = {
  provide: OptimisePort,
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
  ): OptimisePort => {
    if (resolveDataStoreConfig(process.env).store === 'postgres') {
      if (!pool) {
        throw new Error(POSTGRES_POOL_MISSING_MESSAGE);
      }
      return new PostgresOptimiseAdapter(pool);
    }
    if (!affiliateCatalogue) {
      throw new Error(
        `${AffiliateCataloguePort.name} is required for MongoOptimiseAdapter`,
      );
    }
    if (!offerModel || !deeplinkModel) {
      throw new Error(
        'Mongo models Offer and Deeplink are required for MongoOptimiseAdapter',
      );
    }
    return new MongoOptimiseAdapter(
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
): OptimiseOfferRow {
  const plain: Record<string, unknown> = {};
  for (const key of select.split(/\s+/)) {
    if (!key) continue;
    if (key === '_id') {
      plain._id = plainId(row._id);
      continue;
    }
    if (Object.prototype.hasOwnProperty.call(row, key)) plain[key] = row[key];
  }
  return plain as OptimiseOfferRow;
}
