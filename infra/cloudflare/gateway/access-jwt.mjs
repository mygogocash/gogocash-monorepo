// Cloudflare Access JWT verification for the gateway's own control surface
// (program §5, "Internal surfaces": Workers verify Cf-Access-Jwt-Assertion
// themselves on /__control/*, whatever sits in front of them). WebCrypto
// only, no dependency: RS256 against the team's published signing keys.

const JWKS_TTL_MS = 10 * 60 * 1000;
const CLOCK_SKEW_S = 60;
const TEAM_DOMAIN_PATTERN = /^[a-z0-9-]+\.cloudflareaccess\.com$/;

export class AccessJwtError extends Error {
  constructor(code) {
    super(code);
    this.name = "AccessJwtError";
    this.code = code;
  }
}

const jwksCache = new Map();

/** Test seam: forget cached signing keys. */
export function clearAccessKeyCache() {
  jwksCache.clear();
}

function base64UrlBytes(segment) {
  const base64 = segment.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(segment.length / 4) * 4, "=");
  const binary = atob(base64);
  return Uint8Array.from(binary, (character) => character.charCodeAt(0));
}

function base64UrlJson(segment) {
  return JSON.parse(new TextDecoder().decode(base64UrlBytes(segment)));
}

async function signingKeys(teamDomain, fetchImpl, now) {
  const cached = jwksCache.get(teamDomain);
  if (cached && now - cached.at < JWKS_TTL_MS) return cached.keys;
  const response = await fetchImpl(`https://${teamDomain}/cdn-cgi/access/certs`, { redirect: "error" });
  if (!response.ok) throw new AccessJwtError("ACCESS_KEYS_UNAVAILABLE");
  const document = await response.json();
  if (!Array.isArray(document?.keys)) throw new AccessJwtError("ACCESS_KEYS_UNAVAILABLE");
  const keys = new Map();
  for (const jwk of document.keys) {
    if (jwk?.kty !== "RSA" || typeof jwk.kid !== "string") continue;
    const key = await crypto.subtle.importKey(
      "jwk",
      { kty: "RSA", n: jwk.n, e: jwk.e, alg: "RS256", ext: true },
      { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
      false,
      ["verify"],
    );
    keys.set(jwk.kid, key);
  }
  jwksCache.set(teamDomain, { at: now, keys });
  return keys;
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

  let key = (await signingKeys(teamDomain, fetchImpl, now)).get(header.kid);
  if (!key) {
    // Access rotates keys; refetch once before refusing an unknown kid.
    jwksCache.delete(teamDomain);
    key = (await signingKeys(teamDomain, fetchImpl, now)).get(header.kid);
  }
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
