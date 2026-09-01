import type {
  OfferCompetitorCaveat,
  OfferCompetitorRate,
} from "@/types/api";

export const SHOPBACK_CAVEAT_LABELS: Record<OfferCompetitorCaveat, string> = {
  none: "None",
  in_app_only: "In-app only",
  web_excluded: "Website orders excluded",
};

export function shopbackRateFromList(
  rates: readonly OfferCompetitorRate[] | null | undefined,
): OfferCompetitorRate | null {
  return rates?.find((row) => row.platform === "shopback") ?? null;
}

export function upsertShopbackRate(
  rates: readonly OfferCompetitorRate[] | null | undefined,
  shopback: OfferCompetitorRate | null,
): OfferCompetitorRate[] {
  const others = (rates ?? []).filter((row) => row.platform !== "shopback");
  return shopback ? [...others, shopback] : others;
}

export function serializeCompetitorRates(
  rates: readonly OfferCompetitorRate[] | null | undefined,
): string {
  return JSON.stringify(rates ?? []);
}
