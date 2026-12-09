import { describeSupportInboxThreadPortContract } from './support-inbox-thread.port.contract';
import { PostgresSupportInboxThreadAdapter } from './support-inbox-thread.postgres.adapter';
import {
  ZONE_NEW_YORK,
  ensurePgSpecGate,
  readAllMessageRows,
  readAllThreadRows,
  seedMessageRow,
  seedThreadRow,
  seedUserRow,
  setupSupportPgEnv,
  setupSupportZoneEnv,
  withPgInsertTriggerRefusal,
  type SupportPgEnv,
} from './testing/support-inbox-postgres-harness';

const { describePostgres, describeZones } = ensurePgSpecGate(
  'support-inbox-thread',
);

describePostgres('PostgresSupportInboxThreadAdapter', () => {
  let env: SupportPgEnv;

  beforeAll(async () => {
    env = await setupSupportPgEnv('support_inbox_thread_contract');
  }, 60_000);

  afterAll(async () => {
    await env?.close();
  });

  describeSupportInboxThreadPortContract('postgres', () => ({
    port: () => new PostgresSupportInboxThreadAdapter(env.pool),
    reset: () => env.reset(),
    storeThread: (row) => seedThreadRow(env.pool, row),
    storeMessage: (row) => seedMessageRow(env.pool, row),
    storeMember: (row) => seedUserRow(env.pool, row),
    storedThreads: () =>
      readAllThreadRows(env.pool, {
        textLinkAsObject: true,
        includeUpdatedAt: false,
        nullMessagingWindow: true,
      }),
    storedMessages: () =>
      readAllMessageRows(env.pool, { includeUpdatedAt: false }),
    brokenPort: () => new PostgresSupportInboxThreadAdapter(env.brokenPool),
    refusingSystemLines: (run) =>
      withPgInsertTriggerRefusal(
        env.pool,
        'support_messages',
        `NEW.kind = 'system'`,
        'INSERT',
        run,
      ),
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

    it('closes threads and writes blocks with exact UTC instants under America/New_York', async () => {
      const threadId = '64e100000000000000000001';
      const memberId = '64e000000000000000000001';
      const now = new Date('2026-11-15T05:00:00.000Z');
      const retainUntil = new Date('2028-11-15T05:00:00.000Z');
      await seedThreadRow(nyEnv.pool, {
        _id: threadId,
        channel: 'in_app',
        channel_user_id: memberId,
        gogocash_user_id: memberId,
        status: 'open',
        last_inbound_at: new Date('2026-11-15T04:00:00.000Z'),
      });

      const port = new PostgresSupportInboxThreadAdapter(nyEnv.pool);
      await expect(
        port.setBlock({
          threadId,
          block: {
            reason: 'ny check',
            at: now,
            byAdminId: 'admin-1',
            byLabel: 'Admin',
          },
        }),
      ).resolves.toBe(true);
      await expect(
        port.closeThread({
          threadId,
          actorId: 'admin-1',
          now,
          retainUntil,
          stampLastMessage: true,
        }),
      ).resolves.toBe(true);

      const rows = await readAllThreadRows(nyEnv.pool);
      expect(rows[0].closed_at).toEqual(now);
      expect(rows[0].retain_until).toEqual(retainUntil);
      expect((rows[0].support_block as { at: Date }).at).toEqual(now);
    });
  });
});
