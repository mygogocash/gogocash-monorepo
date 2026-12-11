import { Types } from 'mongoose';

import { DuplicateKeyError } from 'src/data-access/duplicate-key.error';
import type { TransactionToken } from 'src/data-access/transaction.port';
import {
  expectExactPortRow,
  expectPlainRow,
} from 'src/test-support/mongo-port-contract';

import {
  LEGAL_TERMS_NOT_PUBLISHED,
  legalAvailabilityReadiness,
  type LegalAvailabilityRecord,
} from './legal-availability-readiness';
import {
  PRIVACY_3_1_CONTENT_SHA256,
  TERMS_2_2_CONTENT_SHA256,
} from './legal-baseline-hashes';

import type {
  LegalCancelPatch,
  LegalDefinitionInsert,
  LegalDocumentsPort,
  LegalDraftPatch,
  LegalPublishPatch,
  LegalRevisionInsert,
  MemberTermsAcceptance,
  TermsAcceptanceInsert,
  TermsDecisionInsert,
} from './legal-documents.port';

/**
 * The contract every LegalDocumentsPort keeps (#6396 Parts 7 and 8).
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
  seedMember(doc: Record<string, unknown>): Promise<void>;
  seedAcceptance(doc: Record<string, unknown>): Promise<void>;
  seedDecision(doc: Record<string, unknown>): Promise<void>;
  storedMembers(): Promise<Array<Record<string, unknown>>>;
  storedAcceptances(): Promise<Array<Record<string, unknown>>>;
  storedDecisions(): Promise<Array<Record<string, unknown>>>;
  /**
   * A test-only unique key on acceptance `accepted_at`, gone after `reset`.
   * The real unique key is the upsert's own filter, which matches a stored
   * row instead of colliding, so only this key lets an acceptance meet a
   * duplicate.
   */
  addAcceptanceTimeFence(): Promise<void>;
  /** A test-only unique key on decision `decided_at`, gone after `reset`. */
  addDecisionTimeFence(): Promise<void>;
  /**
   * True when the backing store separates a MongoDB text `_id` from an
   * ObjectId `_id` on `users`. Defaults to true; PostgreSQL `0005_core_users.sql`
   * keys `users.id` as text so both forms refer to the same row.
   */
  supportsTextUserId?: boolean;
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

const MEMBER = id(0x101);
const OTHER_MEMBER = id(0x102);
const TERMS = { version: '9.9', content_sha256: '1'.repeat(64) };
const OLD_HASH = '2'.repeat(64);
const BEFORE = new Date('2026-10-01T05:00:00.000Z');
const NOW = new Date('2026-11-29T05:00:00.000Z');

function member(
  _id: Types.ObjectId,
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    _id,
    id_firebase: `contract-member-${_id.toHexString()}`,
    terms_version_accepted: '1.0',
    terms_content_sha256_accepted: OLD_HASH,
    terms_accepted_at: BEFORE,
    age_attested_at: BEFORE,
    updatedAt: BEFORE,
    ...overrides,
  };
}

function acceptanceRow(
  n: number,
  user: Types.ObjectId,
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    _id: id(n),
    user_id: user,
    version: TERMS.version,
    content_sha256: TERMS.content_sha256,
    accepted_at: BEFORE,
    source: 'registration',
    ...overrides,
  };
}

function decisionRow(n: number): Record<string, unknown> {
  return {
    _id: id(n),
    user_id: MEMBER,
    version: TERMS.version,
    content_sha256: TERMS.content_sha256,
    decision: 'not_now',
    decided_at: BEFORE,
    source: 'reauthentication_notice',
  };
}

const accepted: MemberTermsAcceptance = { ...TERMS, accepted_at: NOW };

const acceptance: TermsAcceptanceInsert = {
  user_id: MEMBER.toHexString(),
  ...TERMS,
  accepted_at: NOW,
  source: 'reauthenticated_acceptance',
};

function decision(
  overrides: Partial<TermsDecisionInsert> = {},
): TermsDecisionInsert {
  return {
    user_id: MEMBER.toHexString(),
    ...TERMS,
    decision: 'accepted',
    decided_at: NOW,
    source: 'reauthentication_notice',
    ...overrides,
  };
}

/** A row without the keys a store adds on its own: the id, `__v`, `updatedAt`. */
function written(
  row: Record<string, unknown> | undefined,
  drop: string[] = [],
): Record<string, unknown> {
  const rest: Record<string, unknown> = { ...row };
  for (const key of ['_id', '__v', 'updatedAt', ...drop]) delete rest[key];
  return rest;
}

function rowWithId(
  rows: Array<Record<string, unknown>>,
  _id: Types.ObjectId,
): Record<string, unknown> | undefined {
  return rows.find((row) => String(row._id) === String(_id));
}

async function failureOf(work: Promise<unknown>): Promise<unknown> {
  return work.then(
    () => null,
    (caught: unknown) => caught,
  );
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
      // Seed the archived decoy before the active target so dropped archived_at hits it first.
      await h.seedDocument(
        definition({
          _id: id(3),
          slug: OTHER,
          archived_at: new Date('2026-08-01T05:00:00.000Z'),
        }),
      );
      await h.seedDocument(definition());
      const rows = await h.port().listActiveSlugs();
      expectPlainRow(rows);
      // select('slug') still returns _id. The service reads only slug.
      expect(rows).toEqual([{ _id: id(1), slug: SLUG }]);
    });

    it('finds a public version and excludes each other predicate', async () => {
      const now = new Date('2026-11-15T05:00:00.000Z');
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
      await h.seedRevision(revision());
      await h.seedRevision(
        revision({
          _id: id(7),
          version: '1.5',
          publication_status: 'scheduled',
          effective_at: now,
        }),
      );
      const found = await h.port().findPublicVersion(SLUG, '1.0', now);
      expectPlainRow(found);
      expect(found?.version).toBe('1.0');
      const scheduled = await h.port().findPublicVersion(SLUG, '1.5', now);
      expectPlainRow(scheduled);
      expect(scheduled?.version).toBe('1.5');
      expect(scheduled?.publication_status).toBe('scheduled');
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
      await h.seedDocument(
        definition({ _id: id(3), slug: 'a-ph', market: 'PH' }),
      );
      await h.seedDocument(definition({ _id: id(4), slug: 'b-ph' }));
      await h.seedRevision(
        revision({
          _id: id(5),
          slug: 'b-ph',
          version: '1.0',
          createdAt: new Date('2026-10-02T05:00:00.000Z'),
        }),
      );
      // Seed the newer revision with the LOWER _id so createdAt:-1 cannot pass as _id:-1.
      await h.seedRevision(
        revision({
          _id: id(6),
          slug: 'a-ph',
          version: '1.1',
          createdAt: new Date('2026-10-03T05:00:00.000Z'),
        }),
      );
      await h.seedRevision(
        revision({
          _id: id(7),
          slug: 'a-ph',
          version: '1.0',
          createdAt: new Date('2026-10-01T05:00:00.000Z'),
        }),
      );
      const documents = await h.port().listAdminDocuments();
      const revisions = await h.port().listAdminRevisions();
      expectPlainRow(documents);
      expectPlainRow(revisions);
      expect(slugs(documents)).toEqual(['a-ph', 'b-ph', 'c-ph']);
      expect(documents.find((row) => row.slug === 'a-ph')?.market).toBe('PH');
      expect(revisions.map((row) => `${row.slug}:${row.version}`)).toEqual([
        'a-ph:1.1',
        'a-ph:1.0',
        'b-ph:1.0',
      ]);
    });

    it('picks the latest public source and skips a draft and another slug', async () => {
      // Seed decoys before the target; lower _id on the scheduled target separates effective_at:-1 from _id:-1.
      await h.seedRevision(
        revision({
          _id: id(6),
          effective_at: new Date('2026-10-01T05:00:00.000Z'),
          version: '2.0',
        }),
      );
      await h.seedRevision(
        revision({
          _id: id(8),
          effective_at: new Date('2026-08-01T05:00:00.000Z'),
          version: '1.0',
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
      await h.seedRevision(
        revision({
          _id: id(2),
          version: '5.0',
          publication_status: 'scheduled',
          effective_at: new Date('2026-11-01T05:00:00.000Z'),
        }),
      );
      const source = await h.port().findLatestPublicRevision(SLUG);
      expectPlainRow(source);
      expect(source?.version).toBe('5.0');
      expect(source?.publication_status).toBe('scheduled');
    });

    it('finds the current public revision and excludes each other predicate', async () => {
      const now = new Date('2026-11-15T05:00:00.000Z');
      // Decoys first, so a dropped predicate or sort reaches one of them before the target.
      await h.seedRevision(
        revision({
          _id: id(9),
          slug: OTHER,
          version: '9.0',
          effective_at: new Date('2026-11-01T05:00:00.000Z'),
        }),
      );
      await h.seedRevision(
        revision({
          _id: id(8),
          version: '8.0',
          publication_status: 'draft',
          effective_at: new Date('2026-11-01T05:00:00.000Z'),
        }),
      );
      await h.seedRevision(
        revision({
          _id: id(7),
          version: '7.0',
          publication_status: 'cancelled',
          effective_at: new Date('2026-11-01T05:00:00.000Z'),
        }),
      );
      await h.seedRevision(
        revision({
          _id: id(6),
          version: '6.0',
          effective_at: new Date('2026-12-01T05:00:00.000Z'),
        }),
      );
      await h.seedRevision(
        revision({
          _id: id(5),
          version: '5.0',
          effective_at: new Date('2026-08-01T05:00:00.000Z'),
        }),
      );
      // The lower _id on the newer row separates effective_at:-1 from _id:-1.
      await h.seedRevision(
        revision({
          _id: id(2),
          version: '2.0',
          publication_status: 'scheduled',
          effective_at: new Date('2026-10-01T05:00:00.000Z'),
        }),
      );
      const current = await h.port().findCurrentPublicRevision(SLUG, now);
      expectPlainRow(current);
      expect(current?.version).toBe('2.0');
      expect(current?.publication_status).toBe('scheduled');
      expect(current?.markdown).toBe('body');
    });

    it('treats a revision effective exactly at now as current and breaks a tie by _id descending', async () => {
      const now = new Date('2026-11-15T05:00:00.000Z');
      await h.seedRevision(
        revision({ _id: id(2), version: '1.0', effective_at: now }),
      );
      await h.seedRevision(
        revision({ _id: id(9), version: '1.1', effective_at: now }),
      );
      const current = await h.port().findCurrentPublicRevision(SLUG, now);
      expectPlainRow(current);
      expect(current?.version).toBe('1.1');
      await expect(
        h
          .port()
          .findCurrentPublicRevision(
            SLUG,
            new Date('2026-11-15T04:59:59.999Z'),
          ),
      ).resolves.toBeNull();
    });

    it('finds the active definition and skips an archived one', async () => {
      // Seed the archived decoy of the same slug first, so a dropped archived_at hits it.
      await h.seedDocument(
        definition({
          _id: id(3),
          archived_at: new Date('2026-08-01T05:00:00.000Z'),
        }),
      );
      await expect(h.port().findActiveDefinition(SLUG)).resolves.toBeNull();
      await h.seedDocument(
        definition({ _id: id(4), slug: OTHER, market: 'PH' }),
      );
      await h.seedDocument(definition({ _id: id(1), slug: 'other-ph' }));
      const found = await h.port().findActiveDefinition(OTHER);
      expectPlainRow(found);
      expect(found?._id).toEqual(id(4));
      expect(found?.market).toBe('PH');
      await expect(h.port().findActiveDefinition(SLUG)).resolves.toBeNull();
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
      expectPlainRow(source);
      expect(source?.version).toBe('1.1');
    });

    it('inserts a definition and a revision, and rolls both back when the transaction aborts', async () => {
      await expect(
        h.run(async (tx) => {
          const inserted = await h
            .port()
            .insertDefinition(insertDefinition(), tx);
          const created = await h.port().insertRevision(insertRevision(), tx);
          expectPlainRow(inserted);
          expectPlainRow(created);
          throw new Error('abort the legal create');
        }),
      ).rejects.toThrow('abort the legal create');
      expect(await h.storedDocuments()).toEqual([]);
      expect(await h.storedRevisions()).toEqual([]);
    });

    it('refuses a duplicate slug and keeps the first definition', async () => {
      const inserted = await h.run((tx) =>
        h.port().insertDefinition(insertDefinition(), tx),
      );
      expectPlainRow(inserted);
      expect(inserted._id).toBeDefined();
      await expect(
        h.run(async (tx) => {
          await h.port().insertDefinition(insertDefinition(), tx);
        }),
      ).rejects.toBeInstanceOf(DuplicateKeyError);
      expect(slugs(await h.storedDocuments())).toEqual(['fresh-notes-ph']);
    });

    it('refuses a second editable draft and a duplicate version', async () => {
      const created = await h.run((tx) =>
        h.port().insertRevision(insertRevision(), tx),
      );
      expectPlainRow(created);
      expect(created?.slug).toBe('fresh-notes-ph');
      await expect(
        h.run(async (tx) => {
          await h.port().insertRevision(insertRevision({ version: '1.1' }), tx);
        }),
      ).rejects.toBeInstanceOf(DuplicateKeyError);
      const version = h
        .run(async (tx) => {
          const first = await h.port().insertRevision(
            insertRevision({
              slug: 'other-notes-ph',
              version: '1.0',
            }),
            tx,
          );
          expectPlainRow(first);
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
      // Seed decoys before the target so any dropped predicate hits a decoy in natural order.
      await h.seedRevision(
        revision({
          _id: id(2),
          slug: OTHER,
          version: '8.0',
          publication_status: 'draft',
          revision: 3,
        }),
      );
      await h.seedRevision(
        revision({
          _id: id(3),
          version: '8.1',
          publication_status: 'published',
          revision: 3,
        }),
      );
      await h.seedRevision(
        revision({
          _id: id(4),
          version: '8.2',
          publication_status: 'scheduled',
          revision: 2,
        }),
      );
      await h.seedRevision(
        revision({
          _id: id(10),
          version: '2.0',
          publication_status: 'draft',
          revision: 3,
        }),
      );
      // Unknown-_id probe while a same-slug draft at revision 3 exists.
      expect(
        await h.run((tx) =>
          h.port().updateDraft(String(id(99)), SLUG, 3, draftPatch, tx),
        ),
      ).toBeNull();
      // Target-id / single-predicate probes: non-draft, wrong slug, stale revision.
      expect(
        await h.run((tx) =>
          h.port().updateDraft(String(id(3)), SLUG, 3, draftPatch, tx),
        ),
      ).toBeNull();
      expect(
        await h.run((tx) =>
          h.port().updateDraft(String(id(10)), OTHER, 3, draftPatch, tx),
        ),
      ).toBeNull();
      expect(
        await h.run((tx) =>
          h.port().updateDraft(String(id(10)), SLUG, 99, draftPatch, tx),
        ),
      ).toBeNull();

      const updated = await h.run((tx) =>
        h.port().updateDraft(String(id(10)), SLUG, 3, draftPatch, tx),
      );
      expectPlainRow(updated);
      expect(updated?.title).toBe('Edited');
      expect(updated?.revision).toBe(4);
      expect(
        await h.run((tx) =>
          h.port().updateDraft(String(id(10)), SLUG, 3, draftPatch, tx),
        ),
      ).toBeNull();
      expect(
        await h.run((tx) =>
          h.port().updateDraft(String(id(10)), OTHER, 4, draftPatch, tx),
        ),
      ).toBeNull();
      const stored = await h.storedRevisions();
      expect(
        stored.find((row) => String(row._id) === String(id(2)))?.title,
      ).toBe('Notes');
      expect(
        stored.find((row) => String(row._id) === String(id(3)))?.title,
      ).toBe('Notes');
    });

    it('finds a revision by id and slug and rejects another slug', async () => {
      await h.seedRevision(
        revision({ _id: id(3), slug: OTHER, version: '1.0' }),
      );
      await h.seedRevision(
        revision({ _id: id(2), slug: SLUG, version: '1.0' }),
      );
      const found = await h.port().findRevision(String(id(2)), SLUG);
      expectPlainRow(found);
      expect(found?.slug).toBe(SLUG);
      expect(found?.version).toBe('1.0');
      await expect(
        h.port().findRevision(String(id(2)), OTHER),
      ).resolves.toBeNull();
      await expect(
        h.port().findRevision(String(id(99)), SLUG),
      ).resolves.toBeNull();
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
      expectPlainRow(winners);
      const stored = (await h.storedRevisions()).find(
        (row) => String(row._id) === String(id(2)),
      );
      expect(stored?.revision).toBe(2);
    });

    it('publishes one draft, answers the updated row, and leaves every predicate decoy untouched', async () => {
      await h.seedRevision(
        revision({
          _id: id(2),
          slug: OTHER,
          version: '8.0',
          publication_status: 'draft',
          revision: 3,
        }),
      );
      await h.seedRevision(
        revision({
          _id: id(3),
          version: '8.1',
          publication_status: 'published',
          revision: 3,
        }),
      );
      await h.seedRevision(
        revision({
          _id: id(10),
          version: '2.0',
          publication_status: 'draft',
          revision: 3,
        }),
      );
      expect(
        await h.run((tx) =>
          h
            .port()
            .publishDraft(
              String(id(99)),
              SLUG,
              3,
              { ...publishPatch, publish_request_key: 'probe-id' },
              tx,
            ),
        ),
      ).toBeNull();
      expect(
        await h.run((tx) =>
          h
            .port()
            .publishDraft(
              String(id(10)),
              OTHER,
              3,
              { ...publishPatch, publish_request_key: 'probe-slug' },
              tx,
            ),
        ),
      ).toBeNull();
      expect(
        await h.run((tx) =>
          h
            .port()
            .publishDraft(
              String(id(10)),
              SLUG,
              99,
              { ...publishPatch, publish_request_key: 'probe-rev' },
              tx,
            ),
        ),
      ).toBeNull();
      expect(
        await h.run((tx) =>
          h
            .port()
            .publishDraft(
              String(id(3)),
              SLUG,
              3,
              { ...publishPatch, publish_request_key: 'probe-status' },
              tx,
            ),
        ),
      ).toBeNull();

      const published = await h.run((tx) =>
        h.port().publishDraft(String(id(10)), SLUG, 3, publishPatch, tx),
      );
      expectPlainRow(published);
      expect(published?.publication_status).toBe('published');
      expect(published?.revision).toBe(4);
      expect(published?.published_at).toEqual(publishPatch.published_at);

      const stored = await h.storedRevisions();
      expect(
        stored.find((row) => String(row._id) === String(id(2)))
          ?.publication_status,
      ).toBe('draft');
      expect(
        stored.find((row) => String(row._id) === String(id(3)))?.revision,
      ).toBe(3);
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
      const winners = [first, second].filter(Boolean);
      expect(winners).toHaveLength(1);
      expectPlainRow(winners);
      expect(winners[0]?.publication_status).toBe('published');
      expect(winners[0]?.revision).toBe(1);
      expect(winners[0]?.published_at).toEqual(publishPatch.published_at);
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
          const published = await h
            .port()
            .publishDraft(String(id(2)), SLUG, 0, publishPatch, tx);
          expectPlainRow(published);
          expect(published?.publication_status).toBe('published');
          expect(published?.revision).toBe(1);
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
      const future = new Date('2026-12-01T05:00:00.000Z');
      const past = new Date('2026-08-01T05:00:00.000Z');
      // Seed decoys before the target so dropped slug or version hits a decoy in natural order.
      await h.seedRevision(
        revision({
          _id: id(2),
          slug: OTHER,
          version: '1.0',
          publication_status: 'scheduled',
          effective_at: future,
          revision: 2,
        }),
      );
      await h.seedRevision(
        revision({
          _id: id(3),
          version: '2.0',
          publication_status: 'scheduled',
          effective_at: future,
          revision: 2,
        }),
      );
      await h.seedRevision(
        revision({
          _id: id(4),
          version: '1.1',
          publication_status: 'published',
          effective_at: future,
          revision: 2,
        }),
      );
      await h.seedRevision(
        revision({
          _id: id(5),
          version: '1.2',
          publication_status: 'scheduled',
          effective_at: future,
          revision: 9,
        }),
      );
      await h.seedRevision(
        revision({
          _id: id(6),
          version: '1.3',
          publication_status: 'scheduled',
          effective_at: past,
          revision: 2,
        }),
      );
      await h.seedRevision(
        revision({
          _id: id(7),
          version: '1.4',
          publication_status: 'scheduled',
          effective_at: now,
          revision: 2,
        }),
      );
      await h.seedRevision(
        revision({
          _id: id(10),
          version: '1.0',
          publication_status: 'scheduled',
          effective_at: future,
          revision: 2,
        }),
      );
      expect(
        await h.run((tx) =>
          h
            .port()
            .cancelScheduled('missing-slug', '1.0', 2, now, cancelPatch, tx),
        ),
      ).toBeNull();
      expect(
        await h.run((tx) =>
          h.port().cancelScheduled(SLUG, '9.9', 2, now, cancelPatch, tx),
        ),
      ).toBeNull();
      expect(
        await h.run((tx) =>
          h.port().cancelScheduled(SLUG, '1.1', 2, now, cancelPatch, tx),
        ),
      ).toBeNull();
      expect(
        await h.run((tx) =>
          h.port().cancelScheduled(SLUG, '1.0', 99, now, cancelPatch, tx),
        ),
      ).toBeNull();
      expect(
        await h.run((tx) =>
          h.port().cancelScheduled(SLUG, '1.3', 2, now, cancelPatch, tx),
        ),
      ).toBeNull();
      expect(
        await h.run((tx) =>
          h.port().cancelScheduled(SLUG, '1.4', 2, now, cancelPatch, tx),
        ),
      ).toBeNull();

      const cancelled = await h.run((tx) =>
        h.port().cancelScheduled(SLUG, '1.0', 2, now, cancelPatch, tx),
      );
      expectPlainRow(cancelled);
      expect(cancelled?.slug).toBe(SLUG);
      expect(cancelled?.version).toBe('1.0');
      expect(cancelled?.publication_status).toBe('cancelled');
      expect(cancelled?.revision).toBe(3);

      const stored = await h.storedRevisions();
      expect(
        stored.find((row) => String(row._id) === String(id(2)))
          ?.publication_status,
      ).toBe('scheduled');
      expect(
        stored.find((row) => String(row._id) === String(id(3)))
          ?.publication_status,
      ).toBe('scheduled');
      expect(
        stored.find((row) => String(row._id) === String(id(7)))
          ?.publication_status,
      ).toBe('scheduled');
    });

    it('archives only an active general document', async () => {
      const archivePatch = {
        archived_at: new Date('2026-11-15T05:00:00.000Z'),
        archived_by: 'admin-1',
      };
      // Seed decoys before the target so dropped slug hits alpha-notes-ph in natural order.
      await h.seedDocument(
        definition({ _id: id(2), slug: 'alpha-notes-ph', revision: 4 }),
      );
      await h.seedDocument(
        definition({
          _id: id(3),
          slug: 'terms-of-service-ph',
          type: 'terms_of_service',
          singleton_key: 'terms_of_service',
          revision: 4,
        }),
      );
      await h.seedDocument(
        definition({
          _id: id(4),
          slug: 'already-archived-ph',
          archived_at: new Date('2026-08-01T05:00:00.000Z'),
          revision: 4,
        }),
      );
      await h.seedDocument(definition({ _id: id(10), revision: 4 }));
      expect(
        await h.run((tx) =>
          h.port().archiveDocument('unknown-notes-ph', 4, archivePatch, tx),
        ),
      ).toBeNull();
      expect(
        await h.run((tx) =>
          h.port().archiveDocument('terms-of-service-ph', 4, archivePatch, tx),
        ),
      ).toBeNull();
      expect(
        await h.run((tx) =>
          h.port().archiveDocument('already-archived-ph', 4, archivePatch, tx),
        ),
      ).toBeNull();
      expect(
        await h.run((tx) =>
          h.port().archiveDocument(SLUG, 99, archivePatch, tx),
        ),
      ).toBeNull();

      const archived = await h.run((tx) =>
        h.port().archiveDocument(SLUG, 4, archivePatch, tx),
      );
      expectPlainRow(archived);
      expect(archived?.slug).toBe(SLUG);
      expect(archived?.archived_at).toBeInstanceOf(Date);
      expect(archived?.revision).toBe(5);

      const stored = await h.storedDocuments();
      expect(
        stored.find((row) => String(row._id) === String(id(2)))?.archived_at,
      ).toBeNull();
    });

    it('rolls a draft update back when the transaction aborts', async () => {
      await h.seedRevision(
        revision({ _id: id(2), publication_status: 'draft', revision: 3 }),
      );
      await expect(
        h.run(async (tx) => {
          const updated = await h
            .port()
            .updateDraft(String(id(2)), SLUG, 3, draftPatch, tx);
          expectPlainRow(updated);
          expect(updated?.title).toBe('Edited');
          expect(updated?.revision).toBe(4);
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
          const cancelled = await h
            .port()
            .cancelScheduled(SLUG, '1.0', 2, now, cancelPatch, tx);
          expectPlainRow(cancelled);
          expect(cancelled?.publication_status).toBe('cancelled');
          expect(cancelled?.revision).toBe(3);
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
          const archived = await h.port().archiveDocument(
            SLUG,
            4,
            {
              archived_at: new Date('2026-11-15T05:00:00.000Z'),
              archived_by: 'admin-1',
            },
            tx,
          );
          expectPlainRow(archived);
          expect(archived?.archived_at).toBeInstanceOf(Date);
          expect(archived?.revision).toBe(5);
          throw new Error('abort the archive');
        }),
      ).rejects.toThrow('abort the archive');
      const stored = (await h.storedDocuments()).find(
        (row) => String(row._id) === String(id(1)),
      );
      expect(stored?.archived_at).toBeNull();
      expect(stored?.revision).toBe(4);
    });

    it('lists availability with exact keys, keeps readiness closed on a published variant, and ignores a general row', async () => {
      await h.seedRevision(
        revision({
          _id: id(2),
          slug: 'terms-of-service',
          type: 'terms_of_service',
          version: '2.2',
          publication_status: 'draft',
          effective_at: new Date('2026-08-01T17:00:00.000Z'),
          content_sha256: TERMS_2_2_CONTENT_SHA256,
          markdown: 'secret terms',
        }),
      );
      await h.seedRevision(
        revision({
          _id: id(3),
          slug: 'terms-of-service-vn',
          type: 'terms_of_service',
          version: '1.0',
          publication_status: 'published',
          effective_at: new Date('2026-08-01T17:00:00.000Z'),
          content_sha256: 'f'.repeat(64),
          markdown: 'secret vn terms',
        }),
      );
      await h.seedRevision(
        revision({
          _id: id(4),
          slug: 'privacy-notice',
          type: 'privacy_notice',
          version: '3.1',
          publication_status: 'published',
          effective_at: new Date('2026-08-01T17:00:00.000Z'),
          content_sha256: PRIVACY_3_1_CONTENT_SHA256,
        }),
      );
      await h.seedRevision(
        revision({
          _id: id(5),
          slug: 'general-ph',
          version: '1.2',
          type: 'general',
        }),
      );
      const rows = await h.port().listAvailabilityRevisions();
      expectPlainRow(rows);
      for (const row of rows) {
        expectExactPortRow(row, [
          'slug',
          'type',
          'version',
          'publication_status',
          'effective_at',
          'content_sha256',
        ]);
      }
      expect(rows.map((row) => row.slug).sort()).toEqual([
        'privacy-notice',
        'terms-of-service',
        'terms-of-service-vn',
      ]);
      expect(
        legalAvailabilityReadiness(
          rows as LegalAvailabilityRecord[],
          new Date('2026-08-02T00:00:00.000Z'),
        ),
      ).toEqual({
        ready: false,
        terms_effective: false,
        privacy_present: true,
        blockers: [LEGAL_TERMS_NOT_PUBLISHED],
      });
    });

    it('picks the latest base terms with exact keys and skips variants, non-terms, drafts and future rows', async () => {
      const now = new Date('2026-11-15T05:00:00.000Z');
      // Lower _id on the expected row separates effective_at:-1 from _id:-1.
      await h.seedRevision(
        revision({
          _id: id(2),
          slug: 'terms-of-service',
          type: 'terms_of_service',
          version: '2.0',
          effective_at: new Date('2026-10-01T05:00:00.000Z'),
          content_sha256: 'e'.repeat(64),
        }),
      );
      await h.seedRevision(
        revision({
          _id: id(8),
          slug: 'terms-of-service',
          type: 'terms_of_service',
          version: '1.0',
          effective_at: new Date('2026-08-01T05:00:00.000Z'),
          content_sha256: 'd'.repeat(64),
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
      await h.seedRevision(
        revision({
          _id: id(5),
          slug: 'privacy-notice',
          type: 'privacy_notice',
          version: '3.1',
          publication_status: 'published',
          effective_at: new Date('2026-10-03T05:00:00.000Z'),
          content_sha256: PRIVACY_3_1_CONTENT_SHA256,
        }),
      );
      await h.seedRevision(
        revision({
          _id: id(6),
          slug: 'terms-of-service',
          type: 'terms_of_service',
          version: '3.0',
          publication_status: 'draft',
          effective_at: new Date('2026-10-04T05:00:00.000Z'),
          content_sha256: '1'.repeat(64),
        }),
      );
      await h.seedRevision(
        revision({
          _id: id(7),
          slug: 'terms-of-service',
          type: 'terms_of_service',
          version: '4.0',
          publication_status: 'scheduled',
          effective_at: new Date('2026-12-01T05:00:00.000Z'),
          content_sha256: '2'.repeat(64),
        }),
      );
      const current = await h.port().findCurrentTerms(now);
      expectPlainRow(current);
      expect(current?._id).toEqual(id(2));
      expectExactPortRow({ ...current, _id: String(current?._id) }, [
        '_id',
        'version',
        'content_sha256',
        'effective_at',
      ]);
      expect(current).toEqual({
        _id: id(2),
        version: '2.0',
        content_sha256: 'e'.repeat(64),
        effective_at: new Date('2026-10-01T05:00:00.000Z'),
      });
    });

    it('accepts a scheduled base terms row effective at now and breaks ties by _id descending', async () => {
      const now = new Date('2026-11-15T05:00:00.000Z');
      await h.seedRevision(
        revision({
          _id: id(10),
          slug: 'terms-of-service',
          type: 'terms_of_service',
          version: '5.0',
          publication_status: 'scheduled',
          effective_at: now,
          content_sha256: '3'.repeat(64),
        }),
      );
      await h.seedRevision(
        revision({
          _id: id(11),
          slug: 'terms-of-service',
          type: 'terms_of_service',
          version: '5.1',
          publication_status: 'scheduled',
          effective_at: now,
          content_sha256: '4'.repeat(64),
        }),
      );
      const current = await h.port().findCurrentTerms(now);
      expectPlainRow(current);
      expect(current?._id).toEqual(id(11));
      expectExactPortRow({ ...current, _id: String(current?._id) }, [
        '_id',
        'version',
        'content_sha256',
        'effective_at',
      ]);
      expect(current?.version).toBe('5.1');
    });

    it('returns nulls for the missing reads', async () => {
      const now = new Date('2026-11-15T05:00:00.000Z');
      await expect(
        h.port().findPublicVersion(SLUG, '1.0', now),
      ).resolves.toBeNull();
      await expect(h.port().findLatestPublicRevision(SLUG)).resolves.toBeNull();
      await expect(
        h.port().findCurrentPublicRevision(SLUG, now),
      ).resolves.toBeNull();
      await expect(h.port().findActiveDefinition(SLUG)).resolves.toBeNull();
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
      await expect(
        h
          .brokenPort()
          .findCurrentPublicRevision(
            SLUG,
            new Date('2026-11-15T05:00:00.000Z'),
          ),
      ).rejects.toBeInstanceOf(Error);
      await expect(
        h.brokenPort().findActiveDefinition(SLUG),
      ).rejects.toBeInstanceOf(Error);
    });

    const legacyMember = {
      _id: MEMBER,
      id_firebase: 'contract-member-legacy',
      age_attested_at: BEFORE,
      updatedAt: BEFORE,
    };

    it.each<[string, Record<string, unknown>]>([
      ['with older Terms', member(MEMBER)],
      ['without any Terms fields', legacyMember],
      [
        'with grandfathered Terms and no hash',
        { ...legacyMember, terms_version_accepted: '2.2' },
      ],
      [
        'with the same Terms already accepted',
        member(MEMBER, {
          terms_version_accepted: TERMS.version,
          terms_content_sha256_accepted: TERMS.content_sha256,
        }),
      ],
    ])(
      'marks only the caller %s as having accepted the Terms',
      async (_, before) => {
        // Seed the decoy member first, so a dropped _id filter reaches it.
        const decoy = member(OTHER_MEMBER);
        await h.seedMember(decoy);
        await h.seedMember(before);
        expect(rowWithId(await h.storedMembers(), MEMBER)).toStrictEqual(
          before,
        );

        const found = await h.run((tx) =>
          h.port().markMemberTermsAccepted(MEMBER.toHexString(), accepted, tx),
        );
        expect(found).toBe(true);
        const stored = await h.storedMembers();
        expect(stored).toHaveLength(2);
        const target = rowWithId(stored, MEMBER);
        expect(target).toStrictEqual({
          ...before,
          terms_version_accepted: TERMS.version,
          terms_content_sha256_accepted: TERMS.content_sha256,
          terms_accepted_at: NOW,
          updatedAt: expect.any(Date),
        });
        const updatedAt = target?.updatedAt as Date | undefined;
        expect(updatedAt?.getTime()).toBeGreaterThan(BEFORE.getTime());
        expect(rowWithId(stored, OTHER_MEMBER)).toStrictEqual(decoy);
      },
    );

    it('leaves a member stored under a text id unchanged', async () => {
      if (h.supportsTextUserId === false) return;
      const before = { ...legacyMember, _id: MEMBER.toHexString() };
      await h.seedMember(before);
      expect(await h.storedMembers()).toStrictEqual([before]);

      const found = await h.run((tx) =>
        h.port().markMemberTermsAccepted(MEMBER.toHexString(), accepted, tx),
      );
      expect(found).toBe(false);
      expect(await h.storedMembers()).toStrictEqual([before]);
    });

    it('answers false for a missing member and writes no member row', async () => {
      await h.seedMember(member(OTHER_MEMBER));
      const found = await h.run((tx) =>
        h.port().markMemberTermsAccepted(MEMBER.toHexString(), accepted, tx),
      );
      expect(found).toBe(false);
      expect(await h.storedMembers()).toEqual([member(OTHER_MEMBER)]);
    });

    it('refuses a member Terms hash that is not 64 lowercase hex characters, then takes a valid one', async () => {
      await h.seedMember(member(MEMBER));
      const error = await failureOf(
        h.run((tx) =>
          h
            .port()
            .markMemberTermsAccepted(
              MEMBER.toHexString(),
              { ...accepted, content_sha256: 'F'.repeat(64) },
              tx,
            ),
        ),
      );
      expect(error).toBeInstanceOf(Error);
      expect(error).not.toBeInstanceOf(DuplicateKeyError);
      expect(await h.storedMembers()).toEqual([member(MEMBER)]);
      // The control: the same write with a valid hash goes through.
      const found = await h.run((tx) =>
        h.port().markMemberTermsAccepted(MEMBER.toHexString(), accepted, tx),
      );
      expect(found).toBe(true);
      expect(rowWithId(await h.storedMembers(), MEMBER)).toMatchObject({
        terms_content_sha256_accepted: TERMS.content_sha256,
      });
    });

    it('rolls the member Terms update back when the transaction aborts', async () => {
      await h.seedMember(member(MEMBER));
      await expect(
        h.run(async (tx) => {
          const found = await h
            .port()
            .markMemberTermsAccepted(MEMBER.toHexString(), accepted, tx);
          expect(found).toBe(true);
          throw new Error('abort the member update');
        }),
      ).rejects.toThrow('abort the member update');
      expect(await h.storedMembers()).toEqual([member(MEMBER)]);
    });

    it('inserts acceptance evidence for the caller beside same-member, same-version and same-hash decoys', async () => {
      const decoys = [
        acceptanceRow(4, OTHER_MEMBER),
        acceptanceRow(5, MEMBER, { version: '1.0' }),
        acceptanceRow(6, MEMBER, { content_sha256: OLD_HASH }),
      ];
      for (const row of decoys) await h.seedAcceptance(row);
      await h.run((tx) => h.port().recordTermsAcceptance(acceptance, tx));
      const stored = await h.storedAcceptances();
      expect(stored).toHaveLength(4);
      for (const row of decoys) {
        expect(rowWithId(stored, row._id as Types.ObjectId)).toEqual(row);
      }
      const inserted = stored.filter(
        (row) => !decoys.some((decoy) => String(decoy._id) === String(row._id)),
      );
      expect(inserted).toHaveLength(1);
      expect(inserted[0]._id).toBeDefined();
      expect(written(inserted[0])).toEqual({
        user_id: MEMBER,
        version: TERMS.version,
        content_sha256: TERMS.content_sha256,
        accepted_at: NOW,
        source: 'reauthenticated_acceptance',
      });
    });

    it('keeps a matched acceptance exactly as stored, even one that lacks a field the insert sets', async () => {
      const { source: _source, ...withoutSource } = acceptanceRow(7, MEMBER);
      await h.seedAcceptance(withoutSource);
      await h.run((tx) => h.port().recordTermsAcceptance(acceptance, tx));
      await h.run((tx) => h.port().recordTermsAcceptance(acceptance, tx));
      expect(await h.storedAcceptances()).toEqual([withoutSource]);
    });

    it('rolls an inserted acceptance back when the transaction aborts', async () => {
      await expect(
        h.run(async (tx) => {
          await h.port().recordTermsAcceptance(acceptance, tx);
          throw new Error('abort the acceptance');
        }),
      ).rejects.toThrow('abort the acceptance');
      expect(await h.storedAcceptances()).toEqual([]);
    });

    it('inside run, recordTermsAcceptance itself rejects with DuplicateKeyError on a store duplicate', async () => {
      await h.addAcceptanceTimeFence();
      const taken = acceptanceRow(4, OTHER_MEMBER, { accepted_at: NOW });
      await h.seedAcceptance(taken);
      let seen: unknown;
      let attempts = 0;
      await expect(
        h.run(async (tx) => {
          attempts += 1;
          if (attempts > 1) throw new Error('fn ran again');
          try {
            await h.port().recordTermsAcceptance(acceptance, tx);
          } catch (error) {
            seen = error;
            throw error;
          }
        }),
      ).rejects.toBeInstanceOf(DuplicateKeyError);
      expect(seen).toBeInstanceOf(DuplicateKeyError);
      expect(attempts).toBe(1);
      expect(await h.storedAcceptances()).toEqual([taken]);
    });

    it('a store duplicate that fn swallows still ends the run with DuplicateKeyError and commits nothing', async () => {
      await h.addAcceptanceTimeFence();
      const taken = acceptanceRow(4, OTHER_MEMBER, { accepted_at: NOW });
      await h.seedAcceptance(taken);
      await h.seedMember(member(MEMBER));
      let attempts = 0;
      await expect(
        h.run(async (tx) => {
          attempts += 1;
          if (attempts > 1) throw new Error('fn ran again');
          await h
            .port()
            .markMemberTermsAccepted(MEMBER.toHexString(), accepted, tx);
          await h
            .port()
            .recordTermsAcceptance(acceptance, tx)
            .catch(() => undefined);
        }),
      ).rejects.toBeInstanceOf(DuplicateKeyError);
      expect(attempts).toBe(1);
      expect(await h.storedMembers()).toEqual([member(MEMBER)]);
      expect(await h.storedAcceptances()).toEqual([taken]);
    });

    it('appends decisions in a run and with a null token, never merging two equal ones', async () => {
      await h.seedDecision(decisionRow(8));
      await h.run((tx) => h.port().appendTermsDecision(decision(), tx));
      await h.port().appendTermsDecision(decision(), null);
      await h
        .port()
        .appendTermsDecision(
          decision({ decision: 'not_now', decided_at: BEFORE }),
          null,
        );
      const stored = await h.storedDecisions();
      expect(stored).toHaveLength(4);
      expect(rowWithId(stored, id(8))).toEqual(decisionRow(8));
      const appended = stored.filter(
        (row) => String(row._id) !== String(id(8)),
      );
      for (const row of appended) expect(row._id).toBeDefined();
      const expected = {
        user_id: MEMBER,
        version: TERMS.version,
        content_sha256: TERMS.content_sha256,
        decision: 'accepted',
        decided_at: NOW,
        source: 'reauthentication_notice',
      };
      // Sorted by decision, so the check does not lean on either store's order.
      expect(
        appended
          .map((row) => written(row))
          .sort((left, right) =>
            String(left.decision).localeCompare(String(right.decision)),
          ),
      ).toEqual([
        expected,
        expected,
        { ...expected, decision: 'not_now', decided_at: BEFORE },
      ]);
    });

    it('normalizes a decision duplicate inside the run callback', async () => {
      await h.addDecisionTimeFence();
      const taken = decisionRow(8);
      await h.seedDecision(taken);
      let seen: unknown;

      await expect(
        h.run(async (tx) => {
          try {
            await h
              .port()
              .appendTermsDecision(decision({ decided_at: BEFORE }), tx);
          } catch (error) {
            seen = error;
            throw error;
          }
        }),
      ).rejects.toBeInstanceOf(DuplicateKeyError);
      expect(seen).toBeInstanceOf(DuplicateKeyError);
      expect(await h.storedDecisions()).toEqual([taken]);
    });

    it('a swallowed decision duplicate ends the run after one attempt and commits nothing', async () => {
      await h.addDecisionTimeFence();
      const taken = decisionRow(8);
      await h.seedDecision(taken);
      let attempts = 0;
      const error = await failureOf(
        h.run(async (tx) => {
          attempts += 1;
          if (attempts > 1) throw new Error('fn ran again');
          await h.port().recordTermsAcceptance(acceptance, tx);
          await h.port().appendTermsDecision(decision(), tx);
          await h
            .port()
            .appendTermsDecision(decision({ decided_at: BEFORE }), tx)
            .catch(() => undefined);
        }),
      );
      expect(attempts).toBe(1);
      expect(error).toBeInstanceOf(DuplicateKeyError);
      expect(await h.storedAcceptances()).toEqual([]);
      expect(await h.storedDecisions()).toEqual([taken]);
    });

    it('rolls an appended decision back when the transaction aborts', async () => {
      await expect(
        h.run(async (tx) => {
          await h.port().appendTermsDecision(decision(), tx);
          throw new Error('abort the decision');
        }),
      ).rejects.toThrow('abort the decision');
      expect(await h.storedDecisions()).toEqual([]);
    });

    it('keeps a standalone decline when the transaction aborts its acceptance decision', async () => {
      await expect(
        h.run(async (tx) => {
          await h.port().appendTermsDecision(decision(), tx);
          await h
            .port()
            .appendTermsDecision(
              decision({ decision: 'not_now', decided_at: BEFORE }),
              null,
            );
          throw new Error('abort the acceptance decision');
        }),
      ).rejects.toThrow('abort the acceptance decision');
      expect((await h.storedDecisions()).map((row) => written(row))).toEqual([
        written(decisionRow(8)),
      ]);
    });

    it('a refused acceptance rolls back the member update written before it', async () => {
      await h.seedMember(member(MEMBER));
      let refusalReached = false;
      const error = await failureOf(
        h.run(async (tx) => {
          const found = await h
            .port()
            .markMemberTermsAccepted(MEMBER.toHexString(), accepted, tx);
          expect(found).toBe(true);
          refusalReached = true;
          await h.brokenPort().recordTermsAcceptance(acceptance, tx);
        }),
      );
      // The error is the refused acceptance, not a failure before it.
      expect(refusalReached).toBe(true);
      expect(error).toBeInstanceOf(Error);
      expect(error).not.toBeInstanceOf(DuplicateKeyError);
      expect(await h.storedMembers()).toEqual([member(MEMBER)]);
      expect(await h.storedAcceptances()).toEqual([]);
    });

    it('a refused decision rolls back the member update and the acceptance written before it', async () => {
      await h.seedMember(member(MEMBER));
      let refusalReached = false;
      const error = await failureOf(
        h.run(async (tx) => {
          const found = await h
            .port()
            .markMemberTermsAccepted(MEMBER.toHexString(), accepted, tx);
          expect(found).toBe(true);
          await h.port().recordTermsAcceptance(acceptance, tx);
          refusalReached = true;
          await h.brokenPort().appendTermsDecision(decision(), tx);
        }),
      );
      // The error is the refused decision, not a failure before it.
      expect(refusalReached).toBe(true);
      expect(error).toBeInstanceOf(Error);
      expect(error).not.toBeInstanceOf(DuplicateKeyError);
      expect(await h.storedMembers()).toEqual([member(MEMBER)]);
      expect(await h.storedAcceptances()).toEqual([]);
      expect(await h.storedDecisions()).toEqual([]);
    });

    it('rethrows a store failure from each Terms write, never as a duplicate', async () => {
      await h.seedMember(member(MEMBER));
      // The healthy port takes the same calls first, so a stub that throws
      // fails here instead of passing on its own error.
      await h.run(async (tx) => {
        const found = await h
          .port()
          .markMemberTermsAccepted(MEMBER.toHexString(), accepted, tx);
        expect(found).toBe(true);
        await h.port().recordTermsAcceptance(acceptance, tx);
        await h.port().appendTermsDecision(decision(), tx);
      });
      await h.port().appendTermsDecision(decision(), null);
      const members = await h.storedMembers();
      const acceptances = await h.storedAcceptances();
      const decisions = await h.storedDecisions();
      expect(acceptances).toHaveLength(1);
      expect(decisions).toHaveLength(2);
      const failures = [
        await failureOf(
          h.run((tx) =>
            h
              .brokenPort()
              .markMemberTermsAccepted(MEMBER.toHexString(), accepted, tx),
          ),
        ),
        await failureOf(
          h.run((tx) => h.brokenPort().recordTermsAcceptance(acceptance, tx)),
        ),
        await failureOf(
          h.run((tx) => h.brokenPort().appendTermsDecision(decision(), tx)),
        ),
        await failureOf(h.brokenPort().appendTermsDecision(decision(), null)),
      ];
      for (const error of failures) {
        expect(error).toBeInstanceOf(Error);
        expect(error).not.toBeInstanceOf(DuplicateKeyError);
      }
      expect(await h.storedMembers()).toEqual(members);
      expect(await h.storedAcceptances()).toEqual(acceptances);
      expect(await h.storedDecisions()).toEqual(decisions);
    });
  });
}
