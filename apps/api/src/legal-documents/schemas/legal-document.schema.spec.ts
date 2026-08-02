import { LegalDocumentSchema } from './legal-document.schema';
import { LegalDocumentRevisionSchema } from './legal-document-revision.schema';
import { TermsAcceptanceSchema } from './terms-acceptance.schema';

describe('legal publishing schema invariants', () => {
  it('uniquely owns a slug and fences document archive revisions', () => {
    const indexes = LegalDocumentSchema.indexes();
    expect(indexes).toEqual(
      expect.arrayContaining([
        expect.arrayContaining([
          { slug: 1 },
          expect.objectContaining({ unique: true }),
        ]),
      ]),
    );
    expect(LegalDocumentSchema.path('revision')).toBeDefined();
  });

  it('prevents duplicate public versions and publish idempotency keys', () => {
    const indexes = LegalDocumentRevisionSchema.indexes();
    expect(indexes).toEqual(
      expect.arrayContaining([
        expect.arrayContaining([
          { slug: 1, version: 1 },
          expect.objectContaining({ unique: true }),
        ]),
        expect.arrayContaining([
          { publish_request_key: 1 },
          expect.objectContaining({ unique: true, sparse: true }),
        ]),
        expect.arrayContaining([
          { slug: 1 },
          expect.objectContaining({
            unique: true,
            partialFilterExpression: { publication_status: 'draft' },
          }),
        ]),
      ]),
    );
  });

  it('keeps acceptance evidence append-only and idempotent per exact content', () => {
    expect(TermsAcceptanceSchema.indexes()).toEqual(
      expect.arrayContaining([
        expect.arrayContaining([
          { user_id: 1, version: 1, content_sha256: 1 },
          expect.objectContaining({ unique: true }),
        ]),
      ]),
    );
  });
});
