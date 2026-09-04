/**
 * Week A order-ID / missing-conversion claim (GGC-282 / GGC-280).
 *
 * Recovery backstop only — not a first-shop homepage CTA.
 * GGC-136: claim intake does not post cashback, wallet funds, or points.
 */

export const ORDER_ID_CLAIM_ROUTE = "/missing-orders";
export const ORDER_ID_CLAIM_SHORTCUT_ID = "missingOrders";
export const ORDER_ID_CLAIM_MENU_LABEL = "Missing Orders";

export function isOrderIdClaimHref(
  href: string | null | undefined,
): boolean {
  if (!href) {
    return false;
  }
  return (
    href === ORDER_ID_CLAIM_ROUTE ||
    href.startsWith(`${ORDER_ID_CLAIM_ROUTE}/`)
  );
}
