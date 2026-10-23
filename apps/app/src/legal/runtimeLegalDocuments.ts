export type LegalDocumentSlug = string;

export type RuntimeLegalDocument = {
  contentSha256: string;
  effectiveAt: string;
  markdown: string;
  publishedAt: string;
  slug: LegalDocumentSlug;
  title?: string;
  type?: "general" | "privacy_notice" | "terms_of_service";
  version: string;
};

/** A document's identity and digest, without its text. Enough to accept or cite it. */
export type LegalDocumentRevision = Omit<RuntimeLegalDocument, "markdown">;

export type LegalDocumentSummary = LegalDocumentRevision & {
  navigation: {
    footer: boolean;
    labelEn: string;
    labelTh: string;
    order: number;
    profile: boolean;
  };
  title: string;
  type: "general" | "privacy_notice" | "terms_of_service";
};

export type LegalDocumentStorage = {
  getItem(key: string): Promise<string | null>;
  removeItem(key: string): Promise<void>;
  setItem(key: string, value: string): Promise<void>;
};

const MAX_LEGAL_MARKDOWN_BYTES = 192 * 1024;
const SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const VERSION_RE = /^\d+\.\d+(?:\.\d+)?$/;
const SHA256_RE = /^[a-f0-9]{64}$/;
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const ISO_DATE_TIME_RE =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/;
const LEGAL_CACHE_PREFIX = "gogocash:legal-document:lkg:";

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function requiredString(
  source: Record<string, unknown>,
  camel: string,
  snake?: string,
): string {
  const value = source[camel] ?? (snake ? source[snake] : undefined);
  if (typeof value !== "string" || !value.trim()) {
    throw new Error(`Legal document ${camel} is required.`);
  }
  return value.trim();
}

export function canonicalizeLegalTimestamp(value: string): string {
  const candidate = ISO_DATE_RE.test(value) ? `${value}T00:00:00.000Z` : value;
  if (!ISO_DATE_RE.test(value) && !ISO_DATE_TIME_RE.test(value)) {
    throw new Error("Legal timestamp is invalid.");
  }
  const parsed = new Date(candidate);
  if (Number.isNaN(parsed.valueOf())) {
    throw new Error("Legal timestamp is invalid.");
  }
  const canonical = parsed.toISOString();
  if (ISO_DATE_RE.test(value) && canonical.slice(0, 10) !== value) {
    throw new Error("Legal timestamp is invalid.");
  }
  return canonical;
}

export function parseLegalDocumentIndexResponse(
  value: unknown,
): LegalDocumentSummary[] {
  const envelope = record(value);
  if (!envelope || !Array.isArray(envelope.documents)) {
    throw new Error("Legal document index must contain documents.");
  }
  const seen = new Set<string>();
  return envelope.documents
    .map((entry) => {
      const source = record(entry);
      if (!source) throw new Error("Legal document index entry is invalid.");
      const slug = requiredString(source, "slug");
      const version = requiredString(source, "version");
      const effectiveAt = requiredString(source, "effectiveAt");
      const publishedAt = requiredString(source, "publishedAt");
      const contentSha256 = requiredString(
        source,
        "contentSha256",
      ).toLowerCase();
      const title = requiredString(source, "title");
      const type = source.type;
      const navigation = record(source.navigation);
      if (!SLUG_RE.test(slug) || seen.has(slug))
        throw new Error("Legal document index slug is invalid or duplicated.");
      seen.add(slug);
      let canonicalEffectiveAt: string;
      try {
        canonicalEffectiveAt = canonicalizeLegalTimestamp(effectiveAt);
      } catch {
        throw new Error("Legal document index metadata is invalid.");
      }
      if (!VERSION_RE.test(version) || Number.isNaN(Date.parse(publishedAt))) {
        throw new Error("Legal document index metadata is invalid.");
      }
      if (!SHA256_RE.test(contentSha256))
        throw new Error("Legal document index SHA-256 is invalid.");
      if (
        type !== "general" &&
        type !== "privacy_notice" &&
        type !== "terms_of_service"
      ) {
        throw new Error("Legal document index type is invalid.");
      }
      const legalType = type as LegalDocumentSummary["type"];
      if (!navigation)
        throw new Error("Legal document navigation is required.");
      const labelEn = requiredString(navigation, "labelEn");
      const labelTh = requiredString(navigation, "labelTh");
      const profile = navigation.profile;
      const footer = navigation.footer;
      const order = navigation.order;
      if (
        typeof profile !== "boolean" ||
        typeof footer !== "boolean" ||
        typeof order !== "number" ||
        !Number.isSafeInteger(order)
      ) {
        throw new Error("Legal document navigation is invalid.");
      }
      return {
        contentSha256,
        effectiveAt: canonicalEffectiveAt,
        navigation: { footer, labelEn, labelTh, order, profile },
        publishedAt: new Date(publishedAt).toISOString(),
        slug,
        title,
        type: legalType,
        version,
      };
    })
    .sort(
      (a, b) =>
        a.navigation.order - b.navigation.order || a.slug.localeCompare(b.slug),
    );
}

export async function fetchLegalDocumentIndex(options: {
  baseUrl: string;
  fetchImpl?: typeof fetch;
  signal?: AbortSignal;
}): Promise<LegalDocumentSummary[]> {
  const response = await (options.fetchImpl ?? fetch)(
    `${options.baseUrl.replace(/\/+$/, "")}/legal-documents`,
    { headers: { Accept: "application/json" }, signal: options.signal },
  );
  if (!response.ok)
    throw new Error(
      `Legal document index request failed (${response.status}).`,
    );
  return parseLegalDocumentIndexResponse(await response.json());
}

function validateBilingualMarkdown(
  slug: string,
  markdown: string,
  version: string,
): void {
  if (new TextEncoder().encode(markdown).length > MAX_LEGAL_MARKDOWN_BYTES) {
    throw new Error("Legal document Markdown is too large.");
  }
  if (!markdown.includes("# ") || !/[\u0E00-\u0E7F]/u.test(markdown)) {
    throw new Error("Legal document must include English and Thai content.");
  }
  if (slug === "terms-of-service") {
    if (
      !markdown.includes("# Terms of Service") ||
      !markdown.includes("# เงื่อนไขการใช้งาน")
    ) {
      throw new Error("Terms of Service headings are missing.");
    }
  }
  if (slug === "privacy-notice" && !markdown.includes("# Privacy Notice")) {
    throw new Error("Privacy Notice heading is missing.");
  }
  if (
    !markdown.includes(`**Version:** ${version}`) ||
    !markdown.includes(`**เวอร์ชัน:** ${version}`)
  ) {
    throw new Error(
      "Legal document version metadata does not match its payload.",
    );
  }
}

/** A dependency-free UTF-8 SHA-256 for web and Hermes runtimes. */
export function sha256Hex(value: string): string {
  const bytes = new TextEncoder().encode(value);
  const bitLength = bytes.length * 8;
  const paddedLength = Math.ceil((bytes.length + 9) / 64) * 64;
  const message = new Uint8Array(paddedLength);
  message.set(bytes);
  message[bytes.length] = 0x80;
  const view = new DataView(message.buffer);
  view.setUint32(paddedLength - 8, Math.floor(bitLength / 0x100000000));
  view.setUint32(paddedLength - 4, bitLength >>> 0);

  const k = [
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1,
    0x923f82a4, 0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3,
    0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786,
    0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147,
    0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13,
    0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b,
    0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a,
    0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208,
    0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
  ];
  const h = [
    0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c,
    0x1f83d9ab, 0x5be0cd19,
  ];
  const w = new Uint32Array(64);
  const rotate = (input: number, bits: number) =>
    (input >>> bits) | (input << (32 - bits));

  for (let offset = 0; offset < message.length; offset += 64) {
    for (let index = 0; index < 16; index += 1)
      w[index] = view.getUint32(offset + index * 4);
    for (let index = 16; index < 64; index += 1) {
      const s0 =
        rotate(w[index - 15], 7) ^
        rotate(w[index - 15], 18) ^
        (w[index - 15] >>> 3);
      const s1 =
        rotate(w[index - 2], 17) ^
        rotate(w[index - 2], 19) ^
        (w[index - 2] >>> 10);
      w[index] = (w[index - 16] + s0 + w[index - 7] + s1) >>> 0;
    }
    let [a, b, c, d, e, f, g, hh] = h;
    for (let index = 0; index < 64; index += 1) {
      const s1 = rotate(e, 6) ^ rotate(e, 11) ^ rotate(e, 25);
      const choice = (e & f) ^ (~e & g);
      const temp1 = (hh + s1 + choice + k[index] + w[index]) >>> 0;
      const s0 = rotate(a, 2) ^ rotate(a, 13) ^ rotate(a, 22);
      const majority = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (s0 + majority) >>> 0;
      hh = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }
    h[0] = (h[0] + a) >>> 0;
    h[1] = (h[1] + b) >>> 0;
    h[2] = (h[2] + c) >>> 0;
    h[3] = (h[3] + d) >>> 0;
    h[4] = (h[4] + e) >>> 0;
    h[5] = (h[5] + f) >>> 0;
    h[6] = (h[6] + g) >>> 0;
    h[7] = (h[7] + hh) >>> 0;
  }
  return h.map((part) => part.toString(16).padStart(8, "0")).join("");
}

export async function parseLegalDocumentResponse(
  value: unknown,
  expectedSlug: LegalDocumentSlug,
): Promise<RuntimeLegalDocument> {
  if (!SLUG_RE.test(expectedSlug))
    throw new Error("Invalid legal document slug.");
  const source = record(value);
  if (!source) throw new Error("Legal document response must be an object.");
  const slug = requiredString(source, "slug");
  const version = requiredString(source, "version");
  const effectiveAt = requiredString(source, "effectiveAt", "effective_date");
  const publishedAt = requiredString(source, "publishedAt", "published_at");
  // RAW, never trimmed: contentSha256 covers the exact stored bytes (the
  // server canonicalizes newlines/NFC but does not trim), so trimming here
  // guarantees a permanent mismatch for any document carrying surrounding
  // whitespace and renders it "unavailable" on every device — the #1877
  // cookie-notice outage. Raw is also what gets cached, so the last-known-good
  // revalidation stays self-consistent.
  const markdownSource = source.markdown ?? source.content_markdown;
  if (typeof markdownSource !== "string" || !markdownSource.trim()) {
    throw new Error("Legal document markdown is required.");
  }
  const markdown = markdownSource;
  const contentSha256 = requiredString(
    source,
    "contentSha256",
    "content_sha256",
  ).toLowerCase();

  if (slug !== expectedSlug || !SLUG_RE.test(slug))
    throw new Error("Legal document slug mismatch.");
  if (!VERSION_RE.test(version))
    throw new Error("Legal document version is invalid.");
  let canonicalEffectiveAt: string;
  try {
    canonicalEffectiveAt = canonicalizeLegalTimestamp(effectiveAt);
  } catch {
    throw new Error("Legal document effectiveAt is invalid.");
  }
  if (Number.isNaN(Date.parse(publishedAt)))
    throw new Error("Legal document publishedAt is invalid.");
  if (!SHA256_RE.test(contentSha256))
    throw new Error("Legal document SHA-256 is invalid.");
  validateBilingualMarkdown(slug, markdown, version);
  if (sha256Hex(markdown) !== contentSha256)
    throw new Error("Legal document SHA-256 does not match Markdown.");

  const type = source.type;
  if (
    type !== undefined &&
    type !== "general" &&
    type !== "privacy_notice" &&
    type !== "terms_of_service"
  ) {
    throw new Error("Legal document type is invalid.");
  }
  return {
    contentSha256,
    effectiveAt: canonicalEffectiveAt,
    markdown,
    publishedAt: new Date(publishedAt).toISOString(),
    slug,
    ...(typeof source.title === "string" && source.title.trim()
      ? { title: source.title.trim() }
      : {}),
    ...(type ? { type } : {}),
    version,
  };
}

export async function fetchCurrentLegalDocument(options: {
  baseUrl: string;
  cached?: RuntimeLegalDocument;
  etag?: string;
  fetchImpl?: typeof fetch;
  signal?: AbortSignal;
  slug: LegalDocumentSlug;
}): Promise<{ document: RuntimeLegalDocument; etag?: string }> {
  const headers: Record<string, string> = { Accept: "application/json" };
  if (options.etag) headers["If-None-Match"] = options.etag;
  const response = await (options.fetchImpl ?? fetch)(
    `${options.baseUrl.replace(/\/+$/, "")}/legal-documents/${encodeURIComponent(options.slug)}/current`,
    { headers, signal: options.signal },
  );
  const etag = response.headers.get("ETag") ?? options.etag;
  if (response.status === 304 && options.cached)
    return { document: options.cached, ...(etag ? { etag } : {}) };
  if (!response.ok)
    throw new Error(`Legal document request failed (${response.status}).`);
  const document = await parseLegalDocumentResponse(
    await response.json(),
    options.slug,
  );
  return { document, ...(etag ? { etag } : {}) };
}

function storageKey(slug: LegalDocumentSlug): string {
  return `${LEGAL_CACHE_PREFIX}${slug}`;
}

export async function readLastKnownGoodLegalDocument(
  storage: LegalDocumentStorage,
  slug: LegalDocumentSlug,
): Promise<{ document: RuntimeLegalDocument; etag?: string } | null> {
  const key = storageKey(slug);
  try {
    const raw = await storage.getItem(key);
    if (!raw) return null;
    const envelope = record(JSON.parse(raw));
    if (!envelope) throw new Error("Invalid legal cache envelope.");
    const document = await parseLegalDocumentResponse(envelope.document, slug);
    const etag =
      typeof envelope.etag === "string" && envelope.etag.length <= 256
        ? envelope.etag
        : undefined;
    return { document, ...(etag ? { etag } : {}) };
  } catch {
    await storage.removeItem(key).catch(() => undefined);
    return null;
  }
}

export async function writeLastKnownGoodLegalDocument(
  storage: LegalDocumentStorage,
  document: RuntimeLegalDocument,
  etag?: string,
): Promise<void> {
  const validated = await parseLegalDocumentResponse(document, document.slug);
  await storage.setItem(
    storageKey(document.slug),
    JSON.stringify({ document: validated, ...(etag ? { etag } : {}) }),
  );
}

function versionParts(version: string): number[] {
  return version.split(".").map(Number);
}

export function selectNewerLegalDocument<T extends LegalDocumentRevision>(
  current: T,
  candidate: T,
): T {
  if (current.slug !== candidate.slug) return current;
  const currentParts = versionParts(current.version);
  const candidateParts = versionParts(candidate.version);
  for (
    let index = 0;
    index < Math.max(currentParts.length, candidateParts.length);
    index += 1
  ) {
    const difference =
      (candidateParts[index] ?? 0) - (currentParts[index] ?? 0);
    if (difference > 0) return candidate;
    if (difference < 0) return current;
  }
  // Same-version content must be immutable. Keep the first trusted copy if a
  // server or cache presents a conflicting digest.
  return candidate.contentSha256 === current.contentSha256
    ? candidate
    : current;
}
