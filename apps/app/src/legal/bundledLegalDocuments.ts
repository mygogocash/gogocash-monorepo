import { currentPrivacyNoticeMarkdown } from "./currentPrivacyNoticeMarkdown";
import { currentTermsOfServiceMarkdown } from "./currentTermsOfServiceMarkdown";
import { sha256Hex, type RuntimeLegalDocument } from "./runtimeLegalDocuments";

const TERMS_EFFECTIVE_AT = "2026-08-01T17:00:00.000Z";
const PRIVACY_32_EFFECTIVE_AT = "2026-09-04T17:00:00.000Z";

function bundled(
  slug: string,
  type: RuntimeLegalDocument["type"],
  version: string,
  markdown: string,
  title: string,
  effectiveAt: string,
): RuntimeLegalDocument {
  return {
    contentSha256: sha256Hex(markdown),
    effectiveAt,
    markdown,
    publishedAt: effectiveAt,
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
    "3.2",
    currentPrivacyNoticeMarkdown,
    "Privacy Notice",
    PRIVACY_32_EFFECTIVE_AT,
  ),
  "terms-of-service": bundled(
    "terms-of-service",
    "terms_of_service",
    "2.2",
    currentTermsOfServiceMarkdown,
    "Terms of Service",
    TERMS_EFFECTIVE_AT,
  ),
} as const satisfies Record<string, RuntimeLegalDocument>;

export type BundledLegalDocumentSlug = keyof typeof bundledLegalDocuments;

export function getBundledLegalDocument(
  slug: string,
): RuntimeLegalDocument | undefined {
  return bundledLegalDocuments[slug as BundledLegalDocumentSlug];
}
