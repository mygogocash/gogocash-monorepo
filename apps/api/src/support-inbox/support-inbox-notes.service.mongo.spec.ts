import {
  ADMIN_V2_INBOX_MEMBER_NOT_FOUND_MESSAGE,
  ADMIN_V2_INBOX_SAVED_REPLIES_FULL_MESSAGE,
  ADMIN_V2_INBOX_SAVED_REPLIES_MAX,
} from '@gogocash/contracts';
import mongoose, { type Connection, type Model, Types } from 'mongoose';

import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { User, UserSchema } from 'src/user/schemas/user.schema';

import { HQ_ACCESS, type AdminGeoAccess } from '../admin/scope/admin-geo-scope';

import {
  SupportMemberNote,
  SupportMemberNoteSchema,
} from './schemas/support-member-note.schema';
import {
  SupportSavedReply,
  SupportSavedReplySchema,
} from './schemas/support-saved-reply.schema';
import { MongoSupportInboxNotesAdapter } from './support-inbox-notes.mongo.adapter';
import { SupportInboxNotesService } from './support-inbox-notes.service';
import { MongoSupportInboxMemberAdapter } from './support-inbox-member.mongo.adapter';

/**
 * #4273 slice 2 on a REAL MongoDB (review round 1, M1 and L5): the notes
 * routes' member check runs in the server's own query engine, so a member
 * outside the admin's markets, a member with no market (home market TH), an
 * empty country assignment and an erased (anonymized) member answer as the
 * service says; notes are stored with a real ObjectId and timestamps; the
 * index bootstrap builds the notes index; and two saved replies added at once
 * at 99 never leave more than 100.
 *
 * Skipped unless QA_LOCAL_MONGO_URI is a loopback URI (`npm run test:mongo`).
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

type AnyModel = Model<any>;

const ADMIN = { id: 'admin-1', label: 'support@gogocash.co' };
const TH_ONLY: AdminGeoAccess = {
  scope: { kind: 'country', countryCodes: ['TH'] },
  countrySet: ['TH'],
};
const VN_ONLY: AdminGeoAccess = {
  scope: { kind: 'country', countryCodes: ['VN'] },
  countrySet: ['VN'],
};
const EMPTY_ASSIGNMENT: AdminGeoAccess = {
  scope: { kind: 'country', countryCodes: [] },
  countrySet: [],
};
const memberNotFound = {
  status: 404,
  message: ADMIN_V2_INBOX_MEMBER_NOT_FOUND_MESSAGE,
};

describeLocalMongo(
  'SupportInboxNotesService on a real MongoDB (#4273 slice 2)',
  () => {
    jest.setTimeout(60_000);
    const database = `support_notes_${process.pid}_${Date.now()}`;
    let connection: Connection;
    let userModel: AnyModel;
    let noteModel: AnyModel;
    let replyModel: AnyModel;
    let service: SupportInboxNotesService;

    const th = new Types.ObjectId();
    const vn = new Types.ObjectId();
    const legacy = new Types.ObjectId();
    const erased = new Types.ObjectId();
    // Founder decision 4A: a closed account merged into a kept one (#4336).
    const kept = new Types.ObjectId();
    const closed = new Types.ObjectId();

    beforeAll(async () => {
      connection = await mongoose
        .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
          autoIndex: false,
          autoCreate: false,
        })
        .asPromise();
      if (connection.db.databaseName !== database) {
        throw new Error('refusing to run outside the throwaway database');
      }
      userModel = connection.model(User.name, UserSchema);
      noteModel = connection.model(
        SupportMemberNote.name,
        SupportMemberNoteSchema,
      );
      replyModel = connection.model(
        SupportSavedReply.name,
        SupportSavedReplySchema,
      );
      await userModel.createCollection();
      await noteModel.createCollection();
      await replyModel.createCollection();
      await userModel.collection.insertMany([
        { _id: th, market: 'TH', anonymized_at: null },
        { _id: vn, market: 'VN', anonymized_at: null },
        // A pre-#1890 account: no market and no anonymized_at field at all.
        { _id: legacy },
        // Erased by the purge: the row and its market stay.
        { _id: erased, market: 'TH', anonymized_at: new Date() },
        {
          _id: kept,
          market: 'TH',
          anonymized_at: null,
          merged_account_ids: [closed],
        },
        {
          _id: closed,
          market: 'TH',
          anonymized_at: null,
          merged_into_user_id: kept,
        },
      ]);
      service = new SupportInboxNotesService(
        new MongoSupportInboxNotesAdapter(
          noteModel as never,
          replyModel as never,
        ),
        new MongoSupportInboxMemberAdapter(userModel as never),
      );
    });

    afterAll(async () => {
      if (connection) {
        await connection.dropDatabase();
        await connection.close();
      }
    });

    it('stores a note with an ObjectId and its times, and builds the notes index', async () => {
      const note = await service.addMemberNote(
        String(th),
        'Called back',
        ADMIN,
        HQ_ACCESS,
      );
      const raw = await noteModel.collection.findOne({
        _id: new Types.ObjectId(note.id),
      });
      expect(raw?.user_id).toBeInstanceOf(Types.ObjectId);
      expect(String(raw?.user_id)).toBe(String(th));
      expect(raw?.createdAt).toBeInstanceOf(Date);
      expect(note.createdAt).toBe((raw!.createdAt as Date).toISOString());
      const indexes = await noteModel.collection.indexes();
      expect(indexes.map((index) => index.key)).toContainEqual({
        user_id: 1,
        createdAt: -1,
        _id: -1,
      });
      await expect(
        service.listMemberNotes(String(th), TH_ONLY),
      ).resolves.toMatchObject({
        items: [{ id: note.id, text: 'Called back' }],
      });
    });

    it('a TH-only admin reaches TH and no-market members, never a VN one', async () => {
      await expect(
        service.listMemberNotes(String(th), TH_ONLY),
      ).resolves.toBeDefined();
      await expect(
        service.listMemberNotes(String(legacy), TH_ONLY),
      ).resolves.toEqual({ items: [] });
      await expect(
        service.listMemberNotes(String(vn), TH_ONLY),
      ).rejects.toMatchObject(memberNotFound);
      await expect(
        service.addMemberNote(String(vn), 'No', ADMIN, TH_ONLY),
      ).rejects.toMatchObject(memberNotFound);
      expect(await noteModel.countDocuments({ user_id: vn })).toBe(0);
    });

    it('a VN-only admin reaches VN and not the no-market member; an empty assignment reaches nobody', async () => {
      await expect(
        service.listMemberNotes(String(vn), VN_ONLY),
      ).resolves.toEqual({ items: [] });
      await expect(
        service.listMemberNotes(String(legacy), VN_ONLY),
      ).rejects.toMatchObject(memberNotFound);
      for (const member of [th, vn, legacy]) {
        await expect(
          service.listMemberNotes(String(member), EMPTY_ASSIGNMENT),
        ).rejects.toMatchObject(memberNotFound);
      }
    });

    it('an erased member answers 404 on read, write and delete, head office included, and nothing is stored', async () => {
      const left = await noteModel.collection.insertOne({
        user_id: erased,
        text: 'Written before the purge',
        author_id: 'admin-2',
        author_label: 'lead@gogocash.co',
        createdAt: new Date(),
        updatedAt: new Date(),
      });
      for (const access of [HQ_ACCESS, TH_ONLY]) {
        await expect(
          service.listMemberNotes(String(erased), access),
        ).rejects.toMatchObject(memberNotFound);
        await expect(
          service.addMemberNote(String(erased), 'Too late', ADMIN, access),
        ).rejects.toMatchObject(memberNotFound);
        await expect(
          service.deleteMemberNote(
            String(erased),
            String(left.insertedId),
            access,
          ),
        ).rejects.toMatchObject(memberNotFound);
      }
      expect(await noteModel.countDocuments({ user_id: erased })).toBe(1);
      // The purge's own pass still reaches it.
      await expect(service.deleteForUser(erased)).resolves.toBe(1);
    });

    it('a closed (merged) account follows the kept account: writes land on it, reads show both', async () => {
      await noteModel.collection.insertOne({
        user_id: closed,
        text: 'Before the merge',
        author_id: 'admin-2',
        author_label: 'lead@gogocash.co',
        createdAt: new Date('2026-10-01T00:00:00.000Z'),
        updatedAt: new Date('2026-10-01T00:00:00.000Z'),
      });
      const note = await service.addMemberNote(
        String(closed),
        'After the merge',
        ADMIN,
        TH_ONLY,
      );
      expect(note.userId).toBe(String(kept));
      expect(await noteModel.countDocuments({ user_id: kept })).toBe(1);
      for (const asked of [kept, closed]) {
        const answer = await service.listMemberNotes(String(asked), TH_ONLY);
        expect(answer.items.map((row) => row.text)).toEqual([
          'After the merge',
          'Before the merge',
        ]);
      }
      await expect(
        service.listMemberNotes(String(closed), VN_ONLY),
      ).rejects.toMatchObject(memberNotFound);
    });

    it('two saved replies added at once at 99 never leave more than 100', async () => {
      await replyModel.deleteMany({});
      await replyModel.insertMany(
        Array.from(
          { length: ADMIN_V2_INBOX_SAVED_REPLIES_MAX - 1 },
          (_, i) => ({
            title: `Reply ${i}`,
            body: 'x',
            updated_by_admin_id: 'admin-2',
            updated_by_label: 'lead@gogocash.co',
          }),
        ),
      );
      for (let round = 0; round < 5; round += 1) {
        await replyModel.deleteMany({ title: /^Racer / });
        const results = await Promise.allSettled([
          service.addSavedReply({ title: `Racer A${round}`, body: 'a' }, ADMIN),
          service.addSavedReply({ title: `Racer B${round}`, body: 'b' }, ADMIN),
        ]);
        const added = results.filter((r) => r.status === 'fulfilled').length;
        for (const result of results) {
          if (result.status === 'rejected') {
            expect(result.reason).toMatchObject({
              status: 409,
              message: ADMIN_V2_INBOX_SAVED_REPLIES_FULL_MESSAGE,
            });
          }
        }
        const total = await replyModel.countDocuments({});
        expect(total).toBeLessThanOrEqual(ADMIN_V2_INBOX_SAVED_REPLIES_MAX);
        expect(total).toBe(ADMIN_V2_INBOX_SAVED_REPLIES_MAX - 1 + added);
      }
    });
  },
);
