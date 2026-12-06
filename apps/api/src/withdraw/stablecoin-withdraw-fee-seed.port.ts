import type { Types } from 'mongoose';

/**
 * The FeeRate singleton as the stablecoin fee seed reads it: lean, every
 * stored field as stored (no schema cast, no default), or null.
 */
export type StablecoinFeeRateRow = Record<string, unknown> & {
  _id?: unknown;
  withdraw_regions?: unknown;
};

/** The USD-lane region rule the seed pushes (`usdLaneRule`). */
export type StablecoinUsdRegionRule = Readonly<{
  id: string;
  countryCode: string;
  currency: string;
  feeWithdraw: number;
  minimumWithdraw: number;
  max_cap_mode: 'percent';
  max_cap_percent: number;
  max_cap_amount: number;
  max_cap_currency: string;
}>;

/**
 * #6405 Part 8: the FeeRate reads and writes of the stablecoin withdraw fee
 * seed (`StablecoinWithdrawFeeSeed`). `MongoStablecoinWithdrawFeeSeedAdapter`
 * is the only file that holds the FeeRate model. A store failure rejects:
 * no method answers null or false when the store fails.
 */
export abstract class StablecoinWithdrawFeeSeedPort {
  /**
   * The first FeeRate row in the store's natural order (no filter, no sort),
   * lean, or null when there is none.
   */
  abstract firstFeeRate(): Promise<StablecoinFeeRateRow | null>;

  /**
   * Appends `rule` to the `withdraw_regions` of the FeeRate row with id
   * `feeRateId`, only while that list holds no region whose `countryCode` is
   * `countryCode` and whose `currency` is 'USD' (whatever its fee). Answers
   * whether a rule was appended: false, storing nothing, when there is no
   * such row or the region is already there. Two calls at once for the same
   * row and country append one rule.
   */
  abstract pushUsdRegion(
    feeRateId: Types.ObjectId,
    countryCode: string,
    rule: StablecoinUsdRegionRule,
  ): Promise<boolean>;
}
