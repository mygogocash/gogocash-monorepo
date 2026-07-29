/**
 * Fail-closed Shop Now continue destinations after a mint failure.
 * Google search is a distinct plan (`search`) so the UI can label it honestly —
 * never hide a search URL behind “Continue without cashback”.
 */
export type ShopNowContinuePlan =
  | { kind: "merchant"; url: string }
  | { kind: "search"; url: string }
  | { kind: "none" };

export function resolveShopNowContinuePlan(args: {
  allowSearchFallback: boolean;
  brand: string;
  merchantFallbackUrl?: string | null;
}): ShopNowContinuePlan {
  const merchant = args.merchantFallbackUrl?.trim();
  if (merchant) {
    return { kind: "merchant", url: merchant };
  }
  if (args.allowSearchFallback) {
    return {
      kind: "search",
      url: `https://www.google.com/search?q=${encodeURIComponent(args.brand)}`,
    };
  }
  return { kind: "none" };
}
