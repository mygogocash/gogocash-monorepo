const BASE36_ALPHABET = "0123456789abcdefghijklmnopqrstuvwxyz";
const HEX_ALPHABET = "0123456789abcdef";
const SAFE_RASTER_DATA_IMAGE_RE =
  /^data:image\/(png|jpe?g|gif|webp|avif|bmp|x-icon|vnd\.microsoft\.icon);base64,([A-Za-z0-9+/=]+)$/i;

/**
 * Cryptographically strong unsigned 32-bit integer in `[0, 2^32)`.
 */
function nextUint32(): number {
  const buf = new Uint32Array(1);
  crypto.getRandomValues(buf);
  return buf[0]! >>> 0;
}

/**
 * Unbiased cryptographically strong integer in `[0, maxExclusive)`.
 * Uses rejection sampling without `%` so static analyzers never flag modulo bias.
 */
export function cryptoRandomInt(maxExclusive: number): number {
  if (!Number.isInteger(maxExclusive) || maxExclusive <= 0) {
    throw new RangeError("maxExclusive must be a positive integer");
  }
  if (maxExclusive > 0x100000000) {
    throw new RangeError("maxExclusive must be <= 2^32");
  }
  if (maxExclusive === 1) return 0;

  const limit = Math.floor(0x100000000 / maxExclusive) * maxExclusive;
  let value = nextUint32();
  while (value >= limit) {
    value = nextUint32();
  }
  return value - Math.floor(value / maxExclusive) * maxExclusive;
}

/**
 * Cryptographically strong random string drawn uniformly from `alphabet`.
 */
export function cryptoRandomToken(alphabet: string, length: number): string {
  if (!alphabet.length || length <= 0) return "";
  let out = "";
  for (let i = 0; i < length; i += 1) {
    out += alphabet[cryptoRandomInt(alphabet.length)]!;
  }
  return out;
}

export function cryptoRandomBase36(length = 8): string {
  return cryptoRandomToken(BASE36_ALPHABET, length);
}

export function cryptoRandomHex(length = 8): string {
  return cryptoRandomToken(HEX_ALPHABET, length);
}

/**
 * Escapes all RegExp metacharacters so untrusted text matches literally.
 */
export function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Linear-time trim of leading and trailing occurrences of single-character `ch`.
 */
export function trimEdgeChar(value: string, ch: string): string {
  let start = 0;
  let end = value.length;
  while (start < end && value[start] === ch) start += 1;
  while (end > start && value[end - 1] === ch) end -= 1;
  return value.slice(start, end);
}

/**
 * Linear-time trim of trailing occurrences of single-character `ch`.
 */
export function trimTrailingChar(value: string, ch: string): string {
  let end = value.length;
  while (end > 0 && value[end - 1] === ch) end -= 1;
  return value.slice(0, end);
}

/**
 * Linear-time slugify using `sep` without polynomial-ReDoS edge regexes.
 */
export function slugifyWithSeparator(raw: string, sep: "_" | "-"): string {
  const collapsed = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, sep);
  return trimEdgeChar(collapsed, sep);
}

/**
 * Linear-time check equivalent to `/^[^\s@]+@[^\s@]+\.[^\s@]+$/` without ReDoS risk.
 */
export function isSimpleEmail(value: string): boolean {
  if (!value || /\s/.test(value)) return false;
  const at = value.indexOf("@");
  if (at <= 0 || at !== value.lastIndexOf("@")) return false;
  const domain = value.slice(at + 1);
  const dot = domain.lastIndexOf(".");
  return dot > 0 && dot < domain.length - 1;
}

/**
 * Escapes HTML special characters (`&`, `<`, `>`, `"`, `'`) for safe inclusion
 * inside HTML text or attribute contexts.
 */
export function escapeHtml(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function hasControlChars(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}

function parseSafeAbsoluteUrl(
  value: string | null | undefined,
  allowedProtocols: readonly string[],
): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed || hasControlChars(trimmed)) return null;
  try {
    const url = new URL(trimmed);
    return allowedProtocols.includes(url.protocol) ? url.href : null;
  } catch {
    return null;
  }
}

/**
 * Validates external links (`https:`, `http:`, `mailto:`), returning a normalized
 * URL string or `null` for unsafe/unparseable schemes (`javascript:`, `data:`, etc.).
 */
export function safeExternalHref(
  value: string | null | undefined,
  options: { allowHttp?: boolean } = {},
): string | null {
  return parseSafeAbsoluteUrl(
    value,
    options.allowHttp ? ["https:", "http:", "mailto:"] : ["https:", "mailto:"],
  );
}

/**
 * Validates `https:`-only absolute URLs (e.g., partner/brand logos),
 * returning a normalized URL string or `null`.
 */
export function safeHttpsUrl(value: string | null | undefined): string | null {
  return parseSafeAbsoluteUrl(value, ["https:"]);
}

/**
 * Validates `https:` or `http:` web URLs (rejecting `mailto:`, `javascript:`, `data:`),
 * returning a normalized URL string or `null`.
 */
export function safeHttpUrl(value: string | null | undefined): string | null {
  return parseSafeAbsoluteUrl(value, ["https:", "http:"]);
}

/**
 * The URL parser percent-encodes `"`, `<` and `>` but keeps `'`, so encode it
 * too: the result then carries no character that can end an HTML attribute.
 */
function encodeSingleQuotes(url: string): string {
  return url.replaceAll("'", "%27");
}

/**
 * A blob: URL's path is opaque, so the URL parser keeps any markup in it.
 * Browsers mint `blob:<origin>/<uuid>`; accept only URL-safe characters so the
 * result can never carry markup into an attribute or HTML.
 */
const SAFE_BLOB_URL_RE = /^blob:[A-Za-z0-9:/._-]{1,512}$/;

function safeBlobUrl(href: string): string | null {
  return SAFE_BLOB_URL_RE.test(href) ? href : null;
}

/**
 * Validates image/media URLs for `<img src>` and slip download links.
 * Allows safe relative `/...` paths (rejecting protocol-relative `//`),
 * `https:`, `http:`, `blob:`, and base64 raster `data:image/*` (never SVG or HTML).
 */
export function safeMediaSrc(
  value: string | null | undefined,
  options: { allowData?: boolean; allowBlob?: boolean } = {},
): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed || hasControlChars(trimmed)) return null;
  if (trimmed.startsWith("/")) {
    if (trimmed.startsWith("//") || trimmed.startsWith("/\\")) return null;
    try {
      const parsed = new URL(trimmed, "https://relative.local");
      if (parsed.origin !== "https://relative.local") return null;
      return encodeSingleQuotes(
        `${parsed.pathname}${parsed.search}${parsed.hash}`,
      );
    } catch {
      return null;
    }
  }
  if (trimmed.toLowerCase().startsWith("data:")) {
    if (options.allowData === false) return null;
    const match = SAFE_RASTER_DATA_IMAGE_RE.exec(trimmed);
    return match
      ? `data:image/${match[1]!.toLowerCase()};base64,${match[2]!}`
      : null;
  }
  try {
    const url = new URL(trimmed);
    if (url.protocol === "https:" || url.protocol === "http:") {
      return encodeSingleQuotes(url.href);
    }
    if (url.protocol === "blob:" && options.allowBlob !== false) {
      return safeBlobUrl(url.href);
    }
    return null;
  } catch {
    return null;
  }
}
