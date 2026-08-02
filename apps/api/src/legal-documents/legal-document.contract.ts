export const LEGAL_DOCUMENT_TYPES = [
  'terms_of_service',
  'privacy_notice',
  'general',
] as const;
export type LegalDocumentType = (typeof LEGAL_DOCUMENT_TYPES)[number];

export const LEGAL_DOCUMENT_SLUG_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
export const LEGAL_DOCUMENT_MAX_SLUG_LENGTH = 80;
export const LEGAL_DOCUMENT_MAX_MARKDOWN_BYTES = 150 * 1024;

export type LegalDocumentNavigation = {
  profile: boolean;
  footer: boolean;
  labelEn: string;
  labelTh: string;
  order: number;
};

export type LegalDocumentPublic = {
  slug: string;
  type: LegalDocumentType;
  title: string;
  version: string;
  effectiveAt: string;
  publishedAt: string;
  contentSha256: string;
  navigation: LegalDocumentNavigation;
  markdown: string;
};
