import { describeSupportLineAutoAckPortContract } from './support-line-auto-ack.port.contract';
import { PostgresSupportLineAutoAckAdapter } from './support-line-auto-ack.postgres.adapter';
import {
  ZONE_NEW_YORK,
  ensurePgSpecGate,
  readAllMessageRows,
  readAllThreadRows,
  readAllUserRows,
  seedMessageRow,
  seedThreadRow,
  seedUserRow,
  setupSupportPgEnv,
  setupSupportZoneEnv,
  withPgInsertTriggerRefusal,
  type SupportPgEnv,
} from './testing/support-inbox-postgres-harness';

const { describePostgres, describeZones } = ensurePgSpecGate(
  'support-line-auto-ack',
);

describePostgres('PostgresSupportLineAutoAckAdapter', () => {
  let env: SupportPgEnv;

  beforeAll(async () => {
    env = await setupSupportPgEnv('support_line_auto_ack_contract');
  }, 60_000);

  afterAll(async () => {
    await env?.close();
  });

  describeSupportLineAutoAckPortContract('postgres', () => ({
    omitNonTextUserFields: true,
    port: () => new PostgresSupportLineAutoAckAdapter(env.pool),
    reset: () => env.reset(),
    storeThread: (row) => seedThreadRow(env.pool, row),
    storeMessage: (row) => seedMessageRow(env.pool, row),
    storeMember: (row) => seedUserRow(env.pool, row),
    storedThreads: () => readAllThreadRows(env.pool),
    storedMessages: () => readAllMessageRows(env.pool),
    storedMembers: () => readAllUserRows(env.pool),
    brokenPort: () => new PostgresSupportLineAutoAckAdapter(env.brokenPool),
    refusalErrorCode: '23514',
    refusingAcks: (run) =>
      withPgInsertTriggerRefusal(
        env.pool,
        'support_messages',
        `NEW.kind = 'auto_reply'`,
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

    it('claims and releases ack slots with exact UTC instants under America/New_York', async () => {
      const threadId = '64d100000000000000000001';
      const now = new Date('2026-11-15T05:00:00.000Z');
      const earlier = new Date('2026-11-14T16:00:00.000Z');
      const created = new Date('2026-11-13T05:00:00.000Z');
      await seedThreadRow(nyEnv.pool, {
        _id: threadId,
        channel: 'line_oa',
        channel_user_id: 'U-ny-line-1',
        status: 'open',
        last_auto_ack_at: earlier,
        createdAt: created,
        updatedAt: created,
      });

      const port = new PostgresSupportLineAutoAckAdapter(nyEnv.pool);
      const found = await port.findLineThread('U-ny-line-1');
      expect(found?.last_auto_ack_at).toEqual(earlier);

      await expect(
        port.claimAckSlot({ threadId, previous: earlier, now }),
      ).resolves.toBe(true);
      await port.releaseAckSlot({
        threadId,
        claimedAt: now,
        previous: earlier,
      });

      const rows = await readAllThreadRows(nyEnv.pool);
      expect(rows[0].last_auto_ack_at).toEqual(earlier);
    });
  });
});
