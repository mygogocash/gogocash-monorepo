/**
 * Verifies the API's HS-signed JWTs exactly as the API does: @nestjs/jwt
 * 12.0.2 over jsonwebtoken 9.0.3 (jws 4 and jwa 2 underneath), called with a
 * string secret and no verify options. Every quirk below is that stack's:
 *
 * - the token must match jws's /^[a-zA-Z0-9\-_]+?\.[a-zA-Z0-9\-_]+?\.([a-zA-Z0-9\-_]+)?$/
 *   and have a signature;
 * - the header is decoded with Node's lenient base64 into latin1 and must be
 *   truthy JSON; the payload is decoded as UTF-8 and parsed as JSON when it
 *   is an object (or must parse when the header says typ "JWT");
 * - alg must be HS256, HS384 or HS512 (the default list for a secret key);
 * - the HMAC key is the UTF-8 bytes of the secret, untrimmed, and the
 *   signature is compared as canonical base64url text, not as bytes;
 * - nbf and exp are optional, must be numbers when present, and have zero
 *   tolerance: reject when nbf > now or now >= exp, now in whole seconds.
 *
 * packages/workers-kernel/test/hs-jwt.spec.ts verifies a generated corpus
 * with this function and with jsonwebtoken itself, and requires the same
 * verdict and the same claims for every token.
 */

const JWS_PATTERN = /^[a-zA-Z0-9\-_]+?\.[a-zA-Z0-9\-_]+?\.([a-zA-Z0-9\-_]+)?$/;
const HS_HASH = { HS256: "SHA-256", HS384: "SHA-384", HS512: "SHA-512" } as const;
type HsAlgorithm = keyof typeof HS_HASH;

export type HsVerifyFailure =
  | "malformed"
  | "signature_required"
  | "secret_required"
  | "algorithm"
  | "signature"
  | "nbf_invalid"
  | "not_before"
  | "exp_invalid"
  | "expired";

export type HsVerifyResult =
  | { readonly ok: true; readonly header: unknown; readonly payload: unknown }
  | { readonly ok: false; readonly reason: HsVerifyFailure };

const BASE64_VALUES = (() => {
  const values = new Int8Array(128).fill(-1);
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  for (let index = 0; index < alphabet.length; index += 1) values[alphabet.charCodeAt(index)] = index;
  values["-".charCodeAt(0)] = 62;
  values["_".charCodeAt(0)] = 63;
  return values;
})();

/**
 * Node's Buffer.from(text, "base64") for the jws alphabet: both base64 and
 * base64url digits, no padding needed, leftover bits dropped (so a final
 * digit that is not canonical still decodes, and a lone trailing digit adds
 * nothing).
 */
export function nodeBase64Bytes(text: string): Uint8Array {
  const bytes: number[] = [];
  let buffer = 0;
  let bits = 0;
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index);
    const value = code < 128 ? BASE64_VALUES[code] : -1;
    if (value < 0) break;
    buffer = (buffer << 6) | value;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      bytes.push((buffer >> bits) & 0xff);
    }
  }
  return Uint8Array.from(bytes);
}

function latin1(bytes: Uint8Array): string {
  let text = "";
  for (const byte of bytes) text += String.fromCharCode(byte);
  return text;
}

function safeJsonParse(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

function base64UrlCanonical(bytes: ArrayBuffer): string {
  let binary = "";
  for (const byte of new Uint8Array(bytes)) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/=/g, "").replace(/\+/g, "-").replace(/\//g, "_");
}

function sameText(a: string, b: string): boolean {
  // jwa compares with a constant-time buffer-equal; length leaks either way.
  if (a.length !== b.length) return false;
  let difference = 0;
  for (let index = 0; index < a.length; index += 1) difference |= a.charCodeAt(index) ^ b.charCodeAt(index);
  return difference === 0;
}

const keyCache = new Map<string, CryptoKey>();

async function hmacKey(secret: string, hash: string): Promise<CryptoKey> {
  const cacheKey = `${hash}\u0000${secret}`;
  let key = keyCache.get(cacheKey);
  if (!key) {
    key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash }, false, ["sign"]);
    keyCache.set(cacheKey, key);
  }
  return key;
}

/** Epoch milliseconds for any clock this verifier can be given: 2001-09-09 or later. */
export const MIN_EPOCH_MS = 1e12;

/**
 * @param token the bearer token as received
 * @param secret the API's signing secret (JWT_SECRET or JWT_ADMIN_SECRET), as
 *   the raw env string; must be an HMAC secret, not PEM key material
 * @param nowMs the current time in milliseconds; any other value rejects, since
 *   `exp` and `nbf` would otherwise be compared with a clock that never expires
 */
export async function verifyNestHs(token: unknown, secret: string, nowMs: number = Date.now()): Promise<HsVerifyResult> {
  if (!Number.isFinite(nowMs) || nowMs <= MIN_EPOCH_MS) throw new Error("verifyNestHs: nowMs must be epoch milliseconds");
  const fail = (reason: HsVerifyFailure): HsVerifyResult => ({ ok: false, reason });
  if (typeof token !== "string" || token === "") return fail("malformed");
  const parts = token.split(".");
  if (parts.length !== 3) return fail("malformed");
  if (!JWS_PATTERN.test(token)) return fail("malformed");

  const header = safeJsonParse(latin1(nodeBase64Bytes(parts[0])));
  if (!header) return fail("malformed");
  let payload: unknown = new TextDecoder().decode(nodeBase64Bytes(parts[1]));
  // jws parses the payload when the header says typ "JWT" (and throws if it
  // cannot); jsonwebtoken then parses any payload that is still a string and
  // keeps the result if it is an object.
  if ((header as { typ?: unknown }).typ === "JWT") {
    payload = safeJsonParse(payload as string);
    if (payload === undefined) return fail("malformed");
  }
  if (typeof payload === "string") {
    const parsed = safeJsonParse(payload);
    if (parsed !== null && typeof parsed === "object") payload = parsed;
  }

  if (parts[2].trim() === "") return fail("signature_required");
  if (!secret) return fail("secret_required");
  const alg = (header as { alg?: unknown }).alg;
  if (typeof alg !== "string" || !Object.hasOwn(HS_HASH, alg)) return fail("algorithm");

  const key = await hmacKey(secret, HS_HASH[alg as HsAlgorithm]);
  const mac = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`${parts[0]}.${parts[1]}`));
  if (!sameText(parts[2], base64UrlCanonical(mac))) return fail("signature");

  // jsonwebtoken reads payload.nbf / payload.exp; a JSON null payload throws there.
  if (payload === null) return fail("malformed");
  const claims = payload as { nbf?: unknown; exp?: unknown };
  const now = Math.floor(nowMs / 1000);
  if (claims.nbf !== undefined) {
    if (typeof claims.nbf !== "number") return fail("nbf_invalid");
    if (claims.nbf > now) return fail("not_before");
  }
  if (claims.exp !== undefined) {
    if (typeof claims.exp !== "number") return fail("exp_invalid");
    if (now >= claims.exp) return fail("expired");
  }
  return { ok: true, header, payload };
}
