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
