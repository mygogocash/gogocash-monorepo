import { useEffect, useState } from "react";

import type { CountryRecord } from "@gogocash/contracts";

import { getMobileEnv } from "@mobile/config/env";
import {
  buildRegionPickerOptions,
  type RegionPickerOption,
} from "@mobile/i18n/regionPickerOptions";

const COUNTRIES_TIMEOUT_MS = 4_000;

async function fetchPublicCountries(
  apiUrl: string,
): Promise<readonly CountryRecord[]> {
  const base = apiUrl.replace(/\/+$/, "");
  if (!base) return [];

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), COUNTRIES_TIMEOUT_MS);
  try {
    const response = await fetch(`${base}/countries`, {
      method: "GET",
      signal: controller.signal,
    });
    if (!response.ok) return [];
    const body: unknown = await response.json();
    if (
      !body ||
      typeof body !== "object" ||
      !Array.isArray((body as { countries?: unknown }).countries)
    ) {
      return [];
    }
    return (body as { countries: CountryRecord[] }).countries;
  } catch {
    return [];
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Live registry region options with brand-shell cold start. Network failure
 * keeps the static picker so offline / fixtures still switch markets.
 */
export function useRegionPickerOptions(): {
  options: readonly RegionPickerOption[];
  loading: boolean;
} {
  const [options, setOptions] = useState<readonly RegionPickerOption[]>(() =>
    buildRegionPickerOptions([]),
  );
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const apiUrl = getMobileEnv().apiUrl;
      const countries = await fetchPublicCountries(apiUrl);
      if (cancelled) return;
      if (countries.length > 0) {
        setOptions(buildRegionPickerOptions(countries));
      }
      setLoading(false);
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  return { options, loading };
}
