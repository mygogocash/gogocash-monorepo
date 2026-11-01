import {
  AUTH_PLATFORMS,
  AUTH_PROVIDER_IDS,
  IOS_EQUIVALENT_LOGIN_RULE_MESSAGE,
  SEEDED_COUNTRIES,
  isProviderSupportedOnPlatform,
  providerUnsupportedReason,
  violatesIosEquivalentLoginRule,
  type AuthPlatform,
  type AuthProviderAvailability,
  type AuthProviderId,
  type PlatformProviderAvailability,
} from "@gogocash/contracts";

import { marketDisplayName, orderedMarketCodes } from "@/lib/marketFilter";
import { isHqCountrySet, type AdminCountrySet } from "@/lib/rbac/geoScope";
import type { CountryOption } from "../ui/CountryPicker";

export type CellKey = `${AuthPlatform}:${AuthProviderId}`;

export const cellKey = (
  platform: AuthPlatform,
  provider: AuthProviderId,
): CellKey => `${platform}:${provider}`;

/** Board column titles (page 72): iPhone, not iOS; LINE mini app for miniapp. */
export const PLATFORM_LABEL: Record<AuthPlatform, string> = {
  ios: "iPhone",
  android: "Android",
  web: "Website",
  miniapp: "LINE mini app",
};

export const PROVIDER_LABEL: Record<AuthProviderId, string> = {
  apple: "Apple",
  google: "Google",
  facebook: "Facebook",
  line: "LINE",
  telegram: "Telegram",
};

export const APPLE_RULE_MESSAGE = IOS_EQUIVALENT_LOGIN_RULE_MESSAGE;

export const SIGN_IN_PLATFORMS = AUTH_PLATFORMS;
export const SIGN_IN_PROVIDERS = AUTH_PROVIDER_IDS;

export { isProviderSupportedOnPlatform, providerUnsupportedReason };

/**
 * Countries the picker lists. "" is the base matrix every country inherits
 * when it has no overlay of its own.
 */
export function signInCountryOptions(
  countrySet: AdminCountrySet,
): CountryOption[] {
  if (isHqCountrySet(countrySet)) {
    return SEEDED_COUNTRIES.map((country) => ({
      code: country.iso2,
      name: country.name,
    }));
  }
  const names = new Map(
    SEEDED_COUNTRIES.map((country) => [country.iso2, country.name] as const),
  );
  return orderedMarketCodes(countrySet).map((code) => ({
    code,
    name: names.get(code) ?? marketDisplayName(code),
  }));
}

export function signInAllCountriesLabel(countrySet: AdminCountrySet): string {
  return isHqCountrySet(countrySet)
    ? "Base (all countries)"
    : "Base (all your countries)";
}

export function countryNameForCode(
  code: string,
  countries: readonly CountryOption[],
): string | undefined {
  if (!code) return undefined;
  return countries.find((country) => country.code === code)?.name;
}

/** Stored matrix overlaid with unsaved cell edits. */
export function effectiveAvailability(
  stored: AuthProviderAvailability,
  pending: ReadonlyMap<CellKey, boolean>,
): Map<CellKey, boolean | undefined> {
  const next = new Map<CellKey, boolean | undefined>();
  for (const platform of AUTH_PLATFORMS) {
    for (const provider of AUTH_PROVIDER_IDS) {
      next.set(cellKey(platform, provider), stored[platform]?.[provider]);
    }
  }
  for (const [key, value] of pending) {
    next.set(key, value);
  }
  return next;
}

/** Live preview of Guideline 4.8 on the effective iOS row. */
export function iosRowViolates(
  effective: ReadonlyMap<CellKey, boolean | undefined>,
): boolean {
  const row: PlatformProviderAvailability = {};
  for (const provider of AUTH_PROVIDER_IDS) {
    const value = effective.get(cellKey("ios", provider));
    if (typeof value === "boolean") {
      row[provider] = value;
    }
  }
  return violatesIosEquivalentLoginRule(row);
}

export function pendingChanges(
  pending: ReadonlyMap<CellKey, boolean>,
): ReadonlyArray<{
  platform: AuthPlatform;
  provider: AuthProviderId;
  enabled: boolean;
}> {
  return [...pending].map(([key, enabled]) => {
    const [platform, provider] = key.split(":") as [
      AuthPlatform,
      AuthProviderId,
    ];
    return { platform, provider, enabled };
  });
}

export function switchLabel(
  platform: AuthPlatform,
  provider: AuthProviderId,
): string {
  return `${PROVIDER_LABEL[provider]} on ${PLATFORM_LABEL[platform]}`;
}
