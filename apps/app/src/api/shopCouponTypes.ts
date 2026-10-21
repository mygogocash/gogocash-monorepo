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
  discount: number | null;
  discountCurrency: string | null;
  discountType: "percent" | "cash" | null;
  endDate: string | null;
  endTime: string | null;
  eligibility: string | null;
  id: string;
  link: string | null;
  /**
   * #3130 — whether a code-less coupon can be used. The public read never
   * carries the partner tracking link: Use always asks the signed-in mint for
   * a member-tagged link.
   */
  linkAvailable: boolean;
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
