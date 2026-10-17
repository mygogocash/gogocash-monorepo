export type ShopCoupon = {
  /**
   * Whose coupon this is. Null on the shop detail page, where the member is
   * already looking at the brand; populated for the cross-brand browse
   * (#2611), which has to say which brand each row belongs to.
   */
  brandId: string | null;
  brandLogoUri: string | null;
  brandName: string | null;
  code: string | null;
  codeEnabled: boolean;
  description: string | null;
  destinationUrl: string | null;
  discount: number | null;
  discountCurrency: string | null;
  discountType: "percent" | "cash" | null;
  endDate: string | null;
  endTime: string | null;
  eligibility: string | null;
  id: string;
  link: string | null;
  /**
   * Whether a code-less coupon can be used (the design-mix coupon cards read
   * this, as gogocash-v2 #3130 does). The mapper sets it to exactly
   * `destinationUrl !== null`, the same gate the shop page's coupon hand-off
   * applies; optional so hand-built legacy coupons need not carry it.
   */
  linkAvailable?: boolean;
  maxCap: number | null;
  maxCapCurrency: string | null;
  minimumSpend: string | null;
  minimumSpendCurrency: string | null;
  name: string;
  oneTimeUse: boolean | null;
  remainingQuantity: number | null;
  startDate: string | null;
  startTime: string | null;
  termsAndConditions: string | null;
  /** The amount admin typed, before anyone claimed a code. */
  totalQuantity: number | null;
  usagePerUser: number | null;
};
