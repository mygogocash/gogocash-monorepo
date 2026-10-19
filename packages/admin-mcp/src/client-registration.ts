/**
 * Dynamic client registration policy (RFC 7591) for the hosted admin MCP.
 *
 * /authorize hands an operator who is already signed in to Cloudflare Access
 * straight through, with no consent screen. If any client could register any
 * redirect URI, one link would deliver that operator's authorization code (and
 * so their MCP token) to a site the link's author controls. Registration
 * therefore only accepts redirect URIs that cannot reach a third-party web
 * origin:
 * - loopback HTTP on any port (RFC 8252 §7.3): Claude Code, MCP inspectors;
 * - private-use schemes of native apps (RFC 8252 §7.1): cursor://, vscode://;
 * - the hosted MCP clients listed exactly in HOSTED_CLIENT_REDIRECTS.
 */
import type {
  ClientRegistrationCallbackOptions,
  ClientRegistrationCallbackResult,
} from "@cloudflare/workers-oauth-provider";

const HOSTED_CLIENT_REDIRECTS: ReadonlySet<string> = new Set([
  "https://claude.ai/api/mcp/auth_callback",
  "https://claude.com/api/mcp/auth_callback",
]);

const LOOPBACK_HOSTS: ReadonlySet<string> = new Set(["localhost", "127.0.0.1", "[::1]"]);

// Schemes that are not an installed app's callback.
const NON_APP_SCHEMES: ReadonlySet<string> = new Set([
  "about:",
  "blob:",
  "data:",
  "file:",
  "ftp:",
  "javascript:",
  "vbscript:",
  "ws:",
  "wss:",
]);

export function isAllowedRedirectUri(value: unknown): boolean {
  if (typeof value !== "string") return false;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  if (url.username || url.password) return false;
  if (url.protocol === "http:") return LOOPBACK_HOSTS.has(url.hostname);
  if (url.protocol === "https:") return HOSTED_CLIENT_REDIRECTS.has(url.href);
  return !NON_APP_SCHEMES.has(url.protocol);
}

export function checkClientRegistration({
  clientMetadata,
}: Pick<ClientRegistrationCallbackOptions, "clientMetadata">): ClientRegistrationCallbackResult | void {
  const redirectUris = clientMetadata.redirect_uris;
  if (!Array.isArray(redirectUris) || redirectUris.length === 0) {
    return {
      code: "invalid_redirect_uri",
      description: "redirect_uris is required",
      status: 400,
    };
  }
  if (!redirectUris.every(isAllowedRedirectUri)) {
    return {
      code: "invalid_redirect_uri",
      description:
        "redirect_uris must be loopback HTTP, a native app scheme, or an approved hosted MCP client",
      status: 400,
    };
  }
}
