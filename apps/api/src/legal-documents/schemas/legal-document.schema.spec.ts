import { LegalDocumentSchema } from './legal-document.schema';
import { LegalDocumentRevisionSchema } from './legal-document-revision.schema';
import { TermsAcceptanceSchema } from './terms-acceptance.schema';
import { model, Types } from 'mongoose';
import { TermsDecisionSchema } from './terms-decision.schema';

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

  it('lets one market variant per type coexist with the base singleton (#1907)', () => {
    expect(LegalDocumentSchema.path('market')).toBeDefined();
    expect(LegalDocumentSchema.indexes()).toEqual(
      expect.arrayContaining([
        expect.arrayContaining([
          { singleton_key: 1, market: 1 },
          expect.objectContaining({
            unique: true,
            // A partial filter, not `sparse`: a compound sparse index still
            // indexes a `general` document that happens to carry a market,
            // which would cap general documents at one per market.
            partialFilterExpression: { singleton_key: { $exists: true } },
          }),
        ]),
      ]),
    );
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

  it('keeps every Terms decision in a non-unique append-only timeline', () => {
    expect(TermsDecisionSchema.path('decision')?.options.enum).toEqual([
      'accepted',
      'not_now',
    ]);
    expect(TermsDecisionSchema.indexes()).toEqual(
      expect.arrayContaining([
        expect.arrayContaining([
          { user_id: 1, decided_at: -1 },
          expect.not.objectContaining({ unique: true }),
        ]),
      ]),
    );
    for (const path of [
      'user_id',
      'version',
      'content_sha256',
      'decision',
      'decided_at',
      'source',
    ]) {
      expect(TermsDecisionSchema.path(path)?.options.immutable).toBe(true);
    }
  });

  it('rejects update and delete attempts against the decision model', async () => {
    const schema = TermsDecisionSchema.clone();
    schema.set('bufferCommands', false);
    const DecisionModel = model(
      `TermsDecisionMutationProbe${Date.now()}`,
      schema,
    );
    const id = new Types.ObjectId();

    await expect(
      DecisionModel.updateOne({ _id: id }, { $set: { decision: 'not_now' } }),
    ).rejects.toThrow('Terms decision events are immutable');
    await expect(DecisionModel.deleteOne({ _id: id })).rejects.toThrow(
      'Terms decision events are immutable',
    );
    const decision = new DecisionModel({
      _id: id,
      user_id: new Types.ObjectId(),
      version: '2.2',
      content_sha256: 'a'.repeat(64),
      decision: 'accepted',
      decided_at: new Date(),
      source: 'registration',
    });
    await expect(decision.deleteOne()).rejects.toThrow(
      'Terms decision events are immutable',
    );
    await expect(
      DecisionModel.bulkWrite([
        {
          updateOne: {
            filter: { _id: id },
            update: { $set: { decision: 'not_now' } },
          },
        },
      ]),
    ).rejects.toThrow('Terms decision events are immutable');
  });
});
