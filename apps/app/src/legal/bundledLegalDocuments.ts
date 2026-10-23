import type {
  LegalDocumentRevision,
  RuntimeLegalDocument,
} from "./runtimeLegalDocuments";

const TERMS_EFFECTIVE_AT = "2026-08-01T17:00:00.000Z";
// Bangkok midnight of the notice's own "Effective Date" line (21 October 2026).
const PRIVACY_33_EFFECTIVE_AT = "2026-10-20T17:00:00.000Z";

/*
 * The revisions this build ships, without their text (#3929). Every page needs
 * the revision (footer links, the re-acceptance gate, sign-up evidence); only a
 * legal page needs the 244 KB of text, so it loads on demand below.
 *
 * `contentSha256` is the digest of the text `loadBundledLegalDocument` returns.
 * bundledLegalDocuments.test.ts fails if the two drift, so editing a text means
 * updating its digest here.
 */
export type BundledLegalDocumentSlug = "privacy-notice" | "terms-of-service";

export const bundledLegalDocuments: Record<
  BundledLegalDocumentSlug,
  LegalDocumentRevision
> = {
  "privacy-notice": {
    contentSha256:
      "4634efa6552a16e5270d7818ff29c86e96b019b045d28fb8c9eb72ffbb164d6a",
    effectiveAt: PRIVACY_33_EFFECTIVE_AT,
    publishedAt: PRIVACY_33_EFFECTIVE_AT,
    slug: "privacy-notice",
    title: "Privacy Notice",
    type: "privacy_notice",
    version: "3.3",
  },
  "terms-of-service": {
    contentSha256:
      "9b59603a1ff3551c7f5d599176f21fc7812552b1d9693c91e8b4df9475387454",
    effectiveAt: TERMS_EFFECTIVE_AT,
    publishedAt: TERMS_EFFECTIVE_AT,
    slug: "terms-of-service",
    title: "Terms of Service",
    type: "terms_of_service",
    version: "2.2",
  },
};

export function getBundledLegalDocumentRevision(
  slug: string,
): LegalDocumentRevision | undefined {
  return bundledLegalDocuments[slug as BundledLegalDocumentSlug];
}

// Literal specifiers, so Metro can give each text its own web chunk.
const bundledText: Record<BundledLegalDocumentSlug, () => Promise<string>> = {
  "privacy-notice": async () =>
    (await import("./currentPrivacyNoticeMarkdown")).currentPrivacyNoticeMarkdown,
  "terms-of-service": async () =>
    (await import("./currentTermsOfServiceMarkdown")).currentTermsOfServiceMarkdown,
};

/** The bundled copy with its text. On web the text is a separate chunk, fetched on first call. */
export async function loadBundledLegalDocument(
  slug: string,
): Promise<RuntimeLegalDocument | undefined> {
  const revision = getBundledLegalDocumentRevision(slug);
  if (!revision) return undefined;
  const markdown = await bundledText[slug as BundledLegalDocumentSlug]();
  return { ...revision, markdown };
}
