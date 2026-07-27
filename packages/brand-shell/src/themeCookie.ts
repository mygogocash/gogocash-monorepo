import {
  parseThemePreference,
  THEME_PREFERENCE_COOKIE_MAX_AGE_SECONDS,
  THEME_PREFERENCE_COOKIE_NAME,
  type ThemePreference,
} from "./theme";

/**
 * Parent-domain cookie so app.gogocash.co and learn.gogocash.co share one
 * preference. Not HttpOnly — Expo web and Learn client both read it.
 */
export function buildThemePreferenceCookie(
  preference: ThemePreference,
  {
    hostname,
    secure = true,
  }: {
    readonly hostname?: string;
    readonly secure?: boolean;
  } = {},
): string {
  const parts = [
    `${THEME_PREFERENCE_COOKIE_NAME}=${preference}`,
    "Path=/",
    `Max-Age=${THEME_PREFERENCE_COOKIE_MAX_AGE_SECONDS}`,
    "SameSite=Lax",
  ];

  if (secure) {
    parts.push("Secure");
  }

  const host = hostname?.trim().toLowerCase() ?? "";
  if (host === "gogocash.co" || host.endsWith(".gogocash.co")) {
    parts.push("Domain=.gogocash.co");
  }

  return parts.join("; ");
}

export function readThemePreferenceFromCookieHeader(
  cookieHeader: string | null | undefined,
): ThemePreference | null {
  if (!cookieHeader) {
    return null;
  }

  for (const part of cookieHeader.split(";")) {
    const [rawName, ...rest] = part.trim().split("=");
    if (rawName === THEME_PREFERENCE_COOKIE_NAME) {
      const value = rest.join("=").trim();
      return value ? parseThemePreference(value) : null;
    }
  }

  return null;
}

export function readThemePreferenceFromDocumentCookie(
  documentCookie: string | null | undefined,
): ThemePreference | null {
  return readThemePreferenceFromCookieHeader(documentCookie);
}
