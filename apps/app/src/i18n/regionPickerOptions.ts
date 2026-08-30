import { parseIso2 } from "@gogocash/contracts";

import { webLocaleRegionPanel } from "@mobile/design/webDesignParity";
import { SEA_REGION_CODE } from "@mobile/i18n/regionTypes";

export type RegionPickerOption = {
  readonly code: string;
  readonly label: string;
  readonly flag: string;
};

/** Unicode regional-indicator flag for an ISO-2 code. */
export function regionCodeToFlagEmoji(iso2: string): string {
  const code = parseIso2(iso2);
  if (!code) return "";
  const base = 0x1f1e6;
  return String.fromCodePoint(
    ...[...code].map((ch) => base + ch.charCodeAt(0) - 65),
  );
}

type BrandShellRegion = (typeof webLocaleRegionPanel.regions)[number];

/**
 * Merge live registry countries with brand-shell chrome (flags + SEA).
 * Brand-shell order first; Create-country / ISO rows append A–Z by name.
 */
export function buildRegionPickerOptions(
  countries: readonly { iso2: string; name: string }[],
  brandShell: readonly BrandShellRegion[] = webLocaleRegionPanel.regions,
): RegionPickerOption[] {
  const byCode = new Map<string, RegionPickerOption>();

  for (const region of brandShell) {
    byCode.set(region.code, {
      code: region.code,
      label: region.label,
      flag: region.flag,
    });
  }

  for (const country of countries) {
    const iso2 = parseIso2(country.iso2);
    if (!iso2) continue;
    const existing = byCode.get(iso2);
    byCode.set(iso2, {
      code: iso2,
      label: country.name.trim() || existing?.label || iso2,
      flag: existing?.flag || regionCodeToFlagEmoji(iso2),
    });
  }

  // Preserve SEA even when the registry has no such row.
  if (!byCode.has(SEA_REGION_CODE)) {
    const sea = brandShell.find((region) => region.code === SEA_REGION_CODE);
    if (sea) {
      byCode.set(SEA_REGION_CODE, {
        code: sea.code,
        label: sea.label,
        flag: sea.flag,
      });
    }
  }

  const ordered: RegionPickerOption[] = [];
  const seen = new Set<string>();
  for (const region of brandShell) {
    const option = byCode.get(region.code);
    if (!option || seen.has(option.code)) continue;
    ordered.push(option);
    seen.add(option.code);
  }

  const rest = [...byCode.values()]
    .filter((option) => !seen.has(option.code))
    .sort((a, b) => a.label.localeCompare(b.label, "en"));

  return [...ordered, ...rest];
}

export function filterRegionPickerOptions(
  options: readonly RegionPickerOption[],
  query: string,
): RegionPickerOption[] {
  const q = query.trim().toLowerCase();
  if (!q) return [...options];
  return options.filter(
    (option) =>
      option.label.toLowerCase().includes(q) ||
      option.code.toLowerCase().includes(q),
  );
}

export function resolveRegionPickerOption(
  options: readonly RegionPickerOption[],
  code: string | null | undefined,
): RegionPickerOption | undefined {
  if (!code) return undefined;
  const normalized = code.trim().toUpperCase();
  return (
    options.find((option) => option.code === normalized) ??
    webLocaleRegionPanel.regions.find((option) => option.code === normalized)
  );
}
