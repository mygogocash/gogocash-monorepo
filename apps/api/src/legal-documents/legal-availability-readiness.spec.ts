import {
  LEGAL_PRIVACY_CONTENT_HASH_DRIFT,
  LEGAL_PRIVACY_REVISION_MISSING,
  LEGAL_TERMS_CONTENT_HASH_DRIFT,
  LEGAL_TERMS_NOT_PUBLISHED,
  LEGAL_TERMS_NOT_YET_EFFECTIVE,
  LEGAL_TERMS_REVISION_MISSING,
  legalAvailabilityReadiness,
  type LegalAvailabilityRecord,
} from './legal-availability-readiness';
import {
  PRIVACY_3_1_CONTENT_SHA256,
  TERMS_2_2_CONTENT_SHA256,
} from './legal-baseline-hashes';

const NOW = new Date('2026-08-02T00:00:00.000Z');
const EFFECTIVE_AT = new Date('2026-08-01T17:00:00.000Z');

const seededTerms: LegalAvailabilityRecord = {
  slug: 'terms-of-service',
  type: 'terms_of_service',
  version: '2.2',
  publication_status: 'published',
  effective_at: EFFECTIVE_AT,
  content_sha256: TERMS_2_2_CONTENT_SHA256,
};

const seededPrivacy: LegalAvailabilityRecord = {
  slug: 'privacy-notice',
  type: 'privacy_notice',
  version: '3.1',
  publication_status: 'published',
  effective_at: EFFECTIVE_AT,
  content_sha256: PRIVACY_3_1_CONTENT_SHA256,
};

describe('legal availability readiness', () => {
  it('reports ready with no blockers when both baselines are seeded and effective', () => {
    expect(
      legalAvailabilityReadiness([seededTerms, seededPrivacy], NOW),
    ).toEqual({
      ready: true,
      terms_effective: true,
      privacy_present: true,
      blockers: [],
    });
  });

  it('blocks on a missing Terms revision when the collection is empty', () => {
    const result = legalAvailabilityReadiness([], NOW);
    expect(result.ready).toBe(false);
    expect(result.terms_effective).toBe(false);
    expect(result.blockers).toEqual([
      LEGAL_TERMS_REVISION_MISSING,
      LEGAL_PRIVACY_REVISION_MISSING,
    ]);
  });

  it('blocks on an unpublished Terms revision when only a draft row exists', () => {
    const result = legalAvailabilityReadiness(
      [{ ...seededTerms, publication_status: 'draft' }, seededPrivacy],
      NOW,
    );
    expect(result.ready).toBe(false);
    expect(result.blockers).toEqual([LEGAL_TERMS_NOT_PUBLISHED]);
  });

  it('blocks on a misdated Terms revision whose effective_at is still in the future', () => {
    const result = legalAvailabilityReadiness(
      [
        { ...seededTerms, effective_at: new Date('2026-09-01T00:00:00.000Z') },
        seededPrivacy,
      ],
      NOW,
    );
    expect(result.ready).toBe(false);
    expect(result.blockers).toEqual([LEGAL_TERMS_NOT_YET_EFFECTIVE]);
  });

  it('blocks on baseline content drift when the seeded 2.2 hash does not match', () => {
    const result = legalAvailabilityReadiness(
      [{ ...seededTerms, content_sha256: 'a'.repeat(64) }, seededPrivacy],
      NOW,
    );
    expect(result.ready).toBe(false);
    expect(result.terms_effective).toBe(true);
    expect(result.blockers).toEqual([LEGAL_TERMS_CONTENT_HASH_DRIFT]);
  });

  it('blocks on a missing Privacy revision while Terms stays effective', () => {
    const result = legalAvailabilityReadiness([seededTerms], NOW);
    expect(result.ready).toBe(false);
    expect(result.terms_effective).toBe(true);
    expect(result.privacy_present).toBe(false);
    expect(result.blockers).toEqual([LEGAL_PRIVACY_REVISION_MISSING]);
  });

  it('stays ready when Privacy has moved past the 3.1 baseline to a published 3.2', () => {
    const result = legalAvailabilityReadiness(
      [
        seededTerms,
        {
          ...seededPrivacy,
          version: '3.2',
          content_sha256: 'c'.repeat(64),
        },
      ],
      NOW,
    );
    expect(result.privacy_present).toBe(true);
    expect(result.blockers).toEqual([]);
    expect(result.ready).toBe(true);
  });

  it('stays ready when Terms has moved past the 2.2 baseline to a published 2.3', () => {
    const result = legalAvailabilityReadiness(
      [
        { ...seededTerms, version: '2.3', content_sha256: 'd'.repeat(64) },
        seededPrivacy,
      ],
      NOW,
    );
    expect(result.ready).toBe(true);
    expect(result.terms_effective).toBe(true);
  });

  it('blocks on Privacy baseline content drift when the seeded 3.1 hash does not match', () => {
    const result = legalAvailabilityReadiness(
      [seededTerms, { ...seededPrivacy, content_sha256: 'e'.repeat(64) }],
      NOW,
    );
    expect(result.ready).toBe(false);
    expect(result.blockers).toEqual([LEGAL_PRIVACY_CONTENT_HASH_DRIFT]);
  });

  // #1907 made `<slug>-<market>` variants authorable, so rows of the same
  // `type` now arrive that are NOT the document this gate is about. Readiness
  // asserts the BASE documents are deployable — the exact pair
  // `currentTermsTarget` resolves against — so a variant must neither satisfy
  // a requirement nor raise a blocker.
  describe('market variants (#1907)', () => {
    const variantTerms: LegalAvailabilityRecord = {
      ...seededTerms,
      slug: 'terms-of-service-vn',
    };

    it('ignores a published variant while the base Terms are still a draft', () => {
      const result = legalAvailabilityReadiness(
        [
          { ...seededTerms, publication_status: 'draft' },
          variantTerms,
          seededPrivacy,
        ],
        NOW,
      );
      expect(result.ready).toBe(false);
      expect(result.terms_effective).toBe(false);
      expect(result.blockers).toEqual([LEGAL_TERMS_NOT_PUBLISHED]);
    });

    it('does not raise baseline drift for a variant reusing the baseline version number', () => {
      const result = legalAvailabilityReadiness(
        [
          seededTerms,
          seededPrivacy,
          // A Vietnamese 2.2 is different content by definition; hashing it
          // against the Thai baseline would 503 every deploy once counsel
          // delivers it.
          { ...variantTerms, content_sha256: 'f'.repeat(64) },
        ],
        NOW,
      );
      expect(result.blockers).toEqual([]);
      expect(result.ready).toBe(true);
    });

    it('does not let a published Privacy variant stand in for the base notice', () => {
      const result = legalAvailabilityReadiness(
        [seededTerms, { ...seededPrivacy, slug: 'privacy-policy-vn' }],
        NOW,
      );
      expect(result.privacy_present).toBe(false);
      expect(result.blockers).toEqual([LEGAL_PRIVACY_REVISION_MISSING]);
    });

    it('treats a slugless record as the base document', () => {
      const { slug: _terms, ...termsWithoutSlug } = seededTerms;
      const { slug: _privacy, ...privacyWithoutSlug } = seededPrivacy;
      expect(
        legalAvailabilityReadiness([termsWithoutSlug, privacyWithoutSlug], NOW)
          .ready,
      ).toBe(true);
    });
  });

  it('deduplicates a blocker raised by more than one drifted row', () => {
    const result = legalAvailabilityReadiness(
      [
        { ...seededTerms, content_sha256: 'a'.repeat(64) },
        { ...seededTerms, content_sha256: 'b'.repeat(64) },
        seededPrivacy,
      ],
      NOW,
    );
    expect(result.blockers).toEqual([LEGAL_TERMS_CONTENT_HASH_DRIFT]);
  });
});
