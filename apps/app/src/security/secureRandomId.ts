import { getRandomBytes, randomUUID } from "expo-crypto";

/**
 * Random ids from the platform CSPRNG, through expo-crypto (Hermes has no
 * `crypto` global).
 *
 * On web, expo-crypto's randomUUID calls `crypto.randomUUID()` directly, which
 * older engines (Safari before 15.4, Chrome before 92) and insecure origins do
 * not provide. Every engine the app runs on has `crypto.getRandomValues`, so a
 * v4 UUID is built from it instead of failing.
 */
export function secureRandomUUID(): string {
  try {
    return randomUUID();
  } catch {
    // Falls through to getRandomValues; if that is missing too, it throws.
  }
  const bytes = getRandomBytes(16);
  bytes[6] = (bytes[6]! & 0x0f) | 0x40; // version 4
  bytes[8] = (bytes[8]! & 0x3f) | 0x80; // RFC 4122 variant
  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0"));
  return [
    hex.slice(0, 4).join(""),
    hex.slice(4, 6).join(""),
    hex.slice(6, 8).join(""),
    hex.slice(8, 10).join(""),
    hex.slice(10, 16).join(""),
  ].join("-");
}

/**
 * The random part of a consent id (`c_<ts36>_<entropy>`). It identifies an
 * anonymous visitor's consent record and guards nothing, so when no CSPRNG
 * exists at all it degrades to Math.random rather than blocking the consent
 * banner and losing the PDPA record.
 */
export function consentIdEntropy(): string {
  try {
    return secureRandomUUID().replace(/-/g, "");
  } catch {
    const part = () => Math.random().toString(36).slice(2);
    return `${part()}${part()}`;
  }
}

let analyticsFallbackCounter = 0;

/**
 * The random part of an analytics session or journey id. These ids only
 * correlate events, but they still come from the CSPRNG: with none available
 * at all, a time-and-counter value keeps them unique in this process without
 * falling back to Math.random.
 */
export function analyticsIdEntropy(): string {
  try {
    return secureRandomUUID().replace(/-/g, "");
  } catch {
    analyticsFallbackCounter += 1;
    const now =
      typeof performance !== "undefined" &&
      typeof performance.now === "function"
        ? Math.floor(performance.now() * 1000)
        : 0;
    return `n${Date.now().toString(36)}${now.toString(36)}${analyticsFallbackCounter.toString(36)}`;
  }
}
