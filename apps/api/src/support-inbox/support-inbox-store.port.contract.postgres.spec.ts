import { pgSql } from 'src/data-access/postgres/pg-sql';

import { describeSupportInboxStorePortContract } from './support-inbox-store.port.contract';
import { PostgresSupportInboxStoreAdapter } from './support-inbox-store.postgres.adapter';
import {
  ZONE_NEW_YORK,
  ensurePgSpecGate,
  readAllMessageRows,
  readAllThreadRows,
  seedMessageRow,
  seedThreadRow,
  setupSupportPgEnv,
  setupSupportZoneEnv,
  type SupportPgEnv,
} from './testing/support-inbox-postgres-harness';

const { describePostgres, describeZones } = ensurePgSpecGate(
  'support-inbox-store',
);

describePostgres('PostgresSupportInboxStoreAdapter', () => {
  let env: SupportPgEnv;

  beforeAll(async () => {
    env = await setupSupportPgEnv('support_inbox_store_contract');
  }, 60_000);

  afterAll(async () => {
    await env?.close();
  });

  describeSupportInboxStorePortContract('PostgreSQL', () => ({
    store: () => new PostgresSupportInboxStoreAdapter(env.pool),
    failing: () => new PostgresSupportInboxStoreAdapter(env.brokenPool),
    reset: () => env.reset(),
    seed: async (rows) => {
      for (const thread of rows.threads ?? []) {
        await seedThreadRow(env.pool, thread, { stringLinkIsText: true });
      }
      for (const message of rows.messages ?? []) {
        await seedMessageRow(env.pool, message);
      }
    },
    threads: () =>
      readAllThreadRows(env.pool, {
        idAsObjectId: true,
        nullMessagingWindow: true,
      }),
    messages: () => readAllMessageRows(env.pool, { idAsObjectId: true }),
    removeThread: async (id) => {
      const q = pgSql`DELETE FROM support_threads WHERE id = ${id}`.compile();
      await env.pool.query(q.text, q.values);
    },
  }));

  describeZones(`session TimeZone=${ZONE_NEW_YORK}`, () => {
    let nyEnv: SupportPgEnv;

    beforeAll(() => {
      nyEnv = setupSupportZoneEnv(env, ZONE_NEW_YORK);
    });

    afterAll(async () => {
      await nyEnv?.close();
    });

    beforeEach(async () => {
      await nyEnv.reset();
    });

    it('stores inbound messages and reads exact UTC timestamps under America/New_York', async () => {
      const port = new PostgresSupportInboxStoreAdapter(nyEnv.pool);
      const inboundAt = new Date('2026-11-15T04:59:00.000Z');
      const windowEnds = new Date('2026-11-16T04:59:00.000Z');
      const retainUntil = new Date('2028-11-15T04:59:00.000Z');

      const stored = await port.storeInbound({
        channel: 'messenger',
        channelUserId: 'PSID-ny-1',
        providerMessageId: 'mid-ny-1',
        body: 'ny inbound',
        inboundAt,
        messagingWindowEndsAt: windowEnds,
        retainUntil,
      });
      expect(stored?.chat.channel).toBe('messenger');

      const found = await port.findChatByKey('messenger', 'PSID-ny-1');
      expect(found).not.toBeNull();
      const chat = await port.findChat(found!.id);
      expect(chat?.last_inbound_at).toEqual(inboundAt);
      expect(chat?.messaging_window_ends_at).toEqual(windowEnds);
      expect(chat?.last_message_at).toEqual(inboundAt);
    });

    it('clears last_message_at_is_null on storeInbound and noteEchoOnChat when last_message_at was explicitly null', async () => {
      const port = new PostgresSupportInboxStoreAdapter(nyEnv.pool);
      const t1 = new Date('2026-11-15T06:00:00.000Z');
      const t2 = new Date('2026-11-15T07:00:00.000Z');
      const windowEnds = new Date('2026-11-16T06:00:00.000Z');
      const retainUntil = new Date('2028-11-15T07:00:00.000Z');

      await seedThreadRow(nyEnv.pool, {
        _id: '64e100000000000000000091',
        channel: 'messenger',
        channel_user_id: 'PSID-null-last-msg',
        status: 'open',
        last_message_at: null,
      });

      const stored = await port.storeInbound({
        channel: 'messenger',
        channelUserId: 'PSID-null-last-msg',
        providerMessageId: 'mid-null-last-msg-1',
        body: 'after null last_message_at',
        inboundAt: t1,
        messagingWindowEndsAt: windowEnds,
        retainUntil,
      });
      expect(stored?.chat.channelUserId).toBe('PSID-null-last-msg');
      const inboundChat = await port.findChat('64e100000000000000000091');
      expect(inboundChat?.last_message_at).toEqual(t1);

      await seedThreadRow(nyEnv.pool, {
        _id: '64e100000000000000000092',
        channel: 'line_oa',
        channel_user_id: 'U-null-last-msg',
        status: 'open',
        last_message_at: null,
      });

      await expect(
        port.noteEchoOnChat({
          chatId: '64e100000000000000000092',
          at: t2,
          retainUntil,
        }),
      ).resolves.toBeUndefined();

      const echoChat = await port.findChat('64e100000000000000000092');
      expect(echoChat?.last_message_at).toEqual(t2);
    });
  });
});
