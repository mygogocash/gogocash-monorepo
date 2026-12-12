/**
 * Cloudflare Access-for-SaaS OAuth for the Admin MCP Worker.
 *
 * The Worker is the OAuth server MCP clients talk to, and an OAuth client of
 * Access. Access policies are the operator allowlist. After Access sign-in the
 * operator confirms the connecting app on a consent screen (consent.ts) before
 * a code is issued. JWT_ADMIN_SECRET never lives here.
 */
import { isAllowedRedirectUri } from "./client-registration.js";
import {
  CLEAR_CONSENT_COOKIE,
  CONSENT_COOKIE,
  CONSENT_PREFIX,
  CONSENT_TTL_SECONDS,
  consentPageResponse,
  cookieValue,
  displayClientName,
  isConsentId,
  messagePageResponse,
  sameSecret,
  type PendingConsent,
} from "./consent.js";
import { loadApproval } from "./actions.js";
import {
  approvalPageAfterSignIn,
  handleApprovalDecision,
} from "./approval-page.js";
import { publicMcpOrigin } from "./tool-schemas.js";

export type AccessOAuthEnv = {
  ACCESS_CLIENT_ID?: string;
  ACCESS_CLIENT_SECRET?: string;
  ACCESS_TOKEN_URL?: string;
  ACCESS_AUTHORIZATION_URL?: string;
  ACCESS_JWKS_URL?: string;
  MCP_PUBLIC_ORIGIN?: string;
  OAUTH_KV?: {
    get(key: string): Promise<string | null>;
    put(
      key: string,
      value: string,
      options?: { expirationTtl?: number },
    ): Promise<void>;
    delete?(key: string): Promise<void>;
  };
  OAUTH_PROVIDER?: {
    parseAuthRequest(request: Request): Promise<{
      clientId: string;
      redirectUri: string;
      scope: string[];
      [key: string]: unknown;
    }>;
    lookupClient?(
      clientId: string,
    ): Promise<{ clientName?: string; redirectUris?: string[] } | null>;
    completeAuthorization(options: {
      request: unknown;
      userId: string;
      metadata: { label: string };
      scope: string[];
      props: { accessToken: string; email: string };
    }): Promise<{ redirectTo: string }>;
  };
};

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const STATE_TTL_SECONDS = 600;
const STATE_PREFIX = "admin-mcp-oauth:";
const JWKS_CACHE_TTL_MS = 10 * 60 * 1000;

type CachedJwks = {
  keys: Array<JsonWebKey & { kid?: string }>;
  exp: number;
};

const jwksCache = new Map<string, CachedJwks>();

export function clearAccessJwksCache(): void {
  jwksCache.clear();
}

export function hasAccessOAuthConfig(
  env: AccessOAuthEnv,
): env is AccessOAuthEnv & {
  ACCESS_CLIENT_ID: string;
  ACCESS_CLIENT_SECRET: string;
  ACCESS_TOKEN_URL: string;
  ACCESS_AUTHORIZATION_URL: string;
  ACCESS_JWKS_URL: string;
} {
  return Boolean(
    env.ACCESS_CLIENT_ID?.trim() &&
    env.ACCESS_CLIENT_SECRET?.trim() &&
    env.ACCESS_TOKEN_URL?.startsWith("https://") &&
    env.ACCESS_AUTHORIZATION_URL?.startsWith("https://") &&
    env.ACCESS_JWKS_URL?.startsWith("https://"),
  );
}

export function emailFromAccessPayload(payload: unknown): string | null {
  if (!payload || typeof payload !== "object") return null;
  const email = (payload as { email?: unknown }).email;
  if (typeof email !== "string") return null;
  const normalized = email.trim().toLowerCase();
  if (!EMAIL_PATTERN.test(normalized) || normalized.length > 254) return null;
  return normalized;
}

export function accessAuthorizeUrl(options: {
  authorizationUrl: string;
  clientId: string;
  redirectUri: string;
  state: string;
  codeChallenge: string;
}): string {
  const url = new URL(options.authorizationUrl);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("client_id", options.clientId);
  url.searchParams.set("redirect_uri", options.redirectUri);
  url.searchParams.set("scope", "openid email profile");
  url.searchParams.set("state", options.state);
  url.searchParams.set("code_challenge", options.codeChallenge);
  url.searchParams.set("code_challenge_method", "S256");
  return url.href;
}

function randomToken(): string {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  return [...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

async function sha256Base64Url(value: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(value),
  );
  const bytes = new Uint8Array(digest);
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary)
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replaceAll("=", "");
}

function base64UrlToBytes(value: string): Uint8Array<ArrayBuffer> {
  const padded = value.replaceAll("-", "+").replaceAll("_", "/");
  const b64 = padded.padEnd(Math.ceil(padded.length / 4) * 4, "=");
  const bytes = Uint8Array.from(atob(b64), (char) => char.charCodeAt(0));
  return new Uint8Array(bytes);
}

function decodeJwtJson(part: string): unknown {
  try {
    return JSON.parse(new TextDecoder().decode(base64UrlToBytes(part)));
  } catch {
    return null;
  }
}

function isUsableRs256Jwk(jwk: JsonWebKey & { kid?: string }): boolean {
  if (jwk.kty !== "RSA") return false;
  if (jwk.use && jwk.use !== "sig") return false;
  if (jwk.alg && jwk.alg !== "RS256") return false;
  return true;
}

async function loadJwks(
  jwksUrl: string,
  fetchImpl: typeof fetch,
  bust = false,
): Promise<Array<JsonWebKey & { kid?: string }>> {
  const now = Date.now();
  if (!bust) {
    const hit = jwksCache.get(jwksUrl);
    if (hit && hit.exp > now) return hit.keys;
  }
  const jwksResponse = await fetchImpl(jwksUrl, {
    headers: { Accept: "application/json" },
  });
  if (!jwksResponse.ok) throw new Error("jwks unavailable");
  const jwks = (await jwksResponse.json()) as {
    keys?: Array<JsonWebKey & { kid?: string }>;
  };
  const keys = Array.isArray(jwks.keys) ? jwks.keys : [];
  if (keys.length === 0) {
    const previous = jwksCache.get(jwksUrl);
    if (previous?.keys.length) return previous.keys;
    throw new Error("jwks unavailable");
  }
  jwksCache.set(jwksUrl, { keys, exp: now + JWKS_CACHE_TTL_MS });
  return keys;
}

async function verifyRs256Jwt(
  token: string,
  jwksUrl: string,
  fetchImpl: typeof fetch,
): Promise<unknown> {
  const parts = token.split(".");
  if (parts.length !== 3 || token.length > 8192) {
    throw new Error("invalid token");
  }
  const parsedHeader = decodeJwtJson(parts[0]) as {
    kid?: unknown;
    alg?: unknown;
  } | null;
  if (
    !parsedHeader ||
    parsedHeader.alg !== "RS256" ||
    typeof parsedHeader.kid !== "string"
  ) {
    throw new Error("invalid token");
  }

  let keys = await loadJwks(jwksUrl, fetchImpl);
  let jwk = keys.find(
    (key) => key.kid === parsedHeader.kid && isUsableRs256Jwk(key),
  );
  if (!jwk) {
    keys = await loadJwks(jwksUrl, fetchImpl, true);
    jwk = keys.find(
      (key) => key.kid === parsedHeader.kid && isUsableRs256Jwk(key),
    );
  }
  if (!jwk) throw new Error("unknown kid");

  const key = await crypto.subtle.importKey(
    "jwk",
    jwk,
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
    false,
    ["verify"],
  );
  const ok = await crypto.subtle.verify(
    "RSASSA-PKCS1-v1_5",
    key,
    base64UrlToBytes(parts[2]),
    new TextEncoder().encode(`${parts[0]}.${parts[1]}`),
  );
  if (!ok) throw new Error("bad signature");

  const payload = decodeJwtJson(parts[1]);
  if (!payload || typeof payload !== "object") throw new Error("invalid token");
  const claims = payload as {
    exp?: unknown;
    nbf?: unknown;
    iss?: unknown;
    aud?: unknown;
  };
  const now = Math.floor(Date.now() / 1000);
  if (typeof claims.exp !== "number" || claims.exp <= now) {
    throw new Error("expired token");
  }
  if (typeof claims.nbf === "number" && claims.nbf > now + 30) {
    throw new Error("token not yet valid");
  }
  return payload;
}

/**
 * Verify a presented Access JWT (RS256 + iss + aud + exp/nbf) on every MCP
 * request. Login already verified once; tool calls must not skip this and
 * trust OAuth props / the Railway session cache.
 */
export async function verifyPresentedAccessJwt(
  token: string,
  env: AccessOAuthEnv,
  fetchImpl: typeof fetch = fetch,
): Promise<unknown> {
  if (!hasAccessOAuthConfig(env)) {
    throw new Error("Access OAuth is not configured");
  }
  const expectedIss = accessIssuerFromTokenUrl(env.ACCESS_TOKEN_URL);
  if (!expectedIss) throw new Error("invalid issuer");
  const payload = await verifyRs256Jwt(token, env.ACCESS_JWKS_URL, fetchImpl);
  assertIssuerAndAudience(payload, expectedIss, env.ACCESS_CLIENT_ID);
  return payload;
}

export function accessIssuerFromTokenUrl(tokenUrl: string): string | null {
  try {
    const url = new URL(tokenUrl);
    if (url.protocol !== "https:") return null;
    const path = url.pathname.replace(/\/token\/?$/, "");
    return `${url.origin}${path}`;
  } catch {
    return null;
  }
}

function assertIssuerAndAudience(
  payload: unknown,
  expectedIss: string,
  expectedAud: string,
): void {
  const claims = payload as { iss?: unknown; aud?: unknown };
  if (claims.iss !== expectedIss) throw new Error("issuer mismatch");
  const audiences = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
  if (!audiences.includes(expectedAud)) throw new Error("audience mismatch");
}

export async function handleAccessOAuthRequest(
  request: Request,
  env: AccessOAuthEnv,
  fetchImpl: typeof fetch = fetch,
): Promise<Response> {
  if (!hasAccessOAuthConfig(env) || !env.OAUTH_KV || !env.OAUTH_PROVIDER) {
    return new Response("Access OAuth is not configured", { status: 503 });
  }

  const url = new URL(request.url);
  const redirectUri = `${publicMcpOrigin(env, request.url)}/callback`;

  if (request.method === "GET" && url.pathname === "/authorize") {
    const oauthReqInfo = await env.OAUTH_PROVIDER.parseAuthRequest(request);
    if (!oauthReqInfo.clientId) {
      return new Response("Invalid request", { status: 400 });
    }
    // parseAuthRequest only checks the redirect against the client's stored
    // registration, and registrations outlive a policy change. A client
    // registered before the allowlist could still name a redirect that reaches
    // a web origin, so the same policy is applied again here.
    if (!isAllowedRedirectUri(oauthReqInfo.redirectUri)) {
      return new Response("Invalid redirect URI", { status: 400 });
    }
    const state = randomToken();
    const codeVerifier = randomToken();
    const codeChallenge = await sha256Base64Url(codeVerifier);
    await env.OAUTH_KV.put(
      `${STATE_PREFIX}${state}`,
      JSON.stringify({ oauthReqInfo, codeVerifier }),
      { expirationTtl: STATE_TTL_SECONDS },
    );
    return new Response(null, {
      status: 302,
      headers: {
        location: accessAuthorizeUrl({
          authorizationUrl: env.ACCESS_AUTHORIZATION_URL,
          clientId: env.ACCESS_CLIENT_ID,
          redirectUri,
          state,
          codeChallenge,
        }),
      },
    });
  }

  if (request.method === "GET" && url.pathname === "/callback") {
    const state = url.searchParams.get("state") ?? "";
    const code = url.searchParams.get("code") ?? "";
    if (!state || !code) {
      return new Response("Invalid callback", { status: 400 });
    }
    const stored = await env.OAUTH_KV.get(`${STATE_PREFIX}${state}`);
    await env.OAUTH_KV.delete?.(`${STATE_PREFIX}${state}`);
    if (!stored) return new Response("Invalid state", { status: 400 });

    let oauthReqInfo: { clientId: string; scope: string[] } | null = null;
    let approvalId: string | null = null;
    let codeVerifier: string;
    try {
      const parsed = JSON.parse(stored) as {
        purpose?: unknown;
        approvalId?: unknown;
        oauthReqInfo?: {
          clientId?: unknown;
          scope?: unknown;
        };
        codeVerifier?: unknown;
      };
      if (typeof parsed.codeVerifier !== "string" || !parsed.codeVerifier) {
        return new Response("Invalid state", { status: 400 });
      }
      if (parsed.purpose === "approval") {
        if (typeof parsed.approvalId !== "string" || !parsed.approvalId) {
          return new Response("Invalid state", { status: 400 });
        }
        approvalId = parsed.approvalId;
      } else {
        if (
          typeof parsed.oauthReqInfo?.clientId !== "string" ||
          !parsed.oauthReqInfo.clientId ||
          !Array.isArray(parsed.oauthReqInfo.scope)
        ) {
          return new Response("Invalid state", { status: 400 });
        }
        oauthReqInfo = parsed.oauthReqInfo as {
          clientId: string;
          scope: string[];
        };
      }
      codeVerifier = parsed.codeVerifier;
    } catch {
      return new Response("Invalid state", { status: 400 });
    }

    const tokenResponse = await fetchImpl(env.ACCESS_TOKEN_URL, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        client_id: env.ACCESS_CLIENT_ID,
        client_secret: env.ACCESS_CLIENT_SECRET,
        code,
        redirect_uri: redirectUri,
        code_verifier: codeVerifier,
      }),
    });
    if (!tokenResponse.ok) {
      return new Response("Access token exchange failed", { status: 401 });
    }
    let tokens: { access_token?: unknown; id_token?: unknown };
    try {
      tokens = (await tokenResponse.json()) as {
        access_token?: unknown;
        id_token?: unknown;
      };
    } catch {
      return new Response("Access token exchange failed", { status: 401 });
    }
    const accessToken =
      typeof tokens.access_token === "string" ? tokens.access_token : "";
    const idToken = typeof tokens.id_token === "string" ? tokens.id_token : "";
    if (!accessToken) {
      return new Response("Access token exchange failed", { status: 401 });
    }

    const expectedIss = accessIssuerFromTokenUrl(env.ACCESS_TOKEN_URL);
    if (!expectedIss) {
      return new Response("Access token verification failed", { status: 401 });
    }
    let email: string | null = null;
    try {
      const accessPayload = await verifyRs256Jwt(
        accessToken,
        env.ACCESS_JWKS_URL,
        fetchImpl,
      );
      assertIssuerAndAudience(accessPayload, expectedIss, env.ACCESS_CLIENT_ID);
      email = emailFromAccessPayload(accessPayload);
      if (idToken) {
        const idPayload = await verifyRs256Jwt(
          idToken,
          env.ACCESS_JWKS_URL,
          fetchImpl,
        );
        assertIssuerAndAudience(idPayload, expectedIss, env.ACCESS_CLIENT_ID);
        const idEmail = emailFromAccessPayload(idPayload);
        if (email && idEmail && email !== idEmail) {
          throw new Error("email mismatch");
        }
        email = email ?? idEmail;
      }
    } catch {
      return new Response("Access token verification failed", { status: 401 });
    }
    if (!email) {
      return new Response("Access token verification failed", { status: 401 });
    }

    if (approvalId !== null) {
      return approvalPageAfterSignIn(env.OAUTH_KV, approvalId, email);
    }
    if (!oauthReqInfo) {
      return new Response("Invalid state", { status: 400 });
    }
    const fullReqInfo = oauthReqInfo as PendingConsent["oauthReqInfo"];
    let registeredName: unknown;
    try {
      registeredName = (
        await env.OAUTH_PROVIDER.lookupClient?.(fullReqInfo.clientId)
      )?.clientName;
    } catch {
      registeredName = undefined;
    }
    const clientName = displayClientName(
      registeredName,
      fullReqInfo.redirectUri,
    );
    const consentId = randomToken();
    const csrf = randomToken();
    const pending: PendingConsent = {
      oauthReqInfo: fullReqInfo,
      accessToken,
      email,
      csrf,
      clientName,
    };
    await env.OAUTH_KV.put(
      `${CONSENT_PREFIX}${consentId}`,
      JSON.stringify(pending),
      { expirationTtl: CONSENT_TTL_SECONDS },
    );
    return consentPageResponse({
      consentId,
      csrf,
      clientName,
      redirectUri: fullReqInfo.redirectUri,
      email,
    });
  }

  if (request.method === "POST" && url.pathname === "/consent") {
    return handleConsentDecision(request, env);
  }

  // Approval of one money, access or outreach call (actions.ts): sign the
  // operator in with Access again, then show the exact call.
  const approveMatch = /^\/approve\/([a-f0-9]{64})$/.exec(url.pathname);
  if (request.method === "GET" && approveMatch) {
    const record = await loadApproval(env.OAUTH_KV, approveMatch[1]);
    if (!record || record.status !== "pending") {
      return messagePageResponse(
        404,
        "Nothing to approve",
        "This approval link has expired or was already answered.",
      );
    }
    const state = randomToken();
    const codeVerifier = randomToken();
    const codeChallenge = await sha256Base64Url(codeVerifier);
    await env.OAUTH_KV.put(
      `${STATE_PREFIX}${state}`,
      JSON.stringify({
        purpose: "approval",
        approvalId: record.id,
        codeVerifier,
      }),
      { expirationTtl: STATE_TTL_SECONDS },
    );
    return new Response(null, {
      status: 302,
      headers: {
        location: accessAuthorizeUrl({
          authorizationUrl: env.ACCESS_AUTHORIZATION_URL,
          clientId: env.ACCESS_CLIENT_ID,
          redirectUri,
          state,
          codeChallenge,
        }),
      },
    });
  }

  if (request.method === "POST" && url.pathname === "/approve") {
    return handleApprovalDecision(request, env.OAUTH_KV);
  }

  return new Response("Not found", { status: 404 });
}

async function handleConsentDecision(
  request: Request,
  env: AccessOAuthEnv,
): Promise<Response> {
  if (!env.OAUTH_KV || !env.OAUTH_PROVIDER) {
    return new Response("Access OAuth is not configured", { status: 503 });
  }
  const origin = request.headers.get("origin");
  if (origin !== null && origin !== new URL(request.url).origin) {
    return messagePageResponse(403, "Not allowed", "This request came from another site.");
  }
  const contentType = request.headers.get("content-type") ?? "";
  if (!contentType.includes("application/x-www-form-urlencoded")) {
    return messagePageResponse(415, "Not allowed", "Unsupported form.");
  }
  const raw = await request.text();
  if (raw.length > 4096) {
    return messagePageResponse(413, "Not allowed", "Form too large.");
  }
  const form = new URLSearchParams(raw);
  const consentId = form.get("consent_id");
  const csrf = form.get("csrf") ?? "";
  const decision = form.get("decision");
  if (!isConsentId(consentId)) {
    return messagePageResponse(400, "Link expired", "Start connecting the app again.");
  }
  const key = `${CONSENT_PREFIX}${consentId}`;
  const stored = await env.OAUTH_KV.get(key);
  await env.OAUTH_KV.delete?.(key);
  if (!stored) {
    return messagePageResponse(400, "Link expired", "Start connecting the app again.");
  }
  let pending: PendingConsent;
  try {
    pending = JSON.parse(stored) as PendingConsent;
  } catch {
    return messagePageResponse(400, "Link expired", "Start connecting the app again.");
  }
  const cookie = cookieValue(request, CONSENT_COOKIE) ?? "";
  if (
    typeof pending.csrf !== "string" ||
    !sameSecret(pending.csrf, csrf) ||
    !sameSecret(pending.csrf, cookie)
  ) {
    return messagePageResponse(
      403,
      "Not allowed",
      "Finish connecting in the same browser where you signed in.",
    );
  }
  if (decision !== "allow") {
    return messagePageResponse(
      200,
      "Not connected",
      `${pending.clientName} was not given access. You can close this page.`,
      { clearConsentCookie: true },
    );
  }
  if (
    !pending.oauthReqInfo ||
    typeof pending.oauthReqInfo.clientId !== "string" ||
    !Array.isArray(pending.oauthReqInfo.scope) ||
    !isAllowedRedirectUri(pending.oauthReqInfo.redirectUri) ||
    typeof pending.accessToken !== "string" ||
    typeof pending.email !== "string"
  ) {
    return messagePageResponse(400, "Link expired", "Start connecting the app again.", {
      clearConsentCookie: true,
    });
  }
  const { redirectTo } = await env.OAUTH_PROVIDER.completeAuthorization({
    request: pending.oauthReqInfo,
    userId: pending.email,
    metadata: { label: pending.email },
    scope: pending.oauthReqInfo.scope,
    props: { accessToken: pending.accessToken, email: pending.email },
  });
  return new Response(null, {
    status: 302,
    headers: {
      location: redirectTo,
      "cache-control": "no-store",
      "set-cookie": CLEAR_CONSENT_COOKIE,
    },
  });
}
