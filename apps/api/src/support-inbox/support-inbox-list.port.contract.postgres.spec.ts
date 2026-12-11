import { describeSupportInboxListPortContract } from './support-inbox-list.port.contract';
import { PostgresSupportInboxListAdapter } from './support-inbox-list.postgres.adapter';
import {
  ZONE_NEW_YORK,
  ensurePgSpecGate,
  seedMessageRow,
  seedThreadRow,
  seedUserRow,
  setupSupportPgEnv,
  setupSupportZoneEnv,
  type SupportPgEnv,
} from './testing/support-inbox-postgres-harness';

const { describePostgres, describeZones } =
  ensurePgSpecGate('support-inbox-list');

describePostgres('PostgresSupportInboxListAdapter', () => {
  let env: SupportPgEnv;

  beforeAll(async () => {
    env = await setupSupportPgEnv('support_inbox_list_contract');
  }, 60_000);

  afterAll(async () => {
    await env?.close();
  });

  describeSupportInboxListPortContract('postgres', () => ({
    omitNonTextUserFields: true,
    port: () => new PostgresSupportInboxListAdapter(env.pool),
    reset: () => env.reset(),
    storeThread: (row) => seedThreadRow(env.pool, row),
    storeMessage: (row) => seedMessageRow(env.pool, row),
    storeMember: (row) => seedUserRow(env.pool, row),
    brokenPort: () => new PostgresSupportInboxListAdapter(env.brokenPool),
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

    it('pages and sorts threads with exact UTC instants under America/New_York', async () => {
      const memberId = '64d400000000000000000001';
      const threadId = '64d500000000000000000001';
      const inboundAt = new Date('2026-11-15T05:00:00.000Z');
      const lastMessageAt = new Date('2026-11-15T05:05:00.000Z');

      await seedUserRow(nyEnv.pool, {
        _id: memberId,
        market: 'TH',
        username: 'ny-member',
      });
      await seedThreadRow(nyEnv.pool, {
        _id: threadId,
        channel: 'in_app',
        channel_user_id: memberId,
        gogocash_user_id: memberId,
        status: 'open',
        last_inbound_at: inboundAt,
        last_message_at: lastMessageAt,
      });

      const port = new PostgresSupportInboxListAdapter(nyEnv.pool);
      const page = await port.listPage({ countrySet: ['TH'], limit: 10 });
      expect(page).toHaveLength(1);
      expect(page[0].last_inbound_at).toEqual(inboundAt);
      expect(page[0].last_message_at).toEqual(lastMessageAt);
      expect(page[0].sort_at).toEqual(lastMessageAt);
    });

    it('reads partial support_block rows with NULL support_block_at without throwing', async () => {
      const threadId = '64d500000000000000000002';
      await seedThreadRow(nyEnv.pool, {
        _id: threadId,
        channel: 'in_app',
        channel_user_id: '64d400000000000000000002',
        status: 'open',
        last_inbound_at: new Date('2026-11-15T05:00:00.000Z'),
        support_block: {},
      });

      const port = new PostgresSupportInboxListAdapter(nyEnv.pool);
      const page = await port.listPage({ countrySet: 'all', limit: 10 });
      expect(page).toHaveLength(1);
      expect(page[0].support_block).toEqual({
        reason: '',
        at: null,
        by_label: '',
      });
    });
  });
});
