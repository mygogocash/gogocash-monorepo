import { describeSupportChatPortContract } from './support-chat.port.contract';
import { PostgresSupportChatAdapter } from './support-chat.postgres.adapter';
import {
  ZONE_NEW_YORK,
  ensurePgSpecGate,
  readAllMessageRows,
  readAllThreadRows,
  seedMessageRow,
  seedThreadRow,
  setupSupportPgEnv,
  setupSupportZoneEnv,
  withPgInsertTriggerRefusal,
  type SupportPgEnv,
} from './testing/support-inbox-postgres-harness';

const { describePostgres, describeZones } = ensurePgSpecGate('support-chat');

function buildRefusalCondition(
  rule: { field: string; value: unknown } | 'everything',
): string {
  if (rule === 'everything') return 'TRUE';
  if (rule.field === 'status') {
    const escaped = String(rule.value).replace(/'/g, "''");
    return `NEW.status = '${escaped}'`;
  }
  const iso = (
    rule.value instanceof Date ? rule.value : new Date(String(rule.value))
  ).toISOString();
  if (rule.field === 'last_inbound_at') {
    return `NEW.last_inbound_at = '${iso}'::timestamptz`;
  }
  if (rule.field === 'last_auto_ack_at') {
    return `NEW.last_auto_ack_at = '${iso}'::timestamptz`;
  }
  if (rule.field === 'retain_until') {
    return `NEW.retain_until = '${iso}'::timestamptz`;
  }
  throw new Error(`Unsupported refusing field: ${rule.field}`);
}

describePostgres('PostgresSupportChatAdapter', () => {
  let env: SupportPgEnv;

  beforeAll(async () => {
    env = await setupSupportPgEnv('support_chat_contract');
  }, 60_000);

  afterAll(async () => {
    await env?.close();
  });

  describeSupportChatPortContract('postgres', () => ({
    port: () => new PostgresSupportChatAdapter(env.pool),
    reset: () => env.reset(),
    storeThread: (row) =>
      seedThreadRow(env.pool, {
        ...row,
        last_inbound_at: row.last_inbound_at ?? row.createdAt,
      }),
    storeMessage: (row) => seedMessageRow(env.pool, row),
    storedThreads: () => readAllThreadRows(env.pool),
    storedMessages: () => readAllMessageRows(env.pool),
    brokenPort: () => new PostgresSupportChatAdapter(env.brokenPool),
    refusing: (collection, rule, run) =>
      withPgInsertTriggerRefusal(
        env.pool,
        collection === 'threads' ? 'support_threads' : 'support_messages',
        buildRefusalCondition(rule),
        'INSERT OR UPDATE',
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

    it('preserves exact UTC instants on messages, read positions, and status stamps under America/New_York', async () => {
      const threadId = '64b100000000000000000001';
      const memberId = '64b000000000000000000001';
      const created = new Date('2026-01-01T00:00:00.000Z');
      const now = new Date('2026-11-15T05:00:00.000Z');
      const retainUntil = new Date('2028-11-15T05:00:00.000Z');

      await seedThreadRow(nyEnv.pool, {
        _id: threadId,
        channel: 'in_app',
        channel_user_id: memberId,
        gogocash_user_id: memberId,
        status: 'open',
        last_inbound_at: created,
        createdAt: created,
        updatedAt: created,
      });

      const port = new PostgresSupportChatAdapter(nyEnv.pool);
      const inserted = await port.insertMemberMessage({
        threadId,
        providerMessageId: `in_app:${memberId}:ny-1`,
        body: 'hello',
        kind: 'text',
        topic: null,
        context: null,
        outcome: null,
      });
      expect(inserted.outcome).toBe('inserted');
      if (inserted.outcome !== 'inserted') return;

      await expect(
        port.advanceReadPosition(
          { id: threadId, memberId },
          { at: now, id: inserted.message._id },
        ),
      ).resolves.toBe(true);

      const updated = await port.applyMemberMessage(
        threadId,
        'open_for_staff',
        {
          now,
          retainUntil,
        },
      );
      expect(updated?.member_last_read_at).toEqual(now);
      expect(updated?.last_message_at).toEqual(now);
    });
  });
});
