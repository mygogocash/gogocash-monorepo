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
