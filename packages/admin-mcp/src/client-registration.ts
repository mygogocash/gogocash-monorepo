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
 * - private-use schemes of native apps (RFC 8252 §7.1): the known clients in
 *   NATIVE_CLIENT_SCHEMES, or a reverse-DNS scheme such as com.example.app:;
 * - the hosted MCP clients listed exactly in HOSTED_CLIENT_REDIRECTS, and
 *   ChatGPT's per-connector callback (CHATGPT_CONNECTOR_CALLBACK).
 *
 * A hosted callback is still a web origin that is not ours, so /authorize
 * shows a consent screen (consent.ts) before it hands out a code: the operator
 * sees which app and which address get access to the admin panel.
 */
import type {
  ClientRegistrationCallbackOptions,
  ClientRegistrationCallbackResult,
} from "@cloudflare/workers-oauth-provider";

const HOSTED_CLIENT_REDIRECTS: ReadonlySet<string> = new Set([
  "https://claude.ai/api/mcp/auth_callback",
  "https://claude.com/api/mcp/auth_callback",
  // ChatGPT connectors (OpenAI Apps SDK auth guide): the stable callback used
  // when the server supports RFC 9207 issuer identification, and kept by
  // connectors created before per-connector callbacks.
  "https://chatgpt.com/connector_platform_oauth_redirect",
]);

// ChatGPT's per-connector callback, https://chatgpt.com/connector/oauth/{id},
// used when the server does not advertise RFC 9207 issuer identification.
const CHATGPT_CONNECTOR_CALLBACK =
  /^https:\/\/chatgpt\.com\/connector\/oauth\/[A-Za-z0-9_-]{1,128}$/;

const LOOPBACK_HOSTS: ReadonlySet<string> = new Set(["localhost", "127.0.0.1", "[::1]"]);

// An allowlist, not a denylist: browsers and operating systems route some
// schemes (x-safari-https:, intent:, googlechrome:) back to a web origin, and
// no denylist can name them all.
const NATIVE_CLIENT_SCHEMES: ReadonlySet<string> = new Set([
  "cursor:",
  "vscode:",
  "vscode-insiders:",
]);

// RFC 8252 §7.1: a private-use scheme in reverse-DNS form, e.g. com.example.app:.
const REVERSE_DNS_SCHEME = /^[a-z][a-z0-9-]*(\.[a-z][a-z0-9-]*)+:$/;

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
  if (url.protocol === "https:") {
    return (
      HOSTED_CLIENT_REDIRECTS.has(url.href) ||
      (CHATGPT_CONNECTOR_CALLBACK.test(value) && CHATGPT_CONNECTOR_CALLBACK.test(url.href))
    );
  }
  return NATIVE_CLIENT_SCHEMES.has(url.protocol) || REVERSE_DNS_SCHEME.test(url.protocol);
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
