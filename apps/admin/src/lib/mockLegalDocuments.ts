/**
 * Fixture-only legal document store for Admin mock mode. It never writes to
 * the real API or customer surfaces; `/api/backend` bypasses this module.
 */
import type { LegalRevision } from "@/lib/legal/legalTypes";

type Input = { method: string; path: string[]; body: unknown | undefined };
type Result = { status: number; body: unknown };

const now = "2026-08-02T00:00:00.000Z";
const seed: LegalRevision[] = [
  {
    id: "legal-terms-draft",
    slug: "terms-of-service",
    type: "terms_of_service",
    title: "Terms of Service / ข้อกำหนดการให้บริการ",
    version: "2.2",
    effectiveAt: now,
    publishedAt: null,
    contentSha256: "fixture-terms-22",
    navigation: {
      profile: true,
      footer: true,
      labelEn: "Terms of Service",
      labelTh: "ข้อกำหนดการให้บริการ",
      order: 20,
    },
    markdown:
      "# Terms of Service\n\n# ข้อกำหนดการให้บริการ\n\nFixture-only bilingual legal content.",
    status: "draft",
    revision: 1,
    documentRevision: 1,
    updatedAt: now,
    updatedBy: "mock-admin@gogocash.co",
  },
  {
    id: "legal-privacy-draft",
    slug: "privacy-notice",
    type: "privacy_notice",
    title: "Privacy Notice / ประกาศความเป็นส่วนตัว",
    version: "3.1",
    effectiveAt: now,
    publishedAt: null,
    contentSha256: "fixture-privacy-31",
    navigation: {
      profile: true,
      footer: true,
      labelEn: "Privacy Notice",
      labelTh: "ประกาศความเป็นส่วนตัว",
      order: 10,
    },
    markdown:
      "# Privacy Notice\n\n# ประกาศความเป็นส่วนตัว\n\nFixture-only bilingual legal content.",
    status: "draft",
    revision: 1,
    documentRevision: 1,
    updatedAt: now,
    updatedBy: "mock-admin@gogocash.co",
  },
];

let documents = seed.map((item) => ({
  ...item,
  navigation: { ...item.navigation },
}));
const histories = new Map<string, LegalRevision[]>();

function clone(value: LegalRevision): LegalRevision {
  return { ...value, navigation: { ...value.navigation } };
}

export function __resetMockLegalDocumentsForTest() {
  documents = seed.map(clone);
  histories.clear();
}

function rawRevision(item: LegalRevision) {
  return {
    _id: item.id,
    slug: item.slug,
    type: item.type,
    title: item.title,
    version: item.version,
    effective_at: item.effectiveAt,
    published_at: item.publishedAt,
    content_sha256: item.contentSha256,
    navigation: {
      profile: item.navigation.profile,
      footer: item.navigation.footer,
      label_en: item.navigation.labelEn,
      label_th: item.navigation.labelTh,
      order: item.navigation.order,
    },
    markdown: item.markdown,
    publication_status: item.status,
    revision: item.revision,
    updatedAt: item.updatedAt,
    updated_by: item.updatedBy,
  };
}

function record(item: LegalRevision) {
  const entries = histories.get(item.slug) ?? [];
  histories.set(item.slug, [...entries, clone(item)]);
}

function bodyRecord(body: unknown): Record<string, unknown> {
  return typeof body === "object" && body !== null && !Array.isArray(body)
    ? (body as Record<string, unknown>)
    : {};
}

export function tryMockLegalDocumentsRequest(input: Input): Result | null {
  const { path } = input;
  if (path[0] !== "admin" || path[1] !== "legal-documents") return null;
  const method = input.method.toUpperCase();
  const slug = path[2];
  const index = documents.findIndex((item) => item.slug === slug);
  const current = index >= 0 ? documents[index] : undefined;

  if (method === "GET" && path.length === 2) {
    return {
      status: 200,
      body: {
        documents: documents.map((item) => ({
          slug: item.slug,
          type: item.type,
          revision: item.documentRevision,
        })),
        revisions: documents.map(rawRevision),
      },
    };
  }
  if (method === "GET" && path[3] === "history") {
    return {
      status: 200,
      body: { data: histories.get(slug) ?? (current ? [clone(current)] : []) },
    };
  }
  if (method === "GET" && path.length === 3) {
    return current
      ? { status: 200, body: clone(current) }
      : { status: 404, body: { message: "Legal document not found." } };
  }
  if (method === "POST" && path.length === 2) {
    const body = bodyRecord(input.body);
    if (
      typeof body.slug !== "string" ||
      documents.some((item) => item.slug === body.slug)
    ) {
      return {
        status: 400,
        body: { message: "A unique legal document slug is required." },
      };
    }
    const created = {
      ...seed[0],
      ...body,
      id: `legal-${body.slug}-draft`,
      status: "draft",
      revision: 1,
      publishedAt: null,
      contentSha256: "fixture-new",
      updatedAt: new Date().toISOString(),
    } as LegalRevision;
    documents = [...documents, created];
    record(created);
    return { status: 200, body: clone(created) };
  }
  if (!current)
    return { status: 404, body: { message: "Legal document not found." } };

  if (method === "POST" && path[3] === "drafts" && path.length === 4) {
    const body = bodyRecord(input.body);
    if (
      typeof body.version !== "string" ||
      typeof body.effectiveAt !== "string"
    ) {
      return {
        status: 400,
        body: { message: "Version and effectiveAt are required." },
      };
    }
    const next = {
      ...clone(current),
      id: `${current.slug}-draft-${current.revision + 1}`,
      version: body.version,
      effectiveAt: body.effectiveAt,
      status: "draft" as const,
      revision: current.revision + 1,
      publishedAt: null,
      updatedAt: new Date().toISOString(),
    };
    record(current);
    documents[index] = next;
    return { status: 200, body: clone(next) };
  }
  if (method === "PATCH" && path[3] === "drafts") {
    const body = bodyRecord(input.body);
    if (body.expectedRevision !== current.revision) {
      return {
        status: 409,
        body: { message: "This draft changed in another session. Reload it." },
      };
    }
    const next = {
      ...current,
      ...body,
      navigation:
        typeof body.navigation === "object" && body.navigation !== null
          ? {
              ...current.navigation,
              ...(body.navigation as Partial<LegalRevision["navigation"]>),
            }
          : current.navigation,
      revision: current.revision + 1,
      updatedAt: new Date().toISOString(),
    };
    delete (next as Record<string, unknown>).expectedRevision;
    documents[index] = next;
    return { status: 200, body: clone(next) };
  }
  if (method === "POST" && path[3] === "drafts" && path[5] === "publish") {
    const body = bodyRecord(input.body);
    if (
      body.expectedRevision !== current.revision ||
      typeof body.requestKey !== "string"
    ) {
      return {
        status: 409,
        body: {
          message: "Publication revision is stale or missing its request key.",
        },
      };
    }
    const scheduled = new Date(current.effectiveAt).getTime() > Date.now();
    const next = {
      ...current,
      status: scheduled ? ("scheduled" as const) : ("published" as const),
      publishedAt: scheduled ? null : new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    record(current);
    documents[index] = next;
    return { status: 200, body: clone(next) };
  }
  if (method === "POST" && path[3] === "versions" && path[5] === "cancel") {
    const body = bodyRecord(input.body);
    if (
      body.expectedRevision !== current.revision ||
      typeof body.reason !== "string" ||
      !body.reason.trim()
    ) {
      return {
        status: 409,
        body: { message: "Cancellation revision or reason is invalid." },
      };
    }
    if (current.status !== "scheduled") {
      return {
        status: 409,
        body: { message: "Only a scheduled revision can be cancelled." },
      };
    }
    const next = {
      ...current,
      status: "cancelled" as const,
      updatedAt: new Date().toISOString(),
    };
    documents[index] = next;
    return { status: 200, body: clone(next) };
  }
  if (method === "POST" && path[3] === "archive") {
    const body = bodyRecord(input.body);
    if (
      body.expectedRevision !== current.documentRevision ||
      typeof body.reason !== "string" ||
      !body.reason.trim()
    ) {
      return {
        status: 409,
        body: { message: "Archive revision or reason is invalid." },
      };
    }
    if (current.type !== "general") {
      return {
        status: 400,
        body: { message: "Required legal documents cannot be archived." },
      };
    }
    documents = documents.filter((item) => item.slug !== current.slug);
    return { status: 200, body: { slug: current.slug, archived: true } };
  }
  return {
    status: 404,
    body: { message: "Mock legal route not implemented." },
  };
}
