import { describeSupportInboxSendPortContract } from './support-inbox-send.port.contract';
import { PostgresSupportInboxSendAdapter } from './support-inbox-send.postgres.adapter';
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

const { describePostgres, describeZones } =
  ensurePgSpecGate('support-inbox-send');

describePostgres('PostgresSupportInboxSendAdapter', () => {
  let env: SupportPgEnv;

  beforeAll(async () => {
    env = await setupSupportPgEnv('support_inbox_send_contract');
  }, 60_000);

  afterAll(async () => {
    await env?.close();
  });

  describeSupportInboxSendPortContract('postgres', () => ({
    port: () => new PostgresSupportInboxSendAdapter(env.pool),
    reset: () => env.reset(),
    storeThread: (row) => seedThreadRow(env.pool, row),
    storeMessage: (row) => seedMessageRow(env.pool, row),
    storedThreads: () => readAllThreadRows(env.pool),
    storedMessages: () => readAllMessageRows(env.pool),
    brokenPort: () => new PostgresSupportInboxSendAdapter(env.brokenPool),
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

    it('notes reply timestamps in exact UTC under America/New_York TimeZone', async () => {
      const threadId = '64b100000000000000000001';
      const earlier = new Date('2026-11-14T05:00:00.000Z');
      const now = new Date('2026-11-15T05:00:00.000Z');
      const retainUntil = new Date('2028-11-15T05:00:00.000Z');
      await seedThreadRow(nyEnv.pool, {
        _id: threadId,
        channel: 'in_app',
        channel_user_id: '64b0000000000000000000a1',
        status: 'open',
        last_inbound_at: earlier,
        last_message_at: earlier,
        retain_until: earlier,
      });

      const port = new PostgresSupportInboxSendAdapter(nyEnv.pool);
      await port.noteReplyOnThread({
        threadId,
        now,
        retainUntil,
        status: 'open',
        lastInboundAt: earlier,
      });

      const rows = await readAllThreadRows(nyEnv.pool);
      expect(rows[0].status).toBe('waiting_customer');
      expect(rows[0].last_message_at).toEqual(now);
      expect(rows[0].retain_until).toEqual(retainUntil);
    });
  });
});
