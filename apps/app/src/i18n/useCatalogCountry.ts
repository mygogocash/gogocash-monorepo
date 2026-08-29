import { useMobileSessionSnapshot } from "@mobile/auth/useMobileSessionSnapshot";
import { useLocale } from "@mobile/i18n/LocaleProvider";
import { resolveCatalogCountry } from "@mobile/i18n/regionCatalogFilter";

/**
 * Country the shopping surfaces send as `?country=`. Membership market when
 * the session has one; otherwise the region picker / device default.
 */
export function useCatalogCountry(): string {
  const session = useMobileSessionSnapshot();
  const { region } = useLocale();
  const market = typeof session?.market === "string" ? session.market : undefined;
  return resolveCatalogCountry(market, region);
}
