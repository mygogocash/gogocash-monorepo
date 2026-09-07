const supportedProtocols = new Set(["http:", "https:"]);

function parseGoLinkUrl(value: string): URL | null {
  const trimmedValue = value.trim();

  if (!trimmedValue || /\s/.test(trimmedValue)) {
    return null;
  }

  for (const candidate of [trimmedValue, `https://${trimmedValue}`]) {
    try {
      const parsedUrl = new URL(candidate);

      if (supportedProtocols.has(parsedUrl.protocol) && parsedUrl.hostname.includes(".")) {
        return parsedUrl;
      }
    } catch {
      // Keep trying the normalized candidate before deciding the pasted value is invalid.
    }
  }

  return null;
}

export function isValidGoLinkUrl(value: string): boolean {
  return parseGoLinkUrl(value) !== null;
}

/**
 * Whether a rejected GoGoLink value looks like a BRAND NAME rather than a
 * malformed link — "agoda", "Shopee", "central world".
 *
 * Reported 2026-09-03: a member typed a brand name expecting GoGoLink to find
 * the shop, and got "Please paste a valid product or shop link", which reads as
 * "your link is broken" when they never had a link. GoGoLink is URL-only by
 * construction (`parseGoLinkUrl` requires a dotted hostname, and the anti-spoof
 * host gates in golinkResolve depend on that), so this does NOT make brand
 * names valid — `isValidGoLinkUrl("shopee")` stays false, as
 * `golink-feature-parity.test.ts` pins. It only lets the caller say something
 * true: brand names are found through search, not through paste.
 *
 * Deliberately narrow. Anything carrying a dot, a slash, or a scheme is a
 * failed LINK and keeps the existing invalid-link message; only plain words
 * qualify.
 */
export function looksLikeGoLinkBrandName(value: string): boolean {
  const trimmed = value.trim();

  if (!trimmed || trimmed.length > 40) {
    return false;
  }
  if (/[./\\:@?#]/.test(trimmed)) {
    return false;
  }

  // \p{M} is load-bearing: Thai vowel signs and tone marks are combining MARKS,
  // not letters, so "ลาซาด้า" fails a letters-only class and a Thai member gets
  // the wrong error. Same for Vietnamese diacritics in decomposed form.
  return /^[\p{L}\p{N}][\p{L}\p{M}\p{N}\s'&-]*$/u.test(trimmed);
}

/**
 * #1410 — the schemed form of a pasted link, or null when it is not a valid
 * GoGoLink URL at all.
 *
 * The paste validator above deliberately accepts scheme-less values, but every
 * downstream #1410 gate (`goLinkTargetRequiresResolution`, `safeHttpUrl`, the
 * server preview walk) requires an explicit http(s) scheme. Consumers on the
 * resolution and click-out paths must normalize first, or a scheme-less short
 * link walks past every gate and mints against an opaque token.
 */
export function normalizeGoLinkUrl(value: string): string | null {
  return parseGoLinkUrl(value)?.toString() ?? null;
}

export function getGoLinkSourceHost(value: string): string {
  return parseGoLinkUrl(value)?.hostname.replace(/^www\./i, "") ?? "";
}
