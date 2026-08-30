import { parseIso2 } from "@gogocash/contracts";

import { webLocaleRegionPanel } from "@mobile/design/webDesignParity";

/**
 * Shopping region: any ISO-3166 alpha-2, or the synthetic `SEA` browse chrome.
 * Brand-shell list is the cold-start picker, not the accept gate.
 */
export type RegionCode = string;

export type RegionSource = "detected" | "user";

export const DEFAULT_REGION: RegionCode = webLocaleRegionPanel.defaultRegion;

/** Synthetic multi-country browse chrome — not an ISO-2. */
export const SEA_REGION_CODE = "SEA";

export function isSupportedRegion(
  value: string | null | undefined,
): value is RegionCode {
  if (typeof value !== "string") return false;
  const trimmed = value.trim().toUpperCase();
  if (trimmed === SEA_REGION_CODE) return true;
  return Boolean(parseIso2(trimmed));
}
