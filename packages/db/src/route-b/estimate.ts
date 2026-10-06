// Call-site counter for the Route B calibration spike (#3021, plan §9 / §13a).
// Reads the two spiked Nest modules and counts Mongoose model calls. The
// re-projection uses the plan's 1,745 model-call census and the P90/P50 ratio
// of the provisional 60/90 estimate.

import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";

const API_SRC = resolve(import.meta.dirname, "../../../../apps/api/src");

export const PLAN_MODEL_CALLS = 1745;
export const PLAN_P50 = 60;
export const PLAN_P90 = 90;

const MODEL_CALL =
  /\.(create|find|findOne|findById|findByIdAndUpdate|findOneAndUpdate|updateOne|bulkWrite|exists)\s*\(/g;

const FILES = {
  legal: join(API_SRC, "legal-documents/legal-document.service.ts"),
  countries: join(API_SRC, "countries/countries.service.ts"),
} as const;

export function countModelCalls(source: string): number {
  return [...source.matchAll(MODEL_CALL)].length;
}

export function measureSpikeModules(): {
  legal: number;
  countries: number;
  total: number;
} {
  const legal = countModelCalls(readFileSync(FILES.legal, "utf8"));
  const countries = countModelCalls(readFileSync(FILES.countries, "utf8"));
  return { legal, countries, total: legal + countries };
}

/**
 * Re-project Route B from the measured sites. Spike effort is the plan's
 * calibration budget (2 ew at P90, 1.33 ew at P50 — the same 90/60 ratio).
 */
export function reprojectRouteB(sites: number): {
  perSiteP50: number;
  perSiteP90: number;
  p50: number;
  p90: number;
} {
  const spikeP90 = 2;
  const spikeP50 = spikeP90 * (PLAN_P50 / PLAN_P90);
  const perSiteP90 = sites === 0 ? 0 : spikeP90 / sites;
  const perSiteP50 = sites === 0 ? 0 : spikeP50 / sites;
  return {
    perSiteP50,
    perSiteP90,
    p50: Number((perSiteP50 * PLAN_MODEL_CALLS).toFixed(1)),
    p90: Number((perSiteP90 * PLAN_MODEL_CALLS).toFixed(1)),
  };
}
