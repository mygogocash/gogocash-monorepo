// Cloudflare Access JWT verification for the gateway's own control surface
// (program §5, "Internal surfaces": Workers verify Cf-Access-Jwt-Assertion
// themselves on /__control/*, whatever sits in front of them). WebCrypto
// only, no dependency: RS256 against the team's published signing keys.

const JWKS_TTL_MS = 10 * 60 * 1000;
const UNKNOWN_KID_REFETCH_MS = 60 * 1000;
const FETCH_TIMEOUT_MS = 5_000;
const FAILURE_BACKOFF_MS = 10_000;
const CLOCK_SKEW_S = 60;
const TEAM_DOMAIN_PATTERN = /^[a-z0-9-]+\.cloudflareaccess\.com$/;

export class AccessJwtError extends Error {
  constructor(code) {
    super(code);
    this.name = "AccessJwtError";
    this.code = code;
  }
}

// Per team domain: { at, keys, refetchedAt }, one fetch in flight, and the
// time of the last failed fetch.
const jwksCache = new Map();
const inflight = new Map();
const failedAt = new Map();

/** Test seam: forget cached signing keys. */
export function clearAccessKeyCache() {
  jwksCache.clear();
  inflight.clear();
  failedAt.clear();
}

function base64UrlBytes(segment) {
  const base64 = segment.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(segment.length / 4) * 4, "=");
  const binary = atob(base64);
  return Uint8Array.from(binary, (character) => character.charCodeAt(0));
}

function base64UrlJson(segment) {
  return JSON.parse(new TextDecoder().decode(base64UrlBytes(segment)));
}

async function fetchKeys(teamDomain, fetchImpl) {
  // workerd accepts only "follow" or "manual"; a redirect is not ok, so it
  // fails below as unavailable keys.
  const response = await fetchImpl(`https://${teamDomain}/cdn-cgi/access/certs`, {
    redirect: "manual",
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  });
  if (!response.ok) throw new AccessJwtError("ACCESS_KEYS_UNAVAILABLE");
  const document = await response.json();
  if (!Array.isArray(document?.keys)) throw new AccessJwtError("ACCESS_KEYS_UNAVAILABLE");
  const keys = new Map();
  for (const jwk of document.keys) {
    if (jwk?.kty !== "RSA" || typeof jwk.kid !== "string") continue;
    try {
      keys.set(
        jwk.kid,
        await crypto.subtle.importKey(
          "jwk",
          { kty: "RSA", n: jwk.n, e: jwk.e, alg: "RS256", ext: true },
          { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
          false,
          ["verify"],
        ),
      );
    } catch {
      // One malformed key must not stop verification with the others.
    }
  }
  if (keys.size === 0) throw new AccessJwtError("ACCESS_KEYS_UNAVAILABLE");
  return keys;
}

/**
 * Fetches the team's keys once at a time and swaps them in only on success:
 * a failed fetch keeps the keys already held.
 */
async function refresh(teamDomain, fetchImpl, now) {
  // After a failure, give the certs endpoint a rest: requests in the next
  // few seconds use the held keys, or fail as unavailable without a fetch.
  if (now - (failedAt.get(teamDomain) ?? -Infinity) < FAILURE_BACKOFF_MS) {
    const held = jwksCache.get(teamDomain);
    if (held) return held.keys;
    throw new AccessJwtError("ACCESS_KEYS_UNAVAILABLE");
  }
  let pending = inflight.get(teamDomain);
  if (!pending) {
    pending = fetchKeys(teamDomain, fetchImpl).finally(() => inflight.delete(teamDomain));
    inflight.set(teamDomain, pending);
  }
  try {
    const keys = await pending;
    const previous = jwksCache.get(teamDomain);
    jwksCache.set(teamDomain, { at: now, keys, refetchedAt: previous?.refetchedAt ?? 0 });
    return keys;
  } catch (error) {
    failedAt.set(teamDomain, now);
    const held = jwksCache.get(teamDomain);
    if (held) return held.keys;
    throw error instanceof AccessJwtError ? error : new AccessJwtError("ACCESS_KEYS_UNAVAILABLE");
  }
}

async function keyFor(teamDomain, kid, fetchImpl, now) {
  const held = jwksCache.get(teamDomain);
  if (!held || now - held.at >= JWKS_TTL_MS) {
    return (await refresh(teamDomain, fetchImpl, now)).get(kid);
  }
  if (held.keys.has(kid)) return held.keys.get(kid);
  // Access rotates keys, so an unknown kid earns one refetch, but at most one
  // a minute: a stream of made-up kids must not hammer the certs endpoint.
  if (now - held.refetchedAt < UNKNOWN_KID_REFETCH_MS) return undefined;
  held.refetchedAt = now;
  return (await refresh(teamDomain, fetchImpl, now)).get(kid);
}

/**
 * Verifies an Access application token and returns its claims. Throws
 * AccessJwtError with a value-free code; never echoes the token.
 *
 * @param {string | null} token the Cf-Access-Jwt-Assertion header
 * @param {{ teamDomain: string, audience: string, now?: number, fetchImpl?: typeof fetch }} options
 */
export async function verifyAccessJwt(token, { teamDomain, audience, now = Date.now(), fetchImpl = fetch }) {
  if (!TEAM_DOMAIN_PATTERN.test(teamDomain ?? "") || !audience) throw new AccessJwtError("ACCESS_NOT_CONFIGURED");
  if (typeof token !== "string" || !token) throw new AccessJwtError("ACCESS_TOKEN_MISSING");
  const parts = token.split(".");
  if (parts.length !== 3) throw new AccessJwtError("ACCESS_TOKEN_MALFORMED");

  let header;
  let claims;
  try {
    header = base64UrlJson(parts[0]);
    claims = base64UrlJson(parts[1]);
  } catch {
    throw new AccessJwtError("ACCESS_TOKEN_MALFORMED");
  }
  if (header?.alg !== "RS256" || typeof header.kid !== "string") throw new AccessJwtError("ACCESS_TOKEN_MALFORMED");

  const key = await keyFor(teamDomain, header.kid, fetchImpl, now);
  if (!key) throw new AccessJwtError("ACCESS_KEY_UNKNOWN");

  let signature;
  try {
    signature = base64UrlBytes(parts[2]);
  } catch {
    throw new AccessJwtError("ACCESS_TOKEN_MALFORMED");
  }
  const signed = new TextEncoder().encode(`${parts[0]}.${parts[1]}`);
  const valid = await crypto.subtle.verify({ name: "RSASSA-PKCS1-v1_5" }, key, signature, signed);
  if (!valid) throw new AccessJwtError("ACCESS_SIGNATURE_INVALID");

  const seconds = Math.floor(now / 1000);
  const audiences = Array.isArray(claims?.aud) ? claims.aud : [claims?.aud];
  if (!audiences.includes(audience)) throw new AccessJwtError("ACCESS_AUDIENCE_MISMATCH");
  if (claims.iss !== `https://${teamDomain}`) throw new AccessJwtError("ACCESS_ISSUER_MISMATCH");
  if (typeof claims.exp !== "number" || claims.exp + CLOCK_SKEW_S < seconds) throw new AccessJwtError("ACCESS_TOKEN_EXPIRED");
  if (typeof claims.nbf === "number" && claims.nbf - CLOCK_SKEW_S > seconds) throw new AccessJwtError("ACCESS_TOKEN_NOT_YET_VALID");
  return claims;
}
