export type LegalType =
  | "general"
  | "terms_of_service"
  | "privacy_notice";

export type PublicationStatus =
  | "draft"
  | "scheduled"
  | "published"
  | "cancelled";

export interface LegalNavigation {
  profile: boolean;
  footer: boolean;
  label_en: string;
  label_th: string;
  order: number;
}

export const DEFAULT_NAVIGATION: LegalNavigation = {
  profile: false,
  footer: false,
  label_en: "",
  label_th: "",
  order: 0,
};

export interface LegalDocumentRow {
  _id: string;
  slug: string;
  type: LegalType;
  singleton_key?: string;
  market?: string;
  revision: number;
  archived_at: Date | null;
  archived_by?: string;
  createdAt: Date;
  updatedAt: Date;
}

export interface LegalRevisionRow {
  _id: string;
  slug: string;
  type: LegalType;
  title: string;
  version: string;
  effective_at: Date;
  markdown: string;
  content_sha256: string;
  publication_status: PublicationStatus;
  revision: number;
  navigation: LegalNavigation;
  created_by: string;
  updated_by: string;
  published_at?: Date;
  published_by?: string;
  publish_request_key?: string;
  publish_payload_hash?: string;
  cancelled_at?: Date;
  cancelled_by?: string;
  cancellation_reason?: string;
  createdAt: Date;
  updatedAt: Date;
}

export interface CreateDocumentInput {
  slug: string;
  type: LegalType;
  version: string;
  title: string;
  markdown: string;
  content_sha256: string;
  effective_at: Date;
  navigation: LegalNavigation;
  actor_id: string;
  market?: string;
}

export interface CreateNextDraftInput {
  slug: string;
  type: LegalType;
  version: string;
  title: string;
  markdown: string;
  content_sha256: string;
  effective_at: Date;
  navigation: LegalNavigation;
  actor_id: string;
}

export interface UpdateDraftInput {
  slug: string;
  id: string;
  expectedRevision: number;
  actor_id: string;
  patch: Partial<{
    title: string;
    version: string;
    effective_at: Date;
    navigation: LegalNavigation;
    markdown: string;
    content_sha256: string;
  }>;
}

export interface PublishDraftInput {
  slug: string;
  id: string;
  expectedRevision: number;
  requestKey: string;
  payloadHash: string;
  actor_id: string;
  now: Date;
}

export interface CancelScheduledInput {
  slug: string;
  version: string;
  expectedRevision: number;
  actor_id: string;
  reason: string;
  now: Date;
}

export interface ArchiveDocumentInput {
  slug: string;
  expectedRevision: number;
  actor_id: string;
  now: Date;
}

export interface AcceptTermsInput {
  userId: string;
  version: string;
  contentSha256: string;
  now: Date;
}

export interface LegalStore {
  createDocument(input: CreateDocumentInput): Promise<LegalRevisionRow>;
  createNextDraft(input: CreateNextDraftInput): Promise<LegalRevisionRow>;
  updateDraft(input: UpdateDraftInput): Promise<LegalRevisionRow | null>;
  publishDraft(input: PublishDraftInput): Promise<LegalRevisionRow | null>;
  cancelScheduled(
    input: CancelScheduledInput,
  ): Promise<LegalRevisionRow | null>;
  archiveDocument(
    input: ArchiveDocumentInput,
  ): Promise<LegalDocumentRow | null>;
  acceptTerms(input: AcceptTermsInput): Promise<void>;
  findRevision(id: string): Promise<LegalRevisionRow | null>;
  findDocument(slug: string): Promise<LegalDocumentRow | null>;
  insertUser(id: string): Promise<void>;
  getUserTerms(id: string): Promise<{
    terms_version_accepted?: string;
    terms_content_sha256_accepted?: string;
    terms_accepted_at?: Date;
  } | null>;
  countDecisions(): Promise<number>;
}
