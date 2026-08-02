import { Platform } from "react-native";
import {
  LEGACY_PRODUCTION_ORIGINS,
  PRODUCTION_ORIGINS,
} from "@gogocash/contracts";

/**
 * Staging previously served the same Railway app on both
 * `staging.gogocash.co` and `app-staging.gogocash.co`. LIFF Endpoint URL is the
 * latter, and browser storage is origin-scoped — so LINE login started on the
 * alias never lands a usable GoGoCash session on the host the user is viewing.
 */
const STAGING_WEB_HOST_ALIASES = new Set(["staging.gogocash.co"]);

/**
 * Path B: when the configured frontend is apex `gogocash.co`, `www` is the same
 * app on a second origin (edge may 301 later). Only alias when canonical is apex
 * — never redirect www→app under Path A (www stays marketing).
 */
const APEX_WEB_HOST = "gogocash.co";
const APEX_WEB_HOST_ALIASES = new Set(["www.gogocash.co"]);
const PRODUCTION_APP_ORIGIN = PRODUCTION_ORIGINS.customerApp;
const PRODUCTION_APP_HOST = new URL(PRODUCTION_APP_ORIGIN).hostname;
const LEGACY_PRODUCTION_APP_HOST = new URL(
  LEGACY_PRODUCTION_ORIGINS.customerApp,
).hostname;
const PRODUCTION_AUTH_CANONICAL_HOSTS = new Set([
  APEX_WEB_HOST,
  PRODUCTION_APP_HOST,
]);
const PRODUCTION_AUTH_ALIAS_HOSTS = new Set([
  APEX_WEB_HOST,
  ...APEX_WEB_HOST_ALIASES,
  "beta.gogocash.co",
]);
const PROVIDER_AUTH_PATHS = new Set([
  "/login",
  "/register",
  "/auth/line-callback",
]);

/**
 * Railway also serves every service on its generated `*.up.railway.app` host, in
 * ALL environments (staging and production). That host is a second origin for the
 * same app, so a LIFF / Telegram Mini App launch that lands there stores its
 * session under the wrong origin — the same failure the staging alias caused.
 * Treated as an alias in every environment, not just staging.
 */
const RAILWAY_GENERATED_HOST_SUFFIX = ".up.railway.app";

function isKnownWebHostAlias(
  hostname: string,
  canonicalHostname: string | null,
): boolean {
  if (
    STAGING_WEB_HOST_ALIASES.has(hostname) ||
    hostname === LEGACY_PRODUCTION_APP_HOST ||
    hostname.endsWith(RAILWAY_GENERATED_HOST_SUFFIX)
  ) {
    return true;
  }

  return (
    canonicalHostname === APEX_WEB_HOST && APEX_WEB_HOST_ALIASES.has(hostname)
  );
}

export function getConfiguredFrontendOrigin(
  frontendUrl = process.env.EXPO_PUBLIC_FRONTEND_URL?.trim() ?? "",
): string | null {
  if (!frontendUrl) {
    return null;
  }

  try {
    const origin = new URL(frontendUrl).origin;
    return origin.startsWith("http") ? origin : null;
  } catch {
    return null;
  }
}

export function resolveLineLoginOrigin(currentHref: string): string {
  const canonicalTarget = shouldRedirectToCanonicalWebOrigin(currentHref);
  if (canonicalTarget) {
    return new URL(canonicalTarget).origin;
  }

  return new URL(currentHref).origin;
}

export function shouldRedirectToCanonicalWebOrigin(
  currentHref: string,
  frontendUrl = process.env.EXPO_PUBLIC_FRONTEND_URL?.trim() ?? "",
): string | null {
  const canonicalOrigin = getConfiguredFrontendOrigin(frontendUrl);
  if (!canonicalOrigin) {
    return null;
  }

  let current: URL;
  let canonicalHostname: string;
  try {
    current = new URL(currentHref);
    canonicalHostname = new URL(canonicalOrigin).hostname;
  } catch {
    return null;
  }

  // Apex and www also serve the customer bundle, but LINE's Endpoint URL and
  // Telegram's BotFather domain are registered on app.gogocash.co. Redirect
  // only provider-auth routes; non-auth Path B traffic can remain on apex.
  const normalizedPathname = current.pathname.replace(/\/+$/, "") || "/";
  if (
    PROVIDER_AUTH_PATHS.has(normalizedPathname) &&
    PRODUCTION_AUTH_ALIAS_HOSTS.has(current.hostname) &&
    PRODUCTION_AUTH_CANONICAL_HOSTS.has(canonicalHostname)
  ) {
    return `${PRODUCTION_APP_ORIGIN}${current.pathname}${current.search}${current.hash}`;
  }

  if (current.origin === canonicalOrigin) {
    return null;
  }

  if (!isKnownWebHostAlias(current.hostname, canonicalHostname)) {
    return null;
  }

  return `${canonicalOrigin}${current.pathname}${current.search}${current.hash}`;
}

/** Top-level redirect when Expo web is opened on a known alias/provider host. */
export function redirectWebAliasToCanonicalHost(): boolean {
  if (Platform.OS !== "web" || typeof window === "undefined") {
    return false;
  }

  const target = shouldRedirectToCanonicalWebOrigin(window.location.href);
  if (!target) {
    return false;
  }

  window.location.replace(target);
  return true;
}
