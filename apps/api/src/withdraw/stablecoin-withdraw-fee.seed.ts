import { Injectable, Logger, OnApplicationBootstrap } from '@nestjs/common';
import { Types } from 'mongoose';

import {
  STABLECOIN_MINIMUM_WITHDRAW_USD,
  STABLECOIN_WITHDRAW_FEE_USD,
  usdLaneCountryCodes,
} from '@gogocash/contracts';

import { StablecoinWithdrawFeeSeedPort } from './stablecoin-withdraw-fee-seed.port';

const STABLECOIN_FEE_SEED_ACTOR = 'seed:stablecoin-withdraw-fee';

type RegionRow = {
  countryCode?: unknown;
  currency?: unknown;
  feeWithdraw?: unknown;
  minimumWithdraw?: unknown;
};

@Injectable()
export class StablecoinWithdrawFeeSeed implements OnApplicationBootstrap {
  private readonly logger = new Logger(StablecoinWithdrawFeeSeed.name);

  constructor(private readonly port: StablecoinWithdrawFeeSeedPort) {}

  onApplicationBootstrap(): void {
    void this.seedUsdLaneRules();
  }

  /**
   * Push USD 1 / min 5 onto the FeeRate singleton for each USD-lane country
   * that has no USD region row yet. Does not create a FeeRate document, does
   * not overwrite an HQ-authored row, and does not flip availability brakes.
   */
  async seedUsdLaneRules(): Promise<void> {
    try {
      const doc = await this.port.firstFeeRate();
      if (!doc || !('_id' in doc) || !doc._id) {
        this.logger.warn('stablecoin_withdraw_fee_seed_skipped: no FeeRate');
        return;
      }
      const feeRateId = doc._id as Types.ObjectId;
      const existing = Array.isArray(doc.withdraw_regions)
        ? (doc.withdraw_regions as RegionRow[])
        : [];

      let inserted = 0;
      for (const iso2 of usdLaneCountryCodes()) {
        if (hasUsdRegion(existing, iso2)) continue;
        const pushed = await this.port.pushUsdRegion(
          feeRateId,
          iso2,
          usdLaneRule(iso2),
        );
        if (pushed) {
          existing.push({
            countryCode: iso2,
            currency: 'USD',
            feeWithdraw: STABLECOIN_WITHDRAW_FEE_USD,
            minimumWithdraw: STABLECOIN_MINIMUM_WITHDRAW_USD,
          });
          inserted += 1;
        }
      }
      this.logger.log(
        `stablecoin_withdraw_fee_seed_ready actor=${STABLECOIN_FEE_SEED_ACTOR} inserted=${inserted}`,
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.warn(`stablecoin_withdraw_fee_seed_skipped: ${message}`);
    }
  }
}

export function hasUsdRegion(
  regions: readonly RegionRow[],
  iso2: string,
): boolean {
  return regions.some(
    (row) =>
      String(row.countryCode ?? '').toUpperCase() === iso2 &&
      String(row.currency ?? '').toUpperCase() === 'USD' &&
      typeof row.feeWithdraw === 'number' &&
      typeof row.minimumWithdraw === 'number',
  );
}

export function usdLaneRule(iso2: string) {
  return {
    id: `seed-usd-${iso2}`,
    countryCode: iso2,
    currency: 'USD',
    feeWithdraw: STABLECOIN_WITHDRAW_FEE_USD,
    minimumWithdraw: STABLECOIN_MINIMUM_WITHDRAW_USD,
    max_cap_mode: 'percent' as const,
    max_cap_percent: 0,
    max_cap_amount: 0,
    max_cap_currency: 'USD',
  };
}
