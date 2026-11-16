import mongoose, { Types, type Connection, type Model } from 'mongoose';

import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import {
  createFailingView,
  storedRows,
} from 'src/test-support/mongo-port-contract';

import { MongoSupportInboxNotesAdapter } from './support-inbox-notes.mongo.adapter';
import { describeSupportInboxNotesPortContract } from './support-inbox-notes.port.contract';
import {
  SupportMemberNote,
  SupportMemberNoteSchema,
  type SupportMemberNoteDocument,
} from './schemas/support-member-note.schema';
import {
  SupportSavedReply,
  SupportSavedReplySchema,
  type SupportSavedReplyDocument,
} from './schemas/support-saved-reply.schema';

/**
 * #6468 Part 1: the support inbox notes port on a REAL MongoDB replica set.
 * Skipped unless QA_LOCAL_MONGO_URI is a loopback URI (`npm run test:mongo`).
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

const NOTES = 'support_member_notes';
const REPLIES = 'support_saved_replies';
const FAILING_NOTES = 'support_member_notes_failing';
const FAILING_REPLIES = 'support_saved_replies_failing';
const NOTES_INDEX = 'user_id_1_createdAt_-1__id_-1';
const MEMBER = '64b0000000000000000000a1';

describeLocalMongo(
  'MongoSupportInboxNotesAdapter on a real MongoDB (#6468)',
  () => {
    jest.setTimeout(60_000);
    const database = `data_access_support_inbox_notes_${process.pid}_${Date.now()}`;
    let connection: Connection;
    let notes: Model<SupportMemberNoteDocument>;
    let replies: Model<SupportSavedReplyDocument>;
    let brokenNotes: Model<SupportMemberNoteDocument>;
    let brokenReplies: Model<SupportSavedReplyDocument>;

    beforeAll(async () => {
      connection = await mongoose
        .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
          autoIndex: false,
          autoCreate: false,
        })
        .asPromise();
      notes = connection.model<SupportMemberNoteDocument>(
        SupportMemberNote.name,
        SupportMemberNoteSchema,
      );
      replies = connection.model<SupportSavedReplyDocument>(
        SupportSavedReply.name,
        SupportSavedReplySchema,
      );
      await notes.createCollection();
      await replies.createCollection();
      await createFailingView(connection, NOTES, FAILING_NOTES);
      await createFailingView(connection, REPLIES, FAILING_REPLIES);
      const failingNotesSchema = SupportMemberNoteSchema.clone();
      failingNotesSchema.set('collection', FAILING_NOTES);
      const failingRepliesSchema = SupportSavedReplySchema.clone();
      failingRepliesSchema.set('collection', FAILING_REPLIES);
      brokenNotes = connection.model<SupportMemberNoteDocument>(
        'SupportMemberNoteFailing',
        failingNotesSchema,
        FAILING_NOTES,
      );
      brokenReplies = connection.model<SupportSavedReplyDocument>(
        'SupportSavedReplyFailing',
        failingRepliesSchema,
        FAILING_REPLIES,
      );
    });

    afterAll(async () => {
      await connection?.dropDatabase().catch(() => undefined);
      await connection?.close();
    });

    const notesCollection = () => connection.collection(NOTES);

    describeSupportInboxNotesPortContract('MongoDB', () => ({
      port: () => new MongoSupportInboxNotesAdapter(notes, replies),
      reset: async () => {
        await notes.deleteMany({});
        await replies.deleteMany({});
      },
      storeNote: async (row) => {
        await notesCollection().insertOne({
          _id: new Types.ObjectId(row._id),
          user_id: new Types.ObjectId(row.user_id),
          text: row.text,
          author_id: row.author_id,
          author_label: row.author_label,
          createdAt: row.createdAt,
          updatedAt: row.createdAt,
          __v: 0,
        });
      },
      storeReply: async (row) => {
        await connection.collection(REPLIES).insertOne({
          _id: new Types.ObjectId(row._id),
          title: row.title,
          body: row.body,
          updated_by_admin_id: row.updated_by_admin_id,
          updated_by_label: row.updated_by_label,
          createdAt: row.updatedAt,
          updatedAt: row.updatedAt,
          __v: 0,
        });
      },
      storedNotes: () => storedRows(connection, NOTES),
      storedReplies: () => storedRows(connection, REPLIES),
      brokenPort: () =>
        new MongoSupportInboxNotesAdapter(brokenNotes, brokenReplies),
    }));

    it('keeps the collection names the service always wrote to', () => {
      expect(notes.collection.name).toBe(NOTES);
      expect(replies.collection.name).toBe(REPLIES);
    });

    it('builds the notes index on a list, and again on an add after it was dropped', async () => {
      const listed = new MongoSupportInboxNotesAdapter(notes, replies);
      await listed.listMemberNotes([MEMBER]);
      await expectNotesIndex(connection);
      await notesCollection().dropIndex(NOTES_INDEX);
      const added = new MongoSupportInboxNotesAdapter(notes, replies);
      await added.addMemberNote({
        userId: MEMBER,
        text: 'After the drop',
        authorId: 'admin-1',
        authorLabel: 'Ada Admin',
      });
      await expectNotesIndex(connection);
    });

    it('does not build the notes index when deleting one member notes', async () => {
      await notesCollection()
        .dropIndex(NOTES_INDEX)
        .catch(() => undefined);
      const port = new MongoSupportInboxNotesAdapter(notes, replies);
      await port.deleteNotesForUser(MEMBER);
      const names = (await notesCollection().indexes()).map(
        (index) => index.name,
      );
      expect(names).not.toContain(NOTES_INDEX);
    });
  },
);

async function expectNotesIndex(connection: Connection): Promise<void> {
  const indexes = await connection.collection(NOTES).indexes();
  const index = indexes.find((item) => item.name === NOTES_INDEX);
  expect(index).toBeDefined();
  expect(Object.entries(index!.key)).toEqual([
    ['user_id', 1],
    ['createdAt', -1],
    ['_id', -1],
  ]);
}
