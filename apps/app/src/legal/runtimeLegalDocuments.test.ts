import { createHash } from "node:crypto";

import { describe, expect, it, vi } from "vitest";

import {
  fetchCurrentLegalDocument,
  parseLegalDocumentResponse,
  parseLegalDocumentIndexResponse,
  readLastKnownGoodLegalDocument,
  selectNewerLegalDocument,
  writeLastKnownGoodLegalDocument,
  type LegalDocumentStorage,
} from "./runtimeLegalDocuments";

const termsMarkdown = `# Terms of Service

**Effective Date:** 2 August 2026
**Version:** 2.2

# เงื่อนไขการใช้งาน

**วันที่มีผลบังคับใช้:** 2 สิงหาคม 2569
**เวอร์ชัน:** 2.2`;

const digest = createHash("sha256").update(termsMarkdown).digest("hex");

function payload(overrides: Record<string, unknown> = {}) {
  return {
    slug: "terms-of-service",
    version: "2.2",
    effective_date: "2026-08-02T00:00:00.000Z",
    content_markdown: termsMarkdown,
    content_sha256: digest,
    published_at: "2026-08-02T00:00:00.000Z",
    ...overrides,
  };
}

function memoryStorage(initial: string | null = null): LegalDocumentStorage & {
  value: string | null;
} {
  return {
    value: initial,
    async getItem() {
      return this.value;
    },
    async setItem(_key, value) {
      this.value = value;
    },
    async removeItem() {
      this.value = null;
    },
  };
}

describe("runtime legal document validation", () => {
  it("accepts the exact slug, version, effective date, bilingual Markdown, and SHA-256", async () => {
    await expect(
      parseLegalDocumentResponse(payload(), "terms-of-service"),
    ).resolves.toMatchObject({
      slug: "terms-of-service",
      version: "2.2",
      effectiveAt: "2026-08-02T00:00:00.000Z",
      markdown: termsMarkdown,
      contentSha256: digest,
    });
  });

  it.each([
    ["wrong slug", { slug: "privacy-notice" }],
    ["invalid version", { version: "v2" }],
    ["invalid date", { effective_date: "02/08/2026" }],
    [
      "missing Thai half",
      { content_markdown: termsMarkdown.split("# เงื่อน")[0] },
    ],
    ["wrong digest", { content_sha256: "0".repeat(64) }],
  ])("rejects %s", async (_label, overrides) => {
    await expect(
      parseLegalDocumentResponse(payload(overrides), "terms-of-service"),
    ).rejects.toThrow();
  });

  it("hashes the raw markdown, so surrounding whitespace cannot brick a document (#1877)", async () => {
    // The server hashes the exact stored bytes and never trims. The seeded
    // Cookies Notice ended with "\n"; a parser that trims before hashing can
    // never match that hash, and the document renders "unavailable" on every
    // device. The raw string must also be what gets kept, so the
    // last-known-good cache revalidates against itself.
    const raw = `${termsMarkdown}\n`;
    const rawDigest = createHash("sha256").update(raw).digest("hex");
    await expect(
      parseLegalDocumentResponse(
        payload({ content_markdown: raw, content_sha256: rawDigest }),
        "terms-of-service",
      ),
    ).resolves.toMatchObject({ markdown: raw, contentSha256: rawDigest });
  });
});

describe("legal document index validation", () => {
  it("accepts safe arbitrary slugs and navigation metadata", () => {
    expect(
      parseLegalDocumentIndexResponse({
        documents: [
          {
            slug: "cashback-program-rules",
            type: "general",
            title: "Cashback Program Rules",
            version: "1.0",
            effectiveAt: "2026-08-03T09:30:00.000Z",
            publishedAt: "2026-08-02T00:00:00.000Z",
            contentSha256: "a".repeat(64),
            navigation: {
              profile: true,
              footer: false,
              labelEn: "Program rules",
              labelTh: "กฎของโปรแกรม",
              order: 30,
            },
          },
        ],
      }),
    ).toHaveLength(1);
  });

  it("preserves API-shaped scheduled effective timestamps", () => {
    const [document] = parseLegalDocumentIndexResponse({
      documents: [
        {
          slug: "cashback-program-rules",
          type: "general",
          title: "Cashback Program Rules",
          version: "1.0",
          effectiveAt: "2026-08-02T09:30:00+07:00",
          publishedAt: "2026-08-02T00:00:00.000Z",
          contentSha256: "a".repeat(64),
          navigation: {
            profile: true,
            footer: false,
            labelEn: "Program rules",
            labelTh: "กฎของโปรแกรม",
            order: 30,
          },
        },
      ],
    });
    expect(document?.effectiveAt).toBe("2026-08-02T02:30:00.000Z");
  });

  it("rejects path-like slugs", () => {
    expect(() =>
      parseLegalDocumentIndexResponse({
        documents: [
          {
            slug: "../terms",
            type: "general",
            title: "Bad",
            version: "1.0",
            effectiveAt: "2026-08-03T00:00:00.000Z",
            publishedAt: "2026-08-02T00:00:00.000Z",
            contentSha256: "a".repeat(64),
            navigation: {
              profile: false,
              footer: false,
              labelEn: "Bad",
              labelTh: "ผิด",
              order: 1,
            },
          },
        ],
      }),
    ).toThrow("slug");
  });
});

describe("runtime legal document transport", () => {
  it("sends If-None-Match and keeps the cached document on 304", async () => {
    const cached = await parseLegalDocumentResponse(
      payload(),
      "terms-of-service",
    );
    const fetchImpl = vi
      .fn()
      .mockResolvedValue(
        new Response(null, { status: 304, headers: { ETag: '"terms-2.2"' } }),
      );

    await expect(
      fetchCurrentLegalDocument({
        baseUrl: "https://api.gogocash.co",
        cached,
        etag: '"terms-2.2"',
        fetchImpl,
        slug: "terms-of-service",
      }),
    ).resolves.toEqual({ document: cached, etag: '"terms-2.2"' });
    expect(fetchImpl).toHaveBeenCalledWith(
      "https://api.gogocash.co/legal-documents/terms-of-service/current",
      expect.objectContaining({
        headers: { Accept: "application/json", "If-None-Match": '"terms-2.2"' },
      }),
    );
  });

  it("fails without replacing fallback when the network payload is invalid", async () => {
    const fetchImpl = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify(payload({ content_sha256: "0".repeat(64) })),
        {
          status: 200,
          headers: { "Content-Type": "application/json" },
        },
      ),
    );
    await expect(
      fetchCurrentLegalDocument({
        baseUrl: "https://api.gogocash.co/",
        fetchImpl,
        slug: "terms-of-service",
      }),
    ).rejects.toThrow("SHA-256");
  });
});

describe("last-known-good legal storage", () => {
  it("round-trips only a revalidated document and its ETag", async () => {
    const storage = memoryStorage();
    const document = await parseLegalDocumentResponse(
      payload(),
      "terms-of-service",
    );
    await writeLastKnownGoodLegalDocument(storage, document, '"terms-2.2"');
    await expect(
      readLastKnownGoodLegalDocument(storage, "terms-of-service"),
    ).resolves.toEqual({ document, etag: '"terms-2.2"' });
  });

  it("deletes corrupt or digest-mismatched storage instead of serving it", async () => {
    const storage = memoryStorage(
      JSON.stringify({ document: payload({ content_sha256: "0".repeat(64) }) }),
    );
    await expect(
      readLastKnownGoodLegalDocument(storage, "terms-of-service"),
    ).resolves.toBeNull();
    expect(storage.value).toBeNull();
  });
});

describe("legal version selection", () => {
  it("never downgrades the bundled document", async () => {
    const bundled = await parseLegalDocumentResponse(
      payload(),
      "terms-of-service",
    );
    const oldMarkdown = termsMarkdown.replaceAll("2.2", "2.1");
    const old = await parseLegalDocumentResponse(
      payload({
        version: "2.1",
        content_markdown: oldMarkdown,
        content_sha256: createHash("sha256").update(oldMarkdown).digest("hex"),
      }),
      "terms-of-service",
    );
    expect(selectNewerLegalDocument(bundled, old)).toBe(bundled);
  });
});
