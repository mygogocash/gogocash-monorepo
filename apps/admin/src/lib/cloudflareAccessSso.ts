import {
  DEFAULT_POST_LOGIN_PATH,
  safeAppPathFromCallback,
} from "@/lib/safeCallbackUrl";

const CLOUDFLARE_ACCESS_ADMIN_HOSTS = new Set([
  "admin.gogocash.co",
  "admin-preview.gogocash.co",
]);

export const CLOUDFLARE_ACCESS_LOGOUT_PATH = "/cdn-cgi/access/logout";
export const ACCESS_SSO_ROUTE_PATH = "/api/auth/access-sso";

export function isSecureNextAuthCookie(
  nextAuthUrl: string | undefined = process.env.NEXTAUTH_URL,
): boolean {
  return Boolean(nextAuthUrl?.startsWith("https://"));
}

export function nextAuthSessionCookieName(
  nextAuthUrl: string | undefined = process.env.NEXTAUTH_URL,
): string {
  return isSecureNextAuthCookie(nextAuthUrl)
    ? "__Secure-next-auth.session-token"
    : "next-auth.session-token";
}

export function shouldUseAccessLogout(hostname: string): boolean {
  return CLOUDFLARE_ACCESS_ADMIN_HOSTS.has(hostname.trim().toLowerCase());
}

export function buildAccessSsoRedirectPath(
  callbackUrl: string | null | undefined,
): string {
  const safe = safeAppPathFromCallback(callbackUrl) ?? DEFAULT_POST_LOGIN_PATH;
  return `${ACCESS_SSO_ROUTE_PATH}?callbackUrl=${encodeURIComponent(safe)}`;
}
