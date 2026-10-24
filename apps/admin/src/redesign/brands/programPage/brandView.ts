import { countryNameToLaunchCode } from "@/lib/rbac/geoScope";
import type { Offer } from "@/types/api";

const WORLDWIDE = ["GLOBAL", "INTERNATIONAL"];

/**
 * Which tab of the brand page this program was opened from. Same rule as
 * today's program page (`BrandDetailRouteClient`).
 */
export function brandViewFor(
  offer: Offer,
  requested: string | null | undefined,
  countrySet: "all" | readonly string[],
  isHq: boolean,
): string {
  const allowed = (code: string) =>
    isHq ||
    (code !== "ALL" && countrySet !== "all" && countrySet.includes(code));
  const asked = (requested ?? "").trim().toUpperCase();
  if (asked && allowed(asked)) return asked;
  const tokens = (offer.countries_iso ?? []).map((code) => code.toUpperCase());
  const worldwide =
    offer.is_global || tokens.some((code) => WORLDWIDE.includes(code));
  const codes = tokens.length
    ? tokens.filter((code) => /^[A-Z]{2}$/.test(code))
    : [countryNameToLaunchCode(offer.countries) ?? ""].filter(Boolean);
  if (isHq) return worldwide ? "ALL" : (codes[0] ?? "").toUpperCase();
  if (worldwide) return countrySet === "all" ? "ALL" : (countrySet[0] ?? "");
  return codes.find((code) => allowed(code)) ?? "";
}
