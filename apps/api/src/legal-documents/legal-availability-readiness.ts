import {
  PRIVACY_3_1_CONTENT_SHA256,
  TERMS_2_2_CONTENT_SHA256,
} from './legal-baseline-hashes';

export const LEGAL_TERMS_REVISION_MISSING = 'LEGAL_TERMS_REVISION_MISSING';
export const LEGAL_TERMS_NOT_YET_EFFECTIVE = 'LEGAL_TERMS_NOT_YET_EFFECTIVE';
export const LEGAL_TERMS_NOT_PUBLISHED = 'LEGAL_TERMS_NOT_PUBLISHED';
export const LEGAL_TERMS_CONTENT_HASH_DRIFT = 'LEGAL_TERMS_CONTENT_HASH_DRIFT';
export const LEGAL_PRIVACY_REVISION_MISSING = 'LEGAL_PRIVACY_REVISION_MISSING';
export const LEGAL_PRIVACY_CONTENT_HASH_DRIFT =
  'LEGAL_PRIVACY_CONTENT_HASH_DRIFT';

export interface LegalAvailabilityRecord {
  type?: string;
  version?: string;
  publication_status?: string;
  effective_at?: Date | string | null;
  content_sha256?: string | null;
}

export interface LegalAvailabilityReadiness {
  ready: boolean;
  terms_effective: boolean;
  privacy_present: boolean;
  blockers: string[];
}

// Single source of truth: LegalDocumentService imports this so a status added
// here can never make readiness report healthy while currentTermsTarget() 503s.
export const PUBLIC_STATUSES = ['published', 'scheduled'] as const;
const TERMS_BASELINE_VERSION = '2.2';
const PRIVACY_BASELINE_VERSION = '3.1';

function effectiveAtMs(value: LegalAvailabilityRecord['effective_at']): number {
  if (!value) return Number.NaN;
  return new Date(value).getTime();
}

function isPublic(revision: LegalAvailabilityRecord): boolean {
  const status = String(revision.publication_status);
  return PUBLIC_STATUSES.some((allowed) => allowed === status);
}

export function legalAvailabilityReadiness(
  revisions: LegalAvailabilityRecord[],
  now: Date = new Date(),
): LegalAvailabilityReadiness {
  const nowMs = now.getTime();
  const blockers: string[] = [];

  const terms = revisions.filter(
    (revision) => revision.type === 'terms_of_service',
  );
  const publicTerms = terms.filter(isPublic);
  const effectiveTerms = publicTerms.filter(
    (revision) => effectiveAtMs(revision.effective_at) <= nowMs,
  );

  if (terms.length === 0) {
    blockers.push(LEGAL_TERMS_REVISION_MISSING);
  } else if (publicTerms.length === 0) {
    blockers.push(LEGAL_TERMS_NOT_PUBLISHED);
  } else if (effectiveTerms.length === 0) {
    blockers.push(LEGAL_TERMS_NOT_YET_EFFECTIVE);
  }

  const driftedBaseline = terms.some(
    (revision) =>
      revision.version === TERMS_BASELINE_VERSION &&
      revision.content_sha256 !== TERMS_2_2_CONTENT_SHA256,
  );
  if (driftedBaseline) blockers.push(LEGAL_TERMS_CONTENT_HASH_DRIFT);

  const privacy = revisions.filter(
    (revision) => revision.type === 'privacy_notice',
  );
  // Version-agnostic on purpose: pinning presence to a single baseline version
  // would turn the next published Privacy notice (3.2, 3.3, ...) into a
  // deploy-blocking "missing" verdict. Hash pinning stays scoped to the known
  // baseline revision so tampering with 3.1 is still caught.
  const privacyPresent = privacy.some(isPublic);
  if (!privacyPresent) blockers.push(LEGAL_PRIVACY_REVISION_MISSING);

  const privacyDrifted = privacy.some(
    (revision) =>
      revision.version === PRIVACY_BASELINE_VERSION &&
      revision.content_sha256 !== PRIVACY_3_1_CONTENT_SHA256,
  );
  if (privacyDrifted) blockers.push(LEGAL_PRIVACY_CONTENT_HASH_DRIFT);

  const uniqueBlockers = [...new Set(blockers)];
  return {
    ready: uniqueBlockers.length === 0,
    terms_effective: effectiveTerms.length > 0,
    privacy_present: privacyPresent,
    blockers: uniqueBlockers,
  };
}
