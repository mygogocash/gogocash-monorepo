import { currentPrivacyNoticeMarkdown } from "./currentPrivacyNoticeMarkdown";
import { currentTermsOfServiceMarkdown } from "./currentTermsOfServiceMarkdown";
import { sha256Hex, type RuntimeLegalDocument } from "./runtimeLegalDocuments";

const CURRENT_LEGAL_EFFECTIVE_AT = "2026-08-01T17:00:00.000Z";

function bundled(
  slug: string,
  type: RuntimeLegalDocument["type"],
  version: string,
  markdown: string,
  title: string,
): RuntimeLegalDocument {
  return {
    contentSha256: sha256Hex(markdown),
    effectiveAt: CURRENT_LEGAL_EFFECTIVE_AT,
    markdown,
    publishedAt: CURRENT_LEGAL_EFFECTIVE_AT,
    slug,
    title,
    type,
    version,
  };
}

export const bundledLegalDocuments = {
  "privacy-notice": bundled(
    "privacy-notice",
    "privacy_notice",
    "3.1",
    currentPrivacyNoticeMarkdown,
    "Privacy Notice",
  ),
  "terms-of-service": bundled(
    "terms-of-service",
    "terms_of_service",
    "2.2",
    currentTermsOfServiceMarkdown,
    "Terms of Service",
  ),
} as const satisfies Record<string, RuntimeLegalDocument>;

export type BundledLegalDocumentSlug = keyof typeof bundledLegalDocuments;

export function getBundledLegalDocument(
  slug: string,
): RuntimeLegalDocument | undefined {
  return bundledLegalDocuments[slug as BundledLegalDocumentSlug];
}
