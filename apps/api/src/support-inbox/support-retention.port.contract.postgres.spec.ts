import {
  describeSupportRetentionPortContract,
  storedMessageTimes,
} from './support-retention.port.contract';
import { PostgresSupportRetentionAdapter } from './support-retention.postgres.adapter';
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
  ensurePgSpecGate('support-retention');

describePostgres('PostgresSupportRetentionAdapter', () => {
  let env: SupportPgEnv;

  beforeAll(async () => {
    env = await setupSupportPgEnv('support_retention_contract');
  }, 60_000);

  afterAll(async () => {
    await env?.close();
  });

  describeSupportRetentionPortContract('postgres', () => ({
    port: () => new PostgresSupportRetentionAdapter(env.pool),
    reset: () => env.reset(),
    storeThread: (row) => seedThreadRow(env.pool, row),
    storeMessage: (row) =>
      seedMessageRow(env.pool, {
        ...row,
        ...storedMessageTimes(row),
      }),
    storedThreads: () => readAllThreadRows(env.pool),
    storedMessages: () => readAllMessageRows(env.pool),
    brokenPort: () => new PostgresSupportRetentionAdapter(env.brokenPool),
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

    it('lists due threads and deletes up to cutoff with exact UTC instants under America/New_York', async () => {
      const threadId = '64b100000000000000000001';
      const memberId = '64b300000000000000000001';
      const retainUntil = new Date('2026-11-15T05:00:00.000Z');
      const created = new Date('2024-01-01T00:00:00.000Z');
      await seedThreadRow(nyEnv.pool, {
        _id: threadId,
        channel: 'in_app',
        channel_user_id: memberId,
        gogocash_user_id: memberId,
        status: 'closed',
        retain_until: retainUntil,
        createdAt: created,
        updatedAt: created,
      });
      await seedMessageRow(nyEnv.pool, {
        _id: '64b200000000000000000001',
        thread_id: threadId,
        channel: 'in_app',
        provider_message_id: 'm1',
        direction: 'inbound',
        body: 'at cutoff',
        createdAt: retainUntil,
        updatedAt: retainUntil,
      });
      await seedMessageRow(nyEnv.pool, {
        _id: '64b200000000000000000002',
        thread_id: threadId,
        channel: 'in_app',
        provider_message_id: 'm2',
        direction: 'inbound',
        body: 'after cutoff',
        createdAt: new Date(retainUntil.getTime() + 1),
        updatedAt: new Date(retainUntil.getTime() + 1),
      });

      const port = new PostgresSupportRetentionAdapter(nyEnv.pool);
      const due = await port.listDueThreads({
        now: retainUntil,
        after: null,
        limit: 10,
      });
      expect(due).toEqual([{ id: threadId, memberId, retainUntil }]);
      await expect(
        port.deleteMessagesUpTo(threadId, retainUntil),
      ).resolves.toBe(1);
      await expect(port.countMessagesOf(threadId)).resolves.toBe(1);
    });
  });
});
