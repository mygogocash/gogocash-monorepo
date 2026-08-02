import { currentPrivacyNoticeMarkdown } from "./currentPrivacyNoticeMarkdown";
import { currentTermsOfServiceMarkdown } from "./currentTermsOfServiceMarkdown";
import { sha256Hex, type RuntimeLegalDocument } from "./runtimeLegalDocuments";

function bundled(
  slug: string,
  type: RuntimeLegalDocument["type"],
  version: string,
  markdown: string,
  title: string,
): RuntimeLegalDocument {
  return {
    contentSha256: sha256Hex(markdown),
    effectiveAt: "2026-08-02T00:00:00.000Z",
    markdown,
    publishedAt: "2026-08-02T00:00:00.000Z",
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
