"use client";

import { SEEDED_COUNTRIES, type CountryRecord } from "@gogocash/contracts";
import { useEffect, useMemo, useState } from "react";

import apiClient from "@/lib/api";
import {
  buildMarketFilterOptions,
  MARKET_FILTER_OPTIONS,
  type MarketFilterOption,
} from "@/lib/marketFilter";
import { filterMarketOptions } from "@/lib/rbac";
import { usePermissions } from "@/hooks/usePermissions";

/**
 * Live registry market options for admin filters. Falls back to the seeded
 * eight until `GET /admin/countries` resolves so cold paint still works.
 */
export function useLiveMarketFilterOptions(): {
  countries: readonly CountryRecord[];
  options: MarketFilterOption[];
  loading: boolean;
} {
  const { countrySet = "all" } = usePermissions();
  const [countries, setCountries] =
    useState<readonly CountryRecord[]>(SEEDED_COUNTRIES);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const next = await apiClient.listCountries();
        if (!cancelled) {
          setCountries(next.countries);
        }
      } catch {
        // Keep seeded fallback — filter stays usable offline / mock.
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const options = useMemo(() => {
    const built =
      countries.length > 0
        ? buildMarketFilterOptions(countries)
        : [...MARKET_FILTER_OPTIONS];
    return filterMarketOptions(built, countrySet);
  }, [countries, countrySet]);

  return { countries, options, loading };
}
