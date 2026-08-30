import { useMemo } from "react";

import {
  buildRegionPickerOptions,
  type RegionPickerOption,
} from "@mobile/i18n/regionPickerOptions";
import { usePublicCountries } from "@mobile/i18n/usePublicCountries";

/**
 * Live registry region options with brand-shell cold start. Network failure
 * keeps the static picker so offline / fixtures still switch markets.
 */
export function useRegionPickerOptions(): {
  options: readonly RegionPickerOption[];
  loading: boolean;
} {
  const { countries, loading } = usePublicCountries();
  const options = useMemo(
    () => buildRegionPickerOptions(countries),
    [countries],
  );

  return { options, loading };
}
