import { SUPPORT_CHAT_PAGE_MAX } from '@gogocash/contracts';
import mongoose, { type Connection, type Model, Types } from 'mongoose';

import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { User, UserSchema } from 'src/user/schemas/user.schema';

import { HQ_ACCESS, type AdminGeoAccess } from '../admin/scope/admin-geo-scope';

import {
  SupportMessage,
  SupportMessageSchema,
} from './schemas/support-message.schema';
import {
  SupportThread,
  SupportThreadSchema,
} from './schemas/support-thread.schema';
import { MongoSupportInboxMemberRecordsAdapter } from './support-inbox-member-records.mongo.adapter';
import {
  SupportInboxService,
  type SupportThreadListQuery,
} from './support-inbox.service';
import { MongoSupportInboxListAdapter } from './support-inbox-list.mongo.adapter';
import { MongoSupportInboxSendAdapter } from './support-inbox-send.mongo.adapter';
import { MongoSupportInboxStoreAdapter } from './support-inbox-store.mongo.adapter';
import { MongoSupportInboxThreadAdapter } from './support-inbox-thread.mongo.adapter';
import { MongoSupportLineAutoAckAdapter } from './support-line-auto-ack.mongo.adapter';
import { MongoSupportInboxMemberAdapter } from './support-inbox-member.mongo.adapter';

/**
 * #4273 slice 3 on a REAL MongoDB (#5295 review round 2, L1 and L2): the
 * searched side-menu counts run as one `$facet` pass in the server's own
 * query engine, after the list's market scope and search stages. Each count
 * equals the rows its menu item opens with the same search, a country admin
 * counts and names only members in their markets, an unlinked chat is
 * counted for head office and names nobody, and the members named for the
 * read row are distinct and capped at the list's largest page.
 *
 * Skipped unless QA_LOCAL_MONGO_URI is a loopback URI (`npm run test:mongo`).
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

type AnyModel = Model<any>;

const TH_ONLY: AdminGeoAccess = {
  scope: { kind: 'country', countryCodes: ['TH'] },
  countrySet: ['TH'],
};
const VN_ONLY: AdminGeoAccess = {
  scope: { kind: 'country', countryCodes: ['VN'] },
  countrySet: ['VN'],
};
const NOW = new Date('2026-11-06T05:00:00.000Z');
const at = (minute: number) => new Date(Date.UTC(2026, 10, 6, 3, minute));

describeLocalMongo(
  'SupportInboxService searched side-menu counts on a real MongoDB (#4273 slice 3)',
  () => {
    jest.setTimeout(60_000);
    const database = `support_search_${process.pid}_${Date.now()}`;
    let connection: Connection;
    let userModel: AnyModel;
    let threadModel: AnyModel;
    let messageModel: AnyModel;
    let service: SupportInboxService;

    const ploy = new Types.ObjectId();
    const minh = new Types.ObjectId();
    const somchai = new Types.ObjectId();
    // A pre-#1890 account with no market: the home market (TH).
    const legacy = new Types.ObjectId();
    const ployChat = new Types.ObjectId();
    const minhChat = new Types.ObjectId();
    const somchaiLine = new Types.ObjectId();
    const legacyChat = new Types.ObjectId();
    const unlinkedMessenger = new Types.ObjectId();

    const thread = (over: Record<string, unknown>) => ({
      channel: 'in_app',
      status: 'open',
      linked_how: null,
      last_inbound_at: at(0),
      last_message_at: at(1),
      ...over,
    });
    const message = (
      threadId: Types.ObjectId,
      body: string,
      minute: number,
      over: Record<string, unknown> = {},
    ) => ({
      thread_id: threadId,
      channel: 'in_app',
      provider_message_id: `in:${String(threadId)}:${minute}`,
      direction: 'inbound',
      body,
      createdAt: at(minute),
      updatedAt: at(minute),
      ...over,
    });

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
      threadModel = connection.model(SupportThread.name, SupportThreadSchema);
      messageModel = connection.model(
        SupportMessage.name,
        SupportMessageSchema,
      );
      await userModel.createCollection();
      await threadModel.createCollection();
      await messageModel.createCollection();
      await userModel.collection.insertMany([
        { _id: ploy, market: 'TH', username: 'Ploy.S' },
        { _id: minh, market: 'VN', username: 'minh' },
        { _id: somchai, market: 'TH', username: 'somchai' },
        { _id: legacy, username: 'old-account' },
      ]);
      await threadModel.collection.insertMany([
        thread({
          _id: ployChat,
          channel_user_id: String(ploy),
          gogocash_user_id: ploy,
          linked_how: 'app_session',
          last_message_at: at(9),
        }),
        thread({
          _id: minhChat,
          channel_user_id: String(minh),
          gogocash_user_id: minh,
          linked_how: 'app_session',
          status: 'waiting_customer',
          last_message_at: at(8),
        }),
        thread({
          _id: somchaiLine,
          channel: 'line_oa',
          channel_user_id: 'U-line-abc',
          gogocash_user_id: somchai,
          linked_how: 'admin',
          last_message_at: at(7),
        }),
        thread({
          _id: legacyChat,
          channel_user_id: String(legacy),
          gogocash_user_id: legacy,
          linked_how: 'app_session',
          last_message_at: at(6),
        }),
        thread({
          _id: unlinkedMessenger,
          channel: 'messenger',
          channel_user_id: 'PSID-77x',
          gogocash_user_id: null,
          last_message_at: null,
          last_inbound_at: at(5),
        }),
      ]);
      await messageModel.collection.insertMany([
        message(ployChat, 'old words: refund please', 1),
        message(ployChat, 'Where is my CASHBACK (order #12)?', 2),
        message(minhChat, 'cashback from Shopee', 3),
        message(somchaiLine, 'cashback for LINE', 4, {
          channel: 'line_oa',
          // An undelivered staff draft is never the last message.
          direction: 'outbound',
          delivery_state: 'failed',
        }),
        message(legacyChat, 'my cashback is late', 5),
        message(unlinkedMessenger, 'hello from messenger', 6, {
          channel: 'messenger',
        }),
      ]);
      service = new SupportInboxService(
        new MongoSupportInboxMemberAdapter(userModel as never),
        new MongoSupportInboxMemberRecordsAdapter(
          {} as never,
          undefined as never,
          {} as never,
        ),
        new MongoSupportLineAutoAckAdapter(
          threadModel as never,
          messageModel as never,
          userModel as never,
        ),
        new MongoSupportInboxListAdapter(
          threadModel as never,
          userModel as never,
        ),
        new MongoSupportInboxThreadAdapter(
          threadModel as never,
          messageModel as never,
          userModel as never,
        ),
        new MongoSupportInboxSendAdapter(
          threadModel as never,
          messageModel as never,
        ),
        new MongoSupportInboxStoreAdapter(
          threadModel as never,
          messageModel as never,
        ),
      );
    });

    afterAll(async () => {
      if (connection) {
        await connection.dropDatabase();
        await connection.close();
      }
    });

    const listedCount = async (
      query: SupportThreadListQuery,
      access: AdminGeoAccess,
    ) =>
      (await service.listThreadsPaged({ limit: 50, ...query }, access)).items
        .length;

    it('one pass answers each count as the rows its item opens, and names the members it matched', async () => {
      const read = await service.summarizeThreadSearch(
        { search: 'cashback' },
        HQ_ACCESS,
        NOW,
      );
      expect(read.response.summary.counts).toEqual({
        all: 3,
        waiting: 2,
        in_app: 3,
        line_oa: 0,
        messenger: 0,
      });
      expect(read.response.summary.counts).toEqual({
        all: await listedCount({ search: 'cashback' }, HQ_ACCESS),
        waiting: await listedCount(
          { search: 'cashback', unanswered: true },
          HQ_ACCESS,
        ),
        in_app: await listedCount(
          { search: 'cashback', channel: 'in_app' },
          HQ_ACCESS,
        ),
        line_oa: await listedCount(
          { search: 'cashback', channel: 'line_oa' },
          HQ_ACCESS,
        ),
        messenger: await listedCount(
          { search: 'cashback', channel: 'messenger' },
          HQ_ACCESS,
        ),
      });
      expect(read.matchedMemberIds).toEqual(
        [String(ploy), String(minh), String(legacy)].sort().reverse(),
      );
      // Review round 1, L3: the counts alone never take a search.
      await expect(
        service.summarizeThreads(
          { search: 'cashback' } as never,
          HQ_ACCESS,
          NOW,
        ),
      ).rejects.toThrow('summarizeThreadSearch');
    });

    it("keeps a country admin's counts and names inside their markets", async () => {
      const th = await service.summarizeThreadSearch(
        { search: 'cashback' },
        TH_ONLY,
        NOW,
      );
      // Ploy (TH) and the account with no market (home market TH).
      expect(th.response.summary.counts).toEqual({
        all: 2,
        waiting: 2,
        in_app: 2,
        line_oa: 0,
        messenger: 0,
      });
      expect(th.matchedMemberIds).toEqual(
        [String(ploy), String(legacy)].sort().reverse(),
      );
      const vn = await service.summarizeThreadSearch(
        { search: 'ploy' },
        VN_ONLY,
        NOW,
      );
      expect(vn.response.summary.counts.all).toBe(0);
      expect(vn.matchedMemberIds).toEqual([]);
      // A LINE ID, by a country admin: the linked TH member is named.
      const line = await service.summarizeThreadSearch(
        { search: 'u-LINE-abc' },
        TH_ONLY,
        NOW,
      );
      expect(line.response.summary.counts).toMatchObject({
        all: 1,
        line_oa: 1,
      });
      expect(line.matchedMemberIds).toEqual([String(somchai)]);
    });

    // Review round 1, L2 (mutant R1): the members named are those of every
    // chat the search matched, not only the open view's. In the In-app view a
    // LINE ID still confirms the LINE chat (All and LINE count it), so the
    // read row must still name that chat's member.
    it("names the members of every chat the search matched in any view: a LINE ID searched in the In-app view names the LINE chat's member", async () => {
      const read = await service.summarizeThreadSearch(
        { search: 'U-line-abc', channel: 'in_app' },
        TH_ONLY,
        NOW,
      );
      expect(read.response.summary.counts).toEqual({
        all: 1,
        waiting: 0,
        in_app: 0,
        line_oa: 1,
        messenger: 0,
      });
      expect(read.matchedMemberIds).toEqual([String(somchai)]);
    });

    it('counts an unlinked chat for head office only, and names nobody for it', async () => {
      const hq = await service.summarizeThreadSearch(
        { search: 'psid-77' },
        HQ_ACCESS,
        NOW,
      );
      expect(hq.response.summary.counts).toEqual({
        all: 1,
        waiting: 1,
        in_app: 0,
        line_oa: 0,
        messenger: 1,
      });
      expect(hq.matchedMemberIds).toEqual([]);
      const th = await service.summarizeThreadSearch(
        { search: 'psid-77' },
        TH_ONLY,
        NOW,
      );
      expect(th.response.summary.counts.all).toBe(0);
    });

    it("names each member once, at most the list's largest page", async () => {
      const many = Array.from(
        { length: SUPPORT_CHAT_PAGE_MAX + 2 },
        () => new Types.ObjectId(),
      );
      await userModel.collection.insertMany(
        many.map((_id) => ({ _id, market: 'TH', username: 'bulk' })),
      );
      // Two chats per member: one in-app, one linked LINE chat.
      await threadModel.collection.insertMany(
        many.flatMap((member) => [
          thread({
            channel_user_id: String(member),
            gogocash_user_id: member,
            linked_how: 'app_session',
          }),
          thread({
            channel: 'line_oa',
            channel_user_id: `U-bulk-${String(member)}`,
            gogocash_user_id: member,
            linked_how: 'admin',
          }),
        ]),
      );
      const read = await service.summarizeThreadSearch(
        { search: 'bulk' },
        TH_ONLY,
        NOW,
      );
      expect(read.response.summary.counts).toMatchObject({
        all: many.length * 2,
        in_app: many.length,
        line_oa: many.length,
      });
      expect(read.matchedMemberIds).toEqual(
        many.map(String).sort().reverse().slice(0, SUPPORT_CHAT_PAGE_MAX),
      );
    });
  },
);
