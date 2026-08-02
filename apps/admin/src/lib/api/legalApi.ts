import client from "@/lib/axios/client";
import type {
  CreateLegalDocumentInput,
  LegalDocumentType,
  LegalLifecycleInput,
  LegalRevision,
  LegalRevisionStatus,
  UpdateLegalDraftInput,
} from "@/lib/legal/legalTypes";

export type {
  CreateLegalDocumentInput,
  LegalLifecycleInput,
  LegalNavigation,
  LegalRevision,
  UpdateLegalDraftInput,
} from "@/lib/legal/legalTypes";

type RawRevision = Record<string, unknown>;

function stringValue(value: unknown, fallback = ""): string {
  return typeof value === "string" ? value : fallback;
}

function normalizeRevision(raw: RawRevision): LegalRevision | null {
  const slug = stringValue(raw.slug);
  const id = stringValue(raw.id ?? raw._id);
  const type = stringValue(raw.type);
  if (
    !slug ||
    !id ||
    !["terms_of_service", "privacy_notice", "general"].includes(type)
  ) {
    return null;
  }
  const navigation =
    typeof raw.navigation === "object" && raw.navigation !== null
      ? (raw.navigation as Record<string, unknown>)
      : {};
  return {
    id,
    slug,
    type: type as LegalDocumentType,
    title: stringValue(raw.title),
    version: stringValue(raw.version),
    effectiveAt: stringValue(raw.effectiveAt ?? raw.effective_at),
    publishedAt: stringValue(raw.publishedAt ?? raw.published_at) || null,
    contentSha256: stringValue(raw.contentSha256 ?? raw.content_sha256),
    navigation: {
      profile: navigation.profile === true,
      footer: navigation.footer === true,
      labelEn: stringValue(navigation.labelEn ?? navigation.label_en),
      labelTh: stringValue(navigation.labelTh ?? navigation.label_th),
      order: typeof navigation.order === "number" ? navigation.order : 0,
    },
    markdown: stringValue(raw.markdown),
    status: stringValue(
      raw.status ?? raw.publication_status,
      "draft",
    ) as LegalRevisionStatus,
    revision: typeof raw.revision === "number" ? raw.revision : 0,
    documentRevision: 0,
    updatedAt: stringValue(raw.updatedAt ?? raw.updated_at),
    updatedBy: stringValue(raw.updatedBy ?? raw.updated_by, "Unknown admin"),
  };
}

function requireRevision(payload: unknown): LegalRevision {
  if (typeof payload !== "object" || payload === null) {
    throw new Error("The legal document API returned an invalid revision.");
  }
  const revision = normalizeRevision(payload as RawRevision);
  if (!revision) {
    throw new Error("The legal document API returned an invalid revision.");
  }
  return revision;
}

export async function getLegalDocuments(): Promise<LegalRevision[]> {
  const { data } = await client.get("/admin/legal-documents");
  if (typeof data !== "object" || data === null) return [];
  const revisions = (data as { revisions?: unknown }).revisions;
  const documents = (data as { documents?: unknown }).documents;
  if (!Array.isArray(revisions)) return [];
  const documentRevisions = new Map<string, number>();
  if (Array.isArray(documents)) {
    for (const definition of documents) {
      if (typeof definition !== "object" || definition === null) continue;
      const row = definition as Record<string, unknown>;
      if (typeof row.slug === "string" && typeof row.revision === "number") {
        documentRevisions.set(row.slug, row.revision);
      }
    }
  }
  return revisions.flatMap((raw) => {
    if (typeof raw !== "object" || raw === null) return [];
    const revision = normalizeRevision(raw as RawRevision);
    return revision
      ? [
          {
            ...revision,
            documentRevision: documentRevisions.get(revision.slug) ?? 0,
          },
        ]
      : [];
  });
}

export async function createLegalDocument(
  input: CreateLegalDocumentInput,
): Promise<LegalRevision> {
  const { data } = await client.post<LegalRevision>(
    "/admin/legal-documents",
    input,
  );
  return requireRevision(data);
}

export async function cloneLegalDraft(
  slug: string,
  input: { version: string; effectiveAt: string },
): Promise<LegalRevision> {
  const { data } = await client.post<LegalRevision>(
    `/admin/legal-documents/${slug}/drafts`,
    input,
  );
  return requireRevision(data);
}

export async function updateLegalDraft(
  slug: string,
  id: string,
  input: UpdateLegalDraftInput,
): Promise<LegalRevision> {
  const { data } = await client.patch<LegalRevision>(
    `/admin/legal-documents/${slug}/drafts/${id}`,
    input,
  );
  return requireRevision(data);
}

export async function publishLegalDraft(
  slug: string,
  id: string,
  input: { expectedRevision: number; requestKey: string },
): Promise<LegalRevision> {
  const { data } = await client.post<LegalRevision>(
    `/admin/legal-documents/${slug}/drafts/${id}/publish`,
    input,
  );
  return requireRevision(data);
}

export async function cancelScheduledLegalRevision(
  slug: string,
  version: string,
  input: LegalLifecycleInput,
): Promise<LegalRevision> {
  const { data } = await client.post<LegalRevision>(
    `/admin/legal-documents/${slug}/versions/${version}/cancel`,
    input,
  );
  return requireRevision(data);
}

export async function archiveLegalDocument(
  slug: string,
  input: LegalLifecycleInput,
): Promise<unknown> {
  const { data } = await client.post(
    `/admin/legal-documents/${slug}/archive`,
    input,
  );
  return data;
}
