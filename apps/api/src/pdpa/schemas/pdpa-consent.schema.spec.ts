import { Types, model } from 'mongoose';
import { PdpaConsentSchema } from './pdpa-consent.schema';

/**
 * #2230 — consent evidence is append-only by GUARANTEE, not by one service's
 * discipline. The same repo already decided terms decisions needed
 * schema-level immutability (`TermsDecisionSchema`); consent rows carry the
 * same evidentiary weight.
 *
 * One legitimate exception exists and is pinned here: the #1465 account-link
 * bridge inserts identity rows through a `$setOnInsert`-only upsert
 * (`linkConsentToUser`). That operation can only INSERT or no-op — it cannot
 * change an existing row — so allowing exactly that shape keeps the
 * append-only property intact.
 */
describe('PdpaConsentSchema immutability', () => {
  const probeModel = () => {
    const schema = PdpaConsentSchema.clone();
    schema.set('bufferCommands', false);
    return model(
      `PdpaConsentMutationProbe${Date.now()}${Math.random()}`,
      schema,
    );
  };
  const IMMUTABLE = 'PDPA consent records are immutable';

  it('records the notice version so a row can say WHICH policy was agreed to', () => {
    expect(PdpaConsentSchema.path('policyVersion')).toBeDefined();
    // Optional on purpose: legacy rows are version-unknown, and a default
    // would fabricate evidence.
    expect(PdpaConsentSchema.path('policyVersion')?.options.required).not.toBe(
      true,
    );
  });

  it('rejects every mutating operation against consent rows', async () => {
    const Probe = probeModel();
    const id = new Types.ObjectId();

    await expect(
      Probe.updateOne({ _id: id }, { $set: { method: 'EDITED' } }),
    ).rejects.toThrow(IMMUTABLE);
    await expect(
      Probe.updateMany({}, { $set: { method: 'EDITED' } }),
    ).rejects.toThrow(IMMUTABLE);
    await expect(
      Probe.replaceOne({ _id: id }, { consentId: 'x', method: 'y' }),
    ).rejects.toThrow(IMMUTABLE);
    await expect(
      Probe.findOneAndReplace({ _id: id }, { consentId: 'x', method: 'y' }),
    ).rejects.toThrow(IMMUTABLE);
    await expect(Probe.deleteOne({ _id: id })).rejects.toThrow(IMMUTABLE);
    await expect(Probe.deleteMany({})).rejects.toThrow(IMMUTABLE);
  });

  it('rejects a findOneAndUpdate that could modify an existing row', async () => {
    const Probe = probeModel();
    const id = new Types.ObjectId();

    // $set mutates; upsert alone does not make it safe.
    await expect(
      Probe.findOneAndUpdate(
        { _id: id },
        { $set: { method: 'EDITED' } },
        { upsert: true },
      ),
    ).rejects.toThrow(IMMUTABLE);
    // $setOnInsert without upsert is a plain no-op update; reject rather than
    // normalise, so a buggy caller is heard.
    await expect(
      Probe.findOneAndUpdate({ _id: id }, { $setOnInsert: { method: 'x' } }),
    ).rejects.toThrow(IMMUTABLE);
    // Mixing $setOnInsert with a mutating operator must not slip through.
    await expect(
      Probe.findOneAndUpdate(
        { _id: id },
        { $setOnInsert: { method: 'x' }, $set: { locale: 'th' } },
        { upsert: true },
      ),
    ).rejects.toThrow(IMMUTABLE);
  });

  it('allows the account-link insert-or-noop upsert shape through', async () => {
    const Probe = probeModel();

    // Insert-only: $setOnInsert as the sole operator, with upsert. The guard
    // must not throw; with no database connected the query then fails on the
    // connection instead — assert the failure is NOT the immutability guard.
    await expect(
      Probe.findOneAndUpdate(
        { consentId: 'install-1', method: 'ACCOUNT_LINK' },
        { $setOnInsert: { consentId: 'install-1', method: 'ACCOUNT_LINK' } },
        { upsert: true, setDefaultsOnInsert: true, returnDocument: 'after' },
      ),
    ).rejects.not.toThrow(IMMUTABLE);
  });

  it('allows authorized ACCOUNT_LINK detachment on account erasure (#2292)', async () => {
    const Probe = probeModel();
    const id = new Types.ObjectId();

    // Authorized detachment: targets only ACCOUNT_LINK rows for a specific userId
    // with allowAccountLinkPurge=true. Connection error expected, NOT IMMUTABLE.
    await expect(
      Probe.deleteMany({ userId: id, method: 'ACCOUNT_LINK' }, {
        allowAccountLinkPurge: true,
      } as never),
    ).rejects.not.toThrow(IMMUTABLE);

    // Missing explicit allowAccountLinkPurge flag must be rejected
    await expect(
      Probe.deleteMany({ userId: id, method: 'ACCOUNT_LINK' }),
    ).rejects.toThrow(IMMUTABLE);

    // Targeting non-ACCOUNT_LINK consent decisions must be rejected even with flag
    await expect(
      Probe.deleteMany({ userId: id, method: 'BANNER' }, {
        allowAccountLinkPurge: true,
      } as never),
    ).rejects.toThrow(IMMUTABLE);

    // Unscoped deleteMany without userId must be rejected even with flag
    await expect(
      Probe.deleteMany({ method: 'ACCOUNT_LINK' }, {
        allowAccountLinkPurge: true,
      } as never),
    ).rejects.toThrow(IMMUTABLE);
  });

  it('does not deduplicate decision rows (append-only timeline, not upserted state)', () => {
    const uniqueIndexes = PdpaConsentSchema.indexes().filter(
      ([, options]) => (options as { unique?: boolean }).unique,
    );
    expect(uniqueIndexes).toEqual([]);
  });
});
