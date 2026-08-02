export type LegalDocumentType =
  | "terms_of_service"
  | "privacy_notice"
  | "general";

export type LegalRevisionStatus =
  | "draft"
  | "scheduled"
  | "published"
  | "cancelled";

export type LegalNavigation = {
  profile: boolean;
  footer: boolean;
  labelEn: string;
  labelTh: string;
  order: number;
};

export type LegalRevision = {
  id: string;
  slug: string;
  type: LegalDocumentType;
  title: string;
  version: string;
  effectiveAt: string;
  publishedAt: string | null;
  contentSha256: string;
  navigation: LegalNavigation;
  markdown: string;
  status: LegalRevisionStatus;
  revision: number;
  documentRevision: number;
  updatedAt: string;
  updatedBy: string;
};

export type CreateLegalDocumentInput = Pick<
  LegalRevision,
  | "slug"
  | "type"
  | "title"
  | "version"
  | "effectiveAt"
  | "markdown"
  | "navigation"
>;

export type UpdateLegalDraftInput = Pick<
  LegalRevision,
  "title" | "version" | "effectiveAt" | "markdown" | "navigation"
> & { expectedRevision: number };

export type LegalLifecycleInput = {
  expectedRevision: number;
  reason: string;
};
