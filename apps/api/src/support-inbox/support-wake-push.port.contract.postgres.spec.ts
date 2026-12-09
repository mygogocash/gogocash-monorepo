import { describeSupportWakePushPortContract } from './support-wake-push.port.contract';
import { PostgresSupportWakePushAdapter } from './support-wake-push.postgres.adapter';
import {
  ZONE_NEW_YORK,
  ensurePgSpecGate,
  readAllThreadRows,
  seedThreadRow,
  setupSupportPgEnv,
  setupSupportZoneEnv,
  type SupportPgEnv,
} from './testing/support-inbox-postgres-harness';

const { describePostgres, describeZones } =
  ensurePgSpecGate('support-wake-push');

describePostgres('PostgresSupportWakePushAdapter', () => {
  let env: SupportPgEnv;

  beforeAll(async () => {
    env = await setupSupportPgEnv('support_wake_push_contract');
  }, 60_000);

  afterAll(async () => {
    await env?.close();
  });

  describeSupportWakePushPortContract('postgres', () => ({
    port: () => new PostgresSupportWakePushAdapter(env.pool),
    reset: () => env.reset(),
    storeThread: (row) => seedThreadRow(env.pool, row),
    storedThreads: () => readAllThreadRows(env.pool),
    brokenPort: () => new PostgresSupportWakePushAdapter(env.brokenPool),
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

    it('claims push slot with exact UTC instant under America/New_York TimeZone', async () => {
      const id = '64b0000000000000000000c1';
      const created = new Date('2026-11-13T05:00:00.000Z');
      const now = new Date('2026-11-15T05:00:00.000Z');
      const cutoff = new Date(now.getTime() - 5 * 60 * 1000);
      await seedThreadRow(nyEnv.pool, {
        _id: id,
        channel: 'in_app',
        channel_user_id: '64b0000000000000000000a1',
        status: 'open',
        last_member_push_at: cutoff,
        createdAt: created,
        updatedAt: created,
      });

      const port = new PostgresSupportWakePushAdapter(nyEnv.pool);
      await expect(
        port.claimMemberPushSlot({ threadId: id, at: now, notAfter: cutoff }),
      ).resolves.toBe(true);
      await expect(
        port.claimMemberPushSlot({
          threadId: id,
          at: new Date(now.getTime() + 1000),
          notAfter: cutoff,
        }),
      ).resolves.toBe(false);

      const rows = await readAllThreadRows(nyEnv.pool);
      expect(rows[0].last_member_push_at).toEqual(now);
    });
  });
});
