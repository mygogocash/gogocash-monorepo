/*
 * Pure rules for the Welcome v2 "Log in or sign up" screen (Welcome & Get
 * started brief, section 4.3). No React, no React Native, no storage, no
 * navigation: CustomerAuthScreen calls these while it builds the view model,
 * so the v2 view still decides nothing.
 */

/**
 * Launch markets first, in registry order, then every other country in its
 * existing order. Rows are only reordered, never added or dropped.
 */
export function orderCountriesLaunchFirst<T extends { code: string }>(
  countries: readonly T[],
  launchCodes: readonly string[],
): T[] {
  const launch = launchCodes
    .map((code) => countries.find((country) => country.code === code))
    .filter((country): country is T => country !== undefined);
  const rest = countries.filter((country) => !launchCodes.includes(country.code));
  return [...launch, ...rest];
}

/**
 * The phone chip's default: the member's detected (or picked) region when it
 * is in the list, else the first row (Thailand).
 */
export function resolveAuthCountryForRegion<T extends { code: string }>(
  countries: readonly T[],
  region: string | null | undefined,
): T {
  const code = typeof region === "string" ? region.trim().toUpperCase() : "";
  return countries.find((country) => country.code === code) ?? countries[0];
}

/** D11: the identities shown up front, in this order. LINE leads in TH. */
const WELCOME_PRIMARY_PROVIDER_IDS = ["line", "google", "apple"] as const;

/**
 * Split the providers the screen already resolved (platform, config and
 * availability rules applied) into the up-front row and the "More options"
 * group. Never adds a provider the screen did not resolve.
 */
export function splitWelcomeProviders<T extends { id: string }>(
  list: readonly T[],
): { primary: T[]; more: T[] } {
  const primaryIds: readonly string[] = WELCOME_PRIMARY_PROVIDER_IDS;
  const primary = WELCOME_PRIMARY_PROVIDER_IDS.map((id) =>
    list.find((provider) => provider.id === id),
  ).filter((provider): provider is T => provider !== undefined);
  const more = list.filter((provider) => !primaryIds.includes(provider.id));
  return { primary, more };
}

/**
 * Entry points a caller may name with `/login?source=…`. Closed on purpose:
 * the value lands in analytics, so a crafted link cannot write free text.
 */
const AUTH_SOURCE_HINTS = ["have_account", "home_card", "welcome_signup"] as const;

/**
 * Sources that mean the member has just come through the Gojek welcome
 * (first-launch onboarding), so sign-in opens straight on the phone screen
 * instead of showing the same welcome again.
 */
const WELCOME_SEEN_SOURCES: readonly string[] = ["have_account", "welcome_signup"];
type AuthSourceHint = (typeof AUTH_SOURCE_HINTS)[number];

function isAuthSourceHint(value: unknown): value is AuthSourceHint {
  return typeof value === "string" && (AUTH_SOURCE_HINTS as readonly string[]).includes(value);
}

export type AuthIntent = {
  /** What the header says: a shop intent, or the generic "Log in or sign up". */
  kind: "shop" | "generic";
  /** True when sign-in will hand the member back to a page they asked for. */
  resumes: boolean;
  /** `signup_started.source_section`. */
  sourceSection: string;
  /** The member just saw the welcome carousel: open on the phone screen. */
  welcomeSeen: boolean;
};

/**
 * What the member was doing when sign-in was asked for.
 *
 * `callbackPath` must already be sanitised by the screen (a same-app path;
 * `/` when there was none). This function never validates a redirect.
 */
export function resolveAuthIntent({
  callbackPath,
  mode,
  source,
}: {
  callbackPath: string;
  mode: "login" | "register";
  source?: string | null;
}): AuthIntent {
  const pathname = callbackPath.split(/[?#]/)[0] ?? "/";
  if (/^\/shop\/[^/]+$/.test(pathname)) {
    return { kind: "shop", resumes: true, sourceSection: "shop_intent", welcomeSeen: false };
  }
  if (pathname === "/" || pathname === "") {
    return {
      kind: "generic",
      resumes: false,
      sourceSection: isAuthSourceHint(source) ? source : mode,
      welcomeSeen: typeof source === "string" && WELCOME_SEEN_SOURCES.includes(source),
    };
  }
  const section =
    pathname === "/activity" || pathname === "/wallet"
      ? "activity_tab"
      : pathname === "/favorite"
        ? "favorite"
        : pathname === "/golink"
          ? "golink"
          : "protected_route";
  return { kind: "generic", resumes: true, sourceSection: section, welcomeSeen: false };
}

/**
 * The language chip's face: each language in its own script, short enough
 * for a chip ("EN", "ไทย"). Not translated on purpose, so a member who
 * cannot read the current language can still find their own.
 */
export function welcomeLanguageChipLabel(locale: string): string {
  if (locale === "th") return "ไทย";
  if (locale === "vi") return "VI";
  if (locale === "en") return "EN";
  return locale.toUpperCase();
}
