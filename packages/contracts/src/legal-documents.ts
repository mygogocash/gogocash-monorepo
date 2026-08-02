export const LEGAL_DOCUMENT_TYPES = [
  "terms_of_service",
  "privacy_notice",
  "general",
] as const;

export type LegalDocumentType = (typeof LEGAL_DOCUMENT_TYPES)[number];

export interface LegalDocumentNavigation {
  profile: boolean;
  footer: boolean;
  labelEn: string;
  labelTh: string;
  order: number;
}

export interface LegalDocumentSummary {
  slug: string;
  type: LegalDocumentType;
  title: string;
  version: string;
  effectiveAt: string;
  publishedAt: string;
  contentSha256: string;
  navigation: LegalDocumentNavigation;
}

export interface LegalDocumentContent extends LegalDocumentSummary {
  markdown: string;
}

export interface LegalDocumentIndexResponse {
  documents: LegalDocumentSummary[];
}

export interface LegalTermsAcceptanceTarget {
  version: string;
  contentSha256: string;
  effectiveAt: string;
}

export interface LegalTermsAcceptedEvidence {
  version: string;
  contentSha256: string | null;
  acceptedAt: string | null;
}

export interface LegalTermsAcceptanceStatusResponse {
  required: boolean;
  grandfathered: boolean;
  current: LegalTermsAcceptanceTarget | null;
  accepted: LegalTermsAcceptedEvidence | null;
}

export interface AcceptLegalTermsRequest {
  version: string;
  contentSha256: string;
}

export const LEGAL_DOCUMENT_SLUG_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
export const LEGAL_DOCUMENT_MAX_SLUG_LENGTH = 80;
export const LEGAL_DOCUMENT_MAX_MARKDOWN_BYTES = 150 * 1024;
