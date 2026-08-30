import { useEffect, useState } from "react";

import type { CountryRecord } from "@gogocash/contracts";

import { getMobileEnv } from "@mobile/config/env";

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
 * One in-flight registry request per app session.
 *
 * The registry drives both the region picker and the withdraw fee mirror, which
 * render in unrelated trees, so without a shared promise each consumer issues
 * its own `/countries` call on mount.
 *
 * An empty result is deliberately not cached: a member who opened the app
 * offline would otherwise stay on the seeded fallback for the whole session.
 */
let inFlight: Promise<readonly CountryRecord[]> | null = null;

function loadPublicCountries(
  apiUrl: string,
): Promise<readonly CountryRecord[]> {
  if (!inFlight) {
    inFlight = fetchPublicCountries(apiUrl).then((countries) => {
      if (countries.length === 0) inFlight = null;
      return countries;
    });
  }
  return inFlight;
}

/** Test seam — drops the session cache so a suite can vary the registry. */
export function resetPublicCountriesCache(): void {
  inFlight = null;
}

/**
 * The live country registry.
 *
 * Consumers must treat an empty array as "not loaded yet" rather than "no
 * countries": the shared contracts helpers fall back to the eight compiled
 * `SEEDED_COUNTRIES` when handed an empty list, which is the wrong answer for
 * every registry-only market.
 */
export function usePublicCountries(): {
  countries: readonly CountryRecord[];
  loading: boolean;
} {
  const [countries, setCountries] = useState<readonly CountryRecord[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const loaded = await loadPublicCountries(getMobileEnv().apiUrl);
      if (cancelled) return;
      setCountries(loaded);
      setLoading(false);
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  return { countries, loading };
}
