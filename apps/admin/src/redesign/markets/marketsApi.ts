import type {
  AdminV2MarketsSummary,
  AdminV2SummaryResponse,
  CountryFeeLane,
  CountryRecord,
} from "@gogocash/contracts";

import apiClient, {
  type AppChromeView,
  type MarketAvailabilityView,
} from "@/lib/api";
import { getMarketsSummary } from "@/lib/api/adminV2SharedApi";

/**
 * Markets (tab 71, #4263) reads and writes: the same routes the classic
 * Markets page uses (`GET/PATCH /admin/market-availability`,
 * `GET /admin/app-chrome`, `GET/POST /admin/countries`), plus the confirm
 * counts (`GET /admin/market-availability/summary`, #4361 / #4880).
 */

export const MARKETS_OVERVIEW_KEY = ["admin", "markets", "overview"] as const;
export const MARKETS_SUMMARY_KEY = ["admin", "markets", "summary"] as const;

export type MarketsOverview = {
  view: MarketAvailabilityView;
  chrome: AppChromeView;
  countries: CountryRecord[];
};

/** All three or none: a part that failed leaves every state unknown (1F). */
export async function loadMarketsOverview(): Promise<MarketsOverview> {
  const [view, chrome, registry] = await Promise.all([
    apiClient.getMarketAvailability(),
    apiClient.getAppChrome(),
    apiClient.listCountries(),
  ]);
  return { view, chrome, countries: registry.countries };
}

export function loadMarketsSummary(): Promise<
  AdminV2SummaryResponse<AdminV2MarketsSummary>
> {
  return getMarketsSummary();
}

type MarketSwitchInput = {
  market: string;
  launched?: boolean;
  withdrawalsEnabled?: boolean;
  /** Close and pause only: why, kept with the change. */
  holdReason?: string;
};

/** Super Admin only on the server; answers the whole view again. */
export function setMarketSwitch(
  input: MarketSwitchInput,
): Promise<MarketAvailabilityView> {
  return apiClient.updateMarketAvailability(input);
}

type AddCountryInput = {
  iso2: string;
  name: string;
  timezone: string;
  feeLane: CountryFeeLane;
};

/**
 * Create country with the classic form's defaults for the parts board 1C
 * does not ask about: English only and the crypto payout rail.
 */
export function addCountry(
  input: AddCountryInput,
): Promise<{ countries: CountryRecord[] }> {
  return apiClient.createCountry({
    iso2: input.iso2,
    name: input.name,
    timezone: input.timezone,
    locale_ids: ["en"],
    payout_rails: ["crypto"],
    fee_lane: input.feeLane,
  });
}
