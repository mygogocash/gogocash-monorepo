import { ADMIN_V2_INBOX_SAVED_REPLIES_MAX } from '@gogocash/contracts';

import { expectPlainRow } from 'src/test-support/mongo-port-contract';

import type {
  NewMemberNote,
  NewSavedReply,
  SupportInboxNotesPort,
} from './support-inbox-notes.port';

/**
 * The contract every `SupportInboxNotesPort` adapter keeps (#6468 Part 1).
 * The MongoDB adapter runs it now; a later adapter runs the same suite.
 * Data is synthetic. The harness writes rows outside the port, with chosen
 * ids, because `add` mints its own.
 */
export interface SupportInboxNotesContractHarness {
  /** A port over the stores the suite empties before each test. */
  port(): SupportInboxNotesPort;
  /** Empties both stores. */
  reset(): Promise<void>;
  /** Writes one note exactly as given, outside the port. */
  storeNote(row: StoredNoteFixture): Promise<void>;
  /** Writes one saved reply exactly as given, outside the port. */
  storeReply(row: StoredReplyFixture): Promise<void>;
  /** Every note, read outside the port, without store-only fields. */
  storedNotes(): Promise<Array<Record<string, unknown>>>;
  /** Every saved reply, read outside the port, without store-only fields. */
  storedReplies(): Promise<Array<Record<string, unknown>>>;
  /** A port whose database fails every read and refuses every write. */
  brokenPort(): SupportInboxNotesPort;
}

type StoredNoteFixture = {
  _id: string;
  user_id: string;
  text: string;
  author_id: string;
  author_label: string;
  createdAt: Date;
};

type StoredReplyFixture = {
  _id: string;
  title: string;
  body: string;
  updated_by_admin_id: string;
  updated_by_label: string;
  updatedAt: Date;
};

const MEMBER = '64b0000000000000000000a1';
const OTHER = '64b0000000000000000000b2';
const NOTE_A = '64b00000000000000000aa01';
const NOTE_B = '64b00000000000000000aa02';
const NOTE_C = '64b00000000000000000aa03';
const REPLY_Z = '64b00000000000000000bb01';
const REPLY_A = '64b00000000000000000bb02';
const ABSENT = '64b00000000000000000ee01';
const FEB = new Date('2026-02-02T00:00:00.000Z');
const JAN = new Date('2026-01-01T00:00:00.000Z');
const AUTHOR = 'admin-1';
const LABEL = 'Ada Admin';

const NOTE_KEYS = [
  '_id',
  'user_id',
  'text',
  'author_id',
  'author_label',
  'createdAt',
];
const REPLY_KEYS = ['_id', 'title', 'body', 'updated_by_label', 'updatedAt'];

function note(
  id: string,
  userId: string,
  text: string,
  createdAt: Date,
): StoredNoteFixture {
  return {
    _id: id,
    user_id: userId,
    text,
    author_id: AUTHOR,
    author_label: LABEL,
    createdAt,
  };
}

function reply(
  id: string,
  title: string,
  updatedAt: Date,
  who: { adminId: string; label: string } = { adminId: AUTHOR, label: LABEL },
): StoredReplyFixture {
  return {
    _id: id,
    title,
    body: `${title} body`,
    updated_by_admin_id: who.adminId,
    updated_by_label: who.label,
    updatedAt,
  };
}

/** 24-character hex, `1` through `n`, so `_id` order is numeric order. */
function hexId(n: number): string {
  return n.toString(16).padStart(24, '0');
}

const NEW_NOTE: NewMemberNote = {
  userId: MEMBER,
  text: 'Called the member back.',
  authorId: AUTHOR,
  authorLabel: LABEL,
};

const NEW_REPLY: NewSavedReply = {
  title: 'Apology',
  body: 'Sorry about the delay.',
  updatedByAdminId: AUTHOR,
  updatedByLabel: LABEL,
};

export function describeSupportInboxNotesPortContract(
  name: string,
  harness: () => SupportInboxNotesContractHarness,
): void {
  describe(`SupportInboxNotesPort contract: ${name}`, () => {
    let h: SupportInboxNotesContractHarness;
    beforeEach(async () => {
      h = harness();
      await h.reset();
    });

    describe('listMemberNotes', () => {
      it('answers newest first, and a later id first when the times match', async () => {
        // C, then A, then B: insertion order and an `_id` sort are not B, A, C.
        await h.storeNote(note(NOTE_C, MEMBER, 'oldest', JAN));
        await h.storeNote(note(NOTE_A, MEMBER, 'lower id', FEB));
        await h.storeNote(note(NOTE_B, MEMBER, 'higher id', FEB));
        await h.storeNote(note(ABSENT, OTHER, 'other account', FEB));
        const rows = await h.port().listMemberNotes([MEMBER]);
        expectPlainRow(rows);
        expect(rows.map((row) => row._id)).toEqual([NOTE_B, NOTE_A, NOTE_C]);
        expect(rows.map((row) => row.text)).toEqual([
          'higher id',
          'lower id',
          'oldest',
        ]);
        expect(Object.keys(rows[0]!).sort()).toEqual([...NOTE_KEYS].sort());
        expect(rows[0]!.createdAt).toEqual(FEB);
        expect(rows[2]!.createdAt).toEqual(JAN);
      });

      it('reads every account it was given and no other', async () => {
        await h.storeNote(note(NOTE_A, MEMBER, 'kept', FEB));
        await h.storeNote(note(NOTE_B, OTHER, 'closed', FEB));
        await h.storeNote(note(NOTE_C, ABSENT, 'outsider', FEB));
        const rows = await h.port().listMemberNotes([MEMBER, OTHER]);
        expect(rows.map((row) => row._id).sort()).toEqual(
          [NOTE_A, NOTE_B].sort(),
        );
      });

      it('answers an empty list when the account has no notes', async () => {
        await expect(h.port().listMemberNotes([MEMBER])).resolves.toEqual([]);
      });

      it('answers at most 200 notes, newest first', async () => {
        const total = 201;
        for (let i = 1; i <= total; i += 1) {
          await h.storeNote(
            note(
              hexId(i),
              MEMBER,
              `note ${i}`,
              new Date(Date.UTC(2026, 0, 1) + i * 1000),
            ),
          );
        }
        const rows = await h.port().listMemberNotes([MEMBER]);
        expect(rows).toHaveLength(200);
        expect(rows.map((row) => row._id)).toEqual(
          Array.from({ length: 200 }, (_, offset) => hexId(total - offset)),
        );
      });
    });

    describe('addMemberNote', () => {
      it('stores the note and answers a plain row with a hex id', async () => {
        const row = await h.port().addMemberNote(NEW_NOTE);
        expectPlainRow(row);
        expect(row._id).toMatch(/^[0-9a-f]{24}$/i);
        expect(row.user_id).toBe(MEMBER);
        expect(row.text).toBe(NEW_NOTE.text);
        expect(row.author_id).toBe(AUTHOR);
        expect(row.author_label).toBe(LABEL);
        expect(row.createdAt).toBeInstanceOf(Date);
        expect(Object.keys(row).sort()).toEqual([...NOTE_KEYS].sort());
        expect(await h.storedNotes()).toEqual([
          expect.objectContaining({ text: NEW_NOTE.text }),
        ]);
        await expect(h.port().listMemberNotes([MEMBER])).resolves.toEqual([
          row,
        ]);
      });
    });

    describe('deleteMemberNote', () => {
      it("deletes that note once, and leaves the member's other note and another account", async () => {
        await h.storeNote(note(NOTE_C, MEMBER, 'also kept', JAN));
        await h.storeNote(note(NOTE_A, MEMBER, 'gone', FEB));
        await h.storeNote(note(NOTE_B, OTHER, 'other', FEB));
        await expect(h.port().deleteMemberNote(NOTE_A, [MEMBER])).resolves.toBe(
          1,
        );
        await expect(h.port().deleteMemberNote(NOTE_A, [MEMBER])).resolves.toBe(
          0,
        );
        const stored = await h.storedNotes();
        expect(stored).toHaveLength(2);
        expect(stored).toEqual(
          expect.arrayContaining([
            expect.objectContaining({ text: 'also kept' }),
            expect.objectContaining({ text: 'other' }),
          ]),
        );
        expect(stored.map((row) => row.text)).not.toContain('gone');
        await expect(h.port().deleteMemberNote(NOTE_B, [MEMBER])).resolves.toBe(
          0,
        );
      });

      it('answers 0 for an id that is not there', async () => {
        await expect(h.port().deleteMemberNote(ABSENT, [MEMBER])).resolves.toBe(
          0,
        );
      });
    });

    describe('listSavedReplies', () => {
      it('answers in _id order, which is not insertion order or title order', async () => {
        // Title A has the higher id and is written first. Title order and
        // insertion order are both A then Z. `_id` order is Z then A.
        await h.storeReply(reply(REPLY_A, 'Alpha', FEB));
        await h.storeReply(reply(REPLY_Z, 'Zulu', JAN));
        const rows = await h.port().listSavedReplies();
        expectPlainRow(rows);
        expect(rows.map((row) => row._id)).toEqual([REPLY_Z, REPLY_A]);
        expect(rows.map((row) => row.title)).toEqual(['Zulu', 'Alpha']);
        expect(Object.keys(rows[0]!).sort()).toEqual([...REPLY_KEYS].sort());
        expect(rows[0]).not.toHaveProperty('updated_by_admin_id');
        expect(rows[0]!.updatedAt).toEqual(JAN);
      });

      it('answers an empty list when none are stored', async () => {
        await expect(h.port().listSavedReplies()).resolves.toEqual([]);
      });

      it('answers at most twice the saved-reply cap, in _id order', async () => {
        const bound = 2 * ADMIN_V2_INBOX_SAVED_REPLIES_MAX;
        const total = bound + 1;
        for (let i = 1; i <= total; i += 1) {
          await h.storeReply(reply(hexId(i), `Reply ${i}`, JAN));
        }
        const rows = await h.port().listSavedReplies();
        expect(rows).toHaveLength(bound);
        expect(rows.map((row) => row._id)).toEqual(
          Array.from({ length: bound }, (_, index) => hexId(index + 1)),
        );
      });
    });

    describe('countSavedReplies', () => {
      it('answers 0 for an empty store', async () => {
        await expect(h.port().countSavedReplies()).resolves.toBe(0);
      });

      it('counts the rows that were stored', async () => {
        await h.storeReply(reply(REPLY_Z, 'Zulu', JAN));
        await h.storeReply(reply(REPLY_A, 'Alpha', FEB));
        await expect(h.port().countSavedReplies()).resolves.toBe(2);
      });
    });

    describe('addSavedReply', () => {
      it('stores the reply and answers a plain row without the admin id', async () => {
        const row = await h.port().addSavedReply(NEW_REPLY);
        expectPlainRow(row);
        expect(row._id).toMatch(/^[0-9a-f]{24}$/i);
        expect(row.title).toBe(NEW_REPLY.title);
        expect(row.body).toBe(NEW_REPLY.body);
        expect(row.updated_by_label).toBe(LABEL);
        expect(row.updatedAt).toBeInstanceOf(Date);
        expect(Object.keys(row).sort()).toEqual([...REPLY_KEYS].sort());
        expect(await h.storedReplies()).toEqual([
          expect.objectContaining({
            title: NEW_REPLY.title,
            body: NEW_REPLY.body,
            updated_by_label: LABEL,
          }),
        ]);
      });
    });

    describe('updateSavedReply', () => {
      it('replaces that reply, records the new label and admin id, and leaves the other reply', async () => {
        const oldWho = { adminId: 'admin-old', label: 'Old Label' };
        // Zulu is stored first and has the lower id, so a write that drops
        // the id hits Zulu on an insertion-ordered fake and on MongoDB.
        await h.storeReply(reply(REPLY_Z, 'Zulu', JAN, oldWho));
        await h.storeReply(reply(REPLY_A, 'Alpha', FEB, oldWho));
        const row = await h.port().updateSavedReply(REPLY_A, NEW_REPLY);
        expectPlainRow(row);
        expect(row).toMatchObject({
          _id: REPLY_A,
          title: NEW_REPLY.title,
          body: NEW_REPLY.body,
          updated_by_label: LABEL,
        });
        expect(row!.updatedAt).toBeInstanceOf(Date);
        expect(Object.keys(row!).sort()).toEqual([...REPLY_KEYS].sort());
        expect(await h.storedReplies()).toEqual(
          expect.arrayContaining([
            expect.objectContaining({
              title: 'Zulu',
              updated_by_label: 'Old Label',
              updated_by_admin_id: 'admin-old',
            }),
            expect.objectContaining({
              title: NEW_REPLY.title,
              body: NEW_REPLY.body,
              updated_by_label: LABEL,
              updated_by_admin_id: AUTHOR,
            }),
          ]),
        );
      });

      it('answers null when the id is not there', async () => {
        await expect(
          h.port().updateSavedReply(ABSENT, NEW_REPLY),
        ).resolves.toBeNull();
        expect(await h.storedReplies()).toEqual([]);
      });
    });

    describe('deleteSavedReply', () => {
      it('deletes that reply once', async () => {
        await h.storeReply(reply(REPLY_Z, 'Zulu', JAN));
        await h.storeReply(reply(REPLY_A, 'Alpha', FEB));
        await expect(h.port().deleteSavedReply(REPLY_Z)).resolves.toBe(1);
        await expect(h.port().deleteSavedReply(REPLY_Z)).resolves.toBe(0);
        expect(await h.storedReplies()).toEqual([
          expect.objectContaining({ title: 'Alpha' }),
        ]);
      });

      it('answers 0 for an id that is not there', async () => {
        await expect(h.port().deleteSavedReply(ABSENT)).resolves.toBe(0);
      });
    });

    describe('deleteNotesForUser', () => {
      it('deletes every note about that member and leaves the other', async () => {
        await h.storeNote(note(NOTE_A, MEMBER, 'one', FEB));
        await h.storeNote(note(NOTE_B, MEMBER, 'two', JAN));
        await h.storeNote(note(NOTE_C, OTHER, 'other', FEB));
        await expect(h.port().deleteNotesForUser(MEMBER)).resolves.toBe(2);
        expect(await h.storedNotes()).toEqual([
          expect.objectContaining({ text: 'other' }),
        ]);
      });

      it('answers 0 when the member has no notes', async () => {
        await expect(h.port().deleteNotesForUser(MEMBER)).resolves.toBe(0);
      });
    });

    describe('a database failure', () => {
      it('makes every method throw, never an empty, zero, or null answer', async () => {
        const broken = h.brokenPort();
        await expect(broken.listMemberNotes([MEMBER])).rejects.toThrow();
        await expect(broken.addMemberNote(NEW_NOTE)).rejects.toThrow();
        await expect(
          broken.deleteMemberNote(NOTE_A, [MEMBER]),
        ).rejects.toThrow();
        await expect(broken.listSavedReplies()).rejects.toThrow();
        await expect(broken.countSavedReplies()).rejects.toThrow();
        await expect(broken.addSavedReply(NEW_REPLY)).rejects.toThrow();
        await expect(
          broken.updateSavedReply(REPLY_Z, NEW_REPLY),
        ).rejects.toThrow();
        await expect(broken.deleteSavedReply(REPLY_Z)).rejects.toThrow();
        await expect(broken.deleteNotesForUser(MEMBER)).rejects.toThrow();
      });
    });
  });
}
