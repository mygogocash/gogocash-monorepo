/**
 * The customer coupon card's exact geometry, copied from the phone app's
 * stylesheet (`apps/app/src/components/shop/ShopCouponDeals.tsx`) and palette.
 *
 * These are data, not decoration: `CouponPreview.parity.test.ts` reads the app's
 * own source and fails the build if any number or colour here stops matching.
 * The preview renders from this object, so "the preview is exact" is a checked
 * claim rather than a hopeful one.
 *
 * Lengths are the phone's own points at a 375-wide screen. The preview draws at
 * that size and scales the whole thing down to fit, so every proportion and
 * every line break is the one a customer gets.
 */
export const COUPON_CARD_STYLE = {
  /** The app screen the card sits on: 375 wide, 16 of page padding each side. */
  page: { width: 375, paddingX: 16, background: "#F1F1F1" },
  body: {
    background: "#FFFFFF",
    gap: 10,
    paddingBottom: 18,
    paddingTop: 22,
    paddingX: 20,
    radius: 26,
    shadow: "0 4px 20px rgba(0,0,0,0.12)",
  },
  brand: { color: "#3B3B3B", size: 20, weight: 700 },
  name: { color: "#3B3B3B", letterSpacing: 1.2, size: 15, weight: 500 },
  band: {
    background: "#00CC99",
    paddingX: 14,
    paddingY: 10,
    radius: 8,
    rotate: -2,
  },
  headline: { color: "#04231B", rotate: 1, size: 22, weight: 700 },
  conditions: { color: "#005D46", lineHeight: 19, size: 13.5 },
  quantity: { color: "#00AA80", size: 19, weight: 700 },
  period: { color: "#7F7F7F", size: 14.5 },
  perforation: { color: "#E4E4E4", marginBottom: 4, marginTop: 14 },
  /** Two circles bitten out of the card's edges, painted the page colour. */
  notch: { background: "#F1F1F1", offset: 28, size: 16, top: -8 },
  pill: {
    color: "#E4E4E4",
    gap: 10,
    minHeight: 52,
    paddingLeft: 18,
    paddingRight: 6,
  },
  label: { color: "#3B3B3B", size: 19, weight: 700 },
  arrow: { background: "#00CC99", color: "#04231B", icon: 18, size: 40 },
} as const;

/** The card's own width — the page minus its padding. */
export const COUPON_CARD_WIDTH =
  COUPON_CARD_STYLE.page.width - COUPON_CARD_STYLE.page.paddingX * 2;
