import { Types } from 'mongoose';

import { DuplicateKeyError } from 'src/data-access/duplicate-key.error';
import type { TransactionToken } from 'src/data-access/transaction.port';
import { expectPlainRow } from 'src/test-support/mongo-port-contract';

import type {
  LegalCancelPatch,
  LegalDefinitionInsert,
  LegalDocumentsPort,
  LegalDraftPatch,
  LegalPublishPatch,
  LegalRevisionInsert,
} from './legal-documents.port';

/**
 * The contract every LegalDocumentsPort keeps (#6396 Part 7).
 * A throwing stub fails these tests. The MongoDB adapter and the fake both pass.
 */
export interface LegalDocumentsContractHarness {
  port(): LegalDocumentsPort;
  run<T>(fn: (tx: TransactionToken) => Promise<T>): Promise<T>;
  reset(): Promise<void>;
  seedDocument(doc: Record<string, unknown>): Promise<void>;
  seedRevision(doc: Record<string, unknown>): Promise<void>;
  storedDocuments(): Promise<Array<Record<string, unknown>>>;
  storedRevisions(): Promise<Array<Record<string, unknown>>>;
  brokenPort(): LegalDocumentsPort;
}

const SLUG = 'programme-notes-ph';
const OTHER = 'privacy-notice-ph';

function id(n: number): Types.ObjectId {
  return new Types.ObjectId(
    `64b0d000000000000000${n.toString(16).padStart(4, '0')}`,
  );
}

function definition(
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    _id: id(1),
    slug: SLUG,
    type: 'general',
    revision: 0,
    archived_at: null,
    ...overrides,
  };
}

function revision(
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    _id: id(2),
    slug: SLUG,
    type: 'general',
    title: 'Notes',
    version: '1.0',
    effective_at: new Date('2026-10-01T05:00:00.000Z'),
    markdown: 'body',
    content_sha256: 'a'.repeat(64),
    publication_status: 'published',
    revision: 0,
    navigation: {
      profile: true,
      footer: false,
      label_en: 'Notes',
      label_th: 'Mga Tala',
      order: 1,
    },
    createdAt: new Date('2026-10-01T05:00:00.000Z'),
    updatedAt: new Date('2026-10-01T05:00:00.000Z'),
    ...overrides,
  };
}

function insertDefinition(
  overrides: Partial<LegalDefinitionInsert> = {},
): LegalDefinitionInsert {
  return {
    slug: 'fresh-notes-ph',
    type: 'general',
    revision: 0,
    archived_at: null,
    ...overrides,
  };
}

function insertRevision(
  overrides: Partial<LegalRevisionInsert> = {},
): LegalRevisionInsert {
  return {
    slug: 'fresh-notes-ph',
    type: 'general',
    title: 'Fresh',
    version: '1.0',
    effective_at: new Date('2026-10-01T05:00:00.000Z'),
    markdown: 'body',
    content_sha256: 'b'.repeat(64),
    publication_status: 'draft',
    revision: 0,
    navigation: {
      profile: true,
      footer: false,
      label_en: 'Fresh',
      label_th: 'Bago',
      order: 1,
    },
    created_by: 'admin-1',
    updated_by: 'admin-1',
    ...overrides,
  };
}

const draftPatch: LegalDraftPatch = { updated_by: 'admin-2', title: 'Edited' };
const publishPatch: LegalPublishPatch = {
  publication_status: 'published',
  published_at: new Date('2026-11-15T05:00:00.000Z'),
  published_by: 'admin-1',
  publish_request_key: 'publish-1',
  publish_payload_hash: 'c'.repeat(64),
};
const cancelPatch: LegalCancelPatch = {
  publication_status: 'cancelled',
  cancelled_at: new Date('2026-11-15T05:00:00.000Z'),
  cancelled_by: 'admin-1',
  cancellation_reason: 'recorded',
};

function slugs(rows: Array<Record<string, unknown>>): unknown[] {
  return rows.map((row) => row.slug);
}

export function describeLegalDocumentsPortContract(
  name: string,
  harness: () => LegalDocumentsContractHarness,
): void {
  describe(`LegalDocumentsPort contract: ${name}`, () => {
    let h: LegalDocumentsContractHarness;

    beforeEach(async () => {
      h = harness();
      await h.reset();
    });

    it('lists only an active slug and skips an archived definition', async () => {
      await h.seedDocument(definition());
      await h.seedDocument(
        definition({
          _id: id(3),
          slug: OTHER,
          archived_at: new Date('2026-08-01T05:00:00.000Z'),
        }),
      );
      const rows = await h.port().listActiveSlugs();
      expectPlainRow(rows);
      // select('slug') still returns _id. The service reads only slug.
      expect(rows).toEqual([{ _id: id(1), slug: SLUG }]);
    });

    it('finds a public version and excludes each other predicate', async () => {
      const now = new Date('2026-11-15T05:00:00.000Z');
      await h.seedRevision(revision());
      await h.seedRevision(
        revision({ _id: id(3), slug: OTHER, version: '1.1' }),
      );
      await h.seedRevision(revision({ _id: id(4), version: '1.2' }));
      await h.seedRevision(
        revision({ _id: id(5), version: '1.3', publication_status: 'draft' }),
      );
      await h.seedRevision(
        revision({
          _id: id(6),
          version: '1.4',
          effective_at: new Date('2026-12-01T05:00:00.000Z'),
        }),
      );
      const found = await h.port().findPublicVersion(SLUG, '1.0', now);
      expectPlainRow(found);
      expect(found?.version).toBe('1.0');
      await expect(
        h.port().findPublicVersion(SLUG, '9.9', now),
      ).resolves.toBeNull();
      await expect(
        h.port().findPublicVersion(OTHER, '1.0', now),
      ).resolves.toBeNull();
      await expect(
        h.port().findPublicVersion(SLUG, '1.3', now),
      ).resolves.toBeNull();
      await expect(
        h.port().findPublicVersion(SLUG, '1.4', now),
      ).resolves.toBeNull();
    });

    it('sorts admin documents by slug and revisions by slug then createdAt', async () => {
      await h.seedDocument(definition({ _id: id(1), slug: 'c-ph' }));
      await h.seedDocument(definition({ _id: id(3), slug: 'a-ph' }));
      await h.seedDocument(definition({ _id: id(4), slug: 'b-ph' }));
      await h.seedRevision(
        revision({
          _id: id(5),
          slug: 'b-ph',
          version: '1.0',
          createdAt: new Date('2026-10-02T05:00:00.000Z'),
        }),
      );
      await h.seedRevision(
        revision({
          _id: id(6),
          slug: 'a-ph',
          version: '1.0',
          createdAt: new Date('2026-10-01T05:00:00.000Z'),
        }),
      );
      await h.seedRevision(
        revision({
          _id: id(7),
          slug: 'a-ph',
          version: '1.1',
          createdAt: new Date('2026-10-03T05:00:00.000Z'),
        }),
      );
      const documents = await h.port().listAdminDocuments();
      const revisions = await h.port().listAdminRevisions();
      expectPlainRow(documents);
      expectPlainRow(revisions);
      expect(slugs(documents)).toEqual(['a-ph', 'b-ph', 'c-ph']);
      expect(revisions.map((row) => `${row.slug}:${row.version}`)).toEqual([
        'a-ph:1.1',
        'a-ph:1.0',
        'b-ph:1.0',
      ]);
    });

    it('picks the latest public source and skips a draft and another slug', async () => {
      await h.seedRevision(
        revision({
          _id: id(2),
          effective_at: new Date('2026-08-01T05:00:00.000Z'),
          version: '1.0',
        }),
      );
      await h.seedRevision(
        revision({
          _id: id(3),
          effective_at: new Date('2026-10-01T05:00:00.000Z'),
          version: '2.0',
        }),
      );
      await h.seedRevision(
        revision({
          _id: id(4),
          slug: OTHER,
          version: '3.0',
          effective_at: new Date('2026-12-01T05:00:00.000Z'),
        }),
      );
      await h.seedRevision(
        revision({
          _id: id(5),
          version: '4.0',
          publication_status: 'draft',
          effective_at: new Date('2026-12-01T05:00:00.000Z'),
        }),
      );
      const source = await h.port().findLatestPublicRevision(SLUG);
      expect(source?.version).toBe('2.0');
    });

    it('breaks an effective_at tie by _id descending', async () => {
      await h.seedRevision(
        revision({
          _id: id(2),
          version: '1.0',
          effective_at: new Date('2026-10-01T05:00:00.000Z'),
        }),
      );
      await h.seedRevision(
        revision({
          _id: id(9),
          version: '1.1',
          effective_at: new Date('2026-10-01T05:00:00.000Z'),
        }),
      );
      const source = await h.port().findLatestPublicRevision(SLUG);
      expect(source?.version).toBe('1.1');
    });

    it('inserts a definition and a revision, and rolls both back when the transaction aborts', async () => {
      await expect(
        h.run(async (tx) => {
          await h.port().insertDefinition(insertDefinition(), tx);
          await h.port().insertRevision(insertRevision(), tx);
          throw new Error('abort the legal create');
        }),
      ).rejects.toThrow('abort the legal create');
      expect(await h.storedDocuments()).toEqual([]);
      expect(await h.storedRevisions()).toEqual([]);
    });

    it('refuses a duplicate slug and keeps the first definition', async () => {
      await h.run(async (tx) => {
        await h.port().insertDefinition(insertDefinition(), tx);
      });
      await expect(
        h.run(async (tx) => {
          await h.port().insertDefinition(insertDefinition(), tx);
        }),
      ).rejects.toBeInstanceOf(DuplicateKeyError);
      expect(slugs(await h.storedDocuments())).toEqual(['fresh-notes-ph']);
    });

    it('refuses a second editable draft and a duplicate version', async () => {
      await h.run(async (tx) => {
        await h.port().insertRevision(insertRevision(), tx);
      });
      await expect(
        h.run(async (tx) => {
          await h.port().insertRevision(insertRevision({ version: '1.1' }), tx);
        }),
      ).rejects.toBeInstanceOf(DuplicateKeyError);
      const version = h
        .run(async (tx) => {
          await h.port().insertRevision(
            insertRevision({
              slug: 'other-notes-ph',
              version: '1.0',
            }),
            tx,
          );
        })
        .then(() =>
          h.run(async (tx) => {
            await h
              .port()
              .insertRevision(
                insertRevision({ slug: 'other-notes-ph', version: '1.0' }),
                tx,
              );
          }),
        );
      await expect(version).rejects.toBeInstanceOf(DuplicateKeyError);
    });

    it('rethrows a store failure from a write and leaves the store empty', async () => {
      const error = await h
        .run(async (tx) => {
          await h.brokenPort().insertDefinition(insertDefinition(), tx);
        })
        .then(
          () => null,
          (caught: unknown) => caught,
        );
      expect(error).toBeInstanceOf(Error);
      expect(error).not.toBeInstanceOf(DuplicateKeyError);
      expect(await h.storedDocuments()).toEqual([]);
    });

    it('updates one draft and leaves a decoy for every other predicate', async () => {
      await h.seedRevision(
        revision({ _id: id(2), publication_status: 'draft', revision: 3 }),
      );
      await h.seedRevision(
        revision({
          _id: id(3),
          slug: OTHER,
          version: '8.0',
          publication_status: 'draft',
          revision: 3,
        }),
      );
      await h.seedRevision(
        revision({
          _id: id(4),
          version: '8.1',
          publication_status: 'published',
          revision: 3,
        }),
      );
      const updated = await h.run((tx) =>
        h.port().updateDraft(String(id(2)), SLUG, 3, draftPatch, tx),
      );
      expect(updated?.title).toBe('Edited');
      expect(updated?.revision).toBe(4);
      expect(
        await h.run((tx) =>
          h.port().updateDraft(String(id(2)), SLUG, 3, draftPatch, tx),
        ),
      ).toBeNull();
      expect(
        await h.run((tx) =>
          h.port().updateDraft(String(id(2)), OTHER, 4, draftPatch, tx),
        ),
      ).toBeNull();
      const stored = await h.storedRevisions();
      const decoy = stored.find((row) => String(row._id) === String(id(3)));
      expect(decoy?.title).toBe('Notes');
    });

    it('lets one of two concurrent draft writes win and leaves a single revision bump', async () => {
      await h.seedRevision(
        revision({ _id: id(2), publication_status: 'draft', revision: 1 }),
      );
      const [first, second] = await Promise.all([
        h.run((tx) =>
          h.port().updateDraft(String(id(2)), SLUG, 1, draftPatch, tx),
        ),
        h.run((tx) =>
          h
            .port()
            .updateDraft(
              String(id(2)),
              SLUG,
              1,
              { ...draftPatch, title: 'Other' },
              tx,
            ),
        ),
      ]);
      const winners = [first, second].filter((row) => row !== null);
      expect(winners).toHaveLength(1);
      const stored = (await h.storedRevisions()).find(
        (row) => String(row._id) === String(id(2)),
      );
      expect(stored?.revision).toBe(2);
    });

    it('publishes a draft and a second concurrent publish changes nothing further', async () => {
      await h.seedRevision(
        revision({ _id: id(2), publication_status: 'draft', revision: 0 }),
      );
      const [first, second] = await Promise.all([
        h.run((tx) =>
          h.port().publishDraft(String(id(2)), SLUG, 0, publishPatch, tx),
        ),
        h.run((tx) =>
          h.port().publishDraft(String(id(2)), SLUG, 0, publishPatch, tx),
        ),
      ]);
      expect([first, second].filter(Boolean)).toHaveLength(1);
      const stored = (await h.storedRevisions()).find(
        (row) => String(row._id) === String(id(2)),
      );
      expect(stored?.publication_status).toBe('published');
      expect(stored?.revision).toBe(1);
    });

    it('rolls a publish back when the transaction aborts', async () => {
      await h.seedRevision(
        revision({ _id: id(2), publication_status: 'draft', revision: 0 }),
      );
      await expect(
        h.run(async (tx) => {
          await h.port().publishDraft(String(id(2)), SLUG, 0, publishPatch, tx);
          throw new Error('abort the publish');
        }),
      ).rejects.toThrow('abort the publish');
      const stored = (await h.storedRevisions()).find(
        (row) => String(row._id) === String(id(2)),
      );
      expect(stored?.publication_status).toBe('draft');
      expect(stored?.revision).toBe(0);
    });

    it('cancels only a future scheduled row', async () => {
      const now = new Date('2026-11-15T05:00:00.000Z');
      await h.seedRevision(
        revision({
          _id: id(2),
          publication_status: 'scheduled',
          effective_at: new Date('2026-12-01T05:00:00.000Z'),
          revision: 2,
        }),
      );
      await h.seedRevision(
        revision({
          _id: id(3),
          version: '2.0',
          publication_status: 'scheduled',
          effective_at: new Date('2026-08-01T05:00:00.000Z'),
          revision: 2,
        }),
      );
      const cancelled = await h.run((tx) =>
        h.port().cancelScheduled(SLUG, '1.0', 2, now, cancelPatch, tx),
      );
      expect(cancelled?.publication_status).toBe('cancelled');
      expect(
        await h.run((tx) =>
          h.port().cancelScheduled(SLUG, '2.0', 2, now, cancelPatch, tx),
        ),
      ).toBeNull();
    });

    it('archives only an active general document', async () => {
      await h.seedDocument(definition({ revision: 4 }));
      await h.seedDocument(
        definition({
          _id: id(3),
          slug: 'terms-of-service-ph',
          type: 'terms_of_service',
          singleton_key: 'terms_of_service',
          revision: 4,
        }),
      );
      const archived = await h.run((tx) =>
        h.port().archiveDocument(
          SLUG,
          4,
          {
            archived_at: new Date('2026-11-15T05:00:00.000Z'),
            archived_by: 'admin-1',
          },
          tx,
        ),
      );
      expect(archived?.archived_at).toBeInstanceOf(Date);
      expect(
        await h.run((tx) =>
          h.port().archiveDocument(
            'terms-of-service-ph',
            4,
            {
              archived_at: new Date('2026-11-15T05:00:00.000Z'),
              archived_by: 'admin-1',
            },
            tx,
          ),
        ),
      ).toBeNull();
    });

    it('rolls a draft update back when the transaction aborts', async () => {
      await h.seedRevision(
        revision({ _id: id(2), publication_status: 'draft', revision: 3 }),
      );
      await expect(
        h.run(async (tx) => {
          await h.port().updateDraft(String(id(2)), SLUG, 3, draftPatch, tx);
          throw new Error('abort the draft update');
        }),
      ).rejects.toThrow('abort the draft update');
      const stored = (await h.storedRevisions()).find(
        (row) => String(row._id) === String(id(2)),
      );
      expect(stored?.title).toBe('Notes');
      expect(stored?.revision).toBe(3);
    });

    it('rolls a cancel back when the transaction aborts', async () => {
      const now = new Date('2026-11-15T05:00:00.000Z');
      await h.seedRevision(
        revision({
          _id: id(2),
          publication_status: 'scheduled',
          effective_at: new Date('2026-12-01T05:00:00.000Z'),
          revision: 2,
        }),
      );
      await expect(
        h.run(async (tx) => {
          await h.port().cancelScheduled(SLUG, '1.0', 2, now, cancelPatch, tx);
          throw new Error('abort the cancel');
        }),
      ).rejects.toThrow('abort the cancel');
      const stored = (await h.storedRevisions()).find(
        (row) => String(row._id) === String(id(2)),
      );
      expect(stored?.publication_status).toBe('scheduled');
      expect(stored?.revision).toBe(2);
    });

    it('rolls an archive back when the transaction aborts', async () => {
      await h.seedDocument(definition({ revision: 4 }));
      await expect(
        h.run(async (tx) => {
          await h.port().archiveDocument(
            SLUG,
            4,
            {
              archived_at: new Date('2026-11-15T05:00:00.000Z'),
              archived_by: 'admin-1',
            },
            tx,
          );
          throw new Error('abort the archive');
        }),
      ).rejects.toThrow('abort the archive');
      const stored = (await h.storedDocuments()).find(
        (row) => String(row._id) === String(id(1)),
      );
      expect(stored?.archived_at).toBeNull();
      expect(stored?.revision).toBe(4);
    });

    it('lists availability without markdown and ignores a general row', async () => {
      await h.seedRevision(
        revision({
          _id: id(2),
          type: 'terms_of_service',
          markdown: 'secret terms',
        }),
      );
      await h.seedRevision(
        revision({
          _id: id(3),
          slug: OTHER,
          version: '3.1',
          type: 'privacy_notice',
        }),
      );
      await h.seedRevision(
        revision({
          _id: id(4),
          slug: 'general-ph',
          version: '1.2',
          type: 'general',
        }),
      );
      const rows = await h.port().listAvailabilityRevisions();
      expectPlainRow(rows);
      expect(rows.every((row) => row.markdown === undefined)).toBe(true);
      expect(rows.map((row) => row.type).sort()).toEqual([
        'privacy_notice',
        'terms_of_service',
      ]);
    });

    it('picks the latest base terms and skips a market variant', async () => {
      const now = new Date('2026-11-15T05:00:00.000Z');
      await h.seedRevision(
        revision({
          _id: id(2),
          slug: 'terms-of-service',
          type: 'terms_of_service',
          version: '1.0',
          effective_at: new Date('2026-08-01T05:00:00.000Z'),
          content_sha256: 'd'.repeat(64),
        }),
      );
      await h.seedRevision(
        revision({
          _id: id(3),
          slug: 'terms-of-service',
          type: 'terms_of_service',
          version: '2.0',
          effective_at: new Date('2026-10-01T05:00:00.000Z'),
          content_sha256: 'e'.repeat(64),
        }),
      );
      await h.seedRevision(
        revision({
          _id: id(4),
          slug: 'terms-of-service-ph',
          type: 'terms_of_service',
          version: '9.0',
          effective_at: new Date('2026-10-02T05:00:00.000Z'),
        }),
      );
      const current = await h.port().findCurrentTerms(now);
      expectPlainRow(current);
      expect(current?.version).toBe('2.0');
      expect(current?.markdown).toBeUndefined();
      expect(current?.content_sha256).toBe('e'.repeat(64));
    });

    it('returns nulls for the missing reads', async () => {
      const now = new Date('2026-11-15T05:00:00.000Z');
      await expect(
        h.port().findPublicVersion(SLUG, '1.0', now),
      ).resolves.toBeNull();
      await expect(h.port().findLatestPublicRevision(SLUG)).resolves.toBeNull();
      await expect(
        h.port().findRevision(String(id(2)), SLUG),
      ).resolves.toBeNull();
      await expect(h.port().findCurrentTerms(now)).resolves.toBeNull();
      await expect(h.port().listActiveSlugs()).resolves.toEqual([]);
    });

    it('rethrows a store failure from a read unchanged', async () => {
      const error = await h
        .brokenPort()
        .listActiveSlugs()
        .then(
          () => null,
          (caught: unknown) => caught,
        );
      expect(error).toBeInstanceOf(Error);
      expect(error).not.toBeInstanceOf(DuplicateKeyError);
      await expect(
        h.brokenPort().findCurrentTerms(new Date('2026-11-15T05:00:00.000Z')),
      ).rejects.toBeInstanceOf(Error);
    });
  });
}
