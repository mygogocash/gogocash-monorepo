import { Injectable, Optional, type Provider } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { type Model } from 'mongoose';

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
import { ACTIVE_OFFER_FILTER } from 'src/offer/active-offer-filter';
import { manualFeeFlagPercent } from 'src/offer/program-fee-mode';
import { Offer } from 'src/offer/schemas/offer.schema';
import type { OpsAlertService } from 'src/ops-alert/ops-alert.service';
import { FeeRate } from 'src/withdraw/schemas/feeRate.schema';

import {
  AccesstradePort,
  type AccesstradeOfferRow,
  type AccesstradeSyncUpdate,
} from './accesstrade.port';

/**
 * `AccesstradePort` on MongoDB (#6398 Part 4). The queries are the ones
 * `AccesstradeService` sent before the move. The AccessTrade HTTP calls stay
 * in the service. A store error is rethrown as the driver raised it, except
 * the fee percent, which already logs and fails closed.
 */
@Injectable()
export class MongoAccesstradeAdapter extends AccesstradePort {
  constructor(
    @InjectModel(Offer.name) private readonly offerModel: Model<Offer>,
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
    return settleCapCurrency(this.offerModel, plan, before, held);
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
      offers: this.offerModel,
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
      offerModel: this.offerModel,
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
}

/** The accesstrade port, on MongoDB, for the accesstrade module's providers. */
export const ACCESSTRADE_PORT_PROVIDER: Provider = {
  provide: AccesstradePort,
  useClass: MongoAccesstradeAdapter,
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
