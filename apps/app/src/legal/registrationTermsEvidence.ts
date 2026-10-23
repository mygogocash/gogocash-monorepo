import type { LegalDocumentRevision } from "./runtimeLegalDocuments";

export type RegistrationTermsEvidence = {
  terms_content_sha256: string;
  terms_version: string;
};

const VERSION_RE = /^\d+\.\d+(?:\.\d+)?$/;
const SHA256_RE = /^[a-f0-9]{64}$/;

/** Only validated runtime documents can become registration evidence. */
export function getRegistrationTermsEvidence(
  document: LegalDocumentRevision | null,
): RegistrationTermsEvidence | undefined {
  if (
    document?.slug !== "terms-of-service" ||
    document.type !== "terms_of_service" ||
    !VERSION_RE.test(document.version) ||
    !SHA256_RE.test(document.contentSha256)
  ) {
    return undefined;
  }
  return {
    terms_content_sha256: document.contentSha256,
    terms_version: document.version,
  };
}
