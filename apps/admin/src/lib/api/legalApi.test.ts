import { beforeEach, describe, expect, it, vi } from "vitest";

const mockClient = vi.hoisted(() => ({
  get: vi.fn(),
  post: vi.fn(),
  patch: vi.fn(),
}));
vi.mock("@/lib/axios/client", () => ({ default: mockClient }));

import {
  archiveLegalDocument,
  cancelScheduledLegalRevision,
  cloneLegalDraft,
  createLegalDocument,
  getLegalDocuments,
  publishLegalDraft,
  updateLegalDraft,
} from "./legalApi";

const navigation = {
  profile: true,
  footer: true,
  labelEn: "Terms of Service",
  labelTh: "ข้อกำหนดการให้บริการ",
  order: 20,
};
const revision = {
  id: "legal-terms-22",
  slug: "terms-of-service",
  type: "terms_of_service" as const,
  title: "Terms of Service / ข้อกำหนดการให้บริการ",
  version: "2.2",
  effectiveAt: "2026-08-02T00:00:00.000Z",
  publishedAt: null,
  contentSha256: "abc",
  navigation,
  markdown: "# Terms / ข้อกำหนด",
  status: "draft" as const,
  revision: 1,
  documentRevision: 1,
  updatedAt: "2026-08-02T00:00:00.000Z",
  updatedBy: "admin@gogocash.co",
};

describe("legal API transport", () => {
  beforeEach(() => vi.clearAllMocks());

  it("normalizes the real admin library response", async () => {
    mockClient.get.mockResolvedValue({
      data: {
        documents: [{ slug: revision.slug, type: revision.type, revision: 1 }],
        revisions: [
          {
            _id: revision.id,
            slug: revision.slug,
            type: revision.type,
            title: revision.title,
            version: revision.version,
            effective_at: revision.effectiveAt,
            published_at: null,
            content_sha256: revision.contentSha256,
            navigation: {
              profile: true,
              footer: true,
              label_en: navigation.labelEn,
              label_th: navigation.labelTh,
              order: 20,
            },
            markdown: revision.markdown,
            publication_status: "draft",
            revision: 1,
            updatedAt: revision.updatedAt,
            updated_by: revision.updatedBy,
          },
        ],
      },
    });
    await expect(getLegalDocuments()).resolves.toEqual([revision]);
    expect(mockClient.get).toHaveBeenCalledWith("/admin/legal-documents");
  });

  it("creates a document and clones a versioned draft", async () => {
    mockClient.post.mockResolvedValue({ data: revision });
    const create = {
      slug: revision.slug,
      type: revision.type,
      title: revision.title,
      version: revision.version,
      effectiveAt: revision.effectiveAt,
      markdown: revision.markdown,
      navigation,
    };
    const clone = {
      version: "2.3",
      effectiveAt: "2026-09-01T00:00:00.000Z",
    };
    await createLegalDocument(create);
    await cloneLegalDraft(revision.slug, clone);
    expect(mockClient.post).toHaveBeenNthCalledWith(
      1,
      "/admin/legal-documents",
      create,
    );
    expect(mockClient.post).toHaveBeenNthCalledWith(
      2,
      `/admin/legal-documents/${revision.slug}/drafts`,
      clone,
    );
  });

  it("updates and publishes with optimistic concurrency and idempotency", async () => {
    mockClient.patch.mockResolvedValue({ data: revision });
    mockClient.post.mockResolvedValue({ data: revision });
    const update = {
      expectedRevision: 1,
      title: revision.title,
      version: revision.version,
      effectiveAt: revision.effectiveAt,
      markdown: revision.markdown,
      navigation,
    };
    await updateLegalDraft(revision.slug, revision.id, update);
    await publishLegalDraft(revision.slug, revision.id, {
      expectedRevision: 1,
      requestKey: "publish-terms-22",
    });
    expect(mockClient.patch).toHaveBeenCalledWith(
      `/admin/legal-documents/${revision.slug}/drafts/${revision.id}`,
      update,
    );
    expect(mockClient.post).toHaveBeenCalledWith(
      `/admin/legal-documents/${revision.slug}/drafts/${revision.id}/publish`,
      { expectedRevision: 1, requestKey: "publish-terms-22" },
    );
  });

  it("sends an audited reason for cancel and archive controls", async () => {
    mockClient.post.mockResolvedValue({ data: revision });
    const input = {
      expectedRevision: 1,
      reason: "Replaced after legal review",
    };
    await cancelScheduledLegalRevision(revision.slug, revision.version, input);
    await archiveLegalDocument(revision.slug, input);
    expect(mockClient.post).toHaveBeenNthCalledWith(
      1,
      `/admin/legal-documents/${revision.slug}/versions/${revision.version}/cancel`,
      input,
    );
    expect(mockClient.post).toHaveBeenNthCalledWith(
      2,
      `/admin/legal-documents/${revision.slug}/archive`,
      input,
    );
  });
});
